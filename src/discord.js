// 디스코드 쪽과 주고받는 부분 — 외부 패키지 없이 Web Crypto 와 fetch 만 씁니다.
//   * 요청 서명(Ed25519) 검증
//   * 상호작용 응답 만들기(퐁·지금 답·생각 중)
//   * 채널 웹훅 만들기·지우기·보내기, 늦게 답 붙이기

const encoder = new TextEncoder();
export const API_BASE = "https://discord.com/api/v10";

export const InteractionType = { PING: 1, APPLICATION_COMMAND: 2 };
export const ResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
};
export const EPHEMERAL = 1 << 6;

export function hexToBytes(hex) {
  const value = String(hex || "").trim();
  if (!/^[0-9a-fA-F]+$/.test(value) || value.length % 2 !== 0) return null;
  const out = new Uint8Array(value.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/**
 * 디스코드가 보낸 요청인지 확인합니다. 서명 대상은 `${timestamp}${body}` 바이트 그대로입니다.
 * @returns {Promise<boolean>}
 */
export async function verifySignature({
  publicKeyHex,
  signatureHex,
  timestamp,
  bodyBytes,
  subtle = globalThis.crypto.subtle,
}) {
  if (!publicKeyHex || !signatureHex || !timestamp) return false;
  const keyBytes = hexToBytes(publicKeyHex);
  const signature = hexToBytes(signatureHex);
  if (!keyBytes || !signature || signature.length !== 64) return false;
  if (!(bodyBytes instanceof Uint8Array)) return false;
  try {
    const key = await subtle.importKey("raw", keyBytes, { name: "Ed25519" }, false, ["verify"]);
    return await subtle.verify(
      { name: "Ed25519" },
      key,
      signature,
      concatBytes(encoder.encode(String(timestamp)), bodyBytes)
    );
  } catch {
    return false;
  }
}

export function pong() {
  return { type: ResponseType.PONG };
}

/** 바로 보여 줄 메시지. */
export function reply({ content = "", embeds = [], ephemeral = false } = {}) {
  const data = { content: String(content || "").slice(0, 2000), allowed_mentions: { parse: [] } };
  if (embeds.length) data.embeds = embeds.slice(0, 10);
  if (ephemeral) data.flags = EPHEMERAL;
  return { type: ResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data };
}

/** "생각 중…" 으로 먼저 답하고 결과는 patchOriginal 로 붙입니다. */
export function deferred({ ephemeral = false } = {}) {
  const data = {};
  if (ephemeral) data.flags = EPHEMERAL;
  return { type: ResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE, data };
}

/** 하위 명령과 옵션을 { sub, options } 로 폅니다. */
export function readCommand(interaction) {
  const data = (interaction && interaction.data) || {};
  const list = Array.isArray(data.options) ? data.options : [];
  const first = list[0];
  const isSubcommand = first && (first.type === 1 || first.type === 2);
  const options = {};
  for (const option of isSubcommand ? first.options || [] : list) {
    if (option && typeof option.name === "string") options[option.name] = option.value;
  }
  return {
    name: String(data.name || ""),
    sub: isSubcommand ? String(first.name || "") : "",
    options,
    resolved: data.resolved || {},
  };
}

function authHeaders(botToken) {
  return { authorization: `Bot ${botToken}`, "content-type": "application/json" };
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/** 채널에 봇 이름의 웹훅을 만듭니다. Manage Webhooks 권한이 필요합니다. */
export async function createChannelWebhook({ channelId, botToken, name, fetchImpl = fetch }) {
  const response = await fetchImpl(`${API_BASE}/channels/${channelId}/webhooks`, {
    method: "POST",
    headers: authHeaders(botToken),
    body: JSON.stringify({ name }),
  });
  const body = await readJson(response);
  return { ok: response.ok, status: response.status, body };
}

/** 웹훅 토큰으로 지웁니다(봇 토큰 없이도 됩니다). 이미 없으면 404. */
export async function deleteWebhook({ webhookId, webhookToken, fetchImpl = fetch }) {
  const response = await fetchImpl(`${API_BASE}/webhooks/${webhookId}/${webhookToken}`, {
    method: "DELETE",
  });
  return { ok: response.ok, status: response.status };
}

/** 웹훅으로 알림을 쏩니다. */
export async function executeWebhook({ webhookId, webhookToken, payload, fetchImpl = fetch }) {
  const response = await fetchImpl(`${API_BASE}/webhooks/${webhookId}/${webhookToken}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return { ok: response.ok, status: response.status };
}

/** 늦게 붙이는 답. 상호작용 토큰으로 부르므로 봇 토큰이 필요 없습니다. */
export async function patchOriginal({
  applicationId,
  interactionToken,
  payload,
  fetchImpl = fetch,
}) {
  if (!applicationId || !interactionToken) return false;
  const body = {
    content: payload && payload.content ? String(payload.content).slice(0, 2000) : "",
    embeds: (payload && payload.embeds) || [],
    allowed_mentions: { parse: [] },
  };
  const response = await fetchImpl(
    `${API_BASE}/webhooks/${applicationId}/${interactionToken}/messages/@original`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }
  );
  return !!response && response.ok;
}
