// KV 저장소 모양.
//   sub:{guildId}:{channelId}  이 채널의 알림 설정(웹훅 주소, 멤버 필터, 알림 종류 types)
//   subs:all                   같은 설정들의 색인(목록 조회를 아끼려고 함께 둡니다)
//   snap:notices               마지막으로 본 카페 글 id 목록
//   snap:live                  생방송 중인 멤버와 방송 시작 시각
//   state:ready                첫 스냅샷을 찍었는지
//   state:last_watch           크론이 마지막으로 확인한 시각(10분에 한 번만 씁니다)
//   state:pending_time         회원 전용 공지 중 방송 시각을 기다리는 웹훅 메시지 목록(30분 뒤 정리)
// KV 무료 한도(하루 쓰기 1,000회, 목록 조회 1,000회)를 아끼려고 스냅샷은 바뀔 때만,
// 구독 목록은 색인 한 번 읽기로 가져옵니다.

export const KEY = {
  ready: "state:ready",
  notices: "snap:notices",
  live: "snap:live",
  subs: "subs:all",
  lastWatch: "state:last_watch",
  pendingTimes: "state:pending_time",
};

const SUB_PREFIX = "sub:";
const MAX_SEEN_IDS = 300;

// 알림 종류: all = 방송 시작 + 카페 공지, cafe = 카페 공지만, live = 방송 시작만
export const ALERT_TYPES = ["all", "cafe", "live"];

/** 알림 종류를 'all' | 'cafe' | 'live' 로 다듬습니다. 예전 구독처럼 값이 없으면 'all'. */
export function normalizeTypes(value) {
  return value === "cafe" || value === "live" ? value : "all";
}

export function subscriptionKey(guildId, channelId) {
  return `${SUB_PREFIX}${guildId}:${channelId}`;
}

export async function getSubscription(kv, guildId, channelId) {
  const raw = await kv.get(subscriptionKey(guildId, channelId), "json");
  return raw && raw.channelId ? raw : null;
}

function isUsable(value) {
  return Boolean(value && value.webhookId && value.webhookToken);
}

function sameSlot(subscription, guildId, channelId) {
  return (
    String(subscription && subscription.guildId) === String(guildId) &&
    String(subscription && subscription.channelId) === String(channelId)
  );
}

function sortSubscriptions(subs) {
  return subs
    .slice()
    .sort((a, b) => `${a.guildId}:${a.channelId}`.localeCompare(`${b.guildId}:${b.channelId}`));
}

async function writeSubscriptionIndex(kv, subs) {
  await kv.put(KEY.subs, JSON.stringify({ subscriptions: sortSubscriptions(subs), at: new Date().toISOString() }));
}

/** 색인을 읽습니다. 색인이 아직 없으면 sub:* 키에서 한 번만 훑어 만들어 둡니다. */
export async function readSubscriptionIndex(kv) {
  const index = await kv.get(KEY.subs, "json");
  if (index && Array.isArray(index.subscriptions)) return index.subscriptions;
  const legacy = [];
  for (const key of await listByPrefix(kv, SUB_PREFIX)) {
    const value = await kv.get(key, "json");
    if (isUsable(value)) legacy.push(value);
  }
  await writeSubscriptionIndex(kv, legacy);
  return sortSubscriptions(legacy);
}

export async function saveSubscription(kv, subscription) {
  const record = {
    guildId: String(subscription.guildId),
    channelId: String(subscription.channelId),
    webhookId: String(subscription.webhookId),
    webhookToken: String(subscription.webhookToken),
    memberId: subscription.memberId ? String(subscription.memberId) : null,
    importantOnly: Boolean(subscription.importantOnly),
    types: normalizeTypes(subscription.types),
    createdAt: subscription.createdAt || new Date().toISOString(),
  };
  await kv.put(subscriptionKey(record.guildId, record.channelId), JSON.stringify(record));
  const current = await readSubscriptionIndex(kv);
  const next = current.filter((row) => !sameSlot(row, record.guildId, record.channelId));
  next.push(record);
  await writeSubscriptionIndex(kv, next);
  return record;
}

export async function deleteSubscription(kv, guildId, channelId) {
  await kv.delete(subscriptionKey(guildId, channelId));
  const current = await readSubscriptionIndex(kv);
  const next = current.filter((row) => !sameSlot(row, guildId, channelId));
  if (next.length !== current.length) await writeSubscriptionIndex(kv, next);
}

async function listByPrefix(kv, prefix) {
  const rows = [];
  let cursor = undefined;
  for (let guard = 0; guard < 20; guard += 1) {
    const page = await kv.list({ prefix, cursor });
    for (const key of page.keys || []) rows.push(key.name);
    if (page.list_complete !== false) break;
    cursor = page.cursor;
  }
  return rows;
}

export async function listGuildSubscriptions(kv, guildId) {
  return (await readSubscriptionIndex(kv))
    .filter((row) => String(row.guildId) === String(guildId) && row.webhookId)
    .sort((a, b) => String(a.channelId).localeCompare(String(b.channelId)));
}

export async function listAllSubscriptions(kv) {
  return (await readSubscriptionIndex(kv)).filter(isUsable);
}

export async function countSubscriptions(kv) {
  return (await readSubscriptionIndex(kv)).length;
}

// `/봇 공지받기` 로 정한 서버별 공지 전용 채널(웹훅) — 개인 봇의 `/모든서버공지` 가 최우선으로 보냅니다.
const BROADCAST_CHANNEL_PREFIX = "broadcast_channel:";

export function broadcastChannelKey(guildId) {
  return `${BROADCAST_CHANNEL_PREFIX}${guildId}`;
}

/** 서버에 정해 둔 공지 전용 채널. 없거나 깨졌으면 null. */
export async function getBroadcastChannel(kv, guildId) {
  const raw = await kv.get(broadcastChannelKey(guildId), "json");
  if (!raw || typeof raw !== "object") return null;
  const channelId = String(raw.channelId || "");
  const webhookId = String(raw.webhookId || "");
  const webhookToken = String(raw.webhookToken || "");
  if (!channelId || !webhookId || !webhookToken) return null;
  return {
    guildId: String(raw.guildId || guildId),
    channelId,
    webhookId,
    webhookToken,
    updatedAt: String(raw.updatedAt || raw.createdAt || ""),
  };
}

export async function saveBroadcastChannel(kv, record) {
  const row = {
    guildId: String(record.guildId),
    channelId: String(record.channelId),
    webhookId: String(record.webhookId),
    webhookToken: String(record.webhookToken),
    updatedAt: record.updatedAt || new Date().toISOString(),
  };
  await kv.put(broadcastChannelKey(row.guildId), JSON.stringify(row));
  return row;
}

export async function deleteBroadcastChannel(kv, guildId) {
  const key = broadcastChannelKey(guildId);
  const existing = await kv.get(key, "json");
  await kv.delete(key);
  return Boolean(existing);
}

/** 모든 서버의 공지 전용 채널 — `/모든서버공지` 가 서버별 대표 채널을 고를 때 읽습니다. */
export async function listBroadcastChannels(kv) {
  const rows = [];
  for (const key of await listByPrefix(kv, BROADCAST_CHANNEL_PREFIX)) {
    const value = await kv.get(key, "json");
    if (!value || typeof value !== "object") continue;
    if (!value.guildId || !value.channelId || !value.webhookId || !value.webhookToken) continue;
    rows.push({
      guildId: String(value.guildId),
      channelId: String(value.channelId),
      webhookId: String(value.webhookId),
      webhookToken: String(value.webhookToken),
      updatedAt: String(value.updatedAt || value.createdAt || ""),
    });
  }
  return rows;
}

export async function readSnapshot(kv, key) {
  return (await kv.get(key, "json")) || null;
}

export async function writeSnapshot(kv, key, value) {
  await kv.put(key, JSON.stringify(value));
}

/** 본 글 id 를 합쳐 최근 것만 남깁니다. */
export function mergeSeenIds(previous, notices, limit = MAX_SEEN_IDS) {
  const ids = Array.isArray(previous) ? previous.slice() : [];
  const known = new Set(ids);
  for (const notice of notices) {
    const id = String(notice.id);
    if (known.has(id)) continue;
    known.add(id);
    ids.push(id);
  }
  return ids.slice(-limit);
}
