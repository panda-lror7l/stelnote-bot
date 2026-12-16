import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, runCommand } from "../src/commands.js";
import { jsonResponse, makeFetch, makeKV, notice, statusPayload, NOW } from "./helpers.js";

function interactionOf({ name, sub, options = [], guildId = "900", resolved = {} }) {
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    data: {
      name,
      options: sub ? [{ name: sub, type: 1, options }] : options,
      resolved,
    },
  };
}

function envWith(kv, routes = baseRoutes) {
  return {
    DISCORD_BOT_TOKEN: "bot-token",
    DISCORD_APP_ID: "app-id",
    STELNOTE_KV: kv,
    STELNOTE_API_BASE: "https://api.test",
    __fetch: makeFetch(routes),
  };
}

const baseRoutes = {
  "/api/status": () =>
    jsonResponse(
      statusPayload({
        live: [{ memberId: "tabi", memberName: "아라하시 타비", title: "저녁 토크", viewers: 1234, openedAt: "2026-12-13T12:30:00.000Z" }],
        notice: [{ memberId: "hina", memberName: "시라유키 히나", title: "오늘은 휴방입니다", tags: ["휴방"] }],
        standby: [{ memberId: "rin", memberName: "아오쿠모 린" }],
      })
    ),
  "/api/notices": () =>
    jsonResponse({
      ok: true,
      updatedAt: "2026-12-13T13:00:00.000Z",
      notices: [notice({ id: 1002, title: "오늘 9시 방송", tags: ["공지"] }), notice({ id: 1001, memberId: "hina", memberName: "시라유키 히나", title: "휴방 공지", tags: ["휴방"] })],
    }),
  "/channels/111/webhooks": () => jsonResponse({ id: "wh1", token: "wh-token", channel_id: "111", name: "스텔노트 알림" }),
  "/channels/222/webhooks": () => jsonResponse({ message: "Missing Permissions", code: 50013 }, 403),
  "/webhooks/wh1/wh-token": () => jsonResponse({}, 204),
};

async function run(args, env) {
  return runCommand({ interaction: args.interaction, env, fetchImpl: env.__fetch, now: NOW });
}

test("슬래시 커맨드 정의는 /공지 서브커맨드 4개·/상태·/대시보드·/봇·/제보로 이루어진다", () => {
  const names = COMMANDS.map((command) => command.name).sort();
  assert.deepEqual(names, ["공지", "상태", "대시보드", "봇", "제보"].sort());
  const noticeCommand = COMMANDS.find((command) => command.name === "공지");
  const subs = noticeCommand.options.filter((option) => option.type === 1).map((option) => option.name);
  assert.deepEqual(subs, ["설정", "보기", "해제", "목록"]);
  const status = COMMANDS.find((command) => command.name === "상태");
  assert.equal(status.options[0].name, "멤버");
  assert.equal(status.options[0].required, false);
  const setup = noticeCommand.options.find((option) => option.type === 1 && option.name === "설정");
  const kind = setup.options.find((option) => option.name === "종류");
  assert.equal(kind.type, 3);
  assert.equal(kind.required, false);
  assert.deepEqual(kind.choices, [
    { name: "전체 (방송 시작 + 카페 공지)", value: "all" },
    { name: "카페 공지만", value: "cafe" },
    { name: "방송 시작만", value: "live" },
  ]);
  for (const command of COMMANDS) {
    assert.equal(command.description.length <= 100, true);
    assert.equal(command.name.length <= 32, true);
  }
});

test("/대시보드 는 봇 상태를 한 장으로 보여 준다", async () => {
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [{ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "tok1", memberId: null }],
    }),
    "state:last_watch": JSON.stringify({ at: new Date(NOW - 60_000).toISOString(), api: "ok" }),
  });
  const env = envWith(kv);
  const result = await run({ interaction: interactionOf({ name: "대시보드" }) }, env);
  assert.equal(result.response.type, 5);
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /🟢 스텔노트 알림 봇은 건강해요/);
  assert.equal(payload.components.length, 0);
});

test("/공지 설정 은 채널에 웹훅을 만들고 구독을 저장한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    {
      interaction: interactionOf({
        name: "공지",
        sub: "설정",
        options: [
          { name: "채널", type: 7, value: "111" },
          { name: "멤버", type: 3, value: "tabi" },
        ],
        resolved: { channels: { 111: { type: 0 } } },
      }),
    },
    env
  );

  assert.equal(result.response.type, 5);
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /공지 알림을 걸었어요/);
  assert.match(payload.embeds[0].description, /아라하시 타비/);

  const saved = await kv.get("sub:900:111", "json");
  assert.equal(saved.webhookId, "wh1");
  assert.equal(saved.webhookToken, "wh-token");
  assert.equal(saved.memberId, "tabi");
  assert.equal(saved.importantOnly, false);

  // 첫 스냅샷이 찍혀 지난 글이 몰려가지 않는다
  assert.ok(await kv.get("state:ready"));
  const snapshot = await kv.get("snap:notices", "json");
  assert.deepEqual(snapshot.ids.sort(), ["1001", "1002"]);
});

test("/공지 설정 종류 로 카페 공지만·방송 시작만·전체를 저장하고 답장에 표시한다", async () => {
  for (const [value, label] of [
    ["all", "전체 (방송 시작 + 카페 공지)"],
    ["cafe", "카페 공지만"],
    ["live", "방송 시작만"],
  ]) {
    const kv = makeKV();
    const env = envWith(kv);
    const result = await run(
      {
        interaction: interactionOf({
          name: "공지",
          sub: "설정",
          options: [
            { name: "채널", type: 7, value: "111" },
            { name: "종류", type: 3, value },
          ],
          resolved: { channels: { 111: { type: 0 } } },
        }),
      },
      env
    );
    assert.equal(result.response.type, 5);
    const payload = await result.work();
    assert.match(payload.embeds[0].title, /공지 알림을 걸었어요/);
    assert.ok(payload.embeds[0].description.includes(`알림 종류: **${label}**`));
    const saved = await kv.get("sub:900:111", "json");
    assert.equal(saved.types, value);
  }
});

test("/공지 설정 은 종류를 비우면 전체로 저장하고, 다시 설정해도 기존 종류를 지킨다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const setup = (options) =>
    run(
      {
        interaction: interactionOf({
          name: "공지",
          sub: "설정",
          options: [{ name: "채널", type: 7, value: "111" }, ...options],
          resolved: { channels: { 111: { type: 0 } } },
        }),
      },
      env
    );

  const first = await setup([]);
  const firstPayload = await first.work();
  assert.ok(firstPayload.embeds[0].description.includes("알림 종류: **전체 (방송 시작 + 카페 공지)**"));
  assert.equal((await kv.get("sub:900:111", "json")).types, "all");

  await (await setup([{ name: "종류", type: 3, value: "cafe" }])).work();
  assert.equal((await kv.get("sub:900:111", "json")).types, "cafe");

  const again = await setup([]);
  const againPayload = await again.work();
  assert.ok(againPayload.embeds[0].description.includes("알림 종류: **카페 공지만**"));
  assert.equal((await kv.get("sub:900:111", "json")).types, "cafe");
});

test("/공지 설정 은 모르는 종류를 거절한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    {
      interaction: interactionOf({
        name: "공지",
        sub: "설정",
        options: [
          { name: "채널", type: 7, value: "111" },
          { name: "종류", type: 3, value: "weird" },
        ],
        resolved: { channels: { 111: { type: 0 } } },
      }),
    },
    env
  );
  assert.equal(result.response.type, 4);
  assert.match(result.response.data.content, /모르는 알림 종류/);
  assert.equal(env.__fetch.calls.length, 0);
});

test("/공지 설정 은 웹훅 권한이 없으면 안내한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    {
      interaction: interactionOf({
        name: "공지",
        sub: "설정",
        options: [{ name: "채널", type: 7, value: "222" }],
        resolved: { channels: { 222: { type: 0 } } },
      }),
    },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /권한이 모자라요/);
  assert.equal(await kv.get("sub:900:222"), null);
});

test("/공지 설정 은 텍스트·공지 채널이 아니면 거절한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    {
      interaction: interactionOf({
        name: "공지",
        sub: "설정",
        options: [{ name: "채널", type: 7, value: "333" }],
        resolved: { channels: { 333: { type: 15 } } },
      }),
    },
    env
  );
  assert.equal(result.response.type, 4);
  assert.match(result.response.data.content, /포럼/);
  assert.equal(env.__fetch.calls.length, 0);
});

test("/공지 보기 는 최신 공지를 임베드로 보여 준다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: interactionOf({ name: "공지", sub: "보기", options: [{ name: "중요만", type: 5, value: true }] }) },
    env
  );
  assert.equal(result.response.type, 5);
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /카페 공지/);
  assert.match(payload.embeds[0].description, /오늘 9시 방송/);
  assert.match(env.__fetch.calls[0].url, /type=important/);
});

test("/공지 해제 는 웹훅을 지우고 구독을 뺀다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({
      guildId: "900",
      channelId: "111",
      webhookId: "wh1",
      webhookToken: "wh-token",
      memberId: null,
      importantOnly: false,
    }),
  });
  const env = envWith(kv);
  const result = await run(
    { interaction: interactionOf({ name: "공지", sub: "해제", options: [{ name: "채널", type: 7, value: "111" }] }) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /공지 알림을 껐어요/);
  assert.equal(await kv.get("sub:900:111"), null);
  assert.ok(env.__fetch.calls.some((call) => call.init.method === "DELETE"));
});

test("/공지 해제 는 걸린 알림이 없으면 알려 준다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: interactionOf({ name: "공지", sub: "해제", options: [{ name: "채널", type: 7, value: "999" }] }) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /걸려 있는 알림이 없어요/);
});

test("/공지 목록 은 이 서버의 구독만 보여 준다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "a", webhookToken: "b", memberId: "tabi", importantOnly: true }),
    "sub:900:222": JSON.stringify({ guildId: "900", channelId: "222", webhookId: "c", webhookToken: "d", memberId: null, importantOnly: false }),
    "sub:777:333": JSON.stringify({ guildId: "777", channelId: "333", webhookId: "e", webhookToken: "f", memberId: null, importantOnly: false }),
  });
  const env = envWith(kv);
  const result = await run({ interaction: interactionOf({ name: "공지", sub: "목록" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /2개/);
  assert.match(payload.embeds[0].description, /<#111>/);
  assert.match(payload.embeds[0].description, /전체 멤버/);
  assert.doesNotMatch(payload.embeds[0].description, /<#333>/);
});

test("/공지 목록 은 알림 종류도 함께 보여 준다", async () => {
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [
        { guildId: "900", channelId: "111", webhookId: "a", webhookToken: "b", memberId: null, importantOnly: false, types: "cafe" },
        { guildId: "900", channelId: "222", webhookId: "c", webhookToken: "d", memberId: "tabi", importantOnly: false, types: "live" },
        { guildId: "900", channelId: "333", webhookId: "e", webhookToken: "f", memberId: null, importantOnly: false },
      ],
    }),
  });
  const env = envWith(kv);
  const result = await run({ interaction: interactionOf({ name: "공지", sub: "목록" }) }, env);
  const payload = await result.work();
  const description = payload.embeds[0].description;
  assert.match(description, /<#111> — 전체 멤버 · 카페 공지만/);
  assert.match(description, /<#222> — 아라하시 타비 · 방송 시작만/);
  const legacyLine = description.split("\n").find((line) => line.includes("<#333>"));
  assert.equal(legacyLine, "• <#333> — 전체 멤버");
});

test("/상태 는 생방·휴방·대기를 한 장에 담는다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run({ interaction: interactionOf({ name: "상태" }) }, env);
  const payload = await result.work();
  const embed = payload.embeds[0];
  assert.match(embed.title, /방송 상태/);
  assert.match(embed.description, /생방송 중 · 1명/);
  assert.match(embed.description, /저녁 토크/);
  assert.match(embed.description, /휴방 · 1명/);
  assert.match(embed.description, /아직 소식 없음 · 1명/);
  assert.match(embed.footer.text, /생방 1/);
  assert.match(embed.footer.text, /휴방 1/);
});

test("/상태 멤버 는 그 멤버 카드만 보여 준다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: interactionOf({ name: "상태", options: [{ name: "멤버", type: 3, value: "tabi" }] }) },
    env
  );
  const payload = await result.work();
  const embed = payload.embeds[0];
  assert.equal(embed.author.name, "아라하시 타비");
  assert.match(embed.description, /생방송 중/);
  assert.equal(embed.color, 0xa9e5ff);
});

test("API 가 죽어 있으면 안내 임베드를 준다", async () => {
  const kv = makeKV();
  const env = envWith(kv, { "/api/status": () => jsonResponse({ ok: false }, 502) });
  const result = await run({ interaction: interactionOf({ name: "상태" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /응답하지 않았어요/);
});

// ---------- /봇 공지받기 · /봇 공지끄기 ----------

function botInteraction({ sub = "공지받기", channelId = "444", permissions = "32", resolved = { channels: { 444: { type: 0 } } } } = {}) {
  const base = interactionOf({
    name: "봇",
    sub,
    options: sub === "공지받기" ? [{ name: "채널", type: 7, value: channelId }] : [],
    resolved,
  });
  return { ...base, member: permissions === null ? undefined : { permissions } };
}

test("/봇 공지받기 는 관리자만 쓸 수 있고, 아니면 안내만 한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  for (const permissions of ["0", null]) {
    const result = await run({ interaction: botInteraction({ permissions }) }, env);
    assert.equal(result.response.type, 4);
    assert.match(result.response.data.content, /서버 관리/);
    assert.equal(result.response.data.flags, 64);
  }
  assert.equal(env.__fetch.calls.length, 0);
  assert.equal(await kv.get("broadcast_channel:900"), null);
});

test("/봇 공지받기 는 채널에 '스텔노트 알림' 웹훅을 만들고 KV 에 저장한다", async () => {
  const kv = makeKV();
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([]);
      return jsonResponse({ id: "wh-new", token: "tok-new", channel_id: "444", name: "스텔노트 알림" });
    },
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ permissions: "8" }) }, env);
  assert.equal(result.response.type, 5);
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /봇 공지를 받을 채널을 정했어요/);
  assert.match(payload.embeds[0].description, /<#444>/);
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.channelId, "444");
  assert.equal(saved.webhookId, "wh-new");
  assert.equal(saved.webhookToken, "tok-new");
  const post = fetch.calls.find((call) => call.init.method === "POST");
  assert.ok(post, "웹훅을 새로 만든다");
  assert.equal(JSON.parse(post.init.body).name, "스텔노트 알림");
});

test("/봇 공지받기 는 채널에 이미 있는 스텔노트 알림 웹훅을 재사용한다", async () => {
  const kv = makeKV();
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": () =>
      jsonResponse([
        { id: "wh-other", token: "x", name: "다른 봇" },
        { id: "wh1", token: "wh-token", name: "스텔노트 알림", channel_id: "444" },
      ]),
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction() }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /이미 있는/);
  assert.equal(fetch.calls.some((call) => call.init.method === "POST"), false, "웹훅을 새로 만들지 않는다");
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.webhookId, "wh1");
  assert.equal(saved.webhookToken, "wh-token");
});

test("/봇 공지받기 는 다른 채널로 옮기면 예전 공지 전용 웹훅을 정리한다", async () => {
  const kv = makeKV({
    "broadcast_channel:900": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "old", webhookToken: "old-t", updatedAt: "2026-12-15T00:00:00.000Z" }),
  });
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([{ id: "wh1", token: "tok1", name: "스텔노트 알림" }]);
      return jsonResponse({ id: "wh-new", token: "tok-new" });
    },
    "discord.com/api/v10/webhooks/old/old-t": () => jsonResponse({}, 204),
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction() }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /이전 공지 채널/);
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.channelId, "444");
  assert.ok(fetch.calls.some((call) => call.init.method === "DELETE" && call.url.includes("/webhooks/old/old-t")));
});

test("/봇 공지끄기 는 공지 전용 채널을 지우고 웹훅도 정리한다", async () => {
  const kv = makeKV({
    "broadcast_channel:900": JSON.stringify({ guildId: "900", channelId: "444", webhookId: "wh-off", webhookToken: "off-t", updatedAt: "2026-12-16T00:00:00.000Z" }),
  });
  const fetch = makeFetch({ "discord.com/api/v10/webhooks/wh-off/off-t": () => jsonResponse({}, 204) });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ sub: "공지끄기", permissions: "32" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /봇 공지 수신을 껐어요/);
  assert.equal(await kv.get("broadcast_channel:900"), null);
  assert.ok(fetch.calls.some((call) => call.init.method === "DELETE"));
});

test("/공지 해제 는 공지 전용 채널로도 쓰는 웹훅을 지우지 않는다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "wh-token", memberId: null, importantOnly: false }),
    "broadcast_channel:900": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "wh-token", updatedAt: "2026-12-16T00:00:00.000Z" }),
  });
  const env = envWith(kv);
  const result = await run(
    { interaction: interactionOf({ name: "공지", sub: "해제", options: [{ name: "채널", type: 7, value: "111" }] }) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /공지 알림을 껐어요/);
  assert.equal(await kv.get("sub:900:111"), null);
  assert.equal(env.__fetch.calls.some((call) => call.init.method === "DELETE"), false, "공지 전용 웹훅은 남긴다");
  assert.equal((await kv.get("broadcast_channel:900", "json")).webhookId, "wh1");
});

test("/공지 설정 을 다시 해도 공지 전용 채널로 쓰던 웹훅 기록을 새 웹훅으로 맞춘다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "wh-token", memberId: null, importantOnly: false }),
    "broadcast_channel:900": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "wh-token", updatedAt: "2026-12-16T00:00:00.000Z" }),
  });
  const env = envWith(kv, {
    ...baseRoutes,
    "/channels/111/webhooks": () => jsonResponse({ id: "wh2", token: "wh-token-2", channel_id: "111", name: "스텔노트 알림" }),
  });
  const result = await run(
    { interaction: interactionOf({ name: "공지", sub: "설정", options: [{ name: "채널", type: 7, value: "111" }], resolved: { channels: { 111: { type: 0 } } } }) },
    env
  );
  await result.work();
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.webhookId, "wh2", "새로 만든 웹훅 id");
  assert.equal(saved.webhookToken, "wh-token-2");
  assert.ok(env.__fetch.calls.some((call) => call.init.method === "DELETE"), "예전 웹훅을 지운다");
});

test("/봇 공지받기 는 텍스트·공지 채널이 아니면 거절한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: botInteraction({ channelId: "333", resolved: { channels: { 333: { type: 2 } } } }) },
    env
  );
  assert.equal(result.response.type, 4);
  assert.match(result.response.data.content, /음성/);
  assert.equal(env.__fetch.calls.length, 0);
});
