import assert from "node:assert/strict";
import test from "node:test";
import {
  OWNER_GUILD_ID,
  OWNER_ID,
  REPORT_BOTS,
  REPORT_CHANNEL_ID,
  answerEmbed,
  authorize,
  cleanAnswer,
  failureText,
  parsePersonField,
  parseReplyId,
  postNote,
  quoteOf,
  readReport,
  replyButtonResponse,
  replyButtonRow,
  replyCommand,
  replyMenuResponse,
  replyModal,
  replyModalSubmit,
  sendAnswerDm,
} from "../src/reply.js";
import { sendReportWebhook } from "../src/report.js";
import { jsonResponse, makeFetch, NOW } from "./helpers.js";

// 실제 #봇-제보 에 도착한 카드 모양 그대로.
const STELNOTE_MESSAGE = {
  id: "1582433978189615125",
  embeds: [
    {
      title: "✉️ 기타 문의 · 스텔노트 알림 봇",
      description: "```\n방송시작이랑 카페 공지 알람을 분리할 수 없나요? 카페 공지만 왔으면 좋겠어요\n```",
      fields: [
        { name: "보낸 사람", value: "hhht_41_42918 (1382974908543270933)", inline: true },
        { name: "서버", value: "Stellive✨ (1564171183677767711)", inline: true },
        { name: "시각", value: "<t:1797352059:f>", inline: false },
      ],
      footer: { text: "/제보 · 스텔노트 비공식 봇" },
    },
  ],
};

const CLIP_MESSAGE = {
  id: "1582024873201369221",
  embeds: [
    {
      title: "✉️ 기타 문의 · 자동클립 수집 봇",
      description: "```\nㅌㅅㅌㅅㅌ\n```",
      fields: [{ name: "보낸 사람", value: "yong_arc. (940763046463291472)", inline: true }],
      footer: { text: "/제보 · 스텔노트 비공식 봇" },
    },
  ],
};

const OWNER = { id: OWNER_ID, username: "yong_arc." };

function ownerInteraction(extra = {}) {
  return { guild_id: OWNER_GUILD_ID, channel_id: REPORT_CHANNEL_ID, member: { user: OWNER }, ...extra };
}

function menuInteraction({ messageId = STELNOTE_MESSAGE.id, userId = OWNER_ID, guildId = OWNER_GUILD_ID, channelId = REPORT_CHANNEL_ID } = {}) {
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    channel_id: channelId,
    member: { user: { id: userId, username: "someone" } },
    data: { type: 3, name: "💬 제보 답변하기", target_id: messageId, resolved: { messages: { [messageId]: STELNOTE_MESSAGE } } },
  };
}

function buttonInteraction({ customId = `reply_report:stelnote:1382974908543270933`, message = STELNOTE_MESSAGE, userId = OWNER_ID } = {}) {
  return {
    type: 3,
    token: "interaction-token",
    guild_id: OWNER_GUILD_ID,
    channel_id: REPORT_CHANNEL_ID,
    member: { user: { id: userId, username: "someone" } },
    message,
    data: { custom_id: customId, component_type: 2 },
  };
}

function modalInteraction({ customId, answer = "다음 업데이트에서 카페 공지만 따로 받을 수 있게 나눠 둘게요.", userId = OWNER_ID } = {}) {
  return {
    type: 5,
    token: "interaction-token",
    guild_id: OWNER_GUILD_ID,
    channel_id: REPORT_CHANNEL_ID,
    member: { user: { id: userId, username: "someone" } },
    data: { custom_id: customId, components: [{ type: 1, components: [{ type: 4, custom_id: "답변", value: answer }] }] },
  };
}

test("제보 카드에서 보낸 사람·봇·원문을 읽는다", () => {
  const report = readReport(STELNOTE_MESSAGE);
  assert.equal(report.userId, "1382974908543270933");
  assert.equal(report.userName, "hhht_41_42918");
  assert.equal(report.botType, "stelnote");
  assert.equal(report.quote, "방송시작이랑 카페 공지 알람을 분리할 수 없나요? 카페 공지만 왔으면 좋겠어요");
});

test("자동클립 수집 봇 제보도 구분한다", () => {
  const report = readReport(CLIP_MESSAGE);
  assert.equal(report.botType, "clip");
  assert.equal(report.userId, OWNER_ID);
  assert.equal(report.quote, "ㅌㅅㅌㅅㅌ");
});

test("제보 카드가 아니면 null", () => {
  assert.equal(readReport({ embeds: [{ title: "공지", description: "새 글" }] }), null);
  assert.equal(readReport({ embeds: [] }), null);
  assert.equal(readReport(null), null);
  assert.equal(readReport({ embeds: [{ fields: [{ name: "보낸 사람", value: "(없음)" }] }] }), null);
});

test("보낸 사람 칸에서 괄호 안 숫자만 ID 로 꺼낸다", () => {
  assert.deepEqual(parsePersonField("hhht_41_42918 (1382974908543270933)"), {
    userId: "1382974908543270933",
    userName: "hhht_41_42918",
  });
  assert.deepEqual(parsePersonField("(940763046463291472)"), { userId: "940763046463291472", userName: "" });
  assert.deepEqual(parsePersonField("이름만"), { userId: "", userName: "이름만" });
  assert.deepEqual(parsePersonField(""), { userId: "", userName: "" });
});

test("코드 블록을 벗겨 내고 너무 길면 자른다", () => {
  assert.equal(quoteOf("```\n본문\n```"), "본문");
  assert.equal(quoteOf("본문"), "본문");
  assert.equal(quoteOf(""), "");
  assert.equal(quoteOf(`\`\`\`\n${"가".repeat(1200)}\n\`\`\``).length, 900);
});

test("버튼·모달 custom_id 를 만들고 되읽는다", () => {
  const row = replyButtonRow("clip", OWNER_ID);
  assert.equal(row.components[0].custom_id, `reply_report:clip:${OWNER_ID}`);
  assert.equal(row.components[0].label, "💬 답변하기");
  assert.deepEqual(parseReplyId(row.components[0].custom_id), {
    botType: "clip",
    userId: OWNER_ID,
    messageId: "",
    reportId: "",
  });

  const modal = replyModal({ botType: "stelnote", userId: "1382974908543270933", messageId: "1582433978189615125" });
  assert.equal(modal.type, 9);
  assert.equal(modal.data.components[0].components[0].custom_id, "답변");
  assert.equal(modal.data.components[0].components[0].style, 2);
  assert.equal(modal.data.components[0].components[0].max_length, 1800);
  assert.deepEqual(parseReplyId(modal.data.custom_id, "reply_report_modal"), {
    botType: "stelnote",
    userId: "1382974908543270933",
    messageId: "1582433978189615125",
    reportId: "",
  });

  assert.equal(parseReplyId("other:clip:123"), null);
  assert.equal(parseReplyId("reply_report:unknown:123"), null);
  assert.equal(parseReplyId("reply_report:clip"), null);
});

test("운영자·서버·채널만 통과한다", () => {
  assert.equal(authorize(ownerInteraction(), { needChannel: true }).ok, true);

  const other = menuInteraction({ userId: "123456789012345678" });
  // 다른 사람은 운영자가 아니므로 막힌다.
  const stranger = authorize(other, { needChannel: true });
  assert.equal(stranger.ok, false);
  assert.match(stranger.reason, /운영자/);

  const wrongGuild = authorize({ guild_id: "999", channel_id: REPORT_CHANNEL_ID, member: { user: OWNER } }, { needChannel: true });
  assert.equal(wrongGuild.ok, false);
  assert.match(wrongGuild.reason, /서버/);

  const wrongChannel = authorize({ guild_id: OWNER_GUILD_ID, channel_id: "777", member: { user: OWNER } }, { needChannel: true });
  assert.equal(wrongChannel.ok, false);
  assert.match(wrongChannel.reason, /제보 카드/);

  // /답변 은 채널을 가리지 않는다.
  const otherChannel = authorize({ guild_id: OWNER_GUILD_ID, channel_id: "777", member: { user: OWNER } });
  assert.equal(otherChannel.ok, true);
});

test("우클릭 메뉴는 제보 카드에만 답변 입력창을 띄운다", () => {
  const response = replyMenuResponse({ interaction: menuInteraction() });
  assert.equal(response.type, 9);
  assert.equal(response.data.title, "제보 답변 보내기");
  assert.equal(response.data.custom_id, `reply_report_modal:stelnote:1382974908543270933:${STELNOTE_MESSAGE.id}`);

  const notReport = menuInteraction();
  notReport.data.resolved.messages[STELNOTE_MESSAGE.id] = { id: "1", content: "안녕" };
  const rejected = replyMenuResponse({ interaction: notReport });
  assert.equal(rejected.data.flags, 1 << 6);
  assert.match(rejected.data.content, /제보 카드에서만/);

  const stranger = menuInteraction({ userId: "123456789012345678" });
  assert.match(replyMenuResponse({ interaction: stranger }).data.content, /운영자/);
});

test("카드 아래 버튼도 같은 입력창을 연다", () => {
  const response = replyButtonResponse({ interaction: buttonInteraction() });
  assert.equal(response.type, 9);
  assert.equal(response.data.custom_id, `reply_report_modal:stelnote:1382974908543270933:${STELNOTE_MESSAGE.id}`);
  // 모달 자리 표시 문구는 원문 일부
  assert.match(response.data.components[0].components[0].placeholder, /방송시작/);
});

test("모달 제출 → DM 발송 → #봇-제보 답글", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith(`/messages/${STELNOTE_MESSAGE.id}`)) return jsonResponse(STELNOTE_MESSAGE);
    if (String(url).endsWith("/users/@me/channels")) return jsonResponse({ id: "dm-1" });
    if (String(url).endsWith("/channels/dm-1/messages")) return jsonResponse({ id: "dm-message-1" });
    if (String(url).endsWith("/channels/1582008934456369304/messages")) return jsonResponse({ id: "note-1" });
    return jsonResponse({ message: "not found" }, 404);
  };

  const env = { DISCORD_BOT_TOKEN: "bot-token", CLIP_BOT_TOKEN: "clip-token" };
  const interaction = modalInteraction({
    customId: `reply_report_modal:stelnote:1382974908543270933:${STELNOTE_MESSAGE.id}`,
  });
  const result = replyModalSubmit({ env, interaction, fetchImpl, now: NOW });
  assert.equal(result.response.type, 5, "생각 중으로 먼저 답한다");
  const payload = await result.work();

  assert.match(payload.content, /답변을 DM 으로 보냈어요/);

  const dmChannelCall = calls.find((call) => call.url.endsWith("/users/@me/channels"));
  assert.deepEqual(JSON.parse(dmChannelCall.init.body), { recipient_id: "1382974908543270933" });
  assert.equal(dmChannelCall.init.headers.authorization, "Bot bot-token");

  const dmCall = calls.find((call) => call.url.endsWith("/channels/dm-1/messages"));
  const dmBody = JSON.parse(dmCall.init.body);
  assert.equal(dmBody.embeds[0].title, "💬 운영자 답변");
  assert.match(dmBody.embeds[0].description, /카페 공지만 따로 받을 수 있게/);
  assert.match(dmBody.embeds[0].fields[0].value, /분리할 수 없나요/);
  assert.match(dmBody.embeds[0].footer.text, /스텔노트 알림 봇/);

  const noteCall = calls.find((call) => call.url.endsWith("/channels/1582008934456369304/messages"));
  const noteBody = JSON.parse(noteCall.init.body);
  assert.equal(noteBody.message_reference.message_id, STELNOTE_MESSAGE.id);
  assert.equal(noteBody.embeds[0].title, "✅ 답변 전달 완료");
  assert.match(noteBody.embeds[0].fields[0].value, /hhht_41_42918/);
});

test("자동클립 수집 봇 제보 답변은 클립봇 토큰으로 보낸다", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith(`/messages/${CLIP_MESSAGE.id}`)) return jsonResponse(CLIP_MESSAGE);
    if (String(url).endsWith("/users/@me/channels")) return jsonResponse({ id: "dm-2" });
    if (String(url).endsWith("/channels/dm-2/messages")) return jsonResponse({ id: "dm-message-2" });
    return jsonResponse({ id: "note-2" });
  };
  const env = { DISCORD_BOT_TOKEN: "bot-token", CLIP_BOT_TOKEN: "clip-token" };
  const interaction = modalInteraction({
    customId: `reply_report_modal:clip:${OWNER_ID}:${CLIP_MESSAGE.id}`,
    answer: "클립 알림도 고쳐 둘게요.",
  });
  const payload = await replyModalSubmit({ env, interaction, fetchImpl, now: NOW }).work();

  const dmChannelCall = calls.find((call) => call.url.endsWith("/users/@me/channels"));
  assert.equal(dmChannelCall.init.headers.authorization, "Bot clip-token");
  const dmCall = calls.find((call) => call.url.endsWith("/channels/dm-2/messages"));
  const dmBody = JSON.parse(dmCall.init.body);
  assert.match(dmBody.embeds[0].footer.text, /자동클립 수집 봇/);
  // 채널 기록은 이 봇(스텔노트) 이름으로 남긴다.
  const noteCall = calls.find((call) => call.url.endsWith("/channels/1582008934456369304/messages"));
  assert.equal(noteCall.init.headers.authorization, "Bot bot-token");
  assert.match(payload.content, /답변을 DM 으로 보냈어요/);
});

test("DM 을 막아 둔 사람에게는 솔직히 알려 주고 기록도 남기지 않는다", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith(`/messages/${STELNOTE_MESSAGE.id}`)) return jsonResponse(STELNOTE_MESSAGE);
    if (String(url).endsWith("/users/@me/channels")) return jsonResponse({ id: "dm-3" });
    return jsonResponse({ message: "Cannot send messages to this user", code: 50007 }, 403);
  };
  const env = { DISCORD_BOT_TOKEN: "bot-token" };
  const payload = await replyModalSubmit({
    env,
    interaction: modalInteraction({ customId: `reply_report_modal:stelnote:1382974908543270933:${STELNOTE_MESSAGE.id}` }),
    fetchImpl,
    now: NOW,
  }).work();

  assert.match(payload.content, /DM 을 막아 두어 전달하지 못했어요/);
  assert.equal(calls.some((call) => call.url.endsWith("/channels/1582008934456369304/messages")), false);
});

test("50007 은 failureText 로도 읽힌다", () => {
  assert.match(failureText({ ok: false, status: 403, code: "50007" }, "clip"), /DM 을 막아 두어/);
  assert.match(failureText({ ok: false, status: 0, code: "no_token" }, "clip"), /자동클립 수집 봇 토큰이 없어/);
  assert.match(failureText({ ok: false, status: 404 }, "stelnote"), /유저를 찾지 못했어요/);
  assert.match(failureText({ ok: false, status: 500 }, "stelnote"), /HTTP 500/);
});

test("빈 답변·너무 긴 답변은 보내지 않는다", async () => {
  const env = { DISCORD_BOT_TOKEN: "bot-token" };
  const empty = replyModalSubmit({
    env,
    interaction: modalInteraction({ customId: `reply_report_modal:stelnote:1:${STELNOTE_MESSAGE.id}`, answer: " " }),
  });
  assert.match(empty.response.data.content, /조금 더 적어/);

  const long = replyModalSubmit({
    env,
    interaction: modalInteraction({ customId: `reply_report_modal:stelnote:1:${STELNOTE_MESSAGE.id}`, answer: "가".repeat(1801) }),
  });
  assert.match(long.response.data.content, /1800자까지/);

  assert.equal(cleanAnswer("  답변입니다\r\n둘째 줄  "), "답변입니다\n둘째 줄");
});

test("답변 카드에는 원문 인용과 안내가 함께 들어간다", () => {
  const embed = answerEmbed({ botType: "stelnote", quote: "첫 줄\n둘째 줄", answer: "고쳤어요", now: NOW });
  assert.equal(embed.fields[0].name, "📝 보낸 제보");
  assert.equal(embed.fields[0].value, "> 첫 줄\n> 둘째 줄");
  assert.match(embed.description, /고쳤어요/);
  assert.match(embed.description, /#봇-제보/);
  assert.equal(embed.timestamp, new Date(NOW).toISOString());
});

test("/답변 — 카드 없이 유저 ID 로 보낸다", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith("/users/@me/channels")) return jsonResponse({ id: "dm-4" });
    return jsonResponse({ id: "dm-message-4" });
  };
  const env = { DISCORD_BOT_TOKEN: "bot-token", CLIP_BOT_TOKEN: "clip-token" };
  const interaction = {
    type: 2,
    token: "interaction-token",
    guild_id: OWNER_GUILD_ID,
    channel_id: "777",
    member: { user: OWNER },
    data: {
      name: "답변",
      options: [
        { name: "유저아이디", type: 3, value: "1382974908543270933" },
        { name: "내용", type: 3, value: "다음에 고쳐 둘게요" },
        { name: "봇", type: 3, value: "clip" },
      ],
    },
  };
  const result = replyCommand({ env, interaction, fetchImpl, now: NOW });
  assert.equal(result.response.type, 5);
  const payload = await result.work();
  assert.match(payload.content, /자동클립 수집 봇 이름으로 답변을 DM 으로 보냈어요/);
  const dmCall = calls.find((call) => call.url.endsWith("/channels/dm-4/messages"));
  assert.equal(dmCall.init.headers.authorization, "Bot clip-token");
  assert.equal(calls.some((call) => call.url.endsWith("/channels/1582008934456369304/messages")), false);
});

test("/답변 — 숫자가 아닌 유저 ID 는 거절", () => {
  const interaction = {
    type: 2,
    guild_id: OWNER_GUILD_ID,
    channel_id: REPORT_CHANNEL_ID,
    member: { user: OWNER },
    data: { name: "답변", options: [{ name: "유저아이디", value: "hhht" }, { name: "내용", value: "안녕" }] },
  };
  const result = replyCommand({ env: { DISCORD_BOT_TOKEN: "bot-token" }, interaction });
  assert.match(result.response.data.content, /숫자로/);
});

test("새 제보 카드에는 [💬 답변하기] 버튼이 붙는다", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return { ok: true, status: 204, async json() { return null; } };
  };
  const result = await sendReportWebhook({
    env: { REPORT_WEBHOOK_URL: "https://discord.com/api/webhooks/1/token" },
    embed: { title: "🐞 오류 제보 · 스텔노트 알림 봇" },
    components: [replyButtonRow("stelnote", "1382974908543270933")],
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /with_components=true/);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.components[0].components[0].custom_id, "reply_report:stelnote:1382974908543270933");
});

test("버튼을 못 붙이는 웹훅이면 버튼 없이 다시 보낸다", async () => {
  const calls = [];
  let first = true;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (first) {
      first = false;
      return jsonResponse({ message: "components not supported" }, 400);
    }
    return jsonResponse({ id: "1" });
  };
  const result = await sendReportWebhook({
    env: { REPORT_WEBHOOK_URL: "https://discord.com/api/webhooks/1/token" },
    embed: { title: "🐞 오류 제보" },
    components: [replyButtonRow("stelnote", "1")],
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].init.body).components, undefined);
});

test("postNote 는 원문이 없으면 답글 없이 보낸다", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return jsonResponse({ id: "note" });
  };
  await postNote({ token: "bot-token", payload: { content: "기록" }, fetchImpl });
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.message_reference, undefined);
  assert.equal(body.content, "기록");
});

test("REPORT_BOTS 는 두 봇의 시크릿 이름을 들고 있다", () => {
  assert.equal(REPORT_BOTS.stelnote.tokenKey, "DISCORD_BOT_TOKEN");
  assert.equal(REPORT_BOTS.clip.tokenKey, "CLIP_BOT_TOKEN");
});
