// 💬 제보 답변 — #봇-제보 에 쌓인 제보 카드에서 바로 답장을 보냅니다.
//   · 운영자가 이미 올라온 제보는 메시지를 길게 눌러 [앱 → 💬 제보 답변하기]
//   · 앞으로 오는 제보는 카드 아래 [💬 답변하기] 버튼
//   · 둘 다 답변 입력창(모달)을 띄우고, 제출하면 제보한 사람에게 DM 으로 답장을 보냅니다.
//   · 자동클립 수집 봇 제보는 그 봇의 토큰(CLIP_BOT_TOKEN)으로 보내, 받는 사람에게
//     원래 문의했던 봇 이름 그대로 도착하게 합니다.
//   운영자(OWNER_ID) + 타비 & 스텔 서버(OWNER_GUILD_ID) 안에서만 동작합니다.

import { ButtonStyle, ComponentType, deferred, modal, readModalValue, reply, textInput } from "./discord.js";
import { REPORT_STATUS_COMMAND, markReportAnswered } from "./reportStatus.js";

export const OWNER_ID = "940763046463291472";
export const OWNER_GUILD_ID = "1546731361757569125";
export const REPORT_CHANNEL_ID = "1582008934456369304";
export const REPLY_MENU_NAME = "💬 제보 답변하기";
export const REPLY_BUTTON_PREFIX = "reply_report"; // reply_report:{botType}:{userId}
export const REPLY_MODAL_PREFIX = "reply_report_modal"; // reply_report_modal:{botType}:{userId}:{messageId}
export const REPLY_MIN = 2;
export const REPLY_MAX = 1800;
export const QUOTE_MAX = 900;
/** 디스코드가 \"이 사람에게 DM 을 보낼 수 없음\" 이라고 답하는 코드. */
export const DM_BLOCKED_CODE = 50007;

const DISCORD_API = "https://discord.com/api/v10";

/** 제보를 보낼 수 있는 봇들 — 토큰이 든 시크릿 이름과 카드에 적히는 이름. */
export const REPORT_BOTS = {
  stelnote: { value: "stelnote", label: "스텔노트 알림 봇", tokenKey: "DISCORD_BOT_TOKEN" },
  clip: { value: "clip", label: "자동클립 수집 봇", tokenKey: "CLIP_BOT_TOKEN" },
};

export const REPLY_BOT_CHOICES = Object.values(REPORT_BOTS).map((bot) => ({ name: bot.label, value: bot.value }));

function botOf(value) {
  return REPORT_BOTS[String(value == null ? "" : value).trim()] || null;
}

/** 운영자 전용 슬래시 커맨드 — 서버 관리자에게만 보이고, 코드에서도 한 번 더 막습니다. */
export const REPLY_COMMAND = {
  name: "답변",
  description: "받은 제보에 운영자 답변을 DM 으로 보내요",
  type: 1,
  dm_permission: false,
  default_member_permissions: "8",
  options: [
    {
      type: 3,
      name: "유저아이디",
      description: "답변을 받을 사람의 디스코드 유저 ID (숫자)",
      required: true,
      min_length: 5,
      max_length: 25,
    },
    {
      type: 3,
      name: "내용",
      description: "보낼 답변",
      required: true,
      min_length: REPLY_MIN,
      max_length: REPLY_MAX,
    },
    {
      type: 3,
      name: "봇",
      description: "어느 봇으로 받은 제보인지 (기본: 스텔노트 알림 봇)",
      required: false,
      choices: REPLY_BOT_CHOICES,
    },
  ],
};

/** 메시지 우클릭 메뉴 — 타비 & 스텔 서버에만 등록합니다. */
export const REPLY_MENU_COMMAND = {
  name: REPLY_MENU_NAME,
  type: 3,
  dm_permission: false,
  default_member_permissions: "8",
};

/** 타비 & 스텔 서버에만 등록할 명령들. */
export const GUILD_COMMANDS = [REPLY_COMMAND, REPORT_STATUS_COMMAND, REPLY_MENU_COMMAND];

/** \"hhht_41_42918 (1382974908543270933)\" → 이름과 유저 ID. */
export function parsePersonField(value) {
  const text = String(value == null ? "" : value).trim();
  const match = text.match(/\((\d{5,25})\)\s*$/);
  if (!match) return { userId: "", userName: text };
  return { userId: match[1], userName: text.slice(0, match.index).trim() };
}

/** 카드 제목·꼬리말로 어느 봇이 보낸 제보인지 읽습니다. */
export function reportBotType(embed) {
  const text = `${(embed && embed.title) || ""} ${((embed && embed.footer) || {}).text || ""}`;
  if (text.includes(REPORT_BOTS.clip.label)) return REPORT_BOTS.clip.value;
  if (text.includes(REPORT_BOTS.stelnote.label) || text.includes("스텔노트")) return REPORT_BOTS.stelnote.value;
  return "";
}

/** 코드 블록(```)으로 감싼 제보 본문을 꺼내 한 줄기로 다듬습니다. */
export function quoteOf(description) {
  const text = String(description == null ? "" : description)
    .replace(/^\s*```[a-z]*\s*\n?/i, "")
    .replace(/\n?```\s*$/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (text.length <= QUOTE_MAX) return text;
  return `${text.slice(0, QUOTE_MAX - 1).trim()}…`;
}

/**
 * 제보 카드에서 보낸 사람·봇·원문·제보 번호를 읽습니다. 카드가 아니면 null.
 * @param {{embeds?: Array<object>}} message
 * @returns {{userId: string, userName: string, botType: string, quote: string, reportId: string} | null}
 */
export function readReport(message) {
  const embeds = (message && Array.isArray(message.embeds) && message.embeds) || [];
  for (const embed of embeds) {
    const fields = (embed && Array.isArray(embed.fields) && embed.fields) || [];
    const person = fields.find((field) => String((field && field.name) || "").includes("보낸 사람"));
    if (!person) continue;
    const { userId, userName } = parsePersonField(person.value);
    if (!userId) continue;
    const numberField = fields.find((field) => String((field && field.name) || "").includes("제보 번호"));
    const numberMatch = String((numberField && numberField.value) || "").match(/R-\d{1,8}/);
    return {
      userId,
      userName,
      // 어느 봇인지 못 읽었으면 이 봇(스텔노트 알림 봇)으로 보냅니다 — 카드를 보내는 곳이 여기뿐입니다.
      botType: reportBotType(embed) || REPORT_BOTS.stelnote.value,
      quote: quoteOf(embed.description),
      reportId: numberMatch ? numberMatch[0] : "",
    };
  }
  return null;
}

/** 카드 아래 [💬 답변하기] 버튼 한 줄. */
export function replyButtonRow(botType, userId) {
  return {
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.BUTTON,
        style: ButtonStyle.PRIMARY,
        custom_id: `${REPLY_BUTTON_PREFIX}:${botType}:${userId}`,
        label: "💬 답변하기",
      },
    ],
  };
}

/** 답변 입력창. 누가 어느 제보에 답하는지 custom_id 에 담아 둡니다. */
export function replyModal({ botType, userId, messageId = "", quote = "", reportId = "" }) {
  const number = /^R-\d{1,8}$/.test(String(reportId || "")) ? `:${reportId}` : "";
  return modal({
    customId: `${REPLY_MODAL_PREFIX}:${botType}:${userId}:${messageId || 0}${number}`,
    title: "제보 답변 보내기",
    components: [
      textInput({
        customId: "답변",
        label: "보낼 답변 (제보한 사람에게 DM 으로 가요)",
        minLength: REPLY_MIN,
        maxLength: REPLY_MAX,
        placeholder: quote ? quote.slice(0, 90) : "예) 다음 업데이트에서 나눠서 보낼 수 있게 할게요",
      }),
    ],
  });
}

/**
 * 버튼·모달의 custom_id 를 풉니다.
 * @returns {{botType: string, userId: string, messageId: string, reportId: string} | null}
 */
export function parseReplyId(customId, prefix = REPLY_BUTTON_PREFIX) {
  const parts = String(customId == null ? "" : customId).split(":");
  if (parts.length < 3 || parts[0] !== prefix) return null;
  const bot = botOf(parts[1]);
  const userId = String(parts[2] || "").replace(/\D/g, "");
  const messageId = String(parts[3] || "").replace(/\D/g, "");
  const reportRaw = String(parts[4] || "").trim().toUpperCase();
  const reportId = /^R-\d{1,8}$/.test(reportRaw) ? reportRaw : "";
  if (!bot || !userId) return null;
  return { botType: bot.value, userId, messageId, reportId };
}

/** 답변 글자 다듬기 — 줄바꿈은 살리고 제어 문자만 걷어냅니다. */
export function cleanAnswer(value) {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

/** 운영자 + 타비 & 스텔 서버인지 확인합니다. 제보 카드에서 누른 것이면 채널까지 봅니다. */
export function authorize(interaction, { needChannel = false } = {}) {
  const user = (interaction && interaction.member && interaction.member.user) || (interaction && interaction.user) || null;
  if (!user || String(user.id || "") !== OWNER_ID) {
    return { ok: false, reason: "이 기능은 운영자만 쓸 수 있어요." };
  }
  const guildId = interaction && interaction.guild_id ? String(interaction.guild_id) : "";
  if (guildId && guildId !== OWNER_GUILD_ID) {
    return { ok: false, reason: "이 서버에서는 쓸 수 없어요." };
  }
  const channelId = interaction && interaction.channel_id ? String(interaction.channel_id) : "";
  if (needChannel && channelId && channelId !== REPORT_CHANNEL_ID) {
    return { ok: false, reason: `제보 카드가 있는 <#${REPORT_CHANNEL_ID}> 에서만 쓸 수 있어요.` };
  }
  return { ok: true };
}

/** 보낸 사람에게 보낼 답변 카드. */
export function answerEmbed({ botType, quote = "", answer, now = Date.now() }) {
  const bot = botOf(botType) || REPORT_BOTS.stelnote;
  const embed = {
    title: "💬 운영자 답변",
    color: 0x5865f2,
    description: [String(answer || "").trim(), "", "—", "`#봇-제보`에 보내 주신 제보에 대한 답장이에요. 더 궁금한 점은 `/제보`로 다시 보내 주세요."].join(
      "\n"
    ),
    footer: { text: `${bot.label} · 비공식 팬 도구` },
    timestamp: new Date(now).toISOString(),
  };
  const quoted = String(quote || "").trim();
  if (quoted) {
    embed.fields = [
      {
        name: "📝 보낸 제보",
        value: `> ${quoted.replace(/\n/g, "\n> ")}`.slice(0, 1024),
        inline: false,
      },
    ];
  }
  return embed;
}

/** #봇-제보 에 남길 \"답변 전달 완료\" 카드. */
export function noteEmbed({ botType, userId, userName = "", answer, now = Date.now() }) {
  const bot = botOf(botType) || REPORT_BOTS.stelnote;
  return {
    title: "✅ 답변 전달 완료",
    color: 0x57f287,
    description: String(answer || "").trim(),
    fields: [
      { name: "받은 사람", value: `${userName ? `${userName} ` : ""}(${userId})`, inline: true },
      { name: "보낸 봇", value: bot.label, inline: true },
      { name: "전달 시각", value: `<t:${Math.floor(Number(now) / 1000)}:f>`, inline: false },
    ],
    footer: { text: "스텔노트 · 비공식 팬 도구" },
  };
}

function authHeaders(token) {
  return { authorization: `Bot ${token}`, "content-type": "application/json" };
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * 제보한 사람 DM 채널을 열고 답변 카드를 보냅니다.
 * @returns {Promise<{ok: boolean, status: number, code?: string, error?: string, channelId?: string, messageId?: string}>}
 */
export async function sendAnswerDm({ token, botType, userId, userName = "", quote = "", answer, now = Date.now(), fetchImpl = fetch }) {
  const botToken = String(token || "").trim();
  if (!botToken) return { ok: false, status: 0, code: "no_token" };

  let opened;
  try {
    opened = await fetchImpl(`${DISCORD_API}/users/@me/channels`, {
      method: "POST",
      headers: authHeaders(botToken),
      body: JSON.stringify({ recipient_id: String(userId) }),
    });
  } catch {
    return { ok: false, status: 0, code: "network" };
  }
  const channel = await readJson(opened);
  if (!opened.ok || !channel || !channel.id) {
    return { ok: false, status: opened.status, code: "dm_channel" };
  }

  let sent;
  try {
    sent = await fetchImpl(`${DISCORD_API}/channels/${channel.id}/messages`, {
      method: "POST",
      headers: authHeaders(botToken),
      body: JSON.stringify({
        embeds: [answerEmbed({ botType, quote, answer, now })],
        allowed_mentions: { parse: [] },
      }),
    });
  } catch {
    return { ok: false, status: 0, code: "network", channelId: channel.id };
  }
  const body = await readJson(sent);
  if (!sent.ok) {
    return {
      ok: false,
      status: sent.status,
      code: body && body.code ? String(body.code) : "",
      error: (body && body.message) || "",
      channelId: channel.id,
    };
  }
  return { ok: true, status: sent.status, channelId: channel.id, messageId: (body && body.id) || "" };
}

/** #봇-제보 에 답변 기록을 남깁니다. 원래 제보가 있으면 그 메시지에 답글로 붙입니다. */
export async function postNote({ token, channelId = REPORT_CHANNEL_ID, messageId = "", payload, fetchImpl = fetch }) {
  const botToken = String(token || "").trim();
  if (!botToken || !channelId) return { ok: false, status: 0 };
  const body = { embeds: payload.embeds || [], allowed_mentions: { parse: [] } };
  if (payload.content) body.content = String(payload.content).slice(0, 2000);
  if (messageId) body.message_reference = { message_id: String(messageId), channel_id: String(channelId), fail_if_not_exists: false };
  try {
    const response = await fetchImpl(`${DISCORD_API}/channels/${channelId}/messages`, {
      method: "POST",
      headers: authHeaders(botToken),
      body: JSON.stringify(body),
    });
    return { ok: Boolean(response && response.ok), status: response ? response.status : 0 };
  } catch {
    return { ok: false, status: 0 };
  }
}

async function fetchReportMessage({ token, messageId, fetchImpl = fetch }) {
  if (!token || !messageId) return null;
  try {
    const response = await fetchImpl(`${DISCORD_API}/channels/${REPORT_CHANNEL_ID}/messages/${messageId}`, {
      headers: authHeaders(token),
    });
    if (!response || !response.ok) return null;
    return await readJson(response);
  } catch {
    return null;
  }
}

/** 실패 이유를 사람이 읽을 문장으로. */
export function failureText(result, botType) {
  const bot = botOf(botType) || REPORT_BOTS.stelnote;
  if (result && result.code === "no_token") {
    return `${bot.label} 토큰이 없어 DM 을 보낼 수 없어요.`;
  }
  if (result && result.code === String(DM_BLOCKED_CODE)) {
    return "상대방이 DM 을 막아 두어 전달하지 못했어요. 답변은 여기에만 남겨 둘게요.";
  }
  if (result && result.status === 403) {
    return `${bot.label} 이 그 사람에게 말을 걸 수 없어요(403). 서버에 함께 있는지 확인해 주세요.`;
  }
  if (result && result.status === 404) {
    return "그 유저를 찾지 못했어요. 유저 ID 를 다시 확인해 주세요.";
  }
  return `답변을 보내지 못했어요.${result && result.status ? ` (HTTP ${result.status})` : ""}`;
}

/** 대화형 상호작용 하나를 처리하고, 늦게 붙일 일이 있으면 work 로 돌려줍니다. */
async function deliverAnswer({ env, interaction, target, answer, fetchImpl = fetch, now = Date.now() }) {
  const botType = target.botType;
  const bot = botOf(botType) || REPORT_BOTS.stelnote;
  const token = env && env[bot.tokenKey];

  // 원래 제보 카드를 읽어 원문을 답장에 인용합니다.
  let report = null;
  if (target.messageId) {
    const message = await fetchReportMessage({
      token: env && env.DISCORD_BOT_TOKEN ? env.DISCORD_BOT_TOKEN : token,
      messageId: target.messageId,
      fetchImpl,
    });
    report = readReport(message);
  }
  const userName = report && report.userId === target.userId ? report.userName : "";
  const quote = (report && report.quote) || "";

  const dm = await sendAnswerDm({ token, botType, userId: target.userId, userName, quote, answer, now, fetchImpl });
  if (!dm.ok) {
    return { content: `⚠️ ${failureText(dm, botType)}`, embeds: [], components: [] };
  }

  // 답변을 보냈으면 그 제보를 '답변 완료'로 — 제보 번호가 있으면 그 제보를, 없으면 그 사람의 최근 제보를.
  if (botType === REPORT_BOTS.stelnote.value) {
    try {
      const reportId = (target && target.reportId) || (report && report.reportId) || "";
      await markReportAnswered({ env, reportId, userId: target.userId, now, fetchImpl });
    } catch {
      // 상태 갱신에 실패해도 답변 전달은 그대로 성공입니다.
    }
  }

  const note = await postNote({
    token: env && env.DISCORD_BOT_TOKEN ? env.DISCORD_BOT_TOKEN : token,
    messageId: target.messageId,
    payload: { embeds: [noteEmbed({ botType, userId: target.userId, userName, answer, now })] },
    fetchImpl,
  });

  return {
    content: note.ok
      ? `✅ ${userName || "제보한 분"}에게 답변을 DM 으로 보냈어요.`
      : "✅ 답변은 DM 으로 보냈지만 이 채널에 기록을 남기지 못했어요.",
    embeds: [],
    components: [],
  };
}

/** 메시지 우클릭 [💬 제보 답변하기] — 제보 카드면 입력창을 띄웁니다. */
export function replyMenuResponse({ interaction }) {
  const guard = authorize(interaction, { needChannel: true });
  if (!guard.ok) return reply({ content: guard.reason, ephemeral: true });

  const data = (interaction && interaction.data) || {};
  const targetId = String(data.target_id || "");
  const messages = (data.resolved && data.resolved.messages) || {};
  const report = readReport(messages[targetId]);
  if (!report) {
    return reply({
      content: `제보 카드에서만 답변할 수 있어요. <#${REPORT_CHANNEL_ID}> 의 제보 카드를 길게 눌러 주세요.`,
      ephemeral: true,
    });
  }
  return replyModal({ botType: report.botType, userId: report.userId, messageId: targetId, quote: report.quote, reportId: report.reportId });
}

/** 카드 아래 [💬 답변하기] 버튼 — 버튼이 붙은 제보 카드로 입력창을 띄웁니다. */
export function replyButtonResponse({ interaction }) {
  const guard = authorize(interaction, { needChannel: true });
  if (!guard.ok) return reply({ content: guard.reason, ephemeral: true });

  const target = parseReplyId(interaction && interaction.data && interaction.data.custom_id);
  if (!target) return reply({ content: "답변할 제보를 찾지 못했어요.", ephemeral: true });

  const message = interaction && interaction.message;
  const report = readReport(message);
  return replyModal({
    botType: target.botType,
    userId: target.userId,
    messageId: (message && message.id) || target.messageId,
    quote: report && report.userId === target.userId ? report.quote : "",
    reportId: (report && report.userId === target.userId && report.reportId) || target.reportId || "",
  });
}

/** 답변 입력창 제출 — DM 을 보내고 결과를 본인에게만 알려 줍니다. */
export function replyModalSubmit({ env, interaction, fetchImpl = fetch, now = Date.now() }) {
  const guard = authorize(interaction, { needChannel: true });
  if (!guard.ok) return { response: reply({ content: guard.reason, ephemeral: true }) };

  const target = parseReplyId(interaction && interaction.data && interaction.data.custom_id, REPLY_MODAL_PREFIX);
  if (!target) {
    return { response: reply({ content: "답변할 제보를 찾지 못했어요. 카드에서 다시 눌러 주세요.", ephemeral: true }) };
  }

  const answer = cleanAnswer(readModalValue(interaction, "답변"));
  if (answer.length < REPLY_MIN) {
    return { response: reply({ content: "답변 내용을 조금 더 적어 주세요.", ephemeral: true }) };
  }
  if (answer.length > REPLY_MAX) {
    return { response: reply({ content: `답변은 ${REPLY_MAX}자까지 보낼 수 있어요.`, ephemeral: true }) };
  }

  return {
    response: deferred({ ephemeral: true }),
    work: () => deliverAnswer({ env, interaction, target, answer, fetchImpl, now }),
  };
}

/** /답변 — 카드 없이 유저 ID 로 바로 보낼 때. */
export function replyCommand({ env, interaction, fetchImpl = fetch, now = Date.now() }) {
  const guard = authorize(interaction);
  if (!guard.ok) return { response: reply({ content: guard.reason, ephemeral: true }) };

  const options = interactionOptions(interaction);
  const userId = String(options["유저아이디"] || "").replace(/\D/g, "");
  const answer = cleanAnswer(options["내용"]);
  const botType = botOf(options["봇"]) ? botOf(options["봇"]).value : REPORT_BOTS.stelnote.value;

  if (!userId) return { response: reply({ content: "유저 ID 는 숫자로 적어 주세요.", ephemeral: true }) };
  if (answer.length < REPLY_MIN) return { response: reply({ content: "답변 내용을 조금 더 적어 주세요.", ephemeral: true }) };
  if (answer.length > REPLY_MAX) {
    return { response: reply({ content: `답변은 ${REPLY_MAX}자까지 보낼 수 있어요.`, ephemeral: true }) };
  }

  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      const bot = botOf(botType) || REPORT_BOTS.stelnote;
      const dm = await sendAnswerDm({
        token: env && env[bot.tokenKey],
        botType,
        userId,
        answer,
        now,
        fetchImpl,
      });
      if (!dm.ok) return { content: `⚠️ ${failureText(dm, botType)}`, embeds: [], components: [] };
      // 답변을 보냈으면 그 사람의 최근 제보를 '답변 완료'로.
      if (botType === REPORT_BOTS.stelnote.value) {
        try {
          await markReportAnswered({ env, userId, now, fetchImpl });
        } catch {
          // 상태 갱신에 실패해도 답변 전달은 그대로 성공입니다.
        }
      }
      return { content: `✅ ${userId} 님에게 ${bot.label} 이름으로 답변을 DM 으로 보냈어요.`, embeds: [], components: [] };
    },
  };
}

function interactionOptions(interaction) {
  const list = (interaction && interaction.data && interaction.data.options) || [];
  const options = {};
  for (const option of list) {
    if (option && typeof option.name === "string") options[option.name] = option.value;
  }
  return options;
}
