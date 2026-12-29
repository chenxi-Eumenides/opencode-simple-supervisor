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
  removeError = null,
  hasModelApi = true,
  hasRemove = true,
  removeNoop = false,
  createPersistModel = true,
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
        return [{ type: "assistant", content: [{ type: "text", text: "done" }] }];
      },
      async prompt(input) {
        calls.prompt.push(input);
        return {};
      },
      async synthetic(input) {
        calls.synthetic.push(input);
        return {};
      },
      async interrupt() {
        return { interrupted: true };
      },
      async update() {},
      async create(input) {
        calls.create.push(input);
        const id = `ses_created_${calls.create.length}`;
        const created = {
          id,
          title: input.title,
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

  const state = {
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
      if (defaultModelResult) return defaultModelResult;
      return { model: null, source: null };
    },
    async getSessionInfo(id) {
      return sessionMap.get(id) || { id, title: id };
    },
    async refreshSession(id) {
      return sessionMap.get(id) || { id, title: id };
    },
    async getStatusDetails(id) {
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

  const store = {
    async setWatchRules(sup, targets, patch) {
      const now = new Date().toISOString();
      const rules = targets.map((target) => ({
        supervisor_session_id: sup,
        target_session_id: target,
        events: patch.events ?? [],
        interval_minutes: patch.interval_minutes ?? null,
        supervisor_directory: patch.supervisor_directory ?? null,
        updated_at: now,
      }));
      calls.watchRules.push(...rules);
      return rules;
    },
    async removeWatchRules(sup, targets) {
      calls.removedWatches.push({ sup, targets });
      return [];
    },
    listWatchesForSupervisor() {
      return calls.watchRules.slice();
    },
  };

  const watch = {
    syncTimers() {
      calls.syncTimers += 1;
    },
    clearFlagsForSupervisor() {},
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

test("注册 11 个工具且 description 包含相应用法提示", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator" }] });
  await h.register();
  assert.equal(SUPERVISOR_TOOL_NAMES.length, 11);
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
  assert.ok(d("supervisor_create_session").includes("supervisor_watch"));
  assert.ok(d("supervisor_interrupt_session").includes("中断后"));
  assert.ok(d("supervisor_set_subagent_model").includes("拒绝"));
  assert.ok(d("supervisor_watch").includes("不会自动启用"));
  assert.ok(d("supervisor_watch").includes('events=["settled","failed"]'));

  // 新工具 description 关键约束
  const listModelsDesc = d("supervisor_list_models");
  assert.ok(listModelsDesc.includes("provider/model#variant"));
  assert.ok(listModelsDesc.includes("supervisor_create_session"));
  assert.ok(listModelsDesc.includes("supervisor_set_subagent_model"));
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
    runningRes.content.trimEnd().endsWith("如仍需等待结果，推荐开启 supervisor_watch 并结束回合，而不是反复查询。"),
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

test("send_message 返回末尾带等待推荐提示", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();
  const res = await h.tools.supervisor_send_message.execute(
    { session_id: "ses_a", message: "请处理任务" },
    supCtx,
  );
  assert.ok(res.content.includes("已发送"), res.content);
  assert.ok(
    res.content.includes(
      "如需等待目标完成，推荐调用 supervisor_watch（如 settled/failed）并结束回合；结果就绪会自动唤醒你。",
    ),
    res.content,
  );
  assert.equal(h.calls.prompt.length, 1);
});

test("supervisor_watch 开启成功时提示可以结束回合，并记录 supervisor_directory", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator", title: "托管A" }] });
  await h.register();

  const on = await h.tools.supervisor_watch.execute(
    { session_ids: ["ses_a"], enabled: true, events: ["settled", "failed"] },
    supCtx,
  );
  assert.ok(on.content.includes("ses_a"), on.content);
  assert.ok(on.content.includes("已开启；可以结束回合等待通知。"), on.content);
  assert.equal(h.calls.watchRules.at(-1).supervisor_directory, "/tmp/demo");

  // ToolContext.directory 优先于 ctx.location.directory
  await h.tools.supervisor_watch.execute(
    { session_ids: ["ses_a"], enabled: true, events: ["settled"] },
    { ...supCtx, directory: "/ctx/dir/" },
  );
  assert.equal(h.calls.watchRules.at(-1).supervisor_directory, "/ctx/dir/");

  const off = await h.tools.supervisor_watch.execute(
    { session_ids: ["ses_a"], enabled: false },
    supCtx,
  );
  assert.ok(!off.content.includes("已开启；可以结束回合等待通知。"), off.content);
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

test("supervisor_list_models 列出模型/变体并支持 provider/filter/include_disabled/include_variants", async () => {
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

  const all = await h.tools.supervisor_list_models.execute({}, supCtx);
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
  const byProvider = await h.tools.supervisor_list_models.execute({ provider: "PROVA" }, supCtx);
  assert.ok(byProvider.content.includes("provA/m1"), byProvider.content);
  assert.ok(!byProvider.content.includes("provB/m3"), byProvider.content);
  assert.ok(byProvider.content.includes("已隐藏 1 个禁用模型"), byProvider.content);

  // include_disabled=true 显示禁用模型
  const withDisabled = await h.tools.supervisor_list_models.execute(
    { provider: "prova", include_disabled: true },
    supCtx,
  );
  assert.ok(withDisabled.content.includes("provA/m2 | 名称: Disabled Model | 变体: 无 | 状态: disabled"), withDisabled.content);
  assert.ok(!withDisabled.content.includes("已隐藏"), withDisabled.content);

  // filter 对 provider/model 与名称子串匹配（不区分大小写）
  const byName = await h.tools.supervisor_list_models.execute({ filter: "beta" }, supCtx);
  assert.ok(byName.content.includes("provB/m3"), byName.content);
  assert.ok(!byName.content.includes("provA/m1"), byName.content);
  const byId = await h.tools.supervisor_list_models.execute({ filter: "PROVA/M1" }, supCtx);
  assert.ok(byId.content.includes("provA/m1"), byId.content);
  assert.ok(!byId.content.includes("provB/m3"), byId.content);

  // include_variants=false 省略变体段
  const noVariants = await h.tools.supervisor_list_models.execute(
    { filter: "Model One", include_variants: false },
    supCtx,
  );
  assert.ok(noVariants.content.includes("- provA/m1 | 名称: Model One | 状态: active"), noVariants.content);
  assert.ok(!noVariants.content.includes("变体:"), noVariants.content);

  // 过滤后为空
  const empty = await h.tools.supervisor_list_models.execute({ filter: "no-such-model" }, supCtx);
  assert.ok(empty.content.includes("没有匹配的模型"), empty.content);

  // 指定 directory 传递
  await h.tools.supervisor_list_models.execute({ directory: "/other" }, supCtx);
  assert.deepEqual(h.calls.modelList.at(-1), { location: { directory: "/other" } });

  // ctx.model.list 不可用 -> 明确报错
  const noModel = createHarness({ hasModelApi: false });
  await noModel.register();
  const originalError = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      () => noModel.tools.supervisor_list_models.execute({}, supCtx),
      /ctx\.model\.list/,
    );
  } finally {
    console.error = originalError;
  }
});

test("supervisor_list_models 目录调用失败或为空时回退无参调用", async () => {
  let call = 0;
  const h = createHarness({
    modelListImpl(input) {
      call += 1;
      if (call === 1) throw new Error("location list failed");
      return { data: [{ id: "m", modelID: "m", providerID: "p", name: "Fallback", enabled: true, status: "active" }] };
    },
  });
  await h.register();
  const originalError = console.error;
  console.error = () => {};
  let res;
  try {
    res = await h.tools.supervisor_list_models.execute({}, supCtx);
  } finally {
    console.error = originalError;
  }
  assert.ok(res.content.includes("p/m"), res.content);
  assert.equal(h.calls.modelList.length, 2);
  assert.equal(h.calls.modelList[1], undefined);

  // 两个调用都抛错 -> 明确报错
  const allFail = createHarness({
    modelListImpl() {
      throw new Error("all list failed");
    },
  });
  await allFail.register();
  console.error = () => {};
  try {
    await assert.rejects(
      () => allFail.tools.supervisor_list_models.execute({}, supCtx),
      /读取模型列表失败/,
    );
  } finally {
    console.error = originalError;
  }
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

test("supervisor_create_session：显式 model 且创建结果无 model 时标注 requested；解析不到显示未知并提示 list_models", async () => {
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
  assert.ok(unknown.content.includes("supervisor_list_models"), unknown.content);
  assert.ok(!unknown.content.includes("（未指定）"), unknown.content);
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
