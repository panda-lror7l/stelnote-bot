import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, runCommand } from "../src/commands.js";
import {
  REPORT_STATUSES,
  getReportRecord,
  getUserReportIds,
  nextReportId,
  normalizeReportId,
  reportCardEmbed,
  reportStatusEmbed,
  markReportAnswered,
} from "../src/reportStatus.js";
import { replyModalSubmit } from "../src/reply.js";
import { jsonResponse, makeFetch, makeKV, NOW } from "./helpers.js";

const TABLE_ID = "tbl-id";
const WEBHOOK = "https://discord.com/api/webhooks/1/webhook-token";
const OWNER_GUILD = "1546731361757569125";
const REPORT_CHANNEL = "1582008934456369304";
const OWNER_ID = "940763046463291472";
const OWNER = { id: OWNER_ID, username: "yong" };
const USER_ID = "1382974908543270933";

function interactionOf({
  name = "제보",
  body = "알림이 자꾸 늦게 와요",
  kind = "bug",
  guildId = OWNER_GUILD,
  userId = USER_ID,
  name_ = "hhht",
} = {}) {
  const options = [{ name: "내용", type: 3, value: body }];
  if (kind) options.push({ name: "유형", type: 3, value: kind });
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    member: { user: { id: userId, username: name_, tag: `${name_}#0001` } },
    data: { name, options },
  };
}

function routes({ cardId = "card-msg-1" } = {}) {
  return {
    "/blocks/tbl-id/children": (target, init = {}) => {
      if (String(init.method || "GET").toUpperCase() === "GET") {
        return jsonResponse({ results: [{ id: "row-last", type: "table_row", table_row: { cells: [[{ plain_text: "2026.12.01" }]] } }] });
      }
      return jsonResponse({ ok: true });
    },
    [`/guilds/${OWNER_GUILD}`]: () => jsonResponse({ id: OWNER_GUILD, name: "타비 & 스텔" }),
    "/webhooks/1/webhook-token": (target, init = {}) => {
      const method = String(init.method || "GET").toUpperCase();
      if (method === "PATCH") return jsonResponse({ ok: true });
      return jsonResponse({ id: cardId, channel_id: REPORT_CHANNEL }, 200);
    },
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

async function submitReport(env, { fetchImpl, now = NOW, ...args } = {}) {
  const interaction = interactionOf(args);
  const result = await runCommand({ interaction, env, fetchImpl, now });
  const payload = await result.work();
  return { result, payload, interaction, now };
}

test("제보 번호는 R-1001 부터 순서대로 붙는다", async () => {
  const kv = makeKV();
  assert.equal(await nextReportId(kv), "R-1001");
  assert.equal(await nextReportId(kv), "R-1002");
  assert.equal(normalizeReportId("r-1007"), "R-1007");
  assert.equal(normalizeReportId("1008"), "R-1008");
  assert.equal(normalizeReportId("제보"), "");
  assert.equal(normalizeReportId(""), "");
});

test("/제보 를 보내면 제보 번호·상태(접수됨)를 KV와 카드에 남긴다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  const { payload } = await submitReport(env, { fetchImpl });

  // 접수 안내 — 번호와 상태 확인 버튼
  assert.match(payload.content, /제보 접수 완료/);
  assert.match(payload.content, /제보 번호: \*\*R-1001\*\*/);
  assert.match(payload.content, /\/제보확인/);
  const statusButton = payload.components[0].components[0];
  assert.equal(statusButton.custom_id, `report_status:${USER_ID}`);
  assert.equal(statusButton.label, "📋 내 제보 상태 보기");

  // 운영자 채널 카드 — 제보 번호·상태 칸과 상태 변경 선택 상자
  const hook = fetchImpl.calls.find((call) => call.url.startsWith(WEBHOOK) && call.init.method === "POST");
  assert.ok(hook);
  assert.match(hook.url, /with_components=true/);
  assert.match(hook.url, /wait=true/);
  const card = JSON.parse(hook.init.body);
  const embed = card.embeds[0];
  const numberField = embed.fields.find((field) => field.name === "제보 번호");
  const statusField = embed.fields.find((field) => field.name === "상태");
  assert.equal(numberField.value, "`R-1001`");
  assert.equal(statusField.value, "📥 접수됨");
  assert.equal(card.components[0].components[0].custom_id, `reply_report:stelnote:${USER_ID}`);
  const select = card.components[1].components[0];
  assert.equal(select.custom_id, "report_status_select:R-1001");
  assert.equal(select.options.find((option) => option.default).value, "접수됨");
  assert.deepEqual(select.options.map((option) => option.value), REPORT_STATUSES);

  // KV 기록
  const record = await getReportRecord(kv, "R-1001");
  assert.equal(record.status, "접수됨");
  assert.equal(record.cardMessageId, "card-msg-1");
  assert.equal(record.userId, USER_ID);
  assert.deepEqual(await getUserReportIds(kv, USER_ID), ["R-1001"]);
  assert.equal(await kv.get("report:seq"), "1001");
});

test("두 번째 제보는 R-1002 — 같은 사람 목록에 차례로 쌓인다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  await submitReport(env, { fetchImpl, now: NOW });
  await kv.delete(`report:cd:${USER_ID}`);
  await submitReport(env, { fetchImpl, now: NOW + 61_000, body: "두 번째 제보 내용이에요" });

  assert.deepEqual(await getUserReportIds(kv, USER_ID), ["R-1001", "R-1002"]);
  assert.equal((await getReportRecord(kv, "R-1002")).body, "두 번째 제보 내용이에요");
});

test("/제보확인 은 내 최근 제보의 처리 상태만 보여 준다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  await submitReport(env, { fetchImpl, now: NOW });
  await kv.delete(`report:cd:${USER_ID}`);
  await submitReport(env, { fetchImpl, now: NOW + 61_000, body: "두 번째 제보 내용이에요" });

  const interaction = {
    type: 2,
    token: "t",
    guild_id: OWNER_GUILD,
    member: { user: { id: USER_ID, username: "hhht" } },
    data: { name: "제보확인", options: [] },
  };
  const result = await runCommand({ interaction, env, fetchImpl, now: NOW });
  assert.equal(result.response.type, 4);
  assert.equal(result.response.data.flags, 64);
  const embed = result.response.data.embeds[0];
  assert.equal(embed.title, "📋 내 제보 처리 상태");
  assert.equal(embed.fields.length, 2);
  assert.match(embed.fields[0].name, /^R-1002 · 🐞 오류 제보 · 📥 접수됨/);
  assert.match(embed.fields[1].name, /^R-1001 · 🐞 오류 제보 · 📥 접수됨/);

  // 다른 사람은 아직 보낸 제보가 없다
  const other = await runCommand({
    interaction: { ...interaction, member: { user: { id: "555", username: "other" } } },
    env,
    fetchImpl,
    now: NOW,
  });
  assert.match(other.response.data.embeds[0].description, /아직 보낸 제보가 없어요/);
});

test("접수 안내의 [내 제보 상태 보기] 버튼도 같은 상태를 돌려준다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  await submitReport(env, { fetchImpl });

  const worker = (await import("../src/index.js")).default;
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  const publicKeyHex = der.subarray(der.length - 32).toString("hex");
  const body = JSON.stringify({
    type: 3,
    token: "t",
    guild_id: OWNER_GUILD,
    member: { user: { id: USER_ID, username: "hhht" } },
    data: { custom_id: `report_status:${USER_ID}`, component_type: 2 },
  });
  const timestamp = "1765632000";
  const signature = sign(null, Buffer.concat([Buffer.from(timestamp), Buffer.from(body)]), privateKey).toString("hex");
  const request = new Request("https://bot.test/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": signature,
      "x-signature-timestamp": timestamp,
    },
    body,
  });
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const response = await worker.fetch(request, { ...env, DISCORD_PUBLIC_KEY: publicKeyHex }, ctx);
  assert.equal(response.status, 200);
  const parsed = await response.json();
  assert.equal(parsed.type, 4);
  assert.equal(parsed.data.flags, 64);
  assert.match(parsed.data.embeds[0].fields[0].name, /R-1001/);
});

test("제보 카드의 처리 상태 선택 상자 — 운영자만, 상태를 바꾸고 카드를 다시 그린다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  await submitReport(env, { fetchImpl });

  const selectInteraction = ({ userId = OWNER_ID, channelId = REPORT_CHANNEL, value = "확인 중" } = {}) => ({
    type: 3,
    token: "t",
    guild_id: OWNER_GUILD,
    channel_id: channelId,
    member: { user: { id: userId, username: "someone" } },
    message: { id: "card-msg-1" },
    data: { custom_id: "report_status_select:R-1001", component_type: 3, values: [value] },
  });

  // 운영자가 아니면 막힌다
  const stranger = await workerFetch(env, selectInteraction({ userId: "123456789012345678" }));
  assert.equal(stranger.type, 4);
  assert.match(stranger.data.content, /운영자만/);
  assert.equal((await getReportRecord(kv, "R-1001")).status, "접수됨");

  // 다른 채널에서는 막힌다
  const wrongChannel = await workerFetch(env, selectInteraction({ channelId: "777" }));
  assert.equal(wrongChannel.type, 4);
  assert.match(wrongChannel.data.content, /제보 카드/);

  // 운영자가 확인 중으로 바꾸면 카드 메시지를 새 상태로 다시 그린다(type 7)
  const changed = await workerFetch(env, selectInteraction({ value: "확인 중" }));
  assert.equal(changed.type, 7);
  const embed = changed.data.embeds[0];
  assert.equal(embed.fields.find((field) => field.name === "상태").value, "🔍 확인 중");
  const select = changed.data.components[1].components[0];
  assert.equal(select.options.find((option) => option.default).value, "확인 중");
  assert.equal((await getReportRecord(kv, "R-1001")).status, "확인 중");

  // 모르는 상태 값은 거절
  const invalid = await workerFetch(env, selectInteraction({ value: "없는 상태" }));
  assert.equal(invalid.type, 4);
  assert.match(invalid.data.content, /모르는 처리 상태/);

  // 없는 제보 번호
  const missing = await workerFetch(env, {
    ...selectInteraction({ value: "반영 완료" }),
    data: { custom_id: "report_status_select:R-9999", component_type: 3, values: ["반영 완료"] },
  });
  assert.equal(missing.type, 4);
  assert.match(missing.data.content, /찾지 못했어요/);
});

async function workerFetch(env, interaction) {
  const worker = (await import("../src/index.js")).default;
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const der = publicKey.export({ format: "der", type: "spki" });
  const publicKeyHex = der.subarray(der.length - 32).toString("hex");
  const body = JSON.stringify(interaction);
  const timestamp = "1765632000";
  const signature = sign(null, Buffer.concat([Buffer.from(timestamp), Buffer.from(body)]), privateKey).toString("hex");
  const request = new Request("https://bot.test/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": signature,
      "x-signature-timestamp": timestamp,
    },
    body,
  });
  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const response = await worker.fetch(request, { ...env, DISCORD_PUBLIC_KEY: publicKeyHex }, ctx);
  return response.json();
}

test("제보 카드에서 답변을 보내면 그 제보가 '답변 완료'가 되고 카드도 고쳐진다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch({
    ...routes(),
    "/users/@me/channels": () => jsonResponse({ id: "dm-1" }),
    "/channels/dm-1/messages": () => jsonResponse({ id: "dm-message-1" }),
    [`/channels/${REPORT_CHANNEL}/messages`]: () => jsonResponse({ id: "note-1" }),
  });
  const env = envWith({ kv, fetchImpl });
  await submitReport(env, { fetchImpl });

  const interaction = {
    type: 5,
    token: "t",
    guild_id: OWNER_GUILD,
    channel_id: REPORT_CHANNEL,
    member: { user: OWNER },
    data: {
      custom_id: `reply_report_modal:stelnote:${USER_ID}:0:R-1001`,
      components: [{ type: 1, components: [{ type: 4, custom_id: "답변", value: "다음 업데이트에서 고칠게요" }] }],
    },
  };
  const result = replyModalSubmit({ env, interaction, fetchImpl, now: NOW + 5000 });
  const payload = await result.work();
  assert.match(payload.content, /답변을 DM 으로 보냈어요/);

  const record = await getReportRecord(kv, "R-1001");
  assert.equal(record.status, "답변 완료");
  assert.equal(record.answeredAt, new Date(NOW + 5000).toISOString());

  const patch = fetchImpl.calls.find(
    (call) => call.url.startsWith(WEBHOOK) && call.init.method === "PATCH" && call.url.includes("/messages/card-msg-1")
  );
  assert.ok(patch, "카드 메시지를 PATCH 로 고친다");
  const patched = JSON.parse(patch.init.body);
  assert.equal(patched.embeds[0].fields.find((field) => field.name === "상태").value, "💬 답변 완료");
});

test("제보 번호가 없는 예전 카드·/답변 은 그 사람의 최근 미답변 제보를 '답변 완료'로", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  await submitReport(env, { fetchImpl, now: NOW });
  await kv.delete(`report:cd:${USER_ID}`);
  await submitReport(env, { fetchImpl, now: NOW + 61_000, body: "두 번째 제보 내용이에요" });

  const record = await markReportAnswered({ env, userId: USER_ID, now: NOW + 120_000, fetchImpl });
  assert.equal(record.id, "R-1002");
  assert.equal((await getReportRecord(kv, "R-1002")).status, "답변 완료");
  assert.equal((await getReportRecord(kv, "R-1001")).status, "접수됨", "이미 답변한 제보는 그대로");
});

test("/제보상태 — 운영자가 번호로 상태를 바꾸고 카드도 고친다", async () => {
  const kv = makeKV();
  const fetchImpl = makeFetch(routes());
  const env = envWith({ kv, fetchImpl });
  await submitReport(env, { fetchImpl });

  const admin = {
    type: 2,
    token: "t",
    guild_id: OWNER_GUILD,
    channel_id: "777",
    member: { user: OWNER },
    data: {
      name: "제보상태",
      options: [
        { name: "번호", type: 3, value: "r-1001" },
        { name: "상태", type: 3, value: "반영 완료" },
      ],
    },
  };
  const result = await runCommand({ interaction: admin, env, fetchImpl, now: NOW + 1000 });
  assert.equal(result.response.type, 5);
  const payload = await result.work();
  assert.match(payload.content, /R-1001 상태를 \*\*반영 완료\*\* 로 바꿨어요/);
  assert.equal((await getReportRecord(kv, "R-1001")).status, "반영 완료");
  assert.ok(fetchImpl.calls.some((call) => call.init.method === "PATCH" && call.url.includes("/messages/card-msg-1")));

  // 운영자가 아니면 거절
  const stranger = await runCommand({
    interaction: { ...admin, member: { user: { id: "123", username: "x" } } },
    env,
    fetchImpl,
    now: NOW + 2000,
  });
  assert.match(stranger.response.data.content, /운영자만/);

  // 모르는 번호·상태
  const badNumber = await runCommand({
    interaction: {
      ...admin,
      data: { name: "제보상태", options: [{ name: "번호", value: "제보" }, { name: "상태", value: "확인 중" }] },
    },
    env,
    fetchImpl,
    now: NOW + 3000,
  });
  assert.match(badNumber.response.data.content, /R-1001/);

  const badStatus = await runCommand({
    interaction: {
      ...admin,
      data: { name: "제보상태", options: [{ name: "번호", value: "R-1001" }, { name: "상태", value: "몰라" }] },
    },
    env,
    fetchImpl,
    now: NOW + 4000,
  });
  assert.match(badStatus.response.data.content, /접수됨 · 확인 중 · 반영 완료 · 답변 완료/);
});

test("상태 안내 임베드 — 기록이 없으면 안내문, 있으면 최근순", () => {
  const empty = reportStatusEmbed([]);
  assert.match(empty.description, /아직 보낸 제보가 없어요/);
  const record = {
    id: "R-1001",
    kindLabel: "🐞 오류 제보",
    body: "내용",
    status: "확인 중",
    createdAt: new Date(NOW).toISOString(),
    updatedAt: new Date(NOW + 1000).toISOString(),
  };
  const embed = reportStatusEmbed([record]);
  assert.match(embed.fields[0].name, /R-1001 · 🐞 오류 제보 · 🔍 확인 중/);
  assert.match(embed.fields[0].value, /> 내용/);
  const card = reportCardEmbed({ ...record, userId: "1", userName: "u", guildId: "9", guildName: "g" });
  assert.equal(card.fields.find((field) => field.name === "제보 번호").value, "`R-1001`");
  assert.equal(card.fields.find((field) => field.name === "상태").value, "🔍 확인 중");
});

test("/제보확인 커맨드 정의와 /제보 기존 옵션 유지", () => {
  const confirm = COMMANDS.find((command) => command.name === "제보확인");
  assert.ok(confirm);
  assert.equal(confirm.options, undefined);
  const report = COMMANDS.find((command) => command.name === "제보");
  assert.equal(report.options.length, 2, "/제보 는 기존처럼 내용·유형 옵션만 가진다");
});
