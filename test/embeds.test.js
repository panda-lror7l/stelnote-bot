import assert from "node:assert/strict";
import test from "node:test";
import {
  errorEmbed,
  listEmbed,
  memberStatusEmbed,
  noticesEmbed,
  noticeAlertContent,
  noticeAlertEmbed,
  setupEmbed,
  statusEmbed,
  liveAlertEmbed,
} from "../src/embeds.js";
import { clampLines, durationText, elapsedText, kstShort, timeAgo, truncate } from "../src/format.js";
import { mergeSeenIds } from "../src/store.js";
import { MEMBERS, memberEmoji } from "../src/config.js";
import { NOW, notice, officialNotice, statusPayload } from "./helpers.js";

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
  assert.equal(kstShort("2026-12-16T07:53:21.177Z"), "12월 16일 오후 4:53");
  assert.equal(kstShort("2026-12-16T15:05:00.000Z"), "12월 17일 오전 12:05");
  assert.equal(kstShort("없는 날짜"), "");
  assert.equal(elapsedText("2026-12-13T12:00:00.000Z", NOW), "1시간 0분째");
  assert.equal(elapsedText("2026-12-13T12:59:00.000Z", NOW), "1분째");
  assert.equal(clampLines(["a", "b", "c"], 3), "a\nb\n…");
  assert.deepEqual(mergeSeenIds(["1", "2"], [{ id: "3" }, { id: "1" }]), ["1", "2", "3"]);
  assert.deepEqual(mergeSeenIds([], [{ id: "1" }], 1), ["1"]);
});

test("카페 알림은 제목 아래 본문 앞부분만 간결하게 보여 준다", () => {
  const target = notice({
    id: 4000,
    title: "오늘 방송!",
    tags: ["공지"],
    minutesAgo: 8,
    preview: "오후 9시에 방송 켤게요! 오고 싶긴한데 일정이 늦게 끝나서 10시에 올 수도 있을 것 같슴니다🥺",
  });
  const embed = noticeAlertEmbed(target);
  assertEmbedLimits(embed);

  const lines = embed.description.split("\n");
  assert.equal(lines[0], "> 오후 9시에 방송 켤게요! 오고 싶긴한데 일정이 늦게 끝나서 10시에 올 수도 있을 것 같슴니다🥺");
  assert.equal(lines[1], "`공지`");
  assert.equal(embed.timestamp, undefined);
  assert.equal(embed.fields, undefined);
  assert.equal(embed.author, undefined);
  assert.equal(embed.footer.text, "스텔노트 · 비공식");
  assert.equal(embed.title, "오늘 방송!", "채팅방 카드 제목은 카페 글 제목만");
  assert.equal(noticeAlertContent(target), "🧭 아라하시 타비 · ⏰ 21:00 방송", "배너 문구에 멤버 이름과 방송 시간");
  // 상대 시각 줄·긴 KST 날짜 표기는 더 이상 쓰지 않는다.
  assert.doesNotMatch(embed.description, /🕐|<t:\d+:R>/);
  assert.doesNotMatch(embed.description, /KST/);
  assert.doesNotMatch(embed.description, /12월 13일/);
});

test("카페 알림은 3,500자짜리 여러 줄 본문을 줄바꿈째 인용 블록으로 보여 준다", () => {
  const bodyLines = [];
  for (let i = 1; i <= 30; i += 1) {
    bodyLines.push(`${i}번째 줄 ${"내용 ".repeat(30).trim()}`);
    if (i === 10) bodyLines.push(""); // 빈 줄도 인용 블록 안에 남깁니다.
  }
  const body = bodyLines.join("\n").padEnd(3500, "끝");
  assert.equal(body.length, 3500);

  const embed = noticeAlertEmbed(notice({ id: 4020, title: "긴 공지", tags: ["공지"], preview: body }));
  assertEmbedLimits(embed);
  const lines = embed.description.split("\n");
  assert.equal(lines[0], `> 1번째 줄 ${"내용 ".repeat(30).trim()}`);
  assert.equal(lines[10], "> \u200b", "빈 줄은 보이지 않는 문자를 둔 인용 줄로 남는다");
  assert.equal(lines[11], `> 11번째 줄 ${"내용 ".repeat(30).trim()}`);
  assert.equal(lines[lines.length - 1], "`공지`");
  // 180자에서 잘리지 않고 끝까지 내려옵니다.
  assert.match(embed.description, /끝끝끝끝/);
  assert.ok(!embed.description.includes("…"));
});

test("3,500자를 넘는 본문은 말줄임표로 자르고 description 은 4,096자 안으로 지킨다", () => {
  const long = "가".repeat(5000);
  const embed = noticeAlertEmbed(notice({ id: 4021, title: "아주 긴 공지", tags: ["공지"], preview: long }));
  assertEmbedLimits(embed);
  assert.equal(embed.description, `> ${"가".repeat(3499)}…\n\`공지\``);

  // 줄바꿈이 아주 많아 인용 접두사까지 해서 4,096자를 넘는 경우도 안전 상한 안에서 자릅니다.
  const manyLines = noticeAlertEmbed(
    notice({ id: 4022, title: "줄 많은 공지", tags: ["공지", "휴방"], preview: "가\n".repeat(2000) })
  );
  assertEmbedLimits(manyLines);
  assert.ok(manyLines.description.length <= 4096);
  assert.ok(manyLines.description.split("\n").slice(0, -1).every((line) => line.startsWith(">")));
  assert.ok(manyLines.description.endsWith("`공지` `휴방`"), "태그 줄은 한도 안에서 유지된다");
});

test("짧은 여러 줄 본문은 빈 줄까지 모든 줄에 인용 표시가 붙는다", () => {
  const embed = noticeAlertEmbed(notice({ id: 4023, title: "줄 안내", preview: "첫 줄\n\n둘째 줄" }));
  assertEmbedLimits(embed);
  assert.equal(embed.description, "> 첫 줄\n> \u200b\n> 둘째 줄");
});

test("빈 줄은 리터럴 > 글자 없이 보이지 않는 문자를 둔 인용 줄로 내려간다", () => {
  const embed = noticeAlertEmbed(notice({ id: 4024, title: "빈 줄 확인", tags: ["공지"], preview: "첫 줄\n\n둘째 줄\n\n\n셋째 줄" }));
  assertEmbedLimits(embed);
  const lines = embed.description.split("\n");
  // clampMultiline 이 연속 빈 줄을 한 줄로 줄입니다.
  assert.deepEqual(lines, ["> 첫 줄", "> \u200b", "> 둘째 줄", "> \u200b", "> 셋째 줄", "`공지`"]);
  assert.ok(lines.slice(0, -1).every((line) => line.startsWith(">")));
  assert.ok(lines.every((line) => line !== ">"), "맨 > 만 있는 줄은 없다");
  assert.equal(lines[lines.length - 1], "`공지`", "태그 줄은 인용 밖에 남는다");
  assert.ok(embed.description.length <= 4096);
});

test("카페 알림 임베드 제목은 카페 글 제목만 두고 멤버 이름은 배너 문구에만 넣는다", () => {
  const target = notice({ id: 4010, memberId: "rin", memberName: "아오쿠모 린", menuName: "⭐│린", title: "오늘 방송!" });
  const embed = noticeAlertEmbed(target);
  assert.equal(embed.author, undefined);
  assert.equal(embed.title, "오늘 방송!");
  assert.equal(embed.fields, undefined);
  assert.equal(noticeAlertContent(target), "☁️ 아오쿠모 린 · 새 공지");
  assert.doesNotMatch(JSON.stringify(embed), /게시판|⭐│린|아오쿠모/);
});

test("멤버 이름을 모르는 예외 글은 배너 문구에도 억지 이름을 붙이지 않는다", () => {
  const unknownTarget = notice({ id: 4011, memberId: "nobody-999", memberName: "", title: "공지" });
  const unknown = noticeAlertEmbed(unknownTarget);
  assert.equal(unknown.title, "공지");
  assert.equal(unknown.author, undefined);
  assert.equal(noticeAlertContent(unknownTarget), "새 공지");

  // 이름이 비어 있어도 아는 멤버 id 면 config 에서 이름을 채웁니다.
  const viaIdTarget = notice({ id: 4012, memberId: "rin", memberName: "", title: "공지" });
  assert.equal(noticeAlertEmbed(viaIdTarget).title, "공지");
  assert.equal(noticeAlertContent(viaIdTarget), "☁️ 아오쿠모 린 · 새 공지");

  const blankTarget = notice({ id: 4013, memberName: "   ", title: "공지" });
  assert.equal(noticeAlertEmbed(blankTarget).title, "공지");
  assert.equal(noticeAlertContent(blankTarget), "🧭 아라하시 타비 · 새 공지");
});

test("멤버 이름이 아주 길어도 배너 문구·제목이 디스코드 한도를 넘지 않는다", () => {
  const target = notice({ id: 4014, title: "긴 이름", memberName: "아주긴이름".repeat(80), broadcastTime: "19:00" });
  const embed = noticeAlertEmbed(target);
  assertEmbedLimits(embed);
  assert.equal(embed.title, "긴 이름");
  assert.ok(embed.title.length <= 200);
  const content = noticeAlertContent(target);
  assert.ok(content.endsWith(" · ⏰ 19:00 방송"));
  assert.ok(content.length < 2000);
});

test("공지 알림 배너 문구에 방송 시각·휴방을 붙이고 제목은 글 제목만 둔다", () => {
  const lockedTarget = notice({
    id: 4101,
    title: "오노ㅜ은",
    preview: null,
    previewLocked: true,
    scheduleHint: "18:20 · 저챗 + 크랙 광고 방송 예정",
    broadcastTime: "18:20",
  });
  assert.equal(noticeAlertEmbed(lockedTarget).title, "오노ㅜ은");
  assert.equal(noticeAlertContent(lockedTarget), "🧭 아라하시 타비 · ⏰ 18:20 방송");

  // API 에 broadcastTime 이 없어도 StelLight 일정 힌트에서 읽는다.
  const viaHintTarget = notice({ id: 4102, title: "오늘 방송", preview: null, previewLocked: true, scheduleHint: "18:20 · 저챗" });
  assert.equal(noticeAlertEmbed(viaHintTarget).title, "오늘 방송");
  assert.equal(noticeAlertContent(viaHintTarget), "🧭 아라하시 타비 · ⏰ 18:20 방송");

  const titleTimeTarget = notice({ id: 4103, title: "저녁 8시 반에 봐요!", preview: null, previewLocked: true });
  assert.equal(noticeAlertContent(titleTimeTarget), "🧭 아라하시 타비 · ⏰ 20:30 방송");

  const dayOffTarget = notice({ id: 4104, title: "오늘은 휴방입니다", tags: ["휴방"], preview: null, previewLocked: true });
  assert.equal(noticeAlertEmbed(dayOffTarget).title, "오늘은 휴방입니다");
  assert.equal(noticeAlertContent(dayOffTarget), "🧭 아라하시 타비 · 😴 오늘 휴방");

  const rin = notice({
    id: 4106,
    memberId: "rin",
    memberName: "아오쿠모 린",
    title: "오늘 방송!",
    preview: "오후 7시쯤에 옵니다! 오늘은 멤버들이랑 멧챠 코와이한 게임을 할거에요 이따 봐요 쿠리미들!! (그리고 18~20일은 휴방이에요!)",
    broadcastTime: "19:00",
    dayOff: false,
    dayOffLabel: "18~20일 휴방",
  });
  assert.equal(noticeAlertEmbed(rin).title, "오늘 방송!");
  assert.equal(noticeAlertContent(rin), "☁️ 아오쿠모 린 · ⏰ 19:00 방송 · 😴 18~20일 휴방");

  // R-1007: 오늘 방송 + 다른 날 휴방이 섞인 린 공지 — 오늘 휴방이 아니라 방송 시각과 예정 휴방 배지를 보여 줍니다.
  const mixed = notice({
    id: 4107,
    memberId: "rin",
    memberName: "아오쿠모 린",
    title: "오늘 방송! + 휴방 공지!",
    preview:
      "오후 9시에 옵니다!\n\n14명을 위한 편지를 써볼게요 하하하\n\n그리고 이번주는 6일이 아닌 4,5일 이렇게 휴방이\n\n될 것 같습니다!!\n\n참고 부탁해요오오오옷!!!!\n\n구러면 좀 이따 봐요 쿠리미들~",
    broadcastTime: "21:00",
    dayOff: false,
    dayOffLabel: "4,5일 휴방",
    tags: ["예정 휴방", "공지"],
  });
  const mixedEmbed = noticeAlertEmbed(mixed);
  assert.equal(mixedEmbed.title, "오늘 방송! + 휴방 공지!");
  assert.equal(noticeAlertContent(mixed), "☁️ 아오쿠모 린 · ⏰ 21:00 방송 · 😴 4,5일 휴방");
  assert.ok(mixedEmbed.description.endsWith("`예정 휴방` `공지`"));
});

test("배너 문구는 시간·휴방 정보가 없으면 멤버 이름 · 새 공지로 채운다", () => {
  assert.equal(
    noticeAlertContent(notice({ id: 4110, memberId: "hiyori", memberName: "하나요 히요리", title: "토요일 ! !", broadcastTime: "20:00" })),
    "👻 하나요 히요리 · ⏰ 20:00 방송"
  );
  assert.equal(
    noticeAlertContent(notice({ id: 4111, memberId: "hiyori", memberName: "하나요 히요리", title: "오늘은 휴방", tags: ["휴방"], dayOff: true, dayOffLabel: "오늘 휴방" })),
    "👻 하나요 히요리 · 😴 오늘 휴방"
  );
  assert.equal(
    noticeAlertContent(notice({ id: 4112, memberId: "rin", memberName: "아오쿠모 린", title: "주말 공지" })),
    "☁️ 아오쿠모 린 · 새 공지"
  );
  assert.equal(noticeAlertContent(notice({ id: 4113, memberId: "nobody-999", memberName: "", title: "공지" })), "새 공지");
  assert.equal(
    noticeAlertContent(notice({ id: 4114, memberId: "nobody-999", memberName: "외부인", title: "공지", broadcastTime: "19:00" })),
    "외부인 · ⏰ 19:00 방송"
  );
});

test("제목이 아주 길어도 배너 문구에 멤버 이름·방송 시간이 남고, 카드 제목은 200자 안으로 자른다", () => {
  const target = notice({ id: 4105, title: "아주 긴 제목 ".repeat(60), preview: "20:00 방송" });
  const long = noticeAlertEmbed(target);
  assert.equal(noticeAlertContent(target), "🧭 아라하시 타비 · ⏰ 20:00 방송");
  assert.match(long.title, /^아주 긴 제목 /);
  assert.ok(long.title.length <= 200);
  assertEmbedLimits(long);
});

test("본문을 못 읽은 글은 카페로 짧게 안내한다", () => {
  const locked = noticeAlertEmbed(notice({ id: 4001, title: "회원 전용", preview: null, previewLocked: true }));
  assert.match(locked.description, /회원 전용 글이라 본문 미리보기를 불러올 수 없어요/);

  const missing = noticeAlertEmbed(notice({ id: 4002, title: "사진 글", preview: null }));
  assert.match(missing.description, /본문 미리보기는 카페에서 확인해 주세요/);
  assert.doesNotMatch(missing.description, /회원 전용/);
});

test("알림 본문에는 상대 시각 줄이 없고 날짜 없이 바로 안내가 이어진다", () => {
  const embed = noticeAlertEmbed(notice({ id: 4003, title: "옛 글" }));
  assert.match(embed.description, /^> 본문 미리보기는 카페에서 확인해 주세요/);
  assert.doesNotMatch(embed.description, /🕐|<t:\d+:R>/);
  assert.doesNotMatch(embed.description, /KST/);
});

test("/공지 보기 목록에도 작성 시각과 본문 한 줄이 붙는다", () => {
  const notices = [
    notice({ id: 5000, title: "휴방 안내", tags: ["휴방"], minutesAgo: 3, preview: "오늘은 쉬어 갑니다. 내일 봬요!" }),
    notice({ id: 5001, title: "사진 글", minutesAgo: 30, preview: null, previewLocked: true }),
  ];
  const embed = noticesEmbed({ ok: true, notices }, { now: NOW });
  assertEmbedLimits(embed);
  const seconds = Math.floor(Date.parse(notices[0].timestamp) / 1000);
  assert.match(embed.description, new RegExp(`\\*\\*\\[휴방 안내\\]\\(https://cafe\\.naver\\.com/tteokbokk1/5000\\)\\*\\*\\n> 아라하시 타비 · <t:${seconds}:R>\\n> 오늘은 쉬어 갑니다\\.`));
  assert.doesNotMatch(embed.description, /회원 전용 글이라/);
  assert.match(embed.description, /\*\*\[사진 글\]/);
});

test("회원 전용 글에는 잠금 안내와 StelLight 오늘 일정을 함께 보여 준다", () => {
  const locked = notice({
    id: 6000,
    memberId: "lize",
    memberName: "아카네 리제",
    title: "오노ㅜ은",
    preview: null,
    previewLocked: true,
    scheduleHint: "18:20 · 저챗 + 크랙 광고 방송 예정",
  });
  const embed = noticeAlertEmbed(locked);
  assertEmbedLimits(embed);
  const lines = embed.description.split("\n");
  assert.equal(lines[0], "> 🔒 회원 전용 글이라 본문 미리보기를 불러올 수 없어요.");
  assert.equal(lines[1], "> 📅 오늘 일정 · 18:20 · 저챗 + 크랙 광고 방송 예정 (StelLight · MIT)");
  assert.equal(embed.author, undefined);
  assert.equal(embed.footer.text, "스텔노트 · 비공식");

  // 미리보기를 못 읽은 다른 경우에도 같은 줄이 붙는다.
  const missing = noticeAlertEmbed(
    notice({ id: 6001, title: "사진 글", preview: null, scheduleHint: "오늘 휴방" })
  );
  assert.match(missing.description, /> 📅 오늘 일정 · 오늘 휴방 \(StelLight · MIT\)/);
});

test("본문 미리보기가 있으면 StelLight 일정 줄은 붙이지 않는다", () => {
  const open = noticeAlertEmbed(
    notice({ id: 6002, title: "오늘 방송!", preview: "오후 9시에 켤게요", scheduleHint: "18:20 · 저챗" })
  );
  assert.doesNotMatch(open.description, /StelLight/);
  assert.match(open.description, /> 오후 9시에 켤게요/);
});

test("/공지 보기 목록에서도 미리보기가 없으면 StelLight 오늘 일정을 한 줄로 보여 준다", () => {
  const notices = [
    notice({ id: 6100, title: "공개 글", preview: "본문 앞부분", scheduleHint: "18:20 · 저챗" }),
    notice({
      id: 6101,
      memberId: "lize",
      memberName: "아카네 리제",
      title: "오노ㅜ은",
      preview: null,
      previewLocked: true,
      scheduleHint: "18:20 · 저챗 + 크랙 광고 방송 예정",
    }),
    notice({ id: 6102, title: "일정 없는 글", preview: null, previewLocked: true, scheduleHint: null }),
  ];
  const embed = noticesEmbed({ ok: true, notices }, { now: NOW });
  assertEmbedLimits(embed);
  assert.match(embed.description, /> 📅 18:20 · 저챗 \+ 크랙 광고 방송 예정 \(StelLight · MIT\)/);
  // 공개 글 줄에는 일정이 붙지 않는다.
  assert.doesNotMatch(embed.description, /본문 앞부분\n> 📅/);
  // 일정이 null 이면 줄을 만들지 않는다.
  assert.doesNotMatch(embed.description, /> 📅 null/);
});


test("멤버 15명 모두 오시마크를 갖고, 알림 제목·생방 알림 이름 앞에 붙는다", () => {
  const expected = {
    yuni: "☪️", huya: "💜", hina: "🎀", mashiro: "🧇", lize: "🍷",
    tabi: "🧭", shibuki: "⛩️", rin: "☁️", nana: "🔫", riko: "⚔️",
    toa: "🪦", rang: "🐯", hiyori: "👻", mary: "🪡", gangji: "🥔",
  };
  assert.equal(MEMBERS.length, 15);
  for (const member of MEMBERS) assert.equal(member.emoji, expected[member.id], member.id);
  assert.equal(memberEmoji("rin"), "☁️");
  assert.equal(memberEmoji("nobody-999"), "");

  const rangTarget = notice({ id: 4200, memberId: "rang", memberName: "코가네 랑", title: "오늘방송은요!!!!!!!", broadcastTime: "16:30" });
  const rang = noticeAlertEmbed(rangTarget);
  assert.equal(rang.title, "오늘방송은요!!!!!!!");
  assert.equal(noticeAlertContent(rangTarget), "🐯 코가네 랑 · ⏰ 16:30 방송");
  assertEmbedLimits(rang);

  // 이름이 비어 멤버 id 로 이름을 채우는 경우에도 같은 오시마크가 붙는다.
  const viaIdTarget = notice({ id: 4201, memberId: "mary", memberName: "", title: "공지" });
  assert.equal(noticeAlertEmbed(viaIdTarget).title, "공지");
  assert.equal(noticeAlertContent(viaIdTarget), "🪡 토키노 메리 · 새 공지");

  // 모르는 멤버 id 는 오시마크 없이 받은 이름만 쓴다.
  const unknownTarget = notice({ id: 4202, memberId: "nobody-999", memberName: "외부인", title: "공지" });
  assert.equal(noticeAlertEmbed(unknownTarget).title, "공지");
  assert.equal(noticeAlertContent(unknownTarget), "외부인 · 새 공지");

  const live = liveAlertEmbed(
    {
      memberId: "huya",
      memberName: "사키하네 후야",
      status: "LIVE",
      chzzkUrl: "https://chzzk.naver.com/live/abc",
      live: { title: "방송", openedAt: "2026-12-13T12:00:00.000Z" },
    },
    { now: NOW }
  );
  assert.equal(live.author.name, "💜 사키하네 후야");
});

// ---------- 무음 설정 표기 ----------

test("설정·목록 임베드는 무음 설정을 켜졌을 때만 짧게 보여 준다", () => {
  const off = setupEmbed({ channelId: "111", memberId: null, importantOnly: false, silent: "off" });
  assert.match(off.description, /• 무음: 끄기 \(알림 울림\)/);
  const cafe = setupEmbed({ channelId: "111", memberId: null, importantOnly: false, silent: "cafe" });
  assert.match(cafe.description, /• 무음: 🔇 카페 공지만 무음/);
  const all = setupEmbed({ channelId: "111", memberId: null, importantOnly: false, types: "all", silent: "all" });
  assert.match(all.description, /• 무음: 🔇 전체 무음 \(카페\+생방\)/);
  assertEmbedLimits(all);

  const list = listEmbed([
    { channelId: "111", memberId: "tabi", importantOnly: false, types: "all", silent: "cafe" },
    { channelId: "222", memberId: null, importantOnly: false, types: "all", silent: "all" },
    { channelId: "333", memberId: null, importantOnly: false, types: "all", silent: "off" },
    { channelId: "444", memberId: null, importantOnly: false, types: "all" },
  ]);
  assert.match(list.description, /<#111> — 아라하시 타비 · 🔇 카페 무음/);
  assert.match(list.description, /<#222> — 전체 멤버 · 🔇 전체 무음/);
  const lines = list.description.split("\n");
  assert.equal(lines.find((line) => line.includes("<#333>")), "• <#333> — 전체 멤버");
  assert.equal(lines.find((line) => line.includes("<#444>")), "• <#444> — 전체 멤버");
  assertEmbedLimits(list);
});

test("/공지 보기 임베드는 무음 배지를 footer 에만 붙인다", () => {
  const payload = { updatedAt: "2026-12-13T13:00:00.000Z", notices: [notice({ id: 1, minutesAgo: 2 })] };
  const normal = noticesEmbed(payload, { now: NOW });
  assert.equal(normal.footer.text, "최근 1건 · 스텔노트 팬 도구");
  const muted = noticesEmbed(payload, { now: NOW, silent: "all" });
  assert.equal(muted.footer.text, "최근 1건 · 🔇 전체 무음 · 스텔노트 팬 도구");
  assertEmbedLimits(muted);

  const empty = noticesEmbed({ notices: [] }, { now: NOW, silent: "cafe" });
  assert.equal(empty.footer.text, "🔇 카페 무음 · 스텔노트 팬 도구");
  const emptyPlain = noticesEmbed({ notices: [] }, { now: NOW });
  assert.equal(emptyPlain.footer.text, "스텔노트 · 비공식 팬 도구");
});

// ---------- 스텔라이브 공식 공지사항 게시판 ----------

test("공식 공지 알림은 📢 스텔라이브 공식 공지 배너로 오고 방송 시각·휴방 배지를 붙이지 않는다", () => {
  const withTime = officialNotice({
    id: "o1178342",
    title: "스텔라이브 에버리스 사키하네 후야 신의상 공개!",
    tags: ["공지"],
    preview: "안녕하세요!\n\n12월 30일 오후 6시 공개\n\n둘째 문단",
    broadcastTime: "18:00",
    dayOff: false,
  });
  assert.equal(noticeAlertContent(withTime), "📢 스텔라이브 공식 공지");
  assert.doesNotMatch(noticeAlertContent(withTime), /⏰|😴|18:00|방송/);

  const embed = noticeAlertEmbed(withTime);
  assertEmbedLimits(embed);
  assert.equal(embed.title, "스텔라이브 에버리스 사키하네 후야 신의상 공개!");
  assert.equal(embed.url, "https://cafe.naver.com/tteokbokk1/o1178342");
  assert.equal(embed.footer.text, "스텔노트 · 비공식");
  assert.equal(embed.color, 0x5865f2);
  assert.equal(embed.author, undefined);
  assert.equal(embed.timestamp, undefined);
  assert.equal(embed.description, "> 안녕하세요!\n> \u200b\n> 12월 30일 오후 6시 공개\n> \u200b\n> 둘째 문단\n`공지`");
  assert.doesNotMatch(embed.description, /⏰|😴|📅/);

  // 휴방·결방 태그가 있어도 공식 공지는 휴방 배지를 달지 않는다.
  const dayOff = officialNotice({ id: "o2", title: "연말 휴방 안내", tags: ["휴방"], dayOff: true, dayOffLabel: "오늘 휴방" });
  assert.equal(noticeAlertContent(dayOff), "📢 스텔라이브 공식 공지");
  assert.doesNotMatch(noticeAlertContent(dayOff), /😴|휴방/);
});

test("회원 전용 공식 공지에는 잠금 안내만 보여 주고 StelLight 일정 힌트는 붙이지 않는다", () => {
  const locked = officialNotice({
    id: "o3",
    title: "회원 전용 공지",
    preview: null,
    previewLocked: true,
    scheduleHint: "18:00 · 방송 예정",
    broadcastTime: "18:00",
  });
  const embed = noticeAlertEmbed(locked);
  assertEmbedLimits(embed);
  assert.match(embed.description, /^> 🔒 회원 전용 글이라 본문 미리보기를 불러올 수 없어요\./);
  assert.doesNotMatch(embed.description, /📅|오늘 일정|18:00/);
});

test("/공지 보기 공식 목록에는 공식 공지 제목과 스텔라이브 이름이 붙고 일정 힌트는 빼요", () => {
  const payload = {
    updatedAt: "2026-12-13T13:00:00.000Z",
    notices: [
      officialNotice({ id: "o1", title: "신의상 공개", preview: "12월 30일 공개", minutesAgo: 10 }),
      officialNotice({ id: "o2", title: "콘서트 다시보기", preview: null, previewLocked: true, scheduleHint: "18:00 일정", minutesAgo: 20 }),
    ],
  };
  const embed = noticesEmbed(payload, { now: NOW, label: "스텔라이브 공식 공지" });
  assertEmbedLimits(embed);
  assert.equal(embed.title, "📋 카페 공지 · 스텔라이브 공식 공지");
  assert.match(embed.description, /신의상 공개/);
  assert.match(embed.description, /스텔라이브/);
  assert.doesNotMatch(embed.description, /📅/);
});

test("설정 임베드는 공식 공지 종류(공식 공지·카페+공식·전체+공식)를 분명히 보여 준다", () => {
  const official = setupEmbed({ channelId: "111", memberId: null, importantOnly: false, types: "official" });
  assert.match(official.description, /스텔라이브 공식 공지사항이 올라올 때마다/);
  assert.match(official.description, /• 대상: \*\*스텔라이브 공식 공지\*\*/);
  assert.match(official.description, /알림 종류: \*\*공식 공지 \(스텔라이브\)\*\*/);
  assert.match(official.description, /• 범위: \*\*모든 새 글\*\*/);
  assertEmbedLimits(official);

  const cafeOfficial = setupEmbed({ channelId: "111", memberId: "tabi", importantOnly: false, types: "cafe_official" });
  assert.match(cafeOfficial.description, /새 카페 글과 스텔라이브 공식 공지사항/);
  assert.match(cafeOfficial.description, /• 대상: \*\*아라하시 타비\*\* \+ \*\*스텔라이브 공식 공지\*\*/);
  assert.match(cafeOfficial.description, /알림 종류: \*\*카페 공지 \+ 공식 공지\*\*/);

  const allOfficial = setupEmbed({ channelId: "111", memberId: null, importantOnly: false, types: "all_official" });
  assert.match(allOfficial.description, /새 카페 글·스텔라이브 공식 공지사항·치지직 방송 시작/);
  assert.match(allOfficial.description, /• 대상: \*\*전체 14명\*\* \+ \*\*스텔라이브 공식 공지\*\*/);
  assert.match(allOfficial.description, /알림 종류: \*\*전체 \+ 공식 공지\*\*/);
});

test("목록 임베드는 공식 공지 구독을 스텔라이브 공식 공지·공식 공지 조합으로 보여 준다", () => {
  const list = listEmbed([
    { channelId: "111", memberId: null, importantOnly: false, types: "official" },
    { channelId: "222", memberId: null, importantOnly: false, types: "cafe_official" },
    { channelId: "333", memberId: "tabi", importantOnly: false, types: "all_official" },
  ]);
  const lines = list.description.split("\n");
  assert.equal(lines.find((line) => line.includes("<#111>")), "• <#111> — 스텔라이브 공식 공지");
  assert.equal(lines.find((line) => line.includes("<#222>")), "• <#222> — 전체 멤버 · 카페 공지 + 공식 공지");
  assert.equal(lines.find((line) => line.includes("<#333>")), "• <#333> — 아라하시 타비 · 전체 + 공식 공지");
});
