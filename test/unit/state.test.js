import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeDerivedState,
  createStateTracker,
  isTimeBusy,
  ensureSupervisorTitle,
  SUPERVISOR_TITLE_SUFFIX,
  getProjectNameFromDirectory,
  resolveSupervisorProjectName,
  buildSupervisorSessionTitle,
  describeProject,
} from "../../src/state.js";

function createFakeCtx({
  sessions = {},
  children = {},
  contexts = {},
  contextError = null,
  getError = null,
  listResult = null,
  updateError = null,
} = {}) {
  const sessionMap = new Map(Object.entries(sessions));
  const calls = { get: [], list: [], context: [], update: [] };
  return {
    calls,
    sessionMap,
    location: { directory: "/tmp/demo" },
    session: {
      async get({ sessionID }) {
        calls.get.push(sessionID);
        if (getError) throw getError;
        const info = sessionMap.get(sessionID);
        if (!info) throw new Error(`session not found: ${sessionID}`);
        return info;
      },
      async list(input = {}) {
        calls.list.push(input);
        if (input.parentID === undefined && listResult) return listResult;
        const ids = children[input.parentID] || [];
        return { data: ids.map((id) => sessionMap.get(id)).filter(Boolean) };
      },
      async context({ sessionID }) {
        calls.context.push(sessionID);
        if (contextError) throw contextError;
        return contexts[sessionID] || [];
      },
      async update(input) {
        calls.update.push(input);
        if (updateError) throw updateError;
        const info = sessionMap.get(input.sessionID);
        if (info && input.title !== undefined) info.title = input.title;
        return undefined;
      },
    },
  };
}

function baseParent(extra = {}) {
  return {
    id: "ses_parent",
    title: "父会话",
    agent: "orchestrator",
    model: { providerID: "p", id: "m" },
    location: { directory: "/tmp/demo" },
    time: { created: 1700000000000, updated: 1700000005000 },
    outcome: "succeeded",
    ...extra,
  };
}

const ASSISTANT_TEXT = [
  { type: "user", text: "做任务" },
  { type: "assistant", content: [{ type: "text", text: "任务已完成，结果如下。" }] },
  { type: "idle", outcome: "succeeded" },
];

test("computeDerivedState 状态优先级", () => {
  assert.equal(computeDerivedState({}).state, "unknown");
  assert.equal(computeDerivedState({ info: {} }).state, "idle");
  assert.equal(computeDerivedState({ permissionWaiting: true, running: true, outcome: "failed" }).state, "permission-waiting");
  assert.equal(computeDerivedState({ running: true, outcome: "failed" }).state, "running");
  assert.equal(
    computeDerivedState({ info: { time: { busy: 1700000000123 } } }).state,
    "running",
  );
  assert.equal(computeDerivedState({ outcome: "failed" }).state, "failed");
  assert.equal(computeDerivedState({ outcome: "interrupted" }).state, "interrupted");
  assert.equal(computeDerivedState({ outcome: "succeeded" }).state, "idle");
  assert.equal(computeDerivedState({ info: { outcome: "failed" } }).state, "failed");
});

test("isTimeBusy：busy 是最近开始忙时间戳，需与 idle 比较", () => {
  assert.equal(isTimeBusy({ busy: 100 }), true);
  assert.equal(isTimeBusy({ busy: 100, idle: 200 }), false);
  assert.equal(isTimeBusy({ busy: 300, idle: 200 }), true);
  assert.equal(isTimeBusy({ busy: 200, idle: 200 }), false);
  assert.equal(isTimeBusy({ busy: 100, idle: 0 }), true);
  assert.equal(isTimeBusy({ busy: 100, idle: null }), true);
  assert.equal(isTimeBusy({ busy: 100, idle: "" }), true);
  assert.equal(isTimeBusy({ busy: false, idle: 0 }), false);
  assert.equal(isTimeBusy({ idle: 200 }), false);
  assert.equal(isTimeBusy({}), false);
  assert.equal(isTimeBusy(null), false);
  // 字符串/对象时间戳尽量转数字比较
  assert.equal(isTimeBusy({ busy: "300", idle: "200" }), true);
  assert.equal(isTimeBusy({ busy: "100", idle: "200" }), false);
  assert.equal(isTimeBusy({ busy: new Date(300), idle: new Date(200) }), true);
  // 无法转数字时保守视为 busy
  assert.equal(isTimeBusy({ busy: "not-a-number" }), true);
  assert.equal(isTimeBusy({ busy: 100, idle: "not-a-number" }), true);
});

test("computeDerivedState 对 busy<idle 的已完成会话不视为 running", () => {
  assert.equal(
    computeDerivedState({ info: { time: { busy: 100, idle: 200 }, outcome: "succeeded" } }).state,
    "idle",
  );
  assert.equal(computeDerivedState({ info: { time: { busy: 300, idle: 200 } } }).state, "running");
  assert.equal(computeDerivedState({ info: { time: { busy: 100, idle: 0 } } }).state, "running");
});

test("isSettled：已完成会话 time.busy < time.idle 时不被误判为 running", async () => {
  // 真实实测形状：完成后 busy 保留且小于 idle
  const doneTime = {
    created: 1798474489203,
    updated: 1798474497130,
    busy: 1798474495553,
    idle: 1798474497133,
  };
  const childDone = {
    id: "ses_child_done",
    parentID: "ses_done",
    title: "已完成子会话",
    agent: "oracle",
    location: { directory: "/tmp/demo" },
    time: { created: 1798474489204, updated: 1798474490000, busy: 1798474489500, idle: 1798474489999 },
  };
  const ctx = createFakeCtx({
    sessions: { ses_done: baseParent({ id: "ses_done", time: doneTime }), ses_child_done: childDone },
    children: { ses_done: ["ses_child_done"] },
    contexts: { ses_done: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent({ id: "ses_done", time: doneTime }));

  assert.deepEqual(state.deriveState("ses_done"), { state: "idle", outcome: "succeeded" });
  assert.equal(await state.isSettled("ses_done"), true);

  const details = await state.getStatusDetails("ses_done", {
    includeDescendants: true,
    includeOutput: false,
  });
  assert.equal(details.state, "idle");
  assert.equal(details.settled, true);
  assert.equal(details.busy, false);
  assert.equal(details.descendants[0].running, false);
  assert.equal(details.activeDescendants.length, 0);
});

test("事件流驱动状态：created/started/permission/succeeded/failed/interrupted", async () => {
  const ctx = createFakeCtx({ sessions: { ses_parent: baseParent() }, contexts: { ses_parent: ASSISTANT_TEXT } });
  const state = createStateTracker(ctx);

  await state.handleEvent({
    type: "session.created",
    created: 1700000000000,
    data: { sessionID: "ses_parent", title: "父会话", agent: "orchestrator", location: { directory: "/tmp/demo" } },
  });
  assert.equal(state.peekSession("ses_parent").title, "父会话");
  assert.equal(state.deriveState("ses_parent").state, "idle");

  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_parent" } });
  assert.equal(state.deriveState("ses_parent").state, "running");
  assert.equal(await state.isSettled("ses_parent"), false);

  await state.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_parent", id: "perm_1", action: "bash" },
  });
  assert.equal(state.deriveState("ses_parent").state, "permission-waiting");
  assert.equal(state.hasPendingPermissions("ses_parent"), true);

  await state.handleEvent({ type: "permission.replied", data: { sessionID: "ses_parent", id: "perm_1" } });
  assert.equal(state.hasPendingPermissions("ses_parent"), false);
  assert.equal(state.deriveState("ses_parent").state, "running");

  await state.handleEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_parent" } });
  assert.deepEqual(state.deriveState("ses_parent"), { state: "idle", outcome: "succeeded" });
  assert.equal(await state.isSettled("ses_parent"), true);

  await state.handleEvent({ type: "session.execution.failed", data: { sessionID: "ses_parent" } });
  assert.deepEqual(state.deriveState("ses_parent"), { state: "failed", outcome: "failed" });
  assert.equal(await state.isSettled("ses_parent"), false);

  await state.handleEvent({ type: "session.execution.interrupted", data: { sessionID: "ses_parent" } });
  assert.deepEqual(state.deriveState("ses_parent"), { state: "interrupted", outcome: "interrupted" });
  assert.equal(await state.isSettled("ses_parent"), false);
});

test("未知事件与缺失字段不会崩溃", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  await state.handleEvent(null);
  await state.handleEvent({});
  await state.handleEvent({ type: "something.unknown", data: null });
  await state.handleEvent({ type: "session.execution.started" });
  await state.handleEvent({ type: "permission.asked", data: {} });
  await state.handleEvent({ type: "experimental.job.updated", data: { weird: true } });
  await state.handleEvent({ type: "session.shell.started", data: {} });
  assert.ok(true);
});

test("isSettled：需要 outcome=succeeded 且存在 assistant 文本输出", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: {
      ses_parent: ASSISTANT_TEXT,
      ses_no_text: [{ type: "assistant", content: [{ type: "reasoning", text: "只有思考" }] }],
    },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());
  assert.equal(await state.isSettled("ses_parent"), true);

  // 没有 assistant 文本
  ctx.sessionMap.set("ses_no_text", { ...baseParent({ id: "ses_no_text" }) });
  state.cacheSession({ ...baseParent({ id: "ses_no_text" }) });
  const r = await state.isSettledDetailed("ses_no_text");
  assert.equal(r.settled, false);
  assert.ok(r.reason.includes("assistant"));
});

test("isSettled：outcome 非 succeeded、time.busy、权限等待都会阻止", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent({ outcome: "failed" }) },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent({ outcome: "failed" }));
  assert.equal(await state.isSettled("ses_parent"), false);

  ctx.sessionMap.set("ses_busy", baseParent({ id: "ses_busy", time: { created: 1, updated: 2, busy: 3 } }));
  state.cacheSession(baseParent({ id: "ses_busy", time: { created: 1, updated: 2, busy: 3 } }));
  assert.equal(await state.isSettled("ses_busy"), false);

  ctx.sessionMap.set("ses_parent", baseParent());
  state.cacheSession(baseParent());
  await state.handleEvent({ type: "permission.asked", data: { sessionID: "ses_parent", id: "perm_x" } });
  assert.equal(await state.isSettled("ses_parent"), false);
  await state.handleEvent({ type: "permission.replied", data: { sessionID: "ses_parent", id: "perm_x" } });
  assert.equal(await state.isSettled("ses_parent"), true);
});

test("isSettled：活跃后代（列表查询或事件缓存）会阻止，后代结束后恢复", async () => {
  const ctx = createFakeCtx({
    sessions: {
      ses_parent: baseParent(),
      ses_child: {
        id: "ses_child",
        parentID: "ses_parent",
        title: "子会话",
        agent: "oracle",
        location: { directory: "/tmp/demo" },
        time: { created: 1, updated: 2 },
      },
    },
    children: { ses_parent: ["ses_child"] },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());
  assert.equal(await state.isSettled("ses_parent"), true);

  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_child" } });
  const blocked = await state.isSettledDetailed("ses_parent");
  assert.equal(blocked.settled, false);
  assert.ok(blocked.reason.includes("ses_child"), blocked.reason);

  await state.handleEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_child" } });
  assert.equal(await state.isSettled("ses_parent"), true);

  // 后代等待权限也会阻止
  await state.handleEvent({ type: "permission.asked", data: { sessionID: "ses_child", id: "perm_child" } });
  assert.equal(await state.isSettled("ses_parent"), false);
  await state.handleEvent({ type: "permission.replied", data: { sessionID: "ses_child", id: "perm_child" } });
  assert.equal(await state.isSettled("ses_parent"), true);
});

test("isSettled：事件缓存中的子会话（列表未返回）也会被检查", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());
  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_cached_child", parentID: "ses_parent", title: "缓存子会话" },
  });
  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_cached_child" } });
  const r = await state.isSettledDetailed("ses_parent");
  assert.equal(r.settled, false);
  assert.ok(r.reason.includes("ses_cached_child"));
});

test("isSettled：运行中的后台 job 会阻止，结束后恢复", async () => {
  const ctx = createFakeCtx({
    sessions: {
      ses_parent: baseParent(),
      ses_child: {
        id: "ses_child",
        parentID: "ses_parent",
        location: { directory: "/tmp/demo" },
        time: { created: 1, updated: 2 },
      },
    },
    children: { ses_parent: ["ses_child"] },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());

  await state.handleEvent({
    type: "experimental.job.updated",
    data: { info: { id: "job_1", sessionID: "ses_child", status: "running", kind: "shell" } },
  });
  assert.equal(await state.isSettled("ses_parent"), false);

  await state.handleEvent({
    type: "experimental.job.updated",
    data: { info: { id: "job_1", sessionID: "ses_child", status: "completed", kind: "shell" } },
  });
  assert.equal(await state.isSettled("ses_parent"), true);
});

test("isSettled：shell 事件与上下文中的运行中 shell 会阻止", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());

  await state.handleEvent({
    type: "session.shell.started",
    data: { sessionID: "ses_parent", shell: { id: "sh_1", command: "npm test" } },
  });
  assert.equal(await state.isSettled("ses_parent"), false);

  await state.handleEvent({
    type: "session.shell.ended",
    data: { sessionID: "ses_parent", shell: { id: "sh_1" } },
  });
  assert.equal(await state.isSettled("ses_parent"), true);

  // 上下文里仍有 running shell 消息
  ctx.sessionMap.set("ses_parent", baseParent());
  const ctx2Messages = [
    ...ASSISTANT_TEXT,
    { type: "shell", command: "sleep 100", status: "running" },
  ];
  const ctx2 = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ctx2Messages },
  });
  const state2 = createStateTracker(ctx2);
  state2.cacheSession(baseParent());
  const r = await state2.isSettledDetailed("ses_parent");
  assert.equal(r.settled, false);
  assert.ok(r.reason.includes("shell"));
});

test("isSettled：上下文读取失败时记录日志并按其他条件判断", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contextError: new Error("context unavailable"),
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());
  const originalError = console.error;
  const calls = [];
  console.error = (...args) => calls.push(args);
  try {
    const check = await state.isSettledDetailed("ses_parent");
    assert.equal(check.settled, true);
  } finally {
    console.error = originalError;
  }
  assert.ok(calls.some((args) => String(args.join(" ")).includes("context unavailable")));
});

test("session.renamed / session.deleted 更新与清理缓存", async () => {
  const ctx = createFakeCtx({ sessions: {} });
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_1", parentID: "ses_root", title: "旧标题" },
  });
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_1", title: "新标题" },
  });
  assert.equal(state.peekSession("ses_1").title, "新标题");
  assert.equal(state.peekSession("ses_1").parentID, "ses_root");

  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_1" } });
  await state.handleEvent({ type: "session.deleted", data: { sessionID: "ses_1" } });
  assert.equal(state.peekSession("ses_1"), null);
  assert.equal(state.getInternals().running.has("ses_1"), false);
  assert.equal(state.getInternals().children.get("ses_root")?.has("ses_1") ?? false, false);
});

test("已删除的旧事件（session.updated/session.status/旧 shell 别名）不再改变状态", async () => {
  const ctx = createFakeCtx({ sessions: { ses_x: baseParent({ id: "ses_x" }) } });
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_x", title: "原缓存标题", agent: "orchestrator" },
  });
  // session.updated 不再处理
  await state.handleEvent({
    type: "session.updated",
    data: { sessionID: "ses_x", title: "新标题", agent: "supervisor" },
  });
  assert.equal(state.peekSession("ses_x").title, "原缓存标题");
  assert.equal(state.isSupervisorSession("ses_x"), false);
  // session.status 不再处理（不会设置 running 或 outcome）
  await state.handleEvent({
    type: "session.status",
    data: { sessionID: "ses_x", status: "running", outcome: "failed" },
  });
  assert.equal(state.deriveState("ses_x").state, "idle");
  assert.equal(state.getInternals().running.has("ses_x"), false);
  // 旧 shell 别名不再处理
  await state.handleEvent({
    type: "shell.started",
    data: { sessionID: "ses_x", shell: { id: "sh_old" } },
  });
  assert.equal(state.getInternals().shells.size, 0);
  await state.handleEvent({
    type: "shell.created",
    data: { sessionID: "ses_x", shell: { id: "sh_old2" } },
  });
  assert.equal(state.getInternals().shells.size, 0);
});

test("getStatusDetails 返回状态、settled、后代与输出摘要，并尊重 include_output", async () => {
  const ctx = createFakeCtx({
    sessions: {
      ses_parent: baseParent(),
      ses_child: {
        id: "ses_child",
        parentID: "ses_parent",
        title: "子会话",
        agent: "oracle",
        location: { directory: "/tmp/demo" },
        time: { created: 1, updated: 2 },
      },
    },
    children: { ses_parent: ["ses_child"] },
    contexts: {
      ses_parent: [
        ...ASSISTANT_TEXT,
        { type: "assistant", content: [{ type: "text", text: "完整最终输出".repeat(100) }] },
      ],
    },
  });
  const state = createStateTracker(ctx);
  const details = await state.getStatusDetails("ses_parent", {
    includeDescendants: true,
    includeOutput: true,
  });
  assert.equal(details.sessionID, "ses_parent");
  assert.equal(details.state, "idle");
  assert.equal(details.outcome, "succeeded");
  assert.equal(details.settled, true);
  assert.equal(details.descendantCount, 1);
  assert.equal(details.descendants.length, 1);
  assert.equal(details.descendants[0].id, "ses_child");
  assert.equal(details.activeDescendants.length, 0);
  assert.ok(details.lastOutput.preview.includes("完整最终输出"));
  assert.equal(details.lastOutput.truncated, true);

  const noOutput = await state.getStatusDetails("ses_parent", {
    includeDescendants: false,
    includeOutput: false,
  });
  assert.equal(noOutput.lastOutput, null);
  assert.equal(noOutput.lastOutputOmitted, true);
  assert.equal(noOutput.descendants, undefined);

  // 存活子会话计入活跃后代
  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_child" } });
  const details2 = await state.getStatusDetails("ses_parent", { includeDescendants: true, includeOutput: false });
  assert.equal(details2.activeDescendants.length, 1);
  assert.equal(details2.activeDescendants[0].id, "ses_child");
  assert.equal(details2.settled, false);
});

test("getStatusDetails 对不存在的会话抛错", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  await assert.rejects(() => state.getStatusDetails("ses_missing"), /会话不存在或无法读取/);
});

test("permission.replied 只带权限 id 时也能清理权限并让 watch 得到 sessionID", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  const seen = [];
  state.setWatchManager({
    async handleSessionEvent(_ctx, ev) {
      seen.push({ type: ev.type, sessionID: ev.data?.sessionID });
    },
    async handleSettledCheck() {},
  });
  await state.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_parent", id: "perm_9", action: "bash" },
  });
  assert.equal(state.hasPendingPermissions("ses_parent"), true);
  await state.handleEvent({ type: "permission.replied", data: { id: "perm_9", reply: "once" } });
  assert.equal(state.hasPendingPermissions("ses_parent"), false);
  const repliedEvent = seen.find((e) => e.type === "permission.replied");
  assert.equal(repliedEvent.sessionID, "ses_parent");
});

test("getProjectNameFromDirectory：提取目录名（支持 / 与 \\，忽略末尾斜杠）", () => {
  assert.equal(getProjectNameFromDirectory("/a/b/项目"), "项目");
  assert.equal(getProjectNameFromDirectory("/a/b/项目/"), "项目");
  assert.equal(getProjectNameFromDirectory("C:\\work\\proj\\"), "proj");
  assert.equal(getProjectNameFromDirectory("C:/work/proj"), "proj");
  assert.equal(getProjectNameFromDirectory("/home/me/archives/bilibili鱼灾屏蔽"), "bilibili鱼灾屏蔽");
  assert.equal(getProjectNameFromDirectory("/"), "");
  assert.equal(getProjectNameFromDirectory("///"), "");
  assert.equal(getProjectNameFromDirectory(""), "");
  assert.equal(getProjectNameFromDirectory("   "), "");
  assert.equal(getProjectNameFromDirectory(null), "");
  assert.equal(getProjectNameFromDirectory(undefined), "");
  assert.equal(getProjectNameFromDirectory("C:\\"), "");
  assert.equal(getProjectNameFromDirectory("C:/"), "");
});

test("resolveSupervisorProjectName：info.location > ctx.location.project > ctx.location > 空", () => {
  const ctx = {
    location: {
      directory: "/ctx/projCtx",
      project: { id: "p1", directory: "/project/projProject" },
    },
  };
  assert.equal(
    resolveSupervisorProjectName(ctx, { location: { directory: "/sess/projSess" }, directory: "/direct" }),
    "projSess",
  );
  // 测试对象支持顶层 directory
  assert.equal(resolveSupervisorProjectName(ctx, { directory: "/direct/projDirect" }), "projDirect");
  // 无会话 location -> ctx.location.project.directory
  assert.equal(resolveSupervisorProjectName(ctx, {}), "projProject");
  assert.equal(resolveSupervisorProjectName(ctx, { location: {} }), "projProject");
  // 无 project.directory -> ctx.location.directory
  assert.equal(
    resolveSupervisorProjectName({ location: { directory: "/ctx/projCtx" } }, {}),
    "projCtx",
  );
  assert.equal(resolveSupervisorProjectName({ location: {} }, {}), "");
  assert.equal(resolveSupervisorProjectName({}, null), "");
  assert.equal(resolveSupervisorProjectName(null, null), "");
});

test("buildSupervisorSessionTitle：<项目名> supervisor 或无项目名回退 supervisor", () => {
  assert.equal(SUPERVISOR_TITLE_SUFFIX, "supervisor");
  const ctx = { location: { directory: "/home/me/archives/bilibili鱼灾屏蔽" } };
  assert.equal(
    buildSupervisorSessionTitle(ctx, null),
    "bilibili鱼灾屏蔽 supervisor",
  );
  assert.equal(
    buildSupervisorSessionTitle(ctx, { location: { directory: "/a/b/Agent" } }),
    "Agent supervisor",
  );
  assert.equal(
    buildSupervisorSessionTitle(ctx, { location: { directory: "C:\\work\\proj\\" } }),
    "proj supervisor",
  );
  assert.equal(buildSupervisorSessionTitle({}, null), "supervisor");
  assert.equal(buildSupervisorSessionTitle(null, { location: { directory: "/" } }), "supervisor");
  assert.equal(
    buildSupervisorSessionTitle({ location: { directory: "/" } }, {}),
    "supervisor",
  );
});

test("ensureSupervisorTitle 基础行为与并发去重", async () => {
  const ctx = createFakeCtx(); // ctx.location.directory = "/tmp/demo"

  // 非 supervisor 会话不处理
  const nonSup = { id: "ses_non_sup", agent: "orchestrator", title: "普通" };
  assert.equal(await ensureSupervisorTitle(ctx, nonSup), false);
  assert.equal(ctx.calls.update.length, 0);

  // 标题已是目标值（按 ctx 回退为 demo supervisor）时不重复 update
  const already = { id: "ses_sup_done", agent: "supervisor", title: "demo supervisor" };
  assert.equal(await ensureSupervisorTitle(ctx, already), false);
  assert.equal(ctx.calls.update.length, 0);

  // 其他标题 -> 按项目名固定为 "<项目名> supervisor"（无 info.location 时回退 ctx.location）
  const info = { id: "ses_sup_fix", agent: "supervisor", title: "模型起的名字" };
  assert.equal(await ensureSupervisorTitle(ctx, info), true);
  assert.deepEqual(ctx.calls.update[0], { sessionID: "ses_sup_fix", title: "demo supervisor" });
  assert.equal(info.title, "demo supervisor");

  // 不同项目 location 生成不同标题
  const infoA = {
    id: "ses_sup_a",
    agent: "supervisor",
    title: "auto",
    location: { directory: "/work/projA" },
  };
  assert.equal(await ensureSupervisorTitle(ctx, infoA), true);
  assert.equal(ctx.calls.update.at(-1).title, "projA supervisor");
  const infoB = {
    id: "ses_sup_b",
    agent: "supervisor",
    title: "auto",
    location: { directory: "/work/projB/" },
  };
  assert.equal(await ensureSupervisorTitle(ctx, infoB), true);
  assert.equal(ctx.calls.update.at(-1).title, "projB supervisor");

  // 已是目标标题（含项目名）不重复 update
  const updatesBefore = ctx.calls.update.length;
  assert.equal(
    await ensureSupervisorTitle(ctx, { id: "ses_sup_b", agent: "supervisor", title: "projB supervisor", location: { directory: "/work/projB" } }),
    false,
  );
  assert.equal(ctx.calls.update.length, updatesBefore);

  // options.title 显式覆盖
  const explicit = { id: "ses_sup_explicit", agent: "supervisor", title: "old" };
  assert.equal(await ensureSupervisorTitle(ctx, explicit, { title: "custom title" }), true);
  assert.equal(ctx.calls.update.at(-1).title, "custom title");
  assert.equal(explicit.title, "custom title");

  // 字符串 ID 形式需要显式告知 agent；无 location 时回退 ctx.location
  assert.equal(
    await ensureSupervisorTitle(ctx, "ses_sup_str", { agent: "orchestrator" }),
    false,
  );
  assert.equal(
    await ensureSupervisorTitle(ctx, "ses_sup_str", { agent: "supervisor" }),
    true,
  );
  assert.equal(ctx.calls.update.at(-1).sessionID, "ses_sup_str");
  assert.equal(ctx.calls.update.at(-1).title, "demo supervisor");

  // 没有项目名（ctx 无 location）时回退为 supervisor
  const bareCtx = { session: { async update() {} } };
  const bareInfo = { id: "ses_sup_bare", agent: "supervisor", title: "auto" };
  assert.equal(await ensureSupervisorTitle(bareCtx, bareInfo), true);
  assert.equal(bareInfo.title, "supervisor");

  // 并发调用只发起一次 update（in-flight Set）
  let updateCount = 0;
  const slowCtx = {
    location: { directory: "/tmp/demo" },
    session: {
      async update(input) {
        updateCount += 1;
        await new Promise((r) => setTimeout(r, 10));
        assert.equal(input.title, "demo supervisor");
        return undefined;
      },
    },
  };
  const concurrentInfo = { id: "ses_sup_concurrent", agent: "supervisor", title: "auto" };
  const results = await Promise.all([
    ensureSupervisorTitle(slowCtx, concurrentInfo),
    ensureSupervisorTitle(slowCtx, { ...concurrentInfo }),
    ensureSupervisorTitle(slowCtx, { ...concurrentInfo }),
  ]);
  assert.equal(updateCount, 1);
  assert.equal(results.filter(Boolean).length, 1);

  // update 失败：记录错误并返回 false，不抛出
  const failInfo = { id: "ses_sup_fail", agent: "supervisor", title: "auto" };
  const failCtx = {
    session: {
      async update() {
        throw new Error("update boom");
      },
    },
  };
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  let fixed;
  try {
    fixed = await ensureSupervisorTitle(failCtx, failInfo);
  } finally {
    console.error = originalError;
  }
  assert.equal(fixed, false);
  assert.equal(failInfo.title, "auto");
  assert.ok(errors.some((args) => String(args.join(" ")).includes("update boom")));
});

test("session.created / session.renamed 按项目名固定 supervisor 会话标题", async () => {
  const ctx = createFakeCtx({
    sessions: {
      ses_sup_1: { id: "ses_sup_1", agent: "supervisor", title: "自动标题" },
      ses_sup_2: { id: "ses_sup_2", agent: "supervisor", title: "新名字" },
    },
  });
  const state = createStateTracker(ctx);

  // session.created：无 location -> 回退 ctx.location.directory -> demo supervisor
  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_sup_1", agent: "supervisor", title: "自动标题" },
  });
  assert.equal(state.isSupervisorSession("ses_sup_1"), true);
  assert.deepEqual(ctx.calls.update, [{ sessionID: "ses_sup_1", title: "demo supervisor" }]);
  assert.equal(state.peekSession("ses_sup_1").title, "demo supervisor");

  // session.created：带各自 location -> 按会话项目名命名
  await state.handleEvent({
    type: "session.created",
    data: {
      sessionID: "ses_sup_2",
      agent: "supervisor",
      title: "新名字",
      location: { directory: "/home/me/archives/bilibili鱼灾屏蔽" },
    },
  });
  assert.equal(state.getSupervisorIds().has("ses_sup_2"), true);
  assert.equal(ctx.calls.update.at(-1).sessionID, "ses_sup_2");
  assert.equal(ctx.calls.update.at(-1).title, "bilibili鱼灾屏蔽 supervisor");

  // session.created：ev.location 回退（data.location 缺失）
  await state.handleEvent({
    type: "session.created",
    created: 1700000000000,
    location: { directory: "/work/projFromEvent" },
    data: { sessionID: "ses_sup_3", agent: "supervisor", title: "自动" },
  });
  assert.equal(ctx.calls.update.at(-1).title, "projFromEvent supervisor");

  // session.renamed：自动起名覆盖 -> 重新固定为该项目名
  ctx.sessionMap.get("ses_sup_1").title = "模型又起名了";
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_sup_1", title: "模型又起名了" },
  });
  assert.equal(ctx.calls.update.at(-1).sessionID, "ses_sup_1");
  assert.equal(ctx.calls.update.at(-1).title, "demo supervisor");
  const updatesAfterFlat = ctx.calls.update.length;

  // session.renamed 已是目标标题 -> 不重复 update
  ctx.sessionMap.get("ses_sup_1").title = "demo supervisor";
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_sup_1", title: "demo supervisor" },
  });
  assert.equal(ctx.calls.update.length, updatesAfterFlat);

  // 已知 supervisor（location 来自缓存）改名 -> 重新按项目名固定
  ctx.sessionMap.get("ses_sup_2").title = "又变了";
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_sup_2", title: "又变了" },
  });
  assert.equal(ctx.calls.update.at(-1).sessionID, "ses_sup_2");
  assert.equal(ctx.calls.update.at(-1).title, "bilibili鱼灾屏蔽 supervisor");

  // 非 supervisor 会话改名不处理
  const before = ctx.calls.update.length;
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_other", title: "普通标题" },
  });
  assert.equal(ctx.calls.update.length, before);
});

test("execution.started / succeeded 会检查并恢复 supervisor 项目标题", async () => {
  const ctx = createFakeCtx({
    sessions: {
      ses_sup_1: {
        id: "ses_sup_1",
        agent: "supervisor",
        title: "projX supervisor",
        location: { directory: "/work/projX" },
      },
    },
  });
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "session.created",
    data: {
      sessionID: "ses_sup_1",
      agent: "supervisor",
      title: "projX supervisor",
      location: { directory: "/work/projX" },
    },
  });
  assert.equal(ctx.calls.update.length, 0);

  // 宿主自动起名覆盖了标题
  ctx.sessionMap.get("ses_sup_1").title = "被系统改名了";
  await state.handleEvent({
    type: "session.execution.started",
    data: { sessionID: "ses_sup_1" },
  });
  assert.equal(ctx.calls.update.length, 1);
  assert.deepEqual(ctx.calls.update[0], { sessionID: "ses_sup_1", title: "projX supervisor" });

  // 再次被覆盖（首条消息后自动起名），在 succeeded 时再次修复
  ctx.sessionMap.get("ses_sup_1").title = "又一次覆盖";
  await state.handleEvent({
    type: "session.execution.succeeded",
    data: { sessionID: "ses_sup_1" },
  });
  assert.equal(ctx.calls.update.length, 2);
  assert.equal(ctx.calls.update[1].title, "projX supervisor");
  assert.equal(ctx.sessionMap.get("ses_sup_1").title, "projX supervisor");
});

test("scanSupervisorSessions 按各自项目名固定列表中的 supervisor 标题", async () => {
  const listResult = {
    data: [
      { id: "ses_sup_a", agent: "supervisor", title: "自动A", location: { directory: "/work/projA" } },
      {
        id: "ses_sup_b",
        agent: "supervisor",
        title: "projB supervisor",
        location: { directory: "/work/projB" },
      },
      { id: "ses_sup_c", agent: "supervisor", title: "自动C" }, // 无 location -> ctx 回退 "demo supervisor"
      { id: "ses_work", agent: "orchestrator", title: "工作会话" },
    ],
  };
  const ctx = createFakeCtx({ listResult });
  const state = createStateTracker(ctx);
  const fixed = await state.scanSupervisorSessions();
  assert.equal(fixed, 2);
  assert.deepEqual(ctx.calls.update, [
    { sessionID: "ses_sup_a", title: "projA supervisor" },
    { sessionID: "ses_sup_c", title: "demo supervisor" },
  ]);
  assert.equal(state.isSupervisorSession("ses_sup_a"), true);
  assert.equal(state.isSupervisorSession("ses_sup_b"), true);
  assert.equal(state.isSupervisorSession("ses_sup_c"), true);
  assert.equal(state.isSupervisorSession("ses_work"), false);
  assert.equal(state.peekSession("ses_sup_a").title, "projA supervisor");
  assert.equal(state.peekSession("ses_sup_b").title, "projB supervisor");
  assert.equal(state.peekSession("ses_sup_c").title, "demo supervisor");
  assert.ok(ctx.calls.list.some((input) => input.limit === 100));

  // 扫描异常不抛出
  const badCtx = {
    session: {
      async list() {
        throw new Error("list boom");
      },
    },
  };
  const badState = createStateTracker(badCtx);
  const originalError = console.error;
  console.error = () => {};
  let badFixed;
  try {
    badFixed = await badState.scanSupervisorSessions();
  } finally {
    console.error = originalError;
  }
  assert.equal(badFixed, 0);
});

test("watch manager 收到事件与 settled 触发调用", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());
  const seen = [];
  state.setWatchManager({
    async handleSessionEvent(_ctx, ev) {
      seen.push(`event:${ev.type}`);
    },
    async handleSettledCheck(_ctx, id) {
      seen.push(`settled:${id}`);
    },
  });

  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_parent" } });
  await state.handleEvent({ type: "session.execution.failed", data: { sessionID: "ses_parent" } });
  await state.handleEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_parent" } });
  assert.ok(seen.includes("event:session.execution.started"));
  assert.ok(seen.includes("event:session.execution.failed"));
  assert.ok(seen.includes("event:session.execution.succeeded"));
  assert.ok(seen.includes("settled:ses_parent"));
  // failed 不应触发 settled 检查
  assert.equal(seen.filter((s) => s === "settled:ses_parent").length, 1);
});

test("forgetSession / forgetSessions 清理运行态、权限、job/shell、缓存与父子引用", async () => {
  const ctx = createFakeCtx({
    sessions: {
      ses_parent: baseParent(),
      ses_child: { ...baseParent({ id: "ses_child" }), parentID: "ses_parent" },
    },
  });
  const state = createStateTracker(ctx);

  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_parent", title: "父", agent: "orchestrator" },
  });
  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_child", parentID: "ses_parent", title: "子", agent: "oracle" },
  });
  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_parent" } });
  await state.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_parent", id: "perm_1", action: "bash" },
  });
  await state.handleEvent({
    type: "experimental.job.updated",
    data: { info: { id: "job_1", sessionID: "ses_parent", status: "running", kind: "shell" } },
  });
  await state.handleEvent({
    type: "session.shell.started",
    data: { sessionID: "ses_parent", shell: { id: "sh_1" } },
  });
  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_sup", title: "demo supervisor", agent: "supervisor" },
  });
  let internals = state.getInternals();
  assert.equal(internals.running.has("ses_parent"), true);
  assert.equal(internals.pendingPermissions.size, 1);
  assert.equal(internals.jobs.size, 1);
  assert.equal(internals.shells.size, 1);
  assert.equal(internals.sessions.has("ses_child"), true);
  assert.equal(internals.supervisorIds.has("ses_sup"), true);

  state.forgetSessions(["ses_parent", "ses_child", "ses_sup"]);
  internals = state.getInternals();
  assert.equal(internals.running.size, 0);
  assert.equal(internals.pendingPermissions.size, 0);
  assert.equal(internals.outcomes.size, 0);
  assert.equal(internals.jobs.size, 0);
  assert.equal(internals.shells.size, 0);
  assert.equal(internals.sessions.size, 0);
  assert.equal(internals.children.size, 0);
  assert.equal(internals.supervisorIds.size, 0);
  assert.equal(state.hasPendingPermissions("ses_parent"), false);
  assert.equal(state.isSupervisorSession("ses_sup"), false);

  // forgetSession 单个也生效
  state.cacheSession(baseParent({ id: "ses_one" }));
  assert.ok(state.peekSession("ses_one"));
  state.forgetSession("ses_one");
  assert.equal(state.peekSession("ses_one"), null);
});

test("resolveDefaultModelForAgent：agent 默认优先，其次全局默认，容错缺失", async () => {
  const ctx = createFakeCtx();
  ctx.agent = {
    async list() {
      return {
        data: [
          { id: "orchestrator", name: "Orchestrator", model: { providerID: "p", id: "agent-m", variant: "high" } },
          { id: "other", name: "Other", model: null },
        ],
      };
    },
  };
  ctx.model = {
    async default() {
      return { data: { providerID: "g", id: "global-m" } };
    },
  };
  const state = createStateTracker(ctx);
  assert.deepEqual(await state.resolveDefaultModelForAgent("orchestrator", "/tmp/demo"), {
    model: { providerID: "p", id: "agent-m", variant: "high" },
    source: "agent_default",
  });
  assert.deepEqual(await state.resolveDefaultModelForAgent("other", "/tmp/demo"), {
    model: { providerID: "g", id: "global-m" },
    source: "global_default",
  });

  // agent.list / model.default 报错 -> 返回 null，不抛出
  const badCtx = createFakeCtx();
  badCtx.agent = {
    async list() {
      throw new Error("agent list failed");
    },
  };
  badCtx.model = {
    async default() {
      throw new Error("default failed");
    },
  };
  const badState = createStateTracker(badCtx);
  const originalError = console.error;
  console.error = () => {};
  let badResult;
  try {
    badResult = await badState.resolveDefaultModelForAgent("orchestrator", "/tmp/demo");
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(badResult, { model: null, source: null });
});

test("失败/中断原因：execution.failed、step.failed、interrupted 记录并在 status/details 返回", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());

  await state.handleEvent({
    type: "session.execution.failed",
    data: {
      sessionID: "ses_parent",
      error: { type: "APIError", message: "rate limited", status: 429 },
    },
  });
  assert.deepEqual(state.deriveState("ses_parent"), { state: "failed", outcome: "failed" });
  let details = await state.getStatusDetails("ses_parent", { includeOutput: false });
  assert.equal(details.failureReason, "APIError: rate limited (status=429)");
  assert.equal(details.outcome, "failed");
  const detailsTool = await state.getSessionDetails("ses_parent");
  assert.equal(detailsTool.failureReason, "APIError: rate limited (status=429)");

  // started 清除上一轮错误
  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_parent" } });
  assert.equal(state.getInternals().lastErrors.has("ses_parent"), false);
  details = await state.getStatusDetails("ses_parent", { includeOutput: false });
  assert.equal(details.failureReason, null);

  // step.failed 记录原因但不改变 outcome
  await state.handleEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_parent" } });
  await state.handleEvent({
    type: "session.step.failed",
    data: { sessionID: "ses_parent", assistantMessageID: "msg_1", error: { message: "tool crashed" } },
  });
  assert.deepEqual(state.deriveState("ses_parent"), { state: "idle", outcome: "succeeded" });
  details = await state.getStatusDetails("ses_parent", { includeOutput: false });
  assert.equal(details.failureReason, "tool crashed");

  // interrupted 记录原因
  await state.handleEvent({
    type: "session.execution.interrupted",
    data: { sessionID: "ses_parent", reason: "user aborted" },
  });
  details = await state.getStatusDetails("ses_parent", { includeOutput: false });
  assert.equal(details.outcome, "interrupted");
  assert.equal(details.interruptReason, "user aborted");
});

test("失败原因：消息中的 assistant error 在未收到事件 error 时作为兜底", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: {
      ses_parent: [
        { type: "user", text: "任务" },
        { type: "assistant", error: { type: "APIError", message: "overloaded", status: 529 } },
      ],
    },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());
  await state.handleEvent({
    type: "session.execution.failed",
    data: { sessionID: "ses_parent" },
  });
  const details = await state.getStatusDetails("ses_parent", { includeOutput: true });
  assert.equal(details.failureReason, "APIError: overloaded (status=529)");

  const full = await state.getSessionDetails("ses_parent");
  assert.equal(full.failureReason, "APIError: overloaded (status=529)");
});

test("inbox 事件阻止 settled；delivered/cancelled 后恢复，并统计 pendingInboxCount", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());

  await state.handleEvent({
    type: "session.inbox.enqueued",
    data: {
      sessionID: "ses_parent",
      inboxID: "ib_1",
      item: { delivery: "queue", kind: "user" },
    },
  });
  assert.equal(state.hasPendingInbox("ses_parent"), true);
  assert.equal(state.pendingInboxCount("ses_parent"), 1);
  let check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, false);
  assert.ok(check.reason.includes("inbox"), check.reason);

  // delivered 移除后恢复
  await state.handleEvent({
    type: "session.inbox.delivered",
    data: { sessionID: "ses_parent", inboxID: "ib_1" },
  });
  assert.equal(state.hasPendingInbox("ses_parent"), false);
  check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, true);

  // cancelled 也会移除
  await state.handleEvent({
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_parent", inboxID: "ib_2", item: {} },
  });
  await state.handleEvent({
    type: "session.inbox.cancelled",
    data: { sessionID: "ses_parent", inboxID: "ib_2" },
  });
  assert.equal(state.pendingInboxCount("ses_parent"), 0);

  // getStatusDetails 返回 pendingInboxCount
  await state.handleEvent({
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_parent", inboxID: "ib_3", item: {} },
  });
  const details = await state.getStatusDetails("ses_parent", { includeOutput: false });
  assert.equal(details.pendingInboxCount, 1);
});

test("session.synthetic 后等待新一轮执行（阻止 settled），execution.started/succeeded 后清除", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());
  await state.handleEvent({ type: "session.synthetic", data: { sessionID: "ses_parent", text: "x" } });
  assert.equal(state.getInternals().syntheticPending.has("ses_parent"), true);
  let check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, false);
  assert.ok(check.reason.includes("synthetic"), check.reason);

  await state.handleEvent({ type: "session.execution.started", data: { sessionID: "ses_parent" } });
  assert.equal(state.getInternals().syntheticPending.has("ses_parent"), false);
  await state.handleEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_parent" } });
  check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, true);

  // 再来一次 synthetic，succeeded 也会清除（兼容缺少 started 的情况）
  await state.handleEvent({ type: "session.synthetic", data: { sessionID: "ses_parent" } });
  assert.equal((await state.isSettledDetailed("ses_parent")).settled, false);
  await state.handleEvent({ type: "session.execution.succeeded", data: { sessionID: "ses_parent" } });
  assert.equal((await state.isSettledDetailed("ses_parent")).settled, true);
});

test("待回答表单阻止 settled；list 异常回退本地记录，回复后放行", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  let formList = [{ id: "form_1" }];
  let formError = null;
  ctx.session.form = {
    async list() {
      if (formError) throw formError;
      return { data: formList };
    },
  };
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());

  let check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, false);
  assert.ok(check.reason.includes("表单"), check.reason);

  formList = [];
  check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, true);

  // 数组直接返回
  formList = [{ id: "form_2", sessionID: "ses_parent", title: "表单2", fields: [] }];
  ctx.session.form.list = async () => {
    if (formError) throw formError;
    return formList;
  };
  check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, false);

  // list 异常：回退本地记录（form.created/list 已记录 form_2），仍阻止 settled
  formError = new Error("form unavailable");
  check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, false);
  assert.ok(check.reason.includes("表单"), check.reason);
  const details = await state.getStatusDetails("ses_parent", { includeOutput: false });
  assert.equal(details.pendingFormsCount, 1);
  assert.equal(details.pendingForms[0].id, "form_2");

  // 回复后清除并放行
  await state.handleEvent({
    type: "form.replied",
    data: { id: "form_2", sessionID: "ses_parent", answer: { ok: true } },
  });
  assert.equal(state.getPendingForms("ses_parent").length, 0);
  check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, true);
});

test("job 的 childSessionID 归属也会阻止 settled", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_parent: baseParent() },
    contexts: { ses_parent: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent());

  await state.handleEvent({
    type: "experimental.job.updated",
    data: {
      info: {
        id: "job_sub",
        sessionID: "ses_other",
        childSessionID: "ses_parent",
        status: "running",
        kind: "subagent",
      },
    },
  });
  const check = await state.isSettledDetailed("ses_parent");
  assert.equal(check.settled, false);
  assert.ok(check.reason.includes("job_sub"), check.reason);
  assert.equal(state.hasRunningJobFor("ses_parent"), true);
  const details = await state.getStatusDetails("ses_parent", { includeOutput: false });
  assert.equal(details.settled, false);

  await state.handleEvent({
    type: "experimental.job.updated",
    data: {
      info: {
        id: "job_sub",
        sessionID: "ses_other",
        childSessionID: "ses_parent",
        status: "completed",
        kind: "subagent",
      },
    },
  });
  assert.equal((await state.isSettledDetailed("ses_parent")).settled, true);
});

test("pendingPermissions 存完整记录；get/clear/refresh 与 replied 清理", async () => {
  const ctx = createFakeCtx();
  let listResult = { data: [] };
  let listError = null;
  const listCalls = [];
  ctx.permission = {
    async list(input) {
      listCalls.push(input);
      if (listError) throw listError;
      return listResult;
    },
  };
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "permission.asked",
    data: {
      sessionID: "ses_p",
      id: "req_1",
      action: "bash",
      resources: ["rm -rf /tmp/x"],
      save: ["bash"],
      metadata: { cwd: "/tmp" },
      source: { type: "tool", id: "t1", messageID: "m1" },
      message: "需要执行命令",
    },
  });
  const record = state.getPendingPermission("req_1");
  assert.ok(record);
  assert.equal(record.sessionID, "ses_p");
  assert.equal(record.action, "bash");
  assert.deepEqual(record.resources, ["rm -rf /tmp/x"]);
  assert.deepEqual(record.save, ["bash"]);
  assert.deepEqual(record.metadata, { cwd: "/tmp" });
  assert.deepEqual(record.source, { type: "tool", id: "t1", messageID: "m1" });
  assert.equal(record.message, "需要执行命令");
  assert.ok(typeof record.askedAt === "number");
  assert.equal(state.getPendingPermissions().length, 1);
  assert.equal(state.getPendingPermissions("ses_p").length, 1);
  assert.equal(state.getPendingPermissions("other").length, 0);

  // refresh：合并宿主列表（保留已有 richer 字段 + 补充新字段），移除已不在列表的记录
  listResult = {
    data: [{ id: "req_1", sessionID: "ses_p", action: "bash" }, { id: "req_2", sessionID: "ses_p", action: "edit", resources: ["a.txt"] }],
  };
  await state.refreshPendingPermissions("ses_p");
  assert.equal(listCalls[0].sessionID, "ses_p");
  const afterRefresh = state.getPendingPermission("req_1");
  assert.equal(afterRefresh.message, "需要执行命令"); // 保留 richer 字段
  assert.equal(afterRefresh.action, "bash");
  assert.ok(state.getPendingPermission("req_2"));

  listResult = { data: [{ id: "req_2", sessionID: "ses_p", action: "edit", resources: ["a.txt"] }] };
  await state.refreshPendingPermissions("ses_p");
  assert.equal(state.getPendingPermission("req_1"), null);
  assert.ok(state.getPendingPermission("req_2"));

  // refresh 失败忽略且不清空现有记录
  listError = new Error("permission list unavailable");
  const originalError = console.error;
  console.error = () => {};
  try {
    await state.refreshPendingPermissions("ses_p");
  } finally {
    console.error = originalError;
  }
  assert.ok(state.getPendingPermission("req_2"));

  // getStatusDetails 触发 refresh 并返回 pendingPermissions
  listError = null;
  listResult = { data: [{ id: "req_2", sessionID: "ses_p", action: "edit", resources: ["a.txt"] }] };
  const ctx2 = createFakeCtx({
    sessions: { ses_p: baseParent({ id: "ses_p" }) },
    contexts: { ses_p: ASSISTANT_TEXT },
  });
  ctx2.permission = ctx.permission;
  const state2 = createStateTracker(ctx2);
  await state2.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_p", id: "req_2", action: "edit", resources: ["a.txt"] },
  });
  const details = await state2.getStatusDetails("ses_p", { includeOutput: false });
  assert.equal(details.pendingPermissions.length, 1);
  assert.equal(details.pendingPermissions[0].id, "req_2");
  assert.equal(details.pendingPermissionCount, 1);
  assert.equal(details.permissionWaiting, true);

  // clearPendingPermission
  assert.equal(state2.clearPendingPermission("req_2"), true);
  assert.equal(state2.getPendingPermission("req_2"), null);
  assert.equal(state2.hasPendingPermissions("ses_p"), false);

  // permission.replied 清理
  await state2.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_p", id: "req_3", action: "read", resources: ["b.txt"] },
  });
  assert.ok(state2.getPendingPermission("req_3"));
  await state2.handleEvent({ type: "permission.replied", data: { sessionID: "ses_p", id: "req_3" } });
  assert.equal(state2.getPendingPermission("req_3"), null);
});

test("pendingPermissions 兼容 permission.asked 的嵌套 request 与 requestID 字段", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "permission.asked",
    data: {
      sessionID: "ses_p",
      request: {
        id: "req_nested",
        action: "bash",
        resources: ["ls"],
        save: ["bash"],
        metadata: { a: 1 },
        source: { type: "tool", id: "t2" },
        message: "nested msg",
      },
    },
  });
  const record = state.getPendingPermission("req_nested");
  assert.ok(record);
  assert.equal(record.action, "bash");
  assert.deepEqual(record.resources, ["ls"]);
  assert.equal(record.message, "nested msg");
  assert.deepEqual(record.source, { type: "tool", id: "t2" });
});

test("describeProject 与 status/details 项目字段（同项目/跨项目/缺失降级）", async () => {
  const ctx = {
    location: {
      directory: "/work/projA/sub",
      project: { id: "prj_A", directory: "/work/projA", canonical: "/real/projA" },
    },
  };
  // 与 ctx 同项目
  assert.deepEqual(
    describeProject(ctx, {
      projectID: "prj_A",
      location: { directory: "/work/projA/sub" },
      subpath: "/nested/dir",
    }),
    {
      projectID: "prj_A",
      projectName: "projA",
      projectDirectory: "/work/projA",
      workspace: "/work/projA/sub",
      subpath: "/nested/dir",
      sessionPath: "/work/projA/sub/nested/dir",
    },
  );
  // 跨项目：projectDirectory 取 workspace
  const other = describeProject(ctx, {
    projectID: "prj_B",
    location: { directory: "/work/projB" },
    subpath: null,
  });
  assert.equal(other.projectID, "prj_B");
  assert.equal(other.projectDirectory, "/work/projB");
  assert.equal(other.projectName, "projB");
  assert.equal(other.sessionPath, "/work/projB");
  assert.equal(other.subpath, null);
  // canonical 兜底
  const canonicalCtx = { location: { project: { id: "prj_C", canonical: "/real/projC" } } };
  assert.equal(describeProject(canonicalCtx, { projectID: "prj_C" }).projectDirectory, "/real/projC");
  // 无任何项目信息
  assert.deepEqual(describeProject({}, null), {
    projectID: null,
    projectName: null,
    projectDirectory: null,
    workspace: null,
    subpath: null,
    sessionPath: null,
  });

  // status/details 返回并继承字段
  const fakeCtx = createFakeCtx({
    sessions: {
      ses_a: baseParent({
        id: "ses_a",
        projectID: "prj_A",
        subpath: "sub",
        location: { directory: "/tmp/demo" },
      }),
    },
    contexts: { ses_a: ASSISTANT_TEXT },
  });
  fakeCtx.location = {
    directory: "/tmp/demo",
    project: { id: "prj_A", directory: "/home/projA" },
  };
  const state = createStateTracker(fakeCtx);
  const details = await state.getStatusDetails("ses_a", { includeOutput: false });
  assert.equal(details.projectID, "prj_A");
  assert.equal(details.projectName, "projA");
  assert.equal(details.projectDirectory, "/home/projA");
  assert.equal(details.workspace, "/tmp/demo");
  assert.equal(details.subpath, "sub");
  assert.equal(details.sessionPath, "/tmp/demo/sub");
  const full = await state.getSessionDetails("ses_a");
  assert.equal(full.projectID, "prj_A");
  assert.equal(full.projectName, "projA");
  assert.equal(full.projectDirectory, "/home/projA");
  assert.equal(full.workspace, "/tmp/demo");
  assert.equal(full.subpath, "sub");
  assert.equal(full.sessionPath, "/tmp/demo/sub");
});

test("session.renamed / session.moved 更新缓存标题与位置信息", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_r", title: "旧标题", location: { directory: "/old/dir" } },
  });
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_r", title: "新标题" },
  });
  assert.equal(state.peekSession("ses_r").title, "新标题");

  await state.handleEvent({
    type: "session.moved",
    data: {
      sessionID: "ses_r",
      location: { directory: "/new/dir" },
      projectID: "prj_new",
      subpath: "sub",
    },
  });
  const cached = state.peekSession("ses_r");
  assert.deepEqual(cached.location, { directory: "/new/dir" });
  assert.equal(cached.projectID, "prj_new");
  assert.equal(cached.subpath, "sub");
});

test("forgetSession 也清理 lastErrors/interrupt/inbox/jobs(childSessionID)/synthetic", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  await state.handleEvent({ type: "session.created", data: { sessionID: "ses_x", title: "X" } });
  await state.handleEvent({
    type: "session.execution.failed",
    data: { sessionID: "ses_x", error: { message: "boom" } },
  });
  await state.handleEvent({
    type: "session.execution.interrupted",
    data: { sessionID: "ses_x", reason: "stop" },
  });
  await state.handleEvent({
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_x", inboxID: "ib_x", item: {} },
  });
  await state.handleEvent({
    type: "experimental.job.updated",
    data: {
      info: { id: "job_x", sessionID: "ses_other", childSessionID: "ses_x", status: "running", kind: "subagent" },
    },
  });
  await state.handleEvent({ type: "session.synthetic", data: { sessionID: "ses_x" } });
  state.forgetSession("ses_x");
  const internals = state.getInternals();
  assert.equal(internals.lastErrors.has("ses_x"), false);
  assert.equal(internals.lastInterruptReasons.has("ses_x"), false);
  assert.equal(internals.inbox.size, 0);
  assert.equal(internals.jobs.size, 0);
  assert.equal(internals.syntheticPending.has("ses_x"), false);
  assert.equal(state.hasPendingInbox("ses_x"), false);
});

test("固定标题 API：registerFixedTitle/releaseFixedTitle/getFixedTitle 规范化与缓存同步", () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  state.cacheSession({ id: "ses_fix", title: "旧标题", agent: "orchestrator" });

  assert.equal(state.registerFixedTitle("ses_fix", "  "), null);
  assert.equal(state.registerFixedTitle("ses_fix", null), null);
  assert.equal(state.registerFixedTitle(null, "标题"), null);
  assert.equal(state.getFixedTitle("ses_fix"), null);
  assert.equal(state.peekSession("ses_fix").title, "旧标题");

  assert.equal(state.registerFixedTitle("ses_fix", "  固定标题  "), "固定标题");
  assert.equal(state.getFixedTitle("ses_fix"), "固定标题");
  // 可选同步已缓存标题
  assert.equal(state.peekSession("ses_fix").title, "固定标题");
  assert.equal(state.getInternals().fixedTitles.get("ses_fix"), "固定标题");

  assert.equal(state.releaseFixedTitle("ses_fix"), true);
  assert.equal(state.getFixedTitle("ses_fix"), null);
  assert.equal(state.releaseFixedTitle("ses_fix"), false);
});

test("固定标题：session.renamed 为自动标题时写回固定标题，后续相同标题无动作", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_fix: { id: "ses_fix", title: "初始", agent: "orchestrator" } },
  });
  const state = createStateTracker(ctx);
  state.cacheSession({ id: "ses_fix", title: "初始", agent: "orchestrator" });
  assert.equal(state.registerFixedTitle("ses_fix", "我的标题"), "我的标题");
  assert.equal(ctx.calls.update.length, 0);

  // 宿主自动改名为自动标题 -> 写回固定标题
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_fix", title: "自动生成的标题" },
  });
  assert.equal(ctx.calls.update.length, 1);
  assert.deepEqual(ctx.calls.update[0], { sessionID: "ses_fix", title: "我的标题" });
  assert.equal(state.peekSession("ses_fix").title, "我的标题");
  assert.equal(ctx.sessionMap.get("ses_fix").title, "我的标题");

  // 宿主随后回报标题已是固定值 -> 不再 update
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_fix", title: "我的标题" },
  });
  assert.equal(ctx.calls.update.length, 1);

  // 再次被改成其它标题 -> 再写回一次（不是无限循环）
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_fix", title: "又被改了一次" },
  });
  assert.equal(ctx.calls.update.length, 2);
  assert.equal(state.peekSession("ses_fix").title, "我的标题");
  assert.equal(state.getFixedTitle("ses_fix"), "我的标题");
});

test("固定标题：并发 renamed 事件 in-flight 防抖只发起一次写回", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_slow: { id: "ses_slow", title: "初始", agent: "orchestrator" } },
  });
  const updates = [];
  ctx.session.update = async ({ sessionID, title }) => {
    updates.push({ sessionID, title });
    await new Promise((r) => setTimeout(r, 20));
    const info = ctx.sessionMap.get(sessionID);
    if (info) info.title = title;
  };
  const state = createStateTracker(ctx);
  state.cacheSession({ id: "ses_slow", title: "初始", agent: "orchestrator" });
  state.registerFixedTitle("ses_slow", "固定标题");

  await Promise.all([
    state.handleEvent({ type: "session.renamed", data: { sessionID: "ses_slow", title: "自动A" } }),
    state.handleEvent({ type: "session.renamed", data: { sessionID: "ses_slow", title: "自动B" } }),
  ]);
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0], { sessionID: "ses_slow", title: "固定标题" });
  assert.equal(state.peekSession("ses_slow").title, "固定标题");

  // 写回完成后新的改名事件仍会处理，但固定标题事件本身不再触发
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_slow", title: "固定标题" },
  });
  assert.equal(updates.length, 1);
});

test("固定标题：写回失败只记录错误、不抛出，固定标题保留", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_fail: { id: "ses_fail", title: "初始", agent: "orchestrator" } },
    updateError: new Error("update boom"),
  });
  const state = createStateTracker(ctx);
  state.cacheSession({ id: "ses_fail", title: "初始", agent: "orchestrator" });
  state.registerFixedTitle("ses_fail", "固定标题");

  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    await state.handleEvent({
      type: "session.renamed",
      data: { sessionID: "ses_fail", title: "自动名" },
    });
  } finally {
    console.error = originalError;
  }
  assert.equal(ctx.calls.update.length, 1);
  assert.ok(errors.some((args) => String(args.join(" ")).includes("写回固定标题失败")));
  assert.ok(errors.some((args) => String(args.join(" ")).includes("update boom")));
  assert.equal(state.getFixedTitle("ses_fail"), "固定标题");
});

test("固定标题：execution succeeded/failed/interrupted 结束后释放，不再覆盖后续手动改名", async () => {
  for (const endType of [
    "session.execution.succeeded",
    "session.execution.failed",
    "session.execution.interrupted",
  ]) {
    const ctx = createFakeCtx({
      sessions: { ses_rel: { id: "ses_rel", title: "固定标题", agent: "orchestrator" } },
    });
    const state = createStateTracker(ctx);
    state.cacheSession({ id: "ses_rel", title: "固定标题", agent: "orchestrator" });
    state.registerFixedTitle("ses_rel", "固定标题");

    await state.handleEvent({ type: endType, data: { sessionID: "ses_rel" } });
    assert.equal(state.getFixedTitle("ses_rel"), null, endType);

    const before = ctx.calls.update.length;
    await state.handleEvent({
      type: "session.renamed",
      data: { sessionID: "ses_rel", title: "用户手动改名" },
    });
    assert.equal(ctx.calls.update.length, before, `${endType} 后不应再写回`);
    assert.equal(state.peekSession("ses_rel").title, "用户手动改名");
  }
});

test("固定标题：forgetSession 清理", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  state.cacheSession({ id: "ses_forget", title: "初始", agent: "orchestrator" });
  state.registerFixedTitle("ses_forget", "固定标题");
  assert.equal(state.getFixedTitle("ses_forget"), "固定标题");
  state.forgetSession("ses_forget");
  assert.equal(state.getFixedTitle("ses_forget"), null);
  assert.equal(state.getInternals().fixedTitles.has("ses_forget"), false);
});

test("并发权限回复：replied(p1) 只删 p1，不清同会话 p2；仅无 ID 时清整会话", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_p", id: "p1", action: "bash", resources: ["a"] },
  });
  await state.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_p", id: "p2", action: "edit", resources: ["b"] },
  });
  assert.ok(state.getPendingPermission("p1"));
  assert.ok(state.getPendingPermission("p2"));

  // 正常回复 p1：p2 保留
  await state.handleEvent({
    type: "permission.replied",
    data: { sessionID: "ses_p", id: "p1" },
  });
  assert.equal(state.getPendingPermission("p1"), null);
  assert.ok(state.getPendingPermission("p2"));

  // 重复回复 p1（可能已被 tools 先删）：仍不能误清 p2
  await state.handleEvent({
    type: "permission.replied",
    data: { sessionID: "ses_p", id: "p1" },
  });
  assert.ok(state.getPendingPermission("p2"));

  // 嵌套 data.request.id 兼容
  await state.handleEvent({
    type: "permission.replied",
    data: { sessionID: "ses_p", request: { id: "p2" } },
  });
  assert.equal(state.getPendingPermission("p2"), null);

  // 无任何请求 ID 时才清整会话
  await state.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_p", id: "p3", action: "bash" },
  });
  await state.handleEvent({
    type: "permission.asked",
    data: { sessionID: "ses_p", id: "p4", action: "bash" },
  });
  await state.handleEvent({
    type: "permission.replied",
    data: { sessionID: "ses_p" },
  });
  assert.equal(state.getPendingPermission("p3"), null);
  assert.equal(state.getPendingPermission("p4"), null);
});

test("supervisor 会话 renamed 只走 supervisor 标题机制，不触发固定标题写回（并清理固定标题）", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_sup: { id: "ses_sup", agent: "supervisor", title: "旧名" } },
  });
  const state = createStateTracker(ctx);
  state.cacheSession({ id: "ses_sup", agent: "supervisor", title: "旧名" });
  assert.equal(state.registerFixedTitle("ses_sup", "固定标题"), "固定标题");
  assert.equal(state.getFixedTitle("ses_sup"), "固定标题");

  ctx.sessionMap.get("ses_sup").title = "模型起的自动名";
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_sup", title: "模型起的自动名" },
  });
  // 固定标题被清理；只写回 supervisor 标题，不写固定标题
  assert.equal(state.getFixedTitle("ses_sup"), null);
  assert.equal(ctx.calls.update.length, 1);
  assert.deepEqual(ctx.calls.update[0], { sessionID: "ses_sup", title: "demo supervisor" });
  assert.equal(state.peekSession("ses_sup").title, "demo supervisor");

  // 再次收到已是 supervisor 标题的 renamed：不再 update（无循环）
  await state.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_sup", title: "demo supervisor" },
  });
  assert.equal(ctx.calls.update.length, 1);
});

test("固定标题：无 title 的 renamed 不写回；最多 3 次写回尝试后释放", async () => {
  // 1) 缺 title 不触发
  const ctx1 = createFakeCtx({
    sessions: { ses_fix: { id: "ses_fix", title: "初始", agent: "orchestrator" } },
  });
  const state1 = createStateTracker(ctx1);
  state1.cacheSession({ id: "ses_fix", title: "初始", agent: "orchestrator" });
  state1.registerFixedTitle("ses_fix", "固定标题");
  await state1.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_fix" },
  });
  assert.equal(ctx1.calls.update.length, 0);
  assert.equal(state1.getFixedTitle("ses_fix"), "固定标题");
  assert.equal(state1.peekSession("ses_fix").title, "固定标题");

  // 2) 3 次尝试后超限释放
  const ctx2 = createFakeCtx({
    sessions: { ses_lim: { id: "ses_lim", title: "初始", agent: "orchestrator" } },
  });
  const state2 = createStateTracker(ctx2);
  state2.cacheSession({ id: "ses_lim", title: "初始", agent: "orchestrator" });
  state2.registerFixedTitle("ses_lim", "固定标题");
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    for (let i = 1; i <= 4; i += 1) {
      ctx2.sessionMap.get("ses_lim").title = `自动${i}`;
      await state2.handleEvent({
        type: "session.renamed",
        data: { sessionID: "ses_lim", title: `自动${i}` },
      });
    }
  } finally {
    console.error = originalError;
  }
  assert.equal(ctx2.calls.update.length, 3);
  assert.equal(state2.getFixedTitle("ses_lim"), null);
  assert.equal(state2.getInternals().fixedTitleWriteAttempts.has("ses_lim"), false);
  assert.ok(
    errors.some((args) => String(args.join(" ")).includes("固定标题写回次数超过上限")),
    JSON.stringify(errors),
  );
  // 释放后再改名不再写回
  await state2.handleEvent({
    type: "session.renamed",
    data: { sessionID: "ses_lim", title: "用户自由改名" },
  });
  assert.equal(ctx2.calls.update.length, 3);
  assert.equal(state2.peekSession("ses_lim").title, "用户自由改名");
});

test("inbox 事件兼容 item.id 与 item.sessionID 兜底，delivered/cancelled 不粘滞", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_x: baseParent({ id: "ses_x" }) },
    contexts: { ses_x: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent({ id: "ses_x" }));

  // enqueued 只有 item.id
  await state.handleEvent({
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_x", item: { id: "ib_item", delivery: "queue" } },
  });
  assert.equal(state.hasPendingInbox("ses_x"), true);
  assert.equal((await state.isSettledDetailed("ses_x")).settled, false);
  // delivered 也只有 item.id
  await state.handleEvent({
    type: "session.inbox.delivered",
    data: { sessionID: "ses_x", item: { id: "ib_item" } },
  });
  assert.equal(state.hasPendingInbox("ses_x"), false);
  assert.equal((await state.isSettledDetailed("ses_x")).settled, true);

  // cancelled 只有 item.id
  await state.handleEvent({
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_x", item: { id: "ib_item2" } },
  });
  await state.handleEvent({
    type: "session.inbox.cancelled",
    data: { sessionID: "ses_x", item: { id: "ib_item2" } },
  });
  assert.equal(state.pendingInboxCount("ses_x"), 0);

  // sessionID 来自 item.sessionID 兜底
  await state.handleEvent({
    type: "session.inbox.enqueued",
    data: { item: { id: "ib_item3", sessionID: "ses_x" } },
  });
  assert.equal(state.pendingInboxCount("ses_x"), 1);
  // delivered 事件不带头 sessionID，也能通过 prev 记录定位并删除
  await state.handleEvent({
    type: "session.inbox.delivered",
    data: { item: { id: "ib_item3" } },
  });
  assert.equal(state.pendingInboxCount("ses_x"), 0);

  // delivery.changed 兼容 item.id
  await state.handleEvent({
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_x", item: { id: "ib_item4", delivery: "queue" } },
  });
  await state.handleEvent({
    type: "session.inbox.delivery.changed",
    data: { item: { id: "ib_item4", delivery: "steer" } },
  });
  assert.equal(state.getInternals().inbox.get("ib_item4").delivery, "steer");
});

test("job.updated：仅非 running 变化触发 settled 检查；step.failed 支持 data.id", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_j: baseParent({ id: "ses_j" }) },
    contexts: { ses_j: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent({ id: "ses_j" }));
  const checks = [];
  state.setWatchManager({
    async handleSessionEvent() {},
    async handleSettledCheck(_ctx, id) {
      checks.push(id);
    },
  });

  await state.handleEvent({
    type: "experimental.job.updated",
    data: { info: { id: "job_r", sessionID: "ses_j", status: "running", kind: "shell" } },
  });
  assert.equal(checks.length, 0);
  await state.handleEvent({
    type: "experimental.job.updated",
    data: { info: { id: "job_r", sessionID: "ses_j", status: "completed", kind: "shell" } },
  });
  assert.deepEqual(checks, ["ses_j"]);

  await state.handleEvent({
    type: "session.step.failed",
    data: { id: "ses_j", error: { message: "step boom" } },
  });
  assert.equal(state.getInternals().lastErrors.get("ses_j"), "step boom");
});

test("fetchGlobalDefaultModel 解包 {data: {model}} 形状", async () => {
  const ctx = createFakeCtx();
  ctx.model = {
    async default() {
      return { data: { model: { providerID: "g", id: "wrapped-model" } } };
    },
  };
  const state = createStateTracker(ctx);
  const resolved = await state.resolveDefaultModelForAgent("orchestrator", "/tmp/demo");
  assert.deepEqual(resolved, {
    model: { providerID: "g", id: "wrapped-model" },
    source: "global_default",
  });
});

test("form.created 存储/合并字段与 pendingForms API（data.form 与顶层两种形态）", async () => {
  const ctx = createFakeCtx();
  const state = createStateTracker(ctx);
  assert.equal(ctx.session.form, undefined);

  // data.form 形态
  await state.handleEvent({
    type: "form.created",
    data: {
      form: {
        id: "form_1",
        sessionID: "ses_p",
        title: "配置表单",
        metadata: { k: 1 },
        fields: [
          { key: "env", type: "string", required: true, options: [{ value: "dev", label: "开发" }] },
        ],
      },
    },
  });
  let rec = state.getPendingForm("form_1");
  assert.ok(rec);
  assert.equal(rec.id, "form_1");
  assert.equal(rec.sessionID, "ses_p");
  assert.equal(rec.title, "配置表单");
  assert.deepEqual(rec.metadata, { k: 1 });
  assert.equal(rec.fields.length, 1);
  assert.equal(state.getPendingForm("form_1", "ses_p").id, "form_1");
  assert.equal(state.getPendingForm("form_1", "other_session"), null);
  assert.equal(state.getPendingForms("ses_p").length, 1);
  assert.equal(state.getPendingForms().length, 1);
  assert.equal(state.getPendingForms("other").length, 0);

  // 返回值为副本：修改不影响内部记录
  rec.fields[0].key = "mutated";
  assert.equal(state.getPendingForm("form_1").fields[0].key, "env");

  // 部分字段缺失的更新应保留已有丰富字段
  await state.handleEvent({
    type: "form.created",
    data: { form: { id: "form_1", sessionID: "ses_p" } },
  });
  rec = state.getPendingForm("form_1");
  assert.equal(rec.title, "配置表单");
  assert.equal(rec.fields[0].key, "env");
  assert.deepEqual(rec.metadata, { k: 1 });

  // 顶层形态
  await state.handleEvent({
    type: "form.created",
    data: { id: "form_2", sessionID: "ses_p", title: "顶层表单", fields: [] },
  });
  assert.equal(state.getPendingForm("form_2").title, "顶层表单");
  assert.equal(state.getPendingForms("ses_p").length, 2);
  assert.equal(await state.getPendingFormsCount("ses_p"), 2);

  assert.equal(state.clearPendingForm("form_2"), true);
  assert.equal(state.clearPendingForm("form_2"), false);
  assert.equal(state.getPendingForm("form_2"), null);
  assert.equal(state.getPendingForm("form_2", "ses_p"), null);

  // 缺失 id 的事件忽略
  await state.handleEvent({ type: "form.created", data: { sessionID: "ses_p" } });
  assert.equal(state.getPendingForms("ses_p").length, 1);
});

test("refreshPendingForms 对账：新增/保留已有字段/移除已消失项且不误删其他会话", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_p: baseParent({ id: "ses_p" }) },
    contexts: { ses_p: ASSISTANT_TEXT },
  });
  let listResult = { data: [] };
  let listError = null;
  const listCalls = [];
  ctx.session.form = {
    async list(input) {
      listCalls.push(input);
      if (listError) throw listError;
      return listResult;
    },
  };
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent({ id: "ses_p" }));

  // 预置本地记录（含其他会话）
  await state.handleEvent({
    type: "form.created",
    data: {
      form: {
        id: "form_keep",
        sessionID: "ses_p",
        title: "保留标题",
        metadata: { rich: true },
        fields: [{ key: "a", type: "string", required: true }],
      },
    },
  });
  await state.handleEvent({
    type: "form.created",
    data: { id: "form_remove", sessionID: "ses_p", title: "待移除", fields: [] },
  });
  await state.handleEvent({
    type: "form.created",
    data: { id: "form_other", sessionID: "ses_other", title: "其他会话", fields: [] },
  });

  // list 只给 id/sessionID（缺 title/fields）-> 保留已有丰富字段；新增 form_new；移除 form_remove
  listResult = {
    data: [
      { id: "form_keep", sessionID: "ses_p" },
      {
        id: "form_new",
        sessionID: "ses_p",
        title: "新表单",
        fields: [{ key: "b", type: "boolean" }],
      },
    ],
  };
  const refreshed = await state.refreshPendingForms("ses_p");
  assert.equal(listCalls.at(-1).sessionID, "ses_p");
  assert.deepEqual(refreshed.map((f) => f.id).sort(), ["form_keep", "form_new"]);
  const kept = state.getPendingForm("form_keep");
  assert.equal(kept.title, "保留标题");
  assert.deepEqual(kept.metadata, { rich: true });
  assert.equal(kept.fields[0].key, "a");
  assert.equal(state.getPendingForm("form_remove"), null);
  // 其他会话不受影响
  assert.ok(state.getPendingForm("form_other"));
  assert.equal(state.getPendingForms("ses_other").length, 1);

  // 数组返回形态
  listResult = ["form_new"].map((id) => ({ id, sessionID: "ses_p", title: "数组形态", fields: [] }));
  await state.refreshPendingForms("ses_p");
  assert.deepEqual(state.getPendingForms("ses_p").map((f) => f.id), ["form_new"]);
  assert.equal(state.getPendingForm("form_new").title, "数组形态");

  // {data:{forms:[...]}} 形态
  listResult = {
    data: { forms: [{ id: "form_nested", sessionID: "ses_p", title: "嵌套", fields: [] }] },
  };
  await state.refreshPendingForms("ses_p");
  assert.deepEqual(state.getPendingForms("ses_p").map((f) => f.id), ["form_nested"]);

  // list 失败：保留本地已有记录
  listError = new Error("form unavailable");
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  let onError;
  try {
    onError = await state.refreshPendingForms("ses_p");
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(onError.map((f) => f.id), ["form_nested"]);
  assert.ok(state.getPendingForm("form_nested"));
});

test("form.replied / form.cancelled 清理并触发 settled 检查；无 formID 时清整会话", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_p: baseParent({ id: "ses_p" }) },
    contexts: { ses_p: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent({ id: "ses_p" }));
  const checks = [];
  state.setWatchManager({
    async handleSessionEvent() {},
    async handleSettledCheck(_ctx, id) {
      checks.push(id);
    },
  });

  await state.handleEvent({
    type: "form.created",
    data: { form: { id: "f1", sessionID: "ses_p", title: "F1", fields: [] } },
  });
  assert.equal((await state.isSettledDetailed("ses_p")).settled, false);

  await state.handleEvent({
    type: "form.replied",
    data: { id: "f1", sessionID: "ses_p", answer: { x: 1 } },
  });
  assert.equal(state.getPendingForm("f1"), null);
  assert.equal(checks.length, 1);
  assert.equal(checks[0], "ses_p");
  assert.equal((await state.isSettledDetailed("ses_p")).settled, true);

  // cancelled
  await state.handleEvent({
    type: "form.created",
    data: { form: { id: "f2", sessionID: "ses_p", title: "F2", fields: [] } },
  });
  await state.handleEvent({
    type: "form.cancelled",
    data: { id: "f2", sessionID: "ses_p" },
  });
  assert.equal(state.getPendingForm("f2"), null);
  assert.equal(checks.length, 2);

  // 无 formID：按会话清理全部
  await state.handleEvent({
    type: "form.created",
    data: { id: "f3", sessionID: "ses_p", title: "F3", fields: [] },
  });
  await state.handleEvent({
    type: "form.created",
    data: { id: "f4", sessionID: "ses_p", title: "F4", fields: [] },
  });
  assert.equal(state.getPendingForms("ses_p").length, 2);
  await state.handleEvent({
    type: "form.cancelled",
    data: { sessionID: "ses_p" },
  });
  assert.equal(state.getPendingForms("ses_p").length, 0);
  assert.equal(checks.length, 3);
});

test("getStatusDetails / getSessionDetails 返回 pendingForms 摘要；forgetSession 与 session.deleted 清理", async () => {
  const ctx = createFakeCtx({
    sessions: { ses_p: baseParent({ id: "ses_p" }) },
    contexts: { ses_p: ASSISTANT_TEXT },
  });
  const state = createStateTracker(ctx);
  state.cacheSession(baseParent({ id: "ses_p" }));
  await state.handleEvent({
    type: "form.created",
    data: {
      form: {
        id: "form_sum",
        sessionID: "ses_p",
        title: "摘要表单",
        fields: [{ key: "k", type: "string", required: true }],
      },
    },
  });
  const details = await state.getStatusDetails("ses_p", { includeOutput: false });
  assert.equal(details.pendingFormsCount, 1);
  assert.equal(details.pendingForms.length, 1);
  assert.equal(details.pendingForms[0].id, "form_sum");
  assert.equal(details.pendingForms[0].title, "摘要表单");
  assert.ok(Array.isArray(details.pendingForms[0].fields));
  const full = await state.getSessionDetails("ses_p");
  assert.equal(full.pendingFormsCount, 1);
  assert.equal(full.pendingForms[0].id, "form_sum");

  // forgetSession 清理 pendingForms
  state.forgetSession("ses_p");
  assert.equal(state.getPendingForms("ses_p").length, 0);
  assert.equal(state.getInternals().pendingForms.size, 0);

  // session.deleted 触发 forgetSession 清理
  state.cacheSession(baseParent({ id: "ses_p" }));
  await state.handleEvent({
    type: "form.created",
    data: { id: "form_del", sessionID: "ses_p", title: "待删", fields: [] },
  });
  assert.equal(state.getPendingForms("ses_p").length, 1);
  await state.handleEvent({ type: "session.deleted", data: { sessionID: "ses_p" } });
  assert.equal(state.getPendingForms("ses_p").length, 0);
  assert.equal(state.getPendingForms().length, 0);
});
