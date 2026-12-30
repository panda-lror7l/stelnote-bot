import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, normalizeMemberFilter, runCommand } from "../src/commands.js";
import { NOTICE_MEMBERS } from "../src/config.js";
import { jsonResponse, makeFetch, makeKV, notice, officialNotice, statusPayload, NOW } from "./helpers.js";

function interactionOf({ name, sub, options = [], guildId = "900", resolved = {}, channelId = "" }) {
  return {
    type: 2,
    token: "interaction-token",
    guild_id: guildId,
    ...(channelId ? { channel_id: channelId } : {}),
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

test("슬래시 커맨드 정의는 /공지 서브커맨드 5개·/상태·/대시보드·/봇·/제보·/제보확인·/도움말로 이루어진다", () => {
  const names = COMMANDS.map((command) => command.name).sort();
  assert.deepEqual(names, ["공지", "도움말", "상태", "대시보드", "봇", "제보", "제보확인"].sort());
  const noticeCommand = COMMANDS.find((command) => command.name === "공지");
  const subs = noticeCommand.options.filter((option) => option.type === 1).map((option) => option.name);
  assert.deepEqual(subs, ["설정", "보기", "해제", "목록", "테스트"]);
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
    { name: "공식 공지 (스텔라이브)", value: "official" },
    { name: "카페 공지 + 공식 공지 (스텔라이브)", value: "cafe_official" },
    { name: "전체 + 공식 공지 (스텔라이브)", value: "all_official" },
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

// ---------- /봇 공지받기 ----------

function botInteraction({
  sub = "공지받기",
  receive = "on",
  channelId = "444",
  mention,
  roleId,
  permissions = "32",
  channelType = 0,
  currentChannelId,
  resolved,
} = {}) {
  const options = [];
  if (receive !== undefined) options.push({ name: "수신", type: 3, value: receive });
  if (channelId) options.push({ name: "채널", type: 7, value: channelId });
  if (mention !== undefined) options.push({ name: "멘션", type: 3, value: mention });
  if (roleId) options.push({ name: "역할", type: 8, value: roleId });
  const base = interactionOf({
    name: "봇",
    sub,
    options,
    resolved: resolved === undefined ? { channels: channelId ? { [channelId]: { type: channelType } } : {} } : resolved,
  });
  if (currentChannelId) base.channel_id = currentChannelId;
  return { ...base, member: permissions === null ? undefined : { permissions } };
}

test("슬래시 커맨드 정의 — /봇 공지받기 에 수신·채널·멘션·역할 옵션이 있다", () => {
  const bot = COMMANDS.find((command) => command.name === "봇");
  assert.equal(bot.options.length, 1, "공지끄기가 공지받기 하나로 합쳐졌다");
  const receive = bot.options[0];
  assert.equal(receive.name, "공지받기");
  const byName = Object.fromEntries(receive.options.map((option) => [option.name, option]));
  assert.deepEqual(Object.keys(byName), ["수신", "채널", "멘션", "역할"]);
  assert.equal(byName["수신"].type, 3);
  assert.equal(byName["수신"].required, true);
  assert.deepEqual(byName["수신"].choices, [
    { name: "받기", value: "on" },
    { name: "받지 않기", value: "off" },
  ]);
  assert.equal(byName["채널"].type, 7);
  assert.equal(byName["채널"].required, false);
  assert.deepEqual(byName["채널"].channel_types, [0, 5]);
  assert.equal(byName["멘션"].type, 3);
  assert.equal(byName["멘션"].required, false);
  assert.deepEqual(byName["멘션"].choices, [
    { name: "멘션 없음", value: "none" },
    { name: "@everyone", value: "everyone" },
    { name: "@here", value: "here" },
    { name: "서버장", value: "owner" },
    { name: "원하는 역할", value: "role" },
  ]);
  assert.equal(byName["역할"].type, 8);
  assert.equal(byName["역할"].required, false);
});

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

test("/봇 공지받기 수신:받지 않기 는 수신을 끄고 공지 전용 웹훅도 정리한다", async () => {
  const kv = makeKV({
    "broadcast_channel:900": JSON.stringify({
      guildId: "900",
      channelId: "444",
      webhookId: "wh-off",
      webhookToken: "off-t",
      mentionType: "everyone",
      updatedAt: "2026-12-16T00:00:00.000Z",
    }),
  });
  const fetch = makeFetch({ "discord.com/api/v10/webhooks/wh-off/off-t": () => jsonResponse({}, 204) });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ receive: "off", channelId: "" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /봇 공지 수신을 껐어요/);
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.enabled, false);
  assert.equal(saved.channelId, undefined, "'받지 않기'에는 채널·웹훅을 남기지 않는다");
  assert.equal(saved.mentionType, undefined);
  assert.ok(fetch.calls.some((call) => call.init.method === "DELETE" && call.url.includes("/webhooks/wh-off/off-t")));
});

test("/봇 공지받기 수신:받지 않기 는 한 번도 설정 안 한 서버에서도 저장된다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run({ interaction: botInteraction({ receive: "off", channelId: "" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /이제 봇 업데이트·운영 공지를 받지 않아요/);
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.enabled, false);
  assert.equal(
    env.__fetch.calls.some((call) => /\/webhooks\//.test(call.url) || ["POST", "DELETE", "PATCH"].includes(call.init.method)),
    false,
    "웹훅을 건드리지 않는다(서버 이름 조회만 가능)"
  );
});

test("/봇 공지받기 수신:받지 않기 는 구독 웹훅과 같이 쓰는 웹훅을 지우지 않는다", async () => {
  const kv = makeKV({
    "sub:900:444": JSON.stringify({ guildId: "900", channelId: "444", webhookId: "wh1", webhookToken: "wh-token", memberId: null, importantOnly: false, types: "all" }),
    "broadcast_channel:900": JSON.stringify({ guildId: "900", channelId: "444", webhookId: "wh1", webhookToken: "wh-token", updatedAt: "2026-12-16T00:00:00.000Z" }),
  });
  const env = envWith(kv);
  const result = await run({ interaction: botInteraction({ receive: "off", channelId: "" }) }, env);
  await result.work();
  assert.equal((await kv.get("broadcast_channel:900", "json")).enabled, false);
  assert.equal(env.__fetch.calls.some((call) => call.init.method === "DELETE"), false, "구독 웹훅은 남긴다");
});

test("/봇 공지받기 수신:받기 로 다시 켜면 웹훅을 새로 잡고 수신 상태를 되돌린다", async () => {
  const kv = makeKV({
    "broadcast_channel:900": JSON.stringify({ guildId: "900", enabled: false, updatedAt: "2026-12-16T00:00:00.000Z" }),
  });
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([]);
      return jsonResponse({ id: "wh-back", token: "back-t", channel_id: "444", name: "스텔노트 알림" });
    },
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ receive: "on" }) }, env);
  await result.work();
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.enabled, true);
  assert.equal(saved.channelId, "444");
  assert.equal(saved.webhookId, "wh-back");
  assert.equal(saved.mentionType, "none");
});

test("/봇 공지받기 채널을 비우면 명령을 실행한 채널로 받는다", async () => {
  const kv = makeKV();
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([]);
      return jsonResponse({ id: "wh-here", token: "here-t", channel_id: "444", name: "스텔노트 알림" });
    },
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run(
    { interaction: botInteraction({ channelId: "", currentChannelId: "444", resolved: {} }) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /<#444>/);
  assert.equal((await kv.get("broadcast_channel:900", "json")).channelId, "444");
});

test("/봇 공지받기 멘션:원하는 역할 은 역할 id 를 함께 저장한다", async () => {
  const kv = makeKV();
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([]);
      return jsonResponse({ id: "wh-role", token: "role-t", channel_id: "444", name: "스텔노트 알림" });
    },
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ mention: "role", roleId: "777" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /<@&777>/);
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.mentionType, "role");
  assert.equal(saved.mentionRoleId, "777");
});

test("/봇 공지받기 는 역할만 골라도 역할 멘션으로 처리한다", async () => {
  const kv = makeKV();
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([]);
      return jsonResponse({ id: "wh-role2", token: "role-t2", channel_id: "444", name: "스텔노트 알림" });
    },
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ mention: undefined, roleId: "888" }) }, env);
  await result.work();
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.mentionType, "role");
  assert.equal(saved.mentionRoleId, "888");
});

test("/봇 공지받기 멘션:원하는 역할 인데 역할이 없으면 안내만 하고 웹훅을 만들지 않는다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run({ interaction: botInteraction({ mention: "role" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /역할/);
  assert.equal(env.__fetch.calls.length, 0);
  assert.equal(await kv.get("broadcast_channel:900"), null);
});

test("/봇 공지받기 멘션:서버장 은 서버 정보에서 서버장 id 를 읽어 저장한다", async () => {
  const kv = makeKV();
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([]);
      return jsonResponse({ id: "wh-owner", token: "owner-t", channel_id: "444", name: "스텔노트 알림" });
    },
    "discord.com/api/v10/guilds/900": () => jsonResponse({ id: "900", owner_id: "555" }),
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ mention: "owner" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /<@555>/);
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.mentionType, "owner");
  assert.equal(saved.mentionOwnerId, "555");
});

test("/봇 공지받기 는 멘션을 비우면 기존 멘션 설정을 그대로 둔다", async () => {
  const kv = makeKV({
    "broadcast_channel:900": JSON.stringify({
      guildId: "900",
      channelId: "444",
      webhookId: "wh-old",
      webhookToken: "old-t",
      mentionType: "here",
      updatedAt: "2026-12-15T00:00:00.000Z",
    }),
  });
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": () => jsonResponse([{ id: "wh-old", token: "old-t", name: "스텔노트 알림" }]),
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ mention: undefined }) }, env);
  await result.work();
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.mentionType, "here");
});

test("/봇 공지받기 는 예전 정의(수신 없이 채널만)로 들어와도 받기로 처리한다", async () => {
  const kv = makeKV();
  const fetch = makeFetch({
    "discord.com/api/v10/channels/444/webhooks": (url, init) => {
      if (init.method === "GET") return jsonResponse([]);
      return jsonResponse({ id: "wh-legacy", token: "legacy-t", channel_id: "444", name: "스텔노트 알림" });
    },
  });
  const env = { ...envWith(kv), __fetch: fetch };
  const result = await run({ interaction: botInteraction({ receive: undefined }) }, env);
  await result.work();
  const saved = await kv.get("broadcast_channel:900", "json");
  assert.equal(saved.enabled, true);
  assert.equal(saved.channelId, "444");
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

// ---------- /공지 설정 멘션 ----------

function setupInteraction(options, resolved = { channels: { 111: { type: 0 } } }) {
  return interactionOf({ name: "공지", sub: "설정", options, resolved });
}

test("/공지 설정 정의에 멘션·역할·무음 옵션이 종류 뒤에 붙는다", () => {
  const notice = COMMANDS.find((command) => command.name === "공지");
  const setup = notice.options.find((option) => option.type === 1 && option.name === "설정");
  assert.deepEqual(setup.options.map((option) => option.name), ["채널", "멤버", "중요만", "종류", "멘션", "역할", "무음"]);
  const mention = setup.options.find((option) => option.name === "멘션");
  assert.equal(mention.type, 3);
  assert.equal(mention.required, false);
  assert.deepEqual(mention.choices.map((choice) => choice.value), ["none", "everyone", "here", "owner", "role"]);
  assert.equal(mention.choices[0].name, "멘션 없음");
  const role = setup.options.find((option) => option.name === "역할");
  assert.equal(role.type, 8);
  assert.equal(role.required, false);
  const silent = setup.options.find((option) => option.name === "무음");
  assert.equal(silent.type, 3);
  assert.equal(silent.required, false);
  assert.deepEqual(silent.choices, [
    { name: "끄기 (기본, 알림 울림)", value: "off" },
    { name: "카페 공지만 무음", value: "cafe" },
    { name: "전체 무음 (카페+생방)", value: "all" },
  ]);
});

test("/공지 설정 은 멘션을 비우면 처음엔 멘션 없음(ping 하지 않음)으로 저장한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }]) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /멘션: 없음/);
  const saved = await kv.get("sub:900:111", "json");
  assert.equal(saved.mentionType, "none");
  assert.equal(saved.mentionRoleId, "");
});

test("/공지 설정 멘션:everyone 은 구독에 저장하고 답장에 표시한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "멘션", type: 3, value: "everyone" }]) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /@everyone/);
  assert.equal((await kv.get("sub:900:111", "json")).mentionType, "everyone");
});

test("/공지 설정 멘션:원하는 역할 은 역할 id 를 함께 저장한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    {
      interaction: setupInteraction([
        { name: "채널", type: 7, value: "111" },
        { name: "멘션", type: 3, value: "role" },
        { name: "역할", type: 8, value: "777" },
      ]),
    },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /<@&777>/);
  const saved = await kv.get("sub:900:111", "json");
  assert.equal(saved.mentionType, "role");
  assert.equal(saved.mentionRoleId, "777");
});

test("/공지 설정 은 역할만 골라도 역할 멘션으로 처리한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "역할", type: 8, value: "888" }]) },
    env
  );
  await result.work();
  const saved = await kv.get("sub:900:111", "json");
  assert.equal(saved.mentionType, "role");
  assert.equal(saved.mentionRoleId, "888");
});

test("/공지 설정 멘션:원하는 역할 인데 역할이 없으면 안내하고 저장하지 않는다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "멘션", type: 3, value: "role" }]) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /역할/);
  assert.equal(await kv.get("sub:900:111"), null);
  assert.equal(env.__fetch.calls.length, 0);
});

test("/공지 설정 멘션:서버장 은 길드에서 서버장 id 를 읽어 저장한다", async () => {
  const kv = makeKV();
  const env = envWith(kv, { ...baseRoutes, "/guilds/900": () => jsonResponse({ id: "900", owner_id: "555" }) });
  const result = await run(
    { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "멘션", type: 3, value: "owner" }]) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /<@555>/);
  const saved = await kv.get("sub:900:111", "json");
  assert.equal(saved.mentionType, "owner");
  assert.equal(saved.mentionOwnerId, "555");
});

test("/공지 설정 은 멘션을 비우면 기존 멘션 설정을 지킨다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({
      guildId: "900",
      channelId: "111",
      webhookId: "wh1",
      webhookToken: "wh-token",
      memberId: null,
      importantOnly: false,
      types: "all",
      mentionType: "here",
      mentionRoleId: "",
      mentionOwnerId: "",
    }),
  });
  const env = envWith(kv);
  const result = await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }]) }, env);
  await result.work();
  const saved = await kv.get("sub:900:111", "json");
  assert.equal(saved.mentionType, "here");
  assert.equal(saved.webhookId, "wh1");
});

test("/공지 목록 은 걸린 멘션 대상을 함께 보여 준다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "t1", memberId: null, importantOnly: false, types: "all", mentionType: "everyone" }),
    "sub:900:222": JSON.stringify({ guildId: "900", channelId: "222", webhookId: "wh2", webhookToken: "t2", memberId: null, importantOnly: false, types: "all", mentionType: "role", mentionRoleId: "777" }),
    "sub:900:333": JSON.stringify({ guildId: "900", channelId: "333", webhookId: "wh3", webhookToken: "t3", memberId: null, importantOnly: false, types: "all" }),
  });
  const env = envWith(kv);
  const result = await run({ interaction: interactionOf({ name: "공지", sub: "목록" }) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /ping \*\*@everyone\*\*/);
  assert.match(payload.embeds[0].description, /<@&777> 역할/);
  const line333 = payload.embeds[0].description.split("\n").find((line) => line.includes("<#333>"));
  assert.ok(line333, "333 채널 줄이 있다");
  assert.equal(line333.includes("ping"), false, "멘션 없는 채널에는 ping 표시를 붙이지 않는다");
});

// ---------- /공지 설정 무음 ----------

test("/공지 설정 무음:카페·전체·끄기 를 저장하고 답장에 표시한다", async () => {
  for (const [value, label, badge] of [
    ["off", "끄기 (알림 울림)", "끄기 (알림 울림)"],
    ["cafe", "🔇 카페 공지만 무음", "🔇 카페 공지만 무음"],
    ["all", "🔇 전체 무음 (카페+생방)", "🔇 전체 무음 (카페+생방)"],
  ]) {
    const kv = makeKV();
    const env = envWith(kv);
    const result = await run(
      { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "무음", type: 3, value }]) },
      env
    );
    assert.equal(result.response.type, 5);
    const payload = await result.work();
    assert.match(payload.embeds[0].title, /공지 알림을 걸었어요/);
    assert.ok(payload.embeds[0].description.includes(`• 무음: ${label}`), `${value} 답장에 무음 표시`);
    const saved = await kv.get("sub:900:111", "json");
    assert.equal(saved.silent, value);
    assert.ok(payload.embeds[0].description.includes(badge));
  }
});

test("/공지 설정 은 무음을 비우면 기존 무음 설정을 지킨다 (처음이면 끄기)", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const first = await (await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }]) }, env)).work();
  assert.ok(first.embeds[0].description.includes("• 무음: 끄기 (알림 울림)"));
  assert.equal((await kv.get("sub:900:111", "json")).silent, "off");

  await (await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "무음", type: 3, value: "cafe" }]) }, env)).work();
  assert.equal((await kv.get("sub:900:111", "json")).silent, "cafe");

  const again = await (await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }]) }, env)).work();
  assert.ok(again.embeds[0].description.includes("• 무음: 🔇 카페 공지만 무음"));
  assert.equal((await kv.get("sub:900:111", "json")).silent, "cafe");

  await (await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "무음", type: 3, value: "off" }]) }, env)).work();
  assert.equal((await kv.get("sub:900:111", "json")).silent, "off");
});

test("/공지 설정 은 모르는 무음 설정을 거절한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "무음", type: 3, value: "loud" }]) },
    env
  );
  assert.equal(result.response.type, 4);
  assert.match(result.response.data.content, /모르는 무음 설정/);
  assert.equal(env.__fetch.calls.length, 0);
});

test("/공지 목록 은 무음이 켜진 채널에만 배지를 붙인다", async () => {
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [
        { guildId: "900", channelId: "111", webhookId: "a", webhookToken: "b", memberId: null, importantOnly: false, types: "all", silent: "cafe" },
        { guildId: "900", channelId: "222", webhookId: "c", webhookToken: "d", memberId: "tabi", importantOnly: false, types: "all", silent: "all" },
        { guildId: "900", channelId: "333", webhookId: "e", webhookToken: "f", memberId: null, importantOnly: false, types: "all", silent: "off" },
        { guildId: "900", channelId: "444", webhookId: "g", webhookToken: "h", memberId: null, importantOnly: false, types: "all" },
      ],
    }),
  });
  const env = envWith(kv);
  const result = await run({ interaction: interactionOf({ name: "공지", sub: "목록" }) }, env);
  const payload = await result.work();
  const lines = payload.embeds[0].description.split("\n");
  const lineOf = (channel) => lines.find((line) => line.includes(`<#${channel}>`));
  assert.match(lineOf("111"), /🔇 카페 무음/);
  assert.match(lineOf("222"), /🔇 전체 무음/);
  assert.equal(lineOf("333").includes("🔇"), false, "끄기 설정에는 배지를 붙이지 않는다");
  assert.equal(lineOf("444").includes("🔇"), false, "예전 구독에도 배지를 붙이지 않는다");
});

test("/공지 보기 는 이 채널에 무음이 켜져 있으면 footer 에 배지를 보여 준다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({ guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "t1", memberId: null, importantOnly: false, types: "all", silent: "all" }),
    "sub:900:222": JSON.stringify({ guildId: "900", channelId: "222", webhookId: "wh2", webhookToken: "t2", memberId: null, importantOnly: false, types: "all", silent: "cafe" }),
    "sub:900:333": JSON.stringify({ guildId: "900", channelId: "333", webhookId: "wh3", webhookToken: "t3", memberId: null, importantOnly: false, types: "all", silent: "off" }),
  });
  const env = envWith(kv);
  const view = async (channelId) => {
    const result = await run({ interaction: interactionOf({ name: "공지", sub: "보기", channelId }) }, env);
    return (await result.work()).embeds[0];
  };
  assert.match((await view("111")).footer.text, /🔇 전체 무음/);
  assert.match((await view("222")).footer.text, /🔇 카페 무음/);
  assert.equal((await view("333")).footer.text, "최근 2건 · 스텔노트 팬 도구");
  assert.equal((await view("999")).footer.text, "최근 2건 · 스텔노트 팬 도구");
});

test("/공지 테스트 는 무음이 켜진 채널로 보낼 때만 flags 4096 을 붙인다", async () => {
  const kv = makeKV({
    "subs:all": JSON.stringify({
      subscriptions: [
        { guildId: "900", channelId: "111", webhookId: "wh1", webhookToken: "t1", silent: "cafe" },
        { guildId: "900", channelId: "222", webhookId: "wh2", webhookToken: "t2", silent: "all" },
        { guildId: "900", channelId: "333", webhookId: "wh3", webhookToken: "t3", silent: "off" },
      ],
    }),
  });
  const env = envWith(kv, {
    "/webhooks/wh1/t1": () => jsonResponse({}, 204),
    "/webhooks/wh2/t2": () => jsonResponse({}, 204),
    "/webhooks/wh3/t3": () => jsonResponse({}, 204),
  });
  const result = await run({ interaction: interactionOf({ name: "공지", sub: "테스트" }) }, env);
  const payload = await result.work();
  assert.match(payload.content, /3개 채널에 테스트 알림을 보냈어요/);
  assert.match(payload.content, /🔇 무음 설정이 켜진 2개 채널에는 소리·푸시 없이 조용히 보냈어요/);
  const bodyOf = (webhook) => JSON.parse(env.__fetch.calls.find((call) => call.url.includes(`/webhooks/${webhook}/`)).init.body);
  assert.equal(bodyOf("wh1").flags, 4096);
  assert.equal(bodyOf("wh2").flags, 4096);
  assert.equal(bodyOf("wh3").flags, undefined);
});

// ---------- 멤버 선택지 '전체' ----------

test("슬래시 커맨드 정의 — 멤버 선택지 맨 앞에 전체가 있어 비워 두지 않아도 고를 수 있다", () => {
  const status = COMMANDS.find((command) => command.name === "상태");
  const statusMember = status.options.find((option) => option.name === "멤버");
  assert.deepEqual(statusMember.choices[0], { name: "전체 (모두 보기)", value: "all" });
  assert.equal(statusMember.choices.length, 16);

  const notice = COMMANDS.find((command) => command.name === "공지");
  for (const subName of ["설정", "보기"]) {
    const sub = notice.options.find((option) => option.type === 1 && option.name === subName);
    const member = sub.options.find((option) => option.name === "멤버");
    assert.equal(member.type, 3);
    assert.equal(member.required, false);
    assert.deepEqual(member.choices[0], { name: "전체 (모든 멤버)", value: "all" });
    assert.equal(member.choices.length, NOTICE_MEMBERS.length + 1);
    assert.deepEqual(member.choices.slice(1).map((choice) => choice.value), NOTICE_MEMBERS.map((item) => item.id));
  }
});

test("normalizeMemberFilter 는 전체·빈 값을 빈 문자열로, 멤버 id 는 소문자로 다듬는다", () => {
  assert.equal(normalizeMemberFilter("all"), "");
  assert.equal(normalizeMemberFilter("전체"), "");
  assert.equal(normalizeMemberFilter("  ALL "), "");
  assert.equal(normalizeMemberFilter(""), "");
  assert.equal(normalizeMemberFilter(undefined), "");
  assert.equal(normalizeMemberFilter("Tabi"), "tabi");
});

test("/공지 설정 은 멤버를 처음에 비우면 전체(14명)로 저장한다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }]) }, env);
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /전체 14명/);
  assert.equal((await kv.get("sub:900:111", "json")).memberId, null);
});

test("/공지 설정 은 멤버를 비우면 기존 멤버 설정을 지키고, 멤버:전체 로 바꾸면 전체가 된다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  await (
    await run(
      { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "멤버", type: 3, value: "tabi" }]) },
      env
    )
  ).work();
  assert.equal((await kv.get("sub:900:111", "json")).memberId, "tabi");

  // 무음만 바꾸려고 멤버를 비운 채로 다시 설정해도 타비 설정은 그대로다.
  const kept = await (
    await run(
      { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "무음", type: 3, value: "cafe" }]) },
      env
    )
  ).work();
  assert.match(kept.embeds[0].description, /아라하시 타비/);
  assert.equal((await kv.get("sub:900:111", "json")).memberId, "tabi");
  assert.equal((await kv.get("sub:900:111", "json")).silent, "cafe");

  // 멤버:전체 를 고르면 전체로 돌아간다.
  const all = await (
    await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "멤버", type: 3, value: "all" }]) }, env)
  ).work();
  assert.match(all.embeds[0].description, /전체 14명/);
  assert.equal((await kv.get("sub:900:111", "json")).memberId, null);
});

test("/공지 설정 은 멤버가 빈 문자열이어도 기존 설정을 지키고, 모르는 멤버는 거절한다", async () => {
  const kv = makeKV({
    "sub:900:111": JSON.stringify({
      guildId: "900",
      channelId: "111",
      webhookId: "wh1",
      webhookToken: "wh-token",
      memberId: "lize",
      importantOnly: false,
      types: "all",
    }),
  });
  const env = envWith(kv);
  const empty = await run(
    { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "멤버", type: 3, value: "" }]) },
    env
  );
  await empty.work();
  assert.equal((await kv.get("sub:900:111", "json")).memberId, "lize");

  const bad = await run(
    { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "멤버", type: 3, value: "nobody" }]) },
    env
  );
  assert.equal(bad.response.type, 4);
  assert.match(bad.response.data.content, /모르는 멤버/);
});

test("/상태 멤버:전체 는 전체 상태 카드를 보여 준다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: interactionOf({ name: "상태", options: [{ name: "멤버", type: 3, value: "all" }] }) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /방송 상태/);
  assert.match(payload.embeds[0].description, /생방송 중/);
});

test("/공지 보기 멤버:전체 는 멤버 필터 없이 최신 공지를 보여 준다", async () => {
  const kv = makeKV();
  const env = envWith(kv);
  const result = await run(
    { interaction: interactionOf({ name: "공지", sub: "보기", options: [{ name: "멤버", type: 3, value: "all" }] }) },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /카페 공지/);
  assert.equal(/member=/.test(env.__fetch.calls[0].url), false);
});

// ---------- 스텔라이브 공식 공지사항 게시판 옵션 ----------

function officialRoutes(rows = [officialNotice({ id: "1178342", title: "스텔라이브 에버리스 사키하네 후야 신의상 공개!" })]) {
  return {
    "/api/notices?scope=official": () => jsonResponse({ ok: true, scope: "official", failedMembers: [], updatedAt: "2026-12-13T13:00:00.000Z", notices: rows }),
    ...baseRoutes,
  };
}

test("/공지 설정 종류:공식 공지 는 official 과 officialEnabledAt 을 저장하고 지난 공식 글은 전역 시드 없이 거른다", async () => {
  const kv = makeKV();
  const env = envWith(kv, officialRoutes([officialNotice({ id: "9001" }), officialNotice({ id: "9002" })]));
  const result = await run(
    {
      interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "종류", type: 3, value: "official" }]),
    },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].title, /공지 알림을 걸었어요/);
  assert.match(payload.embeds[0].description, /알림 종류: \*\*공식 공지 \(스텔라이브\)\*\*/);
  assert.match(payload.embeds[0].description, /대상: \*\*스텔라이브 공식 공지\*\*/);
  assert.match(payload.embeds[0].description, /스텔라이브 공식 공지사항이 올라올 때마다/);
  const saved = await kv.get("sub:900:111", "json");
  assert.equal(saved.types, "official");
  // M2: 지난 공식 글은 전역 시드 대신 구독별 officialEnabledAt(켠 시각)으로 거른다.
  assert.equal(saved.officialEnabledAt, new Date(NOW).toISOString());
  assert.equal((await kv.get("subs:all", "json")).subscriptions[0].officialEnabledAt, saved.officialEnabledAt);
  assert.equal(await kv.get("state:official_ready"), null);
  // 설정 단계에서는 공식 게시판을 부르지 않고 멤버 공지 스냅샷만 만든다.
  assert.equal(env.__fetch.calls.some((call) => call.url.includes("scope=official")), false);
  const snapshot = await kv.get("snap:notices", "json");
  assert.ok(snapshot.ids.includes("1002"));
  assert.equal(snapshot.ids.includes("9001"), false);
});

test("/공지 설정 종류:카페 공지 + 공식 공지·전체 + 공식 공지 를 저장하고 답장에 보여 준다", async () => {
  for (const [value, label] of [
    ["cafe_official", "카페 공지 + 공식 공지"],
    ["all_official", "전체 + 공식 공지"],
  ]) {
    const kv = makeKV();
    const env = envWith(kv, officialRoutes());
    const result = await run(
      {
        interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "종류", type: 3, value }]),
      },
      env
    );
    const payload = await result.work();
    assert.ok(payload.embeds[0].description.includes(`알림 종류: **${label}**`), value);
    assert.match(payload.embeds[0].description, /스텔라이브 공식 공지/);
    const saved = await kv.get("sub:900:111", "json");
    assert.equal(saved.types, value);
    assert.equal(saved.officialEnabledAt, new Date(NOW).toISOString(), "공식 공지가 포함된 종류는 구독별 기준 시각을 저장한다");
    assert.equal(await kv.get("state:official_ready"), null);
  }
});

test("/공지 설정 은 공식 공지 종류를 다시 설정해도 유지하고, 공식 공지가 아닌 종류는 scope=official 을 부르지 않는다", async () => {
  const kv = makeKV();
  const env = envWith(kv, officialRoutes());
  await (
    await run(
      { interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "종류", type: 3, value: "all_official" }]) },
      env
    )
  ).work();
  assert.equal((await kv.get("sub:900:111", "json")).types, "all_official");
  const kept = await (
    await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "무음", type: 3, value: "cafe" }]) }, env)
  ).work();
  assert.ok(kept.embeds[0].description.includes("알림 종류: **전체 + 공식 공지**"));
  assert.equal((await kv.get("sub:900:111", "json")).types, "all_official");

  const plainKv = makeKV();
  const plainEnv = envWith(plainKv, officialRoutes());
  await (
    await run({ interaction: setupInteraction([{ name: "채널", type: 7, value: "111" }, { name: "종류", type: 3, value: "cafe" }]) }, plainEnv)
  ).work();
  assert.equal(plainEnv.__fetch.calls.some((call) => call.url.includes("scope=official")), false);
  assert.equal(await plainKv.get("state:official_ready"), null);
});

test("/공지 보기 공식:true 는 scope=official 로 스텔라이브 공식 공지사항을 보여 준다", async () => {
  const kv = makeKV();
  const env = envWith(kv, officialRoutes([officialNotice({ id: "1178342", title: "신의상 공개", preview: "12월 30일 공개" })]));
  const result = await run(
    { interaction: interactionOf({ name: "공지", sub: "보기", options: [{ name: "공식", type: 5, value: true }] }) },
    env
  );
  const payload = await result.work();
  assert.equal(payload.embeds[0].title, "📋 카페 공지 · 스텔라이브 공식 공지");
  assert.match(payload.embeds[0].description, /신의상 공개/);
  assert.match(env.__fetch.calls[0].url, /\/api\/notices\?scope=official/);
  assert.match(env.__fetch.calls[0].url, /limit=10/);
});

test("/공지 보기 공식:true 중요만:true 는 scope=official·type=important 로 부른다", async () => {
  const kv = makeKV();
  const env = envWith(kv, officialRoutes([officialNotice({ id: "1177174", title: "콘서트 다시보기", tags: ["공지"] })]));
  const result = await run(
    {
      interaction: interactionOf({
        name: "공지",
        sub: "보기",
        options: [{ name: "공식", type: 5, value: true }, { name: "중요만", type: 5, value: true }],
      }),
    },
    env
  );
  const payload = await result.work();
  assert.match(payload.embeds[0].description, /콘서트 다시보기/);
  assert.match(env.__fetch.calls[0].url, /scope=official/);
  assert.match(env.__fetch.calls[0].url, /type=important/);
});

test("슬래시 커맨드 정의 — /공지 보기 에 공식 옵션이 있다", () => {
  const noticeCommand = COMMANDS.find((command) => command.name === "공지");
  const view = noticeCommand.options.find((option) => option.type === 1 && option.name === "보기");
  const official = view.options.find((option) => option.name === "공식");
  assert.ok(official);
  assert.equal(official.type, 5);
  assert.equal(official.required, false);
});
