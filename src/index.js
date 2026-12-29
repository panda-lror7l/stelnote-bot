// stelnote-bot — Cloudflare Worker
//   POST /interactions  디스코드 슬래시 커맨드(Ed25519 서명 검증)
//                       대시보드의 [제보] 버튼 → 모달 → 접수
//                       제보 카드의 [💬 답변하기] · 우클릭 메뉴 · /답변 → DM 답장
//   POST /api/broadcast 개인 봇의 /모든서버공지 (x-broadcast-secret 헤더)
//   GET  /api/events    개인 봇 /서버현황 2페이지 — 서버별 알림 설정·해제 기록 (같은 시크릿)
//   GET  /              봇 소개(사람이 열어 보는 페이지)
//   GET  /guide         서버장 3단계 세팅 가이드(모바일 웹 카드)
//   Cron */1 * * * *    새 카페 글·새 생방송을 웹훅으로 알림
//
// 시크릿(저장소에 두지 않고 `wrangler secret put` 으로 넣습니다)
//   DISCORD_PUBLIC_KEY      디스코드 개발자 포털의 Public Key
//   DISCORD_APP_ID          Application ID (늦게 붙이는 답을 보낼 때 씁니다)
//   DISCORD_BOT_TOKEN       Bot 토큰 (웹훅 만들 때만 씁니다)
//   BROADCAST_SECRET        /api/broadcast 를 부를 수 있는 공유 시크릿(개인 봇과 같은 값)
//   NOTION_TOKEN            /제보 를 노션 제보 표에 남기는 통합 토큰
//   NOTION_FEEDBACK_TABLE_ID  /제보 가 한 줄을 붙이는 표 블록 ID
//   REPORT_WEBHOOK_URL      /제보 카드를 보내는 운영자 채널 웹훅 주소
//   CLIP_BOT_TOKEN          자동클립 수집 봇 제보에 답장할 때 그 봇 이름으로 DM 을 보내는 토큰
// 변수
//   STELNOTE_API_BASE       기본 https://stelnote-api.stelnote.workers.dev
// 바인딩
//   STELNOTE_KV             구독·스냅샷 저장용 KV
//   STELNOTE_API            (선택) 같은 계정의 stelnote-api Worker 서비스 바인딩

import { API_BASE, APP_NAME, APP_NAME_EN, DISCLAIMER, SITE_URL, SOURCE_URL } from "./config.js";
import { InteractionType, deferred, patchOriginal, pong, reply, verifySignature } from "./discord.js";
import { commandHelp, runCommand } from "./commands.js";
import { runWatch } from "./watch.js";
import { BROADCAST_PATH, handleBroadcast } from "./broadcast.js";
import { EVENTS_PATH, handleEventsRequest } from "./events.js";
import { REPORT_BUTTON_ID, REPORT_MODAL_ID } from "./dashboard.js";
import {
  reportModal,
  reportModalSubmit,
  reportStatusButtonResponse,
  reportStatusSelectResponse,
} from "./report.js";
import { REPORT_STATUS_BUTTON_PREFIX, REPORT_STATUS_SELECT_PREFIX } from "./reportStatus.js";
import { guidePage } from "./guide.js";
import { PUBLIC_MAINTENANCE_PATH, handlePublicMaintenanceRequest } from "./maintenance.js";
import { htmlHeaders, jsonHeaders } from "./security.js";
import { HELP_PRIVACY_BUTTON_ID, helpPrivacyEmbed } from "./embeds.js";
import {
  REPLY_BUTTON_PREFIX,
  REPLY_MODAL_PREFIX,
  replyButtonResponse,
  replyMenuResponse,
  replyModalSubmit,
} from "./reply.js";
import { POV_MESSAGES, POV_PREFIX, handlePovComponent, handlePovModal } from "./pov/handler.js";

function json(body, status = 200, options = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: jsonHeaders({ "content-type": "application/json; charset=utf-8", ...options }),
  });
}

function ephemeralNote() {
  return reply({ content: "지원하지 않는 상호작용이에요.", ephemeral: true });
}

function landingPage() {
  return new Response(
    `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${APP_NAME} · ${APP_NAME_EN}</title>
<style>
:root{color-scheme:dark}
body{margin:0;padding:40px 20px;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#0f1115;color:#e6e8ec;line-height:1.65}
main{max-width:640px;margin:0 auto}
h1{font-size:1.6rem;margin:0 0 6px}
p{margin:10px 0}
small{color:#9aa3af}
code{background:#1b1f27;padding:2px 6px;border-radius:6px}
ul{padding-left:20px}
a{color:#8ab4f8}
.card{background:#151922;border:1px solid #232a36;border-radius:14px;padding:18px 20px;margin:18px 0}
</style></head><body><main>
<h1>${APP_NAME} <small>${APP_NAME_EN}</small></h1>
<p>카페 공지와 치지직 생방송을 디스코드로 전하는 비공식 봇입니다.</p>
<div class="card">
<ul>
<li><code>/공지 설정</code> — 채널·멤버·종류(카페 공지/방송 시작/공식 공지)·무음을 골라 자동 알림</li>
<li><code>/공지 테스트</code> — 설정한 채널로 예시 알림 보내 보기</li>
<li><code>/공지 보기</code> — 최신 공지 바로 확인</li>
<li><code>/공지 해제</code> · <code>/공지 목록</code> — 알림 정리</li>
<li><code>/상태</code> — 생방·방종·휴방·일정 공지</li>
<li><code>/대시보드</code> — 봇이 지금 잘 돌고 있는지 한눈에</li>
<li><code>/제보</code> · <code>/제보확인</code> — 버그·건의·문의 보내고 처리 상태 확인</li>
<li><code>/도움말</code> — 명령어와 3단계 세팅 가이드</li>
</ul>
</div>
<p><a href="/guide">📖 3단계 세팅 가이드 열기</a></p>
<p><a href="${SITE_URL}">스텔 노트 열기</a> · <a href="${SOURCE_URL}">소스</a></p>
<p><a href="https://yongji.is-a.dev/bots/">봇 안내</a> · <a href="https://yongji.is-a.dev/privacy/">개인정보</a> · <a href="mailto:stelnote@yongji.is-a.dev">stelnote@yongji.is-a.dev</a></p>
<p><small>${DISCLAIMER}</small></p>
<p><small>데이터: ${API_BASE}</small></p>
</main></body></html>`,
    { headers: htmlHeaders({ "content-type": "text/html; charset=utf-8" }) }
  );
}

async function handleInteraction(request, env, ctx) {
  const body = await request.text();
  const signature = request.headers.get("x-signature-ed25519");
  const timestamp = request.headers.get("x-signature-timestamp");

  const valid = await verifySignature({
    publicKeyHex: env.DISCORD_PUBLIC_KEY,
    signatureHex: signature,
    timestamp,
    bodyBytes: new TextEncoder().encode(body),
  });
  if (!valid) return new Response("invalid request signature", { status: 401, headers: jsonHeaders() });

  let interaction;
  try {
    interaction = JSON.parse(body);
  } catch {
    return new Response("invalid body", { status: 400, headers: jsonHeaders() });
  }

  if (interaction.type === InteractionType.PING) return json(pong());

  // 대시보드의 [📩 개발자에게 제보하기] 버튼 / 제보 카드의 [💬 답변하기] 버튼
  if (interaction.type === InteractionType.MESSAGE_COMPONENT) {
    const customId = String((interaction.data && interaction.data.custom_id) || "");
    if (customId.startsWith(`${REPLY_BUTTON_PREFIX}:`)) return json(replyButtonResponse({ interaction }));
    if (customId.startsWith(`${REPORT_STATUS_BUTTON_PREFIX}:`)) {
      return json(await reportStatusButtonResponse({ env, interaction }));
    }
    if (customId.startsWith(`${REPORT_STATUS_SELECT_PREFIX}:`)) {
      return json(await reportStatusSelectResponse({ env, interaction }));
    }
    // /도움말 의 [🔒 개인정보 안내] 버튼 — 디스코드 안에서만 보이는 짧은 요약
    if (customId === HELP_PRIVACY_BUTTON_ID) {
      return json(reply({ embeds: [helpPrivacyEmbed()], ephemeral: true }));
    }
    // /다른시점 버튼·선택 상자 — 식별자는 모두 pov: 로 시작합니다.
    if (customId.startsWith(POV_PREFIX)) {
      try {
        return json(await handlePovComponent({ env, interaction }));
      } catch {
        return json(reply({ content: "처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true }));
      }
    }
    if (customId !== REPORT_BUTTON_ID) return json(ephemeralNote());
    return json(reportModal());
  }

  // 제보 모달 제출 — /제보 와 같은 곳(노션 표·운영자 채널)으로 보냅니다.
  // 제보 답변 모달 제출 — 제보한 사람에게 DM 으로 답장을 보냅니다.
  if (interaction.type === InteractionType.MODAL_SUBMIT) {
    const customId = String((interaction.data && interaction.data.custom_id) || "");
    // /다른시점 시간 입력 창
    if (customId.startsWith(POV_PREFIX)) {
      try {
        return json(await handlePovModal({ env, interaction }));
      } catch {
        return json(reply({ content: "처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true }));
      }
    }
    const isReply = customId.startsWith(`${REPLY_MODAL_PREFIX}:`);
    if (!isReply && customId !== REPORT_MODAL_ID) return json(ephemeralNote());

    let result;
    try {
      result = isReply ? replyModalSubmit({ env, interaction }) : await reportModalSubmit({ env, interaction });
    } catch {
      result = {
        response: reply({
          content: isReply
            ? "답변을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요."
            : "제보를 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.",
          ephemeral: true,
        }),
      };
    }
    ctx.waitUntil(
      runDeferredWork({
        result,
        env,
        interaction,
        fallback: isReply ? "답변을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요." : "제보를 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.",
      })
    );
    return json((result && result.response) || deferred({ ephemeral: true }));
  }

  if (interaction.type !== InteractionType.APPLICATION_COMMAND) {
    return json(reply({ content: "지원하지 않는 상호작용이에요.", ephemeral: true }));
  }

  // 메시지 우클릭 메뉴(💬 제보 답변하기)
  if (interaction.data && Number(interaction.data.type) === 3) {
    return json(replyMenuResponse({ interaction }));
  }

  let result;
  try {
    result = await runCommand({ interaction, env });
  } catch {
    result = { response: reply({ content: "명령을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.", ephemeral: true }) };
  }

  ctx.waitUntil(
    runDeferredWork({ result, env, interaction, fallback: "처리하지 못했어요. 잠시 뒤 다시 시도해 주세요." })
  );

  return json((result && result.response) || deferred());
}

/** 늦게 붙이는 답(work)이 있으면 돌려 주고, 없으면 아무것도 하지 않습니다. */
async function runDeferredWork({ result, env, interaction, fallback }) {
  if (!result || typeof result.work !== "function") return;
  let payload;
  try {
    payload = await result.work();
  } catch {
    payload = { embeds: [], content: fallback };
  }
  await patchOriginal({
    applicationId: env.DISCORD_APP_ID,
    interactionToken: interaction.token,
    payload,
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (request.method === "GET" || request.method === "HEAD") {
      if (path === "/" || path === "/index.html") return landingPage();
      if (path === "/guide") return guidePage();
      if (path === "/health") return json({ ok: true, name: APP_NAME_EN, api: API_BASE }, 200, { public: true });
      // 공개 점검 요약 — 개인 봇 `/점검모드` 의 공개 범위(all·stelnote·clip) 잠금만 추려 줍니다(상태 페이지·stelnote-api 용).
      if (path === PUBLIC_MAINTENANCE_PATH) return handlePublicMaintenanceRequest({ request, env });
      // 개인 봇(tabi-my-bot) `/서버현황` 2페이지가 읽는 서버 변동 기록 — BROADCAST_SECRET 으로 잠급니다.
      if (path === EVENTS_PATH) return handleEventsRequest({ request, env });
      if (path === "/commands") return json({ ok: true, ...commandHelp() }, 200, { public: true });
      return json({ ok: false, error: "not_found" }, 404);
    }

    if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);

    // 개인 봇(panda#5158)의 /모든서버공지 가 부르는 곳 — 디스코드 서명 대신 공유 시크릿으로 확인합니다.
    if (path === BROADCAST_PATH) return handleBroadcast({ request, env });

    if (path !== "/" && path !== "/interactions") return json({ ok: false, error: "not_found" }, 404);

    return handleInteraction(request, env, ctx);
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(
      runWatch({ env })
        .then((result) => {
          console.log("watch", JSON.stringify(result));
        })
        .catch((error) => {
          console.error("watch failed", error && error.message ? error.message : String(error));
        })
    );
  },
};
