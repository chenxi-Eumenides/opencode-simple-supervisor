// opt-in watch：事件通知与周期反馈（默认无任何规则 → 无 timer）
import path from "node:path";
import {
  log,
  logError,
  formatWatchEventMessage,
  formatPeriodicWatchMessage,
} from "./format.js";

/**
 * 判断规则是否属于当前插件实例所在的 location。
 * 多 location 共享同一 ctx.storage 与事件流时，只有 supervisor 会话所在 location 的实例处理该规则，
 * 避免同一事件从多个实例各发一条通知。
 * - 规则缺少 supervisor_directory（旧规则）或 ctx 缺少 location.directory 时按兼容处理返回 true；
 * - 两者都存在时用 path.resolve 规范化后比较。
 */
export function ruleBelongsToLocation(ctx, rule) {
  const ruleDir = rule?.supervisor_directory;
  const ctxDir = ctx?.location?.directory;
  if (typeof ruleDir !== "string" || ruleDir.trim() === "") return true;
  if (typeof ctxDir !== "string" || ctxDir.trim() === "") return true;
  return path.resolve(ruleDir.trim()) === path.resolve(ctxDir.trim());
}

function ruleKey(supervisorSessionID, targetSessionID) {
  return `${supervisorSessionID}|${targetSessionID}`;
}

function keyMatchesTarget(key, targetSessionID) {
  const idx = key.indexOf("|");
  if (idx === -1) return false;
  return key.slice(idx + 1) === targetSessionID;
}

function keyMatchesSupervisor(key, supervisorSessionID) {
  const idx = key.indexOf("|");
  if (idx === -1) return false;
  return key.slice(0, idx) === supervisorSessionID;
}

export function createWatchManager(ctx, { store, stateApi }) {
  let disposed = false;
  const timers = new Map(); // key -> { supervisorID, targetID, timer, intervalMinutes }
  const notifiedSettled = new Set(); // key：本轮 settled 已通知
  const notifiedPermission = new Set(); // key：本轮 permission-waiting 已通知（去重）

  function clearTimer(key) {
    const entry = timers.get(key);
    if (entry?.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {
        // ignore
      }
    }
    timers.delete(key);
  }

  async function sendToSupervisor(supervisorSessionID, text, metadata = {}) {
    await ctx.session.synthetic({
      sessionID: supervisorSessionID,
      text,
      delivery: "queue",
      metadata: { source: "opencode-simple-supervisor", ...metadata },
    });
  }

  /* ----------------------------- 周期反馈 ------------------------------ */

  function scheduleRule(rule) {
    if (disposed) return;
    if (!rule || rule.supervisor_session_id === rule.target_session_id) return;
    if (!ruleBelongsToLocation(ctx, rule)) return;
    const key = ruleKey(rule.supervisor_session_id, rule.target_session_id);
    clearTimer(key);
    const supervisorID = rule.supervisor_session_id;
    const targetID = rule.target_session_id;
    const intervalMinutes = Number(rule.interval_minutes);
    if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0) return;

    const delayMs = Math.max(1, Math.round(intervalMinutes * 60000));
    const entry = { supervisorID, targetID, timer: null, intervalMinutes };
    timers.set(key, entry);

    const run = async () => {
      if (disposed) return;
      const current = timers.get(key);
      if (!current) return;
      current.timer = null;
      try {
        const liveRule = store.getWatch(supervisorID, targetID);
        if (!liveRule || !(Number(liveRule.interval_minutes) > 0) || !ruleBelongsToLocation(ctx, liveRule)) {
          timers.delete(key);
          return;
        }
        const details = await stateApi.getStatusDetails(targetID, {
          includeOutput: true,
          includeDescendants: false,
        });
        const text = formatPeriodicWatchMessage({ targetDetails: details });
        await sendToSupervisor(supervisorID, text, {
          kind: "watch-periodic",
          targetSessionID: targetID,
        });
      } catch (err) {
        logError(ctx, `watch 周期检查失败 supervisor=${supervisorID} target=${targetID}:`, err);
      }

      if (disposed) return;
      const still = timers.get(key);
      if (!still) return;
      const liveRule = store.getWatch(supervisorID, targetID);
      if (!liveRule || !(Number(liveRule.interval_minutes) > 0) || !ruleBelongsToLocation(ctx, liveRule)) {
        timers.delete(key);
        return;
      }
      const nextDelay = Math.max(1, Math.round(Number(liveRule.interval_minutes) * 60000));
      const nextTimer = setTimeout(run, nextDelay);
      if (nextTimer && typeof nextTimer.unref === "function") nextTimer.unref();
      still.timer = nextTimer;
    };

    const timer = setTimeout(run, delayMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    entry.timer = timer;
  }

  function syncTimers() {
    const existingKeys = Array.from(timers.keys());
    for (const key of existingKeys) clearTimer(key);
    if (disposed) return;
    const rules = store.listWatches();
    for (const rule of rules) {
      if (!ruleBelongsToLocation(ctx, rule)) continue;
      if (Number(rule.interval_minutes) > 0) scheduleRule(rule);
    }
  }

  /* ----------------------------- 事件通知 ------------------------------ */

  async function notifyEvent(eventName, targetSessionID, extra = {}) {
    if (!targetSessionID) return;
    const rules = store
      .listWatchesForTarget(targetSessionID)
      .filter(
        (r) =>
          ruleBelongsToLocation(ctx, r) &&
          r.supervisor_session_id !== targetSessionID &&
          Array.isArray(r.events) &&
          r.events.includes(eventName),
      );
    if (rules.length === 0) return;

    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `watch 读取目标会话状态失败 ${targetSessionID}:`, err);
      details = {
        sessionID: targetSessionID,
        title: stateApi.peekSession?.(targetSessionID)?.title || "(无标题)",
        state: eventName === "permission-waiting" ? "permission-waiting" : extra.state || eventName,
        outcome: extra.outcome ?? null,
      };
    }

    for (const rule of rules) {
      const key = ruleKey(rule.supervisor_session_id, targetSessionID);
      if (eventName === "permission-waiting") {
        if (notifiedPermission.has(key)) continue;
        notifiedPermission.add(key);
      }
      const text = formatWatchEventMessage({
        event: eventName,
        targetDetails: details,
        extra: { ...extra, sessionID: targetSessionID },
      });
      try {
        await sendToSupervisor(rule.supervisor_session_id, text, {
          kind: "watch-event",
          event: eventName,
          targetSessionID,
        });
      } catch (err) {
        logError(
          ctx,
          `watch 通知发送失败 supervisor=${rule.supervisor_session_id} target=${targetSessionID} event=${eventName}:`,
          err,
        );
        if (eventName === "permission-waiting") notifiedPermission.delete(key);
      }
    }
  }

  function clearSettledFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesTarget(key, targetSessionID)) notifiedSettled.delete(key);
    }
  }

  function clearPermissionFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedPermission)) {
      if (keyMatchesTarget(key, targetSessionID)) notifiedPermission.delete(key);
    }
  }

  function clearFlagsForSupervisor(supervisorSessionID, targetSessionIDs) {
    const targets = new Set(targetSessionIDs || []);
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesSupervisor(key, supervisorSessionID) && targets.has(key.split("|")[1])) {
        notifiedSettled.delete(key);
      }
    }
    for (const key of Array.from(notifiedPermission)) {
      if (keyMatchesSupervisor(key, supervisorSessionID) && targets.has(key.split("|")[1])) {
        notifiedPermission.delete(key);
      }
    }
  }

  async function handleSessionEvent(_ctxArg, ev, _stateApiArg) {
    if (disposed || !ev || typeof ev !== "object") return;
    const type = typeof ev.type === "string" ? ev.type : "";
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    const target = data.sessionID || data.id;

    if (type === "session.execution.started") {
      if (target) clearSettledFlagsForTarget(target);
      return;
    }
    if (type === "session.status") {
      const status = typeof data.status === "string" ? data.status : data.info?.status;
      if (target && (status === "running" || status === "busy")) {
        clearSettledFlagsForTarget(target);
      }
      return;
    }
    if (type === "session.execution.failed") {
      await notifyEvent("failed", target, { outcome: "failed", state: "failed" });
      return;
    }
    if (type === "session.execution.interrupted") {
      await notifyEvent("interrupted", target, { outcome: "interrupted", state: "interrupted" });
      return;
    }
    if (type === "permission.asked") {
      await notifyEvent("permission-waiting", target, {
        state: "permission-waiting",
        action: typeof data.action === "string" ? data.action : null,
        resources: Array.isArray(data.resources) ? data.resources : [],
      });
      return;
    }
    if (type === "permission.replied") {
      if (target && !stateApi.hasPendingPermissions(target)) {
        clearPermissionFlagsForTarget(target);
      }
      return;
    }
  }

  async function handleSettledCheck(_ctxArg, sessionID, _stateApiArg) {
    if (disposed || !sessionID) return;
    const target = sessionID;
    const rules = store
      .listWatchesForTarget(target)
      .filter(
        (r) =>
          ruleBelongsToLocation(ctx, r) &&
          r.supervisor_session_id !== target &&
          Array.isArray(r.events) &&
          r.events.includes("settled"),
      );
    if (rules.length === 0) return;

    let check;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `watch settled 检查异常 ${target}:`, err);
      return;
    }
    if (!check?.settled) {
      log(ctx, `settled 未满足 ${target}: ${check?.reason || "unknown"}`);
      return;
    }

    let details;
    try {
      details = await stateApi.getStatusDetails(target, {
        includeOutput: true,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `watch 读取已就绪会话详情失败 ${target}:`, err);
      details = {
        sessionID: target,
        title: stateApi.peekSession?.(target)?.title || "(无标题)",
        state: "idle",
        outcome: "succeeded",
        lastOutput: null,
      };
    }

    for (const rule of rules) {
      const key = ruleKey(rule.supervisor_session_id, target);
      if (notifiedSettled.has(key)) continue;
      notifiedSettled.add(key);
      const text = formatWatchEventMessage({
        event: "settled",
        targetDetails: details,
      });
      try {
        await sendToSupervisor(rule.supervisor_session_id, text, {
          kind: "watch-event",
          event: "settled",
          targetSessionID: target,
        });
      } catch (err) {
        logError(
          ctx,
          `watch settled 通知发送失败 supervisor=${rule.supervisor_session_id} target=${target}:`,
          err,
        );
        notifiedSettled.delete(key);
      }
    }
  }

  function dispose() {
    disposed = true;
    for (const key of Array.from(timers.keys())) clearTimer(key);
    timers.clear();
    notifiedSettled.clear();
    notifiedPermission.clear();
  }

  return {
    syncTimers,
    handleSessionEvent,
    handleSettledCheck,
    clearFlagsForSupervisor,
    clearSettledFlagsForTarget,
    dispose,
    // 测试/调试
    _getTimerCount: () => timers.size,
    _getNotifiedState: () => ({
      settled: new Set(notifiedSettled),
      permission: new Set(notifiedPermission),
    }),
  };
}
