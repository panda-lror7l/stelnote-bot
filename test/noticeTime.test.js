import assert from "node:assert/strict";
import test from "node:test";

import {
  extractBroadcastTime,
  hasTodayBroadcastSignal,
  isDayOffNotice,
  isDayOffText,
  noticeBroadcastTime,
  noticeDayOffLabel,
  noticeTimeLabel,
  noticeTitleWithTime,
} from "../src/noticeTime.js";

test("제목·미리보기·일정의 시각 표현을 24시간제로 읽는다", () => {
  assert.equal(extractBroadcastTime("오늘 19시에 방송"), "19:00");
  assert.equal(extractBroadcastTime("19시 30분 방송"), "19:30");
  assert.equal(extractBroadcastTime("오후 8시 방송!"), "20:00");
  assert.equal(extractBroadcastTime("저녁 9시 반에 봐요"), "21:30");
  assert.equal(extractBroadcastTime("아침 8시 30분"), "08:30");
  assert.equal(extractBroadcastTime("새벽 1시"), "01:00");
  assert.equal(extractBroadcastTime("8시 반 방송"), "20:30");
  assert.equal(extractBroadcastTime("20:00 방송"), "20:00");
  assert.equal(extractBroadcastTime("09:30"), "09:30");
  assert.equal(extractBroadcastTime("9:30 방송"), "21:30");
  assert.equal(extractBroadcastTime("1시간 30분 걸려요"), null);
  assert.equal(extractBroadcastTime("24시 방송"), null);
  assert.equal(extractBroadcastTime("오늘은 아무래도"), null);
  assert.equal(extractBroadcastTime(null), null);
});

test("여러 시각이 있으면 먼저 나온 시각을 쓴다", () => {
  const text = "오후 9시에 방송 켤게요! 일정이 늦게 끝나서 10시에 올 수도 있어요";
  assert.equal(extractBroadcastTime(text), "21:00");
});

test("정정·변경되기 전 시각은 건너뛰고 실제 방송 시각을 고른다", () => {
  const hiyori =
    "토요일은! 다시 방송에서 만나는 날!!👻 낮 회의루 7시 예정이 정정되어서 미리 공지드려요!! 이따 오후 8시 방송에서 만나요 도리!! 오늘은.. 새벽까지 오래 같이 함께해요...🦉🌕";
  assert.equal(extractBroadcastTime(hiyori), "20:00");
  assert.equal(extractBroadcastTime("7시 예정이 정정되어서 오후 8시 방송"), "20:00");
  assert.equal(extractBroadcastTime("7시 -> 8시"), "20:00");
  assert.equal(extractBroadcastTime("7시 → 8시"), "20:00");
  assert.equal(extractBroadcastTime("7시에서 8시로 변경"), "20:00");
  assert.equal(extractBroadcastTime("원래 7시였는데 8시에 킬게요"), "20:00");
  assert.equal(extractBroadcastTime("7시 예정이었으나 8시로 미뤄졌어요"), "20:00");
  assert.equal(extractBroadcastTime("7시 취소하고 8시에 봐요"), "20:00");
  assert.equal(extractBroadcastTime("7시 -> 8시 -> 9시"), "21:00");
  assert.equal(extractBroadcastTime("7시 방송이 8시로 변경되었어요"), "20:00");
  // 정정·변경 문맥이 없으면 첫 번째 방송 시각을 그대로 쓴다.
  assert.equal(extractBroadcastTime("오늘 7시 방송! 10시에 게임 바꿀게요"), "19:00");
  // "11시로 변경"은 11시가 새 시각이라는 뜻이라, 뒤에 나온 다른 날 시각으로 넘어가지 않는다.
  assert.equal(
    extractBroadcastTime("오늘은 11시 스페이스로 변경되었어요! 토요일은 7시부터 오래 봐요"),
    "23:00"
  );
});

test("정정된 히요리 공지 알림 제목에는 실제 방송 시각이 붙는다", () => {
  const notice = {
    title: "토요일 ! !",
    preview:
      "토요일은! 다시 방송에서 만나는 날!!👻 낮 회의루 7시 예정이 정정되어서 미리 공지드려요!! 이따 오후 8시 방송에서 만나요 도리!! 오늘은.. 새벽까지 오래 같이 함께해요...🦉🌕",
    dayOff: false,
    dayOffLabel: null,
  };
  assert.equal(noticeBroadcastTime(notice), "20:00");
  assert.equal(noticeTimeLabel(notice), "⏰ 20:00 방송");
});

test("휴방·결방 표현", () => {
  assert.equal(isDayOffText("오늘은 휴방입니다"), true);
  assert.equal(isDayOffText("류방 공지"), true);
  assert.equal(isDayOffText("오늘은 쉽니다"), true);
  assert.equal(isDayOffText("오늘은 쉬어 갑니다"), true);
  assert.equal(isDayOffText("오늘 방송 9시"), false);
});

test("방송 시각은 API 값, 제목·미리보기·StelLight 일정 순으로 찾는다", () => {
  assert.equal(noticeBroadcastTime({ broadcastTime: "18:20", title: "오후 9시 방송" }), "18:20");
  assert.equal(noticeBroadcastTime({ title: "오후 9시 방송", preview: "저녁 8시" }), "21:00");
  assert.equal(noticeBroadcastTime({ preview: "오후 9시에 방송 켤게요!" }), "21:00");
  assert.equal(
    noticeBroadcastTime({ preview: null, previewLocked: true, scheduleHint: "18:20 · 저챗 + 크랙 광고 방송 예정" }),
    "18:20"
  );
  assert.equal(noticeBroadcastTime({ preview: null, previewLocked: true, scheduleHint: "오늘 휴방" }), null);
});

test("알림 제목 옆에 붙일 표시를 만든다", () => {
  assert.equal(noticeTimeLabel({ title: "오늘 방송", preview: "오후 9시에 켤게요" }), "⏰ 21:00 방송");
  assert.equal(noticeTimeLabel({ title: "오노ㅜ은", preview: null, previewLocked: true, scheduleHint: "18:20 · 저챗" }), "⏰ 18:20 방송");
  assert.equal(noticeTimeLabel({ title: "오늘 19시 방송" }), "⏰ 19:00 방송");
  assert.equal(noticeTimeLabel({ title: "오늘은 휴방입니다", tags: ["휴방"] }), "😴 오늘 휴방");
  assert.equal(noticeTimeLabel({ title: "오늘은 쉽니다" }), "😴 오늘 휴방");
  assert.equal(noticeTimeLabel({ title: "방송 결방 안내", tags: ["결방"] }), "🚫 결방");
  assert.equal(noticeTimeLabel({ title: "오늘은 아무래도", preview: null, previewLocked: true, scheduleHint: null }), null);
});

test("오늘 방송 시각과 휴방 날짜가 함께 있으면 둘 다 보여 준다", () => {
  const rin = {
    title: "오늘 방송!",
    preview: "오후 7시쯤에 옵니다! 오늘은 멤버들이랑 멧챠 코와이한 게임을 할거에요 이따 봐요 쿠리미들!! (그리고 18~20일은 휴방이에요!)",
    broadcastTime: "19:00",
    dayOff: false,
    dayOffLabel: "18~20일 휴방",
    tags: [],
  };
  assert.equal(isDayOffNotice(rin), false, "API 의 오늘 기준 dayOff=false 를 믿는다");
  assert.equal(noticeDayOffLabel(rin), "18~20일 휴방");
  assert.equal(noticeTimeLabel(rin), "⏰ 19:00 방송 · 😴 18~20일 휴방");
  assert.equal(
    noticeTitleWithTime(rin.title, rin),
    "⏰ 19:00 방송 · 😴 18~20일 휴방 · 오늘 방송!"
  );
});

test("오늘 휴방이면 휴방 날짜가 드러나게 표시한다", () => {
  assert.equal(
    noticeTimeLabel({ title: "오늘은 휴방입니다", tags: ["휴방"], dayOff: true, dayOffLabel: "오늘 휴방" }),
    "😴 오늘 휴방"
  );
  assert.equal(
    noticeTimeLabel({ title: "휴방", dayOff: true, dayOffLabel: "12/17 휴방" }),
    "😴 12/17 휴방"
  );
  assert.equal(
    noticeTitleWithTime("오늘은 휴방입니다", { title: "오늘은 휴방입니다", dayOff: true, dayOffLabel: "12/17 휴방" }),
    "😴 12/17 휴방 · 오늘은 휴방입니다"
  );
  assert.equal(
    noticeTimeLabel({ title: "내일 휴방", dayOff: false, dayOffLabel: "내일 휴방" }),
    "😴 내일 휴방"
  );
  assert.equal(
    noticeTimeLabel({ title: "오늘 19시 방송", broadcastTime: "19:00", dayOff: false, dayOffLabel: null }),
    "⏰ 19:00 방송"
  );
});

test("제목 맨 앞에 시각을 붙이고 긴 제목은 256자 안에서 자른다", () => {
  assert.equal(noticeTitleWithTime("오늘 방송!", { title: "오늘 방송!", preview: "오후 9시에 켤게요" }), "⏰ 21:00 방송 · 오늘 방송!");
  assert.equal(noticeTitleWithTime("오늘 방송", { title: "오늘 방송" }), "오늘 방송");

  const long = noticeTitleWithTime("제목 ".repeat(100), { title: "제목 ".repeat(100), preview: "20:00 방송" });
  assert.ok(long.startsWith("⏰ 20:00 방송 · "));
  assert.ok(long.length <= 256);
  assert.ok(long.endsWith("…"));
});

test("멤버 이름을 주면 시각보다 앞에 두고, 없으면 시각만 붙인다", () => {
  const rin = {
    title: "오늘 방송!",
    preview: "오후 7시쯤에 옵니다!",
    broadcastTime: "19:00",
    dayOff: false,
    dayOffLabel: "18~20일 휴방",
  };
  assert.equal(
    noticeTitleWithTime(rin.title, rin, "아오쿠모 린"),
    "아오쿠모 린 · ⏰ 19:00 방송 · 😴 18~20일 휴방 · 오늘 방송!"
  );
  // 시각 표시가 없는 일반 글도 이름이 맨 앞에 옵니다.
  assert.equal(noticeTitleWithTime("주말 공지", { title: "주말 공지" }, "아오쿠모 린"), "아오쿠모 린 · 주말 공지");
  // 이름이 비면 예전 모양 그대로입니다.
  assert.equal(noticeTitleWithTime("주말 공지", { title: "주말 공지" }, "  "), "주말 공지");
});

test("발송 뒤 시각을 기다릴 글이면 알림 제목에 시각이 없다", () => {
  assert.equal(noticeTimeLabel({ title: "오늘은 아무래도", preview: null, previewLocked: true, scheduleHint: null }), null);
  assert.ok(noticeTimeLabel({ title: "오늘은 아무래도", preview: null, previewLocked: true, scheduleHint: "18:20 · 저챗" }));
});

test("오늘 방송과 다른 날 휴방이 섞인 린 공지는 방송 시각·예정 휴방을 보여 준다 (R-1007)", () => {
  const rin = {
    memberId: "rin",
    memberName: "아오쿠모 린",
    title: "오늘 방송! + 휴방 공지!",
    preview:
      "오후 9시에 옵니다!\n\n14명을 위한 편지를 써볼게요 하하하\n\n그리고 이번주는 6일이 아닌 4,5일 이렇게 휴방이\n\n될 것 같습니다!!\n\n참고 부탁해요오오오옷!!!!\n\n구러면 좀 이따 봐요 쿠리미들~",
    broadcastTime: "21:00",
    dayOff: false,
    dayOffLabel: "4,5일 휴방",
    tags: ["예정 휴방", "공지"],
  };
  assert.equal(isDayOffNotice(rin), false, "API 의 오늘 기준 dayOff=false 를 믿는다");
  assert.equal(noticeDayOffLabel(rin), "4,5일 휴방");
  assert.equal(noticeTimeLabel(rin), "⏰ 21:00 방송 · 😴 4,5일 휴방");
  assert.equal(noticeTitleWithTime(rin.title, rin, "아오쿠모 린"), "아오쿠모 린 · ⏰ 21:00 방송 · 😴 4,5일 휴방 · 오늘 방송! + 휴방 공지!");
});

test("API 판정이 없을 때도 오늘 방송과 다른 날 휴방이 섞이면 오늘 휴방으로 보지 않는다", () => {
  assert.equal(hasTodayBroadcastSignal("오늘 방송! + 휴방 공지!"), true);
  assert.equal(hasTodayBroadcastSignal("오후 9시에 옵니다! 4,5일은 휴방이에요"), true);
  assert.equal(hasTodayBroadcastSignal("좀 이따 봐요 쿠리미들~"), true);
  assert.equal(hasTodayBroadcastSignal("오늘은 휴방입니다"), false);
  assert.equal(hasTodayBroadcastSignal("내일 8시에 옵니다"), false);

  const mixed = {
    title: "오늘 방송! + 휴방 공지!",
    preview: "오후 9시에 옵니다!\n\n그리고 이번주는 6일이 아닌 4,5일 이렇게 휴방이 될 것 같습니다!!\n\n구러면 좀 이따 봐요 쿠리미들~",
    tags: ["예정 휴방", "공지"],
  };
  assert.equal(isDayOffNotice(mixed), false);
  // 태그가 없어도 본문에 오늘 방송 신호가 있으면 오늘 휴방이 아닙니다.
  assert.equal(isDayOffNotice({ title: "오늘 방송! + 휴방", preview: "오후 9시에 옵니다! 4,5일은 휴방이에요" }), false);
  assert.equal(noticeTimeLabel({ title: "오늘 방송! + 휴방", preview: "오후 9시에 옵니다! 4,5일은 휴방이에요" }), "⏰ 21:00 방송");
  // 진짜 오늘 휴방은 그대로 오늘 휴방입니다.
  assert.equal(isDayOffNotice({ title: "오늘은 휴방입니다" }), true);
  assert.equal(isDayOffNotice({ title: "오늘 방송은 휴방입니다" }), true);
  assert.equal(isDayOffNotice({ title: "휴방 공지! ㅠㅠ", preview: "오늘 생각보다 일이 많아서 오늘 못 오게될 것 같슙니다" }), true);
});
