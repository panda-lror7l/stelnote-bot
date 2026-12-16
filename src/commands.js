// 슬래시 커맨드 정의와 처리.
//   /상태 [멤버]                        생방송·방종·휴방·일정 공지
//   /대시보드                          봇이 지금 잘 돌고 있는지 한 장으로
//   /공지 설정 채널 [멤버] [중요만] [종류]  이 채널로 새 카페 글·방송 시작 알림
//   /공지 보기 [멤버] [중요만]          최신 공지 바로 보기
//   /공지 해제 채널                    알림 끄기
//   /공지 목록                         이 서버에 걸린 알림
//   /제보 [내용] [유형]                 버그·건의·문의를 운영자에게

import { DISCLAIMER, MEMBERS, NOTICE_MEMBERS, WEBHOOK_NAME, findMember, memberName } from "./config.js";
import { createChannelWebhook, deferred, deleteWebhook, listChannelWebhooks, readCommand, reply } from "./discord.js";
import { getNotices, getStatus } from "./api.js";
import {
  ALERT_TYPES,
  deleteBroadcastChannel,
  deleteSubscription,
  getBroadcastChannel,
  getSubscription,
  listGuildSubscriptions,
  normalizeTypes,
  saveBroadcastChannel,
  saveSubscription,
} from "./store.js";
import {
  ALERT_TYPE_CHOICES,
  broadcastChannelRemovedEmbed,
  broadcastChannelSetEmbed,
  errorEmbed,
  listEmbed,
  memberStatusEmbed,
  noticesEmbed,
  removedEmbed,
  setupEmbed,
  statusEmbed,
} from "./embeds.js";
import { ensureSnapshot } from "./watch.js";
import { collectHealth, dashboardPayload } from "./dashboard.js";
import { REPORT_CHOICES, REPORT_BODY_MAX, REPORT_BODY_MIN, reportCommand } from "./report.js";
import { replyCommand } from "./reply.js";

const TEXT_CHANNEL_TYPES = [0, 5];
const CHANNEL_TYPE_NAME = { 0: "텍스트", 5: "공지", 2: "음성", 4: "카테고리", 13: "스테이지", 15: "포럼" };

const memberChoices = (list) => list.map((member) => ({ name: member.name, value: member.id }));

export const COMMANDS = [
  {
    name: "상태",
    description: "생방·방종·휴방·일정 공지를 한 번에 봐요",
    type: 1,
    dm_permission: false,
    options: [
      {
        type: 3,
        name: "멤버",
        description: "한 멤버만 자세히 보기",
        required: false,
        choices: memberChoices(MEMBERS),
      },
    ],
  },
  {
    name: "대시보드",
    description: "봇이 지금 잘 돌고 있는지 한눈에 봐요",
    type: 1,
    dm_permission: false,
  },
  {
    name: "공지",
    description: "스텔노트 카페 공지 알림 설정과 조회",
    type: 1,
    dm_permission: false,
    options: [
      {
        type: 1,
        name: "설정",
        description: "이 채널로 새 카페 글이 올라올 때마다 알림",
        options: [
          {
            type: 7,
            name: "채널",
            description: "알림을 받을 채널",
            required: true,
            channel_types: [0, 5],
          },
          {
            type: 3,
            name: "멤버",
            description: "이 멤버 글만 받기 (비우면 전체)",
            required: false,
            choices: memberChoices(NOTICE_MEMBERS),
          },
          {
            type: 5,
            name: "중요만",
            description: "휴방·시간변경처럼 제목에 표시가 붙은 글만",
            required: false,
          },
          {
            type: 3,
            name: "종류",
            description: "받을 알림 종류 (비우면 전체 / 기존 설정 유지)",
            required: false,
            choices: ALERT_TYPE_CHOICES,
          },
        ],
      },
      {
        type: 1,
        name: "보기",
        description: "지금 올라온 최신 카페 공지 보기",
        options: [
          {
            type: 3,
            name: "멤버",
            description: "이 멤버 글만 보기 (비우면 전체)",
            required: false,
            choices: memberChoices(NOTICE_MEMBERS),
          },
          {
            type: 5,
            name: "중요만",
            description: "휴방·시간변경처럼 제목에 표시가 붙은 글만",
            required: false,
          },
        ],
      },
      {
        type: 1,
        name: "해제",
        description: "이 채널의 공지 알림 끄기",
        options: [
          {
            type: 7,
            name: "채널",
            description: "알림을 끌 채널",
            required: true,
            channel_types: [0, 5],
          },
        ],
      },
      {
        type: 1,
        name: "목록",
        description: "이 서버에 걸린 공지 알림 확인",
      },
    ],
  },
  {
    name: "봇",
    description: "봇 업데이트·운영 공지를 받을 채널을 정해요",
    type: 1,
    dm_permission: false,
    default_member_permissions: "32",
    options: [
      {
        type: 1,
        name: "공지받기",
        description: "봇 업데이트·운영 공지를 받을 채널을 지정해요",
        options: [
          {
            type: 7,
            name: "채널",
            description: "공지를 받을 채널 (텍스트·공지 채널)",
            required: true,
            channel_types: [0, 5],
          },
        ],
      },
      {
        type: 1,
        name: "공지끄기",
        description: "이 서버의 봇 공지 수신을 멈춰요",
      },
    ],
  },
  {
    name: "제보",
    description: "버그·건의·문의를 운영자에게 보내요",
    type: 1,
    dm_permission: false,
    options: [
      {
        type: 3,
        name: "내용",
        description: "어떤 점이 불편했는지, 무엇을 바꾸면 좋을지 적어 주세요",
        required: true,
        min_length: REPORT_BODY_MIN,
        max_length: REPORT_BODY_MAX,
      },
      {
        type: 3,
        name: "유형",
        description: "제보 종류 (비우면 기타)",
        required: false,
        choices: REPORT_CHOICES,
      },
    ],
  },
];

export async function runCommand({ interaction, env, fetchImpl = fetch, now = Date.now() }) {
  const guildId = interaction.guild_id ? String(interaction.guild_id) : "";
  const { name, sub, options, resolved } = readCommand(interaction);

  if (name === "상태") return statusCommand({ env, fetchImpl, now, options });
  if (name === "대시보드") return dashboardCommand({ env, fetchImpl, now });
  if (name === "공지") return noticeCommand({ env, fetchImpl, now, guildId, sub, options, resolved });
  if (name === "봇") return botNoticeCommand({ env, interaction, fetchImpl, now, guildId, sub, options, resolved });
  if (name === "제보") return reportCommand({ env, interaction, fetchImpl, now });
  if (name === "답변") return replyCommand({ env, interaction, fetchImpl, now });

  return { response: reply({ content: "모르는 명령이에요.", ephemeral: true }) };
}

function dashboardCommand({ env, fetchImpl, now }) {
  return {
    response: deferred(),
    work: async () => dashboardPayload(await collectHealth({ env, fetchImpl, now })),
  };
}

function statusCommand({ env, fetchImpl, now, options }) {
  const memberId = options["멤버"] ? String(options["멤버"]) : "";
  return {
    response: deferred(),
    work: async () => {
      try {
        const data = await getStatus(env, { fetchImpl });
        if (memberId) {
          const row = data.members.find((item) => item.memberId === memberId);
          if (!row) return { embeds: [errorEmbed(`${memberName(memberId)} 상태를 찾지 못했어요.`)] };
          return { embeds: [memberStatusEmbed(row, { now })] };
        }
        return { embeds: [statusEmbed(data, { now })] };
      } catch {
        return { embeds: [errorEmbed("스텔노트 API 가 응답하지 않았어요. 잠시 뒤 다시 불러 주세요.")] };
      }
    },
  };
}

function noticeCommand({ env, fetchImpl, now, guildId, sub, options, resolved }) {
  const kv = env && env.STELNOTE_KV;
  if (!kv) {
    return { response: reply({ content: "저장소가 연결되지 않았어요.", ephemeral: true }) };
  }

  if (sub === "설정") return setupNotice({ env, kv, fetchImpl, now, guildId, options, resolved });
  if (sub === "보기") return viewNotices({ env, fetchImpl, now, options });
  if (sub === "해제") return removeNotice({ kv, fetchImpl, guildId, options });
  if (sub === "목록") return listNotices({ kv, guildId });

  return { response: reply({ content: "`/공지 설정 · 보기 · 해제 · 목록` 중에서 골라 주세요.", ephemeral: true }) };
}

function setupNotice({ env, kv, fetchImpl, now, guildId, options, resolved }) {
  const channelId = options["채널"] ? String(options["채널"]) : "";
  const memberId = options["멤버"] ? String(options["멤버"]) : null;
  const importantOnly = Boolean(options["중요만"]);
  const typeOption = options["종류"] === undefined ? null : String(options["종류"]);

  if (!guildId) {
    return { response: reply({ content: "서버 안에서만 쓸 수 있어요.", ephemeral: true }) };
  }
  if (!channelId) {
    return { response: reply({ content: "알림을 받을 채널을 골라 주세요.", ephemeral: true }) };
  }
  if (memberId && !findMember(memberId)) {
    return { response: reply({ content: "모르는 멤버예요.", ephemeral: true }) };
  }
  if (typeOption !== null && !ALERT_TYPES.includes(typeOption)) {
    return { response: reply({ content: "모르는 알림 종류예요.", ephemeral: true }) };
  }

  const channel = resolved && resolved.channels ? resolved.channels[channelId] : null;
  if (channel && !TEXT_CHANNEL_TYPES.includes(channel.type)) {
    const typeName = CHANNEL_TYPE_NAME[channel.type] || "이";
    return {
      response: reply({
        content: `${typeName} 채널에는 웹훅을 만들 수 없어요. 일반 텍스트 채널을 골라 주세요.`,
        ephemeral: true,
      }),
    };
  }

  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      try {
        const previous = await getSubscription(kv, guildId, channelId);
        if (previous && previous.webhookId && previous.webhookToken) {
          await deleteWebhook({
            webhookId: previous.webhookId,
            webhookToken: previous.webhookToken,
            fetchImpl,
          });
        }

        const created = await createChannelWebhook({
          channelId,
          botToken: env.DISCORD_BOT_TOKEN,
          name: WEBHOOK_NAME,
          fetchImpl,
        });

        if (!created.ok) {
          if (created.status === 403) {
            return {
              embeds: [
                errorEmbed(
                  "이 채널에 웹훅을 만들 권한이 없어요. 서버 설정 → 역할에서 봇에게 **웹훅 관리** 권한을 주거나, 채널 권한에서 봇을 풀어 주세요.",
                  { title: "권한이 모자라요" }
                ),
              ],
            };
          }
          if (created.status === 404) {
            return { embeds: [errorEmbed("그 채널을 찾지 못했어요. 다시 골라 주세요.")] };
          }
          return {
            embeds: [
              errorEmbed(`웹훅을 만들지 못했어요. (HTTP ${created.status})`),
            ],
          };
        }

        const webhook = created.body || {};
        if (!webhook.id || !webhook.token) {
          return { embeds: [errorEmbed("웹훅 주소를 받지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
        }

        // 종류를 비우면 기존 설정을 그대로 두고, 처음 설정이면 전체(all)로 저장합니다.
        const types = typeOption !== null ? typeOption : previous ? normalizeTypes(previous.types) : "all";

        const saved = await saveSubscription(kv, {
          guildId,
          channelId,
          webhookId: webhook.id,
          webhookToken: webhook.token,
          memberId,
          importantOnly,
          types,
          createdAt: new Date(now).toISOString(),
        });

        // 이 채널의 구독 웹훅이 `/봇 공지받기` 의 공지 전용 채널이기도 하면 새 웹훅으로 기록을 맞춰 둔다.
        const designated = await getBroadcastChannel(kv, guildId).catch(() => null);
        if (designated && designated.channelId === channelId && previous && designated.webhookId === previous.webhookId) {
          await saveBroadcastChannel(kv, {
            guildId,
            channelId,
            webhookId: webhook.id,
            webhookToken: webhook.token,
            updatedAt: new Date(now).toISOString(),
          });
        }

        // 첫 구독이면 지금 글들을 '이미 본 것'으로 적어 두어 지난 글이 몰려가지 않게 합니다.
        await ensureSnapshot(env, { fetchImpl, now });

        return { embeds: [setupEmbed(saved)] };
      } catch {
        return { embeds: [errorEmbed("설정을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

export const PERM_ADMINISTRATOR = 1n << 3n; // 8
export const PERM_MANAGE_GUILD = 1n << 5n; // 32

/** 서버 관리자(Manage Guild) 또는 관리자(Administrator) 권한이 있는지 확인한다. */
export function canManageGuild(interaction) {
  const raw = interaction && interaction.member ? interaction.member.permissions : undefined;
  if (raw === undefined || raw === null || raw === "") return false;
  try {
    const bits = BigInt(String(raw));
    return (bits & PERM_ADMINISTRATOR) !== 0n || (bits & PERM_MANAGE_GUILD) !== 0n;
  } catch {
    return false;
  }
}

/** `/봇 공지받기` · `/봇 공지끄기` — 서버 관리자만. */
export function botNoticeCommand({ env, interaction, fetchImpl = fetch, now = Date.now(), guildId, sub, options = {}, resolved = {} }) {
  if (!guildId) {
    return { response: reply({ content: "서버 안에서만 쓸 수 있어요.", ephemeral: true }) };
  }
  if (!canManageGuild(interaction)) {
    return {
      response: reply({
        content: "이 명령은 **서버 관리** 권한이 있는 관리자만 쓸 수 있어요.",
        ephemeral: true,
      }),
    };
  }
  const kv = env && env.STELNOTE_KV;
  if (!kv) {
    return { response: reply({ content: "저장소가 연결되지 않았어요.", ephemeral: true }) };
  }
  if (sub === "공지받기") return setupBroadcastChannel({ env, kv, fetchImpl, now, guildId, options, resolved });
  if (sub === "공지끄기") return removeBroadcastChannel({ kv, fetchImpl, guildId });
  return {
    response: reply({ content: "`/봇 공지받기` 또는 `/봇 공지끄기` 중에서 골라 주세요.", ephemeral: true }),
  };
}

function setupBroadcastChannel({ env, kv, fetchImpl, now, guildId, options, resolved }) {
  const channelId = options["채널"] ? String(options["채널"]) : "";
  if (!channelId) {
    return { response: reply({ content: "공지를 받을 채널을 골라 주세요.", ephemeral: true }) };
  }
  const channel = resolved && resolved.channels ? resolved.channels[channelId] : null;
  if (channel && !TEXT_CHANNEL_TYPES.includes(channel.type)) {
    const typeName = CHANNEL_TYPE_NAME[channel.type] || "이";
    return {
      response: reply({
        content: `${typeName} 채널에는 웹훅을 만들 수 없어요. 일반 텍스트 채널을 골라 주세요.`,
        ephemeral: true,
      }),
    };
  }

  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      try {
        const previous = await getBroadcastChannel(kv, guildId);
        const botToken = env.DISCORD_BOT_TOKEN;

        // 이 채널에 이미 있는 '스텔노트 알림' 웹훅을 먼저 찾아본다(있으면 새로 만들지 않는다).
        let webhook = null;
        const listed = await listChannelWebhooks({ channelId, botToken, fetchImpl });
        if (listed.ok && Array.isArray(listed.body)) {
          const match = listed.body.find(
            (row) => row && String(row.name || "") === WEBHOOK_NAME && row.id && row.token
          );
          if (match) webhook = { id: String(match.id), token: String(match.token), reused: true };
        }

        if (!webhook) {
          const created = await createChannelWebhook({
            channelId,
            botToken,
            name: WEBHOOK_NAME,
            fetchImpl,
          });
          if (!created.ok) {
            if (created.status === 403) {
              return {
                embeds: [
                  errorEmbed(
                    "이 채널에 웹훅을 만들 권한이 없어요. 서버 설정 → 역할에서 봇에게 **웹훅 관리** 권한을 주거나, 채널 권한에서 봇을 풀어 주세요.",
                    { title: "권한이 모자라요" }
                  ),
                ],
              };
            }
            if (created.status === 404) {
              return { embeds: [errorEmbed("그 채널을 찾지 못했어요. 다시 골라 주세요.")] };
            }
            return { embeds: [errorEmbed(`웹훅을 만들지 못했어요. (HTTP ${created.status})`)] };
          }
          const body = created.body || {};
          if (!body.id || !body.token) {
            return { embeds: [errorEmbed("웹훅 주소를 받지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
          }
          webhook = { id: String(body.id), token: String(body.token), reused: false };
        }

        const saved = await saveBroadcastChannel(kv, {
          guildId,
          channelId,
          webhookId: webhook.id,
          webhookToken: webhook.token,
          updatedAt: new Date(now).toISOString(),
        });

        // 다른 채널로 옮긴 경우, 예전 공지 전용 웹훅이 구독 웹훅과 따로라면 정리한다.
        const moved = Boolean(previous && previous.channelId && previous.channelId !== channelId);
        if (moved && previous.webhookId && previous.webhookToken) {
          const subs = await listGuildSubscriptions(kv, guildId).catch(() => []);
          const sharedWithSub = subs.some((row) => String(row.webhookId) === previous.webhookId);
          if (!sharedWithSub) {
            try {
              await deleteWebhook({ webhookId: previous.webhookId, webhookToken: previous.webhookToken, fetchImpl });
            } catch {
              // 예전 웹훅 정리가 실패해도 새 공지 채널 설정은 그대로 저장한다.
            }
          }
        }

        return {
          embeds: [
            broadcastChannelSetEmbed({
              channelId: saved.channelId,
              reused: webhook.reused,
              previousChannelId: moved ? previous.channelId : "",
            }),
          ],
        };
      } catch {
        return { embeds: [errorEmbed("공지 채널을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

function removeBroadcastChannel({ kv, fetchImpl, guildId }) {
  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      try {
        const previous = await getBroadcastChannel(kv, guildId);
        if (!previous) {
          return { embeds: [errorEmbed("이 서버에는 아직 `/봇 공지받기` 로 정한 공지 채널이 없어요.")] };
        }
        const subs = await listGuildSubscriptions(kv, guildId).catch(() => []);
        const sharedWithSub = subs.some((row) => String(row.webhookId) === previous.webhookId);
        await deleteBroadcastChannel(kv, guildId);
        if (!sharedWithSub && previous.webhookId && previous.webhookToken) {
          try {
            await deleteWebhook({ webhookId: previous.webhookId, webhookToken: previous.webhookToken, fetchImpl });
          } catch {
            // 웹훅 정리가 실패해도 설정은 꺼 둔 상태.
          }
        }
        return { embeds: [broadcastChannelRemovedEmbed(previous.channelId)] };
      } catch {
        return { embeds: [errorEmbed("공지 수신 설정을 끄지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

function viewNotices({ env, fetchImpl, now, options }) {
  const memberId = options["멤버"] ? String(options["멤버"]) : "";
  const importantOnly = Boolean(options["중요만"]);
  const label = memberId ? memberName(memberId) : importantOnly ? "중요만" : "";

  return {
    response: deferred(),
    work: async () => {
      try {
        const data = await getNotices(
          env,
          { member: memberId || undefined, limit: 10, type: importantOnly ? "important" : undefined },
          { fetchImpl }
        );
        return { embeds: [noticesEmbed(data, { now, label })] };
      } catch {
        return { embeds: [errorEmbed("공지를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

function removeNotice({ kv, fetchImpl, guildId, options }) {
  const channelId = options["채널"] ? String(options["채널"]) : "";
  if (!guildId || !channelId) {
    return { response: reply({ content: "알림을 끌 채널을 골라 주세요.", ephemeral: true }) };
  }

  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      try {
        const existing = await getSubscription(kv, guildId, channelId);
        if (!existing) {
          return {
            embeds: [
              errorEmbed(`<#${channelId}> 채널엔 걸려 있는 알림이 없어요.`),
            ],
          };
        }
        // 그 웹훅이 `/봇 공지받기` 의 공지 전용 채널로도 쓰이고 있으면 웹훅은 남겨 둔다.
        const designated = await getBroadcastChannel(kv, guildId).catch(() => null);
        const keepWebhook = Boolean(
          designated && designated.channelId === channelId && existing.webhookId && designated.webhookId === existing.webhookId
        );
        if (!keepWebhook && existing.webhookId && existing.webhookToken) {
          await deleteWebhook({
            webhookId: existing.webhookId,
            webhookToken: existing.webhookToken,
            fetchImpl,
          });
        }
        await deleteSubscription(kv, guildId, channelId);
        return { embeds: [removedEmbed(channelId)] };
      } catch {
        return { embeds: [errorEmbed("알림을 끄지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

function listNotices({ kv, guildId }) {
  if (!guildId) {
    return { response: reply({ content: "서버 안에서만 쓸 수 있어요.", ephemeral: true }) };
  }
  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      try {
        const subs = await listGuildSubscriptions(kv, guildId);
        return { embeds: [listEmbed(subs)] };
      } catch {
        return { embeds: [errorEmbed("목록을 읽지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

export function commandHelp() {
  return {
    commands: COMMANDS.map((command) => ({
      name: command.name,
      description: command.description,
      subcommands: (command.options || []).filter((option) => option.type === 1).map((option) => option.name),
    })),
    disclaimer: DISCLAIMER,
  };
}
