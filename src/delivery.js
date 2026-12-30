// 스냅샷과 같은 값에 실패 대상만 넣습니다. 토큰·응답 원문은 담지 않습니다.
import { KEY, readSnapshot, writeSnapshot } from "./store.js";

const MAX_ATTEMPTS = 4;
const MINUTE = 60_000;
const MAX_ITEMS = 256;

export function giveUp(job, reason) {
  const { kind, eventId, guildId, channelId, attempts, lastStatus, outcome } = job;
  console.warn("watch_delivery_drop", { kind, eventId, guildId, channelId, attempts, lastStatus, outcome, reason });
}

// Discord POST 이후 일부 put만 실패하면 그 스냅샷을 다음 크론에서 복구합니다.
export async function openSnapshots(kv) {
  const backup = await readSnapshot(kv, KEY.deliveryRecovery);
  const repair = new Set();
  const snapshots = {};
  for (const key of [KEY.notices, KEY.live]) {
    const stored = (await readSnapshot(kv, key)) || {};
    const saved = backup?.[key];
    if (saved && (stored.at || null) === saved.baseAt) {
      snapshots[key] = saved.value;
      repair.add(key);
    } else {
      snapshots[key] = stored;
    }
  }

  async function commit(changes) {
    const failed = {};
    for (const key of [KEY.notices, KEY.live]) {
      if (!changes[key] && !repair.has(key)) continue;
      const value = changes[key] || snapshots[key];
      try {
        await writeSnapshot(kv, key, value);
      } catch {
        const baseAt = repair.has(key) ? backup[key].baseAt : snapshots[key].at || null;
        failed[key] = { baseAt, value };
      }
    }
    if (Object.keys(failed).length) {
      console.warn("watch_snapshot_recovery", Object.keys(failed));
      try {
        await kv.put(KEY.deliveryRecovery, JSON.stringify(failed), { expirationTtl: 86400 });
      } catch {
        throw new Error("watch_snapshot_outcome_unknown");
      }
    } else if (backup) {
      await kv.delete(KEY.deliveryRecovery);
    }
  }

  return { noticeSnapshot: snapshots[KEY.notices], liveSnapshot: snapshots[KEY.live], commit };
}

// 한 번의 크론 안에서 같은 대상은 한 번만 처리합니다. 다음 호출은 새 구독 목록을 사용합니다.
export function deliveryQueue(previous, now, clock, patchCalls) {
  const queued = [];
  const seen = new Set();
  const limited = new Map();
  let budget = Math.max(0, 20 - Math.ceil(patchCalls / 2)); // POST와 서버장 조회에 쓸 여유
  function block(job) {
    const key = job.global ? "*" : job.webhookId;
    limited.set(key, Math.max(limited.get(key) || 0, job.nextAt));
  }
  for (const job of previous) {
    if (job.lastStatus === 429 && job.nextAt > now) block(job);
  }

  function keep(job) {
    if (job.nextAt > job.expiresAt) return giveUp(job, "ttl");
    if (queued.length >= MAX_ITEMS) return giveUp(job, "capacity");
    queued.push(job);
  }

  async function send(job, subscription, deliverTo, pause = false) {
    const id = JSON.stringify([job.kind, job.eventId, job.guildId, job.channelId]);
    if (seen.has(id)) return;
    seen.add(id);
    if (clock() > job.expiresAt) return giveUp(job, "ttl");
    if (!subscription || subscription.webhookId !== job.webhookId) return giveUp(job, "subscription");
    const until = Math.max(limited.get("*") || 0, limited.get(job.webhookId) || 0);
    if (pause || job.nextAt > now || until > now || !budget) {
      return keep(until > job.nextAt ? { ...job, nextAt: until } : job);
    }
    budget -= 1;
    const response = await deliverTo(subscription, job.payload, { kind: job.kind, wait: true });
    if (response?.ok) return response;
    if (response?.dead) return;
    const status = response?.status || 0;
    const attempts = job.attempts + 1;
    const retry = {
      ...job, attempts, lastStatus: status, outcome: status ? "failed" : "unknown",
      global: status === 429 && response.body?.global === true,
    };
    if (status === 429) {
      const delay = response.retryAfterMs > 0 ? Number(response.retryAfterMs) : MINUTE;
      retry.nextAt = clock() + delay;
      block(retry);
    } else if (!status || (status >= 500 && status < 600)) {
      retry.nextAt = clock() + MINUTE * 2 ** (attempts - 1);
    } else {
      return giveUp(retry, "permanent");
    }
    // 응답을 잃은 요청은 다음 실제 POST 한 번만 더 허용합니다.
    if (job.outcome === "unknown") return giveUp(retry, "unknown_limit");
    if (attempts >= MAX_ATTEMPTS) return giveUp(retry, "attempts");
    keep(retry);
  }

  function remaining(kind, dead) {
    return queued.filter((job) => job.kind === kind && !dead.has(`${job.guildId}:${job.channelId}`));
  }
  return { send, remaining };
}
