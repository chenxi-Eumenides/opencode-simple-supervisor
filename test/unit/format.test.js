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
  formatSessionDetails,
  formatSessionList,
  filterOutSupervisorSessions,
  formatWatchEventMessage,
  formatPolicyList,
  formatFormRequestLines,
  formatFormDigestLines,
  normalizeSessionList,
  normalizeAgentList,
  normalizeMessages,
  formatTime,
  formatErrorReason,
  findLatestAssistantError,
  formatModelIdForDisplay,
  formatPermissionRequestLines,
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

test("会话通知模板包含事件、会话与状态，且不暴露 watch 字样", () => {
  const details = {
    sessionID: "ses_t",
    title: "目标任务",
    state: "idle",
    outcome: "succeeded",
    settled: true,
    lastOutput: { preview: "完成" },
  };
  const eventMsg = formatWatchEventMessage({ event: "settled", targetDetails: details });
  assert.ok(eventMsg.startsWith("[opencode-simple-supervisor] 会话通知\n"));
  assert.ok(!eventMsg.toLowerCase().includes("watch"));
  assert.ok(eventMsg.includes("event: settled"));
  assert.ok(eventMsg.includes("目标任务 (ses_t)"));
  assert.ok(eventMsg.includes("state: idle (outcome: succeeded)"));

  const permMsg = formatWatchEventMessage({
    event: "permission-waiting",
    targetDetails: { ...details, state: "permission-waiting", outcome: null },
    extra: { action: "bash", resources: ["rm -rf /tmp/x"] },
  });
  assert.ok(permMsg.includes("permission: bash"));
  assert.ok(!permMsg.toLowerCase().includes("watch"));
  assert.ok(permMsg.includes("supervisor_permission_reply("), permMsg);
  assert.ok(!permMsg.includes("supervisor_reply_permission"));
});

test("策略摘要与列表归一化", () => {
  assert.ok(
    formatPolicyList([{ subagent: "oracle", providerID: "p", id: "m", variant: "high", set_by: "ses_s", updated_at: "t" }])
      .includes("oracle -> p/m#high"),
  );
  assert.equal(formatPolicyList([]), "（无）");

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

test("formatErrorReason 支持多种错误形状且不输出 [object Object]", () => {
  assert.equal(formatErrorReason(null), null);
  assert.equal(formatErrorReason(undefined), null);
  assert.equal(formatErrorReason(""), null);
  assert.equal(formatErrorReason("  plain error  "), "plain error");
  assert.equal(formatErrorReason(new Error("boom")), "boom");
  assert.equal(
    formatErrorReason({ type: "APIError", message: "rate limited", status: 429 }),
    "APIError: rate limited (status=429)",
  );
  assert.equal(
    formatErrorReason({ message: "too many", reason: "quota", retryAfterMs: 5000 }),
    "too many (reason=quota, retryAfterMs=5000)",
  );
  assert.equal(
    formatErrorReason({ message: "bad gateway", response: { status: 502, body: "upstream down" } }),
    "bad gateway (status=502, body=upstream down)",
  );
  assert.equal(
    formatErrorReason({ error: { type: "ProviderError", message: "nested failure" } }),
    "ProviderError: nested failure",
  );
  const fromJson = formatErrorReason({ code: 42 });
  assert.ok(fromJson && fromJson.includes("42") && !fromJson.includes("[object Object]"));
  const long = formatErrorReason("x".repeat(600));
  assert.ok(long.length < 600 && long.includes("已截断"));
  // 嵌套 Error 对象
  assert.equal(formatErrorReason({ error: new Error("inner boom") }), "inner boom");
});

test("findLatestAssistantError 逆序查找 assistant 错误", () => {
  const messages = [
    { type: "assistant", error: { message: "old failure" } },
    { type: "user", text: "hi" },
    { type: "assistant", content: [{ type: "text", text: "ok" }] },
    { type: "assistant", error: { type: "APIError", message: "rate limited", status: 429 } },
  ];
  assert.equal(findLatestAssistantError(messages), "APIError: rate limited (status=429)");
  // finish=error 且有文本
  assert.equal(
    findLatestAssistantError([
      { type: "assistant", finish: "error", content: [{ type: "text", text: "模型调用失败" }] },
    ]),
    "模型调用失败",
  );
  assert.equal(findLatestAssistantError([{ type: "assistant", error: { message: "x" } }, { type: "user", text: "y" }]), "x");
  assert.equal(findLatestAssistantError([{ type: "assistant", content: [{ type: "text", text: "ok" }] }]), null);
  assert.equal(findLatestAssistantError(null), null);
});

test("formatMessageLine / formatRecentMessages 展示 assistant 错误（即使无文本）", () => {
  assert.equal(
    formatMessageLine({ type: "assistant", error: { message: "rate limited" } }),
    "[assistant] 失败：rate limited",
  );
  const withText = formatMessageLine({
    type: "assistant",
    content: [{ type: "text", text: "部分输出" }],
    error: "boom",
  });
  assert.ok(withText.includes("[assistant]"));
  assert.ok(withText.includes("部分输出"));
  assert.ok(withText.includes("失败：boom"));

  const out = formatRecentMessages({
    sessionID: "ses_err",
    title: "出错会话",
    messages: [
      { type: "user", text: "任务" },
      { type: "assistant", error: { type: "APIError", message: "limit" } },
    ],
  });
  assert.ok(out.includes("[assistant] 失败：APIError: limit"), out);
});

test("formatModelIdForDisplay 导出并兼容空值", () => {
  assert.equal(formatModelIdForDisplay({ providerID: "p", id: "m" }, "Model M"), "p/m（Model M）");
  assert.equal(formatModelIdForDisplay({ providerID: "p", id: "m" }), "p/m");
  assert.equal(formatModelIdForDisplay(null), "未知");
});

test("formatPermissionRequestLines 输出完整权限请求字段", () => {
  const lines = formatPermissionRequestLines({
    id: "req_1",
    action: "bash",
    resources: ["rm -rf /tmp/x", { path: "/tmp/a" }, "third", "fourth"],
    save: ["bash"],
    metadata: { k: "v" },
    source: { type: "tool", id: "t1", messageID: "m1" },
    message: "执行脚本",
  }).join("\n");
  assert.ok(lines.includes("permission: bash (rm -rf /tmp/x, /tmp/a, third)"), lines);
  assert.ok(lines.includes("request: req_1"), lines);
  assert.ok(lines.includes("resources: rm -rf /tmp/x, /tmp/a, third, fourth"), lines);
  assert.ok(lines.includes("save: bash"), lines);
  assert.ok(lines.includes("message: 执行脚本"), lines);
  assert.ok(lines.includes("source: tool id=t1 messageID=m1"), lines);
  assert.ok(lines.includes('metadata: {"k":"v"}'), lines);
  assert.ok(lines.includes("options: once（仅本次允许）/ always（总是允许）/ reject（拒绝）"), lines);
});

test("formatStatusDetails 展示失败/中断原因与模型默认来源", () => {
  const base = {
    sessionID: "ses_f",
    title: "失败会话",
    agent: "orchestrator",
    model: { providerID: "p", id: "m" },
    modelSource: "agent_default",
    modelName: "Model M",
    directory: "/tmp/demo",
    state: "failed",
    outcome: "failed",
    settled: false,
    permissionWaiting: false,
    pendingPermissionCount: 0,
    createdAt: 1,
    updatedAt: 2,
    descendantCount: 0,
    activeDescendants: [],
    lastOutputOmitted: true,
  };
  const text = formatStatusDetails({ ...base, failureReason: "APIError: boom (status=500)" });
  assert.ok(text.includes("失败原因: APIError: boom (status=500)"), text);
  assert.ok(text.includes("未显式指定"), text);
  assert.ok(text.includes("来源: agent_default"), text);
  assert.ok(text.includes("p/m（Model M）"), text);

  const noReason = formatStatusDetails(base);
  assert.ok(noReason.includes("失败原因: 未知（宿主未提供错误信息）"), noReason);

  const interrupted = formatStatusDetails({
    ...base,
    state: "interrupted",
    outcome: "interrupted",
    modelSource: "session",
    interruptReason: "用户取消",
  });
  assert.ok(interrupted.includes("中断原因: 用户取消"), interrupted);
  assert.ok(!interrupted.includes("失败原因:"), interrupted);
  // session 来源不标注“未显式指定”
  assert.ok(!interrupted.includes("未显式指定"), interrupted);
});

test("formatSessionDetails 展示项目字段、失败原因、模型默认与权限请求摘要", () => {
  const text = formatSessionDetails({
    sessionID: "ses_d",
    title: "详情会话",
    state: "failed",
    outcome: "failed",
    settled: false,
    agent: "orchestrator",
    directory: "/work/proj/sub",
    parentID: null,
    projectName: "proj",
    projectID: "prj_1",
    workspace: "/work/proj",
    subpath: "sub",
    projectDirectory: "/work/proj",
    sessionPath: "/work/proj/sub",
    model: { providerID: "g", id: "global-m" },
    modelSource: "global_default",
    modelName: null,
    modelLimit: null,
    failureReason: "APIError: bad (status=500)",
    cumulativeTokens: null,
    cost: null,
    latestCall: null,
    latestInputContext: null,
    contextLimit: null,
    contextUsagePercent: null,
    descendantCount: 0,
    activeDescendants: [],
    permissionWaiting: true,
    pendingPermissionCount: 1,
    pendingPermissions: [
      { id: "req_1", action: "bash", resources: ["rm -rf /tmp/x"] },
    ],
  });
  for (const expected of [
    "所属项目: proj | projectID: prj_1",
    "所属工作区: /work/proj | 会话路径: /work/proj/sub",
    "项目目录: /work/proj",
    "模型 ID: g/global-m | 模型名: 未知 | 上下文限制: 未知 | 来源: global_default（会话未显式指定，采用默认）",
    "失败原因: APIError: bad (status=500)",
    "权限等待: 是（待处理请求 1 个）",
    "- bash (rm -rf /tmp/x) [request: req_1]",
  ]) {
    assert.ok(text.includes(expected), `缺少输出：${expected}\n实际：\n${text}`);
  }

  const unknownProject = formatSessionDetails({
    sessionID: "ses_u",
    title: "缺失字段",
    state: "idle",
    outcome: "succeeded",
    settled: true,
    model: null,
    modelSource: null,
  });
  assert.ok(unknownProject.includes("所属项目: 未知 | projectID: 未知"), unknownProject);
  assert.ok(unknownProject.includes("所属工作区: 未知 | 会话路径: 未知"), unknownProject);
  assert.ok(unknownProject.includes("项目目录: 未知"), unknownProject);
});

test("formatWatchEventMessage settled/failed/interrupted/permission 新模板", () => {
  const settled = formatWatchEventMessage({
    event: "settled",
    targetDetails: {
      sessionID: "ses_t",
      title: "目标任务",
      state: "idle",
      outcome: "succeeded",
      settled: true,
      lastOutput: { preview: "最终输出摘要" },
    },
  });
  assert.ok(settled.includes("last_output_summary:"));
  assert.ok(settled.includes("最终输出摘要"));
  assert.ok(settled.includes("核对任务是否真正完成"));

  const noOutput = formatWatchEventMessage({
    event: "settled",
    targetDetails: { sessionID: "ses_t", title: "目标任务", state: "idle", outcome: "succeeded", lastOutput: null },
  });
  assert.ok(noOutput.includes("无 assistant 文本输出"), noOutput);

  const failed = formatWatchEventMessage({
    event: "failed",
    targetDetails: { sessionID: "ses_t", title: "任务", state: "failed", outcome: "failed", failureReason: "assistant failure" },
    extra: { error: { type: "APIError", message: "boom", status: 500 } },
  });
  assert.ok(failed.includes("error: APIError: boom (status=500)"), failed);
  assert.ok(failed.includes("failure_reason: assistant failure"), failed);

  const interrupted = formatWatchEventMessage({
    event: "interrupted",
    targetDetails: { sessionID: "ses_t", title: "任务", state: "interrupted", outcome: "interrupted" },
    extra: { reason: "user cancelled" },
  });
  assert.ok(interrupted.includes("reason: user cancelled"), interrupted);

  // extra 缺字段时用 targetDetails.pendingPermissions 兜底
  const permission = formatWatchEventMessage({
    event: "permission-waiting",
    targetDetails: {
      sessionID: "ses_t",
      title: "任务",
      state: "permission-waiting",
      outcome: null,
      pendingPermissions: [
        {
          id: "req_fallback",
          action: "edit",
          resources: ["a.txt"],
          save: ["edit"],
          source: { type: "tool", id: "t1" },
          message: "修改文件",
        },
      ],
    },
    extra: { requestID: "req_fallback" },
  });
  assert.ok(permission.includes("permission: edit (a.txt)"), permission);
  assert.ok(permission.includes("request: req_fallback"), permission);
  assert.ok(permission.includes("save: edit"), permission);
  assert.ok(permission.includes("source: tool id=t1"), permission);
  assert.ok(permission.includes("message: 修改文件"), permission);
  assert.ok(permission.includes("supervisor_permission_reply(session_id=ses_t, request_id=req_fallback"), permission);
});

test("formatStatusDetails 输出项目字段与权限请求详情（含 request id 与回复方式）", () => {
  const text = formatStatusDetails({
    sessionID: "ses_p",
    title: "权限会话",
    agent: "orchestrator",
    model: { providerID: "p", id: "m" },
    modelSource: "session",
    modelName: "M",
    directory: "/work/proj",
    projectName: "proj",
    projectID: "prj_1",
    projectDirectory: "/work/proj",
    workspace: "/work/proj",
    sessionPath: "/work/proj/sub",
    state: "permission-waiting",
    outcome: null,
    settled: false,
    permissionWaiting: true,
    pendingPermissionCount: 1,
    pendingPermissions: [
      {
        id: "req_1",
        action: "bash",
        resources: ["rm -rf /tmp/x", "ls"],
        save: ["bash"],
        message: "需要执行命令",
        source: { type: "tool", id: "t1", messageID: "m1" },
      },
    ],
    createdAt: 1,
    updatedAt: 2,
    descendantCount: 0,
    activeDescendants: [],
    lastOutputOmitted: true,
  });
  for (const expected of [
    "项目: proj (prj_1)",
    "所属工作区: /work/proj | 会话路径: /work/proj/sub | 项目目录: /work/proj",
    "权限等待: 是（待处理请求 1 个）",
    "  permission: bash (rm -rf /tmp/x, ls)",
    "  request: req_1",
    "  resources: rm -rf /tmp/x, ls",
    "  save: bash",
    "  message: 需要执行命令",
    "  source: tool id=t1 messageID=m1",
    "  options: once（仅本次允许）/ always（总是允许）/ reject（拒绝）",
    'supervisor_permission_reply(session_id=ses_p, request_id=req_1, decision="once"|"always"|"reject", message="可选说明")',
  ]) {
    assert.ok(text.includes(expected), `缺少输出：${expected}\n实际：\n${text}`);
  }

  // 无项目/无权限字段时保持兼容，不输出多余行
  const plain = formatStatusDetails({
    sessionID: "ses_plain",
    title: "普通",
    state: "idle",
    outcome: "succeeded",
    settled: true,
    permissionWaiting: false,
    pendingPermissionCount: 0,
    createdAt: 1,
    updatedAt: 2,
    descendantCount: 0,
    activeDescendants: [],
    lastOutputOmitted: true,
  });
  assert.ok(plain.includes("权限等待: 否"), plain);
  assert.ok(!plain.includes("项目:"), plain);
  assert.ok(!plain.includes("所属工作区:"), plain);
});

test("formatFormRequestLines / formatFormDigestLines 输出字段详情、截断与回复提示", () => {
  const fields = Array.from({ length: 24 }, (_, i) => ({
    key: `f${i + 1}`,
    type: i === 0 ? "string" : i === 1 ? "multiselect" : "boolean",
    title: `字段${i + 1}`,
    required: i % 2 === 0,
    custom: i === 0,
    description: i === 0 ? "描述".repeat(200) : undefined,
    options: i === 1 ? [{ value: "a", label: "选项A" }, { value: "b", label: "选项B" }] : undefined,
  }));
  const form = { id: "form_1", sessionID: "ses_t", title: "配置表单", metadata: { src: "x" }, fields };
  const lines = formatFormRequestLines(form).join("\n");
  assert.ok(lines.includes("form_id: form_1"), lines);
  assert.ok(lines.includes("form_title: 配置表单"), lines);
  assert.ok(lines.includes("fields（共 24 个，仅显示前 20 个）"), lines);
  assert.ok(lines.includes("key=f1 | type=string | 必填 | 标题=字段1 | custom=true"), lines);
  assert.ok(lines.includes("description: 描述"), lines);
  assert.ok(!lines.includes("key=f21"), lines);
  assert.ok(lines.includes("key=f2 | type=multiselect | 非必填 | 标题=字段2"), lines);
  assert.ok(lines.includes("options: a=选项A, b=选项B"), lines);
  assert.ok(lines.includes('metadata: {"src":"x"}'), lines);

  const digest = formatFormDigestLines(form, "ses_t").join("\n");
  assert.ok(digest.includes("- form_id=form_1 标题=配置表单；字段: "), digest);
  assert.ok(digest.includes("f1(string,必填)"), digest);
  assert.ok(digest.includes("f2(multiselect,非必填,可选值: a=选项A/b=选项B)"), digest);
  assert.ok(digest.includes("supervisor_form_reply(session_id=ses_t, form_id=form_1, answer={...} 或 cancel=true"), digest);
});

test("formatWatchEventMessage form-waiting 模板包含完整字段与 supervisor_form_reply 回复方式", () => {
  const form = {
    id: "form_9",
    sessionID: "ses_t",
    title: "需要用户确认",
    metadata: { k: 1 },
    fields: [
      {
        key: "target",
        type: "string",
        title: "目标名称",
        required: true,
        custom: true,
        description: "填写目标名称",
        options: [{ value: "x", label: "X 值" }],
      },
      { key: "ok", type: "boolean", required: false },
    ],
  };
  const msg = formatWatchEventMessage({
    event: "form-waiting",
    targetDetails: { sessionID: "ses_t", title: "目标任务", state: "form-waiting", outcome: null },
    extra: { formID: "form_9", form },
  });
  assert.ok(msg.startsWith("[opencode-simple-supervisor] 会话通知\n"), msg);
  assert.ok(!msg.toLowerCase().includes("watch"), msg);
  assert.ok(msg.includes("event: form-waiting"), msg);
  assert.ok(msg.includes("目标任务 (ses_t)"), msg);
  assert.ok(msg.includes("form_id: form_9"), msg);
  assert.ok(msg.includes("form_title: 需要用户确认"), msg);
  assert.ok(msg.includes("key=target | type=string | 必填 | 标题=目标名称 | custom=true | options: x=X 值 | description: 填写目标名称"), msg);
  assert.ok(msg.includes("key=ok | type=boolean | 非必填"), msg);
  assert.ok(
    msg.includes(
      'supervisor_form_reply(session_id=ses_t, form_id=form_9, answer={...} 或 cancel=true, message="可选说明")',
    ),
    msg,
  );
});

test("formatStatusDetails / formatSessionDetails 展示待回答表单摘要与 supervisor_form_reply 提示", () => {
  const form = {
    id: "form_1",
    sessionID: "ses_f",
    title: "配置表单",
    fields: [
      {
        key: "env",
        type: "string",
        title: "环境",
        required: true,
        options: [{ value: "dev", label: "开发" }],
      },
      { key: "confirm", type: "boolean", required: false },
    ],
  };
  const base = {
    sessionID: "ses_f",
    title: "表单会话",
    state: "idle",
    outcome: "succeeded",
    settled: false,
    agent: "orchestrator",
    directory: "/tmp/demo",
    permissionWaiting: false,
    pendingPermissionCount: 0,
    pendingFormsCount: 1,
    pendingForms: [form],
    createdAt: 1,
    updatedAt: 2,
    descendantCount: 0,
    activeDescendants: [],
    lastOutputOmitted: true,
  };
  for (const text of [formatStatusDetails(base), formatSessionDetails(base)]) {
    assert.ok(text.includes("待回答表单: 1"), text);
    assert.ok(text.includes("- form_id=form_1 标题=配置表单；字段: "), text);
    assert.ok(text.includes("env(string,必填,可选值: dev=开发)"), text);
    assert.ok(text.includes("confirm(boolean,非必填)"), text);
    assert.ok(
      text.includes(
        'supervisor_form_reply(session_id=ses_f, form_id=form_1, answer={...} 或 cancel=true, message="可选说明")',
      ),
      text,
    );
  }
  // 无表单时不输出额外行
  const plainStatus = formatStatusDetails({ ...base, pendingFormsCount: 0, pendingForms: [] });
  assert.ok(!plainStatus.includes("待回答表单"), plainStatus);
  const plainSession = formatSessionDetails({ ...base, pendingFormsCount: 0, pendingForms: [] });
  assert.ok(!plainSession.includes("待回答表单"), plainSession);
});
