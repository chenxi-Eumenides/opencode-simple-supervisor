import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CORE_REQUIRED_CAPABILITIES,
  TOOL_REQUIREMENTS,
  detectHostCapabilities,
  assertCoreCapabilities,
  getToolRequirements,
  resolveToolAvailability,
} from "../../src/capabilities.js";

const EXPECTED_TOOLS = [
  "supervisor_session_list",
  "supervisor_session_status",
  "supervisor_session_details",
  "supervisor_session_messages",
  "supervisor_session_ask",
  "supervisor_session_send",
  "supervisor_session_create",
  "supervisor_session_interrupt",
  "supervisor_session_rename",
  "supervisor_session_delete",
  "supervisor_subagent_set_model",
  "supervisor_capabilities_get",
  "supervisor_permission_reply",
  "supervisor_form_reply",
  "supervisor_automation_create",
  "supervisor_automation_list",
  "supervisor_automation_delete",
];

function noop() {}

function fullCtx() {
  return {
    session: {
      list: noop,
      get: noop,
      context: noop,
      prompt: noop,
      create: noop,
      interrupt: noop,
      update: noop,
      remove: noop,
      synthetic: noop,
      generate: noop,
      hook: noop,
      form: { list: noop, reply: noop, cancel: noop },
    },
    permission: { list: noop, reply: noop },
    experimental: { automation: { create: noop, list: noop, delete: noop } },
    event: { subscribe: noop },
    tool: { transform: noop, hook: noop },
    agent: { transform: noop, list: noop },
    model: { list: noop, default: noop },
    storage: { get: noop, set: noop },
  };
}

function deleteCtxPath(ctx, ctxPath) {
  const segs = ctxPath.split(".");
  let cur = ctx;
  for (let i = 0; i < segs.length - 1; i += 1) cur = cur[segs[i]];
  delete cur[segs[segs.length - 1]];
}

test("detectHostCapabilities：完整 ctx 全 true；空/缺失 ctx 全 false 不抛错", () => {
  const caps = detectHostCapabilities(fullCtx());
  assert.deepEqual(caps.session, {
    list: true,
    get: true,
    context: true,
    prompt: true,
    create: true,
    interrupt: true,
    update: true,
    remove: true,
    synthetic: true,
    generate: true,
    hook: true,
    form: { list: true, reply: true, cancel: true },
  });
  assert.deepEqual(caps.permission, { list: true, reply: true });
  assert.deepEqual(caps.automation, { create: true, list: true, delete: true });
  assert.deepEqual(caps.event, { subscribe: true });
  assert.deepEqual(caps.tool, { transform: true, hook: true });
  assert.deepEqual(caps.agent, { transform: true, list: true });
  assert.deepEqual(caps.model, { list: true, default: true });
  assert.deepEqual(caps.storage, { get: true, set: true });

  for (const empty of [undefined, null, {}, { session: null, permission: {} }]) {
    const detected = detectHostCapabilities(empty);
    assert.equal(detected.session.list, false);
    assert.equal(detected.session.form.list, false);
    assert.equal(detected.permission.reply, false);
    assert.equal(detected.automation.create, false);
    assert.equal(detected.event.subscribe, false);
    assert.equal(detected.tool.hook, false);
    assert.equal(detected.model.default, false);
    assert.equal(detected.storage.set, false);
  }
  // 非函数字段视为 false
  const partial = { session: { list: "not-fn" }, event: { subscribe: 123 } };
  const p = detectHostCapabilities(partial);
  assert.equal(p.session.list, false);
  assert.equal(p.event.subscribe, false);
});

test("assertCoreCapabilities：完整能力通过；缺失核心能力抛出明确错误", () => {
  const caps = detectHostCapabilities(fullCtx());
  assert.equal(assertCoreCapabilities(caps), caps);

  const missingCases = [
    ["event.subscribe", "ctx.event.subscribe"],
    ["session.hook", "ctx.session.hook"],
    ["session.list", "ctx.session.list"],
    ["storage.get", "ctx.storage.get"],
    ["model.default", "ctx.model.default"],
    ["agent.transform", "ctx.agent.transform"],
    ["tool.transform", "ctx.tool.transform"],
  ];
  for (const [capPath, displayPath] of missingCases) {
    const ctx = fullCtx();
    deleteCtxPath(ctx, capPath);
    const detected = detectHostCapabilities(ctx);
    assert.throws(
      () => assertCoreCapabilities(detected),
      (err) => {
        assert.ok(err instanceof Error);
        assert.ok(err.message.includes("supervisor 插件无法启动：宿主缺少必需的 OpenCode V2 插件能力："));
        assert.ok(err.message.includes(displayPath), err.message);
        assert.ok(err.message.includes("OpenCode >= v2.1.0"));
        assert.ok(err.message.includes(">= v2.4.5"));
        return true;
      },
    );
  }

  // 多个缺失全部列出
  const missingMany = fullCtx();
  delete missingMany.event.subscribe;
  delete missingMany.storage.set;
  assert.throws(
    () => assertCoreCapabilities(detectHostCapabilities(missingMany)),
    /ctx\.event\.subscribe.*ctx\.storage\.set/,
  );

  // 可选能力缺失不影响核心校验
  const optionalMissing = fullCtx();
  delete optionalMissing.tool.hook;
  delete optionalMissing.permission.reply;
  delete optionalMissing.session.form;
  delete optionalMissing.experimental;
  delete optionalMissing.session.generate;
  assert.doesNotThrow(() => assertCoreCapabilities(detectHostCapabilities(optionalMissing)));
});

test("CORE_REQUIRED_CAPABILITIES 与 TOOL_REQUIREMENTS 静态常量结构正确", () => {
  assert.equal(Array.isArray(CORE_REQUIRED_CAPABILITIES), true);
  for (const path of [
    "session.list",
    "session.update",
    "session.remove",
    "session.hook",
    "event.subscribe",
    "agent.transform",
    "agent.list",
    "tool.transform",
    "model.list",
    "model.default",
    "storage.get",
    "storage.set",
  ]) {
    assert.ok(CORE_REQUIRED_CAPABILITIES.includes(path), path);
  }
  assert.equal(Object.keys(TOOL_REQUIREMENTS).length, 17);
  assert.deepEqual(Object.keys(TOOL_REQUIREMENTS).sort(), [...EXPECTED_TOOLS].sort());
  for (const [name, reqs] of Object.entries(TOOL_REQUIREMENTS)) {
    assert.ok(Array.isArray(reqs), name);
    assert.ok(reqs.length > 0, name);
    assert.deepEqual(getToolRequirements(name), reqs);
  }
  assert.deepEqual(getToolRequirements("unknown_tool"), []);
  assert.deepEqual(TOOL_REQUIREMENTS.supervisor_form_reply, [
    "session.form.list",
    "session.form.reply",
    "session.form.cancel",
  ]);
  assert.deepEqual(TOOL_REQUIREMENTS.supervisor_automation_delete, [
    "automation.list",
    "automation.delete",
  ]);
});

test("resolveToolAvailability：完整能力 + 默认配置全部 17 工具 enabled 且保持顺序", () => {
  const caps = detectHostCapabilities(fullCtx());
  const result = resolveToolAvailability({
    config: { session_ask_enabled: true, automation_enabled: true },
    capabilities: caps,
    allToolNames: EXPECTED_TOOLS,
  });
  assert.deepEqual(result.enabledToolNames, EXPECTED_TOOLS);
  assert.deepEqual(result.disabledToolNames, []);
  assert.deepEqual(result.disabled, []);
  assert.deepEqual(result.disabledReasons, {});

  // 未知工具（无 requirements）视为 enabled
  const withUnknown = resolveToolAvailability({
    config: {},
    capabilities: caps,
    allToolNames: ["supervisor_unknown_tool", "supervisor_session_list"],
  });
  assert.deepEqual(withUnknown.enabledToolNames, [
    "supervisor_unknown_tool",
    "supervisor_session_list",
  ]);
});

test("resolveToolAvailability：配置关闭优先禁用（即使能力齐全）", () => {
  const caps = detectHostCapabilities(fullCtx());
  const askOff = resolveToolAvailability({
    config: { session_ask_enabled: false, automation_enabled: true },
    capabilities: caps,
    allToolNames: EXPECTED_TOOLS,
  });
  assert.equal(askOff.disabledReasons.supervisor_session_ask, "配置 session_ask_enabled=false 已关闭");
  assert.equal(askOff.enabledToolNames.includes("supervisor_session_ask"), false);
  assert.deepEqual(askOff.disabled, [
    { name: "supervisor_session_ask", reason: "配置 session_ask_enabled=false 已关闭" },
  ]);
  assert.deepEqual(askOff.disabledToolNames, ["supervisor_session_ask"]);
  // 其他工具保持顺序可用
  assert.deepEqual(
    askOff.enabledToolNames,
    EXPECTED_TOOLS.filter((n) => n !== "supervisor_session_ask"),
  );

  const autoOff = resolveToolAvailability({
    config: { session_ask_enabled: true, automation_enabled: false },
    capabilities: caps,
    allToolNames: EXPECTED_TOOLS,
  });
  assert.deepEqual(autoOff.disabledToolNames, [
    "supervisor_automation_create",
    "supervisor_automation_list",
    "supervisor_automation_delete",
  ]);
  for (const name of autoOff.disabledToolNames) {
    assert.equal(autoOff.disabledReasons[name], "配置 automation_enabled=false 已关闭");
  }
  assert.equal(autoOff.enabledToolNames.includes("supervisor_session_ask"), true);
});

test("resolveToolAvailability：配置开启但能力缺失仍禁用，并给出宿主缺少原因", () => {
  // 缺 session.generate
  {
    const ctx = fullCtx();
    delete ctx.session.generate;
    const result = resolveToolAvailability({
      config: { session_ask_enabled: true },
      capabilities: detectHostCapabilities(ctx),
      allToolNames: EXPECTED_TOOLS,
    });
    assert.deepEqual(result.disabledToolNames, ["supervisor_session_ask"]);
    assert.equal(result.disabledReasons.supervisor_session_ask, "宿主缺少 ctx.session.generate");
    assert.deepEqual(result.disabled, [
      { name: "supervisor_session_ask", reason: "宿主缺少 ctx.session.generate" },
    ]);
  }
  // 缺 tool.hook -> subagent_set_model
  {
    const ctx = fullCtx();
    delete ctx.tool.hook;
    const result = resolveToolAvailability({
      config: {},
      capabilities: detectHostCapabilities(ctx),
      allToolNames: EXPECTED_TOOLS,
    });
    assert.deepEqual(result.disabledToolNames, ["supervisor_subagent_set_model"]);
    assert.equal(
      result.disabledReasons.supervisor_subagent_set_model,
      "宿主缺少 ctx.tool.hook",
    );
  }
  // 缺 permission.reply / session.form.* / session.update / session.remove
  {
    const ctx = fullCtx();
    delete ctx.permission.reply;
    delete ctx.session.form;
    delete ctx.session.update;
    delete ctx.session.remove;
    const result = resolveToolAvailability({
      config: {},
      capabilities: detectHostCapabilities(ctx),
      allToolNames: EXPECTED_TOOLS,
    });
    assert.deepEqual(result.disabledToolNames, [
      "supervisor_session_create",
      "supervisor_session_rename",
      "supervisor_session_delete",
      "supervisor_permission_reply",
      "supervisor_form_reply",
    ]);
    assert.ok(
      result.disabledReasons.supervisor_session_create.includes("ctx.session.update"),
      result.disabledReasons.supervisor_session_create,
    );
    assert.equal(
      result.disabledReasons.supervisor_permission_reply,
      "宿主缺少 ctx.permission.reply",
    );
    assert.ok(result.disabledReasons.supervisor_form_reply.includes("ctx.session.form."));
    assert.equal(
      result.disabledReasons.supervisor_session_delete,
      "宿主缺少 ctx.session.remove",
    );
    // disabledReasons 与 disabled 列表一致
    assert.deepEqual(
      Object.keys(result.disabledReasons).sort(),
      result.disabled.map((d) => d.name).sort(),
    );
  }
  // 缺 automation.list：list/delete 禁用，create 仍可用
  {
    const ctx = fullCtx();
    delete ctx.experimental.automation.list;
    const result = resolveToolAvailability({
      config: { automation_enabled: true },
      capabilities: detectHostCapabilities(ctx),
      allToolNames: EXPECTED_TOOLS,
    });
    assert.deepEqual(result.disabledToolNames, [
      "supervisor_automation_list",
      "supervisor_automation_delete",
    ]);
    assert.equal(
      result.disabledReasons.supervisor_automation_list,
      "宿主缺少 ctx.experimental.automation.list",
    );
    assert.equal(
      result.disabledReasons.supervisor_automation_delete,
      "宿主缺少 ctx.experimental.automation.list",
    );
    assert.equal(result.enabledToolNames.includes("supervisor_automation_create"), true);
  }
  // 低能力（仅核心能力）时所有可选工具禁用但核心工具可用
  {
    const ctx = fullCtx();
    delete ctx.session.generate;
    delete ctx.tool.hook;
    delete ctx.permission;
    delete ctx.session.form;
    delete ctx.experimental;
    const result = resolveToolAvailability({
      config: { session_ask_enabled: true, automation_enabled: true },
      capabilities: detectHostCapabilities(ctx),
      allToolNames: EXPECTED_TOOLS,
    });
    assert.deepEqual(result.disabledToolNames, [
      "supervisor_session_ask",
      "supervisor_subagent_set_model",
      "supervisor_permission_reply",
      "supervisor_form_reply",
      "supervisor_automation_create",
      "supervisor_automation_list",
      "supervisor_automation_delete",
    ]);
    for (const name of [
      "supervisor_session_list",
      "supervisor_session_status",
      "supervisor_session_details",
      "supervisor_session_messages",
      "supervisor_session_send",
      "supervisor_session_create",
      "supervisor_session_interrupt",
      "supervisor_session_rename",
      "supervisor_session_delete",
      "supervisor_capabilities_get",
    ]) {
      assert.equal(result.enabledToolNames.includes(name), true, name);
    }
  }
});

test("index.setup：核心能力缺失时立即抛错且不注册 store/agent/tool", async () => {
  const { default: plugin } = await import("../../src/index.js");
  const tmpXdg = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-simple-supervisor-cap-xdg-"));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-simple-supervisor-cap-proj-"));
  const prevXdg = process.env.XDG_CONFIG_HOME;
  const originalError = console.error;
  const errors = [];
  console.error = (...args) => errors.push(args);
  try {
    process.env.XDG_CONFIG_HOME = tmpXdg;
    let restoreCalls = 0;
    const ctx = fullCtx();
    ctx.location = { directory: tmpProject };
    delete ctx.event.subscribe;
    const spyCalls = { storage: 0, agent: 0, tool: 0, hook: 0 };
    ctx.storage.get = async () => {
      spyCalls.storage += 1;
      return undefined;
    };
    ctx.agent.transform = async () => {
      spyCalls.agent += 1;
      return () => {};
    };
    ctx.tool.transform = async () => {
      spyCalls.tool += 1;
      return () => {};
    };
    ctx.session.hook = () => {
      spyCalls.hook += 1;
      return () => {};
    };
    await assert.rejects(
      () => plugin.setup(ctx),
      (err) => {
        assert.ok(err.message.includes("supervisor 插件无法启动"));
        assert.ok(err.message.includes("ctx.event.subscribe"));
        assert.ok(err.message.includes("OpenCode >= v2.1.0"));
        return true;
      },
    );
    assert.ok(restoreCalls >= 0);
    assert.deepEqual(spyCalls, { storage: 0, agent: 0, tool: 0, hook: 0 });
    assert.ok(errors.some((args) => String(args.join(" ")).includes("插件启动失败")));
  } finally {
    console.error = originalError;
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});
