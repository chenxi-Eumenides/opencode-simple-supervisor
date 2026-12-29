// ctx.storage 封装：持久化子代理模型策略（policies）与 watch 规则（watches）
// - 多 location 隔离：只读写本 location 的 scoped key（policies:<locationKey> / watches:<locationKey>）。
// - 并发变更通过 Promise 队列串行化；每次变更先写 storage 成功后再替换内存快照，避免半写入状态。
import path from "node:path";
import { createHash } from "node:crypto";
import { logError } from "./format.js";

const POLICY_STORAGE_BASE = "policies";
const WATCH_STORAGE_BASE = "watches";
const STORE_VERSION = 1;

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

export function normalizeLocationDirectory(directory) {
  if (typeof directory !== "string" || directory.trim() === "") return null;
  const trimmed = directory.trim();
  try {
    return path.resolve(trimmed);
  } catch {
    return trimmed;
  }
}

export function getLocationKey(directory) {
  const normalized = normalizeLocationDirectory(directory);
  if (!normalized) return "default";
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export function getScopedStorageKey(baseKey, directory) {
  return `${baseKey}:${getLocationKey(directory)}`;
}

// 仅接受持久化结构 { version?, entries: { key: value } }；无效结构报错并使用空状态
function parseEntries(raw, keyName) {
  if (raw == null) return new Map();
  if (!isPlainObject(raw) || !isPlainObject(raw.entries)) {
    console.error(`[opencode-simple-supervisor] storage key "${keyName}" 结构无效，已忽略并使用空状态`);
    return new Map();
  }
  const map = new Map();
  for (const [key, value] of Object.entries(raw.entries)) {
    if (isPlainObject(value)) map.set(key, value);
  }
  return map;
}

function serializeEntries(map) {
  const entries = {};
  for (const [key, value] of map) entries[key] = value;
  return { version: STORE_VERSION, entries };
}

function policyKey(sessionID, subagentKey) {
  return `${sessionID}|${subagentKey}`;
}

function watchKey(supervisorSessionID, targetSessionID) {
  return `${supervisorSessionID}|${targetSessionID}`;
}

export function createStore(ctx) {
  const storage = ctx?.storage;
  const ctxDirectory = ctx?.location?.directory ?? null;
  const policyStorageKey = getScopedStorageKey(POLICY_STORAGE_BASE, ctxDirectory);
  const watchStorageKey = getScopedStorageKey(WATCH_STORAGE_BASE, ctxDirectory);

  // 本 location 的唯一状态映射（读取/写入只针对 scoped key）
  let policies = new Map();
  let watches = new Map();

  let loaded = false;
  let writeQueue = Promise.resolve();

  // 将所有写操作串行化；无论前一个操作成功与否都继续执行下一个
  function enqueue(task) {
    const run = writeQueue.then(task, task);
    writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async function persist(keyName, map) {
    if (!storage || typeof storage.set !== "function") {
      throw new Error("ctx.storage 不可用，无法持久化 supervisor 数据");
    }
    await storage.set(keyName, serializeEntries(map));
  }

  async function load() {
    try {
      const rawPolicies = await storage?.get?.(policyStorageKey);
      policies = parseEntries(rawPolicies, policyStorageKey);
    } catch (err) {
      logError(ctx, `读取 storage "${policyStorageKey}" 失败，使用空策略:`, err);
      policies = new Map();
    }
    try {
      const rawWatches = await storage?.get?.(watchStorageKey);
      watches = parseEntries(rawWatches, watchStorageKey);
    } catch (err) {
      logError(ctx, `读取 storage "${watchStorageKey}" 失败，使用空 watch 规则:`, err);
      watches = new Map();
    }
    loaded = true;
    return getStateSnapshot();
  }

  function getStateSnapshot() {
    return {
      policies: Array.from(policies.values()).map((v) => ({ ...v })),
      watches: Array.from(watches.values()).map((v) => ({ ...v })),
    };
  }

  /* ------------------------------ policies ------------------------------ */

  function getPolicy(sessionID, subagentKey) {
    const key = policyKey(sessionID, String(subagentKey ?? "").trim().toLowerCase());
    const entry = policies.get(key);
    return entry ? { ...entry } : null;
  }

  function listPolicies(sessionID) {
    const out = [];
    for (const [key, value] of policies) {
      const idx = key.indexOf("|");
      if (idx === -1) continue;
      const sid = key.slice(0, idx);
      if (sid !== sessionID) continue;
      out.push({ session_id: sid, subagent: key.slice(idx + 1), ...value });
    }
    return out;
  }

  function setPolicy(sessionID, subagentKey, modelRef, setBy) {
    const normalizedSubagent = String(subagentKey ?? "").trim().toLowerCase();
    const key = policyKey(sessionID, normalizedSubagent);
    const entry = {
      providerID: modelRef.providerID,
      id: modelRef.id,
      ...(modelRef.variant ? { variant: modelRef.variant } : {}),
      set_by: setBy ?? null,
      updated_at: new Date().toISOString(),
    };
    return enqueue(async () => {
      const next = new Map(policies);
      next.set(key, entry);
      await persist(policyStorageKey, next);
      policies = next;
      return { ...entry, session_id: sessionID, subagent: normalizedSubagent };
    });
  }

  function deletePolicy(sessionID, subagentKey) {
    const normalizedSubagent = String(subagentKey ?? "").trim().toLowerCase();
    const key = policyKey(sessionID, normalizedSubagent);
    return enqueue(async () => {
      if (!policies.has(key)) return false;
      const next = new Map(policies);
      next.delete(key);
      await persist(policyStorageKey, next);
      policies = next;
      return true;
    });
  }

  /* ------------------------------- watches ------------------------------ */

  function listWatches() {
    return Array.from(watches.values()).map((v) => ({ ...v, events: [...(v.events || [])] }));
  }

  function listWatchesForSupervisor(supervisorSessionID) {
    return listWatches().filter((r) => r.supervisor_session_id === supervisorSessionID);
  }

  function listWatchesForTarget(targetSessionID) {
    return listWatches().filter((r) => r.target_session_id === targetSessionID);
  }

  function getWatch(supervisorSessionID, targetSessionID) {
    const entry = watches.get(watchKey(supervisorSessionID, targetSessionID));
    return entry ? { ...entry, events: [...(entry.events || [])] } : null;
  }

  /**
   * 更新规则（未提供的字段保留已有值；新规则保持空/无周期）。
   * patch: { events?: string[], interval_minutes?: number|null }
   */
  function setWatchRules(supervisorSessionID, targetSessionIDs, patch = {}) {
    return enqueue(async () => {
      const next = new Map(watches);
      const now = new Date().toISOString();
      const updated = [];
      for (const targetSessionID of targetSessionIDs) {
        if (!targetSessionID || targetSessionID === supervisorSessionID) continue;
        const key = watchKey(supervisorSessionID, targetSessionID);
        const prev = watches.get(key) || null;
        const events =
          patch.events !== undefined ? [...patch.events] : [...(prev?.events || [])];
        const interval =
          patch.interval_minutes !== undefined
            ? patch.interval_minutes
            : prev?.interval_minutes ?? null;
        const entry = {
          supervisor_session_id: supervisorSessionID,
          target_session_id: targetSessionID,
          events,
          interval_minutes: interval,
          updated_at: now,
        };
        next.set(key, entry);
        updated.push({ ...entry, events: [...entry.events] });
      }
      await persist(watchStorageKey, next);
      watches = next;
      return updated;
    });
  }

  // 只删除指定 supervisor 名下的目标规则；其他 supervisor 的规则保留
  function removeWatchRules(supervisorSessionID, targetSessionIDs) {
    return enqueue(async () => {
      const next = new Map(watches);
      const removed = [];
      for (const targetSessionID of targetSessionIDs) {
        const key = watchKey(supervisorSessionID, targetSessionID);
        if (next.delete(key)) {
          removed.push({
            supervisor_session_id: supervisorSessionID,
            target_session_id: targetSessionID,
          });
        }
      }
      if (removed.length > 0) {
        await persist(watchStorageKey, next);
        watches = next;
      }
      return removed;
    });
  }

  return {
    load,
    isLoaded: () => loaded,
    getStateSnapshot,
    // 调试/测试：当前 location 使用的 storage key
    storageKeys: () => ({
      policies: policyStorageKey,
      watches: watchStorageKey,
    }),
    // policies
    getPolicy,
    listPolicies,
    setPolicy,
    deletePolicy,
    // watches
    listWatches,
    listWatchesForSupervisor,
    listWatchesForTarget,
    getWatch,
    setWatchRules,
    removeWatchRules,
  };
}
