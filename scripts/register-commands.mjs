#!/usr/bin/env node
// 슬래시 커맨드를 디스코드에 등록합니다.
//
//   DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... node scripts/register-commands.mjs
//
// PUT 은 전체 교체라, 봇의 명령이 아래 목록으로 맞춰집니다.
// GUILD_ID=... 를 주면 그 서버에만 등록되어 즉시 반영되고, 없으면 전역 등록(반영까지 최대 1시간)입니다.

import { COMMANDS } from "../src/commands.js";

const token = process.env.DISCORD_TOKEN || "";
const applicationId = process.env.DISCORD_APPLICATION_ID || "";
const guildId = process.env.GUILD_ID || "";

if (!token || !applicationId) {
  console.error("DISCORD_TOKEN 과 DISCORD_APPLICATION_ID 가 필요합니다.");
  process.exit(1);
}

const url = guildId
  ? `https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`
  : `https://discord.com/api/v10/applications/${applicationId}/commands`;

const response = await fetch(url, {
  method: "PUT",
  headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
  body: JSON.stringify(COMMANDS),
});

if (!response.ok) {
  const text = await response.text();
  console.error(`등록 실패 (HTTP ${response.status}): ${text.slice(0, 800)}`);
  process.exit(1);
}

const list = await response.json();
console.log(`등록 완료 ${list.length}개 (${guildId ? `서버 ${guildId}` : "전역"}):`);
for (const command of list) {
  const subs = (command.options || []).filter((option) => option.type === 1).map((option) => option.name);
  console.log(subs.length ? `  /${command.name} ${subs.join(" · ")}` : `  /${command.name}`);
}
