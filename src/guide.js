// 100번: 서버장 3단계 온보딩 웹 카드 — `GET /guide`
//   모던 프로 다크(Vercel · Linear · Raycast 결) 세팅 가이드 한 장.
//   공개 페이지이므로 운영 사정(한도·인증)은 적지 않고, 실제 명령어 이름과 순서만 담습니다.

import { APP_NAME, APP_NAME_EN, DISCLAIMER, GUIDE_URL, INVITE_URL, LOGO_URL, SITE_URL, SOURCE_URL } from "./config.js";
import { htmlHeaders } from "./security.js";

const STYLE = `
:root{
  color-scheme:dark;
  --bg:#09090b;--panel:#0c0c10;--panel-2:#121218;
  --line:rgba(255,255,255,.08);--line-2:rgba(255,255,255,.05);--line-hi:rgba(255,255,255,.18);
  --fg:#ededf0;--dim:#a1a1aa;--mute:#71717a;--accent:#a9e5ff;--ok:#3ecf8e;
  --r:16px;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,"Liberation Mono",monospace;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI","Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR","Noto Sans CJK KR",system-ui,sans-serif;
}
*,*::before,*::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-behavior:smooth;scrollbar-color:rgba(255,255,255,.16) transparent}
html,body{margin:0;padding:0}
body{background:var(--bg);color:var(--fg);font-family:var(--sans);font-size:15px;line-height:1.68;letter-spacing:-.011em;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;word-break:keep-all;overflow-wrap:break-word;overflow-x:hidden}
::selection{background:rgba(169,229,255,.22);color:#fff}
a{color:inherit;text-decoration:none}
h1,h2,p,dl,dd,dt{margin:0}
ul{margin:0;padding:0;list-style:none}
code{font-family:var(--mono);font-variant-numeric:tabular-nums}
:focus-visible{outline:1px solid rgba(255,255,255,.55);outline-offset:2px;border-radius:6px}
.mono{font-family:var(--mono);font-variant-numeric:tabular-nums;letter-spacing:0}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}*,*::before,*::after{transition:none!important;animation:none!important}}

/* backdrop — deep zinc black, hairline grid, one faint ambient light in the star color */
.backdrop{position:fixed;inset:0;z-index:0;pointer-events:none}
.backdrop::before{content:"";position:absolute;inset:0;background-image:linear-gradient(to right,rgba(255,255,255,.05) 1px,transparent 1px),linear-gradient(to bottom,rgba(255,255,255,.05) 1px,transparent 1px);background-size:64px 64px;-webkit-mask-image:radial-gradient(ellipse 85% 55% at 50% 0%,#000 18%,transparent 78%);mask-image:radial-gradient(ellipse 85% 55% at 50% 0%,#000 18%,transparent 78%)}
.backdrop::after{content:"";position:absolute;inset:0;background:radial-gradient(760px 360px at 50% -90px,rgba(169,229,255,.09),transparent 70%)}

/* top bar */
.nav{position:sticky;top:0;z-index:20;border-bottom:1px solid var(--line);background:rgba(9,9,11,.78);-webkit-backdrop-filter:saturate(140%) blur(14px);backdrop-filter:saturate(140%) blur(14px)}
.nav-in{max-width:1080px;margin:0 auto;padding:0 24px;height:56px;display:flex;align-items:center;justify-content:space-between;gap:16px}
.brand{display:flex;align-items:center;gap:10px;min-width:0}
.brand img{width:28px;height:28px;border-radius:8px;border:1px solid var(--line);box-shadow:0 0 24px rgba(169,229,255,.16)}
.brand-name{font-size:14px;font-weight:600;letter-spacing:-.01em;white-space:nowrap}
.brand-tag{font-size:10px;letter-spacing:.14em;color:var(--mute);padding-left:10px;border-left:1px solid var(--line);white-space:nowrap}
.nav-links{display:flex;align-items:center;gap:2px}
.nav-links a{font-size:12.5px;color:var(--dim);padding:7px 10px;border-radius:8px;transition:color .15s,background .15s;white-space:nowrap}
.nav-links a:hover{color:var(--fg);background:rgba(255,255,255,.05)}

main,footer{position:relative;z-index:1}
main{max-width:1080px;margin:0 auto;padding:0 24px 56px}

/* hero */
.hero{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,.7fr);gap:44px;align-items:end;padding:72px 0 48px}
.eyebrow{display:inline-flex;align-items:center;gap:8px;font-family:var(--mono);font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--dim);padding:6px 11px;border:1px solid var(--line);border-radius:999px;background:rgba(255,255,255,.02)}
.eyebrow i{width:6px;height:6px;border-radius:50%;background:var(--accent);box-shadow:0 0 10px rgba(169,229,255,.8)}
h1{margin:22px 0 0;font-size:clamp(2rem,4.4vw,3.35rem);line-height:1.1;letter-spacing:-.035em;font-weight:700}
.lead{margin-top:16px;max-width:48ch;color:var(--dim);font-size:15.5px;line-height:1.7}
.cta{display:flex;flex-wrap:wrap;gap:10px;margin-top:28px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:0 18px;border-radius:10px;font-size:14px;font-weight:600;letter-spacing:-.01em;transition:background .15s,border-color .15s,color .15s,transform .1s;white-space:nowrap}
.btn:active{transform:translateY(1px)}
.btn svg{width:14px;height:14px;flex:none}
.btn-solid{background:#fafafa;color:#09090b;border:1px solid #fafafa}
.btn-solid:hover{background:#e4e4e7;border-color:#e4e4e7}
.btn-line{color:var(--fg);border:1px solid var(--line);background:rgba(255,255,255,.02)}
.btn-line:hover{border-color:var(--line-hi);background:rgba(255,255,255,.05)}

/* hero step index */
.index{border:1px solid var(--line);border-radius:var(--r);background:linear-gradient(180deg,rgba(255,255,255,.03),rgba(255,255,255,.012));overflow:hidden}
.index-head{display:flex;align-items:center;justify-content:space-between;padding:11px 16px;border-bottom:1px solid var(--line);font-family:var(--mono);font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:var(--mute)}
.index a{display:grid;grid-template-columns:auto 1fr auto;gap:12px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--line-2);transition:background .15s}
.index a:last-child{border-bottom:0}
.index a:hover{background:rgba(255,255,255,.04)}
.index .n{font-family:var(--mono);font-size:10.5px;letter-spacing:.06em;color:var(--accent)}
.index .t{display:block;font-size:13px;font-weight:600;line-height:1.4}
.index .d{display:block;font-size:11.5px;color:var(--mute);margin-top:2px;line-height:1.4}
.index .go{color:var(--mute);font-size:12px;transition:transform .15s,color .15s}
.index a:hover .go{color:var(--fg);transform:translateX(2px)}

/* steps */
.steps{display:flex;flex-direction:column;gap:18px}
.step{position:relative;background:var(--panel);border:1px solid var(--line);border-radius:var(--r);padding:26px 30px 30px;scroll-margin-top:76px;transition:border-color .2s}
.step:hover{border-color:rgba(255,255,255,.14)}
.step::before{content:"";position:absolute;left:24px;right:24px;top:-1px;height:1px;background:linear-gradient(90deg,transparent,rgba(255,255,255,.16),transparent)}
.step-top{display:flex;align-items:center;gap:12px;margin-bottom:14px}
.step-badge{font-family:var(--mono);font-size:10px;font-weight:600;letter-spacing:.14em;color:var(--accent);padding:5px 9px;border:1px solid rgba(169,229,255,.22);background:rgba(169,229,255,.06);border-radius:7px;white-space:nowrap}
.step-line{flex:1;height:1px;background:var(--line-2)}
.step-of{font-family:var(--mono);font-size:10px;letter-spacing:.1em;color:var(--mute);white-space:nowrap}
.step h2{font-size:1.32rem;line-height:1.45;letter-spacing:-.02em;font-weight:700}
.desc{margin-top:10px;color:var(--dim);font-size:14.5px;line-height:1.7;max-width:66ch}
.desc b{color:var(--fg);font-weight:600}
.cta+.desc{margin-top:16px}
.step .cta{margin-top:18px}

/* inline command chip */
.cmd{display:inline-block;font-family:var(--mono);font-size:.86em;line-height:1.5;color:#fafafa;background:rgba(255,255,255,.065);border:1px solid rgba(255,255,255,.09);padding:1px 7px;border-radius:6px;white-space:nowrap;word-break:keep-all}
.step h2 .cmd{font-size:.8em;padding:1px 8px;vertical-align:1px;font-weight:600}

/* command block */
.cmd-block{display:flex;align-items:center;gap:8px;margin:14px 0;padding:0 6px 0 0;background:#0a0a0d;border:1px solid var(--line);border-radius:11px;min-height:46px}
.cmd-block .prompt{flex:none;padding-left:14px;font-family:var(--mono);font-size:13px;color:var(--accent);opacity:.85;user-select:none}
.cmd-block code{flex:1;min-width:0;overflow-x:auto;white-space:nowrap;padding:12px 0;font-size:13px;color:#f4f4f5;scrollbar-width:none}
.cmd-block code::-webkit-scrollbar{display:none}
.copy{flex:none;font-family:var(--mono);font-size:10px;letter-spacing:.1em;color:var(--dim);padding:7px 9px;border:1px solid var(--line);border-radius:7px;background:rgba(255,255,255,.03);cursor:pointer;-webkit-appearance:none;appearance:none;transition:color .15s,border-color .15s,background .15s}
.copy:hover{color:var(--fg);border-color:var(--line-hi);background:rgba(255,255,255,.06)}
.copy.ok{color:var(--ok);border-color:rgba(62,207,142,.35)}

/* permissions */
.perms{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:16px}
.perms li{display:flex;flex-direction:column;gap:4px;padding:12px 13px;border:1px solid var(--line);border-radius:10px;background:rgba(255,255,255,.02)}
.perms .ko{font-size:13.5px;font-weight:600;line-height:1.4}
.perms .id{font-family:var(--mono);font-size:9.5px;letter-spacing:.03em;color:var(--mute);overflow-wrap:anywhere;line-height:1.4}

/* option list */
.opts{margin-top:16px;border:1px solid var(--line);border-radius:12px;background:rgba(255,255,255,.015);overflow:hidden}
.opt{display:grid;grid-template-columns:190px minmax(0,1fr);gap:4px 16px;align-items:baseline;padding:12px 16px;border-bottom:1px solid var(--line-2)}
.opt:last-child{border-bottom:0}
.opt dt{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.opt dt code{font-size:12.5px;color:#fafafa;background:rgba(255,255,255,.065);border:1px solid rgba(255,255,255,.09);padding:1px 7px;border-radius:6px}
.tag{font-family:var(--mono);font-size:9.5px;letter-spacing:.04em;padding:2px 6px;border-radius:5px;border:1px solid var(--line);color:var(--mute);line-height:1.4}
.tag.req{color:var(--fg);border-color:rgba(255,255,255,.18);background:rgba(255,255,255,.06)}
.opt dd{color:var(--dim);font-size:13.5px;line-height:1.65}
.opt dd b{color:var(--fg);font-weight:600}

/* tip */
.tip{display:flex;align-items:baseline;gap:10px;margin-top:14px;padding:11px 14px;border:1px solid var(--line);border-radius:10px;background:rgba(255,255,255,.02);font-size:13px;line-height:1.65;color:var(--dim)}
.tip .k{flex:none;font-family:var(--mono);font-size:9.5px;letter-spacing:.12em;color:var(--mute);border:1px solid var(--line);padding:1px 6px;border-radius:5px}

/* done */
.done{display:flex;align-items:center;gap:12px;margin-top:18px;padding:14px 16px;border:1px solid rgba(62,207,142,.24);border-radius:12px;background:rgba(62,207,142,.055);font-size:14px;font-weight:600;line-height:1.55;color:#e9f9f0}
.done .dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--ok);box-shadow:0 0 0 4px rgba(62,207,142,.14)}

/* more commands */
.more{margin-top:56px}
.sec-head{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;margin-bottom:16px}
.kicker{display:block;font-family:var(--mono);font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:var(--mute);margin-bottom:6px}
.more h2{font-size:1.25rem;letter-spacing:-.02em;font-weight:700;line-height:1.3}
.sec-count{font-family:var(--mono);font-size:10px;letter-spacing:.1em;color:var(--mute);white-space:nowrap;padding-bottom:3px}
.cmd-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:1px;background:var(--line);border:1px solid var(--line);border-radius:14px;overflow:hidden}
.cell{display:flex;flex-direction:column;gap:4px;padding:15px 16px;background:var(--panel);transition:background .15s}
.cell:hover{background:var(--panel-2)}
.cell code{font-size:12.5px;color:#fafafa;font-weight:500;line-height:1.5}
.cell span{font-size:12.5px;color:var(--dim);line-height:1.5}

/* footer */
footer{margin-top:64px;border-top:1px solid var(--line)}
.foot{max-width:1080px;margin:0 auto;padding:24px 24px 40px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 24px}
.disclaimer{font-size:12px;color:var(--mute);line-height:1.6;max-width:62ch}
.foot-links{display:flex;flex-wrap:wrap;gap:4px 18px;font-size:12.5px;color:var(--dim)}
.foot-links a{transition:color .15s}
.foot-links a:hover{color:var(--fg)}

/* responsive */
@media (max-width:900px){
  .hero{grid-template-columns:1fr;gap:28px;padding:48px 0 32px;align-items:start}
  .perms{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media (max-width:640px){
  .nav-in{padding:0 18px;height:52px}
  .brand-tag{display:none}
  main{padding:0 18px 48px}
  .hero{padding:36px 0 26px;gap:24px}
  h1{font-size:2rem}
  .lead{font-size:14.5px}
  .cta .btn{flex:1 1 100%;min-height:50px}
  .step{padding:20px 18px 22px;border-radius:14px}
  .step::before{left:16px;right:16px}
  .step h2{font-size:1.12rem}
  .desc{font-size:14px}
  .cmd-block .prompt{padding-left:12px}
  .cmd-block code{font-size:12px}
  .opt{grid-template-columns:1fr;gap:3px;padding:11px 14px}
  .cmd-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .cell{padding:13px 14px}
  .more{margin-top:40px}
  .foot{padding:20px 18px 32px;flex-direction:column;align-items:flex-start}
  footer{margin-top:44px}
}
`;

function escapeHtml(value) {
  return String(value == null ? "" : value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const ARROW_SVG = `<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 8h10M9 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function cmdBlock(command) {
  const safe = escapeHtml(command);
  return `<div class="cmd-block"><span class="prompt" aria-hidden="true">›</span><code>${safe}</code><button class="copy" type="button" data-copy="${safe}" aria-label="명령어 복사">COPY</button></div>`;
}

/** 모던 프로 다크 3단계 세팅 가이드 페이지. */
export function guidePage() {
  const title = `${APP_NAME} · 3단계 세팅 가이드`;
  const html = `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#09090b">
<meta name="description" content="${escapeHtml(APP_NAME)}을 서버에 처음 들인 분을 위한 3단계 세팅 가이드">
<title>${escapeHtml(title)}</title>
<link rel="canonical" href="${escapeHtml(GUIDE_URL)}">
<style>${STYLE}</style>
</head>
<body>
<div class="backdrop" aria-hidden="true"></div>

<header class="nav">
<div class="nav-in">
<a class="brand" href="/">
<img src="${escapeHtml(LOGO_URL)}" alt="${escapeHtml(APP_NAME)} 로고" width="28" height="28">
<span class="brand-name">${escapeHtml(APP_NAME)}</span>
<span class="brand-tag mono">${escapeHtml(APP_NAME_EN.toUpperCase())}</span>
</a>
<nav class="nav-links" aria-label="바로가기">
<a href="/">봇 소개</a>
<a href="${escapeHtml(SITE_URL)}" target="_blank" rel="noopener">스텔 노트</a>
</nav>
</div>
</header>

<main>
<section class="hero">
<div class="hero-copy">
<span class="eyebrow mono"><i aria-hidden="true"></i>Setup Guide · 3 Steps</span>
<h1>스텔노트 알림,<br>3단계 세팅 가이드</h1>
<p class="lead">처음 초대한 서버장님도 1분이면 끝나요. 봇 초대부터 알림 채널 설정, 테스트까지 위에서부터 차례로 따라와 주세요.</p>
<div class="cta">
<a class="btn btn-solid" href="${escapeHtml(INVITE_URL)}" target="_blank" rel="noopener">봇 초대하기${ARROW_SVG}</a>
<a class="btn btn-line" href="#step-01">가이드 따라가기</a>
</div>
</div>
<aside class="index" aria-label="단계 바로가기">
<div class="index-head mono"><span>Steps</span><span>3</span></div>
<a href="#step-01"><span class="n">01</span><span><span class="t">봇 초대 &amp; 권한 확인</span><span class="d">초대 링크 · 필수 권한 4가지</span></span><span class="go" aria-hidden="true">→</span></a>
<a href="#step-02"><span class="n">02</span><span><span class="t">알림 채널 설정</span><span class="d">/공지 설정 옵션 한눈에</span></span><span class="go" aria-hidden="true">→</span></a>
<a href="#step-03"><span class="n">03</span><span><span class="t">테스트 &amp; 봇 소식</span><span class="d">/공지 테스트 · /봇 공지받기</span></span><span class="go" aria-hidden="true">→</span></a>
</aside>
</section>

<div class="steps">
<section class="step" id="step-01" aria-labelledby="step-01-title">
<div class="step-top"><span class="step-badge mono">STEP 01</span><span class="step-line" aria-hidden="true"></span><span class="step-of mono">01 / 03</span></div>
<h2 id="step-01-title">봇 초대 &amp; 권한 확인</h2>
<p class="desc">아래 버튼을 눌러 봇을 서버에 초대하세요. 필요한 권한 4가지가 초대 링크에 함께 들어 있어요.</p>
<ul class="perms" aria-label="필수 권한 4가지">
<li><span class="ko">웹훅 관리</span><span class="id">MANAGE_WEBHOOKS</span></li>
<li><span class="ko">채널 보기</span><span class="id">VIEW_CHANNEL</span></li>
<li><span class="ko">메시지 보내기</span><span class="id">SEND_MESSAGES</span></li>
<li><span class="ko">링크 임베드</span><span class="id">EMBED_LINKS</span></li>
</ul>
<div class="cta">
<a class="btn btn-solid" href="${escapeHtml(INVITE_URL)}" target="_blank" rel="noopener">봇 초대하기${ARROW_SVG}</a>
</div>
<p class="desc">초대한 뒤 <b>서버 설정 → 역할 → ${escapeHtml(APP_NAME)}</b> 에서 위 권한이 켜져 있는지 확인해 주세요. 알림 받을 채널을 비공개로 두셨다면 그 채널 권한에서 봇도 볼 수 있게 허용해 주세요.</p>
</section>

<section class="step" id="step-02" aria-labelledby="step-02-title">
<div class="step-top"><span class="step-badge mono">STEP 02</span><span class="step-line" aria-hidden="true"></span><span class="step-of mono">02 / 03</span></div>
<h2 id="step-02-title"><code class="cmd">/공지 설정</code>으로 알림 채널 고르기</h2>
<p class="desc">서버 채팅창에 <code class="cmd">/공지 설정</code> 을 입력하고 알림 받을 채널을 골라요. 예를 들어 이렇게 써도 돼요.</p>
${cmdBlock("/공지 설정 채널:#스텔공지 종류:전체")}
<dl class="opts">
<div class="opt"><dt><code>채널</code><span class="tag req">필수</span></dt><dd>알림을 받을 텍스트·공지 채널. 봇이 이 채널에 전용 웹훅을 스스로 만들어요.</dd></div>
<div class="opt"><dt><code>멤버</code><span class="tag">선택</span></dt><dd>특정 멤버 글만 받고 싶을 때. <code>전체 (모든 멤버)</code> 를 고르면 14명 전체, 멤버를 고르면 그 멤버 글만 받아요. 처음 설정할 때 비우면 전체이고, 다시 설정할 때 비우면 기존 멤버 설정을 유지해요.</dd></div>
<div class="opt"><dt><code>종류</code><span class="tag">선택</span></dt><dd>전체 (방송 시작 + 카페 공지) · 카페 공지만 · 방송 시작만 · 공식 공지 (스텔라이브) · 카페 공지 + 공식 공지 · 전체 + 공식 공지 — 스텔라이브 공식 공지사항 게시판은 공식 공지를 고른 경우에만 따로 옵니다.</dd></div>
<div class="opt"><dt><code>중요만</code><span class="tag">선택</span></dt><dd>휴방·시간변경처럼 제목에 표시가 붙은 글만</dd></div>
<div class="opt"><dt><code>멘션</code><span class="tag">선택</span></dt><dd>알림과 함께 ping 할 대상 (@everyone · @here · 서버장 · 원하는 역할)</dd></div>
<div class="opt"><dt><code>무음</code><span class="tag">선택</span></dt><dd>끄기(기본) · 카페 공지만 무음 · 전체 무음 (카페+생방) — 알림 소리·푸시 없이 조용히 받아요</dd></div>
</dl>
<div class="tip"><span class="k">TIP</span><span>설정은 <code class="cmd">/공지 목록</code> 으로 확인하고 <code class="cmd">/공지 해제</code> 로 끌 수 있어요.</span></div>
</section>

<section class="step" id="step-03" aria-labelledby="step-03-title">
<div class="step-top"><span class="step-badge mono">STEP 03</span><span class="step-line" aria-hidden="true"></span><span class="step-of mono">03 / 03</span></div>
<h2 id="step-03-title"><code class="cmd">/공지 테스트</code> 와 <code class="cmd">/봇 공지받기</code></h2>
<p class="desc">2단계에서 고른 채널에 예시 알림을 한 번 보내 봐요. 알림이 도착하면 세팅 성공이에요!</p>
${cmdBlock("/공지 테스트")}
<p class="desc">봇 업데이트·점검 소식도 받고 싶다면 서버 관리자가 <code class="cmd">/봇 공지받기</code> 를 켜 주세요.</p>
${cmdBlock("/봇 공지받기 수신:받기")}
<p class="desc"><code class="cmd">채널</code> 을 비우면 지금 명령을 입력한 채널로 받아요. 받기 싫어지면 <code class="cmd">/봇 공지받기 수신:받지 않기</code> 로 끌 수 있어요.</p>
<div class="done"><span class="dot" aria-hidden="true"></span><span>🎉 다 됐어요! 이제 새 카페 글과 생방송 시작을 자동으로 받아요.</span></div>
</section>
</div>

<section class="more" aria-labelledby="more-title">
<div class="sec-head">
<div><span class="kicker mono">Commands</span><h2 id="more-title">자주 쓰는 명령어</h2></div>
<span class="sec-count mono">7 COMMANDS</span>
</div>
<div class="cmd-grid">
<div class="cell"><code>/상태</code><span>생방·휴방 한눈에</span></div>
<div class="cell"><code>/공지 보기</code><span>최신 카페 공지</span></div>
<div class="cell"><code>/대시보드</code><span>봇 상태 확인</span></div>
<div class="cell"><code>/제보</code><span>버그·건의 보내기</span></div>
<div class="cell"><code>/제보확인</code><span>내 제보 처리 상태</span></div>
<div class="cell"><code>/도움말</code><span>명령어 안내</span></div>
<div class="cell"><code>/공지 목록</code><span>알림 설정 확인</span></div>
</div>
</section>
</main>

<footer>
<div class="foot">
<p class="disclaimer">${escapeHtml(DISCLAIMER)}</p>
<nav class="foot-links" aria-label="바로가기">
<a href="/">봇 소개</a>
<a href="${escapeHtml(SITE_URL)}" target="_blank" rel="noopener">스텔 노트</a>
<a href="${escapeHtml(SOURCE_URL)}" target="_blank" rel="noopener">소스</a>
<a href="https://yongji.is-a.dev/bots/" target="_blank" rel="noopener">봇 안내</a>
<a href="https://yongji.is-a.dev/privacy/" target="_blank" rel="noopener">개인정보</a>
<a href="mailto:stelnote@yongji.is-a.dev">stelnote@yongji.is-a.dev</a>
</nav>
</div>
</footer>

<script>
(function(){
  var buttons=document.querySelectorAll(".copy[data-copy]");
  if(!buttons.length)return;
  function fallback(text,button){
    var area=document.createElement("textarea");
    area.value=text;area.setAttribute("readonly","");
    area.style.position="fixed";area.style.opacity="0";
    document.body.appendChild(area);area.select();
    try{document.execCommand("copy");mark(button);}catch(error){}
    document.body.removeChild(area);
  }
  function mark(button){
    var label=button.textContent;
    button.textContent="COPIED";button.classList.add("ok");
    setTimeout(function(){button.textContent=label;button.classList.remove("ok");},1400);
  }
  for(var i=0;i<buttons.length;i++){
    (function(button){
      button.addEventListener("click",function(){
        var text=button.getAttribute("data-copy")||"";
        if(navigator.clipboard&&navigator.clipboard.writeText){
          navigator.clipboard.writeText(text).then(function(){mark(button);},function(){fallback(text,button);});
        }else{fallback(text,button);}
      });
    })(buttons[i]);
  }
})();
</script>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: htmlHeaders({
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=300",
    }),
  });
}
