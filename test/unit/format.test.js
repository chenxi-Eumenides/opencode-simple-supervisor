import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseModel,
  normalizeModelRef,
  normalizeModelEntries,
  formatModel,
  formatModelList,
  findLatestAssistantModel,
  modelsEqual,
  resolveAgentKeyFromList,
  shorten,
  buildSupervisorEnvelope,
  extractAssistantText,
  findLastAssistantText,
  formatMessageLine,
  formatRecentMessages,
  formatStatusDetails,
  formatSessionList,
  filterOutSupervisorSessions,
  formatWatchEventMessage,
  formatPeriodicWatchMessage,
  formatPolicyList,
  formatWatchRuleList,
  normalizeSessionList,
  normalizeAgentList,
  normalizeMessages,
  formatTime,
} from "../../src/format.js";

test("parseModel 解析 provider/model 与 variant", () => {
  assert.deepEqual(parseModel("openai/gpt-4o"), { providerID: "openai", id: "gpt-4o" });
  assert.deepEqual(parseModel(" openai/gpt-4o#high "), {
    providerID: "openai",
    id: "gpt-4o",
    variant: "high",
  });
  // model id 中允许包含 /
  assert.deepEqual(parseModel("openrouter/anthropic/claude-3.5#default"), {
    providerID: "openrouter",
    id: "anthropic/claude-3.5",
    variant: "default",
  });
});

test("parseModel 拒绝非法格式并给出明确错误", () => {
  assert.throws(() => parseModel(""), /不能为空/);
  assert.throws(() => parseModel("gpt-4o"), /格式无效/);
  assert.throws(() => parseModel("/gpt-4o"), /格式无效/);
  assert.throws(() => parseModel("openai/"), /格式无效/);
  assert.throws(() => parseModel("openai/gpt-4o#"), /variant 不能为空/);
  assert.throws(() => parseModel(123), /必须是字符串/);
});

test("formatModel 与 normalizeModelRef", () => {
  assert.equal(formatModel({ providerID: "openai", id: "gpt-4o" }), "openai/gpt-4o");
  assert.equal(
    formatModel({ providerID: "openai", id: "gpt-4o", variant: "high" }),
    "openai/gpt-4o#high",
  );
  assert.equal(formatModel(null), "（未指定）");
  assert.equal(normalizeModelRef("bad"), null);
  assert.deepEqual(normalizeModelRef("a/b#x"), { providerID: "a", id: "b", variant: "x" });
  // 兼容 modelID / provider 字段，且模型 id 可包含 /
  assert.deepEqual(
    normalizeModelRef({
      provider: "magpie",
      modelID: "opencode-go/deepseek-v4.1-flash",
      variant: "high",
    }),
    { providerID: "magpie", id: "opencode-go/deepseek-v4.1-flash", variant: "high" },
  );
  assert.deepEqual(
    normalizeModelRef({ providerID: "magpie", id: "opencode-go/deepseek-v4.1-flash" }),
    { providerID: "magpie", id: "opencode-go/deepseek-v4.1-flash" },
  );
  assert.equal(formatModel({ provider: "p", modelID: "a/b" }), "p/a/b");
});

test("normalizeModelEntries 规范化模型条目并跳过缺 providerID/modelID 的项", () => {
  const entries = normalizeModelEntries({
    data: [
      {
        id: "m1",
        modelID: "m1",
        providerID: "provA",
        name: "Model One",
        enabled: true,
        status: "active",
        variants: [{ id: "low" }, { id: "high" }, "low", "max"],
      },
      { providerID: "provB", id: "m2", modelID: "m2", variants: ["x"] }, // enabled 缺省 -> true
      { id: "m3", modelID: "m3", providerID: "provC", enabled: false, status: "disabled" },
      { providerID: "provA", name: "Missing ID" },
      { id: "m4", modelID: "m4", name: "Missing Provider" },
      null,
    ],
  });
  assert.equal(entries.length, 3);
  assert.deepEqual(entries[0], {
    providerID: "provA",
    modelID: "m1",
    id: "m1",
    name: "Model One",
    variants: ["low", "high", "max"],
    enabled: true,
    status: "active",
  });
  assert.equal(entries[1].enabled, true);
  assert.equal(entries[1].status, "active");
  assert.equal(entries[1].variants[0], "x");
  assert.equal(entries[2].enabled, false);
  assert.equal(entries[2].status, "disabled");
});

test("formatModelList 过滤 provider/filter/disabled/variants 并输出可读列表", () => {
  const entries = normalizeModelEntries({
    data: [
      { id: "m1", modelID: "m1", providerID: "provA", name: "Model One", enabled: true, status: "active", variants: [{ id: "low" }, { id: "high" }] },
      { id: "m2", modelID: "m2", providerID: "provA", name: "Disabled Model", enabled: false, status: "disabled", variants: [] },
      { id: "m3", modelID: "m3", providerID: "provB", name: "Beta Model", enabled: true, status: "beta", variants: ["max"] },
      { id: "m4", modelID: "m4", providerID: "provC", name: "", enabled: true, status: "active", variants: [] },
    ],
  });

  const all = formatModelList({ entries, directory: "/tmp/demo" });
  assert.ok(all.includes("directory=/tmp/demo"));
  assert.ok(all.includes("命中 3 个"));
  assert.ok(all.includes("model 写法: provider/model 或 provider/model#variant"));
  assert.ok(all.includes("- provA/m1 | 名称: Model One | 变体: #low, #high | 状态: active"));
  assert.ok(all.includes("- provC/m4 | 名称: 未知 | 变体: 无 | 状态: active"));
  assert.ok(!all.includes("provA/m2"));
  assert.ok(all.includes("（已隐藏 1 个禁用模型；include_disabled=true 可显示）"));

  const disabled = formatModelList({ entries, provider: "PROVA", includeDisabled: true });
  assert.ok(disabled.includes("provA/m1"));
  assert.ok(disabled.includes("provA/m2"));
  assert.ok(!disabled.includes("provB/m3"));
  assert.ok(!disabled.includes("已隐藏"));

  const filtered = formatModelList({ entries, filter: "beta" });
  assert.ok(filtered.includes("provB/m3"));
  assert.ok(!filtered.includes("provA/m1"));

  const noVariants = formatModelList({ entries, filter: "Model One", includeVariants: false });
  assert.ok(noVariants.includes("- provA/m1 | 名称: Model One | 状态: active"));
  assert.ok(!noVariants.includes("变体:"));

  const empty = formatModelList({ entries, filter: "nothing" });
  assert.ok(empty.includes("（没有匹配的模型）"));
});

test("findLatestAssistantModel 取最后一条带 model 的 assistant 消息（不要求 tokens）", () => {
  const messages = [
    { type: "assistant", model: { providerID: "p", id: "old" }, tokens: { input: 1 } },
    { type: "assistant", content: [{ type: "text", text: "no model" }] },
    { type: "assistant", model: { provider: "magpie", modelID: "opencode-go/deepseek-v4.1-flash", variant: "high" } },
    { type: "user", text: "hi" },
  ];
  assert.deepEqual(findLatestAssistantModel(messages), {
    providerID: "magpie",
    id: "opencode-go/deepseek-v4.1-flash",
    variant: "high",
  });
  assert.equal(findLatestAssistantModel([{ type: "assistant", content: [] }]), null);
  assert.equal(findLatestAssistantModel(null), null);
});

test("modelsEqual：variant 缺省/default 等价，大小写不敏感", () => {
  assert.equal(modelsEqual({ providerID: "a", id: "b" }, { providerID: "a", id: "b", variant: "default" }), true);
  assert.equal(modelsEqual({ providerID: "a", id: "b" }, { providerID: "a", id: "b", variant: "" }), true);
  assert.equal(modelsEqual({ providerID: "a", id: "b", variant: "HIGH" }, { providerID: "a", id: "b", variant: "high" }), true);
  assert.equal(modelsEqual({ providerID: "a", id: "b" }, { providerID: "a", id: "b", variant: "high" }), false);
  assert.equal(modelsEqual({ providerID: "a", id: "b" }, { providerID: "a", id: "c" }), false);
  assert.equal(modelsEqual({ providerID: "a", id: "b" }, { providerID: "x", id: "b" }), false);
  assert.equal(modelsEqual(null, null), true);
  assert.equal(modelsEqual(null, { providerID: "a", id: "b" }), false);
});

test("resolveAgentKeyFromList 兼容数组与 {data} 并按 id/name 解析", () => {
  const list = {
    data: [
      { id: "oracle", name: "Oracle" },
      { id: "explorer", name: "Explorer Agent" },
    ],
  };
  assert.deepEqual(resolveAgentKeyFromList(list, "ORACLE"), {
    key: "oracle",
    resolved: true,
    id: "oracle",
    name: "Oracle",
  });
  assert.equal(resolveAgentKeyFromList(list, "explorer agent").key, "explorer");
  const unresolved = resolveAgentKeyFromList(list, " Unknown-Agent ");
  assert.equal(unresolved.resolved, false);
  assert.equal(unresolved.key, "unknown-agent");
  assert.equal(normalizeAgentList(list).length, 2);
  assert.equal(normalizeAgentList(undefined).length, 0);
});

test("shorten 截断并注明总长度", () => {
  assert.equal(shorten("hello", 10), "hello");
  const s = shorten("0123456789", 4);
  assert.ok(s.startsWith("0123"));
  assert.ok(s.includes("共 10 字符"));
});

test("buildSupervisorEnvelope 生成固定来源信封", () => {
  const envelope = buildSupervisorEnvelope("请处理任务");
  assert.equal(
    envelope,
    ["[SUPERVISOR MESSAGE] From: supervisor agent", "---", "请处理任务"].join("\n"),
  );
});

test("buildSupervisorEnvelope 去除模型误加的重复信封头", () => {
  const sameLine = buildSupervisorEnvelope("[SUPERVISOR MESSAGE] 用户要求：处理任务");
  assert.equal(
    sameLine,
    ["[SUPERVISOR MESSAGE] From: supervisor agent", "---", "用户要求：处理任务"].join("\n"),
  );
  const oneLineHeader = buildSupervisorEnvelope(
    "[SUPERVISOR MESSAGE] From: supervisor agent\n---\n用户要求：处理任务",
  );
  assert.equal(
    oneLineHeader,
    ["[SUPERVISOR MESSAGE] From: supervisor agent", "---", "用户要求：处理任务"].join("\n"),
  );
  const fullHeader = buildSupervisorEnvelope(
    "[SUPERVISOR MESSAGE]\nFrom: supervisor agent\n---\n用户要求：处理任务",
  );
  assert.equal(
    fullHeader,
    ["[SUPERVISOR MESSAGE] From: supervisor agent", "---", "用户要求：处理任务"].join("\n"),
  );
  const repeated = buildSupervisorEnvelope("[SUPERVISOR MESSAGE] [SUPERVISOR MESSAGE] 正文");
  assert.equal(
    repeated,
    ["[SUPERVISOR MESSAGE] From: supervisor agent", "---", "正文"].join("\n"),
  );
});

test("extractAssistantText 只取 text，跳过 reasoning/tool", () => {
  const msg = {
    type: "assistant",
    content: [
      { type: "reasoning", text: "思考过程" },
      { type: "text", text: "第一段" },
      { type: "tool", name: "bash" },
      { type: "text", text: "   " },
      { type: "text", text: "第二段" },
    ],
  };
  assert.equal(extractAssistantText(msg), "第一段\n第二段");
  assert.equal(extractAssistantText({ type: "user", text: "hi" }), "");

  const messages = [
    { type: "user", text: "问题" },
    { type: "assistant", content: [{ type: "reasoning", text: "只有思考" }] },
    { type: "assistant", content: [{ type: "text", text: "最终答案" }] },
    { type: "idle", outcome: "succeeded" },
  ];
  assert.equal(findLastAssistantText(messages), "最终答案");
  assert.equal(findLastAssistantText([{ type: "user", text: "x" }]), "");
});

test("formatMessageLine 与 formatRecentMessages", () => {
  assert.equal(
    formatMessageLine({ type: "assistant", content: [{ type: "tool", name: "bash" }] }),
    "[assistant]\n[tool: bash]",
  );
  assert.equal(
    formatMessageLine({ type: "assistant", content: [{ type: "reasoning", text: "r" }] }),
    null,
  );
  assert.equal(formatMessageLine({ type: "user", text: "  " }), null);
  assert.equal(formatMessageLine({ type: "idle", outcome: "failed" }), "[idle] outcome=failed");
  assert.equal(formatMessageLine({ type: "synthetic", text: "watch 通知" }), "[synthetic]\nwatch 通知");

  const messages = [
    { type: "user", text: "第一条" },
    { type: "assistant", content: [{ type: "text", text: "第二条" }] },
    { type: "idle", outcome: "succeeded" },
  ];
  const out = formatRecentMessages({ sessionID: "ses_1", title: "测试", messages, limit: 2 });
  assert.ok(out.includes("最近 2 条消息"));
  assert.ok(out.includes("[assistant]"));
  assert.ok(out.includes("[idle] outcome=succeeded"));
  assert.ok(!out.includes("[user]"));
});

test("formatStatusDetails / formatSessionList 输出关键字段", () => {
  const details = {
    sessionID: "ses_1",
    title: "演示会话",
    agent: "orchestrator",
    model: { providerID: "openai", id: "gpt-4o" },
    modelName: "GPT-4o",
    directory: "/tmp/demo",
    state: "idle",
    outcome: "succeeded",
    settled: true,
    permissionWaiting: false,
    pendingPermissionCount: 0,
    createdAt: 1700000000000,
    updatedAt: 1700000005000,
    descendantCount: 1,
    activeDescendants: [],
    descendants: [
      { id: "ses_child", title: "子会话", agent: "oracle", state: "idle", outcome: "succeeded", depth: 1 },
    ],
    lastOutput: { preview: "任务完成摘要", text: "任务完成摘要", truncated: false, fullLength: 6 },
    lastOutputOmitted: false,
  };
  const text = formatStatusDetails(details, { includeDescendants: true });
  assert.ok(text.includes("演示会话"));
  assert.ok(text.includes("ses_1"));
  assert.ok(text.includes("settled: true"));
  assert.ok(text.includes("模型 ID: openai/gpt-4o（GPT-4o）"));
  assert.ok(text.includes("ses_child"));
  assert.ok(text.includes("任务完成摘要"));

  const list = formatSessionList({
    sessions: [
      {
        id: "ses_2",
        title: "另一个",
        agent: "orchestrator",
        model: { providerID: "p", id: "m" },
        location: { directory: "/d" },
        time: { updated: 1700000000000 },
      },
    ],
    stateOf: () => ({ state: "running", outcome: null }),
    directory: "/d",
    includeChildren: false,
  });
  assert.ok(list.includes("[running] 另一个 (ses_2)"));
  assert.ok(list.includes("p/m"));
});

test("watch 通知模板包含事件、会话与状态", () => {
  const details = {
    sessionID: "ses_t",
    title: "目标任务",
    state: "idle",
    outcome: "succeeded",
    settled: true,
    lastOutput: { preview: "完成" },
  };
  const eventMsg = formatWatchEventMessage({ event: "settled", targetDetails: details });
  assert.ok(eventMsg.startsWith("[opencode-simple-supervisor watch]\n"));
  assert.ok(eventMsg.includes("event: settled"));
  assert.ok(eventMsg.includes("目标任务 (ses_t)"));
  assert.ok(eventMsg.includes("state: idle (outcome: succeeded)"));

  const permMsg = formatWatchEventMessage({
    event: "permission-waiting",
    targetDetails: { ...details, state: "permission-waiting", outcome: null },
    extra: { action: "bash", resources: ["rm -rf /tmp/x"] },
  });
  assert.ok(permMsg.includes("permission: bash"));

  const periodic = formatPeriodicWatchMessage({ targetDetails: details, now: 1700000000000 });
  assert.ok(periodic.startsWith("[opencode-simple-supervisor periodic check]\n"));
  assert.ok(periodic.includes("settled: true"));
  assert.ok(periodic.includes("last_output_summary"));
});

test("策略/watch 列表摘要与列表归一化", () => {
  assert.ok(
    formatPolicyList([{ subagent: "oracle", providerID: "p", id: "m", variant: "high", set_by: "ses_s", updated_at: "t" }])
      .includes("oracle -> p/m#high"),
  );
  assert.equal(formatPolicyList([]), "（无）");
  const rules = [
    { target_session_id: "ses_a", events: ["settled", "failed"], interval_minutes: 5 },
  ];
  assert.ok(formatWatchRuleList(rules, () => "标题A").includes("events=[settled, failed]"));
  assert.ok(formatWatchRuleList(rules, () => "标题A").includes("interval=5 分钟"));

  assert.equal(normalizeSessionList([1]).length, 1);
  assert.equal(normalizeSessionList({ data: [1, 2] }).length, 2);
  assert.equal(normalizeMessages({ data: [1] }).length, 1);
  assert.equal(normalizeSessionList(null).length, 0);
});

test("filterOutSupervisorSessions 排除所有 supervisor 会话并统计数量", () => {
  const sessions = [
    { id: "ses_a", agent: "orchestrator" },
    { id: "ses_sup1", agent: "supervisor" },
    { id: "ses_child", agent: "oracle", parentID: "ses_a" },
    { id: "ses_sup2", agent: "supervisor", parentID: "ses_x" },
  ];
  const { sessions: kept, ignoredCount } = filterOutSupervisorSessions(sessions);
  assert.equal(ignoredCount, 2);
  assert.deepEqual(
    kept.map((s) => s.id),
    ["ses_a", "ses_child"],
  );
  assert.deepEqual(filterOutSupervisorSessions(null), { sessions: [], ignoredCount: 0 });
  assert.deepEqual(filterOutSupervisorSessions([]), { sessions: [], ignoredCount: 0 });
});

test("formatSessionList 头部注明已忽略的 supervisor 会话数量", () => {
  const list = formatSessionList({
    sessions: [{ id: "ses_3", title: "托管", agent: "orchestrator" }],
    stateOf: () => ({ state: "idle", outcome: "succeeded" }),
    ignoredSupervisorCount: 3,
  });
  assert.ok(list.split("\n")[0].includes("共 1 个"), list);
  assert.ok(list.split("\n")[0].includes("已忽略 3 个 supervisor 会话"), list);
});

test("formatTime 处理毫秒/秒与非法值", () => {
  assert.equal(formatTime(1700000000000), "2023-11-14 22:13:20Z");
  assert.equal(formatTime(1700000000), "2023-11-14 22:13:20Z");
  assert.equal(formatTime(null), "-");
  assert.equal(formatTime("not-a-date"), "-");
});

test("formatStatusDetails 模型 ID 兜底：无法解析显示 未知（不显示 未指定）", () => {
  const text = formatStatusDetails({
    sessionID: "ses_x",
    title: "无模型",
    agent: null,
    model: null,
    directory: "/tmp/demo",
    state: "idle",
    outcome: "succeeded",
    settled: true,
    permissionWaiting: false,
    createdAt: 1,
    updatedAt: 2,
    descendantCount: 0,
    activeDescendants: [],
    lastOutputOmitted: true,
  });
  assert.ok(text.includes("模型 ID: 未知"), text);
  assert.ok(!text.includes("（未指定）"), text);
});
