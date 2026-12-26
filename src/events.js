// 서버 변동 기록 — 어느 서버에서 누가 알림을 걸고·끄고·봇 공지를 받게 했는지.
//
// KV: events:server  (최신이 앞, 최대 50건)
//   [{ type: "notice_on" | "notice_off", guildId, guildName, actor, detail, at }]
//
// 개인 봇(tabi-my-bot)의 `/서버현황` 2페이지가 `GET /api/events` 로 읽어 갑니다.
// 그래서 이 응답에는 길드 id·실행자 이름이 들어가므로 BROADCAST_SECRET 으로 잠급니다.

import { API_BASE } from "./discord.js";
import { safeEqual } from "./broadcast.js";
import { truncate } from "./format.js";
import { jsonHeaders } from "./security.js";

export const EVENTS_KEY = "events:server";
export const EVENTS_PATH = "/api/events";
export const MAX_EVENTS = 50;
export const GUILD_NAME_PREFIX = "guild:name:";
/** 서버 이름을 다시 조회하기까지 버틸 시간 — 이름이 바뀌어도 하루면 따라갑니다. */
export const GUILD_NAME_TTL_MS = 24 * 60 * 60 * 1000;

const JSON_HEADERS = jsonHeaders({
  "content-type": "application/json; charset=utf-8",
});

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function clean(value, max) {
  return truncate(String(value == null ? "" : value), max);
}

/** 기록 한 줄을 다듬습니다. 종류가 비었으면 null. */
export function normalizeServerEvent(input, now = Date.now()) {
  if (!input || typeof input !== "object") return null;
  const type = String(input.type || "").trim();
  if (!type) return null;
  const at = Number(input.at);
  return {
    type,
    guildId: String(input.guildId || ""),
    guildName: clean(input.guildName || "", 80),
    actor: clean(input.actor || "", 60),
    detail: clean(input.detail || "", 120),
    at: Number.isFinite(at) && at > 0 ? at : now,
  };
}

/** KV 에 쌓인 기록을 최신순으로 읽습니다. 깨졌으면 빈 배열. */
export async function listServerEvents(kv, { limit = MAX_EVENTS } = {}) {
  if (!kv || typeof kv.get !== "function") return [];
  let raw = null;
  try {
    raw = await kv.get(EVENTS_KEY, "json");
  } catch {
    raw = null;
  }
  const rows = Array.isArray(raw) ? raw : Array.isArray(raw && raw.events) ? raw.events : [];
  const size = Math.max(1, Math.min(MAX_EVENTS, Number(limit) || MAX_EVENTS));
  return rows.filter((row) => row && typeof row === "object" && row.type).slice(0, size);
}

/** 기록 하나를 맨 앞에 넣고 최근 max 건만 남깁니다. */
export async function recordServerEvent(kv, input, { now = Date.now(), max = MAX_EVENTS } = {}) {
  if (!kv || typeof kv.put !== "function") return null;
  const row = normalizeServerEvent(input, now);
  if (!row) return null;
  const current = await listServerEvents(kv, { limit: max });
  const next = [row, ...current].slice(0, max);
  try {
    await kv.put(EVENTS_KEY, JSON.stringify(next));
  } catch {
    return null;
  }
  return row;
}

/** 상호작용을 한 사람의 표시 이름 — 닉네임 > 표시 이름 > 아이디 순. */
export function actorNameOf(interaction) {
  const user = (interaction && ((interaction.member && interaction.member.user) || interaction.user)) || null;
  if (!user) return "";
  return clean(user.global_name || user.globalName || user.nick || user.username || user.tag || user.id || "", 60);
}

/**
 * 서버 이름을 KV 캐시 → 디스코드 API 순서로 찾습니다.
 * HTTP 상호작용 본문에는 서버 이름이 없어서 봇 토큰으로 `GET /guilds/{id}` 를 한 번 부릅니다.
 * 못 찾으면 캐시에 남은 이름(있으면) 또는 "".
 */
export async function resolveGuildName({ env, kv, guildId, fetchImpl = fetch, now = Date.now(), hint = "" } = {}) {
  const id = String(guildId || "");
  if (!id) return "";
  const fromHint = clean(hint || "", 80);
  if (fromHint) return fromHint;
  if (!kv || typeof kv.get !== "function") return "";
  const key = `${GUILD_NAME_PREFIX}${id}`;
  let cached = null;
  try {
    cached = await kv.get(key, "json");
  } catch {
    cached = null;
  }
  const cachedName = cached && typeof cached === "object" ? clean(cached.name || "", 80) : "";
  const cachedAt = cached && typeof cached === "object" ? Number(cached.at) || 0 : 0;
  if (cachedName && now - cachedAt >= 0 && now - cachedAt < GUILD_NAME_TTL_MS) return cachedName;

  const token = String((env && env.DISCORD_BOT_TOKEN) || "").trim();
  if (!token) return cachedName;
  let name = "";
  try {
    const response = await fetchImpl(`${API_BASE}/guilds/${id}`, {
      headers: { authorization: `Bot ${token}` },
    });
    if (response && response.ok) {
      const body = await response.json();
      if (body && body.name) name = clean(body.name, 80);
    }
  } catch {
    name = "";
  }
  if (name) {
    try {
      if (typeof kv.put === "function") await kv.put(key, JSON.stringify({ name, at: now }));
    } catch {
      // 캐시를 못 써도 기록은 그대로 남깁니다.
    }
    return name;
  }
  return cachedName;
}

/** 상호작용에서 바로 기록할 때 — 서버 이름·실행자를 채워 KV 에 남깁니다. */
export async function recordInteractionEvent({
  env,
  kv,
  interaction,
  guildId,
  type,
  detail = "",
  fetchImpl = fetch,
  now = Date.now(),
} = {}) {
  const store = kv || (env && env.STELNOTE_KV);
  if (!store) return null;
  let guildName = "";
  try {
    guildName = await resolveGuildName({
      env,
      kv: store,
      guildId,
      fetchImpl,
      now,
      hint: interaction && interaction.guild && interaction.guild.name ? interaction.guild.name : "",
    });
  } catch {
    guildName = "";
  }
  let actor = "";
  try {
    actor = actorNameOf(interaction);
  } catch {
    actor = "";
  }
  return recordServerEvent(store, { type, guildId, guildName, actor, detail, at: now });
}

function givenSecret(request) {
  const header = String((request.headers && request.headers.get && request.headers.get("x-broadcast-secret")) || "").trim();
  if (header) return header;
  const auth = String((request.headers && request.headers.get && request.headers.get("authorization")) || "").trim();
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

/**
 * GET /api/events — 개인 봇의 `/서버현황` 2페이지가 읽어 갑니다.
 * 인증: x-broadcast-secret(또는 Authorization: Bearer) = env.BROADCAST_SECRET
 */
export async function handleEventsRequest({ request, env, kv, now = Date.now() } = {}) {
  const expected = String((env && env.BROADCAST_SECRET) || "").trim();
  if (!expected) return json({ ok: false, error: "events_disabled" }, 503);
  if (!safeEqual(givenSecret(request), expected)) return json({ ok: false, error: "unauthorized" }, 401);

  const store = kv || (env && env.STELNOTE_KV);
  if (!store) return json({ ok: false, error: "no_store" }, 503);
  let url = null;
  try {
    url = new URL(request.url || "https://stelnote-bot/api/events");
  } catch {
    url = null;
  }
  const asked = Number(url ? url.searchParams.get("limit") : 0);
  const limit = Number.isFinite(asked) && asked > 0 ? Math.min(MAX_EVENTS, Math.floor(asked)) : MAX_EVENTS;
  const events = await listServerEvents(store, { limit });
  return json({ ok: true, count: events.length, events, at: now });
}
