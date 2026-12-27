// 디스코드 임베드 모양. 색은 멤버 상징색을 씁니다.

import {
  BROADCAST_COLOR,
  BROADCAST_FOOTER,
  DISCLAIMER,
  NOTICE_MEMBERS,
  OFFICIAL_BOARD_NAME,
  SOURCE_URL,
  findMember,
  isOfficialNotice,
  memberColor,
  memberLabelWithEmoji,
} from "./config.js";
import { clampLines, durationText, elapsedText, numberText, timeAgo, timeFull, timeShort, toUnixSeconds, truncate } from "./format.js";
import { noticeTimeLabel } from "./noticeTime.js";
import { includesCafeNotices, includesOfficialNotices, normalizeSilent, normalizeTypes } from "./store.js";

// /공지 설정 의 '종류' 선택지와 안내 문구
export const ALERT_TYPE_CHOICES = [
  { name: "전체 (방송 시작 + 카페 공지)", value: "all" },
  { name: "카페 공지만", value: "cafe" },
  { name: "방송 시작만", value: "live" },
  { name: "공식 공지 (스텔라이브)", value: "official" },
  { name: "카페 공지 + 공식 공지 (스텔라이브)", value: "cafe_official" },
  { name: "전체 + 공식 공지 (스텔라이브)", value: "all_official" },
];
export const ALERT_TYPE_LABEL = {
  all: "전체 (방송 시작 + 카페 공지)",
  cafe: "카페 공지만",
  live: "방송 시작만",
  official: "공식 공지 (스텔라이브)",
  cafe_official: "카페 공지 + 공식 공지",
  all_official: "전체 + 공식 공지",
};

// /공지 설정 의 '무음' 선택지와 표기
export const SILENT_CHOICES = [
  { name: "끄기 (기본, 알림 울림)", value: "off" },
  { name: "카페 공지만 무음", value: "cafe" },
  { name: "전체 무음 (카페+생방)", value: "all" },
];
export const SILENT_LABEL = {
  off: "끄기 (알림 울림)",
  cafe: "🔇 카페 공지만 무음",
  all: "🔇 전체 무음 (카페+생방)",
};

/** 목록·보기용 짧은 무음 배지. 끄면 빈 문자열. */
export function silentBadge(value) {
  const silent = normalizeSilent(value);
  if (silent === "cafe") return "🔇 카페 무음";
  if (silent === "all") return "🔇 전체 무음";
  return "";
}

export const COLOR = {
  ok: 0x57f287,
  warn: 0xfee75c,
  error: 0xed4245,
  neutral: 0x8b95a1,
  live: 0xff4d4f,
  notice: 0x5865f2,
};

export const FOOTER = { text: "스텔노트 · 비공식 팬 도구" };

function baseEmbed(color) {
  return { color, footer: FOOTER };
}

export function errorEmbed(text, { title = "처리하지 못했어요" } = {}) {
  return {
    title,
    description: truncate(text, 900),
    color: COLOR.error,
    footer: FOOTER,
  };
}

function tagsText(tags) {
  const list = Array.isArray(tags) ? tags : [];
  return list.length ? list.map((tag) => `\`${tag}\``).join(" ") : "";
}

/** 카페 글 작성 시각 — 디스코드가 그려 주는 상대 시각만 씁니다(메시지 옆에 이미 시각이 보입니다). */
function noticeWhen(notice) {
  const seconds = toUnixSeconds(notice && notice.timestamp);
  if (seconds === null) return null;
  return { rel: `<t:${seconds}:R>` };
}

/** 오늘 일정 힌트에 붙이는 출처 표기 — StelLight 는 MIT 라이선스 오픈소스 팬 프로젝트입니다. */
export const STELLIGHT_CREDIT = "StelLight · MIT";

/** 카페 공지 본문 미리보기 최대 글자 수 — API 가 내려 주는 3,500자까지 그대로 보여 줍니다. */
export const NOTICE_PREVIEW_MAX = 3500;
/** 디스코드 임베드 description 한도. */
export const EMBED_DESCRIPTION_MAX = 4096;

/** 여러 줄 본문을 줄바꿈 그대로 다듬고 max 글자 안으로 자릅니다. */
function clampMultiline(text, max) {
  const value = String(text || "")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

/** 한 줄이면 한 줄, 여러 줄이면 빈 줄까지 모든 줄에 인용 표시를 붙여 블록 인용이 끊기지 않게 합니다. */
function quoteLines(text) {
  return text
    .split("\n")
    .map((line) => (line ? `> ${line}` : "> \u200b"))
    .join("\n");
}

/** 본문을 max 글자 안으로 자르고 인용을 붙이되, 인용 표시까지 합친 길이가 budget 을 넘지 않게 합니다. */
function quoteWithin(text, max, budget) {
  let limit = Math.max(1, max);
  for (;;) {
    const quoted = quoteLines(clampMultiline(text, limit));
    if (quoted.length <= budget) return quoted;
    if (limit <= 1) return truncate(quoted, Math.max(1, budget));
    limit = Math.max(1, limit - (quoted.length - budget));
  }
}

/** 본문 미리보기 줄. 없으면 카페 안내를, StelLight 오늘 일정이 있으면 일정 줄을 함께 붙입니다. */
function previewLines(notice, max = NOTICE_PREVIEW_MAX, budget = EMBED_DESCRIPTION_MAX) {
  const raw = String((notice && notice.preview) || "");
  if (raw.trim()) {
    const quoted = quoteWithin(raw, max, Math.max(1, budget));
    if (quoted) return [quoted];
  }
  const lines = [];
  if (notice && notice.previewLocked) lines.push("> 🔒 회원 전용 글이라 본문 미리보기를 불러올 수 없어요.");
  else lines.push("> 본문 미리보기는 카페에서 확인해 주세요.");
  // 공식 공지사항은 행사 공지가 많으니 멤버 방송 일정(StelLight) 힌트를 붙이지 않습니다.
  const hint = isOfficialNotice(notice) ? "" : truncate(notice && notice.scheduleHint, 160);
  if (hint) lines.push(`> 📅 오늘 일정 · ${hint} (${STELLIGHT_CREDIT})`);
  return lines;
}

/** /상태 — 전체 현황. 생방·방종·휴방·일정공지·대기로 나눠 보여 줍니다. */
export function statusEmbed(payload, { now = Date.now() } = {}) {
  const rows = Array.isArray(payload.members) ? payload.members : [];
  const live = rows.filter((row) => row.status === "LIVE");
  const ended = rows.filter((row) => row.status === "ENDED_TODAY");
  const dayOff = rows.filter((row) => row.status === "DAY_OFF");
  const schedule = rows.filter((row) => row.status === "OFF_AIR_NOTICE");
  const standby = rows.filter((row) => row.status === "STANDBY");

  const blocks = [];
  if (live.length) {
    const lines = live.map((row) => {
      const info = row.live || {};
      const bits = [`**[${truncate(info.title || "방송 중", 60)}](${row.chzzkUrl})**`];
      if (info.category) bits.push(truncate(info.category, 20));
      bits.push(`시청자 ${numberText(info.viewers)}명`);
      const elapsed = elapsedText(info.openedAt, now);
      if (elapsed) bits.push(elapsed);
      return `• **${row.memberName}** — ${bits.join(" · ")}`;
    });
    blocks.push(`🔴 **생방송 중 · ${live.length}명**\n${lines.join("\n")}`);
  }

  if (ended.length) {
    const lines = ended.map((row) => {
      const info = row.ended || {};
      const link = info.url
        ? `[${truncate(info.title || "다시보기", 60)}](${info.url})`
        : truncate(info.title || "다시보기", 60);
      const bits = [];
      const start = timeShort(info.openedAt);
      const end = timeShort(info.endedAt);
      if (start && end) bits.push(`${start}~${end}`);
      else if (end) bits.push(`${end} 종료`);
      const length = durationText(info.durationSec);
      if (length) bits.push(length);
      return `• **${row.memberName}** — ${link}${bits.length ? ` · ${bits.join(" · ")}` : ""}`;
    });
    blocks.push(`✅ **오늘 방종 · ${ended.length}명**\n${lines.join("\n")}`);
  }

  if (dayOff.length) {
    const lines = dayOff.map((row) => {
      const notice = row.notice || {};
      const link = notice.url ? `[${truncate(notice.title || "공지", 70)}](${notice.url})` : truncate(notice.title || "공지", 70);
      const when = notice.timestamp ? ` · ${timeAgo(notice.timestamp, now)}` : "";
      return `• **${row.memberName}** — ${link}${when}`;
    });
    blocks.push(`💤 **휴방 · ${dayOff.length}명**\n${lines.join("\n")}`);
  }

  if (schedule.length) {
    const lines = schedule.map((row) => {
      const notice = row.notice || {};
      const link = notice.url ? `[${truncate(notice.title || "공지", 70)}](${notice.url})` : truncate(notice.title || "공지", 70);
      const when = notice.timestamp ? ` · ${timeAgo(notice.timestamp, now)}` : "";
      return `• **${row.memberName}** — ${link}${when}`;
    });
    blocks.push(`📣 **일정 공지 · ${schedule.length}명**\n${lines.join("\n")}`);
  }

  if (standby.length) {
    const names = standby.map((row) => row.memberName).join(" · ");
    blocks.push(`⚪ **아직 소식 없음 · ${standby.length}명**\n${truncate(names, 900)}`);
  }

  if (!blocks.length) blocks.push("지금은 확인할 수 있는 상태가 없어요.");

  const summary = payload.summary || {};
  const footerBits = [
    `생방 ${summary.live || 0}`,
    `방종 ${summary.endedToday || 0}`,
    `휴방 ${summary.dayOff || 0}`,
  ];
  if (summary.offAirNotice) footerBits.push(`일정 ${summary.offAirNotice}`);
  footerBits.push(`대기 ${summary.standby || 0}`);

  return {
    title: "📡 오늘의 방송 상태",
    description: clampLines(blocks, 4000, "\n\n"),
    color: live.length ? COLOR.live : COLOR.notice,
    footer: { text: footerBits.join(" · ") },
    timestamp: payload.checkedAt || new Date(now).toISOString(),
  };
}

/** /상태 멤버 — 한 명만. */
export function memberStatusEmbed(row, { now = Date.now() } = {}) {
  const color = memberColor(row.memberId);
  const info = row.live || {};
  const notice = row.notice || {};
  const embed = {
    author: { name: row.memberName },
    color,
    footer: FOOTER,
  };
  if (row.status === "LIVE") {
    embed.title = truncate(info.title || "방송 중", 240);
    embed.url = row.chzzkUrl;
    embed.description = `🔴 **생방송 중** · ${elapsedText(info.openedAt, now)}`;
    embed.fields = [
      { name: "카테고리", value: info.category || "-", inline: true },
      { name: "시청자", value: `${numberText(info.viewers)}명`, inline: true },
      { name: "시작", value: info.openedAt ? timeFull(info.openedAt) : "-", inline: true },
    ];
    if (info.thumbnail) embed.thumbnail = { url: info.thumbnail };
    if (notice.url) {
      embed.fields.push({ name: "오늘 카페 공지", value: `[${truncate(notice.title || "공지", 90)}](${notice.url})`, inline: false });
    }
  } else if (row.status === "ENDED_TODAY") {
    const info = row.ended || {};
    embed.title = truncate(info.title || "오늘 방송을 마쳤어요", 240);
    if (info.url) embed.url = info.url;
    const length = durationText(info.durationSec);
    embed.description = `✅ **오늘 방종**${length ? ` · ${length} 방송` : ""}`;
    embed.fields = [
      { name: "시작", value: info.openedAt ? timeFull(info.openedAt) : "-", inline: true },
      { name: "종료", value: info.endedAt ? timeFull(info.endedAt) : "-", inline: true },
      { name: "카테고리", value: info.category || "-", inline: true },
    ];
    if (info.thumbnail) embed.thumbnail = { url: info.thumbnail };
    embed.fields.push({ name: "치지직", value: `[채널 열기](${row.chzzkUrl})`, inline: true });
  } else if (row.status === "DAY_OFF") {
    embed.title = "💤 오늘은 휴방이에요";
    embed.description = notice.url
      ? `[${truncate(notice.title || "공지", 200)}](${notice.url})`
      : truncate(notice.title || "공지", 400);
    embed.fields = [
      { name: "태그", value: tagsText(notice.tags) || "-", inline: true },
      { name: "올라온 시각", value: notice.timestamp ? timeAgo(notice.timestamp, now) : "-", inline: true },
      { name: "치지직", value: `[채널 열기](${row.chzzkUrl})`, inline: true },
    ];
  } else if (row.status === "OFF_AIR_NOTICE") {
    embed.title = "📣 오늘 일정 공지가 있어요";
    embed.description = notice.url
      ? `[${truncate(notice.title || "공지", 200)}](${notice.url})`
      : truncate(notice.title || "공지", 400);
    embed.fields = [
      { name: "태그", value: tagsText(notice.tags) || "-", inline: true },
      { name: "올라온 시각", value: notice.timestamp ? timeAgo(notice.timestamp, now) : "-", inline: true },
      { name: "치지직", value: `[채널 열기](${row.chzzkUrl})`, inline: true },
    ];
  } else {
    embed.title = "⚪ 아직 방송 소식이 없어요";
    embed.description = "오늘 올라온 일정 공지가 없고, 지금은 치지직에 켜져 있지 않아요.";
    embed.fields = [{ name: "치지직", value: `[채널 열기](${row.chzzkUrl})`, inline: true }];
  }
  return embed;
}

/** /공지 보기 — 최신 목록. 작성 시각과 본문 한 줄을 같이 보여 줍니다. */
export function noticesEmbed(payload, { now = Date.now(), label = "", silent = "off" } = {}) {
  const notices = Array.isArray(payload.notices) ? payload.notices : [];
  const badge = silentBadge(silent);
  if (!notices.length) {
    return {
      title: "📭 새로 올라온 공지가 없어요",
      description: label ? `${label} 조건에 맞는 글이 없습니다.` : "조건에 맞는 최근 글이 없습니다.",
      color: COLOR.neutral,
      footer: badge ? { text: `${badge} · 스텔노트 팬 도구` } : FOOTER,
    };
  }
  const lines = notices.map((notice) => {
    const tags = tagsText(notice.tags);
    const head = tags ? `${tags} ` : "";
    const titleText = truncate(notice.title || "(제목 없음)", 90);
    const title = `**[${titleText}](${notice.url})**`;
    const when = noticeWhen(notice);
    const meta = [notice.memberName, when ? when.rel : ""].filter(Boolean).join(" · ");
    const preview = truncate(notice.preview, 80);
    // 제목과 본문이 같은 짧은 글은 미리보기를 한 번만 보여 줍니다.
    const body = preview && preview !== titleText ? `\n> ${preview}` : "";
    // 본문을 못 읽는 글이면 그 자리에 StelLight 오늘 일정을 한 줄로 보여 줍니다.
    const hint = !notice.preview && !isOfficialNotice(notice) ? truncate(notice.scheduleHint, 100) : "";
    const schedule = hint ? `\n> 📅 ${hint} (${STELLIGHT_CREDIT})` : "";
    return `${head}${title}\n> ${meta}${body}${schedule}`;
  });
  return {
    title: label ? `📋 카페 공지 · ${label}` : "📋 카페 공지",
    description: clampLines(lines, 4000),
    color: COLOR.notice,
    footer: { text: [`최근 ${notices.length}건`, badge, "스텔노트 팬 도구"].filter(Boolean).join(" · ") },
    timestamp: payload.updatedAt || new Date(now).toISOString(),
  };
}

/** 멤버 오시마크·이름 표기("☁️ 아오쿠모 린"). 푸시 배너에는 author 가 안 보여서 한 줄 요약에 넣습니다.
 *  이름을 알 수 없는 예외 글에는 억지로 "알 수 없는 멤버" 나 id 를 붙이지 않습니다. */
function noticeMemberLabel(notice) {
  const given = typeof notice.memberName === "string" ? notice.memberName.trim() : "";
  if (given) return memberLabelWithEmoji(notice.memberId, given);
  const member = findMember(notice.memberId);
  return member ? memberLabelWithEmoji(member.id, member.name) : "";
}

/** 메시지 본문(content)에 넣는 휴대폰 알림 배너 한 줄 요약.
 *  "👻 하나요 히요리 · ⏰ 20:00 방송", "👻 하나요 히요리 · 😴 오늘 휴방",
 *  시간·휴방 정보가 없으면 "☁️ 아오쿠모 린 · 새 공지" 처럼 멤버 뒤에 '새 공지'를 붙입니다.
 *  스텔라이브 공식 공지사항은 시각·휴방 배지 없이 "📢 스텔라이브 공식 공지" 로만 보여 줍니다. */
export function noticeAlertContent(notice) {
  if (isOfficialNotice(notice)) return `📢 ${OFFICIAL_BOARD_NAME}`;
  const memberLabel = noticeMemberLabel(notice);
  const timeLabel = noticeTimeLabel(notice);
  if (!memberLabel) return timeLabel || "새 공지";
  return `${memberLabel} · ${timeLabel || "새 공지"}`;
}

/** 새 카페 글이 올라왔을 때 웹훅으로 보내는 임베드. 카드 제목은 카페 글 제목만 둡니다.
 *  멤버 이름과 방송 시각은 메시지 content 한 줄 요약에만 넣어, 휴대폰 알림 배너에는 그 한 줄만 뜨고
 *  채팅방 안에서는 제목과 위아래가 겹치지 않게 합니다(author·상대 시각 줄·게시판 필드 없음). */
export function noticeAlertEmbed(notice) {
  const official = isOfficialNotice(notice);
  const embed = {
    title: truncate(notice.title || "(제목 없음)", 200),
    url: notice.url,
    color: official ? COLOR.notice : memberColor(notice.memberId),
    footer: { text: "스텔노트 · 비공식" },
  };
  const tags = tagsText(notice.tags);
  // 본문·태그를 합친 description 이 디스코드 한도(4,096자)를 넘지 않도록 태그 줄 길이를 먼저 빼 둡니다.
  const tagLine = tags ? truncate(tags, 200) : "";
  const budget = EMBED_DESCRIPTION_MAX - (tagLine ? tagLine.length + 1 : 0);
  const lines = [...previewLines(notice, NOTICE_PREVIEW_MAX, budget)];
  if (tagLine) lines.push(tagLine);
  embed.description = lines.join("\n").slice(0, EMBED_DESCRIPTION_MAX);
  return embed;
}

/** 새 생방송이 켜졌을 때 보내는 임베드. */
export function liveAlertEmbed(row, { now = Date.now() } = {}) {
  const info = row.live || {};
  const embed = {
    author: {
      name: memberLabelWithEmoji(row.memberId, row.memberName) || row.memberName,
    },
    title: "🔴 방송이 시작됐어요",
    url: row.chzzkUrl,
    color: memberColor(row.memberId, COLOR.live),
    footer: { text: "치지직 생방송 · 비공식 봇" },
  };
  const lines = [`**[${truncate(info.title || "방송 중", 200)}](${row.chzzkUrl})**`];
  const bits = [];
  if (info.category) bits.push(truncate(info.category, 30));
  bits.push(`시청자 ${numberText(info.viewers)}명`);
  if (info.openedAt) bits.push(`${timeAgo(info.openedAt, now)} 시작`);
  lines.push(bits.join(" · "));
  embed.description = lines.join("\n");
  if (info.thumbnail) embed.thumbnail = { url: info.thumbnail };
  if (info.openedAt) embed.timestamp = info.openedAt;
  return embed;
}

/** /공지 설정 결과. */
export function setupEmbed(subscription) {
  const member = subscription.memberId ? findMember(subscription.memberId) : null;
  const types = normalizeTypes(subscription.types);
  const channel = `<#${subscription.channelId}>`;
  const intro = {
    all: `이제 ${channel} 채널로 새 카페 글과 치지직 방송 시작을 알려 드려요.`,
    cafe: `이제 ${channel} 채널로 새 카페 글이 올라올 때마다 알려 드려요.`,
    live: `이제 ${channel} 채널로 치지직 방송이 시작될 때마다 알려 드려요.`,
    official: `이제 ${channel} 채널로 스텔라이브 공식 공지사항이 올라올 때마다 알려 드려요.`,
    cafe_official: `이제 ${channel} 채널로 새 카페 글과 스텔라이브 공식 공지사항을 알려 드려요.`,
    all_official: `이제 ${channel} 채널로 새 카페 글·스텔라이브 공식 공지사항·치지직 방송 시작을 알려 드려요.`,
  }[types];
  const cafeOn = includesCafeNotices(types);
  const officialOn = includesOfficialNotices(types);
  const memberWho = member ? `**${member.name}**` : `**전체 ${NOTICE_MEMBERS.length}명**`;
  const target =
    cafeOn && officialOn
      ? `${memberWho} + **${OFFICIAL_BOARD_NAME}**`
      : officialOn
        ? `**${OFFICIAL_BOARD_NAME}**`
        : memberWho;
  const lines = [
    intro,
    "",
    `• 대상: ${target}`,
    `• 알림 종류: **${ALERT_TYPE_LABEL[types]}**`,
    `• 멘션: ${mentionLabel(subscription)}`,
    `• 무음: ${SILENT_LABEL[normalizeSilent(subscription.silent)]}`,
  ];
  if (types !== "live") {
    lines.push(`• 범위: ${subscription.importantOnly ? "**중요 표시가 붙은 글만**" : "**모든 새 글**"} (1분마다 확인)`);
  } else {
    lines.push("• 확인 주기: 1분마다");
  }
  lines.push("", "바꾸려면 `/공지 설정` 을 다시 쓰면 되고, 끄고 싶을 때는 `/공지 해제` 를 쓰면 돼요.");
  return {
    title: "✅ 공지 알림을 걸었어요",
    description: lines.join("\n"),
    color: COLOR.ok,
    footer: FOOTER,
  };
}

/** 멘션 설정을 짧게 — 목록·설정 결과에서 씁니다. */
export function mentionLabel({ mentionType = "none", mentionRoleId = "", mentionOwnerId = "" } = {}) {
  if (mentionType === "everyone") return "**@everyone**";
  if (mentionType === "here") return "**@here**";
  if (mentionType === "owner") return mentionOwnerId ? `**서버장** (<@${mentionOwnerId}>)` : "**서버장**";
  if (mentionType === "role" && mentionRoleId) return `<@&${mentionRoleId}> 역할`;
  return "없음 (임베드만)";
}

/** /공지 해제 결과. */
export function removedEmbed(channelId) {
  return {
    title: "🧹 공지 알림을 껐어요",
    description: `<#${channelId}> 채널의 알림을 지웠습니다.`,
    color: COLOR.neutral,
    footer: FOOTER,
  };
}

/** /봇 공지받기 결과 — 봇 업데이트·운영 공지를 받을 전용 채널과 ping 대상. */
export function broadcastChannelSetEmbed({ channelId, reused = false, previousChannelId = "", mentionType = "none", mentionRoleId = "", mentionOwnerId = "" } = {}) {
  const lines = [];
  if (reused) lines.push(`<#${channelId}> 채널에 이미 있는 **스텔노트 알림** 웹훅을 공지 채널로 연결했어요.`);
  else lines.push(`<#${channelId}> 채널에 **스텔노트 알림** 웹훅을 만들었어요.`);
  if (previousChannelId && previousChannelId !== channelId) {
    lines.push(`이전 공지 채널(<#${previousChannelId}>) 대신 이 채널로 보내요.`);
  }
  lines.push("", "앞으로 봇 업데이트·운영 공지는 이 서버의 이 채널로 보내요.");
  lines.push(mentionLine({ mentionType, mentionRoleId, mentionOwnerId }));
  lines.push("카페 공지·생방송 알림은 `/공지 설정` 으로 따로 받을 수 있어요.");
  lines.push("바꾸거나 끄려면 다시 `/봇 공지받기` 에서 **받기 · 받지 않기** 를 고르면 돼요.");
  return {
    title: "✅ 봇 공지를 받을 채널을 정했어요",
    description: lines.join("\n"),
    color: COLOR.ok,
    footer: FOOTER,
  };
}

/** 멘션 설정을 한 줄 한국어로. */
export function mentionLine({ mentionType, mentionRoleId = "", mentionOwnerId = "" } = {}) {
  if (mentionType === undefined || mentionType === null) {
    return "ping 대상은 **서버장** 이에요 — `멘션` 으로 @everyone·@here·역할을 고를 수 있어요.";
  }
  if (mentionType === "everyone") return "공지를 보낼 때 **@everyone** 을 함께 ping 해요.";
  if (mentionType === "here") return "공지를 보낼 때 **@here** 을 함께 ping 해요.";
  if (mentionType === "owner") {
    return mentionOwnerId
      ? `공지를 보낼 때 **서버장**(<@${mentionOwnerId}>)을 함께 ping 해요.`
      : "공지를 보낼 때 **서버장**을 함께 ping 해요(발송할 때 서버장을 다시 확인해요).";
  }
  if (mentionType === "role" && mentionRoleId) return `공지를 보낼 때 <@&${mentionRoleId}> 역할을 함께 ping 해요.`;
  return "ping 없이 임베드만 보내요 — `멘션` 으로 @everyone·@here·서버장·역할을 고를 수 있어요.";
}

/** /봇 공지받기 수신:받지 않기 결과. */
export function broadcastChannelDisabledEmbed({ channelId = "", hadChannel = false } = {}) {
  const lines = [];
  if (channelId && hadChannel) lines.push(`<#${channelId}> 채널로 가던 봇 업데이트·운영 공지를 멈췄어요.`);
  else lines.push("이 서버는 이제 봇 업데이트·운영 공지를 받지 않아요.");
  lines.push("카페 공지·생방송 알림 채널이 걸려 있어도 봇 공지는 이 서버로 보내지 않아요.");
  lines.push("다시 받으려면 `/봇 공지받기 수신:받기` 를 쓰면 돼요.");
  return {
    title: "🔕 봇 공지 수신을 껐어요",
    description: lines.join("\n"),
    color: COLOR.neutral,
    footer: FOOTER,
  };
}

/** /공지 목록 — 이 서버에 걸린 알림. */
export function listEmbed(subs) {
  if (!subs.length) {
    return {
      title: "이 서버엔 알림이 없어요",
      description: "`/공지 설정` 으로 채널을 고르면 새 공지를 받을 수 있어요.",
      color: COLOR.neutral,
      footer: FOOTER,
    };
  }
  const lines = subs.map((sub) => {
    const member = sub.memberId ? findMember(sub.memberId) : null;
    const types = normalizeTypes(sub.types);
    const officialOnly = types === "official";
    const who = officialOnly ? OFFICIAL_BOARD_NAME : member ? member.name : "전체 멤버";
    const kind = types === "all" || officialOnly ? "" : ` · ${ALERT_TYPE_LABEL[types]}`;
    const only = sub.importantOnly ? " · 중요만" : "";
    const ping = sub.mentionType && sub.mentionType !== "none" ? ` · ping ${mentionLabel(sub)}` : "";
    const badge = silentBadge(sub.silent);
    const mute = badge ? ` · ${badge}` : "";
    return `• <#${sub.channelId}> — ${who}${kind}${only}${ping}${mute}`;
  });
  return {
    title: `🔔 이 서버의 공지 알림 ${subs.length}개`,
    description: clampLines(lines, 4000),
    color: COLOR.notice,
    footer: FOOTER,
  };
}

/** /모든서버공지 — 모든 구독 채널로 나가는 공지 임베드. 본문 줄바꿈은 그대로 둡니다. */
export function broadcastEmbed({ title, content, color = BROADCAST_COLOR, authorName = "", now = Date.now() } = {}) {
  const embed = {
    title: truncate(title, 240) || "📢 스텔노트 알림 봇 안내",
    description: String(content == null ? "" : content).slice(0, 4000),
    color,
    footer: BROADCAST_FOOTER,
    timestamp: new Date(now).toISOString(),
  };
  const author = truncate(authorName, 240);
  if (author) embed.author = { name: author };
  return embed;
}

export function helpEmbed() {
  return {
    title: "스텔노트 알림",
    description: [
      "스텔노트(StelNote) 팬 커뮤니티 도구의 카페 공지·치지직 생방송을 디스코드로 전하는 비공식 봇이에요.",
      "",
      "**/공지 설정** — 채널·멤버·종류(전체/카페 공지만/방송 시작만/공식 공지)·멘션·무음을 골라 자동 알림",
      "**/공지 테스트** — 설정한 채널로 예시 알림을 보내 보기",
      "**/공지 보기** — 지금 올라온 최신 공지 확인 (공식 공지사항도 볼 수 있어요)",
      "**/공지 해제 · /공지 목록** — 알림 끄기·정리",
      "**/봇 공지받기** — (서버 관리자) 봇 업데이트·운영 소식 받기",
      "**/상태** — 생방·방종·휴방·일정 공지를 한 번에",
      "**/대시보드** — 봇이 지금 잘 돌고 있는지 한눈에",
      "**/제보 · /제보확인** — 버그·건의·문의를 보내고 처리 상태 확인",
      "**문의** — 디스코드가 없으면 **stelnote@yongji.is-a.dev**",
      "",
      "처음 세팅하신다면 아래 **3단계 세팅 가이드**를 눌러 순서대로 따라 해 보세요.",
    ].join("\n"),
    color: COLOR.notice,
    footer: { text: DISCLAIMER },
  };
}

/** `/도움말` 의 [🔒 개인정보 안내] 버튼 custom_id — 디스코드 안에서만 보여 줍니다. */
export const HELP_PRIVACY_BUTTON_ID = "help:privacy";

/** `/도움말` 의 [🔒 개인정보 안내] 버튼을 누르면 보이는 짧은 개인정보 요약. */
export function helpPrivacyEmbed() {
  return {
    title: "🔒 개인정보 안내",
    description: [
      "스텔노트 알림 봇이 저장하는 정보예요.",
      "",
      "**저장하는 것** — 알림 설정(서버·채널 ID, 선택한 멤버·종류·멘션·무음), 설정 변경 기록, `/제보`로 보낸 내용·답변용 정보(디스코드 이름·ID)",
      "**저장하지 않는 것** — 채팅 내용, 음성, 일반 메시지 기록, 비밀번호·결제 정보",
      "**삭제 방법** — `/공지 해제`·`/봇 공지받기 수신:받지 않기`로 설정 즉시 삭제 · 제보 삭제·문의는 **stelnote@yongji.is-a.dev**",
    ].join("\n"),
    color: COLOR.notice,
    footer: { text: DISCLAIMER },
  };
}

/** `/공지 테스트` 가 설정된 알림 채널로 보내는 예시 카드. */
export function noticeTestEmbed({ now = Date.now() } = {}) {
  return {
    title: "🧪 스텔노트 알림 테스트",
    description: [
      "이 채널에 새 카페 공지와 생방송 시작 소식이 이렇게 도착해요.",
      "",
      "예) 🧭 아라하시 타비 · ⏰ 19:00 방송",
      "> 오늘 19시 방송합니다! 많은 시청 부탁드려요.",
      "예) 📢 스텔라이브 공식 공지 (공식 공지를 고른 경우)",
    ].join("\n"),
    color: COLOR.ok,
    footer: { text: "스텔노트 · 비공식 팬 도구" },
    timestamp: new Date(Number(now)).toISOString(),
  };
}

export function sourceUrl() {
  return SOURCE_URL;
}
