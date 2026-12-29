import { test } from "node:test";
import assert from "node:assert/strict";
import { createWatchManager } from "../../src/watch.js";

function cloneRule(r) {
  return { ...r };
}

function fakeStore(rules = []) {
  const list = rules.map(cloneRule);
  return {
    _list: list,
    listWatches: () => list.map(cloneRule),
    listWatchesForSupervisor: (s) => list.filter((r) => r.supervisor_session_id === s).map(cloneRule),
    listWatchesForTarget: (t) => list.filter((r) => r.target_session_id === t).map(cloneRule),
    getWatch: (s, t) => {
      const found = list.find((r) => r.supervisor_session_id === s && r.target_session_id === t);
      return found ? cloneRule(found) : null;
    },
  };
}

function fakeCtx({ syntheticImpl, locationDirectory = "/tmp/demo" } = {}) {
  const calls = [];
  return {
    calls,
    location: { directory: locationDirectory },
    session: {
      async synthetic(input) {
        if (syntheticImpl) await syntheticImpl(input);
        calls.push(input);
        return { id: "msg" };
      },
    },
  };
}

function fakeStateApi({
  details,
  settled = true,
  pendingSessions = new Set(),
  pendingRequests = new Map(),
} = {}) {
  const calls = { settledChecks: [], statusDetails: [] };
  return {
    calls,
    pendingSessions,
    pendingRequests,
    settledResult: { settled, reason: settled ? "ok" : "not ready" },
    details: details || {
      sessionID: "ses_target",
      title: "目标会话",
      state: "idle",
      outcome: "succeeded",
      settled: true,
      lastOutput: { preview: "完成" },
      activeDescendants: [],
      descendantCount: 0,
    },
    hasPendingPermissions(id) {
      if (pendingSessions.has(id)) return true;
      const set = pendingRequests.get(id);
      return Boolean(set && set.size > 0);
    },
    getPendingPermissionIds(id) {
      return Array.from(pendingRequests.get(id) || []);
    },
    async isSettledDetailed() {
      calls.settledChecks.push(true);
      return this.settledResult;
    },
    async getStatusDetails() {
      calls.statusDetails.push(true);
      return this.details;
    },
    peekSession(id) {
      return { id, title: "缓存标题" };
    },
  };
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const RULE_SETTLED = {
  supervisor_session_id: "ses_sup",
  target_session_id: "ses_target",
};

test("settled 通知需等待稳定确认窗口；每轮只发一次，活动事件后可再次通知", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(ctx.calls.length, 0); // grace 窗口内不发送
  assert.equal(watch._getPendingRetryCount(), 1);
  await wait(30);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].sessionID, "ses_sup");
  assert.equal(ctx.calls[0].delivery, "queue");
  assert.ok(ctx.calls[0].text.startsWith("[opencode-simple-supervisor] 会话通知\n"));
  assert.ok(ctx.calls[0].text.includes("event: settled"));
  assert.ok(ctx.calls[0].text.includes("目标会话 (ses_target)"));
  assert.ok(ctx.calls[0].text.includes("state: idle (outcome: succeeded)"));
  assert.ok(ctx.calls[0].text.includes("last_output_summary:"));
  assert.ok(ctx.calls[0].text.includes("完成"));
  assert.deepEqual(ctx.calls[0].metadata, {
    source: "opencode-simple-supervisor",
    kind: "watch-event",
    event: "settled",
    targetSessionID: "ses_target",
  });
  assert.equal(watch._getPendingRetryCount(), 0);

  // 重复检查不重复通知
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);

  // 重新 running 清除标记
  await watch.handleSessionEvent(
    ctx,
    { type: "session.execution.started", data: { sessionID: "ses_target" } },
    stateApi,
  );
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 2);

  watch.dispose();
});

test("settled grace 窗口内出现活动事件会取消确认，不发送通知", async () => {
  const activityEvents = [
    { type: "session.execution.started", data: { sessionID: "ses_target" } },
    { type: "session.step.started", data: { sessionID: "ses_target" } },
    { type: "session.inbox.enqueued", data: { sessionID: "ses_target", inboxID: "ib1", item: {} } },
    { type: "session.inbox.delivered", data: { sessionID: "ses_target", inboxID: "ib1" } },
    { type: "session.inbox.cancelled", data: { sessionID: "ses_target", inboxID: "ib1" } },
    { type: "session.synthetic", data: { sessionID: "ses_target" } },
    { type: "session.shell.started", data: { sessionID: "ses_target", shell: { id: "sh1" } } },
    {
      type: "experimental.job.updated",
      data: { info: { id: "job1", sessionID: "ses_target", status: "running", kind: "shell" } },
    },
  ];
  for (const ev of activityEvents) {
    const timings = { settledGraceMs: 20, permissionDelayMs: 20 };
    const ctx = fakeCtx();
    const store = fakeStore([RULE_SETTLED]);
    const stateApi = fakeStateApi();
    const watch = createWatchManager(ctx, { store, stateApi, timings });
    await watch.handleSettledCheck(ctx, "ses_target", stateApi);
    assert.equal(watch._getPendingRetryCount(), 1, `应已排队确认定时器：${ev.type}`);
    // grace 窗口内发生活动事件 -> 取消
    await watch.handleSessionEvent(ctx, ev, stateApi);
    assert.equal(watch._getPendingRetryCount(), 0, `活动事件应取消定时器：${ev.type}`);
    await wait(40);
    assert.equal(ctx.calls.length, 0, `活动事件后不应发送：${ev.type}`);
    assert.equal(watch._getNotifiedState().settled.size, 0, `活动事件应清除 settled 标记：${ev.type}`);
    watch.dispose();
  }
});

test("job 事件带 childSessionID 时也清除子会话的 settled 标记与确认定时器", async () => {
  const timings = { settledGraceMs: 20, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const ruleChild = { ...RULE_SETTLED, target_session_id: "ses_child" };
  const store = fakeStore([RULE_SETTLED, ruleChild]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  await watch.handleSettledCheck(ctx, "ses_child", stateApi);
  assert.equal(watch._getPendingRetryCount(), 1);
  await watch.handleSessionEvent(
    ctx,
    {
      type: "experimental.job.updated",
      data: {
        info: {
          id: "job_child",
          sessionID: "ses_target",
          childSessionID: "ses_child",
          status: "running",
          kind: "subagent",
        },
      },
    },
    stateApi,
  );
  assert.equal(watch._getPendingRetryCount(), 0);
  await wait(40);
  assert.equal(ctx.calls.length, 0);
  watch.dispose();
});

test("settled 通知带最终输出摘要；无摘要时给出提示", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi({
    details: {
      sessionID: "ses_target",
      title: "目标会话",
      state: "idle",
      outcome: "succeeded",
      settled: true,
      lastOutput: { preview: "最终输出摘要内容" },
      pendingInboxCount: 0,
      pendingFormsCount: 0,
      activeDescendants: [],
      descendantCount: 0,
    },
  });
  const watch = createWatchManager(ctx, { store, stateApi, timings });
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("last_output_summary:"));
  assert.ok(ctx.calls[0].text.includes("最终输出摘要内容"));
  watch.dispose();

  const ctx2 = fakeCtx();
  const store2 = fakeStore([RULE_SETTLED]);
  const stateApi2 = fakeStateApi({
    details: {
      sessionID: "ses_target",
      title: "目标会话",
      state: "idle",
      outcome: "succeeded",
      settled: true,
      lastOutput: null,
      pendingInboxCount: 0,
      pendingFormsCount: 0,
      activeDescendants: [],
      descendantCount: 0,
    },
  });
  const watch2 = createWatchManager(ctx2, { store: store2, stateApi: stateApi2, timings });
  await watch2.handleSettledCheck(ctx2, "ses_target", stateApi2);
  await wait(30);
  assert.equal(ctx2.calls.length, 1);
  assert.ok(ctx2.calls[0].text.includes("无 assistant 文本输出"));
  watch2.dispose();
});

test("settled 未满足时不通知，且没有对应规则时不评估", async () => {
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi({ settled: false });
  const watch = createWatchManager(ctx, { store, stateApi });

  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(ctx.calls.length, 0);
  assert.equal(stateApi.calls.settledChecks.length, 1);

  const stateApi2 = fakeStateApi();
  await watch.handleSettledCheck(ctx, "ses_other", stateApi2);
  assert.equal(stateApi2.calls.settledChecks.length, 0);
  watch.dispose();
});

test("watch 规则跳过 supervisor 自身作为目标", async () => {
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_sup",
    },
  ]);
  const stateApi = fakeStateApi({ details: { sessionID: "ses_sup", title: "自己", state: "idle", outcome: "succeeded" } });
  const watch = createWatchManager(ctx, { store, stateApi });

  await watch.handleSettledCheck(ctx, "ses_sup", stateApi);
  await watch.handleSessionEvent(
    ctx,
    { type: "session.execution.failed", data: { sessionID: "ses_sup" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 0);
  watch.dispose();
});

test("failed / interrupted 对所有追踪目标通知（固定事件，无按事件订阅过滤）", async () => {
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
    },
  ]);
  const stateApi = fakeStateApi({
    details: {
      sessionID: "ses_target",
      title: "目标会话",
      state: "failed",
      outcome: "failed",
      settled: false,
      lastOutput: null,
    },
  });
  const watch = createWatchManager(ctx, { store, stateApi });

  await watch.handleSessionEvent(
    ctx,
    { type: "session.execution.interrupted", data: { sessionID: "ses_target", reason: "停止" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("event: interrupted"));
  assert.ok(ctx.calls[0].text.includes("reason: 停止"));

  await watch.handleSessionEvent(
    ctx,
    { type: "session.execution.failed", data: { sessionID: "ses_target", error: "boom" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 2);
  assert.ok(ctx.calls[1].text.includes("event: failed"));
  assert.ok(ctx.calls[1].text.includes("error: boom"));
  assert.ok(ctx.calls[1].text.includes("state: failed (outcome: failed)"));

  // 未追踪目标不通知
  await watch.handleSessionEvent(
    ctx,
    { type: "session.execution.failed", data: { sessionID: "ses_other", error: "x" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 2);
  watch.dispose();
});

test("permission-waiting：瞬时已回复不通知、持续 pending 按请求去重、新请求可再通知", async () => {
  const timings = { permissionDelayMs: 15, settledGraceMs: 10 };
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
    },
  ]);
  const pendingRequests = new Map([["ses_target", new Set()]]);
  const stateApi = fakeStateApi({ pendingRequests });
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  // 1) asked 后很快 replied（pending 已清）-> 延迟检查后不通知
  pendingRequests.get("ses_target").add("p_fast");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p_fast", action: "bash" } },
    stateApi,
  );
  pendingRequests.get("ses_target").delete("p_fast");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.replied", data: { sessionID: "ses_target", id: "p_fast" } },
    stateApi,
  );
  await wait(40);
  assert.equal(ctx.calls.length, 0);

  // 2) 即使 pending 未及时清理，replied 记录也会阻止通知
  pendingRequests.get("ses_target").add("p_race");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p_race", action: "bash" } },
    stateApi,
  );
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.replied", data: { sessionID: "ses_target", id: "p_race" } },
    stateApi,
  );
  await wait(40);
  assert.equal(ctx.calls.length, 0);
  pendingRequests.get("ses_target").delete("p_race");

  // 3) asked 后持续 pending -> 通知一次；重复 asked 不重复通知
  pendingRequests.get("ses_target").add("p1");
  await watch.handleSessionEvent(
    ctx,
    {
      type: "permission.asked",
      data: { sessionID: "ses_target", id: "p1", action: "bash", resources: ["rm -rf /tmp/x"] },
    },
    stateApi,
  );
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p1", action: "bash" } },
    stateApi,
  );
  await wait(40);
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("event: permission-waiting"));
  assert.ok(ctx.calls[0].text.includes("state: permission-waiting"));
  assert.ok(ctx.calls[0].text.includes("permission: bash (rm -rf /tmp/x)"));
  assert.ok(ctx.calls[0].text.includes("request: p1"));
  assert.equal(ctx.calls[0].metadata.requestID, "p1");

  // 已通知的同一请求再次 asked 不重复
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p1", action: "bash" } },
    stateApi,
  );
  await wait(40);
  assert.equal(ctx.calls.length, 1);

  // 4) 同一会话出现新请求 id（p1 仍 pending）-> 可再次通知新请求
  pendingRequests.get("ses_target").add("p2");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p2", action: "edit" } },
    stateApi,
  );
  await wait(40);
  assert.equal(ctx.calls.length, 2);
  assert.ok(ctx.calls[1].text.includes("permission: edit"));
  assert.ok(ctx.calls[1].text.includes("request: p2"));
  assert.equal(ctx.calls[1].metadata.requestID, "p2");

  // 5) replied 清理该请求记录；后续新请求 p3 正常通知
  pendingRequests.get("ses_target").delete("p2");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.replied", data: { sessionID: "ses_target", id: "p2" } },
    stateApi,
  );
  pendingRequests.get("ses_target").add("p3");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p3", action: "read" } },
    stateApi,
  );
  await wait(40);
  assert.equal(ctx.calls.length, 3);
  assert.ok(ctx.calls[2].text.includes("request: p3"));
  watch.dispose();
});

test("settled 竞态：确认复核时目标重新 running 不发通知；后续真正 idle 才通知且只一次", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi();
  let phase = "race";
  stateApi.isSettledDetailed = async () => ({ settled: true, reason: "ok" });
  stateApi.getStatusDetails = async () => {
    if (phase === "race") {
      return {
        sessionID: "ses_target",
        title: "目标会话",
        state: "running",
        outcome: "succeeded",
        settled: false,
        lastOutput: null,
      };
    }
    return {
      sessionID: "ses_target",
      title: "目标会话",
      state: "idle",
      outcome: "succeeded",
      settled: true,
      lastOutput: { preview: "完成" },
      pendingInboxCount: 0,
      pendingFormsCount: 0,
    };
  };
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  // 判定时看似 settled，但确认窗口到期后实时读取发现又 running -> 不发送
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 0);

  // 稍后再次 settled（实时读取为 idle/succeeded/settled）-> 通知一次，文本为最新状态
  phase = "idle";
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("event: settled"));
  assert.ok(ctx.calls[0].text.includes("state: idle (outcome: succeeded)"));
  assert.ok(!ctx.calls[0].text.includes("state: running"));

  // 重复事件不重复（含迟到定时器）
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);

  // 重新进入 running 清除标记；下一次真正 settle 可再次通知
  await watch.handleSessionEvent(
    ctx,
    { type: "session.execution.started", data: { sessionID: "ses_target" } },
    stateApi,
  );
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 2);
  watch.dispose();
});

test("settled 确认复核未通过时不发送且不自动重试；后续再次确认通过才发送一次", async () => {
  const timings = { settledGraceMs: 15, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi();
  let phase = "running";
  let settledCalls = 0;
  stateApi.isSettledDetailed = async () => {
    settledCalls += 1;
    return { settled: true, reason: "ok" };
  };
  stateApi.getStatusDetails = async () =>
    phase === "running"
      ? {
          sessionID: "ses_target",
          title: "目标会话",
          state: "running",
          outcome: "succeeded",
          settled: false,
          lastOutput: null,
        }
      : {
          sessionID: "ses_target",
          title: "目标会话",
          state: "idle",
          outcome: "succeeded",
          settled: true,
          lastOutput: { preview: "完成" },
          pendingInboxCount: 0,
          pendingFormsCount: 0,
        };
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(watch._getPendingRetryCount(), 1);
  await wait(40);
  assert.equal(ctx.calls.length, 0);
  // 不自动重试（只调用了初次检查 + 确认窗口到期后的复核各一次）
  assert.equal(settledCalls, 2);
  assert.equal(watch._getPendingRetryCount(), 0);

  // 目标之后恢复 idle，再次触发检查 -> 确认通过发送一次
  phase = "idle";
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(40);
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("state: idle (outcome: succeeded)"));
  // 后续额外等待不会重复发送
  await wait(40);
  assert.equal(ctx.calls.length, 1);
  assert.equal(watch._getPendingRetryCount(), 0);
  watch.dispose();
});

test("通知发送失败只记日志、不影响其他规则，并可后续重试", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  const failOnce = new Set(["ses_sup_a"]);
  const ctx = fakeCtx({
    syntheticImpl(input) {
      if (failOnce.has(input.sessionID)) {
        failOnce.delete(input.sessionID);
        throw new Error("send failed");
      }
      return { id: "msg" };
    },
  });
  const store = fakeStore([
    { ...RULE_SETTLED, supervisor_session_id: "ses_sup_a" },
    { ...RULE_SETTLED, supervisor_session_id: "ses_sup_b" },
  ]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    await watch.handleSettledCheck(ctx, "ses_target", stateApi);
    await wait(30);
  } finally {
    console.error = originalError;
  }
  // sup_a 失败、sup_b 成功
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].sessionID, "ses_sup_b");
  assert.ok(errors.length >= 1);

  // 再次评估时 sup_a 重试成功，sup_b 不重复
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.calls[1].sessionID, "ses_sup_a");
  watch.dispose();
});

test("watch 直接使用 store 返回的规则（无需 supervisor_directory，不再按 location 过滤）", async () => {
  const stateApi = fakeStateApi();
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  for (const ctx of [
    fakeCtx({ locationDirectory: "/tmp/demo" }),
    fakeCtx({ locationDirectory: "/tmp/other" }),
  ]) {
    const watch = createWatchManager(ctx, {
      store: fakeStore([
        {
          supervisor_session_id: "ses_sup",
          target_session_id: "ses_target",
        },
      ]),
      stateApi,
      timings,
    });
    await watch.handleSettledCheck(ctx, "ses_target", stateApi);
    await wait(30);
    assert.equal(ctx.calls.length, 1);
    await watch.handleSessionEvent(
      ctx,
      { type: "session.execution.failed", data: { sessionID: "ses_target" } },
      stateApi,
    );
    assert.equal(ctx.calls.length, 2);
    watch.dispose();
  }
});

test("v2 内部通知不再提供周期 timer / syncTimers API，也不自动发送周期消息", async () => {
  const timings = { settledGraceMs: 20, permissionDelayMs: 20, formDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([
    { supervisor_session_id: "ses_sup", target_session_id: "ses_target" },
  ]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });
  assert.equal(typeof watch.syncTimers, "undefined");
  assert.equal(typeof watch._getTimerCount, "undefined");
  await wait(40);
  assert.equal(ctx.calls.length, 0);
  assert.equal(stateApi.calls.statusDetails.length, 0);
  watch.dispose();
});

test("permission-waiting 通知带完整请求字段与回复方式（优先取 state 中最新 record）", async () => {
  const timings = { permissionDelayMs: 10, settledGraceMs: 10 };
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
    },
  ]);
  const record = {
    id: "req_full",
    sessionID: "ses_target",
    action: "bash",
    resources: ["rm -rf /tmp/x", { path: "a.txt" }],
    save: ["bash"],
    metadata: { reason: "test" },
    source: { type: "tool", id: "t1", messageID: "m1" },
    message: "需要执行脚本",
    askedAt: 123,
  };
  const stateApi = fakeStateApi({
    pendingRequests: new Map([["ses_target", new Set(["req_full"])]]),
  });
  stateApi.getPendingPermission = (id) => (id === "req_full" ? record : null);
  stateApi.getPendingPermissions = (sid) =>
    sid === "ses_target" ? [record] : [];
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  // 事件只带 id，详情应从 state record 取
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "req_full" } },
    stateApi,
  );
  await wait(40);
  assert.equal(ctx.calls.length, 1);
  const text = ctx.calls[0].text;
  assert.ok(text.includes("event: permission-waiting"), text);
  assert.ok(text.includes("state: permission-waiting"), text);
  assert.ok(text.includes("permission: bash (rm -rf /tmp/x, a.txt)"), text);
  assert.ok(text.includes("request: req_full"), text);
  assert.ok(text.includes("resources: rm -rf /tmp/x, a.txt"), text);
  assert.ok(text.includes("save: bash"), text);
  assert.ok(text.includes("message: 需要执行脚本"), text);
  assert.ok(text.includes("source: tool id=t1 messageID=m1"), text);
  assert.ok(text.includes('metadata: {"reason":"test"}'), text);
  assert.ok(text.includes("options: once（仅本次允许）/ always（总是允许）/ reject（拒绝）"), text);
  assert.ok(
    text.includes(
      '回复方式：supervisor_permission_reply(session_id=ses_target, request_id=req_full, decision="once"|"always"|"reject", message="可选说明")',
    ),
    text,
  );
  assert.ok(text.includes("请根据用户授权范围与风险决定"), text);
  assert.equal(ctx.calls[0].metadata.requestID, "req_full");
  watch.dispose();
});

test("permission.replied 清理待确认权限；延迟窗口内回复不通知", async () => {
  const timings = { permissionDelayMs: 25, settledGraceMs: 10 };
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
    },
  ]);
  const pending = new Map([["ses_target", new Set(["p_reply"])]]);
  const stateApi = fakeStateApi({ pendingRequests: pending });
  const watch = createWatchManager(ctx, { store, stateApi, timings });
  await watch.handleSessionEvent(
    ctx,
    {
      type: "permission.asked",
      data: { sessionID: "ses_target", id: "p_reply", action: "bash", resources: ["ls"] },
    },
    stateApi,
  );
  pending.get("ses_target").delete("p_reply");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.replied", data: { sessionID: "ses_target", id: "p_reply" } },
    stateApi,
  );
  await wait(50);
  assert.equal(ctx.calls.length, 0);
  assert.equal(watch._getPendingRetryCount(), 0);
  watch.dispose();
});

test("failed 通知包含 error 与 failure_reason；interrupted 通知包含 reason", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
    },
  ]);
  const stateApi = fakeStateApi({
    details: {
      sessionID: "ses_target",
      title: "目标会话",
      state: "failed",
      outcome: "failed",
      settled: false,
      failureReason: "APIError: rate limited (status=429)",
      lastOutput: null,
    },
  });
  const watch = createWatchManager(ctx, { store, stateApi, timings });
  await watch.handleSessionEvent(
    ctx,
    {
      type: "session.execution.failed",
      data: {
        sessionID: "ses_target",
        error: { type: "APIError", message: "rate limited", status: 429 },
      },
    },
    stateApi,
  );
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("event: failed"));
  assert.ok(ctx.calls[0].text.includes("error: APIError: rate limited (status=429)"), ctx.calls[0].text);
  assert.ok(ctx.calls[0].text.includes("failure_reason: APIError: rate limited (status=429)"));

  // failureReason 与 event error 不同的情况
  const ctx2 = fakeCtx();
  const stateApi2 = fakeStateApi({
    details: {
      sessionID: "ses_target",
      title: "目标会话",
      state: "failed",
      outcome: "failed",
      settled: false,
      failureReason: "assistant 失败原因",
      lastOutput: null,
    },
  });
  const watch2 = createWatchManager(ctx2, { store, stateApi: stateApi2, timings });
  await watch2.handleSessionEvent(
    ctx2,
    {
      type: "session.execution.failed",
      data: { sessionID: "ses_target", error: { message: "event error" } },
    },
    stateApi2,
  );
  assert.equal(ctx2.calls.length, 1);
  assert.ok(ctx2.calls[0].text.includes("error: event error"), ctx2.calls[0].text);
  assert.ok(ctx2.calls[0].text.includes("failure_reason: assistant 失败原因"), ctx2.calls[0].text);

  // interrupted
  const ctx3 = fakeCtx();
  const stateApi3 = fakeStateApi({
    details: {
      sessionID: "ses_target",
      title: "目标会话",
      state: "interrupted",
      outcome: "interrupted",
      settled: false,
      interruptReason: "user cancelled",
      lastOutput: null,
    },
  });
  const watch3 = createWatchManager(ctx3, { store, stateApi: stateApi3, timings });
  await watch3.handleSessionEvent(
    ctx3,
    { type: "session.execution.interrupted", data: { sessionID: "ses_target", reason: "user cancelled" } },
    stateApi3,
  );
  assert.equal(ctx3.calls.length, 1);
  assert.ok(ctx3.calls[0].text.includes("event: interrupted"));
  assert.ok(ctx3.calls[0].text.includes("reason: user cancelled"), ctx3.calls[0].text);
  watch.dispose();
  watch2.dispose();
  watch3.dispose();
});

test("dispose 清理所有 settled/权限/表单确认与延迟定时器", async () => {
  const timings = { settledGraceMs: 500, permissionDelayMs: 500, formDelayMs: 500 };
  const ctx = fakeCtx();
  const store = fakeStore([
    { supervisor_session_id: "ses_sup", target_session_id: "ses_a" },
    { supervisor_session_id: "ses_sup", target_session_id: "ses_b" },
    { supervisor_session_id: "ses_sup", target_session_id: "ses_c" },
  ]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });
  await watch.handleSettledCheck(ctx, "ses_a", stateApi);
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_b", id: "p1", action: "bash" } },
    stateApi,
  );
  await watch.handleSessionEvent(
    ctx,
    { type: "form.created", data: { sessionID: "ses_c", form: { id: "f1", sessionID: "ses_c", title: "t", fields: [] } } },
    stateApi,
  );
  assert.equal(watch._getPendingRetryCount(), 3);
  watch.dispose();
  assert.equal(watch._getPendingRetryCount(), 0);
  assert.equal(watch._getNotifiedState().settled.size, 0);
  assert.equal(watch._getNotifiedState().permission.size, 0);
  assert.equal(watch._getNotifiedState().form.size, 0);
  await wait(30);
  assert.equal(ctx.calls.length, 0);
});

test("多 supervisor 共用 target：A 关闭只清 A 标记，不清 B 仍需要的 settled 确认定时器", async () => {
  const timings = { settledGraceMs: 20, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([
    { ...RULE_SETTLED, supervisor_session_id: "ses_sup_a" },
    { ...RULE_SETTLED, supervisor_session_id: "ses_sup_b" },
  ]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(watch._getPendingRetryCount(), 1);

  // A 先移除规则再清理标记：B 的规则仍在，共享确认定时器不能被清
  for (let i = store._list.length - 1; i >= 0; i -= 1) {
    if (store._list[i].supervisor_session_id === "ses_sup_a") store._list.splice(i, 1);
  }
  watch.clearFlagsForSupervisor("ses_sup_a", ["ses_target"]);
  assert.equal(watch._getPendingRetryCount(), 1);

  await wait(40);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].sessionID, "ses_sup_b");

  // 只剩 A 规则时，取消/清理后无规则则应取消定时器
  const ctx2 = fakeCtx();
  const store2 = fakeStore([{ ...RULE_SETTLED, supervisor_session_id: "ses_sup_a" }]);
  const stateApi2 = fakeStateApi();
  const watch2 = createWatchManager(ctx2, { store: store2, stateApi: stateApi2, timings });
  await watch2.handleSettledCheck(ctx2, "ses_target", stateApi2);
  assert.equal(watch2._getPendingRetryCount(), 1);
  store2._list.splice(0, store2._list.length);
  watch2.clearFlagsForSupervisor("ses_sup_a", ["ses_target"]);
  assert.equal(watch2._getPendingRetryCount(), 0);
  await wait(40);
  assert.equal(ctx2.calls.length, 0);
  watch.dispose();
  watch2.dispose();
});

test("session.deleted（作为 target）清理确认/权限/表单定时器与去重标记", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 500, formDelayMs: 500 };
  const ctx = fakeCtx();
  const store = fakeStore([
    { supervisor_session_id: "ses_sup", target_session_id: "ses_target" },
  ]);
  const pendingRequests = new Map([["ses_target", new Set(["p1"])]]);
  const stateApi = fakeStateApi({ pendingRequests });
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  // 先发送一次 settled 以填充去重标记
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);
  assert.equal(watch._getNotifiedState().settled.size, 1);

  // 挂起权限与表单延迟检查
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p1", action: "bash" } },
    stateApi,
  );
  await watch.handleSessionEvent(
    ctx,
    {
      type: "form.created",
      data: { sessionID: "ses_target", form: { id: "f1", sessionID: "ses_target", title: "T", fields: [] } },
    },
    stateApi,
  );
  assert.equal(watch._getPendingRetryCount(), 2);

  await watch.handleSessionEvent(
    ctx,
    { type: "session.deleted", data: { sessionID: "ses_target" } },
    stateApi,
  );
  assert.equal(watch._getPendingRetryCount(), 0);
  assert.equal(watch._getNotifiedState().settled.size, 0);
  assert.equal(watch._getNotifiedState().permission.size, 0);
  assert.equal(watch._getNotifiedState().form.size, 0);
  await wait(60);
  assert.equal(ctx.calls.length, 1);
  watch.dispose();
});

test("session.deleted（作为 supervisor）清理其规则相关的确认定时器与去重标记，不影响其他 supervisor", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20, formDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([
    { supervisor_session_id: "ses_sup_a", target_session_id: "ses_t1" },
    { supervisor_session_id: "ses_sup_b", target_session_id: "ses_t2" },
  ]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  // 先让 A 的规则发送 settled，再挂起 A 的确认定时器
  await watch.handleSettledCheck(ctx, "ses_t1", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);
  assert.equal(watch._getNotifiedState().settled.size, 1);
  await watch.handleSettledCheck(ctx, "ses_t1", stateApi);
  assert.equal(watch._getPendingRetryCount(), 1);

  await watch.handleSessionEvent(
    ctx,
    { type: "session.deleted", data: { sessionID: "ses_sup_a" } },
    stateApi,
  );
  // ses_t1 排除 A 后已无规则 -> 共享确认定时器取消
  assert.equal(watch._getPendingRetryCount(), 0);
  assert.equal(watch._getNotifiedState().settled.size, 0);
  await wait(30);
  assert.equal(ctx.calls.length, 1);

  // B 仍可正常通知
  await watch.handleSettledCheck(ctx, "ses_t2", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.calls[1].sessionID, "ses_sup_b");
  await watch.handleSessionEvent(
    ctx,
    { type: "session.deleted", data: { sessionID: "ses_sup_b" } },
    stateApi,
  );
  assert.equal(watch._getPendingRetryCount(), 0);
  watch.dispose();
});

test("inbox.cancelled 只取消待确认并重新评估，不清除已发送 settled 标记、不重复通知", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  // 首次确认发送
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);
  assert.equal(watch._getNotifiedState().settled.size, 1);

  // 取消排队的 inbox：清除待确认定时器但保留已发送标记
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(watch._getPendingRetryCount(), 1);
  await watch.handleSessionEvent(
    ctx,
    { type: "session.inbox.cancelled", data: { sessionID: "ses_target", inboxID: "ib1" } },
    stateApi,
  );
  assert.equal(watch._getPendingRetryCount(), 0);
  assert.equal(watch._getNotifiedState().settled.size, 1);

  // 再次判定也不会重复发送
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);

  // enqueued 会清除已发送标记；之后取消并重新判定可再次发送一次
  await watch.handleSessionEvent(
    ctx,
    { type: "session.inbox.enqueued", data: { sessionID: "ses_target", inboxID: "ib2" } },
    stateApi,
  );
  assert.equal(watch._getNotifiedState().settled.size, 0);
  await watch.handleSessionEvent(
    ctx,
    { type: "session.inbox.cancelled", data: { sessionID: "ses_target", inboxID: "ib2" } },
    stateApi,
  );
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 2);
  watch.dispose();
});

test("重复 job.updated(completed) 不重复发送 settled；running 仍清除标记", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);
  assert.equal(watch._getNotifiedState().settled.size, 1);

  // 非 running 的 job 更新不清除已发送标记
  await watch.handleSessionEvent(
    ctx,
    {
      type: "experimental.job.updated",
      data: { info: { id: "job1", sessionID: "ses_target", status: "completed", kind: "shell" } },
    },
    stateApi,
  );
  assert.equal(watch._getNotifiedState().settled.size, 1);
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 1);

  // running 的 job 更新会取消确认并清除已发送标记
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(watch._getPendingRetryCount(), 1);
  await watch.handleSessionEvent(
    ctx,
    {
      type: "experimental.job.updated",
      data: { info: { id: "job2", sessionID: "ses_target", status: "running", kind: "shell" } },
    },
    stateApi,
  );
  assert.equal(watch._getPendingRetryCount(), 0);
  assert.equal(watch._getNotifiedState().settled.size, 0);
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(30);
  assert.equal(ctx.calls.length, 2);
  watch.dispose();
});

test("handleSettledCheck await 期间 epoch 变化（活动事件）则不再调度确认", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi();
  let resolveCheck;
  stateApi.isSettledDetailed = () =>
    new Promise((resolve) => {
      resolveCheck = resolve;
    });
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  const pending = watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(5);
  assert.equal(typeof resolveCheck, "function");
  // await 期间出现活动事件 -> bump epoch
  await watch.handleSessionEvent(
    ctx,
    { type: "session.synthetic", data: { sessionID: "ses_target" } },
    stateApi,
  );
  resolveCheck({ settled: true, reason: "ok" });
  await pending;
  assert.equal(watch._getPendingRetryCount(), 0);
  await wait(40);
  assert.equal(ctx.calls.length, 0);
  watch.dispose();
});

test("notifyEvent：await 期间规则被取消或 dispose 则不发送", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 20 };
  // 1) 规则在 await 期间被取消
  {
    const ctx = fakeCtx();
    const store = fakeStore([
      {
        supervisor_session_id: "ses_sup",
        target_session_id: "ses_target",
      },
    ]);
    const stateApi = fakeStateApi();
    let resolveDetails;
    stateApi.getStatusDetails = () =>
      new Promise((resolve) => {
        resolveDetails = resolve;
      });
    const watch = createWatchManager(ctx, { store, stateApi, timings });
    const pending = watch.handleSessionEvent(
      ctx,
      { type: "session.execution.failed", data: { sessionID: "ses_target", error: "boom" } },
      stateApi,
    );
    await wait(5);
    store._list.splice(0, store._list.length);
    resolveDetails({
      sessionID: "ses_target",
      title: "目标",
      state: "failed",
      outcome: "failed",
    });
    await pending;
    assert.equal(ctx.calls.length, 0);
    watch.dispose();
  }
  // 2) await 期间 dispose
  {
    const ctx = fakeCtx();
    const store = fakeStore([
      {
        supervisor_session_id: "ses_sup",
        target_session_id: "ses_target",
      },
    ]);
    const stateApi = fakeStateApi();
    let resolveDetails;
    stateApi.getStatusDetails = () =>
      new Promise((resolve) => {
        resolveDetails = resolve;
      });
    const watch = createWatchManager(ctx, { store, stateApi, timings });
    const pending = watch.handleSessionEvent(
      ctx,
      { type: "session.execution.failed", data: { sessionID: "ses_target", error: "boom" } },
      stateApi,
    );
    await wait(5);
    watch.dispose();
    resolveDetails({
      sessionID: "ses_target",
      title: "目标",
      state: "failed",
      outcome: "failed",
    });
    await pending;
    assert.equal(ctx.calls.length, 0);
  }
});

test("permission.replied 兼容 request.id 嵌套，只清理对应延迟检查，不误伤同会话其他请求", async () => {
  const timings = { permissionDelayMs: 25, settledGraceMs: 10 };
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
    },
  ]);
  const pending = new Map([["ses_target", new Set(["p1", "p2"])]]);
  const stateApi = fakeStateApi({ pendingRequests: pending });
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p1", action: "bash" } },
    stateApi,
  );
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p2", action: "edit" } },
    stateApi,
  );
  pending.get("ses_target").delete("p1");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.replied", data: { sessionID: "ses_target", request: { id: "p1" } } },
    stateApi,
  );
  await wait(45);
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("request: p2"), ctx.calls[0].text);
  assert.equal(ctx.calls[0].metadata.requestID, "p2");
  assert.equal(watch._getPendingRetryCount(), 0);
  watch.dispose();
});

function fakeFormStateApi(initialForms = []) {
  const forms = new Map(initialForms.map((f) => [String(f.id), { ...f }]));
  const stateApi = fakeStateApi();
  stateApi.forms = forms;
  stateApi.getPendingForm = (formID, sessionID = null) => {
    const rec = forms.get(String(formID)) || null;
    if (!rec) return null;
    if (sessionID != null && rec.sessionID !== sessionID) return null;
    return { ...rec };
  };
  stateApi.getPendingForms = (sessionID = null) =>
    Array.from(forms.values())
      .filter((f) => sessionID == null || f.sessionID === sessionID)
      .map((f) => ({ ...f }));
  stateApi.refreshPendingForms = async (sessionID) => stateApi.getPendingForms(sessionID);
  stateApi.removeForm = (formID) => forms.delete(String(formID));
  return stateApi;
}

test("form-waiting：延迟确认仍 pending 才通知一次，含字段详情与 supervisor_form_reply", async () => {
  const timings = { formDelayMs: 20, permissionDelayMs: 10, settledGraceMs: 10 };
  const ctx = fakeCtx();
  const store = fakeStore([
    { supervisor_session_id: "ses_sup", target_session_id: "ses_target" },
  ]);
  const form = {
    id: "form_1",
    sessionID: "ses_target",
    title: "配置表单",
    metadata: { source: "test" },
    fields: [
      {
        key: "env",
        type: "string",
        title: "环境",
        required: true,
        options: [
          { value: "dev", label: "开发" },
          { value: "prod", label: "生产" },
        ],
        description: "选择部署环境",
      },
      { key: "confirm", type: "boolean", title: "确认", required: false, custom: true },
    ],
  };
  const stateApi = fakeFormStateApi([form]);
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  const ev = {
    type: "form.created",
    data: { form: { ...form } },
  };
  await watch.handleSessionEvent(ctx, ev, stateApi);
  // 延迟窗口内重复 created 不重复调度/通知
  await watch.handleSessionEvent(ctx, ev, stateApi);
  assert.equal(ctx.calls.length, 0);
  assert.equal(watch._getPendingRetryCount(), 1);

  await wait(45);
  assert.equal(ctx.calls.length, 1);
  const call = ctx.calls[0];
  assert.equal(call.sessionID, "ses_sup");
  assert.equal(call.delivery, "queue");
  assert.ok(call.text.startsWith("[opencode-simple-supervisor] 会话通知\n"), call.text);
  assert.ok(!call.text.toLowerCase().includes("watch"), call.text);
  assert.ok(call.text.includes("event: form-waiting"), call.text);
  assert.ok(call.text.includes("state: form-waiting (outcome:"), call.text);
  assert.ok(call.text.includes("目标会话 (ses_target)"), call.text);
  assert.ok(call.text.includes("form_id: form_1"), call.text);
  assert.ok(call.text.includes("form_title: 配置表单"), call.text);
  assert.ok(
    call.text.includes(
      "key=env | type=string | 必填 | 标题=环境 | options: dev=开发, prod=生产 | description: 选择部署环境",
    ),
    call.text,
  );
  assert.ok(call.text.includes("key=confirm | type=boolean | 非必填 | 标题=确认 | custom=true"), call.text);
  assert.ok(
    call.text.includes(
      'supervisor_form_reply(session_id=ses_target, form_id=form_1, answer={...} 或 cancel=true, message="可选说明")',
    ),
    call.text,
  );
  assert.equal(call.metadata.kind, "watch-event");
  assert.equal(call.metadata.event, "form-waiting");
  assert.equal(call.metadata.targetSessionID, "ses_target");
  assert.equal(call.metadata.formID, "form_1");

  // 已通知同一表单再次 created 不重复
  await watch.handleSessionEvent(ctx, ev, stateApi);
  await wait(45);
  assert.equal(ctx.calls.length, 1);

  // 新表单可再次通知
  const form2 = { id: "form_2", sessionID: "ses_target", title: "第二张", fields: [] };
  stateApi.forms.set("form_2", form2);
  await watch.handleSessionEvent(
    ctx,
    { type: "form.created", data: { sessionID: "ses_target", formID: "form_2", form: form2 } },
    stateApi,
  );
  await wait(45);
  assert.equal(ctx.calls.length, 2);
  assert.ok(ctx.calls[1].text.includes("form_id: form_2"), ctx.calls[1].text);

  // session.deleted 清理 form 去重标记
  await watch.handleSessionEvent(
    ctx,
    { type: "session.deleted", data: { sessionID: "ses_target" } },
    stateApi,
  );
  assert.equal(watch._getNotifiedState().form.size, 0);
  watch.dispose();
});

test("form-waiting：快速 replied/cancelled 不通知；迟到检查前取消", async () => {
  const timings = { formDelayMs: 25, permissionDelayMs: 10, settledGraceMs: 10 };
  for (const closeType of ["form.replied", "form.cancelled"]) {
    const ctx = fakeCtx();
    const store = fakeStore([
      { supervisor_session_id: "ses_sup", target_session_id: "ses_target" },
    ]);
    const form = { id: "form_fast", sessionID: "ses_target", title: "快答", fields: [] };
    const stateApi = fakeFormStateApi([form]);
    const watch = createWatchManager(ctx, { store, stateApi, timings });

    await watch.handleSessionEvent(
      ctx,
      { type: "form.created", data: { form: { ...form } } },
      stateApi,
    );
    assert.equal(watch._getPendingRetryCount(), 1);
    stateApi.removeForm("form_fast");
    await watch.handleSessionEvent(
      ctx,
      { type: closeType, data: { id: "form_fast", sessionID: "ses_target" } },
      stateApi,
    );
    assert.equal(watch._getPendingRetryCount(), 0);
    await wait(50);
    assert.equal(ctx.calls.length, 0, closeType);
    watch.dispose();
  }
});

test("form-waiting：到期复核发现表单已不在 pending 则不通知", async () => {
  const timings = { formDelayMs: 15, permissionDelayMs: 10, settledGraceMs: 10 };
  const ctx = fakeCtx();
  const store = fakeStore([
    { supervisor_session_id: "ses_sup", target_session_id: "ses_target" },
  ]);
  const form = { id: "form_race", sessionID: "ses_target", title: "竞态", fields: [] };
  const stateApi = fakeFormStateApi([form]);
  const watch = createWatchManager(ctx, { store, stateApi, timings });

  await watch.handleSessionEvent(
    ctx,
    { type: "form.created", data: { sessionID: "ses_target", form: { ...form } } },
    stateApi,
  );
  // 未收到 replied 事件但状态已移除（例如宿主先清理）
  stateApi.removeForm("form_race");
  await wait(40);
  assert.equal(ctx.calls.length, 0);
  watch.dispose();
});

test("form-waiting：无追踪规则或 dispose 后不发送", async () => {
  const timings = { formDelayMs: 20, permissionDelayMs: 10, settledGraceMs: 10 };
  const form = { id: "form_x", sessionID: "ses_target", title: "X", fields: [] };

  // 无追踪规则
  {
    const ctx = fakeCtx();
    const store = fakeStore([]);
    const stateApi = fakeFormStateApi([form]);
    const watch = createWatchManager(ctx, { store, stateApi, timings });
    await watch.handleSessionEvent(
      ctx,
      { type: "form.created", data: { form } },
      stateApi,
    );
    assert.equal(watch._getPendingRetryCount(), 0);
    await wait(40);
    assert.equal(ctx.calls.length, 0);
    watch.dispose();
  }
  // 规则在延迟期间被移除
  {
    const ctx = fakeCtx();
    const store = fakeStore([
      { supervisor_session_id: "ses_sup", target_session_id: "ses_target" },
    ]);
    const stateApi = fakeFormStateApi([form]);
    const watch = createWatchManager(ctx, { store, stateApi, timings });
    await watch.handleSessionEvent(
      ctx,
      { type: "form.created", data: { form } },
      stateApi,
    );
    store._list.splice(0, store._list.length);
    await wait(40);
    assert.equal(ctx.calls.length, 0);
    watch.dispose();
  }
  // dispose 清理表单延迟定时器
  {
    const ctx = fakeCtx();
    const store = fakeStore([
      { supervisor_session_id: "ses_sup", target_session_id: "ses_target" },
    ]);
    const stateApi = fakeFormStateApi([form]);
    const watch = createWatchManager(ctx, { store, stateApi, timings });
    await watch.handleSessionEvent(
      ctx,
      { type: "form.created", data: { form } },
      stateApi,
    );
    assert.equal(watch._getPendingRetryCount(), 1);
    watch.dispose();
    assert.equal(watch._getPendingRetryCount(), 0);
    await wait(40);
    assert.equal(ctx.calls.length, 0);
  }
});

test("settled 复核：details.pendingFormsCount>0 时不发送 settled 通知", async () => {
  const timings = { settledGraceMs: 10, permissionDelayMs: 10, formDelayMs: 10 };
  const ctx = fakeCtx();
  const store = fakeStore([
    { supervisor_session_id: "ses_sup", target_session_id: "ses_target" },
  ]);
  const stateApi = fakeStateApi({
    details: {
      sessionID: "ses_target",
      title: "目标会话",
      state: "idle",
      outcome: "succeeded",
      settled: true,
      pendingFormsCount: 1,
      pendingForms: [{ id: "f1", title: "待答", fields: [] }],
      activeDescendants: [],
      descendantCount: 0,
    },
  });
  const watch = createWatchManager(ctx, { store, stateApi, timings });
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  await wait(35);
  assert.equal(ctx.calls.length, 0);
  watch.dispose();
});
