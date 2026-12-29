// 슬래시 커맨드 정의와 처리.
//   /상태 [멤버]                        생방송·방종·휴방·일정 공지
//   /대시보드                          봇이 지금 잘 돌고 있는지 한 장으로
//   /공지 설정 채널 [멤버] [중요만] [종류] [멘션] [역할] [무음]  이 채널로 새 카페 글·방송 시작 알림
//   /공지 보기 [멤버] [중요만] [공식]       최신 공지 바로 보기 (공식:true 면 스텔라이브 공지사항 게시판)
//   /공지 해제 채널                    알림 끄기
//   /공지 목록                         이 서버에 걸린 알림
//   /제보 [내용] [유형]                 버그·건의·문의를 운영자에게
//   /제보확인                          내가 보낸 제보의 처리 상태
//   /도움말                             명령어와 3단계 세팅 가이드 링크
//   /봇 공지받기 [수신] [채널] [멘션] [역할]  봇 공지 수신 여부와 ping 대상을 정함

import { DISCLAIMER, GUIDE_URL, MEMBERS, NOTICE_MEMBERS, WEBHOOK_NAME, findMember, memberName } from "./config.js";
import {
  API_BASE,
  ButtonStyle,
  ComponentType,
  createChannelWebhook,
  deferred,
  deleteWebhook,
  executeWebhook,
  listChannelWebhooks,
  readCommand,
  reply,
} from "./discord.js";
import { getNotices, getOfficialNotices, getStatus } from "./api.js";
import {
  ALERT_TYPES,
  MENTION_TYPES,
  SILENT_MODES,
  deleteSubscription,
  getBroadcastChannel,
  getSubscription,
  includesOfficialNotices,
  listGuildSubscriptions,
  normalizeSilent,
  normalizeTypes,
  saveBroadcastChannel,
  saveSubscription,
} from "./store.js";
import {
  ALERT_TYPE_CHOICES,
  SILENT_CHOICES,
  broadcastChannelDisabledEmbed,
  broadcastChannelSetEmbed,
  errorEmbed,
  HELP_PRIVACY_BUTTON_ID,
  helpEmbed,
  listEmbed,
  memberStatusEmbed,
  noticesEmbed,
  noticeTestEmbed,
  removedEmbed,
  setupEmbed,
  statusEmbed,
} from "./embeds.js";
import { ensureSnapshot, seedOfficialNotices, withSilent } from "./watch.js";
import { collectHealth, dashboardPayload } from "./dashboard.js";
import { REPORT_CHOICES, REPORT_BODY_MAX, REPORT_BODY_MIN, reportCommand, reportStatusAdminCommand, reportStatusCommand } from "./report.js";
import { replyCommand } from "./reply.js";
import { recordInteractionEvent } from "./events.js";
import { MAINTENANCE_EXEMPT, MAINTENANCE_TIMEOUT_MS, maintenanceLockFor, maintenanceNoticeEmbed } from "./maintenance.js";
import { povCommand } from "./pov/handler.js";

const TEXT_CHANNEL_TYPES = [0, 5];
const CHANNEL_TYPE_NAME = { 0: "텍스트", 5: "공지", 2: "음성", 4: "카테고리", 13: "스테이지", 15: "포럼" };

const MEMBER_ALL = "all";
const memberChoices = (list) => list.map((member) => ({ name: member.name, value: member.id }));
// `멤버` 선택지 맨 앞의 `전체` — 디스코드는 골랐던 선택지를 비워 두면 보내지 않아서, 비우는 대신 이걸 고릅니다.
const noticeMemberChoices = () => [{ name: "전체 (모든 멤버)", value: MEMBER_ALL }, ...memberChoices(NOTICE_MEMBERS)];
const statusMemberChoices = () => [{ name: "전체 (모두 보기)", value: MEMBER_ALL }, ...memberChoices(MEMBERS)];

/** `멤버` 옵션 값 다듬기 — 전체(`all`·`전체`)와 빈 값은 "" 로, 나머지는 소문자로 돌려줍니다. */
export function normalizeMemberFilter(value) {
  const text = String(value == null ? "" : value).trim().toLowerCase();
  if (text === MEMBER_ALL || text === "전체") return "";
  return text;
}

/**
 * 상호작용 resolved 에 실려 온 역할 이름 — 없으면 "".
 * `/서버현황` 이 다른 서버에 역할 id 대신 이름을 보여 줄 수 있게 저장해 둔다.
 */
function resolvedRoleName(resolved, roleId) {
  if (!roleId || !resolved || !resolved.roles) return "";
  const role = resolved.roles[roleId];
  return role && role.name ? String(role.name).slice(0, 100) : "";
}

/** `/봇 공지받기` 의 `수신` 선택지. */
export const RECEIVE_CHOICES = [
  { name: "받기", value: "on" },
  { name: "받지 않기", value: "off" },
];

/** `/봇 공지받기` 의 `멘션` 선택지 — 공지와 함께 ping 할 대상. */
export const MENTION_CHOICES = [
  { name: "멘션 없음", value: "none" },
  { name: "@everyone", value: "everyone" },
  { name: "@here", value: "here" },
  { name: "서버장", value: "owner" },
  { name: "원하는 역할", value: "role" },
];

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
        description: "전체 또는 한 멤버만 자세히 보기",
        required: false,
        choices: statusMemberChoices(),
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
            description: "이 멤버 글만 받기 (비우면 기존 설정 유지 · 처음엔 전체)",
            required: false,
            choices: noticeMemberChoices(),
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
          {
            type: 3,
            name: "멘션",
            description: "알림과 함께 ping 할 대상 (비우면 기존 설정 유지 / 처음엔 없음)",
            required: false,
            choices: MENTION_CHOICES,
          },
          {
            type: 8,
            name: "역할",
            description: "`멘션: 원하는 역할` 일 때 ping 할 역할",
            required: false,
          },
          {
            type: 3,
            name: "무음",
            description: "알림 소리·푸시 끄기 (비우면 기존 설정 유지 / 처음엔 끄기)",
            required: false,
            choices: SILENT_CHOICES,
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
            choices: noticeMemberChoices(),
          },
          {
            type: 5,
            name: "중요만",
            description: "휴방·시간변경처럼 제목에 표시가 붙은 글만",
            required: false,
          },
          {
            type: 5,
            name: "공식",
            description: "스텔라이브 공식 공지사항 게시판 글 보기 (멤버 선택은 무시)",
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
      {
        type: 1,
        name: "테스트",
        description: "설정한 알림 채널로 테스트 알림 보내 보기",
      },
    ],
  },
  {
    name: "봇",
    description: "봇 업데이트·운영 공지를 받을지, 누구를 ping 할지 정해요",
    type: 1,
    dm_permission: false,
    default_member_permissions: "32",
    options: [
      {
        type: 1,
        name: "공지받기",
        description: "봇 공지 수신을 켜거나 끄고 ping 대상을 정해요",
        options: [
          {
            type: 3,
            name: "수신",
            description: "이 서버가 봇 공지를 받을지",
            required: true,
            choices: RECEIVE_CHOICES,
          },
          {
            type: 7,
            name: "채널",
            description: "공지를 받을 채널 (비우면 지금 이 채널 · 텍스트/공지 채널)",
            required: false,
            channel_types: [0, 5],
          },
          {
            type: 3,
            name: "멘션",
            description: "공지와 함께 ping 할 대상 (비우면 기존 설정 유지)",
            required: false,
            choices: MENTION_CHOICES,
          },
          {
            type: 8,
            name: "역할",
            description: "`멘션: 원하는 역할` 일 때 ping 할 역할",
            required: false,
          },
        ],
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
  {
    name: "제보확인",
    description: "내가 보낸 제보의 처리 상태를 확인해요",
    type: 1,
    dm_permission: false,
  },
  {
    name: "도움말",
    description: "명령어와 3단계 세팅 가이드를 열어요",
    type: 1,
    dm_permission: false,
  },
];

export async function runCommand({ interaction, env, fetchImpl = fetch, now = Date.now(), maintenanceTimeoutMs = MAINTENANCE_TIMEOUT_MS }) {
  const guildId = interaction.guild_id ? String(interaction.guild_id) : "";
  const { name, sub, options, resolved } = readCommand(interaction);

  // 점검 모드 — 개인 봇(tabi-my-bot) `/점검모드` 에 잠긴 커맨드는 실제 로직 전에 안내 임베드만 돌려준다.
  // 조회가 실패하거나 1.5초 안에 답이 없으면 잠금이 없는 것으로 보고 그대로 실행한다(fail-open).
  if (name && !MAINTENANCE_EXEMPT.includes(name)) {
    const lock = await maintenanceLockFor(env, { name, sub }, { fetchImpl, timeoutMs: maintenanceTimeoutMs });
    if (lock) {
      return { response: reply({ embeds: [maintenanceNoticeEmbed(lock)], ephemeral: true }) };
    }
  }

  if (name === "상태") return statusCommand({ env, fetchImpl, now, options });
  if (name === "대시보드") return dashboardCommand({ env, fetchImpl, now });
  if (name === "공지") return noticeCommand({ env, interaction, fetchImpl, now, guildId, sub, options, resolved });
  if (name === "봇") return botNoticeCommand({ env, interaction, fetchImpl, now, guildId, sub, options, resolved });
  if (name === "제보") return reportCommand({ env, interaction, fetchImpl, now });
  if (name === "제보확인") return reportStatusCommand({ env, interaction, now });
  if (name === "제보상태") return reportStatusAdminCommand({ env, interaction, fetchImpl, now });
  if (name === "도움말") return helpCommand();
  if (name === "답변") return replyCommand({ env, interaction, fetchImpl, now });
  if (name === "다른시점") return povCommand({ env, interaction, fetchImpl, now });

  return { response: reply({ content: "모르는 명령이에요.", ephemeral: true }) };
}

function dashboardCommand({ env, fetchImpl, now }) {
  return {
    response: deferred(),
    work: async () => dashboardPayload(await collectHealth({ env, fetchImpl, now })),
  };
}

function statusCommand({ env, fetchImpl, now, options }) {
  const memberId = normalizeMemberFilter(options["멤버"]);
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

function noticeCommand({ env, interaction, fetchImpl, now, guildId, sub, options, resolved }) {
  const kv = env && env.STELNOTE_KV;
  if (!kv) {
    return { response: reply({ content: "저장소가 연결되지 않았어요.", ephemeral: true }) };
  }

  if (sub === "설정") return setupNotice({ env, kv, interaction, fetchImpl, now, guildId, options, resolved });
  if (sub === "보기") return viewNotices({ env, kv, fetchImpl, now, guildId, interaction, options });
  if (sub === "해제") return removeNotice({ env, kv, interaction, fetchImpl, now, guildId, options, resolved });
  if (sub === "목록") return listNotices({ kv, guildId });
  if (sub === "테스트") return testNotice({ kv, guildId, fetchImpl, now });

  return { response: reply({ content: "`/공지 설정 · 보기 · 해제 · 목록 · 테스트` 중에서 골라 주세요.", ephemeral: true }) };
}

/** `/도움말` — 명령어 안내와 3단계 세팅 가이드 링크 버튼, 개인정보 안내 버튼. */
function helpCommand() {
  return {
    response: reply({
      embeds: [helpEmbed()],
      components: [
        {
          type: ComponentType.ACTION_ROW,
          components: [
            {
              type: ComponentType.BUTTON,
              style: ButtonStyle.LINK,
              label: "📖 3단계 세팅 가이드 열기",
              url: GUIDE_URL,
            },
            {
              type: ComponentType.BUTTON,
              style: ButtonStyle.SECONDARY,
              custom_id: HELP_PRIVACY_BUTTON_ID,
              label: "개인정보 안내",
              emoji: { name: "🔒" },
            },
          ],
        },
      ],
      ephemeral: true,
    }),
  };
}

/** `/공지 테스트` — 이 서버에 설정한 알림 채널로 예시 카드를 한 번 보내 봅니다. */
function testNotice({ kv, guildId, fetchImpl, now }) {
  if (!guildId) {
    return { response: reply({ content: "서버 안에서만 쓸 수 있어요.", ephemeral: true }) };
  }
  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      const targets = [];
      const seen = new Set();
      try {
        const subs = await listGuildSubscriptions(kv, guildId);
        for (const sub of subs) {
          if (!sub.webhookId || !sub.webhookToken || seen.has(sub.webhookId)) continue;
          seen.add(sub.webhookId);
          targets.push({
            channelId: String(sub.channelId || ""),
            webhookId: sub.webhookId,
            webhookToken: sub.webhookToken,
            silent: normalizeSilent(sub.silent),
          });
        }
        const broadcast = await getBroadcastChannel(kv, guildId).catch(() => null);
        if (broadcast && broadcast.webhookId && broadcast.webhookToken && !seen.has(broadcast.webhookId)) {
          seen.add(broadcast.webhookId);
          targets.push({
            channelId: String(broadcast.channelId || ""),
            webhookId: broadcast.webhookId,
            webhookToken: broadcast.webhookToken,
            silent: "off",
          });
        }
      } catch {
        // 아래에서 설정이 없는 것으로 안내합니다.
      }
      if (!targets.length) {
        return {
          content: "아직 알림 채널이 없어요. 먼저 `/공지 설정` 으로 알림 받을 채널을 정해 주세요.",
          embeds: [],
          components: [],
        };
      }

      const testEmbed = noticeTestEmbed({ now });
      let ok = 0;
      let silentOk = 0;
      let fail = 0;
      const okChannels = [];
      for (const target of targets.slice(0, 10)) {
        const payload = withSilent({ embeds: [testEmbed], allowed_mentions: { parse: [] } }, target, "cafe");
        let sent;
        try {
          sent = await executeWebhook({
            webhookId: target.webhookId,
            webhookToken: target.webhookToken,
            payload,
            fetchImpl,
          });
        } catch {
          sent = { ok: false };
        }
        if (sent && sent.ok) {
          ok += 1;
          if (payload.flags) silentOk += 1;
          if (target.channelId) okChannels.push(`<#${target.channelId}>`);
        } else {
          fail += 1;
        }
      }

      const lines = [];
      if (ok > 0) {
        lines.push(`✅ ${ok}개 채널에 테스트 알림을 보냈어요${okChannels.length ? ` — ${okChannels.join(" ")}` : ""}.`);
        lines.push("알림이 잘 도착했다면 설정이 끝난 거예요!");
        if (silentOk > 0) lines.push(`🔇 무음 설정이 켜진 ${silentOk}개 채널에는 소리·푸시 없이 조용히 보냈어요.`);
      }
      if (fail > 0) {
        lines.push(`⚠️ ${fail}개 채널에는 보내지 못했어요. 봇에게 그 채널의 **웹훅 관리** 권한이 있는지 확인해 주세요.`);
      }
      return { content: lines.join("\n"), embeds: [], components: [] };
    },
  };
}

function setupNotice({ env, kv, interaction, fetchImpl, now, guildId, options, resolved }) {
  const channelId = options["채널"] ? String(options["채널"]) : "";
  const memberRaw = options["멤버"] === undefined || options["멤버"] === null ? "" : String(options["멤버"]).trim();
  const memberPick = normalizeMemberFilter(memberRaw);
  // `전체`를 직접 골랐으면 전체, 비웠으면 기존 설정 유지, 고른 멤버가 있으면 그 멤버만 받습니다.
  const memberAll = Boolean(memberRaw) && !memberPick;
  const importantOnly = Boolean(options["중요만"]);
  const typeOption = options["종류"] === undefined ? null : String(options["종류"]);
  const mentionOption = options["멘션"] === undefined || options["멘션"] === null ? "" : String(options["멘션"]);
  const roleOption = options["역할"] ? String(options["역할"]) : "";
  const silentOption = options["무음"] === undefined || options["무음"] === null ? "" : String(options["무음"]);

  if (!guildId) {
    return { response: reply({ content: "서버 안에서만 쓸 수 있어요.", ephemeral: true }) };
  }
  if (!channelId) {
    return { response: reply({ content: "알림을 받을 채널을 골라 주세요.", ephemeral: true }) };
  }
  if (memberPick && !findMember(memberPick)) {
    return { response: reply({ content: "모르는 멤버예요.", ephemeral: true }) };
  }
  if (typeOption !== null && !ALERT_TYPES.includes(typeOption)) {
    return { response: reply({ content: "모르는 알림 종류예요.", ephemeral: true }) };
  }
  if (mentionOption && !MENTION_TYPES.includes(mentionOption)) {
    return { response: reply({ content: "모르는 멘션 설정이에요.", ephemeral: true }) };
  }
  if (silentOption && !SILENT_MODES.includes(silentOption)) {
    return { response: reply({ content: "모르는 무음 설정이에요.", ephemeral: true }) };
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

        // 멘션: 비우면 기존 설정 유지(처음엔 없음), 역할만 골랐으면 역할 멘션으로 봅니다.
        const previousMentionType = previous && MENTION_TYPES.includes(previous.mentionType) ? previous.mentionType : "none";
        const mentionType = mentionOption || (roleOption ? "role" : previous ? previousMentionType : "none");
        const mentionRoleId = mentionType === "role" ? roleOption || (previous && previous.mentionRoleId) || "" : "";
        if (mentionType === "role" && !mentionRoleId) {
          return { embeds: [errorEmbed("`멘션: 원하는 역할` 을 고르면 ping 할 `역할` 도 함께 골라 주세요.")] };
        }
        const mentionRoleName =
          mentionType === "role" ? resolvedRoleName(resolved, mentionRoleId) || (previous && previous.mentionRoleName) || "" : "";
        const mentionOwnerId = mentionType === "owner" ? await fetchGuildOwnerId({ guildId, env, fetchImpl }) : "";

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

        // 멤버: 고르면 그 멤버만, `전체`를 고르면 전체, 비우면 기존 설정을 유지하고 처음이면 전체로 저장합니다.
        const memberId = memberPick || (memberAll ? null : previous ? previous.memberId || null : null);
        // 종류를 비우면 기존 설정을 그대로 두고, 처음 설정이면 전체(all)로 저장합니다.
        const types = typeOption !== null ? typeOption : previous ? normalizeTypes(previous.types) : "all";
        // 무음도 비우면 기존 설정을 그대로 두고, 처음 설정이면 끄기(off)로 저장합니다.
        const silent = silentOption || (previous ? normalizeSilent(previous.silent) : "off");

        const saved = await saveSubscription(kv, {
          guildId,
          channelId,
          webhookId: webhook.id,
          webhookToken: webhook.token,
          memberId,
          importantOnly,
          types,
          silent,
          mentionType,
          mentionRoleId,
          mentionRoleName,
          mentionOwnerId,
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
            mentionType: designated.mentionType,
            mentionRoleId: designated.mentionRoleId,
            mentionRoleName: designated.mentionRoleName,
            mentionOwnerId: designated.mentionOwnerId,
            updatedAt: new Date(now).toISOString(),
          });
        }

        // 첫 구독이면 지금 글들을 '이미 본 것'으로 적어 두어 지난 글이 몰려가지 않게 합니다.
        await ensureSnapshot(env, { fetchImpl, now });
        // 공식 공지사항 옵션을 켰으면 지금 있는 공식 공지들도 '이미 본 것'으로 적어 둡니다.
        if (includesOfficialNotices(types)) {
          await seedOfficialNotices(env, { fetchImpl, now });
        }

        // /서버현황 2페이지 기록 — 설정했다는 사실만 남깁니다(웹훅 주소·토큰은 넣지 않습니다).
        const channelName = channel && channel.name ? String(channel.name) : "";
        const detailParts = ["공지 알림"];
        if (channelName) detailParts.push(`#${channelName}`);
        if (memberId) detailParts.push(memberName(memberId));
        if (types === "cafe") detailParts.push("카페 공지만");
        else if (types === "live") detailParts.push("방송 시작만");
        else if (types === "official") detailParts.push("공식 공지만");
        else if (types === "cafe_official") detailParts.push("카페+공식 공지");
        else if (types === "all_official") detailParts.push("전체+공식 공지");
        if (importantOnly) detailParts.push("중요만");
        if (silent === "cafe") detailParts.push("카페 무음");
        else if (silent === "all") detailParts.push("전체 무음");
        try {
          await recordInteractionEvent({
            env,
            kv,
            interaction,
            guildId,
            type: "notice_on",
            detail: detailParts.join(" · "),
            fetchImpl,
            now,
          });
        } catch {
          // 기록을 못 남겨도 설정은 그대로 성공입니다.
        }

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

/** `수신` 값을 on/off 로 다듬습니다. 예전 정의(채널만)로 들어온 요청은 호출 쪽에서 '받기'로 봅니다. */
export function normalizeReceive(value) {
  const text = String(value == null ? "" : value).trim().toLowerCase();
  if (text === "on" || text === "receive" || text === "받기" || text === "켜기") return "on";
  if (text === "off" || text === "받지 않기" || text === "받지않기" || text === "안 받기" || text === "안받기" || text === "끄기") return "off";
  return "";
}

/** 서버장 id 를 읽습니다. 못 읽으면 "" — 발송할 때 봇 토큰으로 다시 시도합니다. */
async function fetchGuildOwnerId({ guildId, env, fetchImpl }) {
  const token = String((env && env.DISCORD_BOT_TOKEN) || "").trim();
  if (!guildId || !token) return "";
  try {
    const response = await fetchImpl(`${API_BASE}/guilds/${guildId}`, {
      headers: { authorization: `Bot ${token}` },
    });
    if (!response || !response.ok) return "";
    const body = await response.json();
    return body && body.owner_id ? String(body.owner_id) : "";
  } catch {
    return "";
  }
}

/** `/봇 공지받기` — 서버 관리자만. 받기/받지 않기와 ping 대상을 함께 정합니다. */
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
  if (sub === "공지받기") {
    return broadcastReceiveCommand({ env, kv, interaction, fetchImpl, now, guildId, options, resolved });
  }
  return {
    response: reply({ content: "`/봇 공지받기` 로 공지 수신을 정할 수 있어요.", ephemeral: true }),
  };
}

function broadcastReceiveCommand({ env, kv, interaction, fetchImpl, now, guildId, options, resolved }) {
  const givenChannelId = options["채널"] ? String(options["채널"]) : "";
  const receive = normalizeReceive(options["수신"]);
  // 예전 커맨드 정의(수신 없이 채널만)가 캐시에 남아 있어도 '받기'로 처리합니다.
  const mode = receive || (options["수신"] === undefined && givenChannelId ? "on" : "");
  if (!mode) {
    return { response: reply({ content: "`수신` 은 **받기** 또는 **받지 않기** 중에서 골라 주세요.", ephemeral: true }) };
  }
  if (mode === "off") return disableBroadcastChannel({ env, kv, interaction, fetchImpl, now, guildId, resolved });
  return setupBroadcastChannel({ env, kv, interaction, fetchImpl, now, guildId, options, resolved });
}

function setupBroadcastChannel({ env, kv, interaction, fetchImpl, now, guildId, options, resolved }) {
  const givenChannelId = options["채널"] ? String(options["채널"]) : "";
  // 채널을 비우면 명령을 실행한 채널로 공지를 받습니다.
  const channelId = givenChannelId || (interaction && interaction.channel_id ? String(interaction.channel_id) : "");
  if (!channelId) {
    return { response: reply({ content: "공지를 받을 채널을 골라 주세요.", ephemeral: true }) };
  }
  const channel =
    (resolved && resolved.channels ? resolved.channels[channelId] : null) ||
    (interaction && interaction.channel && String(interaction.channel_id || "") === channelId ? interaction.channel : null);
  if (channel && !TEXT_CHANNEL_TYPES.includes(channel.type)) {
    const typeName = CHANNEL_TYPE_NAME[channel.type] || "이";
    return {
      response: reply({
        content: `${typeName} 채널에는 웹훅을 만들 수 없어요. 일반 텍스트 채널을 골라 주세요.`,
        ephemeral: true,
      }),
    };
  }

  const mentionOption = options["멘션"] === undefined || options["멘션"] === null ? "" : String(options["멘션"]);
  const roleOption = options["역할"] ? String(options["역할"]) : "";
  if (mentionOption && !MENTION_TYPES.includes(mentionOption)) {
    return { response: reply({ content: "모르는 멘션 설정이에요.", ephemeral: true }) };
  }

  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      try {
        const previous = await getBroadcastChannel(kv, guildId);
        const botToken = env.DISCORD_BOT_TOKEN;

        // 멘션: 비우면 기존 설정 유지(처음이면 없음), 역할만 골랐으면 역할 멘션으로 봅니다.
        const mentionType = mentionOption || (roleOption ? "role" : previous ? previous.mentionType : "none");
        const mentionRoleId = roleOption || (mentionType === "role" && previous ? previous.mentionRoleId : "");
        if (mentionType === "role" && !mentionRoleId) {
          return { embeds: [errorEmbed("`멘션: 원하는 역할` 을 고르면 ping 할 `역할` 도 함께 골라 주세요.")] };
        }
        const mentionRoleName =
          mentionType === "role" ? resolvedRoleName(resolved, mentionRoleId) || (previous && previous.mentionRoleName) || "" : "";
        const mentionOwnerId = mentionType === "owner" ? await fetchGuildOwnerId({ guildId, env, fetchImpl }) : "";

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
          mentionType,
          mentionRoleId,
          mentionRoleName,
          mentionOwnerId,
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

        // /서버현황 2페이지 기록 — 봇 공지를 받기로 한 서버.
        const noticeChannelName = channel && channel.name ? String(channel.name) : "";
        try {
          await recordInteractionEvent({
            env,
            kv,
            interaction,
            guildId,
            type: "notice_on",
            detail: `봇 공지 받기${noticeChannelName ? ` · #${noticeChannelName}` : ""}`,
            fetchImpl,
            now,
          });
        } catch {
          // 기록을 못 남겨도 설정은 그대로 성공입니다.
        }

        return {
          embeds: [
            broadcastChannelSetEmbed({
              channelId: saved.channelId,
              reused: webhook.reused,
              previousChannelId: moved ? previous.channelId : "",
              mentionType: saved.mentionType,
              mentionRoleId: saved.mentionRoleId,
              mentionOwnerId: saved.mentionOwnerId,
            }),
          ],
        };
      } catch {
        return { embeds: [errorEmbed("공지 채널을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

/** `/봇 공지받기 수신:받지 않기` — 구독 채널이 있어도 이 서버로는 공지를 보내지 않습니다. */
function disableBroadcastChannel({ env, kv, interaction, fetchImpl, now, guildId, resolved }) {
  return {
    response: deferred({ ephemeral: true }),
    work: async () => {
      try {
        const previous = await getBroadcastChannel(kv, guildId);
        await saveBroadcastChannel(kv, {
          guildId,
          enabled: false,
          updatedAt: new Date(now).toISOString(),
        });
        // 공지 전용 웹훅이 구독 웹훅과 따로였다면 그 웹훅은 정리합니다.
        if (previous && previous.webhookId && previous.webhookToken) {
          const subs = await listGuildSubscriptions(kv, guildId).catch(() => []);
          const sharedWithSub = subs.some((row) => String(row.webhookId) === previous.webhookId);
          if (!sharedWithSub) {
            try {
              await deleteWebhook({ webhookId: previous.webhookId, webhookToken: previous.webhookToken, fetchImpl });
            } catch {
              // 웹훅 정리가 실패해도 수신을 끈 상태는 그대로 둡니다.
            }
          }
        }
        // /서버현황 2페이지 기록 — 봇 공지 받기를 껐습니다.
        let offChannelName = "";
        try {
          const resolvedChannel = resolved && resolved.channels ? resolved.channels[previous && previous.channelId] : null;
          offChannelName = resolvedChannel && resolvedChannel.name ? String(resolvedChannel.name) : "";
        } catch {
          offChannelName = "";
        }
        try {
          await recordInteractionEvent({
            env,
            kv,
            interaction,
            guildId,
            type: "notice_off",
            detail: `봇 공지 받기 끄기${offChannelName ? ` · #${offChannelName}` : ""}`,
            fetchImpl,
            now,
          });
        } catch {
          // 기록을 못 남겨도 설정은 그대로 성공입니다.
        }

        return {
          embeds: [
            broadcastChannelDisabledEmbed({
              channelId: previous ? previous.channelId : "",
              hadChannel: Boolean(previous),
            }),
          ],
        };
      } catch {
        return { embeds: [errorEmbed("공지 수신 설정을 바꾸지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

function viewNotices({ env, kv, fetchImpl, now, guildId, interaction, options }) {
  const memberId = normalizeMemberFilter(options["멤버"]);
  const importantOnly = Boolean(options["중요만"]);
  const officialOnly = Boolean(options["공식"]);
  const label = officialOnly ? "스텔라이브 공식 공지" : memberId ? memberName(memberId) : importantOnly ? "중요만" : "";
  const channelId = interaction && interaction.channel_id ? String(interaction.channel_id) : "";

  return {
    response: deferred(),
    work: async () => {
      try {
        const data = officialOnly
          ? await getOfficialNotices(
              env,
              { limit: 10, type: importantOnly ? "important" : undefined },
              { fetchImpl }
            )
          : await getNotices(
              env,
              { member: memberId || undefined, limit: 10, type: importantOnly ? "important" : undefined },
              { fetchImpl }
            );
        let silent = "off";
        if (guildId && channelId) {
          const subscription = await getSubscription(kv, guildId, channelId).catch(() => null);
          silent = normalizeSilent(subscription && subscription.silent);
        }
        return { embeds: [noticesEmbed(data, { now, label, silent })] };
      } catch {
        return { embeds: [errorEmbed("공지를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.")] };
      }
    },
  };
}

function removeNotice({ env, kv, interaction, fetchImpl, now, guildId, options, resolved }) {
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
        // /서버현황 2페이지 기록 — 알림을 껐습니다.
        let removedChannelName = "";
        try {
          const resolvedChannel = resolved && resolved.channels ? resolved.channels[channelId] : null;
          removedChannelName = resolvedChannel && resolvedChannel.name ? String(resolvedChannel.name) : "";
        } catch {
          removedChannelName = "";
        }
        try {
          await recordInteractionEvent({
            env,
            kv,
            interaction,
            guildId,
            type: "notice_off",
            detail: `공지 해제${removedChannelName ? ` · #${removedChannelName}` : ""}`,
            fetchImpl,
            now,
          });
        } catch {
          // 기록을 못 남겨도 해제는 그대로 성공입니다.
        }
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
