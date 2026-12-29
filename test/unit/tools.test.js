import { test } from "node:test";
import assert from "node:assert/strict";
import {
  registerTools,
  registerToolVisibilityHook,
  SUPERVISOR_TOOL_NAMES,
  SUPERVISOR_READONLY_TOOLS,
} from "../../src/tools.js";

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
  storeSetFails = null,
  hasStoreSetWatchRules = true,
  updateNoop = false,
  hasAgentApi = true,
  contextResult = null,
  createTitleMode = "same",
  createTitleValue = null,
  updateError = null,
  initialFixedTitles = null,
} = {}) {
  const tools = {};
  const calls = {
    prompt: [],
    synthetic: [],
    list: [],
    watchRules: [],
    removedWatches: [],
    remove: [],
    modelList: [],
    modelDefault: [],
    agentList: [],
    forgetSessions: [],
    cacheSessions: [],
    syncTimers: 0,
    create: [],
    update: [],
    permissionReply: [],
    permissionList: [],
    refreshPermissions: [],
    automationCreate: [],
    automationList: [],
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
      },
    };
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
      return sessionMap.get(id)?.agent === "supervisor";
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

  const watchMap = new Map();
  const store = {
    async setWatchRules(sup, targets, patch) {
      if (storeSetFails) throw new Error(storeSetFails === true ? "store write failed" : storeSetFails);
      const now = new Date().toISOString();
      const rules = targets.map((target) => {
        const key = `${sup}|${target}`;
        const prev = watchMap.get(key) || null;
        const rule = {
          supervisor_session_id: sup,
          target_session_id: target,
          events: patch.events !== undefined ? [...patch.events] : [...(prev?.events || [])],
          interval_minutes:
            patch.interval_minutes !== undefined
              ? patch.interval_minutes
              : prev?.interval_minutes ?? null,
          updated_at: now,
        };
        watchMap.set(key, rule);
        return { ...rule, events: [...rule.events] };
      });
      calls.watchRules.push(...rules);
      return rules;
    },
    getWatch(sup, target) {
      const rule = watchMap.get(`${sup}|${target}`);
      return rule ? { ...rule, events: [...rule.events] } : null;
    },
    async removeWatchRules(sup, targets) {
      calls.removedWatches.push({ sup, targets });
      const removed = [];
      for (const target of targets) {
        const key = `${sup}|${target}`;
        if (watchMap.delete(key)) {
          removed.push({ supervisor_session_id: sup, target_session_id: target });
        }
      }
      return removed;
    },
    listWatchesForSupervisor(sup) {
      return Array.from(watchMap.values())
        .filter((r) => r.supervisor_session_id === sup)
        .map((r) => ({ ...r, events: [...r.events] }));
    },
  };
  if (!hasStoreSetWatchRules) {
    delete store.setWatchRules;
    delete store.getWatch;
  }

  const watch = {
    syncTimers() {
      calls.syncTimers += 1;
    },
    clearFlagsForSupervisor(supervisorSessionID, targetSessionIDs) {
      calls.clearedFlags.push({ supervisorSessionID, targetSessionIDs });
    },
  };

  const config = { default_agent: "orchestrator", debug: false };

  return {
    tools,
    calls,
    sessionMap,
    async register() {
      await registerTools(ctx, { config, store, state, watch });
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

test("注册 16 个工具且 description 包含相应用法提示", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator" }] });
  await h.register();
  assert.equal(SUPERVISOR_TOOL_NAMES.length, 16);
  assert.equal("supervisor_list_models" in h.tools, false);
  assert.ok(!SUPERVISOR_TOOL_NAMES.includes("supervisor_list_models"));
  assert.deepEqual(Object.keys(h.tools).sort(), [...SUPERVISOR_TOOL_NAMES].sort());

  const d = (name) => h.tools[name].description;
  assert.ok(d("supervisor_list_sessions").includes("忽略所有 agent 为 supervisor"));
  assert.ok(d("supervisor_list_sessions").includes("反复全量列举"));
  assert.ok(d("supervisor_get_session_status").includes("supervisor_watch"));
  assert.ok(d("supervisor_get_session_status").includes("反复查询"));
  const detailsDesc = d("supervisor_get_session_details");
  for (const kw of ["缓存命中率", "累计 tokens", "上下文", "最近一次", "supervisor_read_messages", "未知"]) {
    assert.ok(detailsDesc.includes(kw), `details description 缺少 ${kw}`);
  }
  assert.ok(d("supervisor_read_messages").includes("supervisor_watch"));
  assert.ok(d("supervisor_read_messages").includes("循环读取"));
  assert.ok(d("supervisor_send_message").includes("supervisor_watch"));
  assert.ok(d("supervisor_send_message").includes("delivery"));
  assert.ok(d("supervisor_send_message").includes("auto_watch"));
  assert.ok(d("supervisor_create_session").includes("auto_watch"));
  assert.ok(d("supervisor_create_session").includes("supervisor_get_capabilities"));
  assert.ok(d("supervisor_interrupt_session").includes("中断后"));
  assert.ok(d("supervisor_set_subagent_model").includes("拒绝"));
  assert.ok(d("supervisor_watch").includes("默认已自动添加 watch"));
  assert.ok(d("supervisor_watch").includes('events=["settled","failed"]'));
  // 新工具 description 关键约束
  assert.ok(d("supervisor_get_capabilities").includes("default_agent"));
  assert.ok(d("supervisor_get_capabilities").includes("Agents"));
  assert.ok(d("supervisor_rename_session").includes("不能重命名 supervisor 自身会话"));
  assert.ok(d("supervisor_list_watches").includes("include_status"));
  assert.ok(d("supervisor_reply_permission").includes("once"));
  assert.ok(d("supervisor_reply_permission").includes("always"));
  assert.ok(d("supervisor_reply_permission").includes("reject"));
  assert.ok(d("supervisor_automation_create").includes("experimental"));
  assert.ok(d("supervisor_automation_list").includes("automation_id"));

  // 新工具 description 关键约束
  const capsDesc = d("supervisor_get_capabilities");
  assert.ok(capsDesc.includes("provider/model#variant") || capsDesc.includes("provider/model"));
  assert.ok(capsDesc.includes("include_variants"));
  assert.ok(capsDesc.includes("include_disabled"));
  assert.ok(d("supervisor_create_session").includes("title"));
  const deleteDesc = d("supervisor_delete_session");
  assert.ok(deleteDesc.includes("仅当用户明确要求删除某个具体会话时才可调用"));
  assert.ok(deleteDesc.includes("不得自行"));
  assert.ok(deleteDesc.includes("级联删除"));
  assert.ok(deleteDesc.includes("不可恢复"));
  assert.ok(deleteDesc.includes("supervisor 自身会话"));
  assert.ok(deleteDesc.includes("dry_run"));
});

test("supervisor_list_sessions 忽略所有 supervisor 会话并注明数量", async () => {
  const sessions = [
    { id: "ses_a", agent: "orchestrator", title: "托管A", time: { updated: 1 } },
    { id: "ses_sup", agent: "supervisor", title: "Supervisor" },
    { id: "ses_b", agent: "orchestrator", title: "托管B", time: { updated: 2 } },
    { id: "ses_other_sup", agent: "supervisor", title: "Supervisor" },
  ];
  const h = createHarness({ sessions });
  await h.register();
  const res = await h.tools.supervisor_list_sessions.execute({}, supCtx);
  assert.ok(res.content.includes("托管A") && res.content.includes("托管B"), res.content);
  assert.ok(!res.content.includes("ses_sup") && !res.content.includes("ses_other_sup"), res.content);
  assert.ok(res.content.includes("已忽略 2 个 supervisor 会话"), res.content);
  assert.equal(h.calls.list[0].limit, 100);

  // limit 在忽略 supervisor 之后生效
  const limited = await h.tools.supervisor_list_sessions.execute({ limit: 1 }, supCtx);
  assert.ok(limited.content.includes("共 1 个"), limited.content);
  assert.ok(limited.content.includes("托管A"), limited.content);
  assert.ok(!limited.content.includes("托管B"));

  // 全部都是 supervisor 时仍注明忽略数量
  const onlySup = createHarness({ sessions: [{ id: "ses_sup_only", agent: "supervisor" }] });
  await onlySup.register();
  const empty = await onlySup.tools.supervisor_list_sessions.execute({}, supCtx);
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
  const runningRes = await runningHarness.tools.supervisor_get_session_status.execute(
    { session_id: "ses_run" },
    supCtx,
  );
  assert.ok(runningRes.content.includes("状态: running"), runningRes.content);
  assert.ok(
    runningRes.content.includes(
      "如仍需等待结果：通过 send_message/create_session 派发的目标默认已自动 watch（settled/failed/permission-waiting），可结束回合等通知；用 supervisor_list_watches 查看监听；需要自定义/周期时再用 supervisor_watch；不必反复查询。",
    ),
    runningRes.content,
  );

  const idleHarness = createHarness({ sessions: [{ id: "ses_idle", agent: "orchestrator" }] });
  await idleHarness.register();
  const idleRes = await idleHarness.tools.supervisor_get_session_status.execute(
    { session_id: "ses_idle" },
    supCtx,
  );
  assert.ok(idleRes.content.includes("状态: idle | outcome: succeeded | settled: true"), idleRes.content);
  assert.ok(!idleRes.content.includes("如仍需等待结果"), idleRes.content);
});

test("send_message 默认 delivery=queue 并默认自动添加 watch", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();
  const res = await h.tools.supervisor_send_message.execute(
    { session_id: "ses_a", message: "请处理任务" },
    supCtx,
  );
  assert.ok(res.content.includes("已发送"), res.content);
  assert.ok(res.content.includes("delivery=queue"), res.content);
  assert.ok(res.content.includes("已自动开启 watch"), res.content);
  assert.ok(res.content.includes("settled, failed, permission-waiting"), res.content);
  assert.ok(res.content.includes("supervisor_list_watches"), res.content);
  assert.equal(h.calls.prompt.length, 1);
  assert.equal(h.calls.prompt[0].delivery, "queue");
  const rule = h.calls.watchRules.at(-1);
  assert.equal(rule.target_session_id, "ses_a");
  assert.deepEqual(rule.events, ["settled", "failed", "permission-waiting"]);
  assert.equal("supervisor_directory" in rule, false);
  assert.equal(h.calls.syncTimers, 0, "ensureAutoWatch 不应调用 syncTimers（不改周期）");
});

test("supervisor_watch 开启成功时提示可以结束回合，且不写旧 supervisor_directory 字段", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();

  const on = await h.tools.supervisor_watch.execute(
    { session_ids: ["ses_a"], enabled: true, events: ["settled", "failed"] },
    supCtx,
  );
  assert.ok(on.content.includes("ses_a"), on.content);
  assert.ok(on.content.includes("已开启；可以结束回合等待通知。"), on.content);
  assert.equal("supervisor_directory" in h.calls.watchRules.at(-1), false);

  // 即使 ToolContext.directory 存在也不再写入规则字段
  await h.tools.supervisor_watch.execute(
    { session_ids: ["ses_a"], enabled: true, events: ["settled"] },
    { ...supCtx, directory: "/ctx/dir/" },
  );
  assert.equal("supervisor_directory" in h.calls.watchRules.at(-1), false);
  assert.deepEqual(h.calls.watchRules.at(-1).events, ["settled"]);

  const off = await h.tools.supervisor_watch.execute(
    { session_ids: ["ses_a"], enabled: false },
    supCtx,
  );
  assert.ok(!off.content.includes("已开启；可以结束回合等待通知。"), off.content);
  assert.equal(h.calls.syncTimers, 3, "watchTool 手动开启/更新/关闭仍调用 syncTimers");
});

test("supervisor_get_session_details 返回用量/模型信息且校验调用方", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();
  const res = await h.tools.supervisor_get_session_details.execute({ session_id: "ses_a" }, supCtx);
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
        h.tools.supervisor_get_session_details.execute(
          { session_id: "ses_a" },
          { agent: "orchestrator", sessionID: "ses_a" },
        ),
      (err) => {
        assert.ok(err.message.includes("supervisor_get_session_details"), err.message);
        assert.ok(err.message.includes("仅 supervisor agent 可调用"), err.message);
        return true;
      },
    );
  } finally {
    console.error = originalError;
  }
});

test("supervisor_get_capabilities 完整覆盖模型/变体/禁用/过滤（原 list_models 能力）", async () => {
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

  const all = await h.tools.supervisor_get_capabilities.execute({}, supCtx);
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
  const byProvider = await h.tools.supervisor_get_capabilities.execute({ provider: "PROVA" }, supCtx);
  assert.ok(byProvider.content.includes("provA/m1"), byProvider.content);
  assert.ok(!byProvider.content.includes("provB/m3"), byProvider.content);
  assert.ok(byProvider.content.includes("已隐藏 1 个禁用模型"), byProvider.content);

  // include_disabled=true 显示禁用模型
  const withDisabled = await h.tools.supervisor_get_capabilities.execute(
    { provider: "prova", include_disabled: true },
    supCtx,
  );
  assert.ok(
    withDisabled.content.includes("provA/m2 | 名称: Disabled Model | 变体: 无 | 状态: disabled"),
    withDisabled.content,
  );
  assert.ok(!withDisabled.content.includes("已隐藏"), withDisabled.content);

  // filter 对 provider/model 与名称子串匹配（不区分大小写）
  const byName = await h.tools.supervisor_get_capabilities.execute({ filter: "beta" }, supCtx);
  assert.ok(byName.content.includes("provB/m3"), byName.content);
  assert.ok(!byName.content.includes("provA/m1"), byName.content);
  const byId = await h.tools.supervisor_get_capabilities.execute({ filter: "PROVA/M1" }, supCtx);
  assert.ok(byId.content.includes("provA/m1"), byId.content);
  assert.ok(!byId.content.includes("provB/m3"), byId.content);

  // include_variants=false 省略变体段
  const noVariants = await h.tools.supervisor_get_capabilities.execute(
    { filter: "Model One", include_variants: false },
    supCtx,
  );
  assert.ok(noVariants.content.includes("- provA/m1 | 名称: Model One | 状态: active"), noVariants.content);
  assert.ok(!noVariants.content.includes("变体:"), noVariants.content);

  // 过滤后为空
  const empty = await h.tools.supervisor_get_capabilities.execute({ filter: "no-such-model" }, supCtx);
  assert.ok(empty.content.includes("没有匹配的模型"), empty.content);

  // 指定 directory 传递
  await h.tools.supervisor_get_capabilities.execute({ directory: "/other" }, supCtx);
  assert.deepEqual(h.calls.modelList.at(-1), { location: { directory: "/other" } });
});

test("supervisor_get_capabilities 目录调用失败/为空回退无参调用；全失败时降级标注不可用", async () => {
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
    const res = await h.tools.supervisor_get_capabilities.execute({}, supCtx);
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
    const degraded = await allFail.tools.supervisor_get_capabilities.execute({}, supCtx);
    assert.ok(degraded.content.includes("模型: 不可用（all list failed）"), degraded.content);
  });
});

test("supervisor_delete_session：拒绝 self/不存在，dry_run 预览子会话不删除", async () => {
  const sessions = [
    { id: "ses_target", title: "目标会话", agent: "orchestrator", model: { providerID: "p", id: "m" }, location: { directory: "/tmp/demo" } },
    { id: "ses_child", parentID: "ses_target", title: "子会话", agent: "oracle" },
    { id: "ses_sup_child", title: "另一个 supervisor", agent: "supervisor" },
  ];
  const h = createHarness({ sessions });
  await h.register();

  await assert.rejects(
    () => h.tools.supervisor_delete_session.execute({ session_id: "ses_sup" }, supCtx),
    /自身会话/,
  );
  await assert.rejects(
    () => h.tools.supervisor_delete_session.execute({ session_id: "ses_missing" }, supCtx),
    /不存在|无法读取/,
  );

  const preview = await h.tools.supervisor_delete_session.execute(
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
  const supPreview = await h.tools.supervisor_delete_session.execute(
    { session_id: "ses_sup_child", dry_run: true },
    supCtx,
  );
  assert.ok(supPreview.content.includes("警告"), supPreview.content);
});

test("supervisor_delete_session：实际删除调用 remove、清理缓存/watch 并核对级联子会话", async () => {
  const sessions = [
    { id: "ses_target", title: "目标会话", agent: "orchestrator", location: { directory: "/tmp/demo" } },
    { id: "ses_child", parentID: "ses_target", title: "子会话", agent: "oracle" },
    { id: "ses_keep", title: "保留会话", agent: "orchestrator" },
  ];
  const h = createHarness({ sessions });
  await h.register();
  const res = await h.tools.supervisor_delete_session.execute(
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
  assert.equal(h.calls.syncTimers, 1);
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
  const still = await noop.tools.supervisor_delete_session.execute(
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
      () => noRemove.tools.supervisor_delete_session.execute({ session_id: "ses_x" }, supCtx),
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
        h.tools.supervisor_delete_session.execute(
          { session_id: "ses_keep" },
          { agent: "orchestrator", sessionID: "ses_keep" },
        ),
      /supervisor_delete_session/,
    );
  } finally {
    console.error = originalError;
  }
});

test("supervisor_create_session：省略 model 时回读并用 agent 默认模型解析，输出模型 ID", async () => {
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
  const res = await h.tools.supervisor_create_session.execute({ title: "新任务" }, supCtx);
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

test("supervisor_create_session：显式 model 且创建结果无 model 时标注 requested；解析不到显示未知并提示 capabilities", async () => {
  const h = createHarness({ createPersistModel: false });
  await h.register();
  const explicit = await h.tools.supervisor_create_session.execute(
    { title: "显式模型", model: "prov/x#high" },
    supCtx,
  );
  assert.ok(explicit.content.includes("- 模型 ID: prov/x#high"), explicit.content);
  assert.ok(explicit.content.includes("来源: requested"), explicit.content);

  const unknown = await h.tools.supervisor_create_session.execute(
    { title: "无模型" },
    supCtx,
  );
  assert.ok(unknown.content.includes("- 模型 ID: 未知"), unknown.content);
  assert.ok(unknown.content.includes("supervisor_get_capabilities"), unknown.content);
  assert.ok(!unknown.content.includes("（未指定）"), unknown.content);
});

test("create_session(title)：标题匹配时 payload 带 title、不 update、固定标题后发送 prompt", async () => {
  const h = createHarness();
  await h.register();
  const res = await h.tools.supervisor_create_session.execute(
    { title: "  固定标题  ", prompt: "开始工作" },
    supCtx,
  );
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.create[0].title, "固定标题");
  assert.equal(h.calls.update.length, 0);
  assert.ok(res.content.includes("- title: 固定标题"), res.content);
  assert.ok(res.content.includes("已自动开启 watch"), res.content);
  assert.equal(h.calls.prompt.length, 1);
  assert.equal(h.calls.prompt[0].sessionID, "ses_created_1");
  assert.ok(h.calls.order.indexOf("create") < h.calls.order.indexOf("prompt"));
  assert.ok(!h.calls.order.includes("update"));
  assert.deepEqual(h.calls.fixedTitles, [{ sessionID: "ses_created_1", title: "固定标题" }]);

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_create_session.execute({ title: "x".repeat(201) }, supCtx),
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
    const res = await h.tools.supervisor_create_session.execute(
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

test("create_session(title)：update 失败或回读仍不符时 reject，且不发 prompt/不 watch/不固定", async () => {
  const updateFail = createHarness({
    createTitleMode: "different",
    updateError: new Error("update boom"),
  });
  await updateFail.register();
  await quiet(async () => {
    await assert.rejects(
      () =>
        updateFail.tools.supervisor_create_session.execute(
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
  assert.equal(updateFail.calls.watchRules.length, 0);
  assert.equal(updateFail.calls.syncTimers, 0);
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
        mismatch.tools.supervisor_create_session.execute(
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
  assert.equal(mismatch.calls.watchRules.length, 0);
  assert.equal(mismatch.calls.syncTimers, 0);
  assert.deepEqual(mismatch.calls.fixedTitles, []);
});

test("create_session 不传 title：不改标题、不 update、不固定，prompt 正常发送", async () => {
  const h = createHarness();
  await h.register();
  const res = await h.tools.supervisor_create_session.execute({ prompt: "自动命名任务" }, supCtx);
  assert.equal("title" in h.calls.create[0], false);
  assert.equal(h.calls.update.length, 0);
  assert.equal(h.calls.prompt.length, 1);
  assert.deepEqual(h.calls.fixedTitles, []);
  assert.ok(res.content.includes("- title: (将由宿主自动命名)"), res.content);

  const autoNamed = createHarness({ createTitleMode: () => "宿主自动标题" });
  await autoNamed.register();
  const res2 = await autoNamed.tools.supervisor_create_session.execute({}, supCtx);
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
    "supervisor_list_sessions",
    "supervisor_watch",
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
    ["glob", "grep", "read", "supervisor_list_sessions", "supervisor_watch"].sort(),
  );
  for (const blocked of ["bash", "shell", "edit", "write", "apply_patch", "subagent", "task", "question", "webfetch", "execute"]) {
    assert.ok(!(blocked in supTools), `supervisor 不应保留 ${blocked}`);
  }

  // 非 supervisor：只删除 supervisor_*，其他工具（含 read/glob/grep/bash）保持不变
  const normalTools = Object.fromEntries(allTools.map((name) => [name, { description: name, input: {} }]));
  await hook({ agent: "orchestrator", sessionID: "ses_work", tools: normalTools });
  assert.ok(!("supervisor_list_sessions" in normalTools));
  assert.ok(!("supervisor_watch" in normalTools));
  for (const kept of ["read", "glob", "grep", "bash", "edit", "write", "subagent"]) {
    assert.ok(kept in normalTools, `非 supervisor 应保留 ${kept}`);
  }

  // tools 缺失或为空时不报错
  await hook({ agent: "supervisor", tools: undefined });
  await hook({ agent: "supervisor", tools: {} });
  await hook(null);
});

test("send_message delivery 校验与 steer 透传；auto_watch=false 不添加规则", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();
  const steer = await h.tools.supervisor_send_message.execute(
    { session_id: "ses_a", message: "紧急纠偏", delivery: "steer", auto_watch: false },
    supCtx,
  );
  assert.ok(steer.content.includes("delivery=steer"), steer.content);
  assert.ok(steer.content.includes("auto_watch=false"), steer.content);
  assert.equal(h.calls.prompt.at(-1).delivery, "steer");
  assert.equal(h.calls.watchRules.length, 0);
  assert.equal(h.calls.syncTimers, 0);

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_send_message.execute({ session_id: "ses_a", message: "x", delivery: "now" }, supCtx),
      /不支持的 delivery/,
    );
    await assert.rejects(
      () => h.tools.supervisor_send_message.execute({ session_id: "ses_a", message: "x", auto_watch: "yes" }, supCtx),
      /auto_watch 必须是布尔值/,
    );
  });
});

test("send_message 已有 watch 规则补齐缺失默认事件、完整时不更新、store 失败降级提示", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();
  // 预先自定义一条规则（仅 settled + 周期 7 分钟）
  await h.tools.supervisor_watch.execute(
    { session_ids: ["ses_a"], enabled: true, events: ["settled"], interval_minutes: 7 },
    supCtx,
  );
  const rulesBefore = h.calls.watchRules.length;
  const res = await h.tools.supervisor_send_message.execute(
    { session_id: "ses_a", message: "补齐默认事件" },
    supCtx,
  );
  assert.ok(res.content.includes("已为已有 watch 规则补齐默认事件：ses_a"), res.content);
  assert.ok(res.content.includes("新增 failed, permission-waiting"), res.content);
  assert.ok(res.content.includes("现 events=[settled, failed, permission-waiting]"), res.content);
  assert.ok(res.content.includes("保留既有周期/其他事件"), res.content);
  assert.equal(h.calls.watchRules.length, rulesBefore + 1);
  const mergedRule = h.calls.watchRules.at(-1);
  assert.deepEqual(mergedRule.events, ["settled", "failed", "permission-waiting"]);
  assert.equal(mergedRule.interval_minutes, 7, "补齐事件不应清除既有周期");
  assert.equal("supervisor_directory" in mergedRule, false);

  // 已包含全部默认事件（另含 interrupted）：不更新，保留原样
  await h.tools.supervisor_watch.execute(
    {
      session_ids: ["ses_a"],
      enabled: true,
      events: ["settled", "failed", "permission-waiting", "interrupted"],
    },
    supCtx,
  );
  const rulesBefore2 = h.calls.watchRules.length;
  const res2 = await h.tools.supervisor_send_message.execute(
    { session_id: "ses_a", message: "无需补齐" },
    supCtx,
  );
  assert.ok(res2.content.includes("已有 watch 规则（保留，无需补齐）：ses_a"), res2.content);
  assert.equal(h.calls.watchRules.length, rulesBefore2);
  const unchanged = await h.tools.supervisor_list_watches.execute(
    { include_status: false },
    supCtx,
  );
  assert.ok(unchanged.content.includes("events=[settled, failed, permission-waiting, interrupted]"), unchanged.content);

  const failing = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    storeSetFails: true,
  });
  await failing.register();
  await quiet(async () => {
    const degrade = await failing.tools.supervisor_send_message.execute(
      { session_id: "ses_a", message: "任务" },
      supCtx,
    );
    assert.ok(degrade.content.includes("已发送"), degrade.content);
    assert.ok(degrade.content.includes("自动开启 watch 失败"), degrade.content);
    assert.ok(degrade.content.includes("store write failed"), degrade.content);
  });

  const missing = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    hasStoreSetWatchRules: false,
  });
  await missing.register();
  await quiet(async () => {
    const degrade = await missing.tools.supervisor_send_message.execute(
      { session_id: "ses_a", message: "任务" },
      supCtx,
    );
    assert.ok(degrade.content.includes("store.setWatchRules 不可用"), degrade.content);
  });
});

test("create_session 默认自动 watch，auto_watch=false 不添加", async () => {
  const h = createHarness();
  await h.register();
  const created = await h.tools.supervisor_create_session.execute({ title: "新任务" }, supCtx);
  assert.ok(created.content.includes("已自动开启 watch"), created.content);
  assert.equal(h.calls.watchRules.at(-1).target_session_id, "ses_created_1");
  assert.deepEqual(h.calls.watchRules.at(-1).events, ["settled", "failed", "permission-waiting"]);

  const before = h.calls.watchRules.length;
  const off = await h.tools.supervisor_create_session.execute(
    { title: "不自动", auto_watch: false },
    supCtx,
  );
  assert.ok(off.content.includes("auto_watch=false"), off.content);
  assert.equal(h.calls.watchRules.length, before);

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_create_session.execute({ title: "x", auto_watch: 1 }, supCtx),
      /auto_watch 必须是布尔值/,
    );
  });
});

test("supervisor_list_sessions 显示项目/状态/模型默认并支持 projectID/projectName 过滤", async () => {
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
  const res = await h.tools.supervisor_list_sessions.execute({}, supCtx);
  assert.ok(res.content.includes("任务A (ses_a)"), res.content);
  assert.ok(res.content.includes("outcome=succeeded"), res.content);
  assert.ok(res.content.includes("model=prov/agent-default（默认: agent_default）"), res.content);
  assert.ok(res.content.includes("model=p/m"), res.content);
  assert.ok(res.content.includes("project=alpha (proj_1)"), res.content);
  assert.ok(res.content.includes("project=beta (proj_2)"), res.content);
  assert.ok(!res.content.includes("（未指定）"), res.content);

  const byProjectId = await h.tools.supervisor_list_sessions.execute({ filter: "proj_2" }, supCtx);
  assert.ok(byProjectId.content.includes("ses_b"), byProjectId.content);
  assert.ok(!byProjectId.content.includes("ses_a"), byProjectId.content);
  const byProjectName = await h.tools.supervisor_list_sessions.execute({ filter: "ALPHA" }, supCtx);
  assert.ok(byProjectName.content.includes("ses_a"), byProjectName.content);
  assert.ok(!byProjectName.content.includes("ses_b"), byProjectName.content);
});

test("supervisor_get_capabilities 返回默认模型/agents/模型并支持过滤与不可用降级", async () => {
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
  const res = await h.tools.supervisor_get_capabilities.execute({}, supCtx);
  assert.ok(res.content.includes("配置 default_agent: orchestrator"), res.content);
  assert.ok(res.content.includes("全局默认模型: provA/m1"), res.content);
  assert.ok(res.content.includes("Agents（共 2 个）"), res.content);
  assert.ok(res.content.includes("orchestrator | name=Orchestrator | mode=primary | 默认模型: p/am"), res.content);
  assert.ok(res.content.includes("oracle | name=Oracle | mode=subagent | 默认模型: （未显式指定，随全局默认） | hidden: true"), res.content);
  assert.ok(res.content.includes("provA/m1 | 名称: Model One | 变体: #low | 状态: active"), res.content);
  assert.ok(res.content.includes("已隐藏 1 个禁用模型"), res.content);
  assert.deepEqual(h.calls.modelDefault[0], { location: { directory: "/tmp/demo" } });

  const filtered = await h.tools.supervisor_get_capabilities.execute(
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
    const degraded = await noApi.tools.supervisor_get_capabilities.execute({}, supCtx);
    assert.ok(degraded.content.includes("全局默认模型: 不可用"), degraded.content);
    assert.ok(degraded.content.includes("Agents: 不可用（宿主未提供 ctx.agent.list）"), degraded.content);
    assert.ok(degraded.content.includes("模型: 不可用"), degraded.content);
  });
});

test("supervisor_rename_session 成功/校验/自身拒绝/回读不一致/缺失 update", async () => {
  const h = createHarness({
    sessions: [
      { id: "ses_a", agent: "orchestrator", title: "旧标题" },
      { id: "ses_b", agent: "oracle", title: "拒绝改名" },
    ],
  });
  await h.register();
  const ok = await h.tools.supervisor_rename_session.execute(
    { session_id: "ses_a", title: "  新标题  " },
    supCtx,
  );
  assert.ok(ok.content.includes("已重命名：旧标题 (ses_a) -> 新标题"), ok.content);
  assert.deepEqual(h.calls.update.at(-1), { sessionID: "ses_a", title: "新标题" });

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_rename_session.execute({ session_id: "ses_a", title: "   " }, supCtx),
      /title|缺少/,
    );
    await assert.rejects(
      () => h.tools.supervisor_rename_session.execute({ session_id: "ses_a", title: "x".repeat(201) }, supCtx),
      /title 过长/,
    );
    await assert.rejects(
      () => h.tools.supervisor_rename_session.execute({ session_id: "ses_sup", title: "改自己" }, supCtx),
      /不能重命名 supervisor 自身会话/,
    );
    await assert.rejects(
      () => h.tools.supervisor_rename_session.execute({ session_id: "ses_missing", title: "x" }, supCtx),
      /目标会话不存在/,
    );
  });

  // 回读标题不一致时如实提示
  const mismatch = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "旧" }],
    updateNoop: true,
  });
  await mismatch.register();
  const res = await mismatch.tools.supervisor_rename_session.execute(
    { session_id: "ses_a", title: "新" },
    supCtx,
  );
  assert.ok(res.content.includes("已重命名：旧 (ses_a) -> 旧"), res.content);
  assert.ok(res.content.includes("已调用更新但回读标题为"), res.content);
});

test("supervisor_list_watches 列出规则/状态/过滤/无规则/读取失败降级", async () => {
  const h = createHarness({
    sessions: [
      { id: "ses_a", agent: "orchestrator", title: "托管A" },
      { id: "ses_b", agent: "orchestrator", title: "托管B" },
    ],
  });
  await h.register();
  const empty = await h.tools.supervisor_list_watches.execute({}, supCtx);
  assert.ok(empty.content.includes("（当前没有 watch 规则）"), empty.content);

  await h.tools.supervisor_watch.execute(
    { session_ids: ["ses_a", "ses_b"], enabled: true, events: ["settled", "failed"], interval_minutes: 5 },
    supCtx,
  );
  const res = await h.tools.supervisor_list_watches.execute({}, supCtx);
  assert.ok(res.content.includes("共 2 条"), res.content);
  assert.ok(res.content.includes("目标 托管A (ses_a)"), res.content);
  assert.ok(res.content.includes("events=[settled, failed]"), res.content);
  assert.ok(res.content.includes("interval=5 分钟"), res.content);
  assert.ok(res.content.includes("状态: state=idle | outcome=succeeded | settled=true | 权限等待=0"), res.content);
  assert.ok(h.calls.detailsCalls.at(-1).opts.includeOutput === false);

  const filtered = await h.tools.supervisor_list_watches.execute(
    { target_session_id: "ses_b", include_status: false },
    supCtx,
  );
  assert.ok(filtered.content.includes("ses_b"), filtered.content);
  assert.ok(!filtered.content.includes("ses_a"), filtered.content);
  assert.ok(!filtered.content.includes("状态: state="), filtered.content);

  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_list_watches.execute({ include_status: "yes" }, supCtx),
      /include_status 必须是布尔值/,
    );
  });

  h.calls.detailsCalls.length = 0;
  const failing = createHarness({
    sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }],
    statusDetailsImpl() {
      throw new Error("details boom");
    },
  });
  await failing.register();
  await failing.tools.supervisor_watch.execute(
    { session_ids: ["ses_a"], enabled: true, events: ["settled"] },
    supCtx,
  );
  await quiet(async () => {
    const degraded = await failing.tools.supervisor_list_watches.execute({}, supCtx);
    assert.ok(degraded.content.includes("状态读取失败：details boom"), degraded.content);
    assert.ok(degraded.content.includes("目标 托管A (ses_a)"), degraded.content);
  });
});

test("supervisor_reply_permission 校验 pending、透传 decision/message 并清理记录", async () => {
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

  const once = await h.tools.supervisor_reply_permission.execute(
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

  const always = await h.tools.supervisor_reply_permission.execute(
    { session_id: "ses_a", request_id: "perm_2", decision: "always" },
    supCtx,
  );
  assert.ok(always.content.includes("decision: always（总是允许）"), always.content);
  assert.deepEqual(h.calls.permissionReply.at(-1), {
    sessionID: "ses_a",
    requestID: "perm_2",
    decision: "always",
  });

  const reject = await h.tools.supervisor_reply_permission.execute(
    { session_id: "ses_a", request_id: "perm_3", decision: "reject", message: "改用只读方案" },
    supCtx,
  );
  assert.ok(reject.content.includes("decision: reject（拒绝）"), reject.content);

  // 已清理：再次回复同一 request 应报未找到
  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_reply_permission.execute(
        { session_id: "ses_a", request_id: "perm_1", decision: "once" },
        supCtx,
      ),
      /未找到待处理权限请求/,
    );
    await assert.rejects(
      () => h.tools.supervisor_reply_permission.execute(
        { session_id: "ses_a", request_id: "perm_x", decision: "maybe" },
        supCtx,
      ),
      /不支持的 decision/,
    );
    await assert.rejects(
      () => h.tools.supervisor_reply_permission.execute(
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
  const res2 = await refreshed.tools.supervisor_reply_permission.execute(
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
      () => noApi.tools.supervisor_reply_permission.execute(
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
      () => failing.tools.supervisor_reply_permission.execute(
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

test("supervisor_read_messages last_assistant_only 展示 assistant 错误（无文本/有文本）", async () => {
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
  const res1 = await errOnly.tools.supervisor_read_messages.execute(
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
  const res2 = await textAndErr.tools.supervisor_read_messages.execute(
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
  const res3 = await noText.tools.supervisor_read_messages.execute(
    { session_id: "ses_a", last_assistant_only: true },
    supCtx,
  );
  assert.ok(res3.content.includes("暂无 assistant 文本输出"), res3.content);
});

test("supervisor_rename_session：已有固定标题时先更新固定标题；update 失败恢复旧固定标题", async () => {
  const sessions = [{ id: "ses_a", agent: "orchestrator", title: "旧标题" }];
  const h = createHarness({ sessions, initialFixedTitles: { ses_a: "旧标题" } });
  await h.register();
  const res = await h.tools.supervisor_rename_session.execute(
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
      () => failing.tools.supervisor_rename_session.execute(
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

test("supervisor_rename_session 拒绝重命名任何 supervisor 会话", async () => {
  const h = createHarness({
    sessions: [{ id: "ses_other_sup", agent: "supervisor", title: "其他 supervisor" }],
  });
  await h.register();
  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_rename_session.execute(
        { session_id: "ses_other_sup", title: "改名" },
        supCtx,
      ),
      /不能重命名 supervisor 会话/,
    );
  });
  assert.equal(h.calls.update.length, 0);
});

test("supervisor_create_session 拒绝 agent=supervisor（大小写不敏感）", async () => {
  const h = createHarness();
  await h.register();
  await quiet(async () => {
    await assert.rejects(
      () => h.tools.supervisor_create_session.execute({ agent: "supervisor" }, supCtx),
      /不能通过 supervisor_create_session 创建 agent=supervisor/,
    );
    await assert.rejects(
      () => h.tools.supervisor_create_session.execute({ agent: "Supervisor", title: "x" }, supCtx),
      /不能通过 supervisor_create_session 创建 agent=supervisor/,
    );
  });
  assert.equal(h.calls.create.length, 0);
});

test("非 supervisor 调用工具被拒绝且错误包含工具名", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator" }] });
  await h.register();
  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      () => h.tools.supervisor_list_sessions.execute({}, { agent: "orchestrator", sessionID: "ses_a" }),
      (err) => {
        assert.ok(err.message.includes("supervisor_list_sessions"), err.message);
        assert.ok(err.message.includes("仅 supervisor agent 可调用"), err.message);
        return true;
      },
    );
  } finally {
    console.error = originalError;
  }
});
