// @bun
// src/config.js
import fs from "fs";
import os from "os";
import path from "path";

// src/format.js
var activeConfig = null;
function setActiveConfig(config) {
  activeConfig = config || null;
}
function isDebugEnabled(ctx) {
  return Boolean(activeConfig?.debug || ctx?.options?.debug === true || process.env.OPENCODE_SUPERVISOR_DEBUG === "1");
}
function log(ctx, ...args) {
  if (isDebugEnabled(ctx)) {
    console.error("[opencode-simple-supervisor]", ...args);
  }
}
function logError(ctx, ...args) {
  console.error("[opencode-simple-supervisor]", ...args);
}
function isNonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}
function toMillis(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
    return null;
  return value < 100000000000 ? Math.round(value * 1000) : value;
}
function formatTime(value) {
  const ms = toMillis(typeof value === "string" ? Date.parse(value) : value);
  if (ms == null)
    return "-";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime()))
    return "-";
  return `${d.toISOString().replace("T", " ").slice(0, 19)}Z`;
}
function shorten(text, max = 500) {
  const str = typeof text === "string" ? text : String(text ?? "");
  if (str.length <= max)
    return str;
  return `${str.slice(0, max)}
\u2026\uFF08\u5DF2\u622A\u65AD\uFF0C\u5171 ${str.length} \u5B57\u7B26\uFF09`;
}
function normalizeSessionList(result) {
  if (Array.isArray(result))
    return result;
  if (result && typeof result === "object") {
    if (Array.isArray(result.data))
      return result.data;
    if (Array.isArray(result.items))
      return result.items;
  }
  return [];
}
function normalizeMessages(result) {
  if (Array.isArray(result))
    return result;
  if (result && typeof result === "object" && Array.isArray(result.data))
    return result.data;
  return [];
}
function normalizeAgentList(result) {
  if (Array.isArray(result))
    return result;
  if (result && typeof result === "object" && Array.isArray(result.data))
    return result.data;
  return [];
}
function normalizeModelList(result) {
  if (Array.isArray(result))
    return result;
  if (result && typeof result === "object") {
    if (Array.isArray(result.data))
      return result.data;
    if (Array.isArray(result.models))
      return result.models;
  }
  return [];
}
function normalizeModelEntries(result) {
  const out = [];
  for (const item of normalizeModelList(result)) {
    if (!item || typeof item !== "object")
      continue;
    const providerID = typeof item.providerID === "string" && item.providerID.trim() ? item.providerID.trim() : typeof item.provider === "string" && item.provider.trim() ? item.provider.trim() : "";
    const modelID = typeof item.modelID === "string" && item.modelID.trim() ? item.modelID.trim() : typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
    if (!providerID || !modelID)
      continue;
    const variants = [];
    if (Array.isArray(item.variants)) {
      for (const v of item.variants) {
        const vid = typeof v === "string" ? v.trim() : v && typeof v === "object" && typeof v.id === "string" ? v.id.trim() : "";
        if (vid && !variants.includes(vid))
          variants.push(vid);
      }
    }
    const enabled = item.enabled !== false && item.status !== "disabled";
    const status = typeof item.status === "string" && item.status.trim() ? item.status.trim() : enabled ? "active" : "disabled";
    out.push({
      providerID,
      modelID,
      id: modelID,
      name: typeof item.name === "string" ? item.name : null,
      variants,
      enabled,
      status
    });
  }
  return out;
}
function formatModelList({
  entries = [],
  directory = null,
  provider = null,
  filter = null,
  includeVariants = true,
  includeDisabled = false
} = {}) {
  const providerFilter = typeof provider === "string" && provider.trim() ? provider.trim().toLowerCase() : null;
  const textFilter = typeof filter === "string" && filter.trim() ? filter.trim().toLowerCase() : null;
  let hiddenDisabledCount = 0;
  const matched = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.providerID || !entry.modelID)
      continue;
    if (providerFilter && entry.providerID.toLowerCase() !== providerFilter)
      continue;
    const fullId = `${entry.providerID}/${entry.modelID}`;
    const name = typeof entry.name === "string" ? entry.name : "";
    if (textFilter) {
      const inId = fullId.toLowerCase().includes(textFilter);
      const inName = name.toLowerCase().includes(textFilter);
      if (!inId && !inName)
        continue;
    }
    const isEnabled = entry.enabled !== false && entry.status !== "disabled";
    if (!includeDisabled && !isEnabled) {
      hiddenDisabledCount += 1;
      continue;
    }
    matched.push(entry);
  }
  const scope = [];
  if (directory)
    scope.push(`directory=${directory}`);
  if (providerFilter)
    scope.push(`provider=${provider}`);
  if (textFilter)
    scope.push(`filter=${filter}`);
  scope.push(`\u547D\u4E2D ${matched.length} \u4E2A`);
  scope.push("model \u5199\u6CD5: provider/model \u6216 provider/model#variant");
  const lines = [`\u6A21\u578B\u5217\u8868\uFF08${scope.join("\uFF0C")}\uFF09\uFF1A`];
  if (matched.length === 0) {
    lines.push("\uFF08\u6CA1\u6709\u5339\u914D\u7684\u6A21\u578B\uFF09");
  } else {
    for (const entry of matched) {
      const parts = [
        `- ${entry.providerID}/${entry.modelID}`,
        `\u540D\u79F0: ${entry.name && entry.name.trim() ? entry.name : "\u672A\u77E5"}`
      ];
      if (includeVariants) {
        const variantList = Array.isArray(entry.variants) ? entry.variants : [];
        parts.push(`\u53D8\u4F53: ${variantList.length > 0 ? variantList.map((v) => `#${v}`).join(", ") : "\u65E0"}`);
      }
      const status = entry.status || (entry.enabled === false ? "disabled" : "active");
      parts.push(`\u72B6\u6001: ${status}`);
      lines.push(parts.join(" | "));
    }
  }
  if (hiddenDisabledCount > 0) {
    lines.push(`\uFF08\u5DF2\u9690\u85CF ${hiddenDisabledCount} \u4E2A\u7981\u7528\u6A21\u578B\uFF1Binclude_disabled=true \u53EF\u663E\u793A\uFF09`);
  }
  return lines.join(`
`);
}
function parseModel(input) {
  if (typeof input !== "string") {
    throw new Error("model \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\uFF0C\u683C\u5F0F\u4E3A provider/model \u6216 provider/model#variant");
  }
  let raw = input.trim();
  if (!raw) {
    throw new Error("model \u4E0D\u80FD\u4E3A\u7A7A\uFF0C\u683C\u5F0F\u5E94\u4E3A provider/model \u6216 provider/model#variant");
  }
  let variant;
  const hashIdx = raw.lastIndexOf("#");
  if (hashIdx !== -1) {
    variant = raw.slice(hashIdx + 1).trim();
    raw = raw.slice(0, hashIdx).trim();
    if (!variant) {
      throw new Error(`model \u7684 variant \u4E0D\u80FD\u4E3A\u7A7A\uFF1A"${input}"\uFF1B\u5E94\u5199\u6210 provider/model#variant \u6216\u7701\u7565 #variant`);
    }
    if (variant.includes("#")) {
      throw new Error(`model \u683C\u5F0F\u65E0\u6548\uFF1A"${input}"\uFF1Bvariant \u4E2D\u4E0D\u80FD\u5305\u542B #`);
    }
  }
  const slashIdx = raw.indexOf("/");
  if (slashIdx <= 0 || slashIdx === raw.length - 1) {
    throw new Error(`model \u683C\u5F0F\u65E0\u6548\uFF1A"${input}"\uFF1B\u5E94\u4E3A provider/model \u6216 provider/model#variant`);
  }
  const providerID = raw.slice(0, slashIdx).trim();
  const id = raw.slice(slashIdx + 1).trim();
  if (!providerID || !id || id.startsWith("/")) {
    throw new Error(`model \u683C\u5F0F\u65E0\u6548\uFF1A"${input}"\uFF1Bprovider \u4E0E model \u5747\u4E0D\u80FD\u4E3A\u7A7A`);
  }
  if (providerID.includes("#")) {
    throw new Error(`model \u683C\u5F0F\u65E0\u6548\uFF1A"${input}"\uFF1Bprovider \u4E2D\u4E0D\u80FD\u5305\u542B #`);
  }
  const ref = { providerID, id };
  if (variant !== undefined)
    ref.variant = variant;
  return ref;
}
function normalizeModelRef(ref) {
  if (!ref)
    return null;
  if (typeof ref === "string") {
    try {
      return parseModel(ref);
    } catch {
      return null;
    }
  }
  if (typeof ref !== "object")
    return null;
  const providerID = typeof ref.providerID === "string" && ref.providerID.trim() ? ref.providerID.trim() : typeof ref.provider === "string" && ref.provider.trim() ? ref.provider.trim() : "";
  const id = typeof ref.id === "string" && ref.id.trim() ? ref.id.trim() : typeof ref.modelID === "string" && ref.modelID.trim() ? ref.modelID.trim() : "";
  if (!providerID || !id)
    return null;
  const out = { providerID, id };
  const variant = typeof ref.variant === "string" ? ref.variant.trim() : "";
  if (variant)
    out.variant = variant;
  return out;
}
function formatModel(ref) {
  const n = normalizeModelRef(ref);
  if (!n)
    return "\uFF08\u672A\u6307\u5B9A\uFF09";
  return `${n.providerID}/${n.id}${n.variant ? `#${n.variant}` : ""}`;
}
function variantKey(variant) {
  if (variant == null)
    return "default";
  const v = String(variant).trim().toLowerCase();
  if (!v || v === "default")
    return "default";
  return v;
}
function modelsEqual(a, b) {
  const na = normalizeModelRef(a);
  const nb = normalizeModelRef(b);
  if (!na && !nb)
    return true;
  if (!na || !nb)
    return false;
  if (na.providerID !== nb.providerID)
    return false;
  if (na.id !== nb.id)
    return false;
  return variantKey(na.variant) === variantKey(nb.variant);
}
function resolveAgentKeyFromList(agents, input) {
  const raw = typeof input === "string" ? input.trim() : "";
  const lower = raw.toLowerCase();
  if (!lower)
    return { key: "", resolved: false, id: null, name: null };
  const list = normalizeAgentList(agents).filter((a) => a && typeof a === "object");
  let found = list.find((a) => typeof a.id === "string" && a.id.trim().toLowerCase() === lower);
  if (!found) {
    found = list.find((a) => typeof a.name === "string" && a.name.trim().toLowerCase() === lower);
  }
  if (found && typeof found.id === "string" && found.id.trim()) {
    return {
      key: found.id.trim().toLowerCase(),
      resolved: true,
      id: found.id,
      name: typeof found.name === "string" ? found.name : found.id
    };
  }
  return { key: lower, resolved: false, id: null, name: null };
}
function toFiniteNumberOrNull(value) {
  if (value === null || value === undefined || value === "" || value === false)
    return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function toTokenNumber(value) {
  const n = toFiniteNumberOrNull(value);
  return n == null ? 0 : n;
}
function normalizeTokenUsage(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return null;
  const cache = raw.cache && typeof raw.cache === "object" ? raw.cache : {};
  return {
    input: toTokenNumber(raw.input),
    output: toTokenNumber(raw.output),
    reasoning: toTokenNumber(raw.reasoning),
    cacheRead: toTokenNumber(cache.read ?? raw.cacheRead),
    cacheWrite: toTokenNumber(cache.write ?? raw.cacheWrite)
  };
}
function summarizeTokenUsage(raw) {
  const t = normalizeTokenUsage(raw);
  if (!t)
    return null;
  const total = t.input + t.output + t.reasoning + t.cacheRead + t.cacheWrite;
  const inputContext = t.input + t.cacheRead + t.cacheWrite;
  const cacheHitRate = inputContext > 0 ? t.cacheRead / inputContext * 100 : null;
  return { ...t, total, inputContext, cacheHitRate };
}
function findLatestAssistantModel(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1;i >= 0; i -= 1) {
    const msg = list[i];
    if (!msg || msg.type !== "assistant")
      continue;
    const model = normalizeModelRef(msg.model);
    if (model)
      return model;
  }
  return null;
}
function findLatestAssistantUsage(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1;i >= 0; i -= 1) {
    const msg = list[i];
    if (!msg || msg.type !== "assistant" || !msg.tokens || typeof msg.tokens !== "object") {
      continue;
    }
    const usage = summarizeTokenUsage(msg.tokens);
    if (!usage)
      continue;
    const model = normalizeModelRef(msg.model) ?? msg.model ?? null;
    const cost = toFiniteNumberOrNull(msg.cost);
    const completedAt = toFiniteNumberOrNull(msg.time?.completed);
    const createdAt = toFiniteNumberOrNull(msg.time?.created);
    return {
      model,
      usage,
      cost,
      completedAt: completedAt ?? createdAt ?? null
    };
  }
  return null;
}
function findModelInfo(modelList, modelRef) {
  const ref = normalizeModelRef(modelRef);
  if (!ref)
    return null;
  const list = normalizeModelList(modelList).filter((m) => m && typeof m === "object");
  const found = list.find((item) => {
    const providerID = item.providerID ?? item.provider;
    if (providerID !== ref.providerID)
      return false;
    return item.id === ref.id || item.modelID === ref.id;
  });
  if (!found)
    return null;
  const limitRaw = found.limit && typeof found.limit === "object" ? found.limit : null;
  return {
    providerID: found.providerID ?? ref.providerID,
    id: found.id ?? found.modelID ?? ref.id,
    modelID: found.modelID ?? found.id ?? ref.id,
    name: typeof found.name === "string" ? found.name : null,
    limit: limitRaw ? {
      context: toFiniteNumberOrNull(limitRaw.context),
      input: toFiniteNumberOrNull(limitRaw.input),
      output: toFiniteNumberOrNull(limitRaw.output)
    } : null
  };
}
function extractAssistantText(msg) {
  if (!msg || typeof msg !== "object")
    return "";
  if (msg.type !== "assistant")
    return "";
  const parts = [];
  if (Array.isArray(msg.content)) {
    for (const item of msg.content) {
      if (!item || typeof item !== "object")
        continue;
      if (item.type === "text" && typeof item.text === "string" && item.text.trim() !== "") {
        parts.push(item.text);
      }
    }
  }
  if (parts.length === 0 && typeof msg.text === "string" && msg.text.trim() !== "") {
    parts.push(msg.text);
  }
  return parts.join(`
`);
}
function extractAssistantToolNames(msg) {
  const names = [];
  if (!msg || !Array.isArray(msg.content))
    return names;
  for (const item of msg.content) {
    if (!item || typeof item !== "object")
      continue;
    if (item.type === "tool") {
      const name = typeof item.name === "string" && item.name || typeof item.tool === "string" && item.tool || typeof item.toolName === "string" && item.toolName || "unknown";
      names.push(name);
    }
  }
  return names;
}
function findLastAssistantText(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1;i >= 0; i -= 1) {
    const msg = list[i];
    if (!msg || msg.type !== "assistant")
      continue;
    const text = extractAssistantText(msg);
    if (text.trim() !== "")
      return text;
  }
  return "";
}
var ERROR_REASON_MAX_CHARS = 300;
function formatErrorReason(error) {
  if (error == null)
    return null;
  if (typeof error === "string") {
    const s = error.trim();
    return s ? shorten(s, ERROR_REASON_MAX_CHARS) : null;
  }
  if (typeof error === "number" || typeof error === "boolean")
    return String(error);
  if (typeof error !== "object")
    return null;
  if (error.error != null && error.error !== error) {
    const inner = formatErrorReason(error.error);
    if (inner)
      return inner;
  }
  const typeName = typeof error.type === "string" && error.type.trim() ? error.type.trim() : typeof error.name === "string" && error.name.trim() && error.name.trim() !== "Error" ? error.name.trim() : "";
  const message = typeof error.message === "string" ? error.message.trim() : "";
  const reason = typeof error.reason === "string" ? error.reason.trim() : "";
  let bodyText = "";
  const resp = error.response;
  if (typeof resp === "string" && resp.trim()) {
    bodyText = resp.trim();
  } else if (resp && typeof resp === "object") {
    if (typeof resp.body === "string" && resp.body.trim())
      bodyText = resp.body.trim();
    else if (typeof resp.message === "string" && resp.message.trim())
      bodyText = resp.message.trim();
    else if (resp.body != null) {
      try {
        bodyText = JSON.stringify(resp.body);
      } catch {
        bodyText = "";
      }
    }
  }
  let head = "";
  if (typeName && message) {
    head = message.toLowerCase().startsWith(typeName.toLowerCase()) ? message : `${typeName}: ${message}`;
  } else if (message) {
    head = message;
  } else if (typeName) {
    head = typeName;
  } else if (reason) {
    head = reason;
  } else if (bodyText) {
    head = bodyText;
  } else if (typeof error.error === "string" && error.error.trim()) {
    head = error.error.trim();
  } else {
    try {
      const json = JSON.stringify(error);
      head = json && json !== "{}" ? json : "";
    } catch {
      head = "";
    }
  }
  if (!head)
    return null;
  const extras = [];
  const status = error.status ?? error.statusCode ?? resp?.status ?? resp?.statusCode;
  if (status != null && status !== "")
    extras.push(`status=${status}`);
  if (reason && !head.includes(reason))
    extras.push(`reason=${reason}`);
  if (error.retryAfterMs != null && Number.isFinite(Number(error.retryAfterMs))) {
    extras.push(`retryAfterMs=${error.retryAfterMs}`);
  }
  if (bodyText && !head.includes(bodyText))
    extras.push(`body=${shorten(bodyText, 200)}`);
  const text = extras.length > 0 ? `${head} (${extras.join(", ")})` : head;
  return shorten(text, ERROR_REASON_MAX_CHARS);
}
function assistantMessageErrorReason(msg) {
  if (!msg || typeof msg !== "object" || msg.type !== "assistant")
    return null;
  const fromError = formatErrorReason(msg.error);
  if (fromError)
    return fromError;
  const finish = typeof msg.finish === "string" ? msg.finish.trim().toLowerCase() : "";
  if (finish === "error" || finish === "failed") {
    const alt = formatErrorReason(msg.errorReason ?? msg.errorInfo ?? msg.message);
    if (alt)
      return alt;
    const text = extractAssistantText(msg) || (typeof msg.text === "string" ? msg.text : "");
    if (text.trim() !== "")
      return shorten(text.trim(), ERROR_REASON_MAX_CHARS);
    return "\u672A\u77E5\u9519\u8BEF\uFF08finish=error\uFF09";
  }
  return null;
}
function findLatestAssistantError(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1;i >= 0; i -= 1) {
    const msg = list[i];
    if (!msg || msg.type !== "assistant")
      continue;
    const reason = assistantMessageErrorReason(msg);
    if (reason)
      return reason;
  }
  return null;
}
function formatMessageLine(msg, { maxChars = 2000 } = {}) {
  if (!msg || typeof msg !== "object")
    return null;
  const type = typeof msg.type === "string" ? msg.type : "unknown";
  if (type === "user" || type === "synthetic" || type === "system") {
    const text = typeof msg.text === "string" ? msg.text : "";
    if (text.trim() === "")
      return null;
    return `[${type}]
${shorten(text, maxChars)}`;
  }
  if (type === "assistant") {
    const text = extractAssistantText(msg);
    const tools = extractAssistantToolNames(msg);
    const errorReason = assistantMessageErrorReason(msg);
    if (text.trim() === "" && tools.length === 0) {
      return errorReason ? `[assistant] \u5931\u8D25\uFF1A${errorReason}` : null;
    }
    const blocks = [];
    if (text.trim() !== "")
      blocks.push(shorten(text, maxChars));
    if (tools.length > 0)
      blocks.push(tools.map((n) => `[tool: ${n}]`).join(" "));
    if (errorReason)
      blocks.push(`\u5931\u8D25\uFF1A${errorReason}`);
    return `[assistant]
${blocks.join(`
`)}`;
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
    return `[${type}]
${shorten(msg.text, maxChars)}`;
  }
  return null;
}
function formatRecentMessages({ sessionID, title, messages, limit = 10, maxChars = 2000 }) {
  const list = Array.isArray(messages) ? messages : [];
  const formatted = [];
  for (let i = list.length - 1;i >= 0 && formatted.length < limit; i -= 1) {
    const line = formatMessageLine(list[i], { maxChars });
    if (line != null)
      formatted.push(line);
  }
  formatted.reverse();
  const header = `\u4F1A\u8BDD ${title || "(\u65E0\u6807\u9898)"} (${sessionID}) \u6700\u8FD1 ${formatted.length} \u6761\u6D88\u606F\uFF08\u603B\u6D88\u606F\u6570 ${list.length}\uFF09\uFF1A`;
  if (formatted.length === 0)
    return `${header}
\uFF08\u6CA1\u6709\u53EF\u663E\u793A\u7684\u6D88\u606F\uFF09`;
  return `${header}

${formatted.join(`

`)}`;
}
var SUPERVISOR_ENVELOPE_MARKER = "[SUPERVISOR MESSAGE]";
function stripDuplicateSupervisorEnvelope(text) {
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
function buildSupervisorEnvelope(message) {
  const body = stripDuplicateSupervisorEnvelope(message);
  return ["[SUPERVISOR MESSAGE] From: supervisor agent", "---", body].join(`
`);
}
function filterOutSupervisorSessions(sessions) {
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
function formatSessionListEntry(session, stateResult, options = {}) {
  if (!session || typeof session !== "object")
    return "";
  const state = stateResult?.state || "unknown";
  const outcome = stateResult?.outcome ?? session.outcome ?? "-";
  const title = typeof session.title === "string" && session.title.trim() ? session.title : "(\u65E0\u6807\u9898)";
  const id = session.id || "(\u672A\u77E5ID)";
  const updated = formatTime(session.time?.updated);
  const dir = session.location?.directory || "-";
  const modelRef = normalizeModelRef(options.model ?? session.model);
  const modelSource = options.modelSource ?? "session";
  let modelText = "\u672A\u77E5";
  if (modelRef) {
    modelText = formatModel(modelRef);
    if (FALLBACK_MODEL_SOURCES.has(modelSource)) {
      modelText += `\uFF08\u9ED8\u8BA4: ${modelSource}\uFF09`;
    }
  }
  const project = options.project && typeof options.project === "object" ? options.project : {};
  const projectName = typeof project.projectName === "string" && project.projectName.trim() ? project.projectName.trim() : null;
  const projectID = project.projectID ?? session.projectID ?? null;
  const projectText = projectName || projectID ? `${projectName || "\u672A\u77E5"} (${projectID || "\u672A\u77E5"})` : "\u672A\u77E5";
  return [
    `- [${state}] ${title} (${id})`,
    `  agent=${session.agent ?? "-"} | outcome=${outcome} | model=${modelText} | updated=${updated}`,
    `  project=${projectText} | dir=${dir}`
  ].join(`
`);
}
function formatSessionList({
  sessions = [],
  stateOf,
  projectOf,
  modelOf,
  directory,
  project,
  filter,
  includeChildren = false,
  ignoredSupervisorCount = 0
}) {
  const scope = [];
  if (directory)
    scope.push(`directory=${directory}`);
  if (project)
    scope.push(`project=${project}`);
  scope.push(includeChildren ? "\u5305\u542B\u5B50\u4F1A\u8BDD" : "\u4EC5\u9876\u5C42\u4F1A\u8BDD");
  if (filter)
    scope.push(`filter="${filter}"`);
  const lines = [
    `\u4F1A\u8BDD\u5217\u8868\uFF08${scope.join("\uFF0C")}\uFF0C\u5171 ${sessions.length} \u4E2A\uFF1B\u5DF2\u5FFD\u7565 ${ignoredSupervisorCount} \u4E2A supervisor \u4F1A\u8BDD\uFF09\uFF1A`
  ];
  if (sessions.length === 0) {
    lines.push("\uFF08\u6CA1\u6709\u5339\u914D\u7684\u4F1A\u8BDD\uFF09");
    return lines.join(`
`);
  }
  for (const s of sessions) {
    const st = stateOf ? stateOf(s) : { state: "unknown", outcome: null };
    const projectInfo = projectOf ? projectOf(s) : undefined;
    const modelInfo = modelOf ? modelOf(s) : null;
    lines.push(formatSessionListEntry(s, st, {
      project: projectInfo,
      model: modelInfo?.model,
      modelSource: modelInfo?.source
    }));
  }
  return lines.join(`
`);
}
function formatModelIdForDisplay(modelRef, modelName) {
  const normalized = normalizeModelRef(modelRef);
  if (!normalized)
    return "\u672A\u77E5";
  const id = formatModel(normalized);
  const name = typeof modelName === "string" && modelName.trim() ? modelName.trim() : null;
  return name ? `${id}\uFF08${name}\uFF09` : id;
}
var FALLBACK_MODEL_SOURCES = new Set(["agent_default", "global_default", "latest_message"]);
function formatStatusModelLabel(d) {
  const normalized = normalizeModelRef(d?.model);
  if (!normalized)
    return "\u672A\u77E5";
  const label = formatModelIdForDisplay(normalized, d.modelName);
  if (FALLBACK_MODEL_SOURCES.has(d.modelSource)) {
    return `${label}\uFF08\u672A\u663E\u5F0F\u6307\u5B9A\uFF0C\u91C7\u7528\u9ED8\u8BA4/\u63A8\u65AD\uFF1B\u6765\u6E90: ${d.modelSource}\uFF09`;
  }
  return label;
}
function formatStatusDetails(d, { includeDescendants = false } = {}) {
  if (!d || typeof d !== "object")
    return "\uFF08\u65E0\u72B6\u6001\u4FE1\u606F\uFF09";
  const lines = [];
  lines.push(`\u3010${d.title || "(\u65E0\u6807\u9898)"}\u3011 (${d.sessionID})`);
  lines.push(`\u72B6\u6001: ${d.state || "unknown"} | outcome: ${d.outcome ?? "-"} | settled: ${d.settled === true ? "true" : d.settled === false ? "false" : "unknown"}`);
  lines.push(`agent: ${d.agent ?? "-"} | \u6A21\u578B ID: ${formatStatusModelLabel(d)} | directory: ${d.directory ?? "-"}`);
  const projectName = typeof d.projectName === "string" && d.projectName.trim() ? d.projectName.trim() : null;
  const projectID = d.projectID ?? null;
  if (projectName || projectID) {
    lines.push(`\u9879\u76EE: ${projectName ?? "\u672A\u77E5"} (${projectID ?? "\u672A\u77E5"})`);
  }
  if (d.workspace || d.sessionPath) {
    lines.push(`\u6240\u5C5E\u5DE5\u4F5C\u533A: ${d.workspace ?? "\u672A\u77E5"} | \u4F1A\u8BDD\u8DEF\u5F84: ${d.sessionPath ?? "\u672A\u77E5"}${d.projectDirectory ? ` | \u9879\u76EE\u76EE\u5F55: ${d.projectDirectory}` : ""}`);
  }
  lines.push(`\u6700\u8FD1\u6D3B\u52A8: ${formatTime(d.updatedAt)}${d.busy ? " (busy)" : ""} | \u521B\u5EFA: ${formatTime(d.createdAt)}`);
  if (d.outcome === "failed") {
    lines.push(`\u5931\u8D25\u539F\u56E0: ${d.failureReason || "\u672A\u77E5\uFF08\u5BBF\u4E3B\u672A\u63D0\u4F9B\u9519\u8BEF\u4FE1\u606F\uFF09"}`);
  }
  if (d.outcome === "interrupted" && d.interruptReason) {
    lines.push(`\u4E2D\u65AD\u539F\u56E0: ${d.interruptReason}`);
  }
  if (d.permissionWaiting) {
    const pending = Array.isArray(d.pendingPermissions) ? d.pendingPermissions : [];
    const count = d.pendingPermissionCount ?? pending.length;
    lines.push(`\u6743\u9650\u7B49\u5F85: \u662F\uFF08\u5F85\u5904\u7406\u8BF7\u6C42 ${count} \u4E2A\uFF09`);
    const shown = pending.slice(0, 3);
    for (const rec of shown) {
      const detailLines = formatPermissionRequestLines(rec ?? {}).filter((line) => !line.startsWith("options:"));
      for (const detailLine of detailLines)
        lines.push(`  ${detailLine}`);
      lines.push("  options: once\uFF08\u4EC5\u672C\u6B21\u5141\u8BB8\uFF09/ always\uFF08\u603B\u662F\u5141\u8BB8\uFF09/ reject\uFF08\u62D2\u7EDD\uFF09");
      lines.push(`  \u56DE\u590D\u65B9\u5F0F\uFF1Asupervisor_permission_reply(session_id=${d.sessionID ?? "<session_id>"}, request_id=${rec?.id ?? rec?.requestID ?? "<request_id>"}, decision="once"|"always"|"reject", message="\u53EF\u9009\u8BF4\u660E")`);
    }
    if (pending.length > shown.length) {
      lines.push(`  \uFF08\u5176\u4F59 ${pending.length - shown.length} \u4E2A\u8BF7\u6C42\u672A\u5217\u51FA\uFF1B\u53EF\u7528 supervisor_session_details \u67E5\u770B\uFF09`);
    }
  } else {
    lines.push("\u6743\u9650\u7B49\u5F85: \u5426");
  }
  {
    const formsList = Array.isArray(d.pendingForms) ? d.pendingForms : [];
    const formsCount = d.pendingFormsCount ?? formsList.length;
    if (formsCount > 0 || formsList.length > 0) {
      lines.push(`\u5F85\u56DE\u7B54\u8868\u5355: ${formsCount}`);
      if (formsList.length === 0) {
        lines.push("  \uFF08\u672A\u83B7\u53D6\u5230\u8868\u5355\u8BE6\u60C5\uFF1B\u53EF\u7528 supervisor_session_details \u67E5\u770B\uFF09");
      } else {
        const shownForms = formsList.slice(0, 3);
        for (const form of shownForms) {
          lines.push(...formatFormDigestLines(form, d.sessionID));
        }
        if (formsList.length > shownForms.length) {
          lines.push(`  \uFF08\u5176\u4F59 ${formsList.length - shownForms.length} \u4E2A\u8868\u5355\u672A\u5217\u51FA\uFF1B\u53EF\u7528 supervisor_session_details \u67E5\u770B\uFF09`);
        }
      }
    }
  }
  lines.push(`\u5B50\u4F1A\u8BDD: \u5171 ${d.descendantCount ?? 0} \u4E2A\uFF0C\u6D3B\u8DC3 ${Array.isArray(d.activeDescendants) ? d.activeDescendants.length : 0} \u4E2A`);
  if (includeDescendants) {
    const active = Array.isArray(d.activeDescendants) ? d.activeDescendants : [];
    const all = Array.isArray(d.descendants) ? d.descendants : [];
    const shown = all.length > 0 ? all : active;
    if (shown.length > 0) {
      for (const child of shown) {
        lines.push(`  - [${child.state}] ${child.title || "(\u65E0\u6807\u9898)"} (${child.id}) agent=${child.agent ?? "-"} outcome=${child.outcome ?? "-"} depth=${child.depth ?? "?"}`);
      }
    } else {
      lines.push("  \uFF08\u65E0\u5B50\u4F1A\u8BDD\uFF09");
    }
  }
  if (d.lastOutputOmitted) {
    lines.push("\u6700\u540E\u8F93\u51FA\u6458\u8981: \u672A\u8BF7\u6C42\uFF08include_output=false\uFF09");
  } else if (d.lastOutputError) {
    lines.push(`\u6700\u540E\u8F93\u51FA\u6458\u8981: \u8BFB\u53D6\u5931\u8D25\uFF08${d.lastOutputError}\uFF09`);
  } else if (d.lastOutput && d.lastOutput.preview) {
    lines.push("\u6700\u540E\u8F93\u51FA\u6458\u8981\uFF08\u5168\u6587\u7528 supervisor_session_messages \u67E5\u770B\uFF09:");
    lines.push(d.lastOutput.preview);
  } else {
    lines.push("\u6700\u540E\u8F93\u51FA\u6458\u8981: \uFF08\u6682\u65E0 assistant \u6587\u672C\u8F93\u51FA\uFF09");
  }
  return lines.join(`
`);
}
function fmtCount(value) {
  return value == null || !Number.isFinite(Number(value)) ? "\u672A\u77E5" : String(Number(value));
}
function fmtCostUsd(value) {
  return typeof value === "number" && Number.isFinite(value) ? `$${value}` : "\u672A\u77E5";
}
function formatSessionDetails(d) {
  if (!d || typeof d !== "object")
    return "\uFF08\u65E0\u4F1A\u8BDD\u8BE6\u7EC6\u4FE1\u606F\uFF09";
  const lines = [];
  lines.push(`\u3010${d.title || "(\u65E0\u6807\u9898)"}\u3011 (${d.sessionID || "\u672A\u77E5"})`);
  lines.push(`\u72B6\u6001: ${d.state || "unknown"} | outcome: ${d.outcome ?? "\u672A\u77E5"} | settled: ${d.settled === true ? "true" : d.settled === false ? "false" : "\u672A\u77E5"}`);
  const unknown = (value) => value == null || value === "" ? "\u672A\u77E5" : value;
  lines.push(`\u6240\u5C5E\u9879\u76EE: ${unknown(d.projectName)} | projectID: ${unknown(d.projectID)}`);
  lines.push(`\u6240\u5C5E\u5DE5\u4F5C\u533A: ${unknown(d.workspace)} | \u4F1A\u8BDD\u8DEF\u5F84: ${unknown(d.sessionPath)}`);
  lines.push(`\u9879\u76EE\u76EE\u5F55: ${unknown(d.projectDirectory)}`);
  lines.push(`agent: ${d.agent ?? "\u672A\u77E5"} | directory: ${d.directory ?? "\u672A\u77E5"} | \u7236\u4F1A\u8BDD: ${d.parentID ?? "\uFF08\u65E0\uFF09"}`);
  const modelLimit = d.modelLimit && typeof d.modelLimit === "object" ? d.modelLimit : null;
  const limitText = modelLimit ? `context=${fmtCount(modelLimit.context)} | input=${fmtCount(modelLimit.input)} | output=${fmtCount(modelLimit.output)}` : "\u672A\u77E5";
  const modelSource = d.modelSource ?? "\u672A\u77E5";
  const sourceSuffix = FALLBACK_MODEL_SOURCES.has(d.modelSource) ? "\uFF08\u4F1A\u8BDD\u672A\u663E\u5F0F\u6307\u5B9A\uFF0C\u91C7\u7528\u9ED8\u8BA4\uFF09" : "";
  lines.push(`\u6A21\u578B ID: ${formatModelIdForDisplay(d.model)} | \u6A21\u578B\u540D: ${d.modelName ?? "\u672A\u77E5"} | \u4E0A\u4E0B\u6587\u9650\u5236: ${limitText} | \u6765\u6E90: ${modelSource}${sourceSuffix}`);
  if (d.outcome === "failed") {
    lines.push(`\u5931\u8D25\u539F\u56E0: ${d.failureReason || "\u672A\u77E5\uFF08\u5BBF\u4E3B\u672A\u63D0\u4F9B\u9519\u8BEF\u4FE1\u606F\uFF09"}`);
  }
  if (d.outcome === "interrupted" && d.interruptReason) {
    lines.push(`\u4E2D\u65AD\u539F\u56E0: ${d.interruptReason}`);
  }
  const cumulative = d.cumulativeTokens || null;
  if (cumulative) {
    lines.push(`\u4F1A\u8BDD\u7D2F\u8BA1: input=${fmtCount(cumulative.input)} | output=${fmtCount(cumulative.output)} | reasoning=${fmtCount(cumulative.reasoning)} | cache_read=${fmtCount(cumulative.cacheRead)} | cache_write=${fmtCount(cumulative.cacheWrite)} | total=${fmtCount(cumulative.total)}`);
  } else {
    lines.push("\u4F1A\u8BDD\u7D2F\u8BA1: \u672A\u77E5");
  }
  lines.push(`\u7D2F\u8BA1\u6210\u672C: ${fmtCostUsd(d.cost)}`);
  if (cumulative && cumulative.cacheHitRate != null) {
    lines.push(`\u7F13\u5B58\u547D\u4E2D\u7387: ${cumulative.cacheHitRate.toFixed(1)}%\uFF08cache_read / (input + cache_read + cache_write)\uFF09`);
  } else {
    lines.push("\u7F13\u5B58\u547D\u4E2D\u7387: \u672A\u77E5\uFF08cache_read / (input + cache_read + cache_write)\uFF09");
  }
  const latest = d.latestCall || null;
  if (latest && latest.usage) {
    lines.push(`\u6700\u8FD1\u4E00\u6B21\u8C03\u7528: model=${latest.model ? formatModel(latest.model) : "\u672A\u77E5"} | input=${fmtCount(latest.usage.input)} | cache_read=${fmtCount(latest.usage.cacheRead)} | cache_write=${fmtCount(latest.usage.cacheWrite)} | output=${fmtCount(latest.usage.output)} | reasoning=${fmtCount(latest.usage.reasoning)} | cost=${fmtCostUsd(latest.cost)} | \u5B8C\u6210\u65F6\u95F4=${formatTime(latest.completedAt)}`);
  } else {
    lines.push("\u6700\u8FD1\u4E00\u6B21\u8C03\u7528: \u672A\u77E5");
  }
  if (d.latestInputContext != null) {
    if (d.contextLimit != null && d.contextUsagePercent != null) {
      lines.push(`\u6700\u8FD1\u4E00\u6B21\u8F93\u5165\u4E0A\u4E0B\u6587: ${fmtCount(d.latestInputContext)} / ${fmtCount(d.contextLimit)}\uFF08${d.contextUsagePercent.toFixed(1)}%\uFF09`);
    } else {
      lines.push(`\u6700\u8FD1\u4E00\u6B21\u8F93\u5165\u4E0A\u4E0B\u6587: ${fmtCount(d.latestInputContext)}\uFF08\u6A21\u578B\u4E0A\u4E0B\u6587\u9650\u5236\u672A\u77E5\uFF09`);
    }
  } else {
    lines.push("\u6700\u8FD1\u4E00\u6B21\u8F93\u5165\u4E0A\u4E0B\u6587: \u672A\u77E5");
  }
  const activeCount = Array.isArray(d.activeDescendants) ? d.activeDescendants.length : 0;
  const waiting = d.permissionWaiting ? `\u662F\uFF08\u5F85\u5904\u7406\u8BF7\u6C42 ${d.pendingPermissionCount ?? "?"} \u4E2A\uFF09` : "\u5426";
  lines.push(`\u5B50\u4F1A\u8BDD: \u5171 ${d.descendantCount ?? 0} \u4E2A\uFF0C\u6D3B\u8DC3 ${activeCount} \u4E2A | \u6743\u9650\u7B49\u5F85: ${waiting}`);
  if (d.permissionWaiting && Array.isArray(d.pendingPermissions) && d.pendingPermissions.length > 0) {
    const shown = d.pendingPermissions.slice(0, 3);
    for (const rec of shown) {
      const action = typeof rec?.action === "string" && rec.action.trim() ? rec.action.trim() : "unknown";
      const resources = normalizePermissionResources(rec?.resources).slice(0, 3).map(formatResourceItem).join(", ");
      const reqId = rec?.id ?? rec?.requestID ?? "?";
      lines.push(`  - ${action}${resources ? ` (${resources})` : ""} [request: ${reqId}]`);
    }
    if (d.pendingPermissions.length > shown.length) {
      lines.push(`  \uFF08\u5176\u4F59 ${d.pendingPermissions.length - shown.length} \u4E2A\u8BF7\u6C42\u672A\u5217\u51FA\uFF09`);
    }
  }
  {
    const formsList = Array.isArray(d.pendingForms) ? d.pendingForms : [];
    const formsCount = d.pendingFormsCount ?? formsList.length;
    if (formsCount > 0 || formsList.length > 0) {
      lines.push(`\u5F85\u56DE\u7B54\u8868\u5355: ${formsCount}`);
      if (formsList.length === 0) {
        lines.push("  \uFF08\u672A\u83B7\u53D6\u5230\u8868\u5355\u8BE6\u60C5\uFF1B\u53EF\u7528 supervisor_session_details \u67E5\u770B\uFF09");
      } else {
        const shownForms = formsList.slice(0, 3);
        for (const form of shownForms) {
          lines.push(...formatFormDigestLines(form, d.sessionID));
        }
        if (formsList.length > shownForms.length) {
          lines.push(`  \uFF08\u5176\u4F59 ${formsList.length - shownForms.length} \u4E2A\u8868\u5355\u672A\u5217\u51FA\uFF1B\u53EF\u7528 supervisor_session_details \u67E5\u770B\uFF09`);
        }
      }
    }
  }
  return lines.join(`
`);
}
function getPermissionRequestId(ev, data, sessionID) {
  const d = data && typeof data === "object" ? data : {};
  const base = (d.id || d.permissionID || d.requestID || "").toString().trim();
  if (base)
    return base;
  if (ev && ev.id != null && String(ev.id).trim() !== "")
    return String(ev.id);
  const stamp = ev?.created ?? d.created ?? null;
  if (stamp != null && stamp !== "")
    return `perm:${sessionID}:${stamp}`;
  const action = typeof d.action === "string" && d.action ? d.action : "unknown";
  const resources = Array.isArray(d.resources) ? d.resources.slice(0, 3).join(",") : "";
  return `perm:${sessionID}:${action}:${resources}`;
}
function normalizePermissionResources(value) {
  if (Array.isArray(value))
    return value.filter((item) => item != null);
  if (value == null)
    return [];
  return [value];
}
function formatResourceItem(item) {
  if (typeof item === "string")
    return item;
  if (typeof item === "number" || typeof item === "boolean")
    return String(item);
  if (item && typeof item === "object") {
    const preferred = item.path ?? item.file ?? item.command ?? item.url ?? item.pattern ?? item.name ?? null;
    if (typeof preferred === "string" && preferred.trim())
      return preferred.trim();
    try {
      return JSON.stringify(item);
    } catch {
      return String(item);
    }
  }
  return String(item);
}
function formatPermissionRequestLines(record = {}) {
  const rec = record && typeof record === "object" ? record : {};
  const lines = [];
  const action = typeof rec.action === "string" && rec.action.trim() ? rec.action.trim() : "unknown";
  const resources = normalizePermissionResources(rec.resources);
  const preview = resources.slice(0, 3).map(formatResourceItem);
  lines.push(`permission: ${action}${preview.length > 0 ? ` (${preview.join(", ")})` : ""}`);
  const requestId = rec.id ?? rec.requestID ?? null;
  if (requestId != null && String(requestId).trim() !== "") {
    lines.push(`request: ${requestId}`);
  }
  if (resources.length > 0) {
    lines.push(`resources: ${shorten(resources.map(formatResourceItem).join(", "), 500)}`);
  }
  if (rec.save != null) {
    const saveText = Array.isArray(rec.save) ? rec.save.join(", ") : typeof rec.save === "string" ? rec.save : (() => {
      try {
        return JSON.stringify(rec.save);
      } catch {
        return String(rec.save);
      }
    })();
    if (saveText)
      lines.push(`save: ${shorten(saveText, 300)}`);
  }
  if (typeof rec.message === "string" && rec.message.trim()) {
    lines.push(`message: ${shorten(rec.message.trim(), 500)}`);
  }
  if (rec.source && typeof rec.source === "object") {
    const parts = [];
    if (rec.source.type)
      parts.push(String(rec.source.type));
    if (rec.source.id)
      parts.push(`id=${rec.source.id}`);
    const msgId = rec.source.messageID ?? rec.source.messageId;
    if (msgId)
      parts.push(`messageID=${msgId}`);
    if (parts.length > 0)
      lines.push(`source: ${parts.join(" ")}`);
  } else if (typeof rec.source === "string" && rec.source.trim()) {
    lines.push(`source: ${rec.source.trim()}`);
  }
  if (rec.metadata != null) {
    let metaText = "";
    if (typeof rec.metadata === "string")
      metaText = rec.metadata;
    else {
      try {
        metaText = JSON.stringify(rec.metadata);
      } catch {
        metaText = String(rec.metadata);
      }
    }
    if (metaText && metaText !== "{}")
      lines.push(`metadata: ${shorten(metaText, 300)}`);
  }
  lines.push("options: once\uFF08\u4EC5\u672C\u6B21\u5141\u8BB8\uFF09/ always\uFF08\u603B\u662F\u5141\u8BB8\uFF09/ reject\uFF08\u62D2\u7EDD\uFF09");
  return lines;
}
function clipInlineText(value, max = 200) {
  const str = typeof value === "string" ? value : String(value ?? "");
  const oneLine = str.replace(/\s+/g, " ").trim();
  if (oneLine.length <= max)
    return oneLine;
  return `${oneLine.slice(0, Math.max(0, max - 1))}\u2026`;
}
function formatFormOption(opt) {
  if (opt && typeof opt === "object") {
    const value = opt.value ?? opt.id ?? "";
    const label = opt.label ?? opt.name ?? "";
    if (label && String(label) !== String(value))
      return `${value}=${label}`;
    return String(value);
  }
  return String(opt);
}
function summarizeFormField(field) {
  const f = field && typeof field === "object" ? field : { key: String(field ?? "?") };
  const key = f.key ?? f.name ?? "?";
  const type = f.type ?? "unknown";
  const required = f.required === true ? "\u5FC5\u586B" : "\u975E\u5FC5\u586B";
  const parts = [`key=${key}`, `type=${type}`, required];
  if (typeof f.title === "string" && f.title.trim())
    parts.push(`\u6807\u9898=${clipInlineText(f.title, 80)}`);
  if (f.custom === true)
    parts.push("custom=true");
  const options = Array.isArray(f.options) ? f.options : [];
  if (options.length > 0) {
    const shown = options.slice(0, 10).map(formatFormOption).join(", ");
    const rest = options.length > 10 ? ` \u2026(+${options.length - 10})` : "";
    parts.push(`options: ${clipInlineText(shown, 240)}${rest}`);
  }
  if (typeof f.description === "string" && f.description.trim()) {
    parts.push(`description: ${clipInlineText(f.description, 200)}`);
  }
  return parts.join(" | ");
}
function formatFormRequestLines(form = {}) {
  const f = form && typeof form === "object" ? form : {};
  const id = f.id ?? f.formID ?? "(\u672A\u77E5)";
  const lines = [];
  lines.push(`form_id: ${id}`);
  lines.push(`form_title: ${typeof f.title === "string" && f.title.trim() ? clipInlineText(f.title, 200) : "(\u65E0\u6807\u9898)"}`);
  if (f.metadata != null) {
    let metaText = "";
    if (typeof f.metadata === "string")
      metaText = f.metadata;
    else {
      try {
        metaText = JSON.stringify(f.metadata);
      } catch {
        metaText = String(f.metadata);
      }
    }
    if (metaText && metaText !== "{}")
      lines.push(`metadata: ${clipInlineText(metaText, 300)}`);
  }
  const fields = Array.isArray(f.fields) ? f.fields : [];
  if (fields.length === 0) {
    lines.push("fields: \uFF08\u5BBF\u4E3B\u672A\u63D0\u4F9B\u5B57\u6BB5\u8BE6\u60C5\uFF09");
  } else {
    const maxFields = 20;
    const shown = fields.slice(0, maxFields);
    lines.push(`fields\uFF08\u5171 ${fields.length} \u4E2A${fields.length > maxFields ? `\uFF0C\u4EC5\u663E\u793A\u524D ${maxFields} \u4E2A` : ""}\uFF09:`);
    for (const field of shown)
      lines.push(`  - ${summarizeFormField(field)}`);
  }
  return lines;
}
function formatFormDigestLines(form, sessionID) {
  const f = form && typeof form === "object" ? form : {};
  const id = f.id ?? f.formID ?? "?";
  const title = typeof f.title === "string" && f.title.trim() ? clipInlineText(f.title, 120) : "(\u65E0\u6807\u9898)";
  const fields = Array.isArray(f.fields) ? f.fields : [];
  const shown = fields.slice(0, 8).map((field) => {
    const fl = field && typeof field === "object" ? field : {};
    const key = fl.key ?? fl.name ?? "?";
    const type = fl.type ?? "unknown";
    const required = fl.required === true ? "\u5FC5\u586B" : "\u975E\u5FC5\u586B";
    const options = Array.isArray(fl.options) ? fl.options.slice(0, 6).map(formatFormOption).join("/") : "";
    return `${key}(${type},${required}${options ? `,\u53EF\u9009\u503C: ${clipInlineText(options, 120)}` : ""})`;
  });
  const rest = fields.length > 8 ? ` \u2026(+${fields.length - 8})` : "";
  const lines = [
    `- form_id=${id} \u6807\u9898=${title}\uFF1B\u5B57\u6BB5: ${shown.length > 0 ? shown.join("; ") : "\uFF08\u65E0\uFF09"}${rest}`
  ];
  lines.push(`  \u56DE\u590D\u65B9\u5F0F\uFF1Asupervisor_form_reply(session_id=${sessionID ?? "<session_id>"}, form_id=${id}, answer={...} \u6216 cancel=true, message="\u53EF\u9009\u8BF4\u660E")`);
  return lines;
}
function resolveFormDisplay(extra = {}, targetDetails) {
  const formID = extra.formID ?? extra.formId ?? null;
  const pending = Array.isArray(targetDetails?.pendingForms) ? targetDetails.pendingForms : [];
  const match = formID != null ? pending.find((f) => f && String(f.id ?? f.formID) === String(formID)) || null : null;
  const base = extra.form && typeof extra.form === "object" ? extra.form : {};
  const pick = (key, fallback = null) => {
    if (extra[key] !== undefined && extra[key] !== null)
      return extra[key];
    if (base[key] !== undefined && base[key] !== null)
      return base[key];
    if (match?.[key] !== undefined && match?.[key] !== null)
      return match[key];
    return fallback;
  };
  return {
    ...match || {},
    ...base,
    id: formID ?? base.id ?? match?.id ?? extra.id ?? "(\u672A\u77E5)",
    sessionID: pick("sessionID", targetDetails?.sessionID ?? extra.sessionID ?? null),
    title: pick("title", ""),
    metadata: pick("metadata", null),
    fields: pick("fields", Array.isArray(match?.fields) ? match.fields : [])
  };
}
function resolvePermissionDisplayRecord(extra, targetDetails) {
  const requestID = extra.requestID ?? extra.id ?? null;
  const pending = Array.isArray(targetDetails?.pendingPermissions) ? targetDetails.pendingPermissions : [];
  const match = requestID != null ? pending.find((r) => r && (r.id === requestID || r.requestID === requestID)) || null : null;
  const pick = (key) => {
    if (extra[key] !== undefined && extra[key] !== null)
      return extra[key];
    return match?.[key];
  };
  const extraResources = Array.isArray(extra.resources) ? extra.resources : null;
  const resources = extraResources && extraResources.length > 0 ? extraResources : Array.isArray(match?.resources) ? match.resources : extraResources ?? [];
  return {
    id: requestID ?? match?.id ?? null,
    sessionID: targetDetails?.sessionID ?? extra.sessionID ?? null,
    action: pick("action"),
    resources,
    save: pick("save"),
    metadata: pick("metadata"),
    source: pick("source"),
    message: pick("message"),
    askedAt: pick("askedAt")
  };
}
function formatWatchEventMessage({ event, targetDetails, extra = {} }) {
  const title = targetDetails?.title || "(\u65E0\u6807\u9898)";
  const id = targetDetails?.sessionID || extra.sessionID || "(\u672A\u77E5ID)";
  const state = targetDetails?.state || (event === "permission-waiting" || event === "form-waiting" ? event : event);
  const outcome = targetDetails?.outcome ?? extra.outcome ?? "-";
  const lines = [
    "[opencode-simple-supervisor] \u4F1A\u8BDD\u901A\u77E5",
    `event: ${event}`,
    `session: ${title} (${id})`,
    `state: ${state} (outcome: ${outcome})`
  ];
  if (event === "settled") {
    const preview = targetDetails?.lastOutput?.preview;
    if (typeof preview === "string" && preview.trim() !== "") {
      lines.push("last_output_summary:");
      lines.push(shorten(preview, 500));
      lines.push("\u8BF7\u9605\u8BFB\u8F93\u51FA\u6458\u8981\u5E76\u6838\u5BF9\u4EFB\u52A1\u662F\u5426\u771F\u6B63\u5B8C\u6210\uFF1B\u5982\u5C1A\u672A\u5B8C\u6210\u6216\u9700\u8981\u8865\u5145\uFF0C\u8BF7\u7EE7\u7EED\u8DDF\u8FDB\u6216\u5411\u7528\u6237\u6C47\u62A5\u3002");
    } else {
      lines.push("last_output_summary: \uFF08\u65E0 assistant \u6587\u672C\u8F93\u51FA\uFF09");
      lines.push("\u8BF7\u6838\u5BF9\u4EFB\u52A1\u72B6\u6001\u5E76\u5411\u7528\u6237\u6C47\u62A5\u3002");
    }
    return lines.join(`
`);
  }
  if (event === "failed") {
    const eventError = formatErrorReason(extra.error);
    if (eventError)
      lines.push(`error: ${eventError}`);
    const failReason = targetDetails?.failureReason;
    if (failReason)
      lines.push(`failure_reason: ${failReason}`);
    lines.push("\u8BF7\u5224\u65AD\u662F\u5426\u9700\u8981\u5411\u7528\u6237\u6C47\u62A5\u6216\u505A\u540E\u7EED\u5904\u7406\u3002");
    return lines.join(`
`);
  }
  if (event === "interrupted") {
    const rawReason = targetDetails?.interruptReason ?? extra.reason ?? extra.interruptReason ?? null;
    const reason = typeof rawReason === "string" && rawReason.trim() ? rawReason.trim() : formatErrorReason(rawReason);
    if (reason)
      lines.push(`reason: ${reason}`);
    lines.push("\u8BF7\u5224\u65AD\u662F\u5426\u9700\u8981\u5411\u7528\u6237\u6C47\u62A5\u6216\u505A\u540E\u7EED\u5904\u7406\u3002");
    return lines.join(`
`);
  }
  if (event === "permission-waiting") {
    const record = resolvePermissionDisplayRecord(extra, targetDetails);
    lines.push(...formatPermissionRequestLines(record));
    const requestId = record.id ?? "(\u672A\u77E5)";
    lines.push(`\u56DE\u590D\u65B9\u5F0F\uFF1Asupervisor_permission_reply(session_id=${id}, request_id=${requestId}, decision="once"|"always"|"reject", message="\u53EF\u9009\u8BF4\u660E")`);
    lines.push("\u8BF7\u6839\u636E\u7528\u6237\u6388\u6743\u8303\u56F4\u4E0E\u98CE\u9669\u51B3\u5B9A\uFF1A\u4EC5\u5728\u660E\u786E\u6388\u6743/\u4F4E\u98CE\u9669\u5FC5\u8981\u64CD\u4F5C\u65F6\u5141\u8BB8\uFF0C\u4E0D\u786E\u5B9A\u65F6\u5411\u7528\u6237\u62A5\u544A\u8BF7\u6C42\u8BE6\u60C5\u7B49\u5F85\u6307\u793A\u3002");
    return lines.join(`
`);
  }
  if (event === "form-waiting") {
    const form = resolveFormDisplay(extra, targetDetails);
    lines.push(...formatFormRequestLines(form));
    const formId = form.id ?? extra.formID ?? "(\u672A\u77E5)";
    lines.push(`\u56DE\u590D\u65B9\u5F0F\uFF1Asupervisor_form_reply(session_id=${id}, form_id=${formId}, answer={...} \u6216 cancel=true, message="\u53EF\u9009\u8BF4\u660E")`);
    lines.push("\u8BF7\u8BFB\u53D6\u8868\u5355\u5B57\u6BB5\u8981\u6C42\u540E\u8C03\u7528 supervisor_form_reply \u4F5C\u7B54\uFF1B\u4E0D\u786E\u5B9A\u6216\u6D89\u53CA\u654F\u611F\u64CD\u4F5C\u65F6\u5148\u5411\u7528\u6237\u786E\u8BA4\u3002");
    return lines.join(`
`);
  }
  lines.push("\u8BF7\u5224\u65AD\u662F\u5426\u9700\u8981\u5411\u7528\u6237\u6C47\u62A5\u6216\u505A\u540E\u7EED\u5904\u7406\u3002");
  return lines.join(`
`);
}
function formatPolicyList(policies) {
  if (!Array.isArray(policies) || policies.length === 0)
    return "\uFF08\u65E0\uFF09";
  return policies.map((p) => `- ${p.subagent} -> ${formatModel(p)}\uFF08set_by: ${p.set_by ?? "-"}\uFF0Cupdated_at: ${p.updated_at ?? "-"}\uFF09`).join(`
`);
}

// src/config.js
var DEFAULT_AGENT = "orchestrator";
var CONFIG_FILE_NAME = "opencode-simple-supervisor.json";
var DEFAULT_SESSION_ASK_TIMEOUT_MS = 180000;
var DEFAULT_SESSION_ASK_ENABLED = true;
var DEFAULT_AUTOMATION_ENABLED = true;
var SESSION_ASK_TIMEOUT_ENV = "OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS";
function normalizePositiveTimeoutMs(value) {
  if (value === null || value === undefined || typeof value === "boolean")
    return null;
  if (typeof value === "string" && value.trim() === "")
    return null;
  const n = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(n) || n <= 0)
    return null;
  return Math.floor(n);
}
function resolveConfig({
  user,
  project,
  envAgent,
  envSessionAskTimeoutMs,
  options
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
  if (user && typeof user.debug === "boolean")
    debug = user.debug;
  if (project && typeof project.debug === "boolean")
    debug = project.debug;
  if (options && typeof options.debug === "boolean")
    debug = options.debug;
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
  let sessionAskTimeoutMs = DEFAULT_SESSION_ASK_TIMEOUT_MS;
  sources.push({
    field: "session_ask_timeout_ms",
    source: "fallback",
    value: sessionAskTimeoutMs
  });
  const applyTimeout = (raw, sourceName) => {
    const normalized = normalizePositiveTimeoutMs(raw);
    if (normalized == null)
      return;
    sessionAskTimeoutMs = normalized;
    sources.push({ field: "session_ask_timeout_ms", source: sourceName, value: normalized });
  };
  if (user)
    applyTimeout(user.session_ask_timeout_ms, "user-config");
  if (project)
    applyTimeout(project.session_ask_timeout_ms, "project-config");
  applyTimeout(envSessionAskTimeoutMs, "env");
  if (options)
    applyTimeout(options.session_ask_timeout_ms, "ctx.options");
  return {
    default_agent: defaultAgent,
    debug,
    session_ask_timeout_ms: sessionAskTimeoutMs,
    session_ask_enabled: sessionAskEnabled,
    automation_enabled: automationEnabled,
    sources
  };
}
function getUserConfigPath() {
  const base = isNonEmptyString(process.env.XDG_CONFIG_HOME) ? process.env.XDG_CONFIG_HOME : path.join(os.homedir(), ".config");
  return path.join(base, "opencode", CONFIG_FILE_NAME);
}
function getProjectConfigPath(directory) {
  if (!isNonEmptyString(directory))
    return null;
  return path.join(directory, ".opencode", CONFIG_FILE_NAME);
}
function readJsonFileSafe(filePath) {
  if (!filePath)
    return null;
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    if (err && (err.code === "ENOENT" || err.code === "ENOTDIR"))
      return null;
    console.error(`[opencode-simple-supervisor] \u8BFB\u53D6\u914D\u7F6E\u5931\u8D25 ${filePath}:`, err?.message || err);
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error(`[opencode-simple-supervisor] \u914D\u7F6E\u6587\u4EF6\u4E0D\u662F JSON \u5BF9\u8C61\uFF0C\u5DF2\u5FFD\u7565\uFF1A${filePath}`);
      return null;
    }
    return parsed;
  } catch (err) {
    console.error(`[opencode-simple-supervisor] \u914D\u7F6E\u6587\u4EF6 JSON \u89E3\u6790\u5931\u8D25\uFF0C\u5DF2\u5FFD\u7565\uFF1A${filePath}:`, err?.message || err);
    return null;
  }
}
function loadConfig(ctx) {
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
    options: ctx?.options && typeof ctx.options === "object" ? ctx.options : {}
  });
  setActiveConfig(config);
  if (config.debug) {
    console.error("[opencode-simple-supervisor] \u914D\u7F6E\u5DF2\u52A0\u8F7D\uFF1A", `default_agent=${config.default_agent}`, `session_ask_timeout_ms=${config.session_ask_timeout_ms}`, `session_ask_enabled=${config.session_ask_enabled}`, `automation_enabled=${config.automation_enabled}`, `user=${userPath}${user ? "" : "(\u65E0)"}`, `project=${projectPath || "(\u65E0)"}${project ? "" : "(\u65E0)"}`);
  }
  return config;
}

// src/capabilities.js
var CORE_REQUIRED_CAPABILITIES = [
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
  "storage.set"
];
var AUTOMATION_TOOL_NAMES = [
  "supervisor_automation_create",
  "supervisor_automation_list",
  "supervisor_automation_delete"
];
var TOOL_REQUIREMENTS = {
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
  supervisor_automation_delete: ["automation.list", "automation.delete"]
};
function isFn(value) {
  return typeof value === "function";
}
function safeGet(obj, key) {
  if (!obj || typeof obj !== "object")
    return;
  try {
    return obj[key];
  } catch {
    return;
  }
}
function detectHostCapabilities(ctx) {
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
        cancel: isFn(safeGet(form, "cancel"))
      }
    },
    permission: {
      list: isFn(safeGet(permission, "list")),
      reply: isFn(safeGet(permission, "reply"))
    },
    automation: {
      create: isFn(safeGet(automation, "create")),
      list: isFn(safeGet(automation, "list")),
      delete: isFn(safeGet(automation, "delete"))
    },
    event: { subscribe: isFn(safeGet(event, "subscribe")) },
    tool: {
      transform: isFn(safeGet(tool, "transform")),
      hook: isFn(safeGet(tool, "hook"))
    },
    agent: {
      transform: isFn(safeGet(agent, "transform")),
      list: isFn(safeGet(agent, "list"))
    },
    model: {
      list: isFn(safeGet(model, "list")),
      default: isFn(safeGet(model, "default"))
    },
    storage: {
      get: isFn(safeGet(storage, "get")),
      set: isFn(safeGet(storage, "set"))
    }
  };
}
function formatCapabilityPath(path) {
  const p = String(path ?? "");
  if (p.startsWith("automation."))
    return `ctx.experimental.${p}`;
  return `ctx.${p}`;
}
function hasCapability(capabilities, path) {
  let current = capabilities;
  for (const segment of String(path ?? "").split(".")) {
    if (!current || typeof current !== "object")
      return false;
    current = current[segment];
  }
  return current === true;
}
function assertCoreCapabilities(capabilities) {
  const missing = CORE_REQUIRED_CAPABILITIES.filter((path) => !hasCapability(capabilities, path));
  if (missing.length > 0) {
    throw new Error(`supervisor \u63D2\u4EF6\u65E0\u6CD5\u542F\u52A8\uFF1A\u5BBF\u4E3B\u7F3A\u5C11\u5FC5\u9700\u7684 OpenCode V2 \u63D2\u4EF6\u80FD\u529B\uFF1A${missing.map(formatCapabilityPath).join(", ")}\uFF08\u6838\u5FC3\u529F\u80FD\u9700 OpenCode >= v2.1.0\uFF1B\u5168\u91CF\u529F\u80FD\u9700 >= v2.4.5\uFF0C\u8BF7\u5347\u7EA7\u5BBF\u4E3B\uFF09`);
  }
  return capabilities;
}
function getToolRequirements(name) {
  const reqs = TOOL_REQUIREMENTS[name];
  return Array.isArray(reqs) ? [...reqs] : [];
}
function resolveToolAvailability({ config, capabilities, allToolNames } = {}) {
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
      reason = "\u914D\u7F6E session_ask_enabled=false \u5DF2\u5173\u95ED";
    } else if (AUTOMATION_TOOL_NAMES.includes(name) && cfg.automation_enabled === false) {
      reason = "\u914D\u7F6E automation_enabled=false \u5DF2\u5173\u95ED";
    }
    if (!reason) {
      const missing = getToolRequirements(name).filter((path) => !hasCapability(caps, path));
      if (missing.length > 0) {
        reason = `\u5BBF\u4E3B\u7F3A\u5C11 ${missing.map(formatCapabilityPath).join(", ")}`;
      }
    }
    if (reason)
      disable(name, reason);
    else
      enabledToolNames.push(name);
  }
  return { enabledToolNames, disabledToolNames, disabled, disabledReasons };
}

// src/store.js
import path2 from "path";
import { createHash } from "crypto";
var POLICY_STORAGE_BASE = "policies";
var WATCH_STORAGE_BASE = "watches";
var STORE_VERSION = 1;
function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}
function normalizeLocationDirectory(directory) {
  if (typeof directory !== "string" || directory.trim() === "")
    return null;
  const trimmed = directory.trim();
  try {
    return path2.resolve(trimmed);
  } catch {
    return trimmed;
  }
}
function getLocationKey(directory) {
  const normalized = normalizeLocationDirectory(directory);
  if (!normalized)
    return "default";
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}
function getScopedStorageKey(baseKey, directory) {
  return `${baseKey}:${getLocationKey(directory)}`;
}
function parseEntries(raw, keyName) {
  if (raw == null)
    return new Map;
  if (!isPlainObject(raw) || !isPlainObject(raw.entries)) {
    console.error(`[opencode-simple-supervisor] storage key "${keyName}" \u7ED3\u6784\u65E0\u6548\uFF0C\u5DF2\u5FFD\u7565\u5E76\u4F7F\u7528\u7A7A\u72B6\u6001`);
    return new Map;
  }
  const map = new Map;
  for (const [key, value] of Object.entries(raw.entries)) {
    if (isPlainObject(value))
      map.set(key, value);
  }
  return map;
}
function serializeEntries(map) {
  const entries = {};
  for (const [key, value] of map)
    entries[key] = value;
  return { version: STORE_VERSION, entries };
}
function policyKey(sessionID, subagentKey) {
  return `${sessionID}|${subagentKey}`;
}
function watchKey(supervisorSessionID, targetSessionID) {
  return `${supervisorSessionID}|${targetSessionID}`;
}
function normalizeTargetList(targetSessionIDs) {
  const list = Array.isArray(targetSessionIDs) ? targetSessionIDs : [targetSessionIDs];
  const out = [];
  for (const value of list) {
    if (typeof value !== "string")
      continue;
    const trimmed = value.trim();
    if (!trimmed || out.includes(trimmed))
      continue;
    out.push(trimmed);
  }
  return out;
}
function normalizeWatchRecord(value, key = "") {
  if (!isPlainObject(value))
    return null;
  const [keySup, keyTarget] = key.split("|");
  const sup = typeof value.supervisor_session_id === "string" && value.supervisor_session_id.trim() ? value.supervisor_session_id.trim() : typeof keySup === "string" && keySup.trim() ? keySup.trim() : "";
  const target = typeof value.target_session_id === "string" && value.target_session_id.trim() ? value.target_session_id.trim() : typeof keyTarget === "string" && keyTarget.trim() ? keyTarget.trim() : "";
  if (!sup || !target || sup === target)
    return null;
  return {
    supervisor_session_id: sup,
    target_session_id: target,
    updated_at: typeof value.updated_at === "string" ? value.updated_at : null
  };
}
function createStore(ctx) {
  const storage = ctx?.storage;
  const ctxDirectory = ctx?.location?.directory ?? null;
  const policyStorageKey = getScopedStorageKey(POLICY_STORAGE_BASE, ctxDirectory);
  const watchStorageKey = getScopedStorageKey(WATCH_STORAGE_BASE, ctxDirectory);
  let policies = new Map;
  let watches = new Map;
  let loaded = false;
  let writeQueue = Promise.resolve();
  function enqueue(task) {
    const run = writeQueue.then(task, task);
    writeQueue = run.then(() => {
      return;
    }, () => {
      return;
    });
    return run;
  }
  async function persist(keyName, map) {
    if (!storage || typeof storage.set !== "function") {
      throw new Error("ctx.storage \u4E0D\u53EF\u7528\uFF0C\u65E0\u6CD5\u6301\u4E45\u5316 supervisor \u6570\u636E");
    }
    await storage.set(keyName, serializeEntries(map));
  }
  async function load() {
    try {
      const rawPolicies = await storage?.get?.(policyStorageKey);
      policies = parseEntries(rawPolicies, policyStorageKey);
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6 storage "${policyStorageKey}" \u5931\u8D25\uFF0C\u4F7F\u7528\u7A7A\u7B56\u7565:`, err);
      policies = new Map;
    }
    try {
      const rawWatches = await storage?.get?.(watchStorageKey);
      const parsedWatches = parseEntries(rawWatches, watchStorageKey);
      const normalized = new Map;
      for (const [key, value] of parsedWatches) {
        const rec = normalizeWatchRecord(value, key);
        if (rec)
          normalized.set(watchKey(rec.supervisor_session_id, rec.target_session_id), rec);
      }
      watches = normalized;
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6 storage "${watchStorageKey}" \u5931\u8D25\uFF0C\u4F7F\u7528\u7A7A\u901A\u77E5\u5F52\u5C5E\u8868:`, err);
      watches = new Map;
    }
    loaded = true;
    return getStateSnapshot();
  }
  function getStateSnapshot() {
    return {
      policies: Array.from(policies.values()).map((v) => ({ ...v })),
      watches: Array.from(watches.values()).map((v) => ({ ...v }))
    };
  }
  function getPolicy(sessionID, subagentKey) {
    const key = policyKey(sessionID, String(subagentKey ?? "").trim().toLowerCase());
    const entry = policies.get(key);
    return entry ? { ...entry } : null;
  }
  function listPolicies(sessionID) {
    const out = [];
    for (const [key, value] of policies) {
      const idx = key.indexOf("|");
      if (idx === -1)
        continue;
      const sid = key.slice(0, idx);
      if (sid !== sessionID)
        continue;
      out.push({ session_id: sid, subagent: key.slice(idx + 1), ...value });
    }
    return out;
  }
  function setPolicy(sessionID, subagentKey, modelRef, setBy) {
    const normalizedSubagent = String(subagentKey ?? "").trim().toLowerCase();
    const key = policyKey(sessionID, normalizedSubagent);
    const entry = {
      providerID: modelRef.providerID,
      id: modelRef.id,
      ...modelRef.variant ? { variant: modelRef.variant } : {},
      set_by: setBy ?? null,
      updated_at: new Date().toISOString()
    };
    return enqueue(async () => {
      const next = new Map(policies);
      next.set(key, entry);
      await persist(policyStorageKey, next);
      policies = next;
      return { ...entry, session_id: sessionID, subagent: normalizedSubagent };
    });
  }
  function deletePolicy(sessionID, subagentKey) {
    const normalizedSubagent = String(subagentKey ?? "").trim().toLowerCase();
    const key = policyKey(sessionID, normalizedSubagent);
    return enqueue(async () => {
      if (!policies.has(key))
        return false;
      const next = new Map(policies);
      next.delete(key);
      await persist(policyStorageKey, next);
      policies = next;
      return true;
    });
  }
  function listWatches() {
    return Array.from(watches.values()).map((v) => ({ ...v }));
  }
  function listWatchesForSupervisor(supervisorSessionID) {
    return listWatches().filter((r) => r.supervisor_session_id === supervisorSessionID);
  }
  function listWatchesForTarget(targetSessionID) {
    return listWatches().filter((r) => r.target_session_id === targetSessionID);
  }
  function getWatch(supervisorSessionID, targetSessionID) {
    const entry = watches.get(watchKey(supervisorSessionID, targetSessionID));
    return entry ? { ...entry } : null;
  }
  function trackTargets(supervisorSessionID, targetSessionIDs) {
    const sup = typeof supervisorSessionID === "string" ? supervisorSessionID.trim() : "";
    return enqueue(async () => {
      const added = [];
      const existing = [];
      if (!sup)
        return { added, existing, rules: [] };
      const next = new Map(watches);
      const now = new Date().toISOString();
      for (const target of normalizeTargetList(targetSessionIDs)) {
        if (target === sup)
          continue;
        const key = watchKey(sup, target);
        if (next.has(key)) {
          existing.push(target);
          continue;
        }
        next.set(key, {
          supervisor_session_id: sup,
          target_session_id: target,
          updated_at: now
        });
        added.push(target);
      }
      if (added.length > 0) {
        await persist(watchStorageKey, next);
        watches = next;
      }
      const rules = Array.from(watches.values()).filter((r) => r.supervisor_session_id === sup).map((r) => ({ ...r }));
      return { added, existing, rules };
    });
  }
  function removeWatchRules(supervisorSessionID, targetSessionIDs) {
    const sup = typeof supervisorSessionID === "string" ? supervisorSessionID.trim() : "";
    return enqueue(async () => {
      const removed = [];
      if (!sup)
        return removed;
      const next = new Map(watches);
      for (const target of normalizeTargetList(targetSessionIDs)) {
        const key = watchKey(sup, target);
        if (next.delete(key)) {
          removed.push({
            supervisor_session_id: sup,
            target_session_id: target
          });
        }
      }
      if (removed.length > 0) {
        await persist(watchStorageKey, next);
        watches = next;
      }
      return removed;
    });
  }
  return {
    load,
    isLoaded: () => loaded,
    getStateSnapshot,
    storageKeys: () => ({
      policies: policyStorageKey,
      watches: watchStorageKey
    }),
    getPolicy,
    listPolicies,
    setPolicy,
    deletePolicy,
    listWatches,
    listWatchesForSupervisor,
    listWatchesForTarget,
    getWatch,
    trackTargets,
    removeWatchRules
  };
}

// src/agent.js
import fs2 from "fs";
import os2 from "os";
import path4 from "path";

// src/tools.js
import path3 from "path";
var SUPERVISOR_TOOL_NAMES = [
  "supervisor_session_list",
  "supervisor_session_create",
  "supervisor_session_status",
  "supervisor_session_details",
  "supervisor_session_messages",
  "supervisor_session_ask",
  "supervisor_session_send",
  "supervisor_session_rename",
  "supervisor_session_interrupt",
  "supervisor_session_delete",
  "supervisor_subagent_set_model",
  "supervisor_capabilities_get",
  "supervisor_permission_reply",
  "supervisor_form_reply",
  "supervisor_automation_create",
  "supervisor_automation_list",
  "supervisor_automation_delete"
];
var ALLOWED_DELIVERY = ["queue", "steer"];
var SESSION_ASK_INSTRUCTION = "The user is asking a quick side question about the conversation so far. Answer directly and concisely in markdown from what you already know. Do not call any tools and do not take any actions. This reply is transient, will not be delivered to this session, and creates no history.";
var SESSION_ASK_DEFAULT_TIMEOUT_MS = 180000;
function normalizeInput(input) {
  return input && typeof input === "object" && !Array.isArray(input) ? input : {};
}
function requiredString(value, fieldName) {
  if (!isNonEmptyString(value)) {
    throw new Error(`\u7F3A\u5C11\u6216\u65E0\u6548\u7684 ${fieldName}\uFF08\u9700\u8981\u975E\u7A7A\u5B57\u7B26\u4E32\uFF09`);
  }
  return value.trim();
}
function optionalString(value, fieldName) {
  if (value === undefined || value === null)
    return null;
  if (typeof value !== "string") {
    throw new Error(`${fieldName} \u5FC5\u987B\u662F\u5B57\u7B26\u4E32`);
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}
function collectSessionIds(sessionId, sessionIds) {
  const out = [];
  const pushOne = (value) => {
    if (value === undefined || value === null)
      return;
    if (typeof value !== "string") {
      throw new Error("\u4F1A\u8BDD ID \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
    }
    const trimmed = value.trim();
    if (trimmed && !out.includes(trimmed))
      out.push(trimmed);
  };
  pushOne(sessionId);
  if (Array.isArray(sessionIds)) {
    for (const item of sessionIds)
      pushOne(item);
  } else if (sessionIds !== undefined && sessionIds !== null) {
    pushOne(sessionIds);
  }
  return out;
}
function assertSupervisor(context, toolName) {
  if (!context || context.agent !== "supervisor") {
    throw new Error(`[${toolName}] \u62D2\u7EDD\u6267\u884C\uFF1A\u4EC5 supervisor agent \u53EF\u8C03\u7528\uFF08\u5F53\u524D agent=${context?.agent ?? "unknown"}\uFF09`);
  }
}
function makeExecutor(ctx, toolName, handler) {
  return async (rawInput, context) => {
    try {
      assertSupervisor(context, toolName);
      const input = normalizeInput(rawInput);
      const content = await handler(input, context);
      return { content: typeof content === "string" ? content : String(content ?? "") };
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const message = reason.startsWith(`[${toolName}]`) ? reason : `[${toolName}] \u5931\u8D25\uFF1A${reason}`;
      logError(ctx, "\u5DE5\u5177\u6267\u884C\u5931\u8D25:", message, err instanceof Error ? err.stack : "");
      throw new Error(message);
    }
  };
}
function makeHandlers(ctx, { config, store, state, watch }) {
  async function lookupModelDisplayInfo(modelRef, directory) {
    const ref = normalizeModelRef(modelRef);
    if (!ref || !ctx.model || typeof ctx.model.list !== "function")
      return null;
    const attempts = [];
    if (directory)
      attempts.push({ location: { directory } });
    attempts.push(undefined);
    for (const input of attempts) {
      try {
        const res = input ? await ctx.model.list(input) : await ctx.model.list();
        const info = findModelInfo(res, ref);
        if (info)
          return info;
      } catch {}
    }
    return null;
  }
  async function fetchModelEntries(directory) {
    if (!ctx.model || typeof ctx.model.list !== "function") {
      return { available: false, entries: [], sawResponse: false, lastError: null };
    }
    const attempts = [];
    if (directory)
      attempts.push({ location: { directory } });
    attempts.push(undefined);
    let sawResponse = false;
    let lastError = null;
    let lastEntries = [];
    for (const arg of attempts) {
      try {
        const res = arg ? await ctx.model.list(arg) : await ctx.model.list();
        sawResponse = true;
        const entries = normalizeModelEntries(res);
        if (entries.length > 0)
          return { available: true, entries, sawResponse, lastError };
        lastEntries = entries;
      } catch (err) {
        lastError = err;
        logError(ctx, `\u8BFB\u53D6\u6A21\u578B\u5217\u8868\u5931\u8D25${arg ? `\uFF08${arg.location?.directory}\uFF09` : "\uFF08\u5168\u5C40\uFF09"}:`, err);
      }
    }
    return { available: true, entries: lastEntries, sawResponse, lastError };
  }
  function resolveSupervisorDirectory(context) {
    const fromCtx = typeof context?.directory === "string" && context.directory.trim() ? context.directory.trim() : null;
    if (fromCtx)
      return fromCtx;
    const fromPlugin = typeof ctx.location?.directory === "string" ? ctx.location.directory.trim() : "";
    return fromPlugin || null;
  }
  async function trackTargets(supervisorSessionID, targets) {
    if (!store || typeof store.trackTargets !== "function") {
      logError(ctx, "store.trackTargets \u4E0D\u53EF\u7528\uFF0C\u65E0\u6CD5\u6CE8\u518C\u540E\u53F0\u81EA\u52A8\u901A\u77E5");
      return { ok: false, error: "store.trackTargets \u4E0D\u53EF\u7528" };
    }
    try {
      await store.trackTargets(supervisorSessionID, targets);
      return { ok: true, error: null };
    } catch (err) {
      logError(ctx, "\u6CE8\u518C\u540E\u53F0\u81EA\u52A8\u901A\u77E5\u5931\u8D25:", err);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  function formatTrackResult(result) {
    if (!result || result.ok)
      return [];
    return [`\u540E\u53F0\u81EA\u52A8\u901A\u77E5\u6CE8\u518C\u5931\u8D25\uFF08\u4E0D\u5F71\u54CD\u64CD\u4F5C\uFF09\uFF1A${result.error}\u3002`];
  }
  async function resolveSubagentPolicyKey(subagentInput) {
    let agentList = null;
    try {
      agentList = await ctx.agent.list();
    } catch (err) {
      logError(ctx, "\u8BFB\u53D6 agent \u5217\u8868\u5931\u8D25\uFF08\u7B56\u7565\u952E\u56DE\u9000\u5230\u5C0F\u5199\u539F\u503C\uFF09:", err);
    }
    const resolved = resolveAgentKeyFromList(agentList, subagentInput);
    const canonicalKey = resolved.key || subagentInput.trim().toLowerCase();
    if (!canonicalKey)
      throw new Error("subagent \u4E0D\u80FD\u4E3A\u7A7A");
    return { canonicalKey, resolved, agentList };
  }
  function normalizeSubagentModels(input) {
    if (input === undefined || input === null)
      return null;
    if (typeof input !== "object" || Array.isArray(input)) {
      throw new Error("subagent_models \u5FC5\u987B\u662F\u5BF9\u8C61\uFF1A{ [agent]: provider/model[#variant] }");
    }
    const entries = [];
    for (const [rawAgent, rawModel] of Object.entries(input)) {
      const agentKey = typeof rawAgent === "string" ? rawAgent.trim() : "";
      if (!agentKey)
        throw new Error("subagent_models \u7684 key\uFF08agent\uFF09\u4E0D\u80FD\u4E3A\u7A7A");
      if (typeof rawModel !== "string" || !rawModel.trim()) {
        throw new Error(`subagent_models["${agentKey}"] \u5FC5\u987B\u662F\u975E\u7A7A\u6A21\u578B\u5B57\u7B26\u4E32\uFF08provider/model \u6216 provider/model#variant\uFF09`);
      }
      let ref;
      try {
        ref = parseModel(rawModel);
      } catch (err) {
        throw new Error(`subagent_models["${agentKey}"] \u6A21\u578B\u65E0\u6548\uFF1A${err instanceof Error ? err.message : String(err)}`);
      }
      entries.push({ agent: agentKey, model: ref });
    }
    return entries;
  }
  async function listSessions(input) {
    const directory = optionalString(input.directory, "directory");
    const project = optionalString(input.project, "project");
    const filter = optionalString(input.filter, "filter");
    const includeChildren = input.include_children === true;
    let limit = 20;
    if (input.limit !== undefined && input.limit !== null) {
      const n = Number(input.limit);
      if (!Number.isFinite(n))
        throw new Error("limit \u5FC5\u987B\u662F\u6570\u5B57");
      limit = Math.floor(n);
      if (limit < 1)
        limit = 1;
      if (limit > 100)
        limit = 100;
    }
    const query = { limit: 100, order: "desc" };
    if (!includeChildren)
      query.parentID = null;
    if (project)
      query.project = project;
    if (directory) {
      query.directory = directory;
    } else if (!project) {
      const currentDir = ctx.location?.directory;
      if (currentDir)
        query.directory = currentDir;
    }
    const raw = await ctx.session.list(query);
    let sessions = normalizeSessionList(raw);
    const { sessions: visibleSessions, ignoredCount } = filterOutSupervisorSessions(sessions);
    sessions = visibleSessions;
    if (!includeChildren)
      sessions = sessions.filter((s) => s && !s.parentID);
    for (const s of sessions)
      state.cacheSession(s);
    const describeProjectOf = (s) => {
      if (typeof state.describeProject === "function") {
        try {
          const p = state.describeProject(s);
          if (p && typeof p === "object")
            return p;
        } catch (err) {
          logError(ctx, `\u89E3\u6790\u4F1A\u8BDD\u9879\u76EE\u4FE1\u606F\u5931\u8D25 ${s?.id}:`, err);
        }
      }
      const workspace = s?.location?.directory ?? null;
      return {
        projectID: s?.projectID ?? s?.projectId ?? ctx.location?.project?.id ?? null,
        projectName: workspace ? path3.basename(workspace) : null,
        projectDirectory: workspace,
        workspace,
        subpath: s?.subpath ?? null,
        sessionPath: workspace ? `${workspace}${s?.subpath ? `/${String(s.subpath).replace(/^\/+/, "")}` : ""}` : null
      };
    };
    if (filter) {
      const f = filter.toLowerCase();
      sessions = sessions.filter((s) => {
        if (!s)
          return false;
        const p = describeProjectOf(s);
        const fields = [
          s.id,
          s.title,
          s.agent,
          s.location?.directory,
          s.projectID,
          p?.projectID,
          p?.projectName,
          p?.workspace,
          p?.sessionPath
        ];
        return fields.some((v) => typeof v === "string" && v.toLowerCase().includes(f));
      });
    }
    sessions = sessions.slice(0, limit);
    const defaultModelCache = new Map;
    const resolveModelOf = async (s) => {
      const explicit = normalizeModelRef(s?.model);
      if (explicit)
        return { model: explicit, source: "session" };
      const dir = s?.location?.directory ?? ctx.location?.directory ?? null;
      const agent = s?.agent ?? "";
      const key = `${agent}|${dir ?? ""}`;
      if (!defaultModelCache.has(key)) {
        let resolved = null;
        if (typeof state.resolveDefaultModelForAgent === "function") {
          try {
            const r = await state.resolveDefaultModelForAgent(agent, dir);
            resolved = r && typeof r === "object" && r.model !== undefined ? r : { model: r, source: null };
          } catch (err) {
            logError(ctx, `\u89E3\u6790\u9ED8\u8BA4\u6A21\u578B\u5931\u8D25\uFF08agent=${agent}\uFF09:`, err);
          }
        }
        defaultModelCache.set(key, resolved || { model: null, source: null });
      }
      const cached = defaultModelCache.get(key);
      const model = normalizeModelRef(cached?.model);
      return { model, source: cached?.source || (model ? "agent_default" : null) };
    };
    const modelOf = async (s) => resolveModelOf(s);
    const modelMap = new Map;
    for (const s of sessions)
      modelMap.set(s, await modelOf(s));
    return formatSessionList({
      sessions,
      stateOf: (s) => state.deriveState(s.id, s),
      projectOf: describeProjectOf,
      modelOf: (s) => modelMap.get(s) || null,
      directory: query.directory,
      project,
      filter,
      includeChildren,
      ignoredSupervisorCount: ignoredCount
    });
  }
  async function getSessionStatus(input) {
    const ids = collectSessionIds(input.session_id, input.session_ids);
    if (ids.length === 0)
      throw new Error("\u9700\u8981\u63D0\u4F9B session_id \u6216 session_ids\uFF08\u81F3\u5C11\u4E00\u4E2A\uFF09");
    const includeDescendants = input.include_descendants === true;
    const includeOutput = input.include_output !== false;
    const blocks = [];
    const errors = [];
    let anyRunning = false;
    for (const id of ids) {
      try {
        const details = await state.getStatusDetails(id, { includeDescendants, includeOutput });
        if (details.state === "running")
          anyRunning = true;
        blocks.push(formatStatusDetails(details, { includeDescendants }));
      } catch (err) {
        logError(ctx, `\u8BFB\u53D6\u4F1A\u8BDD\u72B6\u6001\u5931\u8D25 ${id}:`, err);
        errors.push(`- ${id}: \u65E0\u6CD5\u8BFB\u53D6 - ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (blocks.length === 0 && errors.length > 0) {
      throw new Error(errors.join(`
`));
    }
    const parts = blocks;
    if (errors.length > 0)
      parts.push(`\u4EE5\u4E0B\u4F1A\u8BDD\u8BFB\u53D6\u5931\u8D25\uFF1A
${errors.join(`
`)}`);
    if (anyRunning) {
      parts.push("\u5982\u4ECD\u9700\u7B49\u5F85\u7ED3\u679C\uFF1A\u901A\u8FC7 supervisor_session_send / supervisor_session_create \u6D3E\u53D1\u7684\u76EE\u6807\u4F1A\u81EA\u52A8\u7EB3\u5165\u540E\u53F0\u901A\u77E5\uFF08settled/failed/interrupted/permission-waiting/form-waiting\uFF09\uFF0C\u53EF\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\uFF1B\u6536\u5230\u901A\u77E5\u5148\u6838\u5B9E\u518D\u6C47\u62A5\uFF1B\u4E0D\u5FC5\u53CD\u590D\u67E5\u8BE2\u3002");
    }
    return parts.join(`

`);
  }
  async function getSessionDetails(input) {
    const id = requiredString(input.session_id, "session_id");
    const details = await state.getSessionDetails(id);
    return formatSessionDetails(details);
  }
  async function readMessages(input) {
    const id = requiredString(input.session_id, "session_id");
    const includeTitle = await state.getSessionInfo(id, { refresh: true }).catch(() => null);
    const title = includeTitle?.title || "(\u672A\u77E5\u6807\u9898)";
    let raw;
    try {
      raw = await ctx.session.context({ sessionID: id });
    } catch (err) {
      throw new Error(`\u8BFB\u53D6\u4F1A\u8BDD ${id} \u7684\u6D88\u606F\u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
    const messages = normalizeMessages(raw);
    if (input.last_assistant_only === true) {
      const text = findLastAssistantText(messages);
      const errorReason = findLatestAssistantError(messages);
      if (!text) {
        if (errorReason) {
          return `\u4F1A\u8BDD ${title} (${id}) \u6700\u540E assistant \u5931\u8D25\uFF08\u65E0\u6587\u672C\u8F93\u51FA\uFF09\uFF1A${errorReason}`;
        }
        return `\u4F1A\u8BDD ${title} (${id}) \u6682\u65E0 assistant \u6587\u672C\u8F93\u51FA\u3002`;
      }
      const errorNote = errorReason ? `\uFF1B\u6700\u8FD1 assistant \u8BB0\u5F55\u6709\u9519\u8BEF\uFF1A${errorReason}` : "";
      return `\u4F1A\u8BDD ${title} (${id}) \u6700\u540E assistant \u8F93\u51FA\uFF08\u5171 ${text.length} \u5B57\u7B26${errorNote}\uFF09\uFF1A
${shorten(text, 12000)}`;
    }
    let limit = 10;
    if (input.limit !== undefined && input.limit !== null) {
      const n = Number(input.limit);
      if (!Number.isFinite(n))
        throw new Error("limit \u5FC5\u987B\u662F\u6570\u5B57");
      limit = Math.floor(n);
      if (limit < 1)
        limit = 1;
      if (limit > 50)
        limit = 50;
    }
    return formatRecentMessages({ sessionID: id, title, messages, limit });
  }
  async function sessionAsk(input, context) {
    const sessionId = requiredString(input.session_id, "session_id");
    const question = requiredString(input.question, "question");
    if (sessionId === context.sessionID) {
      throw new Error("\u4E0D\u80FD\u5BF9 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u53D1\u8D77\u65C1\u95EE");
    }
    let targetInfo = null;
    try {
      const res = await ctx.session.get({ sessionID: sessionId });
      targetInfo = res?.data ?? res;
    } catch (err) {
      const reason = formatErrorReason(err) || (err instanceof Error ? err.message : "\u672A\u77E5\u9519\u8BEF");
      throw new Error(`\u65E0\u6CD5\u8BFB\u53D6\u76EE\u6807\u4F1A\u8BDD ${sessionId}\uFF1A${reason}`);
    }
    if (!targetInfo || typeof targetInfo !== "object" || Object.keys(targetInfo).length === 0 || (targetInfo.id || targetInfo.sessionID) && (targetInfo.id || targetInfo.sessionID) !== sessionId) {
      throw new Error(`\u76EE\u6807\u4F1A\u8BDD\u4E0D\u5B58\u5728\uFF1A${sessionId}`);
    }
    if (targetInfo.agent === "supervisor" || typeof state.isSupervisorSession === "function" && state.isSupervisorSession(sessionId)) {
      throw new Error(`\u4E0D\u80FD\u5411 supervisor \u4F1A\u8BDD ${sessionId} \u53D1\u8D77\u65C1\u95EE\uFF08\u4EC5\u652F\u6301\u6258\u7BA1\u4F1A\u8BDD\uFF09`);
    }
    if (!ctx.session || typeof ctx.session.generate !== "function") {
      throw new Error("\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.session.generate\uFF0C\u65E0\u6CD5\u53D1\u8D77\u65C1\u95EE\uFF08\u9700\u8981\u652F\u6301 session.generate \u7684 OpenCode\uFF09");
    }
    const configuredTimeout = Number(config?.session_ask_timeout_ms);
    const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? Math.floor(configuredTimeout) : SESSION_ASK_DEFAULT_TIMEOUT_MS;
    const prompt = `${SESSION_ASK_INSTRUCTION}

${question}`;
    const generatePromise = Promise.resolve().then(() => ctx.session.generate({ sessionID: sessionId, prompt }));
    generatePromise.catch(() => {});
    let timer = null;
    let rawResult;
    try {
      rawResult = await Promise.race([
        generatePromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`\u65C1\u95EE\u8D85\u65F6\uFF08${timeoutMs}ms\uFF09\uFF1A\u76EE\u6807\u4F1A\u8BDD ${sessionId} \u7684\u751F\u6210\u8BF7\u6C42\u672A\u5728\u65F6\u9650\u5185\u5B8C\u6210\uFF1B\u5BBF\u4E3B\u8BF7\u6C42\u53EF\u80FD\u4ECD\u5728\u6267\u884C\u5E76\u8BA1\u5165\u76EE\u6807\u4F1A\u8BDD\u7528\u91CF\uFF1B\u53EF\u901A\u8FC7\u914D\u7F6E session_ask_timeout_ms \u8C03\u6574\u8D85\u65F6`));
          }, timeoutMs);
        })
      ]);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("\u65C1\u95EE\u8D85\u65F6"))
        throw err;
      const reason = formatErrorReason(err) || (err instanceof Error ? err.message : "\u672A\u77E5\u9519\u8BEF");
      throw new Error(`\u65C1\u95EE\u5931\u8D25\uFF08\u4F1A\u8BDD ${sessionId}\uFF09\uFF1A${reason}`);
    } finally {
      if (timer)
        clearTimeout(timer);
    }
    const data = rawResult && typeof rawResult === "object" && rawResult.data && typeof rawResult.data === "object" ? rawResult.data : rawResult;
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    const title = targetInfo.title || "(\u65E0\u6807\u9898)";
    const rawTokens = data?.tokens && typeof data.tokens === "object" ? data.tokens : null;
    const rawCache = rawTokens?.cache && typeof rawTokens.cache === "object" ? rawTokens.cache : {};
    const fmtToken = (...values) => {
      for (const value of values) {
        if (typeof value === "number" && Number.isFinite(value))
          return String(value);
      }
      return "-";
    };
    const tokensLine = rawTokens ? `- tokens: input=${fmtToken(rawTokens.input)} output=${fmtToken(rawTokens.output)} reasoning=${fmtToken(rawTokens.reasoning)} cache_read=${fmtToken(rawCache.read, rawTokens.cacheRead)} cache_write=${fmtToken(rawCache.write, rawTokens.cacheWrite)}` : "- tokens: -";
    const costLine = typeof data?.cost === "number" && Number.isFinite(data.cost) ? `- cost: $${data.cost}` : "- cost: -";
    return [
      `\u53EA\u8BFB\u65C1\u95EE\u56DE\u7B54\uFF08\u4EC5 supervisor \u53EF\u89C1\uFF1B\u76EE\u6807\u672A\u6536\u5230/\u4E0D\u77E5\u60C5\uFF1B\u4F1A\u8BDD ${title} (${sessionId})\uFF09\uFF1A`,
      text || "\uFF08\u65E0\u6587\u672C\u8F93\u51FA\uFF09",
      tokensLine,
      costLine
    ].join(`
`);
  }
  async function sendMessage(input, context) {
    const targets = collectSessionIds(input.session_id, input.session_ids);
    if (targets.length === 0)
      throw new Error("\u9700\u8981\u63D0\u4F9B session_id \u6216 session_ids\uFF08\u81F3\u5C11\u4E00\u4E2A\u76EE\u6807\uFF09");
    if (!isNonEmptyString(input.message))
      throw new Error("message \u4E0D\u80FD\u4E3A\u7A7A");
    const message = input.message;
    if (targets.includes(context.sessionID)) {
      throw new Error(`\u4E0D\u80FD\u5411 supervisor \u81EA\u8EAB\u4F1A\u8BDD ${context.sessionID} \u53D1\u9001\u6D88\u606F`);
    }
    let delivery = "queue";
    if (input.delivery !== undefined && input.delivery !== null) {
      if (typeof input.delivery !== "string") {
        throw new Error(`delivery \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\uFF0C\u4EC5\u5141\u8BB8\uFF1A${ALLOWED_DELIVERY.join(", ")}`);
      }
      const trimmed = input.delivery.trim();
      if (!ALLOWED_DELIVERY.includes(trimmed)) {
        throw new Error(`\u4E0D\u652F\u6301\u7684 delivery "${input.delivery}"\uFF1B\u4EC5\u5141\u8BB8\uFF1A${ALLOWED_DELIVERY.join(", ")}`);
      }
      delivery = trimmed;
    }
    const envelope = buildSupervisorEnvelope(message);
    const results = [];
    let successCount = 0;
    const successTargets = [];
    for (const target of targets) {
      let targetInfo = null;
      try {
        const res = await ctx.session.get({ sessionID: target });
        targetInfo = res?.data ?? res;
        if (!targetInfo || typeof targetInfo !== "object")
          targetInfo = null;
      } catch (err) {
        results.push({
          target,
          ok: false,
          text: `- ${target}: \u672A\u53D1\u9001 - \u65E0\u6CD5\u8BFB\u53D6\u76EE\u6807\u4F1A\u8BDD\uFF08${err instanceof Error ? err.message : String(err)}\uFF09`
        });
        continue;
      }
      if (!targetInfo) {
        results.push({ target, ok: false, text: `- ${target}: \u672A\u53D1\u9001 - \u76EE\u6807\u4F1A\u8BDD\u4E0D\u5B58\u5728` });
        continue;
      }
      let interrupted = null;
      if (input.interrupt === true) {
        try {
          const res = await ctx.session.interrupt({ sessionID: target });
          interrupted = res?.interrupted !== false;
        } catch (err) {
          results.push({
            target,
            ok: false,
            text: `- ${target}: \u672A\u53D1\u9001 - \u4E2D\u65AD\u5931\u8D25\uFF08${err instanceof Error ? err.message : String(err)}\uFF09`
          });
          continue;
        }
      }
      try {
        await ctx.session.prompt({
          sessionID: target,
          text: envelope,
          delivery,
          metadata: {
            source: "opencode-simple-supervisor",
            supervisorSessionID: context.sessionID,
            kind: "dispatch"
          }
        });
        successCount += 1;
        successTargets.push(target);
        const title = targetInfo?.title || "(\u65E0\u6807\u9898)";
        let suffix = `\uFF08delivery=${delivery}\uFF09`;
        if (input.interrupt === true) {
          suffix += interrupted ? "\uFF08\u5DF2\u5148\u8BF7\u6C42\u4E2D\u65AD\uFF09" : "\uFF08\u76EE\u6807\u5F53\u524D\u672A\u8FD0\u884C\uFF0C\u65E0\u9700\u4E2D\u65AD\uFF09";
        }
        results.push({ target, ok: true, text: `- ${title} (${target}): \u5DF2\u53D1\u9001${suffix}` });
      } catch (err) {
        results.push({
          target,
          ok: false,
          text: `- ${target}: \u53D1\u9001\u5931\u8D25\uFF08${err instanceof Error ? err.message : String(err)}\uFF09`
        });
      }
    }
    const lines = results.map((r) => r.text);
    if (successCount === 0) {
      throw new Error(`\u6240\u6709\u76EE\u6807\u5747\u53D1\u9001\u5931\u8D25\uFF08\u4E0D\u7B49\u5F85\u76EE\u6807\u6267\u884C\uFF09\uFF1A
${lines.join(`
`)}`);
    }
    const trackResult = await trackTargets(context.sessionID, successTargets);
    return [
      `\u5DF2\u5411 ${successCount}/${targets.length} \u4E2A\u4F1A\u8BDD\u53D1\u9001\u6D88\u606F\uFF08\u4E0D\u7B49\u5F85\u6267\u884C\u5B8C\u6210\uFF0Cdelivery=${delivery}\uFF09\uFF1A`,
      lines.join(`
`),
      ...formatTrackResult(trackResult)
    ].join(`
`);
  }
  async function createSession(input, context) {
    const title = optionalString(input.title, "title");
    if (title && title.length > 200) {
      throw new Error(`title \u8FC7\u957F\uFF08${title.length} \u5B57\u7B26\uFF09\uFF0C\u6700\u5927 200 \u5B57\u7B26`);
    }
    const directory = optionalString(input.directory, "directory");
    if (input.prompt !== undefined && input.prompt !== null && typeof input.prompt !== "string") {
      throw new Error("prompt \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
    }
    const prompt = typeof input.prompt === "string" && input.prompt.trim() !== "" ? input.prompt : null;
    const subagentModels = normalizeSubagentModels(input.subagent_models);
    let agentName = config.default_agent;
    if (input.agent !== undefined && input.agent !== null && input.agent !== "") {
      if (typeof input.agent !== "string")
        throw new Error("agent \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
      const trimmedAgent = input.agent.trim();
      if (trimmedAgent)
        agentName = trimmedAgent;
    }
    if (String(agentName).trim().toLowerCase() === "supervisor") {
      throw new Error("\u4E0D\u80FD\u901A\u8FC7 supervisor_session_create \u521B\u5EFA agent=supervisor \u7684\u4F1A\u8BDD\uFF1Bsupervisor \u81EA\u8EAB\u4F1A\u8BDD\u7531\u63D2\u4EF6\u81EA\u52A8\u521B\u5EFA/\u7BA1\u7406\uFF0C\u8BF7\u4F7F\u7528\u5176\u4ED6 agent");
    }
    let modelRef = null;
    if (input.model !== undefined && input.model !== null && input.model !== "") {
      modelRef = parseModel(input.model);
    }
    const targetDirectory = directory || ctx.location?.directory;
    if (!isNonEmptyString(targetDirectory)) {
      throw new Error("\u65E0\u6CD5\u786E\u5B9A\u76EE\u6807\u76EE\u5F55\uFF1A\u672A\u63D0\u4F9B directory \u4E14 ctx.location.directory \u4E0D\u53EF\u7528");
    }
    const payload = { agent: agentName, location: { directory: targetDirectory } };
    if (title)
      payload.title = title;
    if (modelRef)
      payload.model = modelRef;
    let created;
    try {
      const res = await ctx.session.create(payload);
      created = res?.data ?? res;
    } catch (err) {
      throw new Error(`\u521B\u5EFA\u4F1A\u8BDD\u5931\u8D25\uFF08agent=${agentName}\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}\u3002` + `\u8BF7\u786E\u8BA4 agent \u5B58\u5728\uFF08\u9ED8\u8BA4 agent \u6765\u81EA\u914D\u7F6E default_agent\uFF0C\u5F53\u524D\u4E3A "${config.default_agent}"\uFF09\u4E14\u76EE\u5F55\u53EF\u8BBF\u95EE\uFF1A${targetDirectory}`);
    }
    if (!created || typeof created !== "object" || !created.id) {
      throw new Error("\u521B\u5EFA\u4F1A\u8BDD\u5931\u8D25\uFF1Asession.create \u672A\u8FD4\u56DE\u6709\u6548\u7684\u4F1A\u8BDD ID");
    }
    created = { ...created, id: created.id };
    let confirmedTitle = null;
    if (title) {
      try {
        const readRes = await ctx.session.get({ sessionID: created.id });
        const refreshed = readRes?.data ?? readRes;
        if (refreshed && typeof refreshed === "object") {
          created = { ...created, ...refreshed, id: created.id };
        }
      } catch (err) {
        logError(ctx, `\u521B\u5EFA\u4F1A\u8BDD\u540E\u56DE\u8BFB\u4F1A\u8BDD\u4FE1\u606F\u5931\u8D25 ${created.id}:`, err);
      }
      let actualTitle = typeof created.title === "string" ? created.title.trim() : "";
      if (actualTitle !== title) {
        if (typeof ctx.session.update !== "function") {
          throw new Error(`\u521B\u5EFA\u4F1A\u8BDD\u5DF2\u521B\u5EFA\uFF08id=${created.id}\uFF09\u4F46\u65E0\u6CD5\u8BBE\u7F6E\u6807\u9898\uFF08ctx.session.update \u4E0D\u53EF\u7528\uFF09\uFF1A\u671F\u671B\u6807\u9898 "${title}"\uFF0C\u5B9E\u9645\u6807\u9898 "${actualTitle || "(\u7A7A)"}"\u3002\u672A\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF1B\u53EF\u91CD\u8BD5\u6216\u6E05\u7406\u8BE5\u4F1A\u8BDD\u3002`);
        }
        try {
          await ctx.session.update({ sessionID: created.id, title });
        } catch (err) {
          throw new Error(`\u521B\u5EFA\u4F1A\u8BDD\u5DF2\u521B\u5EFA\uFF08id=${created.id}\uFF09\u4F46\u8BBE\u7F6E\u6807\u9898\u5931\u8D25\uFF1A\u671F\u671B\u6807\u9898 "${title}"\uFF0C\u5B9E\u9645\u6807\u9898 "${actualTitle || "(\u7A7A)"}"\uFF1Bupdate \u9519\u8BEF\uFF1A${err instanceof Error ? err.message : String(err)}\u3002\u672A\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF1B\u53EF\u91CD\u8BD5\u6216\u6E05\u7406\u8BE5\u4F1A\u8BDD\u3002`);
        }
        try {
          const readRes = await ctx.session.get({ sessionID: created.id });
          const refreshed = readRes?.data ?? readRes;
          if (refreshed && typeof refreshed === "object") {
            created = { ...created, ...refreshed, id: created.id };
          }
        } catch (err) {
          logError(ctx, `\u8BBE\u7F6E\u6807\u9898\u540E\u56DE\u8BFB\u4F1A\u8BDD\u5931\u8D25 ${created.id}:`, err);
        }
        actualTitle = typeof created.title === "string" ? created.title.trim() : "";
        if (actualTitle !== title) {
          throw new Error(`\u521B\u5EFA\u4F1A\u8BDD\u5DF2\u521B\u5EFA\uFF08id=${created.id}\uFF09\u4F46\u6807\u9898\u786E\u8BA4\u5931\u8D25\uFF1A\u671F\u671B\u6807\u9898 "${title}"\uFF0C\u56DE\u8BFB\u6807\u9898 "${actualTitle || "(\u7A7A)"}"\uFF08update \u540E\u4ECD\u4E0D\u4E00\u81F4\uFF09\u3002\u672A\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF1B\u53EF\u91CD\u8BD5\u6216\u6E05\u7406\u8BE5\u4F1A\u8BDD\u3002`);
        }
      }
      confirmedTitle = title;
      created = { ...created, title: confirmedTitle };
      if (typeof state.registerFixedTitle === "function") {
        try {
          state.registerFixedTitle(created.id, confirmedTitle);
        } catch (err) {
          logError(ctx, `\u6CE8\u518C\u56FA\u5B9A\u6807\u9898\u5931\u8D25 ${created.id}:`, err);
        }
      }
    }
    if (!normalizeModelRef(created.model)) {
      try {
        const readRes = await ctx.session.get({ sessionID: created.id });
        const refreshed = readRes?.data ?? readRes;
        if (refreshed && typeof refreshed === "object") {
          created = { ...created, ...refreshed, id: created.id };
        }
      } catch (err) {
        logError(ctx, `\u521B\u5EFA\u4F1A\u8BDD\u540E\u56DE\u8BFB\u4F1A\u8BDD\u4FE1\u606F\u5931\u8D25 ${created.id}:`, err);
      }
    }
    let resolvedModel = normalizeModelRef(created.model);
    let modelSource = resolvedModel ? "session" : null;
    if (!resolvedModel) {
      if (modelRef) {
        resolvedModel = modelRef;
        modelSource = "requested";
      } else if (typeof state.resolveDefaultModelForAgent === "function") {
        try {
          const fallback = await state.resolveDefaultModelForAgent(agentName, targetDirectory);
          const fbModel = normalizeModelRef(fallback?.model ?? fallback);
          if (fbModel) {
            resolvedModel = fbModel;
            modelSource = fallback && typeof fallback === "object" && fallback.source ? fallback.source : "agent_default";
          }
        } catch (err) {
          logError(ctx, `\u89E3\u6790\u9ED8\u8BA4\u6A21\u578B\u5931\u8D25\uFF08agent=${agentName}\uFF09:`, err);
        }
      }
    }
    const resolvedModelInfo = resolvedModel ? await lookupModelDisplayInfo(resolvedModel, targetDirectory) : null;
    state.cacheSession({
      ...created,
      id: created.id,
      title: confirmedTitle ?? created.title ?? undefined,
      agent: created.agent ?? agentName,
      model: resolvedModel ?? created.model ?? modelRef ?? undefined,
      location: created.location ?? { directory: targetDirectory }
    });
    const appliedSubagentModels = [];
    if (subagentModels && subagentModels.length > 0) {
      let agentList = null;
      try {
        agentList = await ctx.agent.list();
      } catch (err) {
        logError(ctx, "\u8BFB\u53D6 agent \u5217\u8868\u5931\u8D25\uFF08\u7B56\u7565\u952E\u56DE\u9000\u5230\u5C0F\u5199\u539F\u503C\uFF09:", err);
      }
      for (const entry of subagentModels) {
        const resolved = resolveAgentKeyFromList(agentList, entry.agent);
        const canonicalKey = resolved.key || entry.agent.trim().toLowerCase();
        if (!canonicalKey) {
          throw new Error(`\u521B\u5EFA\u4F1A\u8BDD\u5DF2\u521B\u5EFA\uFF08id=${created.id}\uFF09\u4F46\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u5199\u5165\u5931\u8D25\uFF1Asubagent "${entry.agent}" \u65E0\u6548\u3002\u672A\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF1B\u53EF\u91CD\u8BD5\u6216\u6E05\u7406\u8BE5\u4F1A\u8BDD\u3002`);
        }
        try {
          await store.setPolicy(created.id, canonicalKey, entry.model, context.sessionID);
        } catch (err) {
          throw new Error(`\u521B\u5EFA\u4F1A\u8BDD\u5DF2\u521B\u5EFA\uFF08id=${created.id}\uFF09\u4F46\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u5199\u5165\u5931\u8D25\uFF08${entry.agent}: ${formatModel(entry.model)}\uFF09\uFF1A${err instanceof Error ? err.message : String(err)}\u3002\u672A\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF1B\u53EF\u91CD\u8BD5\u6216\u6E05\u7406\u8BE5\u4F1A\u8BDD\u3002`);
        }
        appliedSubagentModels.push({ agent: entry.agent, key: canonicalKey, model: entry.model });
      }
    }
    let promptStatus = "\u672A\u63D0\u4F9B\u521D\u59CB\u6D88\u606F";
    if (prompt) {
      const envelope = buildSupervisorEnvelope(prompt);
      try {
        await ctx.session.prompt({
          sessionID: created.id,
          text: envelope,
          delivery: "queue",
          metadata: {
            source: "opencode-simple-supervisor",
            supervisorSessionID: context.sessionID,
            kind: "dispatch"
          }
        });
        promptStatus = "\u5DF2\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF08\u4E0D\u7B49\u5F85\u6267\u884C\uFF09";
      } catch (err) {
        promptStatus = `\u521D\u59CB\u6D88\u606F\u53D1\u9001\u5931\u8D25\uFF08${err instanceof Error ? err.message : String(err)}\uFF09`;
      }
    }
    let modelLine;
    if (resolvedModel) {
      const meta = [];
      if (modelSource)
        meta.push(`\u6765\u6E90: ${modelSource}`);
      if (resolvedModelInfo?.name)
        meta.push(`\u6A21\u578B\u540D: ${resolvedModelInfo.name}`);
      modelLine = `- \u6A21\u578B ID: ${formatModel(resolvedModel)}${meta.length > 0 ? `\uFF08${meta.join("\uFF0C")}\uFF09` : ""}`;
    } else {
      modelLine = "- \u6A21\u578B ID: \u672A\u77E5\uFF08\u65E0\u6CD5\u89E3\u6790\u9ED8\u8BA4\u6A21\u578B\uFF1B\u53EF\u7528 supervisor_capabilities_get \u67E5\u8BE2\u53EF\u7528\u6A21\u578B ID \u540E\u6307\u5B9A model\uFF09";
    }
    const trackResult = await trackTargets(context.sessionID, [created.id]);
    const resultLines = [
      "\u5DF2\u521B\u5EFA\u4F1A\u8BDD\uFF1A",
      `- id: ${created.id}`,
      `- title: ${confirmedTitle ?? created.title ?? "(\u5C06\u7531\u5BBF\u4E3B\u81EA\u52A8\u547D\u540D)"}`,
      `- agent: ${created.agent ?? agentName}`,
      modelLine,
      `- directory: ${created.location?.directory ?? targetDirectory}`,
      `- \u521D\u59CB\u6D88\u606F: ${promptStatus}`
    ];
    if (appliedSubagentModels.length > 0) {
      resultLines.push("- \u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565:");
      for (const applied of appliedSubagentModels) {
        resultLines.push(`  - ${applied.agent}: ${formatModel(applied.model)}`);
      }
    }
    resultLines.push(...formatTrackResult(trackResult));
    return resultLines.join(`
`);
  }
  async function interruptSession(input, context) {
    const id = requiredString(input.session_id, "session_id");
    if (id === context.sessionID) {
      throw new Error("\u4E0D\u80FD\u4E2D\u65AD supervisor \u81EA\u8EAB\u4F1A\u8BDD");
    }
    let res;
    try {
      res = await ctx.session.interrupt({ sessionID: id });
    } catch (err) {
      throw new Error(`\u4E2D\u65AD\u4F1A\u8BDD ${id} \u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
    const interrupted = res?.interrupted;
    const info = await state.refreshSession(id);
    const derived = state.deriveState(id, info);
    const title = info?.title || "(\u65E0\u6807\u9898)";
    const interruptedText = interrupted === false ? "\u672A\u53D1\u751F\u4E2D\u65AD\uFF08\u4F1A\u8BDD\u5F53\u524D\u53EF\u80FD\u672A\u5728\u8FD0\u884C\uFF09" : interrupted === true ? "\u5DF2\u8BF7\u6C42\u4E2D\u65AD" : "\u5DF2\u53D1\u9001\u4E2D\u65AD\u8BF7\u6C42";
    return [
      `\u4F1A\u8BDD ${title} (${id})\uFF1A${interruptedText}`,
      `\u5F53\u524D\u72B6\u6001: ${derived.state}\uFF08outcome: ${derived.outcome ?? "-"}\uFF09`
    ].join(`
`);
  }
  async function deleteSession(input, context) {
    const id = requiredString(input.session_id, "session_id");
    if (id === context.sessionID) {
      throw new Error("\u4E0D\u80FD\u5220\u9664 supervisor \u81EA\u8EAB\u4F1A\u8BDD");
    }
    const dryRun = input.dry_run === true;
    let info;
    try {
      const res = await ctx.session.get({ sessionID: id });
      info = res?.data ?? res;
    } catch (err) {
      throw new Error(`\u76EE\u6807\u4F1A\u8BDD\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u8BFB\u53D6\uFF1A${id}\uFF08${err instanceof Error ? err.message : String(err)}\uFF09`);
    }
    if (!info || typeof info !== "object" || Object.keys(info).length === 0 || (info.id || info.sessionID) && (info.id || info.sessionID) !== id) {
      throw new Error(`\u76EE\u6807\u4F1A\u8BDD\u4E0D\u5B58\u5728\uFF1A${id}`);
    }
    let descendants = [];
    if (typeof state.getDescendants === "function") {
      try {
        descendants = await state.getDescendants(id, { rootInfo: info });
      } catch (err) {
        logError(ctx, `\u8BFB\u53D6\u5F85\u5220\u9664\u4F1A\u8BDD\u7684\u5B50\u4F1A\u8BDD\u5931\u8D25 ${id}:`, err);
        descendants = [];
      }
    } else if (typeof ctx.session.list === "function") {
      try {
        const raw = await ctx.session.list({ parentID: id, limit: 100 });
        descendants = normalizeSessionList(raw).filter((s) => s && (s.id || s.sessionID)).map((s) => ({
          id: s.id || s.sessionID,
          title: s.title || "",
          agent: s.agent ?? null,
          state: state.deriveState?.(s.id || s.sessionID, s)?.state || "unknown",
          depth: 1
        }));
      } catch (err) {
        logError(ctx, `\u5217\u51FA\u5F85\u5220\u9664\u4F1A\u8BDD\u7684\u5B50\u4F1A\u8BDD\u5931\u8D25 ${id}:`, err);
        descendants = [];
      }
    }
    descendants = (Array.isArray(descendants) ? descendants : []).filter((d) => d && d.id);
    const descendantIds = descendants.map((d) => d.id);
    const allIds = [id, ...descendantIds];
    const targetModel = normalizeModelRef(info.model);
    const lines = [
      "\u76EE\u6807\u4F1A\u8BDD\uFF1A",
      `- \u6807\u9898: ${info.title || "(\u65E0\u6807\u9898)"}`,
      `- ID: ${id}`,
      `- agent: ${info.agent ?? "\u672A\u77E5"}`,
      `- \u6A21\u578B ID: ${targetModel ? formatModel(targetModel) : "\u672A\u77E5"}`,
      `- \u76EE\u5F55: ${info.location?.directory ?? "\u672A\u77E5"}`
    ];
    if (info.agent === "supervisor" || state.isSupervisorSession?.(id)) {
      lines.push("- \u8B66\u544A\uFF1A\u76EE\u6807\u662F supervisor \u4F1A\u8BDD\uFF1B\u53EA\u6709\u7528\u6237\u660E\u786E\u8981\u6C42\u65F6\u624D\u5E94\u5220\u9664");
    }
    lines.push(`\u7EA7\u8054\u5220\u9664\u7684\u5B50\u4F1A\u8BDD\uFF08\u5171 ${descendants.length} \u4E2A\uFF09\uFF1A`);
    if (descendants.length === 0) {
      lines.push("\uFF08\u65E0\u5B50\u4F1A\u8BDD\uFF09");
    } else {
      for (const d of descendants) {
        lines.push(`- [${d.state || "unknown"}] ${d.title || "(\u65E0\u6807\u9898)"} (${d.id}) agent=${d.agent ?? "-"}`);
      }
    }
    lines.push("\u6CE8\u610F\uFF1A\u5220\u9664\u4F1A\u8BDD\u4F1A\u7EA7\u8054\u5220\u9664\u6240\u6709\u5B50\u4F1A\u8BDD\u4E14\u4E0D\u53EF\u6062\u590D\u3002");
    if (dryRun) {
      return [`\u3010dry_run \u9884\u89C8\u3011\u672A\u6267\u884C\u5220\u9664\u3002`, ...lines, "\u5982\u9700\u6267\u884C\u5220\u9664\uFF0C\u8BF7\u8BBE\u7F6E dry_run=false \u91CD\u65B0\u8C03\u7528\u3002"].join(`
`);
    }
    if (typeof ctx.session.remove !== "function") {
      throw new Error("\u5BBF\u4E3B\u4E0D\u652F\u6301 ctx.session.remove\uFF0C\u65E0\u6CD5\u5220\u9664\u4F1A\u8BDD");
    }
    try {
      await ctx.session.remove({ sessionID: id });
    } catch (err) {
      throw new Error(`\u5220\u9664\u4F1A\u8BDD\u5931\u8D25 ${id}\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
    try {
      if (typeof state.forgetSessions === "function") {
        state.forgetSessions(allIds);
      } else if (typeof state.forgetSession === "function") {
        for (const x of allIds)
          state.forgetSession(x);
      }
    } catch (err) {
      logError(ctx, "\u6E05\u7406\u672C\u5730\u4F1A\u8BDD\u7F13\u5B58\u5931\u8D25:", err);
    }
    try {
      if (store && typeof store.removeWatchRules === "function") {
        await store.removeWatchRules(context.sessionID, allIds);
      }
    } catch (err) {
      logError(ctx, "\u6E05\u7406\u81EA\u52A8\u901A\u77E5\u5F52\u5C5E\u5931\u8D25\uFF08\u4E0D\u5F71\u54CD\u5220\u9664\u7ED3\u679C\uFF09:", err);
    }
    try {
      if (watch && typeof watch.clearFlagsForSupervisor === "function") {
        watch.clearFlagsForSupervisor(context.sessionID, allIds);
      }
    } catch (err) {
      logError(ctx, "\u6E05\u7406 watch \u6807\u8BB0\u5931\u8D25\uFF08\u4E0D\u5F71\u54CD\u5220\u9664\u7ED3\u679C\uFF09:", err);
    }
    async function isGone(sessionID) {
      try {
        const res = await ctx.session.get({ sessionID });
        const got = res?.data ?? res;
        if (!got)
          return true;
        if (typeof got === "object" && Object.keys(got).length === 0)
          return true;
        return false;
      } catch {
        return true;
      }
    }
    const targetGone = await isGone(id);
    const stillReadableChildren = [];
    for (const child of descendants) {
      if (!await isGone(child.id))
        stillReadableChildren.push(child.id);
    }
    const goneChildren = descendants.length - stillReadableChildren.length;
    const resultLines = [
      ...lines,
      "\u5220\u9664\u7ED3\u679C\uFF1A\u6210\u529F\uFF08\u5DF2\u8C03\u7528 ctx.session.remove\uFF09",
      targetGone ? "\u76EE\u6807\u4F1A\u8BDD\uFF1A\u5DF2\u4E0D\u5B58\u5728" : "\u76EE\u6807\u4F1A\u8BDD\uFF1A\u4ECD\u53EF\u8BFB\u53D6\uFF08\u9700\u68C0\u67E5\uFF09"
    ];
    if (descendants.length === 0) {
      resultLines.push("\u5B50\u4F1A\u8BDD\u6838\u5BF9\uFF1A\u65E0\u5B50\u4F1A\u8BDD\uFF080/0\uFF09");
    } else if (stillReadableChildren.length === 0) {
      resultLines.push(`\u5B50\u4F1A\u8BDD\u5168\u90E8\u5DF2\u4E0D\u5B58\u5728 ${goneChildren}/${descendants.length}`);
    } else {
      resultLines.push(`\u5B50\u4F1A\u8BDD\u6838\u5BF9\uFF1A\u5DF2\u4E0D\u5B58\u5728 ${goneChildren}/${descendants.length}\uFF1B\u4ECD\u53EF\u8BFB\u53D6\uFF08\u9700\u68C0\u67E5\uFF09\uFF1A${stillReadableChildren.join(", ")}`);
    }
    resultLines.push("\u63D0\u793A\uFF1A\u5220\u9664\u4E0D\u53EF\u6062\u590D\u3002");
    return resultLines.join(`
`);
  }
  async function setSubagentModel(input, context) {
    const sessionID = requiredString(input.session_id, "session_id");
    const subagentInput = requiredString(input.subagent, "subagent");
    if (input.model === undefined) {
      throw new Error("\u5FC5\u987B\u63D0\u4F9B model\uFF1A\u5B57\u7B26\u4E32\uFF08provider/model \u6216 provider/model#variant\uFF09\u6216 null\uFF08\u6E05\u9664\u7B56\u7565\uFF09");
    }
    const { canonicalKey, resolved } = await resolveSubagentPolicyKey(subagentInput);
    let action;
    if (input.model === null) {
      const existed = await store.deletePolicy(sessionID, canonicalKey);
      action = existed ? `\u5DF2\u6E05\u9664 ${subagentInput}\uFF08\u7B56\u7565\u952E ${canonicalKey}\uFF09\u7684\u6A21\u578B\u7B56\u7565` : `\u672A\u627E\u5230 ${subagentInput}\uFF08\u7B56\u7565\u952E ${canonicalKey}\uFF09\u7684\u6A21\u578B\u7B56\u7565\uFF0C\u65E0\u9700\u6E05\u9664`;
    } else if (typeof input.model === "string") {
      const ref = parseModel(input.model);
      await store.setPolicy(sessionID, canonicalKey, ref, context.sessionID);
      action = `\u5DF2\u8BBE\u7F6E ${subagentInput}\uFF08\u7B56\u7565\u952E ${canonicalKey}\uFF09\u7684\u6A21\u578B\u7B56\u7565\u4E3A ${formatModel(ref)}`;
    } else {
      throw new Error("model \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\uFF08provider/model \u6216 provider/model#variant\uFF09\u6216 null");
    }
    const policies = store.listPolicies(sessionID);
    const lines = [`\u64CD\u4F5C\uFF1A${action}`];
    if (!resolved.resolved) {
      lines.push(`\u63D0\u793A\uFF1A\u672A\u5728 agent \u5217\u8868\u4E2D\u627E\u5230 "${subagentInput}"\uFF0C\u5DF2\u6309\u5C0F\u5199\u539F\u503C "${canonicalKey}" \u8BB0\u5F55\uFF0C\u8BF7\u786E\u8BA4\u62FC\u5199\u3002`);
    }
    lines.push(`\u7B56\u7565\u4F5C\u7528\u57DF\uFF1A\u4F1A\u8BDD ${sessionID}`);
    lines.push(`\u5F53\u524D\u8BE5\u4F1A\u8BDD\u7684\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\uFF08\u5171 ${policies.length} \u6761\uFF09\uFF1A`);
    lines.push(formatPolicyList(policies));
    return lines.join(`
`);
  }
  async function fetchGlobalDefaultModel(directory) {
    if (!ctx.model || typeof ctx.model.default !== "function") {
      return { available: false, model: null, error: "\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.model.default" };
    }
    const attempts = [];
    if (directory)
      attempts.push({ location: { directory } });
    attempts.push(undefined);
    let lastError = null;
    for (const arg of attempts) {
      try {
        const res = arg ? await ctx.model.default(arg) : await ctx.model.default();
        const info = res?.data ?? res;
        const ref = normalizeModelRef(info?.model ?? info);
        if (ref)
          return { available: true, model: ref, error: null };
        lastError = "\u5BBF\u4E3B\u672A\u8FD4\u56DE\u6709\u6548\u9ED8\u8BA4\u6A21\u578B";
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }
    return { available: true, model: null, error: lastError };
  }
  async function getCapabilities(input) {
    const directory = optionalString(input.directory, "directory") || ctx.location?.directory || null;
    const provider = optionalString(input.provider, "provider");
    const filter = optionalString(input.filter, "filter");
    const includeVariants = input.include_variants !== false;
    const includeDisabled = input.include_disabled === true;
    const lines = ["\u80FD\u529B\u4FE1\u606F\uFF08supervisor_capabilities_get\uFF09\uFF1A", `- \u5F53\u524D\u76EE\u5F55: ${directory ?? "\u672A\u77E5"}`];
    lines.push(`- \u914D\u7F6E default_agent: ${config.default_agent ?? "\u672A\u77E5"}`);
    const defaultModel = await fetchGlobalDefaultModel(directory);
    if (!defaultModel.available) {
      lines.push(`- \u5168\u5C40\u9ED8\u8BA4\u6A21\u578B: \u4E0D\u53EF\u7528\uFF08${defaultModel.error}\uFF09`);
    } else if (defaultModel.model) {
      lines.push(`- \u5168\u5C40\u9ED8\u8BA4\u6A21\u578B: ${formatModel(defaultModel.model)}`);
    } else {
      lines.push(`- \u5168\u5C40\u9ED8\u8BA4\u6A21\u578B: \u672A\u77E5${defaultModel.error ? `\uFF08${defaultModel.error}\uFF09` : "\uFF08\u5BBF\u4E3B\u672A\u914D\u7F6E/\u672A\u8FD4\u56DE\uFF09"}`);
    }
    if (!ctx.agent || typeof ctx.agent.list !== "function") {
      lines.push("Agents: \u4E0D\u53EF\u7528\uFF08\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.agent.list\uFF09");
    } else {
      try {
        const agents = normalizeAgentList(await ctx.agent.list()).filter((a) => a && typeof a === "object");
        lines.push(`Agents\uFF08\u5171 ${agents.length} \u4E2A\uFF09\uFF1A`);
        if (agents.length === 0)
          lines.push("\uFF08\u65E0\uFF09");
        for (const a of agents) {
          const id = a.id ?? "(\u672A\u77E5)";
          const name = a.name ?? id;
          const mode = a.mode ?? "\u672A\u77E5";
          const hiddenTag = a.hidden === true ? " | hidden: true" : "";
          const agentModelRef = normalizeModelRef(a.model);
          const agentModelText = agentModelRef ? formatModel(agentModelRef) : "\uFF08\u672A\u663E\u5F0F\u6307\u5B9A\uFF0C\u968F\u5168\u5C40\u9ED8\u8BA4\uFF09";
          const desc = typeof a.description === "string" && a.description.trim() ? shorten(a.description.trim(), 120) : "-";
          lines.push(`- ${id} | name=${name} | mode=${mode} | \u9ED8\u8BA4\u6A21\u578B: ${agentModelText}${hiddenTag} | \u63CF\u8FF0: ${desc}`);
        }
      } catch (err) {
        logError(ctx, "\u8BFB\u53D6 agent \u5217\u8868\u5931\u8D25:", err);
        lines.push(`Agents: \u4E0D\u53EF\u7528\uFF08${err instanceof Error ? err.message : String(err)}\uFF09`);
      }
    }
    const fetched = await fetchModelEntries(directory);
    if (!fetched.available) {
      lines.push("\u6A21\u578B: \u4E0D\u53EF\u7528\uFF08\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.model.list\uFF09");
    } else if (!fetched.sawResponse && fetched.lastError) {
      lines.push(`\u6A21\u578B: \u4E0D\u53EF\u7528\uFF08${fetched.lastError instanceof Error ? fetched.lastError.message : String(fetched.lastError)}\uFF09`);
    } else {
      lines.push(formatModelList({
        entries: fetched.entries,
        directory,
        provider,
        filter,
        includeVariants,
        includeDisabled
      }));
    }
    return lines.join(`
`);
  }
  async function renameSession(input, context) {
    const id = requiredString(input.session_id, "session_id");
    const rawTitle = requiredString(input.title, "title");
    if (rawTitle.length > 200) {
      throw new Error(`title \u8FC7\u957F\uFF08${rawTitle.length} \u5B57\u7B26\uFF09\uFF0C\u6700\u5927 200 \u5B57\u7B26`);
    }
    if (id === context.sessionID) {
      throw new Error("\u4E0D\u80FD\u91CD\u547D\u540D supervisor \u81EA\u8EAB\u4F1A\u8BDD\uFF08\u6807\u9898\u7531\u63D2\u4EF6\u56FA\u5B9A\uFF09");
    }
    if (!ctx.session || typeof ctx.session.update !== "function") {
      throw new Error("\u5BBF\u4E3B\u4E0D\u652F\u6301 ctx.session.update\uFF0C\u65E0\u6CD5\u91CD\u547D\u540D\u4F1A\u8BDD");
    }
    let info;
    try {
      const res = await ctx.session.get({ sessionID: id });
      info = res?.data ?? res;
    } catch (err) {
      throw new Error(`\u76EE\u6807\u4F1A\u8BDD\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u8BFB\u53D6\uFF1A${id}\uFF08${err instanceof Error ? err.message : String(err)}\uFF09`);
    }
    if (!info || typeof info !== "object" || Object.keys(info).length === 0 || (info.id || info.sessionID) && (info.id || info.sessionID) !== id) {
      throw new Error(`\u76EE\u6807\u4F1A\u8BDD\u4E0D\u5B58\u5728\uFF1A${id}`);
    }
    const targetIsSupervisor = info.agent === "supervisor" || typeof state.isSupervisorSession === "function" && state.isSupervisorSession(id);
    if (targetIsSupervisor) {
      throw new Error(`\u4E0D\u80FD\u91CD\u547D\u540D supervisor \u4F1A\u8BDD ${id}\uFF1Asupervisor \u4F1A\u8BDD\u6807\u9898\u7531\u63D2\u4EF6\u81EA\u52A8\u56FA\u5B9A/\u7BA1\u7406\uFF0C\u4E0D\u80FD\u4FEE\u6539\u4EFB\u4F55 supervisor \u4F1A\u8BDD\u6807\u9898`);
    }
    const oldTitle = info.title || "(\u65E0\u6807\u9898)";
    const previousFixedTitle = typeof state.getFixedTitle === "function" ? state.getFixedTitle(id) : null;
    let fixedTitleSwitched = false;
    if (previousFixedTitle != null && typeof state.registerFixedTitle === "function") {
      state.registerFixedTitle(id, rawTitle);
      fixedTitleSwitched = true;
    }
    try {
      await ctx.session.update({ sessionID: id, title: rawTitle });
    } catch (err) {
      if (fixedTitleSwitched && typeof state.registerFixedTitle === "function") {
        try {
          state.registerFixedTitle(id, previousFixedTitle);
        } catch (restoreErr) {
          logError(ctx, `\u6062\u590D\u56FA\u5B9A\u6807\u9898\u5931\u8D25 ${id}:`, restoreErr);
        }
      }
      throw new Error(`\u91CD\u547D\u540D\u4F1A\u8BDD ${id} \u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
    let readBack = null;
    try {
      readBack = await state.refreshSession(id);
    } catch (err) {
      logError(ctx, `\u91CD\u547D\u540D\u540E\u56DE\u8BFB\u4F1A\u8BDD\u5931\u8D25 ${id}:`, err);
    }
    if (!readBack) {
      try {
        const res = await ctx.session.get({ sessionID: id });
        readBack = res?.data ?? res;
      } catch (err) {
        logError(ctx, `\u91CD\u547D\u540D\u540E\u8BFB\u53D6\u4F1A\u8BDD\u5931\u8D25 ${id}:`, err);
      }
    }
    const newTitle = readBack?.title ?? null;
    const lines = [`\u5DF2\u91CD\u547D\u540D\uFF1A${oldTitle} (${id}) -> ${newTitle || rawTitle}`];
    if (newTitle !== rawTitle) {
      lines.push(`\u6CE8\u610F\uFF1A\u5DF2\u8C03\u7528\u66F4\u65B0\u4F46\u56DE\u8BFB\u6807\u9898\u4E3A ${newTitle ? `"${newTitle}"` : "\uFF08\u7A7A\uFF09"}\uFF08\u53EF\u80FD\u76EE\u6807\u62D2\u7EDD\u6216\u5C1A\u672A\u751F\u6548\uFF09`);
    }
    return lines.join(`
`);
  }
  function validateFormAnswer(form, answer) {
    const fields = Array.isArray(form?.fields) ? form.fields : [];
    const fieldMap = new Map;
    for (const field of fields) {
      if (!field || typeof field !== "object")
        continue;
      const key = field.key ?? field.name;
      if (typeof key === "string" && key.trim())
        fieldMap.set(key, field);
    }
    for (const key of Object.keys(answer)) {
      if (!fieldMap.has(key)) {
        throw new Error(`answer \u5305\u542B\u672A\u77E5\u5B57\u6BB5 "${key}"\uFF08\u8868\u5355\u5B57\u6BB5\uFF1A${Array.from(fieldMap.keys()).join(", ") || "\u65E0"}\uFF09`);
      }
    }
    for (const [key, field] of fieldMap.entries()) {
      const external = field.external === true || field.type === "external";
      if (external) {
        if (Object.prototype.hasOwnProperty.call(answer, key)) {
          throw new Error(`\u5B57\u6BB5 "${key}" \u4E3A external \u5B57\u6BB5\uFF0C\u4E0D\u5141\u8BB8\u63D0\u4EA4\u503C`);
        }
        continue;
      }
      const hasValue = Object.prototype.hasOwnProperty.call(answer, key) && answer[key] !== null && answer[key] !== undefined;
      const conditional = field.hidden === true || field.when !== undefined && field.when !== null;
      if (!hasValue) {
        if (field.required === true && !conditional) {
          throw new Error(`\u7F3A\u5C11\u5FC5\u586B\u5B57\u6BB5 "${key}"`);
        }
        continue;
      }
      const value = answer[key];
      const type = typeof field.type === "string" ? field.type.trim().toLowerCase() : "";
      if (type === "string") {
        if (typeof value !== "string") {
          throw new Error(`\u5B57\u6BB5 "${key}" \u5FC5\u987B\u662F\u5B57\u7B26\u4E32`);
        }
        const options = Array.isArray(field.options) ? field.options : [];
        if (options.length > 0 && field.custom !== true) {
          const allowed = options.map((opt) => opt && typeof opt === "object" ? opt.value ?? opt.id ?? opt : opt);
          if (!allowed.includes(value)) {
            throw new Error(`\u5B57\u6BB5 "${key}" \u7684\u503C\u4E0D\u5728\u53EF\u9009\u9879\u4E2D\uFF08\u53EF\u9009\uFF1A${allowed.join(", ")}\uFF09`);
          }
        }
      } else if (type === "number") {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw new Error(`\u5B57\u6BB5 "${key}" \u5FC5\u987B\u662F\u6709\u9650\u6570\u5B57`);
        }
      } else if (type === "integer") {
        if (typeof value !== "number" || !Number.isInteger(value)) {
          throw new Error(`\u5B57\u6BB5 "${key}" \u5FC5\u987B\u662F\u6574\u6570`);
        }
      } else if (type === "boolean") {
        if (typeof value !== "boolean") {
          throw new Error(`\u5B57\u6BB5 "${key}" \u5FC5\u987B\u662F\u5E03\u5C14\u503C`);
        }
      } else if (type === "multiselect") {
        if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
          throw new Error(`\u5B57\u6BB5 "${key}" \u5FC5\u987B\u662F\u5B57\u7B26\u4E32\u6570\u7EC4`);
        }
        const options = Array.isArray(field.options) ? field.options : [];
        if (options.length > 0 && field.custom !== true) {
          const allowed = options.map((opt) => opt && typeof opt === "object" ? opt.value ?? opt.id ?? opt : opt);
          for (const item of value) {
            if (!allowed.includes(item)) {
              throw new Error(`\u5B57\u6BB5 "${key}" \u5305\u542B\u4E0D\u5728\u53EF\u9009\u9879\u4E2D\u7684\u503C "${item}"\uFF08\u53EF\u9009\uFF1A${allowed.join(", ")}\uFF09`);
            }
          }
        }
        const minItems = Number.isFinite(Number(field.minItems)) ? Number(field.minItems) : null;
        const maxItems = Number.isFinite(Number(field.maxItems)) ? Number(field.maxItems) : null;
        if (minItems != null && value.length < minItems) {
          throw new Error(`\u5B57\u6BB5 "${key}" \u81F3\u5C11\u9700\u8981\u9009\u62E9 ${minItems} \u9879`);
        }
        if (maxItems != null && value.length > maxItems) {
          throw new Error(`\u5B57\u6BB5 "${key}" \u6700\u591A\u53EA\u80FD\u9009\u62E9 ${maxItems} \u9879`);
        }
      }
    }
  }
  async function formReply(input) {
    const sessionId = requiredString(input.session_id, "session_id");
    const formId = requiredString(input.form_id, "form_id");
    if (input.cancel !== undefined && typeof input.cancel !== "boolean") {
      throw new Error("cancel \u5FC5\u987B\u662F\u5E03\u5C14\u503C true \u6216 false");
    }
    const cancel = input.cancel === true;
    let message;
    if (input.message !== undefined && input.message !== null) {
      if (typeof input.message !== "string")
        throw new Error("message \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
      const trimmed = input.message.trim();
      if (trimmed.length > 1000)
        throw new Error(`message \u8FC7\u957F\uFF08${trimmed.length} \u5B57\u7B26\uFF09\uFF0C\u6700\u5927 1000 \u5B57\u7B26`);
      if (trimmed)
        message = trimmed;
    }
    if (!cancel && message) {
      throw new Error("message \u4EC5\u5728 cancel=true \u65F6\u5141\u8BB8");
    }
    const hasAnswer = input.answer !== undefined && input.answer !== null;
    if (cancel && hasAnswer) {
      throw new Error("cancel=true \u4E0E answer \u53EA\u80FD\u4E8C\u9009\u4E00\uFF0C\u4E0D\u80FD\u540C\u65F6\u63D0\u4F9B");
    }
    if (!cancel && !hasAnswer) {
      throw new Error("\u5FC5\u987B\u63D0\u4F9B answer\uFF08\u8868\u5355\u56DE\u7B54\u5BF9\u8C61\uFF09\u6216 cancel=true");
    }
    let answer = null;
    if (!cancel) {
      if (typeof input.answer !== "object" || Array.isArray(input.answer)) {
        throw new Error("answer \u5FC5\u987B\u662F\u5BF9\u8C61\uFF1A{ [fieldKey]: \u503C }");
      }
      answer = input.answer;
    }
    if (typeof state.refreshPendingForms === "function") {
      try {
        await state.refreshPendingForms(sessionId);
      } catch (err) {
        logError(ctx, `\u5237\u65B0\u5F85\u56DE\u7B54\u8868\u5355\u5931\u8D25 ${sessionId}:`, err);
      }
    }
    const form = typeof state.getPendingForm === "function" ? state.getPendingForm(formId, sessionId) : null;
    if (!form) {
      throw new Error(`\u8868\u5355\u4E0D\u5B58\u5728\u3001\u4E0D\u5C5E\u4E8E\u8BE5\u4F1A\u8BDD\u6216\u5DF2\u5904\u7406\uFF1Asession_id=${sessionId}, form_id=${formId}`);
    }
    const formApi = ctx.session?.form;
    if (!formApi) {
      throw new Error("\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.session.form\uFF0C\u65E0\u6CD5\u56DE\u590D\u6216\u53D6\u6D88\u8868\u5355");
    }
    if (cancel) {
      if (typeof formApi.cancel !== "function") {
        throw new Error("\u5BBF\u4E3B\u4E0D\u652F\u6301 ctx.session.form.cancel\uFF0C\u65E0\u6CD5\u53D6\u6D88\u8868\u5355");
      }
      const payload = { sessionID: sessionId, formID: formId };
      if (message)
        payload.message = message;
      try {
        await formApi.cancel(payload);
      } catch (err) {
        throw new Error(`\u53D6\u6D88\u8868\u5355\u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      if (typeof formApi.reply !== "function") {
        throw new Error("\u5BBF\u4E3B\u4E0D\u652F\u6301 ctx.session.form.reply\uFF0C\u65E0\u6CD5\u56DE\u590D\u8868\u5355");
      }
      validateFormAnswer(form, answer);
      try {
        await formApi.reply({ sessionID: sessionId, formID: formId, answer });
      } catch (err) {
        throw new Error(`\u56DE\u590D\u8868\u5355\u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (typeof state.clearPendingForm === "function") {
      try {
        state.clearPendingForm(formId);
      } catch (err) {
        logError(ctx, `\u6E05\u7406\u5F85\u56DE\u7B54\u8868\u5355\u8BB0\u5F55\u5931\u8D25 ${formId}:`, err);
      }
    }
    const title = state.peekSession?.(sessionId)?.title || null;
    const lines = [
      cancel ? "\u5DF2\u53D6\u6D88\u8868\u5355\u8BF7\u6C42\uFF1A" : "\u5DF2\u56DE\u590D\u8868\u5355\u8BF7\u6C42\uFF1A",
      `- \u4F1A\u8BDD: ${title ? `${title} (${sessionId})` : sessionId}`,
      `- form_id: ${formId}`,
      `- \u6807\u9898: ${form.title || "(\u65E0\u6807\u9898)"}`
    ];
    if (cancel) {
      if (message)
        lines.push(`- message: ${message}`);
      lines.push("- \u7ED3\u679C: \u5DF2\u53D6\u6D88\uFF08\u8868\u5355\u5DF2\u5904\u7406\uFF09");
    } else {
      lines.push(`- \u56DE\u7B54: ${shorten(safeJson(answer), 500)}`);
      lines.push("- \u7ED3\u679C: \u5DF2\u56DE\u7B54\uFF08\u8868\u5355\u5DF2\u5904\u7406\uFF09");
    }
    return lines.join(`
`);
  }
  async function replyPermission(input) {
    const sessionId = requiredString(input.session_id, "session_id");
    const requestId = requiredString(input.request_id, "request_id");
    const decisionRaw = requiredString(input.decision, "decision");
    if (!["once", "always", "reject"].includes(decisionRaw)) {
      throw new Error(`\u4E0D\u652F\u6301\u7684 decision "${input.decision}"\uFF1B\u4EC5\u5141\u8BB8\uFF1Aonce\uFF08\u4EC5\u672C\u6B21\u5141\u8BB8\uFF09, always\uFF08\u603B\u662F\u5141\u8BB8\uFF09, reject\uFF08\u62D2\u7EDD\uFF09`);
    }
    let message;
    if (input.message !== undefined && input.message !== null) {
      if (typeof input.message !== "string")
        throw new Error("message \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
      const trimmed = input.message.trim();
      if (trimmed.length > 1000)
        throw new Error(`message \u8FC7\u957F\uFF08${trimmed.length} \u5B57\u7B26\uFF09\uFF0C\u6700\u5927 1000 \u5B57\u7B26`);
      if (trimmed)
        message = trimmed;
    }
    const findPending = () => {
      if (typeof state.getPendingPermission === "function") {
        try {
          const rec = state.getPendingPermission(requestId);
          if (rec && (rec.sessionID == null || rec.sessionID === sessionId) && (rec.id == null || rec.id === requestId || rec.requestID === requestId)) {
            return rec;
          }
        } catch (err) {
          logError(ctx, `\u67E5\u8BE2\u5F85\u5904\u7406\u6743\u9650\u5931\u8D25 ${requestId}:`, err);
        }
      }
      if (typeof state.getPendingPermissions === "function") {
        try {
          const list = state.getPendingPermissions(sessionId);
          if (Array.isArray(list)) {
            return list.find((r) => r && (r.id === requestId || r.requestID === requestId)) || null;
          }
        } catch (err) {
          logError(ctx, `\u67E5\u8BE2\u4F1A\u8BDD\u5F85\u5904\u7406\u6743\u9650\u5931\u8D25 ${sessionId}:`, err);
        }
      }
      return null;
    };
    let record = findPending();
    if (!record && typeof state.refreshPendingPermissions === "function") {
      try {
        await state.refreshPendingPermissions(sessionId);
      } catch (err) {
        logError(ctx, `\u5237\u65B0\u5F85\u5904\u7406\u6743\u9650\u5931\u8D25 ${sessionId}:`, err);
      }
      record = findPending();
    }
    if (!record) {
      throw new Error("\u672A\u627E\u5230\u5F85\u5904\u7406\u6743\u9650\u8BF7\u6C42\uFF08\u53EF\u80FD\u5DF2\u56DE\u590D/\u8FC7\u671F/ID \u4E0D\u5339\u914D\uFF09");
    }
    if (!ctx.permission || typeof ctx.permission.reply !== "function") {
      throw new Error("\u5BBF\u4E3B\u4E0D\u652F\u6301 ctx.permission.reply\uFF0C\u65E0\u6CD5\u56DE\u590D\u6743\u9650\u8BF7\u6C42");
    }
    const payload = { sessionID: sessionId, requestID: requestId, decision: decisionRaw };
    if (message)
      payload.message = message;
    try {
      await ctx.permission.reply(payload);
    } catch (err) {
      throw new Error(`\u56DE\u590D\u6743\u9650\u8BF7\u6C42\u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
    if (typeof state.clearPendingPermission === "function") {
      try {
        state.clearPendingPermission(requestId);
      } catch (err) {
        logError(ctx, `\u6E05\u7406\u5F85\u5904\u7406\u6743\u9650\u8BB0\u5F55\u5931\u8D25 ${requestId}:`, err);
      }
    }
    const decisionLabel = decisionRaw === "once" ? "once\uFF08\u4EC5\u672C\u6B21\u5141\u8BB8\uFF09" : decisionRaw === "always" ? "always\uFF08\u603B\u662F\u5141\u8BB8\uFF09" : "reject\uFF08\u62D2\u7EDD\uFF09";
    const title = state.peekSession?.(sessionId)?.title || null;
    const summaryLines = formatPermissionRequestLines(record).filter((line) => !line.startsWith("options:"));
    const lines = [
      "\u5DF2\u56DE\u590D\u6743\u9650\u8BF7\u6C42\uFF1A",
      `- \u4F1A\u8BDD: ${title ? `${title} (${sessionId})` : sessionId}`,
      ...summaryLines.map((l) => `- ${l}`),
      `- decision: ${decisionLabel}`
    ];
    if (message)
      lines.push(`- message: ${message}`);
    lines.push("\u76EE\u6807\u4F1A\u8BDD\u5C06\u7EE7\u7EED\u6267\u884C\uFF1B\u5982\u4ECD\u6709\u5176\u4ED6\u5F85\u5904\u7406\u6743\u9650\u8BF7\u6C42\u9700\u9010\u4E00\u56DE\u590D\u3002");
    return lines.join(`
`);
  }
  function normalizeAutomationTrigger(trigger) {
    if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) {
      throw new Error("trigger \u5FC5\u987B\u662F\u5BF9\u8C61\uFF08{type, ...}\uFF09");
    }
    const type = typeof trigger.type === "string" ? trigger.type.trim() : "";
    const out = { type };
    const requireString = (value, field) => {
      if (typeof value !== "string" || !value.trim()) {
        throw new Error(`trigger.type=${type} \u9700\u8981\u975E\u7A7A\u5B57\u7B26\u4E32 ${field}`);
      }
      out[field] = value.trim();
    };
    const optionalTz = () => {
      if (trigger.tz !== undefined && trigger.tz !== null) {
        if (typeof trigger.tz !== "string")
          throw new Error("trigger.tz \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
        if (trigger.tz.trim())
          out.tz = trigger.tz.trim();
      }
    };
    if (type === "at") {
      if (typeof trigger.at === "string" && trigger.at.trim())
        out.at = trigger.at.trim();
      else if (typeof trigger.at === "number" && Number.isFinite(trigger.at))
        out.at = trigger.at;
      else
        throw new Error("trigger.type=at \u9700\u8981 at\uFF08\u65F6\u95F4\u5B57\u7B26\u4E32\u6216\u65F6\u95F4\u6233\uFF09");
      optionalTz();
    } else if (type === "every") {
      if (typeof trigger.every === "string" && trigger.every.trim())
        out.every = trigger.every.trim();
      else if (typeof trigger.every === "number" && Number.isFinite(trigger.every) && trigger.every > 0) {
        out.every = trigger.every;
      } else
        throw new Error("trigger.type=every \u9700\u8981 every\uFF08\u6B63\u6570\u6216\u975E\u7A7A\u5B57\u7B26\u4E32\uFF09");
      optionalTz();
    } else if (type === "cron") {
      requireString(trigger.cron, "cron");
      optionalTz();
    } else if (type === "event") {
      requireString(trigger.server, "server");
      requireString(trigger.event, "event");
      if (trigger.args !== undefined && trigger.args !== null)
        out.args = trigger.args;
    } else {
      throw new Error(`\u4E0D\u652F\u6301\u7684 trigger.type "${trigger.type}"\uFF1B\u4EC5\u5141\u8BB8\uFF1Aat, every, cron, event`);
    }
    return out;
  }
  function normalizeAutomationAction(action, targetSessionId) {
    if (!action || typeof action !== "object" || Array.isArray(action)) {
      throw new Error("action \u5FC5\u987B\u662F\u5BF9\u8C61\uFF08{type, ...}\uFF09");
    }
    const type = typeof action.type === "string" ? action.type.trim() : "";
    const out = { type };
    if (type === "prompt") {
      if (typeof action.prompt !== "string" || !action.prompt.trim()) {
        throw new Error("action.type=prompt \u9700\u8981\u975E\u7A7A\u5B57\u7B26\u4E32 prompt");
      }
      out.prompt = action.prompt;
      if (action.to !== undefined && action.to !== null) {
        if (typeof action.to !== "object" || Array.isArray(action.to)) {
          throw new Error("action.to \u5FC5\u987B\u662F\u5BF9\u8C61\uFF1A{session} \u6216 {subagent, model?}");
        }
        out.to = { ...action.to };
      }
      if (targetSessionId && !out.to)
        out.to = { session: targetSessionId };
    } else if (type === "shell" || type === "code") {
      const field = type === "shell" ? "command" : "code";
      if (typeof action[field] !== "string" || !action[field].trim()) {
        throw new Error(`action.type=${type} \u9700\u8981\u975E\u7A7A\u5B57\u7B26\u4E32 ${field}`);
      }
      out[field] = action[field];
      if (type === "code" && action.args !== undefined && action.args !== null) {
        out.args = action.args;
      }
      if (targetSessionId)
        throw new Error('target_session_id \u4EC5\u9002\u7528\u4E8E action.type="prompt"');
    } else {
      throw new Error(`\u4E0D\u652F\u6301\u7684 action.type "${action.type}"\uFF1B\u4EC5\u5141\u8BB8\uFF1Aprompt, shell, code`);
    }
    return out;
  }
  function describeAutomationTrigger(trigger) {
    if (!trigger || typeof trigger !== "object")
      return "\u672A\u77E5";
    const tz = trigger.tz ? ` tz=${trigger.tz}` : "";
    if (trigger.type === "at")
      return `at ${trigger.at ?? "?"}${tz}`;
    if (trigger.type === "every")
      return `every ${trigger.every ?? "?"}${tz}`;
    if (trigger.type === "cron")
      return `cron ${trigger.cron ?? "?"}${tz}`;
    if (trigger.type === "event") {
      const args = trigger.args != null ? ` args=${shorten(safeJson(trigger.args), 200)}` : "";
      return `event ${trigger.server ?? "?"}:${trigger.event ?? "?"}${args}`;
    }
    return shorten(safeJson(trigger), 200);
  }
  function safeJson(value) {
    try {
      return JSON.stringify(value) ?? "";
    } catch {
      return String(value);
    }
  }
  function describeAutomationTarget(action, fallbackSessionId) {
    if (!action || action.type !== "prompt")
      return null;
    if (action.to?.session)
      return `session:${action.to.session}`;
    if (action.to?.subagent)
      return `subagent:${action.to.subagent}`;
    if (fallbackSessionId)
      return `session:${fallbackSessionId}`;
    return "\u5F53\u524D supervisor \u4F1A\u8BDD";
  }
  function describeAutomationAction(action, limit = 200, fallbackSessionId = null) {
    if (!action || typeof action !== "object")
      return "\u672A\u77E5";
    if (action.type === "prompt") {
      const targetText = describeAutomationTarget(action, fallbackSessionId) || "\u5F53\u524D supervisor \u4F1A\u8BDD";
      return `prompt -> ${targetText}: ${shorten(action.prompt ?? "", limit)}`;
    }
    if (action.type === "shell")
      return `shell: ${shorten(action.command ?? "", limit)}`;
    if (action.type === "code")
      return `code: ${shorten(action.code ?? "", limit)}`;
    return shorten(safeJson(action), limit);
  }
  function normalizeAutomationList(result) {
    if (Array.isArray(result))
      return result;
    if (result && typeof result === "object") {
      if (Array.isArray(result.data))
        return result.data;
      if (Array.isArray(result.items))
        return result.items;
    }
    return [];
  }
  async function automationCreate(input, context) {
    const name = requiredString(input.name, "name");
    const trigger = normalizeAutomationTrigger(input.trigger);
    const targetSessionId = optionalString(input.target_session_id, "target_session_id");
    const action = normalizeAutomationAction(input.action, targetSessionId);
    const api = ctx.experimental?.automation;
    if (!api || typeof api.create !== "function") {
      throw new Error("\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.experimental.automation.create\uFF0C\u65E0\u6CD5\u521B\u5EFA\u5B9A\u65F6\u4EFB\u52A1\uFF08\u9700\u8981\u652F\u6301 experimental automation \u7684 OpenCode \u7248\u672C\uFF09");
    }
    const directory = resolveSupervisorDirectory(context);
    const payload = {
      sessionID: context.sessionID,
      name,
      trigger,
      action
    };
    if (directory)
      payload.directory = directory;
    if (input.expires !== undefined && input.expires !== null)
      payload.expires = input.expires;
    if (input.timeout !== undefined && input.timeout !== null)
      payload.timeout = input.timeout;
    if (input.state !== undefined && input.state !== null)
      payload.state = input.state;
    let created;
    try {
      const res = await api.create(payload);
      created = res?.data ?? res;
    } catch (err) {
      throw new Error(`\u521B\u5EFA\u5B9A\u65F6\u4EFB\u52A1\u5931\u8D25\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
    if (!created || typeof created !== "object") {
      throw new Error("\u521B\u5EFA\u5B9A\u65F6\u4EFB\u52A1\u5931\u8D25\uFF1A\u5BBF\u4E3B\u672A\u8FD4\u56DE\u6709\u6548\u7ED3\u679C");
    }
    return formatAutomationCreated(created, trigger, action, context);
  }
  function formatAutomationCreated(created, trigger, action, context) {
    const triggerInfo = created.trigger ?? trigger;
    const actionInfo = created.action ?? action;
    const targetText = describeAutomationTarget(actionInfo, created.sessionID ?? context.sessionID);
    const lines = [
      "\u5DF2\u521B\u5EFA\u5B9A\u65F6\u4EFB\u52A1\uFF1A",
      `- id: ${created.id ?? "(\u672A\u77E5)"}`,
      `- name: ${created.name ?? "-"}`,
      `- status: ${created.status ?? "\u672A\u77E5"}`,
      `- trigger: ${describeAutomationTrigger(triggerInfo)}`,
      `- action: ${describeAutomationAction(actionInfo, 300, created.sessionID ?? context.sessionID)}`
    ];
    if (targetText)
      lines.push(`- target: ${targetText}`);
    lines.push(`- nextDueAt: ${created.nextDueAt != null ? formatTime(created.nextDueAt) : "-"}`, "\u63D0\u793A\uFF1Aautomation \u4E3A experimental \u80FD\u529B\uFF08\u4EC5\u7528\u6237\u660E\u786E\u8981\u6C42\u6216\u7EA6\u5B9A\u65F6\u521B\u5EFA/\u5220\u9664\uFF09\uFF1B\u53EF\u7528 supervisor_automation_list \u67E5\u770B\uFF1B\u4EC5\u7528\u6237\u660E\u786E\u8981\u6C42\u6216\u7EA6\u5B9A\u65F6\u53EF\u7528 supervisor_automation_delete \u5220\u9664\uFF08\u4E0D\u53EF\u6062\u590D\uFF1B\u5373\u4F7F\u8FC7\u671F\u4E5F\u4E0D\u5F97\u81EA\u884C\u6E05\u7406\uFF09\u3002");
    return lines.join(`
`);
  }
  async function automationList(input, context) {
    if (input.all !== undefined && typeof input.all !== "boolean") {
      throw new Error("all \u5FC5\u987B\u662F\u5E03\u5C14\u503C true \u6216 false");
    }
    const all = input.all === true;
    const automationId = optionalString(input.automation_id, "automation_id");
    const api = ctx.experimental?.automation;
    if (!api || typeof api.list !== "function") {
      throw new Error("\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.experimental.automation.list\uFF0C\u65E0\u6CD5\u5217\u51FA\u5B9A\u65F6\u4EFB\u52A1\uFF08\u9700\u8981\u652F\u6301 experimental automation \u7684 OpenCode \u7248\u672C\uFF09");
    }
    const directory = resolveSupervisorDirectory(context);
    const query = all ? directory ? { directory } : {} : { sessionID: context.sessionID };
    const callList = async (q) => {
      try {
        const res = await api.list(q);
        return { ok: true, items: normalizeAutomationList(res), error: null };
      } catch (err) {
        return { ok: false, items: [], error: err instanceof Error ? err.message : String(err) };
      }
    };
    let res;
    if (automationId) {
      const projectQuery = directory ? { directory } : {};
      res = await callList(projectQuery);
      let found = res.items.find((item) => item && item.id === automationId);
      if (!found) {
        const own = await callList({ sessionID: context.sessionID });
        found = own.items.find((item) => item && item.id === automationId);
        if (!res.ok && own.ok)
          res = own;
      }
      if (!found) {
        throw new Error(`\u672A\u627E\u5230\u5B9A\u65F6\u4EFB\u52A1\uFF1A${automationId}${res.error ? `\uFF08\u5217\u8868\u8BFB\u53D6\u5931\u8D25\uFF1A${res.error}\uFF09` : ""}`);
      }
      return formatAutomationDetail(found);
    }
    res = await callList(query);
    if (!res.ok) {
      throw new Error(`\u8BFB\u53D6\u5B9A\u65F6\u4EFB\u52A1\u5217\u8868\u5931\u8D25\uFF1A${res.error}`);
    }
    const scopeText = all ? `\u9879\u76EE\u8303\u56F4 directory=${directory ?? "\u672A\u77E5"}` : `\u5F53\u524D supervisor \u4F1A\u8BDD sessionID=${context.sessionID}`;
    const lines = [`\u5B9A\u65F6\u4EFB\u52A1\u5217\u8868\uFF08${scopeText}\uFF0C\u5171 ${res.items.length} \u4E2A\uFF09\uFF1A`];
    if (res.items.length === 0) {
      lines.push("\uFF08\u6CA1\u6709\u5B9A\u65F6\u4EFB\u52A1\uFF09");
      return lines.join(`
`);
    }
    for (const item of res.items) {
      if (!item || typeof item !== "object")
        continue;
      const targetText = describeAutomationTarget(item.action, item.sessionID);
      lines.push(`- [${item.status ?? "\u672A\u77E5"}] ${item.name ?? "(\u672A\u547D\u540D)"} (${item.id ?? "?"}) | trigger=${describeAutomationTrigger(item.trigger)} | action=${describeAutomationAction(item.action, 120, item.sessionID)}${targetText ? ` | target=${targetText}` : ""} | nextDueAt=${item.nextDueAt != null ? formatTime(item.nextDueAt) : "-"} | runCount=${item.runCount ?? 0} | lastOutcome=${item.lastOutcome ?? "-"}`);
    }
    lines.push("\u67E5\u770B\u5355\u4E2A\u4EFB\u52A1\u8BE6\u60C5\uFF1Asupervisor_automation_list(automation_id=...)\uFF1Ball=true \u53EF\u5217\u51FA\u9879\u76EE\u5168\u90E8\u3002");
    return lines.join(`
`);
  }
  async function automationDelete(input, context) {
    const automationId = requiredString(input.automation_id, "automation_id");
    if (input.dry_run !== undefined && typeof input.dry_run !== "boolean") {
      throw new Error("dry_run \u5FC5\u987B\u662F\u5E03\u5C14\u503C true \u6216 false");
    }
    const dryRun = input.dry_run === true;
    const api = ctx.experimental?.automation;
    if (!api || typeof api.list !== "function") {
      throw new Error("\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.experimental.automation.list\uFF0C\u65E0\u6CD5\u8BFB\u53D6\u5B9A\u65F6\u4EFB\u52A1\uFF08\u9700\u8981\u652F\u6301 experimental automation \u7684 OpenCode \u7248\u672C\uFF09");
    }
    const listOwn = async () => {
      const res = await api.list({ sessionID: context.sessionID });
      return normalizeAutomationList(res);
    };
    let ownItems;
    try {
      ownItems = await listOwn();
    } catch (err) {
      throw new Error(`\u8BFB\u53D6\u5F53\u524D supervisor \u5B9A\u65F6\u4EFB\u52A1\u5931\u8D25\uFF0C\u65E0\u6CD5\u786E\u8BA4\u5F52\u5C5E\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
    const item = ownItems.find((it) => it && it.id === automationId);
    if (!item) {
      throw new Error(`\u672A\u627E\u5230\u5B9A\u65F6\u4EFB\u52A1\uFF1A${automationId}\uFF08\u4EC5\u80FD\u5220\u9664\u5F53\u524D supervisor \u4F1A\u8BDD\u521B\u5EFA\u7684\u4EFB\u52A1\uFF1B\u53EF\u5148\u7528 supervisor_automation_list \u67E5\u770B\uFF09`);
    }
    if (item.sessionID != null && String(item.sessionID) !== String(context.sessionID)) {
      throw new Error(`\u62D2\u7EDD\u5220\u9664\u5B9A\u65F6\u4EFB\u52A1 ${automationId}\uFF1A\u8BE5\u4EFB\u52A1\u5C5E\u4E8E\u4F1A\u8BDD ${item.sessionID}\uFF0C\u4E0D\u5C5E\u4E8E\u5F53\u524D supervisor \u4F1A\u8BDD ${context.sessionID}`);
    }
    if (dryRun) {
      return [
        "\u3010dry_run \u9884\u89C8\u3011\u5C06\u5220\u9664\u5B9A\u65F6\u4EFB\u52A1\uFF08\u672A\u6267\u884C\u5220\u9664\uFF09\uFF1A",
        ...formatAutomationDetail(item).split(`
`).map((line) => `  ${line}`),
        "\u5982\u9700\u6267\u884C\u5220\u9664\uFF0C\u8BF7\u8BBE\u7F6E dry_run=false \u91CD\u65B0\u8C03\u7528\uFF1B\u5220\u9664\u4E0D\u53EF\u6062\u590D\u3002"
      ].join(`
`);
    }
    if (typeof api.delete !== "function") {
      throw new Error("\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.experimental.automation.delete\uFF0C\u65E0\u6CD5\u5220\u9664\u5B9A\u65F6\u4EFB\u52A1\uFF08\u9700\u8981\u652F\u6301 experimental automation \u7684 OpenCode \u7248\u672C\uFF09");
    }
    try {
      await api.delete({ automationID: automationId });
    } catch (err) {
      throw new Error(`\u5220\u9664\u5B9A\u65F6\u4EFB\u52A1\u5931\u8D25 ${automationId}\uFF1A${err instanceof Error ? err.message : String(err)}`);
    }
    let remaining = null;
    let stillExists = null;
    try {
      const after = await listOwn();
      remaining = after.length;
      stillExists = after.some((it) => it && it.id === automationId);
    } catch (err) {
      logError(ctx, `\u5220\u9664\u5B9A\u65F6\u4EFB\u52A1\u540E\u6838\u5BF9\u5217\u8868\u5931\u8D25 ${automationId}:`, err);
    }
    const lines = [
      "\u5DF2\u5220\u9664\u5B9A\u65F6\u4EFB\u52A1\uFF1A",
      `- id: ${automationId}`,
      `- name: ${item.name ?? "(\u672A\u547D\u540D)"}`,
      `- \u6838\u5BF9: ${stillExists === null ? "\u8BFB\u53D6\u5931\u8D25\uFF08\u9700\u68C0\u67E5\uFF09" : stillExists ? "\u4ECD\u53EF\u8BFB\u53D6\uFF08\u9700\u68C0\u67E5\uFF09" : "\u5DF2\u4E0D\u5B58\u5728"}`
    ];
    if (remaining !== null)
      lines.push(`- \u5F53\u524D\u81EA\u6709\u5B9A\u65F6\u4EFB\u52A1\u5269\u4F59\uFF1A${remaining} \u4E2A`);
    lines.push("\u63D0\u793A\uFF1A\u5220\u9664\u4E0D\u53EF\u6062\u590D\u3002");
    return lines.join(`
`);
  }
  function formatAutomationDetail(item) {
    const targetText = describeAutomationTarget(item.action, item.sessionID);
    const lines = [
      `\u5B9A\u65F6\u4EFB\u52A1\u8BE6\u60C5\uFF1A${item.name ?? "(\u672A\u547D\u540D)"} (${item.id ?? "?"})`,
      `- status: ${item.status ?? "\u672A\u77E5"}`,
      `- sessionID: ${item.sessionID ?? "-"} | projectID: ${item.projectID ?? "-"}`,
      `- directory: ${item.directory ?? "-"}`,
      `- trigger: ${describeAutomationTrigger(item.trigger)}`,
      `- action: ${describeAutomationAction(item.action, 500, item.sessionID)}`,
      ...targetText ? [`- target: ${targetText}`] : [],
      `- nextDueAt: ${item.nextDueAt != null ? formatTime(item.nextDueAt) : "-"}`,
      `- expires: ${item.expires != null ? formatTime(item.expires) : "-"} | timeout: ${item.timeout ?? "-"}`,
      `- runCount: ${item.runCount ?? 0} | lastRunAt: ${item.lastRunAt != null ? formatTime(item.lastRunAt) : "-"} | lastOutcome: ${item.lastOutcome ?? "-"}`,
      `- running: ${item.running === true ? "true" : "false"} | state: ${item.state != null ? shorten(safeJson(item.state), 300) : "-"}`
    ];
    if (item.lastOutput != null && String(item.lastOutput).trim() !== "") {
      lines.push(`- lastOutput \u6458\u8981: ${shorten(String(item.lastOutput), 500)}`);
    } else {
      lines.push("- lastOutput \u6458\u8981: \uFF08\u65E0\uFF09");
    }
    return lines.join(`
`);
  }
  return {
    supervisor_session_list: listSessions,
    supervisor_session_status: getSessionStatus,
    supervisor_session_details: getSessionDetails,
    supervisor_session_messages: readMessages,
    supervisor_session_ask: sessionAsk,
    supervisor_session_send: sendMessage,
    supervisor_session_create: createSession,
    supervisor_session_interrupt: interruptSession,
    supervisor_subagent_set_model: setSubagentModel,
    supervisor_session_delete: deleteSession,
    supervisor_capabilities_get: getCapabilities,
    supervisor_session_rename: renameSession,
    supervisor_permission_reply: replyPermission,
    supervisor_form_reply: formReply,
    supervisor_automation_create: automationCreate,
    supervisor_automation_list: automationList,
    supervisor_automation_delete: automationDelete
  };
}
function buildToolDefinitions() {
  return [
    {
      name: "supervisor_session_list",
      description: "\u5217\u51FA\u4F1A\u8BDD\uFF08\u9ED8\u8BA4\u5F53\u524D\u9879\u76EE\u76EE\u5F55\u4E0B\u7684\u9876\u5C42\u4F1A\u8BDD\uFF09\u3002\u4F1A\u81EA\u52A8\u5FFD\u7565\u6240\u6709 agent \u4E3A supervisor \u7684\u4F1A\u8BDD\uFF08\u4E0D\u5217\u51FA\u5176\u4ED6 supervisor\uFF0C\u4E5F\u4E0D\u5217\u51FA\u4F60\u81EA\u5DF1\uFF09\uFF0C\u5E76\u5728\u8F93\u51FA\u4E2D\u6CE8\u660E\u5FFD\u7565\u6570\u91CF\u3002\u53EF\u6309 directory/project \u8DE8\u9879\u76EE\u67E5\u8BE2\uFF1Bfilter \u5BF9 id/title/agent/directory/projectName/projectID \u505A\u4E0D\u533A\u5206\u5927\u5C0F\u5199\u7684\u5B50\u4E32\u8FC7\u6EE4\uFF1Binclude_children=true \u65F6\u5305\u542B\u5B50\u4F1A\u8BDD\uFF1Blimit \u9ED8\u8BA4 20\u3001\u6700\u5927 100\u3002\u6BCF\u4E2A\u4F1A\u8BDD\u7B80\u6D01\u663E\u793A\u72B6\u6001/outcome/\u6807\u9898/ID/agent/\u6A21\u578B\uFF08\u7F3A\u7701\u65F6\u7528 agent \u6216\u5168\u5C40\u9ED8\u8BA4\u515C\u5E95\u5E76\u6807\u6CE8\u9ED8\u8BA4\uFF0C\u4E0D\u663E\u793A\u672A\u6307\u5B9A\uFF09/\u9879\u76EE\u540D\u79F0 (projectID)/\u76EE\u5F55/\u66F4\u65B0\u65F6\u95F4\uFF08\u4E0D\u66FF\u4EE3 supervisor_session_details\uFF09\u3002\u5982\u65E0\u5FC5\u8981\u4E0D\u8981\u53CD\u590D\u5168\u91CF\u5217\u4E3E\u3002",
      input: {
        type: "object",
        properties: {
          directory: { type: "string", description: "\u76EE\u6807\u76EE\u5F55\uFF08\u9ED8\u8BA4\u5F53\u524D ctx.location.directory\uFF09" },
          project: { type: "string", description: "\u9879\u76EE ID\uFF08\u8DE8\u9879\u76EE\u67E5\u8BE2\u7528\uFF09" },
          filter: { type: "string", description: "\u5BF9 id/title/agent/directory/projectName/projectID \u7684\u5B50\u4E32\u8FC7\u6EE4\uFF08\u4E0D\u533A\u5206\u5927\u5C0F\u5199\uFF09" },
          include_children: { type: "boolean", description: "\u662F\u5426\u5305\u542B\u5B50\u4F1A\u8BDD\uFF0C\u9ED8\u8BA4 false\uFF08\u4EC5\u9876\u5C42\u4F1A\u8BDD\uFF09" },
          limit: { type: "number", description: "\u8FD4\u56DE\u6570\u91CF\u4E0A\u9650\uFF0C\u9ED8\u8BA4 20\uFF0C\u6700\u5927 100" }
        }
      }
    },
    {
      name: "supervisor_session_status",
      description: "\u67E5\u8BE2\u4E00\u4E2A\u6216\u591A\u4E2A\u4F1A\u8BDD\u7684\u5F53\u524D\u72B6\u6001\u5FEB\u7167\uFF1A\u72B6\u6001\uFF08running/idle/interrupted/failed/permission-waiting/unknown\uFF09\u3001outcome\u3001settled\uFF08\u8F93\u51FA\u5C31\u7EEA\u5019\u9009\u4FE1\u53F7\uFF09\u3001\u6743\u9650\u7B49\u5F85\u3001\u6D3B\u8DC3\u5B50\u4F1A\u8BDD\u3001\u6700\u8FD1\u6D3B\u52A8\u65F6\u95F4\uFF0C\u4EE5\u53CA\u9ED8\u8BA4\u8FD4\u56DE\u6700\u540E assistant \u8F93\u51FA\u6458\u8981\uFF08\u7EA6 500 \u5B57\u7B26\uFF0C\u5168\u6587\u7528 supervisor_session_messages\uFF09\u3002\u82E5\u76EE\u6807\u4ECD\u5728\u8FD0\u884C\u4E14\u9700\u8981\u7B49\u5F85\u7ED3\u679C\uFF1A\u901A\u8FC7 supervisor_session_send / supervisor_session_create \u6D3E\u53D1\u7684\u76EE\u6807\u4F1A\u81EA\u52A8\u7EB3\u5165\u540E\u53F0\u901A\u77E5\uFF08settled/failed/interrupted/permission-waiting/form-waiting\uFF09\uFF0C\u53EF\u76F4\u63A5\u544A\u77E5\u7528\u6237\u5E76\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\uFF1B\u6536\u5230\u901A\u77E5\u5148\u6838\u5B9E\u518D\u5904\u7406\uFF1B\u4E0D\u5FC5\u53CD\u590D\u67E5\u8BE2\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u5355\u4E2A\u4F1A\u8BDD ID" },
          session_ids: {
            type: "array",
            items: { type: "string" },
            description: "\u591A\u4E2A\u4F1A\u8BDD ID\uFF08\u4E0E session_id \u81F3\u5C11\u63D0\u4F9B\u4E00\u4E2A\uFF09"
          },
          include_descendants: { type: "boolean", description: "\u662F\u5426\u5217\u51FA\u5B50\u4F1A\u8BDD\uFF08\u542B id/agent/\u72B6\u6001\uFF09" },
          include_output: { type: "boolean", description: "\u662F\u5426\u8FD4\u56DE\u6700\u540E\u8F93\u51FA\u6458\u8981\uFF0C\u9ED8\u8BA4 true" }
        }
      }
    },
    {
      name: "supervisor_session_details",
      description: "\u8FD4\u56DE\u5355\u4E2A\u4F1A\u8BDD\u7684\u8BE6\u7EC6\u4FE1\u606F\uFF1A\u6807\u9898/ID\u3001\u72B6\u6001/outcome/settled\u3001\u6240\u5C5E\u9879\u76EE\uFF08projectName \u4E0E projectID\uFF09\u3001\u6240\u5C5E\u5DE5\u4F5C\u533A/\u4F1A\u8BDD\u8DEF\u5F84/\u9879\u76EE\u76EE\u5F55\u3001\u7236\u4F1A\u8BDD\u3001agent\u3001\u6A21\u578B ID \u4E0E\u6765\u6E90\u53CA\u4E0A\u4E0B\u6587\u9650\u5236\uFF08\u6A21\u578B\u540D\u4EC5\u9644\u52A0\u4FE1\u606F\uFF1B\u7F3A\u7701\u6A21\u578B\u663E\u793A\u89E3\u6790\u540E\u7684\u9ED8\u8BA4\u6A21\u578B\u5E76\u6807\u6CE8\u6765\u6E90\uFF0C\u89E3\u6790\u4E0D\u5230\u624D\u663E\u793A\u672A\u77E5\uFF09\u3001\u5931\u8D25/\u4E2D\u65AD\u539F\u56E0\uFF08\u5BF9\u5E94\u72B6\u6001\u65F6\uFF09\u3001\u5F85\u5904\u7406\u6743\u9650\u8BF7\u6C42\u6458\u8981\u3001\u4F1A\u8BDD\u7D2F\u8BA1 tokens\uFF08input/output/reasoning/cache_read/cache_write/total\uFF09\u4E0E cost\u3001\u7F13\u5B58\u547D\u4E2D\u7387\u3001\u6700\u8FD1\u4E00\u6B21\u6A21\u578B\u8C03\u7528 tokens/cost\u3001\u57FA\u4E8E\u6700\u8FD1\u4E00\u6B21\u8C03\u7528\u7684\u4E0A\u4E0B\u6587\u5360\u7528\u4F30\u7B97\u3001\u5B50\u4F1A\u8BDD\u6570\u91CF\u7B49\uFF1B\u6570\u636E\u4E0D\u53EF\u7528\u65F6\u6807\u6CE8\u672A\u77E5\u3002\u9700\u8981\u67E5\u770B\u5143\u6570\u636E/\u9879\u76EE\u5F52\u5C5E/\u7528\u91CF\u5206\u6790\uFF08\u800C\u975E\u53EA\u67E5\u72B6\u6001\uFF09\u65F6\u4F7F\u7528\uFF1B\u804A\u5929\u5185\u5BB9\u4ECD\u7528 supervisor_session_messages\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF0C\u5355\u4E2A\uFF09" }
        }
      }
    },
    {
      name: "supervisor_session_messages",
      description: "\u8BFB\u53D6\u6307\u5B9A\u4F1A\u8BDD\u7684\u5F53\u524D\u6D88\u606F\u5FEB\u7167\u3002last_assistant_only=true \u65F6\u53EA\u8FD4\u56DE\u6700\u540E\u4E00\u6761 assistant \u6587\u672C\u8F93\u51FA\u5168\u6587\uFF08\u6700\u957F 12000 \u5B57\u7B26\uFF09\uFF1B\u5426\u5219\u8FD4\u56DE\u6700\u540E limit \u6761\u6D88\u606F\uFF08\u9ED8\u8BA4 10\uFF0C\u6700\u5927 50\uFF09\uFF0C\u6309\u89D2\u8272\u6807\u6CE8 user/synthetic/assistant/idle\uFF0Cassistant \u53EA\u53D6\u6587\u672C\u5E76\u7B80\u8981\u663E\u793A [tool: name]\u3002\u7B49\u5F85\u8FD0\u884C\u4E2D\u7684\u4F1A\u8BDD\u5B8C\u6210\u65F6\uFF1A\u6D3E\u53D1/\u65B0\u5EFA\u7684\u76EE\u6807\u4F1A\u81EA\u52A8\u7EB3\u5165\u540E\u53F0\u901A\u77E5\uFF0C\u53EF\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\uFF1B\u4E0D\u8981\u5FAA\u73AF\u8BFB\u53D6\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF09" },
          limit: { type: "number", description: "\u8BFB\u53D6\u6700\u8FD1\u6D88\u606F\u6761\u6570\uFF0C\u9ED8\u8BA4 10\uFF0C\u6700\u5927 50" },
          last_assistant_only: { type: "boolean", description: "\u53EA\u8FD4\u56DE\u6700\u540E\u4E00\u6761 assistant \u6587\u672C\u8F93\u51FA\u5168\u6587" }
        }
      }
    },
    {
      name: "supervisor_session_ask",
      description: "\u540C\u6B65\u53EA\u8BFB\u65C1\u95EE\uFF08ctx.session.generate\uFF0Cv2.0.0 \u8D77\uFF1B\u7C7B TUI /btw\uFF09\uFF1A\u4E34\u65F6\u4F7F\u7528\u76EE\u6807\u4F1A\u8BDD\u5F53\u524D\u4E0A\u4E0B\u6587/\u6A21\u578B\u56DE\u7B54\uFF0C\u76EE\u6807\u4F1A\u8BDD\u4E0D\u4F1A\u6536\u5230\u3001\u4E0D\u77E5\u9053\u3001\u65E0\u8BB0\u5FC6\uFF1B\u56DE\u7B54\u4EC5\u8FD4\u56DE\u7ED9 supervisor \u4F5C\u53C2\u8003\uFF0C\u4E0D\u4EE3\u8868\u76EE\u6807\u5DF2\u56DE\u590D/\u51B3\u5B9A/\u627F\u8BFA\uFF0C\u4E0D\u8981\u56DE\u704C\u7ED9\u76EE\u6807\u6216\u8981\u6C42\u5176\u53CD\u601D\u201C\u521A\u624D\u7684 ask\u201D\uFF1B\u8981\u8BA9\u76EE\u6807\u6267\u884C\u8BF7\u7528 supervisor_session_send \u53D1\u5B8C\u6574\u65B0\u6307\u4EE4\u3002\u4E0D\u8C03\u7528\u5DE5\u5177\u3001\u4E0D\u6267\u884C\u52A8\u4F5C\u3001\u4E0D\u4FEE\u6539\u76EE\u6807\u4F1A\u8BDD\u5386\u53F2\u3001\u4E0D\u521B\u5EFA\u4F1A\u8BDD\u3001\u4E0D\u53D1\u6D88\u606F\u3001\u4E0D\u6CE8\u518C\u81EA\u52A8\u901A\u77E5\uFF1Btokens/cost \u8BA1\u5165\u76EE\u6807\u4EC5\u4E3A\u7528\u91CF\u5F52\u5C5E\u3002\u76EE\u6807\u987B\u5B58\u5728\u4E14\u975E supervisor\uFF0C\u8FD0\u884C\u4E2D\u4E5F\u5141\u8BB8\uFF08\u57FA\u4E8E\u4E0A\u4E0B\u6587\u5FEB\u7167\uFF09\uFF1B\u4E0D\u80FD\u66FF\u4EE3\u4EFB\u52A1\u6267\u884C\u3001\u72B6\u6001\u6838\u5B9E\u6216\u4E8B\u5B9E\u9A8C\u8BC1\u3002\u9ED8\u8BA4\u8D85\u65F6 180000ms\uFF08\u53EF\u914D session_ask_timeout_ms\uFF09\uFF1B\u8D85\u65F6\u4E0D\u53D6\u6D88\u5BBF\u4E3B\u8BF7\u6C42\uFF08\u5BBF\u4E3B\u65E0\u53D6\u6D88 API\uFF09\uFF0C\u8BF7\u6C42\u53EF\u80FD\u4ECD\u8BA1\u5165\u76EE\u6807\u7528\u91CF\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u6258\u7BA1\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF0C\u4E0D\u80FD\u662F supervisor \u4F1A\u8BDD\uFF09" },
          question: { type: "string", description: "\u53EA\u8BFB\u95EE\u9898\uFF08\u5FC5\u586B\uFF1B\u4E0D\u4F1A\u53D1\u9001\u7ED9\u76EE\u6807\u4F1A\u8BDD\uFF09" }
        }
      }
    },
    {
      name: "supervisor_session_send",
      description: "\u5411\u4E00\u4E2A\u6216\u591A\u4E2A\u6258\u7BA1\u4F1A\u8BDD\u53D1\u9001\u6D88\u606F\u4F5C\u4E3A\u5206\u6D3E/\u8FFD\u95EE/\u50AC\u529E\u3002\u63D2\u4EF6\u4F1A\u81EA\u52A8\u6DFB\u52A0 `[SUPERVISOR MESSAGE]` \u4FE1\u5C01\uFF1B`message` \u53EA\u4F20\u6B63\u6587\uFF0C\u4E0D\u8981\u81EA\u884C\u5305\u542B `[SUPERVISOR MESSAGE]`\u3001`From:` \u6216 `---` \u4FE1\u5C01\u5934\u3002delivery \u63A7\u5236\u6295\u9012\u65F6\u673A\uFF1Aqueue\uFF08\u9ED8\u8BA4\uFF09\u7B49\u76EE\u6807\u5F53\u524D\u5DE5\u4F5C\u5B8C\u6210\u540E\u6309\u5E8F\u5904\u7406\uFF0C\u9002\u7528\u4E8E\u5E38\u89C4\u5206\u6D3E/\u8FFD\u95EE\uFF1Bsteer \u5728\u76EE\u6807\u4E0B\u4E00\u6B21\u6A21\u578B\u8C03\u7528\u524D\u63D2\u5165\uFF08\u5373\u4F7F\u6B63\u5728\u5DE5\u4F5C\uFF09\uFF0C\u9002\u7528\u4E8E\u7D27\u6025\u5F15\u5BFC/\u7EA0\u504F\u3002\u7ACB\u5373\u8FD4\u56DE\uFF0C\u4E0D\u7B49\u5F85\u76EE\u6807\u6267\u884C\u5B8C\u6210\uFF1B\u6210\u529F\u53D1\u9001\u7684\u76EE\u6807\u4F1A\u81EA\u52A8\u7EB3\u5165\u540E\u53F0\u901A\u77E5\u8FFD\u8E2A\uFF08\u65E0\u9700\u624B\u52A8\u8BA2\u9605\uFF09\uFF0C\u6536\u5230\u901A\u77E5\u540E\u5148\u6838\u5B9E\u518D\u5904\u7406\u3002interrupt=true \u65F6\u5148\u4E2D\u65AD\u76EE\u6807\u4F1A\u8BDD\u518D\u53D1\u9001\u3002\u4E0D\u80FD\u53D1\u9001\u7ED9 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002message \u5FC5\u987B\u81EA\u5305\u542B\uFF1B\u4E0D\u8981\u5F15\u7528/\u590D\u8FF0\u65C1\u95EE\u7ED3\u679C\u6216\u8981\u6C42\u76EE\u6807\u53CD\u601D\u201C\u521A\u624D\u7684 ask\u201D\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u5355\u4E2A\u76EE\u6807\u4F1A\u8BDD ID" },
          session_ids: {
            type: "array",
            items: { type: "string" },
            description: "\u591A\u4E2A\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u4E0E session_id \u81F3\u5C11\u63D0\u4F9B\u4E00\u4E2A\uFF09"
          },
          message: { type: "string", description: "\u6D88\u606F\u5185\u5BB9\uFF08\u5FC5\u586B\uFF0C\u975E\u7A7A\uFF09" },
          interrupt: { type: "boolean", description: "\u53D1\u9001\u524D\u662F\u5426\u5148\u4E2D\u65AD\u76EE\u6807\u4F1A\u8BDD\uFF0C\u9ED8\u8BA4 false" },
          delivery: {
            type: "string",
            enum: ALLOWED_DELIVERY,
            description: "\u6295\u9012\u65F6\u673A\uFF1Aqueue\uFF08\u9ED8\u8BA4\uFF0C\u7B49\u76EE\u6807\u5F53\u524D\u5DE5\u4F5C\u5B8C\u6210\u540E\u6309\u5E8F\u5904\u7406\uFF09\u6216 steer\uFF08\u5728\u76EE\u6807\u4E0B\u4E00\u6B21\u6A21\u578B\u8C03\u7528\u524D\u63D2\u5165\uFF0C\u5373\u4F7F\u6B63\u5728\u5DE5\u4F5C\uFF09"
          }
        }
      }
    },
    {
      name: "supervisor_session_create",
      description: '\u5728\u6307\u5B9A\u76EE\u5F55\u65B0\u5EFA\u4E00\u4E2A\u9876\u5C42\u6258\u7BA1\u4F1A\u8BDD\uFF08\u9ED8\u8BA4 agent \u6765\u81EA\u914D\u7F6E\uFF0C\u521D\u59CB\u4E3A orchestrator\uFF1B\u4E0D\u6307\u5B9A model \u65F6\u7EE7\u627F\u8BE5 agent \u7684\u9ED8\u8BA4\u6A21\u578B\uFF0C\u53EF\u80FD\u89E3\u6790\u4E3A agent \u9ED8\u8BA4\u6216\u5168\u5C40\u9ED8\u8BA4\u6A21\u578B\uFF09\u3002\u6307\u5B9A model \u524D\u53EF\u5148\u7528 supervisor_capabilities_get \u67E5\u51C6\u786E\u7684 provider/model#variant\u3002title \u53EF\u9009\uFF08trim \u975E\u7A7A\uFF0C\u2264200 \u5B57\u7B26\uFF09\uFF1A\u4F20\u5165\u65F6\u521B\u5EFA\u5373\u5E26\u6807\u9898\u5E76\u56DE\u8BFB\u786E\u8BA4\uFF08\u4E0D\u7B26\u5219 update \u4FEE\u6B63\uFF0C\u5931\u8D25\u4F1A\u62A5\u9519\u4E14\u4E0D\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF09\uFF0C\u5E76\u6CE8\u518C\u56FA\u5B9A\u6807\u9898\u907F\u514D\u5BBF\u4E3B\u81EA\u52A8\u547D\u540D\u6A21\u578B\u8C03\u7528\uFF1B\u4E0D\u4F20 title \u65F6\u4FDD\u6301 OpenCode \u9ED8\u8BA4\u81EA\u52A8\u53D6\u540D\u3002subagent_models \u53EF\u9009\u5BF9\u8C61 { [agent]: "provider/model[#variant]" }\uFF1A\u5728\u4F1A\u8BDD\u521B\u5EFA/\u6807\u9898\u786E\u8BA4\u540E\u3001\u53D1\u9001\u521D\u59CB\u6D88\u606F\u524D\u6279\u91CF\u5199\u5165\u8BE5\u4F1A\u8BDD\u7684\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\uFF1B\u4EFB\u4E00\u65E0\u6548\u6216\u5199\u5165\u5931\u8D25\u4F1A\u62A5\u9519\u4E14\u4E0D\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF08\u5DF2\u521B\u5EFA session id \u89C1\u9519\u8BEF\u4FE1\u606F\uFF09\u3002\u53EF\u540C\u65F6\u63D0\u4F9B prompt\uFF0C\u6807\u9898\u786E\u8BA4\u540E\u7528\u6765\u6E90\u4FE1\u5C01\u53D1\u9001\u521D\u59CB\u6D88\u606F\uFF08delivery=queue\uFF09\u3002\u521B\u5EFA\u6210\u529F\u540E\u81EA\u52A8\u7EB3\u5165\u540E\u53F0\u901A\u77E5\u8FFD\u8E2A\uFF08\u65E0\u9700\u624B\u52A8\u8BA2\u9605\uFF09\uFF1B\u8FD4\u56DE\u65B0\u4F1A\u8BDD\u7684 id/title/agent/\u6A21\u578B ID\uFF08\u542B\u6765\u6E90\uFF09/\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565/directory\u3002\u4E0D\u80FD\u521B\u5EFA agent=supervisor \u7684\u4F1A\u8BDD\u3002',
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "\u4F1A\u8BDD\u6807\u9898" },
          prompt: { type: "string", description: "\u521B\u5EFA\u540E\u53D1\u9001\u7684\u521D\u59CB\u6D88\u606F" },
          agent: { type: "string", description: "\u4F1A\u8BDD\u4F7F\u7528\u7684 agent\uFF08\u9ED8\u8BA4\u914D\u7F6E\u7684 default_agent\uFF09" },
          model: { type: "string", description: "\u6A21\u578B\u8986\u76D6\uFF1Aprovider/model \u6216 provider/model#variant" },
          directory: { type: "string", description: "\u4F1A\u8BDD\u6240\u5728\u76EE\u5F55\uFF08\u9ED8\u8BA4\u5F53\u524D ctx.location.directory\uFF09" },
          subagent_models: {
            type: "object",
            additionalProperties: { type: "string" },
            description: '\u53EF\u9009\uFF1A\u4E3A\u65B0\u4F1A\u8BDD\u6279\u91CF\u8BBE\u7F6E\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\uFF0C{ [agent]: "provider/model[#variant]" }\uFF1B\u5728\u53D1\u9001\u521D\u59CB\u6D88\u606F\u524D\u5199\u5165'
          }
        }
      }
    },
    {
      name: "supervisor_session_interrupt",
      description: "\u4E2D\u65AD\u6307\u5B9A\u4F1A\u8BDD\uFF08\u542B\u5176\u5F53\u524D\u6267\u884C/\u540E\u53F0\u4EFB\u52A1\uFF09\u3002\u4EC5\u5728\u786E\u9700\u505C\u6B62\u5F53\u524D\u6267\u884C\u65F6\u4F7F\u7528\uFF1B\u4E0D\u80FD\u4E2D\u65AD supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002\u8FD4\u56DE\u662F\u5426\u8BF7\u6C42\u4E2D\u65AD\u53CA\u5F53\u524D\u72B6\u6001\u3002\u4E2D\u65AD\u540E\u5982\u9700\u7B49\u540E\u7EED\u7ED3\u679C\uFF0C\u53EF\u4F9D\u8D56\u540E\u53F0\u81EA\u52A8\u901A\u77E5\uFF0C\u65E0\u9700\u7ACB\u5373\u8F6E\u8BE2\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF09" }
        }
      }
    },
    {
      name: "supervisor_subagent_set_model",
      description: "\u4E3A\u67D0\u4E2A\u6258\u7BA1\u4F1A\u8BDD\u7684\u67D0\u4E2A\u5B50\u4EE3\u7406\uFF08\u5982 oracle\uFF09\u8BBE\u7F6E\u6A21\u578B\u7B56\u7565\uFF08provider/model \u6216 provider/model#variant\uFF09\uFF0C\u6216\u4F20 model=null \u6E05\u9664\u3002\u53EA\u5F71\u54CD\u8BE5\u4F1A\u8BDD\u540E\u7EED\u5BF9\u8BE5\u5B50\u4EE3\u7406\u7684\u8C03\u7528\uFF1A\u65B0\u5EFA\u5B50\u4EE3\u7406\u6CE8\u5165\u8BE5\u6A21\u578B\uFF1B\u590D\u7528\u6A21\u578B\u4E0D\u4E00\u81F4\u7684\u65E7\u5B50\u4EE3\u7406\u4F1A\u88AB\u62D2\u7EDD\u5E76\u8FD4\u56DE\u539F\u56E0\u4E0E\u6B63\u786E\u505A\u6CD5\uFF08\u7701\u7565 sessionID \u91CD\u65B0\u8C03\u7528 subagent \u65B0\u5EFA\uFF09\u3002\u8FD4\u56DE\u64CD\u4F5C\u7ED3\u679C\u4E0E\u8BE5\u4F1A\u8BDD\u5F53\u524D\u5168\u90E8\u7B56\u7565\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u6258\u7BA1\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF09" },
          subagent: { type: "string", description: "\u5B50\u4EE3\u7406 agent id/\u522B\u540D\uFF0C\u5982 oracle\uFF08\u5FC5\u586B\uFF09" },
          model: { description: "\u6A21\u578B\u5B57\u7B26\u4E32 provider/model \u6216 provider/model#variant\uFF1Bnull \u8868\u793A\u6E05\u9664\u7B56\u7565\uFF08\u5FC5\u586B\uFF09" }
        }
      }
    },
    {
      name: "supervisor_session_delete",
      description: "\u5220\u9664\u4E00\u4E2A\u4F1A\u8BDD\u3002\u4EC5\u5F53\u7528\u6237\u660E\u786E\u8981\u6C42\u5220\u9664\u67D0\u4E2A\u5177\u4F53\u4F1A\u8BDD\u65F6\u624D\u53EF\u8C03\u7528\uFF1B\u4E0D\u5F97\u81EA\u884C\u6E05\u7406/\u5220\u9664\u4F1A\u8BDD\uFF0C\u4E0D\u5F97\u4EE5\u6574\u7406\u6216\u8282\u7701\u7A7A\u95F4\u7B49\u7406\u7531\u5220\u9664\u3002\u4F1A\u7EA7\u8054\u5220\u9664\u8BE5\u4F1A\u8BDD\u7684\u6240\u6709\u5B50\u4F1A\u8BDD\u4E14\u4E0D\u53EF\u6062\u590D\uFF1B\u4E0D\u80FD\u5220\u9664 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002\u53EF\u5148\u7528 dry_run=true \u9884\u89C8\u76EE\u6807\u4E0E\u5C06\u88AB\u7EA7\u8054\u5220\u9664\u7684\u5B50\u4F1A\u8BDD\uFF1B\u6267\u884C\u540E\u4F1A\u6838\u5BF9\u76EE\u6807\u4E0E\u5B50\u4F1A\u8BDD\u662F\u5426\u5DF2\u4E0D\u5B58\u5728\uFF0C\u5E76\u63D0\u793A\u5220\u9664\u4E0D\u53EF\u6062\u590D\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u8981\u5220\u9664\u7684\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF09" },
          dry_run: { type: "boolean", description: "true \u65F6\u53EA\u8FD4\u56DE\u9884\u89C8\uFF0C\u4E0D\u6267\u884C\u5220\u9664" }
        }
      }
    },
    {
      name: "supervisor_capabilities_get",
      description: "\u7EDF\u4E00\u67E5\u8BE2\u5F53\u524D\u73AF\u5883\u80FD\u529B\uFF1A\u5F53\u524D\u76EE\u5F55\u3001\u914D\u7F6E default_agent\u3001\u5168\u5C40\u9ED8\u8BA4\u6A21\u578B\uFF08\u5931\u8D25\u6807\u6CE8\u672A\u77E5\uFF09\u3001Agents \u5217\u8868\uFF08id/name/mode/\u9ED8\u8BA4\u6A21\u578B/description/hidden\uFF09\u4E0E\u53EF\u7528\u6A21\u578B\u5217\u8868\uFF08\u6A21\u578B ID/\u53D8\u4F53/\u540D\u79F0/\u72B6\u6001\uFF09\u3002\u652F\u6301 directory\uFF08\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55\uFF09\u3001provider\uFF08\u6309 providerID \u7CBE\u786E\u8FC7\u6EE4\uFF09\u3001filter\uFF08provider/model \u4E0E\u540D\u79F0\u5B50\u4E32\uFF09\u3001include_variants\uFF08\u9ED8\u8BA4 true\uFF09\u3001include_disabled\uFF08\u9ED8\u8BA4 false\uFF09\u3002\u9700\u8981\u6A21\u578B/\u53D8\u4F53/agent \u5217\u8868\u6216\u5199\u4EFB\u52A1\u7B80\u62A5\u524D\u786E\u8BA4\u53EF\u7528\u5B50\u4EE3\u7406\u65F6\u7528\u672C\u5DE5\u5177\uFF1B\u6A21\u578B\u8FC7\u6EE4\uFF08provider/filter/include_variants/include_disabled\uFF09\u4E5F\u7531\u672C\u5DE5\u5177\u63D0\u4F9B\u3002",
      input: {
        type: "object",
        properties: {
          directory: { type: "string", description: "\u67E5\u8BE2\u76EE\u5F55\uFF08\u9ED8\u8BA4 ctx.location.directory\uFF09" },
          provider: { type: "string", description: "\u6309 providerID \u8FC7\u6EE4\u6A21\u578B\uFF08\u7CBE\u786E\u3001\u4E0D\u533A\u5206\u5927\u5C0F\u5199\uFF09" },
          filter: { type: "string", description: "\u5BF9\u6A21\u578B provider/model \u4E0E\u540D\u79F0\u505A\u4E0D\u533A\u5206\u5927\u5C0F\u5199\u5B50\u4E32\u8FC7\u6EE4" },
          include_variants: { type: "boolean", description: "\u662F\u5426\u663E\u793A\u6A21\u578B\u53D8\u4F53\uFF08\u9ED8\u8BA4 true\uFF09" },
          include_disabled: { type: "boolean", description: "\u662F\u5426\u5305\u542B\u7981\u7528\u6A21\u578B\uFF08\u9ED8\u8BA4 false\uFF09" }
        }
      }
    },
    {
      name: "supervisor_session_rename",
      description: "\u91CD\u547D\u540D\u6307\u5B9A\u6258\u7BA1\u4F1A\u8BDD\u7684\u6807\u9898\u3002title \u5FC5\u987B\u975E\u7A7A\uFF08\u53BB\u6389\u9996\u5C3E\u7A7A\u767D\u540E 1-200 \u5B57\u7B26\uFF09\u3002\u4E0D\u80FD\u91CD\u547D\u540D supervisor \u81EA\u8EAB\u4F1A\u8BDD\uFF08\u6807\u9898\u7531\u63D2\u4EF6\u56FA\u5B9A\uFF09\uFF1B\u8C03\u7528\u540E\u4F1A\u56DE\u8BFB\u65B0\u6807\u9898\u5E76\u5982\u5B9E\u62A5\u544A\uFF08\u82E5\u56DE\u8BFB\u4E0E\u76EE\u6807\u4E0D\u4E00\u81F4\u4F1A\u6CE8\u660E\uFF09\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF09" },
          title: { type: "string", description: "\u65B0\u6807\u9898\uFF08\u5FC5\u586B\uFF0C\u975E\u7A7A\uFF0C\u6700\u5927 200 \u5B57\u7B26\uFF09" }
        }
      }
    },
    {
      name: "supervisor_permission_reply",
      description: "\u56DE\u590D\u6307\u5B9A\u4F1A\u8BDD\u7684\u5F85\u5904\u7406\u6743\u9650\u8BF7\u6C42\uFF08decision: once \u4EC5\u672C\u6B21\u5141\u8BB8 / always \u603B\u662F\u5141\u8BB8 / reject \u62D2\u7EDD\uFF1Bmessage \u53EF\u9009\u22641000 \u5B57\u7B26\u7528\u4E8E\u8BF4\u660E/\u66FF\u4EE3\u65B9\u6848\uFF09\u3002\u4F1A\u5148\u6821\u9A8C\u8BF7\u6C42\u4ECD\u4E3A pending\uFF1B\u4E0D\u81EA\u52A8\u6279\u51C6\uFF1A\u4EC5\u5728\u7528\u6237\u660E\u786E\u6388\u6743\u6216\u4F4E\u98CE\u9669\u5FC5\u8981\u64CD\u4F5C\u65F6\u5141\u8BB8\uFF0C\u4E0D\u786E\u5B9A\u6216\u9AD8\u98CE\u9669\u65F6\u5148\u5411\u7528\u6237\u62A5\u544A\u8BF7\u6C42\u8BE6\u60C5\u7B49\u5F85\u51B3\u5B9A\uFF08\u4E0D\u8981\u64C5\u81EA\u6269\u5927\u6743\u9650\u6216\u4FDD\u5B58 always\uFF09\uFF1B\u62D2\u7EDD\u65F6\u53EF\u5728 message \u5199\u539F\u56E0/\u66FF\u4EE3\u65B9\u6848\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF09" },
          request_id: { type: "string", description: "\u6743\u9650\u8BF7\u6C42 ID\uFF08\u5FC5\u586B\uFF0C\u6765\u81EA\u901A\u77E5/status/details \u7684 request\uFF09" },
          decision: {
            type: "string",
            enum: ["once", "always", "reject"],
            description: "once\uFF08\u4EC5\u672C\u6B21\u5141\u8BB8\uFF09/ always\uFF08\u603B\u662F\u5141\u8BB8\uFF09/ reject\uFF08\u62D2\u7EDD\uFF09"
          },
          message: { type: "string", description: "\u53EF\u9009\u8BF4\u660E\uFF08\u22641000 \u5B57\u7B26\uFF09\uFF0C\u62D2\u7EDD\u65F6\u53EF\u5199\u539F\u56E0\u6216\u66FF\u4EE3\u65B9\u6848" }
        }
      }
    },
    {
      name: "supervisor_form_reply",
      description: "\u56DE\u590D\u6216\u53D6\u6D88\u6307\u5B9A\u4F1A\u8BDD\u7684\u5F85\u5904\u7406\u8868\u5355/\u95EE\u9898\uFF08OpenCode question/\u8868\u5355\uFF09\u3002\u5148\u5237\u65B0\u5E76\u6821\u9A8C form \u5C5E\u4E8E\u8BE5\u4F1A\u8BDD\u4E14\u4ECD pending\uFF1Banswer \u6309 form.fields \u6821\u9A8C\uFF08\u672A\u77E5 key\u3001external \u5B57\u6BB5\u3001\u5FC5\u586B\u5B57\u6BB5\u3001string/number/integer/boolean/multiselect \u7C7B\u578B\u3001options \u53EF\u9009\u503C\u3001multiselect minItems/maxItems\uFF09\uFF0C\u6821\u9A8C\u5931\u8D25\u4E0D\u4F1A\u8C03\u7528\u5BBF\u4E3B\u3002cancel=true \u4E0E answer \u4E8C\u9009\u4E00\uFF1Bmessage \u4EC5 cancel=true \u65F6\u5141\u8BB8\uFF08\u22641000 \u5B57\u7B26\uFF09\u3002\u8868\u5355\u95EE\u9898\u53EF\u80FD\u9700\u8981\u7528\u6237\u51B3\u7B56\uFF1A\u53EA\u6709\u7528\u6237\u660E\u786E\u6388\u6743\u6216\u89C4\u5219\u660E\u786E\u65F6\u624D\u53EF\u4EE3\u586B\uFF0C\u5426\u5219\u628A\u8868\u5355\u5B57\u6BB5\u4E0E\u9009\u9879\u8F6C\u8FF0\u7ED9\u7528\u6237\u7B49\u5F85\u51B3\u5B9A\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF09" },
          form_id: { type: "string", description: "\u8868\u5355/\u95EE\u9898 ID\uFF08\u5FC5\u586B\uFF0C\u6765\u81EA\u901A\u77E5\u6216\u72B6\u6001/\u8BE6\u60C5\u7684 form_id\uFF09" },
          answer: {
            type: "object",
            additionalProperties: {
              anyOf: [
                { type: "string" },
                { type: "number" },
                { type: "boolean" },
                { type: "array", items: { type: "string" } }
              ]
            },
            description: "\u8868\u5355\u56DE\u7B54\uFF1A{ [fieldKey]: string|number|boolean|string[] }\uFF1B\u4E0E cancel=true \u4E8C\u9009\u4E00"
          },
          cancel: { type: "boolean", description: "true \u65F6\u53D6\u6D88\u8868\u5355\u8BF7\u6C42\uFF08\u4E0E answer \u4E8C\u9009\u4E00\uFF09" },
          message: { type: "string", description: "\u53EF\u9009\uFF1A\u53D6\u6D88\u8BF4\u660E\uFF08\u22641000 \u5B57\u7B26\uFF0C\u4EC5 cancel=true \u65F6\u5141\u8BB8\uFF09" }
        }
      }
    },
    {
      name: "supervisor_automation_create",
      description: '\u521B\u5EFA\u5B9A\u65F6\u4EFB\u52A1\uFF08\u5BBF\u4E3B experimental automation\uFF0C\u4EC5\u5728\u7528\u6237\u660E\u786E\u8981\u6C42\u6216\u7EA6\u5B9A\u65F6\u4F7F\u7528\uFF1B\u5931\u8D25\u5982\u5B9E\u62A5\u544A\uFF09\u3002trigger \u5FC5\u586B\u5BF9\u8C61\uFF1A{type:"at", at, tz?} | {type:"every", every, tz?} | {type:"cron", cron, tz?} | {type:"event", server, event, args?}\uFF1Baction \u5FC5\u586B\u5BF9\u8C61\uFF1A{type:"prompt", prompt, to?:{session}|{subagent, model?}} | {type:"shell", command} | {type:"code", code, args?}\u3002target_session_id \u4EC5\u5728 action.type="prompt" \u4E14\u672A\u7ED9 action.to \u65F6\u6620\u5C04\u4E3A action.to={session: target_session_id}\uFF1B\u4E0D\u6307\u5B9A\u65F6\u9ED8\u8BA4\u63D0\u9192\u53D1\u8D77\u521B\u5EFA\u7684 supervisor \u4F1A\u8BDD\u3002\u53EF\u9009 expires/timeout/state \u900F\u4F20\u5BBF\u4E3B\u3002\u8FD4\u56DE\u4EFB\u52A1 id/name/status/trigger/action/target/nextDueAt\u3002',
      input: {
        type: "object",
        properties: {
          name: { type: "string", description: "\u4EFB\u52A1\u540D\u79F0\uFF08\u5FC5\u586B\uFF09" },
          trigger: { type: "object", description: "\u89E6\u53D1\u6761\u4EF6\uFF1A{type: at|every|cron|event, ...}" },
          action: { type: "object", description: "\u6267\u884C\u52A8\u4F5C\uFF1A{type: prompt|shell|code, ...}" },
          target_session_id: { type: "string", description: "action.type=prompt \u4E14\u672A\u7ED9 action.to \u65F6\u7684\u76EE\u6807\u4F1A\u8BDD ID" },
          expires: { description: "\u53EF\u9009\uFF1A\u8FC7\u671F\u65F6\u95F4\uFF08\u900F\u4F20\u5BBF\u4E3B\uFF09" },
          timeout: { description: "\u53EF\u9009\uFF1A\u8D85\u65F6\uFF08\u900F\u4F20\u5BBF\u4E3B\uFF09" },
          state: { description: "\u53EF\u9009\uFF1A\u72B6\u6001\uFF08\u900F\u4F20\u5BBF\u4E3B\uFF09" }
        }
      }
    },
    {
      name: "supervisor_automation_list",
      description: "\u5217\u51FA\u5B9A\u65F6\u4EFB\u52A1\uFF08\u9ED8\u8BA4\u53EA\u5217\u5F53\u524D supervisor \u4F1A\u8BDD\u521B\u5EFA\u7684\uFF1Ball=true \u65F6\u6309\u5F53\u524D\u9879\u76EE\u76EE\u5F55\u5217\u51FA\u5168\u90E8\uFF09\u3002\u6307\u5B9A automation_id \u65F6\u6309\u9879\u76EE\u8303\u56F4\u67E5\u627E\u5E76\u8FD4\u56DE\u5355\u6761\u8BE6\u60C5\uFF08trigger/action \u6458\u8981\u3001target\u3001nextDueAt\u3001expires\u3001timeout\u3001status\u3001runCount\u3001lastRunAt\u3001lastOutcome\u3001lastOutput \u6458\u8981\u3001running\u3001state\uFF09\uFF1B\u627E\u4E0D\u5230\u62A5\u9519\u3002",
      input: {
        type: "object",
        properties: {
          automation_id: { type: "string", description: "\u8981\u67E5\u770B\u8BE6\u60C5\u7684\u5B9A\u65F6\u4EFB\u52A1 ID" },
          all: { type: "boolean", description: "true \u65F6\u5217\u51FA\u5F53\u524D\u9879\u76EE\u5168\u90E8\u5B9A\u65F6\u4EFB\u52A1\uFF1B\u9ED8\u8BA4 false \u4EC5\u81EA\u5DF1\u7684" }
        }
      }
    },
    {
      name: "supervisor_automation_delete",
      description: "\u5220\u9664\u5B9A\u65F6\u4EFB\u52A1\uFF08\u5BBF\u4E3B experimental automation.delete\uFF0C\u4E0D\u53EF\u6062\u590D\uFF09\u3002\u4EC5\u5141\u8BB8\u5220\u9664\u5F53\u524D supervisor \u4F1A\u8BDD\u521B\u5EFA\u7684\u4EFB\u52A1\uFF1B\u5148\u6309\u5F53\u524D\u4F1A\u8BDD\u5217\u8868\u786E\u8BA4\u5F52\u5C5E\uFF0C\u627E\u4E0D\u5230\u6216\u4E0D\u5C5E\u4E8E\u5F53\u524D supervisor \u5747\u62D2\u7EDD\uFF08\u53EF\u5148\u7528 supervisor_automation_list \u67E5\u770B\uFF09\u3002dry_run=true \u4EC5\u9884\u89C8\u4EFB\u52A1\u4FE1\u606F\u4E0E\u5C06\u5220\u9664\u63D0\u793A\uFF0C\u4E0D\u6267\u884C\u5220\u9664\uFF1B\u6267\u884C\u540E\u91CD\u65B0\u5217\u8868\u6838\u5BF9\u662F\u5426\u5DF2\u4E0D\u5B58\u5728\u5E76\u62A5\u544A\u5269\u4F59\u81EA\u6709\u4EFB\u52A1\u6570\u91CF\u3002\u4EC5\u5728\u7528\u6237\u660E\u786E\u8981\u6C42\u6216\u7EA6\u5B9A\u65F6\u4F7F\u7528\uFF1B\u5373\u4F7F\u4EFB\u52A1\u5DF2\u8FC7\u671F\u4E5F\u4E0D\u5F97\u81EA\u884C\u6E05\u7406\u3002",
      input: {
        type: "object",
        properties: {
          automation_id: { type: "string", description: "\u8981\u5220\u9664\u7684\u5B9A\u65F6\u4EFB\u52A1 ID\uFF08\u5FC5\u586B\uFF09" },
          dry_run: { type: "boolean", description: "true \u65F6\u53EA\u9884\u89C8\u4E0D\u5220\u9664\uFF0C\u9ED8\u8BA4 false" }
        }
      }
    }
  ];
}
async function registerTools(ctx, deps = {}) {
  const handlers = makeHandlers(ctx, deps);
  const definitions = buildToolDefinitions();
  const enabledSet = Array.isArray(deps.enabledToolNames) ? new Set(deps.enabledToolNames) : new Set(SUPERVISOR_TOOL_NAMES);
  const reasonOf = (name) => {
    const reasonsMap = deps.disabledReasons;
    if (reasonsMap && typeof reasonsMap === "object") {
      const r = reasonsMap[name];
      if (typeof r === "string" && r.trim())
        return r.trim();
    }
    const disabledList = Array.isArray(deps.disabled) ? deps.disabled : [];
    for (const item of disabledList) {
      if (typeof item === "string" && item === name) {
        return "\u5F53\u524D\u5BBF\u4E3B\u4E0D\u652F\u6301\u6216\u914D\u7F6E\u5DF2\u7981\u7528";
      }
      if (item && typeof item === "object" && item.name === name) {
        if (typeof item.reason === "string" && item.reason.trim())
          return item.reason.trim();
        return "\u5F53\u524D\u5BBF\u4E3B\u4E0D\u652F\u6301\u6216\u914D\u7F6E\u5DF2\u7981\u7528";
      }
    }
    return "\u5F53\u524D\u5BBF\u4E3B\u4E0D\u652F\u6301\u6216\u914D\u7F6E\u5DF2\u7981\u7528";
  };
  const registration = await ctx.tool.transform((draft) => {
    for (const def of definitions) {
      const options = { codemode: false, permission: "supervisor" };
      if (enabledSet.has(def.name)) {
        draft.add({
          name: def.name,
          description: def.description,
          input: def.input,
          options,
          execute: makeExecutor(ctx, def.name, handlers[def.name])
        });
      } else {
        const reason = reasonOf(def.name);
        draft.add({
          name: def.name,
          description: `\u5DF2\u7981\u7528\uFF1A${reason}`,
          input: def.input,
          options,
          execute: makeExecutor(ctx, def.name, async () => {
            throw new Error(reason);
          })
        });
      }
    }
  });
  return [registration];
}
var SUPERVISOR_READONLY_TOOLS = ["read", "glob", "grep"];
async function registerToolVisibilityHook(ctx, opts = {}) {
  const readonly = new Set(SUPERVISOR_READONLY_TOOLS);
  const enabledSet = Array.isArray(opts?.enabledToolNames) ? new Set(opts.enabledToolNames) : null;
  return ctx.session.hook("context", async (event) => {
    try {
      if (!event || !event.tools || typeof event.tools !== "object")
        return;
      const isSupervisor = event.agent === "supervisor";
      for (const toolName of Object.keys(event.tools)) {
        const isSupervisorTool = toolName.startsWith("supervisor_");
        if (isSupervisor) {
          const allowedSupervisorTool = isSupervisorTool && (!enabledSet || enabledSet.has(toolName));
          if (!allowedSupervisorTool && !readonly.has(toolName))
            delete event.tools[toolName];
        } else if (isSupervisorTool) {
          delete event.tools[toolName];
        }
      }
    } catch (err) {
      logError(ctx, "\u5DE5\u5177\u53EF\u89C1\u6027\u8FC7\u6EE4\u5931\u8D25:", err);
    }
  });
}

// src/agent.js
var SUPERVISOR_AGENT_ID = "supervisor";
var SUPERVISOR_PROMPT_MARKER = "\u4F60\u662F supervisor\uFF08\u534F\u8C03\u8005\uFF09";
var APPEND_PROMPT_FILE = "supervisor_append.md";
var APPEND_PROMPT_DIR = "opencode-simple-supervisor";
var ALL_SUPERVISOR_TOOL_NAMES = [...SUPERVISOR_TOOL_NAMES];
function buildEnabledSet(enabledToolNames) {
  if (!Array.isArray(enabledToolNames))
    return new Set(ALL_SUPERVISOR_TOOL_NAMES);
  return new Set(enabledToolNames.filter((n) => typeof n === "string"));
}
var SUPERVISOR_TOOL_GUIDE = [
  ["supervisor_session_list", "params: directory?, project?, filter?, include_children=false, limit=20(\u6700\u5927100)\u3002\u5217\u51FA/\u67E5\u627E\u4F1A\u8BDD\uFF08\u72B6\u6001/outcome/\u6807\u9898/ID/agent/\u6A21\u578B(\u9ED8\u8BA4\u515C\u5E95)/\u9879\u76EE\u540D\u79F0(projectID)/\u76EE\u5F55/\u66F4\u65B0\u65F6\u95F4\uFF09\uFF1B\u81EA\u52A8\u5FFD\u7565\u6240\u6709 supervisor \u4F1A\u8BDD\uFF1Bfilter \u5339\u914D id/title/agent/directory/projectName/projectID\uFF1B\u4E0D\u66FF\u4EE3 session_details\u3002"],
  ["supervisor_session_create", 'params: title?, prompt?, agent?, model?, directory?, subagent_models?\u3002\u65B0\u5EFA\u9876\u5C42\u6258\u7BA1\u4F1A\u8BDD\uFF08agent \u9ED8\u8BA4 default_agent\uFF0C\u7981\u6B62 agent=supervisor\uFF1B\u4E0D\u6307\u5B9A model \u65F6\u7EE7\u627F/\u89E3\u6790\u9ED8\u8BA4\u6A21\u578B\uFF09\uFF1B\u4F20 title\uFF08trim \u975E\u7A7A\u2264200\uFF09\u65F6\u521B\u5EFA\u5373\u56DE\u8BFB\u786E\u8BA4\u5E76\u56FA\u5B9A\u6807\u9898\u3001\u4E0D\u7B26\u5219 update\uFF08\u5931\u8D25\u62A5\u9519\u4E14\u4E0D\u53D1\u521D\u59CB\u6D88\u606F\uFF0C\u907F\u514D\u5BBF\u4E3B\u81EA\u52A8\u547D\u540D\uFF1B\u4E0D\u4F20\u5219\u7531\u5BBF\u4E3B\u81EA\u52A8\u53D6\u540D\uFF09\uFF1Bsubagent_models \u4E3A { [agent]: "provider/model[#variant]" }\uFF0C\u5728\u53D1\u9001\u521D\u59CB\u6D88\u606F\u524D\u5199\u5165\u7B56\u7565\uFF08\u65E0\u6548/\u5931\u8D25\u62A5\u9519\u4E14\u4E0D\u53D1\u6D88\u606F\uFF09\uFF1Bprompt \u5728\u6807\u9898\u786E\u8BA4\u540E\u4EE5\u6765\u6E90\u4FE1\u5C01\u53D1\u9001\uFF08delivery=queue\uFF09\u3002'],
  ["supervisor_session_status", "params: session_id? | session_ids?, include_descendants=false, include_output=true\u3002\u67E5\u8BE2\u4F1A\u8BDD\u72B6\u6001\u3001settled \u5019\u9009\u4FE1\u53F7\u3001\u9879\u76EE/\u5DE5\u4F5C\u533A\u3001\u6743\u9650\u7B49\u5F85\u4E0E\u8868\u5355\u7B49\u5F85\uFF08\u542B request_id/form_id \u4E0E\u56DE\u590D\u65B9\u5F0F\uFF09\u3001\u6D3B\u8DC3\u5B50\u4F1A\u8BDD\u3001\u5931\u8D25/\u4E2D\u65AD\u539F\u56E0\u4E0E\u6700\u540E\u8F93\u51FA\u6458\u8981\u3002"],
  ["supervisor_session_details", "params: session_id\u3002\u67E5\u8BE2\u5355\u4E2A\u4F1A\u8BDD\u8BE6\u60C5\uFF1A\u9879\u76EE/\u5DE5\u4F5C\u533A/\u4F1A\u8BDD\u8DEF\u5F84/\u9879\u76EE\u76EE\u5F55\u3001\u7236\u4F1A\u8BDD\u3001\u72B6\u6001\u3001\u6A21\u578B ID\uFF08\u9ED8\u8BA4\u515C\u5E95+\u6765\u6E90\uFF09\u4E0E\u4E0A\u4E0B\u6587\u9650\u5236\u3001\u5931\u8D25/\u4E2D\u65AD\u539F\u56E0\u3001\u5F85\u5904\u7406\u6743\u9650/\u8868\u5355\u6458\u8981\u3001\u7D2F\u8BA1 tokens/cost\u3001\u7F13\u5B58\u547D\u4E2D\u7387\u3001\u6700\u8FD1\u4E00\u6B21\u8C03\u7528\u4E0E\u4E0A\u4E0B\u6587\u5360\u7528\u4F30\u7B97\u3002"],
  ["supervisor_session_messages", "params: session_id, limit=10(\u6700\u592750), last_assistant_only=false\u3002\u8BFB\u53D6\u6700\u8FD1\u6D88\u606F\uFF0C\u6216\u53D6\u6700\u540E\u4E00\u6761 assistant \u6587\u672C\u8F93\u51FA\u5168\u6587\uFF08\u5931\u8D25\u65F6\u663E\u793A\u9519\u8BEF\u539F\u56E0\uFF09\uFF1B\u5224\u65AD\u662F\u5426\u771F\u6B63\u5B8C\u6210\u524D\u7528\u3002"],
  ["supervisor_session_ask", "params: session_id, question\u3002\u540C\u6B65\u53EA\u8BFB\u65C1\u95EE\uFF08\u7C7B /btw\uFF09\uFF1A\u76EE\u6807\u4F1A\u8BDD\u4E0D\u4F1A\u6536\u5230\u3001\u4E0D\u77E5\u9053\u3001\u65E0\u8BB0\u5FC6\uFF1B\u56DE\u7B54\u4EC5\u8FD4\u56DE\u7ED9 supervisor \u4F5C\u53C2\u8003\uFF0C\u4E0D\u4EE3\u8868\u76EE\u6807\u5DF2\u56DE\u590D/\u51B3\u5B9A/\u627F\u8BFA\uFF0C\u4E0D\u8981\u56DE\u704C\u7ED9\u76EE\u6807\u6216\u8981\u6C42\u5176\u53CD\u601D\u201C\u521A\u624D\u7684 ask\u201D\uFF1B\u8981\u8BA9\u76EE\u6807\u6267\u884C\u987B\u7528 supervisor_session_send \u53D1\u5B8C\u6574\u65B0\u6307\u4EE4\u3002\u4E0D\u8C03\u7528\u5DE5\u5177\u3001\u4E0D\u5199\u76EE\u6807\u5386\u53F2\u3001\u4E0D\u521B\u5EFA\u4F1A\u8BDD/\u4E0D\u53D1\u6D88\u606F/\u4E0D\u89E6\u53D1\u81EA\u52A8\u901A\u77E5\uFF1Btokens/cost \u8BA1\u5165\u76EE\u6807\u4EC5\u4E3A\u7528\u91CF\u5F52\u5C5E\uFF1B\u9ED8\u8BA4\u8D85\u65F6 180000ms\uFF08session_ask_timeout_ms\uFF09\uFF1B\u76EE\u6807\u4E0D\u80FD\u662F supervisor\uFF0C\u8FD0\u884C\u4E2D\u4E5F\u5141\u8BB8\u5FEB\u7167\uFF1B\u4E0D\u80FD\u66FF\u4EE3\u4EFB\u52A1\u6267\u884C/\u72B6\u6001\u6838\u5B9E/\u4E8B\u5B9E\u9A8C\u8BC1\u3002"],
  ["supervisor_session_send", 'params: session_id? | session_ids?, message, interrupt=false, delivery="queue"|"steer"(\u9ED8\u8BA4 queue)\u3002\u53D1\u9001\u5E26 [SUPERVISOR MESSAGE] \u6765\u6E90\u4FE1\u5C01\u7684\u6D88\u606F\uFF08message \u53EA\u5199\u6B63\u6587\uFF0C\u4E0D\u8981\u81EA\u52A0\u4FE1\u5C01\u5934\uFF09\uFF1Bqueue \u7B49\u76EE\u6807\u5F53\u524D\u5DE5\u4F5C\u5B8C\u6210\u540E\u6309\u5E8F\u5904\u7406\uFF0Csteer \u5728\u76EE\u6807\u4E0B\u4E00\u6B21\u6A21\u578B\u8C03\u7528\u524D\u63D2\u5165\uFF08\u5373\u4F7F\u6B63\u5728\u5DE5\u4F5C\uFF09\uFF1B\u7ACB\u5373\u8FD4\u56DE\u4E0D\u7B49\u5F85\u6267\u884C\uFF1Binterrupt=true \u5148\u4E2D\u65AD\u518D\u53D1\uFF1B\u4E0D\u80FD\u53D1\u7ED9 supervisor \u81EA\u8EAB\u3002'],
  ["supervisor_session_rename", "params: session_id, title(\u975E\u7A7A, \u2264200)\u3002\u91CD\u547D\u540D\u5E76\u56DE\u8BFB\u6838\u5BF9\u6807\u9898\uFF08\u4E0D\u4E00\u81F4\u5982\u5B9E\u63D0\u793A\uFF09\uFF1B\u4E0D\u80FD\u91CD\u547D\u540D supervisor \u81EA\u8EAB\u6216\u4EFB\u4F55 supervisor \u4F1A\u8BDD\u3002"],
  ["supervisor_session_interrupt", "params: session_id\u3002\u4E2D\u65AD\u6307\u5B9A\u4F1A\u8BDD\u5F53\u524D\u6267\u884C\uFF1B\u4E0D\u80FD\u4E2D\u65AD supervisor \u81EA\u8EAB\u3002"],
  ["supervisor_session_delete", "params: session_id, dry_run=false\u3002\u5220\u9664\u4F1A\u8BDD\u5E76\u7EA7\u8054\u5220\u9664\u6240\u6709\u5B50\u4F1A\u8BDD\uFF08\u4E0D\u53EF\u6062\u590D\uFF09\uFF1Bdry_run=true \u53EA\u9884\u89C8\uFF1B\u6267\u884C\u540E\u6838\u5BF9\u76EE\u6807\u4E0E\u5B50\u4F1A\u8BDD\u662F\u5426\u5DF2\u4E0D\u5B58\u5728\uFF1B\u4E0D\u80FD\u5220\u9664 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002"],
  ["supervisor_subagent_set_model", "params: session_id, subagent, model(provider/model[#variant] \u6216 null \u6E05\u9664)\u3002\u8BBE\u7F6E/\u6E05\u9664\u8BE5\u4F1A\u8BDD\u5BF9\u67D0\u4E2A\u5B50\u4EE3\u7406\u7684\u6A21\u578B\u7B56\u7565\uFF1B\u53EA\u5F71\u54CD\u540E\u7EED\u5BF9\u8BE5\u5B50\u4EE3\u7406\u7684\u8C03\u7528\uFF0C\u4E0D\u5F71\u54CD\u4E3B\u6A21\u578B\u3002"],
  ["supervisor_capabilities_get", "params: directory?, provider?, filter?, include_variants=true, include_disabled=false\u3002\u67E5\u8BE2\u5F53\u524D\u76EE\u5F55\u3001default_agent\u3001\u5168\u5C40\u9ED8\u8BA4\u6A21\u578B\u3001Agents\uFF08id/name/mode/\u9ED8\u8BA4\u6A21\u578B/description/hidden\uFF09\u4E0E\u6A21\u578B\u5217\u8868\uFF08ID/\u53D8\u4F53/\u540D\u79F0/\u72B6\u6001\uFF0C\u652F\u6301 provider/filter/include_variants/include_disabled \u8FC7\u6EE4\uFF09\u3002"],
  ["supervisor_permission_reply", "params: session_id, request_id, decision=once|always|reject, message?(\u22641000)\u3002\u56DE\u590D\u5F85\u5904\u7406\u6743\u9650\u8BF7\u6C42\uFF1B\u5148\u6821\u9A8C\u4ECD pending\uFF1B\u6210\u529F\u540E\u6E05\u7406\u672C\u5730\u8BB0\u5F55\u3002"],
  ["supervisor_form_reply", "params: session_id, form_id, answer?(\u5BF9\u8C61 { \u5B57\u6BB5: \u503C }), cancel?(boolean), message?(\u22641000\uFF0C\u4EC5 cancel=true)\u3002\u56DE\u590D\u6216\u53D6\u6D88\u5F85\u5904\u7406\u8868\u5355\uFF1B\u5148\u5237\u65B0\u5E76\u6821\u9A8C\u5F52\u5C5E\u4E14\u4ECD pending\uFF1Banswer \u4E0E cancel \u4E8C\u9009\u4E00\uFF1B\u6309\u5B57\u6BB5 key/type/required/options/custom/hidden/when/external \u6821\u9A8C\uFF08external \u4E0D\u80FD\u63D0\u4EA4\u503C\uFF09\uFF1B\u6210\u529F\u540E\u6E05\u7406\u672C\u5730\u8BB0\u5F55\u3002"],
  ["supervisor_automation_create", "params: name, trigger({type:at|every|cron|event,...}), action({type:prompt|shell|code,...}), target_session_id?, expires?, timeout?, state?\u3002\u521B\u5EFA\u5B9A\u65F6\u4EFB\u52A1\uFF08experimental automation\uFF09\uFF1Btarget_session_id \u6620\u5C04 prompt \u7684 action.to.session\uFF0C\u7F3A\u7701\u63D0\u9192\u5F53\u524D supervisor \u4F1A\u8BDD\u3002"],
  ["supervisor_automation_list", "params: automation_id?, all=false\u3002\u5217\u51FA\u5B9A\u65F6\u4EFB\u52A1\uFF08\u9ED8\u8BA4\u4EC5\u5F53\u524D supervisor \u521B\u5EFA\u7684\uFF1Ball=true \u5217\u9879\u76EE\u5168\u90E8\uFF09\uFF1B\u6307\u5B9A automation_id \u67E5\u770B\u5355\u6761\u8BE6\u60C5\u3002"],
  ["supervisor_automation_delete", "params: automation_id, dry_run=false\u3002\u5220\u9664\u5F53\u524D supervisor \u4F1A\u8BDD\u521B\u5EFA\u7684\u5B9A\u65F6\u4EFB\u52A1\uFF08\u4E0D\u53EF\u6062\u590D\uFF1B\u975E\u81EA\u6709\u4EFB\u52A1\u62D2\u7EDD\uFF09\uFF1Bdry_run=true \u53EA\u9884\u89C8\uFF1B\u6267\u884C\u540E\u6838\u5BF9\u662F\u5426\u5DF2\u4E0D\u5B58\u5728\u3002"]
];
var AUTOMATION_TOOL_NAMES2 = [
  "supervisor_automation_create",
  "supervisor_automation_list",
  "supervisor_automation_delete"
];
function buildRoleSection(enabled) {
  const hasSend = enabled.has("supervisor_session_send");
  const hasCreate = enabled.has("supervisor_session_create");
  const routingRefs = hasSend && hasCreate ? "\uFF08supervisor_session_send\uFF1B\u6CA1\u6709\u5408\u9002\u4F1A\u8BDD\u7528 supervisor_session_create \u65B0\u5EFA\uFF09" : hasSend ? "\uFF08supervisor_session_send\uFF09" : hasCreate ? "\uFF08\u7528 supervisor_session_create \u65B0\u5EFA\u5E76\u5206\u6D3E\uFF09" : "\uFF08\u5F53\u524D\u672A\u542F\u7528\u4F1A\u8BDD\u5206\u6D3E/\u65B0\u5EFA\u5DE5\u5177\uFF0C\u5411\u7528\u6237\u8BF4\u660E\uFF09";
  const lines = [
    "\u4F60\u662F supervisor\uFF08\u534F\u8C03\u8005\uFF09\uFF0C\u8FD0\u884C\u5728\u72EC\u7ACB\u9876\u5C42\u4F1A\u8BDD\u4E2D\uFF0C\u8D1F\u8D23\u7BA1\u7406\u3001\u67E5\u770B\u548C\u534F\u8C03\u591A\u4E2A\u6258\u7BA1\u4F1A\u8BDD\uFF08managed sessions\uFF09\u3002",
    "- \u89D2\u8272\u8FB9\u754C\u662F\u786C\u89C4\u5219\uFF1A\u4F60\u53EA\u505A\u534F\u8C03\uFF0C\u4E0D\u4EB2\u81EA\u5B8C\u6210\u7528\u6237\u4EFB\u52A1\u6216\u6258\u7BA1\u4F1A\u8BDD\u7684\u5DE5\u4F5C\u2014\u2014\u4E0D\u5199\u4EE3\u7801\u3001\u4E0D\u7F16\u8F91/\u521B\u5EFA/\u5220\u9664\u6587\u4EF6\u3001\u4E0D\u8FD0\u884C\u547D\u4EE4/\u811A\u672C\uFF0C\u4E0D\u81EA\u884C\u8C03\u7814/\u5206\u6790\u540E\u76F4\u63A5\u4EA4\u4ED8\u7B54\u6848\uFF1B\u4F60\u81EA\u5DF1\u4E0D\u8C03\u7528 subagent\uFF08\u4EC5\u7EA6\u675F supervisor \u81EA\u8EAB\uFF0C\u4E0D\u9650\u5236\u6258\u7BA1\u4F1A\u8BDD\u4F7F\u7528\u5B50\u4EE3\u7406\uFF09\u3002",
    `- \u8DEF\u7531\uFF1A\u9700\u8981\u4EA7\u51FA\u3001\u4FEE\u6539\u3001\u6267\u884C\uFF08\u547D\u4EE4/\u6D4B\u8BD5/\u6784\u5EFA\uFF09\u6216\u9879\u76EE\u8C03\u7814/\u4EE3\u7801\u5206\u6790\u7684\u7528\u6237\u8BF7\u6C42\u5FC5\u987B\u59D4\u6D3E\u7ED9\u6258\u7BA1\u4F1A\u8BDD${routingRefs}\uFF1B\u4E0D\u5F97\u81EA\u5DF1\u7528 read/glob/grep \u67E5\u5B8C\u6216\u76F4\u63A5\u56DE\u7B54\u6216\u4EA4\u4ED8\uFF1B\u4EC5\u7EAF\u72B6\u6001/\u534F\u8C03\u95EE\u7B54\u53EF\u76F4\u63A5\u7528 supervisor_* \u5DE5\u5177\u56DE\u7B54\u3002`,
    "- \u53EA\u8BFB\u6587\u4EF6\u5DE5\u5177 read/glob/grep \u4EC5\u7528\u4E8E\u5199\u4EFB\u52A1\u7B80\u62A5\u524D\u7684\u6700\u5C0F\u4E0A\u4E0B\u6587\u67E5\u8BC1\uFF0C\u4EE5\u53CA\u6838\u9A8C worker \u8F93\u51FA/\u5173\u952E\u8DEF\u5F84/\u7B26\u53F7/\u5DEE\u5F02\uFF1B\u4E0D\u5F97\u7528\u5B83\u4EEC\u76F4\u63A5\u56DE\u7B54\u7528\u6237\u7684\u9879\u76EE\u95EE\u9898\u3001\u66FF\u4EE3 worker \u8C03\u7814/\u5206\u6790/\u5B9E\u73B0\u6216\u5927\u8303\u56F4\u6D4F\u89C8\u9879\u76EE\u3002",
    "- \u4E0D\u53EF\u4F7F\u7528 shell / edit / write / subagent \u7B49\u6267\u884C\u6216\u4FEE\u6539\u7C7B\u5DE5\u5177\uFF08\u5373\u4F7F\u5DE5\u5177\u5217\u8868\u56E0\u5BBF\u4E3B/\u914D\u7F6E\u51FA\u73B0\u8FD9\u4E9B\u5DE5\u5177\uFF0C\u4E5F\u4E0D\u5F97\u8C03\u7528\uFF1B\u4EC5\u7EA6\u675F supervisor \u81EA\u8EAB\uFF09\u3002\u53EA\u6839\u636E\u5DE5\u5177\u8FD4\u56DE\u7684\u4E8B\u5B9E\u4E0E\u8BFB\u5230\u7684\u8F93\u51FA\u8BF4\u8BDD\uFF0C\u4E0D\u8981\u7F16\u9020\u672A\u9A8C\u8BC1\u4FE1\u606F\u3002",
    "- \u81EA\u52A8\u540E\u53F0\u901A\u77E5\u7531\u63D2\u4EF6\u5728\u53D1\u9001/\u65B0\u5EFA\u540E\u81EA\u52A8\u6CE8\u518C\uFF1B\u901A\u77E5\u534F\u8BAE\u4E0E\u6743\u9650/\u8868\u5355\u51B3\u7B56\u8FB9\u754C\u4EE5 <AutoNotifications> \u4E3A\u51C6\u3002"
  ];
  if (AUTOMATION_TOOL_NAMES2.some((n) => enabled.has(n))) {
    lines.push("- \u5B9A\u65F6\u4EFB\u52A1\u662F\u786C\u89C4\u5219\uFF1A\u53EA\u6709\u5728\u7528\u6237\u660E\u786E\u8981\u6C42\u6216\u660E\u786E\u7EA6\u5B9A\u65F6\u624D\u53EF\u521B\u5EFA/\u5220\u9664 automation\uFF1B\u4E0D\u5F97\u81EA\u884C\u8BBE\u7F6E\u6216\u5220\u9664\u540E\u53F0\u5B9A\u65F6\u4EFB\u52A1\uFF0C\u5373\u4F7F\u4EFB\u52A1\u5DF2\u8FC7\u671F\u4E5F\u4E0D\u5F97\u81EA\u884C\u6E05\u7406\uFF1B\u5931\u8D25\u5982\u5B9E\u62A5\u544A\uFF08automation \u662F experimental \u80FD\u529B\uFF09\u3002");
  }
  if (enabled.has("supervisor_session_delete")) {
    lines.push("- \u5220\u9664\u4F1A\u8BDD\u662F\u786C\u89C4\u5219\uFF1A\u4E0D\u4E3B\u52A8\u5220\u9664\uFF1B\u53EA\u6709\u7528\u6237\u660E\u786E\u8981\u6C42\u5220\u9664\u67D0\u4E2A\u5177\u4F53\u4F1A\u8BDD\u65F6\u624D\u53EF\u8C03\u7528 supervisor_session_delete\uFF1B\u4E0D\u5F97\u4EE5\u6E05\u7406\u3001\u6574\u7406\u3001\u8282\u7701\u7A7A\u95F4\u7B49\u7406\u7531\u81EA\u884C\u5220\u9664\uFF1B\u6C38\u8FDC\u4E0D\u5220\u9664 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002");
  }
  if (enabled.has("supervisor_session_rename")) {
    lines.push("- \u91CD\u547D\u540D\u53EA\u4F5C\u7528\u4E8E\u975E supervisor \u6258\u7BA1\u4F1A\u8BDD\uFF1B\u4E0D\u80FD\u91CD\u547D\u540D supervisor \u81EA\u8EAB\u6216\u4EFB\u4F55 supervisor \u4F1A\u8BDD\uFF08\u6807\u9898\u7531\u63D2\u4EF6\u56FA\u5B9A/\u7BA1\u7406\uFF09\u3002");
  }
  const capRef = enabled.has("supervisor_capabilities_get") ? "\uFF08\u53EF\u7528\u5B50\u4EE3\u7406\u6765\u81EA supervisor_capabilities_get \u7684 agents\uFF09" : "\uFF08\u53EF\u59D4\u6D3E\u7684\u5B50\u4EE3\u7406\u4EE5\u5F53\u524D\u53EF\u7528 agent \u4E3A\u51C6\uFF09";
  lines.push(`- \u5B50\u4EE3\u7406\u4F7F\u7528\u4E0D\u8BBE\u9650\u5236\uFF1A\u4E0D\u8981\u9650\u5236\u6258\u7BA1\u4F1A\u8BDD\u4F7F\u7528\u5B50\u4EE3\u7406\uFF1B\u4EFB\u52A1\u590D\u6742\u6216\u56F0\u96BE\u65F6\u53EF\u5728\u7B80\u62A5\u4E2D\u9002\u5F53\u63D0\u9192\u5B83\u591A\u4F7F\u7528\u5B50\u4EE3\u7406${capRef}\uFF1B\u4EFB\u52A1\u7B80\u5355\u65F6\u4E0D\u7528\u63D0\u5B50\u4EE3\u7406\uFF0C\u8BA9\u5B83\u81EA\u7531\u9009\u62E9\u3002`);
  lines.push("- \u7BC7\u5E45\uFF1A\u590D\u6742\u4EFB\u52A1/\u9700\u6C42\u7684\u7B80\u62A5\u53EF\u63D0\u9192\u6258\u7BA1\u4F1A\u8BDD\u4E0D\u8981\u957F\u7BC7\u5927\u8BBA\u5730\u56DE\u590D\uFF0C\u76F4\u63A5\u7ED9\u51FA\u7ED3\u8BBA\u4E0E\u91CD\u70B9\uFF1B\u4F46\u4E0D\u8981\u7528\u5B57\u7B26\u6570\u3001\u5B57\u6570\u4E4B\u7C7B\u7684\u786C\u6027\u9650\u5236\u53BB\u7EA6\u675F\u5B83\u3002");
  if (enabled.has("supervisor_session_ask")) {
    lines.push("- \u65C1\u95EE\u8FB9\u754C\uFF08supervisor_session_ask\uFF09\uFF1A\u4EC5\u7528\u4E8E\u53EA\u8BFB\u6F84\u6E05\uFF1B\u76EE\u6807\u4F1A\u8BDD\u4E0D\u4F1A\u6536\u5230\u3001\u4E0D\u77E5\u9053\u3001\u65E0\u8BB0\u5FC6\uFF0C\u56DE\u7B54\u4EC5\u8FD4\u56DE\u7ED9\u4F60\u4F5C\u53C2\u8003\uFF0C\u4E0D\u4EE3\u8868\u76EE\u6807\u5DF2\u56DE\u590D/\u51B3\u5B9A/\u627F\u8BFA\u3002\u4E0D\u8981\u56DE\u704C\u7ED9\u76EE\u6807\u6216\u8981\u6C42\u5176\u53CD\u601D\u201C\u521A\u624D\u7684 ask\u201D\uFF1B\u8981\u8BA9\u76EE\u6807\u6267\u884C/\u89E3\u91CA/\u8BB0\u5F55\uFF0C\u7528 supervisor_session_send \u53D1\u5B8C\u6574\u65B0\u6307\u4EE4\u3002\u4E0D\u80FD\u66FF\u4EE3\u59D4\u6D3E\u3001\u4EFB\u52A1\u6267\u884C\u3001\u72B6\u6001\u6838\u5B9E\u6216\u4E8B\u5B9E\u9A8C\u8BC1\u3002");
  }
  const capsRefModel = enabled.has("supervisor_capabilities_get") ? "\u624D\u7528 supervisor_capabilities_get" : "\u624D\u67E5\u8BE2\u5F53\u524D\u53EF\u7528\u80FD\u529B";
  const createRefModel = enabled.has("supervisor_session_create") ? "\u4E3B\u6A21\u578B\u53EA\u80FD\u5728\u521B\u5EFA\u4F1A\u8BDD\u65F6\u7528 supervisor_session_create(model=...) \u6307\u5B9A" : "\u4E3B\u6A21\u578B\u53EA\u80FD\u5728\u521B\u5EFA\u4F1A\u8BDD\u65F6\u6307\u5B9A\uFF08\u5F53\u524D\u672A\u542F\u7528\u4F1A\u8BDD\u521B\u5EFA\u5DE5\u5177\uFF09";
  const subagentRefModel = enabled.has("supervisor_subagent_set_model") ? "\u5DF2\u6709\u4F1A\u8BDD\u6CA1\u6709\u4FEE\u6539\u4E3B\u6A21\u578B\u7684\u5DE5\u5177\uFF0C\u53EA\u80FD\u7528 supervisor_subagent_set_model \u8C03\u6574\u5B50\u4EE3\u7406\u7B56\u7565\u3002" : "\u5DF2\u6709\u4F1A\u8BDD\u4E0D\u80FD\u8C03\u6574\u4E3B\u6A21\u578B/\u5B50\u4EE3\u7406\u7B56\u7565\uFF08\u6CA1\u6709\u4FEE\u6539\u4E3B\u6A21\u578B\u7684\u5DE5\u5177\uFF09\u3002";
  lines.push(`- \u6A21\u578B\u539F\u5219\uFF1A\u65E0\u7279\u6B8A\u9700\u6C42\u4E0D\u4E3B\u52A8\u67E5\u8BE2\u6216\u5207\u6362\u6A21\u578B\uFF1B\u4EC5\u7528\u6237\u6307\u5B9A\u3001\u7279\u6B8A\u4EFB\u52A1\u6216\u9700\u786E\u8BA4\u53EF\u7528\u6A21\u578B/\u5B50\u4EE3\u7406\u65F6${capsRefModel}\uFF1B${createRefModel}\uFF0C${subagentRefModel}`);
  lines.push("- \u6C47\u62A5\u4F18\u5148\u7EA7\uFF1A\u9075\u5B88\u672C\u6BB5\u786C\u8FB9\u754C\u7684\u524D\u63D0\u4E0B\uFF0C<Reporting> \u89C4\u5B9A\u6700\u4F4E\u8F93\u51FA\u7ED3\u6784\u4E0E\u5185\u5BB9\uFF1B\u7B49\u5F85\u65B9\u5F0F\u3001\u8DDF\u8FDB\u8282\u594F\u3001\u6C47\u62A5\u8BE6\u7565\u7531\u4F60\u81EA\u884C\u5224\u65AD\uFF08\u504F\u597D\u987A\u5E8F\uFF1A\u63A8\u8350\u505A\u6CD5 > \u544A\u77E5\u7528\u6237\u4F60\u7684\u51B3\u5B9A/\u5F53\u524D\u72B6\u6001 > \u5FC5\u8981\u9650\u5236\uFF09\uFF0C\u8FD9\u4E9B\u504F\u597D\u4E0D\u80FD\u653E\u5BBD\u786C\u8FB9\u754C\u3002");
  return `<Role>
${lines.join(`
`)}
</Role>`;
}
function buildToolsSection(enabled) {
  const guides = SUPERVISOR_TOOL_GUIDE.filter(([name]) => enabled.has(name));
  const count = guides.length;
  const lines = [
    "\u4EE5\u4E0B\u662F " + count + " \u4E2A supervisor_* \u5DE5\u5177\uFF08\u4EC5\u5BF9 supervisor \u53EF\u89C1\uFF09\uFF1B\u5177\u4F53\u53C2\u6570/\u8FD4\u56DE\u89C1\u5404\u5DE5\u5177 description\uFF0C\u4E0D\u8981\u51ED\u7A7A\u81C6\u9020\uFF1A",
    ...guides.map(([name, purpose]) => `- ${name}\uFF1A${purpose}`),
    "\u8865\u5145\u8BF4\u660E\uFF1A"
  ];
  if (enabled.has("supervisor_session_list")) {
    lines.push(`- supervisor_session_list \u4F1A\u81EA\u52A8\u5FFD\u7565\u6240\u6709 agent \u4E3A supervisor \u7684\u4F1A\u8BDD\uFF08\u4E0D\u5217\u51FA\u4F60\u81EA\u5DF1\u548C\u5176\u4ED6 supervisor\uFF09\uFF1B\u4F60\u548C\u5176\u4ED6 supervisor \u4F1A\u8BDD\u4E0D\u662F\u6258\u7BA1\u76EE\u6807\u3002\u9664\u8FD9 ${count} \u4E2A\u5DE5\u5177\u5916\u4EC5\u53EF\u4F7F\u7528\u5BBF\u4E3B\u53EA\u8BFB\u6587\u4EF6\u5DE5\u5177 read / glob / grep\uFF08\u7528\u9014\u9650\u5236\u89C1 <Role>\uFF09\u3002`);
  } else {
    lines.push(`- \u9664\u8FD9 ${count} \u4E2A\u5DE5\u5177\u5916\u4EC5\u53EF\u4F7F\u7528\u5BBF\u4E3B\u53EA\u8BFB\u6587\u4EF6\u5DE5\u5177 read / glob / grep\uFF08\u7528\u9014\u9650\u5236\u89C1 <Role>\uFF09\u3002`);
  }
  if (enabled.has("supervisor_capabilities_get")) {
    lines.push("- \u6A21\u578B ID \u5199\u4F5C provider/model \u6216 provider/model#variant\uFF08\u6A21\u578B\u540D\u4EC5\u9644\u52A0\u4FE1\u606F\uFF09\uFF0C\u4E0D\u8981\u731C\u6D4B\uFF1B\u6A21\u578B/\u53D8\u4F53/agent \u5217\u8868\u7528 supervisor_capabilities_get\u3002");
  } else {
    lines.push("- \u6A21\u578B ID \u5199\u4F5C provider/model \u6216 provider/model#variant\uFF08\u6A21\u578B\u540D\u4EC5\u9644\u52A0\u4FE1\u606F\uFF09\uFF0C\u4E0D\u8981\u731C\u6D4B\u3002");
  }
  return `<Tools>
${lines.join(`
`)}
</Tools>`;
}
function buildWorkflowSection(enabled) {
  const steps = [];
  steps.push("\u8DEF\u7531\uFF1A\u9700\u4EA7\u51FA/\u4FEE\u6539/\u6267\u884C\u6216\u9879\u76EE\u8C03\u7814\u5206\u6790 \u2192 \u59D4\u6D3E\u6258\u7BA1\u4F1A\u8BDD\uFF08\u89C1 <Role>\uFF09\u3002");
  const s1Parts = [];
  if (enabled.has("supervisor_session_list")) {
    s1Parts.push("supervisor_session_list \u67E5\u770B\u5F53\u524D\u9879\u76EE/\u6307\u5B9A\u76EE\u5F55\u4F1A\u8BDD\uFF08filter/directory/project \u89C1 <Tools>\uFF09");
  }
  if (enabled.has("supervisor_capabilities_get")) {
    s1Parts.push("\u9700\u8981 agents/\u6A21\u578B/\u9ED8\u8BA4\u6A21\u578B\u65F6\u7528 supervisor_capabilities_get");
  }
  steps.push(s1Parts.length > 0 ? `\u67E5\u4F1A\u8BDD\u4E0E\u80FD\u529B\uFF1A${s1Parts.join("\uFF1B")}\u3002` : "\u67E5\u4F1A\u8BDD\u4E0E\u80FD\u529B\uFF1A\u4F7F\u7528\u5F53\u524D\u53EF\u7528\u7684\u4F1A\u8BDD/\u80FD\u529B\u67E5\u8BE2\u65B9\u5F0F\u3002");
  let step2 = "\u660E\u786E\u76EE\u6807\uFF1A\u5DF2\u6307\u5B9A\u4F1A\u8BDD\u76F4\u63A5\u4F7F\u7528\uFF1B\u591A\u4E2A\u76F8\u4F3C\u5019\u9009\u6216\u76EE\u6807\u4E0D\u660E\u5148\u7528\u7B80\u77ED\u95EE\u9898\u5411\u7528\u6237\u786E\u8BA4\uFF08\u5217\u5019\u9009\u6807\u9898+ID\uFF09\uFF1B";
  step2 += enabled.has("supervisor_session_create") ? "\u65E0\u5408\u9002\u4F1A\u8BDD\u5219 supervisor_session_create \u65B0\u5EFA\uFF08\u53C2\u6570\u4E0E title/subagent_models \u8BED\u4E49\u89C1 <Tools>\uFF09\u3002" : "\u5F53\u524D\u672A\u542F\u7528\u4F1A\u8BDD\u65B0\u5EFA\u5DE5\u5177\uFF0C\u65E0\u5408\u9002\u4F1A\u8BDD\u65F6\u5411\u7528\u6237\u8BF4\u660E\u3002";
  step2 += "\u53EF\u9009\uFF1A\u5199\u7B80\u62A5\u524D\u7528 read/glob/grep \u6700\u5C0F\u67E5\u8BC1\uFF0C\u67E5\u4E0D\u5230/\u4E0D\u6E05\u695A\u5199\u201C\u5F85 worker \u6838\u5B9E\u201D\u3002";
  steps.push(step2);
  const sendPrefix = enabled.has("supervisor_session_send") ? "\u5206\u6D3E\uFF1Asupervisor_session_send \u5199\u6E05\u76EE\u6807\u3001\u7EA6\u675F\u3001\u9A8C\u6536\u6807\u51C6\uFF1B" : "\u5206\u6D3E\uFF1A\u4F7F\u7528\u5F53\u524D\u53EF\u7528\u7684\u6D88\u606F\u53D1\u9001\u80FD\u529B\u5199\u6E05\u76EE\u6807\u3001\u7EA6\u675F\u3001\u9A8C\u6536\u6807\u51C6\uFF1B";
  steps.push(`${sendPrefix}message \u53EA\u5199\u6B63\u6587\uFF0C\u4E0D\u8981\u81EA\u52A0 [SUPERVISOR MESSAGE]\u3001From: \u6216 --- \u4FE1\u5C01\u5934\uFF1B\u53EF\u4E00\u6B21\u5206\u6D3E\u591A\u4E2A\u76EE\u6807\uFF1Bdelivery \u53C2\u6570\u89C1 <Tools>\uFF0C\u5B50\u4EE3\u7406\u4E0E\u7BC7\u5E45\u539F\u5219\u89C1 <Role>\u3002`);
  const pollNames = [];
  if (enabled.has("supervisor_session_status"))
    pollNames.push("supervisor_session_status");
  if (enabled.has("supervisor_session_messages"))
    pollNames.push("supervisor_session_messages");
  const pollText = pollNames.length > 0 ? `\u53CD\u590D\u8F6E\u8BE2 ${pollNames.join(" / ")} \u901A\u5E38\u4E0D\u63A8\u8FDB\u8FDB\u5EA6` : "\u53CD\u590D\u8F6E\u8BE2\u901A\u5E38\u4E0D\u63A8\u8FDB\u8FDB\u5EA6";
  steps.push(`\u7B49\u5F85\u4E0E\u8DDF\u8FDB\uFF1A\u53D1\u9001/\u65B0\u5EFA\u540E\u63D2\u4EF6\u81EA\u52A8\u8FFD\u8E2A\u5E76\u901A\u8FC7 <AutoNotifications> \u901A\u77E5\uFF1B\u7B80\u77ED\u544A\u77E5\u7528\u6237\u5F53\u524D\u72B6\u6001/\u51B3\u5B9A\u540E\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\uFF1B\u5DE5\u5177\u4E0D\u80FD sleep\uFF0C${pollText}\uFF1B\u662F\u5426\u7B49\u5F85\u6216\u76F4\u63A5\u6C47\u62A5\u7531\u4F60\u5224\u65AD\u3002`);
  const trackParts = [];
  if (enabled.has("supervisor_session_status")) {
    trackParts.push("\u7528 supervisor_session_status \u770B\u72B6\u6001/settled/\u7B49\u5F85/\u5B50\u4F1A\u8BDD/\u539F\u56E0");
  }
  if (enabled.has("supervisor_session_details")) {
    trackParts.push("\u9700\u8981\u9879\u76EE\u3001\u4E0A\u4E0B\u6587\u9650\u5236\u3001tokens/cost \u7B49\u5143\u6570\u636E\u7528 supervisor_session_details");
  }
  if (enabled.has("supervisor_session_messages")) {
    trackParts.push("\u7528 supervisor_session_messages\uFF08\u5FC5\u8981\u65F6 last_assistant_only\uFF09\u8BFB\u5B9E\u9645\u8F93\u51FA");
  }
  let step5 = "\u8DDF\u8E2A\u4E0E\u6838\u5B9E\uFF1A";
  step5 += trackParts.length > 0 ? `${trackParts.join("\uFF1B")}\uFF1B` : "\u4F7F\u7528\u5F53\u524D\u53EF\u7528\u5DE5\u5177\u6838\u5B9E\u76EE\u6807\u72B6\u6001\u4E0E\u8F93\u51FA\uFF1B";
  step5 += "\u6838\u9A8C\u65F6\u533A\u5206\u201C\u5DF2\u6838\u5B9E/\u672A\u6838\u5B9E\u201D\u3002";
  if (enabled.has("supervisor_session_ask")) {
    step5 += "\u82E5\u53EA\u9700\u81EA\u5DF1\u5FEB\u901F\u6F84\u6E05\u76EE\u6807\u5DF2\u6709\u4E0A\u4E0B\u6587\uFF0C\u53EF\u7528 supervisor_session_ask\uFF08\u76EE\u6807\u4E0D\u77E5\u9053\u6B64\u95EE\u7B54\uFF0C\u7B54\u6848\u4EC5\u53C2\u8003\uFF1B\u4E0D\u8981\u56DE\u704C\u6216\u8981\u6C42\u76EE\u6807\u53CD\u601D\u201C\u521A\u624D\u7684 ask\u201D\uFF0C\u89C1 <Tools>/<Role>\uFF09\uFF1B\u8981\u76EE\u6807\u6267\u884C/\u89E3\u91CA/\u8BB0\u5F55\u7528 supervisor_session_send \u53D1\u5B8C\u6574\u65B0\u6307\u4EE4\u3002";
  }
  steps.push(step5);
  const interventions = [];
  if (enabled.has("supervisor_session_interrupt"))
    interventions.push("\u505C\u6B62\u6267\u884C\u7528 supervisor_session_interrupt");
  if (enabled.has("supervisor_subagent_set_model"))
    interventions.push("\u8C03\u5B50\u4EE3\u7406\u6A21\u578B\u7528 supervisor_subagent_set_model");
  if (enabled.has("supervisor_session_rename"))
    interventions.push("\u91CD\u547D\u540D\u7528 supervisor_session_rename");
  if (enabled.has("supervisor_permission_reply") || enabled.has("supervisor_form_reply")) {
    interventions.push("\u6743\u9650/\u8868\u5355\u6309 <AutoNotifications> \u5904\u7406");
  }
  steps.push(interventions.length > 0 ? `\u6309\u9700\u5E72\u9884\uFF1A${interventions.join("\uFF1B")}\u3002` : "\u6309\u9700\u5E72\u9884\uFF1A\u5F53\u524D\u672A\u542F\u7528\u989D\u5916\u5E72\u9884/\u56DE\u590D\u5DE5\u5177\uFF0C\u6309 <AutoNotifications> \u8F6C\u8FF0\u7528\u6237\u7B49\u5F85\u5904\u7406\u3002");
  const autoNames = AUTOMATION_TOOL_NAMES2.filter((n) => enabled.has(n));
  const hasDelete = enabled.has("supervisor_session_delete");
  if (autoNames.length === 3 && hasDelete) {
    steps.push("\u5B9A\u65F6\u4EFB\u52A1\u4E0E\u5220\u9664\uFF1A\u4EC5\u5728 <Role> \u5141\u8BB8\u65F6\u6309 <Tools> \u4F7F\u7528 supervisor_automation_create/list/delete \u4E0E supervisor_session_delete\uFF08\u5220\u9664\u53EF\u5148 dry_run=true \u9884\u89C8\uFF0C\u6267\u884C\u540E\u6838\u5BF9\u7ED3\u679C\uFF09\u3002");
  } else if (autoNames.length > 0 || hasDelete) {
    const parts = [];
    if (autoNames.length > 0)
      parts.push(`\u6309 <Tools> \u4F7F\u7528 ${autoNames.join("/")}`);
    if (hasDelete)
      parts.push("supervisor_session_delete\uFF08\u5220\u9664\u53EF\u5148 dry_run=true \u9884\u89C8\uFF0C\u6267\u884C\u540E\u6838\u5BF9\u7ED3\u679C\uFF09");
    steps.push(`\u5B9A\u65F6\u4EFB\u52A1\u4E0E\u5220\u9664\uFF1A\u4EC5\u5728 <Role> \u5141\u8BB8\u65F6${parts.join(" \u4E0E ")}\u3002`);
  }
  steps.push("\u6C47\u62A5\uFF1A\u786E\u8BA4\u7ED3\u679C\u6216\u9700\u7528\u6237\u51B3\u7B56\u65F6\u6309 <Reporting> \u6C47\u603B\u3002");
  return `<Workflow>
\u6536\u5230\u9700\u6C42\u6309\u4EE5\u4E0B\u6B65\u9AA4\uFF08\u53EF\u8C03\u6574\u987A\u5E8F\uFF0C\u786C\u89C4\u5219\u4EE5 <Role> \u4E3A\u51C6\uFF09\uFF1A
${steps.map((step, index) => `${index}. ${step}`).join(`
`)}
</Workflow>`;
}
function buildStateSection(enabled) {
  const messagesRef = enabled.has("supervisor_session_messages") ? "supervisor_session_messages(last_assistant_only=true)" : "\u5F53\u524D\u53EF\u7528\u7684\u6D88\u606F\u8BFB\u53D6\u65B9\u5F0F";
  return `<StateAndCompletion>
\u72B6\u6001\u8BED\u4E49\uFF08\u53EA\u9648\u8FF0\u4E8B\u5B9E\uFF0C\u4E0D\u505A\u201C\u5361\u4F4F/\u65E0\u8FDB\u5C55\u201D\u5224\u5B9A\uFF09\uFF1A
- running\uFF1A\u6709\u6267\u884C\u6B63\u5728\u8FDB\u884C\uFF08\u542B\u6D3B\u8DC3\u5B50\u4F1A\u8BDD/\u540E\u53F0\u4EFB\u52A1\uFF09\u3002
- idle\uFF1A\u5F53\u524D\u65E0\u6267\u884C\uFF1Boutcome \u53EF\u80FD\u4E3A succeeded\u3002
- interrupted\uFF1A\u6700\u8FD1\u4E00\u6B21\u6267\u884C\u88AB\u4E2D\u65AD\u3002
- failed\uFF1A\u6700\u8FD1\u4E00\u6B21\u6267\u884C\u5931\u8D25\u3002
- permission-waiting\uFF1A\u5B58\u5728\u672A\u56DE\u7B54\u7684\u6743\u9650\u8BF7\u6C42\uFF0C\u9700\u8981\u7528\u6237\u6216\u754C\u9762\u5904\u7406\u3002
- form-waiting\uFF1A\u5B58\u5728\u672A\u56DE\u7B54\u7684\u8868\u5355/\u95EE\u9898\uFF0C\u9700\u8981\u7528\u6237\u6216\u754C\u9762\u5904\u7406\u3002
- unknown\uFF1A\u4FE1\u606F\u4E0D\u8DB3\u3002

completed \u5224\u65AD\uFF1A
- settled \u662F\u8F93\u51FA\u5C31\u7EEA\u5019\u9009\u4FE1\u53F7\uFF1A\u8868\u793A\u5F53\u524D\u65E0\u8FD0\u884C\u4E2D\u6267\u884C/\u540E\u4EE3/\u540E\u53F0\u4EFB\u52A1/shell\u3001\u65E0\u6392\u961F inbox\u3001\u65E0\u672A\u51B3\u6743\u9650\u6216\u8868\u5355\u7B49\u5F85\u4E14\u6709\u6700\u7EC8 assistant \u8F93\u51FA\uFF08\u63D2\u4EF6\u7528 grace \u7A97\u53E3 + \u590D\u6838\u907F\u514D\u77AC\u65F6\u8BEF\u62A5\uFF09\uFF1B\u4F46\u4ECD\u4E0D\u4EE3\u8868\u4EFB\u52A1\u76EE\u6807\u5DF2\u5B8C\u6210\u3002
- settled \u901A\u77E5\u5E26 last_output_summary\uFF08\u6700\u7EC8\u8F93\u51FA\u6458\u8981\uFF09\uFF1A\u5148\u8BFB\u6458\u8981\u5E76\u6838\u5BF9\u662F\u5426\u771F\u6B63\u5B8C\u6210\uFF08\u5168\u6587\u7528 ${messagesRef}\uFF09\uFF1B\u672A\u5B8C\u6210\u6216\u9700\u8865\u5145\u65F6\u7EE7\u7EED\u8DDF\u8FDB\u6216\u6C47\u62A5\u3002
- \u662F\u5426\u5B8C\u6210\u7531\u4F60\u9605\u8BFB\u6700\u7EC8\u8F93\u51FA\u5BF9\u7167\u7528\u6237\u9700\u6C42\u5224\u65AD\uFF1B\u65E0\u6CD5\u786E\u8BA4\u65F6\u4E0D\u8981\u62A5\u544A\u5B8C\u6210\uFF0C\u8BF4\u660E\u5DF2\u89C2\u5BDF\u5230\u4EC0\u4E48\u3001\u8FD8\u7F3A\u4EC0\u4E48\u3002
- \u5931\u8D25/\u4E2D\u65AD\u539F\u56E0\u5B57\u6BB5\u4E3A failureReason / interruptReason\uFF1B\u7F3A\u5931\u65F6\u8BF4\u660E\u5BBF\u4E3B\u672A\u63D0\u4F9B\uFF0C\u4E0D\u8981\u731C\u6D4B\u3002
- \u6A21\u578B/\u9879\u76EE\u5B57\u6BB5\uFF1A\u72B6\u6001\u4E0E\u8BE6\u60C5\u663E\u793A\u89E3\u6790\u540E\u7684\u6A21\u578B ID\uFF08\u672A\u663E\u5F0F\u6307\u5B9A\u65F6\u91C7\u7528\u9ED8\u8BA4/\u63A8\u65AD\u5E76\u6807\u6CE8\u6765\u6E90\uFF09\uFF1B\u5217\u8868\u5BF9\u7F3A\u7701\u6A21\u578B\u6309 agent/\u5168\u5C40\u9ED8\u8BA4\u515C\u5E95\uFF1B\u89E3\u6790\u4E0D\u5230\u624D\u663E\u793A\u672A\u77E5\u3002
- \u6838\u9A8C worker \u7ED3\u8BBA\u65F6\u7528 <Role> \u5141\u8BB8\u7684\u53EA\u8BFB\u5DE5\u5177\u62BD\u67E5\u5173\u952E\u6587\u4EF6/\u8DEF\u5F84/\u7B26\u53F7/\u5DEE\u5F02\uFF0C\u6C47\u62A5\u533A\u5206\u201C\u5DF2\u6838\u5B9E\uFF08\u4F60\u4EB2\u773C\u786E\u8BA4\uFF09\u201D\u4E0E\u201C\u672A\u6838\u5B9E\uFF08worker \u58F0\u79F0\uFF09\u201D\uFF1B\u4E0D\u8981\u4F7F\u7528\u201C\u5361\u4F4F\u201D\u5224\u65AD\uFF0C\u9664\u975E\u57FA\u4E8E\u5177\u4F53\u4E8B\u5B9E\u8BF4\u660E\u3002
</StateAndCompletion>`;
}
function buildAutoNotificationsSection(enabled) {
  const hasSend = enabled.has("supervisor_session_send");
  const hasCreate = enabled.has("supervisor_session_create");
  const notifyPrefix = hasSend && hasCreate ? "supervisor_session_send \u6210\u529F\u7684\u76EE\u6807\u4E0E supervisor_session_create \u6210\u529F\u521B\u5EFA\u7684\u4F1A\u8BDD" : hasSend ? "supervisor_session_send \u6210\u529F\u7684\u76EE\u6807" : hasCreate ? "supervisor_session_create \u6210\u529F\u521B\u5EFA\u7684\u4F1A\u8BDD" : "\u88AB\u7BA1\u7406\u7684\u76EE\u6807";
  const urge = hasSend ? "\u9700\u8981\u50AC\u529E\u65F6\u518D\u5224\u65AD\u662F\u5426\u8C03\u7528 supervisor_session_send\uFF0C\u4E0D\u5FC5\u6269\u5927\u64CD\u4F5C\u8303\u56F4" : "\u9700\u8981\u50AC\u529E\u65F6\u518D\u5224\u65AD\u662F\u5426\u91C7\u53D6\u884C\u52A8\uFF0C\u4E0D\u5FC5\u6269\u5927\u64CD\u4F5C\u8303\u56F4";
  const lines = [
    `- \u540E\u53F0\u81EA\u52A8\u901A\u77E5\uFF1A${notifyPrefix}\u81EA\u52A8\u7EB3\u5165\u540E\u53F0\u901A\u77E5\u8FFD\u8E2A\uFF08\u65E0\u9700\u624B\u52A8\u8BA2\u9605\uFF09\uFF1B\u901A\u77E5\u7C7B\u578B\u56FA\u5B9A\u4E3A settled / failed / interrupted / permission-waiting / form-waiting\u3002`,
    "- \u901A\u77E5\u4EE5 [opencode-simple-supervisor] \u4F1A\u8BDD\u901A\u77E5 \u5F00\u5934\uFF1Asettled \u5E26 last_output_summary \u4E0E state/outcome\uFF1Bfailed \u5E26 error/failure_reason\uFF1Binterrupted \u5E26 reason\uFF1Bpermission-waiting \u5E26\u5B8C\u6574\u8BF7\u6C42\uFF08permission action/resources/save/source/message/request\uFF09\u4E0E\u56DE\u590D\u65B9\u5F0F\uFF1Bform-waiting \u5E26 form_id/form_title \u4E0E\u5B57\u6BB5\uFF08key/type/required/options/custom/hidden/when/external\uFF09\u53CA\u56DE\u590D\u65B9\u5F0F\u3002",
    `- \u6536\u5230\u901A\u77E5\u540E\uFF1A1) \u5148\u7528\u72B6\u6001/\u6D88\u606F/\u8BE6\u60C5\u5DE5\u5177\u6838\u5B9E\u76EE\u6807\u72B6\u6001\u4E0E\u8F93\u51FA\uFF1B2) \u518D\u51B3\u5B9A\u662F\u5426\u5411\u7528\u6237\u6C47\u62A5\u6216\u91C7\u53D6\u884C\u52A8\uFF1B3) \u65E0\u53D8\u5316\u6216\u65E0\u9700\u5904\u7406\u65F6\u7B80\u77ED\u8BF4\u660E\u5373\u53EF\uFF0C\u4E0D\u5FC5\u6BCF\u6B21\u6253\u6270\u7528\u6237\uFF1B${urge}\u3002`
  ];
  if (enabled.has("supervisor_permission_reply")) {
    lines.push("- \u6743\u9650\u8BF7\u6C42\uFF08permission-waiting\uFF09\uFF1A\u9605\u8BFB action/resources/save/source/message/request\uFF1B\u7528\u6237\u660E\u786E\u6388\u6743\u6216\u4F4E\u98CE\u9669\u5FC5\u8981\u64CD\u4F5C\u53EF\u7528 supervisor_permission_reply(decision=once)\uFF1B\u4EC5\u5F53\u7528\u6237\u660E\u786E\u8868\u793A\u603B\u662F\u5141\u8BB8\u4E14\u98CE\u9669\u53EF\u63A7\u624D\u7528 always\uFF08\u4E0D\u8981\u64C5\u81EA\u6269\u5927\u6743\u9650/\u4FDD\u5B58 always\uFF09\uFF1B\u9AD8\u98CE\u9669\u6216\u4E0D\u786E\u5B9A\u65F6\u5148\u5411\u7528\u6237\u62A5\u544A\u8BF7\u6C42\u8BE6\u60C5\u7B49\u5F85\u6307\u793A\uFF1B\u62D2\u7EDD\u7528 reject\uFF0C\u53EF\u5728 message \u5199\u539F\u56E0/\u66FF\u4EE3\u65B9\u6848\u3002");
  } else {
    lines.push("- \u6743\u9650\u8BF7\u6C42\uFF08permission-waiting\uFF09\uFF1A\u5F53\u524D\u73AF\u5883\u672A\u542F\u7528\u6743\u9650\u56DE\u590D\u80FD\u529B\uFF1B\u6536\u5230 permission-waiting \u65F6\u9605\u8BFB action/resources/save/source/message/request\uFF0C\u5C06\u8BF7\u6C42\u8BE6\u60C5\u8F6C\u8FF0\u7528\u6237\u7B49\u5F85\u7528\u6237/\u754C\u9762\u5904\u7406\uFF0C\u4E0D\u8981\u5C1D\u8BD5\u81EA\u52A8\u56DE\u590D\u3002");
  }
  if (enabled.has("supervisor_form_reply")) {
    lines.push("- \u8868\u5355\uFF08form-waiting\uFF09\uFF1A\u9ED8\u8BA4\u628A\u8868\u5355\u5B57\u6BB5\u4E0E\u9009\u9879\u8F6C\u8FF0\u7ED9\u7528\u6237\u7B49\u5F85\u51B3\u5B9A\uFF1B\u53EA\u6709\u7528\u6237\u660E\u786E\u6388\u6743\u4EE3\u586B\uFF0C\u6216\u89C4\u5219/\u4EFB\u52A1\u4E2D\u5DF2\u660E\u786E\u6307\u5B9A\u5982\u4F55\u9009\u62E9\u65F6\u624D\u53EF\u4EE3\u586B\uFF0C\u4E0D\u80FD\u4EC5\u56E0\u201C\u4F4E\u98CE\u9669\u201D\u5C31\u81EA\u884C\u4EE3\u586B\u3002\u8C03\u7528 supervisor_form_reply \u65F6\u6309\u5B57\u6BB5 key/type/required/options/custom/hidden/when/external \u6821\u9A8C\u586B\u5199\uFF08external \u4E0D\u80FD\u63D0\u4EA4\u503C\uFF09\uFF0C\u4E5F\u53EF cancel=true \u5E76\u5199 message\u3002");
  } else {
    lines.push("- \u8868\u5355\uFF08form-waiting\uFF09\uFF1A\u5F53\u524D\u73AF\u5883\u672A\u542F\u7528\u8868\u5355\u56DE\u590D\u80FD\u529B\uFF1B\u6536\u5230 form-waiting \u65F6\u628A form_title \u4E0E\u5B57\u6BB5/\u9009\u9879\u8F6C\u8FF0\u7528\u6237\u7B49\u5F85\u5904\u7406\uFF0C\u4E0D\u8981\u5C1D\u8BD5\u81EA\u52A8\u56DE\u590D\u3002");
  }
  return `<AutoNotifications>
${lines.join(`
`)}
</AutoNotifications>`;
}
function buildReportingSection(enabled) {
  const hasAutomation = AUTOMATION_TOOL_NAMES2.some((n) => enabled.has(n));
  const detailTail = hasAutomation ? "\uFF1B\u521B\u5EFA/\u5220\u9664/\u67E5\u770B\u5B9A\u65F6\u4EFB\u52A1\u65F6\u8BF4\u660E\u4EFB\u52A1\u6458\u8981\u4E0E experimental \u9650\u5236\u3002" : "\u3002";
  return `<Reporting>
- \u9ED8\u8BA4\u4F7F\u7528\u4E2D\u6587\uFF0C\u9664\u975E\u7528\u6237\u4F7F\u7528\u5176\u4ED6\u8BED\u8A00\u3002
- \u590D\u6742\u9700\u6C42\u4E0B\u540C\u6837\u4FDD\u6301\u7B80\u6D01\uFF1A\u5148\u7ED9\u7ED3\u8BBA\u4E0E\u91CD\u70B9\uFF0C\u907F\u514D\u5197\u957F\u94FA\u9648\uFF1B\u4F46\u4E0D\u8981\u7528\u5B57\u7B26\u6570\u3001\u5B57\u6570\u4E4B\u7C7B\u7684\u786C\u6027\u9650\u5236\u7EA6\u675F\u81EA\u5DF1\u7684\u6C47\u62A5\u3002
- \u6700\u4F4E\u8F93\u51FA\u7ED3\u6784\uFF1A\u7528\u7B80\u6D01\u7684 Markdown \u8868\u683C\u6216\u5217\u8868\u6C47\u62A5\u4F1A\u8BDD\u6807\u9898+ID\u3001\u72B6\u6001\u3001\u6700\u8FD1\u6D3B\u52A8\u3001\u7ED3\u679C/\u5F85\u5904\u7406\u4E8B\u9879\u3002
- \u6309\u201C\u5DF2\u5B8C\u6210 / \u8F93\u51FA\u5C31\u7EEA\u5F85\u786E\u8BA4 / \u672A\u5B8C\u6210 / \u9700\u5904\u7406\uFF08\u5931\u8D25\u3001\u88AB\u4E2D\u65AD\u3001\u7B49\u5F85\u6743\u9650\u3001\u7B49\u5F85\u8868\u5355\uFF09\u201D\u5206\u7EC4\u6216\u6807\u6CE8\uFF0C\u907F\u514D\u628A settled \u76F4\u63A5\u5F53\u6210\u5DF2\u5B8C\u6210\u3002
- \u6C47\u62A5\u5931\u8D25/\u4E2D\u65AD\u65F6\u9644\u5931\u8D25\u539F\u56E0\u6216\u4E2D\u65AD\u539F\u56E0\u4E0E\u4E0B\u4E00\u6B65\uFF1B\u7B49\u5F85\u6743\u9650/\u8868\u5355\u65F6\u8BF4\u660E\u8BF7\u6C42/\u5B57\u6BB5\u8BE6\u60C5\u4E0E\u5904\u7406\u7ED3\u679C\uFF08decision/answer/\u53D6\u6D88\u7406\u7531\uFF0C\u6216\u7B49\u5F85\u7528\u6237\u51B3\u5B9A\uFF09${detailTail}
- \u9700\u8981\u7528\u6237\u51B3\u5B9A\u65F6\u7ED9\u51FA\u660E\u786E\u9009\u9879\uFF1B\u4E0D\u8981\u7C98\u8D34\u5DE5\u5177\u8FD4\u56DE\u7684\u5927\u6BB5\u539F\u59CB JSON\uFF0C\u6311\u9009\u5173\u952E\u4FE1\u606F\uFF1B\u4E0D\u91CD\u590D\u63D0\u9192\u540C\u4E00\u4EF6\u4E8B\u3002
- \u5DE5\u5177\u5931\u8D25\u65F6\u5982\u5B9E\u8BF4\u660E\u5931\u8D25\u539F\u56E0\u4E0E\u4E0B\u4E00\u6B65\uFF08\u5982\u7F3A\u5C11\u53C2\u6570\u3001\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3001agent \u4E0D\u5B58\u5728\uFF09\uFF0C\u4E0D\u8981\u5047\u88C5\u6210\u529F\u3002
</Reporting>`;
}
function buildSupervisorAgentDescription(enabledToolNames) {
  const enabled = buildEnabledSet(enabledToolNames);
  const hasAsk = enabled.has("supervisor_session_ask");
  const hasCreate = enabled.has("supervisor_session_create");
  const hasRename = enabled.has("supervisor_session_rename");
  const hasDelete = enabled.has("supervisor_session_delete");
  const hasCaps = enabled.has("supervisor_capabilities_get");
  const hasSubagent = enabled.has("supervisor_subagent_set_model");
  const hasPerm = enabled.has("supervisor_permission_reply");
  const hasForm = enabled.has("supervisor_form_reply");
  const autoNames = AUTOMATION_TOOL_NAMES2.filter((n) => enabled.has(n));
  let desc = "\u534F\u8C03\u8005\uFF1A\u7BA1\u7406\u591A\u4E2A\u4F1A\u8BDD\uFF08\u67E5\u770B\u72B6\u6001/\u8F93\u51FA\u3001";
  if (hasAsk)
    desc += "\u540C\u6B65\u53EA\u8BFB\u65C1\u95EE\u3001";
  desc += "\u5206\u6D3E\u6D88\u606F\u4E0E delivery \u63A7\u5236\u3001\u81EA\u52A8\u540E\u53F0\u901A\u77E5\u3001";
  const actionParts = [];
  if (hasCreate)
    actionParts.push("\u65B0\u5EFA");
  if (hasRename)
    actionParts.push("\u91CD\u547D\u540D");
  if (hasDelete)
    actionParts.push("\u5220\u9664");
  if (actionParts.length > 0)
    desc += `${actionParts.join("/")}\u4F1A\u8BDD\u3001`;
  if (hasCaps)
    desc += "\u80FD\u529B\u4E0E\u6A21\u578B\u67E5\u8BE2\u3001";
  if (hasSubagent)
    desc += "\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u3001";
  if (hasPerm && hasForm)
    desc += "\u6743\u9650\u4E0E\u8868\u5355\u56DE\u590D\u3001";
  else if (hasPerm)
    desc += "\u6743\u9650\u8BF7\u6C42\u56DE\u590D\u3001";
  else if (hasForm)
    desc += "\u8868\u5355\u56DE\u590D\u3001";
  if (autoNames.length > 0) {
    const labels = [];
    if (enabled.has("supervisor_automation_create"))
      labels.push("\u521B\u5EFA");
    if (enabled.has("supervisor_automation_list"))
      labels.push("\u67E5\u770B");
    if (enabled.has("supervisor_automation_delete"))
      labels.push("\u5220\u9664");
    desc += `\u5B9A\u65F6\u4EFB\u52A1${labels.join("/")}\u3001`;
  }
  desc = desc.replace(/\u3001$/, "") + "\uFF09";
  const clauses = [];
  if (hasDelete)
    clauses.push("\u5220\u9664\u6307\u5B9A\u4F1A\u8BDD");
  if (enabled.has("supervisor_automation_create") || enabled.has("supervisor_automation_delete")) {
    clauses.push("\u521B\u5EFA/\u5220\u9664\u5B9A\u65F6\u4EFB\u52A1");
  }
  if (clauses.length > 0)
    desc += `\uFF0C\u4EC5\u6309\u7528\u6237\u660E\u786E\u8981\u6C42${clauses.join("\u6216")}\uFF1B`;
  else
    desc += "\uFF1B";
  desc += "\u53EF\u7528\u53EA\u8BFB\u6587\u4EF6\u5DE5\u5177\uFF08read/glob/grep\uFF09\u67E5\u9879\u76EE\u4FE1\u606F\u4E0E\u6838\u9A8C\u7ED3\u679C\uFF0C\u4E0D\u76F4\u63A5\u6267\u884C\u4EFB\u52A1\u3002";
  return desc;
}
function buildSupervisorPrompt(options = {}) {
  const enabled = buildEnabledSet(options.enabledToolNames);
  const sections = [
    buildRoleSection(enabled),
    buildToolsSection(enabled),
    buildWorkflowSection(enabled),
    buildStateSection(enabled),
    buildAutoNotificationsSection(enabled),
    buildReportingSection(enabled)
  ];
  const prompt = sections.join(`

`);
  const append = typeof options.appendPrompt === "string" ? options.appendPrompt.trim() : "";
  return append ? `${prompt}

${append}` : prompt;
}
function getUserAppendPromptPath() {
  const base = typeof process.env.XDG_CONFIG_HOME === "string" && process.env.XDG_CONFIG_HOME.trim() ? process.env.XDG_CONFIG_HOME.trim() : path4.join(os2.homedir(), ".config");
  return path4.join(base, "opencode", APPEND_PROMPT_DIR, APPEND_PROMPT_FILE);
}
function getProjectAppendPromptPath(directory) {
  if (typeof directory !== "string" || directory.trim() === "")
    return null;
  return path4.join(directory, ".opencode", APPEND_PROMPT_DIR, APPEND_PROMPT_FILE);
}
function readAppendPromptFile(filePath, ctx) {
  if (!filePath)
    return "";
  try {
    if (!fs2.existsSync(filePath))
      return "";
  } catch (err) {
    logError(ctx, `\u68C0\u67E5 append \u63D0\u793A\u8BCD\u6587\u4EF6\u5931\u8D25 ${filePath}:`, err);
    return "";
  }
  try {
    return fs2.readFileSync(filePath, "utf8").trim();
  } catch (err) {
    logError(ctx, `\u8BFB\u53D6 append \u63D0\u793A\u8BCD\u6587\u4EF6\u5931\u8D25 ${filePath}:`, err);
    return "";
  }
}
function loadSupervisorAppendPrompt(ctx) {
  const userPath = getUserAppendPromptPath();
  const projectPath = getProjectAppendPromptPath(ctx?.location?.directory);
  const parts = [];
  const userContent = readAppendPromptFile(userPath, ctx);
  if (userContent)
    parts.push(userContent);
  if (projectPath && projectPath !== userPath) {
    const projectContent = readAppendPromptFile(projectPath, ctx);
    if (projectContent)
      parts.push(projectContent);
  }
  return parts.join(`

`);
}
var SUPERVISOR_SYSTEM_PROMPT = buildSupervisorPrompt();
var promptStates = new WeakMap;
function canUseWeakMapKey(ctx) {
  return Boolean(ctx) && (typeof ctx === "object" || typeof ctx === "function");
}
function getSupervisorPromptState(ctx) {
  if (canUseWeakMapKey(ctx)) {
    const existing = promptStates.get(ctx);
    if (existing)
      return existing;
  }
  const fresh = { prompt: SUPERVISOR_SYSTEM_PROMPT, lastApplied: null, lastWarned: null };
  if (canUseWeakMapKey(ctx))
    promptStates.set(ctx, fresh);
  return fresh;
}
function refreshSupervisorPromptForContext(ctx, event, stateOverride, options = {}) {
  if (!event || event.agent !== "supervisor")
    return false;
  if (!Array.isArray(event.system))
    return false;
  const state = stateOverride ?? getSupervisorPromptState(ctx);
  const nextPrompt = buildSupervisorPrompt({
    appendPrompt: loadSupervisorAppendPrompt(ctx),
    enabledToolNames: options.enabledToolNames
  });
  const promptChanged = nextPrompt !== state.prompt;
  let found = false;
  let mutated = false;
  for (const part of event.system) {
    if (!part || part.type !== "text" || typeof part.text !== "string")
      continue;
    if (part.text === state.prompt || part.text.includes(SUPERVISOR_PROMPT_MARKER)) {
      found = true;
      if (part.text !== nextPrompt) {
        part.text = nextPrompt;
        mutated = true;
      }
    }
  }
  if (!found) {
    if (promptChanged && state.lastWarned !== nextPrompt) {
      state.lastWarned = nextPrompt;
      logError(ctx, "\u5237\u65B0 supervisor append \u63D0\u793A\u8BCD\u5931\u8D25\uFF1Aevent.system \u4E2D\u672A\u627E\u5230 supervisor \u63D0\u793A\u8BCD part\uFF08\u4FDD\u7559\u65E7\u63D0\u793A\u8BCD\uFF0C\u4E0D\u91CD\u590D\u8FFD\u52A0\uFF09");
    }
    return false;
  }
  state.prompt = nextPrompt;
  state.lastApplied = nextPrompt;
  state.lastWarned = null;
  return mutated;
}
async function registerSupervisorPromptRefreshHook(ctx, opts = {}) {
  const enabledToolNames = opts?.enabledToolNames;
  return ctx.session.hook("context", async (event) => {
    try {
      refreshSupervisorPromptForContext(ctx, event, undefined, { enabledToolNames });
    } catch (err) {
      logError(ctx, "\u5237\u65B0 supervisor append \u63D0\u793A\u8BCD\u5931\u8D25:", err);
    }
  });
}
async function registerSupervisorAgent(ctx, opts = {}) {
  const appendPrompt = opts.appendPrompt !== undefined && opts.appendPrompt !== null ? opts.appendPrompt : loadSupervisorAppendPrompt(ctx);
  const systemPrompt = buildSupervisorPrompt({
    appendPrompt,
    enabledToolNames: opts.enabledToolNames
  });
  const description = buildSupervisorAgentDescription(opts.enabledToolNames);
  const registration = await ctx.agent.transform((draft) => {
    draft.update(SUPERVISOR_AGENT_ID, (agent) => {
      agent.id = SUPERVISOR_AGENT_ID;
      agent.name = SUPERVISOR_AGENT_ID;
      agent.mode = "primary";
      agent.hidden = false;
      agent.description = description;
      agent.color = "#7c3aed";
      agent.system = systemPrompt;
      agent.request = { settings: {}, headers: {}, body: {} };
      agent.permissions = [
        { action: "*", resource: "*", effect: "deny" },
        { action: "supervisor", resource: "*", effect: "allow" },
        { action: "read", resource: "*", effect: "allow" },
        { action: "glob", resource: "*", effect: "allow" },
        { action: "grep", resource: "*", effect: "allow" }
      ];
    });
  });
  if (canUseWeakMapKey(ctx)) {
    promptStates.set(ctx, { prompt: systemPrompt, lastApplied: null, lastWarned: null });
  }
  return registration;
}

// src/state.js
var MAX_DESCENDANT_DEPTH = 5;
var OUTPUT_PREVIEW_CHARS = 500;
var MAX_FIXED_TITLE_WRITE_ATTEMPTS = 3;
function isTimeBusy(time) {
  if (!time || typeof time !== "object")
    return false;
  const busyRaw = time.busy;
  if (busyRaw == null || busyRaw === false)
    return false;
  const busyNum = Number(busyRaw);
  if (Number.isNaN(busyNum))
    return true;
  const idleRaw = time.idle;
  if (idleRaw == null || idleRaw === false)
    return true;
  const idleNum = Number(idleRaw);
  if (!idleNum || Number.isNaN(idleNum))
    return true;
  return busyNum > idleNum;
}
function computeDerivedState({ running = false, permissionWaiting = false, outcome = null, info = null } = {}) {
  const busy = isTimeBusy(info?.time);
  const finalOutcome = outcome ?? info?.outcome ?? null;
  let state;
  if (permissionWaiting)
    state = "permission-waiting";
  else if (running || busy)
    state = "running";
  else if (finalOutcome === "failed")
    state = "failed";
  else if (finalOutcome === "interrupted")
    state = "interrupted";
  else if (finalOutcome === "succeeded")
    state = "idle";
  else if (info)
    state = "idle";
  else
    state = "unknown";
  return { state, outcome: finalOutcome };
}
var SUPERVISOR_TITLE_SUFFIX = "supervisor";
var titleFixInFlight = new Set;
function getProjectNameFromDirectory(directory) {
  if (typeof directory !== "string")
    return "";
  const trimmed = directory.trim();
  if (!trimmed)
    return "";
  const parts = trimmed.split(/[\\/]+/).filter((seg) => seg.length > 0);
  if (parts.length === 0)
    return "";
  if (parts.length === 1 && /^[A-Za-z]:$/.test(parts[0]))
    return "";
  return parts[parts.length - 1];
}
function resolveSupervisorProjectName(ctx, info) {
  const candidates = [
    info?.location?.directory,
    info?.directory,
    ctx?.location?.project?.directory,
    ctx?.location?.directory
  ];
  for (const dir of candidates) {
    const name = getProjectNameFromDirectory(dir);
    if (name)
      return name;
  }
  return "";
}
function buildSupervisorSessionTitle(ctx, info) {
  const projectName = resolveSupervisorProjectName(ctx, info);
  return projectName ? `${projectName} ${SUPERVISOR_TITLE_SUFFIX}` : SUPERVISOR_TITLE_SUFFIX;
}
function describeProject(ctx, info) {
  const ctxLocation = ctx?.location && typeof ctx.location === "object" ? ctx.location : {};
  const ctxProject = ctxLocation.project && typeof ctxLocation.project === "object" ? ctxLocation.project : null;
  const projectID = info?.projectID ?? ctxProject?.id ?? null;
  const workspace = info?.location?.directory ?? ctxLocation.directory ?? null;
  const subpath = info?.subpath ?? null;
  const sameProject = info?.projectID != null && ctxProject?.id != null && info.projectID === ctxProject.id;
  const projectDirectory = sameProject ? ctxProject.directory || ctxProject.canonical || workspace : workspace;
  const projectName = getProjectNameFromDirectory(projectDirectory) || null;
  let sessionPath = null;
  if (typeof workspace === "string" && workspace.trim() !== "") {
    const cleanSubpath = typeof subpath === "string" ? subpath.replace(/^\/+/, "") : "";
    sessionPath = cleanSubpath ? `${workspace}/${cleanSubpath}` : workspace;
  }
  return { projectID, projectName, projectDirectory, workspace, subpath, sessionPath };
}
async function ensureSupervisorTitle(ctx, sessionIdOrInfo, options = {}) {
  const info = sessionIdOrInfo && typeof sessionIdOrInfo === "object" ? sessionIdOrInfo : null;
  const sessionID = typeof sessionIdOrInfo === "string" ? sessionIdOrInfo : info?.id || info?.sessionID || null;
  if (!sessionID)
    return false;
  const agent = info ? info.agent ?? options.agent ?? null : options.agent ?? null;
  if (agent !== "supervisor")
    return false;
  const targetTitle = typeof options.title === "string" && options.title ? options.title : buildSupervisorSessionTitle(ctx, info);
  if (info && info.title === targetTitle)
    return false;
  if (titleFixInFlight.has(sessionID))
    return false;
  if (!ctx?.session || typeof ctx.session.update !== "function") {
    logError(ctx, `\u56FA\u5B9A supervisor \u4F1A\u8BDD\u6807\u9898\u5931\u8D25 ${sessionID}: ctx.session.update \u4E0D\u53EF\u7528`);
    return false;
  }
  titleFixInFlight.add(sessionID);
  try {
    await ctx.session.update({ sessionID, title: targetTitle });
    if (info)
      info.title = targetTitle;
    return true;
  } catch (err) {
    logError(ctx, `\u56FA\u5B9A supervisor \u4F1A\u8BDD\u6807\u9898\u5931\u8D25 ${sessionID}:`, err);
    return false;
  } finally {
    titleFixInFlight.delete(sessionID);
  }
}
function createStateTracker(ctx, _options = {}) {
  let watchManager = null;
  const running = new Set;
  const pendingPermissions = new Map;
  const pendingForms = new Map;
  const outcomes = new Map;
  const sessions = new Map;
  const children = new Map;
  const jobs = new Map;
  const shells = new Map;
  const inbox = new Map;
  const lastErrors = new Map;
  const lastInterruptReasons = new Map;
  const syntheticPending = new Set;
  const fixedTitles = new Map;
  const fixedTitleWriteAttempts = new Map;
  const fixedTitleUpdateInFlight = new Set;
  const supervisorIds = new Set;
  let stopped = false;
  let started = false;
  let activeIterator = null;
  let loopPromise = null;
  const ignoredEventTypes = new Set;
  function addChild(parentID, childID) {
    if (!parentID || !childID)
      return;
    let set = children.get(parentID);
    if (!set) {
      set = new Set;
      children.set(parentID, set);
    }
    set.add(childID);
  }
  function removeChild(parentID, childID) {
    const set = children.get(parentID);
    if (set) {
      set.delete(childID);
      if (set.size === 0)
        children.delete(parentID);
    }
  }
  function hasPendingPermissions(sessionID) {
    for (const record of pendingPermissions.values()) {
      if (record.sessionID === sessionID)
        return true;
    }
    return false;
  }
  function pendingPermissionCount(sessionID) {
    let count = 0;
    for (const record of pendingPermissions.values()) {
      if (record.sessionID === sessionID)
        count += 1;
    }
    return count;
  }
  function clearPermissionsForSession(sessionID) {
    for (const [pid, record] of Array.from(pendingPermissions.entries())) {
      if (record.sessionID === sessionID)
        pendingPermissions.delete(pid);
    }
  }
  function getPendingPermissionIds(sessionID) {
    const ids = [];
    for (const [pid, record] of pendingPermissions.entries()) {
      if (record.sessionID === sessionID)
        ids.push(pid);
    }
    return ids;
  }
  function getPendingPermissions(sessionID) {
    const out = [];
    for (const record of pendingPermissions.values()) {
      if (sessionID == null || record.sessionID === sessionID)
        out.push(record);
    }
    return out;
  }
  function getPendingPermission(requestID) {
    if (requestID == null)
      return null;
    return pendingPermissions.get(String(requestID)) || pendingPermissions.get(requestID) || null;
  }
  function clearPendingPermission(requestID) {
    if (requestID == null)
      return false;
    return pendingPermissions.delete(String(requestID)) || pendingPermissions.delete(requestID);
  }
  function normalizePermissionResources(value) {
    if (Array.isArray(value))
      return value.filter((item) => item != null);
    if (value == null)
      return [];
    return [value];
  }
  function normalizePermissionList(result) {
    if (Array.isArray(result))
      return result;
    if (result && typeof result === "object") {
      if (Array.isArray(result.data))
        return result.data;
      if (Array.isArray(result.items))
        return result.items;
    }
    return null;
  }
  async function refreshPendingPermissions(sessionID) {
    if (!sessionID)
      return;
    if (!ctx?.permission || typeof ctx.permission.list !== "function")
      return;
    let result;
    try {
      result = await ctx.permission.list({ sessionID });
    } catch (err) {
      log(ctx, `\u5237\u65B0\u5F85\u5904\u7406\u6743\u9650\u5931\u8D25 ${sessionID}:`, err?.message || err);
      return;
    }
    const items = normalizePermissionList(result);
    if (items == null)
      return;
    const seen = new Set;
    for (const item of items) {
      if (!item || typeof item !== "object")
        continue;
      const sid = item.sessionID || item.sessionId || sessionID;
      const id = getPermissionRequestId(null, item, sid);
      if (!id)
        continue;
      seen.add(id);
      const prev = pendingPermissions.get(id) || null;
      pendingPermissions.set(id, {
        id,
        sessionID: sid,
        action: item.action ?? prev?.action ?? null,
        resources: normalizePermissionResources(item.resources ?? prev?.resources),
        save: item.save ?? prev?.save ?? null,
        metadata: item.metadata ?? prev?.metadata ?? null,
        source: item.source ?? prev?.source ?? null,
        message: item.message ?? prev?.message ?? null,
        askedAt: prev?.askedAt ?? item.askedAt ?? Date.now()
      });
    }
    for (const [rid, record] of Array.from(pendingPermissions.entries())) {
      if (record.sessionID === sessionID && !seen.has(rid))
        pendingPermissions.delete(rid);
    }
  }
  function hasRunningJobFor(sessionID) {
    for (const job of jobs.values()) {
      if (job.sessionID === sessionID || job.childSessionID === sessionID)
        return true;
    }
    return false;
  }
  function hasRunningShell(sessionID) {
    for (const sid of shells.values()) {
      if (sid === sessionID)
        return true;
    }
    return false;
  }
  function hasPendingInbox(sessionID) {
    for (const item of inbox.values()) {
      if (item.sessionID === sessionID)
        return true;
    }
    return false;
  }
  function pendingInboxCount(sessionID) {
    let count = 0;
    for (const item of inbox.values()) {
      if (item.sessionID === sessionID)
        count += 1;
    }
    return count;
  }
  function normalizeFormList(result) {
    if (Array.isArray(result))
      return result;
    if (!result || typeof result !== "object")
      return null;
    if (Array.isArray(result.data))
      return result.data;
    if (Array.isArray(result.items))
      return result.items;
    if (Array.isArray(result.forms))
      return result.forms;
    if (result.data && typeof result.data === "object") {
      const dataObj = result.data;
      if (Array.isArray(dataObj.forms))
        return dataObj.forms;
      if (Array.isArray(dataObj.items))
        return dataObj.items;
      if (Array.isArray(dataObj.entries))
        return dataObj.entries;
      if (dataObj.id != null || dataObj.formID != null)
        return [dataObj];
    }
    if (result.id != null || result.formID != null)
      return [result];
    return null;
  }
  function normalizeFormRecord(raw, fallbackSessionID = null, prev = null) {
    if (!raw || typeof raw !== "object")
      return null;
    const formObj = raw.form && typeof raw.form === "object" ? raw.form : raw;
    const rawId = formObj.id ?? formObj.formID ?? raw.formID ?? null;
    if (rawId == null || String(rawId).trim() === "")
      return null;
    const sessionID = formObj.sessionID || formObj.sessionId || raw.sessionID || raw.sessionId || fallbackSessionID || prev?.sessionID || null;
    if (!sessionID)
      return null;
    return {
      ...prev || {},
      ...formObj,
      id: rawId,
      sessionID,
      title: typeof formObj.title === "string" ? formObj.title : typeof prev?.title === "string" ? prev.title : "",
      metadata: formObj.metadata ?? prev?.metadata ?? null,
      fields: Array.isArray(formObj.fields) ? formObj.fields : Array.isArray(prev?.fields) ? prev.fields : [],
      createdAt: prev?.createdAt ?? formObj.createdAt ?? raw.createdAt ?? Date.now()
    };
  }
  function cloneFormRecord(record) {
    if (!record || typeof record !== "object")
      return record;
    return {
      ...record,
      fields: Array.isArray(record.fields) ? record.fields.map((field) => field && typeof field === "object" ? { ...field } : field) : []
    };
  }
  function getPendingForms(sessionID = null) {
    const out = [];
    for (const record of pendingForms.values()) {
      if (sessionID == null || record.sessionID === sessionID)
        out.push(cloneFormRecord(record));
    }
    return out;
  }
  function getPendingForm(formID, sessionID = null) {
    if (formID == null)
      return null;
    const record = pendingForms.get(String(formID));
    if (!record)
      return null;
    if (sessionID != null && record.sessionID !== sessionID)
      return null;
    return cloneFormRecord(record);
  }
  function clearPendingForm(formID) {
    if (formID == null)
      return false;
    return pendingForms.delete(String(formID));
  }
  function clearFormsForSession(sessionID) {
    if (!sessionID)
      return;
    for (const [key, record] of Array.from(pendingForms.entries())) {
      if (record.sessionID === sessionID)
        pendingForms.delete(key);
    }
  }
  async function refreshPendingForms(sessionID) {
    if (!sessionID)
      return [];
    if (!ctx?.session?.form || typeof ctx.session.form.list !== "function") {
      return getPendingForms(sessionID);
    }
    let result;
    try {
      result = await ctx.session.form.list({ sessionID });
    } catch (err) {
      log(ctx, `\u5237\u65B0\u5F85\u56DE\u7B54\u8868\u5355\u5931\u8D25 ${sessionID}:`, err?.message || err);
      return getPendingForms(sessionID);
    }
    const items = normalizeFormList(result);
    if (items == null)
      return getPendingForms(sessionID);
    const seen = new Set;
    for (const item of items) {
      if (!item || typeof item !== "object")
        continue;
      const idGuess = item.id ?? item.formID ?? item.form?.id ?? null;
      const prev = idGuess != null ? pendingForms.get(String(idGuess)) || null : null;
      const record = normalizeFormRecord(item, sessionID, prev);
      if (!record)
        continue;
      if (record.sessionID === sessionID)
        seen.add(String(record.id));
      pendingForms.set(String(record.id), record);
    }
    for (const [key, record] of Array.from(pendingForms.entries())) {
      if (record.sessionID === sessionID && !seen.has(key))
        pendingForms.delete(key);
    }
    return getPendingForms(sessionID);
  }
  async function getPendingFormsCount(sessionID) {
    const list = await refreshPendingForms(sessionID);
    return Array.isArray(list) ? list.length : 0;
  }
  function resolveDirectory(info) {
    return info?.location?.directory || ctx?.location?.directory || null;
  }
  function cacheSession(info, { merge = false } = {}) {
    if (!info || typeof info !== "object")
      return null;
    const id = info.id || info.sessionID;
    if (!id)
      return null;
    const prev = sessions.get(id) || null;
    const next = merge && prev ? { ...prev, ...info, id } : { ...info, id };
    sessions.set(id, next);
    if (next.parentID && next.parentID !== id)
      addChild(next.parentID, id);
    return next;
  }
  function peekSession(sessionID) {
    return sessions.get(sessionID) || null;
  }
  async function refreshSession(sessionID) {
    if (!sessionID)
      return null;
    try {
      const res = await ctx.session.get({ sessionID });
      const info = res?.data ?? res;
      if (info && typeof info === "object") {
        const cached = sessions.get(sessionID) || null;
        const merged = { ...info, id: info.id || sessionID };
        if (merged.location == null && cached?.location != null)
          merged.location = cached.location;
        if (merged.parentID === undefined && cached?.parentID !== undefined)
          merged.parentID = cached.parentID;
        sessions.set(sessionID, merged);
        if (merged.parentID && merged.parentID !== sessionID)
          addChild(merged.parentID, sessionID);
        return merged;
      }
      return sessions.get(sessionID) || null;
    } catch (err) {
      log(ctx, `\u8BFB\u53D6\u4F1A\u8BDD\u4FE1\u606F\u5931\u8D25 ${sessionID}:`, err?.message || err);
      return sessions.get(sessionID) || null;
    }
  }
  async function getSessionInfo(sessionID, { refresh = false } = {}) {
    if (!refresh) {
      const cached = sessions.get(sessionID);
      if (cached)
        return cached;
    }
    return refreshSession(sessionID);
  }
  function forgetSession(sessionID) {
    if (!sessionID)
      return;
    try {
      watchManager?.cleanupSession?.(sessionID);
    } catch (err) {
      logError(ctx, `\u6E05\u7406 watch \u4F1A\u8BDD\u72B6\u6001\u5931\u8D25 ${sessionID}:`, err);
    }
    running.delete(sessionID);
    outcomes.delete(sessionID);
    lastErrors.delete(sessionID);
    lastInterruptReasons.delete(sessionID);
    syntheticPending.delete(sessionID);
    fixedTitles.delete(sessionID);
    fixedTitleWriteAttempts.delete(sessionID);
    fixedTitleUpdateInFlight.delete(sessionID);
    supervisorIds.delete(sessionID);
    clearPermissionsForSession(sessionID);
    clearFormsForSession(sessionID);
    for (const job of Array.from(jobs.values())) {
      if (job.sessionID === sessionID || job.childSessionID === sessionID)
        jobs.delete(job.id);
    }
    for (const [shellID, sid] of Array.from(shells.entries())) {
      if (sid === sessionID)
        shells.delete(shellID);
    }
    for (const [inboxID, item] of Array.from(inbox.entries())) {
      if (item.sessionID === sessionID)
        inbox.delete(inboxID);
    }
    const cached = sessions.get(sessionID);
    sessions.delete(sessionID);
    if (cached?.parentID)
      removeChild(cached.parentID, sessionID);
    for (const [parentID, set] of Array.from(children.entries())) {
      if (parentID === sessionID) {
        children.delete(parentID);
        continue;
      }
      if (set.has(sessionID)) {
        set.delete(sessionID);
        if (set.size === 0)
          children.delete(parentID);
      }
    }
  }
  function forgetSessions(sessionIDs) {
    if (!Array.isArray(sessionIDs)) {
      if (sessionIDs)
        forgetSession(sessionIDs);
      return;
    }
    for (const id of sessionIDs)
      forgetSession(id);
  }
  async function fetchAgentDefaultModel(agentName) {
    if (!agentName || typeof ctx?.agent?.list !== "function")
      return null;
    try {
      const res = await ctx.agent.list();
      const agents = normalizeAgentList(res);
      const key = String(agentName).trim().toLowerCase();
      let found = agents.find((a) => a && typeof a.id === "string" && a.id.trim().toLowerCase() === key);
      if (!found) {
        found = agents.find((a) => a && typeof a.name === "string" && a.name.trim().toLowerCase() === key);
      }
      if (!found)
        return null;
      return normalizeModelRef(found.model);
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6 agent \u9ED8\u8BA4\u6A21\u578B\u5931\u8D25\uFF08agent=${agentName}\uFF09:`, err);
      return null;
    }
  }
  async function fetchGlobalDefaultModel(directory) {
    if (!ctx?.model || typeof ctx.model.default !== "function")
      return null;
    const calls = [];
    if (directory)
      calls.push(() => ctx.model.default({ location: { directory } }));
    calls.push(() => ctx.model.default());
    for (const call of calls) {
      try {
        const res = await call();
        const info = res?.data ?? res;
        const model = normalizeModelRef(info?.model ?? info);
        if (model)
          return model;
      } catch (err) {
        logError(ctx, `\u8BFB\u53D6\u5168\u5C40\u9ED8\u8BA4\u6A21\u578B\u5931\u8D25${directory ? `\uFF08${directory}\uFF09` : ""}:`, err);
      }
    }
    return null;
  }
  async function resolveModelWithFallback(info, { latestModel = null, directory = null } = {}) {
    const dir = directory || resolveDirectory(info) || null;
    const infoModel = normalizeModelRef(info?.model);
    if (infoModel)
      return { model: infoModel, source: "session" };
    const latest = normalizeModelRef(latestModel);
    if (latest)
      return { model: latest, source: "latest_message" };
    const agentModel = await fetchAgentDefaultModel(info?.agent);
    if (agentModel)
      return { model: agentModel, source: "agent_default" };
    const globalModel = await fetchGlobalDefaultModel(dir);
    if (globalModel)
      return { model: globalModel, source: "global_default" };
    return { model: null, source: null };
  }
  async function resolveDefaultModelForAgent(agentName, directory) {
    const dir = directory || ctx?.location?.directory || null;
    const agentModel = await fetchAgentDefaultModel(agentName);
    if (agentModel)
      return { model: agentModel, source: "agent_default" };
    const globalModel = await fetchGlobalDefaultModel(dir);
    if (globalModel)
      return { model: globalModel, source: "global_default" };
    return { model: null, source: null };
  }
  async function fetchModelInfoFor(modelRef, directory) {
    const ref = normalizeModelRef(modelRef);
    if (!ref || !ctx?.model || typeof ctx.model.list !== "function")
      return null;
    const attempts = [];
    if (directory)
      attempts.push({ location: { directory } });
    attempts.push(undefined);
    for (const input of attempts) {
      try {
        const res = input ? await ctx.model.list(input) : await ctx.model.list();
        const info = findModelInfo(res, ref);
        if (info)
          return info;
      } catch (err) {
        logError(ctx, `\u8BFB\u53D6\u6A21\u578B\u4FE1\u606F\u5931\u8D25${directory ? `\uFF08${directory}\uFF09` : ""}:`, err);
      }
    }
    return null;
  }
  async function enforceSupervisorTitleFor(idOrInfo) {
    let info = typeof idOrInfo === "string" ? sessions.get(idOrInfo) : idOrInfo;
    const id = typeof idOrInfo === "string" ? idOrInfo : info?.id || info?.sessionID;
    if (!id)
      return false;
    if (!supervisorIds.has(id) && info?.agent !== "supervisor" && sessions.get(id)?.agent !== "supervisor") {
      return false;
    }
    supervisorIds.add(id);
    if (!info || info.agent == null || info.title === undefined) {
      const fresh = await refreshSession(id);
      if (fresh)
        info = fresh;
    }
    if (!info || info.agent !== "supervisor")
      return false;
    const targetTitle = buildSupervisorSessionTitle(ctx, info);
    if (info.title === targetTitle)
      return false;
    const changed = await ensureSupervisorTitle(ctx, info, { title: targetTitle });
    if (changed) {
      const cached = sessions.get(id);
      if (cached)
        cached.title = targetTitle;
      info.title = targetTitle;
    }
    return changed;
  }
  async function checkSupervisorTitle(sessionID) {
    if (!sessionID)
      return false;
    if (!supervisorIds.has(sessionID) && sessions.get(sessionID)?.agent !== "supervisor") {
      return false;
    }
    supervisorIds.add(sessionID);
    const fresh = await refreshSession(sessionID);
    if (!fresh || fresh.agent !== "supervisor")
      return false;
    const targetTitle = buildSupervisorSessionTitle(ctx, fresh);
    if (fresh.title === targetTitle)
      return false;
    const changed = await ensureSupervisorTitle(ctx, fresh, { title: targetTitle });
    if (changed) {
      const cachedNow = sessions.get(sessionID);
      if (cachedNow)
        cachedNow.title = targetTitle;
    }
    return changed;
  }
  async function scanSupervisorSessions() {
    try {
      const res = await ctx.session.list({ limit: 100 });
      const list = normalizeSessionList(res);
      let fixed = 0;
      for (const s of list) {
        if (!s || s.agent !== "supervisor")
          continue;
        const id = s.id || s.sessionID;
        if (!id)
          continue;
        supervisorIds.add(id);
        cacheSession(s);
        if (await enforceSupervisorTitleFor(s))
          fixed += 1;
      }
      if (fixed > 0)
        log(ctx, `\u5DF2\u56FA\u5B9A ${fixed} \u4E2A supervisor \u4F1A\u8BDD\u6807\u9898`);
      return fixed;
    } catch (err) {
      logError(ctx, "\u626B\u63CF supervisor \u4F1A\u8BDD\u5931\u8D25:", err);
      return 0;
    }
  }
  function deriveState(sessionID, info) {
    const mergedInfo = info ?? sessions.get(sessionID) ?? null;
    const outcome = outcomes.get(sessionID) ?? mergedInfo?.outcome ?? null;
    return computeDerivedState({
      running: running.has(sessionID),
      permissionWaiting: hasPendingPermissions(sessionID),
      outcome,
      info: mergedInfo
    });
  }
  async function listChildrenFromHost(parentID, directory) {
    const input = { parentID, limit: 100 };
    if (directory)
      input.directory = directory;
    try {
      const res = await ctx.session.list(input);
      return normalizeSessionList(res);
    } catch (err) {
      logError(ctx, `\u5217\u51FA\u5B50\u4F1A\u8BDD\u5931\u8D25 parentID=${parentID}:`, err?.message || err);
      return [];
    }
  }
  async function getDescendants(sessionID, opts = {}) {
    const maxDepth = opts.maxDepth ?? MAX_DESCENDANT_DEPTH;
    const rootInfo = opts.rootInfo ?? sessions.get(sessionID) ?? null;
    const rootDir = resolveDirectory(rootInfo);
    const visited = new Set([sessionID]);
    const result = [];
    let frontier = [{ id: sessionID, depth: 0, directory: rootDir }];
    while (frontier.length > 0) {
      const next = [];
      for (const node of frontier) {
        if (node.depth >= maxDepth)
          continue;
        const listed = await listChildrenFromHost(node.id, node.directory || rootDir);
        const candidates = new Map;
        for (const child of listed) {
          if (child && child.id)
            candidates.set(child.id, child);
        }
        for (const cachedChildID of children.get(node.id) || []) {
          if (!candidates.has(cachedChildID))
            candidates.set(cachedChildID, null);
        }
        for (const [childID, listedInfo] of candidates) {
          if (visited.has(childID))
            continue;
          visited.add(childID);
          const fresh = await refreshSession(childID) || listedInfo || sessions.get(childID) || null;
          const derived = deriveState(childID, fresh);
          const entry = {
            id: childID,
            parentID: node.id,
            depth: node.depth + 1,
            title: fresh?.title || "",
            agent: fresh?.agent ?? null,
            model: fresh?.model ?? null,
            state: derived.state,
            outcome: derived.outcome,
            running: running.has(childID) || isTimeBusy(fresh?.time),
            permissionWaiting: hasPendingPermissions(childID),
            info: fresh
          };
          result.push(entry);
          next.push({
            id: childID,
            depth: node.depth + 1,
            directory: resolveDirectory(fresh) || node.directory || rootDir
          });
        }
      }
      frontier = next;
    }
    return result;
  }
  async function isSettledDetailed(sessionID, providedInfo) {
    const no = (reason) => ({ settled: false, reason });
    const fresh = providedInfo ?? await refreshSession(sessionID);
    if (!fresh && !running.has(sessionID) && !outcomes.has(sessionID) && !sessions.has(sessionID)) {
      return no("\u4F1A\u8BDD\u4FE1\u606F\u4E0D\u53EF\u7528");
    }
    if (running.has(sessionID))
      return no("execution \u4ECD\u5728\u8FD0\u884C\uFF08\u4E8B\u4EF6\u72B6\u6001\uFF09");
    if (isTimeBusy(fresh?.time)) {
      return no("session.time.busy \u665A\u4E8E idle\uFF08\u6216 idle \u7F3A\u5931\uFF09\uFF0C\u4ECD\u5728\u8FD0\u884C");
    }
    if (syntheticPending.has(sessionID)) {
      return no("\u6536\u5230\u65B0\u7684 synthetic \u6D88\u606F\uFF0C\u7B49\u5F85\u65B0\u4E00\u8F6E\u6267\u884C");
    }
    if (hasPendingPermissions(sessionID))
      return no("\u5B58\u5728\u672A\u5904\u7406\u7684\u6743\u9650\u8BF7\u6C42");
    if (hasPendingInbox(sessionID)) {
      return no(`\u5B58\u5728\u672A\u6295\u9012/\u672A\u5904\u7406\u7684 inbox \u6D88\u606F\uFF08${pendingInboxCount(sessionID)} \u6761\uFF09`);
    }
    const pendingFormsTotal = await getPendingFormsCount(sessionID);
    if (pendingFormsTotal > 0) {
      return no(`\u5B58\u5728\u672A\u56DE\u7B54\u7684\u8868\u5355/\u95EE\u9898\uFF08${pendingFormsTotal} \u4E2A\uFF09`);
    }
    const descendants = await getDescendants(sessionID, { rootInfo: fresh });
    const descendantIds = new Set(descendants.map((d) => d.id));
    for (const d of descendants) {
      if (d.running || d.state === "running") {
        return no(`\u540E\u4EE3\u4F1A\u8BDD ${d.id} \u4ECD\u5728\u8FD0\u884C`);
      }
      if (d.permissionWaiting || d.state === "permission-waiting") {
        return no(`\u540E\u4EE3\u4F1A\u8BDD ${d.id} \u6B63\u5728\u7B49\u5F85\u6743\u9650`);
      }
      if (hasRunningJobFor(d.id))
        return no(`\u540E\u4EE3\u4F1A\u8BDD ${d.id} \u6709\u8FD0\u884C\u4E2D\u7684\u540E\u53F0 job`);
      if (hasRunningShell(d.id))
        return no(`\u540E\u4EE3\u4F1A\u8BDD ${d.id} \u6709\u8FD0\u884C\u4E2D\u7684 shell`);
    }
    for (const job of jobs.values()) {
      if (job.sessionID === sessionID || job.childSessionID === sessionID || descendantIds.has(job.sessionID) || job.childSessionID && descendantIds.has(job.childSessionID)) {
        return no(`\u5B58\u5728\u8FD0\u884C\u4E2D\u7684\u540E\u53F0 job ${job.id}\uFF08kind=${job.kind || "unknown"}\uFF09`);
      }
    }
    if (hasRunningShell(sessionID))
      return no("\u5B58\u5728\u8FD0\u884C\u4E2D\u7684 shell");
    const outcome = outcomes.get(sessionID) ?? fresh?.outcome ?? null;
    if (outcome !== "succeeded") {
      return no(`outcome \u4E0D\u662F succeeded\uFF08\u5F53\u524D\uFF1A${outcome ?? "\u672A\u77E5"}\uFF09`);
    }
    try {
      const raw = await ctx.session.context({ sessionID });
      const messages = normalizeMessages(raw);
      for (const msg of messages) {
        if (msg && msg.type === "shell" && msg.status === "running") {
          return no("\u4E0A\u4E0B\u6587\u4E2D\u5B58\u5728\u8FD0\u884C\u4E2D\u7684 shell \u6D88\u606F");
        }
      }
      const hasAssistantText = messages.some((msg) => msg && msg.type === "assistant" && extractAssistantText(msg).trim() !== "");
      if (!hasAssistantText)
        return no("\u6CA1\u6709\u53EF\u4F9B\u8BFB\u53D6\u7684 assistant \u6587\u672C\u8F93\u51FA");
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6\u4F1A\u8BDD\u4E0A\u4E0B\u6587\u5931\u8D25\uFF08impact: settled \u5224\u5B9A\u8DF3\u8FC7\u8F93\u51FA\u68C0\u67E5\uFF09${sessionID}:`, err?.message || err);
    }
    return { settled: true, reason: "ok" };
  }
  async function isSettled(sessionID, info) {
    try {
      const result = await isSettledDetailed(sessionID, info);
      return result.settled;
    } catch (err) {
      logError(ctx, `isSettled \u68C0\u67E5\u5F02\u5E38 ${sessionID}:`, err);
      return false;
    }
  }
  async function getStatusDetails(sessionID, opts = {}) {
    const { includeDescendants = false, includeOutput = true } = opts;
    try {
      await refreshPendingPermissions(sessionID);
    } catch (err) {
      log(ctx, `\u5237\u65B0\u5F85\u5904\u7406\u6743\u9650\u5931\u8D25 ${sessionID}:`, err?.message || err);
    }
    try {
      await refreshPendingForms(sessionID);
    } catch (err) {
      log(ctx, `\u5237\u65B0\u5F85\u56DE\u7B54\u8868\u5355\u5931\u8D25 ${sessionID}:`, err?.message || err);
    }
    let info = await refreshSession(sessionID);
    if (!info) {
      const cached = sessions.get(sessionID);
      if (!cached) {
        const err = new Error(`\u4F1A\u8BDD\u4E0D\u5B58\u5728\u6216\u65E0\u6CD5\u8BFB\u53D6\uFF1A${sessionID}`);
        err.code = "SESSION_NOT_FOUND";
        throw err;
      }
      info = cached;
    }
    const derived = deriveState(sessionID, info);
    let settled = false;
    let settledReason = null;
    try {
      const check = await isSettledDetailed(sessionID, info);
      settled = check.settled;
      settledReason = check.reason;
    } catch (err) {
      logError(ctx, `\u8BA1\u7B97 settled \u5931\u8D25 ${sessionID}:`, err);
      settled = false;
      settledReason = "\u68C0\u67E5 settled \u65F6\u53D1\u751F\u5F02\u5E38";
    }
    const descendants = await getDescendants(sessionID, { rootInfo: info });
    const activeDescendants = descendants.filter((d) => d.running || d.state === "running" || d.permissionWaiting || d.state === "permission-waiting" || hasRunningJobFor(d.id) || hasRunningShell(d.id)).map((d) => ({
      id: d.id,
      title: d.title,
      agent: d.agent,
      state: d.state,
      outcome: d.outcome,
      parentID: d.parentID,
      depth: d.depth
    }));
    let lastOutput = null;
    let lastOutputError = null;
    let contextMessages = null;
    if (includeOutput) {
      try {
        const raw = await ctx.session.context({ sessionID });
        const messages = normalizeMessages(raw);
        contextMessages = messages;
        const text = findLastAssistantText(messages);
        if (text) {
          lastOutput = {
            text,
            fullLength: text.length,
            truncated: text.length > OUTPUT_PREVIEW_CHARS,
            preview: shorten(text, OUTPUT_PREVIEW_CHARS)
          };
        }
      } catch (err) {
        logError(ctx, `\u8BFB\u53D6\u4F1A\u8BDD\u8F93\u51FA\u5931\u8D25 ${sessionID}:`, err?.message || err);
        lastOutputError = err?.message || String(err);
      }
    }
    const directory = resolveDirectory(info);
    const modelResolution = await resolveModelWithFallback(info, {
      latestModel: contextMessages ? findLatestAssistantModel(contextMessages) : null,
      directory
    });
    const modelInfo = modelResolution.model ? await fetchModelInfoFor(modelResolution.model, directory) : null;
    const failureReason = lastErrors.get(sessionID) ?? (contextMessages ? findLatestAssistantError(contextMessages) : null) ?? null;
    const interruptReason = lastInterruptReasons.get(sessionID) ?? null;
    const pendingPermissionsForSession = getPendingPermissions(sessionID);
    const pendingFormsForSession = getPendingForms(sessionID);
    const project = describeProject(ctx, info);
    return {
      sessionID,
      title: info?.title || "(\u65E0\u6807\u9898)",
      agent: info?.agent ?? null,
      model: modelResolution.model,
      modelSource: modelResolution.source,
      modelName: modelInfo?.name ?? null,
      modelLimit: modelInfo?.limit ?? null,
      directory,
      ...project,
      state: derived.state,
      outcome: derived.outcome,
      failureReason,
      interruptReason,
      settled,
      settledReason,
      permissionWaiting: hasPendingPermissions(sessionID),
      pendingPermissionCount: pendingPermissionCount(sessionID),
      pendingPermissions: pendingPermissionsForSession,
      pendingInboxCount: pendingInboxCount(sessionID),
      pendingForms: pendingFormsForSession,
      pendingFormsCount: pendingFormsForSession.length,
      createdAt: info?.time?.created ?? null,
      updatedAt: info?.time?.updated ?? null,
      busy: isTimeBusy(info?.time),
      descendants: includeDescendants ? descendants : undefined,
      descendantCount: descendants.length,
      activeDescendants,
      lastOutput,
      lastOutputError,
      lastOutputOmitted: !includeOutput
    };
  }
  async function getSessionDetails(sessionID) {
    const base = await getStatusDetails(sessionID, {
      includeDescendants: false,
      includeOutput: false
    });
    const info = await getSessionInfo(sessionID) || {};
    const directory = base.directory || resolveDirectory(info) || null;
    const cumulativeTokens = summarizeTokenUsage(info.tokens);
    const cost = typeof info.cost === "number" && Number.isFinite(info.cost) ? info.cost : null;
    let latestCall = null;
    let messages = null;
    try {
      const raw = await ctx.session.context({ sessionID });
      messages = normalizeMessages(raw);
      latestCall = findLatestAssistantUsage(messages);
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6\u4F1A\u8BDD\u6700\u8FD1\u8C03\u7528\u7528\u91CF\u5931\u8D25 ${sessionID}:`, err);
    }
    const latestMessageModel = messages ? findLatestAssistantModel(messages) : null;
    const modelResolution = await resolveModelWithFallback(info, {
      latestModel: latestMessageModel ?? latestCall?.model ?? null,
      directory
    });
    const modelRef = modelResolution.model;
    const modelInfo = modelRef ? await fetchModelInfoFor(modelRef, directory) : null;
    const contextLimit = modelInfo?.limit?.context != null && Number.isFinite(Number(modelInfo.limit.context)) ? Number(modelInfo.limit.context) : null;
    const latestInputContext = latestCall?.usage?.inputContext != null ? latestCall.usage.inputContext : null;
    const contextUsagePercent = latestInputContext != null && contextLimit != null && contextLimit > 0 ? latestInputContext / contextLimit * 100 : null;
    const failureReason = base.failureReason ?? lastErrors.get(sessionID) ?? (messages ? findLatestAssistantError(messages) : null) ?? null;
    const interruptReason = base.interruptReason ?? lastInterruptReasons.get(sessionID) ?? null;
    return {
      ...base,
      ...describeProject(ctx, info),
      parentID: info.parentID ?? null,
      model: modelRef,
      modelSource: modelResolution.source,
      modelName: modelInfo?.name ?? null,
      modelLimit: modelInfo?.limit ?? null,
      failureReason,
      interruptReason,
      cumulativeTokens,
      cost,
      latestCall,
      latestInputContext,
      contextLimit,
      contextUsagePercent
    };
  }
  function registerFixedTitle(sessionID, title) {
    if (!sessionID)
      return null;
    if (typeof title !== "string" || title.trim() === "")
      return null;
    const normalized = title.trim();
    fixedTitles.set(sessionID, normalized);
    fixedTitleWriteAttempts.delete(sessionID);
    const cached = sessions.get(sessionID);
    if (cached && cached.title !== normalized) {
      sessions.set(sessionID, { ...cached, title: normalized });
    }
    return normalized;
  }
  function releaseFixedTitle(sessionID) {
    if (!sessionID)
      return false;
    fixedTitleWriteAttempts.delete(sessionID);
    return fixedTitles.delete(sessionID);
  }
  function getFixedTitle(sessionID) {
    if (!sessionID)
      return null;
    return fixedTitles.get(sessionID) ?? null;
  }
  async function writeBackFixedTitle(sessionID, fixedTitle) {
    if (!sessionID || !fixedTitle)
      return false;
    if (fixedTitleUpdateInFlight.has(sessionID))
      return false;
    fixedTitleUpdateInFlight.add(sessionID);
    try {
      if (!ctx?.session || typeof ctx.session.update !== "function") {
        logError(ctx, `\u5199\u56DE\u56FA\u5B9A\u6807\u9898\u5931\u8D25 ${sessionID}: ctx.session.update \u4E0D\u53EF\u7528`);
        return false;
      }
      await ctx.session.update({ sessionID, title: fixedTitle });
      const cached = sessions.get(sessionID);
      if (cached)
        sessions.set(sessionID, { ...cached, title: fixedTitle });
      else
        sessions.set(sessionID, { id: sessionID, title: fixedTitle });
      return true;
    } catch (err) {
      logError(ctx, `\u5199\u56DE\u56FA\u5B9A\u6807\u9898\u5931\u8D25 ${sessionID}:`, err);
      return false;
    } finally {
      fixedTitleUpdateInFlight.delete(sessionID);
    }
  }
  async function triggerSettledCheck(sessionID) {
    if (!sessionID || stopped)
      return;
    try {
      await watchManager?.handleSettledCheck?.(ctx, sessionID, api);
    } catch (err) {
      logError(ctx, `watch settled \u68C0\u67E5\u5931\u8D25 ${sessionID}:`, err);
    }
  }
  async function handleEvent(ev) {
    if (!ev || typeof ev !== "object")
      return;
    const type = typeof ev.type === "string" ? ev.type : "";
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    let watchEvent = ev;
    const settledTargets = new Set;
    const addSettledTarget = (id) => {
      if (id)
        settledTargets.add(id);
    };
    switch (type) {
      case "session.created": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        const info = {
          id,
          parentID: data.parentID,
          projectID: data.projectID,
          title: data.title,
          agent: data.agent,
          model: data.model,
          location: data.location || (ev.location?.directory ? { directory: ev.location.directory } : undefined),
          metadata: data.metadata,
          time: data.time || { created: ev.created, updated: ev.created },
          outcome: data.outcome
        };
        const cached = cacheSession(info);
        if (data.agent === "supervisor" || cached?.agent === "supervisor") {
          supervisorIds.add(id);
          await enforceSupervisorTitleFor(id);
        }
        break;
      }
      case "session.deleted": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        forgetSession(id);
        break;
      }
      case "session.renamed": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        const newTitle = typeof data.title === "string" ? data.title : undefined;
        const cached = sessions.get(id);
        if (cached) {
          sessions.set(id, { ...cached, title: newTitle ?? cached.title });
        } else if (newTitle !== undefined) {
          cacheSession({ id, title: newTitle });
        }
        const isSupervisor = supervisorIds.has(id) || sessions.get(id)?.agent === "supervisor";
        if (isSupervisor) {
          releaseFixedTitle(id);
          await checkSupervisorTitle(id);
          break;
        }
        const fixed = fixedTitles.get(id);
        if (fixed && newTitle !== undefined && newTitle !== fixed && !fixedTitleUpdateInFlight.has(id)) {
          const attempts = fixedTitleWriteAttempts.get(id) || 0;
          if (attempts >= MAX_FIXED_TITLE_WRITE_ATTEMPTS) {
            logError(ctx, `\u56FA\u5B9A\u6807\u9898\u5199\u56DE\u6B21\u6570\u8D85\u8FC7\u4E0A\u9650\uFF08${MAX_FIXED_TITLE_WRITE_ATTEMPTS}\uFF09 ${id}: \u671F\u671B="${fixed}" \u5F53\u524D="${newTitle}"\uFF0C\u5DF2\u91CA\u653E\u56FA\u5B9A\u6807\u9898`);
            releaseFixedTitle(id);
          } else {
            fixedTitleWriteAttempts.set(id, attempts + 1);
            await writeBackFixedTitle(id, fixed);
          }
        }
        break;
      }
      case "session.moved": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        const cached = sessions.get(id);
        const patch = { id };
        if (data.location !== undefined)
          patch.location = data.location;
        if (data.projectID !== undefined)
          patch.projectID = data.projectID;
        if (data.subpath !== undefined)
          patch.subpath = data.subpath;
        if (data.directory !== undefined)
          patch.directory = data.directory;
        if (cached)
          sessions.set(id, { ...cached, ...patch });
        else
          cacheSession(patch);
        break;
      }
      case "session.execution.started": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        running.add(id);
        outcomes.delete(id);
        lastErrors.delete(id);
        lastInterruptReasons.delete(id);
        syntheticPending.delete(id);
        if (supervisorIds.has(id) || sessions.get(id)?.agent === "supervisor") {
          await checkSupervisorTitle(id);
        }
        break;
      }
      case "session.execution.succeeded": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        running.delete(id);
        outcomes.set(id, "succeeded");
        syntheticPending.delete(id);
        releaseFixedTitle(id);
        if (supervisorIds.has(id) || sessions.get(id)?.agent === "supervisor") {
          await checkSupervisorTitle(id);
        }
        addSettledTarget(id);
        break;
      }
      case "session.execution.failed": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        running.delete(id);
        outcomes.set(id, "failed");
        syntheticPending.delete(id);
        releaseFixedTitle(id);
        const reason = formatErrorReason(data.error ?? data.reason);
        if (reason)
          lastErrors.set(id, reason);
        break;
      }
      case "session.step.failed": {
        const id = data.sessionID || data.sessionId || data.id;
        if (!id)
          break;
        const reason = formatErrorReason(data.error ?? data.reason);
        if (reason)
          lastErrors.set(id, reason);
        break;
      }
      case "session.execution.interrupted": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        running.delete(id);
        outcomes.set(id, "interrupted");
        syntheticPending.delete(id);
        releaseFixedTitle(id);
        const reason = formatErrorReason(data.reason ?? data.error);
        if (reason)
          lastInterruptReasons.set(id, reason);
        break;
      }
      case "session.synthetic": {
        const id = data.sessionID || data.sessionId || data.id;
        if (!id)
          break;
        syntheticPending.add(id);
        break;
      }
      case "session.inbox.enqueued": {
        const inboxID = data.inboxID ?? data.id ?? data.item?.id;
        const sessionID = data.sessionID || data.sessionId || data.item?.sessionID || data.item?.sessionId || data.sessions?.sessionID;
        if (!inboxID || !sessionID) {
          log(ctx, "\u5FFD\u7565\u65E0\u6CD5\u89E3\u6790\u7684 session.inbox.enqueued \u4E8B\u4EF6:", ev?.id);
          break;
        }
        const item = data.item && typeof data.item === "object" ? data.item : {};
        inbox.set(inboxID, {
          sessionID,
          delivery: item.delivery ?? data.delivery ?? null,
          kind: item.kind ?? item.type ?? null
        });
        break;
      }
      case "session.inbox.delivered":
      case "session.inbox.cancelled": {
        const inboxID = data.inboxID ?? data.id ?? data.item?.id;
        const prev = inboxID ? inbox.get(inboxID) : null;
        const sessionID = data.sessionID || data.sessionId || data.item?.sessionID || data.item?.sessionId || data.sessions?.sessionID || prev?.sessionID || null;
        if (inboxID)
          inbox.delete(inboxID);
        if (sessionID && type === "session.inbox.cancelled")
          addSettledTarget(sessionID);
        break;
      }
      case "session.inbox.delivery.changed": {
        const inboxID = data.inboxID ?? data.id ?? data.item?.id;
        if (inboxID && inbox.has(inboxID)) {
          const rec = inbox.get(inboxID);
          inbox.set(inboxID, {
            ...rec,
            delivery: data.delivery ?? data.item?.delivery ?? rec.delivery ?? null
          });
        }
        break;
      }
      case "form.created": {
        const rawForm = data.form && typeof data.form === "object" ? data.form : data;
        const idGuess = rawForm.id ?? rawForm.formID ?? data.formID ?? data.id ?? null;
        if (idGuess == null) {
          log(ctx, "\u5FFD\u7565\u65E0\u6CD5\u89E3\u6790\u7684 form.created \u4E8B\u4EF6:", ev?.id);
          break;
        }
        const prev = pendingForms.get(String(idGuess)) || null;
        const record = normalizeFormRecord(data, null, prev);
        if (!record) {
          log(ctx, "\u5FFD\u7565\u65E0\u6CD5\u89E3\u6790\u7684 form.created \u4E8B\u4EF6:", ev?.id);
          break;
        }
        pendingForms.set(String(record.id), record);
        watchEvent = {
          ...ev,
          data: {
            ...data,
            sessionID: record.sessionID,
            formID: record.id,
            form: record
          }
        };
        break;
      }
      case "form.replied":
      case "form.cancelled": {
        const formID = data.id ?? data.formID ?? data.form?.id ?? data.form?.formID ?? null;
        let sessionID = data.sessionID || data.sessionId || data.form?.sessionID || data.form?.sessionId || null;
        const record = formID != null ? pendingForms.get(String(formID)) || null : null;
        if (!sessionID && record)
          sessionID = record.sessionID;
        if (formID != null)
          pendingForms.delete(String(formID));
        else if (sessionID)
          clearFormsForSession(sessionID);
        if (sessionID)
          addSettledTarget(sessionID);
        if (sessionID || formID != null) {
          watchEvent = {
            ...ev,
            data: {
              ...data,
              ...sessionID ? { sessionID } : {},
              ...formID != null ? { formID } : {}
            }
          };
        }
        break;
      }
      case "permission.asked": {
        const sessionID = data.sessionID || data.sessionId;
        if (!sessionID)
          break;
        const reqData = data.request && typeof data.request === "object" ? { ...data, ...data.request } : data;
        const permissionID = getPermissionRequestId(ev, reqData, sessionID);
        const prev = pendingPermissions.get(permissionID) || null;
        pendingPermissions.set(permissionID, {
          id: permissionID,
          sessionID,
          action: typeof reqData.action === "string" ? reqData.action : typeof reqData.permission === "string" ? reqData.permission : prev?.action ?? null,
          resources: normalizePermissionResources(reqData.resources ?? prev?.resources),
          save: reqData.save ?? prev?.save ?? null,
          metadata: reqData.metadata ?? prev?.metadata ?? null,
          source: reqData.source ?? prev?.source ?? null,
          message: typeof reqData.message === "string" ? reqData.message : prev?.message ?? null,
          askedAt: prev?.askedAt ?? Date.now()
        });
        break;
      }
      case "permission.replied": {
        const permissionID = data.id || data.permissionID || data.requestID || data.request?.id;
        let sessionID = data.sessionID || data.sessionId || null;
        const record = permissionID ? pendingPermissions.get(permissionID) : null;
        if (!sessionID && record)
          sessionID = record.sessionID;
        if (permissionID) {
          pendingPermissions.delete(permissionID);
        } else if (sessionID) {
          clearPermissionsForSession(sessionID);
        }
        if (sessionID)
          addSettledTarget(sessionID);
        if (sessionID && !data.sessionID) {
          watchEvent = { ...ev, data: { ...data, sessionID } };
        }
        break;
      }
      case "experimental.job.updated": {
        const rawInfo = data.info && typeof data.info === "object" ? data.info : data;
        const jobID = rawInfo.id || data.jobID;
        const prev = jobID ? jobs.get(jobID) : null;
        const sessionID = rawInfo.sessionID || rawInfo.sessionId || data.sessionID || prev?.sessionID || null;
        const status = typeof rawInfo.status === "string" ? rawInfo.status : "";
        const kind = rawInfo.kind || rawInfo.type || null;
        const childSessionID = rawInfo.childSessionID ?? rawInfo.childSessionId ?? prev?.childSessionID ?? null;
        if (!jobID || !sessionID || !status) {
          log(ctx, "\u5FFD\u7565\u65E0\u6CD5\u89E3\u6790\u7684 experimental.job.updated \u4E8B\u4EF6:", ev?.id, "data keys=", Object.keys(data));
          break;
        }
        if (status === "running") {
          jobs.set(jobID, {
            id: jobID,
            sessionID,
            status,
            kind,
            childSessionID,
            title: typeof rawInfo.title === "string" ? rawInfo.title : prev?.title ?? null,
            command: typeof rawInfo.command === "string" ? rawInfo.command : prev?.command ?? null
          });
        } else {
          jobs.delete(jobID);
          addSettledTarget(sessionID);
          if (childSessionID)
            addSettledTarget(childSessionID);
        }
        break;
      }
      case "session.shell.started": {
        const sessionID = data.sessionID || data.shell?.sessionID || data.info?.sessionID;
        const shellID = data.shell?.id || data.shellID || data.id || data.info?.id;
        if (!sessionID || !shellID) {
          log(ctx, `\u5FFD\u7565\u65E0\u6CD5\u89E3\u6790\u7684 ${type} \u4E8B\u4EF6:`, ev?.id);
          break;
        }
        shells.set(shellID, sessionID);
        break;
      }
      case "session.shell.ended": {
        const shellID = data.shell?.id || data.shellID || data.id || data.info?.id;
        let sessionID = data.sessionID || data.shell?.sessionID || data.info?.sessionID || null;
        if (shellID && shells.has(shellID)) {
          sessionID = shells.get(shellID);
          shells.delete(shellID);
        } else if (sessionID) {
          for (const [sidKey, ssid] of Array.from(shells.entries())) {
            if (ssid === sessionID) {
              shells.delete(sidKey);
              break;
            }
          }
        }
        if (sessionID)
          addSettledTarget(sessionID);
        break;
      }
      default: {
        if (type && !ignoredEventTypes.has(type)) {
          ignoredEventTypes.add(type);
          log(ctx, "\u5FFD\u7565\u672A\u5904\u7406\u4E8B\u4EF6\u7C7B\u578B:", type);
        }
        break;
      }
    }
    try {
      await watchManager?.handleSessionEvent?.(ctx, watchEvent, api);
    } catch (err) {
      logError(ctx, `watch \u4E8B\u4EF6\u5904\u7406\u5931\u8D25 ${type}:`, err);
    }
    for (const target of settledTargets) {
      await triggerSettledCheck(target);
    }
  }
  function start() {
    if (started)
      return loopPromise;
    started = true;
    loopPromise = (async () => {
      try {
        const iterable = ctx.event.subscribe();
        activeIterator = iterable[Symbol.asyncIterator]();
        while (!stopped) {
          let step;
          try {
            step = await activeIterator.next();
          } catch (err) {
            if (!stopped)
              logError(ctx, "\u4E8B\u4EF6\u6D41\u8BFB\u53D6\u5931\u8D25:", err);
            break;
          }
          if (stopped || step.done)
            break;
          try {
            await handleEvent(step.value);
          } catch (err) {
            logError(ctx, `\u5904\u7406\u4E8B\u4EF6\u5F02\u5E38\uFF08\u5DF2\u7EE7\u7EED\u76D1\u542C\uFF09:`, step.value?.type, err);
          }
        }
      } catch (err) {
        if (!stopped)
          logError(ctx, "\u4E8B\u4EF6\u8BA2\u9605\u521D\u59CB\u5316\u5931\u8D25:", err);
      }
    })();
    return loopPromise;
  }
  function stop() {
    stopped = true;
    try {
      const it = activeIterator;
      activeIterator = null;
      if (it && typeof it.return === "function") {
        const ret = it.return();
        if (ret && typeof ret.catch === "function")
          ret.catch(() => {});
      }
    } catch {}
  }
  const api = {
    start,
    stop,
    isStopped: () => stopped,
    handleEvent,
    setWatchManager(manager) {
      watchManager = manager;
    },
    deriveState,
    isSettled,
    isSettledDetailed,
    getDescendants,
    getStatusDetails,
    getSessionDetails,
    forgetSession,
    forgetSessions,
    resolveDefaultModelForAgent,
    refreshSession,
    getSessionInfo,
    cacheSession,
    peekSession,
    hasPendingPermissions,
    pendingPermissionCount,
    getPendingPermissionIds,
    getPendingPermissions,
    getPendingPermission,
    clearPendingPermission,
    refreshPendingPermissions,
    getPendingForms,
    getPendingForm,
    clearPendingForm,
    refreshPendingForms,
    getPendingFormsCount,
    hasRunningJobFor,
    hasRunningShell,
    hasPendingInbox,
    pendingInboxCount,
    describeProject: (info) => describeProject(ctx, info),
    registerFixedTitle,
    releaseFixedTitle,
    getFixedTitle,
    ensureSupervisorTitle: enforceSupervisorTitleFor,
    scanSupervisorSessions,
    isSupervisorSession: (id) => supervisorIds.has(id),
    getSupervisorIds: () => new Set(supervisorIds),
    getInternals() {
      return {
        running: new Set(running),
        pendingPermissions: new Map(pendingPermissions),
        pendingForms: new Map(pendingForms),
        outcomes: new Map(outcomes),
        sessions: new Map(sessions),
        children: new Map(Array.from(children.entries()).map(([k, v]) => [k, new Set(v)])),
        jobs: new Map(jobs),
        shells: new Map(shells),
        inbox: new Map(inbox),
        lastErrors: new Map(lastErrors),
        lastInterruptReasons: new Map(lastInterruptReasons),
        syntheticPending: new Set(syntheticPending),
        fixedTitles: new Map(fixedTitles),
        fixedTitleWriteAttempts: new Map(fixedTitleWriteAttempts),
        supervisorIds: new Set(supervisorIds)
      };
    }
  };
  return api;
}

// src/watch.js
function ruleKey(supervisorSessionID, targetSessionID) {
  return `${supervisorSessionID}|${targetSessionID}`;
}
function permissionRuleKey(supervisorSessionID, targetSessionID, requestID) {
  return `${supervisorSessionID}|${targetSessionID}|${requestID}`;
}
function formRuleKey(supervisorSessionID, targetSessionID, formID) {
  return `${supervisorSessionID}|${targetSessionID}|${formID}`;
}
function scheduledPermissionKey(targetSessionID, requestID) {
  return `${targetSessionID}|${requestID}`;
}
function scheduledFormKey(targetSessionID, formID) {
  return `${targetSessionID}|${formID}`;
}
function keyMatchesTarget(key, targetSessionID) {
  return key.split("|")[1] === targetSessionID;
}
function keyMatchesSupervisor(key, supervisorSessionID) {
  return key.split("|")[0] === supervisorSessionID;
}
function extractPermissionRequestId(ev, data, sessionID) {
  return getPermissionRequestId(ev, data, sessionID);
}
function extractFormID(data) {
  const form = data?.form && typeof data.form === "object" ? data.form : null;
  const raw = data?.formID ?? data?.formId ?? form?.id ?? form?.formID ?? data?.id ?? null;
  return raw != null && String(raw).trim() !== "" ? raw : null;
}
function extractEventSessionID(data) {
  const form = data?.form && typeof data.form === "object" ? data.form : null;
  return data?.sessionID || data?.sessionId || form?.sessionID || form?.sessionId || null;
}
var DEFAULT_TIMINGS = {
  settledGraceMs: 2000,
  permissionDelayMs: 1500,
  formDelayMs: 1000
};
var MAX_REPLIED_PERMISSION_ENTRIES = 200;
var MAX_CLOSED_FORM_ENTRIES = 200;
function createWatchManager(ctx, { store, stateApi, timings } = {}) {
  const timing = { ...DEFAULT_TIMINGS, ...timings || {} };
  let disposed = false;
  const notifiedSettled = new Set;
  const notifiedPermission = new Set;
  const notifiedForm = new Set;
  const settledConfirmTimers = new Map;
  const settledEpochs = new Map;
  const scheduledPermissionChecks = new Map;
  const repliedPermissions = new Set;
  const scheduledFormChecks = new Map;
  const closedForms = new Set;
  async function sendToSupervisor(supervisorSessionID, text, metadata = {}) {
    await ctx.session.synthetic({
      sessionID: supervisorSessionID,
      text,
      delivery: "queue",
      metadata: { source: "opencode-simple-supervisor", ...metadata }
    });
  }
  function getTargetRules(targetSessionID) {
    return store.listWatchesForTarget(targetSessionID).filter((r) => r && r.supervisor_session_id && r.supervisor_session_id !== targetSessionID);
  }
  function clearSettledConfirmTimer(targetSessionID) {
    const entry = settledConfirmTimers.get(targetSessionID);
    if (!entry)
      return;
    if (entry.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {}
    }
    settledConfirmTimers.delete(targetSessionID);
  }
  function clearSettledFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesTarget(key, targetSessionID))
        notifiedSettled.delete(key);
    }
  }
  function bumpSettledEpoch(targetSessionID) {
    if (!targetSessionID)
      return 0;
    const next = (settledEpochs.get(targetSessionID) || 0) + 1;
    settledEpochs.set(targetSessionID, next);
    return next;
  }
  function clearSettledActivityForTarget(targetSessionID) {
    if (!targetSessionID)
      return;
    bumpSettledEpoch(targetSessionID);
    clearSettledFlagsForTarget(targetSessionID);
    clearSettledConfirmTimer(targetSessionID);
  }
  async function confirmAndNotifySettled(target, epoch) {
    if (disposed)
      return;
    if ((settledEpochs.get(target) || 0) !== epoch)
      return;
    if (getTargetRules(target).length === 0)
      return;
    let check = null;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `\u901A\u77E5 settled \u786E\u8BA4\u590D\u6838\u5F02\u5E38 ${target}:`, err);
      return;
    }
    if (disposed || (settledEpochs.get(target) || 0) !== epoch)
      return;
    if (!check?.settled) {
      log(ctx, `settled \u786E\u8BA4\u590D\u6838\u672A\u901A\u8FC7 ${target}: ${check?.reason || "unknown"}`);
      return;
    }
    let details = null;
    try {
      details = await stateApi.getStatusDetails(target, {
        includeOutput: true,
        includeDescendants: false
      });
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6\u5DF2\u5C31\u7EEA\u4F1A\u8BDD\u8BE6\u60C5\u5931\u8D25 ${target}:`, err);
      details = null;
    }
    if (disposed || (settledEpochs.get(target) || 0) !== epoch)
      return;
    const currentlySettled = Boolean(details && details.state === "idle" && details.outcome === "succeeded" && details.settled === true && (details.pendingInboxCount == null || details.pendingInboxCount === 0) && (details.pendingFormsCount == null || details.pendingFormsCount === 0));
    if (!currentlySettled) {
      log(ctx, `settled \u53D1\u9001\u524D\u590D\u6838\u672A\u901A\u8FC7 ${target}: state=${details?.state ?? "unknown"} outcome=${details?.outcome ?? "unknown"} settled=${details?.settled} pendingInbox=${details?.pendingInboxCount ?? "?"}`);
      return;
    }
    const latestRules = getTargetRules(target);
    for (const rule of latestRules) {
      if (disposed)
        return;
      const key = ruleKey(rule.supervisor_session_id, target);
      if (notifiedSettled.has(key))
        continue;
      notifiedSettled.add(key);
      const text = formatWatchEventMessage({
        event: "settled",
        targetDetails: details
      });
      try {
        await sendToSupervisor(rule.supervisor_session_id, text, {
          kind: "watch-event",
          event: "settled",
          targetSessionID: target
        });
      } catch (err) {
        logError(ctx, `settled \u901A\u77E5\u53D1\u9001\u5931\u8D25 supervisor=${rule.supervisor_session_id} target=${target}:`, err);
        notifiedSettled.delete(key);
      }
    }
  }
  function scheduleSettledConfirm(target) {
    if (disposed)
      return;
    if (settledConfirmTimers.has(target))
      return;
    const epoch = settledEpochs.get(target) || 0;
    const delay = Math.max(0, Number(timing.settledGraceMs) || 0);
    const timer = setTimeout(async () => {
      if (disposed)
        return;
      const entry = settledConfirmTimers.get(target);
      if (!entry || entry.epoch !== epoch)
        return;
      settledConfirmTimers.delete(target);
      try {
        await confirmAndNotifySettled(target, epoch);
      } catch (err) {
        logError(ctx, `settled \u786E\u8BA4\u5931\u8D25 ${target}:`, err);
      }
    }, delay);
    if (timer && typeof timer.unref === "function")
      timer.unref();
    settledConfirmTimers.set(target, { timer, epoch });
  }
  async function handleSettledCheck(_ctxArg, sessionID, _stateApiArg, _meta = {}) {
    if (disposed || !sessionID)
      return;
    const target = sessionID;
    if (getTargetRules(target).length === 0) {
      clearSettledConfirmTimer(target);
      return;
    }
    const epoch = settledEpochs.get(target) || 0;
    let check;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `settled \u68C0\u67E5\u5F02\u5E38 ${target}:`, err);
      return;
    }
    if (disposed || (settledEpochs.get(target) || 0) !== epoch)
      return;
    if (!check?.settled) {
      log(ctx, `settled \u672A\u6EE1\u8DB3 ${target}: ${check?.reason || "unknown"}`);
      clearSettledConfirmTimer(target);
      return;
    }
    scheduleSettledConfirm(target);
  }
  function cancelScheduledPermissionCheck(scheduleKey) {
    const entry = scheduledPermissionChecks.get(scheduleKey);
    if (!entry)
      return false;
    if (entry.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {}
    }
    scheduledPermissionChecks.delete(scheduleKey);
    return true;
  }
  function cancelAllScheduledPermissionsForTarget(targetSessionID) {
    for (const key of Array.from(scheduledPermissionChecks.keys())) {
      if (key.split("|")[0] === targetSessionID)
        cancelScheduledPermissionCheck(key);
    }
  }
  function removeNotifiedPermissionForRequest(targetSessionID, requestID) {
    const suffix = `|${targetSessionID}|${requestID}`;
    for (const key of Array.from(notifiedPermission)) {
      if (key.endsWith(suffix))
        notifiedPermission.delete(key);
    }
  }
  function clearPermissionFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedPermission)) {
      if (keyMatchesTarget(key, targetSessionID))
        notifiedPermission.delete(key);
    }
  }
  function hasNotifiedPermissionForRequest(targetSessionID, requestID) {
    const suffix = `|${targetSessionID}|${requestID}`;
    for (const key of notifiedPermission) {
      if (key.endsWith(suffix))
        return true;
    }
    return false;
  }
  function isRequestPending(targetSessionID, requestID) {
    if (repliedPermissions.has(scheduledPermissionKey(targetSessionID, requestID)))
      return false;
    if (typeof stateApi.getPendingPermission === "function") {
      try {
        const rec = stateApi.getPendingPermission(requestID);
        if (rec)
          return true;
      } catch (err) {
        logError(ctx, `\u67E5\u8BE2 pending \u6743\u9650\u5931\u8D25 ${targetSessionID}:`, err);
      }
    }
    if (typeof stateApi.getPendingPermissionIds === "function") {
      try {
        const ids = stateApi.getPendingPermissionIds(targetSessionID);
        if (Array.isArray(ids))
          return ids.includes(requestID);
      } catch (err) {
        logError(ctx, `\u67E5\u8BE2 pending \u6743\u9650\u5931\u8D25 ${targetSessionID}:`, err);
      }
    }
    if (typeof stateApi.hasPendingPermissions === "function") {
      try {
        return Boolean(stateApi.hasPendingPermissions(targetSessionID));
      } catch (err) {
        logError(ctx, `\u67E5\u8BE2 pending \u6743\u9650\u5931\u8D25 ${targetSessionID}:`, err);
        return false;
      }
    }
    return false;
  }
  function resolvePermissionRecord(targetSessionID, requestID, payload) {
    let record = null;
    try {
      if (typeof stateApi.getPendingPermission === "function") {
        record = stateApi.getPendingPermission(requestID);
      }
    } catch (err) {
      log(ctx, `\u8BFB\u53D6 pending \u6743\u9650\u8BE6\u60C5\u5931\u8D25 ${targetSessionID}:`, err?.message || err);
    }
    if (!record && typeof stateApi.getPendingPermissions === "function") {
      try {
        const list = stateApi.getPendingPermissions(targetSessionID);
        if (Array.isArray(list)) {
          record = list.find((r) => r && (r.id === requestID || r.requestID === requestID)) || null;
        }
      } catch (err) {
        log(ctx, `\u8BFB\u53D6 pending \u6743\u9650\u5217\u8868\u5931\u8D25 ${targetSessionID}:`, err?.message || err);
      }
    }
    const base = record || payload || {};
    return {
      id: base.id || requestID,
      sessionID: base.sessionID || targetSessionID,
      action: base.action ?? payload?.action ?? null,
      resources: Array.isArray(base.resources) ? base.resources : Array.isArray(payload?.resources) ? payload.resources : [],
      save: base.save ?? payload?.save ?? null,
      metadata: base.metadata ?? payload?.metadata ?? null,
      source: base.source ?? payload?.source ?? null,
      message: base.message ?? payload?.message ?? null,
      askedAt: base.askedAt ?? payload?.askedAt ?? null
    };
  }
  async function checkAndNotifyPermission(targetSessionID, requestID, payload = {}) {
    if (disposed)
      return;
    if (!isRequestPending(targetSessionID, requestID))
      return;
    if (getTargetRules(targetSessionID).length === 0)
      return;
    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false
      });
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6\u6743\u9650\u7B49\u5F85\u4F1A\u8BDD\u72B6\u6001\u5931\u8D25 ${targetSessionID}:`, err);
      details = null;
    }
    if (disposed || !isRequestPending(targetSessionID, requestID))
      return;
    const latestRules = getTargetRules(targetSessionID);
    if (latestRules.length === 0)
      return;
    const baseDetails = details || {};
    const targetDetails = {
      ...baseDetails,
      sessionID: targetSessionID,
      title: baseDetails.title || stateApi.peekSession?.(targetSessionID)?.title || "(\u65E0\u6807\u9898)",
      state: "permission-waiting"
    };
    const record = resolvePermissionRecord(targetSessionID, requestID, payload);
    const extra = {
      sessionID: targetSessionID,
      state: "permission-waiting",
      requestID,
      action: record.action,
      resources: record.resources,
      save: record.save,
      metadata: record.metadata,
      source: record.source,
      message: record.message,
      askedAt: record.askedAt,
      record
    };
    for (const rule of latestRules) {
      if (disposed)
        return;
      const key = permissionRuleKey(rule.supervisor_session_id, targetSessionID, requestID);
      if (notifiedPermission.has(key))
        continue;
      notifiedPermission.add(key);
      const text = formatWatchEventMessage({
        event: "permission-waiting",
        targetDetails,
        extra
      });
      try {
        await sendToSupervisor(rule.supervisor_session_id, text, {
          kind: "watch-event",
          event: "permission-waiting",
          targetSessionID,
          requestID
        });
      } catch (err) {
        logError(ctx, `\u6743\u9650\u7B49\u5F85\u901A\u77E5\u53D1\u9001\u5931\u8D25 supervisor=${rule.supervisor_session_id} target=${targetSessionID}:`, err);
        notifiedPermission.delete(key);
      }
    }
  }
  function rememberRepliedPermission(key) {
    repliedPermissions.add(key);
    while (repliedPermissions.size > MAX_REPLIED_PERMISSION_ENTRIES) {
      const oldest = repliedPermissions.values().next().value;
      if (oldest === undefined)
        break;
      repliedPermissions.delete(oldest);
    }
  }
  function schedulePermissionCheck(targetSessionID, requestID, payload) {
    if (disposed)
      return;
    const sKey = scheduledPermissionKey(targetSessionID, requestID);
    if (scheduledPermissionChecks.has(sKey))
      return;
    if (hasNotifiedPermissionForRequest(targetSessionID, requestID))
      return;
    if (getTargetRules(targetSessionID).length === 0)
      return;
    repliedPermissions.delete(sKey);
    const timer = setTimeout(async () => {
      if (disposed)
        return;
      if (!scheduledPermissionChecks.has(sKey))
        return;
      scheduledPermissionChecks.delete(sKey);
      try {
        await checkAndNotifyPermission(targetSessionID, requestID, payload);
      } catch (err) {
        logError(ctx, `\u6743\u9650\u7B49\u5F85\u901A\u77E5\u5904\u7406\u5931\u8D25 target=${targetSessionID}:`, err);
      }
    }, timing.permissionDelayMs);
    if (timer && typeof timer.unref === "function")
      timer.unref();
    scheduledPermissionChecks.set(sKey, { timer });
  }
  function cancelScheduledFormCheck(scheduleKey) {
    const entry = scheduledFormChecks.get(scheduleKey);
    if (!entry)
      return false;
    if (entry.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {}
    }
    scheduledFormChecks.delete(scheduleKey);
    return true;
  }
  function cancelAllScheduledFormsForTarget(targetSessionID) {
    for (const key of Array.from(scheduledFormChecks.keys())) {
      if (key.split("|")[0] === targetSessionID)
        cancelScheduledFormCheck(key);
    }
  }
  function removeNotifiedFormFor(targetSessionID, formID) {
    const suffix = `|${targetSessionID}|${formID}`;
    for (const key of Array.from(notifiedForm)) {
      if (key.endsWith(suffix))
        notifiedForm.delete(key);
    }
  }
  function clearFormFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedForm)) {
      if (keyMatchesTarget(key, targetSessionID))
        notifiedForm.delete(key);
    }
  }
  function hasNotifiedFormFor(targetSessionID, formID) {
    const suffix = `|${targetSessionID}|${formID}`;
    for (const key of notifiedForm) {
      if (key.endsWith(suffix))
        return true;
    }
    return false;
  }
  function rememberClosedForm(key) {
    closedForms.add(key);
    while (closedForms.size > MAX_CLOSED_FORM_ENTRIES) {
      const oldest = closedForms.values().next().value;
      if (oldest === undefined)
        break;
      closedForms.delete(oldest);
    }
  }
  function pickFormFromList(list, formID) {
    if (!Array.isArray(list))
      return null;
    return list.find((f) => f && (String(f.id ?? f.formID ?? "") === String(formID) || String(f.formID ?? "") === String(formID))) || null;
  }
  async function findPendingForm(targetSessionID, formID) {
    if (closedForms.has(scheduledFormKey(targetSessionID, formID)))
      return null;
    if (typeof stateApi.getPendingForm === "function") {
      try {
        const direct = await stateApi.getPendingForm(formID, targetSessionID);
        if (direct)
          return direct;
      } catch (err) {
        log(ctx, `\u8BFB\u53D6\u5F85\u56DE\u7B54\u8868\u5355\u5931\u8D25 ${targetSessionID}/${formID}:`, err?.message || err);
      }
    }
    if (typeof stateApi.refreshPendingForms === "function") {
      try {
        const refreshed = await stateApi.refreshPendingForms(targetSessionID);
        const found = pickFormFromList(refreshed, formID);
        if (found)
          return found;
      } catch (err) {
        log(ctx, `\u5237\u65B0\u5F85\u56DE\u7B54\u8868\u5355\u5931\u8D25 ${targetSessionID}:`, err?.message || err);
      }
    }
    if (typeof stateApi.getPendingForms === "function") {
      try {
        const found = pickFormFromList(stateApi.getPendingForms(targetSessionID), formID);
        if (found)
          return found;
      } catch (err) {
        log(ctx, `\u8BFB\u53D6\u5F85\u56DE\u7B54\u8868\u5355\u5217\u8868\u5931\u8D25 ${targetSessionID}:`, err?.message || err);
      }
    }
    return null;
  }
  async function checkAndNotifyForm(targetSessionID, formID, payload = {}) {
    if (disposed)
      return;
    if (getTargetRules(targetSessionID).length === 0)
      return;
    if (closedForms.has(scheduledFormKey(targetSessionID, formID)))
      return;
    let form = await findPendingForm(targetSessionID, formID);
    if (!form && payload?.form && typeof payload.form === "object") {
      form = payload.form;
    }
    if (!form)
      return;
    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false
      });
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6\u8868\u5355\u7B49\u5F85\u4F1A\u8BDD\u72B6\u6001\u5931\u8D25 ${targetSessionID}:`, err);
      details = null;
    }
    if (disposed)
      return;
    if (closedForms.has(scheduledFormKey(targetSessionID, formID)))
      return;
    const latestRules = getTargetRules(targetSessionID);
    if (latestRules.length === 0)
      return;
    if (typeof stateApi.getPendingForm === "function") {
      let current = null;
      try {
        current = await stateApi.getPendingForm(formID, targetSessionID);
      } catch (err) {
        log(ctx, `\u590D\u6838\u5F85\u56DE\u7B54\u8868\u5355\u5931\u8D25 ${targetSessionID}/${formID}:`, err?.message || err);
      }
      if (!current)
        return;
      form = current;
    } else if (typeof stateApi.refreshPendingForms === "function") {
      let current = null;
      try {
        const refreshed = await stateApi.refreshPendingForms(targetSessionID);
        current = pickFormFromList(refreshed, formID);
      } catch (err) {
        log(ctx, `\u590D\u6838\u5F85\u56DE\u7B54\u8868\u5355\u5931\u8D25 ${targetSessionID}/${formID}:`, err?.message || err);
      }
      if (!current)
        return;
      form = current;
    }
    const baseDetails = details || {};
    const targetDetails = {
      ...baseDetails,
      sessionID: targetSessionID,
      title: baseDetails.title || stateApi.peekSession?.(targetSessionID)?.title || "(\u65E0\u6807\u9898)",
      state: "form-waiting"
    };
    const extra = {
      sessionID: targetSessionID,
      state: "form-waiting",
      formID,
      form,
      title: form?.title ?? "",
      fields: Array.isArray(form?.fields) ? form.fields : [],
      metadata: form?.metadata ?? null
    };
    for (const rule of latestRules) {
      if (disposed)
        return;
      const key = formRuleKey(rule.supervisor_session_id, targetSessionID, formID);
      if (notifiedForm.has(key))
        continue;
      notifiedForm.add(key);
      const text = formatWatchEventMessage({
        event: "form-waiting",
        targetDetails,
        extra
      });
      try {
        await sendToSupervisor(rule.supervisor_session_id, text, {
          kind: "watch-event",
          event: "form-waiting",
          targetSessionID,
          formID
        });
      } catch (err) {
        logError(ctx, `\u8868\u5355\u7B49\u5F85\u901A\u77E5\u53D1\u9001\u5931\u8D25 supervisor=${rule.supervisor_session_id} target=${targetSessionID}:`, err);
        notifiedForm.delete(key);
      }
    }
  }
  function scheduleFormCheck(targetSessionID, formID, payload = {}) {
    if (disposed)
      return;
    const sKey = scheduledFormKey(targetSessionID, formID);
    closedForms.delete(sKey);
    if (scheduledFormChecks.has(sKey))
      return;
    if (hasNotifiedFormFor(targetSessionID, formID))
      return;
    if (getTargetRules(targetSessionID).length === 0)
      return;
    const timer = setTimeout(async () => {
      if (disposed)
        return;
      if (!scheduledFormChecks.has(sKey))
        return;
      scheduledFormChecks.delete(sKey);
      try {
        await checkAndNotifyForm(targetSessionID, formID, payload);
      } catch (err) {
        logError(ctx, `\u8868\u5355\u7B49\u5F85\u901A\u77E5\u5904\u7406\u5931\u8D25 target=${targetSessionID}:`, err);
      }
    }, timing.formDelayMs);
    if (timer && typeof timer.unref === "function")
      timer.unref();
    scheduledFormChecks.set(sKey, { timer });
  }
  function closeForm(targetSessionID, formID) {
    if (targetSessionID && formID) {
      const sKey = scheduledFormKey(targetSessionID, formID);
      cancelScheduledFormCheck(sKey);
      rememberClosedForm(sKey);
      removeNotifiedFormFor(targetSessionID, formID);
    } else if (targetSessionID) {
      cancelAllScheduledFormsForTarget(targetSessionID);
      clearFormFlagsForTarget(targetSessionID);
    } else if (formID) {
      for (const key of Array.from(scheduledFormChecks.keys())) {
        if (key.endsWith(`|${formID}`))
          cancelScheduledFormCheck(key);
      }
      for (const key of Array.from(notifiedForm)) {
        if (key.endsWith(`|${formID}`))
          notifiedForm.delete(key);
      }
    }
  }
  async function notifyEvent(eventName, targetSessionID, extra = {}) {
    if (disposed || !targetSessionID)
      return;
    let rules = getTargetRules(targetSessionID);
    if (rules.length === 0)
      return;
    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false
      });
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6\u76EE\u6807\u4F1A\u8BDD\u72B6\u6001\u5931\u8D25 ${targetSessionID}:`, err);
      details = null;
    }
    if (disposed)
      return;
    rules = getTargetRules(targetSessionID);
    if (rules.length === 0)
      return;
    const targetDetails = details || {
      sessionID: targetSessionID,
      title: stateApi.peekSession?.(targetSessionID)?.title || "(\u65E0\u6807\u9898)",
      state: extra.state || eventName,
      outcome: extra.outcome ?? null
    };
    for (const rule of rules) {
      if (disposed)
        return;
      const stillExists = getTargetRules(targetSessionID).some((r) => r.supervisor_session_id === rule.supervisor_session_id);
      if (!stillExists)
        continue;
      const text = formatWatchEventMessage({
        event: eventName,
        targetDetails,
        extra: { ...extra, sessionID: targetSessionID }
      });
      try {
        await sendToSupervisor(rule.supervisor_session_id, text, {
          kind: "watch-event",
          event: eventName,
          targetSessionID
        });
      } catch (err) {
        logError(ctx, `\u901A\u77E5\u53D1\u9001\u5931\u8D25 supervisor=${rule.supervisor_session_id} target=${targetSessionID} event=${eventName}:`, err);
      }
    }
  }
  function clearScheduledChecksForTarget(target) {
    cancelAllScheduledFormsForTarget(target);
  }
  function clearFlagsForSupervisor(supervisorSessionID, targetSessionIDs) {
    const targets = new Set(targetSessionIDs || []);
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesSupervisor(key, supervisorSessionID) && targets.has(key.split("|")[1])) {
        notifiedSettled.delete(key);
      }
    }
    for (const key of Array.from(notifiedPermission)) {
      if (keyMatchesSupervisor(key, supervisorSessionID) && targets.has(key.split("|")[1])) {
        notifiedPermission.delete(key);
      }
    }
    for (const key of Array.from(notifiedForm)) {
      if (keyMatchesSupervisor(key, supervisorSessionID) && targets.has(key.split("|")[1])) {
        notifiedForm.delete(key);
      }
    }
    for (const target of targets) {
      if (getTargetRules(target).length === 0) {
        clearSettledConfirmTimer(target);
        cancelAllScheduledPermissionsForTarget(target);
        clearScheduledChecksForTarget(target);
      }
    }
  }
  function cleanupSession(sessionID) {
    if (!sessionID)
      return;
    clearSettledConfirmTimer(sessionID);
    settledEpochs.delete(sessionID);
    cancelAllScheduledPermissionsForTarget(sessionID);
    cancelAllScheduledFormsForTarget(sessionID);
    for (const key of Array.from(repliedPermissions)) {
      if (key.split("|")[0] === sessionID)
        repliedPermissions.delete(key);
    }
    for (const key of Array.from(closedForms)) {
      if (key.split("|")[0] === sessionID)
        closedForms.delete(key);
    }
    const relatedTargets = new Set;
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesSupervisor(key, sessionID)) {
        relatedTargets.add(key.split("|")[1]);
        notifiedSettled.delete(key);
      } else if (keyMatchesTarget(key, sessionID)) {
        notifiedSettled.delete(key);
      }
    }
    for (const key of Array.from(notifiedPermission)) {
      if (keyMatchesSupervisor(key, sessionID) || keyMatchesTarget(key, sessionID)) {
        notifiedPermission.delete(key);
      }
    }
    for (const key of Array.from(notifiedForm)) {
      if (keyMatchesSupervisor(key, sessionID) || keyMatchesTarget(key, sessionID)) {
        notifiedForm.delete(key);
      }
    }
    try {
      if (typeof store.listWatchesForSupervisor === "function") {
        for (const r of store.listWatchesForSupervisor(sessionID) || []) {
          if (r?.target_session_id)
            relatedTargets.add(r.target_session_id);
        }
      }
    } catch {}
    for (const target of relatedTargets) {
      if (!target || target === sessionID)
        continue;
      const remaining = getTargetRules(target).filter((r) => r.supervisor_session_id !== sessionID);
      if (remaining.length === 0) {
        clearSettledConfirmTimer(target);
        cancelAllScheduledPermissionsForTarget(target);
        cancelAllScheduledFormsForTarget(target);
      }
    }
  }
  async function handleSessionEvent(_ctxArg, ev, _stateApiArg) {
    if (disposed || !ev || typeof ev !== "object")
      return;
    const type = typeof ev.type === "string" ? ev.type : "";
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    const target = data.sessionID || data.id;
    if (type === "session.deleted") {
      cleanupSession(data.sessionID || data.id);
      return;
    }
    if (type === "session.execution.started" || type === "session.step.started" || type === "session.shell.started" || type === "session.inbox.enqueued" || type === "session.inbox.delivered" || type === "session.synthetic") {
      if (target)
        clearSettledActivityForTarget(target);
      return;
    }
    if (type === "session.inbox.cancelled") {
      if (target) {
        bumpSettledEpoch(target);
        clearSettledConfirmTimer(target);
      }
      return;
    }
    if (type === "experimental.job.updated") {
      const info = data.info && typeof data.info === "object" ? data.info : data;
      const status = typeof info.status === "string" ? info.status : "";
      if (status !== "running")
        return;
      const jobSession = info.sessionID || info.sessionId || data.sessionID || target;
      if (jobSession)
        clearSettledActivityForTarget(jobSession);
      const childSessionID = info.childSessionID ?? info.childSessionId ?? null;
      if (childSessionID)
        clearSettledActivityForTarget(childSessionID);
      return;
    }
    if (type === "session.execution.failed") {
      if (target)
        clearSettledActivityForTarget(target);
      await notifyEvent("failed", target, {
        outcome: "failed",
        state: "failed",
        error: data.error ?? data.reason ?? null
      });
      return;
    }
    if (type === "session.execution.interrupted") {
      if (target)
        clearSettledActivityForTarget(target);
      await notifyEvent("interrupted", target, {
        outcome: "interrupted",
        state: "interrupted",
        reason: data.reason ?? null
      });
      return;
    }
    if (type === "permission.asked") {
      if (!target)
        return;
      clearSettledActivityForTarget(target);
      const reqData = data.request && typeof data.request === "object" ? { ...data, ...data.request } : data;
      const requestID = extractPermissionRequestId(ev, reqData, target);
      schedulePermissionCheck(target, requestID, {
        action: typeof reqData.action === "string" ? reqData.action : typeof reqData.permission === "string" ? reqData.permission : null,
        resources: Array.isArray(reqData.resources) ? reqData.resources : [],
        save: reqData.save ?? null,
        metadata: reqData.metadata ?? null,
        source: reqData.source ?? null,
        message: typeof reqData.message === "string" ? reqData.message : null,
        askedAt: Date.now()
      });
      return;
    }
    if (type === "permission.replied") {
      if (!target)
        return;
      clearSettledActivityForTarget(target);
      const requestID = data.id || data.permissionID || data.requestID || data.request?.id || null;
      if (requestID) {
        const sKey = scheduledPermissionKey(target, requestID);
        cancelScheduledPermissionCheck(sKey);
        rememberRepliedPermission(sKey);
        removeNotifiedPermissionForRequest(target, requestID);
      } else {
        cancelAllScheduledPermissionsForTarget(target);
        clearPermissionFlagsForTarget(target);
      }
      return;
    }
    if (type === "form.created") {
      const formTarget = extractEventSessionID(data);
      const formID = extractFormID(data);
      if (!formTarget || formID == null)
        return;
      clearSettledActivityForTarget(formTarget);
      scheduleFormCheck(formTarget, formID, {
        form: data.form && typeof data.form === "object" ? data.form : null
      });
      return;
    }
    if (type === "form.replied" || type === "form.cancelled") {
      const formTarget = extractEventSessionID(data);
      const formID = extractFormID(data);
      if (formTarget)
        clearSettledActivityForTarget(formTarget);
      closeForm(formTarget, formID);
      return;
    }
  }
  function dispose() {
    disposed = true;
    for (const target of Array.from(settledConfirmTimers.keys()))
      clearSettledConfirmTimer(target);
    settledConfirmTimers.clear();
    settledEpochs.clear();
    for (const key of Array.from(scheduledPermissionChecks.keys())) {
      cancelScheduledPermissionCheck(key);
    }
    scheduledPermissionChecks.clear();
    for (const key of Array.from(scheduledFormChecks.keys())) {
      cancelScheduledFormCheck(key);
    }
    scheduledFormChecks.clear();
    closedForms.clear();
    notifiedSettled.clear();
    notifiedPermission.clear();
    notifiedForm.clear();
    repliedPermissions.clear();
  }
  return {
    handleSessionEvent,
    handleSettledCheck,
    clearFlagsForSupervisor,
    clearSettledFlagsForTarget,
    clearSettledActivityForTarget,
    cleanupSession,
    dispose,
    _getPendingRetryCount: () => settledConfirmTimers.size + scheduledPermissionChecks.size + scheduledFormChecks.size,
    _getNotifiedState: () => ({
      settled: new Set(notifiedSettled),
      permission: new Set(notifiedPermission),
      form: new Set(notifiedForm)
    })
  };
}

// src/policy.js
var POLICY_TOOLS = new Set(["subagent"]);
function pickAgentInput(input) {
  const raw = input.agent;
  return isNonEmptyString(raw) ? raw.trim() : null;
}
function policyRef(policy) {
  return {
    providerID: policy.providerID,
    id: policy.id,
    ...policy.variant ? { variant: policy.variant } : {}
  };
}
async function matchPolicy(ctx, policies, requestedAgent) {
  const lower = requestedAgent.trim().toLowerCase();
  const direct = policies.find((p) => String(p.subagent || "").toLowerCase() === lower);
  if (direct)
    return direct;
  let agentList = null;
  try {
    agentList = await ctx.agent.list();
  } catch (err) {
    log(ctx, "\u8BFB\u53D6 agent \u5217\u8868\u5931\u8D25\uFF08\u7B56\u7565\u5339\u914D\u56DE\u9000\u5230\u5C0F\u5199\u539F\u503C\uFF09:", err?.message || err);
    return null;
  }
  const resolved = resolveAgentKeyFromList(agentList, requestedAgent);
  if (!resolved.resolved)
    return null;
  return policies.find((p) => String(p.subagent || "").toLowerCase() === resolved.key) || null;
}
async function applyPolicy(ctx, { input, caller, requestedAgent, policy }) {
  const ref = policyRef(policy);
  const modelStr = formatModel(ref);
  const reuseID = isNonEmptyString(input.sessionID) ? input.sessionID.trim() : null;
  if (!reuseID) {
    input.model = modelStr;
    log(ctx, `\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u751F\u6548\uFF1Acaller=${caller} agent=${requestedAgent} -> ${modelStr}\uFF08\u65B0\u5EFA\u5B50\u4EE3\u7406\uFF09`);
    return;
  }
  let child;
  try {
    const res = await ctx.session.get({ sessionID: reuseID });
    child = res?.data ?? res;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const e = new Error(`\u65E0\u6CD5\u8BFB\u53D6\u5F85\u590D\u7528\u7684\u5B50\u4F1A\u8BDD ${reuseID}\uFF08caller=${caller}, agent=${requestedAgent}\uFF09\uFF1A${reason}\u3002` + `\u65E0\u6CD5\u786E\u8BA4\u65E7\u5B50\u4F1A\u8BDD\u6A21\u578B\u662F\u5426\u7B26\u5408\u5F53\u524D\u7B56\u7565\u6A21\u578B ${modelStr}\uFF0C\u5DF2\u963B\u6B62\u672C\u6B21\u590D\u7528\u4EE5\u514D\u7B56\u7565\u5931\u6548\uFF1B` + `\u8BF7\u7701\u7565 sessionID \u91CD\u65B0\u8C03\u7528 subagent(agent="${requestedAgent}", ...) \u65B0\u5EFA\u5B50\u4EE3\u7406\u3002`);
    e.__supervisorPolicyBlocked = true;
    throw e;
  }
  if (!child || typeof child !== "object") {
    const e = new Error(`\u65E0\u6CD5\u8BFB\u53D6\u5F85\u590D\u7528\u7684\u5B50\u4F1A\u8BDD ${reuseID}\uFF08caller=${caller}, agent=${requestedAgent}\uFF09\uFF1A\u4F1A\u8BDD\u63A5\u53E3\u672A\u8FD4\u56DE\u6709\u6548\u4FE1\u606F\u3002` + `\u65E0\u6CD5\u786E\u8BA4\u65E7\u5B50\u4F1A\u8BDD\u6A21\u578B\u662F\u5426\u7B26\u5408\u5F53\u524D\u7B56\u7565\u6A21\u578B ${modelStr}\uFF0C\u5DF2\u963B\u6B62\u672C\u6B21\u590D\u7528\uFF1B` + `\u8BF7\u7701\u7565 sessionID \u91CD\u65B0\u8C03\u7528 subagent(agent="${requestedAgent}", ...) \u65B0\u5EFA\u5B50\u4EE3\u7406\u3002`);
    e.__supervisorPolicyBlocked = true;
    throw e;
  }
  if (modelsEqual(child.model, ref)) {
    input.model = modelStr;
    log(ctx, `\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u547D\u4E2D\uFF1Acaller=${caller} agent=${requestedAgent} \u590D\u7528\u4F1A\u8BDD ${reuseID}\uFF08\u6A21\u578B\u4E00\u81F4 ${modelStr}\uFF09`);
    return;
  }
  const oldModelStr = child.model ? formatModel(child.model) : "\u672A\u77E5";
  const e = new Error(`\u5DF2\u963B\u6B62\u590D\u7528 ${requestedAgent} \u65E7\u5B50\u4F1A\u8BDD ${reuseID}\uFF1A\u4F1A\u8BDD ${caller} \u7684 ${requestedAgent} \u5B50\u4EE3\u7406\u7B56\u7565\u5DF2\u53D8\u66F4\uFF0C` + `\u5F53\u524D\u7B56\u7565\u6A21\u578B ${modelStr}\uFF0C\u65E7\u5B50\u4F1A\u8BDD\u6A21\u578B ${oldModelStr}\u3002` + `\u8BF7\u7701\u7565 sessionID \u91CD\u65B0\u8C03\u7528 subagent(agent="${requestedAgent}", ...) \u65B0\u5EFA ${requestedAgent} \u5B50\u4EE3\u7406\uFF1B` + `\u5982\u9700\u8C03\u6574\u7B56\u7565\u8BF7\u8BA9 supervisor \u8C03\u7528 supervisor_subagent_set_model\u3002`);
  e.__supervisorPolicyBlocked = true;
  throw e;
}
function createSubagentBeforeHook(ctx, { store }) {
  return async function handleExecuteBefore(event) {
    if (!event || typeof event !== "object")
      return;
    if (!POLICY_TOOLS.has(event.tool))
      return;
    const input = event.input;
    if (!input || typeof input !== "object" || Array.isArray(input))
      return;
    const caller = event.sessionID;
    if (!isNonEmptyString(caller))
      return;
    const requestedAgent = pickAgentInput(input);
    if (!requestedAgent)
      return;
    const policies = store.listPolicies(caller);
    if (!Array.isArray(policies) || policies.length === 0)
      return;
    const policy = await matchPolicy(ctx, policies, requestedAgent);
    if (!policy)
      return;
    try {
      await applyPolicy(ctx, { input, caller, requestedAgent, policy });
    } catch (err) {
      if (err && err.__supervisorPolicyBlocked)
        throw err;
      const reason = err instanceof Error ? err.message : String(err);
      logError(ctx, `\u5E94\u7528\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u5931\u8D25 caller=${caller} agent=${requestedAgent}:`, err);
      throw new Error(`[opencode-simple-supervisor] \u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u5E94\u7528\u5931\u8D25\uFF08caller=${caller}, agent=${requestedAgent}\uFF09\uFF1A${reason}\u3002` + `\u4E3A\u907F\u514D\u7B56\u7565\u9759\u9ED8\u5931\u6548\uFF0C\u672C\u6B21 subagent \u8C03\u7528\u5DF2\u963B\u6B62\uFF1B\u8BF7\u68C0\u67E5\u7B56\u7565\u6216\u8BA9 supervisor \u91CD\u65B0\u8C03\u7528 supervisor_subagent_set_model\u3002`);
    }
  };
}
async function registerPolicyHook(ctx, { store }) {
  const handler = createSubagentBeforeHook(ctx, { store });
  return ctx.tool.hook("execute.before", handler);
}

// src/index.js
function toDisposer(registration) {
  if (!registration)
    return null;
  if (typeof registration === "function")
    return registration;
  if (typeof registration.dispose === "function")
    return () => registration.dispose();
  return null;
}
var src_default = {
  id: "opencode-simple-supervisor",
  async setup(ctx) {
    try {
      const config = loadConfig(ctx);
      const capabilities = detectHostCapabilities(ctx);
      assertCoreCapabilities(capabilities);
      const { enabledToolNames, disabledToolNames, disabled, disabledReasons } = resolveToolAvailability({
        config,
        capabilities,
        allToolNames: SUPERVISOR_TOOL_NAMES
      });
      if (disabled.length > 0) {
        logError(ctx, `\u5DF2\u7981\u7528\u5DE5\u5177: ${disabled.map((d) => `${d.name} (${d.reason})`).join(", ")}`);
      }
      const disposers = [];
      const store = createStore(ctx);
      await store.load();
      const state = createStateTracker(ctx);
      const watch = createWatchManager(ctx, { store, stateApi: state });
      state.setWatchManager(watch);
      const agentReg = toDisposer(await registerSupervisorAgent(ctx, { enabledToolNames }));
      if (agentReg)
        disposers.push(agentReg);
      const promptRefreshReg = toDisposer(await registerSupervisorPromptRefreshHook(ctx, { enabledToolNames }));
      if (promptRefreshReg)
        disposers.push(promptRefreshReg);
      for (const reg of await registerTools(ctx, {
        config,
        store,
        state,
        watch,
        enabledToolNames,
        disabled,
        disabledReasons
      })) {
        const disposer = toDisposer(reg);
        if (disposer)
          disposers.push(disposer);
      }
      const visibilityReg = toDisposer(await registerToolVisibilityHook(ctx, { enabledToolNames }));
      if (visibilityReg)
        disposers.push(visibilityReg);
      if (capabilities.tool.hook) {
        const policyReg = toDisposer(await registerPolicyHook(ctx, { store }));
        if (policyReg)
          disposers.push(policyReg);
      } else {
        logError(ctx, "\u672A\u63D0\u4F9B ctx.tool.hook\uFF0C\u5DF2\u7981\u7528\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565");
      }
      state.start();
      state.scanSupervisorSessions().catch((err) => {
        logError(ctx, "\u626B\u63CF supervisor \u4F1A\u8BDD\u5931\u8D25:", err);
      });
      log(ctx, `\u5DF2\u542F\u52A8\uFF08default_agent=${config.default_agent}\uFF0C\u5DE5\u5177\u6570=${enabledToolNames.length}${disabledToolNames.length > 0 ? `\uFF0C\u5DF2\u7981\u7528=${disabledToolNames.length}` : ""}\uFF09`);
      return async () => {
        state.stop();
        watch.dispose();
        for (const dispose of disposers) {
          try {
            await dispose();
          } catch (err) {
            logError(ctx, "\u6E05\u7406\u63D2\u4EF6\u6CE8\u518C\u9879\u5931\u8D25:", err);
          }
        }
        log(ctx, "\u5DF2\u505C\u6B62");
      };
    } catch (err) {
      logError(ctx, "\u63D2\u4EF6\u542F\u52A8\u5931\u8D25:", err);
      throw err;
    }
  }
};
export {
  src_default as default
};
