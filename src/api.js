// 스텔노트 팬 API 호출.
// 같은 Cloudflare 계정의 Worker 를 workers.dev 주소로 직접 부르면 1042 로 막히므로,
// 서비스 바인딩(STELNOTE_API)이 있으면 그리로 보내고 없으면 공개 주소를 씁니다.

import { API_BASE } from "./config.js";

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

/** 스텔라이브 공식 공지사항 게시판(menuId 130)만. 멤버 게시판과 따로 불러옵니다. */
export async function getOfficialNotices(env, { limit = 20, type, keyword } = {}, options = {}) {
  const query = new URLSearchParams();
  query.set("scope", "official");
  if (type) query.set("type", type);
  if (keyword) query.set("keyword", keyword);
  query.set("limit", String(limit));
  const data = await requestJson(env, `/api/notices?${query.toString()}`, options);
  if (!data || !Array.isArray(data.notices)) throw new Error("notices payload 없음");
  if (data.scope !== "official" || !Array.isArray(data.failedMembers) ||
      data.failedMembers.includes("official")) {
    throw new Error("공식 게시판 조회 실패");
  }
  return data;
}
