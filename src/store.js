// ctx.storage 封装：持久化子代理模型策略（policies）与内部自动通知归属表（watches）
// - 多 location 隔离：只读写本 location 的 scoped key（policies:<locationKey> / watches:<locationKey>）。
// - watches 仅记录“哪些 supervisor 自动追踪哪些目标会话”，通知事件固定由 watch.js 处理。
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

function normalizeTargetList(targetSessionIDs) {
  const list = Array.isArray(targetSessionIDs) ? targetSessionIDs : [targetSessionIDs];
  const out = [];
  for (const value of list) {
    if (typeof value !== "string") continue;
    const trimmed = value.trim();
    if (!trimmed || out.includes(trimmed)) continue;
    out.push(trimmed);
  }
  return out;
}

// 将持久化/内存中的 watch 条目规范为内部追踪记录（去掉旧 events/interval/supervisor_directory 等字段）
function normalizeWatchRecord(value, key = "") {
  if (!isPlainObject(value)) return null;
  const [keySup, keyTarget] = key.split("|");
  const sup =
    typeof value.supervisor_session_id === "string" && value.supervisor_session_id.trim()
      ? value.supervisor_session_id.trim()
      : typeof keySup === "string" && keySup.trim()
        ? keySup.trim()
        : "";
  const target =
    typeof value.target_session_id === "string" && value.target_session_id.trim()
      ? value.target_session_id.trim()
      : typeof keyTarget === "string" && keyTarget.trim()
        ? keyTarget.trim()
        : "";
  if (!sup || !target || sup === target) return null;
  return {
    supervisor_session_id: sup,
    target_session_id: target,
    updated_at: typeof value.updated_at === "string" ? value.updated_at : null,
  };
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
      const parsedWatches = parseEntries(rawWatches, watchStorageKey);
      const normalized = new Map();
      for (const [key, value] of parsedWatches) {
        const rec = normalizeWatchRecord(value, key);
        if (rec) normalized.set(watchKey(rec.supervisor_session_id, rec.target_session_id), rec);
      }
      watches = normalized;
    } catch (err) {
      logError(ctx, `读取 storage "${watchStorageKey}" 失败，使用空通知归属表:`, err);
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

  /* --------------------- watches：内部自动通知归属表 --------------------- */

  function listWatches() {
    return Array.from(watches.values()).map((v) => ({ ...v }));
  }

  function listWatchesForSupervisor(supervisorSessionID) {
    return listWatches().filter((r) => r.supervisor_session_id === supervisorSessionID);
  }

  function listWatchesForTarget(targetSessionID) {
    return listWatches().filter((r) => r.target_session_id === targetSessionID);
  }

  function getWatch(supervisorSessionID, targetSessionID) {
    const entry = watches.get(watchKey(supervisorSessionID, targetSessionID));
    return entry ? { ...entry } : null;
  }

  /**
   * 幂等追加本 supervisor 对目标会话的自动追踪（不覆盖、不重复）。
   * 返回 { added: string[], existing: string[], rules: Rule[] }；
   * rules 为该 supervisor 当前全部追踪条目（{ supervisor_session_id, target_session_id, updated_at }）。
   */
  function trackTargets(supervisorSessionID, targetSessionIDs) {
    const sup =
      typeof supervisorSessionID === "string" ? supervisorSessionID.trim() : "";
    return enqueue(async () => {
      const added = [];
      const existing = [];
      if (!sup) return { added, existing, rules: [] };
      const next = new Map(watches);
      const now = new Date().toISOString();
      for (const target of normalizeTargetList(targetSessionIDs)) {
        if (target === sup) continue;
        const key = watchKey(sup, target);
        if (next.has(key)) {
          existing.push(target);
          continue;
        }
        next.set(key, {
          supervisor_session_id: sup,
          target_session_id: target,
          updated_at: now,
        });
        added.push(target);
      }
      if (added.length > 0) {
        await persist(watchStorageKey, next);
        watches = next;
      }
      const rules = Array.from(watches.values())
        .filter((r) => r.supervisor_session_id === sup)
        .map((r) => ({ ...r }));
      return { added, existing, rules };
    });
  }

  // 只删除指定 supervisor 名下的目标追踪；其他 supervisor 的规则保留
  function removeWatchRules(supervisorSessionID, targetSessionIDs) {
    const sup = typeof supervisorSessionID === "string" ? supervisorSessionID.trim() : "";
    return enqueue(async () => {
      const removed = [];
      if (!sup) return removed;
      const next = new Map(watches);
      for (const target of normalizeTargetList(targetSessionIDs)) {
        const key = watchKey(sup, target);
        if (next.delete(key)) {
          removed.push({
            supervisor_session_id: sup,
            target_session_id: target,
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
    // watches（内部自动通知归属表）
    listWatches,
    listWatchesForSupervisor,
    listWatchesForTarget,
    getWatch,
    trackTargets,
    removeWatchRules,
  };
}
