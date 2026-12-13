// KV 저장소 모양.
//   sub:{guildId}:{channelId}  이 채널의 알림 설정(웹훅 주소와 멤버 필터)
//   snap:notices               마지막으로 본 카페 글 id 목록
//   snap:live                  생방송 중인 멤버와 방송 시작 시각
//   state:ready                첫 스냅샷을 찍었는지
// KV 무료 한도(하루 쓰기 1,000회)를 아끼려고 스냅샷은 내용이 바뀔 때만 씁니다.

export const KEY = {
  ready: "state:ready",
  notices: "snap:notices",
  live: "snap:live",
};

const SUB_PREFIX = "sub:";
const MAX_SEEN_IDS = 300;

export function subscriptionKey(guildId, channelId) {
  return `${SUB_PREFIX}${guildId}:${channelId}`;
}

export async function getSubscription(kv, guildId, channelId) {
  const raw = await kv.get(subscriptionKey(guildId, channelId), "json");
  return raw && raw.channelId ? raw : null;
}

export async function saveSubscription(kv, subscription) {
  const record = {
    guildId: String(subscription.guildId),
    channelId: String(subscription.channelId),
    webhookId: String(subscription.webhookId),
    webhookToken: String(subscription.webhookToken),
    memberId: subscription.memberId ? String(subscription.memberId) : null,
    importantOnly: Boolean(subscription.importantOnly),
    createdAt: subscription.createdAt || new Date().toISOString(),
  };
  await kv.put(subscriptionKey(record.guildId, record.channelId), JSON.stringify(record));
  return record;
}

export async function deleteSubscription(kv, guildId, channelId) {
  await kv.delete(subscriptionKey(guildId, channelId));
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
  const keys = await listByPrefix(kv, `${SUB_PREFIX}${guildId}:`);
  const subs = [];
  for (const key of keys) {
    const value = await kv.get(key, "json");
    if (value && value.webhookId) subs.push(value);
  }
  return subs.sort((a, b) => String(a.channelId).localeCompare(String(b.channelId)));
}

export async function listAllSubscriptions(kv) {
  const keys = await listByPrefix(kv, SUB_PREFIX);
  const subs = [];
  for (const key of keys) {
    const value = await kv.get(key, "json");
    if (value && value.webhookId && value.webhookToken) subs.push(value);
  }
  return subs;
}

export async function countSubscriptions(kv) {
  return (await listByPrefix(kv, SUB_PREFIX)).length;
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
