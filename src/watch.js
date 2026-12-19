// Cron 으로 도는 감시 — 새 카페 글과 새 생방송을 찾아 등록된 웹훅으로 보냅니다.
// 무료 한도를 아끼려고, 구독이 없으면 스냅샷만 준비하고 곧바로 끝냅니다.

import { getNotices, getOfficialLive, getStatus } from "./api.js";
import { mentionPayload } from "./broadcast.js";
import { LOGO_URL, WEBHOOK_NAME } from "./config.js";
import {
  CONCERT_LIVE_URL,
  CONCERT_MEMBER,
  PREALERT_KV_KEY,
  inConcertWindow,
  inPrealertWindow,
} from "./concert.js";
import { API_BASE, editWebhookMessage, executeWebhook } from "./discord.js";
import { concertPrealertEmbed, liveAlertEmbed, noticeAlertContent, noticeAlertEmbed } from "./embeds.js";
import { truncate } from "./format.js";
import { noticeTimeLabel } from "./noticeTime.js";
import {
  KEY,
  deleteSubscription,
  listAllSubscriptions,
  mergeSeenIds,
  normalizeTypes,
  readSnapshot,
  writeSnapshot,
} from "./store.js";

const NOTICE_LIMIT = 20;
const NOTICE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 하루 넘은 글은 늦게라도 알리지 않습니다
const LIVE_ALERT_MAX_AGE_MS = 2 * 60 * 60 * 1000; // 이미 두 시간 넘게 켜져 있던 방송은 조용히 기록만
// 크론이 살아 있다는 표시(state:last_watch)는 이 간격으로만 씁니다 — 1분마다 쓰면 KV 쓰기 한도를 넘습니다.
const LAST_WATCH_EVERY_MS = 10 * 60 * 1000;
// 회원 전용 글은 StelLight 오늘 일정이 몇 분 뒤에 올라올 수 있어, 그동안 보낸 메시지 제목을 채워 넣으려고 기다립니다.
const PENDING_TIME_TTL_MS = 30 * 60 * 1000;

/** 크론이 마지막으로 확인한 시각을 남깁니다. 10분 안에 이미 적었으면 건너뜁니다. */
export async function touchLastWatch(kv, { now = Date.now(), api = "ok", notices = 0, lives = 0 } = {}) {
  if (!kv) return false;
  let previous = null;
  try {
    previous = await kv.get(KEY.lastWatch, "json");
  } catch {
    previous = null;
  }
  const at = previous && previous.at ? Date.parse(previous.at) : NaN;
  if (Number.isFinite(at) && Number(now) - at < LAST_WATCH_EVERY_MS) return false;
  await writeSnapshot(kv, KEY.lastWatch, {
    at: new Date(Number(now)).toISOString(),
    api,
    notices: Number(notices) || 0,
    lives: Number(lives) || 0,
  });
  return true;
}

/** 스냅샷에 없던 글만 골라 냅니다. */
export function findNewNotices(notices, seenIds, { now = Date.now(), maxAgeMs = NOTICE_MAX_AGE_MS } = {}) {
  const seen = new Set((Array.isArray(seenIds) ? seenIds : []).map(String));
  return (notices || []).filter((notice) => {
    if (!notice || notice.id === undefined || notice.id === null) return false;
    if (seen.has(String(notice.id))) return false;
    if (!notice.timestampMs) return true;
    return now - Number(notice.timestampMs) <= maxAgeMs;
  });
}

/** 새로 켜진 방송과, 다음 비교에 쓸 현재 생방 목록을 냅니다. */
export function findLiveStarts(members, previousLive) {
  const previous = previousLive && typeof previousLive === "object" ? previousLive : {};
  const starts = [];
  const next = {};
  for (const row of members || []) {
    if (!row || row.status !== "LIVE" || !row.live) continue;
    const marker = row.live.openedAt || `${row.memberId}:live`;
    next[row.memberId] = marker;
    if (previous[row.memberId] !== marker) starts.push(row);
  }
  return { starts, next };
}

/** 공식 채널 생방 상태를 기존 생방 알림 행 모양으로 바꿉니다. 방송 중이 아니면 null. */
export function officialLiveRow(live, { now = Date.now() } = {}) {
  if (!live || !live.live) return null;
  return {
    memberId: CONCERT_MEMBER.id,
    memberName: CONCERT_MEMBER.name,
    status: "LIVE",
    chzzkUrl: CONCERT_LIVE_URL,
    live: {
      title: live.title || "스텔라이브 공식 채널",
      category: live.category || "",
      viewers: Number(live.viewers) || 0,
      thumbnail: live.thumbnail || null,
      openedAt: live.openedAt || new Date(Number(now)).toISOString(),
    },
  };
}

/** 콘서트 10분 전 안내를 받을 대표 채널 하나씩 — 서버당 1채널, 방송 시작 알림을 받는 구독만. */
export function pickPrealertSubscriptions(subscriptions) {
  const seen = new Set();
  const out = [];
  const sorted = (Array.isArray(subscriptions) ? subscriptions : [])
    .filter((subscription) => subscription && subscription.webhookId && subscription.webhookToken)
    .slice()
    .sort((a, b) => `${a.guildId}:${a.channelId}`.localeCompare(`${b.guildId}:${b.channelId}`));
  for (const subscription of sorted) {
    if (!allowsLiveAlert(subscription)) continue;
    const guildId = String(subscription.guildId || "");
    if (!guildId || seen.has(guildId)) continue;
    seen.add(guildId);
    out.push(subscription);
  }
  return out;
}

/**
 * 2026-12-20 18:50~18:59 KST 에 딱 한 번, 구독 서버마다 대표 1채널로 콘서트 시작 10분 전 안내를 보냅니다.
 * 멘션은 붙이지 않고(조용한 임베드 + 링크), KV 기록으로 중복 발송을 막습니다.
 */
export async function runConcertPrealert({ kv, subscriptions, deliver, fetchImpl = fetch, now = Date.now() } = {}) {
  if (!kv || !inPrealertWindow(now)) return { sent: 0, skipped: "out-of-window" };
  let already = null;
  try {
    already = await kv.get(PREALERT_KV_KEY);
  } catch {
    already = null;
  }
  if (already) return { sent: 0, skipped: "already-sent" };

  const targets = pickPrealertSubscriptions(subscriptions);
  if (!targets.length) return { sent: 0, skipped: "no-targets" };

  const payload = alertPayload(concertPrealertEmbed({ now }));
  let sent = 0;
  for (const subscription of targets) {
    try {
      const response = await deliver({ subscription, payload, fetchImpl });
      if (response && response.ok) sent += 1;
    } catch {
      // 한 채널이 실패해도 나머지 서버에는 보냅니다.
    }
  }
  await writeSnapshot(kv, PREALERT_KV_KEY, {
    at: new Date(Number(now)).toISOString(),
    sent,
    targets: targets.map((row) => String(row.guildId)),
  });
  return { sent, targets: targets.length };
}

/** 구독 조건(알림 종류·멤버·중요만)에 카페 글이 맞는지. */
export function matchesSubscription(subscription, notice) {
  if (normalizeTypes(subscription.types) === "live") return false;
  if (subscription.memberId && subscription.memberId !== notice.memberId) return false;
  if (subscription.importantOnly && !notice.isImportant) return false;
  return true;
}

/** 구독의 알림 종류가 방송 시작 알림을 받는지. 'cafe' 는 받지 않습니다. */
export function allowsLiveAlert(subscription) {
  return normalizeTypes(subscription && subscription.types) !== "cafe";
}

function sameJson(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

/** 첫 스냅샷 — 지금 있는 글과 생방을 '이미 본 것'으로 적어 둡니다. */
export async function ensureSnapshot(env, { fetchImpl = fetch, now = Date.now() } = {}) {
  const kv = env && env.STELNOTE_KV;
  if (!kv) return false;
  if (await kv.get(KEY.ready)) return false;

  const data = await getNotices(env, { limit: NOTICE_LIMIT }, { fetchImpl });
  let status = null;
  try {
    status = await getStatus(env, { fetchImpl });
  } catch {
    status = null;
  }

  const live = {};
  for (const row of (status && status.members) || []) {
    if (row.status === "LIVE" && row.live && row.live.openedAt) live[row.memberId] = row.live.openedAt;
  }
  // 콘서트 당일이면 공식 채널도 이미 본 것으로 적어 둡니다(첫 스냅숏 뒤 중복 알림 방지).
  if (status && inConcertWindow(now)) {
    try {
      const official = officialLiveRow(await getOfficialLive(env, { fetchImpl }), { now });
      if (official && official.live.openedAt) live[official.memberId] = official.live.openedAt;
    } catch {
      // 공식 채널 상태를 못 봐도 나머지 스냅숏은 그대로 만듭니다.
    }
  }

  await writeSnapshot(kv, KEY.notices, {
    ids: mergeSeenIds([], data.notices),
    at: new Date(now).toISOString(),
  });
  await writeSnapshot(kv, KEY.live, { live, at: new Date(now).toISOString() });
  await kv.put(KEY.ready, new Date(now).toISOString());
  return true;
}

/** 구독의 멘션 설정을 발송 payload 에 얹습니다. 설정이 없으면 그대로(임베드만).
 *  content 에 배너 요약 한 줄이 있으면 멘션이 덮어쓰지 않고 "{멘션} {요약}" 으로 합쳐집니다. */
export function withMention(payload, subscription, ownerId = "") {
  const mentionType = subscription && subscription.mentionType ? subscription.mentionType : "none";
  if (mentionType === "none") return payload;
  const mention = mentionPayload({ ...subscription, mentionType }, ownerId);
  if (!mention) return payload;
  const summary = typeof payload.content === "string" ? payload.content.trim() : "";
  const content = truncate([mention.content, summary].filter(Boolean).join(" "), 2000);
  return { ...payload, ...mention, content };
}

/** 구독에 걸린 멘션 문구만 돌려줍니다(멘션 설정이 없으면 빈 문자열). */
export function mentionTextFor(subscription, ownerId = "") {
  const mentionType = subscription && subscription.mentionType ? subscription.mentionType : "none";
  if (mentionType === "none") return "";
  const mention = mentionPayload({ ...subscription, mentionType }, ownerId);
  return mention ? mention.content : "";
}

/** 서버장 id — `/공지 설정` 때 저장해 두고, 없으면 봇 토큰으로 한 번 조회합니다. */
async function guildOwnerId({ guildId, env, fetchImpl, cache }) {
  if (!guildId) return "";
  if (cache.has(guildId)) return cache.get(guildId);
  let ownerId = "";
  const token = String((env && env.DISCORD_BOT_TOKEN) || "").trim();
  if (token) {
    try {
      const response = await fetchImpl(`${API_BASE}/guilds/${guildId}`, {
        headers: { authorization: `Bot ${token}` },
      });
      if (response && response.ok) {
        const body = await response.json();
        if (body && body.owner_id) ownerId = String(body.owner_id);
      }
    } catch {
      ownerId = "";
    }
  }
  cache.set(guildId, ownerId);
  return ownerId;
}

/** 웹훅 메시지에도 봇 이름과 최신 로고를 입혀 기본 프로필로 나가지 않게 합니다.
 *  content 로 넘긴 한 줄 요약은 휴대폰 알림 배너에 먼저 뜨고, 임베드는 채팅방 카드로 이어집니다. */
export function alertPayload(embed, content = "") {
  const line = truncate(content, 2000);
  return {
    username: WEBHOOK_NAME,
    avatar_url: LOGO_URL,
    ...(line ? { content: line } : {}),
    embeds: [embed],
  };
}

async function defaultDeliver({ subscription, payload, fetchImpl, wait = false }) {
  return executeWebhook({
    webhookId: subscription.webhookId,
    webhookToken: subscription.webhookToken,
    payload,
    fetchImpl,
    wait,
  });
}

/** 회원 전용 글인데 발송 시점에는 아직 방송 시각을 못 읽은 글인지. */
export function needsTimeFollowUp(notice) {
  if (!notice) return false;
  if (noticeTimeLabel(notice)) return false;
  // 본문 미리보기가 있는 공개 글에는 StelLight 일정 힌트가 붙지 않으니 기다리지 않습니다.
  return notice.preview == null;
}

function normalizePending(raw) {
  const items = raw && Array.isArray(raw.items) ? raw.items : [];
  return items.filter((entry) => entry && entry.noticeId && Array.isArray(entry.deliveries));
}

async function defaultPatch({ delivery, payload, fetchImpl }) {
  return editWebhookMessage({
    webhookId: delivery.webhookId,
    webhookToken: delivery.webhookToken,
    messageId: delivery.messageId,
    payload,
    fetchImpl,
  });
}

export async function runWatch({ env, fetchImpl = fetch, now = Date.now(), deliver = defaultDeliver, patch = defaultPatch }) {
  const kv = env && env.STELNOTE_KV;
  if (!kv) return { skipped: "no-kv" };

  // 크론이 깨어났다는 표시를 맨 앞에 남깁니다 — 뒤에서 API나 웹훅이 막혀도 "마지막 확인"이 멈추지 않게.
  // (10분에 한 번만 쓰므로 KV 쓰기 한도에는 영향이 작습니다.)
  await touchLastWatch(kv, { now }).catch(() => {});

  const subscriptions = await listAllSubscriptions(kv);
  if (!subscriptions.length) {
    const seeded = await ensureSnapshot(env, { fetchImpl, now });
    return { skipped: "no-subscriptions", seeded };
  }

  const ready = await kv.get(KEY.ready);
  const noticeSnapshot = (await readSnapshot(kv, KEY.notices)) || {};
  const liveSnapshot = (await readSnapshot(kv, KEY.live)) || {};

  // 콘서트 10분 전 안내 — 2026-12-20 18:50~18:59 KST 에만, KV 기록으로 딱 한 번.
  let prealert = { sent: 0 };
  if (inPrealertWindow(now)) {
    try {
      prealert = await runConcertPrealert({ kv, subscriptions, deliver, fetchImpl, now });
    } catch {
      prealert = { sent: 0 };
    }
  }

  let notices = null;
  try {
    notices = await getNotices(env, { limit: NOTICE_LIMIT }, { fetchImpl });
  } catch {
    notices = null;
  }

  let status = null;
  try {
    status = await getStatus(env, { fetchImpl });
  } catch {
    status = null;
  }

  // 콘서트 당일에는 스텔라이브 공식 치지직 채널도 생방 시작 알림 대상에 넣습니다.
  let officialRow = null;
  if (status && inConcertWindow(now)) {
    try {
      officialRow = officialLiveRow(await getOfficialLive(env, { fetchImpl }), { now });
    } catch {
      officialRow = null;
    }
  }

  if (!notices && !status) return { skipped: "api-down" };

  const freshNotices = notices ? findNewNotices(notices.notices, noticeSnapshot.ids, { now }) : [];
  const liveRows = [...(status ? status.members : []), ...(officialRow ? [officialRow] : [])];
  const { starts, next } = findLiveStarts(liveRows, liveSnapshot.live);

  if (!ready) {
    await writeSnapshot(kv, KEY.notices, {
      ids: mergeSeenIds(noticeSnapshot.ids, freshNotices),
      at: new Date(now).toISOString(),
    });
    await writeSnapshot(kv, KEY.live, { live: next, at: new Date(now).toISOString() });
    await kv.put(KEY.ready, new Date(now).toISOString());
    return { seeded: true, notices: freshNotices.length, lives: starts.length };
  }

  const result = { notices: 0, lives: 0, failed: 0, removed: 0, patched: 0 };
  if (prealert.sent) result.prealert = prealert.sent;
  const dead = new Set();
  const ownerCache = new Map();

  // 회원 전용 공지가 나갈 때 시각을 못 읽었으면, StelLight 일정이 늦게라도 올라오는지 지켜봅니다.
  // (이미 보낸 웹훅 메시지 제목을 PATCH 로 채워 넣습니다. 대기 글이 없으면 읽기 한 번, 쓰기는 없음)
  let pending = normalizePending(await readSnapshot(kv, KEY.pendingTimes));
  let pendingChanged = false;

  const noticeById = new Map(
    ((notices && notices.notices) || []).map((row) => [String(row.id), row])
  );
  if (pending.length) {
    const kept = [];
    for (const entry of pending) {
      const updated = noticeById.get(String(entry.noticeId));
      const readyToPatch = updated && noticeTimeLabel(updated);
      if (!readyToPatch) {
        if (Number(now) - Number(entry.createdAt || 0) > PENDING_TIME_TTL_MS) {
          pendingChanged = true;
          continue;
        }
        kept.push(entry);
        continue;
      }
      const embed = noticeAlertEmbed(updated);
      const summary = noticeAlertContent(updated);
      // 시각이 확정되면 배너 요약(content)의 시간만 새로 씁니다.
      // 이미 울린 핑은 다시 울리지 않게 allowed_mentions 를 비우고, 기존 content 의 멘션 글자도 그대로 유지합니다.
      // (멘션 정보를 저장하지 않은 예전 대기 항목은 예전처럼 임베드만 PATCH 합니다.)
      const stillWaiting = [];
      for (const delivery of entry.deliveries) {
        const hasMentionInfo = typeof delivery.mentionText === "string";
        const mentionText = hasMentionInfo ? delivery.mentionText.trim() : "";
        const content = truncate([mentionText, summary].filter(Boolean).join(" "), 2000);
        const payload = hasMentionInfo
          ? { content, allowed_mentions: { parse: [] }, embeds: [embed] }
          : { embeds: [embed] };
        let response = null;
        try {
          response = await patch({ delivery, payload, fetchImpl });
        } catch {
          response = null;
        }
        if (response && response.ok) {
          result.patched += 1;
          continue;
        }
        const code = response ? response.status : 0;
        // 메시지가 지워졌거나 웹훅이 사라진 경우는 다시 시도하지 않습니다.
        if (code === 404 || code === 401 || code === 403) continue;
        stillWaiting.push(delivery);
      }
      pendingChanged = true;
      if (stillWaiting.length) kept.push({ ...entry, deliveries: stillWaiting });
    }
    pending = kept;
  }

  const deliverTo = async (subscription, payload, options = {}) => {
    const id = `${subscription.guildId}:${subscription.channelId}`;
    if (dead.has(id)) return null;
    const ownerId =
      subscription.mentionType === "owner" && !subscription.mentionOwnerId
        ? await guildOwnerId({ guildId: String(subscription.guildId || ""), env, fetchImpl, cache: ownerCache })
        : "";
    // 구독에 멘션이 걸려 있으면 content + allowed_mentions 를 함께 보냅니다(배너 요약이 있으면 멘션 뒤에 합칩니다).
    const sendable = withMention(payload, subscription, ownerId);
    let response;
    try {
      response = await deliver({ subscription, payload: sendable, fetchImpl, ...options });
    } catch {
      result.failed += 1;
      return null;
    }
    if (response && response.ok) {
      return { ...response, mentionText: mentionTextFor(subscription, ownerId) };
    }
    const code = response ? response.status : 0;
    if (code === 404 || code === 401 || code === 403) {
      // 채널이 사라졌거나 웹훅이 지워졌습니다 — 구독을 정리합니다.
      dead.add(id);
      await deleteSubscription(kv, subscription.guildId, subscription.channelId).catch(() => {});
      result.removed += 1;
      return null;
    }
    result.failed += 1;
    return null;
  };

  let pendingAdded = false;
  const ordered = freshNotices.slice().sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
  for (const notice of ordered) {
    const payload = alertPayload(noticeAlertEmbed(notice), noticeAlertContent(notice));
    for (const subscription of subscriptions) {
      if (!matchesSubscription(subscription, notice)) continue;
      const response = await deliverTo(subscription, payload, { wait: true });
      if (!response) continue;
      result.notices += 1;
      if (!needsTimeFollowUp(notice) || !response.messageId) continue;
      let entry = pending.find((row) => String(row.noticeId) === String(notice.id));
      if (!entry) {
        entry = { noticeId: String(notice.id), memberId: notice.memberId || null, createdAt: Number(now), deliveries: [] };
        pending.push(entry);
      }
      entry.deliveries.push({
        guildId: String(subscription.guildId),
        channelId: String(subscription.channelId),
        webhookId: subscription.webhookId,
        webhookToken: subscription.webhookToken,
        messageId: String(response.messageId),
        mentionText: typeof response.mentionText === "string" ? response.mentionText : "",
      });
      pendingAdded = true;
    }
  }

  for (const row of starts) {
    const openedAt = row.live && row.live.openedAt ? Date.parse(row.live.openedAt) : NaN;
    if (Number.isFinite(openedAt) && now - openedAt > LIVE_ALERT_MAX_AGE_MS) continue;
    const payload = alertPayload(liveAlertEmbed(row, { now }));
    for (const subscription of subscriptions) {
      if (!allowsLiveAlert(subscription)) continue;
      if (subscription.memberId && subscription.memberId !== row.memberId) continue;
      if (await deliverTo(subscription, payload)) result.lives += 1;
    }
  }

  if (pendingChanged || pendingAdded) {
    await writeSnapshot(kv, KEY.pendingTimes, { items: pending, at: new Date(now).toISOString() });
  }

  // 새 글이 없으면 본 글 목록도 그대로라 다시 쓰지 않습니다(KV 쓰기 한도).
  if (freshNotices.length > 0) {
    await writeSnapshot(kv, KEY.notices, {
      ids: mergeSeenIds(noticeSnapshot.ids, freshNotices),
      at: new Date(now).toISOString(),
    });
  }
  if (status && !sameJson(liveSnapshot.live, next)) {
    await writeSnapshot(kv, KEY.live, { live: next, at: new Date(now).toISOString() });
  }

  return result;
}
