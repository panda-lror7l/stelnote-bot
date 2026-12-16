import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { runCommand } from "../src/commands.js";
import {
  EVENTS_KEY,
  EVENTS_PATH,
  MAX_EVENTS,
  actorNameOf,
  handleEventsRequest,
  listServerEvents,
  normalizeServerEvent,
  recordInteractionEvent,
  recordServerEvent,
  resolveGuildName,
} from "../src/events.js";
import { jsonResponse, makeFetch, makeKV, NOW } from "./helpers.js";

const GUILD_ROUTE = () => jsonResponse({ id: "900", name: "타비 & 스텔" });

function envWith(kv, routes = {}) {
  return {
    DISCORD_BOT_TOKEN: "bot-token",
    DISCORD_APP_ID: "app-id",
    STELNOTE_KV: kv,
    BROADCAST_SECRET: "broadcast-secret",
    STELNOTE_API_BASE: "https://api.test",
    __fetch: makeFetch({
      "/api/notices": () => jsonResponse({ ok: true, updatedAt: new Date(NOW).toISOString(), notices: [] }),
      "/channels/111/webhooks": () => jsonResponse({ id: "wh1", token: "wh-token", channel_id: "111", name: "스텔노트 알림" }),
      "/webhooks/wh1/wh-token": () => jsonResponse({}, 204),
      "/guilds/900": GUILD_ROUTE,
      ...routes,
    }),
  };
}

const USER = { id: "77", username: "yong", global_name: "지용" };

function interactionOf({ name, sub, options = [], guildId = "900", resolved = {}, user = USER, permissions } = {}) {
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    channel_id: "444",
    member: permissions === undefined ? { user } : { user, permissions },
    data: {
      name,
      options: sub ? [{ name: sub, type: 1, options }] : options,
      resolved,
    },
  };
}

test("normalizeServerEvent — 종류가 없으면 버리고, 긴 글자는 다듬는다", () => {
  assert.equal(normalizeServerEvent(null), null);
  assert.equal(normalizeServerEvent({ guildId: "900" }), null);
  const row = normalizeServerEvent(
    { type: "notice_on", guildId: 900, guildName: "타비\n& 스텔", actor: "지용", detail: "공지 알림", at: NOW },
    NOW
  );
  assert.deepEqual(row, {
    type: "notice_on",
    guildId: "900",
    guildName: "타비 & 스텔",
    actor: "지용",
    detail: "공지 알림",
    at: NOW,
  });
  assert.equal(normalizeServerEvent({ type: "notice_off" }, NOW).at, NOW, "시각이 없으면 now");
});

test("recordServerEvent — 최신이 앞에 쌓이고 최대 MAX_EVENTS 건만 남는다", async () => {
  const kv = makeKV();
  await recordServerEvent(kv, { type: "notice_on", guildId: "1", guildName: "A", actor: "가", detail: "첫 번째", at: NOW - 3000 });
  await recordServerEvent(kv, { type: "notice_off", guildId: "1", guildName: "A", actor: "나", detail: "두 번째", at: NOW - 2000 });
  let events = await kv.get(EVENTS_KEY, "json");
  assert.deepEqual(events.map((e) => e.detail), ["두 번째", "첫 번째"]);

  for (let i = 0; i < MAX_EVENTS + 5; i += 1) {
    await recordServerEvent(kv, { type: "notice_on", guildId: String(i), guildName: `길드${i}`, detail: `d${i}`, at: NOW + i });
  }
  events = await listServerEvents(kv);
  assert.equal(events.length, MAX_EVENTS);
  assert.equal(events[0].detail, `d${MAX_EVENTS + 4}`, "가장 최근 것이 맨 앞");
  assert.equal(events.some((e) => e.detail === "첫 번째"), false, "오래된 것은 밀려난다");
});

test("listServerEvents — KV 가 없거나 기록이 깨졌으면 빈 배열", async () => {
  assert.deepEqual(await listServerEvents(null), []);
  assert.deepEqual(await listServerEvents(makeKV({ [EVENTS_KEY]: "not json" })), []);
  assert.deepEqual(await listServerEvents(makeKV({ [EVENTS_KEY]: JSON.stringify({ events: "nope" }) })), []);
  const wrapped = makeKV({ [EVENTS_KEY]: JSON.stringify({ events: [{ type: "join", guildId: "1", at: NOW }] }) });
  assert.equal((await listServerEvents(wrapped)).length, 1);
});

test("resolveGuildName — 힌트가 있으면 그대로, 없으면 API 로 한 번 찾고 캐시한다", async () => {
  const kv = makeKV();
  assert.equal(await resolveGuildName({ env: { DISCORD_BOT_TOKEN: "bot" }, kv, guildId: "900", hint: "힌트 서버" }), "힌트 서버");

  const fetchImpl = makeFetch({ "/guilds/900": GUILD_ROUTE });
  const env = { DISCORD_BOT_TOKEN: "bot-token" };
  assert.equal(await resolveGuildName({ env, kv, guildId: "900", fetchImpl, now: NOW }), "타비 & 스텔");
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].init.headers.authorization, "Bot bot-token");

  // 캐시가 살아 있으면 다시 부르지 않는다
  assert.equal(await resolveGuildName({ env, kv, guildId: "900", fetchImpl, now: NOW + 60_000 }), "타비 & 스텔");
  assert.equal(fetchImpl.calls.length, 1);

  // 하루가 지나면 다시 조회
  await resolveGuildName({ env, kv, guildId: "900", fetchImpl, now: NOW + 25 * 60 * 60 * 1000 });
  assert.equal(fetchImpl.calls.length, 2);
});

test("resolveGuildName — 조회에 실패하면 빈 문자열(또는 예전 캐시)", async () => {
  const kv = makeKV();
  const failing = async () => {
    throw new Error("unreachable");
  };
  assert.equal(await resolveGuildName({ env: { DISCORD_BOT_TOKEN: "bot" }, kv, guildId: "900", fetchImpl: failing, now: NOW }), "");
  const cached = makeKV({ "guild:name:900": JSON.stringify({ name: "예전 이름", at: 0 }) });
  assert.equal(await resolveGuildName({ env: { DISCORD_BOT_TOKEN: "bot" }, kv: cached, guildId: "900", fetchImpl: failing, now: NOW }), "예전 이름");
});

test("actorNameOf — 닉네임 > 표시 이름 > 아이디 순", () => {
  assert.equal(actorNameOf({ member: { user: { id: "1", username: "u", global_name: "표시" } } }), "표시");
  assert.equal(actorNameOf({ user: { id: "1", username: "u" } }), "u");
  assert.equal(actorNameOf({}), "");
});

test("recordInteractionEvent — 상호작용에서 서버 이름·실행자를 채워 남긴다", async () => {
  const kv = makeKV();
  const env = { DISCORD_BOT_TOKEN: "bot-token" };
  const fetchImpl = makeFetch({ "/guilds/900": GUILD_ROUTE });
  const row = await recordInteractionEvent({
    env,
    kv,
    interaction: { member: { user: USER } },
    guildId: "900",
    type: "notice_on",
    detail: "공지 알림",
    fetchImpl,
    now: NOW,
  });
  assert.equal(row.guildName, "타비 & 스텔");
  assert.equal(row.actor, "지용");
  const events = await kv.get(EVENTS_KEY, "json");
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "notice_on");
});

test("/공지 설정 · /공지 해제 는 서버 변동 기록을 남긴다", async () => {
  const kv = makeKV();
  const env = envWith(kv);

  const setup = await runCommand({
    interaction: interactionOf({
      name: "공지",
      sub: "설정",
      options: [{ name: "채널", type: 7, value: "111" }],
      resolved: { channels: { 111: { type: 0, name: "공지-알림" } } },
    }),
    env,
    fetchImpl: env.__fetch,
    now: NOW,
  });
  await setup.work();
  let events = await kv.get(EVENTS_KEY, "json");
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "notice_on");
  assert.equal(events[0].guildId, "900");
  assert.equal(events[0].guildName, "타비 & 스텔");
  assert.equal(events[0].actor, "지용");
  assert.equal(events[0].detail, "공지 알림 · #공지-알림");
  assert.equal(events[0].at, NOW);
  assert.equal(JSON.stringify(events).includes("wh-token"), false, "웹훅 토큰은 기록하지 않는다");

  const remove = await runCommand({
    interaction: interactionOf({
      name: "공지",
      sub: "해제",
      options: [{ name: "채널", type: 7, value: "111" }],
      resolved: { channels: { 111: { type: 0, name: "공지-알림" } } },
    }),
    env,
    fetchImpl: env.__fetch,
    now: NOW + 1000,
  });
  await remove.work();
  events = await kv.get(EVENTS_KEY, "json");
  assert.equal(events.length, 2);
  assert.equal(events[0].type, "notice_off");
  assert.equal(events[0].detail, "공지 해제 · #공지-알림");
});

test("/봇 공지받기 받기·받지 않기 도 기록을 남긴다", async () => {
  const kv = makeKV();
  const fetch = makeFetch({
    "/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([]);
      return jsonResponse({ id: "wh-bot", token: "bot-tok", channel_id: "444", name: "스텔노트 알림" });
    },
    "/webhooks/wh-bot/bot-tok": () => jsonResponse({}, 204),
    "/guilds/900": GUILD_ROUTE,
  });
  const env = { ...envWith(kv), __fetch: fetch };

  const on = await runCommand({
    interaction: interactionOf({
      name: "봇",
      sub: "공지받기",
      options: [{ name: "수신", type: 3, value: "on" }],
      resolved: { channels: { 444: { type: 0, name: "봇-공지" } } },
      permissions: "32",
    }),
    env,
    fetchImpl: fetch,
    now: NOW,
  });
  await on.work();
  let events = await kv.get(EVENTS_KEY, "json");
  assert.equal(events.length, 1);
  assert.equal(events[0].type, "notice_on");
  assert.equal(events[0].detail, "봇 공지 받기 · #봇-공지");

  const off = await runCommand({
    interaction: interactionOf({
      name: "봇",
      sub: "공지받기",
      options: [{ name: "수신", type: 3, value: "off" }],
      permissions: "8",
    }),
    env,
    fetchImpl: fetch,
    now: NOW + 2000,
  });
  await off.work();
  events = await kv.get(EVENTS_KEY, "json");
  assert.equal(events.length, 2);
  assert.equal(events[0].type, "notice_off");
  assert.equal(events[0].detail, "봇 공지 받기 끄기");
});

test("GET /api/events — 시크릿이 맞을 때만 기록을 돌려준다", async () => {
  const kv = makeKV({
    [EVENTS_KEY]: JSON.stringify([
      { type: "notice_on", guildId: "900", guildName: "타비 & 스텔", actor: "지용", detail: "공지 알림", at: NOW },
    ]),
  });
  const env = { BROADCAST_SECRET: "broadcast-secret", STELNOTE_KV: kv };
  const call = (headers = {}, url = "https://stelnote-bot/api/events") =>
    handleEventsRequest({ request: new Request(url, { headers }), env });

  assert.equal((await call()).status, 401, "시크릿 없음");
  assert.equal((await call({ "x-broadcast-secret": "nope" })).status, 401, "틀린 시크릿");
  const ok = await call({ "x-broadcast-secret": "broadcast-secret" });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.count, 1);
  assert.equal(body.events[0].type, "notice_on");
  assert.equal(body.events[0].guildName, "타비 & 스텔");

  const viaBearer = await call({ authorization: "Bearer broadcast-secret" });
  assert.equal(viaBearer.status, 200);

  assert.equal((await handleEventsRequest({ request: new Request("https://stelnote-bot/api/events"), env: { STELNOTE_KV: kv } })).status, 503);
});

test("Worker — GET /api/events 는 시크릿으로 잠겨 있다", async () => {
  const kv = makeKV({
    [EVENTS_KEY]: JSON.stringify([{ type: "notice_off", guildId: "900", guildName: "타비 & 스텔", actor: "지용", detail: "공지 해제", at: NOW }]),
  });
  const env = { BROADCAST_SECRET: "broadcast-secret", STELNOTE_KV: kv };
  const ctx = { waitUntil() {} };
  const denied = await worker.fetch(new Request(`https://bot.test${EVENTS_PATH}`), env, ctx);
  assert.equal(denied.status, 401);
  const allowed = await worker.fetch(
    new Request(`https://bot.test${EVENTS_PATH}?limit=10`, { headers: { "x-broadcast-secret": "broadcast-secret" } }),
    env,
    ctx
  );
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.equal(body.events[0].detail, "공지 해제");
});
