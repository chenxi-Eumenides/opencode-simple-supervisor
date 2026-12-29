import { test } from "node:test";
import assert from "node:assert/strict";
import { createWatchManager, ruleBelongsToLocation } from "../../src/watch.js";

function cloneRule(r) {
  return { ...r, events: [...(r.events || [])] };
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

function fakeStateApi({ details, settled = true, pendingSessions = new Set() } = {}) {
  const calls = { settledChecks: [], statusDetails: [] };
  return {
    calls,
    pendingSessions,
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
      return pendingSessions.has(id);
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

const RULE_SETTLED = {
  supervisor_session_id: "ses_sup",
  target_session_id: "ses_target",
  events: ["settled"],
  interval_minutes: null,
};

test("settled 通知每轮只发一次；目标重新 running 后可再次通知", async () => {
  const ctx = fakeCtx();
  const store = fakeStore([RULE_SETTLED]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi });

  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].sessionID, "ses_sup");
  assert.equal(ctx.calls[0].delivery, "queue");
  assert.ok(ctx.calls[0].text.startsWith("[opencode-simple-supervisor watch]\n"));
  assert.ok(ctx.calls[0].text.includes("event: settled"));
  assert.ok(ctx.calls[0].text.includes("目标会话 (ses_target)"));
  assert.ok(ctx.calls[0].text.includes("state: idle (outcome: succeeded)"));
  assert.deepEqual(ctx.calls[0].metadata, {
    source: "opencode-simple-supervisor",
    kind: "watch-event",
    event: "settled",
    targetSessionID: "ses_target",
  });

  // 重复检查不重复通知
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(ctx.calls.length, 1);

  // 重新 running 清除标记
  await watch.handleSessionEvent(
    ctx,
    { type: "session.execution.started", data: { sessionID: "ses_target" } },
    stateApi,
  );
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(ctx.calls.length, 2);

  watch.dispose();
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
      events: ["settled", "failed"],
      interval_minutes: null,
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

test("failed / interrupted 仅在规则订阅时通知", async () => {
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
      events: ["failed"],
      interval_minutes: null,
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
    { type: "session.execution.interrupted", data: { sessionID: "ses_target" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 0);

  await watch.handleSessionEvent(
    ctx,
    { type: "session.execution.failed", data: { sessionID: "ses_target" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("event: failed"));
  assert.ok(ctx.calls[0].text.includes("state: failed (outcome: failed)"));
  watch.dispose();
});

test("permission-waiting 通知去重，权限回复后重置", async () => {
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
      events: ["permission-waiting"],
      interval_minutes: null,
    },
  ]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi });

  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p1", action: "bash", resources: ["ls"] } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 1);
  assert.ok(ctx.calls[0].text.includes("event: permission-waiting"));
  assert.ok(ctx.calls[0].text.includes("permission: bash"));

  // 同一轮再次 asked 不重复通知
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p2", action: "edit" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 1);

  // 仍有未决权限时 replied 不清除去重标记
  stateApi.pendingSessions.add("ses_target");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.replied", data: { sessionID: "ses_target", id: "p1" } },
    stateApi,
  );
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p3", action: "bash" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 1);

  // 全部权限已回复后再次 asked 可重新通知
  stateApi.pendingSessions.delete("ses_target");
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.replied", data: { sessionID: "ses_target", id: "p3" } },
    stateApi,
  );
  await watch.handleSessionEvent(
    ctx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p4", action: "bash" } },
    stateApi,
  );
  assert.equal(ctx.calls.length, 2);
  watch.dispose();
});

test("通知发送失败只记日志、不影响其他规则，并可后续重试", async () => {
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
  const watch = createWatchManager(ctx, { store, stateApi });

  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  } finally {
    console.error = originalError;
  }
  // sup_a 失败、sup_b 成功
  assert.equal(ctx.calls.length, 1);
  assert.equal(ctx.calls[0].sessionID, "ses_sup_b");
  assert.ok(errors.length >= 1);

  // 再次评估时 sup_a 重试成功，sup_b 不重复
  await watch.handleSettledCheck(ctx, "ses_target", stateApi);
  assert.equal(ctx.calls.length, 2);
  assert.equal(ctx.calls[1].sessionID, "ses_sup_a");
  watch.dispose();
});

test("ruleBelongsToLocation：按 supervisor_directory 判断归属，缺失时兼容返回 true", () => {
  const ctx = { location: { directory: "/tmp/demo" } };
  assert.equal(ruleBelongsToLocation(ctx, { supervisor_directory: "/tmp/demo" }), true);
  assert.equal(ruleBelongsToLocation(ctx, { supervisor_directory: "/tmp/demo/" }), true);
  assert.equal(ruleBelongsToLocation(ctx, { supervisor_directory: "/tmp/other" }), false);
  // 旧规则/缺失 location：兼容返回 true
  assert.equal(ruleBelongsToLocation(ctx, {}), true);
  assert.equal(ruleBelongsToLocation(ctx, { supervisor_directory: null }), true);
  assert.equal(ruleBelongsToLocation(ctx, { supervisor_directory: "" }), true);
  assert.equal(ruleBelongsToLocation({ location: {} }, { supervisor_directory: "/tmp/demo" }), true);
  assert.equal(ruleBelongsToLocation({}, { supervisor_directory: "/tmp/demo" }), true);
  // 相对路径/尾部斜杠规范化
  assert.equal(
    ruleBelongsToLocation({ location: { directory: "/tmp/./demo/" } }, { supervisor_directory: "/tmp/demo" }),
    true,
  );
});

test("watch 通知只由规则所属 location 的插件实例发送（多 location 去重）", async () => {
  const ruleWithLocation = { ...RULE_SETTLED, supervisor_directory: "/tmp/demo" };
  const stateApi = fakeStateApi();

  // 同 location：正常发送
  const sameCtx = fakeCtx({ locationDirectory: "/tmp/demo/" });
  const sameWatch = createWatchManager(sameCtx, {
    store: fakeStore([ruleWithLocation]),
    stateApi,
  });
  await sameWatch.handleSettledCheck(sameCtx, "ses_target", stateApi);
  assert.equal(sameCtx.calls.length, 1);
  await sameWatch.handleSessionEvent(
    sameCtx,
    { type: "session.execution.failed", data: { sessionID: "ses_target" } },
    stateApi,
  );
  await sameWatch.handleSessionEvent(
    sameCtx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p1", action: "bash" } },
    stateApi,
  );
  sameWatch.dispose();

  // 其他 location：不发送任何事件通知
  const otherCtx = fakeCtx({ locationDirectory: "/tmp/other" });
  const otherStore = fakeStore([
    { ...ruleWithLocation, events: ["settled", "failed", "interrupted", "permission-waiting"] },
  ]);
  const otherStateApi = fakeStateApi();
  const otherWatch = createWatchManager(otherCtx, { store: otherStore, stateApi: otherStateApi });
  await otherWatch.handleSettledCheck(otherCtx, "ses_target", otherStateApi);
  assert.equal(otherStateApi.calls.settledChecks.length, 0);
  await otherWatch.handleSessionEvent(
    otherCtx,
    { type: "session.execution.failed", data: { sessionID: "ses_target" } },
    otherStateApi,
  );
  await otherWatch.handleSessionEvent(
    otherCtx,
    { type: "session.execution.interrupted", data: { sessionID: "ses_target" } },
    otherStateApi,
  );
  await otherWatch.handleSessionEvent(
    otherCtx,
    { type: "permission.asked", data: { sessionID: "ses_target", id: "p2", action: "bash" } },
    otherStateApi,
  );
  assert.equal(otherCtx.calls.length, 0);
  otherWatch.dispose();

  // 旧规则缺 supervisor_directory：兼容仍发送
  const legacyCtx = fakeCtx({ locationDirectory: "/tmp/other" });
  const legacyWatch = createWatchManager(legacyCtx, { store: fakeStore([RULE_SETTLED]), stateApi: fakeStateApi() });
  const legacyState = fakeStateApi();
  await legacyWatch.handleSettledCheck(legacyCtx, "ses_target", legacyState);
  assert.equal(legacyCtx.calls.length, 1);
  legacyWatch.dispose();
});

test("syncTimers 只为属于当前 location 且 interval_minutes>0 的规则建 timer", async () => {
  const ctx = fakeCtx({ locationDirectory: "/tmp/demo" });
  const stateApi = fakeStateApi();

  // 其他 location 的周期规则不建 timer
  const otherOnly = fakeStore([
    { ...RULE_SETTLED, supervisor_directory: "/tmp/other", interval_minutes: 5 },
  ]);
  const w1 = createWatchManager(ctx, { store: otherOnly, stateApi });
  w1.syncTimers(ctx);
  assert.equal(w1._getTimerCount(), 0);
  w1.dispose();

  // 混合：本 location 与旧规则建 timer，其他 location 不建
  const mixed = fakeStore([
    { ...RULE_SETTLED, supervisor_directory: "/tmp/other", interval_minutes: 5 },
    { ...RULE_SETTLED, target_session_id: "ses_same", supervisor_directory: "/tmp/demo", interval_minutes: 5 },
    { ...RULE_SETTLED, target_session_id: "ses_legacy", interval_minutes: 5 },
  ]);
  const w2 = createWatchManager(ctx, { store: mixed, stateApi });
  w2.syncTimers(ctx);
  assert.equal(w2._getTimerCount(), 2);
  w2.dispose();
  assert.equal(w2._getTimerCount(), 0);
});

test("syncTimers 只为 interval_minutes>0 的规则建 timer，默认无 timer", async () => {
  const ctx = fakeCtx();
  const stateApi = fakeStateApi();
  const emptyStore = fakeStore([]);
  const w0 = createWatchManager(ctx, { store: emptyStore, stateApi });
  w0.syncTimers(ctx);
  assert.equal(w0._getTimerCount(), 0);
  w0.dispose();

  const store = fakeStore([
    { ...RULE_SETTLED, interval_minutes: null },
    { ...RULE_SETTLED, target_session_id: "ses_periodic", events: [], interval_minutes: 5 },
  ]);
  const watch = createWatchManager(ctx, { store, stateApi });
  watch.syncTimers(ctx);
  assert.equal(watch._getTimerCount(), 1);
  watch.dispose();
  assert.equal(watch._getTimerCount(), 0);
});

test("周期反馈按间隔向 supervisor 发送 synthetic 消息", async () => {
  const ctx = fakeCtx();
  const store = fakeStore([
    {
      supervisor_session_id: "ses_sup",
      target_session_id: "ses_target",
      events: [],
      interval_minutes: 0.001, // 约 60ms，便于测试
    },
  ]);
  const stateApi = fakeStateApi();
  const watch = createWatchManager(ctx, { store, stateApi });
  watch.syncTimers(ctx);

  const deadline = Date.now() + 2000;
  while (ctx.calls.length === 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  watch.dispose();

  assert.ok(ctx.calls.length >= 1, "应至少触发一次周期反馈");
  const call = ctx.calls[0];
  assert.equal(call.sessionID, "ses_sup");
  assert.ok(call.text.startsWith("[opencode-simple-supervisor periodic check]\n"));
  assert.ok(call.text.includes("目标会话 (ses_target)"));
  assert.equal(call.metadata.kind, "watch-periodic");
  assert.equal(call.metadata.targetSessionID, "ses_target");
  assert.ok(stateApi.calls.statusDetails.length >= 1);
});
