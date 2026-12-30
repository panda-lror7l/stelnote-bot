import test from "node:test";
import assert from "node:assert/strict";
import { makeKV, withCounters, jsonResponse, notice, officialNotice, statusPayload, NOW } from "./helpers.js";
import { loadAuditBot } from "./audit-fixture.js";

const {
  KEY, saveSubscription, deleteSubscription, getSubscription, subscriptionKey, runWatch,
  executeWebhook, setupNotice, listAllSubscriptions, saveBroadcastChannel, getBroadcastChannel,
} = await loadAuditBot();

const minute = 60_000;
const iso = (t) => new Date(t).toISOString();
const ok = { ok: true, status: 200, messageId: "sent" };
const fail = (status) => ({ ok: false, status });
const post = (id = 1, opts = {}) => notice({ id, preview: "본문", ...opts });
const live = (ms = NOW - minute) => statusPayload({ live: [{ memberId: "tabi", openedAt: iso(ms) }] });

async function harness(channels = ["a"]) {
  const { kv, counts } = withCounters(makeKV({
    [KEY.ready]: iso(NOW - minute),
    [KEY.lastWatch]: { at: iso(NOW) },
    [KEY.notices]: { ids: [], at: iso(NOW - minute) },
    [KEY.live]: { live: {}, at: iso(NOW - minute) },
    [KEY.subs]: { subscriptions: [] },
  }));
  const env = { STELNOTE_KV: kv, history: [] };
  const data = { cafe: { notices: [] }, official: { notices: [] }, live: statusPayload() };
  const calls = [];
  const reads = [];
  async function fetchImpl(name, init) {
    if (String(name).startsWith("https://unit.invalid/webhooks/")) return data.webhook(init, name);
    reads.push(name);
    if (!data[name]) throw new Error("fixture unavailable");
    return data[name];
  }
  async function add(channelId = "a", options = {}) {
    return saveSubscription(kv, {
      guildId: "g", channelId, webhookId: "hook-" + channelId, webhookToken: "stub",
      ...options,
    });
  }
  for (const channel of channels) await add(channel);
  const deliver = async ({ subscription, payload, wait }) => {
    calls.push({ to: subscription.channelId, payload, wait });
    return data.send ? data.send(subscription, payload) : ok;
  };
  const run = (t = NOW, opts = {}) => runWatch({ env, fetchImpl, now: t, deliver, ...opts });
  const queue = async (key = KEY.notices) => (await kv.get(key, "json")).deliverQueue || [];
  async function setup(options = {}, t = NOW, channel = "a") {
    const cmd = setupNotice({
      env, kv, interaction: {}, fetchImpl, now: t, guildId: "g", options: { "채널": channel, ...options }, resolved: {},
    });
    const res = await cmd.work();
    const card = res.embeds[0];
    assert.ok(card.saved, card.error);
    assert.deepEqual(card.saved, await kv.get(subscriptionKey("g", channel), "json"));
    return card.saved;
  }
  return { kv, counts, calls, reads, env, data, add, run, queue, setup };
}

function failNextPut(kv, key) {
  const put = kv.put;
  kv.put = async (name, ...args) => {
    if (name === key) {
      kv.put = put;
      throw new Error("simulated write failure");
    }
    return put(name, ...args);
  };
}

test("S2 | 429 초 단위, 큰 값 선택, 전역 제한, 응답 원문 제외", async () => {
  const response = jsonResponse({ retry_after: 1.125, global: true, message: "omit" }, 429);
  response.headers = new Headers({ "Retry-After": "2" });
  const reply = await executeWebhook({ payload: {}, fetchImpl: async () => response });
  assert.equal(reply.retryAfterMs, 2000);
  assert.deepEqual(reply.body, { global: true });
  delete response.headers;
  assert.equal((await executeWebhook({ payload: {}, fetchImpl: async () => response })).retryAfterMs, 1125);
});

test("S2 | 429 JSON 파싱 실패는 헤더 사용, 500 본문은 읽지 않음", async () => {
  let reads = 0;
  const response = { status: 429, headers: new Headers({ "Retry-After": "70" }),
    json() { reads++; throw new Error("not JSON"); } };
  const fetchImpl = async () => response;
  assert.equal((await executeWebhook({ payload: {}, fetchImpl })).retryAfterMs, 70000);
  response.status = 500;
  assert.deepEqual(await executeWebhook({ payload: {}, fetchImpl }), { ok: false, status: 500, messageId: null });
  assert.equal(reads, 1);
});

test("S2 | 실제 defaultDeliver 경로 429 → 이른 크론 건너뛰기 → 성공", async () => {
  const h = await harness();
  h.data.cafe.notices.push(post());
  let sent = 0;
  h.data.webhook = (init, name) => {
    assert.equal(init.method, "POST");
    assert.ok(name.endsWith("?wait=true"));
    return ++sent === 1 ? jsonResponse({ retry_after: 60.0001 }, 429) : jsonResponse({ id: "sent" });
  };
  const tick = (t) => h.run(t, { deliver: undefined });
  assert.equal((await tick(NOW)).failed, 1);
  const [job] = await h.queue();
  assert.equal(job.nextAt, NOW + 60001);
  assert.equal(job.attempts, 1);
  assert.equal(job.lastStatus, 429);
  const writes = h.counts.put;
  await tick(NOW + minute);
  assert.equal(h.counts.put, writes);
  assert.equal(sent, 1);
  assert.equal((await tick(NOW + 2 * minute)).notices, 1);
  assert.equal(sent, 2);
  assert.deepEqual(await h.queue(), []);
});

test("S2 | 429 응답 수신 시각 기준으로 대기, 같은 웹훅의 다음 이벤트도 보류", async () => {
  const h = await harness();
  let time = NOW;
  h.data.cafe.notices.push(post(1), post(2));
  h.data.send = () => {
    time += 4000;
    return { ...fail(429), retryAfterMs: minute };
  };
  await h.run(NOW, { clock: () => time });
  assert.equal(h.calls.length, 1);
  assert.deepEqual((await h.queue()).map((j) => [j.attempts, j.nextAt]), [[1, time + minute], [0, time + minute]]);
  h.data.send = () => ok;
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 1);
  assert.equal((await h.run(NOW + 2 * minute)).notices, 2);
});

test("S2 | 전역 429는 다른 채널과 생방 POST까지 보류", async () => {
  const h = await harness(["a", "b"]);
  h.data.cafe.notices.push(post());
  h.data.live = live();
  h.data.send = () => ({ ...fail(429), body: { global: true }, retryAfterMs: 90000 });
  await h.run();
  assert.equal(h.calls.length, 1);
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 1);
  h.data.send = () => ok;
  await h.run(NOW + 2 * minute);
  assert.equal(h.calls.length, 5);
});

test("S2 | 500 혼재, 성공 채널 중복 0, 원본이 사라져도 실패 대상만 전달", async () => {
  const h = await harness(["a", "b"]);
  h.data.cafe.notices.push(post(), post());
  h.data.send = (sub) => sub.channelId === "b" ? fail(500) : ok;
  assert.deepEqual(await h.run(), { notices: 1, lives: 0, failed: 1, removed: 0, patched: 0 });
  const [job] = await h.queue();
  assert.deepEqual([job.kind, job.eventId, job.guildId, job.channelId, job.webhookId], ["cafe", "1", "g", "b", "hook-b"]);
  assert.equal(JSON.stringify(job).includes("stub"), false);
  assert.equal(JSON.stringify(job).includes("webhookToken"), false);
  h.data.send = () => ok;
  h.data.cafe = null;
  h.data.live = null;
  assert.equal((await h.run(NOW + minute)).notices, 1);
  h.data.cafe = { notices: [post()] };
  await h.run(NOW + 2 * minute);
  assert.deepEqual(h.calls.map((c) => c.to), ["a", "b", "b"]);
});

test("S2 | 지속 5xx는 1·2·4분 후 총 4회, 포기 사유만 기록", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post());
  h.data.send = () => fail(503);
  for (const [m, next] of [[0, 1], [1, 3], [2, 3], [3, 7], [6, 7]]) {
    await h.run(NOW + m * minute);
    assert.equal((await h.queue())[0].nextAt, NOW + next * minute);
  }
  await h.run(NOW + 7 * minute);
  await h.run(NOW + 8 * minute);
  assert.equal(h.calls.length, 4);
  assert.deepEqual(await h.queue(), []);
  assert.equal(warn.mock.calls[0].arguments[1].reason, "attempts");
  assert.equal(JSON.stringify(warn.mock.calls[0].arguments).includes("stub"), false);
});

for (const status of [401, 403, 404]) {
  test(`S2 | ${status} 즉시 구독과 색인 제거, 다음 글 차단`, async () => {
    const h = await harness();
    h.data.cafe.notices.push(post(1), post(2));
    h.data.send = () => fail(status);
    assert.equal((await h.run()).removed, 1);
    assert.equal(h.calls.length, 1);
    assert.equal(await getSubscription(h.kv, "g", "a"), null);
    assert.deepEqual(await listAllSubscriptions(h.kv), []);
    assert.deepEqual(await h.queue(), []);
  });
}

test("S2 | 일반 400은 재시도와 구독 삭제 모두 생략", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post());
  h.data.send = () => fail(400);
  await h.run();
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 1);
  assert.equal(warn.mock.calls[0].arguments[1].reason, "permanent");
  assert.ok(await getSubscription(h.kv, "g", "a"));
  assert.deepEqual(await h.queue(), []);
});

test("S2 | 응답 유실 unknown은 추가 POST 최대 1회", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post());
  h.data.send = () => { throw new Error("stub"); };
  await h.run();
  const [job] = await h.queue();
  assert.equal(job.outcome, "unknown");
  assert.equal(job.lastStatus, 0);
  await h.run(NOW + minute);
  await h.run(NOW + 3 * minute);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(await h.queue(), []);
  assert.equal(warn.mock.calls[0].arguments[1].reason, "unknown_limit");
});

test("S2 | 공지 24시간을 지난 실패 항목을 큐에서 제거", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post(1, { minutesAgo: 1438 }));
  h.data.send = () => fail(502);
  await h.run();
  await h.run(NOW + 3 * minute);
  assert.equal(h.calls.length, 1);
  assert.equal(warn.mock.calls[0].arguments[1].reason, "ttl");
  assert.deepEqual(await h.queue(), []);
});

test("S2 | 성공 직후 공지 put 실패, 복구본으로 중복 방지 후 원본 복구", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post());
  failNextPut(h.kv, KEY.notices);
  await h.run();
  assert.ok(await h.kv.get(KEY.deliveryRecovery));
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 1);
  assert.equal(await h.kv.get(KEY.deliveryRecovery), null);
  assert.deepEqual((await h.kv.get(KEY.notices, "json")).ids, ["1"]);
});

test("S2 | 재시도 성공 직후 큐 제거 put 실패도 재발송 방지", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post());
  h.data.send = () => fail(500);
  await h.run();
  failNextPut(h.kv, KEY.notices);
  h.data.send = () => ok;
  await h.run(NOW + minute);
  assert.ok(await h.kv.get(KEY.deliveryRecovery));
  await h.run(NOW + 2 * minute);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(await h.queue(), []);
});

test("S2 | 같은 KV 객체에서 비동기 크론 중첩 시 큐 처리 1회", async () => {
  const h = await harness();
  h.data.cafe.notices.push(post());
  h.data.send = () => fail(500);
  await h.run();
  h.data.send = () => ok;
  const results = await Promise.all([h.run(NOW + minute), h.run(NOW + minute)]);
  assert.equal(results[1].skipped, "overlap");
  assert.equal(results[0].notices, 1);
  assert.equal(h.calls.length, 2);
});

test("S2 | 스냅샷과 복구본 쓰기가 모두 실패하면 오류 전파 후 잠금 해제", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post());
  const put = h.kv.put;
  h.kv.put = async () => { throw new Error("outage"); };
  await assert.rejects(h.run(), /watch_snapshot_outcome_unknown/);
  h.kv.put = put;
  assert.equal((await h.run(NOW + minute)).notices, 1);
  assert.equal(h.calls.length, 2); // 두 저장 경로를 잃으면 중복 가능
});

test("S2 | 생방은 같은 시작 시각이 확인될 때 실패한 채널만 재시도", async () => {
  const h = await harness(["a", "b"]);
  h.data.live = live();
  h.data.send = (sub) => sub.channelId === "a" ? ok : fail(503);
  assert.equal((await h.run()).lives, 1);
  const [job] = await h.queue(KEY.live);
  assert.equal(job.marker, iso(NOW - minute));
  h.data.send = () => ok;
  h.data.live = null;
  await h.run(NOW + minute);
  h.data.live = { ...statusPayload(), failures: [{ kind: "live", memberId: "tabi" }] };
  await h.run(NOW + 2 * minute);
  assert.equal(h.calls.length, 2);
  h.data.live = live();
  assert.equal((await h.run(NOW + 3 * minute)).lives, 1);
  assert.deepEqual(h.calls.map((row) => row.to), ["a", "b", "b"]);
  assert.deepEqual(await h.queue(KEY.live), []);
});

test("S2 | 방송 종료·재시작은 이전 시작 알림 취소", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const restart of [false, true]) {
    const h = await harness();
    h.data.live = live();
    h.data.send = () => fail(500);
    await h.run();
    h.data.send = () => ok;
    h.data.live = restart ? live(NOW) : statusPayload();
    assert.equal((await h.run(NOW + minute)).lives, restart ? 1 : 0);
    assert.deepEqual(await h.queue(KEY.live), []);
  }
});

test("S2 | 시작 후 2시간 초과는 신규·재시도 모두 차단", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.live = live(NOW - 121 * minute);
  await h.run();
  assert.equal(h.calls.length, 0);
  assert.equal((await h.kv.get(KEY.live, "json")).live.tabi, iso(NOW - 121 * minute));
  h.data.live = live(NOW - 119 * minute);
  h.data.send = () => fail(500);
  await h.run(NOW);
  assert.equal((await h.queue(KEY.live)).length, 1);
  await h.run(NOW + 2 * minute);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(await h.queue(KEY.live), []);
});

test("S2 | 구독 해제·웹훅 교체·필터 변경은 이전 발송 취소", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = await harness(["a", "b", "c", "d"]);
  h.data.cafe.notices.push(post());
  h.data.send = () => fail(500);
  await h.run();
  await deleteSubscription(h.kv, "g", "a");
  await h.add("b", { webhookId: "changed" });
  await h.add("c", { importantOnly: true });
  await h.add("d", { memberId: "other" });
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 4);
  assert.deepEqual(await h.queue(), []);
});

test("S2 | 재시도 성공 후에만 pending_time 등록, 시각 PATCH에서 재멘션 방지", async () => {
  const h = await harness();
  await h.add("a", { mentionType: "here", silent: "all" });
  h.data.cafe.notices.push(notice({ id: 42 }));
  h.data.send = () => fail(500);
  await h.run();
  assert.equal(await h.kv.get(KEY.pendingTimes), null);
  h.data.send = () => ok;
  await h.run(NOW + minute);
  const pending = await h.kv.get(KEY.pendingTimes, "json");
  assert.equal(pending.items[0].deliveries.length, 1);
  assert.equal(pending.items[0].deliveries[0].messageId, "sent");
  assert.equal(h.calls[1].payload.flags, 4096);
  assert.ok(h.calls[1].payload.content.startsWith("@here "));
  h.data.cafe.notices[0].broadcastTime = "21:00";
  let sent;
  const res = await h.run(NOW + 2 * minute, { patch: async ({ payload }) => { sent = payload; return ok; } });
  assert.equal(res.patched, 1);
  assert.deepEqual(sent.allowed_mentions.parse, []);
  assert.ok(sent.content.startsWith("@here "));
  assert.equal(h.calls.length, 2);
});

test("S2 | pending_time 쓰기 실패가 전송 성공 기록을 되돌리지 않음", async () => {
  const h = await harness();
  h.data.cafe.notices.push(notice({ id: 9 }));
  failNextPut(h.kv, KEY.pendingTimes);
  await assert.rejects(h.run(), /simulated write failure/);
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 1);
});

test("S2 | 빈 큐와 대기 중인 큐는 추가 put·list 0, 일반 새 글은 스냅샷 put 한 번", async () => {
  const h = await harness();
  const initial = h.counts.put;
  await h.run();
  assert.equal(h.counts.put, initial);
  h.data.cafe.notices.push(post());
  await h.run(NOW + minute);
  assert.equal(h.counts.put, initial + 1);
  await h.run(NOW + 2 * minute);
  assert.equal(h.counts.put, initial + 1);
  assert.equal(h.counts.list, 0);
  assert.equal(await h.kv.get(KEY.deliveryRecovery), null);
});

test("S2 | POST 예산 초과분은 시도 횟수를 쓰지 않고 다음 크론에 전달", async () => {
  const h = await harness(Array.from({ length: 25 }, (_, i) => "c" + i));
  h.data.cafe.notices.push(post());
  await h.run();
  const deferred = await h.queue();
  assert.ok(deferred.length);
  assert.ok(deferred.every((job) => job.attempts === 0 && job.outcome === "deferred"));
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 25);
  assert.equal(new Set(h.calls.map((c) => c.to)).size, 25);
});

test("M2 | 공식 구독 0명 동안 수집 중지, 다시 켰을 때 공백기 글 차단", async () => {
  const h = await harness();
  await h.kv.put(KEY.officialReady, iso(NOW - 60 * minute));
  h.data.official.notices = [officialNotice({ id: 1 })];
  await h.run(NOW - minute);
  assert.equal(h.reads.includes("official"), false);
  const s = await h.setup({ "종류": "all_official" });
  assert.equal(s.officialEnabledAt, iso(NOW));
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 0);
  h.data.official.notices.push(officialNotice({ id: 2, now: NOW + 2 * minute, minutesAgo: 1 }));
  await h.run(NOW + 2 * minute);
  assert.equal(h.calls.length, 1);
});

test("M2 | 같은 글이 먼저 켠 구독에만 도착, 켠 시각과 같으면 제외", async () => {
  const h = await harness([]);
  await h.setup({ "종류": "cafe_official" }, NOW - minute, "a");
  await h.setup({ "종류": "official" }, NOW, "b");
  h.data.official.notices.push(officialNotice({ id: 8, minutesAgo: 0 }));
  await h.run(NOW + minute);
  assert.deepEqual(h.calls.map((c) => c.to), ["a"]);
  h.data.official.notices.push(officialNotice({ id: 9, now: NOW + 5000, minutesAgo: 0 }));
  await h.run(NOW + 2 * minute);
  assert.deepEqual(h.calls.map((c) => c.to), ["a", "a", "b"]);
});

test("M2 | 전역 준비 키가 없어도 설정 직후 올라온 공식 글은 첫 크론부터 발송", async () => {
  const h = await harness([]);
  await h.setup({ "종류": "official" });
  h.data.official.notices.push(officialNotice({ id: 1, now: NOW + 1, minutesAgo: 0 }));
  assert.equal((await h.run(NOW + minute)).notices, 1);
  assert.equal(await h.kv.get(KEY.officialReady), null);
});

test("M2 | 무음·멘션·멤버·중요만·공식 포함 종류 변경은 기준 시각 유지", async () => {
  const h = await harness([]);
  const original = await h.setup({ "종류": "official" });
  const updates = [{ "무음": "all" }, { "멘션": "here" }, { "멤버": "tabi" }, { "중요만": true }, { "종류": "all_official" }];
  for (const [i, options] of updates.entries()) {
    const saved = await h.setup(options, NOW + (i + 1) * minute);
    assert.equal(saved.officialEnabledAt, original.officialEnabledAt);
    assert.notEqual(saved.createdAt, original.createdAt);
    assert.equal((await listAllSubscriptions(h.kv))[0].officialEnabledAt, iso(NOW));
  }
});

test("M2 | 끄면 기준 제거, 다시 켜면 갱신, 공백기 글 차단", async () => {
  const h = await harness([]);
  await h.setup({ "종류": "all_official" });
  assert.equal((await h.setup({ "종류": "all" }, NOW + minute)).officialEnabledAt, undefined);
  const next = await h.setup({ "종류": "official" }, NOW + 3 * minute);
  assert.equal(next.officialEnabledAt, iso(NOW + 3 * minute));
  h.data.official.notices.push(officialNotice({ id: 1, now: NOW + 2 * minute, minutesAgo: 0 }));
  await h.run(NOW + 4 * minute);
  assert.equal(h.calls.length, 0);
});

test("M2 | 구버전은 기존 ISO 기준을 읽고 다음 설정에서 개별 키와 색인에 저장", async () => {
  const h = await harness([]);
  await h.add("a", { types: "official", createdAt: iso(NOW) });
  await h.kv.put(KEY.officialReady, iso(NOW - 10 * minute));
  h.data.official.notices.push(officialNotice({ id: 1 }));
  assert.equal((await h.run()).notices, 1);
  assert.equal((await getSubscription(h.kv, "g", "a")).officialEnabledAt, iso(NOW - 10 * minute));
  const saved = await h.setup({ "무음": "all" }, NOW + minute);
  assert.equal(saved.officialEnabledAt, iso(NOW - 10 * minute));
  assert.equal((await h.kv.get(KEY.subs, "json")).subscriptions[0].officialEnabledAt, saved.officialEnabledAt);
});

test("M2 | 구버전 기준이 유효하지 않으면 처음 본 시각을 한 번만 저장", async () => {
  const h = await harness([]);
  await h.add("a", { types: "official", createdAt: iso(NOW - 30 * minute) });
  await h.kv.put(KEY.officialReady, "invalid");
  h.data.official.notices.push(officialNotice({ id: 1 }));
  await h.run();
  assert.equal(await h.kv.get(KEY.officialReady), iso(NOW));
  assert.equal(h.calls.length, 0);
  h.data.official.notices.push(officialNotice({ id: 2, now: NOW + 1, minutesAgo: 0 }));
  await h.run(NOW + minute);
  assert.equal(await h.kv.get(KEY.officialReady), iso(NOW));
  assert.equal(h.calls.length, 1);
});

test("M2 | 공식 작성 시각 누락·잘못된 값·미래·24시간 초과 제외, 일반 카페 누락은 유지", async () => {
  const h = await harness([]);
  await h.setup({ "종류": "all_official" }, NOW - 2 * 86400000);
  h.data.official.notices = [undefined, null, "", NaN, 0, NOW + 1, NOW - 86400001].map((timestampMs, i) =>
    ({ ...officialNotice({ id: i + 1 }), timestampMs }));
  h.data.cafe.notices.push({ ...post(21), timestampMs: undefined });
  assert.equal((await h.run()).notices, 1);
  assert.deepEqual((await h.kv.get(KEY.notices, "json")).ids, ["21"]);
  h.data.official.notices = [officialNotice({ id: 1 })];
  assert.equal((await h.run(NOW + minute)).notices, 1);
});

test("M2 + S2 | 공식 글 재시도 전에 변경된 활성 시각과 단체 필터 검사", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = await harness([]);
  await h.add("a", { types: "official", officialEnabledAt: iso(NOW - 10 * minute) });
  await h.add("b", { types: "all" });
  h.data.official.notices.push(officialNotice({ id: 31 }));
  h.data.send = () => fail(500);
  await h.run();
  assert.equal((await h.queue()).length, 1);
  await h.add("a", { types: "official", officialEnabledAt: iso(NOW) });
  await h.run(NOW + minute);
  assert.deepEqual(h.calls.map((c) => c.to), ["a"]);
  assert.deepEqual(await h.queue(), []);
});

for (const [label, prior, options, expected] of [
  ["기존 true에서 생략", true, { "무음": "all" }, true],
  ["기존 true에서 명시적 false", true, { "중요만": false }, false],
  ["첫 설정 생략", undefined, {}, false],
  ["명시적 true", false, { "중요만": true }, true],
]) {
  test("M5 | " + label + " 저장·기록 일치", async () => {
    const h = await harness([]);
    if (prior !== undefined) await h.add("a", { importantOnly: prior });
    const saved = await h.setup(options);
    assert.equal(saved.importantOnly, expected);
    assert.equal(h.env.history.length, 1);
    assert.equal(h.env.history[0].split(" · ").includes("중요만"), expected);
    h.data.cafe.notices = [post(1), post(2, { tags: ["중요"] })];
    assert.equal((await h.run()).notices, expected ? 1 : 2);
  });
}

test("M5 | 공지 전용 채널도 교체된 웹훅과 일치", async () => {
  const h = await harness();
  const original = await h.add("a", { importantOnly: true });
  await saveBroadcastChannel(h.kv, original);
  const updated = await h.setup({ "멘션": "here" });
  assert.equal(updated.importantOnly, true);
  assert.notEqual(updated.webhookId, original.webhookId);
  assert.equal((await getBroadcastChannel(h.kv, "g")).webhookId, updated.webhookId);
});

test("S2 | 마지막 구독이 사라진 경우 주기 점검 때 큐 정리", async () => {
  const h = await harness();
  h.data.cafe.notices.push(post());
  h.data.send = () => fail(503);
  await h.run();
  await deleteSubscription(h.kv, "g", "a");
  const result = await h.run(NOW + 10 * minute);
  assert.equal(result.skipped, "no-subscriptions");
  assert.deepEqual(await h.queue(), []);
  assert.equal(h.calls.length, 1);
});

test("S2 | 구형 웹훅의 늦은 404가 재설정된 구독을 지우지 않음", async () => {
  const h = await harness();
  h.data.cafe.notices.push(post());
  h.data.send = async () => {
    await h.add("a", { webhookId: "replacement" });
    return fail(404);
  };
  assert.equal((await h.run()).removed, 0);
  assert.equal((await getSubscription(h.kv, "g", "a")).webhookId, "replacement");
});

test("S2 | 원본 스냅샷 일부만 저장에 실패해도 실패 대상만 복구", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = await harness(["a", "b"]);
  h.data.cafe.notices.push(post());
  h.data.live = live();
  h.data.send = (sub) => sub.channelId === "a" ? ok : fail(500);
  failNextPut(h.kv, KEY.live);
  await h.run();
  assert.deepEqual(Object.keys(await h.kv.get(KEY.deliveryRecovery, "json")), [KEY.live]);
  h.data.send = () => ok;
  const result = await h.run(NOW + minute);
  assert.deepEqual([result.notices, result.lives], [1, 1]);
  assert.deepEqual(h.calls.map((c) => c.to), ["a", "b", "a", "b", "b", "b"]);
  assert.equal(await h.kv.get(KEY.deliveryRecovery), null);
});

test("S2 | 복구본보다 원본이 이미 바뀌었으면 과거 큐로 덮어쓰지 않음", async (t) => {
  t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post());
  h.data.send = () => fail(500);
  failNextPut(h.kv, KEY.notices);
  await h.run();
  await h.kv.put(KEY.notices, JSON.stringify({ ids: ["1", "2"], at: iso(NOW + 1) }));
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 1);
  assert.deepEqual((await h.kv.get(KEY.notices, "json")).ids, ["1", "2"]);
  assert.equal(await h.kv.get(KEY.deliveryRecovery), null);
});

test("S2 | TTL보다 긴 429 대기는 즉시 포기하고 재발송하지 않음", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const h = await harness();
  h.data.cafe.notices.push(post(1, { minutesAgo: 1439 }));
  h.data.send = () => ({ ...fail(429), retryAfterMs: 2 * minute });
  await h.run();
  assert.deepEqual(await h.queue(), []);
  assert.equal(warn.mock.calls[0].arguments[1].reason, "ttl");
  await h.run(NOW + minute);
  assert.equal(h.calls.length, 1);
});

test("S2 | 잘못된 retry_after는 기본 대기, 다른 웹훅은 정상 발송", async () => {
  const h = await harness(["a", "b"]);
  h.data.cafe.notices.push(post());
  let n = 0;
  h.data.webhook = () => ++n === 1 ? jsonResponse({ retry_after: "bad" }, 429) : jsonResponse({ id: "m" });
  const result = await h.run(NOW, { deliver: undefined });
  assert.deepEqual([result.notices, result.failed], [1, 1]);
  assert.equal((await h.queue())[0].nextAt, NOW + minute);
  await h.run(NOW + minute, { deliver: undefined });
  assert.equal(n, 3);
});
