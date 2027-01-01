// 宿主能力探测与版本兼容（仅做运行时能力探测，不做硬版本号 gate）
// - 核心必需能力缺失时阻止插件启动；
// - 可选能力缺失时仅禁用对应工具，并给出明确原因。

// 核心必需 API（对应 OpenCode >= v2.1.0 的核心插件能力）
export const CORE_REQUIRED_CAPABILITIES = [
  "session.list",
  "session.get",
  "session.context",
  "session.prompt",
  "session.create",
  "session.interrupt",
  "session.update",
  "session.remove",
  "session.synthetic",
  "session.hook",
  "event.subscribe",
  "agent.transform",
  "agent.list",
  "tool.transform",
  "model.list",
  "model.default",
  "storage.get",
  "storage.set",
];

export const AUTOMATION_TOOL_NAMES = [
  "supervisor_automation_create",
  "supervisor_automation_list",
  "supervisor_automation_delete",
];

// 17 个 supervisor_* 工具到宿主能力路径的映射（工具名与工具层保持一致）
export const TOOL_REQUIREMENTS = {
  supervisor_session_list: ["session.list"],
  supervisor_session_status: ["session.list", "session.get", "session.context"],
  supervisor_session_details: ["session.list", "session.get", "session.context"],
  supervisor_session_messages: ["session.get", "session.context"],
  supervisor_session_ask: ["session.generate"],
  supervisor_session_send: ["session.get", "session.prompt"],
  supervisor_session_create: ["session.create", "session.get", "session.prompt", "session.update"],
  supervisor_session_interrupt: ["session.interrupt"],
  supervisor_session_rename: ["session.get", "session.update"],
  supervisor_session_delete: ["session.get", "session.remove"],
  supervisor_subagent_set_model: ["tool.hook"],
  supervisor_capabilities_get: ["agent.list", "model.list", "model.default"],
  supervisor_permission_reply: ["permission.reply"],
  supervisor_form_reply: ["session.form.list", "session.form.reply", "session.form.cancel"],
  supervisor_automation_create: ["automation.create"],
  supervisor_automation_list: ["automation.list"],
  supervisor_automation_delete: ["automation.list", "automation.delete"],
};

function isFn(value) {
  return typeof value === "function";
}

function safeGet(obj, key) {
  if (!obj || typeof obj !== "object") return undefined;
  try {
    return obj[key];
  } catch {
    return undefined;
  }
}

/**
 * 仅用 typeof === "function" 探测宿主能力，不调用任何有副作用 API，不抛错。
 */
export function detectHostCapabilities(ctx) {
  const c = ctx && typeof ctx === "object" ? ctx : {};
  const session = safeGet(c, "session");
  const form = safeGet(session, "form");
  const permission = safeGet(c, "permission");
  const experimental = safeGet(c, "experimental");
  const automation = safeGet(experimental, "automation");
  const event = safeGet(c, "event");
  const tool = safeGet(c, "tool");
  const agent = safeGet(c, "agent");
  const model = safeGet(c, "model");
  const storage = safeGet(c, "storage");
  return {
    session: {
      list: isFn(safeGet(session, "list")),
      get: isFn(safeGet(session, "get")),
      context: isFn(safeGet(session, "context")),
      prompt: isFn(safeGet(session, "prompt")),
      create: isFn(safeGet(session, "create")),
      interrupt: isFn(safeGet(session, "interrupt")),
      update: isFn(safeGet(session, "update")),
      remove: isFn(safeGet(session, "remove")),
      synthetic: isFn(safeGet(session, "synthetic")),
      generate: isFn(safeGet(session, "generate")),
      hook: isFn(safeGet(session, "hook")),
      form: {
        list: isFn(safeGet(form, "list")),
        reply: isFn(safeGet(form, "reply")),
        cancel: isFn(safeGet(form, "cancel")),
      },
    },
    permission: {
      list: isFn(safeGet(permission, "list")),
      reply: isFn(safeGet(permission, "reply")),
    },
    automation: {
      create: isFn(safeGet(automation, "create")),
      list: isFn(safeGet(automation, "list")),
      delete: isFn(safeGet(automation, "delete")),
    },
    event: { subscribe: isFn(safeGet(event, "subscribe")) },
    tool: {
      transform: isFn(safeGet(tool, "transform")),
      hook: isFn(safeGet(tool, "hook")),
    },
    agent: {
      transform: isFn(safeGet(agent, "transform")),
      list: isFn(safeGet(agent, "list")),
    },
    model: {
      list: isFn(safeGet(model, "list")),
      default: isFn(safeGet(model, "default")),
    },
    storage: {
      get: isFn(safeGet(storage, "get")),
      set: isFn(safeGet(storage, "set")),
    },
  };
}

// 将能力路径映射为宿主上下文路径（用于错误/禁用原因展示）
export function formatCapabilityPath(path) {
  const p = String(path ?? "");
  if (p.startsWith("automation.")) return `ctx.experimental.${p}`;
  return `ctx.${p}`;
}

function hasCapability(capabilities, path) {
  let current = capabilities;
  for (const segment of String(path ?? "").split(".")) {
    if (!current || typeof current !== "object") return false;
    current = current[segment];
  }
  return current === true;
}

/**
 * 检查核心必需能力；缺失时抛出明确错误阻止插件启动。
 */
export function assertCoreCapabilities(capabilities) {
  const missing = CORE_REQUIRED_CAPABILITIES.filter(
    (path) => !hasCapability(capabilities, path),
  );
  if (missing.length > 0) {
    throw new Error(
      `supervisor 插件无法启动：宿主缺少必需的 OpenCode V2 插件能力：${missing
        .map(formatCapabilityPath)
        .join(", ")}（核心功能需 OpenCode >= v2.1.0；全量功能需 >= v2.4.5，请升级宿主）`,
    );
  }
  return capabilities;
}

export function getToolRequirements(name) {
  const reqs = TOOL_REQUIREMENTS[name];
  return Array.isArray(reqs) ? [...reqs] : [];
}

/**
 * 根据配置与宿主能力解析工具可用性（保持 allToolNames 顺序）。
 * 配置显式关闭优先；配置开启但能力缺失仍禁用并给出宿主缺少原因。
 */
export function resolveToolAvailability({ config, capabilities, allToolNames } = {}) {
  const cfg = config && typeof config === "object" ? config : {};
  const caps = capabilities && typeof capabilities === "object" ? capabilities : {};
  const names = Array.isArray(allToolNames) ? allToolNames : [];
  const enabledToolNames = [];
  const disabledToolNames = [];
  const disabled = [];
  const disabledReasons = {};

  const disable = (name, reason) => {
    disabledToolNames.push(name);
    disabled.push({ name, reason });
    disabledReasons[name] = reason;
  };

  for (const name of names) {
    let reason = null;
    if (name === "supervisor_session_ask" && cfg.session_ask_enabled === false) {
      reason = "配置 session_ask_enabled=false 已关闭";
    } else if (
      AUTOMATION_TOOL_NAMES.includes(name) &&
      cfg.automation_enabled === false
    ) {
      reason = "配置 automation_enabled=false 已关闭";
    }
    if (!reason) {
      const missing = getToolRequirements(name).filter(
        (path) => !hasCapability(caps, path),
      );
      if (missing.length > 0) {
        reason = `宿主缺少 ${missing.map(formatCapabilityPath).join(", ")}`;
      }
    }
    if (reason) disable(name, reason);
    else enabledToolNames.push(name);
  }

  return { enabledToolNames, disabledToolNames, disabled, disabledReasons };
}
