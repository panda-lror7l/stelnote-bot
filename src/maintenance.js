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
