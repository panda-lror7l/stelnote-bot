// 디스코드 쪽과 주고받는 부분 — 외부 패키지 없이 Web Crypto 와 fetch 만 씁니다.
//   * 요청 서명(Ed25519) 검증
//   * 상호작용 응답 만들기(퐁·지금 답·생각 중)
//   * 채널 웹훅 만들기·지우기·보내기, 늦게 답 붙이기

const encoder = new TextEncoder();
export const API_BASE = "https://discord.com/api/v10";

export const InteractionType = { PING: 1, APPLICATION_COMMAND: 2, MESSAGE_COMPONENT: 3, MODAL_SUBMIT: 5 };
export const ResponseType = {
  PONG: 1,
  CHANNEL_MESSAGE_WITH_SOURCE: 4,
  DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE: 5,
  UPDATE_MESSAGE: 7,
  MODAL: 9,
};
// 버튼·모달 컴포넌트 종류
export const ComponentType = {
  ACTION_ROW: 1,
  BUTTON: 2,
  TEXT_INPUT: 4,
};
export const ButtonStyle = { PRIMARY: 1, SECONDARY: 2, SUCCESS: 3, DANGER: 4, LINK: 5 };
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
export function reply({ content = "", embeds = [], components = [], ephemeral = false } = {}) {
  const data = { content: String(content || "").slice(0, 2000), allowed_mentions: { parse: [] } };
  if (embeds.length) data.embeds = embeds.slice(0, 10);
  if (components.length) data.components = components.slice(0, 5);
  if (ephemeral) data.flags = EPHEMERAL;
  return { type: ResponseType.CHANNEL_MESSAGE_WITH_SOURCE, data };
}

/** 이미 보여 준 메시지를 이 내용으로 바꿉니다(버튼·선택 상자 상호작용 응답). */
export function updateMessage({ content = "", embeds = [], components = [] } = {}) {
  const data = { allowed_mentions: { parse: [] } };
  if (content) data.content = String(content).slice(0, 2000);
  if (embeds.length) data.embeds = embeds.slice(0, 10);
  if (components.length) data.components = components.slice(0, 5);
  return { type: ResponseType.UPDATE_MESSAGE, data };
}

/** 링크 버튼 한 줄 — 누르면 바로 그 주소가 열립니다. */
export function linkButtonRow({ label, url } = {}) {
  return {
    type: ComponentType.ACTION_ROW,
    components: [
      {
        type: ComponentType.BUTTON,
        style: ButtonStyle.LINK,
        url: String(url || ""),
        label: String(label || "").slice(0, 80),
      },
    ],
  };
}

/** 모달 띄우기 — 버튼·선택에서 이어지는 입력 창. */
export function modal({ customId, title, components = [] }) {
  return {
    type: ResponseType.MODAL,
    data: {
      custom_id: String(customId || "").slice(0, 100),
      title: String(title || "").slice(0, 45),
      components: components.slice(0, 5),
    },
  };
}

/** 모달 안의 한 줄 입력. */
export function textInput({
  customId,
  label,
  style = 2,
  required = true,
  minLength = 1,
  maxLength = 1000,
  placeholder = "",
  value = "",
} = {}) {
  const input = {
    type: ComponentType.TEXT_INPUT,
    custom_id: String(customId || "").slice(0, 100),
    label: String(label || "").slice(0, 45),
    style,
    required: Boolean(required),
    min_length: minLength,
    max_length: maxLength,
  };
  if (placeholder) input.placeholder = String(placeholder).slice(0, 100);
  if (value) input.value = String(value).slice(0, maxLength);
  return { type: ComponentType.ACTION_ROW, components: [input] };
}

/** 모달로 받은 값을 custom_id 로 꺼냅니다. */
export function readModalValue(interaction, customId) {
  const rows = (interaction && interaction.data && interaction.data.components) || [];
  for (const row of rows) {
    for (const component of (row && row.components) || []) {
      if (component && component.custom_id === customId) return String(component.value || "");
    }
  }
  return "";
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

/** 채널에 있는 웹훅 목록을 읽습니다. Manage Webhooks 권한이 필요합니다. */
export async function listChannelWebhooks({ channelId, botToken, fetchImpl = fetch }) {
  const response = await fetchImpl(`${API_BASE}/channels/${channelId}/webhooks`, {
    method: "GET",
    headers: authHeaders(botToken),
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

/** 웹훅으로 알림을 쏩니다. wait=true 면 디스코드가 보낸 메시지(id 포함)를 돌려줍니다. */
export async function executeWebhook({ webhookId, webhookToken, payload, fetchImpl = fetch, wait = false }) {
  const response = await fetchImpl(`${API_BASE}/webhooks/${webhookId}/${webhookToken}${wait ? "?wait=true" : ""}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  let messageId = null;
  if (response?.status === 429) {
    let data;
    try {
      data = await response.json();
    } catch {
      // 프록시가 JSON 대신 빈 응답을 보낼 수 있어 헤더도 확인합니다.
    }
    const header = (name) => response.headers?.get?.(name);
    const seconds = [header("Retry-After"), data?.retry_after]
      .filter((value) => typeof value === "number" || (typeof value === "string" && value.trim()))
      .map(Number).filter((n) => Number.isFinite(n) && n > 0);
    const retryAfterMs = seconds.length ? Math.ceil(Math.max(...seconds) * 1000) : null;
    const global = data?.global === true || header("X-RateLimit-Global") === "true" || header("X-RateLimit-Scope") === "global";
    return { ok: false, status: 429, messageId, retryAfterMs, body: { global } };
  }
  if (wait && response && response.ok) {
    try {
      const body = await response.json();
      if (body && body.id) messageId = String(body.id);
    } catch {
      messageId = null;
    }
  }
  return { ok: Boolean(response && response.ok), status: response ? response.status : 0, messageId };
}

/** 웹훅으로 보낸 메시지를 고칩니다(방송 시간이 늦게 잡혔을 때 제목을 채워 넣는 용도). */
export async function editWebhookMessage({ webhookId, webhookToken, messageId, payload, fetchImpl = fetch }) {
  if (!webhookId || !webhookToken || !messageId) return { ok: false, status: 0 };
  const response = await fetchImpl(
    `${API_BASE}/webhooks/${webhookId}/${webhookToken}/messages/${messageId}`,
    {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }
  );
  return { ok: Boolean(response && response.ok), status: response ? response.status : 0 };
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
    // 남아 있던 버튼을 지우려면 빈 배열을 보내야 합니다.
    components: (payload && Array.isArray(payload.components) && payload.components) || [],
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
