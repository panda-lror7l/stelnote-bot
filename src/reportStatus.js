// /제보 처리 상태 — 제보 번호(R-1001…)와 상태(접수됨·확인 중·반영 완료·답변 완료)를 KV에 보관합니다.
//   report:seq            마지막으로 쓴 제보 번호 숫자 (1000부터 시작)
//   report:item:{id}      제보 한 건의 기록(번호·상태·내용·카드 메시지 id)
//   report:user:{userId}  그 사람이 보낸 제보 번호 목록(최근 20개)
// 운영자 채널(#봇-제보)의 카드에 [처리 상태 바꾸기] 선택 상자가 붙고,
// 운영자가 답변을 보내거나 /제보상태 로 상태를 바꾸면 여기 저장된 상태가 함께 갱신됩니다.

import { ButtonStyle, ComponentType } from "./discord.js";

export const REPORT_STATUSES = ["접수됨", "확인 중", "반영 완료", "답변 완료"];
export const REPORT_STATUS_RECEIVED = "접수됨";
export const REPORT_STATUS_ANSWERED = "답변 완료";

export const REPORT_STATUS_EMOJI = {
  "접수됨": "📥",
  "확인 중": "🔍",
  "반영 완료": "✅",
  "답변 완료": "💬",
};

export const REPORT_ID_PATTERN = /^R-\d{1,8}$/;
export const REPORT_STATUS_BUTTON_PREFIX = "report_status";
export const REPORT_STATUS_SELECT_PREFIX = "report_status_select";
export const REPORT_REPLY_BUTTON_PREFIX = "reply_report";

/** 운영자 전용 `/제보상태` — 타비 & 스텔 서버에만 등록합니다. */
export const REPORT_STATUS_COMMAND = {
  name: "제보상태",
  description: "받은 제보의 처리 상태를 바꿔요 (운영자 전용)",
  type: 1,
  dm_permission: false,
  default_member_permissions: "8",
  options: [
    {
      type: 3,
      name: "번호",
      description: "제보 번호 (예: R-1001)",
      required: true,
      min_length: 3,
      max_length: 12,
    },
    {
      type: 3,
      name: "상태",
      description: "바꿀 처리 상태",
      required: true,
      choices: REPORT_STATUSES.map((status) => ({ name: status, value: status })),
    },
  ],
};

const REPORT_SEQ_KEY = "report:seq";
const REPORT_ITEM_PREFIX = "report:item:";
const REPORT_USER_PREFIX = "report:user:";
const REPORT_SEQ_START = 1000;
const USER_REPORT_LIMIT = 20;
export const RECENT_REPORT_LIMIT = 5;

export function isReportStatus(value) {
  return REPORT_STATUSES.includes(String(value == null ? "" : value).trim());
}

export function reportStatusLabel(status) {
  const key = isReportStatus(status) ? String(status).trim() : REPORT_STATUS_RECEIVED;
  return `${REPORT_STATUS_EMOJI[key]} ${key}`;
}

/** "R-1001" · "r-1001" · "1001" → "R-1001". 모르는 모양이면 "". */
export function normalizeReportId(value) {
  const text = String(value == null ? "" : value).trim().toUpperCase();
  if (!text) return "";
  const candidate = text.startsWith("R-") ? text : `R-${text.replace(/^R/, "")}`;
  return REPORT_ID_PATTERN.test(candidate) ? candidate : "";
}

export function reportItemKey(reportId) {
  return `${REPORT_ITEM_PREFIX}${reportId}`;
}

export function reportUserKey(userId) {
  return `${REPORT_USER_PREFIX}${userId}`;
}

/** 다음 제보 번호를 떼어 줍니다. 첫 제보는 R-1001. KV 가 없으면 "". */
export async function nextReportId(kv) {
  if (!kv) return "";
  let last = Number.parseInt(String((await kv.get(REPORT_SEQ_KEY)) || ""), 10);
  if (!Number.isFinite(last) || last < REPORT_SEQ_START) last = REPORT_SEQ_START;
  const next = last + 1;
  await kv.put(REPORT_SEQ_KEY, String(next));
  return `R-${next}`;
}

export async function saveReportRecord(kv, record) {
  if (!kv || !record || !record.id) return record || null;
  await kv.put(reportItemKey(record.id), JSON.stringify(record));
  return record;
}

export async function getReportRecord(kv, reportId) {
  const id = normalizeReportId(reportId);
  if (!kv || !id) return null;
  try {
    const raw = await kv.get(reportItemKey(id), "json");
    return raw && raw.id ? raw : null;
  } catch {
    return null;
  }
}

export async function appendUserReport(kv, userId, reportId) {
  if (!kv || !userId || !reportId) return;
  const ids = await getUserReportIds(kv, userId);
  const next = ids.filter((id) => id !== reportId);
  next.push(reportId);
  await kv.put(reportUserKey(userId), JSON.stringify(next.slice(-USER_REPORT_LIMIT)));
}

export async function getUserReportIds(kv, userId) {
  if (!kv || !userId) return [];
  try {
    const raw = await kv.get(reportUserKey(userId), "json");
    if (Array.isArray(raw)) return raw.map((id) => String(id)).filter(Boolean);
    if (raw && Array.isArray(raw.ids)) return raw.ids.map((id) => String(id)).filter(Boolean);
    return [];
  } catch {
    return [];
  }
}

/** 그 사람이 보낸 최근 제보 기록 — 새 제보가 앞에 옵니다. */
export async function listUserReports(kv, userId, limit = RECENT_REPORT_LIMIT) {
  const ids = (await getUserReportIds(kv, userId)).slice().reverse().slice(0, Math.max(1, limit));
  const records = await Promise.all(ids.map((id) => getReportRecord(kv, id)));
  return records.filter(Boolean);
}

/** 상태 바꾸기 — 기록을 고쳐 저장하고 돌려줍니다. 없거나 모르는 상태면 null. */
export async function updateReportStatus({ kv, reportId, status, now = Date.now() }) {
  if (!kv || !isReportStatus(status)) return null;
  const record = await getReportRecord(kv, reportId);
  if (!record) return null;
  const nextStatus = String(status).trim();
  record.status = nextStatus;
  record.updatedAt = new Date(Number(now)).toISOString();
  if (nextStatus === REPORT_STATUS_ANSWERED && !record.answeredAt) {
    record.answeredAt = record.updatedAt;
  }
  await saveReportRecord(kv, record);
  return record;
}

/** 그 사람의 가장 최근 제보 중 아직 '답변 완료'가 아닌 것. */
export async function findLatestOpenReport(kv, userId) {
  const reports = await listUserReports(kv, userId, USER_REPORT_LIMIT);
  return reports.find((record) => record.status !== REPORT_STATUS_ANSWERED) || null;
}

function clip(value, max) {
  const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > max ? `${text.slice(0, max - 1).trim()}…` : text;
}

function toMs(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Date.parse(String(value || ""));
  return Number.isFinite(parsed) ? parsed : fallback;
}

function personText(record) {
  const id = String((record && record.userId) || "");
  const name = String((record && record.userName) || "").trim();
  if (!id) return "—";
  return name ? `${name} (${id})` : id;
}

function guildText(record) {
  const id = String((record && record.guildId) || "");
  if (!id) return "DM";
  const name = String((record && record.guildName) || "").trim();
  return name ? `${name} (${id})` : `서버 ${id}`;
}

/** 운영자 채널에 보내는 제보 카드 — 제보 번호와 처리 상태를 함께 적습니다. */
export function reportCardEmbed(record) {
  const r = record || {};
  const createdAt = toMs(r.createdAt, Date.now());
  const kindLabel = String(r.kindLabel || "✉️ 기타 문의");
  const fields = [
    { name: "보낸 사람", value: clip(personText(r), 200), inline: true },
    { name: "서버", value: clip(guildText(r), 200), inline: true },
    { name: "시각", value: `<t:${Math.floor(createdAt / 1000)}:f>`, inline: false },
  ];
  if (r.id) fields.push({ name: "제보 번호", value: `\`${r.id}\``, inline: true });
  if (r.status) fields.push({ name: "상태", value: reportStatusLabel(r.status), inline: true });
  return {
    title: `${kindLabel} · 스텔노트 알림 봇`.slice(0, 250),
    color: typeof r.color === "number" ? r.color : 0x8ec7ff,
    description: "```\n" + String(r.body || "").replace(/```/g, "'''") + "\n```",
    fields,
    footer: { text: "/제보 · 스텔노트 비공식 봇" },
  };
}

/** 카드 2행 — 운영자가 처리 상태를 바로 바꾸는 선택 상자. */
export function reportStatusSelectRow(reportId, status = REPORT_STATUS_RECEIVED) {
  const current = isReportStatus(status) ? String(status).trim() : REPORT_STATUS_RECEIVED;
  return {
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: 3, // STRING_SELECT
        custom_id: `${REPORT_STATUS_SELECT_PREFIX}:${reportId}`,
        placeholder: "처리 상태 바꾸기",
        min_values: 1,
        max_values: 1,
        options: REPORT_STATUSES.map((value) => ({
          label: value,
          value,
          emoji: { name: REPORT_STATUS_EMOJI[value] },
          ...(value === current ? { default: true } : {}),
        })),
      },
    ],
  };
}

/** 카드 구성 — [💬 답변하기] 버튼과 [처리 상태 바꾸기] 선택 상자. */
export function reportCardComponentsForRecord(record) {
  const r = record || {};
  const rows = [];
  if (r.userId) {
    rows.push({
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.BUTTON,
          style: ButtonStyle.PRIMARY,
          custom_id: `${REPORT_REPLY_BUTTON_PREFIX}:${r.botType || "stelnote"}:${r.userId}`,
          label: "💬 답변하기",
        },
      ],
    });
  }
  if (r.id) rows.push(reportStatusSelectRow(r.id, r.status));
  return rows;
}

/** 접수 안내 아래 [📋 내 제보 상태 보기] 버튼. */
export function reportStatusButtonRow(userId) {
  return {
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.BUTTON,
        style: ButtonStyle.SECONDARY,
        custom_id: `${REPORT_STATUS_BUTTON_PREFIX}:${userId}`,
        label: "📋 내 제보 상태 보기",
      },
    ],
  };
}

/** `/제보확인`·[내 제보 상태 보기] 에 보여 줄 임베드. */
export function reportStatusEmbed(reports = []) {
  const list = Array.isArray(reports) ? reports.filter(Boolean) : [];
  if (!list.length) {
    return {
      title: "📋 내 제보 처리 상태",
      description: "아직 보낸 제보가 없어요.\n`/제보` 로 버그·건의·문의를 보내 보세요.",
      color: 0x5865f2,
      footer: { text: "스텔노트 · 비공식 팬 도구" },
    };
  }
  return {
    title: "📋 내 제보 처리 상태",
    description: `최근 ${Math.min(list.length, RECENT_REPORT_LIMIT)}건의 제보예요.`,
    color: 0x5865f2,
    fields: list.slice(0, RECENT_REPORT_LIMIT).map((record) => {
      const created = toMs(record.createdAt, Date.now());
      const updated = toMs(record.updatedAt, created);
      const status = isReportStatus(record.status) ? record.status : REPORT_STATUS_RECEIVED;
      return {
        name: `${record.id} · ${record.kindLabel || "✉️ 기타 문의"} · ${reportStatusLabel(status)}`.slice(0, 256),
        value: [
          `> ${clip(record.body, 90)}`,
          `<t:${Math.floor(created / 1000)}:R> 접수 · 최근 변경 <t:${Math.floor(updated / 1000)}:R>`,
        ].join("\n"),
        inline: false,
      };
    }),
    footer: { text: "스텔노트 · 비공식 팬 도구" },
  };
}

/** 운영자 채널 웹훅 주소에 메시지 경로와 쿼리를 붙입니다(기존 쿼리 유지). */
export function webhookMessageUrl(webhookUrl, messageId, params = {}) {
  try {
    const url = new URL(String(webhookUrl));
    url.pathname = `${url.pathname.replace(/\/+$/, "")}/messages/${encodeURIComponent(String(messageId))}`;
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
    return url.toString();
  } catch {
    return "";
  }
}

/** 이미 보낸 제보 카드의 내용·상태·버튼을 지금 기록에 맞춰 고칩니다(실패해도 조용히). */
export async function patchReportCard({ env, record, fetchImpl = fetch }) {
  const webhookUrl = String((env && env.REPORT_WEBHOOK_URL) || "").trim();
  if (!webhookUrl || !record || !record.cardMessageId) return { ok: false, skipped: true };
  const target = webhookMessageUrl(webhookUrl, record.cardMessageId, { with_components: "true" });
  if (!target) return { ok: false, skipped: true };
  try {
    const response = await fetchImpl(target, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        embeds: [reportCardEmbed(record)],
        components: reportCardComponentsForRecord(record),
      }),
    });
    return { ok: Boolean(response && response.ok), status: response ? response.status : 0 };
  } catch {
    return { ok: false, status: 0 };
  }
}

/** 상태를 바꾸고 카드도 함께 고칩니다. */
export async function setReportStatus({ env, reportId, status, now = Date.now(), fetchImpl = fetch }) {
  const kv = env && env.STELNOTE_KV;
  const record = await updateReportStatus({ kv, reportId, status, now });
  if (!record) return null;
  await patchReportCard({ env, record, fetchImpl });
  return record;
}

/**
 * 운영자 답변을 보냈을 때 — 그 제보(또는 그 사람의 가장 최근 미답변 제보)를 '답변 완료'로.
 * 제보 번호가 없는 예전 카드·`/답변` 명령은 그 사람의 최근 제보를 찾아 갱신합니다.
 */
export async function markReportAnswered({ env, reportId = "", userId = "", now = Date.now(), fetchImpl = fetch }) {
  const kv = env && env.STELNOTE_KV;
  if (!kv) return null;
  let record = null;
  if (reportId) record = await setReportStatus({ env, reportId, status: REPORT_STATUS_ANSWERED, now, fetchImpl });
  if (!record && userId) {
    const latest = await findLatestOpenReport(kv, userId);
    if (latest) {
      record = await setReportStatus({ env, reportId: latest.id, status: REPORT_STATUS_ANSWERED, now, fetchImpl });
    }
  }
  return record;
}
