#!/usr/bin/env node
// /다른시점 명령을 테스트 서버에만 등록·해제합니다. 전역 등록은 하지 않습니다.
//
//	등록: DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... GUILD_ID=<테스트 서버 ID> node scripts/register-pov-commands.mjs
//	해제: DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... GUILD_ID=<테스트 서버 ID> node scripts/register-pov-commands.mjs --remove
//
// PUT 은 그 서버의 명령을 이 목록으로 교체합니다 — /답변 같은 기존 서버 명령이 있는 곳에서는 쓰지 말고
// 전용 테스트 서버에서만 실행하세요.

import { POV_COMMAND, POV_COMMAND_NAME, POV_GUILD_COMMANDS } from "../src/pov/command.js";

const token = process.env.DISCORD_TOKEN || "";
const applicationId = process.env.DISCORD_APPLICATION_ID || "";
const guildId = process.env.GUILD_ID || "";
const remove = process.argv.includes("--remove");

if (!token || !applicationId || !guildId) {
  console.error("DISCORD_TOKEN, DISCORD_APPLICATION_ID, GUILD_ID(테스트 서버) 가 모두 필요합니다.");
  process.exit(1);
}
if (remove) {
  await removeCommand();
  process.exit(0);
}

const url = `https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`;
const response = await fetch(url, {
  method: "PUT",
  headers: { authorization: `Bot ${token}`, "content-type": "application/json" },
  body: JSON.stringify(POV_GUILD_COMMANDS),
});

if (!response.ok) {
  const text = await response.text();
  console.error(`등록 실패 (HTTP ${response.status}): ${text.slice(0, 800)}`);
  process.exit(1);
}

const list = await response.json();
console.log(`등록 완료 ${list.length}개 (테스트 서버 ${guildId}):`);
for (const command of list) {
  console.log(`  /${command.name} — ${command.description}`);
}

async function removeCommand() {
  const listUrl = `https://discord.com/api/v10/applications/${applicationId}/guilds/${guildId}/commands`;
  const listResponse = await fetch(listUrl, { headers: { authorization: `Bot ${token}` } });
  if (!listResponse.ok) {
    console.error(`명령 목록을 읽지 못했어요 (HTTP ${listResponse.status}).`);
    process.exit(1);
  }
  const commands = await listResponse.json();
  const target = commands.find((command) => command && command.name === POV_COMMAND_NAME);
  if (!target) {
    console.log(`이 서버에 /${POV_COMMAND_NAME} 명령이 없어요.`);
    return;
  }
  const deleteResponse = await fetch(`${listUrl}/${target.id}`, {
    method: "DELETE",
    headers: { authorization: `Bot ${token}` },
  });
  if (!deleteResponse.ok) {
    console.error(`해제 실패 (HTTP ${deleteResponse.status}).`);
    process.exit(1);
  }
  console.log(`/${POV_COMMAND.name} 명령을 테스트 서버 ${guildId} 에서 뺐어요.`);
}
