// 스텔노트 팬 API 호출.
// 같은 Cloudflare 계정의 Worker 를 workers.dev 주소로 직접 부르면 1042 로 막히므로,
// 서비스 바인딩(STELNOTE_API)이 있으면 그리로 보내고 없으면 공개 주소를 씁니다.

import { API_BASE } from "./config.js";
import { CONCERT_CHANNEL_ID } from "./concert.js";

export const CHZZK_LIVE_STATUS_URL = `https://api.chzzk.naver.com/polling/v2/channels/${CONCERT_CHANNEL_ID}/live-status`;
const CHZZK_HEADERS = {
  accept: "application/json",
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

function endpoint(env, path) {
  const base = (env && env.STELNOTE_API_BASE) || API_BASE;
  return new URL(path, base).toString();
}

function timeoutSignal(ms) {
  const builder = globalThis.AbortSignal;
  if (!builder || typeof builder.timeout !== "function") return undefined;
  return builder.timeout(ms);
}

async function requestJson(env, path, { fetchImpl = fetch, timeoutMs = 9000 } = {}) {
  const url = endpoint(env, path);
  const init = { headers: { accept: "application/json" }, signal: timeoutSignal(timeoutMs) };
  const binding = env && env.STELNOTE_API;
  const response = binding ? await binding.fetch(url, init) : await fetchImpl(url, init);
  if (!response || !response.ok) {
    throw new Error(`stelnote-api ${response ? response.status : "no response"}`);
  }
  return await response.json();
}

/** 오늘 방송 상태(LIVE · ENDED_TODAY · DAY_OFF · OFF_AIR_NOTICE · STANDBY). */
export async function getStatus(env, options = {}) {
  const data = await requestJson(env, "/api/status", options);
  if (!data || !Array.isArray(data.members)) throw new Error("status payload 없음");
  return data;
}

/**
 * 스텔라이브 공식 치지직 채널의 지금 방송 상태.
 * 치지직 공개 polling 응답을 그대로 읽습니다(로그인 필요 없음).
 * @returns {Promise<{live:boolean, title:string, category:string, viewers:number, openedAt:string}>}
 */
export async function getOfficialLive(env, { fetchImpl = fetch, timeoutMs = 9000 } = {}) {
  const init = { headers: CHZZK_HEADERS, signal: timeoutSignal(timeoutMs) };
  const response = await fetchImpl(CHZZK_LIVE_STATUS_URL, init);
  if (!response || !response.ok) {
    throw new Error(`chzzk live-status ${response ? response.status : "no response"}`);
  }
  const body = await response.json();
  const content = body && body.content;
  if (Number(body && body.code) !== 200) throw new Error(`chzzk live-status code ${body ? body.code : "?"}`);
  if (!content || String(content.status || "").toUpperCase() !== "OPEN") {
    return { live: false, title: "", category: "", viewers: 0, openedAt: "" };
  }
  return {
    live: true,
    title: String(content.liveTitle || "").trim(),
    category: String(content.liveCategoryValue || "").trim(),
    viewers: Number(content.concurrentUserCount) || 0,
    openedAt: openDateToIso(content.openDate),
  };
}

/** 치지직 openDate("2026-12-20 19:00:00" KST) -> ISO 문자열. 못 읽으면 빈 문자열. */
export function openDateToIso(value) {
  const m = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return "";
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || "00"}+09:00`);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

/** 카페 공지. type 은 important(표시 붙은 글) 또는 urgent(일정이 흔들리는 글). */
export async function getNotices(env, { member, limit = 20, type, keyword } = {}, options = {}) {
  const query = new URLSearchParams();
  if (member) query.set("member", member);
  if (type) query.set("type", type);
  if (keyword) query.set("keyword", keyword);
  query.set("limit", String(limit));
  const data = await requestJson(env, `/api/notices?${query.toString()}`, options);
  if (!data || !Array.isArray(data.notices)) throw new Error("notices payload 없음");
  return data;
}
