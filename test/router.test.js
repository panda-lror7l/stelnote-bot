import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import worker from "../src/index.js";
import { jsonResponse, makeFetch, makeKV, notice, statusPayload, NOW } from "./helpers.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const der = publicKey.export({ format: "der", type: "spki" });
const publicKeyHex = der.subarray(der.length - 32).toString("hex");

function signedRequest(body, { timestamp = "1765632000", badSignature = false } = {}) {
  const signature = sign(
    null,
    Buffer.concat([Buffer.from(timestamp, "utf8"), Buffer.from(body, "utf8")]),
    privateKey
  ).toString("hex");
  return new Request("https://bot.test/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": badSignature ? "00".repeat(64) : signature,
      "x-signature-timestamp": timestamp,
    },
    body,
  });
}

function makeCtx() {
  const jobs = [];
  return {
    jobs,
    waitUntil(promise) {
      jobs.push(promise);
    },
    passThroughOnException() {},
  };
}

const env = () => ({
  DISCORD_PUBLIC_KEY: publicKeyHex,
  DISCORD_APP_ID: "app-id",
  DISCORD_BOT_TOKEN: "bot-token",
  STELNOTE_KV: makeKV(),
  STELNOTE_API_BASE: "https://api.test",
});

test("봇 소개 페이지와 헬스를 돌려준다", async () => {
  const page = await worker.fetch(new Request("https://bot.test/"), env(), makeCtx());
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type"), /text\/html/);
  const text = await page.text();
  assert.match(text, /스텔노트 알림/);
  assert.match(text, /비공식/);

  const health = await worker.fetch(new Request("https://bot.test/health"), env(), makeCtx());
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.ok, true);
});

test("서명이 틀리면 401 로 막는다", async () => {
  const body = JSON.stringify({ type: 1 });
  const response = await worker.fetch(signedRequest(body, { badSignature: true }), env(), makeCtx());
  assert.equal(response.status, 401);
});

test("PING 은 PONG 으로 답한다", async () => {
  const body = JSON.stringify({ type: 1 });
  const response = await worker.fetch(signedRequest(body), env(), makeCtx());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { type: 1 });
});

test("없는 경로는 404", async () => {
  const response = await worker.fetch(new Request("https://bot.test/nope"), env(), makeCtx());
  assert.equal(response.status, 404);
});

test("슬래시 커맨드는 생각 중으로 답하고 결과를 나중에 붙인다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "a", webhookToken: "b", memberId: null, importantOnly: false }),
  });
  const requestEnv = { ...env(), STELNOTE_KV: kv };
  const interaction = {
    type: 2,
    id: "1",
    token: "interaction-token",
    guild_id: "900",
    data: { name: "공지", options: [{ name: "목록", type: 1, options: [] }] },
  };

  const ctx = makeCtx();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return jsonResponse({}, 200);
  };
  let response;
  try {
    response = await worker.fetch(signedRequest(JSON.stringify(interaction)), requestEnv, ctx);
    await Promise.all(ctx.jobs);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.type, 5);

  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /webhooks\/app-id\/interaction-token\/messages\/@original/);
  const patched = JSON.parse(calls[0].init.body);
  assert.match(patched.embeds[0].description, /<#111>/);
});

test("대시보드의 제보 버튼은 제보 모달을 띄운다", async () => {
  const body = JSON.stringify({ type: 3, token: "t", data: { custom_id: "report_from_dashboard" } });
  const response = await worker.fetch(signedRequest(body), env(), makeCtx());
  assert.equal(response.status, 200);
  const parsed = await response.json();
  assert.equal(parsed.type, 9, "모달 응답(type 9)");
  assert.equal(parsed.data.custom_id, "report_modal_from_dashboard");
  assert.equal(parsed.data.components[0].components[0].custom_id, "내용");
});

test("모르는 상호작용 종류는 안내만 한다", async () => {
  const body = JSON.stringify({ type: 5, token: "t" });
  const response = await worker.fetch(signedRequest(body), env(), makeCtx());
  assert.equal(response.status, 200);
  const parsed = await response.json();
  assert.equal(parsed.type, 4);
  assert.match(parsed.data.content, /지원하지 않는/);
});

test("Cron 은 조용히 돌고 실패해도 요청을 깨지 않는다", async () => {
  const ctx = makeCtx();
  await worker.scheduled({ scheduledTime: NOW }, { STELNOTE_KV: makeKV({ "state:ready": "x" }) }, ctx);
  await Promise.all(ctx.jobs);
  assert.ok(true);
});
