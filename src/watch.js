// Cron 으로 도는 감시 — 새 카페 글과 새 생방송을 찾아 등록된 웹훅으로 보냅니다.
// 무료 한도를 아끼려고, 구독이 없으면 스냅샷만 준비하고 곧바로 끝냅니다.

import { getNotices, getOfficialNotices, getStatus } from "./api.js";
import { mentionPayload } from "./broadcast.js";
import { LOGO_URL, WEBHOOK_NAME, isOfficialNotice } from "./config.js";
import { API_BASE, editWebhookMessage, executeWebhook } from "./discord.js";
import { liveAlertEmbed, noticeAlertContent, noticeAlertEmbed } from "./embeds.js";
import { truncate } from "./format.js";
import { noticeTimeLabel } from "./noticeTime.js";
import {
  KEY,
  deleteSubscription,
  includesCafeNotices,
  includesLiveAlerts,
  includesOfficialNotices,
  listAllSubscriptions,
  mergeSeenIds,
  normalizeSilent,
  normalizeTypes,
  readSnapshot,
  writeSnapshot,
} from "./store.js";

const NOTICE_LIMIT = 20;
const NOTICE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 하루 넘은 글은 늦게라도 알리지 않습니다
const LIVE_ALERT_MAX_AGE_MS = 2 * 60 * 60 * 1000; // 이미 두 시간 넘게 켜져 있던 방송은 조용히 기록만
// 크론이 살아 있다는 표시(state:last_watch)는 이 간격으로만 씁니다 — 1분마다 쓰면 KV 쓰기 한도를 넘습니다.
const LAST_WATCH_EVERY_MS = 10 * 60 * 1000;
// 회원 전용 글은 StelLight 오늘 일정이 몇 분 뒤에 올라올 수 있어, 그동안 보낸 메시지 제목을 채워 넣으려고 10분까지 기다립니다.
const PENDING_TIME_TTL_MS = 10 * 60 * 1000;
// 디스코드 메시지 플래그 — 소리·푸시 알림 없이 조용히 도착하게 합니다(SUPPRESS_NOTIFICATIONS).
export const SUPPRESS_NOTIFICATIONS = 4096;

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

/** 구독 조건(알림 종류·멤버·중요만)에 카페 글이 맞는지.
 *  스텔라이브 공식 공지사항 게시판 글은 공식 공지를 포함한 종류를 직접 고른 구독에만 갑니다
 *  (예전 '전체' 구독이 공식 공지를 갑자기 받지 않게). */
export function matchesSubscription(subscription, notice) {
  const types = normalizeTypes(subscription.types);
  if (isOfficialNotice(notice)) {
    if (!includesOfficialNotices(types)) return false;
  } else {
    if (!includesCafeNotices(types)) return false;
    if (subscription.memberId && subscription.memberId !== notice.memberId) return false;
  }
  if (subscription.importantOnly && !notice.isImportant) return false;
  return true;
}

/** 구독의 알림 종류가 방송 시작 알림을 받는지. 'cafe'·'official' 은 받지 않습니다. */
export function allowsLiveAlert(subscription) {
  return includesLiveAlerts(subscription && subscription.types);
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

  await writeSnapshot(kv, KEY.notices, {
    ids: mergeSeenIds([], data.notices),
    at: new Date(now).toISOString(),
  });
  await writeSnapshot(kv, KEY.live, { live, at: new Date(now).toISOString() });
  await kv.put(KEY.ready, new Date(now).toISOString());
  return true;
}

/**
 * 스텔라이브 공식 공지사항 옵션을 처음 켜는 순간, 지금 문어 있는 공식 공지 id 를 '이미 본 것'으로 적어 둡니다.
 * 이렇게 해 두면 옵션을 켜자마자 지난 공지가 한꺼번에 오지 않고, 켠 뒤 새로 올라온 글부터 알립니다.
 */
export async function seedOfficialNotices(env, { fetchImpl = fetch, now = Date.now() } = {}) {
  const kv = env && env.STELNOTE_KV;
  if (!kv) return false;
  if (await kv.get(KEY.officialReady)) return false;
  let data = null;
  try {
    data = await getOfficialNotices(env, { limit: NOTICE_LIMIT }, { fetchImpl });
  } catch {
    data = null; // 못 불러오면 다음 크론이 조용히 기록합니다.
  }
  if (!data) return false;
  const snapshot = (await readSnapshot(kv, KEY.notices)) || {};
  const ids = mergeSeenIds(snapshot.ids, data.notices);
  await writeSnapshot(kv, KEY.notices, { ids, at: new Date(now).toISOString() });
  await kv.put(KEY.officialReady, new Date(now).toISOString());
  return true;
}

/** 구독의 무음 설정에 맞춰 알림 억제 플래그를 붙입니다. kind 는 "cafe" 또는 "live".
 *  off = 그대로, cafe = 카페 공지 알림만 무음, all = 카페·생방 모두 무음.
 *  늦게 PATCH 할 때는 이 함수를 쓰지 않아 기존 수정 동작과 같게 둡니다. */
export function withSilent(payload, subscription, kind = "cafe") {
  const silent = normalizeSilent(subscription && subscription.silent);
  const muted = silent === "all" || (silent === "cafe" && kind === "cafe");
  if (!muted) return payload;
  return { ...payload, flags: (Number(payload && payload.flags) || 0) | SUPPRESS_NOTIFICATIONS };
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

/** 회원 전용 글인데 발송 시점에는 아직 방송 시각을 못 읽은 글인지.
 *  공식 공지사항 글의 시각은 행사·이벤트 시각일 수 있어 방송 시각으로 채우지 않고 기다리지도 않습니다. */
export function needsTimeFollowUp(notice) {
  if (!notice) return false;
  if (isOfficialNotice(notice)) return false;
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

  let notices = null;
  try {
    notices = await getNotices(env, { limit: NOTICE_LIMIT }, { fetchImpl });
  } catch {
    notices = null;
  }

  // 스텔라이브 공식 공지사항 게시판은 이걸 받기로 고른 구독이 있을 때만 부릅니다(API·KV 호출 절약).
  const wantsOfficial = subscriptions.some((subscription) => includesOfficialNotices(subscription.types));
  let officialNotices = null;
  if (wantsOfficial) {
    try {
      officialNotices = await getOfficialNotices(env, { limit: NOTICE_LIMIT }, { fetchImpl });
    } catch {
      officialNotices = null;
    }
  }

  let status = null;
  try {
    status = await getStatus(env, { fetchImpl });
  } catch {
    status = null;
  }

  if (!notices && !status && !officialNotices) return { skipped: "api-down" };

  const memberFresh = notices ? findNewNotices(notices.notices, noticeSnapshot.ids, { now }) : [];
  // 공식 공지도 같은 스냅샷 id 목록으로 중복을 가립니다(네이버 카페 글 id 는 게시판이 달라도 서로 겹치지 않습니다).
  // 처음 켴 때는 지난 공지를 보내지 않고 조용히 기록만 합니다.
  const officialRows = officialNotices ? officialNotices.notices : [];
  let officialFresh = [];
  let officialSeed = [];
  let officialReadyFlag = false;
  if (wantsOfficial && officialNotices) {
    officialReadyFlag = Boolean(await kv.get(KEY.officialReady));
    if (officialReadyFlag) officialFresh = findNewNotices(officialRows, noticeSnapshot.ids, { now });
    else officialSeed = officialRows;
  }
  const freshNotices = [...memberFresh, ...officialFresh];
  const liveRows = status ? status.members : [];
  const { starts, next } = findLiveStarts(liveRows, liveSnapshot.live);

  for (const failure of status?.failures || []) {
    if (failure.kind !== "live") continue;
    const id = failure.memberId;
    if (liveSnapshot.live?.[id]) next[id] = liveSnapshot.live[id];
  }

  if (!ready) {
    await writeSnapshot(kv, KEY.notices, {
      ids: mergeSeenIds(noticeSnapshot.ids, [...memberFresh, ...(wantsOfficial && officialNotices ? officialRows : [])]),
      at: new Date(now).toISOString(),
    });
    if (wantsOfficial && officialNotices && !officialReadyFlag) {
      await kv.put(KEY.officialReady, new Date(now).toISOString());
    }
    await writeSnapshot(kv, KEY.live, { live: next, at: new Date(now).toISOString() });
    await kv.put(KEY.ready, new Date(now).toISOString());
    return { seeded: true, notices: freshNotices.length, lives: starts.length };
  }

  const result = { notices: 0, lives: 0, failed: 0, removed: 0, patched: 0 };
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
      const age = Number(now) - Number(entry.createdAt);
      if (!Number.isFinite(age) || age > PENDING_TIME_TTL_MS) {
        pendingChanged = true;
        continue;
      }
      const updated = noticeById.get(String(entry.noticeId));
      if (!updated || !noticeTimeLabel(updated)) {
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
      if (stillWaiting.length !== entry.deliveries.length) pendingChanged = true;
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
    const { kind = "cafe", ...deliverOptions } = options;
    const sendable = withSilent(withMention(payload, subscription, ownerId), subscription, kind);
    let response;
    try {
      response = await deliver({ subscription, payload: sendable, fetchImpl, ...deliverOptions });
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
      const response = await deliverTo(subscription, payload, { wait: true, kind: "cafe" });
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
      if (await deliverTo(subscription, payload, { kind: "live" })) result.lives += 1;
    }
  }

  if (pendingChanged || pendingAdded) {
    await writeSnapshot(kv, KEY.pendingTimes, { items: pending, at: new Date(now).toISOString() });
  }

  // 새 글이 없으면 본 글 목록도 그대로라 다시 쓰지 않습니다(KV 쓰기 한도).
  // 공식 공지를 처음 켴 때 본 id 들(officialSeed)도 함께 기록합니다.
  const snapshotAdd = [...freshNotices, ...officialSeed];
  if (snapshotAdd.length > 0) {
    await writeSnapshot(kv, KEY.notices, {
      ids: mergeSeenIds(noticeSnapshot.ids, snapshotAdd),
      at: new Date(now).toISOString(),
    });
  }
  if (wantsOfficial && officialNotices && !officialReadyFlag) {
    await kv.put(KEY.officialReady, new Date(now).toISOString());
  }
  if (status && !sameJson(liveSnapshot.live, next)) {
    await writeSnapshot(kv, KEY.live, { live: next, at: new Date(now).toISOString() });
  }

  return result;
}
