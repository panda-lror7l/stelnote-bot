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
    const target = String(url);
    // 점검 모드 설정 조회는 따로 답하고 세지 않는다.
    if (target.includes("/api/maintenance")) {
      return jsonResponse({ ok: true, all: false, locked: {}, features: [], updatedAt: 0 });
    }
    calls.push({ url: target, init });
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

test("/도움말 의 [🔒 개인정보 안내] 버튼은 디스코드 안에서만 보이는 요약을 돌려준다", async () => {
  const body = JSON.stringify({
    type: 3,
    token: "t",
    guild_id: "900",
    data: { custom_id: "help:privacy", component_type: 2 },
  });
  const response = await worker.fetch(signedRequest(body), env(), makeCtx());
  assert.equal(response.status, 200);
  const parsed = await response.json();
  assert.equal(parsed.type, 4, "바로 보여 주는 메시지 응답");
  assert.equal(parsed.data.flags, 64, "ephemeral — 누른 사람에게만");
  assert.equal(parsed.data.components, undefined, "버튼 없이 임베드만");
  const embed = parsed.data.embeds[0];
  assert.match(embed.title, /개인정보/);
  assert.match(embed.description, /저장하는 것/);
  assert.match(embed.description, /서버·채널 ID/);
  assert.match(embed.description, /\/제보/);
  assert.match(embed.description, /저장하지 않는 것/);
  assert.match(embed.description, /채팅 내용/);
  assert.match(embed.description, /비밀번호·결제 정보/);
  assert.match(embed.description, /삭제 방법/);
  assert.match(embed.description, /\/공지 해제/);
  assert.match(embed.description, /stelnote@yongji\.is-a\.dev/);
  // 외부 사이트 링크·내부 주소·비밀 이름 없음
  assert.doesNotMatch(embed.description, /https?:\/\//);
  assert.doesNotMatch(JSON.stringify(parsed), /workers\.dev|\/privacy\/|\/bots\//);
  assert.doesNotMatch(embed.description, /NOTION|WEBHOOK|TOKEN|SECRET/);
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

// ---- 💬 제보 답변 ----
const REPORT_MESSAGE = {
  id: "1582433978189615125",
  embeds: [
    {
      title: "✉️ 기타 문의 · 스텔노트 알림 봇",
      description: "```\n방송시작이랑 카페 공지 알람을 분리할 수 없나요?\n```",
      fields: [{ name: "보낸 사람", value: "hhht_41_42918 (1382974908543270933)" }],
    },
  ],
};

const OWNER_GUILD = "1546731361757569125";
const REPORT_CHANNEL = "1582008934456369304";
const OWNER = { id: "940763046463291472" };

function menuBody(user = OWNER) {
  return JSON.stringify({
    type: 2,
    token: "interaction-token",
    guild_id: OWNER_GUILD,
    channel_id: REPORT_CHANNEL,
    member: { user },
    data: {
      type: 3,
      name: "💬 제보 답변하기",
      target_id: REPORT_MESSAGE.id,
      resolved: { messages: { [REPORT_MESSAGE.id]: REPORT_MESSAGE } },
    },
  });
}

test("제보 카드를 우클릭하면 답변 입력창이 뜬다", async () => {
  const response = await worker.fetch(signedRequest(menuBody()), env(), makeCtx());
  const parsed = await response.json();
  assert.equal(parsed.type, 9, "모달 응답");
  assert.equal(parsed.data.custom_id, `reply_report_modal:stelnote:1382974908543270933:${REPORT_MESSAGE.id}`);
  assert.equal(parsed.data.components[0].components[0].custom_id, "답변");
});

test("제보 카드의 [💬 답변하기] 버튼도 같은 입력창을 연다", async () => {
  const body = JSON.stringify({
    type: 3,
    token: "interaction-token",
    guild_id: OWNER_GUILD,
    channel_id: REPORT_CHANNEL,
    member: { user: OWNER },
    message: REPORT_MESSAGE,
    data: { custom_id: "reply_report:stelnote:1382974908543270933", component_type: 2 },
  });
  const parsed = await (await worker.fetch(signedRequest(body), env(), makeCtx())).json();
  assert.equal(parsed.type, 9);
  assert.equal(parsed.data.custom_id, `reply_report_modal:stelnote:1382974908543270933:${REPORT_MESSAGE.id}`);
});

test("운영자가 아니면 제보 답변을 막는다", async () => {
  const parsed = await (await worker.fetch(signedRequest(menuBody({ id: "123456789012345678" })), env(), makeCtx())).json();
  assert.equal(parsed.type, 4);
  assert.match(parsed.data.content, /운영자만/);
});

test("제보 답변 모달을 내면 DM 을 보내고 채널에 기록을 남긴다", async () => {
  const interaction = {
    type: 5,
    token: "interaction-token",
    guild_id: OWNER_GUILD,
    channel_id: REPORT_CHANNEL,
    member: { user: OWNER },
    data: {
      custom_id: `reply_report_modal:stelnote:1382974908543270933:${REPORT_MESSAGE.id}`,
      components: [{ type: 1, components: [{ type: 4, custom_id: "답변", value: "다음 업데이트에서 나눠 둘게요." }] }],
    },
  };
  const ctx = makeCtx();
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    calls.push({ url: target, init });
    if (target.endsWith(`/messages/${REPORT_MESSAGE.id}`)) return jsonResponse(REPORT_MESSAGE);
    if (target.endsWith("/users/@me/channels")) return jsonResponse({ id: "dm-1" });
    return jsonResponse({ id: "sent-1" });
  };
  let response;
  try {
    response = await worker.fetch(
      signedRequest(JSON.stringify(interaction)),
      { ...env(), CLIP_BOT_TOKEN: "clip-token" },
      ctx
    );
    await Promise.all(ctx.jobs);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal((await response.json()).type, 5);
  assert.ok(calls.some((call) => call.url.endsWith("/channels/dm-1/messages")), "DM 발송");
  const note = calls.find((call) => call.url.endsWith(`/channels/${REPORT_CHANNEL}/messages`));
  assert.ok(note, "채널 기록");
  assert.equal(JSON.parse(note.init.body).message_reference.message_id, REPORT_MESSAGE.id);
  const patch = calls.find((call) => call.url.includes("/messages/@original"));
  assert.match(JSON.parse(patch.init.body).content, /답변을 DM 으로 보냈어요/);
});

test("보안 응답 헤더 — 공개 응답은 CORS 포함, 비공개 응답은 CORS 없음", async () => {
  const health = await worker.fetch(new Request("https://bot.test/health"), env(), makeCtx());
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  assert.equal(health.headers.get("x-frame-options"), "DENY");
  assert.equal(health.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(health.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
  assert.equal(health.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
  assert.equal(health.headers.get("access-control-allow-origin"), "*");
  assert.equal(health.headers.get("content-type"), "application/json; charset=utf-8");

  const commands = await worker.fetch(new Request("https://bot.test/commands"), env(), makeCtx());
  assert.equal(commands.status, 200);
  assert.equal(commands.headers.get("access-control-allow-origin"), "*");
  assert.equal(commands.headers.get("x-content-type-options"), "nosniff");

  const page = await worker.fetch(new Request("https://bot.test/"), env(), makeCtx());
  assert.equal(page.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  assert.match(page.headers.get("content-security-policy"), /style-src 'unsafe-inline'/);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors 'none'/);

  const guide = await worker.fetch(new Request("https://bot.test/guide"), env(), makeCtx());
  const csp = guide.headers.get("content-security-policy");
  assert.match(csp, /script-src 'unsafe-inline'/);
  assert.match(csp, /img-src https:\/\/raw\.githubusercontent\.com/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.equal(guide.headers.get("access-control-allow-origin"), null);

  const notFound = await worker.fetch(new Request("https://bot.test/nope"), env(), makeCtx());
  assert.equal(notFound.status, 404);
  assert.equal(notFound.headers.get("x-content-type-options"), "nosniff");
  assert.equal(notFound.headers.get("access-control-allow-origin"), null);

  const unauthorized = await worker.fetch(signedRequest(JSON.stringify({ type: 1 }), { badSignature: true }), env(), makeCtx());
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("x-frame-options"), "DENY");
  assert.equal(unauthorized.headers.get("access-control-allow-origin"), null);

  const events = await worker.fetch(new Request("https://bot.test/api/events"), env(), makeCtx());
  assert.equal(events.headers.get("access-control-allow-origin"), null);
  assert.equal(events.headers.get("x-content-type-options"), "nosniff");
});
