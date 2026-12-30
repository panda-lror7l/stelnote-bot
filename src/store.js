// KV 저장소 모양.
//   sub:{guildId}:{channelId}  이 채널의 알림 설정(웹훅 주소, 멤버 필터, 알림 종류 types, 무음 silent)
//   subs:all                   같은 설정들의 색인(목록 조회를 아끼려고 함께 둡니다)
//   snap:notices               마지막으로 본 카페 글 id 목록
//   snap:live                  생방송 중인 멤버와 방송 시작 시각
//   state:ready                첫 스냅샷을 찍었는지
//   state:last_watch           크론이 마지막으로 확인한 시각(10분에 한 번만 씁니다)
//   state:pending_time         회원 전용 공지 중 방송 시각을 기다리는 웹훅 메시지 목록(10분 뒤 정리)
//   state:official_ready       공식 공지사항 게시판 글을 처음 '이미 본 것'으로 적어 뒀는지
// KV 무료 한도(하루 쓰기 1,000회, 목록 조회 1,000회)를 아끼려고 스냅샷은 바뀔 때만,
// 구독 목록은 색인 한 번 읽기로 가져옵니다.

export const KEY = {
  ready: "state:ready",
  deliveryRecovery: "state:deliver_recovery",
  notices: "snap:notices",
  live: "snap:live",
  subs: "subs:all",
  lastWatch: "state:last_watch",
  pendingTimes: "state:pending_time",
  officialReady: "state:official_ready", // 구버전 구독의 최초 기준 시각으로만 사용
};

const SUB_PREFIX = "sub:";
const MAX_SEEN_IDS = 300;

// 알림 종류: all = 방송 시작 + 카페 공지, cafe = 카페 공지만, live = 방송 시작만,
// official = 스텔라이브 공식 공지사항 게시판만, cafe_official = 카페 공지 + 공식 공지, all_official = 전체 + 공식 공지
// 예전 구독처럼 값이 없거나 모르는 값이면 'all' 이고, 'all' 은 공식 공지를 받지 않습니다(공식 공지는 직접 고를 때만).
export const ALERT_TYPES = ["all", "cafe", "live", "official", "cafe_official", "all_official"];

export const ALERT_TYPE_FLAGS = {
  all: { cafe: true, live: true, official: false },
  cafe: { cafe: true, live: false, official: false },
  live: { cafe: false, live: true, official: false },
  official: { cafe: false, live: false, official: true },
  cafe_official: { cafe: true, live: false, official: true },
  all_official: { cafe: true, live: true, official: true },
};

/** 알림 종류를 정해진 값으로 다듬습니다. 예전 구독처럼 값이 없으면 'all'. */
export function normalizeTypes(value) {
  const text = String(value == null ? "" : value).trim().toLowerCase();
  return ALERT_TYPE_FLAGS[text] ? text : "all";
}

/** 이 알림 종류가 멤버 카페 글(카페 공지)을 받는지. */
export function includesCafeNotices(types) {
  return ALERT_TYPE_FLAGS[normalizeTypes(types)].cafe;
}

/** 이 알림 종류가 치지직 생방 시작 알림을 받는지. */
export function includesLiveAlerts(types) {
  return ALERT_TYPE_FLAGS[normalizeTypes(types)].live;
}

/** 이 알림 종류가 스텔라이브 공식 공지사항 게시판 글을 받는지. */
export function includesOfficialNotices(types) {
  return ALERT_TYPE_FLAGS[normalizeTypes(types)].official;
}

// 무음 설정: off = 알림 울림(기본), cafe = 카페 공지만 무음, all = 카페·생방 모두 무음
export const SILENT_MODES = ["off", "cafe", "all"];

/** 무음 설정을 'off' | 'cafe' | 'all' 로 다듬습니다. 예전 구독처럼 값이 없으면 'off'. */
export function normalizeSilent(value) {
  return value === "cafe" || value === "all" ? value : "off";
}

export function subscriptionKey(guildId, channelId) {
  return `${SUB_PREFIX}${guildId}:${channelId}`;
}

export async function getSubscription(kv, guildId, channelId) {
  const raw = await kv.get(subscriptionKey(guildId, channelId), "json");
  if (!raw?.channelId) return null;
  return (await withOfficialTime(kv, [raw]))[0];
}

function validTime(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
}

// 예전 구독만 읽을 때 보정합니다. 개별 키·색인에는 다음 설정 저장 때 함께 기록합니다.
async function withOfficialTime(kv, rows, now = Date.now()) {
  const legacy = (row) => includesOfficialNotices(row.types) && !validTime(row.officialEnabledAt);
  if (!rows.some(legacy)) return rows;
  let cutoff = await kv.get(KEY.officialReady);
  if (!validTime(cutoff)) {
    cutoff = new Date(now).toISOString();
    await kv.put(KEY.officialReady, cutoff);
  }
  return rows.map((row) => legacy(row) ? { ...row, officialEnabledAt: cutoff } : row);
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
    silent: normalizeSilent(subscription.silent),
    mentionType: normalizeMentionType(subscription.mentionType),
    mentionRoleId: "",
    mentionRoleName: "",
    mentionOwnerId: "",
    createdAt: subscription.createdAt || new Date().toISOString(),
  };
  if (includesOfficialNotices(record.types) && validTime(subscription.officialEnabledAt)) {
    record.officialEnabledAt = subscription.officialEnabledAt;
  }
  if (record.mentionType === "role" && subscription.mentionRoleId) {
    record.mentionRoleId = String(subscription.mentionRoleId);
    // `/서버현황` 이 다른 서버에 역할 이름을 보여 줄 수 있게 이름도 함께 둡니다(id 만으로는 읽을 수 없어서).
    record.mentionRoleName = String(subscription.mentionRoleName || "").slice(0, 100);
  }
  if (record.mentionType === "owner" && subscription.mentionOwnerId) record.mentionOwnerId = String(subscription.mentionOwnerId);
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

export async function listAllSubscriptions(kv, now = Date.now()) {
  return withOfficialTime(kv, (await readSubscriptionIndex(kv)).filter(isUsable), now);
}

export async function countSubscriptions(kv) {
  return (await readSubscriptionIndex(kv)).length;
}

// `/봇 공지받기` 로 정한 서버별 봇 공지 수신 상태 — 개인 봇의 `/모든서버공지` 가 이걸 보고 보낼지 정합니다.
//   { enabled: true,  guildId, channelId, webhookId, webhookToken, mentionType, mentionRoleId, mentionOwnerId, updatedAt }
//   { enabled: false, guildId, updatedAt }   ← '받지 않기'. 구독 채널이 걸려 있어도 이 서버로는 공지를 보내지 않습니다.
// 한 번도 정하지 않은 서버는 키가 없고, 그때는 예전처럼 구독 대표 채널로 보냅니다.
const BROADCAST_CHANNEL_PREFIX = "broadcast_channel:";

// 웹훅으로 공지를 보낼 때 함께 ping 할 대상.
export const MENTION_TYPES = ["none", "everyone", "here", "owner", "role"];

export function normalizeMentionType(value) {
  return MENTION_TYPES.includes(value) ? value : "none";
}

export function broadcastChannelKey(guildId) {
  return `${BROADCAST_CHANNEL_PREFIX}${guildId}`;
}

/** KV 에 저장된 한 줄을 상태 모양으로 다듬습니다. enabled 가 없던 예전 기록은 '받기'로 봅니다. */
function broadcastRow(raw, fallbackGuildId = "") {
  if (!raw || typeof raw !== "object") return null;
  const guildId = String(raw.guildId || fallbackGuildId || "");
  if (!guildId) return null;
  const updatedAt = String(raw.updatedAt || raw.createdAt || "");
  if (raw.enabled === false) {
    return {
      guildId,
      enabled: false,
      channelId: "",
      webhookId: "",
      webhookToken: "",
      mentionType: "none",
      mentionRoleId: "",
      mentionRoleName: "",
      mentionOwnerId: "",
      updatedAt,
    };
  }
  const channelId = String(raw.channelId || "");
  const webhookId = String(raw.webhookId || "");
  const webhookToken = String(raw.webhookToken || "");
  if (!channelId || !webhookId || !webhookToken) return null;
  // `멘션` 옵션이 생기기 전에 정한 기록은 멘션 값을 비워 둔 채로 돌려줍니다 — 발송할 때 기본값(서버장)을 씁니다.
  const hasMention = raw.mentionType !== undefined && raw.mentionType !== null;
  return {
    guildId,
    enabled: true,
    channelId,
    webhookId,
    webhookToken,
    mentionType: hasMention ? normalizeMentionType(raw.mentionType) : undefined,
    mentionRoleId: String(raw.mentionRoleId || ""),
    mentionRoleName: String(raw.mentionRoleName || ""),
    mentionOwnerId: String(raw.mentionOwnerId || ""),
    updatedAt,
  };
}

/** 서버의 공지 수신 상태. `/봇 공지받기` 를 아직 한 번도 안 썼으면 null. */
export async function getBroadcastState(kv, guildId) {
  return broadcastRow(await kv.get(broadcastChannelKey(guildId), "json"), guildId);
}

/** 서버에 정해 둔 공지 전용 채널. 없거나 '받지 않기'면 null. */
export async function getBroadcastChannel(kv, guildId) {
  const state = await getBroadcastState(kv, guildId);
  return state && state.enabled ? state : null;
}

/** '받기'면 채널·웹훅·멘션 설정을, '받지 않기'면 서버 id 만 남겨 저장합니다. */
export async function saveBroadcastChannel(kv, record) {
  const row = {
    guildId: String(record.guildId),
    enabled: record.enabled !== false,
    updatedAt: record.updatedAt || new Date().toISOString(),
  };
  if (row.enabled) {
    row.channelId = String(record.channelId || "");
    row.webhookId = String(record.webhookId || "");
    row.webhookToken = String(record.webhookToken || "");
    if (!row.channelId || !row.webhookId || !row.webhookToken) {
      throw new Error("broadcast_channel_requires_webhook");
    }
    // 멘션을 고르지 않은 설정은 값을 비워 둡니다 — 발송할 때 기본값(서버장)을 씁니다.
    if (record.mentionType !== undefined && record.mentionType !== null) {
      row.mentionType = normalizeMentionType(record.mentionType);
      row.mentionRoleId = row.mentionType === "role" ? String(record.mentionRoleId || "") : "";
      row.mentionRoleName = row.mentionType === "role" ? String(record.mentionRoleName || "").slice(0, 100) : "";
      row.mentionOwnerId = row.mentionType === "owner" ? String(record.mentionOwnerId || "") : "";
    }
  }
  await kv.put(broadcastChannelKey(row.guildId), JSON.stringify(row));
  return row;
}

export async function deleteBroadcastChannel(kv, guildId) {
  const key = broadcastChannelKey(guildId);
  const existing = await kv.get(key, "json");
  await kv.delete(key);
  return Boolean(existing);
}

/** 모든 서버의 공지 수신 상태(받기·받지 않기 모두) — `/모든서버공지` 가 보낼 곳과 뺄 곳을 가릅니다. */
export async function listBroadcastStates(kv) {
  const rows = [];
  for (const key of await listByPrefix(kv, BROADCAST_CHANNEL_PREFIX)) {
    const fallbackGuildId = key.slice(BROADCAST_CHANNEL_PREFIX.length);
    const row = broadcastRow(await kv.get(key, "json"), fallbackGuildId);
    if (row) rows.push(row);
  }
  return rows;
}

/** 모든 서버의 공지 전용 채널(받기 상태만) — 구독 대표 채널보다 우선합니다. */
export async function listBroadcastChannels(kv) {
  return (await listBroadcastStates(kv)).filter((row) => row.enabled);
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
