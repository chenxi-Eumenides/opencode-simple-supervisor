import { test } from "node:test";
import assert from "node:assert/strict";
import {
  registerTools,
  registerToolVisibilityHook,
  SUPERVISOR_TOOL_NAMES,
  SUPERVISOR_READONLY_TOOLS,
  SESSION_ASK_INSTRUCTION,
  SESSION_ASK_DEFAULT_TIMEOUT_MS,
} from "../../src/tools.js";
import { resolveToolAvailability } from "../../src/capabilities.js";

function createHarness({
  sessions = [],
  detailsById = {},
  statusDetails,
  sessionDetailsById = {},
  modelListResult,
  modelListImpl = null,
  modelDefaultResult = null,
  agents = [],
  defaultModelResult = null,
  defaultModelsByAgent = null,
  removeError = null,
  hasModelApi = true,
  hasRemove = true,
  removeNoop = false,
  createPersistModel = true,
  permissionListResult = { data: [] },
  permissionReplyError = null,
  pendingPermissions: pendingPermissionsOption = [],
  refreshPermissionsImpl = null,
  hasPermissionApi = true,
  hasAutomationApi = true,
  automationCreateResult = undefined,
  automationCreateImpl = null,
  automationCreateError = null,
  automationListResult = { data: [] },
  automationListImpl = null,
  automationListError = null,
  statusDetailsImpl = null,
  trackFails = null,
  hasTrackTargets = true,
  policySetFails = null,
  pendingForms: pendingFormsOption = [],
  refreshFormsImpl = null,
  formReplyError = null,
  formCancelError = null,
  hasFormApi = true,
  automationDeleteResults = null,
  automationDeleteImpl = null,
  automationDeleteError = null,
  hasAutomationDelete = true,
  updateNoop = false,
  hasAgentApi = true,
  contextResult = null,
  createTitleMode = "same",
  createTitleValue = null,
  updateError = null,
  initialFixedTitles = null,
  generateResult = undefined,
  generateImpl = null,
  generateError = null,
  hasGenerate = true,
  sessionAskTimeoutMs = null,
  supervisorSessionIds = [],
  enabledToolNames = undefined,
  disabled = undefined,
  disabledReasons = undefined,
} = {}) {
  const tools = {};
  const calls = {
    prompt: [],
    synthetic: [],
    list: [],
    trackTargets: [],
    policySet: [],
    removedWatches: [],
    remove: [],
    modelList: [],
    modelDefault: [],
    agentList: [],
    forgetSessions: [],
    cacheSessions: [],
    create: [],
    update: [],
    permissionReply: [],
    permissionList: [],
    refreshPermissions: [],
    automationCreate: [],
    automationList: [],
    automationDelete: [],
    generate: [],
    formReply: [],
    formCancel: [],
    formList: [],
    refreshForms: [],
    detailsCalls: [],
    fixedTitles: [],
    releasedTitles: [],
    clearedFlags: [],
    order: [],
  };
  const sessionMap = new Map(sessions.map((s) => [s.id, s]));

  const defaultDetails = (id) => {
    if (detailsById[id]) return detailsById[id];
    const info = sessionMap.get(id) || { id, title: id };
    return {
      sessionID: id,
      title: info.title || id,
      agent: info.agent || "orchestrator",
      model: info.model || null,
      directory: "/tmp/demo",
      state: statusDetails?.state || "idle",
      outcome: statusDetails?.outcome ?? "succeeded",
      settled: statusDetails?.settled ?? true,
      permissionWaiting: false,
      pendingPermissionCount: 0,
      createdAt: 1,
      updatedAt: 2,
      descendantCount: 0,
      activeDescendants: [],
      descendants: undefined,
      lastOutput: { preview: "done", text: "done", truncated: false, fullLength: 4 },
      lastOutputError: null,
      lastOutputOmitted: false,
    };
  };

  const ctx = {
    location: { directory: "/tmp/demo" },
    tool: {
      async transform(cb) {
        cb({
          add(def) {
            tools[def.name] = def;
          },
        });
        return { async dispose() {} };
      },
    },
    session: {
      async list(input) {
        calls.list.push(input);
        return { data: sessions };
      },
      async get({ sessionID }) {
        const info = sessionMap.get(sessionID);
        if (!info) throw new Error(`not found: ${sessionID}`);
        return info;
      },
      async context() {
        if (contextResult !== null) return contextResult;
        return [{ type: "assistant", content: [{ type: "text", text: "done" }] }];
      },
      async prompt(input) {
        calls.prompt.push(input);
        calls.order.push("prompt");
        return {};
      },
      async synthetic(input) {
        calls.synthetic.push(input);
        return {};
      },
      async interrupt() {
        return { interrupted: true };
      },
      async update(input) {
        calls.update.push(input);
        calls.order.push("update");
        if (updateError) throw updateError;
        const info = sessionMap.get(input.sessionID);
        if (info && !updateNoop) info.title = input.title;
        return {};
      },
      async create(input) {
        calls.create.push(input);
        calls.order.push("create");
        const id = `ses_created_${calls.create.length}`;
        let title;
        if (createTitleMode === "same") title = input.title;
        else if (createTitleMode === "missing") title = undefined;
        else if (createTitleMode === "different") title = createTitleValue ?? "自动生成标题";
        else if (typeof createTitleMode === "function") title = createTitleMode(input);
        else title = input.title;
        const created = {
          id,
          title,
          agent: input.agent,
          location: input.location,
          model: createPersistModel ? input.model : undefined,
        };
        sessionMap.set(id, { ...created });
        return created;
      },
      async generate(input) {
        calls.generate.push(input);
        if (generateError) throw generateError;
        if (typeof generateImpl === "function") return generateImpl(input);
        if (generateResult !== undefined) return generateResult;
        return { text: "快速回答", tokens: { input: 10, output: 5 }, cost: 0.001 };
      },
    },
    agent: {
      async list() {
        calls.agentList.push(true);
        return { data: agents };
      },
    },
    model: {
      async list(input) {
        calls.modelList.push(input);
        if (modelListImpl) return modelListImpl(input);
        if (modelListResult !== undefined) return modelListResult;
        return { data: [] };
      },
      async default(input) {
        calls.modelDefault.push(input);
        return modelDefaultResult;
      },
    },
  };
  if (!hasRemove) delete ctx.session.remove;
  if (!hasModelApi) delete ctx.model;
  if (!hasAgentApi) delete ctx.agent;
  if (!hasGenerate) delete ctx.session.generate;
  ctx.session.form = {
    async reply(input) {
      calls.formReply.push(input);
      if (formReplyError) throw formReplyError;
      return {};
    },
    async cancel(input) {
      calls.formCancel.push(input);
      if (formCancelError) throw formCancelError;
      return {};
    },
    async list(input) {
      calls.formList.push(input);
      return { data: [] };
    },
  };
  if (!hasFormApi) delete ctx.session.form;
  ctx.permission = {
    async reply(input) {
      calls.permissionReply.push(input);
      if (permissionReplyError) throw permissionReplyError;
      return {};
    },
    async list(input) {
      calls.permissionList.push(input);
      return permissionListResult;
    },
  };
  if (!hasPermissionApi) delete ctx.permission;
  if (hasAutomationApi) {
    ctx.experimental = {
      automation: {
        async create(input) {
          calls.automationCreate.push(input);
          if (automationCreateError) throw automationCreateError;
          if (typeof automationCreateImpl === "function") return automationCreateImpl(input);
          if (automationCreateResult !== undefined) return automationCreateResult;
          return {
            id: "auto_1",
            name: input.name,
            status: "active",
            trigger: input.trigger,
            action: input.action,
            nextDueAt: 1700000000000,
            sessionID: input.sessionID,
            directory: input.directory,
          };
        },
        async list(input) {
          calls.automationList.push(input);
          if (automationListError) throw automationListError;
          if (typeof automationListImpl === "function") return automationListImpl(input);
          return automationListResult;
        },
        async delete(input) {
          calls.automationDelete.push(input);
          if (automationDeleteError) throw automationDeleteError;
          if (typeof automationDeleteImpl === "function") return automationDeleteImpl(input);
          if (Array.isArray(automationDeleteResults) && automationDeleteResults.length > 0) {
            return automationDeleteResults.shift();
          }
          return {};
        },
      },
    };
    if (!hasAutomationDelete) delete ctx.experimental.automation.delete;
  }

  ctx.session.remove = async function removeSession(input) {
    calls.remove.push(input);
    if (removeError) throw removeError;
    if (removeNoop) return;
    const toDelete = new Set([input.sessionID]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const s of sessionMap.values()) {
        if (s.parentID && toDelete.has(s.parentID) && !toDelete.has(s.id)) {
          toDelete.add(s.id);
          changed = true;
        }
      }
    }
    for (const id of toDelete) sessionMap.delete(id);
    sessions = sessions.filter((s) => !toDelete.has(s.id));
  };
  if (!hasRemove) delete ctx.session.remove;

  const pendingPermissions = (pendingPermissionsOption || []).map((r) => ({ ...r }));
  const pendingForms = new Map(
    (pendingFormsOption || []).filter((f) => f && f.id != null).map((f) => [String(f.id), { ...f }]),
  );

  const fixedTitleMap = new Map();
  if (initialFixedTitles && typeof initialFixedTitles === "object") {
    for (const [sessionID, title] of Object.entries(initialFixedTitles)) {
      if (typeof title === "string" && title.trim()) fixedTitleMap.set(sessionID, title.trim());
    }
  }
  const state = {
    registerFixedTitle(sessionID, title) {
      if (!sessionID || typeof title !== "string" || title.trim() === "") return null;
      const normalized = title.trim();
      fixedTitleMap.set(sessionID, normalized);
      calls.fixedTitles.push({ sessionID, title: normalized });
      return normalized;
    },
    releaseFixedTitle(sessionID) {
      calls.releasedTitles.push(sessionID);
      return fixedTitleMap.delete(sessionID);
    },
    getFixedTitle(sessionID) {
      return fixedTitleMap.get(sessionID) ?? null;
    },
    describeProject(info) {
      const workspace = info?.location?.directory ?? "/tmp/demo";
      return {
        projectID: info?.projectID ?? info?.projectId ?? null,
        projectName:
          info?.projectName ?? (workspace ? workspace.split("/").filter(Boolean).pop() || null : null),
        projectDirectory: workspace,
        workspace,
        subpath: info?.subpath ?? null,
        sessionPath: workspace,
      };
    },
    getPendingPermissions(sessionID) {
      return pendingPermissions.filter((r) => r.sessionID === sessionID);
    },
    getPendingPermission(requestID) {
      return pendingPermissions.find((r) => r.id === requestID || r.requestID === requestID) || null;
    },
    clearPendingPermission(requestID) {
      const idx = pendingPermissions.findIndex(
        (r) => r.id === requestID || r.requestID === requestID,
      );
      if (idx >= 0) {
        pendingPermissions.splice(idx, 1);
        return true;
      }
      return false;
    },
    async refreshPendingPermissions(sessionID) {
      calls.refreshPermissions.push(sessionID);
      if (typeof refreshPermissionsImpl === "function") {
        const items = await refreshPermissionsImpl(sessionID);
        if (Array.isArray(items)) {
          for (const item of items) {
            if (!pendingPermissions.some((r) => r.id === item.id)) pendingPermissions.push({ ...item });
          }
        }
      }
    },
    getPendingForm(formID, sessionID = null) {
      const record = pendingForms.get(String(formID));
      if (!record) return null;
      if (sessionID != null && record.sessionID !== sessionID) return null;
      return { ...record };
    },
    async refreshPendingForms(sessionID) {
      calls.refreshForms.push(sessionID);
      if (typeof refreshFormsImpl === "function") {
        const items = await refreshFormsImpl(sessionID);
        if (Array.isArray(items)) {
          for (const item of items) pendingForms.set(String(item.id), { ...item });
        }
      }
      return Array.from(pendingForms.values()).filter((f) => f.sessionID === sessionID);
    },
    clearPendingForm(formID) {
      return pendingForms.delete(String(formID));
    },
    cacheSession(info) {
      calls.cacheSessions.push(info);
    },
    peekSession(id) {
      const s = sessionMap.get(id);
      return s ? { title: s.title } : null;
    },
    deriveState() {
      return { state: "idle", outcome: "succeeded" };
    },
    isSupervisorSession(id) {
      return sessionMap.get(id)?.agent === "supervisor" || supervisorSessionIds.includes(id);
    },
    async getDescendants(id) {
      const out = [];
      const walk = (parentID, depth) => {
        for (const s of sessionMap.values()) {
          if (s.parentID === parentID) {
            out.push({
              id: s.id,
              title: s.title || "",
              agent: s.agent ?? null,
              state: "idle",
              depth,
            });
            walk(s.id, depth + 1);
          }
        }
      };
      walk(id, 1);
      return out;
    },
    forgetSessions(ids) {
      calls.forgetSessions.push(ids);
    },
    async resolveDefaultModelForAgent(agentName, directory) {
      if (typeof defaultModelsByAgent === "function") return defaultModelsByAgent(agentName, directory);
      if (defaultModelsByAgent && Object.prototype.hasOwnProperty.call(defaultModelsByAgent, agentName)) {
        return defaultModelsByAgent[agentName];
      }
      if (defaultModelResult) return defaultModelResult;
      return { model: null, source: null };
    },
    async getSessionInfo(id) {
      return sessionMap.get(id) || { id, title: id };
    },
    async refreshSession(id) {
      return sessionMap.get(id) || { id, title: id };
    },
    async getStatusDetails(id, opts) {
      calls.detailsCalls.push({ id, opts });
      if (typeof statusDetailsImpl === "function") return statusDetailsImpl(id, opts);
      return defaultDetails(id);
    },
    async getSessionDetails(id) {
      if (sessionDetailsById[id]) return sessionDetailsById[id];
      const base = defaultDetails(id);
      return {
        ...base,
        parentID: null,
        model: base.model || { providerID: "p", id: "m" },
        modelSource: "session",
        modelName: "Test Model",
        modelLimit: { context: 100000, input: null, output: 4096 },
        cumulativeTokens: {
          input: 1000,
          output: 200,
          reasoning: 50,
          cacheRead: 300,
          cacheWrite: 50,
          total: 1600,
          inputContext: 1350,
          cacheHitRate: (300 / 1350) * 100,
        },
        cost: 0.0123,
        latestCall: {
          model: { providerID: "p", id: "m" },
          usage: {
            input: 600,
            output: 100,
            reasoning: 20,
            cacheRead: 200,
            cacheWrite: 50,
            total: 970,
            inputContext: 850,
            cacheHitRate: (200 / 850) * 100,
          },
          cost: 0.002,
          completedAt: 1700000000000,
        },
        latestInputContext: 850,
        contextLimit: 100000,
        contextUsagePercent: 0.85,
      };
    },
  };

  const trackedMap = new Map();
  const policyMap = new Map();
  const store = {
    async setPolicy(sessionID, subagentKey, modelRef, setBy) {
      calls.policySet.push({ sessionID, subagentKey, modelRef, setBy });
      calls.order.push("setPolicy");
      if (policySetFails) throw new Error(policySetFails === true ? "setPolicy failed" : policySetFails);
      const entry = {
        providerID: modelRef.providerID,
        id: modelRef.id,
        ...(modelRef.variant ? { variant: modelRef.variant } : {}),
        set_by: setBy ?? null,
        updated_at: new Date().toISOString(),
      };
      policyMap.set(`${sessionID}|${subagentKey}`, { session_id: sessionID, subagent: subagentKey, ...entry });
      return entry;
    },
    async deletePolicy(sessionID, subagentKey) {
      return policyMap.delete(`${sessionID}|${subagentKey}`);
    },
    listPolicies(sessionID) {
      return Array.from(policyMap.values()).filter((p) => p.session_id === sessionID);
    },
    async trackTargets(sup, targets) {
      calls.trackTargets.push({ sup, targets: [...targets] });
      if (trackFails) throw new Error(trackFails === true ? "track write failed" : trackFails);
      const added = [];
      const existing = [];
      const now = new Date().toISOString();
      for (const target of targets) {
        if (!target || target === sup) continue;
        const key = `${sup}|${target}`;
        if (trackedMap.has(key)) existing.push(target);
        else {
          trackedMap.set(key, {
            supervisor_session_id: sup,
            target_session_id: target,
            updated_at: now,
          });
          added.push(target);
        }
      }
      const rules = Array.from(trackedMap.values())
        .filter((r) => r.supervisor_session_id === sup)
        .map((r) => ({ ...r }));
      return { added, existing, rules };
    },
    async removeWatchRules(sup, targets) {
      calls.removedWatches.push({ sup, targets });
      const removed = [];
      for (const target of targets) {
        const key = `${sup}|${target}`;
        if (trackedMap.delete(key)) {
          removed.push({ supervisor_session_id: sup, target_session_id: target });
        }
      }
      return removed;
    },
    listWatchesForSupervisor(sup) {
      return Array.from(trackedMap.values())
        .filter((r) => r.supervisor_session_id === sup)
        .map((r) => ({ ...r }));
    },
  };
  if (!hasTrackTargets) delete store.trackTargets;

  const watch = {
    clearFlagsForSupervisor(supervisorSessionID, targetSessionIDs) {
      calls.clearedFlags.push({ supervisorSessionID, targetSessionIDs });
    },
  };

  const config = {
    default_agent: "orchestrator",
    debug: false,
    ...(sessionAskTimeoutMs !== null && sessionAskTimeoutMs !== undefined
      ? { session_ask_timeout_ms: sessionAskTimeoutMs }
      : {}),
  };

  return {
    tools,
    calls,
    sessionMap,
    async register() {
      const deps = { config, store, state, watch };
      if (enabledToolNames !== undefined) deps.enabledToolNames = enabledToolNames;
      if (disabled !== undefined) deps.disabled = disabled;
      if (disabledReasons !== undefined) deps.disabledReasons = disabledReasons;
      await registerTools(ctx, deps);
      return tools;
    },
  };
}

const supCtx = { agent: "supervisor", sessionID: "ses_sup" };

async function quiet(fn) {
  const originalError = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = originalError;
  }
}

test("注册 17 个工具且 description 包含相应用法提示", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator" }] });
  await h.register();
  assert.deepEqual(SUPERVISOR_TOOL_NAMES, [
    "supervisor_session_list",
    "supervisor_session_create",
    "supervisor_session_status",
    "supervisor_session_details",
    "supervisor_session_messages",
    "supervisor_session_ask",
    "supervisor_session_send",
    "supervisor_session_rename",
    "supervisor_session_interrupt",
    "supervisor_session_delete",
    "supervisor_subagent_set_model",
    "supervisor_capabilities_get",
    "supervisor_permission_reply",
    "supervisor_form_reply",
    "supervisor_automation_create",
    "supervisor_automation_list",
    "supervisor_automation_delete",
  ]);
  assert.deepEqual(Object.keys(h.tools).sort(), [...SUPERVISOR_TOOL_NAMES].sort());
  for (const removed of ["supervisor_watch", "supervisor_list_watches", "supervisor_list_models"]) {
    assert.equal(removed in h.tools, false);
  }

  const d = (name) => h.tools[name].description;
  assert.ok(d("supervisor_session_list").includes("忽略所有 agent 为 supervisor"));
  assert.ok(d("supervisor_session_list").includes("反复全量列举"));
  assert.ok(d("supervisor_session_status").includes("反复查询"));
  assert.ok(d("supervisor_session_status").includes("后台通知"));
  const detailsDesc = d("supervisor_session_details");
  for (const kw of ["缓存命中率", "累计 tokens", "上下文", "最近一次", "supervisor_session_messages", "未知"]) {
    assert.ok(detailsDesc.includes(kw), `details description 缺少 ${kw}`);
  }
  assert.ok(d("supervisor_session_messages").includes("循环读取"));
  const askDesc = d("supervisor_session_ask");
  for (const kw of ["同步只读旁问", "ctx.session.generate", "目标会话不会收到", "不知道", "无记忆", "仅返回给 supervisor 作参考", "不要回灌给目标", "supervisor_session_send", "180000ms", "session_ask_timeout_ms", "事实验证"]) {
    assert.ok(askDesc.includes(kw), `session_ask description 缺少 ${kw}`);
  }
  const askProps = h.tools.supervisor_session_ask.input.properties;
  assert.equal(askProps.session_id.type, "string");
  assert.equal(askProps.question.type, "string");
  assert.ok(askProps.question.description.includes("不会发送给目标会话"));
  assert.ok(d("supervisor_session_send").includes("delivery"));
  assert.ok(d("supervisor_session_send").includes("后台通知"));
  assert.ok(d("supervisor_session_send").includes("不要引用/复述旁问结果"));
  assert.ok(d("supervisor_session_send").includes("刚才的 ask"));
  assert.ok(d("supervisor_session_create").includes("subagent_models"));
  assert.ok(d("supervisor_session_create").includes("supervisor_capabilities_get"));
  assert.ok(d("supervisor_session_interrupt").includes("中断后"));
  assert.ok(d("supervisor_subagent_set_model").includes("拒绝"));
  assert.ok(d("supervisor_capabilities_get").includes("default_agent"));
  assert.ok(d("supervisor_capabilities_get").includes("Agents"));
  assert.ok(d("supervisor_capabilities_get").includes("include_variants"));
  assert.ok(d("supervisor_capabilities_get").includes("include_disabled"));
  assert.ok(d("supervisor_session_rename").includes("不能重命名 supervisor 自身会话"));
  assert.ok(d("supervisor_permission_reply").includes("once"));
  assert.ok(d("supervisor_permission_reply").includes("always"));
  assert.ok(d("supervisor_permission_reply").includes("reject"));
  assert.ok(d("supervisor_form_reply").includes("external"));
  assert.ok(d("supervisor_form_reply").includes("cancel"));
  assert.ok(d("supervisor_form_reply").includes("用户明确授权"));
  assert.ok(d("supervisor_automation_create").includes("experimental"));
  assert.ok(d("supervisor_automation_list").includes("automation_id"));
  assert.ok(d("supervisor_automation_delete").includes("仅允许删除当前 supervisor"));
  assert.ok(d("supervisor_automation_delete").includes("dry_run"));
  assert.ok(d("supervisor_automation_delete").includes("即使任务已过期也不得自行清理"));
  assert.ok(!d("supervisor_automation_delete").includes("清理自己创建的过期任务"));
  const deleteDesc = d("supervisor_session_delete");
  for (const kw of ["仅当用户明确要求删除某个具体会话时才可调用", "不得自行", "级联删除", "不可恢复", "supervisor 自身会话", "dry_run"]) {
    assert.ok(deleteDesc.includes(kw), `delete description 缺少 ${kw}`);
  }
  // 参数 schema：无 watch/auto_watch 暴露，新增 subagent_models/form_reply/automation_delete
  const sendProps = h.tools.supervisor_session_send.input.properties;
  assert.equal("auto_watch" in sendProps, false);
  assert.ok(sendProps.delivery);
  const createProps = h.tools.supervisor_session_create.input.properties;
  assert.equal("auto_watch" in createProps, false);
  assert.equal(createProps.subagent_models.type, "object");
  assert.equal(createProps.subagent_models.additionalProperties.type, "string");
  const formProps = h.tools.supervisor_form_reply.input.properties;
  for (const key of ["session_id", "form_id", "answer", "cancel", "message"]) {
    assert.ok(key in formProps, `form_reply 缺少参数 ${key}`);
  }
  const autoDelProps = h.tools.supervisor_automation_delete.input.properties;
  assert.ok(autoDelProps.automation_id && autoDelProps.dry_run);
});
test("supervisor_session_list 忽略所有 supervisor 会话并注明数量", async () => {
  const sessions = [
    { id: "ses_a", agent: "orchestrator", title: "托管A", time: { updated: 1 } },
    { id: "ses_sup", agent: "supervisor", title: "Supervisor" },
    { id: "ses_b", agent: "orchestrator", title: "托管B", time: { updated: 2 } },
    { id: "ses_other_sup", agent: "supervisor", title: "Supervisor" },
  ];
  const h = createHarness({ sessions });
  await h.register();
  const res = await h.tools.supervisor_session_list.execute({}, supCtx);
  assert.ok(res.content.includes("托管A") && res.content.includes("托管B"), res.content);
  assert.ok(!res.content.includes("ses_sup") && !res.content.includes("ses_other_sup"), res.content);
  assert.ok(res.content.includes("已忽略 2 个 supervisor 会话"), res.content);
  assert.equal(h.calls.list[0].limit, 100);

  // limit 在忽略 supervisor 之后生效
  const limited = await h.tools.supervisor_session_list.execute({ limit: 1 }, supCtx);
  assert.ok(limited.content.includes("共 1 个"), limited.content);
  assert.ok(limited.content.includes("托管A"), limited.content);
  assert.ok(!limited.content.includes("托管B"));

  // 全部都是 supervisor 时仍注明忽略数量
  const onlySup = createHarness({ sessions: [{ id: "ses_sup_only", agent: "supervisor" }] });
  await onlySup.register();
  const empty = await onlySup.tools.supervisor_session_list.execute({}, supCtx);
  assert.ok(empty.content.includes("共 0 个"), empty.content);
  assert.ok(empty.content.includes("已忽略 1 个 supervisor 会话"), empty.content);
});

test("get_session_status 仅在存在 running 目标时追加等待提示", async () => {
  const runningHarness = createHarness({
    sessions: [{ id: "ses_run", agent: "orchestrator", title: "运行中" }],
    detailsById: {
      ses_run: {
        sessionID: "ses_run",
        title: "运行中",
        agent: "orchestrator",
        model: null,
        directory: "/tmp/demo",
        state: "running",
        outcome: null,
        settled: false,
        permissionWaiting: false,
        pendingPermissionCount: 0,
        createdAt: 1,
        updatedAt: 2,
        descendantCount: 0,
        activeDescendants: [],
        lastOutput: null,
        lastOutputOmitted: false,
      },
    },
  });
  await runningHarness.register();
  const runningRes = await runningHarness.tools.supervisor_session_status.execute(
    { session_id: "ses_run" },
    supCtx,
  );
  assert.ok(runningRes.content.includes("状态: running"), runningRes.content);
  assert.ok(
    runningRes.content.includes(
      "如仍需等待结果：通过 supervisor_session_send / supervisor_session_create 派发的目标会自动纳入后台通知（settled/failed/interrupted/permission-waiting/form-waiting），可结束回合等待通知；收到通知先核实再汇报；不必反复查询。",
    ),
    runningRes.content,
  );

  const idleHarness = createHarness({ sessions: [{ id: "ses_idle", agent: "orchestrator" }] });
  await idleHarness.register();
  const idleRes = await idleHarness.tools.supervisor_session_status.execute(
    { session_id: "ses_idle" },
    supCtx,
  );
  assert.ok(idleRes.content.includes("状态: idle | outcome: succeeded | settled: true"), idleRes.content);
  assert.ok(!idleRes.content.includes("如仍需等待结果"), idleRes.content);
});

test("session_send 默认 delivery=queue 并自动 trackTargets（无 watch 文案）", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();
  const res = await h.tools.supervisor_session_send.execute(
    { session_id: "ses_a", message: "请处理任务" },
    supCtx,
  );
  assert.ok(res.content.includes("已发送"), res.content);
  assert.ok(res.content.includes("delivery=queue"), res.content);
  assert.ok(!/watch/i.test(res.content), res.content);
  assert.equal(h.calls.prompt.length, 1);
  assert.equal(h.calls.prompt[0].delivery, "queue");
  assert.deepEqual(h.calls.trackTargets, [{ sup: "ses_sup", targets: ["ses_a"] }]);
});
test("supervisor_session_details 返回用量/模型信息且校验调用方", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();
  const res = await h.tools.supervisor_session_details.execute({ session_id: "ses_a" }, supCtx);
  assert.ok(res.content.includes("【托管A】 (ses_a)"), res.content);
  assert.ok(res.content.includes("会话累计: input=1000"), res.content);
  assert.ok(res.content.includes("total=1600"), res.content);
  assert.ok(res.content.includes("缓存命中率: 22.2%"), res.content);
  assert.ok(res.content.includes("最近一次输入上下文: 850 / 100000"), res.content);
  assert.ok(res.content.includes("模型名: Test Model"), res.content);

  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      () =>
        h.tools.supervisor_session_details.execute(
          { session_id: "ses_a" },
          { agent: "orchestrator", sessionID: "ses_a" },
        ),
      (err) => {
        assert.ok(err.message.includes("supervisor_session_details"), err.message);
        assert.ok(err.message.includes("仅 supervisor agent 可调用"), err.message);
        return true;
      },
    );
  } finally {
    console.error = originalError;
  }
});

test("supervisor_capabilities_get 完整覆盖模型/变体/禁用/过滤（原 list_models 能力）", async () => {
  const modelListResult = {
    location: {},
    data: [
      {
        id: "m1",
        modelID: "m1",
        providerID: "provA",
        name: "Model One",
        enabled: true,
        status: "active",
        variants: [{ id: "low" }, { id: "high" }],
        limit: { context: 1000, output: 100 },
      },
      {
        id: "m2",
        modelID: "m2",
        providerID: "provA",
        name: "Disabled Model",
        enabled: false,
        status: "disabled",
        variants: [],
      },
      {
        id: "m3",
        modelID: "m3",
        providerID: "provB",
        name: "Beta Model",
        enabled: true,
        status: "beta",
        variants: ["max"],
      },
      { providerID: "provA", name: "Bad" }, // 缺 id/modelID -> 跳过
      { providerID: "provC", modelID: "m4", name: "NoEnabledField" },
    ],
  };
  const h = createHarness({ modelListResult });
  await h.register();

  const all = await h.tools.supervisor_capabilities_get.execute({}, supCtx);
  assert.deepEqual(h.calls.modelList[0], { location: { directory: "/tmp/demo" } });
  assert.ok(all.content.includes("provA/m1 | 名称: Model One | 变体: #low, #high | 状态: active"), all.content);
  assert.ok(all.content.includes("provB/m3 | 名称: Beta Model | 变体: #max | 状态: beta"), all.content);
  assert.ok(all.content.includes("provC/m4 | 名称: NoEnabledField | 变体: 无 | 状态: active"), all.content);
  assert.ok(all.content.includes("命中 3 个"), all.content);
  assert.ok(all.content.includes("已隐藏 1 个禁用模型"), all.content);
  assert.ok(!all.content.includes("provA/m2"), all.content);
  assert.ok(!all.content.includes("bad"), all.content);
  assert.ok(all.content.includes("model 写法: provider/model 或 provider/model#variant"), all.content);

  // provider 精确、不区分大小写；禁用仍隐藏
  const byProvider = await h.tools.supervisor_capabilities_get.execute({ provider: "PROVA" }, supCtx);
  assert.ok(byProvider.content.includes("provA/m1"), byProvider.content);
  assert.ok(!byProvider.content.includes("provB/m3"), byProvider.content);
  assert.ok(byProvider.content.includes("已隐藏 1 个禁用模型"), byProvider.content);

  // include_disabled=true 显示禁用模型
  const withDisabled = await h.tools.supervisor_capabilities_get.execute(
    { provider: "prova", include_disabled: true },
    supCtx,
  );
  assert.ok(
    withDisabled.content.includes("provA/m2 | 名称: Disabled Model | 变体: 无 | 状态: disabled"),
    withDisabled.content,
  );
  assert.ok(!withDisabled.content.includes("已隐藏"), withDisabled.content);

  // filter 对 provider/model 与名称子串匹配（不区分大小写）
  const byName = await h.tools.supervisor_capabilities_get.execute({ filter: "beta" }, supCtx);
  assert.ok(byName.content.includes("provB/m3"), byName.content);
  assert.ok(!byName.content.includes("provA/m1"), byName.content);
  const byId = await h.tools.supervisor_capabilities_get.execute({ filter: "PROVA/M1" }, supCtx);
  assert.ok(byId.content.includes("provA/m1"), byId.content);
  assert.ok(!byId.content.includes("provB/m3"), byId.content);

  // include_variants=false 省略变体段
  const noVariants = await h.tools.supervisor_capabilities_get.execute(
    { filter: "Model One", include_variants: false },
    supCtx,
  );
  assert.ok(noVariants.content.includes("- provA/m1 | 名称: Model One | 状态: active"), noVariants.content);
  assert.ok(!noVariants.content.includes("变体:"), noVariants.content);

  // 过滤后为空
  const empty = await h.tools.supervisor_capabilities_get.execute({ filter: "no-such-model" }, supCtx);
  assert.ok(empty.content.includes("没有匹配的模型"), empty.content);

  // 指定 directory 传递
  await h.tools.supervisor_capabilities_get.execute({ directory: "/other" }, supCtx);
  assert.deepEqual(h.calls.modelList.at(-1), { location: { directory: "/other" } });
});

test("supervisor_capabilities_get 目录调用失败/为空回退无参调用；全失败时降级标注不可用", async () => {
  let call = 0;
  const h = createHarness({
    modelListImpl() {
      call += 1;
      if (call === 1) throw new Error("location list failed");
      return {
        data: [
          { id: "m", modelID: "m", providerID: "p", name: "Fallback", enabled: true, status: "active" },
        ],
      };
    },
  });
  await h.register();
  await quiet(async () => {
    const res = await h.tools.supervisor_capabilities_get.execute({}, supCtx);
    assert.ok(res.content.includes("p/m"), res.content);
    assert.equal(h.calls.modelList.length, 2);
    assert.equal(h.calls.modelList[1], undefined);
  });

  // 两个调用都抛错 -> 模型区明确降级，不整体失败
  const allFail = createHarness({
    modelListImpl() {
      throw new Error("all list failed");
    },
  });
  await allFail.register();
  await quiet(async () => {
    const degraded = await allFail.tools.supervisor_capabilities_get.execute({}, supCtx);
    assert.ok(degraded.content.includes("模型: 不可用（all list failed）"), degraded.content);
  });
});

test("supervisor_session_delete：拒绝 self/不存在，dry_run 预览子会话不删除", async () => {
  const sessions = [
    { id: "ses_target", title: "目标会话", agent: "orchestrator", model: { providerID: "p", id: "m" }, location: { directory: "/tmp/demo" } },
    { id: "ses_child", parentID: "ses_target", title: "子会话", agent: "oracle" },
    { id: "ses_sup_child", title: "另一个 supervisor", agent: "supervisor" },
  ];
  const h = createHarness({ sessions });
  await h.register();

  await assert.rejects(
    () => h.tools.supervisor_session_delete.execute({ session_id: "ses_sup" }, supCtx),
    /自身会话/,
  );
  await assert.rejects(
    () => h.tools.supervisor_session_delete.execute({ session_id: "ses_missing" }, supCtx),
    /不存在|无法读取/,
  );

  const preview = await h.tools.supervisor_session_delete.execute(
    { session_id: "ses_target", dry_run: true },
    supCtx,
  );
  assert.ok(preview.content.includes("dry_run"), preview.content);
  assert.ok(preview.content.includes("目标会话"), preview.content);
  assert.ok(preview.content.includes("模型 ID: p/m"), preview.content);
  assert.ok(preview.content.includes("级联删除的子会话（共 1 个）"), preview.content);
  assert.ok(preview.content.includes("子会话 (ses_child)"), preview.content);
  assert.equal(h.calls.remove.length, 0);
  assert.equal(h.calls.forgetSessions.length, 0);
  assert.ok(h.sessionMap.has("ses_target"));

  // 目标是 supervisor 会话时给出警告
  const supPreview = await h.tools.supervisor_session_delete.execute(
    { session_id: "ses_sup_child", dry_run: true },
    supCtx,
  );
  assert.ok(supPreview.content.includes("警告"), supPreview.content);
});

test("supervisor_session_delete：实际删除调用 remove、清理缓存/通知归属并核对级联子会话", async () => {
  const sessions = [
    { id: "ses_target", title: "目标会话", agent: "orchestrator", location: { directory: "/tmp/demo" } },
    { id: "ses_child", parentID: "ses_target", title: "子会话", agent: "oracle" },
    { id: "ses_keep", title: "保留会话", agent: "orchestrator" },
  ];
  const h = createHarness({ sessions });
  await h.register();
  const res = await h.tools.supervisor_session_delete.execute(
    { session_id: "ses_target" },
    supCtx,
  );
  assert.deepEqual(h.calls.remove, [{ sessionID: "ses_target" }]);
  assert.ok(res.content.includes("删除结果：成功"), res.content);
  assert.ok(res.content.includes("目标会话：已不存在"), res.content);
  assert.ok(res.content.includes("子会话全部已不存在 1/1"), res.content);
  assert.ok(res.content.includes("不可恢复"), res.content);
  assert.deepEqual(h.calls.forgetSessions, [["ses_target", "ses_child"]]);
  assert.deepEqual(h.calls.removedWatches, [
    { sup: "ses_sup", targets: ["ses_target", "ses_child"] },
  ]);
  assert.deepEqual(h.calls.clearedFlags, [
    { supervisorSessionID: "ses_sup", targetSessionIDs: ["ses_target", "ses_child"] },
  ]);
  assert.ok(!h.sessionMap.has("ses_target"));
  assert.ok(!h.sessionMap.has("ses_child"));
  assert.ok(h.sessionMap.has("ses_keep"));

  // 删除后仍可读取时给出“需检查”提示（remove 未真正删除）
  const noop = createHarness({
    sessions: [
      { id: "ses_target", title: "目标", agent: "orchestrator" },
      { id: "ses_child", parentID: "ses_target", title: "子", agent: "oracle" },
    ],
    removeNoop: true,
  });
  await noop.register();
  const still = await noop.tools.supervisor_session_delete.execute(
    { session_id: "ses_target" },
    supCtx,
  );
  assert.ok(still.content.includes("仍可读取（需检查）"), still.content);
  assert.ok(still.content.includes("仍可读取（需检查）：ses_child"), still.content);

  // 宿主不支持 remove
  const noRemove = createHarness({ sessions: [{ id: "ses_x", agent: "orchestrator" }], hasRemove: false });
  await noRemove.register();
  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      () => noRemove.tools.supervisor_session_delete.execute({ session_id: "ses_x" }, supCtx),
      /ctx\.session\.remove/,
    );
  } finally {
    console.error = originalError;
  }

  // 非 supervisor 拒绝
  console.error = () => {};
  try {
    await assert.rejects(
      () =>
        h.tools.supervisor_session_delete.execute(
          { session_id: "ses_keep" },
          { agent: "orchestrator", sessionID: "ses_keep" },
        ),
      /supervisor_session_delete/,
    );
  } finally {
    console.error = originalError;
  }
});

test("supervisor_session_create：省略 model 时回读并用 agent 默认模型解析，输出模型 ID", async () => {
  const h = createHarness({
    defaultModelResult: { model: { providerID: "p", id: "agent-m" }, source: "agent_default" },
    modelListResult: {
      data: [
        {
          id: "agent-m",
          modelID: "agent-m",
          providerID: "p",
          name: "Agent Model",
          enabled: true,
          status: "active",
        },
      ],
    },
  });
  await h.register();
  const res = await h.tools.supervisor_session_create.execute({ title: "新任务" }, supCtx);
  assert.ok(res.content.includes("- 模型 ID: p/agent-m"), res.content);
  assert.ok(res.content.includes("来源: agent_default"), res.content);
  assert.ok(res.content.includes("模型名: Agent Model"), res.content);
  assert.ok(!res.content.includes("（未指定）"), res.content);
  assert.equal(h.calls.create.length, 1);
  assert.ok(h.sessionMap.get("ses_created_1"));
  // 解析后的 model 写入 cacheSession
  const cached = h.calls.cacheSessions.at(-1);
  assert.equal(cached.model.providerID, "p");
  assert.equal(cached.model.id, "agent-m");
});

test("supervisor_session_create：显式 model 且创建结果无 model 时标注 requested；解析不到显示未知并提示 capabilities", async () => {
  const h = createHarness({ createPersistModel: false });
  await h.register();
  const explicit = await h.tools.supervisor_session_create.execute(
    { title: "显式模型", model: "prov/x#high" },
    supCtx,
  );
  assert.ok(explicit.content.includes("- 模型 ID: prov/x#high"), explicit.content);
  assert.ok(explicit.content.includes("来源: requested"), explicit.content);

  const unknown = await h.tools.supervisor_session_create.execute(
    { title: "无模型" },
    supCtx,
  );
  assert.ok(unknown.content.includes("- 模型 ID: 未知"), unknown.content);
  assert.ok(unknown.content.includes("supervisor_capabilities_get"), unknown.content);
  assert.ok(!unknown.content.includes("（未指定）"), unknown.content);
});

test("create_session(title)：标题匹配时 payload 带 title、不 update、固定标题后发送 prompt", async () => {
  const h = createHarness();
  await h.register();
  const res = await h.tools.supervisor_session_create.execute(
    { title: "  固定标题  ", prompt: "开始工作" },
    supCtx,
  );
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.create[0].title, "固定标题");
  assert.equal(h.calls.update.length, 0);
  assert.ok(res.content.includes("- title: 固定标题"), res.content);
  assert.deepEqual(h.calls.trackTargets, [{ sup: "ses_sup", targets: ["ses_created_1"] }]);
  assert.equal(h.calls.prompt.length, 1);
  assert.equal(h.calls.prompt[0].sessionID, "ses_created_1");
  assert.ok(h.calls.order.indexOf("create") < h.calls.order.indexOf("prompt"));
  assert.ok(!h.calls.order.includes("update"));
  assert.deepEqual(h.calls.fixedTitles, [{ sessionID: "ses_created_1", title: "固定标题" }]);

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_session_create.execute({ title: "x".repeat(201) }, supCtx),
      /title 过长/,
    );
  });
});

test("create_session(title)：create 返回标题缺失/不同时先 update 修正并确认，再发送 prompt", async () => {
  for (const mode of ["missing", "different"]) {
    const h = createHarness({
      createTitleMode: mode,
      createTitleValue: "自动生成标题",
    });
    await h.register();
    const res = await h.tools.supervisor_session_create.execute(
      { title: "我的托管标题", prompt: "执行任务" },
      supCtx,
    );
    assert.equal(h.calls.create[0].title, "我的托管标题");
    assert.equal(h.calls.update.length, 1, `${mode}: 应调用一次 update`);
    assert.deepEqual(h.calls.update[0], { sessionID: "ses_created_1", title: "我的托管标题" });
    assert.ok(res.content.includes("- title: 我的托管标题"), res.content);
    assert.equal(h.calls.prompt.length, 1);
    const updateIdx = h.calls.order.indexOf("update");
    const promptIdx = h.calls.order.indexOf("prompt");
    assert.ok(updateIdx >= 0 && promptIdx > updateIdx, `${mode}: update 必须在 prompt 之前`);
    assert.ok(h.calls.order.indexOf("create") < updateIdx);
    assert.deepEqual(h.calls.fixedTitles, [
      { sessionID: "ses_created_1", title: "我的托管标题" },
    ]);
    assert.equal(h.sessionMap.get("ses_created_1").title, "我的托管标题");
  }
});

test("create_session(title)：update 失败或回读仍不符时 reject，且不发 prompt/不注册追踪/不固定", async () => {
  const updateFail = createHarness({
    createTitleMode: "different",
    updateError: new Error("update boom"),
  });
  await updateFail.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        updateFail.tools.supervisor_session_create.execute(
          { title: "期望标题", prompt: "不应发送" },
          supCtx,
        ),
      (err) => {
        assert.ok(err.message.includes("ses_created_1"), err.message);
        assert.ok(err.message.includes("期望标题"), err.message);
        assert.ok(err.message.includes("update boom"), err.message);
        assert.ok(err.message.includes("未发送初始消息"), err.message);
        return true;
      },
    );
  });
  assert.equal(updateFail.calls.prompt.length, 0);
  assert.equal(updateFail.calls.trackTargets.length, 0);
  assert.deepEqual(updateFail.calls.fixedTitles, []);

  const mismatch = createHarness({
    createTitleMode: "different",
    createTitleValue: "自动标题",
    updateNoop: true,
  });
  await mismatch.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        mismatch.tools.supervisor_session_create.execute(
          { title: "期望标题", prompt: "不应发送" },
          supCtx,
        ),
      (err) => {
        assert.ok(err.message.includes("ses_created_1"), err.message);
        assert.ok(err.message.includes("期望标题"), err.message);
        assert.ok(err.message.includes("自动标题"), err.message);
        assert.ok(err.message.includes("标题确认失败"), err.message);
        assert.ok(err.message.includes("未发送初始消息"), err.message);
        return true;
      },
    );
  });
  assert.equal(mismatch.calls.update.length, 1);
  assert.equal(mismatch.calls.prompt.length, 0);
  assert.equal(mismatch.calls.trackTargets.length, 0);
  assert.deepEqual(mismatch.calls.fixedTitles, []);
});

test("create_session 不传 title：不改标题、不 update、不固定，prompt 正常发送", async () => {
  const h = createHarness();
  await h.register();
  const res = await h.tools.supervisor_session_create.execute({ prompt: "自动命名任务" }, supCtx);
  assert.equal("title" in h.calls.create[0], false);
  assert.equal(h.calls.update.length, 0);
  assert.equal(h.calls.prompt.length, 1);
  assert.deepEqual(h.calls.fixedTitles, []);
  assert.ok(res.content.includes("- title: (将由宿主自动命名)"), res.content);

  const autoNamed = createHarness({ createTitleMode: () => "宿主自动标题" });
  await autoNamed.register();
  const res2 = await autoNamed.tools.supervisor_session_create.execute({}, supCtx);
  assert.ok(res2.content.includes("- title: 宿主自动标题"), res2.content);
  assert.equal(autoNamed.calls.update.length, 0);
});

test("工具可见性 hook：supervisor 保留 supervisor_* 与 read/glob/grep，非 supervisor 只移除 supervisor_*", async () => {
  assert.deepEqual(SUPERVISOR_READONLY_TOOLS, ["read", "glob", "grep"]);
  let hook = null;
  const ctx = {
    session: {
      async hook(name, cb) {
        assert.equal(name, "context");
        hook = cb;
        return { async dispose() {} };
      },
    },
  };
  await registerToolVisibilityHook(ctx);
  assert.equal(typeof hook, "function");

  const allTools = [
    "supervisor_session_list",
    "supervisor_form_reply",
    "read",
    "glob",
    "grep",
    "bash",
    "shell",
    "edit",
    "write",
    "apply_patch",
    "subagent",
    "task",
    "question",
    "webfetch",
    "execute",
  ];

  // supervisor：只保留 supervisor_* 与只读文件工具
  const supTools = Object.fromEntries(allTools.map((name) => [name, { description: name, input: {} }]));
  await hook({ agent: "supervisor", sessionID: "ses_sup", tools: supTools });
  assert.deepEqual(
    Object.keys(supTools).sort(),
    ["glob", "grep", "read", "supervisor_session_list", "supervisor_form_reply"].sort(),
  );
  for (const blocked of ["bash", "shell", "edit", "write", "apply_patch", "subagent", "task", "question", "webfetch", "execute"]) {
    assert.ok(!(blocked in supTools), `supervisor 不应保留 ${blocked}`);
  }

  // 非 supervisor：只删除 supervisor_*，其他工具（含 read/glob/grep/bash）保持不变
  const normalTools = Object.fromEntries(allTools.map((name) => [name, { description: name, input: {} }]));
  await hook({ agent: "orchestrator", sessionID: "ses_work", tools: normalTools });
  assert.ok(!("supervisor_session_list" in normalTools));
  assert.ok(!("supervisor_form_reply" in normalTools));
  for (const kept of ["read", "glob", "grep", "bash", "edit", "write", "subagent"]) {
    assert.ok(kept in normalTools, `非 supervisor 应保留 ${kept}`);
  }

  // tools 缺失或为空时不报错
  await hook({ agent: "supervisor", tools: undefined });
  await hook({ agent: "supervisor", tools: {} });
  await hook(null);
});

test("session_send delivery 校验与 steer 透传；不再暴露 auto_watch 参数且自动追踪不受影响", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();
  const steer = await h.tools.supervisor_session_send.execute(
    { session_id: "ses_a", message: "紧急纠偏", delivery: "steer", auto_watch: false },
    supCtx,
  );
  assert.ok(steer.content.includes("delivery=steer"), steer.content);
  assert.ok(!steer.content.includes("auto_watch"), steer.content);
  assert.equal(h.calls.prompt.at(-1).delivery, "steer");
  assert.equal(h.calls.trackTargets.length, 1, "忽略未知 auto_watch 输入，仍自动追踪成功目标");

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_session_send.execute({ session_id: "ses_a", message: "x", delivery: "now" }, supCtx),
      /不支持的 delivery/,
    );
  });
});
test("session_create 创建成功自动 trackTargets（无 auto_watch 参数）", async () => {
  const h = createHarness();
  await h.register();
  const created = await h.tools.supervisor_session_create.execute(
    { title: "新任务", auto_watch: false },
    supCtx,
  );
  assert.ok(created.content.includes("已创建会话"), created.content);
  assert.ok(!/watch/i.test(created.content), created.content);
  assert.deepEqual(h.calls.trackTargets, [{ sup: "ses_sup", targets: ["ses_created_1"] }]);

  const before = h.calls.trackTargets.length;
  await h.tools.supervisor_session_create.execute({ title: "第二个" }, supCtx);
  assert.equal(h.calls.trackTargets.length, before + 1);
});
test("supervisor_session_list 显示项目/状态/模型默认并支持 projectID/projectName 过滤", async () => {
  const sessions = [
    {
      id: "ses_a",
      agent: "orchestrator",
      title: "任务A",
      projectID: "proj_1",
      location: { directory: "/work/alpha" },
      time: { updated: 1700000000000 },
    },
    {
      id: "ses_b",
      agent: "oracle",
      title: "任务B",
      model: { providerID: "p", id: "m" },
      projectID: "proj_2",
      location: { directory: "/work/beta" },
      time: { updated: 1700000001000 },
    },
  ];
  const h = createHarness({
    sessions,
    defaultModelsByAgent: {
      orchestrator: { model: { providerID: "prov", id: "agent-default" }, source: "agent_default" },
    },
  });
  await h.register();
  const res = await h.tools.supervisor_session_list.execute({}, supCtx);
  assert.ok(res.content.includes("任务A (ses_a)"), res.content);
  assert.ok(res.content.includes("outcome=succeeded"), res.content);
  assert.ok(res.content.includes("model=prov/agent-default（默认: agent_default）"), res.content);
  assert.ok(res.content.includes("model=p/m"), res.content);
  assert.ok(res.content.includes("project=alpha (proj_1)"), res.content);
  assert.ok(res.content.includes("project=beta (proj_2)"), res.content);
  assert.ok(!res.content.includes("（未指定）"), res.content);

  const byProjectId = await h.tools.supervisor_session_list.execute({ filter: "proj_2" }, supCtx);
  assert.ok(byProjectId.content.includes("ses_b"), byProjectId.content);
  assert.ok(!byProjectId.content.includes("ses_a"), byProjectId.content);
  const byProjectName = await h.tools.supervisor_session_list.execute({ filter: "ALPHA" }, supCtx);
  assert.ok(byProjectName.content.includes("ses_a"), byProjectName.content);
  assert.ok(!byProjectName.content.includes("ses_b"), byProjectName.content);
});

test("supervisor_capabilities_get 返回默认模型/agents/模型并支持过滤与不可用降级", async () => {
  const agents = [
    { id: "orchestrator", name: "Orchestrator", mode: "primary", model: { providerID: "p", id: "am" }, description: "主代理", hidden: false },
    { id: "oracle", name: "Oracle", mode: "subagent", description: "顾问", hidden: true },
  ];
  const modelListResult = {
    data: [
      { id: "m1", modelID: "m1", providerID: "provA", name: "Model One", enabled: true, status: "active", variants: [{ id: "low" }] },
      { id: "m2", modelID: "m2", providerID: "provB", name: "Model Two", enabled: false, status: "disabled", variants: [] },
    ],
  };
  const h = createHarness({
    agents,
    modelListResult,
    modelDefaultResult: { data: { providerID: "provA", id: "m1", modelID: "m1" } },
  });
  await h.register();
  const res = await h.tools.supervisor_capabilities_get.execute({}, supCtx);
  assert.ok(res.content.includes("配置 default_agent: orchestrator"), res.content);
  assert.ok(res.content.includes("全局默认模型: provA/m1"), res.content);
  assert.ok(res.content.includes("Agents（共 2 个）"), res.content);
  assert.ok(res.content.includes("orchestrator | name=Orchestrator | mode=primary | 默认模型: p/am"), res.content);
  assert.ok(res.content.includes("oracle | name=Oracle | mode=subagent | 默认模型: （未显式指定，随全局默认） | hidden: true"), res.content);
  assert.ok(res.content.includes("provA/m1 | 名称: Model One | 变体: #low | 状态: active"), res.content);
  assert.ok(res.content.includes("已隐藏 1 个禁用模型"), res.content);
  assert.deepEqual(h.calls.modelDefault[0], { location: { directory: "/tmp/demo" } });

  const filtered = await h.tools.supervisor_capabilities_get.execute(
    { provider: "provb", include_disabled: true, include_variants: false },
    supCtx,
  );
  assert.ok(filtered.content.includes("provB/m2"), filtered.content);
  assert.ok(!filtered.content.includes("provA/m1 |"), filtered.content);
  assert.ok(!filtered.content.includes("变体:"), filtered.content);

  // ctx 缺 model/agent 时明确降级
  const noApi = createHarness({ hasModelApi: false, hasAgentApi: false });
  await noApi.register();
  await quiet(async () => {
    const degraded = await noApi.tools.supervisor_capabilities_get.execute({}, supCtx);
    assert.ok(degraded.content.includes("全局默认模型: 不可用"), degraded.content);
    assert.ok(degraded.content.includes("Agents: 不可用（宿主未提供 ctx.agent.list）"), degraded.content);
    assert.ok(degraded.content.includes("模型: 不可用"), degraded.content);
  });
});

test("supervisor_session_rename 成功/校验/自身拒绝/回读不一致/缺失 update", async () => {
  const h = createHarness({
    sessions: [
      { id: "ses_a", agent: "orchestrator", title: "旧标题" },
      { id: "ses_b", agent: "oracle", title: "拒绝改名" },
    ],
  });
  await h.register();
  const ok = await h.tools.supervisor_session_rename.execute(
    { session_id: "ses_a", title: "  新标题  " },
    supCtx,
  );
  assert.ok(ok.content.includes("已重命名：旧标题 (ses_a) -> 新标题"), ok.content);
  assert.deepEqual(h.calls.update.at(-1), { sessionID: "ses_a", title: "新标题" });

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_session_rename.execute({ session_id: "ses_a", title: "   " }, supCtx),
      /title|缺少/,
    );
    await assert.rejects(
      () => h.tools.supervisor_session_rename.execute({ session_id: "ses_a", title: "x".repeat(201) }, supCtx),
      /title 过长/,
    );
    await assert.rejects(
      () => h.tools.supervisor_session_rename.execute({ session_id: "ses_sup", title: "改自己" }, supCtx),
      /不能重命名 supervisor 自身会话/,
    );
    await assert.rejects(
      () => h.tools.supervisor_session_rename.execute({ session_id: "ses_missing", title: "x" }, supCtx),
      /目标会话不存在/,
    );
  });

  // 回读标题不一致时如实提示
  const mismatch = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "旧" }],
    updateNoop: true,
  });
  await mismatch.register();
  const res = await mismatch.tools.supervisor_session_rename.execute(
    { session_id: "ses_a", title: "新" },
    supCtx,
  );
  assert.ok(res.content.includes("已重命名：旧 (ses_a) -> 旧"), res.content);
  assert.ok(res.content.includes("已调用更新但回读标题为"), res.content);
});

test("supervisor_permission_reply 校验 pending、透传 decision/message 并清理记录", async () => {
  const pending = [
    {
      id: "perm_1",
      sessionID: "ses_a",
      action: "bash",
      resources: ["rm -rf /tmp/x", "ls"],
      save: ["bash"],
      message: "需要执行命令",
      source: { type: "tool", id: "tool_1", messageID: "m1" },
    },
    { id: "perm_2", sessionID: "ses_a", action: "edit", resources: ["a.js"] },
    { id: "perm_3", sessionID: "ses_a", action: "write", resources: ["b.js"] },
  ];
  const h = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    pendingPermissions: pending,
  });
  await h.register();

  const once = await h.tools.supervisor_permission_reply.execute(
    { session_id: "ses_a", request_id: "perm_1", decision: "once", message: "  仅此一次  " },
    supCtx,
  );
  assert.ok(once.content.includes("已回复权限请求"), once.content);
  assert.ok(once.content.includes("permission: bash"), once.content);
  assert.ok(once.content.includes("request: perm_1"), once.content);
  assert.ok(once.content.includes("decision: once（仅本次允许）"), once.content);
  assert.ok(once.content.includes("message: 仅此一次"), once.content);
  assert.deepEqual(h.calls.permissionReply.at(-1), {
    sessionID: "ses_a",
    requestID: "perm_1",
    decision: "once",
    message: "仅此一次",
  });

  const always = await h.tools.supervisor_permission_reply.execute(
    { session_id: "ses_a", request_id: "perm_2", decision: "always" },
    supCtx,
  );
  assert.ok(always.content.includes("decision: always（总是允许）"), always.content);
  assert.deepEqual(h.calls.permissionReply.at(-1), {
    sessionID: "ses_a",
    requestID: "perm_2",
    decision: "always",
  });

  const reject = await h.tools.supervisor_permission_reply.execute(
    { session_id: "ses_a", request_id: "perm_3", decision: "reject", message: "改用只读方案" },
    supCtx,
  );
  assert.ok(reject.content.includes("decision: reject（拒绝）"), reject.content);

  // 已清理：再次回复同一 request 应报未找到
  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_permission_reply.execute(
        { session_id: "ses_a", request_id: "perm_1", decision: "once" },
        supCtx,
      ),
      /未找到待处理权限请求/,
    );
    await assert.rejects(
      () => h.tools.supervisor_permission_reply.execute(
        { session_id: "ses_a", request_id: "perm_x", decision: "maybe" },
        supCtx,
      ),
      /不支持的 decision/,
    );
    await assert.rejects(
      () => h.tools.supervisor_permission_reply.execute(
        { session_id: "ses_a", request_id: "perm_x", decision: "once", message: "x".repeat(1001) },
        supCtx,
      ),
      /message 过长/,
    );
  });

  // 初始不在 state，但 refreshPendingPermissions 后出现
  const refreshed = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    refreshPermissionsImpl(sessionID) {
      return [{ id: "perm_live", sessionID, action: "shell", resources: ["echo hi"] }];
    },
  });
  await refreshed.register();
  const res2 = await refreshed.tools.supervisor_permission_reply.execute(
    { session_id: "ses_a", request_id: "perm_live", decision: "once" },
    supCtx,
  );
  assert.ok(res2.content.includes("request: perm_live"), res2.content);
  assert.deepEqual(refreshed.calls.refreshPermissions, ["ses_a"]);

  // 无 API
  const noApi = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator" }],
    pendingPermissions: [{ id: "perm_1", sessionID: "ses_a", action: "bash" }],
    hasPermissionApi: false,
  });
  await noApi.register();
  await quiet(async () => {
    await assert.rejects(
      () => noApi.tools.supervisor_permission_reply.execute(
        { session_id: "ses_a", request_id: "perm_1", decision: "once" },
        supCtx,
      ),
      /ctx\.permission\.reply/,
    );
  });

  // 回复抛错
  const failing = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator" }],
    pendingPermissions: [{ id: "perm_1", sessionID: "ses_a", action: "bash" }],
    permissionReplyError: new Error("host rejected"),
  });
  await failing.register();
  await quiet(async () => {
    await assert.rejects(
      () => failing.tools.supervisor_permission_reply.execute(
        { session_id: "ses_a", request_id: "perm_1", decision: "once" },
        supCtx,
      ),
      /回复权限请求失败：host rejected/,
    );
  });
});

test("supervisor_automation_create 校验 trigger/action、映射目标并返回摘要", async () => {
  const h = createHarness();
  await h.register();
  const res = await h.tools.supervisor_automation_create.execute(
    {
      name: "早报",
      trigger: { type: "cron", cron: "0 9 * * *", tz: "Asia/Shanghai" },
      action: { type: "prompt", prompt: "汇总进度" },
      expires: 1700000099000,
      timeout: 30000,
    },
    supCtx,
  );
  assert.ok(res.content.includes("已创建定时任务"), res.content);
  assert.ok(res.content.includes("id: auto_1"), res.content);
  assert.ok(res.content.includes("trigger: cron 0 9 * * * tz=Asia/Shanghai"), res.content);
  assert.ok(res.content.includes("target: session:ses_sup"), res.content);
  const sent = h.calls.automationCreate.at(-1);
  assert.equal(sent.sessionID, "ses_sup");
  assert.equal(sent.directory, "/tmp/demo");
  assert.deepEqual(sent.trigger, { type: "cron", cron: "0 9 * * *", tz: "Asia/Shanghai" });
  assert.equal(sent.action.to, undefined);
  assert.equal(sent.expires, 1700000099000);
  assert.equal(sent.timeout, 30000);

  // target_session_id 映射到 action.to.session
  await h.tools.supervisor_automation_create.execute(
    {
      name: "提醒",
      trigger: { type: "every", every: 60000 },
      action: { type: "prompt", prompt: "检查进度" },
      target_session_id: "ses_a",
    },
    supCtx,
  );
  assert.deepEqual(h.calls.automationCreate.at(-1).action.to, { session: "ses_a" });

  // event 触发 + shell / code 动作
  const shellRes = await h.tools.supervisor_automation_create.execute(
    {
      name: "清理",
      trigger: { type: "event", server: "local", event: "done", args: { a: 1 } },
      action: { type: "shell", command: "echo done" },
    },
    supCtx,
  );
  assert.ok(shellRes.content.includes("event local:done"), shellRes.content);
  assert.ok(shellRes.content.includes("shell: echo done"), shellRes.content);
  assert.ok(!shellRes.content.includes("- target:"), shellRes.content);
  assert.ok(!shellRes.content.includes("当前 supervisor 会话"), shellRes.content);
  const codeRes = await h.tools.supervisor_automation_create.execute(
    {
      name: "代码",
      trigger: { type: "at", at: "2026-01-01T00:00:00Z" },
      action: { type: "code", code: "return 1", args: [1] },
    },
    supCtx,
  );
  assert.ok(codeRes.content.includes("trigger: at 2026-01-01T00:00:00Z"), codeRes.content);
  assert.ok(!codeRes.content.includes("- target:"), codeRes.content);
  assert.ok(!codeRes.content.includes("当前 supervisor 会话"), codeRes.content);
  assert.deepEqual(h.calls.automationCreate.at(-1).action.args, [1]);

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_automation_create.execute(
        { name: "x", trigger: { type: "never" }, action: { type: "prompt", prompt: "p" } },
        supCtx,
      ),
      /不支持的 trigger\.type/,
    );
    await assert.rejects(
      () => h.tools.supervisor_automation_create.execute(
        { name: "x", trigger: { type: "cron" }, action: { type: "prompt", prompt: "p" } },
        supCtx,
      ),
      /cron/,
    );
    await assert.rejects(
      () => h.tools.supervisor_automation_create.execute(
        { name: "x", trigger: { type: "every", every: 1000 }, action: { type: "prompt", prompt: "  " } },
        supCtx,
      ),
      /action\.type=prompt/,
    );
    await assert.rejects(
      () => h.tools.supervisor_automation_create.execute(
        { name: "x", trigger: { type: "every", every: 1000 }, action: { type: "shell" } },
        supCtx,
      ),
      /action\.type=shell/,
    );
    await assert.rejects(
      () => h.tools.supervisor_automation_create.execute(
        {
          name: "x",
          trigger: { type: "every", every: 1000 },
          action: { type: "shell", command: "ls" },
          target_session_id: "ses_a",
        },
        supCtx,
      ),
      /target_session_id 仅适用于/,
    );
  });

  // 缺 API
  const noApi = createHarness({ hasAutomationApi: false });
  await noApi.register();
  await quiet(async () => {
    await assert.rejects(
      () => noApi.tools.supervisor_automation_create.execute(
        { name: "x", trigger: { type: "every", every: 1000 }, action: { type: "prompt", prompt: "p" } },
        supCtx,
      ),
      /ctx\.experimental\.automation\.create/,
    );
    await assert.rejects(
      () => noApi.tools.supervisor_automation_list.execute({}, supCtx),
      /ctx\.experimental\.automation\.list/,
    );
  });
});

test("supervisor_automation_list 默认只列自己的、all 列项目全部、详情与找不到报错", async () => {
  const item1 = {
    id: "auto_a",
    name: "我的任务",
    sessionID: "ses_sup",
    projectID: "proj_1",
    directory: "/tmp/demo",
    status: "active",
    trigger: { type: "cron", cron: "0 9 * * *" },
    action: { type: "prompt", prompt: "汇报进度", to: { session: "ses_a" } },
    nextDueAt: 1700000000000,
    expires: null,
    timeout: 1000,
    runCount: 2,
    lastRunAt: 1700000000000,
    lastOutcome: "succeeded",
    lastOutput: "上一次输出摘要",
    running: false,
    state: { ok: true },
  };
  const item2 = {
    id: "auto_b",
    name: "别人的任务",
    sessionID: "ses_other",
    status: "paused",
    trigger: { type: "every", every: 60000 },
    action: { type: "shell", command: "ls -la" },
  };
  const h = createHarness({
    automationListImpl(input) {
      if (input.sessionID) return { data: [item1] };
      return [item1, item2];
    },
  });
  await h.register();
  const own = await h.tools.supervisor_automation_list.execute({}, supCtx);
  assert.deepEqual(h.calls.automationList.at(-1), { sessionID: "ses_sup" });
  assert.ok(own.content.includes("sessionID=ses_sup"), own.content);
  assert.ok(own.content.includes("共 1 个"), own.content);
  assert.ok(own.content.includes("我的任务 (auto_a)"), own.content);
  assert.ok(own.content.includes("trigger=cron 0 9 * * *"), own.content);
  assert.ok(own.content.includes("runCount=2"), own.content);

  const all = await h.tools.supervisor_automation_list.execute({ all: true }, supCtx);
  assert.deepEqual(h.calls.automationList.at(-1), { directory: "/tmp/demo" });
  assert.ok(all.content.includes("共 2 个"), all.content);
  assert.ok(all.content.includes("别人的任务 (auto_b)"), all.content);
  const promptListLine = all.content.split("\n").find((l) => l.includes("我的任务 (auto_a)"));
  assert.ok(promptListLine.includes("target=session:ses_a"), all.content);
  const shellListLine = all.content.split("\n").find((l) => l.includes("别人的任务 (auto_b)"));
  assert.ok(!shellListLine.includes("target="), shellListLine);
  const shellDetail = await h.tools.supervisor_automation_list.execute(
    { automation_id: "auto_b" },
    supCtx,
  );
  assert.ok(!shellDetail.content.includes("- target:"), shellDetail.content);
  assert.ok(!shellDetail.content.includes("当前 supervisor 会话"), shellDetail.content);

  // all=true 查看其他 supervisor 的 prompt 任务：用实际 item.sessionID 而非当前 supervisor 会话
  const otherHarness = createHarness({
    automationListImpl(input) {
      if (input.sessionID) return { data: [] };
      return [
        {
          id: "auto_other",
          name: "其他任务",
          sessionID: "ses_other",
          status: "active",
          trigger: { type: "every", every: 1000 },
          action: { type: "prompt", prompt: "hi" },
        },
      ];
    },
  });
  await otherHarness.register();
  const otherAll = await otherHarness.tools.supervisor_automation_list.execute(
    { all: true },
    supCtx,
  );
  assert.ok(otherAll.content.includes("target=session:ses_other"), otherAll.content);
  assert.ok(!otherAll.content.includes("当前 supervisor 会话"), otherAll.content);

  const detail = await h.tools.supervisor_automation_list.execute(
    { automation_id: "auto_a" },
    supCtx,
  );
  assert.ok(detail.content.includes("定时任务详情：我的任务 (auto_a)"), detail.content);
  assert.ok(detail.content.includes("lastOutput 摘要: 上一次输出摘要"), detail.content);
  assert.ok(detail.content.includes("target: session:ses_a"), detail.content);
  assert.ok(detail.content.includes("runCount: 2"), detail.content);
  assert.ok(detail.content.includes("state: {\"ok\":true}"), detail.content);

  const empty = createHarness({ automationListResult: { data: [] } });
  await empty.register();
  const emptyRes = await empty.tools.supervisor_automation_list.execute({}, supCtx);
  assert.ok(emptyRes.content.includes("（没有定时任务）"), emptyRes.content);

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_automation_list.execute({ automation_id: "auto_missing" }, supCtx),
      /未找到定时任务：auto_missing/,
    );
    await assert.rejects(
      () => h.tools.supervisor_automation_list.execute({ all: "yes" }, supCtx),
      /all 必须是布尔值/,
    );
  });
});

test("supervisor_session_messages last_assistant_only 展示 assistant 错误（无文本/有文本）", async () => {
  const sessions = [{ id: "ses_a", agent: "orchestrator", title: "托管A" }];
  const errOnly = createHarness({
    sessions,
    contextResult: [
      {
        type: "assistant",
        error: { type: "APIError", message: "rate limited", status: 429 },
      },
    ],
  });
  await errOnly.register();
  const res1 = await errOnly.tools.supervisor_session_messages.execute(
    { session_id: "ses_a", last_assistant_only: true },
    supCtx,
  );
  assert.ok(res1.content.includes("最后 assistant 失败（无文本输出）："), res1.content);
  assert.ok(res1.content.includes("APIError: rate limited (status=429)"), res1.content);

  const textAndErr = createHarness({
    sessions,
    contextResult: [
      {
        type: "assistant",
        content: [{ type: "text", text: "部分输出内容" }],
        error: { type: "APIError", message: "timeout" },
      },
    ],
  });
  await textAndErr.register();
  const res2 = await textAndErr.tools.supervisor_session_messages.execute(
    { session_id: "ses_a", last_assistant_only: true },
    supCtx,
  );
  assert.ok(res2.content.includes("部分输出内容"), res2.content);
  assert.ok(res2.content.includes("最近 assistant 记录有错误：APIError: timeout"), res2.content);

  const noText = createHarness({
    sessions,
    contextResult: [{ type: "user", text: "hi" }],
  });
  await noText.register();
  const res3 = await noText.tools.supervisor_session_messages.execute(
    { session_id: "ses_a", last_assistant_only: true },
    supCtx,
  );
  assert.ok(res3.content.includes("暂无 assistant 文本输出"), res3.content);
});

test("supervisor_session_rename：已有固定标题时先更新固定标题；update 失败恢复旧固定标题", async () => {
  const sessions = [{ id: "ses_a", agent: "orchestrator", title: "旧标题" }];
  const h = createHarness({ sessions, initialFixedTitles: { ses_a: "旧标题" } });
  await h.register();
  const res = await h.tools.supervisor_session_rename.execute(
    { session_id: "ses_a", title: "新固定标题" },
    supCtx,
  );
  assert.ok(res.content.includes("已重命名：旧标题 (ses_a) -> 新固定标题"), res.content);
  assert.deepEqual(h.calls.fixedTitles, [{ sessionID: "ses_a", title: "新固定标题" }]);
  assert.deepEqual(h.calls.update, [{ sessionID: "ses_a", title: "新固定标题" }]);

  const failing = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "旧标题" }],
    initialFixedTitles: { ses_a: "旧标题" },
    updateError: new Error("update boom"),
  });
  await failing.register();
  await quiet(async () => {
    await assert.rejects(
      () => failing.tools.supervisor_session_rename.execute(
        { session_id: "ses_a", title: "新固定标题" },
        supCtx,
      ),
      /重命名会话 ses_a 失败：update boom/,
    );
  });
  // 先注册新标题，update 失败后恢复旧固定标题
  assert.deepEqual(failing.calls.fixedTitles, [
    { sessionID: "ses_a", title: "新固定标题" },
    { sessionID: "ses_a", title: "旧标题" },
  ]);
  assert.equal(failing.sessionMap.get("ses_a").title, "旧标题");
});

test("supervisor_session_rename 拒绝重命名任何 supervisor 会话", async () => {
  const h = createHarness({
    sessions: [{ id: "ses_other_sup", agent: "supervisor", title: "其他 supervisor" }],
  });
  await h.register();
  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_session_rename.execute(
        { session_id: "ses_other_sup", title: "改名" },
        supCtx,
      ),
      /不能重命名 supervisor 会话/,
    );
  });
  assert.equal(h.calls.update.length, 0);
});

test("supervisor_session_create 拒绝 agent=supervisor（大小写不敏感）", async () => {
  const h = createHarness();
  await h.register();
  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_session_create.execute({ agent: "supervisor" }, supCtx),
      /不能通过 supervisor_session_create 创建 agent=supervisor/,
    );
    await assert.rejects(
      () => h.tools.supervisor_session_create.execute({ agent: "Supervisor", title: "x" }, supCtx),
      /不能通过 supervisor_session_create 创建 agent=supervisor/,
    );
  });
  assert.equal(h.calls.create.length, 0);
});

test("session_send / session_create 自动 trackTargets 失败时仅提示、不影响操作（无 watch 文案）", async () => {
  const sendH = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    trackFails: "track store down",
  });
  await sendH.register();
  await quiet(async () => {
    const res = await sendH.tools.supervisor_session_send.execute(
      { session_id: "ses_a", message: "任务" },
      supCtx,
    );
    assert.ok(res.content.includes("已发送"), res.content);
    assert.ok(res.content.includes("后台自动通知注册失败（不影响操作）：track store down"), res.content);
    assert.ok(!/watch/i.test(res.content), res.content);
  });

  const createH = createHarness({ trackFails: true });
  await createH.register();
  await quiet(async () => {
    const res = await createH.tools.supervisor_session_create.execute({ title: "任务" }, supCtx);
    assert.ok(res.content.includes("已创建会话"), res.content);
    assert.ok(res.content.includes("后台自动通知注册失败（不影响操作）"), res.content);
    assert.ok(!/watch/i.test(res.content), res.content);
  });

  const missing = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    hasTrackTargets: false,
  });
  await missing.register();
  await quiet(async () => {
    const res = await missing.tools.supervisor_session_send.execute(
      { session_id: "ses_a", message: "任务" },
      supCtx,
    );
    assert.ok(res.content.includes("已发送"), res.content);
    assert.ok(res.content.includes("store.trackTargets 不可用"), res.content);
  });
});

test("session_create(subagent_models)：创建后/发送 prompt 前批量写入策略并返回摘要", async () => {
  const h = createHarness({ agents: [{ id: "oracle", name: "Oracle" }] });
  await h.register();
  const res = await h.tools.supervisor_session_create.execute(
    {
      title: "策略任务",
      prompt: "开始工作",
      subagent_models: { oracle: "prov/m#high", "My-Agent": "p2/m2" },
    },
    supCtx,
  );
  assert.ok(res.content.includes("- 子代理模型策略:"), res.content);
  assert.ok(res.content.includes("- oracle: prov/m#high"), res.content);
  assert.ok(res.content.includes("- My-Agent: p2/m2"), res.content);
  assert.deepEqual(
    h.calls.policySet.map((p) => ({
      sessionID: p.sessionID,
      subagentKey: p.subagentKey,
      modelRef: p.modelRef,
      setBy: p.setBy,
    })),
    [
      { sessionID: "ses_created_1", subagentKey: "oracle", modelRef: { providerID: "prov", id: "m", variant: "high" }, setBy: "ses_sup" },
      { sessionID: "ses_created_1", subagentKey: "my-agent", modelRef: { providerID: "p2", id: "m2" }, setBy: "ses_sup" },
    ],
  );
  const order = h.calls.order.filter((x) => ["create", "setPolicy", "prompt"].includes(x));
  assert.deepEqual(order, ["create", "setPolicy", "setPolicy", "prompt"]);
  assert.equal(h.calls.trackTargets.length, 1);

  // 空对象允许为 no-op，不写策略
  const empty = createHarness({ agents: [] });
  await empty.register();
  const res2 = await empty.tools.supervisor_session_create.execute(
    { prompt: "x", subagent_models: {} },
    supCtx,
  );
  assert.ok(!res2.content.includes("子代理模型策略"), res2.content);
  assert.equal(empty.calls.policySet.length, 0);
  assert.equal(empty.calls.prompt.length, 1);
});

test("session_create(subagent_models)：非法输入在创建前报错、策略写入失败不发 prompt/不追踪", async () => {
  const h = createHarness();
  await h.register();
  await quiet(async () => {
    for (const [subagent_models, pattern] of [
      [["oracle", "p/m"], /subagent_models 必须是对象/],
      ["bad", /subagent_models 必须是对象/],
      [{ "": "p/m" }, /key（agent）不能为空/],
      [{ oracle: "" }, /必须是非空模型字符串/],
      [{ oracle: 123 }, /必须是非空模型字符串/],
      [{ oracle: "bad-model" }, /模型无效/],
    ]) {
      await assert.rejects(
        () =>
          h.tools.supervisor_session_create.execute(
            { title: "x", prompt: "不应发送", subagent_models },
            supCtx,
          ),
        pattern,
      );
    }
  });
  assert.equal(h.calls.create.length, 0);
  assert.equal(h.calls.prompt.length, 0);
  assert.equal(h.calls.trackTargets.length, 0);

  const failing = createHarness({
    agents: [{ id: "oracle" }],
    policySetFails: "policy write boom",
  });
  await failing.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        failing.tools.supervisor_session_create.execute(
          { title: "x", prompt: "不应发送", subagent_models: { oracle: "p/m" } },
          supCtx,
        ),
      (err) => {
        assert.ok(err.message.includes("ses_created_1"), err.message);
        assert.ok(err.message.includes("子代理模型策略写入失败"), err.message);
        assert.ok(err.message.includes("oracle: p/m"), err.message);
        assert.ok(err.message.includes("policy write boom"), err.message);
        assert.ok(err.message.includes("未发送初始消息"), err.message);
        return true;
      },
    );
  });
  assert.equal(failing.calls.create.length, 1);
  assert.equal(failing.calls.prompt.length, 0);
  assert.equal(failing.calls.trackTargets.length, 0);
});

const FORM_FIELDS = [
  { key: "name", type: "string", required: true },
  {
    key: "role",
    type: "string",
    required: true,
    options: [{ value: "dev", label: "Dev" }, { value: "ops" }],
  },
  { key: "count", type: "integer", required: true },
  { key: "ratio", type: "number" },
  { key: "confirm", type: "boolean", required: true },
  {
    key: "tags",
    type: "multiselect",
    options: [{ value: "a" }, { value: "b" }, { value: "c" }],
    minItems: 1,
    maxItems: 2,
  },
  { key: "secret", type: "string", external: true },
  { key: "note", type: "string", hidden: true },
  { key: "cond", type: "string", required: true, when: { field: "role", equals: "ops" } },
];

function pendingFormHarness(extra = {}) {
  return createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    pendingForms: [
      { id: "form_1", sessionID: "ses_a", title: "配置表单", fields: FORM_FIELDS },
      { id: "form_other", sessionID: "ses_other", title: "别人的表单", fields: [] },
    ],
    ...extra,
  });
}

test("supervisor_form_reply：回答校验通过并透传 answer，成功后清理表单", async () => {
  const h = pendingFormHarness();
  await h.register();
  const answer = { name: "n", role: "dev", count: 2, confirm: true, tags: ["a", "b"] };
  const res = await h.tools.supervisor_form_reply.execute(
    { session_id: "ses_a", form_id: "form_1", answer },
    supCtx,
  );
  assert.ok(res.content.includes("已回复表单请求"), res.content);
  assert.ok(res.content.includes("form_id: form_1"), res.content);
  assert.ok(res.content.includes("已回答（表单已处理）"), res.content);
  assert.deepEqual(h.calls.refreshForms, ["ses_a"]);
  assert.deepEqual(h.calls.formReply, [{ sessionID: "ses_a", formID: "form_1", answer }]);

  // 已清理：再次回复同一表单报错
  await quiet(async () => {
    await assert.rejects(
      () =>
        h.tools.supervisor_form_reply.execute(
          { session_id: "ses_a", form_id: "form_1", answer },
          supCtx,
        ),
      /表单不存在、不属于该会话或已处理/,
    );
  });
});

test("supervisor_form_reply：取消表单（message 透传）与参数二选一校验", async () => {
  const h = pendingFormHarness();
  await h.register();
  const res = await h.tools.supervisor_form_reply.execute(
    { session_id: "ses_a", form_id: "form_1", cancel: true, message: "  暂不处理  " },
    supCtx,
  );
  assert.ok(res.content.includes("已取消表单请求"), res.content);
  assert.ok(res.content.includes("message: 暂不处理"), res.content);
  assert.ok(res.content.includes("已取消（表单已处理）"), res.content);
  assert.deepEqual(h.calls.formCancel, [
    { sessionID: "ses_a", formID: "form_1", message: "暂不处理" },
  ]);
  assert.equal(h.calls.formReply.length, 0);

  const h2 = pendingFormHarness();
  await h2.register();
  await quiet(async () => {
    for (const [input, pattern] of [
      [{ session_id: "ses_a", form_id: "form_1", cancel: true, answer: { name: "n" } }, /只能二选一/],
      [{ session_id: "ses_a", form_id: "form_1" }, /必须提供 answer/],
      [{ session_id: "ses_a", form_id: "form_1", answer: {}, message: "x" }, /message 仅在 cancel=true/],
      [{ session_id: "ses_a", form_id: "form_1", cancel: true, message: "x".repeat(1001) }, /message 过长/],
      [{ session_id: "ses_a", form_id: "form_1", answer: [] }, /answer 必须是对象/],
      [{ session_id: "ses_a", form_id: "form_other", cancel: true }, /表单不存在、不属于该会话或已处理/],
      [{ session_id: "ses_a", form_id: "form_missing", cancel: true }, /表单不存在、不属于该会话或已处理/],
    ]) {
      await assert.rejects(
        () => h2.tools.supervisor_form_reply.execute(input, supCtx),
        pattern,
      );
    }
  });
  assert.equal(h2.calls.formCancel.length, 0);
});

test("supervisor_form_reply：字段必填/未知 key/external/类型/options/multiselect 校验不调用宿主", async () => {
  const h = pendingFormHarness();
  await h.register();
  const base = { name: "n", role: "dev", count: 2, confirm: true };
  const cases = [
    [{ role: "dev", count: 2, confirm: true }, /缺少必填字段 "name"/],
    [{ ...base, extra: "x" }, /未知字段 "extra"/],
    [{ ...base, secret: "s" }, /external 字段，不允许提交值/],
    [{ ...base, name: 123 }, /字段 "name" 必须是字符串/],
    [{ ...base, role: "bad" }, /字段 "role" 的值不在可选项中/],
    [{ ...base, count: "2" }, /字段 "count" 必须是整数/],
    [{ ...base, count: 2.5 }, /字段 "count" 必须是整数/],
    [{ ...base, ratio: "1.5" }, /字段 "ratio" 必须是有限数字/],
    [{ ...base, confirm: "true" }, /字段 "confirm" 必须是布尔值/],
    [{ ...base, tags: "a" }, /字段 "tags" 必须是字符串数组/],
    [{ ...base, tags: ["z"] }, /字段 "tags" 包含不在可选项中的值/],
    [{ ...base, tags: [] }, /字段 "tags" 至少需要选择 1 项/],
    [{ ...base, tags: ["a", "b", "c"] }, /字段 "tags" 最多只能选择 2 项/],
  ];
  await quiet(async () => {
    for (const [answer, pattern] of cases) {
      await assert.rejects(
        () => h.tools.supervisor_form_reply.execute(
          { session_id: "ses_a", form_id: "form_1", answer },
          supCtx,
        ),
        pattern,
      );
    }
  });
  assert.equal(h.calls.formReply.length, 0);
  assert.equal(h.calls.formCancel.length, 0);
});

test("supervisor_form_reply：缺 API / 宿主抛错 / refresh 校验后可用", async () => {
  const noApi = pendingFormHarness({ hasFormApi: false });
  await noApi.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        noApi.tools.supervisor_form_reply.execute(
          { session_id: "ses_a", form_id: "form_1", cancel: true },
          supCtx,
        ),
      /宿主未提供 ctx\.session\.form/,
    );
  });

  const failReply = pendingFormHarness({ formReplyError: new Error("reply boom") });
  await failReply.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        failReply.tools.supervisor_form_reply.execute(
          { session_id: "ses_a", form_id: "form_1", answer: { name: "n", role: "dev", count: 2, confirm: true } },
          supCtx,
        ),
      /回复表单失败：reply boom/,
    );
  });

  const failCancel = pendingFormHarness({ formCancelError: new Error("cancel boom") });
  await failCancel.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        failCancel.tools.supervisor_form_reply.execute(
          { session_id: "ses_a", form_id: "form_1", cancel: true },
          supCtx,
        ),
      /取消表单失败：cancel boom/,
    );
  });

  // 初始 state 无表单，但 refreshPendingForms 后出现
  const refreshed = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    refreshFormsImpl(sessionID) {
      return [{ id: "form_live", sessionID, title: "实时表单", fields: [] }];
    },
  });
  await refreshed.register();
  const res = await refreshed.tools.supervisor_form_reply.execute(
    { session_id: "ses_a", form_id: "form_live", cancel: true },
    supCtx,
  );
  assert.ok(res.content.includes("已取消表单请求"), res.content);
  assert.deepEqual(refreshed.calls.formCancel, [{ sessionID: "ses_a", formID: "form_live" }]);
});

test("supervisor_automation_delete：dry_run 预览 / 删除成功并核对 / 仍存在提示", async () => {
  const item = {
    id: "auto_1",
    name: "我的定时任务",
    sessionID: "ses_sup",
    status: "active",
    trigger: { type: "every", every: 1000 },
    action: { type: "prompt", prompt: "hi" },
  };
  let deleted = false;
  const h = createHarness({
    automationListImpl(input) {
      if (input.sessionID === "ses_sup") return { items: deleted ? [] : [item] };
      return [item];
    },
    automationDeleteImpl() {
      deleted = true;
      return {};
    },
  });
  await h.register();
  const preview = await h.tools.supervisor_automation_delete.execute(
    { automation_id: "auto_1", dry_run: true },
    supCtx,
  );
  assert.ok(preview.content.includes("dry_run 预览"), preview.content);
  assert.ok(preview.content.includes("将删除定时任务"), preview.content);
  assert.ok(preview.content.includes("我的定时任务"), preview.content);
  assert.equal(h.calls.automationDelete.length, 0);

  const res = await h.tools.supervisor_automation_delete.execute(
    { automation_id: "auto_1" },
    supCtx,
  );
  assert.ok(res.content.includes("已删除定时任务"), res.content);
  assert.ok(res.content.includes("id: auto_1"), res.content);
  assert.ok(res.content.includes("name: 我的定时任务"), res.content);
  assert.ok(res.content.includes("核对: 已不存在"), res.content);
  assert.ok(res.content.includes("当前自有定时任务剩余：0 个"), res.content);
  assert.ok(res.content.includes("不可恢复"), res.content);
  assert.deepEqual(h.calls.automationDelete, [{ automationID: "auto_1" }]);

  // 删除后仍可读取（宿主未真正删除）
  const still = createHarness({
    automationListImpl(input) {
      if (input.sessionID === "ses_sup") return { items: [item] };
      return [];
    },
  });
  await still.register();
  const stillRes = await still.tools.supervisor_automation_delete.execute(
    { automation_id: "auto_1" },
    supCtx,
  );
  assert.ok(stillRes.content.includes("核对: 仍可读取（需检查）"), stillRes.content);
  assert.ok(stillRes.content.includes("当前自有定时任务剩余：1 个"), stillRes.content);
});

test("supervisor_automation_delete：非自有/找不到/列表失败/缺 API/删除抛错", async () => {
  const ownItem = {
    id: "auto_1",
    name: "我的",
    sessionID: "ses_sup",
    trigger: { type: "every", every: 1000 },
    action: { type: "shell", command: "ls" },
  };
  const notFound = createHarness({ automationListImpl: () => ({ data: [] }) });
  await notFound.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        notFound.tools.supervisor_automation_delete.execute({ automation_id: "auto_x" }, supCtx),
      /未找到定时任务：auto_x.*仅能删除当前 supervisor/,
    );
  });
  assert.equal(notFound.calls.automationDelete.length, 0);

  const foreign = createHarness({
    automationListImpl: () => [{ ...ownItem, sessionID: "ses_other" }],
  });
  await foreign.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        foreign.tools.supervisor_automation_delete.execute({ automation_id: "auto_1" }, supCtx),
      /拒绝删除定时任务 auto_1：该任务属于会话 ses_other/,
    );
  });
  assert.equal(foreign.calls.automationDelete.length, 0);

  const listFail = createHarness({ automationListError: new Error("list boom") });
  await listFail.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        listFail.tools.supervisor_automation_delete.execute({ automation_id: "auto_1" }, supCtx),
      /读取当前 supervisor 定时任务失败.*list boom/,
    );
  });

  const noDelete = createHarness({
    automationListImpl: () => ({ data: [ownItem] }),
    hasAutomationDelete: false,
  });
  await noDelete.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        noDelete.tools.supervisor_automation_delete.execute({ automation_id: "auto_1" }, supCtx),
      /ctx\.experimental\.automation\.delete/,
    );
  });

  const deleteFails = createHarness({
    automationListImpl: () => ({ data: [ownItem] }),
    automationDeleteError: new Error("delete boom"),
  });
  await deleteFails.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        deleteFails.tools.supervisor_automation_delete.execute(
          { automation_id: "auto_1" },
          supCtx,
        ),
      /删除定时任务失败 auto_1：delete boom/,
    );
  });

  const badDry = createHarness();
  await badDry.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        badDry.tools.supervisor_automation_delete.execute(
          { automation_id: "auto_1", dry_run: "yes" },
          supCtx,
        ),
      /dry_run 必须是布尔值/,
    );
  });
});

test("supervisor_session_ask：同步返回只读旁问回答、精确 guard+question，不调用 prompt/synthetic/track/create", async () => {
  const h = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    generateResult: {
      data: {
        text: "  这是旁问回答  ",
        tokens: { input: 12, output: 3, reasoning: 1, cache: { read: 2, write: 4 } },
        cost: 0.0123,
      },
    },
  });
  await h.register();
  const res = await h.tools.supervisor_session_ask.execute(
    { session_id: "ses_a", question: "  目前进展如何？  " },
    supCtx,
  );
  assert.equal(SESSION_ASK_INSTRUCTION.includes("Do not call any tools and do not take any actions."), true);
  assert.ok(SESSION_ASK_INSTRUCTION.includes("will not be delivered to this session"));
  assert.ok(SESSION_ASK_INSTRUCTION.includes("creates no history"));
  assert.equal(SESSION_ASK_DEFAULT_TIMEOUT_MS, 180000);
  assert.deepEqual(h.calls.generate, [
    { sessionID: "ses_a", prompt: `${SESSION_ASK_INSTRUCTION}\n\n目前进展如何？` },
  ]);
  assert.ok(
    res.content.includes("只读旁问回答（仅 supervisor 可见；目标未收到/不知情；会话 托管A (ses_a)）："),
    res.content,
  );
  assert.ok(res.content.includes("这是旁问回答"), res.content);
  assert.ok(res.content.includes("- tokens: input=12 output=3 reasoning=1 cache_read=2 cache_write=4"), res.content);
  assert.ok(res.content.includes("- cost: $0.0123"), res.content);
  assert.equal(h.calls.prompt.length, 0);
  assert.equal(h.calls.synthetic.length, 0);
  assert.equal(h.calls.trackTargets.length, 0);
  assert.equal(h.calls.create.length, 0);
  assert.equal(h.calls.removedWatches.length, 0);
});

test("supervisor_session_ask：空文本仍成功、缺失 tokens/cost 显示占位；支持无 data 包装", async () => {
  const h = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    generateResult: { text: "   " },
  });
  await h.register();
  const res = await h.tools.supervisor_session_ask.execute(
    { session_id: "ses_a", question: "q" },
    supCtx,
  );
  assert.ok(res.content.includes("（无文本输出）"), res.content);
  assert.ok(res.content.includes("- tokens: -"), res.content);
  assert.ok(res.content.includes("- cost: -"), res.content);
});

test("supervisor_session_ask：参数/目标校验（自身、缺失、不存在、读取失败、supervisor、缺 generate）", async () => {
  const h = createHarness({
    sessions: [
      { id: "ses_a", agent: "orchestrator", title: "托管A" },
      { id: "ses_sup_agent", agent: "supervisor", title: "主管" },
      { id: "ses_marked", agent: "orchestrator", title: "标记主管" },
    ],
    supervisorSessionIds: ["ses_marked"],
  });
  await h.register();
  await quiet(async () => {
    for (const [input, pattern] of [
      [{ session_id: "ses_a", question: "  " }, /question/],
      [{ session_id: "  ", question: "q" }, /session_id/],
      [{ session_id: "ses_sup", question: "q" }, /不能对 supervisor 自身会话发起旁问/],
      [{ session_id: "ses_missing", question: "q" }, /无法读取目标会话 ses_missing/],
      [{ session_id: "ses_sup_agent", question: "q" }, /不能向 supervisor 会话 ses_sup_agent 发起旁问/],
      [{ session_id: "ses_marked", question: "q" }, /不能向 supervisor 会话 ses_marked 发起旁问/],
    ]) {
      await assert.rejects(
        () => h.tools.supervisor_session_ask.execute(input, supCtx),
        pattern,
      );
    }
  });
  assert.equal(h.calls.generate.length, 0);

  const noGen = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator" }],
    hasGenerate: false,
  });
  await noGen.register();
  await quiet(async () => {
    await assert.rejects(
      () => noGen.tools.supervisor_session_ask.execute({ session_id: "ses_a", question: "q" }, supCtx),
      /ctx\.session\.generate/,
    );
  });

  const failing = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator" }],
    generateError: new Error("generate boom"),
  });
  await failing.register();
  await quiet(async () => {
    await assert.rejects(
      () => failing.tools.supervisor_session_ask.execute({ session_id: "ses_a", question: "q" }, supCtx),
      /旁问失败（会话 ses_a）：generate boom/,
    );
  });
});

test("supervisor_session_ask：超时报明确错误、晚到 reject 不产生 unhandled rejection", async () => {
  let lateReject = null;
  const h = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator" }],
    sessionAskTimeoutMs: 15,
    generateImpl: () =>
      new Promise((_resolve, reject) => {
        lateReject = reject;
        setTimeout(() => reject(new Error("late generate failure")), 40);
      }),
  });
  await h.register();
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await quiet(async () => {
      await assert.rejects(
        () => h.tools.supervisor_session_ask.execute({ session_id: "ses_a", question: "q" }, supCtx),
        (err) => {
          assert.ok(err.message.includes("旁问超时（15ms）"), err.message);
          assert.ok(err.message.includes("ses_a"), err.message);
          assert.ok(err.message.includes("session_ask_timeout_ms"), err.message);
          return true;
        },
      );
    });
    assert.equal(typeof lateReject, "function");
    await new Promise((r) => setTimeout(r, 70));
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
  }
  assert.deepEqual(unhandled, []);
});

const FULL_CAPS = {
  session: {
    list: true,
    get: true,
    context: true,
    prompt: true,
    create: true,
    interrupt: true,
    update: true,
    remove: true,
    synthetic: true,
    generate: true,
    hook: true,
    form: { list: true, reply: true, cancel: true },
  },
  permission: { list: true, reply: true },
  automation: { create: true, list: true, delete: true },
  event: { subscribe: true },
  tool: { transform: true, hook: true },
  agent: { transform: true, list: true },
  model: { list: true, default: true },
  storage: { get: true, set: true },
};

test("registerTools：enabledToolNames 子集启用完整工具；disabled 注册隐藏 stub 且调用明确报原因", async () => {
  const sessionListOnly = ["supervisor_session_list", "supervisor_session_messages"];
  const disabled = [
    { name: "supervisor_session_ask", reason: "配置 session_ask_enabled=false 已关闭" },
    { name: "supervisor_automation_create", reason: "宿主缺少 ctx.experimental.automation.create" },
  ];
  const h = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    enabledToolNames: sessionListOnly,
    disabled,
    disabledReasons: { supervisor_session_delete: "宿主缺少 ctx.session.remove" },
  });
  await h.register();
  // 17 个定义仍然全部注册（disabled 为隐藏 stub）
  assert.equal(Object.keys(h.tools).length, 17);
  assert.equal(h.tools.supervisor_session_list.description.includes("已禁用："), false);
  const listRes = await h.tools.supervisor_session_list.execute({}, supCtx);
  assert.ok(listRes.content.includes("托管A"), listRes.content);

  const ask = h.tools.supervisor_session_ask;
  assert.equal(ask.description, "已禁用：配置 session_ask_enabled=false 已关闭");
  assert.deepEqual(ask.input, h.tools.supervisor_session_ask.input);
  assert.equal(ask.options.codemode, false);
  assert.equal(ask.options.permission, "supervisor");
  await quiet(async () => {
    await assert.rejects(
      () => ask.execute({ session_id: "ses_a", question: "q" }, supCtx),
      (err) => {
        assert.ok(err.message.includes("supervisor_session_ask"), err.message);
        assert.ok(err.message.includes("失败："), err.message);
        assert.ok(err.message.includes("session_ask_enabled=false"), err.message);
        return true;
      },
    );
  });

  const autoCreate = h.tools.supervisor_automation_create;
  assert.equal(autoCreate.description, "已禁用：宿主缺少 ctx.experimental.automation.create");
  await quiet(async () => {
    await assert.rejects(
      () => autoCreate.execute({ name: "x" }, supCtx),
      /宿主缺少 ctx\.experimental\.automation\.create/,
    );
  });

  // 仅 disabledReasons 提供原因
  const del = h.tools.supervisor_session_delete;
  assert.equal(del.description, "已禁用：宿主缺少 ctx.session.remove");
  await quiet(async () => {
    await assert.rejects(
      () => del.execute({ session_id: "ses_a" }, supCtx),
      /宿主缺少 ctx\.session\.remove/,
    );
  });

  // 默认原因兜底
  const noReason = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator" }],
    enabledToolNames: ["supervisor_session_list"],
  });
  await noReason.register();
  assert.equal(
    noReason.tools.supervisor_session_ask.description,
    "已禁用：当前宿主不支持或配置已禁用",
  );
  await quiet(async () => {
    await assert.rejects(
      () => noReason.tools.supervisor_session_ask.execute({ session_id: "ses_a", question: "q" }, supCtx),
      /当前宿主不支持或配置已禁用/,
    );
  });
});

test("registerToolVisibilityHook：传 enabledToolNames 时仅保留 enabled supervisor_* + read/glob/grep", async () => {
  let hook = null;
  const ctx = {
    session: {
      async hook(name, cb) {
        hook = cb;
        return { async dispose() {} };
      },
    },
  };
  const enabled = ["supervisor_session_list", "supervisor_session_messages"];
  await registerToolVisibilityHook(ctx, { enabledToolNames: enabled });
  assert.equal(typeof hook, "function");
  const event = {
    agent: "supervisor",
    sessionID: "ses_sup",
    tools: Object.fromEntries(
      [
        "supervisor_session_list",
        "supervisor_session_messages",
        "supervisor_session_ask",
        "supervisor_automation_create",
        "supervisor_unknown_future",
        "read",
        "glob",
        "grep",
        "bash",
        "edit",
      ].map((name) => [name, { description: name, input: {} }]),
    ),
  };
  await hook(event);
  assert.deepEqual(
    Object.keys(event.tools).sort(),
    ["glob", "grep", "read", "supervisor_session_list", "supervisor_session_messages"].sort(),
  );
  assert.ok(!("supervisor_session_ask" in event.tools));
  assert.ok(!("supervisor_unknown_future" in event.tools));
  assert.ok(!("bash" in event.tools));

  // 非 supervisor：仍删除所有 supervisor_*，其他工具保持
  const normal = {
    agent: "orchestrator",
    sessionID: "ses_work",
    tools: Object.fromEntries(
      ["supervisor_session_list", "supervisor_session_ask", "read", "bash", "edit"].map((n) => [
        n,
        { description: n, input: {} },
      ]),
    ),
  };
  await hook(normal);
  assert.ok(!("supervisor_session_list" in normal.tools));
  assert.ok(!("supervisor_session_ask" in normal.tools));
  for (const kept of ["read", "bash", "edit"]) assert.ok(kept in normal.tools);

  // 未传 enabledToolNames 保持旧行为：所有 supervisor_* 可见（含未知）
  let oldHook = null;
  const ctxOld = {
    session: {
      async hook(_name, cb) {
        oldHook = cb;
        return { async dispose() {} };
      },
    },
  };
  await registerToolVisibilityHook(ctxOld);
  const oldEvent = {
    agent: "supervisor",
    sessionID: "ses_sup",
    tools: Object.fromEntries(
      ["supervisor_session_list", "supervisor_unknown_future", "read", "bash"].map((n) => [
        n,
        { description: n, input: {} },
      ]),
    ),
  };
  await oldHook(oldEvent);
  assert.deepEqual(
    Object.keys(oldEvent.tools).sort(),
    ["read", "supervisor_session_list", "supervisor_unknown_future"].sort(),
  );
});

test("resolveToolAvailability：能力/配置矩阵禁用对应工具并传递原因", async () => {
  const full = resolveToolAvailability({
    config: {},
    capabilities: FULL_CAPS,
    allToolNames: SUPERVISOR_TOOL_NAMES,
  });
  assert.deepEqual(full.enabledToolNames, [...SUPERVISOR_TOOL_NAMES]);
  assert.deepEqual(full.disabledToolNames, []);

  const noGenerate = {
    ...FULL_CAPS,
    session: { ...FULL_CAPS.session, generate: false },
  };
  const noAsk = resolveToolAvailability({ config: {}, capabilities: noGenerate, allToolNames: SUPERVISOR_TOOL_NAMES });
  assert.ok(noAsk.disabledToolNames.includes("supervisor_session_ask"));
  assert.ok(noAsk.disabledReasons.supervisor_session_ask.includes("ctx.session.generate"));
  assert.ok(!noAsk.enabledToolNames.includes("supervisor_session_ask"));

  const askOff = resolveToolAvailability({
    config: { session_ask_enabled: false },
    capabilities: FULL_CAPS,
    allToolNames: SUPERVISOR_TOOL_NAMES,
  });
  assert.deepEqual(askOff.disabledToolNames, ["supervisor_session_ask"]);
  assert.ok(askOff.disabledReasons.supervisor_session_ask.includes("session_ask_enabled=false"));

  const autoOff = resolveToolAvailability({
    config: { automation_enabled: false },
    capabilities: FULL_CAPS,
    allToolNames: SUPERVISOR_TOOL_NAMES,
  });
  assert.deepEqual(autoOff.disabledToolNames, [
    "supervisor_automation_create",
    "supervisor_automation_list",
    "supervisor_automation_delete",
  ]);
  for (const item of autoOff.disabled) {
    assert.ok(item.reason.includes("automation_enabled=false"));
  }

  const noPermission = {
    ...FULL_CAPS,
    permission: { list: false, reply: false },
  };
  const noPermRes = resolveToolAvailability({ config: {}, capabilities: noPermission, allToolNames: SUPERVISOR_TOOL_NAMES });
  assert.ok(noPermRes.disabledToolNames.includes("supervisor_permission_reply"));
  assert.ok(noPermRes.disabledReasons.supervisor_permission_reply.includes("ctx.permission.reply"));

  const noForm = {
    ...FULL_CAPS,
    session: { ...FULL_CAPS.session, form: { list: true, reply: false, cancel: true } },
  };
  const noFormRes = resolveToolAvailability({ config: {}, capabilities: noForm, allToolNames: SUPERVISOR_TOOL_NAMES });
  assert.ok(noFormRes.disabledToolNames.includes("supervisor_form_reply"));
  assert.ok(noFormRes.disabledReasons.supervisor_form_reply.includes("ctx.session.form.reply"));

  const noToolHook = { ...FULL_CAPS, tool: { ...FULL_CAPS.tool, hook: false } };
  const noToolHookRes = resolveToolAvailability({ config: {}, capabilities: noToolHook, allToolNames: SUPERVISOR_TOOL_NAMES });
  assert.ok(noToolHookRes.disabledToolNames.includes("supervisor_subagent_set_model"));
  assert.ok(noToolHookRes.disabledReasons.supervisor_subagent_set_model.includes("ctx.tool.hook"));

  const noUpdate = { ...FULL_CAPS, session: { ...FULL_CAPS.session, update: false } };
  const noUpdateRes = resolveToolAvailability({ config: {}, capabilities: noUpdate, allToolNames: SUPERVISOR_TOOL_NAMES });
  assert.ok(noUpdateRes.disabledToolNames.includes("supervisor_session_rename"));
  assert.ok(noUpdateRes.disabledToolNames.includes("supervisor_session_create"));
  assert.ok(noUpdateRes.disabledReasons.supervisor_session_rename.includes("ctx.session.update"));

  const noRemove = { ...FULL_CAPS, session: { ...FULL_CAPS.session, remove: false } };
  const noRemoveRes = resolveToolAvailability({ config: {}, capabilities: noRemove, allToolNames: SUPERVISOR_TOOL_NAMES });
  assert.ok(noRemoveRes.disabledToolNames.includes("supervisor_session_delete"));
  assert.ok(noRemoveRes.disabledReasons.supervisor_session_delete.includes("ctx.session.remove"));

  // 原因传给 registerTools 后，隐藏 stub 报同样原因
  const stubHarness = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator" }],
    enabledToolNames: noAsk.enabledToolNames,
    disabled: noAsk.disabled,
    disabledReasons: noAsk.disabledReasons,
  });
  await stubHarness.register();
  const askTool = stubHarness.tools.supervisor_session_ask;
  assert.ok(askTool.description.startsWith("已禁用：宿主缺少 ctx.session.generate"));
  await quiet(async () => {
    await assert.rejects(
      () => askTool.execute({ session_id: "ses_a", question: "q" }, supCtx),
      /宿主缺少 ctx\.session\.generate/,
    );
  });
});

test("supervisor_capabilities_get 输出格式回归（无新增启用/宿主版本字段）", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator" }] });
  await h.register();
  const res = await h.tools.supervisor_capabilities_get.execute({}, supCtx);
  assert.ok(res.content.startsWith("能力信息（supervisor_capabilities_get）："), res.content);
  assert.ok(res.content.includes("- 当前目录: /tmp/demo"), res.content);
  assert.ok(res.content.includes("- 配置 default_agent: orchestrator"), res.content);
  assert.ok(!res.content.includes("已启用"), res.content);
  assert.ok(!res.content.includes("宿主版本"), res.content);
  assert.ok(!res.content.includes("tool.hook"), res.content);
});

test("非 supervisor 调用工具被拒绝且错误包含工具名", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator" }] });
  await h.register();
  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      () => h.tools.supervisor_session_list.execute({}, { agent: "orchestrator", sessionID: "ses_a" }),
      (err) => {
        assert.ok(err.message.includes("supervisor_session_list"), err.message);
        assert.ok(err.message.includes("仅 supervisor agent 可调用"), err.message);
        return true;
      },
    );
  } finally {
    console.error = originalError;
  }
});
