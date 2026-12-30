import assert from "node:assert/strict";
import test from "node:test";
import {
  allowsLiveAlert,
  findLiveStarts,
  findNewNotices,
  matchesSubscription,
  needsTimeFollowUp,
  runWatch,
  seedOfficialNotices,
  withSilent,
} from "../src/watch.js";
import { jsonResponse, makeFetch, makeKV, notice, officialNotice, statusPayload, withCounters, NOW } from "./helpers.js";

function sub(overrides = {}) {
  return {
    guildId: "900",
    channelId: "111",
    webhookId: "wh1",
    webhookToken: "tok1",
    memberId: null,
    importantOnly: false,
    ...overrides,
  };
}

function envWith(kv, routes) {
  return { STELNOTE_KV: kv, STELNOTE_API_BASE: "https://api.test", __fetch: makeFetch(routes) };
}

function recorder(response = { ok: true, status: 204 }) {
  const sent = [];
  const deliver = async ({ subscription, payload }) => {
    sent.push({ channelId: subscription.channelId, payload });
    return typeof response === "function" ? response(subscription, payload) : response;
  };
  deliver.sent = sent;
  return deliver;
}

test("새 글은 이미 본 id 와 오래된 글을 빼고 고른다", () => {
  const rows = [
    notice({ id: 3, minutesAgo: 2 }),
    notice({ id: 2, minutesAgo: 30 }),
    notice({ id: 1, minutesAgo: 60 * 30 }),
  ];
  const fresh = findNewNotices(rows, ["2"], { now: NOW });
  assert.deepEqual(fresh.map((row) => row.id), ["3"]);
});

test("생방 전환은 시작 시각이 달라졌을 때만 새로 본다", () => {
  const members = [
    { memberId: "tabi", status: "LIVE", live: { openedAt: "2026-12-13T12:50:00.000Z" } },
    { memberId: "hina", status: "OFF_AIR_NOTICE", live: null },
    { memberId: "rin", status: "STANDBY", live: null },
  ];
  const first = findLiveStarts(members, {});
  assert.deepEqual(first.starts.map((row) => row.memberId), ["tabi"]);
  assert.deepEqual(first.next, { tabi: "2026-12-13T12:50:00.000Z" });

  const again = findLiveStarts(members, first.next);
  assert.equal(again.starts.length, 0);

  const ended = findLiveStarts(members, { tabi: "2026-12-13T10:00:00.000Z" });
  assert.equal(ended.starts.length, 1);
});

test("구독 조건은 멤버·중요 여부·알림 종류를 본다", () => {
  const important = notice({ id: 9, tags: ["휴방"] });
  const plain = notice({ id: 10 });
  assert.equal(matchesSubscription(sub(), plain), true);
  assert.equal(matchesSubscription(sub({ importantOnly: true }), plain), false);
  assert.equal(matchesSubscription(sub({ importantOnly: true }), important), true);
  assert.equal(matchesSubscription(sub({ memberId: "hina" }), plain), false);
  assert.equal(matchesSubscription(sub({ memberId: "tabi" }), plain), true);
  // 알림 종류: 카페 공지만은 글을 받고, 방송 시작만은 글을 받지 않는다.
  assert.equal(matchesSubscription(sub({ types: "cafe" }), plain), true);
  assert.equal(matchesSubscription(sub({ types: "all" }), plain), true);
  assert.equal(matchesSubscription(sub({ types: "live" }), plain), false);
  assert.equal(allowsLiveAlert(sub({ types: "cafe" })), false);
  assert.equal(allowsLiveAlert(sub({ types: "live" })), true);
  assert.equal(allowsLiveAlert(sub({ types: "all" })), true);
  assert.equal(allowsLiveAlert(sub()), true);
});

test("첫 실행은 지난 글을 조용히 기록만 하고 보내지 않는다", async () => {
  const kv = makeKV({ "sub:900:111": JSON.stringify(sub()) });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002 }), notice({ id: 1001 })] }),
    "/api/status": () => jsonResponse(statusPayload({ live: [{ memberId: "tabi", openedAt: "2026-12-13T12:00:00.000Z" }] })),
  });
  const deliver = recorder();

  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(deliver.sent.length, 0);
  assert.equal(result.seeded, true);
  assert.ok(await kv.get("state:ready"));
  const snapshot = await kv.get("snap:notices", "json");
  assert.deepEqual(snapshot.ids.sort(), ["1001", "1002"]);
  const live = await kv.get("snap:live", "json");
  assert.equal(live.live.tabi, "2026-12-13T12:00:00.000Z");
});

test("새 글이 올라오면 구독 채널로 한 번만 보낸다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "sub:900:222": JSON.stringify(sub({ channelId: "222", webhookId: "wh2", webhookToken: "tok2", memberId: "hina" })),
    "sub:900:333": JSON.stringify(sub({ channelId: "333", webhookId: "wh3", webhookToken: "tok3", importantOnly: true })),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () =>
      jsonResponse({ notices: [notice({ id: 1002, memberId: "tabi", title: "저녁 9시 방송", tags: ["공지"] }), notice({ id: 1001, memberId: "hina" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const deliver = recorder();

  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.notices, 2);
  assert.deepEqual(deliver.sent.map((row) => row.channelId).sort(), ["111", "333"]);
  const embed = deliver.sent[0].payload.embeds[0];
  assert.match(embed.url, /1002/);
  assert.equal(embed.color, 0xa9e5ff);
  assert.equal(deliver.sent[0].payload.content, "🧭 아라하시 타비 · ⏰ 21:00 방송");
  assert.equal(embed.title, "저녁 9시 방송");

  const snapshot = await kv.get("snap:notices", "json");
  assert.ok(snapshot.ids.includes("1002"));

  const repeat = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver: recorder() });
  assert.equal(repeat.notices, 0);
});

test("카페 공지 알림은 휴대폰 배너용 content 한 줄과 글 제목만 있는 임베드로 나뉜다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () =>
      jsonResponse({
        notices: [
          notice({
            id: 1002,
            memberId: "hiyori",
            memberName: "하나요 히요리",
            title: "토요일 ! !",
            preview: "토요일은! 다시 방송에서 만나는 날!!",
            broadcastTime: "20:00",
          }),
          notice({ id: "1001" }),
        ],
      }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const deliver = recorder();
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(deliver.sent.length, 1);
  const payload = deliver.sent[0].payload;
  assert.equal(payload.content, "👻 하나요 히요리 · ⏰ 20:00 방송");
  assert.equal(payload.allowed_mentions, undefined);
  assert.equal(payload.embeds.length, 1);
  assert.equal(payload.embeds[0].title, "토요일 ! !");
  assert.doesNotMatch(payload.embeds[0].title, /하나요 히요리|20:00/);
  assert.match(payload.embeds[0].description, /^> 토요일은!/);
});

test("알림 종류에 따라 카페 글은 카페·전체 구독에, 생방 시작은 방송·전체 구독에만 보낸다", async () => {
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [
        sub({ channelId: "111", webhookId: "wh1", webhookToken: "tok1", types: "all" }),
        sub({ channelId: "222", webhookId: "wh2", webhookToken: "tok2", types: "cafe" }),
        sub({ channelId: "333", webhookId: "wh3", webhookToken: "tok3", types: "live" }),
      ],
    }),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002 }), notice({ id: 1001 })] }),
    "/api/status": () =>
      jsonResponse(statusPayload({ live: [{ memberId: "tabi", openedAt: "2026-12-13T12:58:00.000Z" }] })),
  });
  const deliver = recorder();

  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.notices, 2);
  assert.equal(result.lives, 2);
  assert.equal(result.failed, 0);
  assert.equal(deliver.sent.length, 4);

  const noticeTargets = deliver.sent
    .filter((row) => row.payload.embeds[0].footer.text === "스텔노트 · 비공식")
    .map((row) => row.channelId)
    .sort();
  const liveTargets = deliver.sent
    .filter((row) => row.payload.embeds[0].title === "🔴 방송이 시작됐어요")
    .map((row) => row.channelId)
    .sort();
  assert.deepEqual(noticeTargets, ["111", "222"]);
  assert.deepEqual(liveTargets, ["111", "333"]);
});

test("알림 종류가 없는 예전 구독은 카페 글과 생방 시작을 그대로 받는다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002 }), notice({ id: 1001 })] }),
    "/api/status": () =>
      jsonResponse(statusPayload({ live: [{ memberId: "tabi", openedAt: "2026-12-13T12:58:00.000Z" }] })),
  });
  const deliver = recorder();

  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.notices, 1);
  assert.equal(result.lives, 1);
  assert.equal(deliver.sent.length, 2);
});

test("생방송이 켜지면 알림을 보내고, 두 시간 넘은 방송은 조용히 넘긴다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ memberId: "tabi" })),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1001 })] }),
    "/api/status": () =>
      jsonResponse(
        statusPayload({
          live: [
            { memberId: "tabi", memberName: "아라하시 타비", title: "저녁 토크", openedAt: "2026-12-13T12:58:00.000Z" },
            { memberId: "hina", memberName: "시라유키 히나", openedAt: "2026-12-13T08:00:00.000Z" },
          ],
        })
      ),
  });
  const deliver = recorder();

  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.lives, 1);
  assert.equal(deliver.sent.length, 1);
  const embed = deliver.sent[0].payload.embeds[0];
  assert.match(embed.title, /방송이 시작됐어요/);
  assert.match(embed.description, /저녁 토크/);

  const snapshot = await kv.get("snap:live", "json");
  assert.equal(snapshot.live.tabi, "2026-12-13T12:58:00.000Z");
  assert.equal(snapshot.live.hina, "2026-12-13T08:00:00.000Z");
});

test("웹훅이 사라졌으면 구독을 정리한다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: [] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002 })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const deliver = recorder({ ok: false, status: 404 });

  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.removed, 1);
  assert.equal(await kv.get("sub:900:111"), null);
});

test("새 글도 생방 변화도 없으면 KV 쓰기·목록 조회 없이 끝난다", async () => {
  const base = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [
        {
          guildId: "900",
          channelId: "111",
          webhookId: "wh1",
          webhookToken: "tok1",
          memberId: null,
          importantOnly: false,
        },
      ],
    }),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001", "1002"], at: "2026-12-13T12:58:00.000Z" }),
    "snap:live": JSON.stringify({ live: { tabi: "2026-12-13T12:50:00.000Z" } }),
  });
  const { kv, counts } = withCounters(base);
  const env = envWith(kv, {
    "/api/notices": () =>
      jsonResponse({ notices: [notice({ id: 1002, memberId: "tabi" }), notice({ id: 1001, memberId: "hina" })] }),
    "/api/status": () =>
      jsonResponse(statusPayload({ live: [{ memberId: "tabi", openedAt: "2026-12-13T12:50:00.000Z" }] })),
  });
  const deliver = recorder();

  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.notices, 0);
  assert.equal(result.lives, 0);
  assert.equal(deliver.sent.length, 0);
  // 쓰기는 크론 생존 표시(state:last_watch) 하나뿐입니다 — 스냅샷은 그대로입니다.
  assert.equal(counts.put, 1);
  assert.equal(await base.get("state:last_watch", "json").then((v) => v.api), "ok");
  assert.equal(counts.list, 0);
  assert.equal(counts.get, 7); // 색인 · ready · 복구 키 · 두 스냅샷 · 마지막 확인 · 시각 대기 목록

  const snapshot = await base.get("snap:notices", "json");
  assert.equal(snapshot.at, "2026-12-13T12:58:00.000Z");
});

test("10분 안에 다시 돌면 크론 생존 표시를 또 쓰지 않는다", async () => {
  const base = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [
        { guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", memberId: null, importantOnly: false },
      ],
    }),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"], at: "2026-12-13T12:58:00.000Z" }),
    "snap:live": JSON.stringify({ live: {} }),
    "state:last_watch": JSON.stringify({ at: new Date(NOW - 60 * 1000).toISOString(), api: "ok" }),
  });
  const { kv, counts } = withCounters(base);
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1001, memberId: "tabi" })] }),
    "/api/status": () => jsonResponse(statusPayload({})),
  });

  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver: recorder() });
  assert.equal(counts.put, 0);
  assert.equal(counts.list, 0);
});

test("회원 전용 공지는 시각을 못 읽으면 보낸 뒤 대기하고, 일정이 올라오면 제목을 채워 넣는다", async () => {
  const pendingNotice = () =>
    notice({
      id: 7001,
      memberId: "lize",
      memberName: "아카네 리제",
      title: "오노ㅜ은",
      preview: null,
      previewLocked: true,
      scheduleHint: null,
    });
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [pendingNotice(), notice({ id: "1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });

  let deliveredOptions = null;
  let firstPayload = null;
  const deliver = async ({ subscription, payload, ...rest }) => {
    deliveredOptions = rest;
    firstPayload = payload;
    return { ok: true, status: 200, messageId: "msg-7001" };
  };
  const first = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(first.notices, 1);
  assert.equal(deliveredOptions.wait, true, "메시지 id 를 받으려고 wait=true 로 보낸다");
  assert.equal(firstPayload.content, "🍷 아카네 리제 · 새 공지");
  assert.equal(firstPayload.embeds[0].title, "오노ㅜ은");
  const saved = await kv.get("state:pending_time", "json");
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].noticeId, "7001");
  assert.deepEqual(saved.items[0].deliveries, [
    { guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-7001", mentionText: "" },
  ]);

  // 다음 크론에서 StelLight 오늘 일정(방송 시각)이 붙어 내려온다.
  const patched = [];
  const envLater = envWith(kv, {
    "/api/notices": () =>
      jsonResponse({
        notices: [
          { ...pendingNotice(), scheduleHint: "18:20 · 저챗 + 크랙 광고 방송 예정", broadcastTime: "18:20" },
          notice({ id: "1001" }),
        ],
      }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const patch = async ({ delivery, payload }) => {
    patched.push({ delivery, payload });
    return { ok: true, status: 200 };
  };
  const second = await runWatch({
    env: envLater,
    fetchImpl: envLater.__fetch,
    now: NOW + 2 * 60 * 1000,
    deliver: recorder(),
    patch,
  });
  assert.equal(second.notices, 0);
  assert.equal(second.patched, 1);
  assert.equal(patched.length, 1);
  assert.equal(patched[0].delivery.messageId, "msg-7001");
  assert.equal(patched[0].delivery.webhookId, "wh1");
  assert.equal(patched[0].payload.content, "🍷 아카네 리제 · ⏰ 18:20 방송", "배너 요약에 시간이 채워진다");
  assert.deepEqual(patched[0].payload.allowed_mentions, { parse: [] }, "수정할 때는 멘션을 다시 울리지 않는다");
  assert.equal(patched[0].payload.embeds[0].title, "오노ㅜ은", "카드 제목은 글 제목만 유지");
  assert.match(patched[0].payload.embeds[0].description, /📅 오늘 일정 · 18:20/);
  const cleared = await kv.get("state:pending_time", "json");
  assert.deepEqual(cleared.items, []);
});

test("시각 없이 보낸 회원 전용 공지는 10분이 지나면 대기를 정리하고 10분 안이면 남긴다", async () => {
  const freshNotice = notice({ id: 7002, preview: null, previewLocked: true, scheduleHint: null });
  const staleNotice = notice({ id: 7003, preview: null, previewLocked: true, scheduleHint: null });
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["7002", "7003"] }),
    "snap:live": JSON.stringify({ live: {} }),
    "state:pending_time": JSON.stringify({
      items: [
        {
          noticeId: "7002",
          memberId: "tabi",
          createdAt: NOW - 9 * 60 * 1000,
          deliveries: [{ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-fresh" }],
        },
        {
          noticeId: "7003",
          memberId: "tabi",
          createdAt: NOW - 10 * 60 * 1000 - 1,
          deliveries: [{ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-old" }],
        },
      ],
    }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [freshNotice, staleNotice] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const patchCalls = [];
  const result = await runWatch({
    env,
    fetchImpl: env.__fetch,
    now: NOW,
    deliver: recorder(),
    patch: async (args) => {
      patchCalls.push(args);
      return { ok: true, status: 200 };
    },
  });
  assert.equal(result.patched, 0);
  assert.equal(patchCalls.length, 0);
  assert.deepEqual((await kv.get("state:pending_time", "json")).items.map((row) => row.noticeId), ["7002"]);
});

test("구독이 없으면 API 를 부르지 않고 끝난다", async () => {
  const kv = makeKV({ "state:ready": "2026-12-13T12:00:00.000Z" });
  const env = envWith(kv, {});
  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver: recorder() });
  assert.equal(result.skipped, "no-subscriptions");
  assert.equal(env.__fetch.calls.length, 0);
});

// ---------- 구독 멘션 ----------

function noticeRunEnv(kv, routes = {}) {
  return envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002, memberId: "tabi" }), notice({ id: 1001 })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
    ...routes,
  });
}

function noticeRunKv(subscription) {
  return makeKV({
    "sub:900:111": JSON.stringify(subscription),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
}

for (const [mentionType, expected] of [
  ["everyone", { content: "@everyone", allowed_mentions: { parse: ["everyone"] } }],
  ["here", { content: "@here", allowed_mentions: { parse: ["everyone"] } }],
  ["role", { content: "<@&777>", allowed_mentions: { roles: ["777"] } }],
  ["owner", { content: "<@555>", allowed_mentions: { users: ["555"] } }],
]) {
  test(`카페 공지 알림에 멘션 ${mentionType} 을 함께 보낸다`, async () => {
    const kv = noticeRunKv(sub({ mentionType, mentionRoleId: "777", mentionOwnerId: "555" }));
    const env = noticeRunEnv(kv);
    const deliver = recorder();
    await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
    assert.equal(deliver.sent.length, 1);
    const payload = deliver.sent[0].payload;
    assert.equal(payload.content, `${expected.content} 🧭 아라하시 타비 · 새 공지`, "멘션을 덮지 않고 뒤에 배너 요약을 합친다");
    assert.deepEqual(payload.allowed_mentions, expected.allowed_mentions);
    assert.equal(payload.embeds.length, 1, "임베드는 그대로 함께 간다");
    assert.equal(payload.embeds[0].title, "공지", "카드 제목은 카페 글 제목만");
  });
}

test("멘션 설정이 없는 구독은 멘션 없이 배너 요약(content)과 임베드를 보낸다", async () => {
  const kv = noticeRunKv(sub());
  const env = noticeRunEnv(kv);
  const deliver = recorder();
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(deliver.sent[0].payload.content, "🧭 아라하시 타비 · 새 공지");
  assert.equal(deliver.sent[0].payload.allowed_mentions, undefined);
  assert.equal(deliver.sent[0].payload.embeds[0].title, "공지");
});

test("멘션:서버장 인데 저장된 id 가 없으면 발송 때 길드에서 읽는다", async () => {
  const kv = noticeRunKv(sub({ mentionType: "owner" }));
  const env = noticeRunEnv(kv, { "/guilds/900": () => jsonResponse({ id: "900", owner_id: "4321" }) });
  env.DISCORD_BOT_TOKEN = "bot-token";
  const deliver = recorder();
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(deliver.sent[0].payload.content, "<@4321> 🧭 아라하시 타비 · 새 공지");
  const guildCall = env.__fetch.calls.find((call) => call.url.includes("/guilds/900"));
  assert.ok(guildCall);
  assert.equal(guildCall.init.headers.authorization, "Bot bot-token");
});

test("생방송 시작 알림에도 구독 멘션이 붙는다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ mentionType: "everyone" })),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ live: [{ memberId: "tabi", title: "저녁 토크", openedAt: "2026-12-13T12:50:00.000Z" }] })),
  });
  const deliver = recorder();
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(deliver.sent.length, 1);
  assert.equal(deliver.sent[0].payload.content, "@everyone", "생방송 알림은 배너 요약 없이 멘션만 그대로");
  assert.match(deliver.sent[0].payload.embeds[0].title, /방송이 시작됐어요|LIVE|🔴/);
});

test("늦은 일정 PATCH 는 기존 멘션 글자를 유지하고 재핑 없이 배너 시간만 채운다", async () => {
  const pending = () =>
    notice({ id: 7100, memberId: "lize", memberName: "아카네 리제", title: "오늘 방송", preview: null, previewLocked: true, scheduleHint: null });
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ mentionType: "everyone" })),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [pending(), notice({ id: "1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const sent = [];
  const deliver = async ({ payload }) => {
    sent.push(payload);
    return { ok: true, status: 200, messageId: "msg-7100" };
  };
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(sent[0].content, "@everyone 🍷 아카네 리제 · 새 공지", "처음 보낼 때는 한 번 ping 한다");
  assert.equal(sent[0].embeds[0].title, "오늘 방송");

  const later = envWith(kv, {
    "/api/notices": () =>
      jsonResponse({ notices: [{ ...pending(), scheduleHint: "18:20 · 방송 예정", broadcastTime: "18:20" }, notice({ id: "1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const patched = [];
  await runWatch({
    env: later,
    fetchImpl: later.__fetch,
    now: NOW + 2 * 60 * 1000,
    deliver: recorder(),
    patch: async ({ payload }) => {
      patched.push(payload);
      return { ok: true, status: 200 };
    },
  });
  assert.equal(patched.length, 1);
  assert.equal(patched[0].content, "@everyone 🍷 아카네 리제 · ⏰ 18:20 방송", "기존 멘션 글자를 유지하고 시간만 채운다");
  assert.deepEqual(patched[0].allowed_mentions, { parse: [] }, "수정할 때는 멘션을 다시 울리지 않는다");
  assert.equal(patched[0].embeds[0].title, "오늘 방송");
});

test("멘션 정보가 없는 예전 대기 항목은 임베드만 PATCH 한다", async () => {
  const updated = notice({
    id: 7101,
    memberId: "lize",
    memberName: "아카네 리제",
    title: "오늘 방송",
    preview: null,
    previewLocked: true,
    scheduleHint: "18:20 · 방송 예정",
    broadcastTime: "18:20",
  });
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["7101"] }),
    "snap:live": JSON.stringify({ live: {} }),
    "state:pending_time": JSON.stringify({
      items: [
        {
          noticeId: "7101",
          memberId: "lize",
          createdAt: NOW - 60 * 1000,
          deliveries: [{ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-legacy" }],
        },
      ],
    }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [updated] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const patched = [];
  const result = await runWatch({
    env,
    fetchImpl: env.__fetch,
    now: NOW,
    deliver: recorder(),
    patch: async ({ payload }) => {
      patched.push(payload);
      return { ok: true, status: 200 };
    },
  });
  assert.equal(result.patched, 1);
  assert.equal(patched.length, 1);
  assert.equal(patched[0].content, undefined);
  assert.equal(patched[0].allowed_mentions, undefined);
  assert.equal(patched[0].embeds[0].title, "오늘 방송");
});


test("알림 웹훅 payload 에 봇 이름과 최신 로고(avatar_url)가 함께 실린다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002, memberId: "rin", memberName: "아오쿠모 린" }), notice({ id: 1001 })] }),
    "/api/status": () =>
      jsonResponse(statusPayload({ live: [{ memberId: "tabi", memberName: "아라하시 타비", openedAt: "2026-12-13T12:58:00.000Z" }] })),
  });
  const deliver = recorder();
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  const noticePayload = deliver.sent.find((row) => row.payload.embeds[0].footer.text === "스텔노트 · 비공식").payload;
  assert.equal(noticePayload.username, "스텔노트 알림");
  assert.match(noticePayload.avatar_url, /\/assets\/logo-512\.png$/);
  assert.equal(noticePayload.content, "☁️ 아오쿠모 린 · 새 공지");
  assert.equal(noticePayload.embeds[0].title, "공지");
  const livePayload = deliver.sent.find((row) => row.payload.embeds[0].title === "🔴 방송이 시작됐어요").payload;
  assert.equal(livePayload.username, "스텔노트 알림");
  assert.match(livePayload.avatar_url, /\/assets\/logo-512\.png$/);
  assert.match(livePayload.embeds[0].author.name, /^🧭 아라하시 타비$/);
  assert.equal(livePayload.content, undefined, "생방송 알림은 배너 요약 없이 기존 그대로");
});

// ---------- 무음 설정 ----------

function silentRunEnv(kv) {
  return envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002, memberId: "tabi", preview: "본문" }), notice({ id: 1001 })] }),
    "/api/status": () =>
      jsonResponse(statusPayload({ live: [{ memberId: "tabi", title: "저녁 토크", openedAt: "2026-12-13T12:58:00.000Z" }] })),
  });
}

function silentRunKv(subscription) {
  return makeKV({
    "sub:900:111": JSON.stringify(subscription),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
}

function collectDeliver() {
  const sent = [];
  const deliver = async ({ subscription, payload }) => {
    sent.push({ channelId: subscription.channelId, silent: subscription.silent, payload });
    return { ok: true, status: 204 };
  };
  deliver.sent = sent;
  return deliver;
}

const cafePayloadOf = (sent) => sent.find((row) => row.payload.embeds[0].footer.text === "스텔노트 · 비공식").payload;
const livePayloadOf = (sent) => sent.find((row) => row.payload.embeds[0].title === "🔴 방송이 시작됐어요").payload;

for (const [silent, cafeFlags, liveFlags] of [
  [undefined, undefined, undefined],
  ["off", undefined, undefined],
  ["cafe", 4096, undefined],
  ["all", 4096, 4096],
]) {
  test(`무음 설정 ${silent === undefined ? "없음(예전 구독)" : silent} — 카페 공지·생방 알림 flags 는 카페 ${cafeFlags || "없음"} / 생방 ${liveFlags || "없음"}`, async () => {
    const kv = silentRunKv(sub(silent === undefined ? {} : { silent }));
    const env = silentRunEnv(kv);
    const deliver = collectDeliver();
    const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });

    assert.equal(result.notices, 1);
    assert.equal(result.lives, 1);
    assert.equal(deliver.sent.length, 2);
    const cafe = cafePayloadOf(deliver.sent);
    const live = livePayloadOf(deliver.sent);
    assert.equal(cafe.flags, cafeFlags, "카페 공지 알림 flags");
    assert.equal(live.flags, liveFlags, "생방 시작 알림 flags");
    // 무음이어도 내용·이름·로고는 그대로
    assert.equal(cafe.username, "스텔노트 알림");
    assert.match(cafe.avatar_url, /\/assets\/logo-512\.png$/);
    assert.match(cafe.content, /아라하시 타비/);
    assert.equal(cafe.embeds[0].title, "공지");
    assert.equal(live.username, "스텔노트 알림");
    assert.equal(live.embeds[0].title, "🔴 방송이 시작됐어요");
  });
}

test("무음:all 이어도 멘션 설정은 그대로 두고 flags 4096 만 더한다", async () => {
  const kv = silentRunKv(sub({ silent: "all", mentionType: "everyone" }));
  const env = silentRunEnv(kv);
  const deliver = collectDeliver();
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });

  const cafe = cafePayloadOf(deliver.sent);
  assert.equal(cafe.content, "@everyone 🧭 아라하시 타비 · 새 공지");
  assert.deepEqual(cafe.allowed_mentions, { parse: ["everyone"] });
  assert.equal(cafe.flags, 4096);
  const live = livePayloadOf(deliver.sent);
  assert.equal(live.content, "@everyone");
  assert.deepEqual(live.allowed_mentions, { parse: ["everyone"] });
  assert.equal(live.flags, 4096);
});

test("무음 구독의 실제 웹훅 POST 본문에도 flags 4096 이 실린다", async () => {
  const kv = silentRunKv(sub({ silent: "cafe" }));
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002, preview: "본문" }), notice({ id: 1001 })] }),
    "/api/status": () =>
      jsonResponse(statusPayload({ live: [{ memberId: "tabi", title: "저녁 토크", openedAt: "2026-12-13T12:58:00.000Z" }] })),
    "/webhooks/wh1/tok1": () => jsonResponse({ id: "msg-1" }),
  });
  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW });
  assert.equal(result.notices, 1);
  assert.equal(result.lives, 1);

  const posts = env.__fetch.calls.filter((call) => call.url.includes("/webhooks/wh1/tok1") && call.init.method === "POST");
  assert.equal(posts.length, 2);
  const bodies = posts.map((call) => JSON.parse(call.init.body));
  const cafe = bodies.find((body) => body.embeds[0].footer.text === "스텔노트 · 비공식");
  const live = bodies.find((body) => body.embeds[0].title === "🔴 방송이 시작됐어요");
  assert.equal(cafe.flags, 4096);
  assert.equal(live.flags, undefined);
});

test("무음:전체여도 늦은 일정 PATCH payload 에는 flags 를 넣지 않는다", async () => {
  const pending = () =>
    notice({ id: 7200, memberId: "lize", memberName: "아카네 리제", title: "오늘 방송", preview: null, previewLocked: true, scheduleHint: null });
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ silent: "all", mentionType: "everyone" })),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [pending(), notice({ id: "1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const sent = [];
  const deliver = async ({ payload }) => {
    sent.push(payload);
    return { ok: true, status: 200, messageId: "msg-7200" };
  };
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(sent[0].flags, 4096, "처음 보낼 때는 무음으로");

  const later = envWith(kv, {
    "/api/notices": () =>
      jsonResponse({ notices: [{ ...pending(), scheduleHint: "18:20 · 방송 예정", broadcastTime: "18:20" }, notice({ id: "1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const patched = [];
  await runWatch({
    env: later,
    fetchImpl: later.__fetch,
    now: NOW + 2 * 60 * 1000,
    deliver: collectDeliver(),
    patch: async ({ payload }) => {
      patched.push(payload);
      return { ok: true, status: 200 };
    },
  });
  assert.equal(patched.length, 1);
  assert.equal(patched[0].flags, undefined, "PATCH 는 기존 그대로 flags 를 보내지 않는다");
  assert.equal(patched[0].content, "@everyone 🍷 아카네 리제 · ⏰ 18:20 방송");
  assert.deepEqual(patched[0].allowed_mentions, { parse: [] });
});

test("withSilent 는 카페·생방 종류에 맞게 flags 4096 을 붙인다", () => {
  const base = { content: "x", embeds: [] };
  assert.deepEqual(withSilent(base, { silent: "off" }, "cafe"), base);
  assert.deepEqual(withSilent(base, {}, "cafe"), base);
  assert.equal(withSilent(base, { silent: "cafe" }, "cafe").flags, 4096);
  assert.equal(withSilent(base, { silent: "cafe" }, "live").flags, undefined);
  assert.equal(withSilent(base, { silent: "all" }, "cafe").flags, 4096);
  assert.equal(withSilent(base, { silent: "all" }, "live").flags, 4096);
  assert.equal(withSilent({ ...base, flags: 4 }, { silent: "all" }, "cafe").flags, 4 | 4096);
});

// ---------- 스텔라이브 공식 공지사항 게시판(scope=official) ----------

const officialFetch = (rows) => () => jsonResponse({ ok: true, scope: "official", failedMembers: [], notices: rows });

function officialSub(subscription) {
  return makeKV({
    "sub:900:111": JSON.stringify(subscription),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["m1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
    "state:official_ready": "2026-12-13T11:00:00.000Z",
  });
}

test("공식 공지 구독 규칙 — official·cafe_official·all_official 만 공식 공지를 받는다", () => {
  const official = officialNotice({ id: "o1" });
  const member = notice({ id: "m1", memberId: "tabi" });
  assert.equal(matchesSubscription(sub(), official), false, "예전 전체 구독은 공식 공지를 받지 않는다");
  assert.equal(matchesSubscription(sub({ types: "all" }), official), false);
  assert.equal(matchesSubscription(sub({ types: "cafe" }), official), false);
  assert.equal(matchesSubscription(sub({ types: "live" }), official), false);
  assert.equal(matchesSubscription(sub({ types: "official" }), official), true);
  assert.equal(matchesSubscription(sub({ types: "cafe_official" }), official), true);
  assert.equal(matchesSubscription(sub({ types: "all_official" }), official), true);

  // 공식 공지만으로 설정하면 멤버 글·생방 시작은 받지 않는다.
  assert.equal(matchesSubscription(sub({ types: "official" }), member), false);
  assert.equal(matchesSubscription(sub({ types: "official", memberId: "tabi" }), official), true, "멤버 필터는 공식 공지에 걸지 않는다");
  assert.equal(matchesSubscription(sub({ types: "official", importantOnly: true }), official), false);
  assert.equal(matchesSubscription(sub({ types: "official", importantOnly: true }), officialNotice({ id: "o2", tags: ["공지"] })), true);
  // 카페+공식 공지·전체+공식 공지는 멤버 글도 받고, official 은 멤버 글을 받지 않는다.
  assert.equal(matchesSubscription(sub({ types: "cafe_official" }), member), true);
  assert.equal(matchesSubscription(sub({ types: "all_official" }), member), true);
  assert.equal(matchesSubscription(sub({ types: "all_official", memberId: "hina" }), member), false);
  // 생방 시작 알림: all·live·all_official 만 받는다.
  assert.equal(allowsLiveAlert(sub({ types: "all" })), true);
  assert.equal(allowsLiveAlert(sub({ types: "live" })), true);
  assert.equal(allowsLiveAlert(sub({ types: "all_official" })), true);
  assert.equal(allowsLiveAlert(sub({ types: "cafe" })), false);
  assert.equal(allowsLiveAlert(sub({ types: "official" })), false);
  assert.equal(allowsLiveAlert(sub({ types: "cafe_official" })), false);
});

test("공식 공지 옵션을 켠 구독에만 공식 공지가 가고, 공식 배지·비공식 footer 로 온다", async () => {
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [
        sub({ channelId: "111", webhookId: "wh1", webhookToken: "tok1", types: "all" }),
        sub({ channelId: "222", webhookId: "wh2", webhookToken: "tok2", types: "official" }),
        sub({ channelId: "333", webhookId: "wh3", webhookToken: "tok3", types: "cafe_official" }),
        sub({ channelId: "444", webhookId: "wh4", webhookToken: "tok4", types: "all_official" }),
      ],
    }),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["m1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
    "state:official_ready": "2026-12-13T11:00:00.000Z",
  });
  const official = officialNotice({
    id: "o1178342",
    title: "스텔라이브 에버리스 사키하네 후야 신의상 공개!",
    tags: ["공지"],
    preview: "안녕하세요!\n\n12월 30일 오후 6시 공개",
    broadcastTime: "18:00",
    dayOff: false,
  });
  const env = envWith(kv, {
    "/api/notices?scope=official": officialFetch([official]),
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1002", memberId: "tabi", title: "저녁 9시 방송" }), notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const deliver = recorder();

  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  // 멤버 글: 111(all) · 333(cafe_official) · 444(all_official) = 3건, 공식 글: 222(official) · 333 · 444 = 3건
  assert.equal(result.notices, 6);
  const byChannel = (channelId) => deliver.sent.filter((row) => row.channelId === channelId).map((row) => row.payload);
  assert.equal(byChannel("111").length, 1, "예전 전체 구독은 공식 공지를 받지 않는다");
  assert.equal(byChannel("111")[0].content, "🧭 아라하시 타비 · ⏰ 21:00 방송");
  assert.equal(byChannel("222").length, 1);
  assert.equal(byChannel("333").length, 2);
  assert.equal(byChannel("444").length, 2);

  const officialPayload = byChannel("222")[0];
  assert.equal(officialPayload.content, "📢 스텔라이브 공식 공지");
  assert.doesNotMatch(officialPayload.content, /⏰|😴|방송"|18:00/);
  assert.equal(officialPayload.embeds[0].title, "스텔라이브 에버리스 사키하네 후야 신의상 공개!");
  assert.equal(officialPayload.embeds[0].footer.text, "스텔노트 · 비공식");
  assert.match(officialPayload.embeds[0].description, /^> 안녕하세요!\n> \u200b\n> 12월 30일 오후 6시 공개/);
  assert.doesNotMatch(officialPayload.embeds[0].description, /⏰|📅/);
  assert.equal(officialPayload.embeds[0].color, 0x5865f2);

  // 공식 공지는 방송 시각 대기(pending)에 넣지 않는다.
  assert.equal(await kv.get("state:pending_time"), null);
  const snapshot = await kv.get("snap:notices", "json");
  assert.ok(snapshot.ids.includes("o1178342"));

  // 두 번째 실행에서는 같은 공식 공지를 다시 보내지 않는다.
  const repeat = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver: recorder() });
  assert.equal(repeat.notices, 0);
});

test("공식 공지를 고른 구독이 없으면 scope=official 을 부르지 않는다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002, memberId: "tabi" }), notice({ id: 1001 })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const deliver = recorder();
  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.notices, 1);
  assert.equal(deliver.sent.length, 1);
  assert.equal(env.__fetch.calls.some((call) => call.url.includes("scope=official")), false);
  assert.equal(await kv.get("state:official_ready"), null);
});

test("공식 공지 옵션을 켠 구독은 officialEnabledAt 이후 글만 보내고 이전 공식 글은 조용히 지나간다", async () => {
  const enabledAt = NOW - 5 * 60000;
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [sub({ types: "official", officialEnabledAt: new Date(enabledAt).toISOString() })],
    }),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["m1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const oldPosts = [officialNotice({ id: "o-old1", minutesAgo: 30 }), officialNotice({ id: "o-old2", minutesAgo: 90 })];
  const env = envWith(kv, {
    "/api/notices?scope=official": officialFetch(oldPosts),
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const deliver = recorder();
  const first = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(deliver.sent.length, 0, "옵션을 켜기 전 공식 공지는 보내지 않는다");
  assert.equal(first.notices, 0);
  assert.equal(await kv.get("state:official_ready"), null, "전역 준비 키 없이 구독별 시각만으로 판정한다");
  const seen = await kv.get("snap:notices", "json");
  assert.ok(seen.ids.includes("o-old1"));
  assert.ok(seen.ids.includes("o-old2"));

  // 다음 크론에 켠 뒤 올라온 공식 공지가 생기면 한 번만 보낸다.
  const envNext = envWith(kv, {
    "/api/notices?scope=official": officialFetch([officialNotice({ id: "o-new", minutesAgo: 2 }), ...oldPosts]),
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const deliver2 = recorder();
  const second = await runWatch({ env: envNext, fetchImpl: envNext.__fetch, now: NOW, deliver: deliver2 });
  assert.equal(second.notices, 1);
  assert.equal(deliver2.sent.length, 1);
  assert.match(deliver2.sent[0].payload.embeds[0].url, /o-new/);
  const third = await runWatch({ env: envNext, fetchImpl: envNext.__fetch, now: NOW + 60000, deliver: recorder() });
  assert.equal(third.notices, 0);
});

test("회원 전용 공식 공지도 시각 대기(PATCH)에 넣지 않는다", async () => {
  const locked = officialNotice({
    id: "o-locked",
    title: "회원 전용 공식 공지",
    preview: null,
    previewLocked: true,
    scheduleHint: null,
    broadcastTime: "18:00",
  });
  const kv = officialSub(sub({ types: "official" }));
  kv.map.set("snap:notices", JSON.stringify({ ids: ["m1001"] }));
  const env = envWith(kv, {
    "/api/notices?scope=official": officialFetch([locked]),
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const sent = [];
  const deliver = async ({ subscription, payload }) => {
    sent.push({ channelId: subscription.channelId, payload });
    return { ok: true, status: 200, messageId: "msg-o-locked" };
  };
  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.notices, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].payload.content, "📢 스텔라이브 공식 공지");
  assert.match(sent[0].payload.embeds[0].description, /🔒 회원 전용 글/);
  assert.doesNotMatch(sent[0].payload.embeds[0].description, /📅|18:00/);
  assert.equal(await kv.get("state:pending_time"), null, "공식 공지는 시각 대기 목록에 들어가지 않는다");
  assert.equal(needsTimeFollowUp(locked), false);
  assert.equal(needsTimeFollowUp(notice({ id: "m-locked", preview: null, previewLocked: true })), true, "멤버 글 대기 규칙은 그대로");
});

test("공식 공지를 처음 켤 때는 setup 단계에서 seedOfficialNotices 로 지난 글을 기록하고, 같은 일을 두 번 하지 않는다", async () => {
  const kv = makeKV({
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["m1001"] }),
  });
  const env = envWith(kv, {
    "/api/notices?scope=official": officialFetch([officialNotice({ id: "o1" }), officialNotice({ id: "o2" })]),
  });
  assert.equal(await seedOfficialNotices(env, { fetchImpl: env.__fetch, now: NOW }), true);
  const snapshot = await kv.get("snap:notices", "json");
  assert.deepEqual(snapshot.ids, ["m1001", "o1", "o2"]);
  assert.ok(await kv.get("state:official_ready"));
  const callsAfterFirst = env.__fetch.calls.length;
  assert.equal(await seedOfficialNotices(env, { fetchImpl: env.__fetch, now: NOW }), false);
  assert.equal(env.__fetch.calls.length, callsAfterFirst, "이미 기록했으면 다시 부르지 않는다");
});

test("공식 공지 API 가 실패해도 멤버 공지 알림은 그대로 간다", async () => {
  const kv = officialSub(sub({ types: "all_official" }));
  kv.map.set("snap:notices", JSON.stringify({ ids: ["1001"] }));
  const env = envWith(kv, {
    "/api/notices?scope=official": () => jsonResponse({ message: "down" }, 500),
    "/api/notices": () => jsonResponse({ notices: [notice({ id: 1002, memberId: "tabi" }), notice({ id: 1001 })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const deliver = recorder();
  const result = await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver });
  assert.equal(result.notices, 1);
  assert.equal(deliver.sent.length, 1);
  assert.equal(deliver.sent[0].payload.content, "🧭 아라하시 타비 · 새 공지");
});

// ---------- 감사패치 회귀 테스트 (S1 · S3 · M1) ----------

test("S1·M2: 공식 게시판 조회가 실패하면 실패를 기록하지 않고, 복구돼도 officialEnabledAt 이전 글은 조용히 지나간 뒤 새 글만 알린다", async () => {
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [sub({ types: "official", officialEnabledAt: new Date(NOW).toISOString() })],
    }),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["m1001"] }),
    "snap:live": JSON.stringify({ live: {} }),
  });
  const oldPosts = [officialNotice({ id: "o-old1", minutesAgo: 30 }), officialNotice({ id: "o-old2", minutesAgo: 90 })];

  // 200 이지만 공식 게시판만 실패(failedMembers: ["official"]) — 빈 목록을 '이미 본 것'으로 찍으면 안 된다.
  const outageEnv = envWith(kv, {
    "/api/notices?scope=official": () => jsonResponse({ ok: true, scope: "official", failedMembers: ["official"], notices: [] }),
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const duringOutage = recorder();
  await runWatch({ env: outageEnv, fetchImpl: outageEnv.__fetch, now: NOW, deliver: duringOutage });
  assert.equal(duringOutage.sent.length, 0);
  assert.equal(await kv.get("state:official_ready"), null, "전역 준비 키를 만들지 않는다");
  assert.equal((await kv.get("snap:notices", "json")).ids.includes("o-old1"), false);

  // 복구: 켜기 전 지난 공식 공지가 그대로 내려온다 — 몰려오지 않고 조용히 기록만 한다.
  const recoveredEnv = envWith(kv, {
    "/api/notices?scope=official": officialFetch(oldPosts),
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const duringRecovery = recorder();
  const second = await runWatch({ env: recoveredEnv, fetchImpl: recoveredEnv.__fetch, now: NOW + 60000, deliver: duringRecovery });
  assert.equal(duringRecovery.sent.length, 0, "복구되자마자 지난 공식 공지가 쏟아지지 않는다");
  assert.equal(second.notices, 0);
  const recovered = await kv.get("snap:notices", "json");
  assert.ok(recovered.ids.includes("o-old1"));
  assert.ok(recovered.ids.includes("o-old2"));

  // 다음 크론에 켠 뒤 올라온 공식 공지가 생기면 한 번만 보낸다.
  const nextEnv = envWith(kv, {
    "/api/notices?scope=official": officialFetch([officialNotice({ id: "o-new", now: NOW + 120000, minutesAgo: 1 }), ...oldPosts]),
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const afterNew = recorder();
  const third = await runWatch({ env: nextEnv, fetchImpl: nextEnv.__fetch, now: NOW + 120000, deliver: afterNew });
  assert.equal(third.notices, 1);
  assert.equal(afterNew.sent.length, 1);
  assert.match(afterNew.sent[0].payload.embeds[0].url, /o-new/);
});

test("S1: 공식 게시판 응답이 공식 범위가 아니거나 failedMembers 가 비정상이면 seedOfficialNotices 는 기록하지 않고 false", async () => {
  const badBodies = [
    ["failedMembers 에 official", { ok: true, scope: "official", failedMembers: ["official"], notices: [] }],
    ["scope 가 members", { ok: true, scope: "members", failedMembers: [], notices: [officialNotice({ id: "o1" })] }],
    ["failedMembers 없음", { ok: true, scope: "official", notices: [officialNotice({ id: "o1" })] }],
  ];
  for (const [label, body] of badBodies) {
    const kv = makeKV({ "snap:notices": JSON.stringify({ ids: ["m1001"] }) });
    const env = envWith(kv, { "/api/notices?scope=official": () => jsonResponse(body) });
    assert.equal(await seedOfficialNotices(env, { fetchImpl: env.__fetch, now: NOW }), false, label);
    assert.equal(await kv.get("state:official_ready"), null, label);
    assert.deepEqual((await kv.get("snap:notices", "json")).ids, ["m1001"], label);
  }
});

test("S3: 생방 조회가 실패한 멤버는 이전 생방 표시를 지우지 않아, 같은 방송이 복구돼도 다시 알리지 않는다", async () => {
  const openedAt = "2026-12-13T12:50:00.000Z";
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ types: "live" })),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["m1001"] }),
    "snap:live": JSON.stringify({ live: { tabi: openedAt } }),
  });
  // 실패 크론: tabi 의 live 조회가 실패해 status.members 에 tabi 가 없다.
  const outageStatus = { ...statusPayload({ standby: [{ memberId: "rin" }] }), failures: [{ memberId: "tabi", kind: "live" }] };
  const outageEnv = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(outageStatus),
  });
  const duringOutage = recorder();
  await runWatch({ env: outageEnv, fetchImpl: outageEnv.__fetch, now: NOW, deliver: duringOutage });
  assert.equal(duringOutage.sent.length, 0);
  assert.equal((await kv.get("snap:live", "json")).live.tabi, openedAt, "실패한 멤버의 생방 표시를 보존한다");

  // 복구 크론: 같은 openedAt 으로 다시 LIVE 가 내려온다.
  const recoveredEnv = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ live: [{ memberId: "tabi", openedAt }] })),
  });
  const duringRecovery = recorder();
  const result = await runWatch({ env: recoveredEnv, fetchImpl: recoveredEnv.__fetch, now: NOW + 60000, deliver: duringRecovery });
  assert.equal(duringRecovery.sent.length, 0, "같은 방송이면 복구 때 다시 알리지 않는다");
  assert.equal(result.lives, 0);
});

test("S3: live 가 아닌(videos) 조회 실패는 생방 표시를 보존하지 않는다", async () => {
  const openedAt = "2026-12-13T12:50:00.000Z";
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub({ types: "live" })),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["m1001"] }),
    "snap:live": JSON.stringify({ live: { tabi: openedAt } }),
  });
  const videosFailure = { ...statusPayload({ standby: [{ memberId: "rin" }] }), failures: [{ memberId: "tabi", kind: "videos" }] };
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(videosFailure),
  });
  await runWatch({ env, fetchImpl: env.__fetch, now: NOW, deliver: recorder() });
  assert.deepEqual((await kv.get("snap:live", "json")).live, {}, "videos 실패는 생방 표시를 지운다");

  // 같은 openedAt 으로 돌아오면 새 생방으로 보고 알린다.
  const backEnv = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [notice({ id: "m1001" })] }),
    "/api/status": () => jsonResponse(statusPayload({ live: [{ memberId: "tabi", openedAt }] })),
  });
  const deliver = recorder();
  const result = await runWatch({ env: backEnv, fetchImpl: backEnv.__fetch, now: NOW + 60000, deliver });
  assert.equal(result.lives, 1);
  assert.equal(deliver.sent.length, 1);
});

test("M1: 대기 항목은 시각이 이미 있어도 10분이 지나면(또는 createdAt 이 잘못됐으면) PATCH 없이 정리한다", async () => {
  const timed = (id) =>
    notice({ id, preview: null, previewLocked: true, scheduleHint: null, broadcastTime: "18:20" });
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["7004", "7005", "7006"] }),
    "snap:live": JSON.stringify({ live: {} }),
    "state:pending_time": JSON.stringify({
      items: [
        {
          noticeId: "7004",
          memberId: "tabi",
          createdAt: NOW - 11 * 60 * 1000,
          deliveries: [{ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-11min" }],
        },
        {
          noticeId: "7005",
          memberId: "tabi",
          deliveries: [{ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-nocreated" }],
        },
        {
          noticeId: "7006",
          memberId: "tabi",
          createdAt: "not-a-time",
          deliveries: [{ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-badcreated" }],
        },
      ],
    }),
  });
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [timed("7004"), timed("7005"), timed("7006")] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const patchCalls = [];
  const result = await runWatch({
    env,
    fetchImpl: env.__fetch,
    now: NOW,
    deliver: recorder(),
    patch: async (args) => {
      patchCalls.push(args);
      return { ok: false, status: 500 };
    },
  });
  assert.equal(patchCalls.length, 0, "만료된 대기는 PATCH 를 시도하지 않는다");
  assert.equal(result.patched, 0);
  assert.deepEqual((await kv.get("state:pending_time", "json")).items, []);
});

test("M1: 정확히 10분 된 대기 항목은 아직 유효해 PATCH 를 시도하고, PATCH 가 계속 500 이어도 대기 목록 KV 를 다시 쓰지 않는다", async () => {
  const timed = notice({ id: "7007", preview: null, previewLocked: true, scheduleHint: null, broadcastTime: "18:20" });
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["7007"] }),
    "snap:live": JSON.stringify({ live: {} }),
    "state:last_watch": JSON.stringify({ at: "2026-12-13T12:59:00.000Z" }),
    "state:pending_time": JSON.stringify({
      items: [
        {
          noticeId: "7007",
          memberId: "tabi",
          createdAt: NOW - 10 * 60 * 1000,
          deliveries: [{ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-exact" }],
        },
      ],
    }),
  });
  const putKeys = [];
  const originalPut = kv.put;
  kv.put = async (key, value) => {
    putKeys.push(key);
    return originalPut(key, value);
  };
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [timed] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const patchCalls = [];
  const result = await runWatch({
    env,
    fetchImpl: env.__fetch,
    now: NOW,
    deliver: recorder(),
    patch: async (args) => {
      patchCalls.push(args);
      return { ok: false, status: 500 };
    },
  });
  assert.equal(patchCalls.length, 1, "정확히 10분은 아직 시도한다");
  assert.equal(patchCalls[0].delivery.messageId, "msg-exact");
  assert.equal(result.patched, 0);
  assert.equal(putKeys.includes("state:pending_time"), false, "대기 내용이 그대로면 KV 를 다시 쓰지 않는다");
  const saved = await kv.get("state:pending_time", "json");
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].deliveries[0].messageId, "msg-exact");
});

test("M1: PATCH 일부만 성공하면 남은 발송만 남기고 대기 목록을 다시 쓴다", async () => {
  const timed = notice({ id: "7008", preview: null, previewLocked: true, scheduleHint: null, broadcastTime: "18:20" });
  const kv = makeKV({
    "sub:900:111": JSON.stringify(sub()),
    "state:ready": "2026-12-13T12:00:00.000Z",
    "snap:notices": JSON.stringify({ ids: ["7008"] }),
    "snap:live": JSON.stringify({ live: {} }),
    "state:last_watch": JSON.stringify({ at: "2026-12-13T12:59:00.000Z" }),
    "state:pending_time": JSON.stringify({
      items: [
        {
          noticeId: "7008",
          memberId: "tabi",
          createdAt: NOW - 2 * 60 * 1000,
          deliveries: [
            { guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", messageId: "msg-ok" },
            { guildId: "900", channelId: "222", webhookId: "wh2", webhookToken: "tok2", messageId: "msg-fail" },
          ],
        },
      ],
    }),
  });
  const putKeys = [];
  const originalPut = kv.put;
  kv.put = async (key, value) => {
    putKeys.push(key);
    return originalPut(key, value);
  };
  const env = envWith(kv, {
    "/api/notices": () => jsonResponse({ notices: [timed] }),
    "/api/status": () => jsonResponse(statusPayload({ standby: [{ memberId: "rin" }] })),
  });
  const result = await runWatch({
    env,
    fetchImpl: env.__fetch,
    now: NOW,
    deliver: recorder(),
    patch: async ({ delivery }) => (delivery.messageId === "msg-ok" ? { ok: true, status: 200 } : { ok: false, status: 500 }),
  });
  assert.equal(result.patched, 1);
  assert.equal(putKeys.includes("state:pending_time"), true, "남은 발송이 달라졌으면 KV 를 다시 쓴다");
  const saved = await kv.get("state:pending_time", "json");
  assert.equal(saved.items.length, 1);
  assert.deepEqual(saved.items[0].deliveries.map((row) => row.messageId), ["msg-fail"]);
});
