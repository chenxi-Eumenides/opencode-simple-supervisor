import { test } from "node:test";
import assert from "node:assert/strict";
import {
  summarizeTokenUsage,
  findLatestAssistantUsage,
  findModelInfo,
  formatSessionDetails,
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
    "模型: p/m#high | 模型名: Model M | 上下文限制: context=85000 | input=90000 | output=4096",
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
  assert.ok(sparse.includes("模型: 未知"), sparse);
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
} = {}) {
  const calls = { modelList: [] };
  const sessionMap = new Map([["ses_a", info]]);
  return {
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
    },
  };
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
  assert.ok(formatSessionDetails(details).includes("模型: p/missing | 模型名: 未知 | 上下文限制: 未知"));
});
