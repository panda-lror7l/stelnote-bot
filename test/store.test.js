import assert from "node:assert/strict";
import test from "node:test";
import {
  ALERT_TYPES,
  KEY,
  SILENT_MODES,
  countSubscriptions,
  deleteSubscription,
  includesCafeNotices,
  includesLiveAlerts,
  includesOfficialNotices,
  listAllSubscriptions,
  listGuildSubscriptions,
  normalizeSilent,
  normalizeTypes,
  saveSubscription,
} from "../src/store.js";
import { makeKV, withCounters } from "./helpers.js";

function legacy(guildId, channelId, extra = {}) {
  return {
    guildId,
    channelId,
    webhookId: `wh-${guildId}-${channelId}`,
    webhookToken: `tok-${guildId}-${channelId}`,
    memberId: null,
    importantOnly: false,
    createdAt: "2026-12-13T00:00:00.000Z",
    ...extra,
  };
}

test("기존 sub:* 키만 있으면 첫 조회에서 색인(subs:all)으로 옮긴다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(legacy("900", "111")),
    "sub:900:222": JSON.stringify(legacy("900", "222")),
    "sub:777:333": JSON.stringify(legacy("777", "333")),
  });

  const subs = await listAllSubscriptions(kv);
  assert.deepEqual(
    subs.map((row) => `${row.guildId}:${row.channelId}`),
    ["777:333", "900:111", "900:222"]
  );

  const index = await kv.get(KEY.subs, "json");
  assert.ok(Array.isArray(index.subscriptions));
  assert.equal(index.subscriptions.length, 3);

  // 두 번째부터는 sub:* 를 훑지 않고 색인 한 번만 읽는다.
  const { kv: counted, counts } = withCounters(kv);
  const again = await listAllSubscriptions(counted);
  assert.equal(again.length, 3);
  assert.equal(counts.list, 0);
  assert.equal(counts.get, 1);
});

test("색인이 이미 있으면 목록 조회 없이 그대로 읽는다", async () => {
  const kv = makeKV({
    [KEY.subs]: JSON.stringify({ subscriptions: [legacy("900", "111")] }),
  });
  const { kv: counted, counts } = withCounters(kv);
  const subs = await listAllSubscriptions(counted);
  assert.deepEqual(subs.map((row) => row.channelId), ["111"]);
  assert.equal(counts.list, 0);
  assert.equal(counts.put, 0);
});

test("saveSubscription 은 색인을 갱신하고 같은 채널은 중복 없이 덮어쓴다", async () => {
  const kv = makeKV();

  await saveSubscription(kv, legacy("900", "111"));
  await saveSubscription(kv, legacy("900", "222", { memberId: "tabi" }));
  await saveSubscription(kv, legacy("777", "333"));

  let subs = await listAllSubscriptions(kv);
  assert.deepEqual(
    subs.map((row) => `${row.guildId}:${row.channelId}`),
    ["777:333", "900:111", "900:222"]
  );
  assert.equal(await countSubscriptions(kv), 3);

  // 같은 채널의 설정을 다시 저장하면 색인에 하나만 남는다.
  await saveSubscription(kv, legacy("900", "111", { webhookId: "wh-new", webhookToken: "tok-new", importantOnly: true }));
  subs = await listAllSubscriptions(kv);
  assert.equal(subs.length, 3);
  const saved = subs.find((row) => row.channelId === "111");
  assert.equal(saved.webhookId, "wh-new");
  assert.equal(saved.importantOnly, true);

  // 원래 키와 색인 내용이 같다.
  const raw = await kv.get("sub:900:111", "json");
  assert.deepEqual(raw, saved);

  const guildSubs = await listGuildSubscriptions(kv, "900");
  assert.deepEqual(guildSubs.map((row) => row.channelId), ["111", "222"]);
});

test("deleteSubscription 은 원래 키와 색인에서 함께 지운다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify(legacy("900", "111")),
    "sub:900:222": JSON.stringify(legacy("900", "222")),
    [KEY.subs]: JSON.stringify({ subscriptions: [legacy("900", "111"), legacy("900", "222")] }),
  });

  await deleteSubscription(kv, "900", "111");
  assert.equal(await kv.get("sub:900:111"), null);
  const subs = await listAllSubscriptions(kv);
  assert.deepEqual(subs.map((row) => row.channelId), ["222"]);
  assert.deepEqual((await listGuildSubscriptions(kv, "900")).map((row) => row.channelId), ["222"]);
});

test("없는 구독을 지워도 색인을 다시 쓰지 않는다", async () => {
  const kv = makeKV({
    [KEY.subs]: JSON.stringify({ subscriptions: [legacy("900", "111")] }),
  });
  const { kv: counted, counts } = withCounters(kv);
  await deleteSubscription(counted, "900", "999");
  assert.equal(counts.put, 0);
});

test("saveSubscription 은 알림 종류(types)를 저장하고, 없거나 잘못된 값은 all 로 채운다", async () => {
  assert.deepEqual(ALERT_TYPES, ["all", "cafe", "live", "official", "cafe_official", "all_official"]);
  assert.equal(normalizeTypes(undefined), "all");
  assert.equal(normalizeTypes("cafe"), "cafe");
  assert.equal(normalizeTypes("live"), "live");
  assert.equal(normalizeTypes("official"), "official");
  assert.equal(normalizeTypes("cafe_official"), "cafe_official");
  assert.equal(normalizeTypes("all_official"), "all_official");
  assert.equal(normalizeTypes("weird"), "all");

  const kv = makeKV();
  const plain = await saveSubscription(kv, legacy("900", "111"));
  assert.equal(plain.types, "all");
  assert.equal((await saveSubscription(kv, legacy("900", "222", { types: "cafe" }))).types, "cafe");
  assert.equal((await saveSubscription(kv, legacy("900", "333", { types: "live" }))).types, "live");
  assert.equal((await saveSubscription(kv, legacy("900", "444", { types: "weird" }))).types, "all");
  assert.equal((await saveSubscription(kv, legacy("900", "555", { types: "official" }))).types, "official");
  assert.equal((await saveSubscription(kv, legacy("900", "666", { types: "cafe_official" }))).types, "cafe_official");
  assert.equal((await saveSubscription(kv, legacy("900", "777", { types: "all_official" }))).types, "all_official");

  const subs = await listAllSubscriptions(kv);
  assert.equal(subs.find((row) => row.channelId === "111").types, "all");
  assert.equal(subs.find((row) => row.channelId === "222").types, "cafe");
  assert.equal(subs.find((row) => row.channelId === "333").types, "live");
  assert.equal((await kv.get("sub:900:222", "json")).types, "cafe");
});

test("알림 종류별 Cafe·생방·공식 공지 포함 여부 — all 은 예전처럼 공식 공지를 받지 않는다", () => {
  const expected = {
    all: { cafe: true, live: true, official: false },
    cafe: { cafe: true, live: false, official: false },
    live: { cafe: false, live: true, official: false },
    official: { cafe: false, live: false, official: true },
    cafe_official: { cafe: true, live: false, official: true },
    all_official: { cafe: true, live: true, official: true },
  };
  for (const [types, flags] of Object.entries(expected)) {
    assert.equal(includesCafeNotices(types), flags.cafe, `${types} cafe`);
    assert.equal(includesLiveAlerts(types), flags.live, `${types} live`);
    assert.equal(includesOfficialNotices(types), flags.official, `${types} official`);
  }
  // 값이 없는 예전 구독은 all 과 같다.
  assert.equal(includesCafeNotices(undefined), true);
  assert.equal(includesLiveAlerts(undefined), true);
  assert.equal(includesOfficialNotices(undefined), false);
});

test("예전 구독처럼 types 가 없는 기록은 all 로 읽힌다", async () => {
  const kv = makeKV({
    [KEY.subs]: JSON.stringify({ subscriptions: [legacy("900", "111")] }),
  });
  const subs = await listAllSubscriptions(kv);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].types, undefined);
  assert.equal(normalizeTypes(subs[0].types), "all");
});

test("saveSubscription 은 무음(silent)을 저장하고, 없거나 잘못된 값은 off 로 채운다", async () => {
  assert.deepEqual(SILENT_MODES, ["off", "cafe", "all"]);
  assert.equal(normalizeSilent(undefined), "off");
  assert.equal(normalizeSilent("off"), "off");
  assert.equal(normalizeSilent("cafe"), "cafe");
  assert.equal(normalizeSilent("all"), "all");
  assert.equal(normalizeSilent("weird"), "off");

  const kv = makeKV();
  assert.equal((await saveSubscription(kv, legacy("900", "111"))).silent, "off");
  assert.equal((await saveSubscription(kv, legacy("900", "222", { silent: "cafe" }))).silent, "cafe");
  assert.equal((await saveSubscription(kv, legacy("900", "333", { silent: "all" }))).silent, "all");
  assert.equal((await saveSubscription(kv, legacy("900", "444", { silent: "weird" }))).silent, "off");

  const subs = await listAllSubscriptions(kv);
  assert.equal(subs.find((row) => row.channelId === "222").silent, "cafe");
  assert.equal(subs.find((row) => row.channelId === "333").silent, "all");
  assert.equal((await kv.get("sub:900:222", "json")).silent, "cafe");
});

test("예전 구독처럼 silent 가 없는 기록은 off 로 읽힌다", async () => {
  const kv = makeKV({
    [KEY.subs]: JSON.stringify({ subscriptions: [legacy("900", "111")] }),
  });
  const subs = await listAllSubscriptions(kv);
  assert.equal(subs[0].silent, undefined);
  assert.equal(normalizeSilent(subs[0].silent), "off");
});
