// Cron 으로 도는 감시 — 새 카페 글과 새 생방송을 찾아 등록된 웹훅으로 보냅니다.
// 무료 한도를 아끼려고, 구독이 없으면 스냅샷만 준비하고 곧바로 끝냅니다.

import { getNotices, getStatus } from "./api.js";
import { executeWebhook } from "./discord.js";
import { liveAlertEmbed, noticeAlertEmbed } from "./embeds.js";
import {
  KEY,
  deleteSubscription,
  listAllSubscriptions,
  mergeSeenIds,
  readSnapshot,
  writeSnapshot,
} from "./store.js";

const NOTICE_LIMIT = 20;
const NOTICE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 하루 넘은 글은 늦게라도 알리지 않습니다
const LIVE_ALERT_MAX_AGE_MS = 2 * 60 * 60 * 1000; // 이미 두 시간 넘게 켜져 있던 방송은 조용히 기록만
// 크론이 살아 있다는 표시(state:last_watch)는 이 간격으로만 씁니다 — 1분마다 쓰면 KV 쓰기 한도를 넘습니다.
const LAST_WATCH_EVERY_MS = 10 * 60 * 1000;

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

/** 구독 조건(멤버·중요만)에 이 글이 맞는지. */
export function matchesSubscription(subscription, notice) {
  if (subscription.memberId && subscription.memberId !== notice.memberId) return false;
  if (subscription.importantOnly && !notice.isImportant) return false;
  return true;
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

async function defaultDeliver({ subscription, payload, fetchImpl }) {
  return executeWebhook({
    webhookId: subscription.webhookId,
    webhookToken: subscription.webhookToken,
    payload,
    fetchImpl,
  });
}

export async function runWatch({ env, fetchImpl = fetch, now = Date.now(), deliver = defaultDeliver }) {
  const kv = env && env.STELNOTE_KV;
  if (!kv) return { skipped: "no-kv" };

  const subscriptions = await listAllSubscriptions(kv);
  if (!subscriptions.length) {
    const seeded = await ensureSnapshot(env, { fetchImpl, now });
    await touchLastWatch(kv, { now, api: seeded ? "ok" : "idle" }).catch(() => {});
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

  let status = null;
  try {
    status = await getStatus(env, { fetchImpl });
  } catch {
    status = null;
  }

  if (!notices && !status) {
    await touchLastWatch(kv, { now, api: "down" }).catch(() => {});
    return { skipped: "api-down" };
  }

  const freshNotices = notices ? findNewNotices(notices.notices, noticeSnapshot.ids, { now }) : [];
  const { starts, next } = findLiveStarts(status ? status.members : [], liveSnapshot.live);

  if (!ready) {
    await writeSnapshot(kv, KEY.notices, {
      ids: mergeSeenIds(noticeSnapshot.ids, freshNotices),
      at: new Date(now).toISOString(),
    });
    await writeSnapshot(kv, KEY.live, { live: next, at: new Date(now).toISOString() });
    await kv.put(KEY.ready, new Date(now).toISOString());
    await touchLastWatch(kv, {
      now,
      api: notices && status ? "ok" : "partial",
      notices: freshNotices.length,
      lives: starts.length,
    }).catch(() => {});
    return { seeded: true, notices: freshNotices.length, lives: starts.length };
  }

  const result = { notices: 0, lives: 0, failed: 0, removed: 0 };
  const dead = new Set();

  const deliverTo = async (subscription, payload) => {
    const id = `${subscription.guildId}:${subscription.channelId}`;
    if (dead.has(id)) return false;
    let response;
    try {
      response = await deliver({ subscription, payload, fetchImpl });
    } catch {
      result.failed += 1;
      return false;
    }
    if (response && response.ok) return true;
    const status = response ? response.status : 0;
    if (status === 404 || status === 401 || status === 403) {
      // 채널이 사라졌거나 웹훅이 지워졌습니다 — 구독을 정리합니다.
      dead.add(id);
      await deleteSubscription(kv, subscription.guildId, subscription.channelId).catch(() => {});
      result.removed += 1;
      return false;
    }
    result.failed += 1;
    return false;
  };

  const ordered = freshNotices.slice().sort((a, b) => (a.timestampMs || 0) - (b.timestampMs || 0));
  for (const notice of ordered) {
    const payload = { embeds: [noticeAlertEmbed(notice)] };
    for (const subscription of subscriptions) {
      if (!matchesSubscription(subscription, notice)) continue;
      if (await deliverTo(subscription, payload)) result.notices += 1;
    }
  }

  for (const row of starts) {
    const openedAt = row.live && row.live.openedAt ? Date.parse(row.live.openedAt) : NaN;
    if (Number.isFinite(openedAt) && now - openedAt > LIVE_ALERT_MAX_AGE_MS) continue;
    const payload = { embeds: [liveAlertEmbed(row, { now })] };
    for (const subscription of subscriptions) {
      if (subscription.memberId && subscription.memberId !== row.memberId) continue;
      if (await deliverTo(subscription, payload)) result.lives += 1;
    }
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

  await touchLastWatch(kv, {
    now,
    api: notices && status ? "ok" : "partial",
    notices: freshNotices.length,
    lives: starts.length,
  }).catch(() => {});

  return result;
}
