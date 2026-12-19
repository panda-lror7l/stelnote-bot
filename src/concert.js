// 2026-12-20 스텔라이브 크리스마스 온라인 콘서트 《STELLIVE : OUR LITTLE CHRISTMAS》
// 공식 치지직 채널(검증 표시된 STELLIVEOFFICIAL)과 콘서트 시각을 한곳에 모읍니다.
//   · 공식 공지: https://stellive.me/news/17270
//   · 일시: 2026년 12월 20일 (일) 19:00 KST · 온라인 무료 시청

export const CONCERT_CHANNEL_ID = "19756e03390de6b00dad0db88e0bb058";
export const CONCERT_CHANNEL_URL = `https://chzzk.naver.com/${CONCERT_CHANNEL_ID}`;
export const CONCERT_LIVE_URL = `https://chzzk.naver.com/live/${CONCERT_CHANNEL_ID}`;
export const CONCERT_TITLE = "STELLIVE : OUR LITTLE CHRISTMAS";
export const CONCERT_DATE = "2026-12-20";
export const CONCERT_START_ISO = "2026-12-20T19:00:00+09:00";
export const CONCERT_START_MS = Date.parse(CONCERT_START_ISO);
// 콘서트가 끝났다고 보기 전 안내 문구 — 공식 방송 상태를 못 볼 때의 시간 기준(시작 + 3시간).
export const CONCERT_FALLBACK_END_MS = Date.parse("2026-12-20T22:00:00+09:00");
export const CONCERT_FALLBACK_END_LIVE_GRACE_MS = 30 * 60 * 1000;

// 공식 채널을 생방 알림으로 감시하는 시간대 — 당일 하루와 자정을 넘긴 방종까지.
export const CONCERT_WINDOW_START_MS = Date.parse("2026-12-20T00:00:00+09:00");
export const CONCERT_WINDOW_END_MS = Date.parse("2026-12-21T04:00:00+09:00");

// 콘서트 10분 전 1회성 안내 — 18:50 ~ 18:59 사이에 한 번만 보냅니다.
export const PREALERT_START_MS = Date.parse("2026-12-20T18:50:00+09:00");
export const PREALERT_KV_KEY = "concert:20261220:prealert";

export const CONCERT_COLOR = 0xc0392b;

// 공식 채널용 가짜 멤버 — 멤버 목록(MEMBERS)에는 넣지 않고 findMember 가 함께 찾습니다.
export const OFFICIAL_MEMBER = {
  id: "official",
  name: "스텔라이브 공식",
  color: "#c0392b",
  emoji: "🎄",
  channelId: CONCERT_CHANNEL_ID,
  cafe: false,
  official: true,
};
export const CONCERT_MEMBER = OFFICIAL_MEMBER;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** KST 기준 "YYYY-MM-DD". */
export function kstDateOf(ms) {
  const d = new Date(Number(ms) + KST_OFFSET_MS);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** 두 KST 날짜("YYYY-MM-DD")의 일수 차이(a - b). */
export function dateDiffDays(a, b) {
  const parse = (text) => {
    const m = String(text || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : NaN;
  };
  const left = parse(a);
  const right = parse(b);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return 0;
  return Math.round((left - right) / DAY_MS);
}

/** 공식 채널 생방 알림을 감시하는 시간대인지(2026-12-20 하루 + 자정 넘긴 방종). */
export function inConcertWindow(now = Date.now()) {
  const t = Number(now);
  return Number.isFinite(t) && t >= CONCERT_WINDOW_START_MS && t < CONCERT_WINDOW_END_MS;
}

/** 콘서트 10분 전 안내를 보낼 시간인지 — 2026-12-20 18:50 ~ 18:59:59 KST. */
export function inPrealertWindow(now = Date.now()) {
  const t = Number(now);
  return Number.isFinite(t) && t >= PREALERT_START_MS && t < CONCERT_START_MS;
}

/** 남은 시간을 "3시간 22분" / "5분" 처럼. */
export function remainingText(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  if (hours > 0) return `${hours}시간 ${minutes}분`;
  if (minutes > 0) return `${minutes}분`;
  return `${total}초`;
}

/**
 * 지금 콘서트가 어느 단계인지.
 * @param {number} now epoch ms
 * @param {{live?: boolean|null}} options live — 공식 치지직 방송 중이면 true, 아니면 false, 모르면 null
 * @returns {{phase:"upcoming"|"today"|"live"|"ended", dday:number, label:string, statusText:string}}
 */
export function concertStatus(now = Date.now(), { live = null } = {}) {
  const t = Number(now);
  const today = kstDateOf(t);
  if (t < CONCERT_START_MS) {
    const dday = Math.max(1, dateDiffDays(CONCERT_DATE, today));
    const remaining = remainingText(CONCERT_START_MS - t);
    if (today === CONCERT_DATE) {
      return {
        phase: "today",
        dday: 0,
        label: "D-DAY",
        statusText: `🎄 **D-DAY** · ${remaining} 남음`,
      };
    }
    return {
      phase: "upcoming",
      dday,
      label: `D-${dday}`,
      statusText: `⏳ **D-${dday}** · 12월 20일 (일) 19:00`,
    };
  }

  const liveKnown = live === true || live === false;
  if (liveKnown) {
    if (live === true) {
      return { phase: "live", dday: 0, label: "LIVE", statusText: "🔴 **현재 진행 중!**" };
    }
    // 막 시작할 무렵에는 방송 상태 반영이 늦을 수 있어 잠시 진행 중으로 봅니다.
    if (t < CONCERT_START_MS + CONCERT_FALLBACK_END_LIVE_GRACE_MS) {
      return { phase: "live", dday: 0, label: "LIVE", statusText: "🔴 **현재 진행 중!**" };
    }
    return { phase: "ended", dday: 0, label: "END", statusText: "🏁 **종료**" };
  }
  if (t < CONCERT_FALLBACK_END_MS) {
    return { phase: "live", dday: 0, label: "LIVE", statusText: "🔴 **현재 진행 중!**" };
  }
  return { phase: "ended", dday: 0, label: "END", statusText: "🏁 **종료**" };
}
