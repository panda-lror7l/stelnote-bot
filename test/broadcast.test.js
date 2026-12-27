import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import {
  DEFAULT_COLOR,
  MAX_CONTENT,
  effectiveMentionType,
  handleBroadcast,
  mentionPayload,
  onePerGuild,
  parseColor,
  safeEqual,
  uniqueTargets,
} from "../src/broadcast.js";
import { jsonResponse, makeFetch, makeKV, NOW } from "./helpers.js";

const SECRET = "broadcast-secret-value";

function subsIndex(rows) {
  return JSON.stringify({
    subscriptions: rows.map((row) => ({
      guildId: row.guildId,
      channelId: row.channelId,
      webhookId: row.webhookId,
      webhookToken: row.webhookToken,
      memberId: null,
      importantOnly: false,
      types: row.types,
      createdAt: row.createdAt || "2026-12-13T00:00:00.000Z",
    })),
    at: "2026-12-13T00:00:00.000Z",
  });
}

function makeRequest(body, { secret = SECRET, raw = false } = {}) {
  const headers = { "content-type": "application/json" };
  if (secret !== null) headers["x-broadcast-secret"] = secret;
  return new Request("https://bot.test/api/broadcast", {
    method: "POST",
    headers,
    body: raw ? String(body) : JSON.stringify(body),
  });
}

const noSleep = async () => {};

/** 웹훅으로 나간 호출만 — 서버장 조회(GET /guilds/) 호출과 섞이지 않게. */
const webhookCalls = (fetchImpl) => fetchImpl.calls.filter((call) => String(call.url).includes("/webhooks/"));

test("BROADCAST_SECRET 이 없으면 503 — 실수로 열린 문을 만들지 않는다", async () => {
  const response = await handleBroadcast({
    request: makeRequest({ content: "안녕" }),
    env: { STELNOTE_KV: makeKV({ "subs:all": subsIndex([]) }) },
    fetchImpl: makeFetch({}),
    sleepImpl: noSleep,
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "broadcast_disabled");
});

test("시크릿이 틀리면 401 이고 웹훅은 부르지 않는다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "안녕" }, { secret: "nope" }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({ "subs:all": subsIndex([{ guildId: "1", channelId: "11", webhookId: "a", webhookToken: "t" }]) }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  assert.equal(response.status, 401);
  assert.equal(fetchImpl.calls.length, 0);
});

test("본문이 비면 400", async () => {
  const response = await handleBroadcast({
    request: makeRequest({ content: "   " }),
    env: { BROADCAST_SECRET: SECRET, STELNOTE_KV: makeKV({ "subs:all": subsIndex([]) }) },
    fetchImpl: makeFetch({}),
    sleepImpl: noSleep,
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "content_required");
});

test("dryRun 이면 세기만 하고 아무 데도 보내지 않는다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "미리보기", dryRun: true }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([
          { guildId: "1", channelId: "11", webhookId: "a", webhookToken: "t1" },
          { guildId: "1", channelId: "12", webhookId: "b", webhookToken: "t2" },
          { guildId: "2", channelId: "21", webhookId: "c", webhookToken: "t3" },
        ]),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.dryRun, true);
  assert.equal(body.total, 2, "서버당 1채널만 보낼 대상으로 센다");
  assert.equal(body.guilds, 2);
  assert.equal(body.channels, 3, "구독 채널 수는 그대로 따로 돌려준다");
  assert.equal(body.skipped, 1);
  assert.deepEqual(body.perGuild, { "1": 2, "2": 1 }, "서버별 구독 채널 수");
  assert.equal(body.sent, 0);
  assert.equal(fetchImpl.calls.length, 0);
});

test("모든 구독 채널로 같은 임베드를 보낸다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ title: "업데이트 안내", content: "첫 줄\n둘째 줄", authorName: "운영" }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([
          { guildId: "1", channelId: "11", webhookId: "aaa", webhookToken: "t1" },
          { guildId: "2", channelId: "21", webhookId: "bbb", webhookToken: "t2" },
        ]),
      }),
    },
    fetchImpl,
    now: NOW,
    sleepImpl: noSleep,
  });

  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.total, 2);
  assert.equal(body.sent, 2);
  assert.equal(body.failed, 0);

  assert.equal(fetchImpl.calls.length, 2);
  assert.match(webhookCalls(fetchImpl)[0].url, /webhooks\/aaa\/t1$/);
  assert.match(webhookCalls(fetchImpl)[1].url, /webhooks\/bbb\/t2$/);

  const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
  assert.equal(payload.username, "스텔노트 알림");
  assert.match(payload.avatar_url, /logo-512\.png$/);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  const embed = payload.embeds[0];
  assert.equal(embed.title, "업데이트 안내");
  assert.equal(embed.description, "첫 줄\n둘째 줄");
  assert.equal(embed.color, DEFAULT_COLOR);
  assert.equal(embed.footer.text, "스텔노트 알림 봇 · 비공식 팬 도구");
  assert.equal(embed.timestamp, new Date(NOW).toISOString());
  assert.equal(embed.author.name, "운영");
});

test("서버가 채널을 여러 개 구독해도 공지는 서버당 1채널에만 보낸다 — 알림 종류와 상관없이", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([
          { guildId: "1", channelId: "11", webhookId: "aaa", webhookToken: "t1", types: "cafe" },
          { guildId: "1", channelId: "12", webhookId: "bbb", webhookToken: "t2", types: "live" },
          { guildId: "1", channelId: "13", webhookId: "ccc", webhookToken: "t3", types: "all" },
        ]),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.total, 1);
  assert.equal(body.guilds, 1);
  assert.equal(body.channels, 3);
  assert.equal(body.skipped, 2);
  assert.equal(body.sent, 1);
  assert.equal(webhookCalls(fetchImpl).length, 1);
  assert.match(webhookCalls(fetchImpl)[0].url, /webhooks\/aaa\/t1$/);
});

test("서버당 대표 채널은 그 서버에서 가장 먼저 알림을 건 채널이다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([
          { guildId: "1", channelId: "11", webhookId: "aaa", webhookToken: "t1", createdAt: "2026-12-14T00:00:00.000Z" },
          { guildId: "1", channelId: "12", webhookId: "bbb", webhookToken: "t2", createdAt: "2026-12-12T00:00:00.000Z" },
          { guildId: "2", channelId: "21", webhookId: "ccc", webhookToken: "t3", createdAt: "2026-12-15T00:00:00.000Z" },
          { guildId: "2", channelId: "22", webhookId: "ddd", webhookToken: "t4", createdAt: "2026-12-13T00:00:00.000Z" },
        ]),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.total, 2);
  assert.equal(body.guilds, 2);
  assert.equal(body.sent, 2);
  assert.equal(webhookCalls(fetchImpl).length, 2);
  assert.match(webhookCalls(fetchImpl)[0].url, /webhooks\/bbb\/t2$/);
  assert.match(webhookCalls(fetchImpl)[1].url, /webhooks\/ddd\/t4$/);
});

test("onePerGuild — 같은 시각이면 channelId 가 작은 채널, 길드 없는 대상은 그대로 둔다", () => {
  const picked = onePerGuild([
    { guildId: "1", channelId: "10", webhookId: "a", createdAt: "2026-12-13T00:00:00.000Z" },
    { guildId: "1", channelId: "9", webhookId: "b", createdAt: "2026-12-13T00:00:00.000Z" },
    { guildId: "", channelId: "5", webhookId: "c" },
    { guildId: "", channelId: "6", webhookId: "d" },
    { guildId: "2", channelId: "21", webhookId: "e" },
  ]);
  assert.deepEqual(
    picked.map((row) => row.webhookId),
    ["b", "e", "c", "d"]
  );
});

test("/봇 공지받기 로 정한 공지 전용 채널이 구독 대표 채널보다 우선한다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([
          { guildId: "1", channelId: "11", webhookId: "aaa", webhookToken: "t1", createdAt: "2026-12-12T00:00:00.000Z" },
          { guildId: "1", channelId: "12", webhookId: "bbb", webhookToken: "t2", createdAt: "2026-12-13T00:00:00.000Z" },
          { guildId: "2", channelId: "21", webhookId: "ccc", webhookToken: "t3" },
        ]),
        "broadcast_channel:1": JSON.stringify({
          guildId: "1",
          channelId: "99",
          webhookId: "desig",
          webhookToken: "td",
          updatedAt: "2026-12-16T00:00:00.000Z",
        }),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.total, 2, "서버 1은 공지 전용 채널, 서버 2는 구독 대표 채널");
  assert.equal(body.guilds, 2);
  assert.equal(body.sent, 2);
  assert.equal(body.channels, 3, "구독 채널 수는 그대로");
  assert.deepEqual(body.perGuild, { "1": 2, "2": 1 });
  assert.equal(body.skipped, 2, "공지 전용 채널이 있는 서버 1의 구독 채널 2개는 건너뛴다");
  assert.equal(webhookCalls(fetchImpl).length, 2);
  const urls = webhookCalls(fetchImpl).map((call) => call.url);
  assert.ok(urls.some((url) => /webhooks\/desig\/td$/.test(url)), "공지 전용 채널로 보낸다");
  assert.ok(urls.some((url) => /webhooks\/ccc\/t3$/.test(url)), "구독만 한 서버는 대표 구독 채널로 보낸다");
  assert.equal(urls.some((url) => /webhooks\/(aaa|bbb)\//.test(url)), false, "공지 전용 채널이 있는 서버의 구독 채널에는 보내지 않는다");
});

test("/봇 공지받기 만 정한 서버(구독 채널 없음)도 공지를 받는다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지", dryRun: true }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "broadcast_channel:7": JSON.stringify({
          guildId: "7",
          channelId: "77",
          webhookId: "only",
          webhookToken: "to",
        }),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.total, 1);
  assert.equal(body.guilds, 1);
  assert.equal(body.channels, 0);
  assert.deepEqual(body.perGuild, {});
  assert.equal(fetchImpl.calls.length, 0);
});

test("onePerGuild — 공지 전용 채널이 있는 서버는 구독 대상 대신 그것만 남긴다", () => {
  const picked = onePerGuild(
    [
      { guildId: "1", channelId: "11", webhookId: "a", createdAt: "2026-12-12T00:00:00.000Z" },
      { guildId: "2", channelId: "21", webhookId: "b", createdAt: "2026-12-12T00:00:00.000Z" },
    ],
    { 1: { guildId: "1", channelId: "99", webhookId: "desig", webhookToken: "td" } }
  );
  assert.deepEqual(picked.map((row) => row.webhookId), ["b", "desig"]);
});

test("한 채널이 실패해도 나머지는 보내고 실패 건수를 돌려준다", async () => {
  const fetchImpl = makeFetch({
    "webhooks/bad": jsonResponse({ message: "Unknown Webhook" }, 404),
    "discord.com": jsonResponse({}, 204),
  });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([
          { guildId: "1", channelId: "11", webhookId: "good", webhookToken: "t1" },
          { guildId: "2", channelId: "21", webhookId: "bad", webhookToken: "t2" },
        ]),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.sent, 1);
  assert.equal(body.failed, 1);
  assert.equal(body.failures[0].channelId, "21");
  assert.equal(body.failures[0].status, 404);
});

test("같은 웹훅이 색인에 두 번 있어도 한 번만 보낸다", () => {
  const rows = uniqueTargets([
    { guildId: "1", channelId: "11", webhookId: "same", webhookToken: "t" },
    { guildId: "1", channelId: "12", webhookId: "same", webhookToken: "t" },
    { guildId: "1", channelId: "13", webhookId: "other", webhookToken: "t2" },
    { guildId: "1", channelId: "14", webhookId: "", webhookToken: "" },
  ]);
  assert.equal(rows.length, 2);
});

test("긴 본문은 4000자에서 자르고 제목이 비면 기본 제목을 쓴다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const longText = "가".repeat(MAX_CONTENT + 500);
  await handleBroadcast({
    request: makeRequest({ content: longText }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({ "subs:all": subsIndex([{ guildId: "1", channelId: "11", webhookId: "a", webhookToken: "t" }]) }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const embed = JSON.parse(webhookCalls(fetchImpl)[0].init.body).embeds[0];
  assert.equal(embed.description.length, MAX_CONTENT);
  assert.equal(embed.title, "📢 스텔노트 알림 봇 안내");
});

test("색은 HEX·숫자 모두 받는다", () => {
  assert.equal(parseColor("#a9e5ff"), 0xa9e5ff);
  assert.equal(parseColor("A9E5FF"), 0xa9e5ff);
  assert.equal(parseColor(0x5865f2), 0x5865f2);
  assert.equal(parseColor("보라"), DEFAULT_COLOR);
  assert.equal(parseColor(-1), DEFAULT_COLOR);
});

test("safeEqual 은 같은 값만 통과시킨다", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("abc", "abcd"), false);
  assert.equal(safeEqual("", ""), true);
});

test("Worker 라우터가 /api/broadcast 로 넘긴다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  let response;
  try {
    response = await worker.fetch(
      new Request("https://bot.test/api/broadcast", {
        method: "POST",
        headers: { "content-type": "application/json", "x-broadcast-secret": SECRET },
        body: JSON.stringify({ content: "공지" }),
      }),
      {
        BROADCAST_SECRET: SECRET,
        STELNOTE_KV: makeKV({
          "subs:all": subsIndex([{ guildId: "7", channelId: "77", webhookId: "w", webhookToken: "t" }]),
        }),
        DISCORD_PUBLIC_KEY: "00",
      },
      { waitUntil() {} }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.sent, 1);
  assert.equal(webhookCalls(fetchImpl).length, 1);
});

// ---------- 받지 않기 · 멘션 ----------

function designatedRow(extra = {}) {
  return JSON.stringify({
    guildId: "1",
    channelId: "99",
    webhookId: "desig",
    webhookToken: "td",
    updatedAt: "2026-12-16T00:00:00.000Z",
    ...extra,
  });
}

test("'받지 않기' 서버는 구독 채널이 있어도 발송에서 완전히 빠진다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([
          { guildId: "1", channelId: "11", webhookId: "aaa", webhookToken: "t1" },
          { guildId: "2", channelId: "21", webhookId: "bbb", webhookToken: "t2" },
        ]),
        "broadcast_channel:1": JSON.stringify({ guildId: "1", enabled: false, updatedAt: "2026-12-16T00:00:00.000Z" }),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.total, 1);
  assert.equal(body.guilds, 1);
  assert.equal(body.muted, 1);
  assert.deepEqual(body.mutedGuilds, ["1"]);
  assert.equal(body.sent, 1);
  const urls = webhookCalls(fetchImpl).map((call) => call.url);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /webhooks\/bbb\/t2$/);
  assert.equal(urls.some((url) => /webhooks\/aaa\//.test(url)), false, "구독 채널로도 보내지 않는다");
});

test("'받지 않기' 로 바꿔도 예전 공지 전용 채널 기록이 남아 있으면 보내지 않는다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지", dryRun: true }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "broadcast_channel:1": JSON.stringify({
          guildId: "1",
          enabled: false,
          channelId: "99",
          webhookId: "desig",
          webhookToken: "td",
        }),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.total, 0);
  assert.equal(body.muted, 1);
  assert.equal(fetchImpl.calls.length, 0);
});

test("설정을 안 한 서버는 기본으로 서버장을 ping 한다", async () => {
  const fetchImpl = makeFetch({
    "discord.com/api/v10/guilds/1": () => jsonResponse({ id: "1", owner_id: "1234" }),
    "discord.com": jsonResponse({}, 204),
  });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      DISCORD_BOT_TOKEN: "bot-token",
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([{ guildId: "1", channelId: "11", webhookId: "aaa", webhookToken: "t1" }]),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.sent, 1);
  assert.deepEqual(body.mentions, { owner: 1 });
  const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
  assert.equal(payload.content, "<@1234>");
  assert.deepEqual(payload.allowed_mentions, { users: ["1234"] });
  assert.equal(payload.embeds.length, 1, "임베드도 그대로 함께 보낸다");
  const guildCall = fetchImpl.calls.find((call) => call.url.includes("/guilds/1"));
  assert.ok(guildCall, "서버장을 읽기 위해 길드 정보를 한 번 부른다");
  assert.equal(guildCall.init.headers.authorization, "Bot bot-token");
});

test("길드 정보를 못 읽으면 멘션 없이 임베드만 보낸다", async () => {
  const fetchImpl = makeFetch({
    "discord.com/api/v10/guilds/1": () => jsonResponse({ message: "Missing Access" }, 403),
    "discord.com": jsonResponse({}, 204),
  });
  const response = await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      DISCORD_BOT_TOKEN: "bot-token",
      STELNOTE_KV: makeKV({
        "subs:all": subsIndex([{ guildId: "1", channelId: "11", webhookId: "aaa", webhookToken: "t1" }]),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.sent, 1);
  const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
  assert.equal(payload.content, undefined);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
});

test("멘션: 없음 을 고른 서버는 기본 서버장 ping 을 쓰지 않는다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      DISCORD_BOT_TOKEN: "bot-token",
      STELNOTE_KV: makeKV({ "broadcast_channel:1": designatedRow({ mentionType: "none" }) }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
  assert.equal(payload.content, undefined);
  assert.deepEqual(payload.allowed_mentions, { parse: [] });
  assert.equal(fetchImpl.calls.some((call) => call.url.includes("/guilds/")), false, "길드 정보를 부를 필요가 없다");
});

test("멘션 값을 안 적어 둔 예전 공지 전용 채널 기록은 서버장 ping 을 기본으로 쓴다", async () => {
  const fetchImpl = makeFetch({
    "discord.com/api/v10/guilds/1": () => jsonResponse({ id: "1", owner_id: "7777" }),
    "discord.com": jsonResponse({}, 204),
  });
  await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      DISCORD_BOT_TOKEN: "bot-token",
      STELNOTE_KV: makeKV({ "broadcast_channel:1": designatedRow() }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
  assert.equal(payload.content, "<@7777>");
  assert.deepEqual(payload.allowed_mentions, { users: ["7777"] });
  assert.match(webhookCalls(fetchImpl)[0].url, /webhooks\/desig\/td$/);
});

for (const [mentionType, expected] of [
  ["everyone", { content: "@everyone", allowed_mentions: { parse: ["everyone"] } }],
  ["here", { content: "@here", allowed_mentions: { parse: ["everyone"] } }],
]) {
  test(`멘션: ${mentionType} 은 그대로 ping 한다`, async () => {
    const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
    await handleBroadcast({
      request: makeRequest({ content: "공지" }),
      env: {
        BROADCAST_SECRET: SECRET,
        STELNOTE_KV: makeKV({ "broadcast_channel:1": designatedRow({ mentionType }) }),
      },
      fetchImpl,
      sleepImpl: noSleep,
    });
    const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
    assert.equal(payload.content, expected.content);
    assert.deepEqual(payload.allowed_mentions, expected.allowed_mentions);
    assert.equal(payload.embeds.length, 1);
  });
}

test("멘션: 원하는 역할 은 역할 ping 만 허용한다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({ "broadcast_channel:1": designatedRow({ mentionType: "role", mentionRoleId: "777" }) }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
  assert.equal(payload.content, "<@&777>");
  assert.deepEqual(payload.allowed_mentions, { roles: ["777"] });
});

test("멘션: 서버장 은 저장해 둔 서버장 id 로 바로 ping 한다", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      DISCORD_BOT_TOKEN: "bot-token",
      STELNOTE_KV: makeKV({ "broadcast_channel:1": designatedRow({ mentionType: "owner", mentionOwnerId: "555" }) }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
  assert.equal(payload.content, "<@555>");
  assert.deepEqual(payload.allowed_mentions, { users: ["555"] });
  assert.equal(fetchImpl.calls.some((call) => call.url.includes("/guilds/")), false);
});

test("멘션: 서버장 인데 저장된 id 가 없으면 발송 때 길드에서 읽는다", async () => {
  const fetchImpl = makeFetch({
    "discord.com/api/v10/guilds/1": () => jsonResponse({ id: "1", owner_id: "9001" }),
    "discord.com": jsonResponse({}, 204),
  });
  await handleBroadcast({
    request: makeRequest({ content: "공지" }),
    env: {
      BROADCAST_SECRET: SECRET,
      DISCORD_BOT_TOKEN: "bot-token",
      STELNOTE_KV: makeKV({ "broadcast_channel:1": designatedRow({ mentionType: "owner" }) }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const payload = JSON.parse(webhookCalls(fetchImpl)[0].init.body);
  assert.equal(payload.content, "<@9001>");
});

test("effectiveMentionType — 미설정 서버는 서버장, 설정한 서버는 고른 값 그대로", () => {
  assert.equal(effectiveMentionType({}), "owner");
  assert.equal(effectiveMentionType({ mentionType: undefined }), "owner");
  assert.equal(effectiveMentionType({ mentionType: "none" }), "none");
  assert.equal(effectiveMentionType({ mentionType: "role" }), "role");
});

test("mentionPayload — 값이 없으면 null 로 임베드만 남긴다", () => {
  assert.equal(mentionPayload({ mentionType: "none" }), null);
  assert.equal(mentionPayload({ mentionType: "role" }), null, "역할 id 가 없으면 ping하지 않는다");
  assert.equal(mentionPayload({ mentionType: "owner" }), null, "서버장 id 를 못 읽으면 ping하지 않는다");
  assert.deepEqual(mentionPayload({ mentionType: "owner", mentionOwnerId: "42" }), {
    content: "<@42>",
    allowed_mentions: { users: ["42"] },
  });
});

// ---------- /서버현황 — 서버별 멘션 설정(guildMentions) ----------

/** mentionType 이 들어간 구독 색인 — subsIndex 는 멘션 값을 넣지 않는다. */
function mentionSubsIndex(rows) {
  return JSON.stringify({
    subscriptions: rows.map((row) => ({
      guildId: row.guildId,
      channelId: row.channelId,
      webhookId: row.webhookId,
      webhookToken: row.webhookToken,
      memberId: null,
      importantOnly: false,
      types: "all",
      mentionType: row.mentionType,
      mentionRoleId: row.mentionRoleId || "",
      mentionRoleName: row.mentionRoleName || "",
      mentionOwnerId: row.mentionOwnerId || "",
      createdAt: "2026-12-13T00:00:00.000Z",
    })),
    at: "2026-12-13T00:00:00.000Z",
  });
}

test("dryRun 은 서버별 멘션 설정(guildMentions)을 함께 돌려준다 — 알림 채널 · 봇 공지 · 받지 않기", async () => {
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "미리보기", dryRun: true }),
    env: {
      BROADCAST_SECRET: SECRET,
      STELNOTE_KV: makeKV({
        "subs:all": mentionSubsIndex([
          { guildId: "1", channelId: "11", webhookId: "a", webhookToken: "t1", mentionType: "everyone" },
          {
            guildId: "1",
            channelId: "12",
            webhookId: "b",
            webhookToken: "t2",
            mentionType: "role",
            mentionRoleId: "555",
            mentionRoleName: "스텔 알림",
          },
          { guildId: "2", channelId: "21", webhookId: "c", webhookToken: "t3" },
          { guildId: "3", channelId: "31", webhookId: "d", webhookToken: "t4", mentionType: "here" },
        ]),
        "broadcast_channel:1": JSON.stringify({
          guildId: "1",
          enabled: true,
          channelId: "99",
          webhookId: "desig",
          webhookToken: "td",
          mentionType: "here",
          updatedAt: "2026-12-16T00:00:00.000Z",
        }),
        "broadcast_channel:3": JSON.stringify({ guildId: "3", enabled: false, updatedAt: "2026-12-16T00:00:00.000Z" }),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(
    body.guildMentions["1"].notice.map((row) => [row.channelId, row.mentionType, row.mentionRoleName]),
    [
      ["11", "everyone", ""],
      ["12", "role", "스텔 알림"],
    ],
    "알림 채널마다 멘션을 따로 돌려준다(역할 이름 포함)"
  );
  assert.equal(body.guildMentions["1"].broadcast.mentionType, "here", "공지 전용 채널에서 고른 멘션");
  assert.equal(body.guildMentions["1"].muted, false);
  assert.equal(body.guildMentions["2"].notice[0].mentionType, "none", "멘션을 고르지 않은 알림 채널은 없음");
  assert.equal(body.guildMentions["2"].broadcast.mentionType, "owner", "봇 공지를 한 번도 안 정한 서버는 서버장");
  assert.equal(body.guildMentions["3"].muted, true, "'받지 않기'를 고른 서버");
  assert.equal(fetchImpl.calls.length, 0, "역할 이름을 이미 알고 있으면 디스코드를 부르지 않는다");
});

test("역할 이름을 저장해 두지 못했으면 봇 토큰으로 한 번 조회해 채운다", async () => {
  const fetchImpl = makeFetch({
    "discord.com/api/v10/guilds/4/roles": jsonResponse([
      { id: "555", name: "공지 알림" },
      { id: "556", name: "잡담" },
    ]),
    "discord.com": jsonResponse({}, 204),
  });
  const response = await handleBroadcast({
    request: makeRequest({ content: "미리보기", dryRun: true }),
    env: {
      BROADCAST_SECRET: SECRET,
      DISCORD_BOT_TOKEN: "bot-token",
      STELNOTE_KV: makeKV({
        "subs:all": mentionSubsIndex([
          { guildId: "4", channelId: "41", webhookId: "a", webhookToken: "t1", mentionType: "role", mentionRoleId: "555" },
        ]),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.guildMentions["4"].notice[0].mentionRoleName, "공지 알림", "역할 id 대신 이름을 채운다");
  assert.equal(fetchImpl.calls.filter((call) => call.url.includes("/guilds/4/roles")).length, 1);
});

test("역할 조회가 실패해도 멘션 설정은 그대로 돌려준다(이름만 빈 값)", async () => {
  const fetchImpl = makeFetch({
    "discord.com/api/v10/guilds/5/roles": jsonResponse({ message: "Missing Access" }, 403),
  });
  const response = await handleBroadcast({
    request: makeRequest({ content: "미리보기", dryRun: true }),
    env: {
      BROADCAST_SECRET: SECRET,
      DISCORD_BOT_TOKEN: "bot-token",
      STELNOTE_KV: makeKV({
        "subs:all": mentionSubsIndex([
          { guildId: "5", channelId: "51", webhookId: "a", webhookToken: "t1", mentionType: "role", mentionRoleId: "999" },
        ]),
      }),
    },
    fetchImpl,
    sleepImpl: noSleep,
  });
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.guildMentions["5"].notice[0].mentionType, "role");
  assert.equal(body.guildMentions["5"].notice[0].mentionRoleId, "999");
  assert.equal(body.guildMentions["5"].notice[0].mentionRoleName, "");
});

test("저장할 때 역할 이름도 함께 남긴다 — saveSubscription·saveBroadcastChannel", async () => {
  const { saveSubscription, saveBroadcastChannel, getSubscription, getBroadcastChannel } = await import("../src/store.js");
  const kv = makeKV({ "subs:all": subsIndex([]) });
  await saveSubscription(kv, {
    guildId: "1",
    channelId: "11",
    webhookId: "a",
    webhookToken: "t",
    mentionType: "role",
    mentionRoleId: "555",
    mentionRoleName: "스텔 알림",
  });
  const sub = await getSubscription(kv, "1", "11");
  assert.equal(sub.mentionRoleName, "스텔 알림");

  await saveBroadcastChannel(kv, {
    guildId: "1",
    channelId: "99",
    webhookId: "w",
    webhookToken: "t",
    mentionType: "role",
    mentionRoleId: "556",
    mentionRoleName: "공지 알림",
  });
  const state = await getBroadcastChannel(kv, "1");
  assert.equal(state.mentionRoleName, "공지 알림");

  await saveBroadcastChannel(kv, { guildId: "1", channelId: "99", webhookId: "w", webhookToken: "t", mentionType: "everyone" });
  const everyone = await getBroadcastChannel(kv, "1");
  assert.equal(everyone.mentionRoleName, "", "역할 멘션이 아니면 이름을 비운다");
});

// ---------- 감사패치 회귀 테스트 (S4) ----------

test("S4: 공지 전용 채널 상태(listBroadcastStates)를 읽지 못하면 503 store_unavailable 이고 웹훅을 쏘지 않는다", async () => {
  const base = makeKV({
    "subs:all": subsIndex([{ guildId: "1", channelId: "11", webhookId: "a", webhookToken: "t" }]),
  });
  const kv = {
    ...base,
    map: base.map,
    async list(options = {}) {
      if (String(options.prefix || "").startsWith("broadcast_channel:")) throw new Error("kv down");
      return base.list(options);
    },
  };
  const fetchImpl = makeFetch({ "discord.com": jsonResponse({}, 204) });
  const response = await handleBroadcast({
    request: makeRequest({ content: "안녕" }),
    env: { BROADCAST_SECRET: SECRET, STELNOTE_KV: kv },
    fetchImpl,
    sleepImpl: noSleep,
  });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, "store_unavailable");
  assert.equal(webhookCalls(fetchImpl).length, 0, "웹훅은 한 건도 보내지 않는다");
});
