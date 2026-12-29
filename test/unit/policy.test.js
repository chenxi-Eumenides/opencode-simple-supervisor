import { test } from "node:test";
import assert from "node:assert/strict";
import { createSubagentBeforeHook } from "../../src/policy.js";

function fakeStore(policiesByCaller = {}) {
  return {
    listPolicies(caller) {
      return policiesByCaller[caller] || [];
    },
  };
}

function fakeCtx({ agents = [], sessions = {}, listError = null, getError = null } = {}) {
  const calls = { list: 0, get: [] };
  return {
    calls,
    agent: {
      async list() {
        calls.list += 1;
        if (listError) throw listError;
        return { data: agents };
      },
    },
    session: {
      async get({ sessionID }) {
        calls.get.push(sessionID);
        if (getError) throw getError;
        return sessions[sessionID];
      },
    },
  };
}

const ORACLE_POLICY = {
  session_id: "ses_parent",
  subagent: "oracle",
  providerID: "provider",
  id: "new-model",
  variant: "high",
  set_by: "ses_sup",
  updated_at: "2026-12-29T00:00:00.000Z",
};
const POLICY_MODEL_STR = "provider/new-model#high";

test("无策略时不干预 subagent 调用", async () => {
  const ctx = fakeCtx();
  const handler = createSubagentBeforeHook(ctx, { store: fakeStore({}) });
  const event = {
    tool: "subagent",
    sessionID: "ses_parent",
    input: { agent: "oracle", prompt: "hi" },
  };
  await handler(event);
  assert.equal(event.input.model, undefined);
  assert.equal(ctx.calls.get.length, 0);
});

test("非 subagent 工具不干预", async () => {
  const ctx = fakeCtx();
  const store = fakeStore({ ses_parent: [ORACLE_POLICY] });
  const handler = createSubagentBeforeHook(ctx, { store });
  for (const tool of ["bash", "read", "supervisor_session_send"]) {
    const event = { tool, sessionID: "ses_parent", input: { agent: "oracle" } };
    await handler(event);
    assert.equal(event.input.model, undefined);
  }
});

test("新建子代理（无 sessionID）：注入策略模型，并覆盖已有 input.model", async () => {
  const ctx = fakeCtx();
  const store = fakeStore({ ses_parent: [ORACLE_POLICY] });
  const handler = createSubagentBeforeHook(ctx, { store });

  const event1 = {
    tool: "subagent",
    sessionID: "ses_parent",
    input: { agent: "ORACLE", prompt: "analyze" },
  };
  await handler(event1);
  assert.equal(event1.input.model, POLICY_MODEL_STR);
  assert.equal(event1.input.agent, "ORACLE");
  assert.equal(event1.input.prompt, "analyze");

  const event2 = {
    tool: "subagent",
    sessionID: "ses_parent",
    input: { agent: "oracle", sessionID: "", model: "other/old-model" },
  };
  await handler(event2);
  assert.equal(event2.input.model, POLICY_MODEL_STR);
});

test("旧 task 工具与旧参数别名不再拦截（只认 subagent + input.agent）", async () => {
  const ctx = fakeCtx();
  const store = fakeStore({ ses_parent: [ORACLE_POLICY] });
  const handler = createSubagentBeforeHook(ctx, { store });
  // 旧 task 工具不再拦截
  const taskEvent = { tool: "task", sessionID: "ses_parent", input: { agent: "oracle" } };
  await handler(taskEvent);
  assert.equal(taskEvent.input.model, undefined);
  // subagent 但使用旧参数别名（subagent / subagent_type / subagentType）不再识别
  for (const input of [
    { subagent: "oracle" },
    { subagent_type: "oracle" },
    { subagentType: "oracle" },
  ]) {
    const event = { tool: "subagent", sessionID: "ses_parent", input: { ...input } };
    await handler(event);
    assert.equal(event.input.model, undefined, JSON.stringify(input));
  }
});

test("通过显示名/别名解析到规范 agent id 后命中策略", async () => {
  const ctx = fakeCtx({ agents: [{ id: "oracle", name: "Oracle Master" }] });
  const store = fakeStore({ ses_parent: [ORACLE_POLICY] });
  const handler = createSubagentBeforeHook(ctx, { store });
  const event = {
    tool: "subagent",
    sessionID: "ses_parent",
    input: { agent: "oracle master" },
  };
  await handler(event);
  assert.equal(event.input.model, POLICY_MODEL_STR);
  assert.equal(ctx.calls.list, 1);
});

test("复用同模型（variant 缺省与 default 等价）子会话：允许并保持模型一致", async () => {
  const ctx = fakeCtx({
    sessions: {
      ses_child: {
        id: "ses_child",
        model: { providerID: "provider", id: "new-model", variant: "default" },
      },
    },
  });
  const policy = { ...ORACLE_POLICY, variant: undefined };
  const store = fakeStore({ ses_parent: [policy] });
  const handler = createSubagentBeforeHook(ctx, { store });
  const event = {
    tool: "subagent",
    sessionID: "ses_parent",
    input: { agent: "oracle", sessionID: "ses_child" },
  };
  await handler(event);
  assert.equal(event.input.model, "provider/new-model");
  assert.equal(event.input.sessionID, "ses_child");
  assert.deepEqual(ctx.calls.get, ["ses_child"]);
});

test("复用不同模型旧子会话：阻止并给出原因与正确做法", async () => {
  const ctx = fakeCtx({
    sessions: {
      ses_old: {
        id: "ses_old",
        model: { providerID: "other", id: "old-model", variant: "low" },
      },
    },
  });
  const store = fakeStore({ ses_parent: [ORACLE_POLICY] });
  const handler = createSubagentBeforeHook(ctx, { store });
  const event = {
    tool: "subagent",
    sessionID: "ses_parent",
    input: { agent: "oracle", sessionID: "ses_old" },
  };
  await assert.rejects(async () => handler(event), (err) => {
    const msg = err.message;
    assert.ok(msg.includes("已阻止复用 oracle 旧子会话 ses_old"), msg);
    assert.ok(msg.includes(`当前策略模型 ${POLICY_MODEL_STR}`), msg);
    assert.ok(msg.includes("旧子会话模型 other/old-model#low"), msg);
    assert.ok(msg.includes("请省略 sessionID 重新调用 subagent"), msg);
    assert.ok(msg.includes("supervisor_subagent_set_model"), msg);
    return true;
  });
  // 被阻止时不能污染 input.model
  assert.equal(event.input.model, undefined);
  assert.equal(event.input.sessionID, "ses_old");
});

test("复用旧子会话但会话模型缺失：视为不一致并阻止", async () => {
  const ctx = fakeCtx({ sessions: { ses_old: { id: "ses_old" } } });
  const store = fakeStore({ ses_parent: [ORACLE_POLICY] });
  const handler = createSubagentBeforeHook(ctx, { store });
  const event = {
    tool: "subagent",
    sessionID: "ses_parent",
    input: { agent: "oracle", sessionID: "ses_old" },
  };
  await assert.rejects(async () => handler(event), /旧子会话模型 未知/);
});

test("无法读取待复用子会话时阻止并说明原因", async () => {
  const ctx = fakeCtx({ getError: new Error("session not found") });
  const store = fakeStore({ ses_parent: [ORACLE_POLICY] });
  const handler = createSubagentBeforeHook(ctx, { store });
  const event = {
    tool: "subagent",
    sessionID: "ses_parent",
    input: { agent: "oracle", sessionID: "ses_missing" },
  };
  await assert.rejects(async () => handler(event), (err) => {
    assert.ok(err.message.includes("无法读取待复用的子会话 ses_missing"), err.message);
    assert.ok(err.message.includes("session not found"), err.message);
    assert.ok(err.message.includes("省略 sessionID"), err.message);
    return true;
  });
});

test("策略存储读取异常不静默吞掉", async () => {
  const ctx = fakeCtx();
  const store = {
    listPolicies() {
      throw new Error("boom");
    },
  };
  const handler = createSubagentBeforeHook(ctx, { store });
  const event = { tool: "subagent", sessionID: "ses_parent", input: { agent: "oracle" } };
  await assert.rejects(async () => handler(event), /boom/);
});

test("仅对调用方会话的策略生效，不串会话", async () => {
  const ctx = fakeCtx();
  const store = fakeStore({ ses_parent: [ORACLE_POLICY] });
  const handler = createSubagentBeforeHook(ctx, { store });
  const event = { tool: "subagent", sessionID: "ses_other", input: { agent: "oracle" } };
  await handler(event);
  assert.equal(event.input.model, undefined);
});
