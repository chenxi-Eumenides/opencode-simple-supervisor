// opt-in watch：事件通知与周期反馈（默认无任何规则 → 无 timer）
import {
  log,
  logError,
  formatWatchEventMessage,
  formatPeriodicWatchMessage,
  getPermissionRequestId,
} from "./format.js";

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

// 延迟参数（毫秒）；默认值用于线上，测试可传入较小值加速
const DEFAULT_TIMINGS = {
  settledGraceMs: 2000, // settled 稳定确认窗口：必须持续无活动事件才发送
  permissionDelayMs: 1500, // permission-waiting 延迟确认，过滤瞬时已回复请求
};

export function createWatchManager(ctx, { store, stateApi, timings } = {}) {
  const timing = { ...DEFAULT_TIMINGS, ...(timings || {}) };
  let disposed = false;
  const timers = new Map(); // 周期规则 key -> { supervisorID, targetID, timer, intervalMinutes }
  const notifiedSettled = new Set(); // `${sup}|${target}`：本轮 settled 已通知
  const notifiedPermission = new Set(); // `${sup}|${target}|${requestID}`：该权限请求已通知
  const settledConfirmTimers = new Map(); // targetID -> { timer, epoch }
  const settledEpochs = new Map(); // targetID -> number（活动事件递增，使异步复核失效）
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
          r.supervisor_session_id !== targetSessionID &&
          Array.isArray(r.events) &&
          r.events.includes(eventName),
      );
  }

  /* ----------------------------- 周期反馈 ------------------------------ */

  function scheduleRule(rule) {
    if (disposed) return;
    if (!rule || rule.supervisor_session_id === rule.target_session_id) return;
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
        if (!liveRule || !(Number(liveRule.interval_minutes) > 0)) {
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
      if (!liveRule || !(Number(liveRule.interval_minutes) > 0)) {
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
      if (Number(rule.interval_minutes) > 0) scheduleRule(rule);
    }
  }

  /* ----------------------------- settled 通知 ------------------------------ */

  function clearSettledConfirmTimer(targetSessionID) {
    const entry = settledConfirmTimers.get(targetSessionID);
    if (!entry) return;
    if (entry.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {
        // ignore
      }
    }
    settledConfirmTimers.delete(targetSessionID);
  }

  function clearSettledFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesTarget(key, targetSessionID)) notifiedSettled.delete(key);
    }
  }

  function bumpSettledEpoch(targetSessionID) {
    if (!targetSessionID) return 0;
    const next = (settledEpochs.get(targetSessionID) || 0) + 1;
    settledEpochs.set(targetSessionID, next);
    return next;
  }

  // 活动事件：清除已通知标记、取消待确认定时器，并递增 epoch 使进行中的复核失效
  function clearSettledActivityForTarget(targetSessionID) {
    if (!targetSessionID) return;
    bumpSettledEpoch(targetSessionID);
    clearSettledFlagsForTarget(targetSessionID);
    clearSettledConfirmTimer(targetSessionID);
  }

  async function confirmAndNotifySettled(target, epoch) {
    if (disposed) return;
    // 确认窗口到期后再次复核：仍 settled 且窗口内没有新活动才发送
    if ((settledEpochs.get(target) || 0) !== epoch) return;
    const rulesNow = getTargetRules(target, "settled");
    if (rulesNow.length === 0) return;

    let check = null;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `watch settled 确认复核异常 ${target}:`, err);
      return;
    }
    if (disposed || (settledEpochs.get(target) || 0) !== epoch) return;
    if (!check?.settled) {
      log(ctx, `watch settled 确认复核未通过 ${target}: ${check?.reason || "unknown"}`);
      return;
    }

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
    if (disposed || (settledEpochs.get(target) || 0) !== epoch) return;
    const currentlySettled = Boolean(
      details &&
        details.state === "idle" &&
        details.outcome === "succeeded" &&
        details.settled === true &&
        (details.pendingInboxCount == null || details.pendingInboxCount === 0) &&
        (details.pendingFormsCount == null || details.pendingFormsCount === 0),
    );
    if (!currentlySettled) {
      log(
        ctx,
        `watch settled 发送前复核未通过 ${target}: state=${details?.state ?? "unknown"} outcome=${
          details?.outcome ?? "unknown"
        } settled=${details?.settled} pendingInbox=${details?.pendingInboxCount ?? "?"}`,
      );
      return;
    }

    // 等待期间规则可能被关闭/修改，发送前再取最新规则
    const latestRules = getTargetRules(target, "settled");
    for (const rule of latestRules) {
      if (disposed) return;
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

  function scheduleSettledConfirm(target) {
    if (disposed) return;
    if (settledConfirmTimers.has(target)) return; // 已有待确认定时器，去重
    const epoch = settledEpochs.get(target) || 0;
    const delay = Math.max(0, Number(timing.settledGraceMs) || 0);
    const timer = setTimeout(async () => {
      if (disposed) return;
      const entry = settledConfirmTimers.get(target);
      if (!entry || entry.epoch !== epoch) return;
      settledConfirmTimers.delete(target);
      try {
        await confirmAndNotifySettled(target, epoch);
      } catch (err) {
        logError(ctx, `watch settled 确认失败 ${target}:`, err);
      }
    }, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
    settledConfirmTimers.set(target, { timer, epoch });
  }

  async function handleSettledCheck(_ctxArg, sessionID, _stateApiArg, _meta = {}) {
    if (disposed || !sessionID) return;
    const target = sessionID;
    const rules = getTargetRules(target, "settled");
    if (rules.length === 0) {
      clearSettledConfirmTimer(target);
      return;
    }
    // 记录检查开始时的 epoch：await 期间若有活动事件/删除则放弃本次调度
    const epoch = settledEpochs.get(target) || 0;

    let check;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `watch settled 检查异常 ${target}:`, err);
      return;
    }
    if (disposed || (settledEpochs.get(target) || 0) !== epoch) return;
    if (!check?.settled) {
      log(ctx, `settled 未满足 ${target}: ${check?.reason || "unknown"}`);
      // 之前曾判定 settled 的待确认定时器此时失效；不立即发送，也不做“重试”避免假阳性
      clearSettledConfirmTimer(target);
      return;
    }
    // 已判定 settled：启动稳定窗口确认定时器（已有则去重）
    scheduleSettledConfirm(target);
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
    if (typeof stateApi.getPendingPermission === "function") {
      try {
        const rec = stateApi.getPendingPermission(requestID);
        if (rec) return true;
      } catch (err) {
        logError(ctx, `watch 查询 pending 权限失败 ${targetSessionID}:`, err);
      }
    }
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

  function resolvePermissionRecord(targetSessionID, requestID, payload) {
    let record = null;
    try {
      if (typeof stateApi.getPendingPermission === "function") {
        record = stateApi.getPendingPermission(requestID);
      }
    } catch (err) {
      log(ctx, `watch 读取 pending 权限详情失败 ${targetSessionID}:`, err?.message || err);
    }
    if (!record && typeof stateApi.getPendingPermissions === "function") {
      try {
        const list = stateApi.getPendingPermissions(targetSessionID);
        if (Array.isArray(list)) {
          record = list.find((r) => r && (r.id === requestID || r.requestID === requestID)) || null;
        }
      } catch (err) {
        log(ctx, `watch 读取 pending 权限列表失败 ${targetSessionID}:`, err?.message || err);
      }
    }
    const base = record || payload || {};
    return {
      id: base.id || requestID,
      sessionID: base.sessionID || targetSessionID,
      action:
        base.action ?? payload?.action ?? null,
      resources: Array.isArray(base.resources)
        ? base.resources
        : Array.isArray(payload?.resources)
          ? payload.resources
          : [],
      save: base.save ?? payload?.save ?? null,
      metadata: base.metadata ?? payload?.metadata ?? null,
      source: base.source ?? payload?.source ?? null,
      message: base.message ?? payload?.message ?? null,
      askedAt: base.askedAt ?? payload?.askedAt ?? null,
    };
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
    const record = resolvePermissionRecord(targetSessionID, requestID, payload);
    const extra = {
      sessionID: targetSessionID,
      state: "permission-waiting",
      requestID,
      action: record.action,
      resources: record.resources,
      save: record.save,
      metadata: record.metadata,
      source: record.source,
      message: record.message,
      askedAt: record.askedAt,
      record,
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

  const MAX_REPLIED_PERMISSION_ENTRIES = 200;

  // 记录已回复权限（用于竞态兜底）；超过上限时删除最旧项，避免长期增长
  function rememberRepliedPermission(key) {
    repliedPermissions.add(key);
    while (repliedPermissions.size > MAX_REPLIED_PERMISSION_ENTRIES) {
      const oldest = repliedPermissions.values().next().value;
      if (oldest === undefined) break;
      repliedPermissions.delete(oldest);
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
    if (disposed || !targetSessionID) return;
    let rules = getTargetRules(targetSessionID, eventName);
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
    // await 期间可能已 dispose 或规则被关闭：重新读取确认规则仍存在
    if (disposed) return;
    rules = getTargetRules(targetSessionID, eventName);
    if (rules.length === 0) return;
    const targetDetails =
      details ||
      {
        sessionID: targetSessionID,
        title: stateApi.peekSession?.(targetSessionID)?.title || "(无标题)",
        state: extra.state || eventName,
        outcome: extra.outcome ?? null,
      };

    for (const rule of rules) {
      if (disposed) return;
      const stillExists = getTargetRules(targetSessionID, eventName).some(
        (r) => r.supervisor_session_id === rule.supervisor_session_id,
      );
      if (!stillExists) continue;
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
    // 确认定时器按 target 共享：仅当该 target 已没有任何 settled 规则时才清理
    for (const target of targets) {
      if (getTargetRules(target, "settled").length === 0) clearSettledConfirmTimer(target);
    }
  }

  // 清理某个会话（作为 supervisor 或 target）相关的所有 watch 运行态；可幂等重复调用
  function cleanupSession(sessionID) {
    if (!sessionID) return;
    // 周期定时器：sessionID 作为 supervisor 或 target
    for (const [key, entry] of Array.from(timers.entries())) {
      if (
        entry?.supervisorID === sessionID ||
        entry?.targetID === sessionID ||
        keyMatchesTarget(key, sessionID) ||
        keyMatchesSupervisor(key, sessionID)
      ) {
        clearTimer(key);
      }
    }
    // settled 确认定时器（target 维度）
    clearSettledConfirmTimer(sessionID);
    settledEpochs.delete(sessionID);
    // 已通知去重标记：sessionID 作为 target 或 supervisor
    const targetsNotifiedBySession = new Set();
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesSupervisor(key, sessionID)) {
        targetsNotifiedBySession.add(key.split("|")[1]);
        notifiedSettled.delete(key);
      } else if (keyMatchesTarget(key, sessionID)) {
        notifiedSettled.delete(key);
      }
    }
    // 该会话作为 supervisor 名下的其他 target（即便尚未通知过）也检查确认定时器
    try {
      if (typeof store.listWatchesForSupervisor === "function") {
        for (const r of store.listWatchesForSupervisor(sessionID) || []) {
          if (r?.target_session_id) targetsNotifiedBySession.add(r.target_session_id);
        }
      }
    } catch {
      // ignore store errors during cleanup
    }
    for (const key of Array.from(notifiedPermission)) {
      if (keyMatchesSupervisor(key, sessionID) || keyMatchesTarget(key, sessionID)) {
        notifiedPermission.delete(key);
      }
    }
    // 被删除 supervisor 名下的 target：排除该 supervisor 后若已无其他 settled 规则，取消共享确认定时器
    for (const target of targetsNotifiedBySession) {
      if (!target || target === sessionID) continue;
      const remaining = getTargetRules(target, "settled").filter(
        (r) => r.supervisor_session_id !== sessionID,
      );
      if (remaining.length === 0) clearSettledConfirmTimer(target);
    }
    // 延迟 permission 检查与已回复去重：key 前缀为 target
    for (const key of Array.from(scheduledPermissionChecks.keys())) {
      if (key.split("|")[0] === sessionID) cancelScheduledPermissionCheck(key);
    }
    for (const key of Array.from(repliedPermissions)) {
      if (key.split("|")[0] === sessionID) repliedPermissions.delete(key);
    }
  }

  async function handleSessionEvent(_ctxArg, ev, _stateApiArg) {
    if (disposed || !ev || typeof ev !== "object") return;
    const type = typeof ev.type === "string" ? ev.type : "";
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    const target = data.sessionID || data.id;

    if (type === "session.deleted") {
      cleanupSession(data.sessionID || data.id);
      return;
    }
    // 活动事件：取消 settled 确认并清除已通知标记（目标即将变化/重新运行）
    if (
      type === "session.execution.started" ||
      type === "session.step.started" ||
      type === "session.shell.started" ||
      type === "session.inbox.enqueued" ||
      type === "session.inbox.delivered" ||
      type === "session.synthetic"
    ) {
      if (target) clearSettledActivityForTarget(target);
      return;
    }
    if (type === "session.inbox.cancelled") {
      // 取消排队消息只使待确认窗口失效并重新评估；不清除已发送的 settled 去重标记
      if (target) {
        bumpSettledEpoch(target);
        clearSettledConfirmTimer(target);
      }
      return;
    }
    if (type === "experimental.job.updated") {
      const info = data.info && typeof data.info === "object" ? data.info : data;
      const status = typeof info.status === "string" ? info.status : "";
      // 仅 running 视为活动事件；非 running（completed/error/cancelled）不动已发送 settled 标记
      if (status !== "running") return;
      const jobSession = info.sessionID || info.sessionId || data.sessionID || target;
      if (jobSession) clearSettledActivityForTarget(jobSession);
      const childSessionID = info.childSessionID ?? info.childSessionId ?? null;
      if (childSessionID) clearSettledActivityForTarget(childSessionID);
      return;
    }
    if (type === "session.execution.failed") {
      if (target) clearSettledActivityForTarget(target);
      await notifyEvent("failed", target, {
        outcome: "failed",
        state: "failed",
        error: data.error ?? data.reason ?? null,
      });
      return;
    }
    if (type === "session.execution.interrupted") {
      if (target) clearSettledActivityForTarget(target);
      await notifyEvent("interrupted", target, {
        outcome: "interrupted",
        state: "interrupted",
        reason: data.reason ?? null,
      });
      return;
    }
    if (type === "permission.asked") {
      if (!target) return;
      if (target) clearSettledActivityForTarget(target);
      const reqData =
        data.request && typeof data.request === "object"
          ? { ...data, ...data.request }
          : data;
      const requestID = extractPermissionRequestId(ev, reqData, target);
      schedulePermissionCheck(target, requestID, {
        action:
          typeof reqData.action === "string"
            ? reqData.action
            : typeof reqData.permission === "string"
              ? reqData.permission
              : null,
        resources: Array.isArray(reqData.resources) ? reqData.resources : [],
        save: reqData.save ?? null,
        metadata: reqData.metadata ?? null,
        source: reqData.source ?? null,
        message: typeof reqData.message === "string" ? reqData.message : null,
        askedAt: Date.now(),
      });
      return;
    }
    if (type === "permission.replied") {
      if (!target) return;
      clearSettledActivityForTarget(target);
      const requestID =
        data.id || data.permissionID || data.requestID || data.request?.id || null;
      if (requestID) {
        const sKey = scheduledPermissionKey(target, requestID);
        cancelScheduledPermissionCheck(sKey);
        rememberRepliedPermission(sKey);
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
    for (const target of Array.from(settledConfirmTimers.keys())) clearSettledConfirmTimer(target);
    settledConfirmTimers.clear();
    settledEpochs.clear();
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
    clearSettledActivityForTarget,
    cleanupSession,
    dispose,
    // 测试/调试
    _getTimerCount: () => timers.size,
    _getPendingRetryCount: () => settledConfirmTimers.size + scheduledPermissionChecks.size,
    _getNotifiedState: () => ({
      settled: new Set(notifiedSettled),
      permission: new Set(notifiedPermission),
    }),
  };
}
