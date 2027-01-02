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

// 오늘 방송을 확정하는 표현 — 날짜 없는 휴방 언급이 있어도 오늘 방송이 잡혀 있으면
// 그 휴방은 다른 날·향후 이야기로 보고 오늘 휴방으로 세지 않습니다.
const TODAY_DAY_OFF_PHRASE = /(?:오늘|오눌)[^\n.!?。]{0,8}(?:휴방|휴뱅|류방|결방|쉬어|쉴\s*게|쉽니다|쉬는\s*날)/;
const TODAY_BROADCAST_WORD = /(?:오늘|오눌)[^\n.!?。]{0,6}(?:방송|라이브)/;
const LATER_TODAY = /(?:좀\s*)?이따(?:가)?[^\n.!?。]{0,4}(?:봐|봬|만나|올게|갈게)/;
const BROADCAST_AFTER_TIME = new RegExp(
  "^\\s*(?:쯤)?\\s*(?:에|부터)?\\s*(?:[^\\n.!?。]{0,12})?(?:옵니다|옵니당|와요|와용|와영|올게요|올게용|올게|오깨요|오께요|오겠습니다|오겠숩니다|봬요|봬용|봐요|봐용|만나요|만나용|켤게요|켤게용|킬게요|킬게용|켜요|켜용|켜겠|방송합니다|방송할게요|방송할게용|시작합니다|시작할게요|갑니다|갑니당|어겠숩니다)"
);
const OTHER_DAY_BEFORE_TIME = /(?:내일|모레|글피|다음\s*주|다다음\s*주|이번\s*주|요일|주말|\d{1,2}\s*월\s*\d{1,2}\s*일|\d{1,2}\s*일)/;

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
    if (clock) found.push({ index: match.index, end: match.index + match[0].length, clock });
  }
  return found;
}

// "7시 예정이 정정되어서 ... 8시", "7시 -> 8시", "7시에서 8시로 변경", "원래 7시였는데 8시" 처럼
// 앞 시각이 정정·변경·취소된 옛 시각이면 건너뛰고 뒤에 나온 실제 방송 시각을 고릅니다.
const TIME_ARROW = /(?:->|=>|→|⇒|➡|▶|↦|＞)/;
const CHANGE_VERB = "(?:변경|정정|수정|바뀌|바꾸|바꿔|바뀐|바꾼|미뤄|미루|당겨|당기|옮겨|옮기|앞당|연기|늦춰|늦추)";
const NEXT_IS_CHANGED_TIME = new RegExp(`^\\s*(?:로|으로)\\s*${CHANGE_VERB}`);
const DESTINATION_CHANGE = new RegExp(`(?:로|으로)\\s*${CHANGE_VERB}[가-힣]*`, "g");
const SUPERSEDE_WORDS =
  /정정|변경|수정|바뀜|바꿈|취소|말고|아니라|아니고|대신|빼고|미뤄|미루|당겨|당기|옮겨|앞당|연기|늦어|밀려|밀렸|였는데|었는데|이었는데|였으나|었으나|이었으나|였지만|었지만|였는디|었는디|예정이었|하려고했|할려고했/;

function supersededByNext(text, current, next) {
  const between = text.slice(current.end, next.index);
  // "7시 -> 8시", "7시 → 8시"
  if (TIME_ARROW.test(between)) return true;
  // "7시에서 8시로 변경", "7시 방송이 8시로 변경" — 뒤 시각이 바뀐 새 시각입니다.
  if (
    between.length <= 24 &&
    !/[.!?。\n]/.test(between) &&
    NEXT_IS_CHANGED_TIME.test(text.slice(next.end, next.end + 24))
  ) {
    return true;
  }
  // "11시 스페이스로 변경되었어요"처럼 시각 뒤에 붙은 "~로 변경"은 그 시각이 새 시각이라는 말이라 빼고 봅니다.
  const spoken = between.slice(0, 80).replace(DESTINATION_CHANGE, " ").replace(/\s+/g, "");
  return SUPERSEDE_WORDS.test(spoken);
}

/** 글에서 방송 시각을 "HH:MM" 으로 돌려줍니다. 없으면 null. 정정·변경 문맥이 있으면 바뀐 뒤 시각을 씁니다. */
export function extractBroadcastTime(text) {
  const value = String(text || "");
  const found = [...collectTimes(value, KOREAN_TIME), ...collectTimes(value, COLON_TIME)].sort(
    (a, b) => a.index - b.index
  );
  for (let i = 0; i < found.length; i++) {
    if (i + 1 < found.length && supersededByNext(value, found[i], found[i + 1])) continue;
    return found[i].clock;
  }
  return null;
}

export function isDayOffText(text) {
  return DAY_OFF.test(String(text || ""));
}

function sentenceStartBefore(text, index) {
  for (let i = index - 1; i >= 0; i--) {
    if (".!?。\n".includes(text[i])) return i + 1;
  }
  return 0;
}

/** 제목·본문이 오늘 방송을 확정하는지 — "오늘 방송", "오후 9시에 옵니다/봬요/켜요", "좀 이따 봐요". */
export function hasTodayBroadcastSignal(text) {
  const value = String(text || "");
  if (!value) return false;
  if (TODAY_BROADCAST_WORD.test(value)) return true;
  if (LATER_TODAY.test(value)) return true;
  const times = [...collectTimes(value, KOREAN_TIME), ...collectTimes(value, COLON_TIME)].sort(
    (a, b) => a.index - b.index
  );
  for (const time of times) {
    const after = value.slice(time.end, time.end + 32);
    if (!BROADCAST_AFTER_TIME.test(after)) continue;
    // 같은 문장 앞쪽에 다른 날을 가리키는 말이 있으면 오늘 방송으로 보지 않습니다. (예: "내일 8시에 옵니다")
    const before = value.slice(sentenceStartBefore(value, time.index), time.index);
    if (OTHER_DAY_BEFORE_TIME.test(before)) continue;
    return true;
  }
  return false;
}

/** 제목·본문만 보고 오늘 휴방인지. "오늘 방송" 과 다른 날 휴방이 섞이면 오늘 휴방이 아닙니다. */
function looksLikeTodayDayOff(text) {
  const value = String(text || "");
  if (!isDayOffText(value)) return false;
  if (TODAY_DAY_OFF_PHRASE.test(value)) return true;
  return !hasTodayBroadcastSignal(value);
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
  // 오늘 방송과 다른 날 휴방이 섞인 글의 배지입니다.
  if (tags.includes("예정 휴방") || tags.includes("예정 결방")) return false;
  return [notice.title, notice.preview, notice.scheduleHint].some((text) => looksLikeTodayDayOff(text));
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
