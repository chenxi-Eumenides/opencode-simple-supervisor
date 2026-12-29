// 内部事件通知（不向 agent 暴露 watch 概念）：
// 对 store 中记录的“自动追踪归属表”目标统一发送固定事件通知：
// settled / failed / interrupted / permission-waiting / form-waiting。
import {
  log,
  logError,
  formatWatchEventMessage,
  getPermissionRequestId,
} from "./format.js";

function ruleKey(supervisorSessionID, targetSessionID) {
  return `${supervisorSessionID}|${targetSessionID}`;
}

function permissionRuleKey(supervisorSessionID, targetSessionID, requestID) {
  return `${supervisorSessionID}|${targetSessionID}|${requestID}`;
}

function formRuleKey(supervisorSessionID, targetSessionID, formID) {
  return `${supervisorSessionID}|${targetSessionID}|${formID}`;
}

function scheduledPermissionKey(targetSessionID, requestID) {
  return `${targetSessionID}|${requestID}`;
}

function scheduledFormKey(targetSessionID, formID) {
  return `${targetSessionID}|${formID}`;
}

function keyMatchesTarget(key, targetSessionID) {
  // settled: sup|target；permission/form: sup|target|id
  return key.split("|")[1] === targetSessionID;
}

function keyMatchesSupervisor(key, supervisorSessionID) {
  return key.split("|")[0] === supervisorSessionID;
}

function extractPermissionRequestId(ev, data, sessionID) {
  return getPermissionRequestId(ev, data, sessionID);
}

function extractFormID(data) {
  const form = data?.form && typeof data.form === "object" ? data.form : null;
  const raw =
    data?.formID ??
    data?.formId ??
    form?.id ??
    form?.formID ??
    data?.id ??
    null;
  return raw != null && String(raw).trim() !== "" ? raw : null;
}

function extractEventSessionID(data) {
  const form = data?.form && typeof data.form === "object" ? data.form : null;
  return data?.sessionID || data?.sessionId || form?.sessionID || form?.sessionId || null;
}

// 延迟参数（毫秒）；默认值用于线上，测试可传入较小值加速
const DEFAULT_TIMINGS = {
  settledGraceMs: 2000, // settled 稳定确认窗口：必须持续无活动事件才发送
  permissionDelayMs: 1500, // permission-waiting 延迟确认，过滤瞬时已回复请求
  formDelayMs: 1000, // form-waiting 延迟确认，过滤瞬时已回复/取消表单
};

const MAX_REPLIED_PERMISSION_ENTRIES = 200;
const MAX_CLOSED_FORM_ENTRIES = 200;

export function createWatchManager(ctx, { store, stateApi, timings } = {}) {
  const timing = { ...DEFAULT_TIMINGS, ...(timings || {}) };
  let disposed = false;
  const notifiedSettled = new Set(); // `${sup}|${target}`：本轮 settled 已通知
  const notifiedPermission = new Set(); // `${sup}|${target}|${requestID}`：权限请求已通知
  const notifiedForm = new Set(); // `${sup}|${target}|${formID}`：表单请求已通知
  const settledConfirmTimers = new Map(); // targetID -> { timer, epoch }
  const settledEpochs = new Map(); // targetID -> number（活动事件递增，使异步复核失效）
  const scheduledPermissionChecks = new Map(); // `${target}|${requestID}` -> { timer }
  const repliedPermissions = new Set(); // `${target}|${requestID}`：已回复（竞态兜底，限量清理）
  const scheduledFormChecks = new Map(); // `${target}|${formID}` -> { timer }
  const closedForms = new Set(); // `${target}|${formID}`：已回复/取消（竞态兜底，限量清理）

  async function sendToSupervisor(supervisorSessionID, text, metadata = {}) {
    await ctx.session.synthetic({
      sessionID: supervisorSessionID,
      text,
      delivery: "queue",
      metadata: { source: "opencode-simple-supervisor", ...metadata },
    });
  }

  // store 已是本 location scoped，返回该目标所有追踪归属（不按事件过滤，统一接收固定事件）
  function getTargetRules(targetSessionID) {
    return store
      .listWatchesForTarget(targetSessionID)
      .filter(
        (r) => r && r.supervisor_session_id && r.supervisor_session_id !== targetSessionID,
      );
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
    if ((settledEpochs.get(target) || 0) !== epoch) return;
    if (getTargetRules(target).length === 0) return;

    let check = null;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `通知 settled 确认复核异常 ${target}:`, err);
      return;
    }
    if (disposed || (settledEpochs.get(target) || 0) !== epoch) return;
    if (!check?.settled) {
      log(ctx, `settled 确认复核未通过 ${target}: ${check?.reason || "unknown"}`);
      return;
    }

    let details = null;
    try {
      details = await stateApi.getStatusDetails(target, {
        includeOutput: true,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `读取已就绪会话详情失败 ${target}:`, err);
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
        `settled 发送前复核未通过 ${target}: state=${details?.state ?? "unknown"} outcome=${
          details?.outcome ?? "unknown"
        } settled=${details?.settled} pendingInbox=${details?.pendingInboxCount ?? "?"}`,
      );
      return;
    }

    const latestRules = getTargetRules(target);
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
          `settled 通知发送失败 supervisor=${rule.supervisor_session_id} target=${target}:`,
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
        logError(ctx, `settled 确认失败 ${target}:`, err);
      }
    }, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
    settledConfirmTimers.set(target, { timer, epoch });
  }

  async function handleSettledCheck(_ctxArg, sessionID, _stateApiArg, _meta = {}) {
    if (disposed || !sessionID) return;
    const target = sessionID;
    if (getTargetRules(target).length === 0) {
      clearSettledConfirmTimer(target);
      return;
    }
    const epoch = settledEpochs.get(target) || 0;
    let check;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `settled 检查异常 ${target}:`, err);
      return;
    }
    if (disposed || (settledEpochs.get(target) || 0) !== epoch) return;
    if (!check?.settled) {
      log(ctx, `settled 未满足 ${target}: ${check?.reason || "unknown"}`);
      clearSettledConfirmTimer(target);
      return;
    }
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
        logError(ctx, `查询 pending 权限失败 ${targetSessionID}:`, err);
      }
    }
    if (typeof stateApi.getPendingPermissionIds === "function") {
      try {
        const ids = stateApi.getPendingPermissionIds(targetSessionID);
        if (Array.isArray(ids)) return ids.includes(requestID);
      } catch (err) {
        logError(ctx, `查询 pending 权限失败 ${targetSessionID}:`, err);
      }
    }
    if (typeof stateApi.hasPendingPermissions === "function") {
      try {
        return Boolean(stateApi.hasPendingPermissions(targetSessionID));
      } catch (err) {
        logError(ctx, `查询 pending 权限失败 ${targetSessionID}:`, err);
        return false;
      }
    }
    return false;
  }

  function resolvePermissionRecord(targetSessionID, requestID, payload) {
    let record = null;
    try {
      if (typeof stateApi.getPendingPermission === "function") {
        record = stateApi.getPendingPermission(requestID);
      }
    } catch (err) {
      log(ctx, `读取 pending 权限详情失败 ${targetSessionID}:`, err?.message || err);
    }
    if (!record && typeof stateApi.getPendingPermissions === "function") {
      try {
        const list = stateApi.getPendingPermissions(targetSessionID);
        if (Array.isArray(list)) {
          record = list.find((r) => r && (r.id === requestID || r.requestID === requestID)) || null;
        }
      } catch (err) {
        log(ctx, `读取 pending 权限列表失败 ${targetSessionID}:`, err?.message || err);
      }
    }
    const base = record || payload || {};
    return {
      id: base.id || requestID,
      sessionID: base.sessionID || targetSessionID,
      action: base.action ?? payload?.action ?? null,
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
    if (getTargetRules(targetSessionID).length === 0) return;

    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `读取权限等待会话状态失败 ${targetSessionID}:`, err);
      details = null;
    }

    if (disposed || !isRequestPending(targetSessionID, requestID)) return;
    const latestRules = getTargetRules(targetSessionID);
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
      if (disposed) return;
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
          `权限等待通知发送失败 supervisor=${rule.supervisor_session_id} target=${targetSessionID}:`,
          err,
        );
        notifiedPermission.delete(key);
      }
    }
  }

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
    if (getTargetRules(targetSessionID).length === 0) return;
    repliedPermissions.delete(sKey);
    const timer = setTimeout(async () => {
      if (disposed) return;
      if (!scheduledPermissionChecks.has(sKey)) return;
      scheduledPermissionChecks.delete(sKey);
      try {
        await checkAndNotifyPermission(targetSessionID, requestID, payload);
      } catch (err) {
        logError(ctx, `权限等待通知处理失败 target=${targetSessionID}:`, err);
      }
    }, timing.permissionDelayMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    scheduledPermissionChecks.set(sKey, { timer });
  }

  /* ----------------------------- form-waiting 通知 ----------------------------- */

  function cancelScheduledFormCheck(scheduleKey) {
    const entry = scheduledFormChecks.get(scheduleKey);
    if (!entry) return false;
    if (entry.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {
        // ignore
      }
    }
    scheduledFormChecks.delete(scheduleKey);
    return true;
  }

  function cancelAllScheduledFormsForTarget(targetSessionID) {
    for (const key of Array.from(scheduledFormChecks.keys())) {
      if (key.split("|")[0] === targetSessionID) cancelScheduledFormCheck(key);
    }
  }

  function removeNotifiedFormFor(targetSessionID, formID) {
    const suffix = `|${targetSessionID}|${formID}`;
    for (const key of Array.from(notifiedForm)) {
      if (key.endsWith(suffix)) notifiedForm.delete(key);
    }
  }

  function clearFormFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedForm)) {
      if (keyMatchesTarget(key, targetSessionID)) notifiedForm.delete(key);
    }
  }

  function hasNotifiedFormFor(targetSessionID, formID) {
    const suffix = `|${targetSessionID}|${formID}`;
    for (const key of notifiedForm) {
      if (key.endsWith(suffix)) return true;
    }
    return false;
  }

  function rememberClosedForm(key) {
    closedForms.add(key);
    while (closedForms.size > MAX_CLOSED_FORM_ENTRIES) {
      const oldest = closedForms.values().next().value;
      if (oldest === undefined) break;
      closedForms.delete(oldest);
    }
  }

  function pickFormFromList(list, formID) {
    if (!Array.isArray(list)) return null;
    return (
      list.find(
        (f) =>
          f &&
          (String(f.id ?? f.formID ?? "") === String(formID) ||
            String(f.formID ?? "") === String(formID)),
      ) || null
    );
  }

  // 复核表单仍待回答：优先本地/状态查询，其次刷新 host list
  async function findPendingForm(targetSessionID, formID) {
    if (closedForms.has(scheduledFormKey(targetSessionID, formID))) return null;
    if (typeof stateApi.getPendingForm === "function") {
      try {
        const direct = await stateApi.getPendingForm(formID, targetSessionID);
        if (direct) return direct;
      } catch (err) {
        log(ctx, `读取待回答表单失败 ${targetSessionID}/${formID}:`, err?.message || err);
      }
    }
    if (typeof stateApi.refreshPendingForms === "function") {
      try {
        const refreshed = await stateApi.refreshPendingForms(targetSessionID);
        const found = pickFormFromList(refreshed, formID);
        if (found) return found;
      } catch (err) {
        log(ctx, `刷新待回答表单失败 ${targetSessionID}:`, err?.message || err);
      }
    }
    if (typeof stateApi.getPendingForms === "function") {
      try {
        const found = pickFormFromList(stateApi.getPendingForms(targetSessionID), formID);
        if (found) return found;
      } catch (err) {
        log(ctx, `读取待回答表单列表失败 ${targetSessionID}:`, err?.message || err);
      }
    }
    return null;
  }

  async function checkAndNotifyForm(targetSessionID, formID, payload = {}) {
    if (disposed) return;
    if (getTargetRules(targetSessionID).length === 0) return;
    if (closedForms.has(scheduledFormKey(targetSessionID, formID))) return;
    let form = await findPendingForm(targetSessionID, formID);
    if (!form && payload?.form && typeof payload.form === "object") {
      // 状态层未暴露查询 API 时的兜底（例如仅本地事件记录）
      form = payload.form;
    }
    if (!form) return;

    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `读取表单等待会话状态失败 ${targetSessionID}:`, err);
      details = null;
    }
    if (disposed) return;
    if (closedForms.has(scheduledFormKey(targetSessionID, formID))) return;
    const latestRules = getTargetRules(targetSessionID);
    if (latestRules.length === 0) return;

    // 发送前再次确认仍 pending
    if (typeof stateApi.getPendingForm === "function") {
      let current = null;
      try {
        current = await stateApi.getPendingForm(formID, targetSessionID);
      } catch (err) {
        log(ctx, `复核待回答表单失败 ${targetSessionID}/${formID}:`, err?.message || err);
      }
      if (!current) return;
      form = current;
    } else if (typeof stateApi.refreshPendingForms === "function") {
      let current = null;
      try {
        const refreshed = await stateApi.refreshPendingForms(targetSessionID);
        current = pickFormFromList(refreshed, formID);
      } catch (err) {
        log(ctx, `复核待回答表单失败 ${targetSessionID}/${formID}:`, err?.message || err);
      }
      if (!current) return;
      form = current;
    }

    const baseDetails = details || {};
    const targetDetails = {
      ...baseDetails,
      sessionID: targetSessionID,
      title:
        baseDetails.title ||
        stateApi.peekSession?.(targetSessionID)?.title ||
        "(无标题)",
      state: "form-waiting",
    };
    const extra = {
      sessionID: targetSessionID,
      state: "form-waiting",
      formID,
      form,
      title: form?.title ?? "",
      fields: Array.isArray(form?.fields) ? form.fields : [],
      metadata: form?.metadata ?? null,
    };

    for (const rule of latestRules) {
      if (disposed) return;
      const key = formRuleKey(rule.supervisor_session_id, targetSessionID, formID);
      if (notifiedForm.has(key)) continue;
      notifiedForm.add(key);
      const text = formatWatchEventMessage({
        event: "form-waiting",
        targetDetails,
        extra,
      });
      try {
        await sendToSupervisor(rule.supervisor_session_id, text, {
          kind: "watch-event",
          event: "form-waiting",
          targetSessionID,
          formID,
        });
      } catch (err) {
        logError(
          ctx,
          `表单等待通知发送失败 supervisor=${rule.supervisor_session_id} target=${targetSessionID}:`,
          err,
        );
        notifiedForm.delete(key);
      }
    }
  }

  function scheduleFormCheck(targetSessionID, formID, payload = {}) {
    if (disposed) return;
    const sKey = scheduledFormKey(targetSessionID, formID);
    closedForms.delete(sKey);
    if (scheduledFormChecks.has(sKey)) return;
    if (hasNotifiedFormFor(targetSessionID, formID)) return;
    if (getTargetRules(targetSessionID).length === 0) return;
    const timer = setTimeout(async () => {
      if (disposed) return;
      if (!scheduledFormChecks.has(sKey)) return;
      scheduledFormChecks.delete(sKey);
      try {
        await checkAndNotifyForm(targetSessionID, formID, payload);
      } catch (err) {
        logError(ctx, `表单等待通知处理失败 target=${targetSessionID}:`, err);
      }
    }, timing.formDelayMs);
    if (timer && typeof timer.unref === "function") timer.unref();
    scheduledFormChecks.set(sKey, { timer });
  }

  function closeForm(targetSessionID, formID) {
    if (targetSessionID && formID) {
      const sKey = scheduledFormKey(targetSessionID, formID);
      cancelScheduledFormCheck(sKey);
      rememberClosedForm(sKey);
      removeNotifiedFormFor(targetSessionID, formID);
    } else if (targetSessionID) {
      cancelAllScheduledFormsForTarget(targetSessionID);
      clearFormFlagsForTarget(targetSessionID);
    } else if (formID) {
      for (const key of Array.from(scheduledFormChecks.keys())) {
        if (key.endsWith(`|${formID}`)) cancelScheduledFormCheck(key);
      }
      for (const key of Array.from(notifiedForm)) {
        if (key.endsWith(`|${formID}`)) notifiedForm.delete(key);
      }
    }
  }

  /* ----------------------------- 事件入口 ------------------------------ */

  async function notifyEvent(eventName, targetSessionID, extra = {}) {
    if (disposed || !targetSessionID) return;
    let rules = getTargetRules(targetSessionID);
    if (rules.length === 0) return;

    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false,
      });
    } catch (err) {
      logError(ctx, `读取目标会话状态失败 ${targetSessionID}:`, err);
      details = null;
    }
    if (disposed) return;
    rules = getTargetRules(targetSessionID);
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
      const stillExists = getTargetRules(targetSessionID).some(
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
          `通知发送失败 supervisor=${rule.supervisor_session_id} target=${targetSessionID} event=${eventName}:`,
          err,
        );
      }
    }
  }

  function clearScheduledChecksForTarget(target) {
    cancelAllScheduledFormsForTarget(target);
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
    for (const key of Array.from(notifiedForm)) {
      if (keyMatchesSupervisor(key, supervisorSessionID) && targets.has(key.split("|")[1])) {
        notifiedForm.delete(key);
      }
    }
    // 定时器按 target 共享：仅当该 target 已无任何归属规则时才清理相关挂起检查
    for (const target of targets) {
      if (getTargetRules(target).length === 0) {
        clearSettledConfirmTimer(target);
        cancelAllScheduledPermissionsForTarget(target);
        clearScheduledChecksForTarget(target);
      }
    }
  }

  // 清理某个会话（作为 supervisor 或 target）相关的所有内部通知运行态；可幂等重复调用
  function cleanupSession(sessionID) {
    if (!sessionID) return;
    // 作为 target 的清理
    clearSettledConfirmTimer(sessionID);
    settledEpochs.delete(sessionID);
    cancelAllScheduledPermissionsForTarget(sessionID);
    cancelAllScheduledFormsForTarget(sessionID);
    for (const key of Array.from(repliedPermissions)) {
      if (key.split("|")[0] === sessionID) repliedPermissions.delete(key);
    }
    for (const key of Array.from(closedForms)) {
      if (key.split("|")[0] === sessionID) closedForms.delete(key);
    }
    // 已通知去重标记：sessionID 作为 target 或 supervisor
    const relatedTargets = new Set();
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesSupervisor(key, sessionID)) {
        relatedTargets.add(key.split("|")[1]);
        notifiedSettled.delete(key);
      } else if (keyMatchesTarget(key, sessionID)) {
        notifiedSettled.delete(key);
      }
    }
    for (const key of Array.from(notifiedPermission)) {
      if (keyMatchesSupervisor(key, sessionID) || keyMatchesTarget(key, sessionID)) {
        notifiedPermission.delete(key);
      }
    }
    for (const key of Array.from(notifiedForm)) {
      if (keyMatchesSupervisor(key, sessionID) || keyMatchesTarget(key, sessionID)) {
        notifiedForm.delete(key);
      }
    }
    // 该会话作为 supervisor 名下的其他 target 也一并检查（即便尚未通知过）
    try {
      if (typeof store.listWatchesForSupervisor === "function") {
        for (const r of store.listWatchesForSupervisor(sessionID) || []) {
          if (r?.target_session_id) relatedTargets.add(r.target_session_id);
        }
      }
    } catch {
      // ignore store errors during cleanup
    }
    for (const target of relatedTargets) {
      if (!target || target === sessionID) continue;
      const remaining = getTargetRules(target).filter(
        (r) => r.supervisor_session_id !== sessionID,
      );
      if (remaining.length === 0) {
        clearSettledConfirmTimer(target);
        cancelAllScheduledPermissionsForTarget(target);
        cancelAllScheduledFormsForTarget(target);
      }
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
      clearSettledActivityForTarget(target);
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
    if (type === "form.created") {
      const formTarget = extractEventSessionID(data);
      const formID = extractFormID(data);
      if (!formTarget || formID == null) return;
      clearSettledActivityForTarget(formTarget);
      scheduleFormCheck(formTarget, formID, {
        form: data.form && typeof data.form === "object" ? data.form : null,
      });
      return;
    }
    if (type === "form.replied" || type === "form.cancelled") {
      const formTarget = extractEventSessionID(data);
      const formID = extractFormID(data);
      if (formTarget) clearSettledActivityForTarget(formTarget);
      closeForm(formTarget, formID);
      return;
    }
  }

  function dispose() {
    disposed = true;
    for (const target of Array.from(settledConfirmTimers.keys())) clearSettledConfirmTimer(target);
    settledConfirmTimers.clear();
    settledEpochs.clear();
    for (const key of Array.from(scheduledPermissionChecks.keys())) {
      cancelScheduledPermissionCheck(key);
    }
    scheduledPermissionChecks.clear();
    for (const key of Array.from(scheduledFormChecks.keys())) {
      cancelScheduledFormCheck(key);
    }
    scheduledFormChecks.clear();
    closedForms.clear();
    notifiedSettled.clear();
    notifiedPermission.clear();
    notifiedForm.clear();
    repliedPermissions.clear();
  }

  return {
    handleSessionEvent,
    handleSettledCheck,
    clearFlagsForSupervisor,
    clearSettledFlagsForTarget,
    clearSettledActivityForTarget,
    cleanupSession,
    dispose,
    // 测试/调试
    _getPendingRetryCount: () =>
      settledConfirmTimers.size + scheduledPermissionChecks.size + scheduledFormChecks.size,
    _getNotifiedState: () => ({
      settled: new Set(notifiedSettled),
      permission: new Set(notifiedPermission),
      form: new Set(notifiedForm),
    }),
  };
}
