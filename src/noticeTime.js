// 카페 공지 제목·본문·오늘 일정에서 방송 예정 시각과 휴방 여부를 읽어,
// 알림 제목 옆에 붙일 짧은 표시("⏰ 18:20 방송", "😴 오늘 휴방", "⏰ 19:00 방송 · 😴 18~20일 휴방")를 만듭니다.

import { truncate } from "./format.js";

const AM = new Set(["오전", "새벽", "아침"]);
const PM = new Set(["오후", "낮", "저녁", "밤"]);
const MERIDIEM = "(오전|오후|새벽|아침|낮|저녁|밤)";

const KOREAN_TIME = new RegExp(
  `${MERIDIEM}?\\s*(?<![\\d:])(\\d{1,2})\\s*시(?!간)(?:\\s*(\\d{1,2})\\s*분|\\s*(반))?`,
  "g"
);
const COLON_TIME = new RegExp(`${MERIDIEM}?\\s*(?<![\\d:])(\\d{1,2}):(\\d{2})(?!\\d)`, "g");
const DAY_OFF = /휴방|휴뱅|류방|결방|쉬어\s*(?:가|갑|갈|려|요)|쉬는\s*날|쉽니다|쉴게요|쉬어요/;

function toClock(meridiem, rawHour, hour, minute) {
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (minute < 0 || minute > 59) return null;
  let h = hour;
  if (meridiem) {
    if (h < 1 || h > 12) return null;
    if (AM.has(meridiem)) h = h === 12 ? 0 : h;
    else if (PM.has(meridiem)) h = h === 12 ? (meridiem === "밤" ? 0 : 12) : h + 12;
  } else if (!/^0\d$/.test(rawHour) && h >= 1 && h <= 12) {
    if (h < 12) h += 12;
  }
  if (h < 0 || h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

function collectTimes(text, pattern) {
  const found = [];
  const value = String(text || "");
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(value))) {
    if (!match[0].length) {
      pattern.lastIndex += 1;
      continue;
    }
    const meridiem = match[1] || "";
    const rawHour = match[2];
    let minute = 0;
    if (pattern === KOREAN_TIME) {
      if (match[3] !== undefined) minute = Number(match[3]);
      else if (match[4]) minute = 30;
    } else {
      minute = Number(match[3]);
    }
    const clock = toClock(meridiem, rawHour, Number(rawHour), minute);
    if (clock) found.push({ index: match.index, clock });
  }
  return found;
}

/** 글에서 가장 먼저 나오는 방송 시각을 "HH:MM" 으로 돌려줍니다. 없으면 null. */
export function extractBroadcastTime(text) {
  const found = [...collectTimes(text, KOREAN_TIME), ...collectTimes(text, COLON_TIME)].sort(
    (a, b) => a.index - b.index
  );
  return found.length ? found[0].clock : null;
}

export function isDayOffText(text) {
  return DAY_OFF.test(String(text || ""));
}

function tagsOf(notice) {
  return Array.isArray(notice && notice.tags) ? notice.tags : [];
}

/** 공지에 휴방·결방 표시가 있는지. API 가 준 오늘 기준 dayOff 를 먼저 믿고, 없을 때만 제목·태그로 보완합니다. */
export function isDayOffNotice(notice) {
  if (!notice) return false;
  if (notice.dayOff === true) return true;
  // API 가 날짜를 보고 오늘 휴방이 아니라고 판단했으면(예: 18~20일 휴방) 본문의 휴방 낱말로 덮어쓰지 않습니다.
  if (notice.dayOff === false) return false;
  const tags = tagsOf(notice);
  if (tags.includes("휴방") || tags.includes("결방")) return true;
  return [notice.title, notice.preview, notice.scheduleHint].some((text) => isDayOffText(text));
}

function isCancelOnly(notice) {
  const tags = tagsOf(notice);
  return (
    tags.includes("결방") &&
    !tags.includes("휴방") &&
    !/휴방|휴뱅|류방/.test(`${notice.title || ""} ${notice.preview || ""} ${notice.scheduleHint || ""}`)
  );
}

/** 공지에 붙은 휴방 날짜 문구. API 의 dayOffLabel 이 없으면 오늘 기준 낱말로 채웁니다. */
export function noticeDayOffLabel(notice) {
  if (!notice) return null;
  const label = typeof notice.dayOffLabel === "string" ? notice.dayOffLabel.trim() : "";
  if (label) return label;
  if (!isDayOffNotice(notice)) return null;
  return isCancelOnly(notice) ? "오늘 결방" : "오늘 휴방";
}

/** 공지에서 읽은 방송 시각("HH:MM") — API 의 broadcastTime 이 없으면 제목·미리보기·일정에서 찾습니다. */
export function noticeBroadcastTime(notice) {
  if (!notice) return null;
  if (notice.broadcastTime) return String(notice.broadcastTime);
  return (
    extractBroadcastTime(notice.title) ||
    extractBroadcastTime(notice.preview) ||
    extractBroadcastTime(notice.scheduleHint) ||
    null
  );
}

/** 알림 제목 옆에 붙일 표시. "⏰ 18:20 방송", "😴 오늘 휴방", "⏰ 19:00 방송 · 😴 18~20일 휴방". 알 수 없으면 null. */
export function noticeTimeLabel(notice) {
  if (!notice) return null;
  const cancelOnly = isCancelOnly(notice);
  const dayOff = isDayOffNotice(notice);
  const dayLabel = noticeDayOffLabel(notice);
  if (dayOff) {
    if (cancelOnly) {
      return typeof notice.dayOffLabel === "string" && notice.dayOffLabel.trim() ? `🚫 ${dayLabel}` : "🚫 결방";
    }
    return `😴 ${dayLabel || "오늘 휴방"}`;
  }
  const time = noticeBroadcastTime(notice);
  if (time) {
    if (dayLabel) return `⏰ ${time} 방송 · 😴 ${dayLabel}`;
    return `⏰ ${time} 방송`;
  }
  if (dayLabel) return cancelOnly ? `🚫 ${dayLabel}` : `😴 ${dayLabel}`;
  return null;
}

/**
 * 공지 제목이 길어도 방송 시간·멤버 이름이 잘리지 않게 제목 맨 앞에 붙입니다.
 * 예: "아오쿠모 린 · ⏰ 18:20 방송 · 오노ㅜ은" (전체 256자 이내)
 * memberLabel 이 비면 예전처럼 시각 표시만 앞에 둡니다.
 */
export function noticeTitleWithTime(noticeTitle, notice, memberLabel = "") {
  const base = String(noticeTitle || "(제목 없음)");
  const name = typeof memberLabel === "string" ? memberLabel.trim() : "";
  const label = noticeTimeLabel(notice);
  const parts = [name, label].filter(Boolean);
  if (!parts.length) return truncate(base, 240);
  const head = parts.join(" · ");
  // 이름이 비정상적으로 길어 앞머리만으로 256자를 채우는 경우에도 한도를 넘지 않게 합니다.
  if (head.length >= 255) return truncate(head, 256);
  const prefix = `${head} · `;
  return `${prefix}${truncate(base, 256 - prefix.length)}`;
}
