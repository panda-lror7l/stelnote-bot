// /제보 — 버그·건의·문의를 비공개 노션 제보 표와 운영자 디스코드 채널에 함께 남깁니다.
//   두 곳 중 한 곳만 성공해도 접수는 된 것으로 보고, 둘 다 실패하면 다시 보내 달라고 안내합니다.
//   주소·토큰·표 ID 는 시크릿/변수에서만 읽고 로그나 응답에 남기지 않습니다.

import { LOGO_URL } from "./config.js";
import { deferred, modal, readCommand, readModalValue, reply, textInput } from "./discord.js";
import { REPORT_MODAL_ID } from "./dashboard.js";
import { REPORT_BOTS, replyButtonRow } from "./reply.js";

const NOTION_VERSION = "2022-06-28";
const NOTION_API = "https://api.notion.com/v1";
const DISCORD_API = "https://discord.com/api/v10";

export const REPORT_SOURCE = "스텔노트 알림 봇";
export const REPORT_COOLDOWN_SEC = 60;
export const REPORT_BODY_MIN = 5;
export const REPORT_BODY_MAX = 1000;

const SUMMARY_MAX = 260;
const ROW_STATUS = "📥 접수";
const TABLE_ROW_PAGE = 100;

// 노션 표의 유형 칸은 사이트 제보와 같은 모양(이모지 + 이름)으로 맞춥니다.
export const REPORT_KINDS = [
  { value: "bug", label: "🐞 오류 제보", color: 0xff6f7f },
  { value: "idea", label: "💡 기능 건의", color: 0xffc14b },
  { value: "other", label: "✉️ 기타 문의", color: 0x8ec7ff },
];

export const REPORT_CHOICES = [
  { name: "버그", value: "bug" },
  { name: "건의·아이디어", value: "idea" },
  { name: "기타", value: "other" },
];

/** 유형 값 -> 종류. 비었거나 모르는 값이면 기타. */
export function findReportKind(value) {
  const key = String(value == null ? "" : value).trim().toLowerCase();
  return REPORT_KINDS.find((kind) => kind.value === key) || REPORT_KINDS[2];
}

/** 제보 본문 정리 — 제어 문자만 걷어내고 줄바꿈은 살립니다. */
export function cleanReportBody(value) {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u2028\u2029]/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{4,}/g, "\n\n\n")
    .trim();
}

/** KST 날짜(YYYY.MM.DD) — 노션 표의 접수일 칸과 같은 모양. */
export function kstDayLabel(ms) {
  const k = new Date((Number(ms) || Date.now()) + 9 * 3600 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${k.getUTCFullYear()}.${pad(k.getUTCMonth() + 1)}.${pad(k.getUTCDate())}`;
}

/** 한 칸에 넣을 글자 — 줄바꿈·겹친 공백은 한 칸으로 눌러 담습니다. */
export function cellText(value, max = SUMMARY_MAX) {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max - 1).trim()}…` : text;
}

function userText(user) {
  if (!user) return "";
  const name = String(user.tag || user.username || "").trim();
  return name ? `${name} (${user.id})` : String(user.id || "");
}

function guildText(guild) {
  if (!guild || !guild.id) return "DM";
  return guild.name ? `${guild.name} (${guild.id})` : `서버 ${guild.id}`;
}

/** 노션 표 한 줄 — 접수일 | 유형 | 내용 요약 | 상태 | 답변·처리 메모 */
export function reportTableRow({ kind, body, user, guild, now = Date.now() }) {
  const cell = (text) => (text ? [{ type: "text", text: { content: text } }] : []);
  return [
    cell(kstDayLabel(now)),
    cell(kind.label),
    cell(cellText(`[${REPORT_SOURCE}] ${body}`)),
    cell(ROW_STATUS),
    cell(cellText(`디스코드 /제보 · ${guildText(guild)} · ${userText(user)}`)),
  ];
}

/** 디스코드 채널에 보낼 카드. */
export function reportEmbed({ kind, body, user, guild, now = Date.now() }) {
  return {
    title: `${kind.label} · ${REPORT_SOURCE}`.slice(0, 250),
    color: kind.color,
    description: "```\n" + String(body).replace(/```/g, "'''") + "\n```",
    fields: [
      { name: "보낸 사람", value: cellText(userText(user), 200) || "—", inline: true },
      { name: "서버", value: cellText(guildText(guild), 200), inline: true },
      { name: "시각", value: `<t:${Math.floor(Number(now) / 1000)}:f>`, inline: false },
    ],
    footer: { text: "/제보 · 스텔노트 비공식 봇" },
  };
}

export function cooldownKey(userId) {
  return `report:cd:${userId}`;
}

/** 같은 사람이 방금 또 보냈는지. 저장소가 없으면 막지 않습니다. */
export async function isCoolingDown(kv, userId) {
  if (!kv || !userId) return false;
  try {
    return Boolean(await kv.get(cooldownKey(userId)));
  } catch {
    return false;
  }
}

export async function markCooldown(kv, userId, now = Date.now()) {
  if (!kv || !userId) return;
  try {
    await kv.put(cooldownKey(userId), String(now), { expirationTtl: REPORT_COOLDOWN_SEC });
  } catch {
    // 쿨타임 기록에 실패해도 제보는 이미 접수됐습니다.
  }
}

function notionHeaders(token) {
  return {
    authorization: `Bearer ${token}`,
    "notion-version": NOTION_VERSION,
    "content-type": "application/json",
  };
}

function plainText(cell) {
  if (!Array.isArray(cell)) return "";
  return cell
    .map((part) => (part && (part.plain_text || (part.text && part.text.content))) || "")
    .join("")
    .trim();
}

/** 표에서 내용이 들어 있는 마지막 줄 — 그 뒤에 새 줄을 끼워 넣으려고 찾습니다. */
export async function lastFilledRowId({ token, tableId, fetchImpl = fetch }) {
  const url = `${NOTION_API}/blocks/${encodeURIComponent(tableId)}/children?page_size=${TABLE_ROW_PAGE}`;
  const response = await fetchImpl(url, { headers: notionHeaders(token) });
  if (!response || !response.ok) return "";
  const data = await response.json().catch(() => null);
  const results = Array.isArray(data && data.results) ? data.results : [];
  let anchor = "";
  for (const block of results) {
    if (!block || block.type !== "table_row") continue;
    const cells = (block.table_row && block.table_row.cells) || [];
    if (cells.some((cell) => plainText(cell))) anchor = String(block.id || "");
  }
  return anchor;
}

/** 노션 제보 표에 한 줄 추가합니다. 시크릿이 없으면 건너뜁니다. */
export async function addReportRow({ env, row, fetchImpl = fetch }) {
  const token = String((env && env.NOTION_TOKEN) || "").trim();
  const tableId = String((env && env.NOTION_FEEDBACK_TABLE_ID) || "").trim();
  if (!token || !tableId) return { ok: false, skipped: true };

  const body = {
    children: [{ object: "block", type: "table_row", table_row: { cells: row } }],
  };
  try {
    const anchor = await lastFilledRowId({ token, tableId, fetchImpl });
    if (anchor) body.after = anchor;
  } catch {
    // 줄 위치를 못 찾으면 표 맨 끝에 붙입니다.
  }

  const url = `${NOTION_API}/blocks/${encodeURIComponent(tableId)}/children`;
  try {
    const response = await fetchImpl(url, {
      method: "PATCH",
      headers: notionHeaders(token),
      body: JSON.stringify(body),
    });
    return { ok: Boolean(response && response.ok), status: response ? response.status : 0 };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** 운영자 채널 웹훅으로 카드를 보냅니다. 웹훅 주소가 없으면 건너뜁니다.
 *  [💬 답변하기] 버튼도 함께 붙입니다(웹훅은 이 앱 소유라 버튼을 누르면 이 봇으로 돌아옵니다). */
export async function sendReportWebhook({ env, embed, components = [], fetchImpl = fetch }) {
  const url = String((env && env.REPORT_WEBHOOK_URL) || "").trim();
  if (!url) return { ok: false, skipped: true };

  const send = async (target, body) => {
    try {
      const response = await fetchImpl(target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { ok: Boolean(response && response.ok), status: response ? response.status : 0 };
    } catch {
      return { ok: false, status: 0 };
    }
  };

  // 웹훅 기본 프로필이 아니라 봇 로고로 카드가 보이게 합니다.
  const payload = { avatar_url: LOGO_URL, allowed_mentions: { parse: [] }, embeds: [embed] };
  if (Array.isArray(components) && components.length) {
    const withComponents = `${url}${url.includes("?") ? "&" : "?"}with_components=true`;
    const sent = await send(withComponents, { ...payload, components: components.slice(0, 5) });
    // 버튼을 못 붙이는 웹훅이라면 버튼 없이 다시 보냅니다 — 제보는 반드시 도착해야 합니다.
    if (sent.ok || sent.status !== 400) return sent;
  }
  return send(url, payload);
}

async function guildNameOf({ env, guildId, fetchImpl }) {
  if (!guildId || !env || !env.DISCORD_BOT_TOKEN) return "";
  try {
    const response = await fetchImpl(`${DISCORD_API}/guilds/${guildId}`, {
      headers: { authorization: `Bot ${env.DISCORD_BOT_TOKEN}` },
    });
    if (!response || !response.ok) return "";
    const data = await response.json();
    return String((data && data.name) || "");
  } catch {
    return "";
  }
}

/** 접수 안내 문구. */
export function reportResultText({ kind, notion, discord }) {
  if (!notion.ok && !discord.ok) {
    return "제보를 보내지 못했어요. 잠시 뒤에 다시 한 번 보내 주세요.";
  }
  const lines = [`✅ 제보 접수 완료 — ${kind.label}`, "보내 주신 내용은 운영자 제보함에 정리해 둘게요. 고마워요!"];
  if (!notion.ok || !discord.ok) lines.push("(알림 일부가 늦게 도착할 수 있어요)");
  return lines.join("\n");
}

/** 접수할 곳이 하나라도 연결돼 있는지. */
export function reportReady(env) {
  const hasNotion = Boolean(env && env.NOTION_TOKEN && env.NOTION_FEEDBACK_TABLE_ID);
  const hasWebhook = Boolean(env && env.REPORT_WEBHOOK_URL);
  return hasNotion || hasWebhook;
}

async function deliverReport({ env, interaction, body, kind, fetchImpl, now }) {
  const user = (interaction && interaction.member && interaction.member.user) || (interaction && interaction.user) || null;
  const userId = user ? String(user.id || "") : "";
  const guildId = interaction && interaction.guild_id ? String(interaction.guild_id) : "";
  const kv = env && env.STELNOTE_KV;

  const guildName = await guildNameOf({ env, guildId, fetchImpl });
  const guild = { id: guildId, name: guildName };
  const notion = await addReportRow({
    env,
    row: reportTableRow({ kind, body, user, guild, now }),
    fetchImpl,
  });
  const discord = await sendReportWebhook({
    env,
    embed: reportEmbed({ kind, body, user, guild, now }),
    // 제보한 사람에게 바로 답변할 수 있는 버튼.
    components: userId ? [replyButtonRow(REPORT_BOTS.stelnote.value, userId)] : [],
    fetchImpl,
  });
  if (notion.ok || discord.ok) await markCooldown(kv, userId, now);
  return { content: reportResultText({ kind, notion, discord }) };
}

/** 대시보드에서 여는 제보 입력창. */
export function reportModal() {
  return modal({
    customId: REPORT_MODAL_ID,
    title: "개발자에게 제보하기",
    components: [
      textInput({
        customId: "내용",
        label: "어떤 점이 이상한가요?",
        minLength: REPORT_BODY_MIN,
        maxLength: REPORT_BODY_MAX,
        placeholder: "예) /대시보드에 지연 표시가 계속 떠요",
      }),
    ],
  });
}

/** 대시보드의 제보 모달 처리 — /제보 와 같은 곳으로 보냅니다. */
export async function reportModalSubmit({ env, interaction, fetchImpl = fetch, now = Date.now() }) {
  const body = cleanReportBody(readModalValue(interaction, "내용"));
  const kind = findReportKind("bug");

  if (body.length < REPORT_BODY_MIN || body.length > REPORT_BODY_MAX) {
    return {
      response: reply({
        content: `제보 내용은 ${REPORT_BODY_MIN}자 이상 ${REPORT_BODY_MAX}자까지 보낼 수 있어요.`,
        ephemeral: true,
      }),
    };
  }
  if (!reportReady(env)) {
    return { response: reply({ content: "제보 접수가 아직 연결되지 않았어요.", ephemeral: true }) };
  }

  const user = (interaction && interaction.member && interaction.member.user) || (interaction && interaction.user) || null;
  const userId = user ? String(user.id || "") : "";
  if (await isCoolingDown(env && env.STELNOTE_KV, userId)) {
    return {
      response: reply({
        content: `제보는 ${REPORT_COOLDOWN_SEC}초에 한 번 보낼 수 있어요. 잠시 뒤 다시 보내 주세요.`,
        ephemeral: true,
      }),
    };
  }

  return {
    response: deferred({ ephemeral: true }),
    work: () => deliverReport({ env, interaction, body, kind, fetchImpl, now }),
  };
}

/** /제보 처리 — 본인에게만 보이는 안내로 답합니다. */
export async function reportCommand({ env, interaction, fetchImpl = fetch, now = Date.now() }) {
  const { options } = readCommand(interaction);
  const body = cleanReportBody(options["내용"]);
  const kind = findReportKind(options["유형"]);

  if (body.length < REPORT_BODY_MIN || body.length > REPORT_BODY_MAX) {
    return {
      response: reply({
        content: `제보 내용은 ${REPORT_BODY_MIN}자 이상 ${REPORT_BODY_MAX}자까지 보낼 수 있어요.`,
        ephemeral: true,
      }),
    };
  }

  if (!reportReady(env)) {
    return { response: reply({ content: "제보 접수가 아직 연결되지 않았어요.", ephemeral: true }) };
  }

  const user = (interaction && interaction.member && interaction.member.user) || (interaction && interaction.user) || null;
  const userId = user ? String(user.id || "") : "";
  const kv = env && env.STELNOTE_KV;

  if (await isCoolingDown(kv, userId)) {
    return {
      response: reply({
        content: `제보는 ${REPORT_COOLDOWN_SEC}초에 한 번 보낼 수 있어요. 잠시 뒤 다시 보내 주세요.`,
        ephemeral: true,
      }),
    };
  }

  return {
    response: deferred({ ephemeral: true }),
    work: () => deliverReport({ env, interaction, body, kind, fetchImpl, now }),
  };
}
