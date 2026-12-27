// 테스트에서 쓰는 가짜 KV·fetch·API 응답.

export function makeKV(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    async get(key, type) {
      if (!map.has(key)) return null;
      const value = map.get(key);
      if (type === "json") return typeof value === "string" ? JSON.parse(value) : value;
      return value;
    },
    async put(key, value) {
      map.set(key, String(value));
    },
    async delete(key) {
      map.delete(key);
    },
    async list({ prefix = "", cursor } = {}) {
      const keys = [...map.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = cursor ? Number(cursor) : 0;
      const page = keys.slice(start, start + 100);
      const complete = start + 100 >= keys.length;
      return {
        keys: page.map((name) => ({ name })),
        list_complete: complete,
        cursor: complete ? undefined : String(start + 100),
      };
    },
  };
}

/** KV 호출 횟수를 세는 래퍼 — 한도 최적화를 테스트에서 확인할 때 씁니다. */
export function withCounters(kv) {
  const counts = { get: 0, put: 0, list: 0, delete: 0 };
  return {
    kv: {
      map: kv.map,
      get(...args) {
        counts.get += 1;
        return kv.get(...args);
      },
      put(...args) {
        counts.put += 1;
        return kv.put(...args);
      },
      delete(...args) {
        counts.delete += 1;
        return kv.delete(...args);
      },
      list(...args) {
        counts.list += 1;
        return kv.list(...args);
      },
    },
    counts,
  };
}

export function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
    async text() {
      return JSON.stringify(body);
    },
  };
}

/** 경로별로 응답을 정해 주는 가짜 fetch. */
export function makeFetch(routes = {}) {
  const calls = [];
  const maintenanceCalls = [];
  const fn = async (url, init = {}) => {
    const target = String(url);
    // 점검 모드 설정 조회는 따로 센다 — 기존 테스트의 호출 횟수 계산을 건드리지 않게.
    const matched = Object.entries(routes).find(([matcher]) => target.includes(matcher));
    if (target.includes("/api/maintenance")) {
      maintenanceCalls.push({ url: target, init });
      if (matched) return typeof matched[1] === "function" ? matched[1](target, init) : matched[1];
      return jsonResponse({ ok: true, all: false, locked: {}, features: [], updatedAt: 0 });
    }
    calls.push({ url: target, init });
    if (matched) return typeof matched[1] === "function" ? matched[1](target, init) : matched[1];
    return jsonResponse({ message: "not found" }, 404);
  };
  fn.calls = calls;
  fn.maintenanceCalls = maintenanceCalls;
  return fn;
}

/** 점검 모드 API 가 돌려줄 응답 — 이름별 안내문구나 전체 잠금. */
export function maintenanceResponse(locked = {}, { all = false } = {}) {
  const map = {};
  let updatedAt = 0;
  for (const [name, value] of Object.entries(locked)) {
    const entry = typeof value === "string" ? { message: value, since: NOW } : value || {};
    map[name] = { message: entry.message || "지금은 점검 중이에요. 잠시 뒤 다시 이용해 주세요.", since: entry.since || NOW };
    if (map[name].since > updatedAt) updatedAt = map[name].since;
  }
  return jsonResponse({ ok: true, all, locked: map, features: Object.keys(map), updatedAt });
}

export function notice({ id, memberId = "tabi", memberName = "아라하시 타비", title = "공지", tags = [], minutesAgo = 5, preview, previewLocked = false, scheduleHint, broadcastTime, dayOff, dayOffLabel, now = Date.parse("2026-12-13T13:00:00.000Z") }) {
  const ms = now - minutesAgo * 60000;
  const payload = {
    id: String(id),
    memberId,
    memberName,
    title,
    url: `https://cafe.naver.com/tteokbokk1/${id}`,
    menuName: `⭐│${memberName}`,
    timestamp: new Date(ms).toISOString(),
    timestampMs: ms,
    isImportant: tags.length > 0,
    tags,
  };
  if (preview !== undefined) payload.preview = preview;
  if (previewLocked) payload.previewLocked = true;
  if (scheduleHint !== undefined) payload.scheduleHint = scheduleHint;
  if (broadcastTime !== undefined) payload.broadcastTime = broadcastTime;
  if (dayOff !== undefined) payload.dayOff = dayOff;
  if (dayOffLabel !== undefined) payload.dayOffLabel = dayOffLabel;
  return payload;
}

export function officialNotice({
  id,
  title = "공식 공지",
  tags = [],
  minutesAgo = 5,
  preview,
  previewLocked = false,
  scheduleHint,
  broadcastTime,
  dayOff,
  dayOffLabel,
  now = Date.parse("2026-12-13T13:00:00.000Z"),
} = {}) {
  return {
    ...notice({ id, memberId: "official", memberName: "스텔라이브", title, tags, minutesAgo, preview, previewLocked, scheduleHint, broadcastTime, dayOff, dayOffLabel, now }),
    source: "official",
    menuId: 130,
    menuName: "공지사항",
  };
}

export function statusPayload({ live = [], ended = [], dayOff = [], schedule = [], standby = [], notice } = {}) {
  const rows = [];
  for (const row of live) {
    rows.push({
      memberId: row.memberId,
      memberName: row.memberName || row.memberId,
      status: "LIVE",
      chzzkUrl: `https://chzzk.naver.com/live/${row.memberId}`,
      live: {
        title: row.title || "방송",
        category: row.category || "토크",
        viewers: row.viewers || 100,
        thumbnail: row.thumbnail || null,
        openedAt: row.openedAt || "2026-12-13T12:50:00.000Z",
      },
      ended: null,
      notice: null,
    });
  }
  for (const row of ended) {
    rows.push({
      memberId: row.memberId,
      memberName: row.memberName || row.memberId,
      status: "ENDED_TODAY",
      chzzkUrl: `https://chzzk.naver.com/live/${row.memberId}`,
      live: null,
      ended: {
        title: row.title || "오늘 방송",
        category: row.category || "토크",
        durationSec: row.durationSec === undefined ? 3600 : row.durationSec,
        openedAt: row.openedAt || "2026-12-13T10:50:00.000Z",
        endedAt: row.endedAt || "2026-12-13T11:50:00.000Z",
        url: row.url || `https://chzzk.naver.com/video/${row.videoNo || 111}`,
        thumbnail: row.thumbnail || null,
      },
      notice: null,
      noticeTag: null,
    });
  }
  for (const row of dayOff.length ? dayOff : notice || []) {
    rows.push({
      memberId: row.memberId,
      memberName: row.memberName || row.memberId,
      status: "DAY_OFF",
      chzzkUrl: `https://chzzk.naver.com/live/${row.memberId}`,
      live: null,
      ended: null,
      notice: {
        title: row.title || "휴방",
        url: `https://cafe.naver.com/tteokbokk1/${row.id || 1}`,
        timestamp: row.timestamp || "2026-12-13T05:00:00.000Z",
        tags: row.tags || ["휴방"],
      },
      noticeTag: (row.tags || ["휴방"]).find((tag) => tag === "휴방" || tag === "결방") || null,
    });
  }
  for (const row of schedule) {
    rows.push({
      memberId: row.memberId,
      memberName: row.memberName || row.memberId,
      status: "OFF_AIR_NOTICE",
      chzzkUrl: `https://chzzk.naver.com/live/${row.memberId}`,
      live: null,
      ended: null,
      notice: {
        title: row.title || "일정 공지",
        url: `https://cafe.naver.com/tteokbokk1/${row.id || 1}`,
        timestamp: row.timestamp || "2026-12-13T05:00:00.000Z",
        tags: row.tags || ["지각"],
      },
      noticeTag: null,
    });
  }
  for (const row of standby) {
    rows.push({
      memberId: row.memberId,
      memberName: row.memberName || row.memberId,
      status: "STANDBY",
      chzzkUrl: `https://chzzk.naver.com/live/${row.memberId}`,
      live: null,
      ended: null,
      notice: null,
    });
  }
  const count = (status) => rows.filter((r) => r.status === status).length;
  const summary = {
    total: rows.length,
    live: count("LIVE"),
    endedToday: count("ENDED_TODAY"),
    dayOff: count("DAY_OFF"),
    offAirNotice: count("OFF_AIR_NOTICE"),
    standby: count("STANDBY"),
  };
  return { ok: true, checkedAt: "2026-12-13T13:00:00.000Z", day: "2026-12-13", dayStartHour: 6, summary, members: rows };
}

export const NOW = Date.parse("2026-12-13T13:00:00.000Z");
