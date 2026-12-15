// /대시보드 — 이 봇이 지금 제대로 돌고 있는지 한 장으로 보여 줍니다.
//   · Cloudflare KV(구독·스냅샷 저장소)를 실제로 읽어 보기
//   · 스텔노트 API(생방 상태·카페 공지)에 실제로 물어보기
//   · 크론이 남긴 마지막 확인 시각(state:last_watch)
// 하나라도 늦거나 막히면 "일부 상태 확인에 지연이 있어요" 로 바꾸고
// [📩 개발자에게 제보하기] 버튼을 붙여 제보 모달로 이어 줍니다.

import { getNotices, getStatus } from "./api.js";
import { COLOR, FOOTER } from "./embeds.js";
import { numberText, timeAgo, timeFull } from "./format.js";
import { KEY, readSubscriptionIndex } from "./store.js";

export const REPORT_BUTTON_ID = "report_from_dashboard";
export const REPORT_MODAL_ID = "report_modal_from_dashboard";
export const STALE_WATCH_MS = 30 * 60 * 1000;

function errText(error) {
  const raw = error && error.message ? error.message : String(error || "");
  return raw.replace(/\s+/g, " ").slice(0, 120);
}

async function timed(work) {
  const started = Date.now();
  try {
    const value = await work();
    return { ok: true, value, ms: Date.now() - started };
  } catch (error) {
    return { ok: false, error: errText(error), ms: Date.now() - started };
  }
}

/** 구독 목록에서 채널·서버 수를 셉니다(웹훅이 붙은 것만). */
export function subscriptionSummary(subscriptions) {
  const rows = Array.isArray(subscriptions) ? subscriptions.filter((row) => row && row.webhookId) : [];
  const guilds = new Set(rows.map((row) => String(row.guildId || "")));
  guilds.delete("");
  return { channels: rows.length, guilds: guilds.size };
}

/**
 * 지금 상태를 모읍니다. 모든 검사는 실패해도 던지지 않고 ok:false 로 남깁니다.
 * @returns {Promise<object>}
 */
export async function collectHealth({ env, fetchImpl = fetch, now = Date.now() } = {}) {
  const kv = env && env.STELNOTE_KV;
  const kvCheck = kv
    ? await timed(async () => {
        const ready = await kv.get(KEY.ready);
        const subs = await readSubscriptionIndex(kv);
        return { ready: Boolean(ready), ...subscriptionSummary(subs) };
      })
    : { ok: false, error: "저장소가 연결되지 않았어요", ms: 0, value: null };

  const [statusCheck, noticeCheck] = await Promise.all([
    timed(() => getStatus(env, { fetchImpl })),
    timed(() => getNotices(env, { limit: 1 }, { fetchImpl })),
  ]);

  let lastWatch = null;
  if (kv) {
    try {
      lastWatch = await kv.get(KEY.lastWatch, "json");
    } catch {
      lastWatch = null;
    }
  }

  const members = statusCheck.ok && Array.isArray(statusCheck.value.members) ? statusCheck.value.members : [];
  const live = members.filter((row) => row && row.status === "LIVE").length;

  return {
    now,
    kv: kvCheck,
    status: statusCheck,
    notices: noticeCheck,
    lastWatch,
    members: members.length,
    live,
  };
}

/** 대시보드에 붙일 문제 목록 — 비어 있으면 건강한 상태입니다. */
export function problemsOf(health) {
  const problems = [];
  if (!health.kv.ok) problems.push("저장소(KV)를 읽지 못했어요 — 구독·스냅샷을 확인할 수 없어요.");
  if (!health.status.ok) problems.push("생방 상태 API 응답이 늦어요 — 새 생방송을 놓칠 수 있어요.");
  if (!health.notices.ok) problems.push("카페 공지 API 응답이 늦어요 — 새 공지를 놓칠 수 있어요.");
  const at = health.lastWatch && health.lastWatch.at ? Date.parse(health.lastWatch.at) : NaN;
  if (Number.isFinite(at) && health.now - at > STALE_WATCH_MS) {
    problems.push("마지막 확인이 30분 넘게 없었어요 — 크론이 멈췄는지 확인해 주세요.");
  }
  return problems;
}

function secondsText(ms) {
  const value = Number(ms) || 0;
  if (value < 1000) return `${value}ms`;
  return `${(value / 1000).toFixed(2)}초`;
}

function lastWatchLine(health) {
  const at = health.lastWatch && health.lastWatch.at ? health.lastWatch.at : "";
  const ago = timeAgo(at, health.now);
  if (!ago) return "아직 기록이 없어요";
  return `${ago} (${timeFull(at)})`;
}

/** 제보 버튼 한 줄. */
export function reportButtonRow() {
  return {
    type: 1,
    components: [
      {
        type: 2,
        style: 2,
        custom_id: REPORT_BUTTON_ID,
        label: "📩 개발자에게 제보하기",
      },
    ],
  };
}

/** /대시보드 임베드 — 문제가 있으면 버튼이 붙은 경고 카드가 됩니다. */
export function dashboardEmbed(health) {
  const problems = problemsOf(health);
  const healthy = problems.length === 0;
  const subs = (health.kv.ok && health.kv.value) || { channels: 0, guilds: 0 };

  const watchLine = health.status.ok
    ? `${numberText(health.members)}명 감시 중 · 지금 생방 ${numberText(health.live)}명`
    : "생방 상태를 못 읽었어요";
  const noticeLine = health.notices.ok
    ? `카페 공지 정상 · 응답 ${secondsText(health.notices.ms)}`
    : "카페 공지를 못 읽었어요";
  const kvLine = health.kv.ok ? `정상 · 응답 ${secondsText(health.kv.ms)}` : "읽지 못했어요";

  const fields = [
    {
      name: "📡 카페 공지 · 생방송 감시",
      value: `${noticeLine}\n${watchLine}`,
      inline: false,
    },
    {
      name: "📮 알림 채널",
      value: health.kv.ok
        ? `**${numberText(subs.channels)}곳** · 서버 ${numberText(subs.guilds)}곳`
        : "확인하지 못했어요",
      inline: true,
    },
    { name: "🗄 저장소 (KV)", value: kvLine, inline: true },
    { name: "🕒 마지막 확인", value: lastWatchLine(health), inline: false },
  ];

  if (healthy) {
    return {
      title: "🟢 스텔노트 알림 봇은 건강해요!",
      description: "카페 공지와 생방송을 실시간으로 감시하고 있어요.",
      color: COLOR.ok,
      fields,
      footer: FOOTER,
    };
  }

  return {
    title: "⚠️ 일부 상태 확인에 지연이 있어요",
    description: [
      "지금 이런 부분이 평소와 달라요.",
      "",
      ...problems.map((line) => `· ${line}`),
      "",
      "잠시 뒤 다시 눌러 보고, 계속 이러면 아래 버튼으로 알려 주세요.",
    ].join("\n"),
    color: COLOR.warn,
    fields,
    footer: FOOTER,
  };
}

/** 대시보드 응답 묶음 — 카드와(문제가 있을 때만) 제보 버튼. */
export function dashboardPayload(health) {
  const embed = dashboardEmbed(health);
  const healthy = problemsOf(health).length === 0;
  return {
    embeds: [embed],
    components: healthy ? [] : [reportButtonRow()],
  };
}
