// /다른시점 명령 정의 — 전역 등록(COMMANDS)에는 넣지 않고 테스트 서버에만 따로 등록합니다.
//   /다른시점 날짜:YYYY.MM.DD 멤버:<기준 영상의 멤버> [시간:HH:MM:SS] [대상:<볼 멤버>]

import { MEMBERS, findMember, memberName } from "../config.js";

export const POV_COMMAND_NAME = "다른시점";
export const POV_BUTTON_PREFIX = "pov:";

function memberChoices() {
  return MEMBERS.map((member) => ({ name: member.name, value: member.id }));
}

export const POV_COMMAND = {
  name: POV_COMMAND_NAME,
  description: "같은 합방 장면을 다른 멤버의 다시보기 시점으로 찾아 줘요",
  type: 1,
  dm_permission: false,
  options: [
    {
      type: 3,
      name: "날짜",
      description: "합방 날짜 (한국 시간, YYYY.MM.DD)",
      required: true,
      min_length: 10,
      max_length: 10,
    },
    {
      type: 3,
      name: "멤버",
      description: "지금 보고 있는 기준 영상의 멤버",
      required: true,
      choices: memberChoices(),
    },
    {
      type: 3,
      name: "시간",
      description: "기준 영상의 재생 시간 (HH:MM:SS, 비우면 주요 장면에서 골라요)",
      required: false,
      min_length: 8,
      max_length: 8,
    },
    {
      type: 3,
      name: "대상",
      description: "같은 장면을 볼 멤버 (비우면 다음 화면에서 골라요)",
      required: false,
      choices: memberChoices(),
    },
  ],
};

/** 테스트 서버에만 등록할 명령 목록. */
export const POV_GUILD_COMMANDS = [POV_COMMAND];

/** 멤버 표시 이름의 끝부분("아라하시 타비" → "타비"). 짧은 이름이 없으면 전체 이름. */
export function shortName(memberId) {
  const full = memberName(memberId);
  const words = String(full || "").trim().split(/\s+/).filter(Boolean);
  return words.length ? words[words.length - 1] : String(memberId || "");
}

/** 멤버 ID·전체 이름·짧은 이름 어느 쪽으로 와도 멤버 ID 하나로 맞춥니다. */
export function resolveMemberId(value) {
  const text = String(value == null ? "" : value).trim();
  if (!text) return "";
  const byId = findMember(text);
  if (byId) return byId.id;
  const lower = text.toLowerCase();
  for (const member of MEMBERS) {
    if (String(member.name).toLowerCase() === lower) return member.id;
    if (shortName(member.id).toLowerCase() === lower) return member.id;
  }
  return "";
}
