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

test("session.updated / session.deleted 更新与清理缓存", async () => {
  const ctx = createFakeCtx({ sessions: {} });
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "session.created",
    data: { sessionID: "ses_1", parentID: "ses_root", title: "旧标题" },
  });
  await state.handleEvent({
    type: "session.updated",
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

test("session.created / session.updated 按项目名固定 supervisor 会话标题", async () => {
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

  // session.updated 平铺形状：自动起名覆盖 -> 重新固定为该项目名
  await state.handleEvent({
    type: "session.updated",
    data: { sessionID: "ses_sup_1", agent: "supervisor", title: "模型又起名了" },
  });
  assert.equal(ctx.calls.update.at(-1).sessionID, "ses_sup_1");
  assert.equal(ctx.calls.update.at(-1).title, "demo supervisor");
  const updatesAfterFlat = ctx.calls.update.length;

  // session.updated 已是目标标题 -> 不重复 update
  await state.handleEvent({
    type: "session.updated",
    data: { sessionID: "ses_sup_1", agent: "supervisor", title: "demo supervisor" },
  });
  assert.equal(ctx.calls.update.length, updatesAfterFlat);

  // session.updated 嵌套 info 形状（已知 supervisor，location 来自缓存） -> 重新按项目名固定
  await state.handleEvent({
    type: "session.updated",
    data: { sessionID: "ses_sup_2", info: { agent: "supervisor", title: "又变了" } },
  });
  assert.equal(ctx.calls.update.at(-1).sessionID, "ses_sup_2");
  assert.equal(ctx.calls.update.at(-1).title, "bilibili鱼灾屏蔽 supervisor");

  // 非 supervisor 会话更新不处理
  const before = ctx.calls.update.length;
  await state.handleEvent({
    type: "session.updated",
    data: { sessionID: "ses_other", agent: "orchestrator", title: "普通标题" },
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
