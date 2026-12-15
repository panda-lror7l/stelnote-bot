import assert from "node:assert/strict";
import test from "node:test";
import { collectHealth, dashboardEmbed, dashboardPayload, problemsOf, subscriptionSummary } from "../src/dashboard.js";
import { reportModal, reportModalSubmit } from "../src/report.js";
import { makeFetch, makeKV, jsonResponse, NOW } from "./helpers.js";

const healthyRoutes = {
  "/api/status": () => jsonResponse({ members: [{ memberId: "tabi", status: "LIVE" }, { memberId: "hina", status: "STANDBY" }] }),
  "/api/notices": () => jsonResponse({ ok: true, notices: [] }),
};

function envWith(kv, routes = healthyRoutes) {
  return {
    DISCORD_BOT_TOKEN: "bot-token",
    DISCORD_APP_ID: "app-id",
    STELNOTE_KV: kv,
    STELNOTE_API_BASE: "https://api.test",
    __fetch: makeFetch(routes),
  };
}

const subsIndex = (rows) => JSON.stringify({ subscriptions: rows });

function kvWith(extra = {}) {
  return makeKV({
    "state:ready": "2026-12-13T12:00:00.000Z",
    "subs:all": subsIndex([
      { guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", memberId: null },
      { guildId: "900", channelId: "112", webhookId: "wh2", webhookToken: "tok2", memberId: "tabi" },
      { guildId: "901", channelId: "113", webhookId: "wh3", webhookToken: "tok3", memberId: null },
    ]),
    "state:last_watch": JSON.stringify({ at: new Date(NOW - 2 * 60 * 1000).toISOString(), api: "ok" }),
    ...extra,
  });
}

test("건강하면 초록 카드 — 감시·알림 채널·마지막 확인을 한 장에", async () => {
  const env = envWith(kvWith());
  const health = await collectHealth({ env, fetchImpl: env.__fetch, now: NOW });
  const payload = dashboardPayload(health);

  assert.equal(payload.components.length, 0, "건강할 때는 제보 버튼을 붙이지 않는다");
  assert.equal(payload.embeds[0].title, "🟢 스텔노트 알림 봇은 건강해요!");
  assert.match(payload.embeds[0].description, /카페 공지와 생방송을 실시간으로 감시하고 있어요/);
  const fields = Object.fromEntries(payload.embeds[0].fields.map((f) => [f.name, f.value]));
  assert.match(fields["📮 알림 채널"], /\*\*3곳\*\* · 서버 2곳/);
  assert.match(fields["📡 카페 공지 · 생방송 감시"], /2명 감시 중 · 지금 생방 1명/);
  assert.match(fields["🗄 저장소 (KV)"], /정상/);
  assert.match(fields["🕒 마지막 확인"], /<t:\d+:R>/);
  assert.deepEqual(problemsOf(health), []);
});

test("API 가 막히면 경고 카드 + 제보 버튼", async () => {
  const env = envWith(kvWith(), {
    "/api/status": () => jsonResponse({ message: "boom" }, 500),
    "/api/notices": () => jsonResponse({ message: "boom" }, 500),
  });
  const health = await collectHealth({ env, fetchImpl: env.__fetch, now: NOW });
  const payload = dashboardPayload(health);

  assert.equal(payload.embeds[0].title, "⚠️ 일부 상태 확인에 지연이 있어요");
  assert.match(payload.embeds[0].description, /생방 상태 API 응답이 늦어요/);
  assert.match(payload.embeds[0].description, /계속 이러면 아래 버튼으로 알려 주세요/);
  assert.equal(payload.components.length, 1);
  const button = payload.components[0].components[0];
  assert.equal(button.custom_id, "report_from_dashboard");
  assert.equal(button.label, "📩 개발자에게 제보하기");
});

test("저장소(KV)가 없으면 그것도 경고로 알린다", async () => {
  const env = { ...envWith(makeKV()), STELNOTE_KV: undefined };
  const health = await collectHealth({ env, fetchImpl: env.__fetch, now: NOW });
  assert.equal(dashboardEmbed(health).title, "⚠️ 일부 상태 확인에 지연이 있어요");
  assert.match(dashboardEmbed(health).description, /저장소\(KV\)를 읽지 못했어요/);
});

test("마지막 확인이 30분 넘게 비면 크론이 멈춘 것으로 본다", async () => {
  const env = envWith(kvWith({
    "state:last_watch": JSON.stringify({ at: new Date(NOW - 40 * 60 * 1000).toISOString(), api: "ok" }),
  }));
  const health = await collectHealth({ env, fetchImpl: env.__fetch, now: NOW });
  assert.match(dashboardEmbed(health).description, /마지막 확인이 30분 넘게 없었어요/);

  const fresh = envWith(kvWith({
    "state:last_watch": JSON.stringify({ at: new Date(NOW - 20 * 60 * 1000).toISOString(), api: "ok" }),
  }));
  const near = await collectHealth({ env: fresh, fetchImpl: fresh.__fetch, now: NOW });
  assert.deepEqual(problemsOf(near), [], "20분 정도는 정상 범위");
});

test("구독 목록 요약 — 웹훅이 붙은 채널과 서버만 센다", () => {
  assert.deepEqual(
    subscriptionSummary([
      { guildId: "900", channelId: "1", webhookId: "w1" },
      { guildId: "900", channelId: "2", webhookId: "w2" },
      { guildId: "901", channelId: "3", webhookId: "w3" },
      { guildId: "902", channelId: "4" },
    ]),
    { channels: 3, guilds: 2 }
  );
});

test("제보 버튼이 여는 모달 — 5~1000자 한 줄 입력", () => {
  const modal = reportModal();
  assert.equal(modal.type, 9);
  assert.equal(modal.data.custom_id, "report_modal_from_dashboard");
  assert.equal(modal.data.title, "개발자에게 제보하기");
  const input = modal.data.components[0].components[0];
  assert.equal(input.type, 4);
  assert.equal(input.custom_id, "내용");
  assert.equal(input.required, true);
  assert.equal(input.min_length, 5);
  assert.equal(input.max_length, 1000);
});

function modalInteraction(value, { userId = "77" } = {}) {
  return {
    type: 5,
    token: "modal-token",
    guild_id: "900",
    member: { user: { id: userId, username: "tester" } },
    data: {
      custom_id: "report_modal_from_dashboard",
      components: [{ type: 1, components: [{ type: 4, custom_id: "내용", value }] }],
    },
  };
}

test("모달로 보낸 제보가 노션 표·운영자 채널로 간다", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null, method: init.method });
    if (String(url).includes("api.notion.com")) {
      return jsonResponse({ object: "list", results: [] });
    }
    return { ok: true, status: 204, async json() { return null; } };
  };
  const env = {
    STELNOTE_KV: makeKV(),
    NOTION_TOKEN: "ntn_test",
    NOTION_FEEDBACK_TABLE_ID: "table-1",
    REPORT_WEBHOOK_URL: "https://discord.com/api/webhooks/1/token",
  };

  const result = await reportModalSubmit({ env, interaction: modalInteraction("대시보드에 지연 표시가 계속 떠요"), fetchImpl, now: NOW });
  assert.equal(result.response.type, 5, "먼저 '생각 중'으로 답한다");
  assert.equal(result.response.data.flags & 64, 64, "본인에게만 보이는 답");

  const payload = await result.work();
  assert.match(payload.content, /✅ 제보 접수 완료 — 🐞 오류 제보/);

  const webhook = calls.find((c) => c.url.includes("/api/webhooks/"));
  assert.ok(webhook, "운영자 채널 웹훅으로 보낸다");
  assert.equal(webhook.body.embeds[0].title, "🐞 오류 제보 · 스텔노트 알림 봇");
  assert.match(webhook.body.embeds[0].description, /대시보드에 지연 표시가 계속 떠요/);
  const notion = calls.find((c) => c.url.includes("api.notion.com"));
  assert.ok(notion, "노션 제보 표에도 한 줄 넣는다");
});

test("모달 제보도 1분 쿨타임을 지킨다", async () => {
  const kv = makeKV();
  const fetchImpl = async () => ({ ok: true, status: 204, async json() { return null; } });
  const env = { STELNOTE_KV: kv, REPORT_WEBHOOK_URL: "https://discord.com/api/webhooks/1/token" };
  const first = await reportModalSubmit({ env, interaction: modalInteraction("첫 번째 제보입니다"), fetchImpl, now: NOW });
  await first.work();
  const second = await reportModalSubmit({ env, interaction: modalInteraction("두 번째 제보입니다"), fetchImpl, now: NOW + 5_000 });
  assert.equal(second.response.type, 4);
  assert.match(second.response.data.content, /60초에 한 번/);
});
