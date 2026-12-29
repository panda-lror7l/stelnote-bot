// /다른시점 — 디스코드 명령·버튼·선택 상자·입력 창 처리.
//   조회(합방 목록) → 기준 영상·구간 → 시간 변환 → 결과 렌더링 순서로 진행합니다.
//   상태는 STELNOTE_KV 의 `pov:sess:<id>` 에만 잠깐 두고(15분) 모든 버튼·창의 식별자는 pov: 로 시작합니다.

import {
  ButtonStyle,
  ComponentType,
  modal,
  readCommand,
  readModalValue,
  reply,
  textInput,
  updateMessage,
} from "../discord.js";
import { memberColor, memberName } from "../config.js";
import {
  NO_RANGE_TEXT,
  STATUS_LABELS,
  computeAllTargets,
  computeShift,
  eventDateRange,
  findEventsForMemberOnDate,
  findView,
  formatTime,
  parseDate,
  parseTime,
  partsOf,
  participantIds,
  shiftBack,
} from "./calc.js";
import { loadPovEvents } from "./data.js";
import { POV_BUTTON_PREFIX, resolveMemberId, shortName } from "./command.js";

export const SESSION_TTL_SEC = 900;
export const SESSION_KEY_PREFIX = "pov:sess:";
export const POV_PREFIX = POV_BUTTON_PREFIX;
export const DISCORD_API = "https://discord.com/api/v10";
export const ALL_TARGETS = "all";

export const POV_MESSAGES = {
  OFF: "지금은 사용할 수 없어요.",
  NO_KV: "저장소가 연결되지 않았어요.",
  GUILD_ONLY: "서버 안에서만 쓸 수 있어요.",
  NO_EVENT: "이날 등록된 합방이 없어요. 다른 날짜를 선택해 주세요.",
  LOOKUP_ERROR: "합방 정보를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  EXPIRED: "요청이 만료됐어요. /다른시점 을 다시 실행해 주세요.",
  NOT_YOURS: "이 요청은 처음 실행한 분만 누를 수 있어요.",
  NOT_FOUND: "요청을 찾지 못했어요. /다른시점 을 다시 실행해 주세요.",
  ALREADY_SHARED: "이미 채널에 공유했어요.",
  NOTHING_TO_SHARE: "공유할 수 있는 공개 결과가 없어요.",
  SHARE_FORBIDDEN: "채널에 공유하지 못했어요. 봇에 이 채널의 메시지 보내기 권한이 있는지 확인해 주세요.",
  SHARE_FAILED: "채널에 공유하지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  SHARED: "채널에 공유했어요.",
  BACK_TOO_EARLY: "영상 시작보다 앞으로는 갈 수 없어요.",
  BAD_TIME_FORMAT: "시간은 01:23:45 처럼 HH:MM:SS 형식으로 적어 주세요.",
  BAD_TIME_RANGE: "시간이 올바르지 않아요. 시는 00~23, 분·초는 00~59 사이로 적어 주세요.",
  BAD_DATE_FORMAT: "날짜는 2026.12.25 처럼 YYYY.MM.DD 형식으로 적어 주세요.",
  BAD_DATE_CALENDAR: "없는 날짜예요. 달력 날짜를 다시 확인해 주세요.",
  UNKNOWN_MEMBER: "멤버를 찾지 못했어요.",
  SAME_MEMBER: "기준 멤버와 다른 멤버를 골라 주세요.",
  NOT_PARTICIPANT: "이 합방에 참여하지 않은 멤버예요.",
  SCENE_PENDING: "이 장면은 아직 보정 전이에요. [시간 입력]으로 재생 시간을 적어 주세요.",
};

const SHARE_FOOTER = { text: "스텔노트 · 비공식 팬 도구" };
const POV_COLOR = 0xa9e5ff;

export function povEnabled(env) {
  return String((env && env.ENABLE_POV) || "") === "1";
}

function ephemeral(content) {
  return reply({ content, ephemeral: true });
}

function interactionUserId(interaction) {
  return String(
    (interaction && interaction.member && interaction.member.user && interaction.member.user.id) ||
      (interaction && interaction.user && interaction.user.id) ||
      ""
  );
}

export function newSessionId(cryptoImpl = globalThis.crypto) {
  const bytes = new Uint8Array(8);
  if (cryptoImpl && typeof cryptoImpl.getRandomValues === "function") {
    cryptoImpl.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function saveSession(kv, session) {
  await kv.put(`${SESSION_KEY_PREFIX}${session.id}`, JSON.stringify(session), { expirationTtl: SESSION_TTL_SEC });
}

async function readSession(kv, id, now) {
  if (!id) return null;
  const data = await kv.get(`${SESSION_KEY_PREFIX}${id}`, "json");
  if (!data || typeof data !== "object") return null;
  if (!Number.isFinite(data.expiresAt) || data.expiresAt <= now) return null;
  return data;
}

function dateErrorMessage(raw) {
  if (!/^\d{4}\.\d{2}\.\d{2}$/.test(String(raw || "").trim())) return POV_MESSAGES.BAD_DATE_FORMAT;
  return POV_MESSAGES.BAD_DATE_CALENDAR;
}

function timeErrorMessage(raw) {
  if (!/^\d{2}:\d{2}:\d{2}$/.test(String(raw || "").trim())) return POV_MESSAGES.BAD_TIME_FORMAT;
  return POV_MESSAGES.BAD_TIME_RANGE;
}

function kstClock(iso) {
  const ms = Date.parse(String(iso == null ? "" : iso));
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + 9 * 3600 * 1000).toISOString().slice(11, 16);
}

export function eventWhenText(event) {
  const range = eventDateRange(event);
  if (!range) return String((event && event.title) || "");
  const startClock = kstClock(event.start);
  const endClock = kstClock(event.end);
  if (range.startKey === range.endKey) return `${range.startKey} ${startClock}~${endClock}`;
  return `${range.startKey} ${startClock} ~ ${range.endKey} ${endClock}`;
}

function partStateText(part) {
  if (part.deleted) return "삭제된 영상";
  if (!part.published) return "비공개 영상";
  if (part.anchor == null) return STATUS_LABELS.pending;
  return part.status === "verified" ? STATUS_LABELS.verified : part.status === "estimated" ? STATUS_LABELS.estimated : STATUS_LABELS.pending;
}

function sourceViewOf(event, session) {
  return findView(event, session.sourceMember);
}

function chosenPart(event, session) {
  const parts = partsOf(sourceViewOf(event, session));
  if (!parts.length) return null;
  if (parts.length === 1) return parts[0];
  if (session.part == null) return null;
  return parts.find((part) => part.part === session.part) || null;
}

function inferPart(event, session) {
  const parts = partsOf(sourceViewOf(event, session));
  if (!parts.length) return;
  if (parts.length === 1) {
    session.part = parts[0].part;
    return;
  }
  if (session.part != null || session.sourceSec == null) return;
  // 어느 회차의 재생 시간인지 한 가지로만 정해질 때 고릅니다. 겹치면 회차 선택을 받습니다.
  const matches = parts.filter((part) => part.duration != null && session.sourceSec >= 0 && session.sourceSec < part.duration);
  if (matches.length === 1) session.part = matches[0].part;
}

// ---- 화면 만들기 ----

function eventPickerPayload(events, session) {
  const options = events.slice(0, 25).map((event) => ({
    label: String(event.title || event.eventId).slice(0, 100),
    value: String(event.eventId),
    description: `${eventWhenText(event)} · ${participantIds(event).map(shortName).join(", ")}`.slice(0, 100),
  }));
  return {
    content: "이 날짜에 합방이 여러 개예요. 어느 합방을 볼까요?",
    embeds: [],
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.STRING_SELECT,
            custom_id: `pov:event:${session.id}`,
            placeholder: "합방 선택",
            min_values: 1,
            max_values: 1,
            options,
          },
        ],
      },
    ],
  };
}

function partPickerPayload(session, parts) {
  const options = parts.slice(0, 25).map((part) => {
    const end = part.duration != null && part.duration > 0 ? part.duration - 1 : 0;
    return {
      label: `${part.part}회차 · ${formatTime(0)}~${formatTime(end)}`.slice(0, 100),
      value: String(part.part),
      description: partStateText(part),
    };
  });
  return {
    content: `분할된 다시보기예요. 어느 회차를 볼까요?\n기준 영상: ${memberName(session.sourceMember)}`,
    embeds: [],
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.STRING_SELECT,
            custom_id: `pov:part:${session.id}`,
            placeholder: "회차 선택",
            min_values: 1,
            max_values: 1,
            options,
          },
        ],
      },
    ],
  };
}

function scenePickerPayload(event, session) {
  const scenes = Array.isArray(event.scenes) ? event.scenes : [];
  const part = chosenPart(event, session);
  const usable = scenes.length > 0 && part && part.anchor != null;
  const rows = [];
  if (usable) {
    const buttons = scenes.slice(0, 16).map((scene, index) => ({
      type: ComponentType.BUTTON,
      style: ButtonStyle.PRIMARY,
      custom_id: `pov:scene:${session.id}:${index}`,
      label: String(scene.title || `장면 ${index + 1}`).slice(0, 80),
    }));
    for (let i = 0; i < buttons.length; i += 5) {
      rows.push({ type: ComponentType.ACTION_ROW, components: buttons.slice(i, i + 5) });
    }
  }
  rows.push({
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.BUTTON,
        style: ButtonStyle.SECONDARY,
        custom_id: `pov:time:${session.id}`,
        label: "시간 입력",
      },
    ],
  });

  let content;
  if (!scenes.length) {
    content = "어느 장면을 볼까요?\n등록된 주요 장면이 없어요. [시간 입력]으로 기준 영상의 재생 시간을 적어 주세요.";
  } else if (!usable) {
    content = "어느 장면을 볼까요?\n이 구간은 아직 보정 전이에요. [시간 입력]으로 재생 시간을 적어 주세요.";
  } else {
    const partLabel = partsOf(sourceViewOf(event, session)).length > 1 && part ? ` · ${part.part}회차` : "";
    content = `어느 장면을 볼까요?\n${event.title} · 기준 영상: ${memberName(session.sourceMember)}${partLabel}`;
  }
  return { content, embeds: [], components: rows.slice(0, 5) };
}

function targetPickerPayload(event, session) {
  const targets = ((event && event.views) || [])
    .map((view) => String((view && view.member) || "").toLowerCase())
    .filter((memberId) => memberId && memberId !== session.sourceMember);
  const options = targets.slice(0, 25).map((memberId) => ({
    label: memberName(memberId).slice(0, 100),
    value: memberId,
  }));
  const rows = [];
  if (options.length) {
    rows.push({
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.STRING_SELECT,
          custom_id: `pov:target:${session.id}`,
          placeholder: "볼 멤버 선택",
          min_values: 1,
          max_values: 1,
          options,
        },
      ],
    });
  }
  rows.push({
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.BUTTON,
        style: ButtonStyle.SECONDARY,
        custom_id: `pov:all:${session.id}`,
        label: "전체 보기",
      },
    ],
  });
  return {
    content: `${shortName(session.sourceMember)} ${formatTime(session.sourceSec)} 기준이에요. 어느 멤버의 시점으로 볼까요?`,
    embeds: [],
    components: rows,
  };
}

function singleResultPayload({ event, session }) {
  const result = computeShift({
    event,
    sourceMember: session.sourceMember,
    sourceSec: session.sourceSec,
    targetMember: session.targetMember,
    part: session.part,
  });
  const srcShort = shortName(session.sourceMember);
  const tgtShort = shortName(session.targetMember);
  const targetSec = result.targetSec;
  const lines = [];

  if (targetSec != null) {
    lines.push(`${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort} ${formatTime(targetSec)}`);
    if (result.status === "verified") {
      lines.push(`같은 장면을 찾았어요. 자동으로 이동하지 않으면 ${formatTime(targetSec)}부터 재생해 주세요.`);
    } else if (result.status === "estimated") {
      lines.push(`첫 프레임 기준 예상 시점이에요. 자동으로 이동하지 않으면 ${formatTime(targetSec)}부터 재생해 주세요.`);
    } else {
      lines.push("아직 보정 전이에요.");
    }
    if (result.reason === "private") lines.push(`${tgtShort} 다시보기는 비공개라 링크를 만들지 않았어요.`);
    else if (result.reason === "deleted") lines.push(`${tgtShort} 다시보기는 삭제돼 링크를 만들지 않았어요.`);
    else if (result.reason === "estimated") lines.push("아직 검수가 끝나지 않아 링크는 만들지 않았어요.");
    else if (result.reason === "no_video") lines.push("등록된 영상 ID 가 없어 링크를 만들지 않았어요.");
  } else if (result.reason === "not_participant") {
    lines.push(`${tgtShort} 님은 이 합방에 참여하지 않았어요.`);
  } else if (result.reason === "missing_segment") {
    lines.push(`${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort} ${NO_RANGE_TEXT}`);
    lines.push(`${tgtShort} 다시보기에는 이 회차 구간이 없어요.`);
  } else if (result.reason === "pending") {
    lines.push(`${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort}`);
    lines.push("아직 보정 전이에요.");
  } else {
    lines.push(`${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort} ${NO_RANGE_TEXT}`);
    lines.push("이 시간과 이어지는 장면이 대상 영상에 없어요.");
  }

  const statusText =
    result.statusLabel ||
    (result.reason === "missing_segment" || result.reason === "out_of_range"
      ? NO_RANGE_TEXT
      : result.reason === "not_participant"
        ? "참여하지 않음"
        : STATUS_LABELS.pending);

  const fields = [
    { name: "합방", value: `${event.title} · ${eventWhenText(event)}`, inline: false },
    { name: "기준 영상", value: `${memberName(session.sourceMember)} · ${formatTime(session.sourceSec)}`, inline: true },
    {
      name: "대상",
      value: `${memberName(session.targetMember)}${targetSec != null ? ` · ${formatTime(targetSec)}` : ""}`,
      inline: true,
    },
    { name: "보정 상태", value: statusText, inline: true },
  ];

  const embed = {
    title: "🔎 다른 시점",
    color: memberColor(session.targetMember, POV_COLOR),
    description: lines.join("\n"),
    fields,
  };

  const rows = [];
  if (result.link) {
    rows.push({
      type: ComponentType.ACTION_ROW,
      components: [
        {
          type: ComponentType.BUTTON,
          style: ButtonStyle.LINK,
          label: `${tgtShort} 다시보기 열기`.slice(0, 80),
          url: result.link,
        },
      ],
    });
  }
  const actions = [
    { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, custom_id: `pov:back:${session.id}`, label: "10초 전" },
    { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, custom_id: `pov:change:${session.id}`, label: "시점 변경" },
  ];
  if (result.link) {
    actions.push({ type: ComponentType.BUTTON, style: ButtonStyle.PRIMARY, custom_id: `pov:share:${session.id}`, label: "채널에 공유" });
  }
  rows.push({ type: ComponentType.ACTION_ROW, components: actions });

  return { content: lines[0], embeds: [embed], components: rows };
}

function allResultPayload({ event, session }) {
  const results = computeAllTargets({
    event,
    sourceMember: session.sourceMember,
    sourceSec: session.sourceSec,
    part: session.part,
  });
  const srcShort = shortName(session.sourceMember);

  if (!results.length) {
    return {
      content: "이 합방에는 함께한 다른 멤버가 없어요.",
      embeds: [],
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, custom_id: `pov:back:${session.id}`, label: "10초 전" },
            { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, custom_id: `pov:change:${session.id}`, label: "시점 변경" },
          ],
        },
      ],
    };
  }

  const lines = results.map((result) => {
    const name = shortName(result.targetMember);
    if (result.targetSec != null) {
      const label = result.link
        ? result.statusLabel
        : result.reason === "private"
          ? "비공개"
          : result.reason === "deleted"
            ? "삭제됨"
            : result.reason === "estimated"
              ? STATUS_LABELS.estimated
              : result.reason === "pending"
                ? STATUS_LABELS.pending
                : result.statusLabel;
      return `${name} — ${formatTime(result.targetSec)} (${label})`;
    }
    if (result.reason === "pending") return `${name} — ${STATUS_LABELS.pending}`;
    return `${name} — ${NO_RANGE_TEXT}`;
  });

  const embed = {
    title: "🔎 다른 시점 · 전체 보기",
    color: POV_COLOR,
    description: lines.join("\n"),
    fields: [
      { name: "합방", value: `${event.title} · ${eventWhenText(event)}`, inline: false },
      { name: "기준 영상", value: `${memberName(session.sourceMember)} · ${formatTime(session.sourceSec)}`, inline: true },
    ],
  };

  const rows = [];
  const linkButtons = results
    .filter((result) => result.link)
    .slice(0, 5)
    .map((result) => ({
      type: ComponentType.BUTTON,
      style: ButtonStyle.LINK,
      label: `${shortName(result.targetMember)} 다시보기`.slice(0, 80),
      url: result.link,
    }));
  if (linkButtons.length) rows.push({ type: ComponentType.ACTION_ROW, components: linkButtons });

  const actions = [
    { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, custom_id: `pov:back:${session.id}`, label: "10초 전" },
    { type: ComponentType.BUTTON, style: ButtonStyle.SECONDARY, custom_id: `pov:change:${session.id}`, label: "시점 변경" },
  ];
  if (linkButtons.length) {
    actions.push({ type: ComponentType.BUTTON, style: ButtonStyle.PRIMARY, custom_id: `pov:share:${session.id}`, label: "채널에 공유" });
  }
  rows.push({ type: ComponentType.ACTION_ROW, components: actions });

  return {
    content: `${srcShort} ${formatTime(session.sourceSec)} 기준 · 멤버별 같은 장면이에요. 자동으로 이동하지 않으면 표시된 시간부터 재생해 주세요.`,
    embeds: [embed],
    components: rows,
  };
}

function stagePayload({ event, session }) {
  const parts = partsOf(sourceViewOf(event, session));
  if (parts.length > 1 && session.part == null) return partPickerPayload(session, parts);
  if (session.sourceSec == null) return scenePickerPayload(event, session);
  if (session.targetMember == null) return targetPickerPayload(event, session);
  if (session.targetMember === ALL_TARGETS) return allResultPayload({ event, session });
  return singleResultPayload({ event, session });
}

/** 채널에 공유할 공개 메시지 — 공개 + 검수 완료 링크가 하나도 없으면 null. */
export function buildSharePayload({ event, session }) {
  const srcShort = shortName(session.sourceMember);
  const baseFields = [
    { name: "합방", value: `${event.title} · ${eventWhenText(event)}`, inline: false },
    { name: "기준 영상", value: `${memberName(session.sourceMember)} · ${formatTime(session.sourceSec)}`, inline: true },
  ];

  if (session.targetMember === ALL_TARGETS) {
    const results = computeAllTargets({
      event,
      sourceMember: session.sourceMember,
      sourceSec: session.sourceSec,
      part: session.part,
    }).filter((result) => result.link);
    if (!results.length) return null;
    const lines = results.map((result) => `${shortName(result.targetMember)} — ${formatTime(result.targetSec)} (${result.statusLabel})`);
    const linkButtons = results.slice(0, 5).map((result) => ({
      type: ComponentType.BUTTON,
      style: ButtonStyle.LINK,
      label: `${shortName(result.targetMember)} 다시보기`.slice(0, 80),
      url: result.link,
    }));
    return {
      content: `${srcShort} ${formatTime(session.sourceSec)} 기준 · 멤버별 같은 장면이에요.`,
      embeds: [
        {
          title: "🔎 다른 시점 · 전체 보기",
          color: POV_COLOR,
          description: lines.join("\n"),
          fields: baseFields,
          footer: SHARE_FOOTER,
        },
      ],
      components: [{ type: ComponentType.ACTION_ROW, components: linkButtons }],
    };
  }

  const result = computeShift({
    event,
    sourceMember: session.sourceMember,
    sourceSec: session.sourceSec,
    targetMember: session.targetMember,
    part: session.part,
  });
  if (!result.link) return null;
  const tgtShort = shortName(result.targetMember);
  const timeLine = `${srcShort} ${formatTime(result.sourceSec)} → ${tgtShort} ${formatTime(result.targetSec)}`;
  return {
    content: timeLine,
    embeds: [
      {
        title: "🔎 다른 시점",
        color: memberColor(result.targetMember, POV_COLOR),
        description: `${timeLine}\n같은 장면을 찾았어요. 자동으로 이동하지 않으면 ${formatTime(result.targetSec)}부터 재생해 주세요.`,
        fields: baseFields,
        footer: SHARE_FOOTER,
      },
    ],
    components: [
      {
        type: ComponentType.ACTION_ROW,
        components: [
          {
            type: ComponentType.BUTTON,
            style: ButtonStyle.LINK,
            label: `${tgtShort} 다시보기 열기`.slice(0, 80),
            url: result.link,
          },
        ],
      },
    ],
  };
}

// ---- 명령 ----

export async function povCommand({ env, interaction, fetchImpl = fetch, now = Date.now(), loadEvents = loadPovEvents } = {}) {
  if (!povEnabled(env)) return { response: ephemeral(POV_MESSAGES.OFF) };
  const kv = env && env.STELNOTE_KV;
  if (!kv) return { response: ephemeral(POV_MESSAGES.NO_KV) };
  const guildId = interaction && interaction.guild_id ? String(interaction.guild_id) : "";
  if (!guildId) return { response: ephemeral(POV_MESSAGES.GUILD_ONLY) };
  const userId = interactionUserId(interaction);
  if (!userId) return { response: ephemeral(POV_MESSAGES.NOT_FOUND) };

  const { options } = readCommand(interaction);
  const dateRaw = String(options["날짜"] == null ? "" : options["날짜"]).trim();
  const date = parseDate(dateRaw);
  if (!date) return { response: ephemeral(dateErrorMessage(dateRaw)) };

  const sourceMember = resolveMemberId(options["멤버"]);
  if (!sourceMember) return { response: ephemeral(POV_MESSAGES.UNKNOWN_MEMBER) };

  let targetMember = null;
  if (options["대상"] != null && String(options["대상"]).trim() !== "") {
    targetMember = resolveMemberId(options["대상"]);
    if (!targetMember) return { response: ephemeral(POV_MESSAGES.UNKNOWN_MEMBER) };
    if (targetMember === sourceMember) return { response: ephemeral(POV_MESSAGES.SAME_MEMBER) };
  }

  let sourceSec = null;
  const timeRaw = options["시간"] == null ? "" : String(options["시간"]).trim();
  if (timeRaw !== "") {
    sourceSec = parseTime(timeRaw);
    if (sourceSec == null) return { response: ephemeral(timeErrorMessage(timeRaw)) };
  }

  let events;
  try {
    events = loadEvents({ env });
  } catch {
    return { response: ephemeral(POV_MESSAGES.LOOKUP_ERROR) };
  }
  const matches = findEventsForMemberOnDate(Array.isArray(events) ? events : [], date.key, sourceMember);
  if (!matches.length) return { response: ephemeral(POV_MESSAGES.NO_EVENT) };

  const session = {
    id: newSessionId(),
    userId,
    guildId,
    channelId: interaction.channel_id ? String(interaction.channel_id) : "",
    dateKey: date.key,
    sourceMember,
    eventId: null,
    part: null,
    sourceSec,
    targetMember,
    shared: false,
    createdAt: now,
    expiresAt: now + SESSION_TTL_SEC * 1000,
  };

  if (matches.length > 1) {
    await saveSession(kv, session);
    return { response: reply({ ...eventPickerPayload(matches, session), ephemeral: true }) };
  }

  const event = matches[0];
  session.eventId = event.eventId;
  inferPart(event, session);
  await saveSession(kv, session);
  return { response: reply({ ...stagePayload({ event, session }), ephemeral: true }) };
}

// ---- 버튼·선택 상자 ----

export async function handlePovComponent({ env, interaction, fetchImpl = fetch, now = Date.now(), loadEvents = loadPovEvents } = {}) {
  if (!povEnabled(env)) return ephemeral(POV_MESSAGES.OFF);
  const customId = String((interaction && interaction.data && interaction.data.custom_id) || "");
  const parts = customId.split(":");
  if (parts[0] !== "pov") return ephemeral(POV_MESSAGES.NOT_FOUND);
  const action = parts[1];
  const sessionId = parts[2];

  const kv = env && env.STELNOTE_KV;
  if (!kv) return ephemeral(POV_MESSAGES.NO_KV);
  const session = await readSession(kv, sessionId, now);
  if (!session) return ephemeral(POV_MESSAGES.EXPIRED);
  const userId = interactionUserId(interaction);
  if (!userId || userId !== session.userId) return ephemeral(POV_MESSAGES.NOT_YOURS);

  const values = (interaction && interaction.data && interaction.data.values) || [];
  const firstValue = values.length ? String(values[0]) : "";

  let events;
  try {
    events = loadEvents({ env });
  } catch {
    return ephemeral(POV_MESSAGES.LOOKUP_ERROR);
  }
  const list = Array.isArray(events) ? events : [];

  // 합방 선택 — 아직 eventId 가 세션에 없습니다.
  if (action === "event") {
    const event = findEventsForMemberOnDate(list, session.dateKey, session.sourceMember).find(
      (candidate) => candidate.eventId === firstValue
    );
    if (!event) return ephemeral(POV_MESSAGES.NOT_FOUND);
    session.eventId = event.eventId;
    session.part = null;
    inferPart(event, session);
    await saveSession(kv, session);
    return updateMessage(stagePayload({ event, session }));
  }

  const event = list.find((candidate) => candidate && candidate.eventId === session.eventId);
  if (!event) return ephemeral(POV_MESSAGES.NOT_FOUND);

  if (action === "time") {
    return modal({
      customId: `pov:time_modal:${session.id}`,
      title: "재생 시간 입력",
      components: [
        textInput({
          customId: "시간",
          label: "기준 영상의 재생 시간 (HH:MM:SS)",
          required: true,
          minLength: 8,
          maxLength: 8,
          placeholder: "예) 01:23:45",
        }),
      ],
    });
  }

  if (action === "part") {
    const wanted = Number(firstValue);
    const part = partsOf(sourceViewOf(event, session)).find((candidate) => candidate.part === wanted);
    if (!part) return ephemeral(POV_MESSAGES.NOT_FOUND);
    session.part = part.part;
    await saveSession(kv, session);
    return updateMessage(stagePayload({ event, session }));
  }

  if (action === "scene") {
    const index = Number(parts[3]);
    const scenes = Array.isArray(event.scenes) ? event.scenes : [];
    const scene = Number.isInteger(index) && index >= 0 ? scenes[index] : null;
    if (!scene) return ephemeral(POV_MESSAGES.NOT_FOUND);
    const part = chosenPart(event, session);
    if (!part || part.anchor == null) return ephemeral(POV_MESSAGES.SCENE_PENDING);
    const delta = Number.isInteger(scene.delta) ? scene.delta : 0;
    session.sourceSec = part.anchor + delta;
    await saveSession(kv, session);
    return updateMessage(stagePayload({ event, session }));
  }

  if (action === "target") {
    const memberId = resolveMemberId(firstValue);
    const view = memberId ? findView(event, memberId) : null;
    if (!view || memberId === session.sourceMember) return ephemeral(POV_MESSAGES.NOT_PARTICIPANT);
    session.targetMember = memberId;
    await saveSession(kv, session);
    return updateMessage(stagePayload({ event, session }));
  }

  if (action === "all") {
    session.targetMember = ALL_TARGETS;
    await saveSession(kv, session);
    return updateMessage(stagePayload({ event, session }));
  }

  if (action === "back") {
    const next = shiftBack(session.sourceSec, 10);
    if (next == null) return ephemeral(POV_MESSAGES.BACK_TOO_EARLY);
    session.sourceSec = next;
    await saveSession(kv, session);
    return updateMessage(stagePayload({ event, session }));
  }

  if (action === "change") {
    session.targetMember = null;
    await saveSession(kv, session);
    return updateMessage(targetPickerPayload(event, session));
  }

  if (action === "share") {
    return shareResult({ env, kv, interaction, session, event, fetchImpl });
  }

  return ephemeral(POV_MESSAGES.NOT_FOUND);
}

async function shareResult({ env, kv, interaction, session, event, fetchImpl = fetch }) {
  if (session.targetMember == null) return ephemeral(POV_MESSAGES.NOT_FOUND);
  if (session.shared) return ephemeral(POV_MESSAGES.ALREADY_SHARED);

  const payload = buildSharePayload({ event, session });
  if (!payload) return ephemeral(POV_MESSAGES.NOTHING_TO_SHARE);

  const channelId = String((interaction && interaction.channel_id) || session.channelId || "");
  const token = String((env && env.DISCORD_BOT_TOKEN) || "").trim();
  if (!channelId) return ephemeral(POV_MESSAGES.SHARE_FAILED);
  if (!token) return ephemeral(POV_MESSAGES.SHARE_FAILED);

  // 연타로 두 번 올라가지 않게 올리기 전에 공유 표시를 남깁니다.
  session.shared = true;
  await saveSession(kv, session);

  let ok = false;
  let status = 0;
  try {
    const response = await fetchImpl(`${DISCORD_API}/channels/${channelId}/messages`, {
      method: "POST",
      headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ ...payload, allowed_mentions: { parse: [] } }),
    });
    ok = Boolean(response && response.ok);
    status = response ? response.status : 0;
  } catch {
    ok = false;
  }

  if (!ok) {
    session.shared = false;
    await saveSession(kv, session);
    if (status === 403 || status === 404) return ephemeral(POV_MESSAGES.SHARE_FORBIDDEN);
    return ephemeral(POV_MESSAGES.SHARE_FAILED);
  }
  return ephemeral(POV_MESSAGES.SHARED);
}

// ---- 입력 창 ----

export async function handlePovModal({ env, interaction, now = Date.now(), loadEvents = loadPovEvents } = {}) {
  if (!povEnabled(env)) return ephemeral(POV_MESSAGES.OFF);
  const customId = String((interaction && interaction.data && interaction.data.custom_id) || "");
  if (!customId.startsWith("pov:time_modal:")) return ephemeral(POV_MESSAGES.NOT_FOUND);
  const sessionId = customId.split(":")[2];

  const kv = env && env.STELNOTE_KV;
  if (!kv) return ephemeral(POV_MESSAGES.NO_KV);
  const session = await readSession(kv, sessionId, now);
  if (!session) return ephemeral(POV_MESSAGES.EXPIRED);
  const userId = interactionUserId(interaction);
  if (!userId || userId !== session.userId) return ephemeral(POV_MESSAGES.NOT_YOURS);

  const raw = readModalValue(interaction, "시간");
  const sourceSec = parseTime(raw);
  if (sourceSec == null) return ephemeral(timeErrorMessage(raw));

  let events;
  try {
    events = loadEvents({ env });
  } catch {
    return ephemeral(POV_MESSAGES.LOOKUP_ERROR);
  }
  const event = (Array.isArray(events) ? events : []).find((candidate) => candidate && candidate.eventId === session.eventId);
  if (!event) return ephemeral(POV_MESSAGES.NOT_FOUND);

  session.sourceSec = sourceSec;
  inferPart(event, session);
  await saveSession(kv, session);
  return updateMessage(stagePayload({ event, session }));
}
