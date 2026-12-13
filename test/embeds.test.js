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
import { clampLines, elapsedText, timeAgo, truncate } from "../src/format.js";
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
