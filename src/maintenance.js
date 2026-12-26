// 점검 모드 — 개인 봇(tabi-my-bot) `/점검모드` 잠금을 이 봇의 커맨드에도 적용합니다.
//
// 잠금 설정은 tabi-my-bot 의 `GET /api/maintenance` 가 돌려준다.
//   { ok, all, locked: { "<기능이름>": { message, since } },      ← 전체 봇 대상(기존 형식)
//     bots: { all: {...}, panda: {...}, stelnote: {...}, clip: {...} },  ← 봇별
//     features, updatedAt }
//   · 이 봇은 `stelnote` — 전체 봇(all) 잠금과 스텔노트 알림 전용(stelnote) 잠금만 보고
//     개인 봇(panda)·자동클립 수집(clip) 전용 잠금은 무시합니다.
//   · 이름은 `봇 공지받기`, `공지`, `공지 설정`, `제보`, `상태`, `대시보드` … 또는 `전체`
//   · 같은 계정 Worker 라 workers.dev 주소로 직접 부르면 1042 로 막혀서
//     서비스 바인딩(TABI_MY_BOT)이 있으면 그쪽으로, 없으면 MAINTENANCE_URL 로 부릅니다.
//   · 1.5초 안에 답이 없거나 실패하면 잠금이 없는 것으로 보고 명령을 그대로 실행합니다(fail-open).

import { jsonHeaders } from "./security.js";

export const DEFAULT_MAINTENANCE_URL = "https://tabi-my-bot.stelnote.workers.dev/api/maintenance";
export const MAINTENANCE_URL = "https://tabi-my-bot/api/maintenance";
export const MAINTENANCE_TIMEOUT_MS = 1500;
export const MAINTENANCE_ALL = "전체";
export const MAINTENANCE_MESSAGE_MAX = 200;
export const DEFAULT_MAINTENANCE_MESSAGE = "지금은 점검 중이에요. 잠시 뒤 다시 이용해 주세요.";
export const MAINTENANCE_COLOR = 0xfee75c;
// 이 봇의 점검 범위 아이디. 개인 봇 `/점검모드` 의 `대상봇` choices 와 같은 값이다.
export const MAINTENANCE_BOT_ID = "stelnote";
const BOT_SCOPE_PREFIXES = ["panda", "stelnote", "clip"];
// 운영자 답변은 잠그지 않습니다 — 점검 중에도 제보 답장은 보낼 수 있어야 해서요.
export const MAINTENANCE_EXEMPT = ["답변"];

// 잠금 이름을 비교할 때 '/'·공백·대소문자 차이를 없앱니다.
export function maintenanceKey(value) {
  return String(value == null ? "" : value)
    .trim()
    .replace(/^\/+/, "")
    .replace(/\s+/g, "")
    .toLowerCase();
}

// 영어로 적어도 걸리게 — `tabi-my-bot` 의 normalizeFeatureName 과 같은 뜻의 별칭.
const KEY_ALIASES = {
  all: "전체",
  모두: "전체",
  "*": "전체",
  status: "상태",
  dashboard: "대시보드",
  notice: "공지",
  notices: "공지",
  report: "제보",
  announce: "봇공지받기",
  announcement: "봇공지받기",
};

export function canonicalMaintenanceKey(value) {
  const key = maintenanceKey(value);
  return KEY_ALIASES[key] || key;
}

function cleanMessage(value) {
  const text = String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAINTENANCE_MESSAGE_MAX);
  return text || DEFAULT_MAINTENANCE_MESSAGE;
}

function splitScopedName(rawName) {
  const raw = String(rawName == null ? "" : rawName).trim();
  const i = raw.indexOf(":");
  if (i > 0) {
    const prefix = raw.slice(0, i).trim().toLowerCase();
    if (BOT_SCOPE_PREFIXES.includes(prefix) || prefix === "all") {
      return { scope: prefix, name: raw.slice(i + 1).trim() };
    }
  }
  return { scope: "all", name: raw };
}

/**
 * API 응답을 안전한 모양으로 — 망가졌으면 빈 잠금.
 * 이 봇(botId)에 해당하는 잠금만 남깁니다: 전체 봇(all) 잠금 + 이 봇 전용 잠금.
 * 다른 봇(panda·clip) 전용 잠금은 버립니다. 예전 모양(locked 만 있는 응답)은 전부 전체 봇 대상으로 읽습니다.
 */
export function normalizeMaintenanceState(raw, botId = MAINTENANCE_BOT_ID) {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
  }
  const self = String(botId || MAINTENANCE_BOT_ID).trim().toLowerCase();
  const locked = {};
  const addEntries = (map, mapScope = "all") => {
    if (!map || typeof map !== "object") return;
    for (const [rawName, entry] of Object.entries(map)) {
      const split = splitScopedName(rawName);
      const item = entry && typeof entry === "object" ? entry : {};
      const itemBot = typeof item.bot === "string" ? item.bot.trim().toLowerCase() : "";
      let scope = split.scope;
      if (scope === "all" && mapScope !== "all") scope = mapScope;
      if (itemBot && (BOT_SCOPE_PREFIXES.includes(itemBot) || itemBot === "all")) scope = itemBot;
      if (scope !== "all" && scope !== self) continue;
      const key = canonicalMaintenanceKey(split.name);
      if (!key) continue;
      const feature = String(split.name).replace(/^\/+/, "").trim();
      const prev = locked[key];
      // 이 봇 전용 잠금이 전체 봇 잠금보다 먼저(더 좁게) 걸린다.
      if (prev && prev.bot !== "all" && scope === "all") continue;
      locked[key] = {
        feature: key === maintenanceKey(MAINTENANCE_ALL) ? MAINTENANCE_ALL : feature || key,
        message: cleanMessage(item.message),
        since: Number(item.since) || 0,
        bot: scope,
      };
    }
  };
  const bots = value && typeof value === "object" && value.bots && typeof value.bots === "object" ? value.bots : null;
  if (bots) {
    addEntries(bots.all, "all");
    addEntries(bots[self], self);
  } else if (value && typeof value === "object") {
    addEntries(value.locked, "all");
  }
  if (value && value.all === true && !locked[maintenanceKey(MAINTENANCE_ALL)]) {
    locked[maintenanceKey(MAINTENANCE_ALL)] = {
      feature: MAINTENANCE_ALL,
      message: cleanMessage(value.message),
      since: Number(value.updatedAt) || 0,
      bot: "all",
    };
  }
  return { locked };
}

/**
 * 이 커맨드에 걸린 잠금 — 없으면 null.
 * 더 좁은 이름(`공지 설정`)이 넓은 이름(`공지`)보다, 둘 다 `전체`보다 먼저 걸립니다.
 * @param {{locked?: object}} state normalizeMaintenanceState 결과
 * @param {{name?: string, sub?: string}} query 커맨드 이름과 서브커맨드 이름
 */
export function findMaintenanceLock(state, { name = "", sub = "" } = {}) {
  const locked = (state && state.locked) || {};
  const base = String(name || "").replace(/^\/+/, "").trim();
  const child = String(sub || "").trim();
  if (!base) return null;
  const command = child ? `${base} ${child}` : base;
  const keys = [];
  if (child) {
    keys.push(maintenanceKey(`${base} ${child}`), maintenanceKey(`${base}${child}`));
    if (maintenanceKey(child) === "공지받기") keys.push("봇공지받기");
  }
  keys.push(maintenanceKey(base));
  if (MAINTENANCE_EXEMPT.some((exempt) => maintenanceKey(exempt) === maintenanceKey(base))) return null;
  for (const key of keys) {
    const hit = key ? locked[key] : null;
    if (hit) return { feature: hit.feature || key, command, message: hit.message, since: hit.since, bot: hit.bot || "all" };
  }
  const all = locked[maintenanceKey(MAINTENANCE_ALL)];
  if (all) return { feature: MAINTENANCE_ALL, command, message: all.message, since: all.since, bot: all.bot || "all" };
  return null;
}

function timeoutSignal(ms) {
  if (typeof AbortController === "undefined") return { signal: undefined, clear: () => {} };
  const controller = new AbortController();
  const timer = setTimeout(() => {
    try {
      controller.abort(new Error("maintenance timeout"));
    } catch {
      controller.abort();
    }
  }, Math.max(1, Number(ms) || MAINTENANCE_TIMEOUT_MS));
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

/**
 * tabi-my-bot 에서 지금 잠금 설정을 읽어 옵니다.
 * @returns {Promise<{locked: object}|null>} 실패하면 null(fail-open)
 */
export async function fetchMaintenanceState(env, { fetchImpl = fetch, timeoutMs = MAINTENANCE_TIMEOUT_MS } = {}) {
  const binding = env && env.TABI_MY_BOT && typeof env.TABI_MY_BOT.fetch === "function" ? env.TABI_MY_BOT : null;
  const url = binding ? MAINTENANCE_URL : String((env && env.MAINTENANCE_URL) || DEFAULT_MAINTENANCE_URL);
  const timeout = timeoutSignal(timeoutMs);
  try {
    const init = { headers: { accept: "application/json" }, signal: timeout.signal };
    const response = binding ? await binding.fetch(url, init) : await fetchImpl(url, init);
    if (!response || !response.ok) return null;
    return normalizeMaintenanceState(await response.json());
  } catch {
    return null;
  } finally {
    timeout.clear();
  }
}

// ── 공개 점검 요약 (상태 페이지 · 공개 API 용) ─────────────────────────────
// 공개 서비스 범위(all·stelnote·clip)의 잠금만 추려 돌려줍니다.
// 개인 봇(panda) 전용 잠금은 기능 이름조차 공개 요약에 넣지 않습니다.
export const PUBLIC_MAINTENANCE_PATH = "/api/maintenance";
export const PUBLIC_MAINTENANCE_SCOPES = ["all", "stelnote", "clip"];
export const PUBLIC_MAINTENANCE_MAX = 20;
const PUBLIC_MAINTENANCE_BOT_IDS = ["panda", "all", "stelnote", "clip"];

export function unavailablePublicMaintenance() {
  return { active: false, source: "unavailable" };
}

/**
 * 개인 봇 `GET /api/maintenance` 응답 -> 공개 점검 요약.
 *   정상: { active: false, source: "ok" }
 *   점검: { active: true, source: "ok", message, bots: { all, stelnote, clip }, updatedAt }
 * 모양이 망가졌으면 null(부르는 쪽에서 unavailable 로 처리).
 * panda(개인 봇) 전용 잠금과 모르는 범위는 버립니다.
 */
export function summarizePublicMaintenance(raw) {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.ok === false) return null;

  const buckets = { all: {}, stelnote: {}, clip: {} };
  const addEntries = (map, mapScope = "all") => {
    if (!map || typeof map !== "object" || Array.isArray(map)) return;
    for (const [rawName, entry] of Object.entries(map)) {
      const split = splitScopedName(rawName);
      const item = entry && typeof entry === "object" ? entry : {};
      const itemBot = typeof item.bot === "string" ? item.bot.trim().toLowerCase() : "";
      let scope = split.scope;
      if (scope === "all" && mapScope !== "all") scope = mapScope;
      if (itemBot && PUBLIC_MAINTENANCE_BOT_IDS.includes(itemBot)) scope = itemBot;
      // panda 등 공개 범위 밖은 조용히 버립니다.
      if (!Object.prototype.hasOwnProperty.call(buckets, scope)) continue;
      const key = canonicalMaintenanceKey(split.name);
      if (!key || Object.keys(buckets[scope]).length >= PUBLIC_MAINTENANCE_MAX) continue;
      const feature = String(split.name).replace(/^\/+/, "").trim() || key;
      buckets[scope][key] = {
        feature: key === maintenanceKey(MAINTENANCE_ALL) ? MAINTENANCE_ALL : feature,
        message: cleanMessage(item.message),
        since: Number(item.since) || 0,
      };
    }
  };

  const botsIn = value.bots && typeof value.bots === "object" && !Array.isArray(value.bots) ? value.bots : null;
  if (botsIn) {
    addEntries(botsIn.all, "all");
    addEntries(botsIn.stelnote, "stelnote");
    addEntries(botsIn.clip, "clip");
  } else {
    addEntries(value.locked, "all");
  }
  if (value.all === true && !buckets.all[maintenanceKey(MAINTENANCE_ALL)]) {
    buckets.all[maintenanceKey(MAINTENANCE_ALL)] = {
      feature: MAINTENANCE_ALL,
      message: cleanMessage(value.message),
      since: Number(value.updatedAt) || 0,
    };
  }

  const bots = {};
  let count = 0;
  let message = "";
  let updatedAt = 0;
  for (const scope of PUBLIC_MAINTENANCE_SCOPES) {
    bots[scope] = {};
    for (const item of Object.values(buckets[scope])) {
      bots[scope][item.feature] = { message: item.message, since: item.since };
      count++;
      if (!message) message = item.message;
      if (item.since > updatedAt) updatedAt = item.since;
    }
  }
  if (!count) return { active: false, source: "ok" };
  return {
    active: true,
    source: "ok",
    message: message || DEFAULT_MAINTENANCE_MESSAGE,
    bots,
    updatedAt,
  };
}

/** 공개 점검 요약을 개인 봇에서 읽어 옵니다. 실패하면 점검 아님·source unavailable(fail-open). */
export async function loadPublicMaintenanceSummary(env, { fetchImpl = fetch, timeoutMs = MAINTENANCE_TIMEOUT_MS } = {}) {
  const binding = env && env.TABI_MY_BOT && typeof env.TABI_MY_BOT.fetch === "function" ? env.TABI_MY_BOT : null;
  const url = binding ? MAINTENANCE_URL : String((env && env.MAINTENANCE_URL) || DEFAULT_MAINTENANCE_URL);
  const timeout = timeoutSignal(timeoutMs);
  try {
    const init = { headers: { accept: "application/json" }, signal: timeout.signal };
    const response = binding ? await binding.fetch(url, init) : await fetchImpl(url, init);
    if (!response || !response.ok) return unavailablePublicMaintenance();
    return summarizePublicMaintenance(await response.json()) || unavailablePublicMaintenance();
  } catch {
    return unavailablePublicMaintenance();
  } finally {
    timeout.clear();
  }
}

/** GET /api/maintenance — 상태 페이지·stelnote-api 가 읽는 공개 점검 요약. 인증 없음 · 캐시 금지. */
export async function handlePublicMaintenanceRequest({ request, env, fetchImpl = fetch, timeoutMs } = {}) {
  const headers = {
    ...jsonHeaders({ public: true }),
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  };
  const method = request && request.method ? request.method : "GET";
  if (method !== "GET" && method !== "HEAD") {
    return new Response(JSON.stringify({ ok: false, error: "method_not_allowed" }), {
      status: 405,
      headers: { ...headers, allow: "GET, HEAD" },
    });
  }
  const maintenance = await loadPublicMaintenanceSummary(env, { fetchImpl, timeoutMs });
  return new Response(method === "HEAD" ? null : JSON.stringify({ ok: true, maintenance }), { status: 200, headers });
}

/** 이 커맨드가 잠겼는지 확인 — 조회 실패는 잠금 없음으로 봅니다(fail-open). */
export async function maintenanceLockFor(env, query, deps = {}) {
  const state = await fetchMaintenanceState(env, deps);
  if (!state) return null;
  return findMaintenanceLock(state, query);
}

/** 잠긴 커맨드에 돌려주는 안내 임베드 — 오류가 아니라 점검 안내로 보입니다. */
export function maintenanceNoticeEmbed(lock) {
  const l = lock || {};
  const feature = l.feature || MAINTENANCE_ALL;
  const scope = feature === MAINTENANCE_ALL ? "전체 기능" : `/${feature}`;
  return {
    title: "🛠️ 잠시 점검 중이에요",
    color: MAINTENANCE_COLOR,
    description: l.message || DEFAULT_MAINTENANCE_MESSAGE,
    fields: [{ name: "점검 범위", value: `\`${scope}\` — 잠시 후 다시 시도해 주세요.`, inline: false }],
    footer: { text: "점검 모드 · 스텔노트 알림 · 비공식" },
  };
}
