import assert from "node:assert/strict";
import test from "node:test";
import worker from "../src/index.js";
import { COMMANDS, runCommand } from "../src/commands.js";
import { GUIDE_URL, INVITE_URL } from "../src/config.js";
import { jsonResponse, makeFetch, makeKV, NOW } from "./helpers.js";

const ctx = () => ({ waitUntil() {}, passThroughOnException() {} });

test("GET /guide — 모바일 3단계 세팅 가이드 페이지를 200 으로 돌려준다", async () => {
  const response = await worker.fetch(new Request("https://bot.test/guide"), {}, ctx());
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/html/);
  const html = await response.text();
  assert.match(html, /name="viewport"/);
  assert.match(html, /3단계 세팅 가이드/);
  // 3단계 — 초대 → /공지 설정 → /공지 테스트 · /봇 공지받기
  assert.match(html, /1단계|>1<\/div>|봇 초대/);
  assert.match(html, /봇 초대/);
  assert.match(html, /\/공지 설정/);
  assert.match(html, /\/공지 테스트/);
  assert.match(html, /\/봇 공지받기/);
  assert.ok(html.includes(INVITE_URL.replace(/&/g, "&amp;")), "초대 링크");
  assert.match(html, /비공식/);
  // 모던 프로 다크 리디자인 — 딥 블랙 배경과 STEP 01·02·03 모노 배지
  assert.match(html, /#09090b/);
  assert.match(html, /STEP 01/);
  assert.match(html, /STEP 02/);
  assert.match(html, /STEP 03/);
  // 필수 권한 4가지
  assert.match(html, /웹훅 관리/);
  assert.match(html, /채널 보기/);
  assert.match(html, /메시지 보내기/);
  assert.match(html, /링크 임베드/);
  // 실제 명령어와 예시
  assert.match(html, /\/공지 설정 채널:#스텔공지 종류:전체/);
  assert.match(html, /\/공지 목록/);
  assert.match(html, /\/공지 해제/);
  assert.match(html, /\/봇 공지받기 수신:받기/);
  assert.match(html, /\/봇 공지받기 수신:받지 않기/);
  for (const label of ["채널", "멤버", "종류", "중요만", "멘션", "무음"]) {
    assert.ok(html.includes(`<code>${label}</code>`), `옵션 ${label}`);
  }
  assert.match(html, /공식 공지 \(스텔라이브\)/);
  assert.match(html, /스텔라이브 공식 공지사항 게시판/);
  for (const cmd of ["/상태", "/공지 보기", "/대시보드", "/제보", "/제보확인", "/도움말", "/공지 목록"]) {
    assert.ok(html.includes(`<code>${cmd}</code>`), `명령어 ${cmd}`);
  }
  // 공개 페이지에는 운영 사정을 적지 않는다
  assert.doesNotMatch(html, /한도|인증 없음|인증없음|무료 티어|KV/);
  assert.doesNotMatch(html, /콘서트/);
  // 이메일 문의·봇 안내·개인정보 링크
  assert.match(html, /mailto:stelnote@yongji\.is-a\.dev/);
  assert.ok(html.includes("https://yongji.is-a.dev/bots/"));
  assert.ok(html.includes("https://yongji.is-a.dev/privacy/"));
});

test("봇 소개 페이지에 3단계 세팅 가이드 링크가 있다", async () => {
  const response = await worker.fetch(new Request("https://bot.test/"), {}, ctx());
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /href="\/guide"/);
  assert.match(html, /3단계 세팅 가이드/);
  assert.match(html, /\/제보확인/);
  assert.match(html, /mailto:stelnote@yongji\.is-a\.dev/);
  assert.match(html, /공식 공지/);
});

test("/도움말 — 명령어 안내와 [📖 3단계 세팅 가이드 열기] 링크 버튼·[🔒 개인정보 안내] 버튼", async () => {
  const command = COMMANDS.find((item) => item.name === "도움말");
  assert.ok(command);
  assert.equal(command.description.length <= 100, true);

  const interaction = { type: 2, token: "t", guild_id: "900", data: { name: "도움말", options: [] } };
  const env = { STELNOTE_KV: makeKV(), __fetch: makeFetch({}) };
  const result = await runCommand({ interaction, env, fetchImpl: env.__fetch, now: NOW });
  assert.equal(result.response.type, 4);
  assert.equal(result.response.data.flags, 64);
  const embed = result.response.data.embeds[0];
  assert.equal(embed.title, "스텔노트 알림");
  assert.match(embed.description, /\/공지 설정/);
  assert.match(embed.description, /\/공지 테스트/);
  assert.match(embed.description, /\/제보확인/);
  assert.match(embed.description, /stelnote@yongji\.is-a\.dev/);
  // 문의 줄에 외부 사이트 링크를 넣지 않는다 — 개인정보는 버튼으로 문서 안에서만
  assert.doesNotMatch(embed.description, /https?:\/\//);
  assert.doesNotMatch(embed.description, /\/bots\/|\/privacy\//);
  const row = result.response.data.components[0];
  assert.equal(row.type, 1, "액션 로우 한 줄");
  assert.equal(row.components.length, 2, "링크 버튼 + 개인정보 버튼");
  const [guideButton, privacyButton] = row.components;
  assert.equal(guideButton.style, 5, "링크 버튼");
  assert.equal(guideButton.label, "📖 3단계 세팅 가이드 열기");
  assert.equal(guideButton.url, GUIDE_URL);
  assert.match(guideButton.url, /^https:\/\/stelnote-bot\.stelnote\.workers\.dev\/guide$/);
  assert.equal(privacyButton.type, 2);
  assert.equal(privacyButton.style, 2, "회색 일반 버튼");
  assert.equal(privacyButton.custom_id, "help:privacy");
  assert.equal(privacyButton.label, "개인정보 안내");
  assert.deepEqual(privacyButton.emoji, { name: "🔒" });
  assert.equal(privacyButton.url, undefined);
});

test("/공지 테스트 — 설정한 알림 채널로 예시 카드를 보내고 결과를 알려 준다", async () => {
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [
        { guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "t1" },
        { guildId: "900", channelId: "222", webhookId: "wh2", webhookToken: "t2" },
        { guildId: "901", channelId: "333", webhookId: "wh3", webhookToken: "t3" },
      ],
    }),
  });
  const fetchImpl = makeFetch({
    "webhooks/wh1/t1": () => jsonResponse({}, 204),
    "webhooks/wh2/t2": () => jsonResponse({ message: "Unknown Webhook" }, 404),
    "webhooks/wh3/t3": () => jsonResponse({}, 204),
  });
  const env = { STELNOTE_KV: kv, DISCORD_BOT_TOKEN: "bot-token", __fetch: fetchImpl };
  const interaction = {
    type: 2,
    token: "t",
    guild_id: "900",
    data: { name: "공지", options: [{ name: "테스트", type: 1, options: [] }] },
  };
  const result = await runCommand({ interaction, env, fetchImpl, now: NOW });
  assert.equal(result.response.type, 5);
  assert.equal(result.response.data.flags, 64);
  const payload = await result.work();
  assert.match(payload.content, /1개 채널에 테스트 알림을 보냈어요 — <#111>/);
  assert.match(payload.content, /1개 채널에는 보내지 못했어요/);

  const posted = fetchImpl.calls.filter((call) => call.url.includes("/webhooks/wh"));
  assert.equal(posted.length, 2, "이 서버 채널 2곳에만 보낸다");
  const body = JSON.parse(posted[0].init.body);
  assert.equal(body.embeds[0].title, "🧪 스텔노트 알림 테스트");
  assert.equal(body.allowed_mentions.parse.length, 0);
});

test("/공지 테스트 — 설정한 알림 채널이 없으면 먼저 설정하라고 안내한다", async () => {
  const env = { STELNOTE_KV: makeKV(), DISCORD_BOT_TOKEN: "bot-token", __fetch: makeFetch({}) };
  const interaction = {
    type: 2,
    token: "t",
    guild_id: "900",
    data: { name: "공지", options: [{ name: "테스트", type: 1, options: [] }] },
  };
  const result = await runCommand({ interaction, env, fetchImpl: env.__fetch, now: NOW });
  const payload = await result.work();
  assert.match(payload.content, /아직 알림 채널이 없어요/);
  assert.match(payload.content, /\/공지 설정/);
});
