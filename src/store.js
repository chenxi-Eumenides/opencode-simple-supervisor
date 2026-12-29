// ctx.storage 封装：持久化子代理模型策略（policies）与 watch 规则（watches）
// - 多 location 隔离：按 location 分 key（policies:<locationKey> / watches:<locationKey>），
//   并保留对旧 key（policies / watches）的兼容读取与迁移。
// - 并发变更通过 Promise 队列串行化；每次变更先写 storage 成功后再替换内存快照，避免半写入状态。
import path from "node:path";
import { createHash } from "node:crypto";
import { logError } from "./format.js";

// 旧版全局 key（兼容读取/迁移）
export const POLICY_STORAGE_KEY = "policies";
export const WATCH_STORAGE_KEY = "watches";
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

function sameLocationDirectory(a, b) {
  const na = normalizeLocationDirectory(a);
  const nb = normalizeLocationDirectory(b);
  if (!na || !nb) return false;
  return na === nb;
}

function parseEntries(raw, keyName) {
  // 兼容两种结构：{ version, entries: { key: value } } 或直接 { key: value }
  if (raw == null) return new Map();
  let entries = raw;
  if (isPlainObject(raw) && "entries" in raw) {
    if (isPlainObject(raw.entries)) {
      entries = raw.entries;
    } else {
      console.error(`[opencode-simple-supervisor] storage key "${keyName}" 结构无效，已忽略并使用空状态`);
      return new Map();
    }
  }
  if (!isPlainObject(entries)) {
    console.error(`[opencode-simple-supervisor] storage key "${keyName}" 结构无效，已忽略并使用空状态`);
    return new Map();
  }
  const map = new Map();
  for (const [key, value] of Object.entries(entries)) {
    if (isPlainObject(value)) map.set(key, value);
  }
  return map;
}

function serializeEntries(map) {
  const entries = {};
  for (const [key, value] of map) entries[key] = value;
  return { version: STORE_VERSION, entries };
}

function mergeMaps(baseMap, overrideMap) {
  const merged = new Map(baseMap);
  for (const [key, value] of overrideMap) merged.set(key, value);
  return merged;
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
  const policyStorageKey = getScopedStorageKey(POLICY_STORAGE_KEY, ctxDirectory);
  const watchStorageKey = getScopedStorageKey(WATCH_STORAGE_KEY, ctxDirectory);

  // 本 location 的 entries（写入只写这些）+ 旧全局 key 中兼容继承的 entries（只读）
  let scopedPolicies = new Map();
  let legacyPolicies = new Map();
  let policies = new Map();

  let scopedWatches = new Map();
  let legacyWatches = new Map();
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

  // 从旧全局 key 中删除某个 entry（保留其他 location 的 entries）；用于显式更新/删除同 key 规则
  async function removeKeyFromLegacyStorage(legacyKey, key) {
    try {
      if (!storage || typeof storage.get !== "function") return false;
      const raw = await storage.get(legacyKey);
      const all = parseEntries(raw, legacyKey);
      if (!all.has(key)) return false;
      all.delete(key);
      if (all.size === 0 && typeof storage.remove === "function") {
        await storage.remove(legacyKey);
      } else {
        await storage.set(legacyKey, serializeEntries(all));
      }
      return true;
    } catch (err) {
      logError(ctx, `更新旧 storage key "${legacyKey}" 失败:`, err);
      return false;
    }
  }

  function refreshMerged() {
    policies = mergeMaps(legacyPolicies, scopedPolicies);
    watches = mergeMaps(legacyWatches, scopedWatches);
  }

  async function load() {
    // 1) 本 location 的 policies
    try {
      const rawScopedPolicies = await storage?.get?.(policyStorageKey);
      scopedPolicies = parseEntries(rawScopedPolicies, policyStorageKey);
    } catch (err) {
      logError(ctx, `读取 storage "${policyStorageKey}" 失败，使用空策略:`, err);
      scopedPolicies = new Map();
    }
    // 2) 旧全局 policies（兼容读取，不改写）
    try {
      const rawLegacyPolicies = await storage?.get?.(POLICY_STORAGE_KEY);
      legacyPolicies = parseEntries(rawLegacyPolicies, POLICY_STORAGE_KEY);
    } catch (err) {
      logError(ctx, `读取 storage "${POLICY_STORAGE_KEY}" 失败，忽略旧策略:`, err);
      legacyPolicies = new Map();
    }

    // 3) 本 location 的 watches
    try {
      const rawScopedWatches = await storage?.get?.(watchStorageKey);
      scopedWatches = parseEntries(rawScopedWatches, watchStorageKey);
    } catch (err) {
      logError(ctx, `读取 storage "${watchStorageKey}" 失败，使用空 watch 规则:`, err);
      scopedWatches = new Map();
    }
    // 4) 旧全局 watches：按 supervisor_directory 归属当前 location 的条目迁移到本 location；
    //    无 supervisor_directory 的旧规则保留为兼容继承（只读，不复制到各 location 的 key）。
    const inheritedLegacyWatches = new Map();
    try {
      const rawLegacyWatches = await storage?.get?.(WATCH_STORAGE_KEY);
      const allLegacyWatches = parseEntries(rawLegacyWatches, WATCH_STORAGE_KEY);
      const toMigrate = new Map();
      for (const [key, rule] of allLegacyWatches) {
        const ruleDir =
          typeof rule.supervisor_directory === "string" ? rule.supervisor_directory.trim() : "";
        if (!ruleDir) {
          // 旧规则无 location：兼容所有 location（不在写入时复制，避免多份双通知）
          inheritedLegacyWatches.set(key, rule);
        } else if (sameLocationDirectory(ruleDir, ctxDirectory)) {
          toMigrate.set(key, rule);
        }
      }
      if (toMigrate.size > 0) {
        const nextScoped = new Map(scopedWatches);
        const migratedKeys = [];
        for (const [key, rule] of toMigrate) {
          if (!nextScoped.has(key)) {
            nextScoped.set(key, rule);
            migratedKeys.push(key);
          }
        }
        if (migratedKeys.length > 0) {
          try {
            await persist(watchStorageKey, nextScoped);
            scopedWatches = nextScoped;
            // 迁移成功后从旧 key 移除已迁移项（保留其他 location 与 null 旧规则）
            try {
              if (storage && typeof storage.get === "function") {
                const latestRaw = await storage.get(WATCH_STORAGE_KEY);
                const latestAll = parseEntries(latestRaw, WATCH_STORAGE_KEY);
                let removedAny = false;
                for (const key of migratedKeys) {
                  if (latestAll.delete(key)) removedAny = true;
                }
                if (removedAny) {
                  if (latestAll.size === 0 && typeof storage.remove === "function") {
                    await storage.remove(WATCH_STORAGE_KEY);
                  } else {
                    await storage.set(WATCH_STORAGE_KEY, serializeEntries(latestAll));
                  }
                }
              }
            } catch (err) {
              logError(ctx, `清理旧 watch key 中已迁移项失败（旧项仍兼容读取）:`, err);
            }
          } catch (err) {
            // 迁移写失败：保留在 legacyWatches 里保证规则可用，不阻塞启动
            logError(ctx, `迁移旧 watch 规则到 "${watchStorageKey}" 失败，暂按旧 key 使用:`, err);
            for (const key of migratedKeys) {
              if (!scopedWatches.has(key)) inheritedLegacyWatches.set(key, toMigrate.get(key));
            }
          }
        }
      }
    } catch (err) {
      logError(ctx, `读取 storage "${WATCH_STORAGE_KEY}" 失败，忽略旧 watch 规则:`, err);
    }
    legacyWatches = inheritedLegacyWatches;
    refreshMerged();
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
      const next = new Map(scopedPolicies);
      next.set(key, entry);
      await persist(policyStorageKey, next);
      scopedPolicies = next;
      // 本 location 显式覆盖了旧全局同 key 策略：清理旧 key 同项（保留其他项）
      legacyPolicies.delete(key);
      await removeKeyFromLegacyStorage(POLICY_STORAGE_KEY, key);
      refreshMerged();
      return { ...entry, session_id: sessionID, subagent: normalizedSubagent };
    });
  }

  function deletePolicy(sessionID, subagentKey) {
    const normalizedSubagent = String(subagentKey ?? "").trim().toLowerCase();
    const key = policyKey(sessionID, normalizedSubagent);
    return enqueue(async () => {
      const hadScoped = scopedPolicies.has(key);
      const hadLegacy = legacyPolicies.has(key);
      let removed = false;
      if (hadScoped) {
        const next = new Map(scopedPolicies);
        next.delete(key);
        await persist(policyStorageKey, next);
        scopedPolicies = next;
        removed = true;
      }
      legacyPolicies.delete(key);
      if (await removeKeyFromLegacyStorage(POLICY_STORAGE_KEY, key)) removed = true;
      refreshMerged();
      return removed;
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
   * patch: { events?: string[], interval_minutes?: number|null, supervisor_directory?: string|null }
   */
  function setWatchRules(supervisorSessionID, targetSessionIDs, patch = {}) {
    return enqueue(async () => {
      const next = new Map(scopedWatches);
      const now = new Date().toISOString();
      const updated = [];
      const touchedKeys = [];
      for (const targetSessionID of targetSessionIDs) {
        if (!targetSessionID || targetSessionID === supervisorSessionID) continue;
        const key = watchKey(supervisorSessionID, targetSessionID);
        // prev 从合并视图取（兼容继承旧规则）
        const prev = watches.get(key) || null;
        const events =
          patch.events !== undefined ? [...patch.events] : [...(prev?.events || [])];
        const interval =
          patch.interval_minutes !== undefined
            ? patch.interval_minutes
            : prev?.interval_minutes ?? null;
        // 记录规则所属的 supervisor location，避免多 location 插件实例重复通知
        let supervisorDirectory =
          patch.supervisor_directory !== undefined
            ? patch.supervisor_directory
            : prev?.supervisor_directory ?? null;
        if (typeof supervisorDirectory !== "string" || supervisorDirectory.trim() === "") {
          supervisorDirectory = null;
        } else {
          supervisorDirectory = supervisorDirectory.trim();
        }
        const entry = {
          supervisor_session_id: supervisorSessionID,
          target_session_id: targetSessionID,
          events,
          interval_minutes: interval,
          supervisor_directory: supervisorDirectory,
          updated_at: now,
        };
        next.set(key, entry);
        updated.push({ ...entry, events: [...entry.events] });
        touchedKeys.push(key);
      }
      await persist(watchStorageKey, next);
      scopedWatches = next;
      // 本 location 显式更新了这些规则：清理旧全局 key 中同 key 项（保留其他项）
      for (const key of touchedKeys) {
        legacyWatches.delete(key);
        await removeKeyFromLegacyStorage(WATCH_STORAGE_KEY, key);
      }
      refreshMerged();
      return updated;
    });
  }

  // 只删除指定 supervisor 名下的目标规则；其他 supervisor / 其他 location 的规则保留
  function removeWatchRules(supervisorSessionID, targetSessionIDs) {
    return enqueue(async () => {
      const next = new Map(scopedWatches);
      const removed = [];
      const removedKeys = [];
      for (const targetSessionID of targetSessionIDs) {
        const key = watchKey(supervisorSessionID, targetSessionID);
        let existed = false;
        if (next.delete(key)) {
          existed = true;
        }
        if (legacyWatches.has(key)) {
          legacyWatches.delete(key);
          existed = true;
        }
        if (existed) {
          removed.push({
            supervisor_session_id: supervisorSessionID,
            target_session_id: targetSessionID,
          });
          removedKeys.push(key);
        }
      }
      if (removed.length > 0) {
        await persist(watchStorageKey, next);
        scopedWatches = next;
        for (const key of removedKeys) {
          await removeKeyFromLegacyStorage(WATCH_STORAGE_KEY, key);
        }
        refreshMerged();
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
      legacyPolicies: POLICY_STORAGE_KEY,
      legacyWatches: WATCH_STORAGE_KEY,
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
