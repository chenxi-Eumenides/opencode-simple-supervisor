import { test } from "node:test";
import assert from "node:assert/strict";
import {
  registerTools,
  registerToolVisibilityHook,
  SUPERVISOR_TOOL_NAMES,
  SUPERVISOR_READONLY_TOOLS,
} from "../../src/tools.js";

function createHarness({ sessions = [], detailsById = {}, statusDetails, sessionDetailsById = {} } = {}) {
  const tools = {};
  const calls = { prompt: [], synthetic: [], list: [], watchRules: [] };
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
    },
  };

  const state = {
    cacheSession() {},
    peekSession(id) {
      const s = sessionMap.get(id);
      return s ? { title: s.title } : null;
    },
    deriveState() {
      return { state: "idle", outcome: "succeeded" };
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
    async removeWatchRules() {
      return [];
    },
    listWatchesForSupervisor() {
      return calls.watchRules.slice();
    },
  };

  const watch = {
    syncTimers() {},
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

test("注册 9 个工具且 description 包含相应用法提示", async () => {
  const h = createHarness({ sessions: [{ id: "ses_a", agent: "orchestrator" }] });
  await h.register();
  assert.equal(SUPERVISOR_TOOL_NAMES.length, 9);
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
