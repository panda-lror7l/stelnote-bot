// 공지 브로드캐스트 — 개인 봇(`panda#5158`)의 `/모든서버공지` 가 부르는 곳입니다.
//   POST /api/broadcast
//   헤더 x-broadcast-secret  =  시크릿 BROADCAST_SECRET 과 같아야 통과합니다.
//   본문 { title?, content, authorName?, color?, dryRun? }
//
// KV 의 subs:all 색인에 등록된 구독 채널(웹훅)로 같은 임베드를 순서대로 쏩니다.
// 한 서버(길드)에 알림 채널이 여러 개 걸려 있어도(멤버별 알림 채널 등) 공지는
// 서버당 대표 1개 채널에만 보냅니다 — 그 서버에서 가장 먼저 알림을 건 채널.
// 한 채널이 실패해도 나머지는 그대로 보내고, 실패 건수만 세어 돌려줍니다.

import { LOGO_URL, WEBHOOK_NAME } from "./config.js";
import { broadcastEmbed } from "./embeds.js";
import { executeWebhook } from "./discord.js";
import { listAllSubscriptions, listBroadcastChannels } from "./store.js";

export const BROADCAST_PATH = "/api/broadcast";
export const DEFAULT_TITLE = "📢 스텔노트 알림 봇 안내";
export const DEFAULT_COLOR = 0xa9e5ff;
export const MAX_CONTENT = 4000;
export const SEND_GAP_MS = 50;

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };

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

/**
 * 서버(guildId)마다 공지를 받을 대표 채널을 하나만 고릅니다.
 *  · `/봇 공지받기` 로 공지 전용 채널을 정해 둔 서버는 그 채널이 최우선입니다.
 *  · 정하지 않은 서버는 가장 먼저 알림을 걸어 둔 채널(createdAt 오름차순, 같거나 없으면 channelId 순)을 남깁니다.
 *  · guildId 가 없는 대상(웹훅 DM 등)은 합치지 않고 그대로 둡니다.
 * @param {Array} targets 구독 채널(웹훅) 목록
 * @param {Object|Map} designated `guildId` → 공지 전용 채널({ guildId, channelId, webhookId, webhookToken })
 */
export function onePerGuild(targets, designated = {}) {
  const preferred = designated instanceof Map ? Object.fromEntries(designated) : designated && typeof designated === "object" ? designated : {};
  const picked = new Map();
  const loose = [];
  for (const target of Array.isArray(targets) ? targets : []) {
    if (!target.guildId) {
      loose.push(target);
      continue;
    }
    if (preferred[target.guildId]) continue; // 공지 전용 채널이 있으면 구독 채널은 건너뜁니다.
    const current = picked.get(target.guildId);
    if (!current || isEarlierTarget(target, current)) picked.set(target.guildId, target);
  }
  for (const [guildId, row] of Object.entries(preferred)) {
    if (!guildId || !row || !row.channelId || !row.webhookId || !row.webhookToken) continue;
    picked.set(guildId, {
      guildId: String(guildId),
      channelId: String(row.channelId),
      webhookId: String(row.webhookId),
      webhookToken: String(row.webhookToken),
      createdAt: String(row.createdAt || row.updatedAt || ""),
    });
  }
  return [...picked.values(), ...loose];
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
  // 서버별 `/봇 공지받기` 공지 전용 채널(있으면 구독 채널보다 우선).
  let designated = {};
  try {
    const rows = await listBroadcastChannels(kv);
    designated = Object.fromEntries(rows.map((row) => [row.guildId, row]));
  } catch {
    designated = {};
  }
  const targets = onePerGuild(subscribed, designated);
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

  if (body.dryRun === true) {
    return json({ ok: true, dryRun: true, total: targets.length, guilds, channels, skipped, perGuild, sent: 0, failed: 0 });
  }

  let sent = 0;
  let failed = 0;
  const failures = [];
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    try {
      const result = await executeWebhook({
        webhookId: target.webhookId,
        webhookToken: target.webhookToken,
        payload,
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
    sent,
    failed,
    failures: failures.slice(0, 20),
    title: payload.embeds[0].title,
  });
}
