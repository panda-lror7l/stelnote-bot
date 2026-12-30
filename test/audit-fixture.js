// 실제 watch·store·delivery 모듈과 비공개 setupNotice, Discord 함수 본문을 격리해 실행합니다.
// 제공되지 않은 모듈과 외부 I/O만 대역으로 바꿉니다. 네트워크·실제 KV는 쓰지 않습니다.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export async function loadAuditBot() {
  const dir = await mkdtemp(join(tmpdir(), "watch-unit-"));
  const read = async (file) => (await readFile(new URL("../src/" + file, import.meta.url), "utf8")).replaceAll("\r\n", "\n") + "\n";
  const put = (name, data) => writeFile(join(dir, name), data);
  const importFile = (name) => import(pathToFileURL(join(dir, name)).href);
  function section(source, declaration) {
    const start = source.indexOf(declaration);
    const end = source.indexOf("\n}\n", start);
    if (start < 0 || end < 0) throw new Error("감사 대상 함수를 확인하세요 " + declaration);
    return source.slice(start, end + 2);
  }

  try {
    await put("package.json", '{"type":"module"}');
    for (const name of ["watch.js", "store.js", "delivery.js"]) await put(name, await read(name));
    const discord = await read("discord.js");
    await put("discord.js", [
      'export const API_BASE = "https://unit.invalid";',
      section(discord, "export async function executeWebhook("),
      section(discord, "export async function editWebhookMessage("),
    ].join("\n"));
    await put("api.js", `
      export const getNotices = (env, query, { fetchImpl }) => fetchImpl("cafe");
      export const getOfficialNotices = (env, query, { fetchImpl }) => fetchImpl("official");
      export const getStatus = (env, { fetchImpl }) => fetchImpl("live");
    `);
    await put("config.js", `
      export const WEBHOOK_NAME = "unit", LOGO_URL = "";
      export const isOfficialNotice = (row) => row?.source === "official" || row?.menuId === 130;
    `);
    await put("embeds.js", `
      export const liveAlertEmbed = (row) => ({title: row.live.title});
      export const noticeAlertEmbed = (row) => ({title: row.title});
      export const noticeAlertContent = (row) => row.title;
    `);
    await put("broadcast.js", `
      export const mentionPayload = ({ mentionType }) => mentionType === "here"
        ? {content: "@here", allowed_mentions: {parse: ["everyone"]}} : null;
    `);
    await put("format.js", "export const truncate = (s, n) => String(s).slice(0, n);");
    await put("noticeTime.js", "export const noticeTimeLabel = (row) => row.broadcastTime;");
    const setup = section(await read("commands.js"), "function setupNotice(");
    await put("commands.js", `
      import {
        ALERT_TYPES, MENTION_TYPES, SILENT_MODES, getSubscription, saveSubscription, normalizeTypes,
        normalizeSilent, includesOfficialNotices, getBroadcastChannel, saveBroadcastChannel,
      } from "./store.js";
      import { ensureSnapshot, seedOfficialNotices } from "./watch.js";
      import { WEBHOOK_NAME } from "./config.js";
      const normalizeMemberFilter = (s) => s === "전체" ? "" : s;
      const findMember = Boolean, memberName = String, reply = Object, deferred = Object;
      const resolvedRoleName = () => "", fetchGuildOwnerId = async () => "owner";
      const deleteWebhook = async () => {};
      let serial = 0;
      const createChannelWebhook = async () => ({ ok: true, body: { id: "unit-" + ++serial, token: "stub" } });
      const recordInteractionEvent = async ({ env, detail }) => env.history.push(detail);
      const errorEmbed = (error) => ({ error }), setupEmbed = (saved) => ({ saved });
      export ${setup}
    `);
    return {
      ...await importFile("store.js"), ...await importFile("watch.js"),
      ...await importFile("discord.js"), ...await importFile("commands.js"),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
