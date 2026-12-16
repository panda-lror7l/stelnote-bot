// 디스코드에 넣을 글자를 다듬습니다.
// 시각은 디스코드가 알아서 각자 시간대로 그려 주는 <t:...> 표기를 씁니다.

export function toUnixSeconds(value) {
  const ms = typeof value === "number" ? value : Date.parse(String(value || ""));
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}

/** "3분 전" 같은 상대 시각. 값이 없으면 빈 문자열. */
export function timeAgo(value, now = Date.now()) {
  const seconds = toUnixSeconds(value);
  if (seconds === null) return "";
  return `<t:${seconds}:R>`;
}

/** "12월 13일 (토) 오후 9:04" 같은 절대 시각. */
export function timeFull(value) {
  const seconds = toUnixSeconds(value);
  if (seconds === null) return "";
  return `<t:${seconds}:f>`;
}

/** 방송 경과 시간을 "1시간 12분" 처럼. */
export function elapsedText(fromIso, now = Date.now()) {
  const from = Date.parse(String(fromIso || ""));
  if (!Number.isFinite(from)) return "";
  const minutes = Math.max(0, Math.floor((now - from) / 60000));
  if (minutes < 1) return "방금 시작";
  if (minutes < 60) return `${minutes}분째`;
  const hours = Math.floor(minutes / 60);
  return `${hours}시간 ${minutes % 60}분째`;
}

/** "오후 8:41" 같은 짧은 시각. */
export function timeShort(value) {
  const seconds = toUnixSeconds(value);
  if (seconds === null) return "";
  return `<t:${seconds}:t>`;
}

/** "12월 16일 오후 4:53" 같은 KST 시각. 알림 미리보기처럼 디스코드 시각 표기가 그대로 보이는 곳에 씁니다. */
export function kstShort(value) {
  const ms = typeof value === "number" ? value : Date.parse(String(value || ""));
  if (!Number.isFinite(ms)) return "";
  const kst = new Date(ms + 9 * 60 * 60 * 1000);
  const hours = kst.getUTCHours();
  const minutes = kst.getUTCMinutes();
  const meridiem = hours < 12 ? "오전" : "오후";
  const hour12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${kst.getUTCMonth() + 1}월 ${kst.getUTCDate()}일 ${meridiem} ${hour12}:${String(minutes).padStart(2, "0")}`;
}

/** 10315초를 "2시간 52분" 처럼. */
export function durationText(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (total < 60) return total ? `${total}초` : "";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours && minutes) return `${hours}시간 ${minutes}분`;
  if (hours) return `${hours}시간`;
  return `${minutes}분`;
}

export function truncate(text, max) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(0, max - 1))}…`;
}

export function numberText(value) {
  const n = Number(value) || 0;
  return n.toLocaleString("en-US");
}

/** 여러 줄을 디스코드 제한(1024자)에 맞춰 자릅니다. */
export function clampLines(lines, max = 1024, separator = "\n") {
  const list = Array.isArray(lines) ? lines : [String(lines || "")];
  const kept = [];
  let total = 0;
  for (const line of list) {
    const next = total === 0 ? line.length : total + separator.length + line.length;
    if (next > max) break;
    kept.push(line);
    total = next;
  }
  if (kept.length < list.length) kept.push("…");
  return kept.join(separator);
}
