// 配置读取：default_agent 优先级（从低到高）：
// 兜底 "orchestrator" < 用户配置 < 项目配置 < 环境变量 < ctx.options.default_agent
// session_ask_timeout_ms 优先级相同：兜底 180000 < user < project < env < ctx.options
// 布尔开关（debug / session_ask_enabled / automation_enabled）仅接受 boolean，优先级 user < project < ctx.options
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setActiveConfig, isNonEmptyString } from "./format.js";

export const DEFAULT_AGENT = "orchestrator";
export const CONFIG_FILE_NAME = "opencode-simple-supervisor.json";
export const DEFAULT_SESSION_ASK_TIMEOUT_MS = 180000;
export const DEFAULT_SESSION_ASK_ENABLED = true;
export const DEFAULT_AUTOMATION_ENABLED = true;
export const SESSION_ASK_TIMEOUT_ENV = "OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS";

// 解析有限正数毫秒（number 或数字字符串），无效/空/非正返回 null（由调用方忽略并回退上层）
export function normalizePositiveTimeoutMs(value) {
  if (value === null || value === undefined || typeof value === "boolean") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n);
}

/**
 * 纯逻辑：合并各层配置，返回最终配置。
 * 输入：{ user, project, envAgent, envSessionAskTimeoutMs, options }
 * 返回：{ default_agent, debug, session_ask_timeout_ms, session_ask_enabled, automation_enabled, sources }
 */
export function resolveConfig({
  user,
  project,
  envAgent,
  envSessionAskTimeoutMs,
  options,
} = {}) {
  const sources = [];

  let defaultAgent = DEFAULT_AGENT;
  sources.push({ field: "default_agent", source: "fallback", value: defaultAgent });

  if (user && isNonEmptyString(user.default_agent)) {
    defaultAgent = user.default_agent.trim();
    sources.push({ field: "default_agent", source: "user-config", value: defaultAgent });
  }
  if (project && isNonEmptyString(project.default_agent)) {
    defaultAgent = project.default_agent.trim();
    sources.push({ field: "default_agent", source: "project-config", value: defaultAgent });
  }
  if (isNonEmptyString(envAgent)) {
    defaultAgent = envAgent.trim();
    sources.push({ field: "default_agent", source: "env", value: defaultAgent });
  }
  if (options && isNonEmptyString(options.default_agent)) {
    defaultAgent = options.default_agent.trim();
    sources.push({ field: "default_agent", source: "ctx.options", value: defaultAgent });
  }

  let debug = false;
  if (user && typeof user.debug === "boolean") debug = user.debug;
  if (project && typeof project.debug === "boolean") debug = project.debug;
  if (options && typeof options.debug === "boolean") debug = options.debug;

  // 布尔开关：仅接受 boolean（其他类型忽略并回退上层）；优先级 user < project < ctx.options
  let sessionAskEnabled = DEFAULT_SESSION_ASK_ENABLED;
  if (user && typeof user.session_ask_enabled === "boolean") {
    sessionAskEnabled = user.session_ask_enabled;
  }
  if (project && typeof project.session_ask_enabled === "boolean") {
    sessionAskEnabled = project.session_ask_enabled;
  }
  if (options && typeof options.session_ask_enabled === "boolean") {
    sessionAskEnabled = options.session_ask_enabled;
  }

  let automationEnabled = DEFAULT_AUTOMATION_ENABLED;
  if (user && typeof user.automation_enabled === "boolean") {
    automationEnabled = user.automation_enabled;
  }
  if (project && typeof project.automation_enabled === "boolean") {
    automationEnabled = project.automation_enabled;
  }
  if (options && typeof options.automation_enabled === "boolean") {
    automationEnabled = options.automation_enabled;
  }

  // session_ask_timeout_ms：仅接受有限正数，无效/空/非正忽略并回退上层
  let sessionAskTimeoutMs = DEFAULT_SESSION_ASK_TIMEOUT_MS;
  sources.push({
    field: "session_ask_timeout_ms",
    source: "fallback",
    value: sessionAskTimeoutMs,
  });
  const applyTimeout = (raw, sourceName) => {
    const normalized = normalizePositiveTimeoutMs(raw);
    if (normalized == null) return;
    sessionAskTimeoutMs = normalized;
    sources.push({ field: "session_ask_timeout_ms", source: sourceName, value: normalized });
  };
  if (user) applyTimeout(user.session_ask_timeout_ms, "user-config");
  if (project) applyTimeout(project.session_ask_timeout_ms, "project-config");
  applyTimeout(envSessionAskTimeoutMs, "env");
  if (options) applyTimeout(options.session_ask_timeout_ms, "ctx.options");

  return {
    default_agent: defaultAgent,
    debug,
    session_ask_timeout_ms: sessionAskTimeoutMs,
    session_ask_enabled: sessionAskEnabled,
    automation_enabled: automationEnabled,
    sources,
  };
}

export function getUserConfigPath() {
  const base = isNonEmptyString(process.env.XDG_CONFIG_HOME)
    ? process.env.XDG_CONFIG_HOME
    : path.join(os.homedir(), ".config");
  return path.join(base, "opencode", CONFIG_FILE_NAME);
}

export function getProjectConfigPath(directory) {
  if (!isNonEmptyString(directory)) return null;
  return path.join(directory, ".opencode", CONFIG_FILE_NAME);
}

/**
 * 安全读取 JSON 配置文件：不存在返回 null；解析失败/读取失败记录错误并返回 null，不阻塞启动。
 */
export function readJsonFileSafe(filePath) {
  if (!filePath) return null;
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR")) return null;
    console.error(`[opencode-simple-supervisor] 读取配置失败 ${filePath}:`, err?.message || err);
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error(`[opencode-simple-supervisor] 配置文件不是 JSON 对象，已忽略：${filePath}`);
      return null;
    }
    return parsed;
  } catch (err) {
    console.error(`[opencode-simple-supervisor] 配置文件 JSON 解析失败，已忽略：${filePath}:`, err?.message || err);
    return null;
  }
}

export function loadConfig(ctx) {
  const directory = ctx?.location?.directory;
  const projectPath = getProjectConfigPath(directory);
  const userPath = getUserConfigPath();

  const user = readJsonFileSafe(userPath);
  const project = readJsonFileSafe(projectPath);

  const config = resolveConfig({
    user,
    project,
    envAgent: process.env.OPENCODE_SUPERVISOR_DEFAULT_AGENT,
    envSessionAskTimeoutMs: process.env[SESSION_ASK_TIMEOUT_ENV],
    options: ctx?.options && typeof ctx.options === "object" ? ctx.options : {},
  });

  setActiveConfig(config);

  if (config.debug) {
    console.error(
      "[opencode-simple-supervisor] 配置已加载：",
      `default_agent=${config.default_agent}`,
      `session_ask_timeout_ms=${config.session_ask_timeout_ms}`,
      `session_ask_enabled=${config.session_ask_enabled}`,
      `automation_enabled=${config.automation_enabled}`,
      `user=${userPath}${user ? "" : "(无)"}`,
      `project=${projectPath || "(无)"}${project ? "" : "(无)"}`,
    );
  }
  return config;
}
