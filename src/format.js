// 文本格式化、模型字符串解析与纯逻辑工具（不依赖 OpenCode 运行时，便于单元测试）

let activeConfig = null;

export function setActiveConfig(config) {
  activeConfig = config || null;
}

export function getActiveConfig() {
  return activeConfig;
}

export function isDebugEnabled(ctx) {
  return Boolean(
    activeConfig?.debug ||
      ctx?.options?.debug === true ||
      process.env.OPENCODE_SUPERVISOR_DEBUG === "1",
  );
}

// 调试日志：仅在 debug 开启时输出
export function log(ctx, ...args) {
  if (isDebugEnabled(ctx)) {
    console.error("[opencode-simple-supervisor]", ...args);
  }
}

// 错误日志：始终输出（带插件前缀与上下文）
export function logError(ctx, ...args) {
  console.error("[opencode-simple-supervisor]", ...args);
}

/* -------------------------------------------------------------------------- */
/* 基础工具                                                                    */
/* -------------------------------------------------------------------------- */

export function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

export function toMillis(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  // 10^11 以下按“秒”处理（兼容秒级时间戳），否则按毫秒
  return value < 1e11 ? Math.round(value * 1000) : value;
}

export function formatTime(value) {
  const ms = toMillis(typeof value === "string" ? Date.parse(value) : value);
  if (ms == null) return "-";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "-";
  return `${d.toISOString().replace("T", " ").slice(0, 19)}Z`;
}

export function shorten(text, max = 500) {
  const str = typeof text === "string" ? text : String(text ?? "");
  if (str.length <= max) return str;
  return `${str.slice(0, max)}\n…（已截断，共 ${str.length} 字符）`;
}

export function normalizeSessionList(result) {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object") {
    if (Array.isArray(result.data)) return result.data;
    if (Array.isArray(result.items)) return result.items;
  }
  return [];
}

export function normalizeMessages(result) {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object" && Array.isArray(result.data)) return result.data;
  return [];
}

export function normalizeAgentList(result) {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object" && Array.isArray(result.data)) return result.data;
  return [];
}

export function normalizeModelList(result) {
  if (Array.isArray(result)) return result;
  if (result && typeof result === "object") {
    if (Array.isArray(result.data)) return result.data;
    if (Array.isArray(result.models)) return result.models;
  }
  return [];
}

/**
 * 规范化 ctx.model.list() 条目（供 supervisor_list_models 使用）：
 * 跳过缺少 providerID/modelID 的条目；variants 支持 {id} 对象或字符串数组。
 */
export function normalizeModelEntries(result) {
  const out = [];
  for (const item of normalizeModelList(result)) {
    if (!item || typeof item !== "object") continue;
    const providerID =
      typeof item.providerID === "string" && item.providerID.trim()
        ? item.providerID.trim()
        : typeof item.provider === "string" && item.provider.trim()
          ? item.provider.trim()
          : "";
    const modelID =
      typeof item.modelID === "string" && item.modelID.trim()
        ? item.modelID.trim()
        : typeof item.id === "string" && item.id.trim()
          ? item.id.trim()
          : "";
    if (!providerID || !modelID) continue;

    const variants = [];
    if (Array.isArray(item.variants)) {
      for (const v of item.variants) {
        const vid =
          typeof v === "string"
            ? v.trim()
            : v && typeof v === "object" && typeof v.id === "string"
              ? v.id.trim()
              : "";
        if (vid && !variants.includes(vid)) variants.push(vid);
      }
    }
    const enabled = item.enabled !== false && item.status !== "disabled";
    const status =
      typeof item.status === "string" && item.status.trim()
        ? item.status.trim()
        : enabled
          ? "active"
          : "disabled";
    out.push({
      providerID,
      modelID,
      id: modelID,
      name: typeof item.name === "string" ? item.name : null,
      variants,
      enabled,
      status,
    });
  }
  return out;
}

/**
 * 格式化 supervisor_list_models 输出。
 * 过滤顺序：provider（精确、不区分大小写）→ filter（provider/model 与名称子串）→ disabled。
 */
export function formatModelList({
  entries = [],
  directory = null,
  provider = null,
  filter = null,
  includeVariants = true,
  includeDisabled = false,
} = {}) {
  const providerFilter =
    typeof provider === "string" && provider.trim() ? provider.trim().toLowerCase() : null;
  const textFilter =
    typeof filter === "string" && filter.trim() ? filter.trim().toLowerCase() : null;

  let hiddenDisabledCount = 0;
  const matched = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.providerID || !entry.modelID) continue;
    if (providerFilter && entry.providerID.toLowerCase() !== providerFilter) continue;
    const fullId = `${entry.providerID}/${entry.modelID}`;
    const name = typeof entry.name === "string" ? entry.name : "";
    if (textFilter) {
      const inId = fullId.toLowerCase().includes(textFilter);
      const inName = name.toLowerCase().includes(textFilter);
      if (!inId && !inName) continue;
    }
    const isEnabled = entry.enabled !== false && entry.status !== "disabled";
    if (!includeDisabled && !isEnabled) {
      hiddenDisabledCount += 1;
      continue;
    }
    matched.push(entry);
  }

  const scope = [];
  if (directory) scope.push(`directory=${directory}`);
  if (providerFilter) scope.push(`provider=${provider}`);
  if (textFilter) scope.push(`filter=${filter}`);
  scope.push(`命中 ${matched.length} 个`);
  scope.push("model 写法: provider/model 或 provider/model#variant");
  const lines = [`模型列表（${scope.join("，")}）：`];

  if (matched.length === 0) {
    lines.push("（没有匹配的模型）");
  } else {
    for (const entry of matched) {
      const parts = [
        `- ${entry.providerID}/${entry.modelID}`,
        `名称: ${entry.name && entry.name.trim() ? entry.name : "未知"}`,
      ];
      if (includeVariants) {
        const variantList = Array.isArray(entry.variants) ? entry.variants : [];
        parts.push(
          `变体: ${variantList.length > 0 ? variantList.map((v) => `#${v}`).join(", ") : "无"}`,
        );
      }
      const status = entry.status || (entry.enabled === false ? "disabled" : "active");
      parts.push(`状态: ${status}`);
      lines.push(parts.join(" | "));
    }
  }
  if (hiddenDisabledCount > 0) {
    lines.push(`（已隐藏 ${hiddenDisabledCount} 个禁用模型；include_disabled=true 可显示）`);
  }
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* 模型解析与比较                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 解析模型字符串：`provider/model` 或 `provider/model#variant`
 * 返回 { providerID, id, variant? }；格式非法时抛出明确错误。
 */
export function parseModel(input) {
  if (typeof input !== "string") {
    throw new Error("model 必须是字符串，格式为 provider/model 或 provider/model#variant");
  }
  let raw = input.trim();
  if (!raw) {
    throw new Error("model 不能为空，格式应为 provider/model 或 provider/model#variant");
  }

  let variant;
  const hashIdx = raw.lastIndexOf("#");
  if (hashIdx !== -1) {
    variant = raw.slice(hashIdx + 1).trim();
    raw = raw.slice(0, hashIdx).trim();
    if (!variant) {
      throw new Error(`model 的 variant 不能为空："${input}"；应写成 provider/model#variant 或省略 #variant`);
    }
    if (variant.includes("#")) {
      throw new Error(`model 格式无效："${input}"；variant 中不能包含 #`);
    }
  }

  const slashIdx = raw.indexOf("/");
  if (slashIdx <= 0 || slashIdx === raw.length - 1) {
    throw new Error(`model 格式无效："${input}"；应为 provider/model 或 provider/model#variant`);
  }
  const providerID = raw.slice(0, slashIdx).trim();
  const id = raw.slice(slashIdx + 1).trim();
  if (!providerID || !id || id.startsWith("/")) {
    throw new Error(`model 格式无效："${input}"；provider 与 model 均不能为空`);
  }
  if (providerID.includes("#")) {
    throw new Error(`model 格式无效："${input}"；provider 中不能包含 #`);
  }

  const ref = { providerID, id };
  if (variant !== undefined) ref.variant = variant;
  return ref;
}

export function normalizeModelRef(ref) {
  if (!ref) return null;
  if (typeof ref === "string") {
    try {
      return parseModel(ref);
    } catch {
      return null;
    }
  }
  if (typeof ref !== "object") return null;
  const providerID =
    typeof ref.providerID === "string" && ref.providerID.trim()
      ? ref.providerID.trim()
      : typeof ref.provider === "string" && ref.provider.trim()
        ? ref.provider.trim()
        : "";
  const id =
    typeof ref.id === "string" && ref.id.trim()
      ? ref.id.trim()
      : typeof ref.modelID === "string" && ref.modelID.trim()
        ? ref.modelID.trim()
        : "";
  if (!providerID || !id) return null;
  const out = { providerID, id };
  const variant = typeof ref.variant === "string" ? ref.variant.trim() : "";
  if (variant) out.variant = variant;
  return out;
}

export function formatModel(ref) {
  const n = normalizeModelRef(ref);
  if (!n) return "（未指定）";
  return `${n.providerID}/${n.id}${n.variant ? `#${n.variant}` : ""}`;
}

// variant 归一化：缺省 / 空 / "default" 视为同一个默认档位
function variantKey(variant) {
  if (variant == null) return "default";
  const v = String(variant).trim().toLowerCase();
  if (!v || v === "default") return "default";
  return v;
}

/**
 * 比较两个模型引用是否等价。
 * providerID / id 精确比较；variant 缺省与 "default" 等价，且大小写不敏感。
 */
export function modelsEqual(a, b) {
  const na = normalizeModelRef(a);
  const nb = normalizeModelRef(b);
  if (!na && !nb) return true;
  if (!na || !nb) return false;
  if (na.providerID !== nb.providerID) return false;
  if (na.id !== nb.id) return false;
  return variantKey(na.variant) === variantKey(nb.variant);
}

/* -------------------------------------------------------------------------- */
/* Agent 解析                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 从 agent 列表中把用户输入（id 或 name/别名）解析成规范 key（小写 id）。
 * 返回 { key, resolved, id, name }；找不到时 key 为 trim 后小写原值。
 */
export function resolveAgentKeyFromList(agents, input) {
  const raw = typeof input === "string" ? input.trim() : "";
  const lower = raw.toLowerCase();
  if (!lower) return { key: "", resolved: false, id: null, name: null };
  const list = normalizeAgentList(agents).filter((a) => a && typeof a === "object");

  let found = list.find(
    (a) => typeof a.id === "string" && a.id.trim().toLowerCase() === lower,
  );
  if (!found) {
    found = list.find(
      (a) => typeof a.name === "string" && a.name.trim().toLowerCase() === lower,
    );
  }
  if (found && typeof found.id === "string" && found.id.trim()) {
    return {
      key: found.id.trim().toLowerCase(),
      resolved: true,
      id: found.id,
      name: typeof found.name === "string" ? found.name : found.id,
    };
  }
  return { key: lower, resolved: false, id: null, name: null };
}

/* -------------------------------------------------------------------------- */
/* Token 用量与模型限制（supervisor_get_session_details 使用）                  */
/* -------------------------------------------------------------------------- */

function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === "" || value === false) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toTokenNumber(value) {
  const n = toFiniteNumberOrNull(value);
  return n == null ? 0 : n;
}

/**
 * 归一化 OpenCode TokenUsageInfo：{ input, output, reasoning, cache: { read, write } }
 * 返回 { input, output, reasoning, cacheRead, cacheWrite }；原始数据不是对象时返回 null。
 */
export function normalizeTokenUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const cache = raw.cache && typeof raw.cache === "object" ? raw.cache : {};
  return {
    input: toTokenNumber(raw.input),
    output: toTokenNumber(raw.output),
    reasoning: toTokenNumber(raw.reasoning),
    cacheRead: toTokenNumber(cache.read ?? raw.cacheRead),
    cacheWrite: toTokenNumber(cache.write ?? raw.cacheWrite),
  };
}

/**
 * 累计 tokens 汇总与派生指标：
 * - total = input + output + reasoning + cacheRead + cacheWrite（与 OpenCode TokenUsage.total 一致）
 * - cacheHitRate = cacheRead / (input + cacheRead + cacheWrite) * 100（分母为 0 -> null）
 * - inputContext = input + cacheRead + cacheWrite（用于“最近一次输入上下文”）
 */
export function summarizeTokenUsage(raw) {
  const t = normalizeTokenUsage(raw);
  if (!t) return null;
  const total = t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;
  const inputContext = t.input + t.cacheRead + t.cacheWrite;
  const cacheHitRate = inputContext > 0 ? (t.cacheRead / inputContext) * 100 : null;
  return { ...t, total, inputContext, cacheHitRate };
}

/**
 * 从消息数组中找出最后一条带 model 的 assistant 消息的模型引用（不要求带 tokens）。
 * 无可用数据时返回 null。
 */
export function findLatestAssistantModel(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const msg = list[i];
    if (!msg || msg.type !== "assistant") continue;
    const model = normalizeModelRef(msg.model);
    if (model) return model;
  }
  return null;
}

/**
 * 从消息数组中找出最后一条带 tokens 的 assistant 消息（最近一次模型调用）。
 * 不返回消息正文；无可用数据时返回 null。
 */
export function findLatestAssistantUsage(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const msg = list[i];
    if (!msg || msg.type !== "assistant" || !msg.tokens || typeof msg.tokens !== "object") {
      continue;
    }
    const usage = summarizeTokenUsage(msg.tokens);
    if (!usage) continue;
    const model = normalizeModelRef(msg.model) ?? msg.model ?? null;
    const cost = toFiniteNumberOrNull(msg.cost);
    const completedAt = toFiniteNumberOrNull(msg.time?.completed);
    const createdAt = toFiniteNumberOrNull(msg.time?.created);
    return {
      model,
      usage,
      cost,
      completedAt: completedAt ?? createdAt ?? null,
    };
  }
  return null;
}

/**
 * 从 ctx.model.list() 的返回中按 providerID + (id | modelID) 查找模型信息。
 * 返回 { providerID, id, modelID, name, limit: { context, input, output } } 或 null。
 */
export function findModelInfo(modelList, modelRef) {
  const ref = normalizeModelRef(modelRef);
  if (!ref) return null;
  const list = normalizeModelList(modelList).filter((m) => m && typeof m === "object");
  const found = list.find((item) => {
    const providerID = item.providerID ?? item.provider;
    if (providerID !== ref.providerID) return false;
    return item.id === ref.id || item.modelID === ref.id;
  });
  if (!found) return null;
  const limitRaw = found.limit && typeof found.limit === "object" ? found.limit : null;
  return {
    providerID: found.providerID ?? ref.providerID,
    id: found.id ?? found.modelID ?? ref.id,
    modelID: found.modelID ?? found.id ?? ref.id,
    name: typeof found.name === "string" ? found.name : null,
    limit: limitRaw
      ? {
          context: toFiniteNumberOrNull(limitRaw.context),
          input: toFiniteNumberOrNull(limitRaw.input),
          output: toFiniteNumberOrNull(limitRaw.output),
        }
      : null,
  };
}

/* -------------------------------------------------------------------------- */
/* 消息提取与格式化                                                            */
/* -------------------------------------------------------------------------- */

export function extractAssistantText(msg) {
  if (!msg || typeof msg !== "object") return "";
  if (msg.type !== "assistant") return "";
  const parts = [];
  if (Array.isArray(msg.content)) {
    for (const item of msg.content) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "text" && typeof item.text === "string" && item.text.trim() !== "") {
        parts.push(item.text);
      }
    }
  }
  if (parts.length === 0 && typeof msg.text === "string" && msg.text.trim() !== "") {
    parts.push(msg.text);
  }
  return parts.join("\n");
}

function extractAssistantToolNames(msg) {
  const names = [];
  if (!msg || !Array.isArray(msg.content)) return names;
  for (const item of msg.content) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "tool") {
      const name =
        (typeof item.name === "string" && item.name) ||
        (typeof item.tool === "string" && item.tool) ||
        (typeof item.toolName === "string" && item.toolName) ||
        "unknown";
      names.push(name);
    }
  }
  return names;
}

export function findLastAssistantText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const msg = list[i];
    if (!msg || msg.type !== "assistant") continue;
    const text = extractAssistantText(msg);
    if (text.trim() !== "") return text;
  }
  return "";
}

// 格式化单条消息；无有效内容时返回 null（调用方跳过）
export function formatMessageLine(msg, { maxChars = 2000 } = {}) {
  if (!msg || typeof msg !== "object") return null;
  const type = typeof msg.type === "string" ? msg.type : "unknown";

  if (type === "user" || type === "synthetic" || type === "system") {
    const text = typeof msg.text === "string" ? msg.text : "";
    if (text.trim() === "") return null;
    return `[${type}]\n${shorten(text, maxChars)}`;
  }

  if (type === "assistant") {
    const text = extractAssistantText(msg);
    const tools = extractAssistantToolNames(msg);
    const blocks = [];
    if (text.trim() !== "") blocks.push(shorten(text, maxChars));
    if (tools.length > 0) blocks.push(tools.map((n) => `[tool: ${n}]`).join(" "));
    if (blocks.length === 0) return null;
    return `[assistant]\n${blocks.join("\n")}`;
  }

  if (type === "idle") {
    const outcome = typeof msg.outcome === "string" ? msg.outcome : "unknown";
    return `[idle] outcome=${outcome}`;
  }

  if (type === "shell") {
    const cmd = typeof msg.command === "string" ? shorten(msg.command, 200) : "";
    const status = typeof msg.status === "string" ? msg.status : "unknown";
    return `[shell] ${cmd} (status=${status})`;
  }

  if (typeof msg.text === "string" && msg.text.trim() !== "") {
    return `[${type}]\n${shorten(msg.text, maxChars)}`;
  }
  return null;
}

export function formatRecentMessages({ sessionID, title, messages, limit = 10, maxChars = 2000 }) {
  const list = Array.isArray(messages) ? messages : [];
  const formatted = [];
  for (let i = list.length - 1; i >= 0 && formatted.length < limit; i -= 1) {
    const line = formatMessageLine(list[i], { maxChars });
    if (line != null) formatted.push(line);
  }
  formatted.reverse();
  const header = `会话 ${title || "(无标题)"} (${sessionID}) 最近 ${formatted.length} 条消息（总消息数 ${list.length}）：`;
  if (formatted.length === 0) return `${header}\n（没有可显示的消息）`;
  return `${header}\n\n${formatted.join("\n\n")}`;
}

/** 给托管会话的消息加来源信封，避免被误认为用户直发消息 */
const SUPERVISOR_ENVELOPE_MARKER = "[SUPERVISOR MESSAGE]";

export function stripDuplicateSupervisorEnvelope(text) {
  let body = typeof text === "string" ? text : String(text ?? "");
  while (true) {
    const trimmed = body.replace(/^\s+/, "");
    if (!trimmed.startsWith(SUPERVISOR_ENVELOPE_MARKER)) {
      body = trimmed;
      break;
    }
    let rest = trimmed.slice(SUPERVISOR_ENVELOPE_MARKER.length).replace(/^\s+/, "");
    rest = rest.replace(/^From:\s*[^\n]*\n?/i, "");
    rest = rest.replace(/^Provenance:\s*[^\n]*\n?/i, "");
    rest = rest.replace(/^---\s*\n?/, "").replace(/^\s+/, "");
    body = rest;
  }
  return body;
}

export function buildSupervisorEnvelope(message) {
  const body = stripDuplicateSupervisorEnvelope(message);
  return ["[SUPERVISOR MESSAGE] From: supervisor agent", "---", body].join("\n");
}

/* -------------------------------------------------------------------------- */
/* 状态与列表展示                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 从会话列表中排除所有 agent === "supervisor" 的会话（不限项目/父子层级），
 * 返回保留列表与忽略数量（供 supervisor_list_sessions 使用）。
 */
export function filterOutSupervisorSessions(sessions) {
  const list = Array.isArray(sessions) ? sessions : [];
  const kept = [];
  let ignoredCount = 0;
  for (const session of list) {
    if (session && session.agent === "supervisor") {
      ignoredCount += 1;
    } else {
      kept.push(session);
    }
  }
  return { sessions: kept, ignoredCount };
}

export function formatSessionListEntry(session, stateResult) {
  if (!session || typeof session !== "object") return "";
  const state = stateResult?.state || "unknown";
  const title = typeof session.title === "string" && session.title.trim() ? session.title : "(无标题)";
  const id = session.id || "(未知ID)";
  const updated = formatTime(session.time?.updated);
  const dir = session.location?.directory || "-";
  return [
    `- [${state}] ${title} (${id})`,
    `  agent=${session.agent ?? "-"} | model=${formatModel(session.model)} | updated=${updated} | dir=${dir}`,
  ].join("\n");
}

export function formatSessionList({
  sessions = [],
  stateOf,
  directory,
  project,
  filter,
  includeChildren = false,
  ignoredSupervisorCount = 0,
}) {
  const scope = [];
  if (directory) scope.push(`directory=${directory}`);
  if (project) scope.push(`project=${project}`);
  scope.push(includeChildren ? "包含子会话" : "仅顶层会话");
  if (filter) scope.push(`filter="${filter}"`);
  const lines = [
    `会话列表（${scope.join("，")}，共 ${sessions.length} 个；已忽略 ${ignoredSupervisorCount} 个 supervisor 会话）：`,
  ];
  if (sessions.length === 0) {
    lines.push("（没有匹配的会话）");
    return lines.join("\n");
  }
  for (const s of sessions) {
    const st = stateOf ? stateOf(s) : { state: "unknown", outcome: null };
    lines.push(formatSessionListEntry(s, st));
  }
  return lines.join("\n");
}

function formatModelIdForDisplay(modelRef, modelName) {
  const normalized = normalizeModelRef(modelRef);
  if (!normalized) return "未知";
  const id = formatModel(normalized);
  const name = typeof modelName === "string" && modelName.trim() ? modelName.trim() : null;
  return name ? `${id}（${name}）` : id;
}

export function formatStatusDetails(d, { includeDescendants = false } = {}) {
  if (!d || typeof d !== "object") return "（无状态信息）";
  const lines = [];
  lines.push(`【${d.title || "(无标题)"}】 (${d.sessionID})`);
  lines.push(
    `状态: ${d.state || "unknown"} | outcome: ${d.outcome ?? "-"} | settled: ${
      d.settled === true ? "true" : d.settled === false ? "false" : "unknown"
    }`,
  );
  lines.push(
    `agent: ${d.agent ?? "-"} | 模型 ID: ${formatModelIdForDisplay(d.model, d.modelName)} | directory: ${
      d.directory ?? "-"
    }`,
  );
  lines.push(
    `最近活动: ${formatTime(d.updatedAt)}${d.busy ? " (busy)" : ""} | 创建: ${formatTime(d.createdAt)}`,
  );
  if (d.permissionWaiting) {
    lines.push(`权限等待: 是（待处理请求 ${d.pendingPermissionCount ?? "?"} 个）`);
  } else {
    lines.push("权限等待: 否");
  }
  lines.push(
    `子会话: 共 ${d.descendantCount ?? 0} 个，活跃 ${Array.isArray(d.activeDescendants) ? d.activeDescendants.length : 0} 个`,
  );
  if (includeDescendants) {
    const active = Array.isArray(d.activeDescendants) ? d.activeDescendants : [];
    const all = Array.isArray(d.descendants) ? d.descendants : [];
    const shown = all.length > 0 ? all : active;
    if (shown.length > 0) {
      for (const child of shown) {
        lines.push(
          `  - [${child.state}] ${child.title || "(无标题)"} (${child.id}) agent=${
            child.agent ?? "-"
          } outcome=${child.outcome ?? "-"} depth=${child.depth ?? "?"}`,
        );
      }
    } else {
      lines.push("  （无子会话）");
    }
  }
  if (d.lastOutputOmitted) {
    lines.push("最后输出摘要: 未请求（include_output=false）");
  } else if (d.lastOutputError) {
    lines.push(`最后输出摘要: 读取失败（${d.lastOutputError}）`);
  } else if (d.lastOutput && d.lastOutput.preview) {
    lines.push("最后输出摘要（全文用 supervisor_read_messages 查看）:");
    lines.push(d.lastOutput.preview);
  } else {
    lines.push("最后输出摘要: （暂无 assistant 文本输出）");
  }
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* 单会话详细信息（用量/元数据）                                               */
/* -------------------------------------------------------------------------- */

function fmtCount(value) {
  return value == null || !Number.isFinite(Number(value)) ? "未知" : String(Number(value));
}

function fmtCostUsd(value) {
  return typeof value === "number" && Number.isFinite(value) ? `$${value}` : "未知";
}

export function formatSessionDetails(d) {
  if (!d || typeof d !== "object") return "（无会话详细信息）";
  const lines = [];
  lines.push(`【${d.title || "(无标题)"}】 (${d.sessionID || "未知"})`);
  lines.push(
    `状态: ${d.state || "unknown"} | outcome: ${d.outcome ?? "未知"} | settled: ${
      d.settled === true ? "true" : d.settled === false ? "false" : "未知"
    }`,
  );
  lines.push(
    `agent: ${d.agent ?? "未知"} | directory: ${d.directory ?? "未知"} | 父会话: ${
      d.parentID ?? "（无）"
    }`,
  );

  const modelLimit = d.modelLimit && typeof d.modelLimit === "object" ? d.modelLimit : null;
  const limitText = modelLimit
    ? `context=${fmtCount(modelLimit.context)} | input=${fmtCount(modelLimit.input)} | output=${fmtCount(modelLimit.output)}`
    : "未知";
  lines.push(
    `模型 ID: ${formatModelIdForDisplay(d.model)} | 模型名: ${d.modelName ?? "未知"} | 上下文限制: ${limitText} | 来源: ${
      d.modelSource ?? "未知"
    }`,
  );

  const cumulative = d.cumulativeTokens || null;
  if (cumulative) {
    lines.push(
      `会话累计: input=${fmtCount(cumulative.input)} | output=${fmtCount(cumulative.output)} | reasoning=${fmtCount(cumulative.reasoning)} | cache_read=${fmtCount(cumulative.cacheRead)} | cache_write=${fmtCount(cumulative.cacheWrite)} | total=${fmtCount(cumulative.total)}`,
    );
  } else {
    lines.push("会话累计: 未知");
  }
  lines.push(`累计成本: ${fmtCostUsd(d.cost)}`);
  if (cumulative && cumulative.cacheHitRate != null) {
    lines.push(
      `缓存命中率: ${cumulative.cacheHitRate.toFixed(1)}%（cache_read / (input + cache_read + cache_write)）`,
    );
  } else {
    lines.push("缓存命中率: 未知（cache_read / (input + cache_read + cache_write)）");
  }

  const latest = d.latestCall || null;
  if (latest && latest.usage) {
    lines.push(
      `最近一次调用: model=${latest.model ? formatModel(latest.model) : "未知"} | input=${fmtCount(latest.usage.input)} | cache_read=${fmtCount(latest.usage.cacheRead)} | cache_write=${fmtCount(latest.usage.cacheWrite)} | output=${fmtCount(latest.usage.output)} | reasoning=${fmtCount(latest.usage.reasoning)} | cost=${fmtCostUsd(latest.cost)} | 完成时间=${formatTime(latest.completedAt)}`,
    );
  } else {
    lines.push("最近一次调用: 未知");
  }

  if (d.latestInputContext != null) {
    if (d.contextLimit != null && d.contextUsagePercent != null) {
      lines.push(
        `最近一次输入上下文: ${fmtCount(d.latestInputContext)} / ${fmtCount(d.contextLimit)}（${d.contextUsagePercent.toFixed(1)}%）`,
      );
    } else {
      lines.push(`最近一次输入上下文: ${fmtCount(d.latestInputContext)}（模型上下文限制未知）`);
    }
  } else {
    lines.push("最近一次输入上下文: 未知");
  }

  const activeCount = Array.isArray(d.activeDescendants) ? d.activeDescendants.length : 0;
  const waiting = d.permissionWaiting
    ? `是（待处理请求 ${d.pendingPermissionCount ?? "?"} 个）`
    : "否";
  lines.push(
    `子会话: 共 ${d.descendantCount ?? 0} 个，活跃 ${activeCount} 个 | 权限等待: ${waiting}`,
  );
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* Watch 通知模板                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 提取权限请求的稳定 ID（state 的 pending 记录与 watch 去重需保持一致）：
 * data.id / permissionID / requestID > ev.id > 事件时间（created）> 动作+资源摘要退化 key。
 */
export function getPermissionRequestId(ev, data, sessionID) {
  const d = data && typeof data === "object" ? data : {};
  const base = (d.id || d.permissionID || d.requestID || "").toString().trim();
  if (base) return base;
  if (ev && ev.id != null && String(ev.id).trim() !== "") return String(ev.id);
  const stamp = ev?.created ?? d.created ?? null;
  if (stamp != null && stamp !== "") return `perm:${sessionID}:${stamp}`;
  const action = typeof d.action === "string" && d.action ? d.action : "unknown";
  const resources = Array.isArray(d.resources) ? d.resources.slice(0, 3).join(",") : "";
  return `perm:${sessionID}:${action}:${resources}`;
}

export function formatWatchEventMessage({ event, targetDetails, extra = {} }) {
  const title = targetDetails?.title || "(无标题)";
  const id = targetDetails?.sessionID || extra.sessionID || "(未知ID)";
  const state = targetDetails?.state || (event === "permission-waiting" ? "permission-waiting" : event);
  const outcome = targetDetails?.outcome ?? extra.outcome ?? "-";
  const lines = [
    "[opencode-simple-supervisor watch]",
    `event: ${event}`,
    `session: ${title} (${id})`,
    `state: ${state} (outcome: ${outcome})`,
  ];
  if (event === "permission-waiting") {
    if (extra.action) {
      const res = Array.isArray(extra.resources) && extra.resources.length > 0
        ? ` (${extra.resources.slice(0, 3).join(", ")})`
        : "";
      lines.push(`permission: ${extra.action}${res}`);
    }
    if (extra.requestID) {
      lines.push(`request: ${extra.requestID}`);
    }
  }
  lines.push("请判断是否需要向用户汇报或做后续处理。");
  return lines.join("\n");
}

export function formatPeriodicWatchMessage({ targetDetails, now = Date.now() }) {
  const title = targetDetails?.title || "(无标题)";
  const id = targetDetails?.sessionID || "(未知ID)";
  const state = targetDetails?.state || "unknown";
  const outcome = targetDetails?.outcome ?? "-";
  const lines = [
    "[opencode-simple-supervisor periodic check]",
    `session: ${title} (${id})`,
    `state: ${state} (outcome: ${outcome}, settled: ${targetDetails?.settled === true ? "true" : "false"})`,
    `checked_at: ${formatTime(now)}`,
  ];
  if (targetDetails?.lastOutput?.preview) {
    lines.push("last_output_summary:");
    lines.push(shorten(targetDetails.lastOutput.preview, 300));
  }
  lines.push("请判断该会话是否需要处理或向用户汇报；如无需处理可忽略本消息。");
  return lines.join("\n");
}

/* -------------------------------------------------------------------------- */
/* 策略与 watch 规则摘要                                                       */
/* -------------------------------------------------------------------------- */

export function formatPolicyList(policies) {
  if (!Array.isArray(policies) || policies.length === 0) return "（无）";
  return policies
    .map(
      (p) =>
        `- ${p.subagent} -> ${formatModel(p)}（set_by: ${p.set_by ?? "-"}，updated_at: ${
          p.updated_at ?? "-"
        }）`,
    )
    .join("\n");
}

export function formatWatchRuleSummary(rule, titleOf) {
  const events = Array.isArray(rule.events) && rule.events.length > 0 ? rule.events.join(", ") : "（无）";
  const interval = rule.interval_minutes != null ? `${rule.interval_minutes} 分钟` : "（无）";
  const title = typeof titleOf === "function" ? titleOf(rule.target_session_id) : "";
  const target = title ? `${title} (${rule.target_session_id})` : rule.target_session_id;
  return `- 目标 ${target}: events=[${events}] | interval=${interval}`;
}

export function formatWatchRuleList(rules, titleOf) {
  if (!Array.isArray(rules) || rules.length === 0) return "（无）";
  return rules.map((r) => formatWatchRuleSummary(r, titleOf)).join("\n");
}
