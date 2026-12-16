import assert from "node:assert/strict";
import test from "node:test";

import { editWebhookMessage, executeWebhook } from "../src/discord.js";

test("웹훅 보내기는 wait=true 일 때만 메시지 id 를 받는다", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, async json() { return { id: "12345" }; } };
  };

  const waited = await executeWebhook({
    webhookId: "wh1",
    webhookToken: "tok1",
    payload: { embeds: [{ title: "공지" }] },
    fetchImpl,
    wait: true,
  });
  assert.equal(calls[0].url, "https://discord.com/api/v10/webhooks/wh1/tok1?wait=true");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(waited.ok, true);
  assert.equal(waited.messageId, "12345");

  const plain = await executeWebhook({ webhookId: "wh1", webhookToken: "tok1", payload: {}, fetchImpl });
  assert.equal(calls[1].url, "https://discord.com/api/v10/webhooks/wh1/tok1");
  assert.equal(plain.messageId, null);
});

test("보낸 웹훅 메시지를 PATCH 로 고친다", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200 };
  };
  const result = await editWebhookMessage({
    webhookId: "wh1",
    webhookToken: "tok1",
    messageId: "msg-9",
    payload: { embeds: [{ title: "⏰ 18:20 방송 · 공지" }] },
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(calls[0].url, "https://discord.com/api/v10/webhooks/wh1/tok1/messages/msg-9");
  assert.equal(calls[0].init.method, "PATCH");
  assert.match(calls[0].init.body, /18:20/);
  assert.deepEqual(await editWebhookMessage({ webhookId: "", webhookToken: "", messageId: "", fetchImpl }), {
    ok: false,
    status: 0,
  });
});
