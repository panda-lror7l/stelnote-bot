// 100번: 서버장 3단계 온보딩 웹 카드 — `GET /guide`
//   모바일에서 바로 따라 할 수 있는 세팅 가이드 한 장. 공개 페이지이므로
//   운영 사정(한도·인증)은 적지 않고, 실제 명령어 이름과 순서만 담습니다.

import { APP_NAME, APP_NAME_EN, DISCLAIMER, GUIDE_URL, INVITE_URL, LOGO_URL, SITE_URL, SOURCE_URL } from "./config.js";

const STYLE = `
:root{color-scheme:dark;--bg:#0c0f14;--card:#151a23;--card2:#1a202b;--line:#26303d;--text:#e8ecf2;--muted:#9aa6b6;--accent:#a9e5ff;--accent2:#8ab4f8;--ok:#57f287}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:system-ui,-apple-system,"Apple SD Gothic Neo","Noto Sans KR","Segoe UI",sans-serif;background:radial-gradient(1200px 500px at 50% -180px,#1d3348 0%,var(--bg) 60%);color:var(--text);line-height:1.65;-webkit-text-size-adjust:100%}
main{max-width:640px;margin:0 auto;padding:28px 18px 56px}
header{text-align:center;padding:8px 0 6px}
header img{width:64px;height:64px;border-radius:18px;box-shadow:0 8px 28px rgba(0,0,0,.45)}
h1{font-size:1.55rem;line-height:1.3;margin:14px 0 6px;letter-spacing:-.02em}
.sub{color:var(--muted);font-size:.98rem;margin:0}
.progress{display:flex;gap:8px;justify-content:center;margin:18px 0 4px;flex-wrap:wrap}
.progress span{font-size:.8rem;padding:6px 12px;border-radius:999px;background:var(--card2);border:1px solid var(--line);color:var(--accent)}
.step{background:var(--card);border:1px solid var(--line);border-radius:20px;padding:20px 18px 18px;margin:16px 0;box-shadow:0 10px 30px rgba(0,0,0,.22)}
.step-head{display:flex;align-items:center;gap:12px;margin-bottom:10px}
.badge{flex:0 0 auto;width:38px;height:38px;border-radius:12px;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:1.05rem;color:#0b1622;background:linear-gradient(135deg,#a9e5ff,#8ab4f8)}
.step h2{font-size:1.15rem;margin:0;letter-spacing:-.01em}
.step p{margin:8px 0;color:#d7dee8;font-size:.97rem}
.cmd{display:inline-block;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#0d131b;border:1px solid #2a3646;color:var(--accent);padding:2px 7px;border-radius:7px;font-size:.92em;white-space:nowrap}
.cmds{display:block;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;background:#0d131b;border:1px solid #2a3646;color:var(--accent);padding:12px 14px;border-radius:12px;font-size:.95rem;margin:10px 0;overflow-x:auto;white-space:nowrap}
.btn{display:flex;align-items:center;justify-content:center;gap:8px;min-height:52px;padding:12px 18px;margin:14px 0 6px;border-radius:14px;background:linear-gradient(135deg,#5865f2,#4752c4);color:#fff;font-weight:700;font-size:1.02rem;text-decoration:none;box-shadow:0 8px 22px rgba(88,101,242,.35)}
.btn:active{transform:scale(.99)}
.opt{margin:8px 0;padding:10px 12px;border-radius:12px;background:var(--card2);border:1px solid var(--line);font-size:.94rem}
.opt b{color:var(--accent)}
.tip{margin:12px 0 0;padding:10px 12px;border-radius:12px;background:#11241c;border:1px solid #1f4634;color:#c8f7dc;font-size:.9rem}
.done{margin:16px 0 0;padding:14px 16px;border-radius:16px;background:linear-gradient(135deg,#173a2a,#123024);border:1px solid #235c42;color:#d8ffe8;font-weight:700;text-align:center}
.more{margin-top:22px}
.more h2{font-size:1.05rem;margin:0 0 10px;color:var(--muted);font-weight:600}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.grid div{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px 12px;font-size:.9rem}
.grid code{color:var(--accent);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
footer{margin-top:26px;text-align:center;color:var(--muted);font-size:.82rem}
footer a{color:var(--accent2);text-decoration:none}
@media (max-width:360px){.grid{grid-template-columns:1fr}}
`;

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 모바일 친화적 3단계 세팅 가이드 페이지. */
export function guidePage() {
  const title = `${APP_NAME} · 3단계 세팅 가이드`;
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#0c0f14">
<meta name="description" content="${escapeHtml(APP_NAME)}을 서버에 처음 들인 분을 위한 3단계 세팅 가이드">
<title>${escapeHtml(title)}</title>
<link rel="canonical" href="${escapeHtml(GUIDE_URL)}">
<style>${STYLE}</style>
</head>
<body>
<main>
<header>
<img src="${escapeHtml(LOGO_URL)}" alt="${escapeHtml(APP_NAME)} 로고" width="64" height="64">
<h1>${escapeHtml(APP_NAME)}<br>3단계 세팅 가이드</h1>
<p class="sub">처음 초대한 서버장님도 1분이면 끝나요. 위에서부터 차례로 따라와 주세요.</p>
<div class="progress"><span>1 초대</span><span>2 알림 설정</span><span>3 테스트</span></div>
</header>

<section class="step">
<div class="step-head"><div class="badge">1</div><h2>봇 초대 &amp; 권한 확인</h2></div>
<p>아래 버튼을 눌러 봇을 서버에 초대하세요. 필요한 권한 4가지(<b>웹훅 관리 · 채널 보기 · 메시지 보내기 · 링크 임베드</b>)가 초대 링크에 함께 들어 있어요.</p>
<a class="btn" href="${escapeHtml(INVITE_URL)}" target="_blank" rel="noopener">➕ 봇 초대하기</a>
<p>초대한 뒤 <b>서버 설정 → 역할 → ${escapeHtml(APP_NAME)}</b> 에서 위 권한이 켜져 있는지 확인해 주세요. 알림 받을 채널을 비공개로 두셨다면 그 채널 권한에서 봇도 볼 수 있게 허용해 주세요.</p>
</section>

<section class="step">
<div class="step-head"><div class="badge">2</div><h2><code class="cmd">/공지 설정</code> 으로 알림 채널 고르기</h2></div>
<p>서버 채팅창에 <code class="cmd">/공지 설정</code> 을 입력하고 알림 받을 채널을 골라요. 예를 들어 이렇게 써도 돼요.</p>
<div class="cmds">/공지 설정 채널:#스텔공지 종류:전체</div>
<div class="opt"><b>채널</b> (필수) — 알림을 받을 텍스트·공지 채널. 봇이 이 채널에 전용 웹훅을 스스로 만들어요.</div>
<div class="opt"><b>멤버</b> (선택) — 특정 멤버 글만 받고 싶을 때. 비우면 14명 전체.</div>
<div class="opt"><b>종류</b> (선택) — 전체 (방송 시작 + 카페 공지) · 카페 공지만 · 방송 시작만</div>
<div class="opt"><b>중요만</b> (선택) — 휴방·시간변경처럼 제목에 표시가 붙은 글만</div>
<div class="opt"><b>멘션</b> (선택) — 알림과 함께 ping 할 대상 (@everyone · @here · 서버장 · 원하는 역할)</div>
<p class="tip">설정은 <code class="cmd">/공지 목록</code> 으로 확인하고 <code class="cmd">/공지 해제</code> 로 끌 수 있어요.</p>
</section>

<section class="step">
<div class="step-head"><div class="badge">3</div><h2><code class="cmd">/공지 테스트</code> 와 <code class="cmd">/봇 공지받기</code></h2></div>
<p>2단계에서 고른 채널에 예시 알림을 한 번 보내 봐요. 알림이 도착하면 세팅 성공이에요!</p>
<div class="cmds">/공지 테스트</div>
<p>봇 업데이트·점검 소식도 받고 싶다면 서버 관리자가 <code class="cmd">/봇 공지받기</code> 를 켜 주세요.</p>
<div class="cmds">/봇 공지받기 수신:받기</div>
<p><code class="cmd">채널</code> 을 비우면 지금 명령을 입력한 채널로 받아요. 받기 싫어지면 <code class="cmd">/봇 공지받기 수신:받지 않기</code> 로 끌 수 있어요.</p>
<div class="done">🎉 다 됐어요! 이제 새 카페 글과 생방송 시작을 자동으로 받아요.</div>
</section>

<section class="more">
<h2>자주 쓰는 명령어</h2>
<div class="grid">
<div><code>/상태</code> 생방·휴방 한눈에</div>
<div><code>/공지 보기</code> 최신 카페 공지</div>
<div><code>/콘서트</code> 크리스마스 콘서트</div>
<div><code>/대시보드</code> 봇 상태 확인</div>
<div><code>/제보</code> 버그·건의 보내기</div>
<div><code>/제보확인</code> 내 제보 처리 상태</div>
<div><code>/도움말</code> 명령어 안내</div>
<div><code>/공지 목록</code> 알림 설정 확인</div>
</div>
</section>

<footer>
<p><a href="/">봇 소개</a> · <a href="${escapeHtml(SITE_URL)}">스텔 노트</a> · <a href="${escapeHtml(SOURCE_URL)}">소스</a></p>
<p>${escapeHtml(DISCLAIMER)}</p>
</footer>
</main>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
    },
  });
}
