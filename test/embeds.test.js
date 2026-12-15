import assert from "node:assert/strict";
import test from "node:test";
import {
  errorEmbed,
  listEmbed,
  memberStatusEmbed,
  noticesEmbed,
  noticeAlertEmbed,
  setupEmbed,
  statusEmbed,
  liveAlertEmbed,
} from "../src/embeds.js";
import { clampLines, durationText, elapsedText, timeAgo, truncate } from "../src/format.js";
import { mergeSeenIds } from "../src/store.js";
import { NOW, notice, statusPayload } from "./helpers.js";

const LIMITS = { title: 256, description: 4096, fieldValue: 1024, authorName: 256, footerText: 2048 };

function assertEmbedLimits(embed) {
  if (embed.title) assert.ok(embed.title.length <= LIMITS.title, `title ${embed.title.length}`);
  if (embed.description) assert.ok(embed.description.length <= LIMITS.description, `description ${embed.description.length}`);
  if (embed.author) assert.ok(embed.author.name.length <= LIMITS.authorName);
  if (embed.footer) assert.ok(embed.footer.text.length <= LIMITS.footerText);
  for (const field of embed.fields || []) {
    assert.ok(field.name.length <= 256);
    assert.ok(field.value.length <= LIMITS.fieldValue, `field ${field.name} ${field.value.length}`);
  }
  if (embed.url) assert.match(embed.url, /^https:\/\//);
}

test("긴 공지 10건도 디스코드 한도를 넘지 않는다", () => {
  const notices = Array.from({ length: 10 }, (_, index) =>
    notice({ id: 2000 + index, title: "아주 긴 공지 제목 ".repeat(12), tags: ["휴방", "시간변경"], minutesAgo: index })
  );
  const embed = noticesEmbed({ ok: true, notices, updatedAt: "2026-12-13T13:00:00.000Z" }, { now: NOW });
  assertEmbedLimits(embed);
  assert.match(embed.description, /1001|2000/);
});

test("15명 전원이 생방이어도 상태 임베드가 한도를 지킨다", () => {
  const live = Array.from({ length: 15 }, (_, index) => ({
    memberId: `m${index}`,
    memberName: "아주 긴 멤버 이름 예시",
    title: "방송 제목 ".repeat(20),
    category: "카테고리",
    viewers: 12345,
    openedAt: "2026-12-13T12:00:00.000Z",
  }));
  const embed = statusEmbed(statusPayload({ live, notice: [], standby: [] }), { now: NOW });
  assertEmbedLimits(embed);
});

test("공지 알림·생방 알림 임베드도 한도를 지킨다", () => {
  const longNotice = notice({ id: 3000, title: "제목 ".repeat(120), tags: ["휴방", "결방"] });
  const noticeEmbed = noticeAlertEmbed(longNotice);
  assertEmbedLimits(noticeEmbed);
  assert.equal(noticeEmbed.url, longNotice.url);
  assert.equal(noticeEmbed.color, 0xa9e5ff);

  const liveEmbed = liveAlertEmbed(
    {
      memberId: "tabi",
      memberName: "아라하시 타비",
      status: "LIVE",
      chzzkUrl: "https://chzzk.naver.com/live/abc",
      live: { title: "긴 제목 ".repeat(80), category: "토크", viewers: 900, openedAt: "2026-12-13T12:00:00.000Z", thumbnail: "https://img/x.jpg" },
    },
    { now: NOW }
  );
  assertEmbedLimits(liveEmbed);
  assert.match(liveEmbed.title, /방송이 시작/);
});

test("멤버 카드는 상징색과 상태를 담는다", () => {
  const payload = statusPayload({
    live: [{ memberId: "tabi", memberName: "아라하시 타비", title: "토크", openedAt: "2026-12-13T12:00:00.000Z" }],
  });
  const embed = memberStatusEmbed(payload.members[0], { now: NOW });
  assertEmbedLimits(embed);
  assert.equal(embed.color, 0xa9e5ff);
  assert.equal(embed.fields.length, 3);
});

test("설정·목록·오류 임베드는 짧고 읽기 쉽다", () => {
  const setup = setupEmbed({ channelId: "111", memberId: null, importantOnly: true });
  assert.match(setup.description, /전체 14명/);
  assert.match(setup.description, /중요 표시가 붙은 글만/);

  const list = listEmbed([
    { channelId: "111", memberId: "tabi", importantOnly: true },
    { channelId: "222", memberId: null, importantOnly: false },
  ]);
  assert.match(list.title, /2개/);
  assert.match(list.description, /아라하시 타비 · 중요만/);

  const error = errorEmbed("실패");
  assert.equal(error.color, 0xed4245);
});

test("설정 임베드는 알림 종류(전체·카페 공지만·방송 시작만)를 분명히 보여 준다", () => {
  const all = setupEmbed({ channelId: "111", memberId: null, importantOnly: false });
  assert.match(all.description, /알림 종류: \*\*전체 \(방송 시작 \+ 카페 공지\)\*\*/);
  assert.match(all.description, /새 카페 글과 치지직 방송 시작/);

  const cafe = setupEmbed({ channelId: "111", memberId: null, importantOnly: false, types: "cafe" });
  assert.match(cafe.description, /알림 종류: \*\*카페 공지만\*\*/);
  assert.match(cafe.description, /새 카페 글이 올라올 때마다/);
  assert.doesNotMatch(cafe.description, /방송이 시작될/);

  const live = setupEmbed({ channelId: "111", memberId: "tabi", importantOnly: true, types: "live" });
  assert.match(live.description, /알림 종류: \*\*방송 시작만\*\*/);
  assert.match(live.description, /치지직 방송이 시작될 때마다/);
  assert.doesNotMatch(live.description, /범위:/);
});

test("목록 임베드는 전체가 아닌 구독에 알림 종류를 붙여 보여 준다", () => {
  const list = listEmbed([
    { channelId: "111", memberId: "tabi", importantOnly: true, types: "cafe" },
    { channelId: "222", memberId: null, importantOnly: false, types: "live" },
    { channelId: "333", memberId: null, importantOnly: false },
  ]);
  assert.match(list.description, /<#111> — 아라하시 타비 · 카페 공지만 · 중요만/);
  assert.match(list.description, /<#222> — 전체 멤버 · 방송 시작만/);
  assert.match(list.description, /<#333> — 전체 멤버$/);
});

test("방종·휴방·일정공지·대기를 섹션으로 나눠 담는다", () => {
  const payload = statusPayload({
    live: [{ memberId: "lize", memberName: "아카네 리제", title: "멤버..아차차", viewers: 1200 }],
    ended: [
      {
        memberId: "tabi",
        memberName: "아라하시 타비",
        title: "명조 공방 같이 보기 !",
        durationSec: 10315,
        openedAt: "2026-12-13T11:41:00.000Z",
        endedAt: "2026-12-13T14:33:00.000Z",
      },
    ],
    dayOff: [{ memberId: "hina", memberName: "시라유키 히나", title: "류방 공지", tags: ["휴방"] }],
    schedule: [{ memberId: "rin", memberName: "아오쿠모 린", title: "오늘 30분 지각", tags: ["지각"] }],
    standby: [{ memberId: "rang", memberName: "코가네 랑" }],
  });
  const embed = statusEmbed(payload, { now: NOW });
  assertEmbedLimits(embed);
  assert.match(embed.description, /🔴 \*\*생방송 중 · 1명\*\*/);
  assert.match(embed.description, /✅ \*\*오늘 방종 · 1명\*\*/);
  assert.match(embed.description, /2시간 51분/);
  assert.match(embed.description, /https:\/\/chzzk\.naver\.com\/video\/111/);
  assert.match(embed.description, /💤 \*\*휴방 · 1명\*\*/);
  assert.match(embed.description, /📣 \*\*일정 공지 · 1명\*\*/);
  assert.match(embed.description, /⚪ \*\*아직 소식 없음 · 1명\*\*/);
  assert.match(embed.footer.text, /생방 1 · 방종 1 · 휴방 1 · 일정 1 · 대기 1/);
});

test("인원이 0명인 섹션은 빼고 footer 에 숫자로만 남긴다", () => {
  const embed = statusEmbed(
    statusPayload({ standby: [{ memberId: "rang", memberName: "코가네 랑" }, { memberId: "hina", memberName: "시라유키 히나" }] }),
    { now: NOW }
  );
  assert.doesNotMatch(embed.description, /오늘 방종|휴방 ·|일정 공지/);
  assert.match(embed.footer.text, /생방 0 · 방종 0 · 휴방 0 · 대기 2/);
});

test("멤버 카드는 방종·휴방·일정공지를 각각 그린다", () => {
  const endedPayload = statusPayload({ ended: [{ memberId: "tabi", memberName: "아라하시 타비", durationSec: 7200 }] });
  const endedEmbed = memberStatusEmbed(endedPayload.members[0], { now: NOW });
  assertEmbedLimits(endedEmbed);
  assert.match(endedEmbed.description, /오늘 방종/);
  assert.match(endedEmbed.description, /2시간 방송/);
  assert.equal(endedEmbed.color, 0xa9e5ff);

  const offPayload = statusPayload({
    dayOff: [{ memberId: "hina", memberName: "시라유키 히나", title: "류방 공지", tags: ["휴방"] }],
  });
  const offEmbed = memberStatusEmbed(offPayload.members[0], { now: NOW });
  assertEmbedLimits(offEmbed);
  assert.match(offEmbed.title, /휴방/);
  assert.match(offEmbed.description, /류방 공지/);

  const schedPayload = statusPayload({
    schedule: [{ memberId: "rin", memberName: "아오쿠모 린", title: "오늘 30분 지각", tags: ["지각"] }],
  });
  const schedEmbed = memberStatusEmbed(schedPayload.members[0], { now: NOW });
  assertEmbedLimits(schedEmbed);
  assert.match(schedEmbed.title, /일정 공지/);
});

test("방송 길이 표기", () => {
  assert.equal(durationText(10315), "2시간 51분");
  assert.equal(durationText(3660), "1시간 1분");
  assert.equal(durationText(7200), "2시간");
  assert.equal(durationText(600), "10분");
  assert.equal(durationText(45), "45초");
  assert.equal(durationText(0), "");
  assert.equal(durationText(null), "");
});

test("글자 다듬기 유틸", () => {
  assert.equal(truncate("가나다라마", 3), "가나…");
  assert.match(timeAgo("2026-12-13T12:59:00.000Z"), /^<t:\d+:R>$/);
  assert.equal(timeAgo("없는 날짜"), "");
  assert.equal(elapsedText("2026-12-13T12:00:00.000Z", NOW), "1시간 0분째");
  assert.equal(elapsedText("2026-12-13T12:59:00.000Z", NOW), "1분째");
  assert.equal(clampLines(["a", "b", "c"], 3), "a\nb\n…");
  assert.deepEqual(mergeSeenIds(["1", "2"], [{ id: "3" }, { id: "1" }]), ["1", "2", "3"]);
  assert.deepEqual(mergeSeenIds([], [{ id: "1" }], 1), ["1"]);
});
