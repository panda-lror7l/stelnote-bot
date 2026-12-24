import assert from "node:assert/strict";
import test from "node:test";
import { runCommand } from "../src/commands.js";
import worker from "../src/index.js";
import {
  DEFAULT_MAINTENANCE_MESSAGE,
  MAINTENANCE_ALL,
  MAINTENANCE_BOT_ID,
  MAINTENANCE_COLOR,
  MAINTENANCE_EXEMPT,
  PUBLIC_MAINTENANCE_PATH,
  canonicalMaintenanceKey,
  fetchMaintenanceState,
  findMaintenanceLock,
  handlePublicMaintenanceRequest,
  loadPublicMaintenanceSummary,
  maintenanceKey,
  maintenanceLockFor,
  maintenanceNoticeEmbed,
  normalizeMaintenanceState,
  summarizePublicMaintenance,
} from "../src/maintenance.js";
import { jsonResponse, maintenanceResponse, makeFetch, makeKV, NOW } from "./helpers.js";

function interactionOf({ name, sub, options = [], guildId = "900", resolved = {} }) {
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    member: { permissions: "8" },
    data: {
      name,
      options: sub ? [{ name: sub, type: 1, options }] : options,
      resolved,
    },
  };
}

test("잠금 이름은 '/'·공백·대소문자를 가리지 않고, 영어 별칭도 같은 이름으로 본다", () => {
  assert.equal(maintenanceKey("/봇 공지받기"), "봇공지받기");
  assert.equal(maintenanceKey("  공지  설정 "), "공지설정");
  assert.equal(canonicalMaintenanceKey("all"), "전체");
  assert.equal(canonicalMaintenanceKey("notice"), "공지");
  assert.equal(canonicalMaintenanceKey("dashboard"), "대시보드");
  assert.equal(canonicalMaintenanceKey("report"), "제보");
  assert.equal(canonicalMaintenanceKey("announcement"), "봇공지받기");
});

test("normalizeMaintenanceState — API 응답을 안전한 모양으로, all:true 도 전체 잠금으로 받는다", () => {
  assert.deepEqual(normalizeMaintenanceState(null), { locked: {} });
  assert.deepEqual(normalizeMaintenanceState("{broken"), { locked: {} });
  const state = normalizeMaintenanceState({
    ok: true,
    all: false,
    locked: { "봇 공지받기": { message: "잠시 점검 중이에요", since: 1000 }, "공지  설정": { message: "", since: "x" } },
    features: ["봇 공지받기", "공지  설정"],
    updatedAt: 1000,
  });
  assert.deepEqual(state.locked["봇공지받기"], { feature: "봇 공지받기", message: "잠시 점검 중이에요", since: 1000, bot: "all" });
  assert.equal(state.locked["공지설정"].message, DEFAULT_MAINTENANCE_MESSAGE);
  assert.equal(state.locked["공지설정"].since, 0);

  const all = normalizeMaintenanceState({ ok: true, all: true, locked: {}, features: [], updatedAt: 5000 });
  assert.equal(findMaintenanceLock(all, { name: "상태" }).feature, MAINTENANCE_ALL);
});

test("findMaintenanceLock — 서브커맨드 이름 · 앞 이름 · 전체 순으로 걸린다", () => {
  const lockedSub = normalizeMaintenanceState({
    all: false,
    locked: { "공지 설정": { message: "공지 설정만 점검 중", since: NOW } },
  });
  assert.equal(findMaintenanceLock(lockedSub, { name: "공지", sub: "설정" }).feature, "공지 설정");
  assert.equal(findMaintenanceLock(lockedSub, { name: "공지", sub: "보기" }), null);

  const lockedBase = normalizeMaintenanceState({ locked: { 공지: { message: "공지 점검 중", since: NOW } } });
  assert.equal(findMaintenanceLock(lockedBase, { name: "공지", sub: "목록" }).feature, "공지");
  assert.equal(findMaintenanceLock(lockedBase, { name: "공지", sub: "보기" }).message, "공지 점검 중");
  assert.equal(findMaintenanceLock(lockedBase, { name: "상태" }), null);

  const lockedBot = normalizeMaintenanceState({ locked: { "봇 공지받기": { message: "공지받기 점검 중", since: NOW } } });
  const hit = findMaintenanceLock(lockedBot, { name: "봇", sub: "공지받기" });
  assert.equal(hit.feature, "봇 공지받기");
  assert.equal(hit.command, "봇 공지받기");
  assert.equal(findMaintenanceLock(lockedBot, { name: "봇", sub: "다른것" }), null);

  const all = normalizeMaintenanceState({ locked: { 전체: { message: "전체 점검", since: NOW } } });
  assert.equal(findMaintenanceLock(all, { name: "상태" }).feature, MAINTENANCE_ALL);
  assert.equal(findMaintenanceLock(all, { name: "제보" }).message, "전체 점검");
  // 운영자 답변은 전체 잠금 중에도 열려 있다
  assert.deepEqual(MAINTENANCE_EXEMPT, ["답변"]);
  assert.equal(findMaintenanceLock(all, { name: "답변" }), null);
});

test("maintenanceNoticeEmbed — 🛠️ 잠시 점검 중이에요 임베드(노란색)와 점검 범위", () => {
  const one = maintenanceNoticeEmbed({ feature: "봇 공지받기", command: "봇 공지받기", message: "잠시 공지 설정 중이에요" });
  assert.equal(one.title, "🛠️ 잠시 점검 중이에요");
  assert.equal(one.description, "잠시 공지 설정 중이에요");
  assert.equal(one.color, MAINTENANCE_COLOR);
  assert.match(one.fields[0].value, /\/봇 공지받기/);
  const all = maintenanceNoticeEmbed({ feature: MAINTENANCE_ALL, message: "" });
  assert.equal(all.description, DEFAULT_MAINTENANCE_MESSAGE);
  assert.match(all.fields[0].value, /전체 기능/);
});

test("fetchMaintenanceState — 서비스 바인딩이 있으면 그쪽으로, 없으면 MAINTENANCE_URL 로 부른다", async () => {
  const seen = [];
  const binding = {
    async fetch(url, init) {
      seen.push({ url: String(url), init });
      return maintenanceResponse({ "봇 공지받기": "바인딩 점검 중" });
    },
  };
  const state = await fetchMaintenanceState({ TABI_MY_BOT: binding });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "https://tabi-my-bot/api/maintenance");
  assert.equal(state.locked["봇공지받기"].message, "바인딩 점검 중");

  const fetchImpl = makeFetch({ "custom.test/api/maintenance": maintenanceResponse({ 하이라이트: "클립 점검 중" }) });
  const state2 = await fetchMaintenanceState({ MAINTENANCE_URL: "https://custom.test/api/maintenance" }, { fetchImpl });
  assert.equal(fetchImpl.maintenanceCalls.length, 1);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(state2.locked["하이라이트"].message, "클립 점검 중");

  // 실패·시간 초과는 잠금 없음(null) — 명령을 막지 않는다
  assert.equal(await fetchMaintenanceState({}, { fetchImpl: makeFetch({ "/api/maintenance": jsonResponse({ error: "boom" }, 500) }) }), null);
  assert.equal(await fetchMaintenanceState({}, { fetchImpl: async () => { throw new Error("network down"); } }), null);
  const hanging = async (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason || new Error("aborted")));
    });
  assert.equal(await fetchMaintenanceState({}, { fetchImpl: hanging, timeoutMs: 15 }), null);
});

test("runCommand — 잠긴 커맨드는 실제 로직 대신 ephemeral 점검 안내를 바로 돌려준다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch({
    "/api/maintenance": maintenanceResponse({ "봇 공지받기": { message: "지금은 봇 공지 설정을 점검 중이에요", since: NOW } }),
  });
  const env = { DISCORD_BOT_TOKEN: "bot-token", DISCORD_APP_ID: "app-id", STELNOTE_KV: kv, STELNOTE_API_BASE: "https://api.test" };
  const result = await runCommand({
    interaction: interactionOf({ name: "봇", sub: "공지받기", options: [{ name: "수신", type: 3, value: "on" }], resolved: { channels: { "444": { type: 0 } } } }),
    env,
    fetchImpl,
    now: NOW,
  });
  assert.equal(result.response.type, 4, "바로 답한다(생각 중 아님)");
  assert.equal(result.response.data.flags, 64, "ephemeral");
  assert.equal(result.response.data.embeds[0].title, "🛠️ 잠시 점검 중이에요");
  assert.equal(result.response.data.embeds[0].description, "지금은 봇 공지 설정을 점검 중이에요");
  assert.equal(result.work, undefined);
  assert.equal(kv.map.size, 0, "KV 에 아무것도 쓰지 않는다");
  assert.equal(fetchImpl.calls.length, 0, "디스코드·API 를 부르지 않는다");
});

test("runCommand — '공지' 잠금은 /공지 서브커맨드를 모두 막고, '전체' 잠금은 모든 공개 커맨드를 막는다", async () => {
  const kv = makeKV();
  const env = { DISCORD_BOT_TOKEN: "bot-token", DISCORD_APP_ID: "app-id", STELNOTE_KV: kv, STELNOTE_API_BASE: "https://api.test" };

  const noticeLock = makeFetch({ "/api/maintenance": maintenanceResponse({ "공지": "공지 점검 중" }) });
  const blocked = await runCommand({ interaction: interactionOf({ name: "공지", sub: "목록" }), env, fetchImpl: noticeLock, now: NOW });
  assert.equal(blocked.response.type, 4);
  assert.equal(blocked.response.data.flags, 64);
  assert.equal(blocked.response.data.embeds[0].description, "공지 점검 중");
  assert.match(blocked.response.data.embeds[0].fields[0].value, /\/공지/);
  assert.equal(noticeLock.calls.length, 0);

  const allLock = makeFetch({ "/api/maintenance": maintenanceResponse({ "전체": "전체 점검 중이에요" }, { all: true }) });
  const status = await runCommand({ interaction: interactionOf({ name: "상태" }), env, fetchImpl: allLock, now: NOW });
  assert.equal(status.response.type, 4);
  assert.equal(status.response.data.embeds[0].description, "전체 점검 중이에요");
  assert.match(status.response.data.embeds[0].fields[0].value, /전체 기능/);

  const report = await runCommand({ interaction: interactionOf({ name: "제보", options: [{ name: "내용", type: 3, value: "버그가 있어요" }] }), env, fetchImpl: allLock, now: NOW });
  assert.equal(report.response.data.embeds[0].title, "🛠️ 잠시 점검 중이에요");
});

test("normalizeMaintenanceState — 봇별(bots) 응답에서 전체 봇 + 스텔노트 알림 잠금만 남긴다", () => {
  assert.equal(MAINTENANCE_BOT_ID, "stelnote");
  const state = normalizeMaintenanceState({
    ok: true,
    all: false,
    locked: {},
    bots: {
      all: { 제보: { message: "전체 봇 제보 점검", since: 100 } },
      panda: { 제보: { message: "판다만 제보 점검", since: 200 }, 상태: { message: "판다 상태 점검", since: 200 } },
      stelnote: { "봇 공지받기": { message: "스텔노트만 공지 점검", since: 300 }, 제보: { message: "스텔노트 제보 점검", since: 300 } },
      clip: { 전체: { message: "클립 전체 점검", since: 400 }, 제보: { message: "클립 제보 점검", since: 400 } },
    },
    updatedAt: 400,
  });
  assert.equal(state.locked["봇공지받기"].message, "스텔노트만 공지 점검");
  assert.equal(state.locked["봇공지받기"].bot, "stelnote");
  assert.equal(state.locked["제보"].message, "스텔노트 제보 점검", "스텔노트 전용이 전체 봇 제보보다 먼저");
  assert.equal(state.locked["제보"].bot, "stelnote");
  assert.equal(state.locked["상태"], undefined, "panda 전용 잠금은 무시");
  assert.equal(state.locked["전체"], undefined, "clip 전용 전체 잠금은 무시");
  assert.equal(findMaintenanceLock(state, { name: "상태" }), null);
  assert.equal(findMaintenanceLock(state, { name: "봇", sub: "공지받기" }).feature, "봇 공지받기");
  // 다른 봇을 지정해 정규화하면 그 봇 기준
  const asClip = normalizeMaintenanceState({ bots: { all: { 제보: { message: "전체 봇 제보" } }, clip: { 전체: { message: "클립 전체" } } } }, "clip");
  assert.equal(findMaintenanceLock(asClip, { name: "제보" }).message, "전체 봇 제보");
  assert.equal(findMaintenanceLock(asClip, { name: "제보" }).bot, "all");
  assert.equal(findMaintenanceLock(asClip, { name: "하이라이트" }).feature, MAINTENANCE_ALL, "전체 잠금이 나머지 커맨드를 막는다");
  assert.equal(findMaintenanceLock(asClip, { name: "하이라이트" }).bot, "clip");
  const asPanda = normalizeMaintenanceState({ bots: { all: { 제보: { message: "전체 봇 제보" } }, stelnote: { 전체: { message: "스텔노트 전체" } }, panda: { 상태: { message: "판다 상태" } } } }, "panda");
  assert.equal(findMaintenanceLock(asPanda, { name: "상태" }).message, "판다 상태");
  assert.equal(findMaintenanceLock(asPanda, { name: "제보" }).message, "전체 봇 제보");
  // 예전 모양(locked 만 있음)은 전체 봇 대상으로 읽는다
  const legacy = normalizeMaintenanceState({ locked: { 제보: { message: "옛 형식 제보 점검", since: 1 } } });
  assert.equal(findMaintenanceLock(legacy, { name: "제보" }).message, "옛 형식 제보 점검");
  assert.equal(findMaintenanceLock(legacy, { name: "제보" }).bot, "all");
});

test("normalizeMaintenanceState — locked 안의 봇 접두사 키도 범위대로 걸러낸다", () => {
  const state = normalizeMaintenanceState({
    locked: {
      "panda:제보": { message: "판다 제보" },
      "stelnote:제보": { message: "스텔노트 제보" },
      "clip:하이라이트": { message: "클립 하이라이트" },
      상태: { message: "공통 상태" },
    },
  });
  assert.equal(state.locked["제보"].message, "스텔노트 제보");
  assert.equal(state.locked["상태"].message, "공통 상태");
  assert.equal(state.locked["하이라이트"], undefined);
});

test("runCommand — 스텔노트 전용 잠금은 막고, 판다·클립 전용 잠금은 무시한다", async () => {
  const kv = makeKV();
  const env = { DISCORD_BOT_TOKEN: "bot-token", DISCORD_APP_ID: "app-id", STELNOTE_KV: kv, STELNOTE_API_BASE: "https://api.test" };
  const botsResponse = jsonResponse({
    ok: true,
    all: false,
    locked: {},
    bots: {
      stelnote: { "봇 공지받기": { message: "스텔노트만 점검 중", since: NOW } },
      panda: { 상태: { message: "판다만 상태 점검", since: NOW } },
      clip: { 전체: { message: "클립 전체 점검", since: NOW } },
      all: {},
    },
    updatedAt: NOW,
  });
  const fetchImpl = makeFetch({ "/api/maintenance": botsResponse });
  const blocked = await runCommand({
    interaction: interactionOf({ name: "봇", sub: "공지받기", options: [{ name: "수신", type: 3, value: "on" }], resolved: { channels: { "444": { type: 0 } } } }),
    env,
    fetchImpl,
    now: NOW,
  });
  assert.equal(blocked.response.type, 4);
  assert.equal(blocked.response.data.embeds[0].description, "스텔노트만 점검 중");

  // panda 전용 `상태` 잠금과 clip 전용 `전체` 잠금은 이 봇을 막지 않는다 → 평소 로직(생각 중)으로 진행
  const open = await runCommand({
    interaction: interactionOf({ name: "상태" }),
    env,
    fetchImpl: makeFetch({
      "/api/maintenance": botsResponse,
      "/status": jsonResponse({ ok: true, status: { members: [] } }),
    }),
    now: NOW,
  });
  assert.equal(open.response.type, 5, "잠금이 없으면 평소처럼 생각 중으로 답한다");
});

test("runCommand — 점검 API 가 실패하면 잠금이 없는 것으로 보고 명령을 그대로 실행한다(fail-open)", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "a", webhookToken: "b", memberId: null, importantOnly: false }),
  });
  const fetchImpl = makeFetch({ "/api/maintenance": () => { throw new Error("down"); } });
  const env = { DISCORD_BOT_TOKEN: "bot-token", DISCORD_APP_ID: "app-id", STELNOTE_KV: kv, STELNOTE_API_BASE: "https://api.test" };
  const result = await runCommand({ interaction: interactionOf({ name: "공지", sub: "목록" }), env, fetchImpl, now: NOW });
  assert.equal(result.response.type, 5, "평소처럼 생각 중으로 답한다");
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /<#111>/);
});

test("maintenanceLockFor — 서비스 바인딩으로 읽은 잠금도 같은 규칙으로 걸린다", async () => {
  const env = {
    TABI_MY_BOT: { fetch: async () => maintenanceResponse({ 하이라이트: "하이라이트 점검 중" }) },
    MAINTENANCE_URL: "https://should-not-be-used.test/api/maintenance",
  };
  const lock = await maintenanceLockFor(env, { name: "하이라이트" });
  assert.equal(lock.feature, "하이라이트");
  assert.equal(lock.message, "하이라이트 점검 중");
  assert.equal(await maintenanceLockFor(env, { name: "상태" }), null);
});

test("summarizePublicMaintenance — 공개 범위(all·stelnote·clip)만 남기고 panda 전용 잠금은 버린다", () => {
  const raw = {
    ok: true,
    all: false,
    locked: {},
    bots: {
      all: { 제보: { message: "전체 봇 제보 점검", since: 100 } },
      panda: { 개인기능: { message: "개인 봇 전용 점검", since: 200 }, 상태: { message: "판다 상태 점검", since: 200 } },
      stelnote: { "봇 공지받기": { message: "스텔노트만 공지 점검", since: 300 } },
      clip: { 하이라이트: { message: "클립 하이라이트 점검", since: 400 } },
    },
    updatedAt: 400,
  };
  const s = summarizePublicMaintenance(raw);
  assert.equal(s.active, true);
  assert.equal(s.source, "ok");
  assert.equal(s.message, "전체 봇 제보 점검");
  assert.deepEqual(Object.keys(s.bots), ["all", "stelnote", "clip"]);
  assert.deepEqual(s.bots.all, { 제보: { message: "전체 봇 제보 점검", since: 100 } });
  assert.deepEqual(s.bots.stelnote, { "봇 공지받기": { message: "스텔노트만 공지 점검", since: 300 } });
  assert.deepEqual(s.bots.clip, { 하이라이트: { message: "클립 하이라이트 점검", since: 400 } });
  assert.equal(s.updatedAt, 400);
  const text = JSON.stringify(s);
  assert.equal(text.includes("panda"), false);
  assert.equal(text.includes("개인기능"), false);
  assert.equal(text.includes("판다"), false);

  // panda 전용 잠금만 있으면 점검 아님
  const onlyPanda = summarizePublicMaintenance({
    ok: true,
    all: false,
    locked: {},
    bots: { all: {}, panda: { 개인기능: { message: "개인 점검", since: 1 } }, stelnote: {}, clip: {} },
    updatedAt: 1,
  });
  assert.deepEqual(onlyPanda, { active: false, source: "ok" });
});

test("summarizePublicMaintenance — 잠금이 없거나 예전 모양(locked)·all:true 도 읽고, 망가진 응답은 null", () => {
  assert.deepEqual(
    summarizePublicMaintenance({ ok: true, all: false, locked: {}, bots: { all: {}, panda: {}, stelnote: {}, clip: {} }, updatedAt: 0 }),
    { active: false, source: "ok" }
  );
  const legacy = summarizePublicMaintenance({ ok: true, locked: { 전체: { message: "전체 점검", since: 50 } } });
  assert.equal(legacy.active, true);
  assert.deepEqual(legacy.bots.all["전체"], { message: "전체 점검", since: 50 });

  const prefixed = summarizePublicMaintenance({
    locked: {
      "stelnote:공지": { message: "스텔 공지 점검", since: 7 },
      "panda:상태": { message: "판다", since: 8 },
      상태: { message: "공통", since: 9 },
    },
  });
  assert.equal(prefixed.bots.stelnote["공지"].message, "스텔 공지 점검");
  assert.equal(prefixed.bots.all["상태"].message, "공통");
  assert.equal(JSON.stringify(prefixed).includes("판다"), false);

  const allTrue = summarizePublicMaintenance({ ok: true, all: true, locked: {}, features: [], updatedAt: 5000 });
  assert.equal(allTrue.active, true);
  assert.equal(allTrue.bots.all["전체"].message, DEFAULT_MAINTENANCE_MESSAGE);

  assert.equal(summarizePublicMaintenance(null), null);
  assert.equal(summarizePublicMaintenance("{broken"), null);
  assert.equal(summarizePublicMaintenance({ ok: false }), null);
  assert.equal(summarizePublicMaintenance([]), null);
});

test("loadPublicMaintenanceSummary — 서비스 바인딩 우선, 실패하면 fail-open(unavailable)", async () => {
  const seen = [];
  const binding = {
    async fetch(url) {
      seen.push(String(url));
      return jsonResponse({
        ok: true,
        bots: {
          all: {},
          panda: { 개인기능: { message: "비밀", since: 1 } },
          stelnote: { 상태: { message: "상태 점검", since: 2 } },
          clip: {},
        },
        updatedAt: 2,
      });
    },
  };
  const s = await loadPublicMaintenanceSummary({ TABI_MY_BOT: binding, MAINTENANCE_URL: "https://should-not-be-used.test/api/maintenance" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0], "https://tabi-my-bot/api/maintenance");
  assert.equal(s.active, true);
  assert.equal(s.bots.stelnote["상태"].message, "상태 점검");
  assert.equal(JSON.stringify(s).includes("개인기능"), false);

  const fetchImpl = makeFetch({ "custom.test/api/maintenance": maintenanceResponse({ 하이라이트: "클립 점검 중" }) });
  const s2 = await loadPublicMaintenanceSummary({ MAINTENANCE_URL: "https://custom.test/api/maintenance" }, { fetchImpl });
  assert.equal(fetchImpl.maintenanceCalls.length, 1);
  assert.equal(s2.bots.all["하이라이트"].message, "클립 점검 중");

  const down = { active: false, source: "unavailable" };
  assert.deepEqual(await loadPublicMaintenanceSummary({}, { fetchImpl: makeFetch({ "/api/maintenance": jsonResponse({ error: "boom" }, 500) }) }), down);
  assert.deepEqual(await loadPublicMaintenanceSummary({}, { fetchImpl: async () => { throw new Error("network down"); } }), down);
  const hanging = async (url, init) =>
    new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason || new Error("aborted")));
    });
  assert.deepEqual(await loadPublicMaintenanceSummary({}, { fetchImpl: hanging, timeoutMs: 15 }), down);
});

test("GET /api/maintenance — 공개 점검 요약(공개 범위만) 200 · POST 405", async () => {
  const env = {
    TABI_MY_BOT: {
      fetch: async () =>
        jsonResponse({
          ok: true,
          bots: {
            all: {},
            panda: { 개인기능: { message: "개인 점검", since: 1 } },
            stelnote: { "봇 공지받기": { message: "스텔노트 점검", since: 2 } },
            clip: {},
          },
          updatedAt: 2,
        }),
    },
  };
  const response = await worker.fetch(new Request(`https://bot.test${PUBLIC_MAINTENANCE_PATH}`), env, { waitUntil() {} });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("access-control-allow-origin"), "*");
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.maintenance.active, true);
  assert.equal(body.maintenance.message, "스텔노트 점검");
  assert.equal(body.maintenance.bots.stelnote["봇 공지받기"].message, "스텔노트 점검");
  assert.equal(JSON.stringify(body).includes("개인기능"), false);

  const post = await handlePublicMaintenanceRequest({ request: new Request(`https://bot.test${PUBLIC_MAINTENANCE_PATH}`, { method: "POST" }), env });
  assert.equal(post.status, 405);

  const head = await handlePublicMaintenanceRequest({ request: new Request(`https://bot.test${PUBLIC_MAINTENANCE_PATH}`, { method: "HEAD" }), env });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");

  const down = await handlePublicMaintenanceRequest({
    request: new Request(`https://bot.test${PUBLIC_MAINTENANCE_PATH}`),
    env: {},
    fetchImpl: async () => {
      throw new Error("down");
    },
  });
  assert.equal(down.status, 200);
  assert.deepEqual(await down.json(), { ok: true, maintenance: { active: false, source: "unavailable" } });
});
