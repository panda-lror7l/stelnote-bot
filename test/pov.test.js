import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import { COMMANDS, runCommand } from "../src/commands.js";
import worker from "../src/index.js";
import {
  STATUS_LABELS,
  computeAllTargets,
  computeShift,
  eventCoversDate,
  findEventsForMemberOnDate,
  findEventsOnDate,
  formatTime,
  kstDateKey,
  parseDate,
  parseTime,
  partsOf,
  shiftBack,
} from "../src/pov/calc.js";
import { isFixtureEvent, loadPovEvents, realEventsOnly } from "../src/pov/data.js";
import { POV_COMMAND, POV_GUILD_COMMANDS, shortName } from "../src/pov/command.js";
import {
  POV_MESSAGES,
  buildSharePayload,
  handlePovComponent,
  handlePovModal,
  povCommand,
} from "../src/pov/handler.js";
import { jsonResponse, makeKV, NOW } from "./helpers.js";

const USER = { id: "111111111111111111" };
const OTHER = { id: "222222222222222222" };
const TEST_GUILD = "900";
const TEST_CHANNEL = "555";
const FIXTURES = loadPovEvents({ env: { POV_FIXTURE: "1" } });
const eventOf = (eventId) => FIXTURES.find((event) => event.eventId === eventId);

function povEnv(kv = makeKV(), extra = {}) {
  return { ENABLE_POV: "1", POV_FIXTURE: "1", STELNOTE_KV: kv, DISCORD_BOT_TOKEN: "bot-token", ...extra };
}

function cmdInteraction(options, { userId = USER.id, guildId = TEST_GUILD, channelId = TEST_CHANNEL } = {}) {
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    channel_id: channelId,
    member: { user: { id: userId } },
    data: {
      name: "다른시점",
      options: Object.entries(options).map(([name, value]) => ({ name, value })),
    },
  };
}

function componentInteraction(customId, { userId = USER.id, values, channelId = TEST_CHANNEL } = {}) {
  return {
    type: 3,
    token: "interaction-token",
    guild_id: TEST_GUILD,
    channel_id: channelId,
    member: { user: { id: userId } },
    data: { custom_id: customId, ...(values ? { values } : {}) },
  };
}

function modalInteraction(customId, value, { userId = USER.id } = {}) {
  return {
    type: 5,
    token: "interaction-token",
    guild_id: TEST_GUILD,
    channel_id: TEST_CHANNEL,
    member: { user: { id: userId } },
    data: {
      custom_id: customId,
      components: [{ type: 1, components: [{ type: 4, custom_id: "시간", value }] }],
    },
  };
}

async function commandResult(options, kv = makeKV(), extra = {}) {
  return povCommand({ env: povEnv(kv, extra), interaction: cmdInteraction(options), now: NOW });
}

async function component(customId, kv, { userId = USER.id, values, extra = {} } = {}) {
  return handlePovComponent({
    env: povEnv(kv, extra),
    interaction: componentInteraction(customId, { userId, values }),
    now: NOW,
  });
}

async function modalSubmit(customId, value, kv, { userId = USER.id, extra = {} } = {}) {
  return handlePovModal({
    env: povEnv(kv, extra),
    interaction: modalInteraction(customId, value, { userId }),
    now: NOW,
  });
}

const allComponents = (data) => ((data && data.components) || []).flatMap((row) => row.components || []);
const buttonsOf = (data) => allComponents(data).filter((component) => component.type === 2);
const selectsOf = (data) => allComponents(data).filter((component) => component.type === 3);
const linkUrls = (data) => buttonsOf(data).filter((button) => button.style === 5).map((button) => button.url);
const customIds = (data) => allComponents(data).map((component) => component.custom_id).filter(Boolean);
const textOf = (response) => {
  const data = (response && response.data) || response || {};
  const embeds = (data.embeds || [])
    .map((embed) => [embed.title || "", embed.description || "", ...(embed.fields || []).map((field) => `${field.name}: ${field.value}`)].join("\n"))
    .join("\n");
  return [data.content || "", embeds].join("\n");
};
const sessionIdOf = (data, action) => {
  const hit = customIds(data).find((id) => id.startsWith(`pov:${action}:`));
  return hit ? hit.split(":")[2] : "";
};
const sessionOf = async (kv, sid) => kv.get(`pov:sess:${sid}`, "json");

// ---- 데이터·격리 ----

test("예시 합방은 POV_FIXTURE=1 일 때만 읽히고, 실제 목록에는 demo- ID 가 남지 않는다", () => {
  const realOnly = loadPovEvents({ env: {} });
  assert.deepEqual(realOnly, []);
  assert.equal(realOnly.some((event) => event.eventId === "demo-1225"), false);

  const withFixtures = loadPovEvents({ env: { POV_FIXTURE: "1" } });
  const demo = withFixtures.find((event) => event.eventId === "demo-1225");
  assert.ok(demo, "예시 합방");
  assert.equal(demo.fixture, true);
  assert.deepEqual(
    demo.views.map((view) => [view.member, view.videoId, view.anchor, view.duration]),
    [
      ["tabi", "101", 1800, 9000],
      ["lize", "102", 900, 8100],
    ]
  );
  assert.deepEqual(demo.scenes, [{ title: "게임 시작", delta: 0 }]);

  assert.equal(isFixtureEvent(demo), true);
  assert.equal(isFixtureEvent({ eventId: "demo-other" }), true);
  assert.equal(isFixtureEvent({ eventId: "2026-1225-tabi-lize" }), false);
  const mixed = realEventsOnly([
    { eventId: "demo-1225", fixture: true },
    { eventId: "real-1", title: "실제" },
    { eventId: "real-2", fixture: true },
  ]);
  assert.deepEqual(mixed.map((event) => event.eventId), ["real-1"]);
});

test("예시 데이터는 운영 설정에서 절대 내려오지 않는다", async () => {
  const kv = makeKV();
  const off = await povCommand({ env: { STELNOTE_KV: kv }, interaction: cmdInteraction({ 날짜: "2026.12.25", 멤버: "tabi" }), now: NOW });
  assert.equal(off.response.data.flags, 64);
  assert.equal(off.response.data.content, POV_MESSAGES.OFF);

  const noFixture = await povCommand({
    env: { ENABLE_POV: "1", STELNOTE_KV: kv },
    interaction: cmdInteraction({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }),
    now: NOW,
  });
  assert.equal(noFixture.response.data.content, POV_MESSAGES.NO_EVENT);
  assert.equal(kv.map.size, 0, "세션도 만들지 않는다");
});

// ---- 명령 정의·회귀 ----

test("/다른시점 은 전역 COMMANDS 가 아니라 테스트 서버 전용 목록에만 있다", () => {
  const globalNames = COMMANDS.map((command) => command.name);
  assert.equal(globalNames.includes("다른시점"), false, "전역 등록 목록 불변");
  assert.deepEqual(globalNames.sort(), ["공지", "도움말", "상태", "대시보드", "봇", "제보", "제보확인"].sort());
  assert.deepEqual(POV_GUILD_COMMANDS, [POV_COMMAND]);
  assert.equal(POV_COMMAND.name, "다른시점");
  assert.equal(POV_COMMAND.type, 1);
  const byName = Object.fromEntries(POV_COMMAND.options.map((option) => [option.name, option]));
  assert.deepEqual(Object.keys(byName), ["날짜", "멤버", "시간", "대상"]);
  assert.equal(byName["날짜"].required, true);
  assert.equal(byName["멤버"].required, true);
  assert.equal(byName["시간"].required, false);
  assert.equal(byName["대상"].required, false);
  assert.equal(byName["멤버"].choices.length, 15);
  assert.equal(byName["멤버"].choices.find((choice) => choice.value === "tabi").name, "아라하시 타비");
  assert.equal(shortName("tabi"), "타비");
  assert.equal(shortName("lize"), "리제");
  assert.ok(POV_COMMAND.description.length <= 100);
});

test("기존 명령·알림 경로는 /다른시점 추가 뒤에도 그대로 동작한다", async () => {
  // /공지 설정
  const kv = makeKV();
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("/api/maintenance")) return jsonResponse({ ok: true, all: false, locked: {}, features: [], updatedAt: 0 });
    if (String(url).includes("/channels/111/webhooks")) return jsonResponse({ id: "wh1", token: "wh-token", channel_id: "111", name: "스텔노트 알림" });
    return jsonResponse({ ok: true, notices: [], ids: [] });
  };
  const env = { STELNOTE_KV: kv, DISCORD_BOT_TOKEN: "bot-token", STELNOTE_API_BASE: "https://api.test", REPORT_WEBHOOK_URL: "https://discord.test/webhook" };
  const setup = await runCommand({
    interaction: {
      type: 2,
      token: "t",
      guild_id: "900",
      member: { user: USER },
      data: {
        name: "공지",
        options: [
          {
            name: "설정",
            type: 1,
            options: [
              { name: "채널", type: 7, value: "111" },
              { name: "멤버", type: 3, value: "tabi" },
            ],
          },
        ],
        resolved: { channels: { 111: { type: 0 } } },
      },
    },
    env,
    fetchImpl,
    now: NOW,
  });
  assert.equal(setup.response.type, 5);
  const payload = await setup.work();
  assert.match(payload.embeds[0].title, /공지 알림을 걸었어요/);
  assert.ok(kv.map.has("sub:900:111"));

  // /제보
  const report = await runCommand({
    interaction: {
      type: 2,
      token: "t",
      guild_id: "900",
      member: { user: USER },
      data: { name: "제보", options: [{ name: "내용", value: "테스트 제보입니다" }, { name: "유형", value: "bug" }] },
    },
    env,
    fetchImpl,
    now: NOW,
  });
  assert.equal(report.response.type, 5, "제보는 생각 중 응답");
  assert.ok(typeof report.work === "function");

  // /다른시점 은 점검 모드 조회 뒤에도 같은 runCommand 로 간다
  const pov = await runCommand({
    interaction: cmdInteraction({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }),
    env: { ...env, ENABLE_POV: "1", POV_FIXTURE: "1" },
    fetchImpl,
    now: NOW,
  });
  assert.equal(pov.response.type, 4);
  assert.equal(pov.response.data.flags, 64);
  assert.match(pov.response.data.content, /타비 01:23:45 → 리제 01:08:45/);
});

// ---- 입력 검증 ----

test("날짜·시간 형식과 달력 날짜를 검증한다", () => {
  assert.equal(parseDate("2026.12.25").key, "2026.12.25");
  assert.equal(parseDate("2026.02.30"), null, "없는 날짜");
  assert.equal(parseDate("2026.13.01"), null);
  assert.equal(parseDate("2026.2.5"), null);
  assert.equal(parseDate("20261225"), null);
  assert.equal(parseTime("01:23:45"), 5025);
  assert.equal(parseTime("00:00:00"), 0);
  assert.equal(parseTime("23:59:59"), 86399);
  assert.equal(parseTime("01:60:00"), null);
  assert.equal(parseTime("24:00:00"), null);
  assert.equal(parseTime("1:23:45"), null);
  assert.equal(formatTime(5025), "01:23:45");
  assert.equal(formatTime(0), "00:00:00");
  assert.equal(formatTime(-1), "--:--:--");
});

test("잘못된 날짜·시간이면 세션을 만들지 않고 본인에게만 안내한다", async () => {
  const kv = makeKV();
  const badDate = await commandResult({ 날짜: "2026.02.30", 멤버: "tabi", 시간: "01:23:45" }, kv);
  assert.equal(badDate.response.data.flags, 64);
  assert.equal(badDate.response.data.content, POV_MESSAGES.BAD_DATE_CALENDAR);

  const badFormat = await commandResult({ 날짜: "2026-12-25", 멤버: "tabi" }, kv);
  assert.equal(badFormat.response.data.content, POV_MESSAGES.BAD_DATE_FORMAT);

  const badTime = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:60:00" }, kv);
  assert.equal(badTime.response.data.content, POV_MESSAGES.BAD_TIME_RANGE);

  const badTimeFormat = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "1:23" }, kv);
  assert.equal(badTimeFormat.response.data.content, POV_MESSAGES.BAD_TIME_FORMAT);

  const unknown = await commandResult({ 날짜: "2026.12.25", 멤버: "nobody" }, kv);
  assert.equal(unknown.response.data.content, POV_MESSAGES.UNKNOWN_MEMBER);

  const same = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 대상: "tabi" }, kv);
  assert.equal(same.response.data.content, POV_MESSAGES.SAME_MEMBER);

  assert.equal(kv.map.size, 0);
});

// ---- 자정 넘김·날짜 조회 ----

test("자정을 넘긴 합방은 양일 검색에서 각각 한 번만 보인다", () => {
  assert.equal(kstDateKey("2026-12-28T23:00:00+09:00"), "2026.12.28");
  assert.equal(kstDateKey("2026-12-29T02:00:00+09:00"), "2026.12.29");
  assert.equal(kstDateKey("2026-12-28T15:30:00Z"), "2026.12.29", "UTC 입력도 한국 시간으로");

  const midnight = eventOf("demo-midnight");
  assert.equal(eventCoversDate(midnight, "2026.12.28"), true);
  assert.equal(eventCoversDate(midnight, "2026.12.29"), true);
  assert.equal(eventCoversDate(midnight, "2026.12.30"), false);
  assert.equal(eventCoversDate(midnight, "2026.12.27"), false);

  const day1 = findEventsOnDate(FIXTURES, "2026.12.28");
  const day2 = findEventsOnDate(FIXTURES, "2026.12.29");
  assert.deepEqual(day1.map((event) => event.eventId), ["demo-midnight"]);
  assert.deepEqual(day2.map((event) => event.eventId), ["demo-midnight"]);
  assert.equal(findEventsForMemberOnDate(FIXTURES, "2026.12.28", "tabi").length, 1);
  assert.equal(findEventsForMemberOnDate(FIXTURES, "2026.12.29", "tabi").length, 1);

  // 같은 eventId 가 두 번 들어가도 날짜 목록에는 한 번만
  const doubled = findEventsOnDate([midnight, { ...midnight }], "2026.12.29");
  assert.equal(doubled.length, 1);
});

test("자정 넘긴 날짜로도 /다른시점 이 결과를 찾는다", async () => {
  const kv = makeKV();
  const nextDay = await commandResult({ 날짜: "2026.12.29", 멤버: "tabi", 시간: "00:10:00", 대상: "lize" }, kv);
  assert.match(nextDay.response.data.content, /타비 00:10:00 → 리제 00:05:00/);
  assert.deepEqual(linkUrls(nextDay.response.data), ["https://chzzk.naver.com/video/132?currentTime=300"]);

  const firstDay = await commandResult({ 날짜: "2026.12.28", 멤버: "tabi", 시간: "00:10:00", 대상: "lize" }, kv);
  assert.match(firstDay.response.data.content, /타비 00:10:00 → 리제 00:05:00/);
});

// ---- 정상 변환·역변환·10초 전 ----

test("정상 변환과 역변환이 정수 초로 돌아온다 (01:23:45 ↔ 01:08:45)", () => {
  const demo = eventOf("demo-1225");
  const forward = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 5025, targetMember: "lize" });
  assert.equal(forward.targetSec, 4125);
  assert.equal(forward.targetTime, "01:08:45");
  assert.equal(forward.status, "verified");
  assert.equal(forward.statusLabel, "보정 완료");
  assert.equal(forward.link, "https://chzzk.naver.com/video/102?currentTime=4125");

  const backward = computeShift({ event: demo, sourceMember: "lize", sourceSec: 4125, targetMember: "tabi" });
  assert.equal(backward.targetSec, 5025);
  assert.equal(backward.targetTime, "01:23:45");
  assert.equal(backward.link, "https://chzzk.naver.com/video/101?currentTime=5025");

  // 기준점 그대로도 같은 장면으로 이어진다
  const atAnchor = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 1800, targetMember: "lize" });
  assert.equal(atAnchor.targetSec, 900);
  assert.equal(atAnchor.targetTime, "00:15:00");
});

test("명령 한 번으로 결과를 보여 주고, [10초 전] 은 다시 계산한다", async () => {
  const kv = makeKV();
  const first = await commandResult({ 날짜: "2026.12.25", 멤버: "타비", 시간: "01:23:45", 대상: "리제" }, kv);
  const data = first.response.data;
  assert.equal(first.response.type, 4);
  assert.equal(data.flags, 64, "본인만 보기");
  assert.match(data.content, /^타비 01:23:45 → 리제 01:08:45/);
  assert.match(textOf(first.response), /같은 장면을 찾았어요\. 자동으로 이동하지 않으면 01:08:45부터 재생해 주세요\./);
  assert.match(textOf(first.response), /보정 상태: 보정 완료/);
  assert.match(textOf(first.response), /기준 영상: 아라하시 타비 · 01:23:45/);
  assert.match(textOf(first.response), /대상: 아카네 리제 · 01:08:45/);
  assert.deepEqual(linkUrls(data), ["https://chzzk.naver.com/video/102?currentTime=4125"]);

  const labels = buttonsOf(data).map((button) => button.label);
  assert.deepEqual(labels, ["리제 다시보기 열기", "10초 전", "시점 변경", "채널에 공유"]);
  for (const id of customIds(data)) {
    if (id) assert.equal(id.startsWith("pov:"), true, `모든 식별자는 pov: — ${id}`);
  }

  const sid = sessionIdOf(data, "back");
  const back = await component(`pov:back:${sid}`, kv);
  const nextText = textOf(back);
  assert.equal(back.type, 7, "결과 메시지를 그대로 고친다");
  assert.match(nextText, /타비 01:23:35 → 리제 01:08:35/);
  assert.deepEqual(linkUrls(back.data), ["https://chzzk.naver.com/video/102?currentTime=4115"]);
  assert.equal((await sessionOf(kv, sid)).sourceSec, 5015);

  // 시점 변경 → 대상 선택 화면
  const change = await component(`pov:change:${sid}`, kv);
  assert.equal(change.type, 7);
  const targetSelect = selectsOf(change.data).find((select) => select.custom_id === `pov:target:${sid}`);
  assert.ok(targetSelect);
  assert.deepEqual(targetSelect.options.map((option) => option.value), ["lize"]);
  assert.ok(buttonsOf(change.data).some((button) => button.custom_id === `pov:all:${sid}` && button.label === "전체 보기"));
  assert.equal((await sessionOf(kv, sid)).targetMember, null);
});

test("[10초 전] 이 영상 시작보다 앞이면 거절한다", () => {
  assert.equal(shiftBack(10), 0);
  assert.equal(shiftBack(9), null);
  assert.equal(shiftBack(5), null);
  assert.equal(shiftBack(null), null);
});

// ---- 시간 생략·주요 장면·입력 창 ----

test("시간을 생략하면 '어느 장면을 볼까요?' 와 장면·시간 입력을 보여 준다", async () => {
  const kv = makeKV();
  const picker = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi" }, kv);
  const data = picker.response.data;
  assert.equal(data.flags, 64);
  assert.match(data.content, /^어느 장면을 볼까요\?/);
  const buttons = buttonsOf(data);
  const scene = buttons.find((button) => button.label === "게임 시작");
  assert.ok(scene, "등록된 주요 장면 버튼");
  assert.match(scene.custom_id, /^pov:scene:/);
  assert.ok(buttons.some((button) => button.label === "시간 입력" && /^pov:time:/.test(button.custom_id)));

  // 장면을 고르면 저장된 기준점으로 계산 → 다음은 대상 선택
  const sid = scene.custom_id.split(":")[2];
  const afterScene = await component(scene.custom_id, kv);
  assert.equal(afterScene.type, 7);
  assert.match(textOf(afterScene), /어느 멤버의 시점으로 볼까요/);
  const targetSelect = selectsOf(afterScene.data).find((select) => select.custom_id === `pov:target:${sid}`);
  assert.deepEqual(targetSelect.options.map((option) => option.value), ["lize"]);

  const chosen = await component(`pov:target:${sid}`, kv, { values: ["lize"] });
  assert.equal(chosen.type, 7);
  assert.match(textOf(chosen), /타비 00:30:00 → 리제 00:15:00/);
  assert.deepEqual(linkUrls(chosen.data), ["https://chzzk.naver.com/video/102?currentTime=900"]);

  // 장면에 대상까지 이미 있으면 장면 클릭 한 번으로 결과
  const kv2 = makeKV();
  const withTarget = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 대상: "lize" }, kv2);
  const sceneButton = buttonsOf(withTarget.response.data).find((button) => button.label === "게임 시작");
  const direct = await component(sceneButton.custom_id, kv2);
  assert.match(textOf(direct), /타비 00:30:00 → 리제 00:15:00/);
  assert.match(textOf(direct), /보정 상태: 보정 완료/);
});

test("[시간 입력] 버튼은 바로 입력 창을 열고, 제출하면 검증 뒤 계산한다", async () => {
  const kv = makeKV();
  const picker = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 대상: "lize" }, kv);
  const timeButton = buttonsOf(picker.response.data).find((button) => button.label === "시간 입력");
  const sid = timeButton.custom_id.split(":")[2];

  const modalOpen = await component(timeButton.custom_id, kv);
  assert.equal(modalOpen.type, 9, "모달 응답");
  assert.equal(modalOpen.data.custom_id, `pov:time_modal:${sid}`);
  const input = modalOpen.data.components[0].components[0];
  assert.equal(input.custom_id, "시간");
  assert.match(input.label, /HH:MM:SS/);
  assert.equal(input.min_length, 8);
  assert.equal(input.max_length, 8);

  const bad = await modalSubmit(`pov:time_modal:${sid}`, "01:60:00", kv);
  assert.equal(bad.type, 4);
  assert.equal(bad.data.flags, 64);
  assert.equal(bad.data.content, POV_MESSAGES.BAD_TIME_RANGE);
  assert.equal((await sessionOf(kv, sid)).sourceSec, null, "잘못된 시간은 저장하지 않는다");

  const good = await modalSubmit(`pov:time_modal:${sid}`, "01:23:45", kv);
  assert.equal(good.type, 7);
  assert.match(textOf(good), /타비 01:23:45 → 리제 01:08:45/);
  assert.deepEqual(linkUrls(good.data), ["https://chzzk.naver.com/video/102?currentTime=4125"]);
});

test("같은 날 합방이 여러 개면 먼저 제목·날짜·시각·참가자로 고르게 한다", async () => {
  const kv = makeKV();
  const picker = await commandResult({ 날짜: "2026.12.20", 멤버: "tabi", 시간: "01:00:00" }, kv);
  const data = picker.response.data;
  const select = selectsOf(data).find((candidate) => /^pov:event:/.test(candidate.custom_id));
  assert.ok(select, "합방 선택 상자");
  assert.deepEqual(select.options.map((option) => option.value), ["demo-1220-a", "demo-1220-b"]);
  assert.equal(select.options[0].label, "테스트 합방 A");
  assert.match(select.options[0].description, /2026\.12\.20 19:00~21:00 · 타비, 리제/);
  assert.match(select.options[1].description, /타비, 히나/);
  const sid = select.custom_id.split(":")[2];
  assert.equal((await sessionOf(kv, sid)).eventId, null);

  const chosen = await component(select.custom_id, kv, { values: ["demo-1220-a"] });
  assert.equal(chosen.type, 7);
  assert.match(textOf(chosen), /어느 멤버의 시점으로 볼까요/);
  const targetSelect = selectsOf(chosen.data).find((candidate) => candidate.custom_id === `pov:target:${sid}`);
  assert.deepEqual(targetSelect.options.map((option) => option.value), ["lize"]);

  const result = await component(`pov:target:${sid}`, kv, { values: ["lize"] });
  assert.match(textOf(result), /타비 01:00:00 → 리제 00:55:00/);
  assert.deepEqual(linkUrls(result.data), ["https://chzzk.naver.com/video/112?currentTime=3300"]);
});

// ---- 경계값 ----

test("경계값 — 00:15:00 은 00:00:00, 00:14:59 는 구간 없음, 영상 길이와 같은 초도 거절", () => {
  const demo = eventOf("demo-1225");
  const zero = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 900, targetMember: "lize" });
  assert.equal(zero.targetSec, 0);
  assert.equal(zero.targetTime, "00:00:00");
  assert.equal(zero.link, "https://chzzk.naver.com/video/102?currentTime=0");

  const under = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 899, targetMember: "lize" });
  assert.equal(under.targetSec, null);
  assert.equal(under.ok, false);
  assert.equal(under.reason, "out_of_range");
  assert.equal(under.link, null);

  const atEnd = computeShift({ event: demo, sourceMember: "tabi", sourceSec: 9000, targetMember: "lize" });
  assert.equal(atEnd.targetSec, null);
  assert.equal(atEnd.reason, "out_of_range");

  const boundary = eventOf("demo-boundary");
  assert.equal(computeShift({ event: boundary, sourceMember: "tabi", sourceSec: 900, targetMember: "lize" }).targetSec, 0);
  assert.equal(computeShift({ event: boundary, sourceMember: "tabi", sourceSec: 1900, targetMember: "lize" }).reason, "out_of_range");
  assert.equal(computeShift({ event: boundary, sourceMember: "tabi", sourceSec: 3600, targetMember: "lize" }).reason, "out_of_range");
});

test("경계 밖이면 '해당 구간 없음' 만 보여 주고 링크·공유 버튼을 만들지 않는다", async () => {
  const kv = makeKV();
  const under = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "00:14:59", 대상: "lize" }, kv);
  assert.match(under.response.data.content, /타비 00:14:59 → 리제 해당 구간 없음/);
  assert.match(textOf(under.response), /해당 구간 없음/);
  assert.deepEqual(linkUrls(under.response.data), []);
  assert.equal(buttonsOf(under.response.data).some((button) => button.label === "채널에 공유"), false);

  const atEnd = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "02:30:00", 대상: "lize" }, kv);
  assert.match(textOf(atEnd.response), /해당 구간 없음/);
  assert.deepEqual(linkUrls(atEnd.response.data), []);

  const upper = await commandResult({ 날짜: "2026.12.26", 멤버: "tabi", 시간: "00:31:40", 대상: "lize" }, kv);
  assert.match(textOf(upper.response), /해당 구간 없음/);
  assert.deepEqual(linkUrls(upper.response.data), []);

  const edge = await commandResult({ 날짜: "2026.12.26", 멤버: "tabi", 시간: "00:15:00", 대상: "lize" }, kv);
  assert.match(textOf(edge.response), /타비 00:15:00 → 리제 00:00:00/);
  assert.deepEqual(linkUrls(edge.response.data), ["https://chzzk.naver.com/video/302?currentTime=0"]);
});

// ---- 예외 처리: 비공개·삭제·미참여·분할 누락·보정 상태 ----

test("예외 대상은 링크를 만들지 않는다 — 비공개·삭제·미참여·누락 구간·예상·보정 대기", async () => {
  const edge = eventOf("demo-edge");

  const normal = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "lize", part: 1 });
  assert.equal(normal.targetSec, 600);
  assert.equal(normal.link, "https://chzzk.naver.com/video/211?currentTime=600");

  const deleted = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "hina", part: 1 });
  assert.equal(deleted.reason, "deleted");
  assert.equal(deleted.link, null);

  const priv = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "mashiro", part: 1 });
  assert.equal(priv.reason, "private");
  assert.equal(priv.link, null);

  const estimated = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "nana", part: 1 });
  assert.equal(estimated.status, "estimated");
  assert.equal(estimated.statusLabel, "예상 시점");
  assert.equal(estimated.targetSec, 800);
  assert.equal(estimated.link, null);

  const pending = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "rin", part: 1 });
  assert.equal(pending.reason, "pending");
  assert.equal(pending.targetSec, null);
  assert.equal(pending.statusLabel, "보정 대기");
  assert.equal(pending.link, null);

  const stranger = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "yuni", part: 1 });
  assert.equal(stranger.reason, "not_participant");
  assert.equal(stranger.targetSec, null);
  assert.equal(stranger.link, null);

  // 분할 영상: 같은 회차 안에서만. 리제는 1회차만 등록돼 있어 2회차는 구간 없음
  const part2 = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 300, targetMember: "lize", part: 2 });
  assert.equal(part2.reason, "missing_segment");
  assert.equal(part2.targetSec, null);
  assert.equal(part2.link, null);

  const part2Self = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 300, targetMember: "riko", part: 2 });
  assert.equal(part2Self.reason, "missing_segment");
  assert.equal(part2Self.link, null);

  // 같은 시간이라도 1회차로 보면 연결된다
  const part1 = computeShift({ event: edge, sourceMember: "tabi", sourceSec: 900, targetMember: "riko", part: 1 });
  assert.equal(part1.targetSec, 600);
  assert.equal(part1.link, "https://chzzk.naver.com/video/261?currentTime=600");
});

test("결과 화면도 예외별 안내 문구만 바꾸고 링크·공유는 만들지 않는다", async () => {
  const kv = makeKV();
  for (const [target, pattern] of [
    ["hina", /삭제돼 링크를 만들지 않았어요/],
    ["mashiro", /비공개라 링크를 만들지 않았어요/],
    ["nana", /예상 시점/],
    ["rin", /아직 보정 전이에요/],
    ["yuni", /참여하지 않았어요/],
  ]) {
    const result = await commandResult({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00", 대상: target }, kv);
    assert.equal(result.response.data.flags, 64);
    assert.match(textOf(result.response), pattern, target);
    assert.deepEqual(linkUrls(result.response.data), [], `${target} 링크 없음`);
    assert.equal(buttonsOf(result.response.data).some((button) => button.label === "채널에 공유"), false);
  }
  const estimated = await commandResult({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00", 대상: "nana" }, kv);
  assert.match(textOf(estimated.response), /보정 상태: 예상 시점/);
  assert.match(textOf(estimated.response), /나나 00:13:20/);
  const pending = await commandResult({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00", 대상: "rin" }, kv);
  assert.match(textOf(pending.response), /보정 상태: 보정 대기/);
});

test("분할 영상은 회차를 고르게 하고, 고른 회차 안에서만 계산한다", async () => {
  const kv = makeKV();
  const picker = await commandResult({ 날짜: "2026.12.27", 멤버: "tabi" }, kv);
  const partSelect = selectsOf(picker.response.data).find((select) => /^pov:part:/.test(select.custom_id));
  assert.ok(partSelect, "회차 선택 상자");
  assert.deepEqual(partSelect.options.map((option) => option.value), ["1", "2"]);
  assert.match(partSelect.options[0].label, /1회차 · 00:00:00~00:29:59/);
  assert.equal(partSelect.options[1].description, "보정 완료");
  const sid = partSelect.custom_id.split(":")[2];

  const afterPart = await component(partSelect.custom_id, kv, { values: ["2"] });
  assert.equal(afterPart.type, 7);
  assert.match(afterPart.data.content, /어느 장면을 볼까요\?/);
  assert.equal((await sessionOf(kv, sid)).part, 2);

  const sceneButton = buttonsOf(afterPart.data).find((button) => button.label === "게임 시작");
  const toTarget = await component(sceneButton.custom_id, kv);
  const targetSelect = selectsOf(toTarget.data).find((select) => select.custom_id === `pov:target:${sid}`);
  assert.ok(targetSelect.options.some((option) => option.value === "lize"));
  // 2회차 기준점 00:05:00 이 저장된다
  assert.equal((await sessionOf(kv, sid)).sourceSec, 300);

  const lize = await component(`pov:target:${sid}`, kv, { values: ["lize"] });
  assert.match(textOf(lize), /해당 구간 없음/);
  assert.deepEqual(linkUrls(lize.data), []);

  // 1회차를 고르면 같은 장면이 이어진다
  const kv1 = makeKV();
  const picker1 = await commandResult({ 날짜: "2026.12.27", 멤버: "tabi", 시간: "00:15:00" }, kv1);
  const partSelect1 = selectsOf(picker1.response.data).find((select) => /^pov:part:/.test(select.custom_id));
  const sid1 = partSelect1.custom_id.split(":")[2];
  const afterPart1 = await component(partSelect1.custom_id, kv1, { values: ["1"] });
  const target1 = selectsOf(afterPart1.data).find((select) => select.custom_id === `pov:target:${sid1}`);
  const result1 = await component(target1.custom_id, kv1, { values: ["lize"] });
  assert.match(textOf(result1), /타비 00:15:00 → 리제 00:10:00/);
  assert.deepEqual(linkUrls(result1.data), ["https://chzzk.naver.com/video/211?currentTime=600"]);
});

// ---- 전체 보기 ----

test("'전체 보기' 는 참여 멤버별 재생 시간·상태를 한 번에 보여 준다", async () => {
  const kv = makeKV();
  const first = await commandResult({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00" }, kv);
  const targetSelect = selectsOf(first.response.data).find((select) => /^pov:target:/.test(select.custom_id));
  assert.ok(targetSelect);
  const sid = sessionIdOf(first.response.data, "target");
  const all = await component(`pov:all:${sid}`, kv);
  assert.equal(all.type, 7);
  const text = textOf(all);
  assert.match(text, /리제 — 00:10:00 \(보정 완료\)/);
  assert.match(text, /히나 — 00:11:40 \(삭제됨\)/);
  assert.match(text, /마시로 — 00:13:20 \(비공개\)/);
  assert.match(text, /나나 — 00:13:20 \(예상 시점\)/);
  assert.match(text, /린 — 보정 대기/);

  const urls = linkUrls(all.data);
  assert.deepEqual(urls, ["https://chzzk.naver.com/video/411?currentTime=600"]);
  assert.equal((await sessionOf(kv, sid)).targetMember, "all");

  // 전체 보기에서도 10초 전은 전부 다시 계산
  const back = await component(`pov:back:${sid}`, kv);
  assert.match(textOf(back), /리제 — 00:09:50 \(보정 완료\)/);
  assert.match(textOf(back), /히나 — 00:11:30 \(삭제됨\)/);
  assert.deepEqual(linkUrls(back.data), ["https://chzzk.naver.com/video/411?currentTime=590"]);
});

// ---- 공유 ----

test("기본은 비공개 — [채널에 공유] 를 누른 경우에만 공개 메시지를 한 번 보낸다", async () => {
  const kv = makeKV();
  const first = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, kv);
  const sid = sessionIdOf(first.response.data, "back");
  assert.equal(kv.map.has(`channel:${TEST_CHANNEL}`), false);
  assert.equal((await sessionOf(kv, sid)).shared, false);

  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return jsonResponse({ id: "msg-1" }, 201);
  };
  const shared = await handlePovComponent({
    env: povEnv(kv),
    interaction: componentInteraction(`pov:share:${sid}`),
    fetchImpl,
    now: NOW,
  });
  assert.equal(shared.type, 4);
  assert.equal(shared.data.flags, 64);
  assert.equal(shared.data.content, POV_MESSAGES.SHARED);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://discord.com/api/v10/channels/555/messages");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.authorization, "Bot bot-token");
  const posted = JSON.parse(calls[0].init.body);
  assert.match(posted.content, /타비 01:23:45 → 리제 01:08:45/);
  assert.match(posted.embeds[0].description, /01:08:45/);
  assert.deepEqual(posted.components[0].components.map((component) => component.url), [
    "https://chzzk.naver.com/video/102?currentTime=4125",
  ]);
  assert.equal(posted.allowed_mentions.parse.length, 0);
  assert.equal((await sessionOf(kv, sid)).shared, true);

  // 같은 세션에서 다시 누르면 막는다
  const again = await handlePovComponent({
    env: povEnv(kv),
    interaction: componentInteraction(`pov:share:${sid}`),
    fetchImpl,
    now: NOW,
  });
  assert.equal(again.data.content, POV_MESSAGES.ALREADY_SHARED);
  assert.equal(calls.length, 1, "두 번째는 올리지 않는다");
});

test("공유가 막히면 결과는 그대로 두고 본인에게만 사유를 알린다 — 권한 없음·공개 결과 없음", async () => {
  const kv = makeKV();
  const first = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, kv);
  const sid = sessionIdOf(first.response.data, "back");

  const deniedCalls = [];
  const denied = await handlePovComponent({
    env: povEnv(kv),
    interaction: componentInteraction(`pov:share:${sid}`),
    fetchImpl: async (url, init = {}) => {
      deniedCalls.push({ url: String(url), init });
      return jsonResponse({ message: "Missing Permissions", code: 50013 }, 403);
    },
    now: NOW,
  });
  assert.equal(denied.type, 4);
  assert.equal(denied.data.flags, 64);
  assert.equal(denied.data.content, POV_MESSAGES.SHARE_FORBIDDEN);
  assert.equal(deniedCalls.length, 1);
  assert.equal((await sessionOf(kv, sid)).shared, false, "실패하면 다시 시도할 수 있다");

  // 공개 결과가 없는 대상(비공개)은 공유 자체를 막는다
  const kv2 = makeKV();
  const privateStart = await commandResult({ 날짜: "2026.12.24", 멤버: "tabi", 시간: "00:15:00", 대상: "mashiro" }, kv2);
  const sid2 = sessionIdOf(privateStart.response.data, "back");
  const noShare = await handlePovComponent({
    env: povEnv(kv2),
    interaction: componentInteraction(`pov:share:${sid2}`),
    fetchImpl: async () => {
      throw new Error("부르면 안 됨");
    },
    now: NOW,
  });
  assert.equal(noShare.data.content, POV_MESSAGES.NOTHING_TO_SHARE);
  assert.equal(buildSharePayload({ event: eventOf("demo-exceptions"), session: await sessionOf(kv2, sid2) }), null);
});

test("공유 메시지에는 공개·검수 완료 링크만 실린다", () => {
  const edge = eventOf("demo-edge");
  const payload = buildSharePayload({
    event: edge,
    session: { id: "s1", sourceMember: "tabi", sourceSec: 900, part: 1, targetMember: "all" },
  });
  assert.ok(payload);
  const text = JSON.stringify(payload);
  assert.equal(text.includes("231"), false, "비공개 영상 ID 없음");
  assert.equal(text.includes("221"), false, "삭제 영상 ID 없음");
  assert.equal(text.includes("241"), false, "예상 시점 영상 ID 없음");
  assert.equal(text.includes("251"), false, "보정 대기 영상 ID 없음");
  assert.match(payload.description || payload.embeds[0].description, /리제 — 00:10:00/);
});

// ---- 권한·세션 만료·조회 실패 구분 ----

test("다른 사람이 버튼을 누르면 막고 세션은 건드리지 않는다", async () => {
  const kv = makeKV();
  const first = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, kv);
  const sid = sessionIdOf(first.response.data, "back");
  const before = JSON.stringify(await sessionOf(kv, sid));

  for (const customId of [`pov:back:${sid}`, `pov:change:${sid}`, `pov:share:${sid}`, `pov:all:${sid}`]) {
    const blocked = await component(customId, kv, { userId: OTHER.id });
    assert.equal(blocked.type, 4);
    assert.equal(blocked.data.flags, 64);
    assert.equal(blocked.data.content, POV_MESSAGES.NOT_YOURS);
  }
  const blockedModal = await modalSubmit(`pov:time_modal:${sid}`, "01:23:45", kv, { userId: OTHER.id });
  assert.equal(blockedModal.data.content, POV_MESSAGES.NOT_YOURS);
  const blockedPick = await component(`pov:time:${sid}`, kv, { userId: OTHER.id });
  assert.equal(blockedPick.data.content, POV_MESSAGES.NOT_YOURS);

  assert.equal(JSON.stringify(await sessionOf(kv, sid)), before, "세션 변경 없음");
});

test("만료되거나 없는 요청은 다시 실행하라고 안내한다", async () => {
  const kv = makeKV();
  const first = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, kv);
  const sid = sessionIdOf(first.response.data, "back");

  const expired = await handlePovComponent({
    env: povEnv(kv),
    interaction: componentInteraction(`pov:back:${sid}`),
    now: NOW + 900 * 1000 + 1,
  });
  assert.equal(expired.data.content, POV_MESSAGES.EXPIRED);

  const missing = await component("pov:back:deadbeef", kv);
  assert.equal(missing.data.content, POV_MESSAGES.EXPIRED);

  const unknownAction = await component(`pov:unknown:${sid}`, kv);
  assert.equal(unknownAction.data.content, POV_MESSAGES.NOT_FOUND);
});

test("자료가 없는 경우와 조회 실패를 구분한다", async () => {
  const kv = makeKV();
  const none = await commandResult({ 날짜: "2026.12.01", 멤버: "tabi", 시간: "00:10:00" }, kv);
  assert.equal(none.response.data.content, POV_MESSAGES.NO_EVENT);
  assert.equal(none.response.data.flags, 64);

  const failed = await povCommand({
    env: povEnv(kv),
    interaction: cmdInteraction({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45" }),
    now: NOW,
    loadEvents: () => {
      throw new Error("lookup failed");
    },
  });
  assert.equal(failed.response.data.content, POV_MESSAGES.LOOKUP_ERROR);
  assert.notEqual(failed.response.data.content, POV_MESSAGES.NO_EVENT);

  // 버튼 처리 중 조회 실패도 같은 안내
  const first = await commandResult({ 날짜: "2026.12.25", 멤버: "tabi", 시간: "01:23:45", 대상: "lize" }, kv);
  const sid = sessionIdOf(first.response.data, "back");
  const buttonFailed = await handlePovComponent({
    env: povEnv(kv),
    interaction: componentInteraction(`pov:back:${sid}`),
    now: NOW,
    loadEvents: () => {
      throw new Error("lookup failed");
    },
  });
  assert.equal(buttonFailed.data.content, POV_MESSAGES.LOOKUP_ERROR);
});

// ---- Discord 라우터 연결 ----

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const der = publicKey.export({ format: "der", type: "spki" });
const publicKeyHex = der.subarray(der.length - 32).toString("hex");

function signedRequest(body) {
  const timestamp = "1765632000";
  const signature = sign(null, Buffer.concat([Buffer.from(timestamp, "utf8"), Buffer.from(body, "utf8")]), privateKey).toString("hex");
  return new Request("https://bot.test/interactions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature-ed25519": signature,
      "x-signature-timestamp": timestamp,
    },
    body,
  });
}

function makeCtx() {
  const jobs = [];
  return { jobs, waitUntil(promise) { jobs.push(promise); }, passThroughOnException() {} };
}

test("라우터 — /다른시점 명령·버튼·입력 창이 pov: 식별자로 연결된다", async () => {
  const kv = makeKV();
  const routerEnv = {
    DISCORD_PUBLIC_KEY: publicKeyHex,
    DISCORD_APP_ID: "app-id",
    DISCORD_BOT_TOKEN: "bot-token",
    STELNOTE_KV: kv,
    ENABLE_POV: "1",
    POV_FIXTURE: "1",
    STELNOTE_API_BASE: "https://api.test",
  };
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const target = String(url);
    if (target.includes("/api/maintenance")) return jsonResponse({ ok: true, all: false, locked: {}, features: [], updatedAt: 0 });
    calls.push({ url: target, init });
    return jsonResponse({ id: "shared-1" }, 201);
  };
  try {
    const command = {
      type: 2,
      id: "1",
      token: "interaction-token",
      guild_id: TEST_GUILD,
      channel_id: TEST_CHANNEL,
      member: { user: USER },
      data: {
        name: "다른시점",
        options: [
          { name: "날짜", type: 3, value: "2026.12.25" },
          { name: "멤버", type: 3, value: "tabi" },
          { name: "시간", type: 3, value: "01:23:45" },
          { name: "대상", type: 3, value: "lize" },
        ],
      },
    };
    const response = await worker.fetch(signedRequest(JSON.stringify(command)), routerEnv, makeCtx());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.type, 4);
    assert.equal(body.data.flags, 64);
    assert.match(body.data.content, /타비 01:23:45 → 리제 01:08:45/);
    const shareId = allComponents(body.data).find((component) => component.custom_id && component.custom_id.startsWith("pov:share:")).custom_id;
    const sid = shareId.split(":")[2];

    // 입력 창 버튼 → 모달
    const modalOpen = await (
      await worker.fetch(
        signedRequest(JSON.stringify({ type: 3, token: "t", guild_id: TEST_GUILD, channel_id: TEST_CHANNEL, member: { user: USER }, data: { custom_id: `pov:time:${sid}` } })),
        routerEnv,
        makeCtx()
      )
    ).json();
    assert.equal(modalOpen.type, 9);
    assert.equal(modalOpen.data.custom_id, `pov:time_modal:${sid}`);

    // 모달 제출 → 같은 메시지 갱신
    const modalSubmitResponse = await (
      await worker.fetch(
        signedRequest(
          JSON.stringify({
            type: 5,
            token: "t",
            guild_id: TEST_GUILD,
            channel_id: TEST_CHANNEL,
            member: { user: USER },
            data: { custom_id: `pov:time_modal:${sid}`, components: [{ type: 1, components: [{ type: 4, custom_id: "시간", value: "01:23:35" }] }] },
          })
        ),
        routerEnv,
        makeCtx()
      )
    ).json();
    assert.equal(modalSubmitResponse.type, 7);
    assert.match(textOf(modalSubmitResponse), /리제 01:08:35/);

    // [채널에 공유] → 채널로 공개 메시지
    const shared = await (
      await worker.fetch(
        signedRequest(JSON.stringify({ type: 3, token: "t", guild_id: TEST_GUILD, channel_id: TEST_CHANNEL, member: { user: USER }, data: { custom_id: `pov:share:${sid}` } })),
        routerEnv,
        makeCtx()
      )
    ).json();
    assert.equal(shared.data.content, POV_MESSAGES.SHARED);
    assert.equal(calls.filter((call) => call.url.endsWith("/channels/555/messages")).length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("라우터 — 기능이 꺼져 있으면 /다른시점 도 pov: 버튼도 작동하지 않는다", async () => {
  const kv = makeKV();
  const offEnv = {
    DISCORD_PUBLIC_KEY: publicKeyHex,
    DISCORD_APP_ID: "app-id",
    STELNOTE_KV: kv,
    STELNOTE_API_BASE: "https://api.test",
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("/api/maintenance")) return jsonResponse({ ok: true, all: false, locked: {}, features: [], updatedAt: 0 });
    return jsonResponse({}, 404);
  };
  try {
    const command = {
      type: 2,
      token: "t",
      guild_id: TEST_GUILD,
      channel_id: TEST_CHANNEL,
      member: { user: USER },
      data: { name: "다른시점", options: [{ name: "날짜", value: "2026.12.25" }, { name: "멤버", value: "tabi" }] },
    };
    const body = await (await worker.fetch(signedRequest(JSON.stringify(command)), offEnv, makeCtx())).json();
    assert.equal(body.type, 4);
    assert.equal(body.data.flags, 64);
    assert.equal(body.data.content, POV_MESSAGES.OFF);

    const componentBody = await (
      await worker.fetch(
        signedRequest(JSON.stringify({ type: 3, token: "t", guild_id: TEST_GUILD, channel_id: TEST_CHANNEL, member: { user: USER }, data: { custom_id: "pov:back:abc" } })),
        offEnv,
        makeCtx()
      )
    ).json();
    assert.equal(componentBody.data.content, POV_MESSAGES.OFF);

    const modalBody = await (
      await worker.fetch(
        signedRequest(JSON.stringify({ type: 5, token: "t", guild_id: TEST_GUILD, channel_id: TEST_CHANNEL, member: { user: USER }, data: { custom_id: "pov:time_modal:abc", components: [] } })),
        offEnv,
        makeCtx()
      )
    ).json();
    assert.equal(modalBody.data.content, POV_MESSAGES.OFF);
    assert.equal(kv.map.size, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
