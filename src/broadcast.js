// 공지 브로드캐스트 — 개인 봇(`panda#5158`)의 `/모든서버공지` 가 부르는 곳입니다.
//   POST /api/broadcast
//   헤더 x-broadcast-secret  =  시크릿 BROADCAST_SECRET 과 같아야 통과합니다.
//   본문 { title?, content, authorName?, color?, dryRun? }
//
// KV 의 subs:all 색인에 등록된 구독 채널(웹훅)로 같은 임베드를 순서대로 쏩니다.
// 한 서버(길드)에 알림 채널이 여러 개 걸려 있어도(멤버별 알림 채널 등) 공지는
// 서버당 대표 1개 채널에만 보냅니다 — 그 서버에서 가장 먼저 알림을 건 채널.
// `/봇 공지받기` 로 '받지 않기'를 고른 서버는 구독 채널이 있어도 아예 빼고,
// '받기'를 고른 서버는 그 채널로 보내면서 `멘션` 설정대로 @everyone·@here·서버장·역할을 함께 ping 합니다.
// 아직 `/봇 공지받기` 를 안 쓴 서버는 기본으로 서버장을 ping 합니다(공지를 놓치지 않게).
// 한 채널이 실패해도 나머지는 그대로 보내고, 실패 건수만 세어 돌려줍니다.

import { LOGO_URL, WEBHOOK_NAME } from "./config.js";
import { broadcastEmbed } from "./embeds.js";
import { API_BASE, executeWebhook } from "./discord.js";
import { listAllSubscriptions, listBroadcastStates, normalizeMentionType } from "./store.js";
import { jsonHeaders } from "./security.js";

export const BROADCAST_PATH = "/api/broadcast";
export const DEFAULT_TITLE = "📢 스텔노트 알림 봇 안내";
export const DEFAULT_COLOR = 0xa9e5ff;
export const MAX_CONTENT = 4000;
export const SEND_GAP_MS = 50;

const JSON_HEADERS = jsonHeaders({
  "content-type": "application/json; charset=utf-8",
});

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 앞에서부터 하나씩만 맞는 값을 걸러 내는 비교(비교 시간으로 값을 짐작하지 못하게). */
export function safeEqual(a, b) {
  const left = String(a == null ? "" : a);
  const right = String(b == null ? "" : b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

/** "#a9e5ff" · "a9e5ff" · 11134975 을 디스코드 색 숫자로. 못 읽으면 기본 색. */
export function parseColor(value, fallback = DEFAULT_COLOR) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const n = Math.floor(value);
    return n >= 0 && n <= 0xffffff ? n : fallback;
  }
  const text = String(value == null ? "" : value).trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(text)) return parseInt(text, 16);
  return fallback;
}

/** 같은 웹훅이 색인에 두 번 들어 있어도 한 번만 보냅니다. */
export function uniqueTargets(subscriptions) {
  const seen = new Set();
  const rows = [];
  for (const sub of Array.isArray(subscriptions) ? subscriptions : []) {
    if (!sub || !sub.webhookId || !sub.webhookToken) continue;
    const key = `${sub.webhookId}:${sub.webhookToken}`;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      guildId: sub.guildId ? String(sub.guildId) : "",
      channelId: sub.channelId ? String(sub.channelId) : "",
      webhookId: String(sub.webhookId),
      webhookToken: String(sub.webhookToken),
      // 멘션 설정은 보내기에는 안 쓰지만 `/서버현황` 이 채널별로 보여 줍니다.
      mentionType: sub.mentionType,
      mentionRoleId: sub.mentionRoleId ? String(sub.mentionRoleId) : "",
      mentionRoleName: sub.mentionRoleName ? String(sub.mentionRoleName) : "",
      mentionOwnerId: sub.mentionOwnerId ? String(sub.mentionOwnerId) : "",
      createdAt: sub.createdAt ? String(sub.createdAt) : "",
    });
  }
  return rows;
}

/** 채널 id 를 숫자로 견줍니다(스노플레이크는 64비트라 BigInt 로). 숫자가 아니면 문자열 비교. */
function compareChannelId(a, b) {
  const left = String(a || "");
  const right = String(b || "");
  if (/^\d+$/.test(left) && /^\d+$/.test(right)) {
    const x = BigInt(left);
    const y = BigInt(right);
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return left.localeCompare(right);
}

/** 같은 서버의 두 채널 중 어느 쪽이 먼저 알림을 걸었는지(createdAt 오름차순, 같으면 channelId 순). */
function isEarlierTarget(candidate, current) {
  const ca = candidate.createdAt || "";
  const cb = current.createdAt || "";
  if (ca !== cb) return ca < cb;
  return compareChannelId(candidate.channelId, current.channelId) < 0;
}

/** Set·Map·배열·객체 어느 쪽으로 넘겨도 서버 id 집합으로 바꿉니다(테스트·호출 편의). */
function guildSet(value) {
  if (!value) return new Set();
  if (value instanceof Set) return new Set([...value].map(String));
  if (value instanceof Map) return new Set([...value.keys()].map(String));
  if (Array.isArray(value)) return new Set(value.map(String));
  if (typeof value === "object") return new Set(Object.keys(value).filter((key) => value[key]).map(String));
  return new Set();
}

/**
 * 서버(guildId)마다 공지를 받을 대표 채널을 하나만 고릅니다.
 *  · `/봇 공지받기` 로 '받지 않기'를 고른 서버는 구독 채널이 있어도 통째로 빠집니다.
 *  · `/봇 공지받기` 로 공지 전용 채널을 정해 둔 서버는 그 채널이 최우선입니다.
 *  · 정하지 않은 서버는 가장 먼저 알림을 걸어 둔 채널(createdAt 오름차순, 같거나 없으면 channelId 순)을 남깁니다.
 *  · guildId 가 없는 대상(웹훅 DM 등)은 합치지 않고 그대로 둡니다.
 * @param {Array} targets 구독 채널(웹훅) 목록
 * @param {Object|Map} designated `guildId` → 공지 전용 채널({ guildId, channelId, webhookId, webhookToken, mentionType, ... })
 * @param {Set|Array|Object|Map} muted 공지를 받지 않기로 한 `guildId` 집합
 */
export function onePerGuild(targets, designated = {}, muted = new Set()) {
  const preferred = designated instanceof Map ? Object.fromEntries(designated) : designated && typeof designated === "object" ? designated : {};
  const mutedGuilds = guildSet(muted);
  const picked = new Map();
  const loose = [];
  for (const target of Array.isArray(targets) ? targets : []) {
    if (!target.guildId) {
      loose.push(target);
      continue;
    }
    if (mutedGuilds.has(String(target.guildId))) continue; // '받지 않기' — 구독 채널이 있어도 보내지 않습니다.
    if (preferred[target.guildId]) continue; // 공지 전용 채널이 있으면 구독 채널은 건너뜁니다.
    const current = picked.get(target.guildId);
    if (!current || isEarlierTarget(target, current)) picked.set(target.guildId, target);
  }
  for (const [guildId, row] of Object.entries(preferred)) {
    if (!guildId || !row || !row.channelId || !row.webhookId || !row.webhookToken) continue;
    if (mutedGuilds.has(String(guildId))) continue;
    picked.set(guildId, {
      guildId: String(guildId),
      channelId: String(row.channelId),
      webhookId: String(row.webhookId),
      webhookToken: String(row.webhookToken),
      mentionType: row.mentionType,
      mentionRoleId: row.mentionRoleId || "",
      mentionRoleName: row.mentionRoleName || "",
      mentionOwnerId: row.mentionOwnerId || "",
      createdAt: String(row.createdAt || row.updatedAt || ""),
    });
  }
  return [...picked.values(), ...loose];
}

/**
 * 웹훅 본문에 함께 넣을 멘션. `allowed_mentions` 를 꼭 적어야 @everyone·@here·역할 ping 이 실제로 갑니다.
 * @returns {{content: string, allowed_mentions: Object}|null} 멘션을 안 쓰면 null(임베드만).
 */
export function mentionPayload({ mentionType, mentionRoleId, mentionOwnerId } = {}, ownerId = "") {
  if (mentionType === "everyone") return { content: "@everyone", allowed_mentions: { parse: ["everyone"] } };
  if (mentionType === "here") return { content: "@here", allowed_mentions: { parse: ["everyone"] } };
  if (mentionType === "role" && mentionRoleId) {
    return { content: `<@&${mentionRoleId}>`, allowed_mentions: { roles: [mentionRoleId] } };
  }
  if (mentionType === "owner") {
    const id = String(ownerId || mentionOwnerId || "");
    if (id) return { content: `<@${id}>`, allowed_mentions: { users: [id] } };
  }
  return null;
}

/**
 * 이 서버에 실제로 적용할 멘션 종류.
 *  · `/봇 공지받기` 로 정한 서버는 고른 값(`none` 포함) 그대로 따릅니다.
 *  · 한 번도 정하지 않은 서버는 기본 `서버장` — 공지를 놓치지 않게 서버장에게 먼저 알립니다.
 */
export function effectiveMentionType(target) {
  if (!target || target.mentionType === undefined || target.mentionType === null) return "owner";
  return target.mentionType;
}

/**
 * `/서버현황` 이 서버별 멘션 설정을 한눈에 보여 줄 수 있게 서버마다 요약을 만듭니다.
 *   notice    그 서버에서 알림(카페 · 생방)을 받는 채널들의 멘션 — 채널마다 다를 수 있습니다
 *   broadcast `/모든서버공지` 가 실제로 ping 할 멘션(고른 값, 처음이면 서버장)
 *   muted     `/봇 공지받기` 로 '받지 않기'를 고른 서버
 * 역할 id 만 있고 이름을 모르면 mentionRoleName 은 "" — 부른 쪽이 "역할" 로 줄여 보여 줍니다.
 * @returns {Object<string, {notice: Array<object>, broadcast: object|null, muted: boolean}>}
 */
export function guildMentionsOverview({ subscriptions = [], targets = [], muted = new Set(), designated = {} } = {}) {
  const out = {};
  const configured = designated instanceof Map ? Object.fromEntries(designated) : designated && typeof designated === "object" ? designated : {};
  const ensure = (guildId) => {
    const id = String(guildId || "");
    if (!id) return null;
    if (!out[id]) out[id] = { notice: [], broadcast: null, muted: false };
    return out[id];
  };
  const roleName = (row) => (row && row.mentionType === "role" ? String(row.mentionRoleName || "").slice(0, 100) : "");

  for (const sub of Array.isArray(subscriptions) ? subscriptions : []) {
    const row = ensure(sub && sub.guildId);
    if (!row || !String((sub && sub.channelId) || "")) continue;
    // 알림(카페·생방)은 멘션을 고르지 않은 예전 설정이 '없음' 이라 watch.js 와 같은 기본값을 씁니다.
    const mentionType = normalizeMentionType(sub.mentionType);
    row.notice.push({
      channelId: String(sub.channelId),
      mentionType,
      mentionRoleId: mentionType === "role" ? String(sub.mentionRoleId || "") : "",
      mentionRoleName: roleName({ ...sub, mentionType }),
    });
  }
  for (const target of Array.isArray(targets) ? targets : []) {
    const row = ensure(target && target.guildId);
    if (!row) continue;
    const mentionType = effectiveMentionType(target);
    row.broadcast = {
      mentionType,
      mentionRoleId: mentionType === "role" ? String(target.mentionRoleId || "") : "",
      mentionRoleName: roleName({ ...target, mentionType }),
      // `/봇 공지받기` 로 직접 정한 서버인지 — 안 정한 서버는 기본값(서버장)이 적용될 뿐입니다.
      custom: Boolean(configured[String(target.guildId)]),
    };
  }
  for (const guildId of guildSet(muted)) {
    const row = ensure(guildId);
    if (row) row.muted = true;
  }
  for (const row of Object.values(out)) {
    row.notice.sort((a, b) => compareChannelId(a.channelId, b.channelId));
  }
  return out;
}

/**
 * 역할 이름을 저장해 두지 못한 예전 설정은 봇 토큰으로 한 번씩 조회해 채웁니다.
 * 실패하거나 토큰이 없으면 그대로 두고, 화면에서는 "역할" 로 보입니다.
 */
async function fillMentionRoleNames(overview, { env, fetchImpl, timeoutMs = 1500 }) {
  const token = String((env && env.DISCORD_BOT_TOKEN) || "").trim();
  if (!token) return overview;
  const needs = new Map(); // guildId -> Set(roleId)
  const collect = (guildId, items) => {
    for (const item of items) {
      if (!item || item.mentionType !== "role" || item.mentionRoleName || !item.mentionRoleId) continue;
      if (!needs.has(guildId)) needs.set(guildId, new Set());
      needs.get(guildId).add(item.mentionRoleId);
    }
  };
  for (const [guildId, row] of Object.entries(overview)) collect(guildId, [...row.notice, row.broadcast]);

  for (const [guildId, roleIds] of needs) {
    let roles = null;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => {
      try {
        controller.abort();
      } catch {
        // 이미 끝났으면 그냥 넘어간다.
      }
    }, timeoutMs) : null;
    try {
      const res = await fetchImpl(`${API_BASE}/guilds/${guildId}/roles`, {
        headers: { authorization: `Bot ${token}` },
        signal: controller ? controller.signal : undefined,
      });
      if (res && res.ok) roles = await res.json();
    } catch {
      roles = null;
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!Array.isArray(roles)) continue;
    const names = new Map(roles.map((role) => [String(role && role.id), String((role && role.name) || "").slice(0, 100)]));
    const row = overview[guildId];
    for (const item of [...row.notice, row.broadcast]) {
      if (!item || item.mentionType !== "role" || item.mentionRoleName) continue;
      if (roleIds.has(item.mentionRoleId) && names.get(item.mentionRoleId)) item.mentionRoleName = names.get(item.mentionRoleId);
    }
  }
  return overview;
}

/** 서버장 id — `/봇 공지받기` 때 저장해 두고, 없으면 봇 토큰으로 한 번 조회합니다. */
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

export function broadcastPayload({ title, content, authorName, color, now = Date.now() }) {
  return {
    username: WEBHOOK_NAME,
    avatar_url: LOGO_URL,
    allowed_mentions: { parse: [] },
    embeds: [
      broadcastEmbed({
        title: title || DEFAULT_TITLE,
        content,
        authorName,
        color: parseColor(color),
        now,
      }),
    ],
  };
}

/**
 * 브로드캐스트 요청 하나를 처리합니다.
 * @returns {Promise<Response>}
 */
export async function handleBroadcast({
  request,
  env,
  fetchImpl = fetch,
  now = Date.now(),
  sleepImpl = sleep,
}) {
  const expected = String((env && env.BROADCAST_SECRET) || "").trim();
  if (!expected) {
    return json({ ok: false, error: "broadcast_disabled", message: "BROADCAST_SECRET 이 설정되지 않았어요." }, 503);
  }

  const given = request.headers.get("x-broadcast-secret") || "";
  if (!safeEqual(given, expected)) {
    return json({ ok: false, error: "unauthorized" }, 401);
  }

  let body = null;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object") return json({ ok: false, error: "invalid_json" }, 400);

  const content = String(body.content == null ? "" : body.content).trim();
  if (!content) return json({ ok: false, error: "content_required" }, 400);

  const kv = env && env.STELNOTE_KV;
  if (!kv) return json({ ok: false, error: "no_store" }, 503);

  let subscriptions;
  try {
    subscriptions = await listAllSubscriptions(kv);
  } catch {
    return json({ ok: false, error: "store_unavailable" }, 503);
  }

  const subscribed = uniqueTargets(subscriptions);
  // 서버별 `/봇 공지받기` 상태 — '받기'는 전용 채널/멘션, '받지 않기'는 발송 제외.
  let designated = {};
  let muted = new Set();
  try {
    const rows = await listBroadcastStates(kv);
    designated = Object.fromEntries(rows.filter((row) => row.enabled).map((row) => [row.guildId, row]));
    muted = new Set(rows.filter((row) => !row.enabled).map((row) => row.guildId));
  } catch {
    return json({ ok: false, error: "store_unavailable" }, 503);
  }
  const targets = onePerGuild(subscribed, designated, muted);
  const channels = subscribed.length;
  const selected = new Set(targets.map((row) => `${row.guildId}:${row.webhookId}`));
  const skipped = subscribed.filter((row) => !selected.has(`${row.guildId}:${row.webhookId}`)).length;
  const guilds = new Set(targets.map((row) => row.guildId).filter(Boolean)).size;
  // /서버현황 이 서버별로 ✅/❌ 를 표시할 수 있게 구독 채널 수를 guildId 별로 센다.
  const perGuild = {};
  for (const row of subscribed) {
    if (!row.guildId) continue;
    perGuild[row.guildId] = (perGuild[row.guildId] || 0) + 1;
  }
  const payload = broadcastPayload({
    title: body.title,
    content: content.slice(0, MAX_CONTENT),
    authorName: body.authorName,
    color: body.color,
    now,
  });

  const mutedGuilds = [...muted];
  const mentionCount = targets.reduce((acc, row) => {
    const type = effectiveMentionType(row);
    if (type !== "none") acc[type] = (acc[type] || 0) + 1;
    return acc;
  }, {});

  if (body.dryRun === true) {
    // /서버현황 이 서버별 멘션 설정을 보여 줄 수 있게 요약도 함께 돌려줍니다.
    const guildMentions = await fillMentionRoleNames(
      guildMentionsOverview({ subscriptions: subscribed, targets, muted, designated }),
      { env, fetchImpl }
    );
    return json({
      ok: true,
      dryRun: true,
      total: targets.length,
      guilds,
      channels,
      skipped,
      perGuild,
      guildMentions,
      muted: mutedGuilds.length,
      mutedGuilds,
      mentions: mentionCount,
      sent: 0,
      failed: 0,
    });
  }

  let sent = 0;
  let failed = 0;
  const failures = [];
  const ownerCache = new Map();
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    try {
      // '/봇 공지받기' 를 안 쓴 서버는 서버장에게, 쓴 서버는 고른 `멘션` 그대로 ping 합니다.
      const mentionType = effectiveMentionType(target);
      const ownerId =
        mentionType === "owner" && !target.mentionOwnerId
          ? await guildOwnerId({ guildId: target.guildId, env, fetchImpl, cache: ownerCache })
          : "";
      const mention = mentionPayload({ ...target, mentionType }, ownerId);
      const result = await executeWebhook({
        webhookId: target.webhookId,
        webhookToken: target.webhookToken,
        payload: mention ? { ...payload, ...mention } : payload,
        fetchImpl,
      });
      if (result.ok) sent += 1;
      else {
        failed += 1;
        failures.push({ guildId: target.guildId, channelId: target.channelId, status: result.status });
      }
    } catch {
      failed += 1;
      failures.push({ guildId: target.guildId, channelId: target.channelId, status: 0 });
    }
    // 디스코드 웹훅 초당 제한(채널당 5회)에 걸리지 않게 조금씩 쉬어 갑니다.
    if (i < targets.length - 1) await sleepImpl(SEND_GAP_MS);
  }

  return json({
    ok: true,
    total: targets.length,
    guilds,
    channels,
    skipped,
    perGuild,
    muted: mutedGuilds.length,
    mutedGuilds,
    mentions: mentionCount,
    sent,
    failed,
    failures: failures.slice(0, 20),
    title: payload.embeds[0].title,
  });
}
