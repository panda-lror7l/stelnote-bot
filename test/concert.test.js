import assert from "node:assert/strict";
import test from "node:test";
import {
  CONCERT_CHANNEL_ID,
  CONCERT_CHANNEL_URL,
  CONCERT_COLOR,
  CONCERT_LIVE_URL,
  CONCERT_MEMBER,
  PREALERT_KV_KEY,
  concertStatus,
  inConcertWindow,
  inPrealertWindow,
} from "../src/concert.js";
import { CHZZK_LIVE_STATUS_URL, getOfficialLive, openDateToIso } from "../src/api.js";
import { findMember, memberColor, memberLabelWithEmoji } from "../src/config.js";
import { COMMANDS, runCommand } from "../src/commands.js";
import { concertEmbed, concertPrealertEmbed, liveAlertEmbed } from "../src/embeds.js";
import {
  officialLiveRow,
  pickPrealertSubscriptions,
  runConcertPrealert,
  runWatch,
} from "../src/watch.js";
import { SITE_URL } from "../src/config.js";
import { jsonResponse, makeFetch, makeKV, statusPayload } from "./helpers.js";

const KST = (text) => Date.parse(`${text}+09:00`);

function sub(overrides = {}) {
  return {
    guildId: "900",
    channelId: "111",
    webhookId: "wh1",
    webhookToken: "tok1",
    memberId: null,
    importantOnly: false,
    types: "all",
    mentionType: "none",
    ...overrides,
  };
}

function interactionOf(name) {
  return { type: 2, token: "interaction-token", guild_id: "900", data: { name, options: [], resolved: {} } };
}

const openLive = {
  code: 200,
  content: {
    status: "OPEN",
    liveTitle: "STELLIVE : OUR LITTLE CHRISTMAS",
    liveCategoryValue: "music",
    concurrentUserCount: 30000,
    openDate: "2026-12-20 19:00:00",
    chatChannelId: "official-chat",
  },
};

test("공식 채널 ID — 스텔라이브 공식 치지직 채널(검증 표시)", () => {
  assert.equal(CONCERT_CHANNEL_ID, "19756e03390de6b00dad0db88e0bb058");
  assert.equal(CONCERT_CHANNEL_URL, "https://chzzk.naver.com/19756e03390de6b00dad0db88e0bb058");
  assert.equal(CONCERT_LIVE_URL, "https://chzzk.naver.com/live/19756e03390de6b00dad0db88e0bb058");
});

test("공식 채널 가짜 멤버 — findMember·색·오시마크가 공식 채널로 풀린다", () => {
  assert.equal(findMember("official").name, "스텔라이브 공식");
  assert.equal(memberColor("official"), CONCERT_COLOR);
  assert.equal(memberLabelWithEmoji("official", "스텔라이브 공식"), "🎄 스텔라이브 공식");
  assert.equal(CONCERT_MEMBER.emoji, "🎄");
  // 멤버 선택지(15명)에는 공식 채널이 섞이지 않는다.
  assert.equal(findMember("tabi").name, "아라하시 타비");
});

test("concertStatus — D-1 / D-DAY 남은 시간 / 진행 중 / 종료", () => {
  const d1 = concertStatus(KST("2026-12-19T15:37:00"));
  assert.equal(d1.phase, "upcoming");
  assert.equal(d1.label, "D-1");
  assert.match(d1.statusText, /D-1/);

  const d2 = concertStatus(KST("2026-12-18T10:00:00"));
  assert.equal(d2.label, "D-2");

  const today = concertStatus(KST("2026-12-20T00:00:00"));
  assert.equal(today.phase, "today");
  assert.equal(today.label, "D-DAY");
  assert.match(today.statusText, /D-DAY/);
  assert.match(today.statusText, /19시간 0분 남음/);

  const five = concertStatus(KST("2026-12-20T18:55:00"));
  assert.equal(five.phase, "today");
  assert.match(five.statusText, /5분 남음/);

  const live = concertStatus(KST("2026-12-20T19:30:00"), { live: true });
  assert.equal(live.phase, "live");
  assert.match(live.statusText, /현재 진행 중!/);

  // 방송 상태 반영이 늦어도 시작 직후 30분은 진행 중으로 봅니다.
  assert.equal(concertStatus(KST("2026-12-20T19:05:00"), { live: false }).phase, "live");

  const ended = concertStatus(KST("2026-12-20T23:00:00"), { live: false });
  assert.equal(ended.phase, "ended");
  assert.match(ended.statusText, /종료/);

  // 방송 상태를 모르면 시간 기준(시작+3시간)으로 가릅니다.
  assert.equal(concertStatus(KST("2026-12-20T21:00:00"), { live: null }).phase, "live");
  assert.equal(concertStatus(KST("2026-12-20T22:30:00"), { live: null }).phase, "ended");
  assert.equal(concertStatus(KST("2026-12-21T09:00:00")).phase, "ended");
});

test("감시·사전 안내 시간대 — 공식 채널 감시는 12/20 하루(+자정 넘긴 방종), 사전 안내는 18:50~18:59", () => {
  assert.equal(inConcertWindow(KST("2026-12-19T23:59:59")), false);
  assert.equal(inConcertWindow(KST("2026-12-20T00:00:00")), true);
  assert.equal(inConcertWindow(KST("2026-12-21T03:59:59")), true);
  assert.equal(inConcertWindow(KST("2026-12-21T04:00:00")), false);

  assert.equal(inPrealertWindow(KST("2026-12-20T18:49:59")), false);
  assert.equal(inPrealertWindow(KST("2026-12-20T18:50:00")), true);
  assert.equal(inPrealertWindow(KST("2026-12-20T18:59:59")), true);
  assert.equal(inPrealertWindow(KST("2026-12-20T19:00:00")), false);
  assert.equal(inPrealertWindow(KST("2026-12-19T18:55:00")), false);
  assert.equal(inPrealertWindow(KST("2026-12-21T18:55:00")), false);
});

test("getOfficialLive — 치지직 공개 polling 응답을 방송 상태로 바꾼다", async () => {
  assert.equal(openDateToIso("2026-12-20 19:00:00"), "2026-12-20T10:00:00.000Z");
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return jsonResponse(openLive);
  };
  const state = await getOfficialLive({}, { fetchImpl });
  assert.equal(calls[0].url, CHZZK_LIVE_STATUS_URL);
  assert.equal(calls[0].url, "https://api.chzzk.naver.com/polling/v2/channels/19756e03390de6b00dad0db88e0bb058/live-status");
  assert.equal(state.live, true);
  assert.equal(state.title, "STELLIVE : OUR LITTLE CHRISTMAS");
  assert.equal(state.viewers, 30000);
  assert.equal(state.openedAt, "2026-12-20T10:00:00.000Z");

  const offline = await getOfficialLive({}, { fetchImpl: async () => jsonResponse({ code: 200, content: null }) });
  assert.equal(offline.live, false);

  await assert.rejects(() => getOfficialLive({}, { fetchImpl: async () => jsonResponse({}, 503) }), /live-status/);
});

test("officialLiveRow — 공식 채널 방송 행 모양(이름·링크·시작 시각)", () => {
  const row = officialLiveRow({ live: true, title: "콘서트", category: "music", viewers: 12, openedAt: "2026-12-20T10:00:00.000Z" });
  assert.equal(row.memberId, "official");
  assert.equal(row.memberName, "스텔라이브 공식");
  assert.equal(row.status, "LIVE");
  assert.equal(row.chzzkUrl, CONCERT_LIVE_URL);
  assert.equal(row.live.openedAt, "2026-12-20T10:00:00.000Z");
  assert.equal(officialLiveRow({ live: false }), null);
});

test("liveAlertEmbed — 공식 채널은 전용 이름·색·링크로", () => {
  const row = officialLiveRow({ live: true, title: "STELLIVE : OUR LITTLE CHRISTMAS", category: "music", viewers: 1234, openedAt: "2026-12-20T10:00:00.000Z" });
  const embed = liveAlertEmbed(row, { now: KST("2026-12-20T19:01:00") });
  assert.equal(embed.author.name, "🎄 스텔라이브 공식");
  assert.match(embed.title, /🎄 스텔라이브 공식 채널 방송이 시작됐어요/);
  assert.equal(embed.url, CONCERT_LIVE_URL);
  assert.equal(embed.color, CONCERT_COLOR);
  assert.match(embed.description, /STELLIVE : OUR LITTLE CHRISTMAS/);
  assert.match(embed.description, /시청자 1,234명/);
});

test("concertEmbed — 남은 시간·공식 치지직·스텔 노트 링크", () => {
  const before = concertEmbed({ now: KST("2026-12-19T15:37:00") });
  assert.match(before.title, /STELLIVE : OUR LITTLE CHRISTMAS/);
  assert.equal(before.url, CONCERT_CHANNEL_URL);
  assert.match(before.description, /D-1/);
  assert.match(before.description, /2026년 12월 20일 \(일\) 19:00 KST/);
  assert.match(before.description, /https:\/\/chzzk\.naver\.com\/19756e03390de6b00dad0db88e0bb058/);
  assert.ok(before.description.includes(SITE_URL));
  assert.equal(before.color, CONCERT_COLOR);

  const live = concertEmbed({ now: KST("2026-12-20T19:30:00"), live: true });
  assert.match(live.description, /현재 진행 중!/);
  const ended = concertEmbed({ now: KST("2026-12-20T23:30:00"), live: false });
  assert.match(ended.description, /종료/);
});

test("concertPrealertEmbed — 10분 전 안내 문구와 바로가기 링크", () => {
  const embed = concertPrealertEmbed({ now: KST("2026-12-20T18:50:00") });
  assert.equal(embed.title, "🎄 잠시 후 19:00 스텔라이브 크리스마스 콘서트가 시작돼요!");
  assert.equal(embed.url, CONCERT_CHANNEL_URL);
  assert.match(embed.description, /스텔라이브 공식 치지직 채널/);
  assert.ok(embed.description.includes(CONCERT_CHANNEL_URL));
  assert.ok(embed.description.includes(SITE_URL));
});

test("pickPrealertSubscriptions — 서버당 1채널, 방송 시작 알림 구독만, 카페 공지만은 빼고", () => {
  const list = [
    sub({ guildId: "900", channelId: "200", webhookId: "w2", webhookToken: "t2" }),
    sub({ guildId: "900", channelId: "100", webhookId: "w1", webhookToken: "t1" }),
    sub({ guildId: "900", channelId: "300", webhookId: "w3", webhookToken: "t3", types: "cafe" }),
    sub({ guildId: "901", channelId: "400", webhookId: "w4", webhookToken: "t4", types: "cafe" }),
    sub({ guildId: "902", channelId: "500", webhookId: "w5", webhookToken: "t5", types: "live" }),
  ];
  const picked = pickPrealertSubscriptions(list);
  assert.deepEqual(picked.map((row) => `${row.guildId}:${row.channelId}`), ["900:100", "902:500"]);
});

test("runConcertPrealert — 18:50~18:59 에만, 서버당 한 번, 멘션 없이 보내고 KV 로 중복을 막는다", async () => {
  const list = [
    sub({ guildId: "900", channelId: "111", mentionType: "everyone" }),
    sub({ guildId: "900", channelId: "222", webhookId: "wh2", webhookToken: "tok2" }),
    sub({ guildId: "901", channelId: "333", webhookId: "wh3", webhookToken: "tok3", types: "cafe" }),
    sub({ guildId: "902", channelId: "444", webhookId: "wh4", webhookToken: "tok4", types: "live" }),
  ];
  const sent = [];
  const deliver = async ({ subscription, payload }) => {
    sent.push({ guildId: subscription.guildId, channelId: subscription.channelId, payload });
    return { ok: true, status: 204 };
  };

  // 시간대 밖이면 아무것도 보내지 않는다.
  const kv = makeKV();
  assert.equal((await runConcertPrealert({ kv, subscriptions: list, deliver, now: KST("2026-12-20T18:49:00") })).skipped, "out-of-window");
  assert.equal((await runConcertPrealert({ kv, subscriptions: list, deliver, now: KST("2026-12-20T19:00:00") })).skipped, "out-of-window");
  assert.equal(sent.length, 0);

  // 18:50 — 서버 900 은 111 한 채널만, 서버 902 는 live 구독이라 받음, 901(cafe)은 안 받음.
  const first = await runConcertPrealert({ kv, subscriptions: list, deliver, now: KST("2026-12-20T18:50:00") });
  assert.equal(first.sent, 2);
  assert.deepEqual(sent.map((row) => `${row.guildId}:${row.channelId}`), ["900:111", "902:444"]);
  for (const row of sent) {
    assert.equal(row.payload.content, undefined);
    assert.equal(row.payload.allowed_mentions, undefined);
    assert.equal(row.payload.embeds[0].title, "🎄 잠시 후 19:00 스텔라이브 크리스마스 콘서트가 시작돼요!");
    assert.ok(row.payload.embeds[0].description.includes(CONCERT_CHANNEL_URL));
  }
  assert.ok(await kv.get(PREALERT_KV_KEY));

  // 같은 시간대에 다시 돌아도 KV 기록 때문에 또 보내지 않는다.
  const again = await runConcertPrealert({ kv, subscriptions: list, deliver, now: KST("2026-12-20T18:51:00") });
  assert.equal(again.skipped, "already-sent");
  assert.equal(sent.length, 2);
});

test("runWatch — 콘서트 당일 공식 채널 생방 시작을 감지해 한 번만 알린다", async () => {
  const now = KST("2026-12-20T19:01:00");
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ types: "live" })),
    "sub:900:222": JSON.stringify(sub({ channelId: "222", webhookId: "wh2", webhookToken: "tok2", types: "cafe" })),
    "sub:901:333": JSON.stringify(sub({ guildId: "901", channelId: "333", webhookId: "wh3", webhookToken: "tok3", memberId: "tabi", types: "all" })),
    "state:ready": "2026-12-19T00:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: [] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const routes = {
    "/api/notices": () => jsonResponse({ notices: [] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
    "live-status": () => jsonResponse(openLive),
  };
  const fetchImpl = makeFetch(routes);
  const env = { STELNOTE_KV: kv, STELNOTE_API_BASE: "https://api.test" };
  const sent = [];
  const deliver = async ({ subscription, payload }) => {
    sent.push({ channelId: subscription.channelId, payload });
    return { ok: true, status: 204 };
  };

  const result = await runWatch({ env, fetchImpl, now, deliver });
  assert.equal(result.lives, 1);
  // 전체(all·live) 구독 900:111 만 받는다 — cafe 900:222, 멤버 지정 901:333 은 안 받음.
  assert.deepEqual(sent.map((row) => row.channelId), ["111"]);
  const embed = sent[0].payload.embeds[0];
  assert.equal(embed.url, CONCERT_LIVE_URL);
  assert.equal(embed.color, CONCERT_COLOR);
  assert.match(embed.author.name, /스텔라이브 공식/);
  assertEqualsSnapshot(await kv.get("snap:live", "json"), "official", "2026-12-20T10:00:00.000Z");

  // 다음 분에도 방송 중이지만 시작 시각이 같으니 중복 발송하지 않는다.
  const again = await runWatch({ env, fetchImpl, now: now + 60_000, deliver });
  assert.equal(again.lives, 0);
  assert.equal(sent.length, 1);
});

function assertEqualsSnapshot(snapshot, key, value) {
  assert.equal(snapshot.live[key], value);
}

test("runWatch — 콘서트 시간대가 아니면 공식 채널을 확인하거나 알리지 않는다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ types: "live" })),
    "state:ready": "2026-12-19T00:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: [] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const fetchImpl = makeFetch({
    "/api/notices": () => jsonResponse({ notices: [] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
    "live-status": () => jsonResponse(openLive),
  });
  const env = { STELNOTE_KV: kv, STELNOTE_API_BASE: "https://api.test" };
  const deliver = async () => ({ ok: true, status: 204 });
  const result = await runWatch({ env, fetchImpl, now: KST("2026-12-19T19:30:00"), deliver });
  assert.equal(result.lives, 0);
  assert.equal(fetchImpl.calls.some((call) => call.url.includes("live-status")), false);
});

test("runWatch — 공식 채널이 꺼져 있으면 생방 알림이 없다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ types: "live" })),
    "state:ready": "2026-12-19T00:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: [] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const fetchImpl = makeFetch({
    "/api/notices": () => jsonResponse({ notices: [] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
    "live-status": () => jsonResponse({ code: 200, content: null }),
  });
  const env = { STELNOTE_KV: kv, STELNOTE_API_BASE: "https://api.test" };
  const sent = [];
  const deliver = async ({ subscription }) => {
    sent.push(subscription.channelId);
    return { ok: true, status: 204 };
  };
  const result = await runWatch({ env, fetchImpl, now: KST("2026-12-20T18:30:00"), deliver });
  assert.equal(result.lives, 0);
  assert.equal(sent.length, 0);
});

test("/콘서트 — 남은 시간·공식 채널 링크 임베드를 돌려준다(연장 시 진행 중/종료)", async () => {
  const command = COMMANDS.find((item) => item.name === "콘서트");
  assert.ok(command);
  assert.equal(command.type, 1);
  assert.ok(command.description.length <= 100);

  const envFor = (routes) => ({ STELNOTE_API_BASE: "https://api.test", __fetch: makeFetch(routes) });

  // D-1
  const before = envFor({});
  const res1 = await runCommand({ interaction: interactionOf("콘서트"), env: before, fetchImpl: before.__fetch, now: KST("2026-12-19T15:37:00") });
  assert.equal(res1.response.type, 5);
  const payload1 = await res1.work();
  const embed1 = payload1.embeds[0];
  assert.match(embed1.title, /STELLIVE : OUR LITTLE CHRISTMAS/);
  assert.match(embed1.description, /D-1/);
  assert.ok(embed1.description.includes(CONCERT_CHANNEL_URL));
  assert.ok(embed1.description.includes(SITE_URL));

  // 진행 중 — 공식 채널 방송 중
  const liveEnv = envFor({ "live-status": () => jsonResponse(openLive) });
  const res2 = await runCommand({ interaction: interactionOf("콘서트"), env: liveEnv, fetchImpl: liveEnv.__fetch, now: KST("2026-12-20T19:30:00") });
  const payload2 = await res2.work();
  assert.match(payload2.embeds[0].description, /현재 진행 중!/);

  // 종료 — 공식 채널 꺼짐
  const endEnv = envFor({ "live-status": () => jsonResponse({ code: 200, content: null }) });
  const res3 = await runCommand({ interaction: interactionOf("콘서트"), env: endEnv, fetchImpl: endEnv.__fetch, now: KST("2026-12-20T23:00:00") });
  const payload3 = await res3.work();
  assert.match(payload3.embeds[0].description, /종료/);
});
