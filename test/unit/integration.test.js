// 跨模块集成测试：真实 createStateTracker + 真实 registerTools 联动
// 使用最小 fake ctx（内存会话表，update 模拟宿主触发 session.renamed），不触碰网络/磁盘/真实服务。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createStateTracker } from "../../src/state.js";
import { registerTools } from "../../src/tools.js";

const SUP_CTX = { sessionID: "ses_sup", agent: "supervisor" };

async function createIntegrationHarness({
  sessions = [],
  createTitleMode = "empty",
  createModel = { providerID: "p", id: "m" },
} = {}) {
  const tools = {};
  const createdIds = [];
  const sessionMap = new Map(
    sessions.map((s) => [s.id, structuredClone(s)]),
  );
  const calls = {
    create: [],
    update: [],
    get: [],
    list: [],
    prompt: [],
    remove: [],
    permissionReply: [],
    permissionList: [],
    formReply: [],
    formCancel: [],
    generate: [],
    order: [],
  };
  const storeCalls = { tracked: [], removed: [], policies: [] };
  const watchCalls = {
    clearFlags: [],
    cleanup: [],
    events: [],
    settledChecks: [],
  };
  const control = { failUpdate: null, failPermissionReply: null };
  let state = null;

  const watch = {
    clearFlagsForSupervisor(supervisorID, targets) {
      watchCalls.clearFlags.push({
        supervisorID,
        targets: Array.isArray(targets) ? [...targets] : [targets],
      });
    },
    cleanupSession(sessionID) {
      watchCalls.cleanup.push(sessionID);
    },
    async handleSessionEvent(_ctx, ev) {
      watchCalls.events.push(ev?.type || null);
    },
    async handleSettledCheck(_ctx, id) {
      watchCalls.settledChecks.push(id);
    },
    dispose() {},
  };

  const trackedTargets = new Map();
  const policyMap = new Map();
  const store = {
    async trackTargets(supervisorID, targets) {
      storeCalls.tracked.push({ supervisorID, targets: [...targets] });
      const added = [];
      const existing = [];
      for (const t of targets) {
        if (!t || t === supervisorID) continue;
        const key = `${supervisorID}|${t}`;
        if (trackedTargets.has(key)) existing.push(t);
        else {
          trackedTargets.set(key, {
            supervisor_session_id: supervisorID,
            target_session_id: t,
            updated_at: new Date().toISOString(),
          });
          added.push(t);
        }
      }
      const rules = Array.from(trackedTargets.values()).filter(
        (r) => r.supervisor_session_id === supervisorID,
      );
      return { added, existing, rules };
    },
    getWatch() {
      return null;
    },
    listWatchesForSupervisor() {
      return [];
    },
    listWatchesForTarget() {
      return [];
    },
    listWatches() {
      return [];
    },
    async removeWatchRules(supervisorID, targets) {
      storeCalls.removed.push({ supervisorID, targets: [...targets] });
      return targets.map((t) => ({
        supervisor_session_id: supervisorID,
        target_session_id: t,
      }));
    },
    async setPolicy(sessionID, subagentKey, modelRef, setBy) {
      storeCalls.policies.push({ sessionID, subagentKey, modelRef, setBy });
      const entry = {
        providerID: modelRef.providerID,
        id: modelRef.id,
        ...(modelRef.variant ? { variant: modelRef.variant } : {}),
        set_by: setBy ?? null,
        updated_at: new Date().toISOString(),
      };
      policyMap.set(`${sessionID}|${subagentKey}`, entry);
      return entry;
    },
    listPolicies(sessionID) {
      return Array.from(policyMap.entries())
        .filter(([k]) => k.startsWith(`${sessionID}|`))
        .map(([k, v]) => ({ subagent: k.slice(k.indexOf("|") + 1), ...v }));
    },
  };

  function resolveCreateTitle(input) {
    if (typeof createTitleMode === "function") return createTitleMode(input);
    if (createTitleMode === "same") return input.title;
    if (createTitleMode === "different") return "自动生成标题";
    return ""; // empty：模拟宿主先给空标题，等待后续自动命名
  }

  function removeSessionAndChildren(sessionID) {
    const toDelete = new Set([sessionID]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, info] of sessionMap) {
        if (info?.parentID && toDelete.has(info.parentID) && !toDelete.has(id)) {
          toDelete.add(id);
          changed = true;
        }
      }
    }
    for (const id of toDelete) sessionMap.delete(id);
  }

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
      async create(input) {
        calls.create.push(input);
        calls.order.push("create");
        const id = `ses_created_${createdIds.length + 1}`;
        const created = {
          id,
          title: resolveCreateTitle(input),
          agent: input.agent,
          location: input.location,
          model: createModel,
        };
        createdIds.push(id);
        sessionMap.set(id, { ...created });
        return { ...created };
      },
      async get({ sessionID }) {
        calls.get.push(sessionID);
        const info = sessionMap.get(sessionID);
        if (!info) throw new Error(`not found: ${sessionID}`);
        return { ...info };
      },
      async update({ sessionID, title }) {
        calls.update.push({ sessionID, title });
        calls.order.push("update");
        if (control.failUpdate) throw control.failUpdate;
        const info = sessionMap.get(sessionID);
        if (!info) throw new Error(`not found: ${sessionID}`);
        info.title = title;
        // 模拟宿主：标题变更立即推送 session.renamed 事件给真实 state
        if (state) {
          await state.handleEvent({
            type: "session.renamed",
            data: { sessionID, title },
          });
        }
        return undefined;
      },
      async list(input = {}) {
        calls.list.push(input);
        if (input.parentID !== undefined) {
          return {
            data: Array.from(sessionMap.values())
              .filter((s) => s && s.parentID === input.parentID)
              .map((s) => ({ ...s })),
          };
        }
        return { data: Array.from(sessionMap.values()).map((s) => ({ ...s })) };
      },
      async context() {
        return [{ type: "assistant", content: [{ type: "text", text: "done" }] }];
      },
      async prompt(input) {
        calls.prompt.push(input);
        calls.order.push("prompt");
        return {};
      },
      async synthetic() {
        return {};
      },
      async interrupt() {
        return { interrupted: true };
      },
      async remove({ sessionID }) {
        calls.remove.push({ sessionID });
        removeSessionAndChildren(sessionID);
        return undefined;
      },
      async generate(input) {
        calls.generate.push(input);
        return { text: "同步旁问回答", tokens: { input: 5, output: 2 }, cost: 0.0001 };
      },
    },
    sessionFormPlaceholder: null,
    permission: {
      async reply(input) {
        calls.permissionReply.push(input);
        if (control.failPermissionReply) throw control.failPermissionReply;
        return {};
      },
      async list(input) {
        calls.permissionList.push(input);
        return { data: [] };
      },
    },
    agent: {
      async list() {
        return { data: [] };
      },
    },
  };

  ctx.session.form = {
    async reply(input) {
      calls.formReply.push(input);
      return {};
    },
    async cancel(input) {
      calls.formCancel.push(input);
      return {};
    },
  };

  state = createStateTracker(ctx);
  state.setWatchManager(watch);
  await registerTools(ctx, {
    config: { default_agent: "orchestrator", debug: false },
    store,
    state,
    watch,
  });

  return {
    ctx,
    tools,
    state,
    watch,
    calls,
    storeCalls,
    watchCalls,
    sessionMap,
    createdIds,
    control,
  };
}

async function quietErrors(fn) {
  const original = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args);
  try {
    return await fn(logs);
  } finally {
    console.error = original;
  }
}

test("集成：create_session(title) 固定标题 + 真实 state 防自动命名写回 + 执行结束后释放", async () => {
  const h = await createIntegrationHarness({ createTitleMode: "empty" });

  const res = await h.tools.supervisor_session_create.execute(
    { title: "固定标题" },
    SUP_CTX,
  );
  assert.ok(res.content.includes("已创建会话"), res.content);
  assert.equal(h.calls.create.length, 1);
  assert.equal(h.calls.create[0].title, "固定标题");
  assert.equal(h.calls.prompt.length, 0); // 未传 prompt，不发送初始消息

  const id = h.createdIds[0];
  assert.equal(h.sessionMap.get(id).title, "固定标题");
  assert.equal(h.state.getFixedTitle(id), "固定标题");
  // 创建阶段因 fake create 返回空标题触发一次 update 修正
  assert.ok(h.calls.update.length >= 1, "应至少修正标题一次");
  assert.ok(h.calls.update.length <= 3, `标题写回次数应受限，实际 ${h.calls.update.length}`);

  const updatesBeforeAuto = h.calls.update.length;
  // 模拟宿主自动命名
  await h.state.handleEvent({
    type: "session.renamed",
    data: { sessionID: id, title: "自动标题" },
  });
  assert.equal(h.sessionMap.get(id).title, "固定标题");
  assert.equal(h.state.getFixedTitle(id), "固定标题");
  assert.ok(h.calls.update.length > updatesBeforeAuto, "应写回固定标题");
  assert.ok(h.calls.update.length <= updatesBeforeAuto + 2, "写回应立即收敛，不无限递归");

  // 再次自动命名（模拟多次）仍能被写回且次数有界
  await h.state.handleEvent({
    type: "session.renamed",
    data: { sessionID: id, title: "自动标题2" },
  });
  assert.equal(h.sessionMap.get(id).title, "固定标题");
  assert.ok(h.calls.update.length <= 6, `多次写回仍应受限，实际 ${h.calls.update.length}`);

  // 首次执行成功结束 -> 释放固定标题
  await h.state.handleEvent({
    type: "session.execution.succeeded",
    data: { sessionID: id },
  });
  assert.equal(h.state.getFixedTitle(id), null);

  const updatesAfterRelease = h.calls.update.length;
  // 真实宿主中用户改名会先写库再广播 session.renamed；这里同步 fake 会话表模拟
  h.sessionMap.get(id).title = "用户手动改名";
  await h.state.handleEvent({
    type: "session.renamed",
    data: { sessionID: id, title: "用户手动改名" },
  });
  assert.equal(h.sessionMap.get(id).title, "用户手动改名");
  assert.equal(h.state.peekSession(id).title, "用户手动改名");
  assert.equal(h.calls.update.length, updatesAfterRelease, "释放后不再写回");
});

test("集成：rename_session 联动固定标题（更新固定标题、失败恢复旧固定标题）", async () => {
  // 1) 成功：新建固定标题会话未执行，再重命名 -> 更新固定标题，不被旧固定标题写回
  const h = await createIntegrationHarness({ createTitleMode: "different" });
  const created = await h.tools.supervisor_session_create.execute(
    { title: "固定标题" },
    SUP_CTX,
  );
  assert.ok(created.content.includes("固定标题"), created.content);
  const id = h.createdIds[0];
  assert.equal(h.sessionMap.get(id).title, "固定标题");
  assert.equal(h.state.getFixedTitle(id), "固定标题");

  const updatesBeforeRename = h.calls.update.length;
  const renameRes = await h.tools.supervisor_session_rename.execute(
    { session_id: id, title: "新标题" },
    SUP_CTX,
  );
  assert.ok(renameRes.content.includes("已重命名"), renameRes.content);
  assert.ok(renameRes.content.includes("新标题"), renameRes.content);
  assert.equal(h.sessionMap.get(id).title, "新标题");
  assert.equal(h.state.getFixedTitle(id), "新标题");
  // 只新增一次 update（新标题），没有把旧固定标题写回
  const renameUpdates = h.calls.update.slice(updatesBeforeRename);
  assert.equal(renameUpdates.length, 1);
  assert.deepEqual(renameUpdates[0], { sessionID: id, title: "新标题" });
  assert.ok(
    renameUpdates.every((u) => u.title !== "固定标题"),
    "不应写回旧固定标题",
  );

  // 2) update 抛错：旧固定标题恢复
  const h2 = await createIntegrationHarness({ createTitleMode: "empty" });
  await h2.tools.supervisor_session_create.execute(
    { title: "固定标题" },
    SUP_CTX,
  );
  const id2 = h2.createdIds[0];
  h2.control.failUpdate = new Error("update boom");
  const logs = await quietErrors(async () => {
    await assert.rejects(
      () =>
        h2.tools.supervisor_session_rename.execute(
          { session_id: id2, title: "新标题" },
          SUP_CTX,
        ),
      /重命名会话.*失败|update boom/,
    );
    return null;
  });
  void logs;
  assert.equal(h2.state.getFixedTitle(id2), "固定标题");
  assert.equal(h2.sessionMap.get(id2).title, "固定标题");
});

test("集成：权限回复与真实 state 并发清理（reply p1 后宿主事件不误清 p2）", async () => {
  const h = await createIntegrationHarness();

  await h.state.handleEvent({
    type: "permission.asked",
    data: {
      sessionID: "ses_perm",
      id: "p1",
      action: "bash",
      resources: ["rm -rf /tmp/x"],
      save: ["bash"],
      source: { type: "tool", id: "t1" },
      message: "执行命令",
    },
  });
  await h.state.handleEvent({
    type: "permission.asked",
    data: {
      sessionID: "ses_perm",
      id: "p2",
      action: "edit",
      resources: ["a.txt"],
      message: "编辑文件",
    },
  });
  assert.equal(h.state.getPendingPermissions("ses_perm").length, 2);

  const reply1 = await h.tools.supervisor_permission_reply.execute(
    { session_id: "ses_perm", request_id: "p1", decision: "once" },
    SUP_CTX,
  );
  assert.ok(reply1.content.includes("已回复权限请求"), reply1.content);
  assert.equal(h.calls.permissionReply.length, 1);
  assert.deepEqual(h.calls.permissionReply[0], {
    sessionID: "ses_perm",
    requestID: "p1",
    decision: "once",
  });
  assert.equal(h.state.getPendingPermission("p1"), null);
  assert.ok(h.state.getPendingPermission("p2"));

  // 宿主随后广播 permission.replied(p1)：tools 已删 p1，state 不能误清同会话 p2
  await h.state.handleEvent({
    type: "permission.replied",
    data: { sessionID: "ses_perm", id: "p1" },
  });
  assert.equal(h.state.getPendingPermission("p1"), null);
  assert.ok(h.state.getPendingPermission("p2"), "p2 不应被 p1 的 replied 误清");
  assert.equal(h.state.getPendingPermissions("ses_perm").length, 1);

  // reply p2 后清空
  const reply2 = await h.tools.supervisor_permission_reply.execute(
    { session_id: "ses_perm", request_id: "p2", decision: "reject", message: "不允许" },
    SUP_CTX,
  );
  assert.ok(reply2.content.includes("已回复权限请求"), reply2.content);
  assert.equal(h.calls.permissionReply.length, 2);
  assert.deepEqual(h.calls.permissionReply[1], {
    sessionID: "ses_perm",
    requestID: "p2",
    decision: "reject",
    message: "不允许",
  });
  assert.equal(h.state.getPendingPermissions("ses_perm").length, 0);

  // 宿主再次广播嵌套 request.id：无待处理也不报错
  await h.state.handleEvent({
    type: "permission.replied",
    data: { sessionID: "ses_perm", request: { id: "p2" } },
  });
  assert.equal(h.state.getPendingPermissions("ses_perm").length, 0);
});

test("集成：supervisor 限制（create/rename 拒绝 supervisor 目标且不产生宿主调用）", async () => {
  const h = await createIntegrationHarness({
    sessions: [
      { id: "ses_sup_host", agent: "supervisor", title: "主机 supervisor" },
      { id: "ses_sup_marked", agent: "orchestrator", title: "demo supervisor" },
    ],
  });

  // create_session 指定 agent=supervisor
  await quietErrors(async () => {
    await assert.rejects(
      () =>
        h.tools.supervisor_session_create.execute(
          { agent: "supervisor", title: "x" },
          SUP_CTX,
        ),
      /不能.*supervisor/,
    );
  });
  assert.equal(h.calls.create.length, 0);

  // rename 主机信息里 agent=supervisor 的会话
  await quietErrors(async () => {
    await assert.rejects(
      () =>
        h.tools.supervisor_session_rename.execute(
          { session_id: "ses_sup_host", title: "新标题" },
          SUP_CTX,
        ),
      /不能重命名 supervisor/,
    );
  });
  assert.equal(h.calls.update.length, 0);

  // 真实 state 标记为 supervisor（supervisorIds），即使宿主 get 返回的 agent 不是 supervisor 也拒绝
  await h.state.handleEvent({
    type: "session.created",
    data: {
      sessionID: "ses_sup_marked",
      agent: "supervisor",
      title: "demo supervisor",
      location: { directory: "/tmp/demo" },
    },
  });
  assert.equal(h.state.isSupervisorSession("ses_sup_marked"), true);
  await quietErrors(async () => {
    await assert.rejects(
      () =>
        h.tools.supervisor_session_rename.execute(
          { session_id: "ses_sup_marked", title: "新标题" },
          SUP_CTX,
        ),
      /不能重命名 supervisor/,
    );
  });
  assert.equal(h.calls.update.length, 0);
});

test("集成：delete_session 清理真实 state 缓存并调用 watch/store 清理", async () => {
  const h = await createIntegrationHarness({
    sessions: [
      {
        id: "ses_del",
        agent: "orchestrator",
        title: "待删会话",
        location: { directory: "/tmp/demo" },
        model: { providerID: "p", id: "m" },
      },
      {
        id: "ses_del_child",
        parentID: "ses_del",
        agent: "oracle",
        title: "子会话",
        location: { directory: "/tmp/demo" },
      },
    ],
  });
  h.state.cacheSession({
    id: "ses_del",
    agent: "orchestrator",
    title: "待删会话",
    location: { directory: "/tmp/demo" },
  });
  h.state.cacheSession({
    id: "ses_del_child",
    parentID: "ses_del",
    agent: "oracle",
    title: "子会话",
  });

  const res = await h.tools.supervisor_session_delete.execute(
    { session_id: "ses_del", dry_run: false },
    SUP_CTX,
  );
  assert.ok(res.content.includes("已删除") || res.content.includes("删除"), res.content);
  assert.equal(h.calls.remove.length, 1);
  assert.equal(h.calls.remove[0].sessionID, "ses_del");

  // 真实 state 已清理目标与子会话缓存
  assert.equal(h.state.peekSession("ses_del"), null);
  assert.equal(h.state.peekSession("ses_del_child"), null);

  // watch / store 清理被调用，覆盖目标与子会话
  const clearCall = h.watchCalls.clearFlags.at(-1);
  assert.ok(clearCall, "应调用 watch.clearFlagsForSupervisor");
  assert.equal(clearCall.supervisorID, "ses_sup");
  assert.ok(clearCall.targets.includes("ses_del"));
  assert.ok(clearCall.targets.includes("ses_del_child"));
  const removed = h.storeCalls.removed.at(-1);
  assert.ok(removed);
  assert.ok(removed.targets.includes("ses_del"));
  // state.forgetSession 联动 watch.cleanupSession
  assert.ok(h.watchCalls.cleanup.includes("ses_del"));
});

test("集成：form.created -> 真实 state pendingForms -> form_reply 校验/回答/取消", async () => {
  const h = await createIntegrationHarness();
  const fields = [
    { key: "name", type: "string", required: true },
    { key: "role", type: "string", required: true, options: [{ value: "dev" }, { value: "ops" }] },
    { key: "count", type: "integer", required: true },
    { key: "confirm", type: "boolean", required: true },
    { key: "tags", type: "multiselect", options: [{ value: "a" }, { value: "b" }], minItems: 1, maxItems: 2 },
    { key: "secret", type: "string", external: true },
  ];
  await h.state.handleEvent({
    type: "form.created",
    data: {
      sessionID: "ses_form",
      form: { id: "form_1", title: "配置确认", fields },
    },
  });
  assert.equal(h.state.getPendingForms("ses_form").length, 1);
  assert.ok(h.state.getPendingForm("form_1", "ses_form"));

  // 校验失败不调用宿主，表单仍 pending
  await quietErrors(async () => {
    await assert.rejects(
      () =>
        h.tools.supervisor_form_reply.execute(
          { session_id: "ses_form", form_id: "form_1", answer: { name: "n" } },
          SUP_CTX,
        ),
      /缺少必填字段/,
    );
    await assert.rejects(
      () =>
        h.tools.supervisor_form_reply.execute(
          { session_id: "ses_form", form_id: "form_1", answer: { name: "n", role: "bad", count: 1, confirm: true } },
          SUP_CTX,
        ),
      /不在可选项中/,
    );
  });
  assert.equal(h.calls.formReply.length, 0);
  assert.ok(h.state.getPendingForm("form_1", "ses_form"));

  const answer = { name: "n", role: "dev", count: 2, confirm: true, tags: ["a"] };
  const res = await h.tools.supervisor_form_reply.execute(
    { session_id: "ses_form", form_id: "form_1", answer },
    SUP_CTX,
  );
  assert.ok(res.content.includes("已回复表单请求"), res.content);
  assert.deepEqual(h.calls.formReply, [{ sessionID: "ses_form", formID: "form_1", answer }]);
  assert.equal(h.state.getPendingForm("form_1", "ses_form"), null);

  // 取消另一个表单
  await h.state.handleEvent({
    type: "form.created",
    data: {
      sessionID: "ses_form",
      form: { id: "form_2", title: "第二条", fields: [{ key: "q", type: "string", required: true }] },
    },
  });
  const cancelRes = await h.tools.supervisor_form_reply.execute(
    { session_id: "ses_form", form_id: "form_2", cancel: true, message: "不需要" },
    SUP_CTX,
  );
  assert.ok(cancelRes.content.includes("已取消表单请求"), cancelRes.content);
  assert.deepEqual(h.calls.formCancel, [
    { sessionID: "ses_form", formID: "form_2", message: "不需要" },
  ]);
  assert.equal(h.state.getPendingForm("form_2", "ses_form"), null);
});

test("集成：create_session(subagent_models) 写入 store 策略且自动 track；send 自动 track", async () => {
  const h = await createIntegrationHarness({ createTitleMode: "same" });
  const res = await h.tools.supervisor_session_create.execute(
    {
      title: "带策略会话",
      prompt: "开始",
      subagent_models: { oracle: "prov/m#high" },
    },
    SUP_CTX,
  );
  assert.ok(res.content.includes("- oracle: prov/m#high"), res.content);
  const id = h.createdIds[0];
  assert.deepEqual(h.storeCalls.policies, [
    {
      sessionID: id,
      subagentKey: "oracle",
      modelRef: { providerID: "prov", id: "m", variant: "high" },
      setBy: "ses_sup",
    },
  ]);
  assert.equal(h.calls.prompt.length, 1);
  assert.deepEqual(h.storeCalls.tracked.at(-1), { supervisorID: "ses_sup", targets: [id] });

  const sendRes = await h.tools.supervisor_session_send.execute(
    { session_id: id, message: "继续" },
    SUP_CTX,
  );
  assert.ok(sendRes.content.includes("已发送"), sendRes.content);
  assert.ok(!/watch/i.test(sendRes.content), sendRes.content);
  assert.deepEqual(h.storeCalls.tracked.at(-1), { supervisorID: "ses_sup", targets: [id] });
});

test("集成：supervisor_session_ask 同步返回旁问且不 track、不写历史", async () => {
  const h = await createIntegrationHarness({
    sessions: [{ id: "ses_h", agent: "orchestrator", title: "历史会话" }],
  });
  const res = await h.tools.supervisor_session_ask.execute(
    { session_id: "ses_h", question: "现在什么状态？" },
    SUP_CTX,
  );
  assert.ok(
    res.content.includes("只读旁问回答（仅 supervisor 可见；目标未收到/不知情；会话 历史会话 (ses_h)）："),
    res.content,
  );
  assert.ok(res.content.includes("同步旁问回答"), res.content);
  assert.ok(res.content.includes("- tokens: input=5 output=2 reasoning=- cache_read=- cache_write=-"), res.content);
  assert.equal(h.calls.generate.length, 1);
  assert.equal(h.calls.generate[0].sessionID, "ses_h");
  assert.ok(h.calls.generate[0].prompt.includes("Do not call any tools and do not take any actions."));
  assert.ok(h.calls.generate[0].prompt.endsWith("\n\n现在什么状态？"));
  assert.equal(h.storeCalls.tracked.length, 0);
  assert.equal(h.calls.prompt.length, 0);
  assert.equal(h.sessionMap.get("ses_h").title, "历史会话");
});
