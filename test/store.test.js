import assert from "node:assert/strict";
import test from "node:test";
import {
  KEY,
  countSubscriptions,
  deleteSubscription,
  listAllSubscriptions,
  listGuildSubscriptions,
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
