// 봇 이름과 안내 문구, 멤버 명단을 한곳에 모읍니다.
// 명단은 스텔노트 팬 API(/api/members)와 같은 15명이고, 값이 바뀌면 이 파일만 고치면 됩니다.

export const APP_NAME = "스텔노트 알림";
export const APP_NAME_EN = "StelNote Bot";
export const DISCLAIMER =
  "스텔노트(StelNote) 팬 커뮤니티 도구에서 제공하는 비공식 봇이며, 공식 서비스와 관련이 없습니다.";
export const API_BASE = "https://stelnote-api.stelnote.workers.dev";
export const SITE_URL = "https://panda-lror7l.github.io/stelnote/";
export const SOURCE_URL = "https://github.com/panda-lror7l/stelnote-bot";
export const WEBHOOK_NAME = "스텔노트 알림";
// 공지 브로드캐스트(/모든서버공지)에 쓰는 웹훅 프로필 사진과 꼬리말
export const LOGO_URL = "https://raw.githubusercontent.com/panda-lror7l/stelnote-bot/main/assets/logo-512.png";
export const BROADCAST_FOOTER = { text: "스텔노트 알림 봇 · 비공식 팬 도구" };
export const BROADCAST_COLOR = 0xa9e5ff;

export const MEMBERS = [
  { id: "yuni", name: "아야츠노 유니", color: "#ad97f3", cafe: true },
  { id: "huya", name: "사키하네 후야", color: "#5c457f", cafe: true },
  { id: "hina", name: "시라유키 히나", color: "#d0a382", cafe: true },
  { id: "mashiro", name: "네네코 마시로", color: "#540a0a", cafe: true },
  { id: "lize", name: "아카네 리제", color: "#7d3635", cafe: true },
  { id: "tabi", name: "아라하시 타비", color: "#a9e5ff", cafe: true },
  { id: "shibuki", name: "텐코 시부키", color: "#d7c6e8", cafe: true },
  { id: "rin", name: "아오쿠모 린", color: "#4d7dcd", cafe: true },
  { id: "nana", name: "하나코 나나", color: "#ff8ca1", cafe: true },
  { id: "riko", name: "유즈하 리코", color: "#8fe1b0", cafe: true },
  { id: "toa", name: "시즈키 토아", color: "#9347a1", cafe: true },
  { id: "rang", name: "코가네 랑", color: "#ffc14b", cafe: true },
  { id: "hiyori", name: "하나요 히요리", color: "#f4a5c2", cafe: true },
  { id: "mary", name: "토키노 메리", color: "#efd379", cafe: true },
  { id: "gangji", name: "강지", color: "#8182b8", cafe: false },
];

const BY_ID = new Map(MEMBERS.map((member) => [member.id, member]));

export function findMember(id) {
  return BY_ID.get(String(id || "").trim().toLowerCase()) || null;
}

export function memberName(id) {
  const member = findMember(id);
  return member ? member.name : String(id || "알 수 없는 멤버");
}

export function memberColor(id, fallback = 0x8b95a1) {
  const member = findMember(id);
  if (!member || !/^#[0-9a-f]{6}$/i.test(member.color)) return fallback;
  return parseInt(member.color.slice(1), 16);
}

// 카페 게시판이 있는 멤버만 공지 알림 대상입니다(설립자 강지는 게시판이 없어 빠집니다).
export const NOTICE_MEMBERS = MEMBERS.filter((member) => member.cafe);
