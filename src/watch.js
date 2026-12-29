// opt-in watch：事件通知与周期反馈（默认无任何规则 → 无 timer）
import path from "node:path";
import {
  log,
  logError,
  formatWatchEventMessage,
  formatPeriodicWatchMessage,
  getPermissionRequestId,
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

function permissionRuleKey(supervisorSessionID, targetSessionID, requestID) {
  return `${supervisorSessionID}|${targetSessionID}|${requestID}`;
}

function scheduledPermissionKey(targetSessionID, requestID) {
  return `${targetSessionID}|${requestID}`;
}

function keyMatchesTarget(key, targetSessionID) {
  // settled key: sup|target；permission key: sup|target|requestID
  return key.split("|")[1] === targetSessionID;
}

function keyMatchesSupervisor(key, supervisorSessionID) {
  return key.split("|")[0] === supervisorSessionID;
}

function extractPermissionRequestId(ev, data, sessionID) {
  return getPermissionRequestId(ev, data, sessionID);
}

// 延迟参数（毫秒/次数）；默认值用于线上，测试可传入较小值加速
const DEFAULT_TIMINGS = {
  settledRetryDelayMs: 800, // settled 复核未通过时的短暂重查延迟
  settledRetryMax: 2, // 最多重查次数（避免每个事件都新定时器）
  permissionDelayMs: 1500, // permission-waiting 延迟确认，过滤瞬时已回复请求
};

export function createWatchManager(ctx, { store, stateApi, timings } = {}) {
  const timing = { ...DEFAULT_TIMINGS, ...(timings || {}) };
  let disposed = false;
  const timers = new Map(); // 周期规则 key -> { supervisorID, targetID, timer, intervalMinutes }
  const notifiedSettled = new Set(); // `${sup}|${target}`：本轮 settled 已通知
  const notifiedPermission = new Set(); // `${sup}|${target}|${requestID}`：该权限请求已通知
  const settledRetryTimers = new Map(); // targetID -> { timer, attempt }
  const scheduledPermissionChecks = new Map(); // `${target}|${requestID}` -> { timer }
  const repliedPermissions = new Set(); // `${target}|${requestID}`：已回复（用于竞态兜底）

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

  function getTargetRules(targetSessionID, eventName) {
    return store
      .listWatchesForTarget(targetSessionID)
      .filter(
        (r) =>
          ruleBelongsToLocation(ctx, r) &&
          r.supervisor_session_id !== targetSessionID &&
          Array.isArray(r.events) &&
          r.events.includes(eventName),
      );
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

  /* ----------------------------- settled 通知 ------------------------------ */

  function clearSettledRetryTimer(targetSessionID) {
    const entry = settledRetryTimers.get(targetSessionID);
    if (!entry) return;
    if (entry.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {
        // ignore
      }
    }
    settledRetryTimers.delete(targetSessionID);
  }

  function scheduleSettledRetry(targetSessionID, nextAttempt) {
    if (disposed) return;
    if (nextAttempt > timing.settledRetryMax) return;
    // 同一 target 已有待执行重查时不重复新建定时器
    if (settledRetryTimers.has(targetSessionID)) return;
    const timer = setTimeout(async () => {
      if (disposed) return;
      if (!settledRetryTimers.has(targetSessionID)) return;
      settledRetryTimers.delete(targetSessionID);
      try {
        await handleSettledCheck(ctx, targetSessionID, stateApi, { retryAttempt: nextAttempt });
      } catch (err) {
        logError(ctx, `watch settled 重查失败 ${targetSessionID}:`, err);
      }
    }, timing.settledRetryDelayMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    settledRetryTimers.set(targetSessionID, { timer, attempt: nextAttempt });
  }

  function clearSettledFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesTarget(key, targetSessionID)) notifiedSettled.delete(key);
    }
  }

  async function handleSettledCheck(_ctxArg, sessionID, _stateApiArg, meta = {}) {
    if (disposed || !sessionID) return;
    const target = sessionID;
    const rules = getTargetRules(target, "settled");
    if (rules.length === 0) {
      clearSettledRetryTimer(target);
      return;
    }

    let check;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `watch settled 检查异常 ${target}:`, err);
      return;
    }
    if (!check?.settled) {
      log(ctx, `settled 未满足 ${target}: ${check?.reason || "unknown"}`);
      const attempt = meta.retryAttempt ?? 0;
      if (attempt < timing.settledRetryMax) scheduleSettledRetry(target, attempt + 1);
      return;
    }

    // 发送前重新读取实时状态：只有当前仍为 idle/outcome=succeeded/settled=true 才发送，
    // 避免“settled 判定后目标又进入 running”的竞态通知。
    let details = null;
    try {
      details = await stateApi.getStatusDetails(target, {
        includeOutput: true,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `watch 读取已就绪会话详情失败 ${target}:`, err);
      details = null;
    }
    const currentlySettled = Boolean(
      details &&
        details.state === "idle" &&
        details.outcome === "succeeded" &&
        details.settled === true,
    );
    if (!currentlySettled) {
      log(
        ctx,
        `watch settled 发送前复核未通过 ${target}: state=${details?.state ?? "unknown"} outcome=${
          details?.outcome ?? "unknown"
        } settled=${details?.settled}`,
      );
      const attempt = meta.retryAttempt ?? 0;
      if (attempt < timing.settledRetryMax) scheduleSettledRetry(target, attempt + 1);
      return;
    }

    clearSettledRetryTimer(target);

    // 等待期间规则可能被关闭/修改，发送前再取最新规则
    const latestRules = getTargetRules(target, "settled");
    for (const rule of latestRules) {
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

  /* -------------------------- permission-waiting 通知 -------------------------- */

  function cancelScheduledPermissionCheck(scheduleKey) {
    const entry = scheduledPermissionChecks.get(scheduleKey);
    if (!entry) return false;
    if (entry.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {
        // ignore
      }
    }
    scheduledPermissionChecks.delete(scheduleKey);
    return true;
  }

  function cancelAllScheduledPermissionsForTarget(targetSessionID) {
    for (const key of Array.from(scheduledPermissionChecks.keys())) {
      if (key.split("|")[0] === targetSessionID) cancelScheduledPermissionCheck(key);
    }
  }

  function removeNotifiedPermissionForRequest(targetSessionID, requestID) {
    const suffix = `|${targetSessionID}|${requestID}`;
    for (const key of Array.from(notifiedPermission)) {
      if (key.endsWith(suffix)) notifiedPermission.delete(key);
    }
  }

  function clearPermissionFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedPermission)) {
      if (keyMatchesTarget(key, targetSessionID)) notifiedPermission.delete(key);
    }
  }

  function hasNotifiedPermissionForRequest(targetSessionID, requestID) {
    const suffix = `|${targetSessionID}|${requestID}`;
    for (const key of notifiedPermission) {
      if (key.endsWith(suffix)) return true;
    }
    return false;
  }

  function isRequestPending(targetSessionID, requestID) {
    if (repliedPermissions.has(scheduledPermissionKey(targetSessionID, requestID))) return false;
    if (typeof stateApi.getPendingPermissionIds === "function") {
      try {
        const ids = stateApi.getPendingPermissionIds(targetSessionID);
        if (Array.isArray(ids)) return ids.includes(requestID);
      } catch (err) {
        logError(ctx, `watch 查询 pending 权限失败 ${targetSessionID}:`, err);
      }
    }
    if (typeof stateApi.hasPendingPermissions === "function") {
      try {
        return Boolean(stateApi.hasPendingPermissions(targetSessionID));
      } catch (err) {
        logError(ctx, `watch 查询 pending 权限失败 ${targetSessionID}:`, err);
        return false;
      }
    }
    // 无法确认是否仍待处理时不通知，避免打扰
    return false;
  }

  async function checkAndNotifyPermission(targetSessionID, requestID, payload = {}) {
    if (disposed) return;
    if (!isRequestPending(targetSessionID, requestID)) return;
    if (getTargetRules(targetSessionID, "permission-waiting").length === 0) return;

    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `watch 读取权限等待会话状态失败 ${targetSessionID}:`, err);
      details = null;
    }

    // 异步等待期间权限可能已被回复/规则可能已关闭，发送前再次确认
    if (disposed || !isRequestPending(targetSessionID, requestID)) return;
    const latestRules = getTargetRules(targetSessionID, "permission-waiting");
    if (latestRules.length === 0) return;

    const baseDetails = details || {};
    const targetDetails = {
      ...baseDetails,
      sessionID: targetSessionID,
      title:
        baseDetails.title ||
        stateApi.peekSession?.(targetSessionID)?.title ||
        "(无标题)",
      state: "permission-waiting",
    };
    const extra = {
      sessionID: targetSessionID,
      state: "permission-waiting",
      action: typeof payload.action === "string" ? payload.action : null,
      resources: Array.isArray(payload.resources) ? payload.resources : [],
      requestID,
    };

    for (const rule of latestRules) {
      const key = permissionRuleKey(rule.supervisor_session_id, targetSessionID, requestID);
      if (notifiedPermission.has(key)) continue;
      notifiedPermission.add(key);
      const text = formatWatchEventMessage({
        event: "permission-waiting",
        targetDetails,
        extra,
      });
      try {
        await sendToSupervisor(rule.supervisor_session_id, text, {
          kind: "watch-event",
          event: "permission-waiting",
          targetSessionID,
          requestID,
        });
      } catch (err) {
        logError(
          ctx,
          `watch 权限等待通知发送失败 supervisor=${rule.supervisor_session_id} target=${targetSessionID}:`,
          err,
        );
        notifiedPermission.delete(key);
      }
    }
  }

  function schedulePermissionCheck(targetSessionID, requestID, payload) {
    if (disposed) return;
    const sKey = scheduledPermissionKey(targetSessionID, requestID);
    if (scheduledPermissionChecks.has(sKey)) return;
    if (hasNotifiedPermissionForRequest(targetSessionID, requestID)) return;
    if (getTargetRules(targetSessionID, "permission-waiting").length === 0) return;
    // 同一请求 id 重新 asked 视为新请求
    repliedPermissions.delete(sKey);
    const timer = setTimeout(async () => {
      if (disposed) return;
      if (!scheduledPermissionChecks.has(sKey)) return;
      scheduledPermissionChecks.delete(sKey);
      try {
        await checkAndNotifyPermission(targetSessionID, requestID, payload);
      } catch (err) {
        logError(ctx, `watch 权限等待通知处理失败 target=${targetSessionID}:`, err);
      }
    }, timing.permissionDelayMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    scheduledPermissionChecks.set(sKey, { timer });
  }

  /* ----------------------------- 事件入口 ------------------------------ */

  async function notifyEvent(eventName, targetSessionID, extra = {}) {
    if (!targetSessionID) return;
    const rules = getTargetRules(targetSessionID, eventName);
    if (rules.length === 0) return;

    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `watch 读取目标会话状态失败 ${targetSessionID}:`, err);
      details = null;
    }
    const targetDetails =
      details ||
      {
        sessionID: targetSessionID,
        title: stateApi.peekSession?.(targetSessionID)?.title || "(无标题)",
        state: extra.state || eventName,
        outcome: extra.outcome ?? null,
      };

    for (const rule of rules) {
      const text = formatWatchEventMessage({
        event: eventName,
        targetDetails,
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
      }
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
      if (target) {
        clearSettledFlagsForTarget(target);
        clearSettledRetryTimer(target);
      }
      return;
    }
    if (type === "session.status") {
      const status = typeof data.status === "string" ? data.status : data.info?.status;
      if (target && (status === "running" || status === "busy")) {
        clearSettledFlagsForTarget(target);
        clearSettledRetryTimer(target);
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
      if (!target) return;
      const requestID = extractPermissionRequestId(ev, data, target);
      schedulePermissionCheck(target, requestID, {
        action: typeof data.action === "string" ? data.action : null,
        resources: Array.isArray(data.resources) ? data.resources : [],
      });
      return;
    }
    if (type === "permission.replied") {
      if (!target) return;
      const requestID = data.id || data.permissionID || data.requestID || null;
      if (requestID) {
        const sKey = scheduledPermissionKey(target, requestID);
        cancelScheduledPermissionCheck(sKey);
        repliedPermissions.add(sKey);
        removeNotifiedPermissionForRequest(target, requestID);
      } else {
        cancelAllScheduledPermissionsForTarget(target);
        clearPermissionFlagsForTarget(target);
      }
      return;
    }
  }

  function dispose() {
    disposed = true;
    for (const key of Array.from(timers.keys())) clearTimer(key);
    timers.clear();
    for (const target of Array.from(settledRetryTimers.keys())) clearSettledRetryTimer(target);
    settledRetryTimers.clear();
    for (const key of Array.from(scheduledPermissionChecks.keys())) {
      cancelScheduledPermissionCheck(key);
    }
    scheduledPermissionChecks.clear();
    notifiedSettled.clear();
    notifiedPermission.clear();
    repliedPermissions.clear();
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
    _getPendingRetryCount: () => settledRetryTimers.size + scheduledPermissionChecks.size,
    _getNotifiedState: () => ({
      settled: new Set(notifiedSettled),
      permission: new Set(notifiedPermission),
    }),
  };
}
