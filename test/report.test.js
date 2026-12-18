import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, runCommand } from "../src/commands.js";
import {
  cleanReportBody,
  findReportKind,
  kstDayLabel,
  reportCommand,
  reportTableRow,
} from "../src/report.js";
import { jsonResponse, makeFetch, makeKV, NOW } from "./helpers.js";

const TABLE_ID = "tbl-id";
const WEBHOOK = "https://discord.com/api/webhooks/1/webhook-token";

function interactionOf({ body = "알림이 자꾸 늦게 와요", kind = "bug", guildId = "1546731361757569125", userId = "940763046463291472", name = "yong" } = {}) {
  const options = [{ name: "내용", type: 3, value: body }];
  if (kind) options.push({ name: "유형", type: 3, value: kind });
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    member: { user: { id: userId, username: name, tag: `${name}#0001` } },
    data: { name: "제보", options },
  };
}

function envWith({ kv = makeKV(), fetchImpl } = {}) {
  return {
    DISCORD_BOT_TOKEN: "bot-token",
    NOTION_TOKEN: "notion-token",
    NOTION_FEEDBACK_TABLE_ID: TABLE_ID,
    REPORT_WEBHOOK_URL: WEBHOOK,
    STELNOTE_KV: kv,
    __fetch: fetchImpl,
  };
}

const rowsResponse = {
  results: [
    { id: "row-old", type: "table_row", table_row: { cells: [[{ plain_text: "2026.12.01" }]] } },
    { id: "row-empty", type: "table_row", table_row: { cells: [[], [], [], [], []] } },
    { id: "row-last", type: "table_row", table_row: { cells: [[{ plain_text: "2026.12.13" }], [{ plain_text: "🐞 오류 제보" }]] } },
  ],
};

function routes({ notionStatus = 200, webhookStatus = 204, rows = rowsResponse, guildStatus = 200 } = {}) {
  return {
    "/blocks/tbl-id/children": (target, init = {}) => {
      if (String(init.method || "GET").toUpperCase() === "GET") return jsonResponse(rows);
      return jsonResponse({ ok: true }, notionStatus);
    },
    "/guilds/1546731361757569125": () => jsonResponse({ id: "1546731361757569125", name: "타비 & 스텔" }, guildStatus),
    "/webhooks/1/webhook-token": () => jsonResponse({}, webhookStatus),
  };
}

test("/제보 정의는 내용(필수)과 유형(선택) 옵션을 가진다", () => {
  const command = COMMANDS.find((item) => item.name === "제보");
  assert.ok(command);
  assert.equal(command.options[0].name, "내용");
  assert.equal(command.options[0].required, true);
  assert.equal(command.options[0].min_length, 5);
  assert.equal(command.options[0].max_length, 1000);
  assert.equal(command.options[1].name, "유형");
  assert.equal(command.options[1].required, false);
  assert.deepEqual(command.options[1].choices.map((choice) => choice.name), ["버그", "건의·아이디어", "기타"]);
});

test("/제보 는 노션 표에 한 줄을 남기고 운영자 채널로 카드를 보낸다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  const result = await runCommand({ interaction: interactionOf(), env, fetchImpl, now: NOW });

  assert.equal(result.response.type, 5);
  assert.equal(result.response.data.flags, 64);
  assert.equal(typeof result.work, "function");

  const payload = await result.work();
  assert.match(payload.content, /제보 접수 완료/);
  assert.match(payload.content, /오류 제보/);

  const patch = fetchImpl.calls.find((call) => call.init && call.init.method === "PATCH");
  assert.ok(patch);
  const body = JSON.parse(patch.init.body);
  const cells = body.children[0].table_row.cells;
  assert.equal(body.after, "row-last");
  assert.equal(cells[0][0].text.content, kstDayLabel(NOW));
  assert.equal(cells[1][0].text.content, "🐞 오류 제보");
  assert.match(cells[2][0].text.content, /^\[스텔노트 알림 봇\] 알림이 자꾸 늦게 와요$/);
  assert.equal(cells[3][0].text.content, "📥 접수");
  assert.match(cells[4][0].text.content, /타비 & 스텔 \(1546731361757569125\)/);
  assert.match(cells[4][0].text.content, /yong#0001 \(940763046463291472\)/);

  const hook = fetchImpl.calls.find((call) => call.url.startsWith(WEBHOOK));
  assert.ok(hook);
  assert.match(hook.url, /with_components=true/);
  const card = JSON.parse(hook.init.body);
  assert.equal(card.allowed_mentions.parse.length, 0);
  assert.match(card.avatar_url, /\/assets\/logo-512\.png$/, "제보 카드도 웹훅 기본 프로필 대신 봇 로고를 쓴다");
  assert.match(card.embeds[0].title, /오류 제보 · 스텔노트 알림 봇/);
  assert.match(card.embeds[0].description, /알림이 자꾸 늦게 와요/);
  // 카드 아래 [💬 답변하기] 버튼 — 누르면 이 봇이 답변 입력창을 띄운다.
  assert.equal(card.components[0].components[0].custom_id, "reply_report:stelnote:940763046463291472");

  assert.equal(await kv.get("report:cd:940763046463291472"), String(NOW));
});

test("같은 사람이 1분 안에 또 보내면 접수하지 않는다", async () => {
  const kv = makeKV({ "report:cd:940763046463291472": String(NOW - 5000) });
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  const result = await runCommand({ interaction: interactionOf(), env, fetchImpl, now: NOW });

  assert.equal(result.response.type, 4);
  assert.equal(result.response.data.flags, 64);
  assert.match(result.response.data.content, /60초에 한 번/);
  assert.equal(result.work, undefined);
  assert.equal(fetchImpl.calls.length, 0);
});

test("내용이 5자보다 짧으면 보내지 않는다", async () => {
  const fetchImpl = makeFetch(routes());
  const env = envWith({ fetchImpl });
  const result = await reportCommand({ env, interaction: interactionOf({ body: "짧음" }), fetchImpl, now: NOW });

  assert.match(result.response.data.content, /5자 이상/);
  assert.equal(result.work, undefined);
  assert.equal(fetchImpl.calls.length, 0);
});

test("시크릿이 하나도 없으면 연결 안 됨을 알린다", async () => {
  const fetchImpl = makeFetch(routes());
  const env = { STELNOTE_KV: makeKV(), __fetch: fetchImpl };
  const result = await reportCommand({ env, interaction: interactionOf(), fetchImpl, now: NOW });

  assert.match(result.response.data.content, /아직 연결되지 않았어요/);
  assert.equal(result.work, undefined);
});

test("노션 저장이 실패해도 디스코드로 갔으면 접수로 본다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes({ notionStatus: 500 }));
  const env = envWith({ kv, fetchImpl });
  const result = await reportCommand({ env, interaction: interactionOf({ kind: "idea" }), fetchImpl, now: NOW });
  const payload = await result.work();

  assert.match(payload.content, /제보 접수 완료/);
  assert.match(payload.content, /일부가 늦게 도착할 수 있어요/);
  assert.equal(await kv.get("report:cd:940763046463291472"), String(NOW));
});

test("두 곳 모두 실패하면 다시 보내 달라고 안내하고 쿨타임을 잡지 않는다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes({ notionStatus: 500, webhookStatus: 500 }));
  const env = envWith({ kv, fetchImpl });
  const result = await reportCommand({ env, interaction: interactionOf(), fetchImpl, now: NOW });
  const payload = await result.work();

  assert.match(payload.content, /다시 한 번 보내/);
  assert.equal(await kv.get("report:cd:940763046463291472"), null);
});

test("유형을 비우면 기타 문의로 기록한다", async () => {
  const fetchImpl = makeFetch(routes());
  const env = envWith({ fetchImpl });
  const result = await reportCommand({ env, interaction: interactionOf({ kind: "" }), fetchImpl, now: NOW });
  await result.work();

  const patch = fetchImpl.calls.find((call) => call.init && call.init.method === "PATCH");
  const cells = JSON.parse(patch.init.body).children[0].table_row.cells;
  assert.equal(cells[1][0].text.content, "✉️ 기타 문의");
});

test("표에서 내용이 있는 마지막 줄 뒤에 붙인다 — 못 찾으면 after 없이 보낸다", async () => {
  const fetchImpl = makeFetch(routes({ rows: { results: [] } }));
  const env = envWith({ fetchImpl });
  const result = await reportCommand({ env, interaction: interactionOf(), fetchImpl, now: NOW });
  await result.work();

  const patch = fetchImpl.calls.find((call) => call.init && call.init.method === "PATCH");
  assert.equal(JSON.parse(patch.init.body).after, undefined);
});

test("본문 정리·유형 찾기·KST 날짜", () => {
  assert.equal(cleanReportBody("  a\r\n\r\n\r\n\r\nb  "), "a\n\n\nb");
  assert.equal(findReportKind("BUG").value, "bug");
  assert.equal(findReportKind("없는값").value, "other");
  assert.equal(findReportKind(undefined).label, "✉️ 기타 문의");
  assert.equal(kstDayLabel(Date.parse("2026-12-14T15:30:00.000Z")), "2026.12.15");
  const row = reportTableRow({
    kind: findReportKind("other"),
    body: "가".repeat(400),
    user: { id: "1", username: "u" },
    guild: {},
    now: NOW,
  });
  assert.equal(row[2][0].text.content.length, 260);
  assert.equal(row[4][0].text.content, "디스코드 /제보 · DM · u (1)");
});
