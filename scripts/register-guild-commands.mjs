#!/usr/bin/env node
// 💬 제보 답변 명령을 타비 & 스텔 서버에만 등록합니다.
//
//   DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... node scripts/register-guild-commands.mjs
//
// 서버 명령(GUILD_ID)에만 등록하므로 다른 서버 사용자에게는 보이지 않습니다.
// PUT 은 그 서버의 명령을 이 목록으로 교체합니다 — 이 서버에 다른 서버 명령을 두지 마세요.
// 전역 명령(scripts/register-commands.mjs)은 건드리지 않습니다.

import { GUILD_COMMANDS, OWNER_GUILD_ID } from "../src/reply.js";

const token = process.env.DISCORD_TOKEN || "";
const applicationId = process.env.DISCORD_APPLICATION_ID || "";
const guildId = process.env.GUILD_ID || OWNER_GUILD_ID;

if (!token || !applicationId) {
  console.error("DISCORD_TOKEN 과 DISCORD_APPLICATION_ID 가 필요합니다.");
  process.exit(1);
}

const url = `https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`;

const response = await fetch(url, {
  method: "PUT",
  headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
  body: JSON.stringify(GUILD_COMMANDS),
});

if (!response.ok) {
  const text = await response.text();
  console.error(`등록 실패 (HTTP ${response.status}): ${text.slice(0, 800)}`);
  process.exit(1);
}

const list = await response.json();
console.log(`등록 완료 ${list.length}개 (서버 ${guildId}):`);
for (const command of list) {
  const kind = command.type === 3 ? "메시지 메뉴" : "슬래시";
  console.log(`  [${kind}] ${command.name} · 관리자 전용=${command.default_member_permissions || "-"}`);
}
