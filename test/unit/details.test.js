import { test } from "node:test";
import assert from "node:assert/strict";
import {
  summarizeTokenUsage,
  findLatestAssistantUsage,
  findModelInfo,
  formatSessionDetails,
  formatStatusDetails,
} from "../../src/format.js";
import { createStateTracker } from "../../src/state.js";

const SESSION_TOKENS = { input: 1000, output: 200, reasoning: 50, cache: { read: 300, write: 50 } };
const LAST_CALL_TOKENS = { input: 600, output: 100, reasoning: 20, cache: { read: 200, write: 50 } };

test("summarizeTokenUsage：total 与缓存命中率公式", () => {
  const s = summarizeTokenUsage(SESSION_TOKENS);
  assert.equal(s.input, 1000);
  assert.equal(s.output, 200);
  assert.equal(s.reasoning, 50);
  assert.equal(s.cacheRead, 300);
  assert.equal(s.cacheWrite, 50);
  assert.equal(s.total, 1600);
  assert.equal(s.inputContext, 1350);
  assert.ok(Math.abs(s.cacheHitRate - (300 / 1350) * 100) < 1e-9);

  // 分母为 0 -> 命中率未知；缺失字段按 0 处理
  const zero = summarizeTokenUsage({ output: 10 });
  assert.equal(zero.total, 10);
  assert.equal(zero.inputContext, 0);
  assert.equal(zero.cacheHitRate, null);
  assert.equal(summarizeTokenUsage(null), null);
  assert.equal(summarizeTokenUsage("bad"), null);
});

test("findLatestAssistantUsage：取最后一条带 tokens 的 assistant 消息", () => {
  const messages = [
    { type: "user", text: "hi" },
    {
      type: "assistant",
      model: { providerID: "p", id: "old-model" },
      tokens: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
      cost: 0.001,
      time: { created: 100, completed: 150 },
    },
    {
      type: "assistant",
      model: { providerID: "p", id: "m", variant: "high" },
      tokens: LAST_CALL_TOKENS,
      cost: 0.002,
      time: { completed: 1700000000000 },
    },
    // 没有 tokens 的 assistant 跳过，不覆盖上一条
    { type: "assistant", model: { providerID: "p", id: "m" }, content: [{ type: "text", text: "no usage" }] },
    { type: "idle", outcome: "succeeded" },
  ];
  const latest = findLatestAssistantUsage(messages);
  assert.ok(latest);
  assert.deepEqual(latest.model, { providerID: "p", id: "m", variant: "high" });
  assert.equal(latest.usage.total, 970);
  assert.equal(latest.usage.inputContext, 850);
  assert.equal(latest.cost, 0.002);
  assert.equal(latest.completedAt, 1700000000000);

  assert.equal(findLatestAssistantUsage([{ type: "assistant", content: [] }]), null);
  assert.equal(findLatestAssistantUsage(null), null);
});

test("findModelInfo：兼容数组/{data}，按 providerID + id/modelID 匹配", () => {
  const model = {
    providerID: "p",
    id: "m",
    modelID: "m",
    name: "Model M",
    limit: { context: 85000, input: 90000, output: 4096 },
  };
  const viaData = findModelInfo({ data: [model] }, { providerID: "p", id: "m" });
  assert.equal(viaData.name, "Model M");
  assert.deepEqual(viaData.limit, { context: 85000, input: 90000, output: 4096 });

  // 仅 modelID 相等也算匹配；providerID 必须一致
  const onlyModelID = { providerID: "p", modelID: "m2", name: "M2", limit: { context: 8000, output: 1000 } };
  assert.equal(findModelInfo([onlyModelID], { providerID: "p", id: "m2" }).name, "M2");
  assert.equal(findModelInfo([onlyModelID], { providerID: "other", id: "m2" }), null);
  assert.equal(findModelInfo({ data: [] }, { providerID: "p", id: "m" }), null);
  assert.equal(findModelInfo(null, { providerID: "p", id: "m" }), null);
  // limit 缺失时 limit 为 null，不崩溃
  const noLimit = findModelInfo([{ providerID: "p", id: "m", name: "NoLimit" }], { providerID: "p", id: "m" });
  assert.equal(noLimit.limit, null);
});

test("formatSessionDetails 输出关键用量字段并容忍缺失数据", () => {
  const details = {
    sessionID: "ses_a",
    title: "托管A",
    state: "idle",
    outcome: "succeeded",
    settled: true,
    agent: "orchestrator",
    directory: "/tmp/demo",
    parentID: null,
    model: { providerID: "p", id: "m", variant: "high" },
    modelSource: "session",
    modelName: "Model M",
    modelLimit: { context: 85000, input: 90000, output: 4096 },
    cumulativeTokens: summarizeTokenUsage(SESSION_TOKENS),
    cost: 0.0123,
    latestCall: findLatestAssistantUsage([
      {
        type: "assistant",
        model: { providerID: "p", id: "m" },
        tokens: LAST_CALL_TOKENS,
        cost: 0.002,
        time: { completed: 1700000000000 },
      },
    ]),
    latestInputContext: 850,
    contextLimit: 85000,
    contextUsagePercent: 1.0,
    descendantCount: 2,
    activeDescendants: [],
    permissionWaiting: false,
    pendingPermissionCount: 0,
  };
  const text = formatSessionDetails(details);
  for (const expected of [
    "【托管A】 (ses_a)",
    "状态: idle | outcome: succeeded | settled: true",
    "agent: orchestrator | directory: /tmp/demo | 父会话: （无）",
    "模型 ID: p/m#high | 模型名: Model M | 上下文限制: context=85000 | input=90000 | output=4096 | 来源: session",
    "会话累计: input=1000 | output=200 | reasoning=50 | cache_read=300 | cache_write=50 | total=1600",
    "累计成本: $0.0123",
    "缓存命中率: 22.2%",
    "最近一次调用: model=p/m | input=600 | cache_read=200 | cache_write=50 | output=100 | reasoning=20 | cost=$0.002",
    "最近一次输入上下文: 850 / 85000（1.0%）",
    "子会话: 共 2 个，活跃 0 个 | 权限等待: 否",
  ]) {
    assert.ok(text.includes(expected), `缺少输出：${expected}\n实际：\n${text}`);
  }

  const sparse = formatSessionDetails({
    sessionID: "ses_sparse",
    title: "",
    state: "unknown",
    outcome: null,
    settled: false,
    agent: null,
    directory: null,
    parentID: null,
    model: null,
    modelName: null,
    modelLimit: null,
    cumulativeTokens: null,
    cost: null,
    latestCall: null,
    latestInputContext: null,
    contextLimit: null,
    contextUsagePercent: null,
    descendantCount: 0,
    activeDescendants: [],
    permissionWaiting: true,
    pendingPermissionCount: 2,
  });
  assert.ok(sparse.includes("模型 ID: 未知"), sparse);
  assert.ok(!sparse.includes("（未指定）"), sparse);
  assert.ok(sparse.includes("会话累计: 未知"), sparse);
  assert.ok(sparse.includes("累计成本: 未知"), sparse);
  assert.ok(sparse.includes("缓存命中率: 未知"), sparse);
  assert.ok(sparse.includes("最近一次调用: 未知"), sparse);
  assert.ok(sparse.includes("最近一次输入上下文: 未知"), sparse);
  assert.ok(sparse.includes("权限等待: 是（待处理请求 2 个）"), sparse);
});

function createDetailsCtx({
  info,
  messages = [],
  modelList,
  modelListError = null,
  contextError = null,
  agents = null,
  agentListError = null,
  modelDefault = null,
  modelDefaultError = null,
} = {}) {
  const calls = { modelList: [], agentList: [], modelDefault: [] };
  const sessionMap = new Map([["ses_a", info]]);
  const ctx = {
    calls,
    location: { directory: "/tmp/demo" },
    session: {
      async get({ sessionID }) {
        const s = sessionMap.get(sessionID);
        if (!s) throw new Error(`not found: ${sessionID}`);
        return s;
      },
      async list() {
        return { data: [] };
      },
      async context() {
        if (contextError) throw contextError;
        return messages;
      },
    },
    model: {
      async list(input) {
        calls.modelList.push(input);
        if (modelListError) throw modelListError;
        return modelList;
      },
      async default(input) {
        calls.modelDefault.push(input);
        if (modelDefaultError) throw modelDefaultError;
        return modelDefault;
      },
    },
  };
  if (agents !== null) {
    ctx.agent = {
      async list() {
        calls.agentList.push(true);
        if (agentListError) throw agentListError;
        return { data: agents };
      },
    };
  }
  return ctx;
}

test("state.getSessionDetails 组合状态、累计 tokens、最新调用与模型限制", async () => {
  const info = {
    id: "ses_a",
    title: "托管A",
    agent: "orchestrator",
    parentID: "ses_parent",
    model: { providerID: "p", id: "m" },
    location: { directory: "/tmp/demo" },
    outcome: "succeeded",
    cost: 0.0123,
    tokens: SESSION_TOKENS,
    time: { created: 1, updated: 2 },
  };
  const messages = [
    { type: "user", text: "任务" },
    {
      type: "assistant",
      model: { providerID: "p", id: "m", variant: "high" },
      tokens: LAST_CALL_TOKENS,
      cost: 0.002,
      time: { created: 10, completed: 1700000000000 },
      content: [{ type: "text", text: "完成" }],
    },
  ];
  const modelList = {
    location: {},
    data: [
      {
        providerID: "p",
        id: "other",
        modelID: "other",
        name: "Other",
        limit: { context: 1000, output: 100 },
      },
      {
        providerID: "p",
        id: "m",
        modelID: "m",
        name: "Model M",
        limit: { context: 85000, input: 90000, output: 4096 },
      },
    ],
  };
  const ctx = createDetailsCtx({
    info: { ...info },
    messages,
    modelList,
  });
  const state = createStateTracker(ctx);
  const details = await state.getSessionDetails("ses_a");

  assert.equal(details.sessionID, "ses_a");
  assert.equal(details.title, "托管A");
  assert.equal(details.state, "idle");
  assert.equal(details.outcome, "succeeded");
  assert.equal(details.settled, true);
  assert.equal(details.parentID, "ses_parent");
  assert.equal(details.cumulativeTokens.total, 1600);
  assert.equal(details.cost, 0.0123);
  assert.ok(Math.abs(details.cumulativeTokens.cacheHitRate - (300 / 1350) * 100) < 1e-9);
  assert.equal(details.latestCall.usage.total, 970);
  assert.equal(details.latestCall.cost, 0.002);
  assert.deepEqual(details.latestCall.model, { providerID: "p", id: "m", variant: "high" });
  assert.equal(details.latestInputContext, 850);
  assert.equal(details.contextLimit, 85000);
  assert.ok(Math.abs(details.contextUsagePercent - 1.0) < 1e-9);
  assert.equal(details.modelName, "Model M");
  assert.equal(details.modelSource, "session");
  assert.deepEqual(ctx.calls.modelList[0], { location: { directory: "/tmp/demo" } });

  const text = formatSessionDetails(details);
  assert.ok(text.includes("最近一次调用: model=p/m#high"), text);
  assert.ok(text.includes("缓存命中率: 22.2%"), text);
  assert.ok(text.includes("最近一次输入上下文: 850 / 85000（1.0%）"), text);
  // 该工具不读取输出摘要
  assert.equal(details.lastOutputOmitted, true);
});

test("state.getSessionDetails 对缺失 model.list / context / tokens 容错", async () => {
  const info = {
    id: "ses_a",
    title: "无用量会话",
    agent: "orchestrator",
    model: { providerID: "p", id: "missing" },
    location: { directory: "/tmp/demo" },
    outcome: "succeeded",
    time: { created: 1, updated: 2 },
  };
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  let details;
  let limitDetails;
  try {
    // model.list 报错、context 报错
    const ctx = createDetailsCtx({
      info: { ...info },
      modelList: { data: [] },
      modelListError: new Error("model list unavailable"),
      contextError: new Error("context unavailable"),
    });
    const state = createStateTracker(ctx);
    details = await state.getSessionDetails("ses_a");

    // model.list 返回但找不到模型
    const ctx2 = createDetailsCtx({
      info: { ...info },
      modelList: { data: [{ providerID: "p", id: "other", name: "Other" }] },
      messages: [],
    });
    const state2 = createStateTracker(ctx2);
    limitDetails = await state2.getSessionDetails("ses_a");
  } finally {
    console.error = originalError;
  }

  assert.equal(details.sessionID, "ses_a");
  assert.equal(details.cumulativeTokens, null);
  assert.equal(details.cost, null);
  assert.equal(details.latestCall, null);
  assert.equal(details.modelLimit, null);
  assert.equal(details.contextUsagePercent, null);
  assert.ok(errors.some((args) => String(args.join(" ")).includes("model list unavailable")));
  assert.ok(errors.some((args) => String(args.join(" ")).includes("context unavailable")));

  assert.equal(limitDetails.modelLimit, null);
  assert.equal(limitDetails.latestInputContext, null);
  const missingText = formatSessionDetails(details);
  assert.ok(missingText.includes("模型 ID: p/missing"), missingText);
  assert.ok(missingText.includes("模型名: 未知"), missingText);
  assert.ok(missingText.includes("上下文限制: 未知"), missingText);
});

test("state.getSessionDetails 模型解析兜底：latest_message > agent_default > global_default（含 modelSource）", async () => {
  const modelList = {
    data: [
      { id: "mod", modelID: "mod", providerID: "prov", name: "Latest Model", limit: { context: 5000 } },
      { id: "agent-m", modelID: "agent-m", providerID: "p", name: "Agent Model", limit: { context: 6000 } },
      { id: "global-m", modelID: "global-m", providerID: "g", name: "Global Model", limit: { context: 7000 } },
    ],
  };

  // 1) info.model 缺失 -> 用最新 assistant 消息（不要求带 tokens）
  const infoNoModel = {
    id: "ses_a",
    title: "无模型会话",
    agent: "orchestrator",
    location: { directory: "/tmp/demo" },
    outcome: "succeeded",
    time: { created: 1, updated: 2 },
  };
  const latestMsg = [
    { type: "user", text: "hi" },
    {
      type: "assistant",
      model: { provider: "prov", modelID: "mod", variant: "high" },
      content: [{ type: "text", text: "ok" }],
      time: { created: 10 },
    },
  ];
  const ctxLatest = createDetailsCtx({
    info: { ...infoNoModel },
    messages: latestMsg,
    modelList,
    agents: [],
    modelDefault: { data: { providerID: "g", id: "global-m" } },
  });
  const latestDetails = await createStateTracker(ctxLatest).getSessionDetails("ses_a");
  assert.deepEqual(latestDetails.model, { providerID: "prov", id: "mod", variant: "high" });
  assert.equal(latestDetails.modelSource, "latest_message");
  assert.equal(latestDetails.modelName, "Latest Model");
  assert.equal(latestDetails.contextLimit, 5000);
  const latestText = formatSessionDetails(latestDetails);
  assert.ok(latestText.includes("模型 ID: prov/mod#high"), latestText);
  assert.ok(latestText.includes("来源: latest_message"), latestText);

  // 2) 无 session model、无消息 model -> agent 默认模型
  const ctxAgent = createDetailsCtx({
    info: { ...infoNoModel },
    messages: [],
    modelList,
    agents: [{ id: "orchestrator", name: "Orchestrator", model: { providerID: "p", id: "agent-m", variant: "low" } }],
    modelDefault: { data: { providerID: "g", id: "global-m" } },
  });
  const agentDetails = await createStateTracker(ctxAgent).getSessionDetails("ses_a");
  assert.deepEqual(agentDetails.model, { providerID: "p", id: "agent-m", variant: "low" });
  assert.equal(agentDetails.modelSource, "agent_default");
  assert.equal(agentDetails.modelName, "Agent Model");
  assert.ok(formatSessionDetails(agentDetails).includes("来源: agent_default"));

  // 3) agent 也没有默认模型 -> 全局默认模型
  const ctxGlobal = createDetailsCtx({
    info: { ...infoNoModel },
    messages: [],
    modelList,
    agents: [{ id: "orchestrator", name: "Orchestrator", model: null }],
    modelDefault: { data: { providerID: "g", id: "global-m" } },
  });
  const globalDetails = await createStateTracker(ctxGlobal).getSessionDetails("ses_a");
  assert.deepEqual(globalDetails.model, { providerID: "g", id: "global-m" });
  assert.equal(globalDetails.modelSource, "global_default");
  assert.equal(globalDetails.modelName, "Global Model");

  // 4) 全部缺失 -> model null, source null
  const ctxNone = createDetailsCtx({ info: { ...infoNoModel }, messages: [] });
  const noneDetails = await createStateTracker(ctxNone).getSessionDetails("ses_a");
  assert.equal(noneDetails.model, null);
  assert.equal(noneDetails.modelSource, null);
  assert.ok(formatSessionDetails(noneDetails).includes("模型 ID: 未知"));
});

test("getStatusDetails 模型解析：优先 session，其次（已读消息时）latest_message；includeOutput=false 时不读消息而回退 agent_default", async () => {
  const modelList = {
    data: [
      { id: "msg-m", modelID: "msg-m", providerID: "p", name: "Msg Model" },
      { id: "agent-m", modelID: "agent-m", providerID: "p", name: "Agent Model" },
    ],
  };
  const baseInfo = {
    id: "ses_a",
    title: "状态会话",
    agent: "orchestrator",
    location: { directory: "/tmp/demo" },
    outcome: "succeeded",
    time: { created: 1, updated: 2 },
  };
  const messages = [
    {
      type: "assistant",
      model: { providerID: "p", modelID: "msg-m" },
      content: [{ type: "text", text: "done" }],
    },
  ];
  const ctx = createDetailsCtx({
    info: { ...baseInfo },
    messages,
    modelList,
    agents: [{ id: "orchestrator", model: { providerID: "p", id: "agent-m" } }],
  });
  const state = createStateTracker(ctx);

  const withOutput = await state.getStatusDetails("ses_a", { includeOutput: true });
  assert.deepEqual(withOutput.model, { providerID: "p", id: "msg-m" });
  assert.equal(withOutput.modelSource, "latest_message");
  assert.equal(withOutput.modelName, "Msg Model");
  const withOutputText = formatStatusDetails(withOutput);
  assert.ok(withOutputText.includes("模型 ID: p/msg-m（Msg Model）"), withOutputText);

  // includeOutput=false：不读 context，用 agent 默认模型兜底
  const withoutOutput = await state.getStatusDetails("ses_a", { includeOutput: false });
  assert.deepEqual(withoutOutput.model, { providerID: "p", id: "agent-m" });
  assert.equal(withoutOutput.modelSource, "agent_default");

  // info.model 存在时优先 session
  const infoWithModel = { ...baseInfo, model: { providerID: "p", id: "session-m" } };
  const ctxSession = createDetailsCtx({
    info: infoWithModel,
    messages,
    modelList,
    agents: [{ id: "orchestrator", model: { providerID: "p", id: "agent-m" } }],
  });
  const sessionDetails = await createStateTracker(ctxSession).getStatusDetails("ses_a");
  assert.deepEqual(sessionDetails.model, { providerID: "p", id: "session-m" });
  assert.equal(sessionDetails.modelSource, "session");
});

test("模型默认值：status/details 在无 session model 时显示默认模型与来源（ctx.model.default 两种形状）", async () => {
  const modelList = {
    data: [
      { id: "agent-m", modelID: "agent-m", providerID: "p", name: "Agent Model", limit: { context: 6000 } },
      { id: "global-m", modelID: "global-m", providerID: "g", name: "Global Model", limit: { context: 7000 } },
    ],
  };
  const infoNoModel = {
    id: "ses_a",
    title: "默认模型会话",
    agent: "orchestrator",
    location: { directory: "/tmp/demo" },
    outcome: "succeeded",
    time: { created: 1, updated: 2 },
  };

  // agent 默认 -> status/details 都标明未显式指定与来源
  const ctxAgent = createDetailsCtx({
    info: { ...infoNoModel },
    messages: [],
    modelList,
    agents: [{ id: "orchestrator", name: "Orchestrator", model: { providerID: "p", id: "agent-m" } }],
    modelDefault: { data: { providerID: "g", id: "global-m" } },
  });
  const stateAgent = createStateTracker(ctxAgent);
  const statusAgent = await stateAgent.getStatusDetails("ses_a", { includeOutput: false });
  assert.deepEqual(statusAgent.model, { providerID: "p", id: "agent-m" });
  assert.equal(statusAgent.modelSource, "agent_default");
  assert.equal(statusAgent.modelName, "Agent Model");
  assert.equal(statusAgent.modelLimit.context, 6000);
  const statusAgentText = formatStatusDetails(statusAgent);
  assert.ok(statusAgentText.includes("模型 ID: p/agent-m（Agent Model）（未显式指定，采用默认/推断；来源: agent_default）"), statusAgentText);
  const detailsAgent = await stateAgent.getSessionDetails("ses_a");
  const detailsAgentText = formatSessionDetails(detailsAgent);
  assert.ok(detailsAgentText.includes("模型 ID: p/agent-m"), detailsAgentText);
  assert.ok(detailsAgentText.includes("来源: agent_default（会话未显式指定，采用默认）"), detailsAgentText);

  // 无 agent 默认 -> 全局默认；ctx.model.default 直接返回对象（非 {data}）
  const ctxGlobal = createDetailsCtx({
    info: { ...infoNoModel },
    messages: [],
    modelList,
    agents: [{ id: "orchestrator", name: "Orchestrator", model: null }],
    modelDefault: { providerID: "g", id: "global-m" },
  });
  const stateGlobal = createStateTracker(ctxGlobal);
  const statusGlobal = await stateGlobal.getStatusDetails("ses_a", { includeOutput: false });
  assert.deepEqual(statusGlobal.model, { providerID: "g", id: "global-m" });
  assert.equal(statusGlobal.modelSource, "global_default");
  const statusGlobalText = formatStatusDetails(statusGlobal);
  assert.ok(statusGlobalText.includes("未显式指定"), statusGlobalText);
  assert.ok(statusGlobalText.includes("来源: global_default"), statusGlobalText);
  assert.ok(statusGlobalText.includes("g/global-m（Global Model）"), statusGlobalText);
  const detailsGlobal = await stateGlobal.getSessionDetails("ses_a");
  assert.deepEqual(detailsGlobal.model, { providerID: "g", id: "global-m" });
  const detailsGlobalText = formatSessionDetails(detailsGlobal);
  assert.ok(detailsGlobalText.includes("来源: global_default（会话未显式指定，采用默认）"), detailsGlobalText);
  assert.ok(detailsGlobalText.includes("模型名: Global Model"), detailsGlobalText);

  // 都解析不到才显示未知
  const ctxNone = createDetailsCtx({
    info: { ...infoNoModel },
    messages: [],
    modelList: { data: [] },
  });
  const stateNone = createStateTracker(ctxNone);
  const detailsNone = await stateNone.getSessionDetails("ses_a");
  assert.equal(detailsNone.model, null);
  assert.equal(detailsNone.modelSource, null);
  const noneText = formatSessionDetails(detailsNone);
  assert.ok(noneText.includes("模型 ID: 未知"), noneText);
  assert.ok(!noneText.includes("（未指定）"), noneText);
});

test("details 展示 failureReason（事件错误或 assistant 错误兜底）与项目字段", async () => {
  const info = {
    id: "ses_a",
    title: "失败详情",
    agent: "orchestrator",
    projectID: "prj_1",
    subpath: "sub",
    location: { directory: "/tmp/demo" },
    outcome: "failed",
    time: { created: 1, updated: 2 },
  };
  const messages = [
    { type: "user", text: "任务" },
    { type: "assistant", error: { type: "APIError", message: "rate limited", status: 429 } },
  ];
  const ctx = createDetailsCtx({ info: { ...info }, messages });
  ctx.location = {
    directory: "/tmp/demo",
    project: { id: "prj_1", directory: "/home/proj1" },
  };
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "session.execution.failed",
    data: { sessionID: "ses_a" },
  });
  const details = await state.getSessionDetails("ses_a");
  assert.equal(details.failureReason, "APIError: rate limited (status=429)");
  assert.equal(details.projectID, "prj_1");
  assert.equal(details.projectName, "proj1");
  assert.equal(details.projectDirectory, "/home/proj1");
  assert.equal(details.workspace, "/tmp/demo");
  assert.equal(details.subpath, "sub");
  assert.equal(details.sessionPath, "/tmp/demo/sub");

  const text = formatSessionDetails(details);
  assert.ok(text.includes("失败原因: APIError: rate limited (status=429)"), text);
  assert.ok(text.includes("所属项目: proj1 | projectID: prj_1"), text);
  assert.ok(text.includes("所属工作区: /tmp/demo | 会话路径: /tmp/demo/sub"), text);
  assert.ok(text.includes("项目目录: /home/proj1"), text);
});

test("details 中断原因与 pendingPermissions 展示", async () => {
  const info = {
    id: "ses_a",
    title: "中断会话",
    agent: "orchestrator",
    location: { directory: "/tmp/demo" },
    outcome: "interrupted",
    time: { created: 1, updated: 2 },
  };
  const ctx = createDetailsCtx({ info: { ...info }, messages: [] });
  const state = createStateTracker(ctx);
  await state.handleEvent({
    type: "session.execution.interrupted",
    data: { sessionID: "ses_a", reason: "user cancelled" },
  });
  const details = await state.getSessionDetails("ses_a");
  assert.equal(details.outcome, "interrupted");
  assert.equal(details.interruptReason, "user cancelled");
  assert.equal(details.failureReason, null);
  const text = formatSessionDetails(details);
  assert.ok(text.includes("中断原因: user cancelled"), text);
  assert.ok(!text.includes("失败原因:"), text);
});
