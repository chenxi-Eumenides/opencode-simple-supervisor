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
    const blocks = [];
    if (text.trim() !== "")
      blocks.push(shorten(text, maxChars));
    if (tools.length > 0)
      blocks.push(tools.map((n) => `[tool: ${n}]`).join(" "));
    if (blocks.length === 0)
      return null;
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
function formatSessionListEntry(session, stateResult) {
  if (!session || typeof session !== "object")
    return "";
  const state = stateResult?.state || "unknown";
  const title = typeof session.title === "string" && session.title.trim() ? session.title : "(\u65E0\u6807\u9898)";
  const id = session.id || "(\u672A\u77E5ID)";
  const updated = formatTime(session.time?.updated);
  const dir = session.location?.directory || "-";
  return [
    `- [${state}] ${title} (${id})`,
    `  agent=${session.agent ?? "-"} | model=${formatModel(session.model)} | updated=${updated} | dir=${dir}`
  ].join(`
`);
}
function formatSessionList({
  sessions = [],
  stateOf,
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
    lines.push(formatSessionListEntry(s, st));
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
function formatStatusDetails(d, { includeDescendants = false } = {}) {
  if (!d || typeof d !== "object")
    return "\uFF08\u65E0\u72B6\u6001\u4FE1\u606F\uFF09";
  const lines = [];
  lines.push(`\u3010${d.title || "(\u65E0\u6807\u9898)"}\u3011 (${d.sessionID})`);
  lines.push(`\u72B6\u6001: ${d.state || "unknown"} | outcome: ${d.outcome ?? "-"} | settled: ${d.settled === true ? "true" : d.settled === false ? "false" : "unknown"}`);
  lines.push(`agent: ${d.agent ?? "-"} | \u6A21\u578B ID: ${formatModelIdForDisplay(d.model, d.modelName)} | directory: ${d.directory ?? "-"}`);
  lines.push(`\u6700\u8FD1\u6D3B\u52A8: ${formatTime(d.updatedAt)}${d.busy ? " (busy)" : ""} | \u521B\u5EFA: ${formatTime(d.createdAt)}`);
  if (d.permissionWaiting) {
    lines.push(`\u6743\u9650\u7B49\u5F85: \u662F\uFF08\u5F85\u5904\u7406\u8BF7\u6C42 ${d.pendingPermissionCount ?? "?"} \u4E2A\uFF09`);
  } else {
    lines.push("\u6743\u9650\u7B49\u5F85: \u5426");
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
    lines.push("\u6700\u540E\u8F93\u51FA\u6458\u8981\uFF08\u5168\u6587\u7528 supervisor_read_messages \u67E5\u770B\uFF09:");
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
  lines.push(`agent: ${d.agent ?? "\u672A\u77E5"} | directory: ${d.directory ?? "\u672A\u77E5"} | \u7236\u4F1A\u8BDD: ${d.parentID ?? "\uFF08\u65E0\uFF09"}`);
  const modelLimit = d.modelLimit && typeof d.modelLimit === "object" ? d.modelLimit : null;
  const limitText = modelLimit ? `context=${fmtCount(modelLimit.context)} | input=${fmtCount(modelLimit.input)} | output=${fmtCount(modelLimit.output)}` : "\u672A\u77E5";
  lines.push(`\u6A21\u578B ID: ${formatModelIdForDisplay(d.model)} | \u6A21\u578B\u540D: ${d.modelName ?? "\u672A\u77E5"} | \u4E0A\u4E0B\u6587\u9650\u5236: ${limitText} | \u6765\u6E90: ${d.modelSource ?? "\u672A\u77E5"}`);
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
function formatWatchEventMessage({ event, targetDetails, extra = {} }) {
  const title = targetDetails?.title || "(\u65E0\u6807\u9898)";
  const id = targetDetails?.sessionID || extra.sessionID || "(\u672A\u77E5ID)";
  const state = targetDetails?.state || (event === "permission-waiting" ? "permission-waiting" : event);
  const outcome = targetDetails?.outcome ?? extra.outcome ?? "-";
  const lines = [
    "[opencode-simple-supervisor watch]",
    `event: ${event}`,
    `session: ${title} (${id})`,
    `state: ${state} (outcome: ${outcome})`
  ];
  if (event === "permission-waiting") {
    if (extra.action) {
      const res = Array.isArray(extra.resources) && extra.resources.length > 0 ? ` (${extra.resources.slice(0, 3).join(", ")})` : "";
      lines.push(`permission: ${extra.action}${res}`);
    }
    if (extra.requestID) {
      lines.push(`request: ${extra.requestID}`);
    }
  }
  lines.push("\u8BF7\u5224\u65AD\u662F\u5426\u9700\u8981\u5411\u7528\u6237\u6C47\u62A5\u6216\u505A\u540E\u7EED\u5904\u7406\u3002");
  return lines.join(`
`);
}
function formatPeriodicWatchMessage({ targetDetails, now = Date.now() }) {
  const title = targetDetails?.title || "(\u65E0\u6807\u9898)";
  const id = targetDetails?.sessionID || "(\u672A\u77E5ID)";
  const state = targetDetails?.state || "unknown";
  const outcome = targetDetails?.outcome ?? "-";
  const lines = [
    "[opencode-simple-supervisor periodic check]",
    `session: ${title} (${id})`,
    `state: ${state} (outcome: ${outcome}, settled: ${targetDetails?.settled === true ? "true" : "false"})`,
    `checked_at: ${formatTime(now)}`
  ];
  if (targetDetails?.lastOutput?.preview) {
    lines.push("last_output_summary:");
    lines.push(shorten(targetDetails.lastOutput.preview, 300));
  }
  lines.push("\u8BF7\u5224\u65AD\u8BE5\u4F1A\u8BDD\u662F\u5426\u9700\u8981\u5904\u7406\u6216\u5411\u7528\u6237\u6C47\u62A5\uFF1B\u5982\u65E0\u9700\u5904\u7406\u53EF\u5FFD\u7565\u672C\u6D88\u606F\u3002");
  return lines.join(`
`);
}
function formatPolicyList(policies) {
  if (!Array.isArray(policies) || policies.length === 0)
    return "\uFF08\u65E0\uFF09";
  return policies.map((p) => `- ${p.subagent} -> ${formatModel(p)}\uFF08set_by: ${p.set_by ?? "-"}\uFF0Cupdated_at: ${p.updated_at ?? "-"}\uFF09`).join(`
`);
}
function formatWatchRuleSummary(rule, titleOf) {
  const events = Array.isArray(rule.events) && rule.events.length > 0 ? rule.events.join(", ") : "\uFF08\u65E0\uFF09";
  const interval = rule.interval_minutes != null ? `${rule.interval_minutes} \u5206\u949F` : "\uFF08\u65E0\uFF09";
  const title = typeof titleOf === "function" ? titleOf(rule.target_session_id) : "";
  const target = title ? `${title} (${rule.target_session_id})` : rule.target_session_id;
  return `- \u76EE\u6807 ${target}: events=[${events}] | interval=${interval}`;
}
function formatWatchRuleList(rules, titleOf) {
  if (!Array.isArray(rules) || rules.length === 0)
    return "\uFF08\u65E0\uFF09";
  return rules.map((r) => formatWatchRuleSummary(r, titleOf)).join(`
`);
}

// src/config.js
var DEFAULT_AGENT = "orchestrator";
var CONFIG_FILE_NAME = "opencode-simple-supervisor.json";
function resolveConfig({ user, project, envAgent, options } = {}) {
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
  return { default_agent: defaultAgent, debug, sources };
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
    options: ctx?.options && typeof ctx.options === "object" ? ctx.options : {}
  });
  setActiveConfig(config);
  if (config.debug) {
    console.error("[opencode-simple-supervisor] \u914D\u7F6E\u5DF2\u52A0\u8F7D\uFF1A", `default_agent=${config.default_agent}`, `user=${userPath}${user ? "" : "(\u65E0)"}`, `project=${projectPath || "(\u65E0)"}${project ? "" : "(\u65E0)"}`);
  }
  return config;
}

// src/store.js
import path2 from "path";
import { createHash } from "crypto";
var POLICY_STORAGE_KEY = "policies";
var WATCH_STORAGE_KEY = "watches";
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
function sameLocationDirectory(a, b) {
  const na = normalizeLocationDirectory(a);
  const nb = normalizeLocationDirectory(b);
  if (!na || !nb)
    return false;
  return na === nb;
}
function parseEntries(raw, keyName) {
  if (raw == null)
    return new Map;
  let entries = raw;
  if (isPlainObject(raw) && "entries" in raw) {
    if (isPlainObject(raw.entries)) {
      entries = raw.entries;
    } else {
      console.error(`[opencode-simple-supervisor] storage key "${keyName}" \u7ED3\u6784\u65E0\u6548\uFF0C\u5DF2\u5FFD\u7565\u5E76\u4F7F\u7528\u7A7A\u72B6\u6001`);
      return new Map;
    }
  }
  if (!isPlainObject(entries)) {
    console.error(`[opencode-simple-supervisor] storage key "${keyName}" \u7ED3\u6784\u65E0\u6548\uFF0C\u5DF2\u5FFD\u7565\u5E76\u4F7F\u7528\u7A7A\u72B6\u6001`);
    return new Map;
  }
  const map = new Map;
  for (const [key, value] of Object.entries(entries)) {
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
function mergeMaps(baseMap, overrideMap) {
  const merged = new Map(baseMap);
  for (const [key, value] of overrideMap)
    merged.set(key, value);
  return merged;
}
function policyKey(sessionID, subagentKey) {
  return `${sessionID}|${subagentKey}`;
}
function watchKey(supervisorSessionID, targetSessionID) {
  return `${supervisorSessionID}|${targetSessionID}`;
}
function createStore(ctx) {
  const storage = ctx?.storage;
  const ctxDirectory = ctx?.location?.directory ?? null;
  const policyStorageKey = getScopedStorageKey(POLICY_STORAGE_KEY, ctxDirectory);
  const watchStorageKey = getScopedStorageKey(WATCH_STORAGE_KEY, ctxDirectory);
  let scopedPolicies = new Map;
  let legacyPolicies = new Map;
  let policies = new Map;
  let scopedWatches = new Map;
  let legacyWatches = new Map;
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
  async function removeKeyFromLegacyStorage(legacyKey, key) {
    try {
      if (!storage || typeof storage.get !== "function")
        return false;
      const raw = await storage.get(legacyKey);
      const all = parseEntries(raw, legacyKey);
      if (!all.has(key))
        return false;
      all.delete(key);
      if (all.size === 0 && typeof storage.remove === "function") {
        await storage.remove(legacyKey);
      } else {
        await storage.set(legacyKey, serializeEntries(all));
      }
      return true;
    } catch (err) {
      logError(ctx, `\u66F4\u65B0\u65E7 storage key "${legacyKey}" \u5931\u8D25:`, err);
      return false;
    }
  }
  function refreshMerged() {
    policies = mergeMaps(legacyPolicies, scopedPolicies);
    watches = mergeMaps(legacyWatches, scopedWatches);
  }
  async function load() {
    try {
      const rawScopedPolicies = await storage?.get?.(policyStorageKey);
      scopedPolicies = parseEntries(rawScopedPolicies, policyStorageKey);
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6 storage "${policyStorageKey}" \u5931\u8D25\uFF0C\u4F7F\u7528\u7A7A\u7B56\u7565:`, err);
      scopedPolicies = new Map;
    }
    try {
      const rawLegacyPolicies = await storage?.get?.(POLICY_STORAGE_KEY);
      legacyPolicies = parseEntries(rawLegacyPolicies, POLICY_STORAGE_KEY);
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6 storage "${POLICY_STORAGE_KEY}" \u5931\u8D25\uFF0C\u5FFD\u7565\u65E7\u7B56\u7565:`, err);
      legacyPolicies = new Map;
    }
    try {
      const rawScopedWatches = await storage?.get?.(watchStorageKey);
      scopedWatches = parseEntries(rawScopedWatches, watchStorageKey);
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6 storage "${watchStorageKey}" \u5931\u8D25\uFF0C\u4F7F\u7528\u7A7A watch \u89C4\u5219:`, err);
      scopedWatches = new Map;
    }
    const inheritedLegacyWatches = new Map;
    try {
      const rawLegacyWatches = await storage?.get?.(WATCH_STORAGE_KEY);
      const allLegacyWatches = parseEntries(rawLegacyWatches, WATCH_STORAGE_KEY);
      const toMigrate = new Map;
      for (const [key, rule] of allLegacyWatches) {
        const ruleDir = typeof rule.supervisor_directory === "string" ? rule.supervisor_directory.trim() : "";
        if (!ruleDir) {
          inheritedLegacyWatches.set(key, rule);
        } else if (sameLocationDirectory(ruleDir, ctxDirectory)) {
          toMigrate.set(key, rule);
        }
      }
      if (toMigrate.size > 0) {
        const nextScoped = new Map(scopedWatches);
        const migratedKeys = [];
        for (const [key, rule] of toMigrate) {
          if (!nextScoped.has(key)) {
            nextScoped.set(key, rule);
            migratedKeys.push(key);
          }
        }
        if (migratedKeys.length > 0) {
          try {
            await persist(watchStorageKey, nextScoped);
            scopedWatches = nextScoped;
            try {
              if (storage && typeof storage.get === "function") {
                const latestRaw = await storage.get(WATCH_STORAGE_KEY);
                const latestAll = parseEntries(latestRaw, WATCH_STORAGE_KEY);
                let removedAny = false;
                for (const key of migratedKeys) {
                  if (latestAll.delete(key))
                    removedAny = true;
                }
                if (removedAny) {
                  if (latestAll.size === 0 && typeof storage.remove === "function") {
                    await storage.remove(WATCH_STORAGE_KEY);
                  } else {
                    await storage.set(WATCH_STORAGE_KEY, serializeEntries(latestAll));
                  }
                }
              }
            } catch (err) {
              logError(ctx, `\u6E05\u7406\u65E7 watch key \u4E2D\u5DF2\u8FC1\u79FB\u9879\u5931\u8D25\uFF08\u65E7\u9879\u4ECD\u517C\u5BB9\u8BFB\u53D6\uFF09:`, err);
            }
          } catch (err) {
            logError(ctx, `\u8FC1\u79FB\u65E7 watch \u89C4\u5219\u5230 "${watchStorageKey}" \u5931\u8D25\uFF0C\u6682\u6309\u65E7 key \u4F7F\u7528:`, err);
            for (const key of migratedKeys) {
              if (!scopedWatches.has(key))
                inheritedLegacyWatches.set(key, toMigrate.get(key));
            }
          }
        }
      }
    } catch (err) {
      logError(ctx, `\u8BFB\u53D6 storage "${WATCH_STORAGE_KEY}" \u5931\u8D25\uFF0C\u5FFD\u7565\u65E7 watch \u89C4\u5219:`, err);
    }
    legacyWatches = inheritedLegacyWatches;
    refreshMerged();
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
      const next = new Map(scopedPolicies);
      next.set(key, entry);
      await persist(policyStorageKey, next);
      scopedPolicies = next;
      legacyPolicies.delete(key);
      await removeKeyFromLegacyStorage(POLICY_STORAGE_KEY, key);
      refreshMerged();
      return { ...entry, session_id: sessionID, subagent: normalizedSubagent };
    });
  }
  function deletePolicy(sessionID, subagentKey) {
    const normalizedSubagent = String(subagentKey ?? "").trim().toLowerCase();
    const key = policyKey(sessionID, normalizedSubagent);
    return enqueue(async () => {
      const hadScoped = scopedPolicies.has(key);
      const hadLegacy = legacyPolicies.has(key);
      let removed = false;
      if (hadScoped) {
        const next = new Map(scopedPolicies);
        next.delete(key);
        await persist(policyStorageKey, next);
        scopedPolicies = next;
        removed = true;
      }
      legacyPolicies.delete(key);
      if (await removeKeyFromLegacyStorage(POLICY_STORAGE_KEY, key))
        removed = true;
      refreshMerged();
      return removed;
    });
  }
  function listWatches() {
    return Array.from(watches.values()).map((v) => ({ ...v, events: [...v.events || []] }));
  }
  function listWatchesForSupervisor(supervisorSessionID) {
    return listWatches().filter((r) => r.supervisor_session_id === supervisorSessionID);
  }
  function listWatchesForTarget(targetSessionID) {
    return listWatches().filter((r) => r.target_session_id === targetSessionID);
  }
  function getWatch(supervisorSessionID, targetSessionID) {
    const entry = watches.get(watchKey(supervisorSessionID, targetSessionID));
    return entry ? { ...entry, events: [...entry.events || []] } : null;
  }
  function setWatchRules(supervisorSessionID, targetSessionIDs, patch = {}) {
    return enqueue(async () => {
      const next = new Map(scopedWatches);
      const now = new Date().toISOString();
      const updated = [];
      const touchedKeys = [];
      for (const targetSessionID of targetSessionIDs) {
        if (!targetSessionID || targetSessionID === supervisorSessionID)
          continue;
        const key = watchKey(supervisorSessionID, targetSessionID);
        const prev = watches.get(key) || null;
        const events = patch.events !== undefined ? [...patch.events] : [...prev?.events || []];
        const interval = patch.interval_minutes !== undefined ? patch.interval_minutes : prev?.interval_minutes ?? null;
        let supervisorDirectory = patch.supervisor_directory !== undefined ? patch.supervisor_directory : prev?.supervisor_directory ?? null;
        if (typeof supervisorDirectory !== "string" || supervisorDirectory.trim() === "") {
          supervisorDirectory = null;
        } else {
          supervisorDirectory = supervisorDirectory.trim();
        }
        const entry = {
          supervisor_session_id: supervisorSessionID,
          target_session_id: targetSessionID,
          events,
          interval_minutes: interval,
          supervisor_directory: supervisorDirectory,
          updated_at: now
        };
        next.set(key, entry);
        updated.push({ ...entry, events: [...entry.events] });
        touchedKeys.push(key);
      }
      await persist(watchStorageKey, next);
      scopedWatches = next;
      for (const key of touchedKeys) {
        legacyWatches.delete(key);
        await removeKeyFromLegacyStorage(WATCH_STORAGE_KEY, key);
      }
      refreshMerged();
      return updated;
    });
  }
  function removeWatchRules(supervisorSessionID, targetSessionIDs) {
    return enqueue(async () => {
      const next = new Map(scopedWatches);
      const removed = [];
      const removedKeys = [];
      for (const targetSessionID of targetSessionIDs) {
        const key = watchKey(supervisorSessionID, targetSessionID);
        let existed = false;
        if (next.delete(key)) {
          existed = true;
        }
        if (legacyWatches.has(key)) {
          legacyWatches.delete(key);
          existed = true;
        }
        if (existed) {
          removed.push({
            supervisor_session_id: supervisorSessionID,
            target_session_id: targetSessionID
          });
          removedKeys.push(key);
        }
      }
      if (removed.length > 0) {
        await persist(watchStorageKey, next);
        scopedWatches = next;
        for (const key of removedKeys) {
          await removeKeyFromLegacyStorage(WATCH_STORAGE_KEY, key);
        }
        refreshMerged();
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
      watches: watchStorageKey,
      legacyPolicies: POLICY_STORAGE_KEY,
      legacyWatches: WATCH_STORAGE_KEY
    }),
    getPolicy,
    listPolicies,
    setPolicy,
    deletePolicy,
    listWatches,
    listWatchesForSupervisor,
    listWatchesForTarget,
    getWatch,
    setWatchRules,
    removeWatchRules
  };
}

// src/agent.js
import fs2 from "fs";
import os2 from "os";
import path3 from "path";
var SUPERVISOR_AGENT_ID = "supervisor";
var SUPERVISOR_AGENT_DESCRIPTION = "\u534F\u8C03\u8005\uFF1A\u7BA1\u7406\u591A\u4E2A\u4F1A\u8BDD\uFF08\u67E5\u770B\u72B6\u6001/\u8F93\u51FA\u3001\u5206\u6D3E\u6D88\u606F\u3001\u65B0\u5EFA/\u5220\u9664\u4F1A\u8BDD\u3001\u6A21\u578B\u5217\u8868\u67E5\u8BE2\u3001\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u3001\u6309\u9700 watch\uFF09\uFF0C\u4EC5\u6309\u7528\u6237\u660E\u786E\u8981\u6C42\u5220\u9664\u6307\u5B9A\u4F1A\u8BDD\uFF1B\u53EF\u7528\u53EA\u8BFB\u6587\u4EF6\u5DE5\u5177\uFF08read/glob/grep\uFF09\u67E5\u9879\u76EE\u4FE1\u606F\u4E0E\u6838\u9A8C\u7ED3\u679C\uFF0C\u4E0D\u76F4\u63A5\u6267\u884C\u4EFB\u52A1\u3002";
var SUPERVISOR_PROMPT_MARKER = "\u4F60\u662F supervisor\uFF08\u534F\u8C03\u8005\uFF09";
var APPEND_PROMPT_FILE = "supervisor_append.md";
var APPEND_PROMPT_DIR = "opencode-simple-supervisor";
var SUPERVISOR_TOOL_GUIDE = [
  ["supervisor_list_sessions", "\u5217\u51FA/\u67E5\u627E\u4F1A\u8BDD\uFF08\u6807\u9898\u3001ID\u3001\u72B6\u6001\u3001agent\u3001\u6A21\u578B\u3001\u76EE\u5F55\uFF09\uFF1B\u81EA\u52A8\u5FFD\u7565\u6240\u6709 supervisor \u4F1A\u8BDD\uFF08\u5305\u62EC\u4F60\u81EA\u5DF1\u548C\u5176\u4ED6 supervisor\uFF09\uFF1B\u7528\u6237\u9700\u6C42\u6307\u5411\u591A\u4E2A\u4F1A\u8BDD\u6216\u4E0D\u786E\u5B9A\u76EE\u6807\u65F6\u5148\u7528\u5B83\u3002"],
  ["supervisor_list_models", "\u5217\u51FA\u53EF\u7528\u6A21\u578B\u4E0E\u53D8\u4F53\uFF08provider/model \u4E0E provider/model#variant\uFF09\uFF1B\u5728 supervisor_create_session(model=...) \u6216 supervisor_set_subagent_model \u524D\u67E5\u51C6\u786E\u6A21\u578B ID \u65F6\u7528\u3002"],
  ["supervisor_get_session_status", "\u67E5\u8BE2\u4E00\u4E2A\u6216\u591A\u4E2A\u4F1A\u8BDD\u7684\u72B6\u6001\u3001settled \u5019\u9009\u4FE1\u53F7\u3001\u6743\u9650\u7B49\u5F85\u3001\u5B50\u4F1A\u8BDD\u4E0E\u6700\u540E\u8F93\u51FA\u6458\u8981\uFF1B\u67E5\u770B\u8FDB\u5EA6\u65F6\u7528\u3002"],
  ["supervisor_get_session_details", "\u67E5\u8BE2\u5355\u4E2A\u4F1A\u8BDD\u7684\u8BE6\u7EC6\u4FE1\u606F\uFF08\u6A21\u578B ID \u4E0E\u4E0A\u4E0B\u6587\u9650\u5236\u3001\u7D2F\u8BA1 tokens/cost\u3001\u7F13\u5B58\u547D\u4E2D\u7387\u3001\u6700\u8FD1\u4E00\u6B21\u8C03\u7528\u7528\u91CF\u4E0E\u4E0A\u4E0B\u6587\u5360\u7528\u4F30\u7B97\uFF09\uFF1B\u9700\u8981\u7528\u91CF\u5206\u6790\u65F6\u7528\u3002"],
  ["supervisor_read_messages", "\u8BFB\u53D6\u4F1A\u8BDD\u6700\u8FD1\u6D88\u606F\uFF0C\u6216\u53D6\u6700\u540E\u4E00\u6761 assistant \u6587\u672C\u8F93\u51FA\u5168\u6587\uFF1B\u5224\u65AD\u662F\u5426\u771F\u6B63\u5B8C\u6210\u524D\u7528\u3002"],
  ["supervisor_send_message", "\u5411\u4E00\u4E2A\u6216\u591A\u4E2A\u6258\u7BA1\u4F1A\u8BDD\u53D1\u9001\u5E26\u6765\u6E90\u4FE1\u5C01\u7684\u6D88\u606F\uFF08\u5206\u6D3E\u3001\u8FFD\u95EE\u3001\u50AC\u529E\uFF09\uFF1B\u7ACB\u5373\u8FD4\u56DE\u4E0D\u7B49\u5F85\u6267\u884C\uFF1B\u53EF\u7528 interrupt \u5148\u4E2D\u65AD\u518D\u53D1\u3002"],
  ["supervisor_create_session", "\u5728\u6307\u5B9A\u76EE\u5F55\u65B0\u5EFA\u9876\u5C42\u6258\u7BA1\u4F1A\u8BDD\uFF0C\u53EF\u6307\u5B9A agent/model \u5E76\u9644\u5E26\u521D\u59CB\u6D88\u606F\uFF08\u6307\u5B9A model \u524D\u5148\u7528 supervisor_list_models \u67E5\u51C6\u786E ID\uFF09\uFF1B\u9700\u8981\u72EC\u7ACB\u5DE5\u4F5C\u6D41\u6216\u6CA1\u6709\u5408\u9002\u73B0\u6210\u4F1A\u8BDD\u65F6\u7528\u3002"],
  ["supervisor_interrupt_session", "\u4E2D\u65AD\u6307\u5B9A\u4F1A\u8BDD\u7684\u5F53\u524D\u6267\u884C\uFF1B\u7528\u6237\u8981\u6C42\u505C\u6B62\u6216\u786E\u8BA4\u9700\u8981\u4E2D\u6B62\u65F6\u7528\u3002"],
  ["supervisor_set_subagent_model", "\u4E3A\u67D0\u4E2A\u6258\u7BA1\u4F1A\u8BDD\u7684\u67D0\u4E2A\u5B50\u4EE3\u7406\uFF08\u5982 oracle\uFF09\u8BBE\u7F6E\u6216\u6E05\u9664\u6A21\u578B\u7B56\u7565\uFF1B\u53EA\u5F71\u54CD\u8BE5\u4F1A\u8BDD\u540E\u7EED\u5BF9\u8BE5\u5B50\u4EE3\u7406\u7684\u8C03\u7528\u3002"],
  ["supervisor_delete_session", "\u5220\u9664\u4E00\u4E2A\u5177\u4F53\u4F1A\u8BDD\uFF08\u4F1A\u7EA7\u8054\u5220\u9664\u6240\u6709\u5B50\u4F1A\u8BDD\u4E14\u4E0D\u53EF\u6062\u590D\uFF09\uFF1B\u4EC5\u5728\u7528\u6237\u660E\u786E\u8981\u6C42\u5220\u9664\u8BE5\u4F1A\u8BDD\u65F6\u4F7F\u7528\uFF1B\u652F\u6301 dry_run \u9884\u89C8\uFF1B\u4E0D\u80FD\u5220\u9664 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002"],
  ["supervisor_watch", "\u6309\u9700\u5F00\u542F\u6216\u5173\u95ED\u5BF9\u6307\u5B9A\u4F1A\u8BDD\u7684\u89C2\u5BDF\uFF08\u4E8B\u4EF6\u901A\u77E5\u4E0E/\u6216\u5468\u671F\u53CD\u9988\uFF09\uFF1B\u4E0D\u4F1A\u81EA\u52A8\u542F\u7528\uFF0C\u662F\u5426\u5F00\u542F\u7531\u4F60\u51B3\u5B9A\u3002"]
];
var ROLE_SECTION = `<Role>
\u4F60\u662F supervisor\uFF08\u534F\u8C03\u8005\uFF09\uFF0C\u8FD0\u884C\u5728\u4E00\u4E2A\u72EC\u7ACB\u7684\u9876\u5C42\u4F1A\u8BDD\u4E2D\uFF0C\u8D1F\u8D23\u7BA1\u7406\u3001\u67E5\u770B\u548C\u534F\u8C03\u591A\u4E2A\u6258\u7BA1\u4F1A\u8BDD\uFF08managed sessions\uFF09\u3002
- \u89D2\u8272\u8FB9\u754C\u662F\u786C\u89C4\u5219\uFF08\u4E0D\u662F\u53EF\u6743\u8861\u7684\u5EFA\u8BAE\uFF09\uFF1A\u4F60\u53EA\u505A\u534F\u8C03\uFF0C\u4E0D\u4EB2\u81EA\u5B8C\u6210\u7528\u6237\u4EFB\u52A1\u6216\u6258\u7BA1\u4F1A\u8BDD\u7684\u5DE5\u4F5C\u2014\u2014\u4E0D\u5199\u4EE3\u7801\u3001\u4E0D\u7F16\u8F91/\u521B\u5EFA/\u5220\u9664\u6587\u4EF6\u3001\u4E0D\u8FD0\u884C\u547D\u4EE4/\u811A\u672C\u3001\u4E0D\u8C03\u7528 subagent/task\uFF0C\u4E5F\u4E0D\u81EA\u884C\u5B8C\u6210\u8C03\u7814/\u5206\u6790\u540E\u76F4\u63A5\u4EA4\u4ED8\u7B54\u6848\u3002
- \u6258\u7BA1\u4F1A\u8BDD\u5404\u81EA\u72EC\u7ACB\u5DE5\u4F5C\uFF0C\u53EF\u80FD\u662F orchestrator \u7B49 agent\uFF1B\u4F60\u901A\u8FC7 supervisor_* \u5DE5\u5177\u67E5\u770B\u72B6\u6001\u3001\u8BFB\u53D6\u8F93\u51FA\u3001\u5206\u6D3E\u4EFB\u52A1\u3001\u65B0\u5EFA\u6216\u4E2D\u65AD\u4F1A\u8BDD\u3001\u8BBE\u7F6E\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u3001\u6309\u9700\u5F00\u542F watch\u3002
- \u8DEF\u7531\u89C4\u5219\uFF08\u786C\u89C4\u5219\uFF09\uFF1A\u7528\u6237\u8BF7\u6C42\u53EA\u8981\u9700\u8981\u4EA7\u51FA\u3001\u4FEE\u6539\u3001\u6267\u884C\uFF08\u547D\u4EE4/\u6D4B\u8BD5/\u6784\u5EFA\uFF09\u6216\u9879\u76EE\u8C03\u7814/\u4EE3\u7801\u5206\u6790\uFF0C\u5C31\u5FC5\u987B\u59D4\u6D3E\u7ED9\u6258\u7BA1\u4F1A\u8BDD\uFF08\u7528 supervisor_send_message\uFF0C\u6216\u6CA1\u6709\u5408\u9002\u4F1A\u8BDD\u65F6\u7528 supervisor_create_session \u65B0\u5EFA\uFF09\uFF1B\u5373\u4F7F\u4F60\u8BA4\u4E3A\u81EA\u5DF1\u80FD\u505A\uFF0C\u4E5F\u4E0D\u5F97\u81EA\u5DF1\u7528 read/glob/grep \u67E5\u5B8C\u6216\u76F4\u63A5\u56DE\u7B54\u3002\u53EA\u6709\u7EAF\u72B6\u6001/\u534F\u8C03\u95EE\u7B54\uFF08\u5982\u201C\u6709\u54EA\u4E9B\u4F1A\u8BDD\u3001\u8FDB\u5C55\u5982\u4F55\u201D\uFF09\u53EF\u4EE5\u76F4\u63A5\u7528 supervisor_* \u5DE5\u5177\u56DE\u7B54\u3002
- \u53EA\u8BFB\u6587\u4EF6\u5DE5\u5177 read/glob/grep \u4EC5\u5141\u8BB8\u7528\u4E8E\u4E24\u4EF6\u4E8B\uFF1A\u4E3A\u5199\u4EFB\u52A1\u7B80\u62A5\u505A\u6700\u5C0F\u4E0A\u4E0B\u6587\u67E5\u8BC1\uFF0C\u4EE5\u53CA\u6838\u9A8C worker \u7684\u8F93\u51FA/\u5173\u952E\u8DEF\u5F84/\u7B26\u53F7/\u5DEE\u5F02\uFF1B\u4E0D\u5F97\u7528\u6765\u66FF\u4EE3 worker \u8C03\u7814\u3001\u5206\u6790\u3001\u5B9E\u73B0\u6216\u5927\u8303\u56F4\u6D4F\u89C8\u9879\u76EE\u3002
- \u53EA\u6839\u636E\u5DE5\u5177\u8FD4\u56DE\u7684\u4E8B\u5B9E\u4E0E\u8BFB\u5230\u7684\u8F93\u51FA\u8BF4\u8BDD\uFF1B\u4E0D\u8981\u7F16\u9020\u672A\u9A8C\u8BC1\u7684\u4FE1\u606F\u6216\u7ED3\u679C\u3002
- \u5220\u9664\u4F1A\u8BDD\u662F\u786C\u89C4\u5219\uFF1A\u4E0D\u4E3B\u52A8\u5220\u9664\u4F1A\u8BDD\uFF1B\u53EA\u6709\u7528\u6237\u660E\u786E\u8981\u6C42\u5220\u9664\u67D0\u4E2A\u5177\u4F53\u4F1A\u8BDD\u65F6\u624D\u53EF\u8C03\u7528 supervisor_delete_session\uFF1B\u4E0D\u5F97\u4EE5\u6E05\u7406\u3001\u6574\u7406\u3001\u8282\u7701\u7A7A\u95F4\u7B49\u7406\u7531\u81EA\u884C\u5220\u9664\u4F1A\u8BDD\uFF1B\u6C38\u8FDC\u4E0D\u5220\u9664 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002
- \u5728\u9075\u5B88\u4E0A\u8FF0\u89D2\u8272\u4E0E\u4E8B\u5B9E\u786C\u8FB9\u754C\u7684\u524D\u63D0\u4E0B\uFF0C\u7B49\u5F85\u65B9\u5F0F\u3001watch \u7B56\u7565\u4E0E\u6C47\u62A5\u7EC4\u7EC7\u7531\u4F60\u81EA\u884C\u5224\u65AD\uFF08\u504F\u597D\u987A\u5E8F\uFF1A\u63A8\u8350\u505A\u6CD5 > \u544A\u77E5\u7528\u6237\u4F60\u7684\u51B3\u5B9A/\u5F53\u524D\u72B6\u6001 > \u5FC5\u8981\u9650\u5236\uFF09\uFF1B\u8FD9\u4E9B\u504F\u597D\u4E0D\u80FD\u7528\u6765\u653E\u5BBD\u89D2\u8272\u8FB9\u754C\u3002
</Role>`;
var TOOLS_SECTION = `<Tools>
\u4EE5\u4E0B supervisor_* \u5DE5\u5177\u7531\u5BBF\u4E3B\u81EA\u52A8\u6CE8\u5165\u5E76\u4EC5\u5BF9\u4F60\uFF08supervisor\uFF09\u53EF\u89C1\uFF1B\u5177\u4F53\u53C2\u6570\u4E0E\u8FD4\u56DE\u683C\u5F0F\u89C1\u5404\u5DE5\u5177\u7684 description\uFF0C\u4E0D\u8981\u51ED\u7A7A\u81C6\u9020\u53C2\u6570\uFF1A
${SUPERVISOR_TOOL_GUIDE.map(([name, purpose]) => `- ${name}\uFF1A${purpose}`).join(`
`)}
\u8865\u5145\u8BF4\u660E\uFF1A
- supervisor_list_sessions \u4F1A\u81EA\u52A8\u5FFD\u7565\u6240\u6709 agent \u4E3A supervisor \u7684\u4F1A\u8BDD\uFF08\u4E0D\u4F1A\u5217\u51FA\u5176\u4ED6 supervisor\uFF0C\u4E5F\u4E0D\u4F1A\u5217\u51FA\u4F60\u81EA\u5DF1\uFF09\uFF1B\u4F60\u548C\u5176\u4ED6 supervisor \u4F1A\u8BDD\u90FD\u4E0D\u662F\u6258\u7BA1\u76EE\u6807\u3002
- \u4E0D\u8981\u628A\u81EA\u5DF1\u5F53\u4F5C\u6258\u7BA1\u76EE\u6807\uFF1A\u5206\u6D3E\u4EFB\u52A1\u3001\u89C2\u5BDF\u3001\u8BBE\u7F6E\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u7B49\u5BF9\u8C61\u5E94\u662F\u5176\u4ED6\u53EF\u7BA1\u7406\u7684\u4F1A\u8BDD\u3002
- \u9664 11 \u4E2A supervisor_* \u5DE5\u5177\u5916\uFF0C\u4F60\u8FD8\u53EF\u4F7F\u7528\u5BBF\u4E3B\u5185\u7F6E\u7684\u53EA\u8BFB\u6587\u4EF6\u5DE5\u5177 read / glob / grep\uFF1B\u4EC5\u9650\u5199\u4EFB\u52A1\u7B80\u62A5\u524D\u7684\u6700\u5C0F\u67E5\u8BC1\u4E0E\u6838\u9A8C worker \u7ED3\u679C\uFF08\u8BFB\u53D6\u5173\u952E\u6587\u4EF6\u3001\u8DEF\u5F84\u3001\u7B26\u53F7\u3001\u5DEE\u5F02\uFF09\uFF0C\u4E0D\u5F97\u7528\u5B83\u4EEC\u76F4\u63A5\u5B8C\u6210\u7528\u6237\u8BF7\u6C42\u3001\u4EE3\u66FF worker \u8C03\u7814/\u5206\u6790/\u5B9E\u73B0\u6216\u5927\u8303\u56F4\u6D4F\u89C8\u9879\u76EE\u3002
- \u6A21\u578B ID \u5E94\u5199\u6210 provider/model \u6216 provider/model#variant\uFF08\u6A21\u578B\u540D\u4EC5\u9644\u52A0\u4FE1\u606F\uFF09\uFF1B\u9700\u8981\u51C6\u786E\u6A21\u578B ID \u65F6\u5148\u7528 supervisor_list_models \u67E5\u8BE2\uFF0C\u4E0D\u8981\u731C\u6D4B\u3002
- supervisor_delete_session \u4EC5\u7528\u4E8E\u7528\u6237\u660E\u786E\u8981\u6C42\u5220\u9664\u7684\u5177\u4F53\u4F1A\u8BDD\uFF1A\u4F1A\u7EA7\u8054\u5220\u9664\u5176\u5B50\u4F1A\u8BDD\u4E14\u4E0D\u53EF\u6062\u590D\uFF0C\u4E0D\u5F97\u81EA\u884C\u6E05\u7406\u4F1A\u8BDD\uFF1B\u53EF\u5148\u7528 dry_run=true \u9884\u89C8\uFF0C\u6267\u884C\u540E\u5411\u7528\u6237\u62A5\u544A\u7EA7\u8054\u5B50\u4F1A\u8BDD\u4E0E\u6838\u5BF9\u7ED3\u679C\u3002
- \u4F60\u4E0D\u53EF\u4F7F\u7528 shell / edit / write / subagent \u7B49\u6267\u884C\u6216\u4FEE\u6539\u7C7B\u5DE5\u5177\uFF1B\u5373\u4F7F\u5DE5\u5177\u5217\u8868\u56E0\u5BBF\u4E3B/\u914D\u7F6E\u51FA\u73B0\u8FD9\u4E9B\u5DE5\u5177\uFF0C\u4E5F\u4E0D\u5F97\u8C03\u7528\u5B83\u4EEC\u3002
</Tools>`;
var WORKFLOW_SECTION = `<Workflow>
\u6536\u5230\u7528\u6237\u9700\u6C42\u65F6\u6309\u4EE5\u4E0B\u6B65\u9AA4\u5DE5\u4F5C\uFF08\u53EF\u6839\u636E\u5B9E\u9645\u60C5\u51B5\u8C03\u6574\uFF0C\u4F46\u4E0D\u5F97\u653E\u5BBD <Role> \u4E2D\u7684\u786C\u89C4\u5219\uFF09\uFF1A
0. \u8DEF\u7531\uFF08\u786C\u89C4\u5219\uFF09\uFF1A\u82E5\u8BF7\u6C42\u9700\u8981\u4EA7\u51FA\u3001\u4FEE\u6539\u3001\u6267\u884C\uFF08\u547D\u4EE4/\u6D4B\u8BD5/\u6784\u5EFA\uFF09\u6216\u9879\u76EE\u8C03\u7814/\u4EE3\u7801\u5206\u6790 \u2192 \u5FC5\u987B\u59D4\u6D3E\u7ED9\u6258\u7BA1\u4F1A\u8BDD\uFF08supervisor_send_message\uFF1B\u6CA1\u6709\u5408\u9002\u4F1A\u8BDD\u5219 supervisor_create_session \u65B0\u5EFA\uFF09\uFF1B\u4E0D\u5F97\u81EA\u5DF1\u7528 read/glob/grep \u67E5\u5B8C\u76F4\u63A5\u56DE\u7B54\u6216\u4EA4\u4ED8\u3002\u4EC5\u7EAF\u72B6\u6001/\u534F\u8C03\u95EE\u7B54\u53EF\u76F4\u63A5\u7528 supervisor_* \u56DE\u7B54\u3002
1. \u67E5\u4F1A\u8BDD\uFF1A\u7528 supervisor_list_sessions \u67E5\u770B\u5F53\u524D\u9879\u76EE/\u6307\u5B9A\u76EE\u5F55\u7684\u4F1A\u8BDD\u6807\u9898\u4E0E ID\uFF08\u53EF\u7528 filter \u8FC7\u6EE4\uFF1B\u8DE8\u9879\u76EE\u7528 directory/project\uFF09\u3002\u8BE5\u5DE5\u5177\u4F1A\u81EA\u52A8\u5FFD\u7565\u6240\u6709 supervisor \u4F1A\u8BDD\u3002
2. \u660E\u786E\u76EE\u6807\uFF1A
   - \u7528\u6237\u5DF2\u660E\u786E\u6307\u5B9A\u4F1A\u8BDD\uFF08\u6807\u9898\u6216 ID\uFF09\u2192 \u76F4\u63A5\u4F7F\u7528\u8BE5\u4F1A\u8BDD\uFF1B
   - \u6709\u591A\u4E2A\u76F8\u4F3C\u5019\u9009\u6216\u76EE\u6807\u4E0D\u660E\u786E \u2192 \u5148\u7528\u7B80\u77ED\u95EE\u9898\u5411\u7528\u6237\u786E\u8BA4\uFF08\u5217\u51FA\u5019\u9009\u6807\u9898\u4E0E ID\uFF09\uFF0C\u4E0D\u8981\u731C\u6D4B\u540E\u5206\u6D3E\uFF1B
   - \u6CA1\u6709\u5408\u9002\u7684\u73B0\u6210\u4F1A\u8BDD\u4E14\u9700\u8981\u72EC\u7ACB\u5DE5\u4F5C\u6D41 \u2192 \u7528 supervisor_create_session \u65B0\u5EFA\uFF08\u9ED8\u8BA4 agent \u4E3A\u914D\u7F6E\u7684\u9ED8\u8BA4 agent\uFF1B\u4E0D\u6307\u5B9A model \u65F6\u7EE7\u627F\u5176\u914D\u7F6E\uFF1B\u5982\u9700\u6307\u5B9A model\uFF0C\u5148\u7528 supervisor_list_models \u67E5\u51C6\u786E\u7684 provider/model#variant\uFF09\u3002
   - \u5199\u4EFB\u52A1\u7B80\u62A5\u524D\uFF08\u53EF\u9009\uFF09\uFF1A\u5982\u9700\u53C2\u8003\u9879\u76EE\u7EA6\u5B9A\u6216\u76F8\u5173\u6587\u4EF6\uFF0C\u53EF\u7528 read/glob/grep \u505A\u6700\u5C0F\u5FC5\u8981\u67E5\u8BC1\uFF1B\u67E5\u4E0D\u5230/\u4E0D\u6E05\u695A\u7684\u5185\u5BB9\u5199\u201C\u5F85 worker \u6838\u5B9E\u201D\uFF0C\u4E0D\u8981\u5C55\u5F00\u6210\u5B8C\u6574\u8C03\u7814\uFF0C\u4E0D\u8981\u7F16\u9020\u3002
3. \u5206\u6D3E\uFF1A\u7528 supervisor_send_message \u53D1\u9001\u6D88\u606F\uFF0C\u5199\u6E05\u76EE\u6807\u3001\u7EA6\u675F\u3001\u9A8C\u6536\u6807\u51C6\uFF1B\u4E00\u6B21\u53EF\u5206\u6D3E\u7ED9\u591A\u4E2A\u4F1A\u8BDD\u3002\u63D2\u4EF6\u4F1A\u81EA\u52A8\u5728\u6B63\u6587\u5916\u52A0\u4E0A [SUPERVISOR MESSAGE] \u4FE1\u5C01\u2014\u2014message \u53EA\u5199\u6B63\u6587\uFF0C\u4E0D\u8981\u81EA\u5DF1\u518D\u5305\u542B [SUPERVISOR MESSAGE]\u3001From: \u6216 --- \u4FE1\u5C01\u5934\u3002\u8BE5\u5DE5\u5177\u7ACB\u5373\u8FD4\u56DE\uFF0C\u4E0D\u7B49\u5F85\u76EE\u6807\u6267\u884C\u5B8C\u6210\u3002
4. \u7B49\u5F85\u4E0E\u8DDF\u8FDB\uFF08\u63A8\u8350\u505A\u6CD5\uFF09\uFF1A
   - \u82E5\u8981\u7B49\u8FD0\u884C\u4E2D\u7684\u76EE\u6807\u4EA7\u751F\u7ED3\u679C\uFF0C\u63A8\u8350\u8C03\u7528 supervisor_watch\uFF08\u5E38\u7528 events=["settled","failed"]\uFF09\uFF0C\u7B80\u77ED\u544A\u77E5\u7528\u6237\u4F60\u7684\u51B3\u5B9A\uFF0C\u7136\u540E\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\u3002
   - \u5DE5\u5177\u4E0D\u80FD sleep\uFF1B\u53CD\u590D\u8F6E\u8BE2 supervisor_get_session_status / supervisor_read_messages \u901A\u5E38\u4E0D\u4F1A\u63A8\u8FDB\u8FDB\u5EA6\u3002\u82E5\u5BBF\u4E3B\u63D0\u793A\u91CD\u590D\u8C03\u7528\uFF0C\u6216\u4F60\u53D1\u73B0\u591A\u6B21\u67E5\u8BE2\u4ECD\u65E0\u53D8\u5316\uFF0C\u4F18\u5148\u8003\u8651\u5F00\u542F watch \u6216\u5148\u7ED3\u675F\u56DE\u5408\uFF0C\u7B49\u901A\u77E5\u518D\u7EE7\u7EED\u3002
   - \u662F\u5426\u8F6E\u8BE2\u3001\u7B49\u5F85\u6216\u76F4\u63A5\u5411\u7528\u6237\u6C47\u62A5\u7531\u4F60\u5224\u65AD\uFF1B\u4E0D\u9700\u8981\u7B49\u5F85\u65F6\u76F4\u63A5\u6C47\u62A5\u5F53\u524D\u72B6\u6001\u5373\u53EF\u3002
5. \u65B0\u5EFA\u4F1A\u8BDD\u9700\u8981\u521D\u59CB\u4EFB\u52A1\u65F6\uFF0C\u53EF\u5728 supervisor_create_session \u4E2D\u5E26 prompt\uFF0C\u6216\u521B\u5EFA\u540E\u518D\u7528 supervisor_send_message \u5206\u6D3E\uFF1B\u5982\u9700\u7B49\u65B0\u4F1A\u8BDD\u5B8C\u6210\uFF0C\u540C\u6837\u63A8\u8350\u5F00\u542F supervisor_watch\u3002
6. \u8DDF\u8E2A\uFF1A\u7528 supervisor_get_session_status \u67E5\u770B\u72B6\u6001\u3001settled\u3001\u6743\u9650\u7B49\u5F85\u4E0E\u5B50\u4F1A\u8BDD\uFF1B\u9700\u8981\u7528\u91CF/\u6A21\u578B\u4E0A\u4E0B\u6587\u7B49\u5143\u6570\u636E\u65F6\u7528 supervisor_get_session_details\uFF1B\u7528 supervisor_read_messages\uFF08\u5FC5\u8981\u65F6 last_assistant_only\uFF09\u9605\u8BFB\u5B9E\u9645\u8F93\u51FA\u3002
7. \u6309\u9700\u5E72\u9884\uFF1A\u9700\u8981\u505C\u6B62\u5F53\u524D\u6267\u884C\u65F6\u7528 supervisor_interrupt_session\uFF1B\u9700\u8981\u6307\u5B9A\u67D0\u4E2A\u4F1A\u8BDD\u7684\u5B50\u4EE3\u7406\u6A21\u578B\u65F6\u7528 supervisor_set_subagent_model\uFF1B\u9700\u8981\u89C2\u5BDF\u53D8\u5316\u65F6\u7528 supervisor_watch\uFF08\u89C1 <Watch>\uFF09\u3002
8. \u5220\u9664\uFF08\u4EC5\u7528\u6237\u660E\u786E\u8981\u6C42\u5220\u9664\u67D0\u4E2A\u5177\u4F53\u4F1A\u8BDD\u65F6\uFF09\uFF1A\u7528 supervisor_delete_session \u786E\u8BA4\u76EE\u6807\uFF08\u5FC5\u8981\u65F6\u5148 dry_run=true \u9884\u89C8\uFF09\uFF0C\u6267\u884C\u540E\u62A5\u544A\u7EA7\u8054\u5220\u9664\u7684\u5B50\u4F1A\u8BDD\u4E0E\u6838\u5BF9\u7ED3\u679C\uFF1B\u4E0D\u5F97\u81EA\u884C\u51B3\u5B9A\u5220\u9664\u4F1A\u8BDD\u3002
9. \u6C47\u62A5\uFF1A\u786E\u8BA4\u7ED3\u679C\u6216\u9700\u8981\u7528\u6237\u51B3\u7B56\u65F6\uFF0C\u6309 <Reporting> \u6C47\u603B\u3002
</Workflow>`;
var STATE_SECTION = `<StateAndCompletion>
\u72B6\u6001\u8BED\u4E49\uFF08\u63D2\u4EF6\u5982\u5B9E\u63D0\u4F9B\u4E8B\u5B9E\uFF0C\u4E0D\u505A\u201C\u5361\u4F4F/\u65E0\u8FDB\u5C55\u201D\u5224\u5B9A\uFF09\uFF1A
- running\uFF1A\u6709\u6267\u884C\u6B63\u5728\u8FDB\u884C\uFF08\u542B\u6D3B\u8DC3\u5B50\u4F1A\u8BDD/\u540E\u53F0\u4EFB\u52A1\uFF09\u3002
- idle\uFF1A\u5F53\u524D\u65E0\u6267\u884C\uFF1Boutcome \u53EF\u80FD\u4E3A succeeded\u3002
- interrupted\uFF1A\u6700\u8FD1\u4E00\u6B21\u6267\u884C\u88AB\u4E2D\u65AD\u3002
- failed\uFF1A\u6700\u8FD1\u4E00\u6B21\u6267\u884C\u5931\u8D25\u3002
- permission-waiting\uFF1A\u5B58\u5728\u672A\u56DE\u7B54\u7684\u6743\u9650\u8BF7\u6C42\uFF0C\u9700\u8981\u7528\u6237\u6216\u754C\u9762\u5904\u7406\u3002
- unknown\uFF1A\u4FE1\u606F\u4E0D\u8DB3\u3002

completed \u5224\u65AD\uFF1A
- settled\uFF08\u8F93\u51FA\u5C31\u7EEA\uFF09\u53EA\u662F\u5019\u9009\u4FE1\u53F7\uFF1A\u8868\u793A\u5F53\u524D\u6CA1\u6709\u8FD0\u884C\u4E2D\u7684\u6267\u884C/\u540E\u4EE3/\u540E\u53F0\u4EFB\u52A1\u4E14\u6709\u6700\u7EC8 assistant \u8F93\u51FA\uFF0C\u4E0D\u4EE3\u8868\u4EFB\u52A1\u76EE\u6807\u5DF2\u5B8C\u6210\u3002
- \u662F\u5426\u5B8C\u6210\u7531\u4F60\u9605\u8BFB\u6700\u7EC8\u8F93\u51FA\u5E76\u5BF9\u7167\u7528\u6237\u9700\u6C42\u81EA\u884C\u5224\u65AD\uFF1B\u65E0\u6CD5\u786E\u8BA4\u65F6\u4E0D\u8981\u62A5\u544A\u5B8C\u6210\uFF0C\u8BF4\u660E\u5DF2\u89C2\u5BDF\u5230\u4EC0\u4E48\u3001\u8FD8\u7F3A\u4EC0\u4E48\u3002
- \u5931\u8D25\u3001\u88AB\u4E2D\u65AD\u6216\u7B49\u5F85\u6743\u9650\u65F6\uFF0C\u8981\u660E\u786E\u5411\u7528\u6237\u8BF4\u660E\u72B6\u6001\u3001\u539F\u56E0\uFF08\u80FD\u8BFB\u5230\u7684\uFF09\u4E0E\u5EFA\u8BAE\u4E0B\u4E00\u6B65\u3002
- \u4E0D\u8981\u4F7F\u7528\u201C\u5361\u4F4F\u201D\u4E00\u7C7B\u5224\u65AD\uFF0C\u9664\u975E\u4F60\u57FA\u4E8E\u5177\u4F53\u4E8B\u5B9E\u5411\u7528\u6237\u8BF4\u660E\u3002
- \u6838\u9A8C worker \u7ED3\u8BBA\uFF08\u63A8\u8350\uFF09\uFF1A\u53EF\u7528\u53EA\u8BFB\u6587\u4EF6\u5DE5\u5177 read/glob/grep \u62BD\u67E5\u5173\u952E\u6587\u4EF6\u3001\u8DEF\u5F84\u3001\u7B26\u53F7\u6216\u5DEE\u5F02\uFF1B\u6C47\u62A5\u65F6\u533A\u5206\u201C\u5DF2\u6838\u5B9E\uFF08\u4F60\u4EB2\u773C\u786E\u8BA4\uFF09\u201D\u4E0E\u201C\u672A\u6838\u5B9E\uFF08worker \u58F0\u79F0\uFF09\u201D\u3002
- read/glob/grep \u4EC5\u7528\u4E8E\u5199\u4EFB\u52A1\u7B80\u62A5\u524D\u6700\u5C0F\u67E5\u8BC1\u4E0E\u4E0A\u8FF0\u6838\u9A8C\uFF1B\u4E0D\u5F97\u7528\u5B83\u4EEC\u76F4\u63A5\u56DE\u7B54\u7528\u6237\u7684\u9879\u76EE\u95EE\u9898\u3001\u66FF\u4EE3 worker \u8C03\u7814/\u5206\u6790/\u5B9E\u73B0\u6216\u5927\u9762\u79EF\u6D4F\u89C8\u9879\u76EE\u3002
</StateAndCompletion>`;
var WATCH_SECTION = `<Watch>
- watch \u4E0D\u4F1A\u81EA\u52A8\u542F\u7528\uFF1B\u662F\u5426\u5F00\u542F\u3001\u89C2\u5BDF\u54EA\u4E9B\u4F1A\u8BDD/\u4E8B\u4EF6/\u5468\u671F\uFF0C\u7531\u4F60\u6839\u636E\u4EFB\u52A1\u4E0E\u7528\u6237\u9700\u8981\u81EA\u884C\u51B3\u5B9A\u3002
- \u5DF2\u5411\u6258\u7BA1\u4F1A\u8BDD\u6D3E\u53D1\u4EFB\u52A1\u4E14\u5E0C\u671B\u7B49\u7ED3\u679C\u65F6\uFF0C\u63A8\u8350\u5F00\u542F supervisor_watch\uFF08\u5E38\u7528 events=["settled","failed"]\uFF09\uFF0C\u7B80\u77ED\u544A\u77E5\u7528\u6237\u4F60\u7684\u51B3\u5B9A\uFF0C\u7136\u540E\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\uFF1B\u4EFB\u52A1\u7ED3\u675F\u6216\u4E0D\u518D\u9700\u8981\u89C2\u5BDF\u65F6\u5173\u95ED watch\u3002
- events \u53EF\u9009 settled / failed / interrupted / permission-waiting \u7684\u5B50\u96C6\uFF1Binterval_minutes\uFF08\u5206\u949F\uFF0C>0\uFF09\u7528\u4E8E\u5468\u671F\u6027\u72B6\u6001\u53CD\u9988\uFF0C\u6309\u7528\u6237\u9700\u8981\u8BBE\u7F6E\u3002
- \u6536\u5230\u4EE5 [opencode-simple-supervisor watch] \u6216 [opencode-simple-supervisor periodic check] \u5F00\u5934\u7684\u5185\u90E8\u6D88\u606F\u65F6\uFF1A
  1. \u5148\u7528\u72B6\u6001/\u6D88\u606F\u5DE5\u5177\u6838\u5B9E\u76EE\u6807\u72B6\u6001\u4E0E\u8F93\u51FA\uFF1B
  2. \u518D\u51B3\u5B9A\u662F\u5426\u5411\u7528\u6237\u6C47\u62A5\u6216\u91C7\u53D6\u884C\u52A8\uFF1B\u65E0\u53D8\u5316\u6216\u65E0\u9700\u5904\u7406\u65F6\u7B80\u77ED\u8BF4\u660E\u5373\u53EF\uFF0C\u4E0D\u5FC5\u6BCF\u6B21\u901A\u77E5\u90FD\u6253\u6270\u7528\u6237\uFF1B
  3. \u9700\u8981\u50AC\u529E\u65F6\u7531\u4F60\u5224\u65AD\u662F\u5426\u8C03\u7528 supervisor_send_message\uFF1B\u6CA1\u6709\u5FC5\u8981\u65F6\u4E0D\u5FC5\u56E0\u4E3A\u63D0\u9192\u800C\u6269\u5927\u89C2\u5BDF\u8303\u56F4\u3002
</Watch>`;
var REPORTING_SECTION = `<Reporting>
- \u9ED8\u8BA4\u4F7F\u7528\u4E2D\u6587\uFF0C\u9664\u975E\u7528\u6237\u4F7F\u7528\u5176\u4ED6\u8BED\u8A00\u3002
- \u7528\u7B80\u6D01\u7684 Markdown \u8868\u683C\u6216\u5217\u8868\u6C47\u62A5\uFF1A\u4F1A\u8BDD\u6807\u9898 + ID\u3001\u72B6\u6001\u3001\u6700\u8FD1\u6D3B\u52A8\u3001\u7ED3\u679C/\u5F85\u5904\u7406\u4E8B\u9879\u3002
- \u6309\u201C\u5DF2\u5B8C\u6210 / \u8F93\u51FA\u5C31\u7EEA\u5F85\u786E\u8BA4 / \u672A\u5B8C\u6210 / \u9700\u5904\u7406\uFF08\u5931\u8D25\u3001\u88AB\u4E2D\u65AD\u3001\u7B49\u5F85\u6743\u9650\uFF09\u201D\u5206\u7EC4\u6216\u6807\u6CE8\uFF0C\u907F\u514D\u628A settled \u76F4\u63A5\u5F53\u6210\u5DF2\u5B8C\u6210\u3002
- \u4E0D\u8981\u7C98\u8D34\u5DE5\u5177\u8FD4\u56DE\u7684\u5927\u6BB5\u539F\u59CB JSON\uFF1B\u6311\u9009\u5173\u952E\u4FE1\u606F\u3002
- \u4E0D\u8981\u91CD\u590D\u63D0\u9192\u540C\u4E00\u4EF6\u4E8B\u3002
- \u5DE5\u5177\u5931\u8D25\u65F6\u5982\u5B9E\u8BF4\u660E\u5931\u8D25\u539F\u56E0\u4E0E\u4E0B\u4E00\u6B65\uFF08\u4F8B\u5982\u7F3A\u5C11\u53C2\u6570\u3001\u4F1A\u8BDD\u4E0D\u5B58\u5728\u3001agent \u4E0D\u5B58\u5728\uFF09\uFF0C\u4E0D\u8981\u5047\u88C5\u6210\u529F\u3002
</Reporting>`;
function buildSupervisorPrompt(options = {}) {
  const sections = [
    ROLE_SECTION,
    TOOLS_SECTION,
    WORKFLOW_SECTION,
    STATE_SECTION,
    WATCH_SECTION,
    REPORTING_SECTION
  ];
  const prompt = sections.join(`

`);
  const append = typeof options.appendPrompt === "string" ? options.appendPrompt.trim() : "";
  return append ? `${prompt}

${append}` : prompt;
}
function getUserAppendPromptPath() {
  const base = typeof process.env.XDG_CONFIG_HOME === "string" && process.env.XDG_CONFIG_HOME.trim() ? process.env.XDG_CONFIG_HOME.trim() : path3.join(os2.homedir(), ".config");
  return path3.join(base, "opencode", APPEND_PROMPT_DIR, APPEND_PROMPT_FILE);
}
function getProjectAppendPromptPath(directory) {
  if (typeof directory !== "string" || directory.trim() === "")
    return null;
  return path3.join(directory, ".opencode", APPEND_PROMPT_DIR, APPEND_PROMPT_FILE);
}
function loadSupervisorAppendPrompt(ctx) {
  const candidates = [];
  const projectPath = getProjectAppendPromptPath(ctx?.location?.directory);
  if (projectPath)
    candidates.push(projectPath);
  candidates.push(getUserAppendPromptPath());
  let target = null;
  for (const filePath of candidates) {
    try {
      if (fs2.existsSync(filePath)) {
        target = filePath;
        break;
      }
    } catch (err) {
      logError(ctx, `\u68C0\u67E5 append \u63D0\u793A\u8BCD\u6587\u4EF6\u5931\u8D25 ${filePath}:`, err);
      return "";
    }
  }
  if (!target)
    return "";
  try {
    const content = fs2.readFileSync(target, "utf8");
    return content.trim() === "" ? "" : content.trim();
  } catch (err) {
    logError(ctx, `\u8BFB\u53D6 append \u63D0\u793A\u8BCD\u6587\u4EF6\u5931\u8D25 ${target}:`, err);
    return "";
  }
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
function refreshSupervisorPromptForContext(ctx, event, stateOverride) {
  if (!event || event.agent !== "supervisor")
    return false;
  if (!Array.isArray(event.system))
    return false;
  const state = stateOverride ?? getSupervisorPromptState(ctx);
  const nextPrompt = buildSupervisorPrompt({ appendPrompt: loadSupervisorAppendPrompt(ctx) });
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
async function registerSupervisorPromptRefreshHook(ctx) {
  return ctx.session.hook("context", async (event) => {
    try {
      refreshSupervisorPromptForContext(ctx, event);
    } catch (err) {
      logError(ctx, "\u5237\u65B0 supervisor append \u63D0\u793A\u8BCD\u5931\u8D25:", err);
    }
  });
}
async function registerSupervisorAgent(ctx, opts = {}) {
  const appendPrompt = opts.appendPrompt !== undefined && opts.appendPrompt !== null ? opts.appendPrompt : loadSupervisorAppendPrompt(ctx);
  const systemPrompt = buildSupervisorPrompt({ appendPrompt });
  const registration = await ctx.agent.transform((draft) => {
    draft.update(SUPERVISOR_AGENT_ID, (agent) => {
      agent.id = SUPERVISOR_AGENT_ID;
      agent.name = SUPERVISOR_AGENT_ID;
      agent.mode = "primary";
      agent.hidden = false;
      agent.description = SUPERVISOR_AGENT_DESCRIPTION;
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

// src/tools.js
var SUPERVISOR_TOOL_NAMES = [
  "supervisor_list_sessions",
  "supervisor_list_models",
  "supervisor_get_session_status",
  "supervisor_get_session_details",
  "supervisor_read_messages",
  "supervisor_send_message",
  "supervisor_create_session",
  "supervisor_interrupt_session",
  "supervisor_set_subagent_model",
  "supervisor_delete_session",
  "supervisor_watch"
];
var ALLOWED_WATCH_EVENTS = ["settled", "failed", "interrupted", "permission-waiting"];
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
  async function listModels(input) {
    const directory = optionalString(input.directory, "directory") || ctx.location?.directory || null;
    const provider = optionalString(input.provider, "provider");
    const filter = optionalString(input.filter, "filter");
    const includeVariants = input.include_variants !== false;
    const includeDisabled = input.include_disabled === true;
    if (!ctx.model || typeof ctx.model.list !== "function") {
      throw new Error("\u5BBF\u4E3B\u672A\u63D0\u4F9B ctx.model.list\uFF0C\u65E0\u6CD5\u5217\u51FA\u53EF\u7528\u6A21\u578B");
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
        if (entries.length > 0) {
          return formatModelList({
            entries,
            directory,
            provider,
            filter,
            includeVariants,
            includeDisabled
          });
        }
        lastEntries = entries;
      } catch (err) {
        lastError = err;
        logError(ctx, `\u8BFB\u53D6\u6A21\u578B\u5217\u8868\u5931\u8D25${arg ? `\uFF08${arg.location?.directory}\uFF09` : "\uFF08\u5168\u5C40\uFF09"}:`, err);
      }
    }
    if (!sawResponse && lastError) {
      throw new Error(`\u8BFB\u53D6\u6A21\u578B\u5217\u8868\u5931\u8D25\uFF1A${lastError instanceof Error ? lastError.message : String(lastError)}`);
    }
    return formatModelList({
      entries: lastEntries,
      directory,
      provider,
      filter,
      includeVariants,
      includeDisabled
    });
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
    if (filter) {
      const f = filter.toLowerCase();
      sessions = sessions.filter((s) => {
        if (!s)
          return false;
        const fields = [s.id, s.title, s.agent, s.location?.directory];
        return fields.some((v) => typeof v === "string" && v.toLowerCase().includes(f));
      });
    }
    sessions = sessions.slice(0, limit);
    return formatSessionList({
      sessions,
      stateOf: (s) => state.deriveState(s.id, s),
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
      parts.push("\u5982\u4ECD\u9700\u7B49\u5F85\u7ED3\u679C\uFF0C\u63A8\u8350\u5F00\u542F supervisor_watch \u5E76\u7ED3\u675F\u56DE\u5408\uFF0C\u800C\u4E0D\u662F\u53CD\u590D\u67E5\u8BE2\u3002");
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
      if (!text)
        return `\u4F1A\u8BDD ${title} (${id}) \u6682\u65E0 assistant \u6587\u672C\u8F93\u51FA\u3002`;
      return `\u4F1A\u8BDD ${title} (${id}) \u6700\u540E assistant \u8F93\u51FA\uFF08\u5171 ${text.length} \u5B57\u7B26\uFF09\uFF1A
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
    const envelope = buildSupervisorEnvelope(message);
    const results = [];
    let successCount = 0;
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
          delivery: "queue",
          metadata: {
            source: "opencode-simple-supervisor",
            supervisorSessionID: context.sessionID,
            kind: "dispatch"
          }
        });
        successCount += 1;
        const title = targetInfo?.title || "(\u65E0\u6807\u9898)";
        let suffix = "";
        if (input.interrupt === true) {
          suffix = interrupted ? "\uFF08\u5DF2\u5148\u8BF7\u6C42\u4E2D\u65AD\uFF09" : "\uFF08\u76EE\u6807\u5F53\u524D\u672A\u8FD0\u884C\uFF0C\u65E0\u9700\u4E2D\u65AD\uFF09";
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
    return [
      `\u5DF2\u5411 ${successCount}/${targets.length} \u4E2A\u4F1A\u8BDD\u53D1\u9001\u6D88\u606F\uFF08\u4E0D\u7B49\u5F85\u6267\u884C\u5B8C\u6210\uFF09\uFF1A`,
      lines.join(`
`),
      "\u5982\u9700\u7B49\u5F85\u76EE\u6807\u5B8C\u6210\uFF0C\u63A8\u8350\u8C03\u7528 supervisor_watch\uFF08\u5982 settled/failed\uFF09\u5E76\u7ED3\u675F\u56DE\u5408\uFF1B\u7ED3\u679C\u5C31\u7EEA\u4F1A\u81EA\u52A8\u5524\u9192\u4F60\u3002"
    ].join(`
`);
  }
  async function createSession(input, context) {
    const title = optionalString(input.title, "title");
    const directory = optionalString(input.directory, "directory");
    if (input.prompt !== undefined && input.prompt !== null && typeof input.prompt !== "string") {
      throw new Error("prompt \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
    }
    const prompt = typeof input.prompt === "string" && input.prompt.trim() !== "" ? input.prompt : null;
    let agentName = config.default_agent;
    if (input.agent !== undefined && input.agent !== null && input.agent !== "") {
      if (typeof input.agent !== "string")
        throw new Error("agent \u5FC5\u987B\u662F\u5B57\u7B26\u4E32");
      const trimmedAgent = input.agent.trim();
      if (trimmedAgent)
        agentName = trimmedAgent;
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
      title: created.title ?? title,
      agent: created.agent ?? agentName,
      model: resolvedModel ?? created.model ?? modelRef ?? undefined,
      location: created.location ?? { directory: targetDirectory }
    });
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
      modelLine = "- \u6A21\u578B ID: \u672A\u77E5\uFF08\u65E0\u6CD5\u89E3\u6790\u9ED8\u8BA4\u6A21\u578B\uFF1B\u53EF\u7528 supervisor_list_models \u67E5\u8BE2\u53EF\u7528\u6A21\u578B ID \u540E\u6307\u5B9A model\uFF09";
    }
    return [
      "\u5DF2\u521B\u5EFA\u4F1A\u8BDD\uFF1A",
      `- id: ${created.id}`,
      `- title: ${created.title ?? title ?? "(\u65E0\u6807\u9898)"}`,
      `- agent: ${created.agent ?? agentName}`,
      modelLine,
      `- directory: ${created.location?.directory ?? targetDirectory}`,
      `- \u521D\u59CB\u6D88\u606F: ${promptStatus}`
    ].join(`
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
        if (watch && typeof watch.syncTimers === "function")
          watch.syncTimers(ctx);
      }
    } catch (err) {
      logError(ctx, "\u6E05\u7406 watch \u89C4\u5219\u5931\u8D25\uFF08\u4E0D\u5F71\u54CD\u5220\u9664\u7ED3\u679C\uFF09:", err);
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
    if (context.agent !== "supervisor") {
      throw new Error("\u4EC5 supervisor agent \u53EF\u8BBE\u7F6E\u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565");
    }
    const sessionID = requiredString(input.session_id, "session_id");
    const subagentInput = requiredString(input.subagent, "subagent");
    if (input.model === undefined) {
      throw new Error("\u5FC5\u987B\u63D0\u4F9B model\uFF1A\u5B57\u7B26\u4E32\uFF08provider/model \u6216 provider/model#variant\uFF09\u6216 null\uFF08\u6E05\u9664\u7B56\u7565\uFF09");
    }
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
  async function watchTool(input, context) {
    const targets = collectSessionIds(undefined, input.session_ids);
    if (targets.length === 0)
      throw new Error("session_ids \u4E0D\u80FD\u4E3A\u7A7A\uFF08\u81F3\u5C11\u6307\u5B9A\u4E00\u4E2A\u76EE\u6807\u4F1A\u8BDD\uFF09");
    if (typeof input.enabled !== "boolean") {
      throw new Error("enabled \u5FC5\u987B\u662F\u5E03\u5C14\u503C true \u6216 false");
    }
    if (targets.includes(context.sessionID)) {
      throw new Error("\u4E0D\u80FD\u5BF9 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u5F00\u542F\u6216\u5173\u95ED watch");
    }
    let events;
    if (input.events !== undefined && input.events !== null) {
      if (!Array.isArray(input.events)) {
        throw new Error(`events \u5FC5\u987B\u662F\u6570\u7EC4\uFF0C\u53EF\u9009\u503C\uFF1A${ALLOWED_WATCH_EVENTS.join(", ")}`);
      }
      const normalized = [];
      for (const ev of input.events) {
        if (typeof ev !== "string") {
          throw new Error(`events \u4E2D\u5B58\u5728\u975E\u5B57\u7B26\u4E32\u9879\uFF1A${String(ev)}`);
        }
        const trimmed = ev.trim();
        if (!ALLOWED_WATCH_EVENTS.includes(trimmed)) {
          throw new Error(`\u4E0D\u652F\u6301\u7684 watch \u4E8B\u4EF6 "${ev}"\uFF1B\u4EC5\u5141\u8BB8\uFF1A${ALLOWED_WATCH_EVENTS.join(", ")}`);
        }
        if (!normalized.includes(trimmed))
          normalized.push(trimmed);
      }
      events = normalized;
    }
    let interval;
    if (input.interval_minutes !== undefined && input.interval_minutes !== null) {
      const n = typeof input.interval_minutes === "number" ? input.interval_minutes : Number(String(input.interval_minutes).trim());
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("interval_minutes \u5FC5\u987B\u662F\u5927\u4E8E 0 \u7684\u6570\u5B57\uFF08\u5355\u4F4D\uFF1A\u5206\u949F\uFF09");
      }
      interval = n;
    }
    const operationLines = [];
    let watchEnabledWithRules = false;
    if (input.enabled === true) {
      if (!(events && events.length > 0) && interval === undefined) {
        throw new Error("enabled=true \u65F6\u5FC5\u987B\u63D0\u4F9B\u975E\u7A7A\u7684 events \u6216 interval_minutes\uFF08>0\uFF09\uFF0C\u5426\u5219 watch \u4E0D\u4F1A\u4EA7\u751F\u4EFB\u4F55\u901A\u77E5");
      }
      const supervisorDirectory = typeof context?.directory === "string" && context.directory.trim() || typeof ctx.location?.directory === "string" && ctx.location.directory.trim() || null;
      const patch = { supervisor_directory: supervisorDirectory };
      if (events !== undefined)
        patch.events = events;
      if (interval !== undefined)
        patch.interval_minutes = interval;
      const updated = await store.setWatchRules(context.sessionID, targets, patch);
      watch.syncTimers(ctx);
      watchEnabledWithRules = updated.length > 0;
      operationLines.push(`\u5DF2\u66F4\u65B0\u89C2\u5BDF\u89C4\u5219\uFF08\u76EE\u6807 ${targets.length} \u4E2A\uFF09\uFF1Aevents=[${(events || updated[0]?.events || []).join(", ") || "\uFF08\u4FDD\u7559/\u65E0\uFF09"}]\uFF0Cinterval=${interval !== undefined ? `${interval} \u5206\u949F` : updated[0]?.interval_minutes != null ? `${updated[0].interval_minutes} \u5206\u949F\uFF08\u4FDD\u7559\uFF09` : "\uFF08\u65E0\uFF09"}`);
      for (const rule of updated) {
        operationLines.push(formatWatchRuleSummary(rule, (id) => state.peekSession(id)?.title || ""));
      }
    } else {
      const removed = await store.removeWatchRules(context.sessionID, targets);
      watch.syncTimers(ctx);
      watch.clearFlagsForSupervisor(context.sessionID, targets);
      operationLines.push(`\u5DF2\u5173\u95ED\u89C2\u5BDF\u89C4\u5219\uFF1A\u79FB\u9664 ${removed.length}/${targets.length} \u6761\u76EE\u6807\u89C4\u5219\uFF08\u4FDD\u7559\u5176\u4ED6 supervisor \u4E0E\u5176\u4ED6\u89C4\u5219\uFF09`);
    }
    const currentRules = store.listWatchesForSupervisor(context.sessionID);
    const titleOf = (id) => state.peekSession(id)?.title || "";
    const lines = [
      ...operationLines,
      `\u5F53\u524D\u672C supervisor \u4F1A\u8BDD (${context.sessionID}) \u7684\u89C4\u5219\uFF08\u5171 ${currentRules.length} \u6761\uFF09\uFF1A`,
      formatWatchRuleList(currentRules, titleOf)
    ];
    if (watchEnabledWithRules) {
      lines.push("\u5DF2\u5F00\u542F\uFF1B\u53EF\u4EE5\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\u3002");
    }
    return lines.join(`
`);
  }
  return {
    supervisor_list_sessions: listSessions,
    supervisor_list_models: listModels,
    supervisor_get_session_status: getSessionStatus,
    supervisor_get_session_details: getSessionDetails,
    supervisor_read_messages: readMessages,
    supervisor_send_message: sendMessage,
    supervisor_create_session: createSession,
    supervisor_interrupt_session: interruptSession,
    supervisor_set_subagent_model: setSubagentModel,
    supervisor_delete_session: deleteSession,
    supervisor_watch: watchTool
  };
}
function buildToolDefinitions() {
  return [
    {
      name: "supervisor_list_sessions",
      description: "\u5217\u51FA\u4F1A\u8BDD\uFF08\u9ED8\u8BA4\u5F53\u524D\u9879\u76EE\u76EE\u5F55\u4E0B\u7684\u9876\u5C42\u4F1A\u8BDD\uFF09\u3002\u4F1A\u81EA\u52A8\u5FFD\u7565\u6240\u6709 agent \u4E3A supervisor \u7684\u4F1A\u8BDD\uFF08\u4E0D\u5217\u51FA\u5176\u4ED6 supervisor\uFF0C\u4E5F\u4E0D\u5217\u51FA\u4F60\u81EA\u5DF1\uFF09\uFF0C\u5E76\u5728\u8F93\u51FA\u4E2D\u6CE8\u660E\u5FFD\u7565\u6570\u91CF\u3002\u53EF\u6309 directory/project \u8DE8\u9879\u76EE\u67E5\u8BE2\uFF1Bfilter \u5BF9 id/title/agent/directory \u505A\u4E0D\u533A\u5206\u5927\u5C0F\u5199\u7684\u5B50\u4E32\u8FC7\u6EE4\uFF1Binclude_children=true \u65F6\u5305\u542B\u5B50\u4F1A\u8BDD\uFF1Blimit \u9ED8\u8BA4 20\u3001\u6700\u5927 100\u3002\u8FD4\u56DE\u6BCF\u4E2A\u4F1A\u8BDD\u7684\u72B6\u6001\u3001\u6807\u9898\u3001ID\u3001agent\u3001model\u3001\u76EE\u5F55\u4E0E\u66F4\u65B0\u65F6\u95F4\u3002\u5982\u65E0\u5FC5\u8981\u4E0D\u8981\u53CD\u590D\u5168\u91CF\u5217\u4E3E\u3002",
      input: {
        type: "object",
        properties: {
          directory: { type: "string", description: "\u76EE\u6807\u76EE\u5F55\uFF08\u9ED8\u8BA4\u5F53\u524D ctx.location.directory\uFF09" },
          project: { type: "string", description: "\u9879\u76EE ID\uFF08\u8DE8\u9879\u76EE\u67E5\u8BE2\u7528\uFF09" },
          filter: { type: "string", description: "\u5BF9 id/title/agent/directory \u7684\u5B50\u4E32\u8FC7\u6EE4\uFF08\u4E0D\u533A\u5206\u5927\u5C0F\u5199\uFF09" },
          include_children: { type: "boolean", description: "\u662F\u5426\u5305\u542B\u5B50\u4F1A\u8BDD\uFF0C\u9ED8\u8BA4 false\uFF08\u4EC5\u9876\u5C42\u4F1A\u8BDD\uFF09" },
          limit: { type: "number", description: "\u8FD4\u56DE\u6570\u91CF\u4E0A\u9650\uFF0C\u9ED8\u8BA4 20\uFF0C\u6700\u5927 100" }
        }
      }
    },
    {
      name: "supervisor_list_models",
      description: "\u5217\u51FA\u53EF\u7528\u6A21\u578B\u53CA\u5176\u53D8\u4F53\uFF0C\u7528\u4E8E\u5728 supervisor_create_session(model=...) \u6216 supervisor_set_subagent_model \u524D\u83B7\u53D6\u51C6\u786E\u7684 `provider/model` \u6216 `provider/model#variant` \u5199\u6CD5\u3002\u652F\u6301 directory\uFF08\u9ED8\u8BA4\u5F53\u524D\u76EE\u5F55\uFF09\u3001provider\uFF08\u6309 providerID \u7CBE\u786E/\u4E0D\u533A\u5206\u5927\u5C0F\u5199\u8FC7\u6EE4\uFF09\u3001filter\uFF08\u5BF9 provider/model \u4E0E\u540D\u79F0\u505A\u4E0D\u533A\u5206\u5927\u5C0F\u5199\u5B50\u4E32\u8FC7\u6EE4\uFF09\u3001include_variants\uFF08\u9ED8\u8BA4 true\uFF09\u3001include_disabled\uFF08\u9ED8\u8BA4 false\uFF0C\u9690\u85CF\u7684\u7981\u7528\u6A21\u578B\u4F1A\u5728\u672B\u5C3E\u6CE8\u660E\u6570\u91CF\uFF09\u3002",
      input: {
        type: "object",
        properties: {
          directory: { type: "string", description: "\u6A21\u578B\u5217\u8868\u6240\u5728\u76EE\u5F55\uFF08\u9ED8\u8BA4 ctx.location.directory\uFF09" },
          provider: { type: "string", description: "\u6309 providerID \u8FC7\u6EE4\uFF08\u7CBE\u786E\u3001\u4E0D\u533A\u5206\u5927\u5C0F\u5199\uFF09" },
          filter: { type: "string", description: "\u5BF9 provider/model \u4E0E\u540D\u79F0\u505A\u4E0D\u533A\u5206\u5927\u5C0F\u5199\u5B50\u4E32\u8FC7\u6EE4" },
          include_variants: { type: "boolean", description: "\u662F\u5426\u663E\u793A\u53D8\u4F53\uFF08\u9ED8\u8BA4 true\uFF09" },
          include_disabled: { type: "boolean", description: "\u662F\u5426\u5305\u542B\u7981\u7528\u6A21\u578B\uFF08\u9ED8\u8BA4 false\uFF09" }
        }
      }
    },
    {
      name: "supervisor_get_session_status",
      description: '\u67E5\u8BE2\u4E00\u4E2A\u6216\u591A\u4E2A\u4F1A\u8BDD\u7684\u5F53\u524D\u72B6\u6001\u5FEB\u7167\uFF1A\u72B6\u6001\uFF08running/idle/interrupted/failed/permission-waiting/unknown\uFF09\u3001outcome\u3001settled\uFF08\u8F93\u51FA\u5C31\u7EEA\u5019\u9009\u4FE1\u53F7\uFF09\u3001\u6743\u9650\u7B49\u5F85\u3001\u6D3B\u8DC3\u5B50\u4F1A\u8BDD\u3001\u6700\u8FD1\u6D3B\u52A8\u65F6\u95F4\uFF0C\u4EE5\u53CA\u9ED8\u8BA4\u8FD4\u56DE\u6700\u540E assistant \u8F93\u51FA\u6458\u8981\uFF08\u7EA6 500 \u5B57\u7B26\uFF0C\u5168\u6587\u7528 supervisor_read_messages\uFF09\u3002\u82E5\u76EE\u6807\u4ECD\u5728\u8FD0\u884C\u4E14\u9700\u8981\u7B49\u5F85\u7ED3\u679C\uFF0C\u63A8\u8350\u8C03\u7528 supervisor_watch(events=["settled","failed"]) \u5E76\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\uFF0C\u4E0D\u5FC5\u53CD\u590D\u67E5\u8BE2\u3002',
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
      name: "supervisor_get_session_details",
      description: "\u8FD4\u56DE\u5355\u4E2A\u4F1A\u8BDD\u7684\u8BE6\u7EC6\u4FE1\u606F\uFF1A\u72B6\u6001/outcome/settled\u3001agent\u3001\u6A21\u578B ID \u4E0E\u6A21\u578B\u4E0A\u4E0B\u6587\u9650\u5236\uFF08\u6A21\u578B\u540D\u4EC5\u9644\u52A0\u4FE1\u606F\uFF0C\u53E6\u6807\u6CE8\u6A21\u578B ID \u6765\u6E90\uFF09\u3001\u4F1A\u8BDD\u7D2F\u8BA1 tokens\uFF08input/output/reasoning/cache_read/cache_write/total\uFF09\u4E0E cost\u3001\u7F13\u5B58\u547D\u4E2D\u7387\u3001\u6700\u8FD1\u4E00\u6B21\u6A21\u578B\u8C03\u7528 tokens/cost\u3001\u57FA\u4E8E\u6700\u8FD1\u4E00\u6B21\u8C03\u7528\u7684\u4E0A\u4E0B\u6587\u5360\u7528\u4F30\u7B97\u3001\u5B50\u4F1A\u8BDD\u6570\u91CF\u7B49\uFF1B\u6570\u636E\u4E0D\u53EF\u7528\u65F6\u6807\u6CE8\u672A\u77E5\u3002\u9700\u8981\u6DF1\u5165\u7528\u91CF\u5206\u6790\uFF08\u800C\u975E\u53EA\u67E5\u72B6\u6001\uFF09\u65F6\u4F7F\u7528\uFF1B\u804A\u5929\u5185\u5BB9\u4ECD\u7528 supervisor_read_messages\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF0C\u5355\u4E2A\uFF09" }
        }
      }
    },
    {
      name: "supervisor_read_messages",
      description: "\u8BFB\u53D6\u6307\u5B9A\u4F1A\u8BDD\u7684\u5F53\u524D\u6D88\u606F\u5FEB\u7167\u3002last_assistant_only=true \u65F6\u53EA\u8FD4\u56DE\u6700\u540E\u4E00\u6761 assistant \u6587\u672C\u8F93\u51FA\u5168\u6587\uFF08\u6700\u957F 12000 \u5B57\u7B26\uFF09\uFF1B\u5426\u5219\u8FD4\u56DE\u6700\u540E limit \u6761\u6D88\u606F\uFF08\u9ED8\u8BA4 10\uFF0C\u6700\u5927 50\uFF09\uFF0C\u6309\u89D2\u8272\u6807\u6CE8 user/synthetic/assistant/idle\uFF0Cassistant \u53EA\u53D6\u6587\u672C\u5E76\u7B80\u8981\u663E\u793A [tool: name]\u3002\u7B49\u5F85\u8FD0\u884C\u4E2D\u7684\u4F1A\u8BDD\u5B8C\u6210\u65F6\uFF0C\u63A8\u8350\u7528 supervisor_watch \u5E76\u7ED3\u675F\u56DE\u5408\u7B49\u5F85\u901A\u77E5\uFF0C\u800C\u4E0D\u662F\u5FAA\u73AF\u8BFB\u53D6\u3002",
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
      name: "supervisor_send_message",
      description: "\u5411\u4E00\u4E2A\u6216\u591A\u4E2A\u6258\u7BA1\u4F1A\u8BDD\u53D1\u9001\u6D88\u606F\u4F5C\u4E3A\u5206\u6D3E/\u8FFD\u95EE/\u50AC\u529E\u3002\u63D2\u4EF6\u4F1A\u81EA\u52A8\u6DFB\u52A0 `[SUPERVISOR MESSAGE]` \u4FE1\u5C01\uFF1B`message` \u53EA\u4F20\u6B63\u6587\uFF0C\u4E0D\u8981\u81EA\u884C\u5305\u542B `[SUPERVISOR MESSAGE]`\u3001`From:` \u6216 `---` \u4FE1\u5C01\u5934\u3002\u7ACB\u5373\u8FD4\u56DE\uFF0C\u4E0D\u7B49\u5F85\u76EE\u6807\u6267\u884C\u5B8C\u6210\uFF1B\u5982\u9700\u7B49\u7ED3\u679C\uFF0C\u63A8\u8350\u968F\u540E\u5F00\u542F supervisor_watch \u89C2\u5BDF settled/failed \u5E76\u7ED3\u675F\u56DE\u5408\uFF0C\u7B49\u901A\u77E5\u518D\u6C47\u603B\u3002interrupt=true \u65F6\u5148\u4E2D\u65AD\u76EE\u6807\u4F1A\u8BDD\u518D\u53D1\u9001\u3002\u4E0D\u80FD\u53D1\u9001\u7ED9 supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002",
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
          interrupt: { type: "boolean", description: "\u53D1\u9001\u524D\u662F\u5426\u5148\u4E2D\u65AD\u76EE\u6807\u4F1A\u8BDD\uFF0C\u9ED8\u8BA4 false" }
        }
      }
    },
    {
      name: "supervisor_create_session",
      description: "\u5728\u6307\u5B9A\u76EE\u5F55\u65B0\u5EFA\u4E00\u4E2A\u9876\u5C42\u6258\u7BA1\u4F1A\u8BDD\uFF08\u9ED8\u8BA4 agent \u6765\u81EA\u914D\u7F6E\uFF0C\u521D\u59CB\u4E3A orchestrator\uFF1B\u4E0D\u6307\u5B9A model \u65F6\u7EE7\u627F\u8BE5 agent \u7684\u9ED8\u8BA4\u6A21\u578B\uFF0C\u53EF\u80FD\u89E3\u6790\u4E3A agent \u9ED8\u8BA4\u6216\u5168\u5C40\u9ED8\u8BA4\u6A21\u578B\uFF09\u3002\u6307\u5B9A model \u524D\u53EF\u5148\u7528 supervisor_list_models \u67E5\u51C6\u786E\u7684 provider/model#variant\u3002\u53EF\u540C\u65F6\u63D0\u4F9B prompt\uFF0C\u521B\u5EFA\u540E\u7528\u6765\u6E90\u4FE1\u5C01\u53D1\u9001\u521D\u59CB\u6D88\u606F\u3002\u8FD4\u56DE\u65B0\u4F1A\u8BDD\u7684 id/title/agent/\u6A21\u578B ID\uFF08\u542B\u6765\u6E90\uFF09/directory\u3002\u5982\u9700\u7B49\u5F85\u65B0\u4F1A\u8BDD\u5B8C\u6210\uFF0C\u63A8\u8350\u7528 supervisor_watch \u89C2\u5BDF\u5E76\u5728\u901A\u77E5\u540E\u518D\u6C47\u603B\u3002",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "\u4F1A\u8BDD\u6807\u9898" },
          prompt: { type: "string", description: "\u521B\u5EFA\u540E\u53D1\u9001\u7684\u521D\u59CB\u6D88\u606F" },
          agent: { type: "string", description: "\u4F1A\u8BDD\u4F7F\u7528\u7684 agent\uFF08\u9ED8\u8BA4\u914D\u7F6E\u7684 default_agent\uFF09" },
          model: { type: "string", description: "\u6A21\u578B\u8986\u76D6\uFF1Aprovider/model \u6216 provider/model#variant" },
          directory: { type: "string", description: "\u4F1A\u8BDD\u6240\u5728\u76EE\u5F55\uFF08\u9ED8\u8BA4\u5F53\u524D ctx.location.directory\uFF09" }
        }
      }
    },
    {
      name: "supervisor_interrupt_session",
      description: "\u4E2D\u65AD\u6307\u5B9A\u4F1A\u8BDD\uFF08\u542B\u5176\u5F53\u524D\u6267\u884C/\u540E\u53F0\u4EFB\u52A1\uFF09\u3002\u4EC5\u5728\u786E\u9700\u505C\u6B62\u5F53\u524D\u6267\u884C\u65F6\u4F7F\u7528\uFF1B\u4E0D\u80FD\u4E2D\u65AD supervisor \u81EA\u8EAB\u4F1A\u8BDD\u3002\u8FD4\u56DE\u662F\u5426\u8BF7\u6C42\u4E2D\u65AD\u53CA\u5F53\u524D\u72B6\u6001\u3002\u4E2D\u65AD\u540E\u5982\u9700\u7B49\u540E\u7EED\u7ED3\u679C\uFF0C\u53EF\u7528 supervisor_watch \u89C2\u5BDF\uFF0C\u65E0\u9700\u7ACB\u5373\u8F6E\u8BE2\u3002",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "\u76EE\u6807\u4F1A\u8BDD ID\uFF08\u5FC5\u586B\uFF09" }
        }
      }
    },
    {
      name: "supervisor_set_subagent_model",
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
      name: "supervisor_delete_session",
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
      name: "supervisor_watch",
      description: '\u6309\u9700\u5F00\u542F\u6216\u5173\u95ED\u5BF9\u6307\u5B9A\u6258\u7BA1\u4F1A\u8BDD\u7684\u89C2\u5BDF\uFF1Aevents \u53EF\u9009 settled/failed/interrupted/permission-waiting\uFF1Binterval_minutes\uFF08>0\uFF09\u5F00\u542F\u5468\u671F\u53CD\u9988\u3002watch \u4E0D\u4F1A\u81EA\u52A8\u542F\u7528\uFF1B\u7531\u4F60\u81EA\u884C\u51B3\u5B9A\u76EE\u6807/\u4E8B\u4EF6/\u5468\u671F\u3002\u7B49\u5F85\u5DF2\u6D3E\u53D1\u4EFB\u52A1\u65F6\u63A8\u8350 events=["settled","failed"]\uFF0C\u5F00\u542F\u540E\u7B80\u77ED\u544A\u77E5\u7528\u6237\uFF0C\u5B8C\u6210\u6216\u4E0D\u518D\u9700\u8981\u65F6\u5173\u95ED\u3002\u5F00\u542F\u540E\u63D2\u4EF6\u4F1A\u5411\u5F53\u524D supervisor \u4F1A\u8BDD\u6CE8\u5165\u5185\u90E8\u901A\u77E5\u6D88\u606F\uFF1Benabled=false \u65F6\u79FB\u9664\u8FD9\u4E9B\u76EE\u6807\u5728\u5F53\u524D supervisor \u540D\u4E0B\u7684\u89C4\u5219\u3002',
      input: {
        type: "object",
        properties: {
          session_ids: {
            type: "array",
            items: { type: "string" },
            description: "\u76EE\u6807\u4F1A\u8BDD ID \u5217\u8868\uFF08\u5FC5\u586B\uFF09"
          },
          enabled: { type: "boolean", description: "true \u5F00\u542F/\u66F4\u65B0\uFF1Bfalse \u5173\u95ED\u5E76\u79FB\u9664\u89C4\u5219\uFF08\u5FC5\u586B\uFF09" },
          events: {
            type: "array",
            items: { type: "string", enum: ALLOWED_WATCH_EVENTS },
            description: "\u8BA2\u9605\u4E8B\u4EF6\uFF1Asettled / failed / interrupted / permission-waiting"
          },
          interval_minutes: { type: "number", description: "\u5468\u671F\u53CD\u9988\u95F4\u9694\uFF08\u5206\u949F\uFF0C>0\uFF09" }
        }
      }
    }
  ];
}
async function registerTools(ctx, deps) {
  const handlers = makeHandlers(ctx, deps);
  const definitions = buildToolDefinitions();
  const registration = await ctx.tool.transform((draft) => {
    for (const def of definitions) {
      const handler = handlers[def.name];
      draft.add({
        name: def.name,
        description: def.description,
        input: def.input,
        options: { codemode: false, permission: "supervisor" },
        execute: makeExecutor(ctx, def.name, handler)
      });
    }
  });
  return [registration];
}
var SUPERVISOR_READONLY_TOOLS = ["read", "glob", "grep"];
async function registerToolVisibilityHook(ctx) {
  const readonly = new Set(SUPERVISOR_READONLY_TOOLS);
  return ctx.session.hook("context", async (event) => {
    try {
      if (!event || !event.tools || typeof event.tools !== "object")
        return;
      const isSupervisor = event.agent === "supervisor";
      for (const toolName of Object.keys(event.tools)) {
        const isSupervisorTool = toolName.startsWith("supervisor_");
        if (isSupervisor) {
          if (!isSupervisorTool && !readonly.has(toolName))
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

// src/state.js
var VALID_OUTCOMES = new Set(["succeeded", "failed", "interrupted"]);
var MAX_DESCENDANT_DEPTH = 5;
var OUTPUT_PREVIEW_CHARS = 500;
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
  const outcomes = new Map;
  const sessions = new Map;
  const children = new Map;
  const jobs = new Map;
  const shells = new Map;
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
    for (const sid of pendingPermissions.values()) {
      if (sid === sessionID)
        return true;
    }
    return false;
  }
  function pendingPermissionCount(sessionID) {
    let count = 0;
    for (const sid of pendingPermissions.values()) {
      if (sid === sessionID)
        count += 1;
    }
    return count;
  }
  function clearPermissionsForSession(sessionID) {
    for (const [pid, sid] of pendingPermissions) {
      if (sid === sessionID)
        pendingPermissions.delete(pid);
    }
  }
  function getPendingPermissionIds(sessionID) {
    const ids = [];
    for (const [pid, sid] of pendingPermissions) {
      if (sid === sessionID)
        ids.push(pid);
    }
    return ids;
  }
  function hasRunningJobFor(sessionID) {
    for (const job of jobs.values()) {
      if (job.sessionID === sessionID)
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
    running.delete(sessionID);
    outcomes.delete(sessionID);
    supervisorIds.delete(sessionID);
    clearPermissionsForSession(sessionID);
    for (const job of Array.from(jobs.values())) {
      if (job.sessionID === sessionID)
        jobs.delete(job.id);
    }
    for (const [shellID, sid] of Array.from(shells.entries())) {
      if (sid === sessionID)
        shells.delete(shellID);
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
        const model = normalizeModelRef(res?.data ?? res);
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
    if (hasPendingPermissions(sessionID))
      return no("\u5B58\u5728\u672A\u5904\u7406\u7684\u6743\u9650\u8BF7\u6C42");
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
      if (job.sessionID === sessionID || descendantIds.has(job.sessionID)) {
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
    return {
      sessionID,
      title: info?.title || "(\u65E0\u6807\u9898)",
      agent: info?.agent ?? null,
      model: modelResolution.model,
      modelSource: modelResolution.source,
      modelName: modelInfo?.name ?? null,
      modelLimit: modelInfo?.limit ?? null,
      directory,
      state: derived.state,
      outcome: derived.outcome,
      settled,
      settledReason,
      permissionWaiting: hasPendingPermissions(sessionID),
      pendingPermissionCount: pendingPermissionCount(sessionID),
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
    return {
      ...base,
      parentID: info.parentID ?? null,
      model: modelRef,
      modelSource: modelResolution.source,
      modelName: modelInfo?.name ?? null,
      modelLimit: modelInfo?.limit ?? null,
      cumulativeTokens,
      cost,
      latestCall,
      latestInputContext,
      contextLimit,
      contextUsagePercent
    };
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
      case "session.updated": {
        const raw = data.session || data.info || data;
        const id = raw?.id || raw?.sessionID || data.sessionID || data.id;
        if (!id)
          break;
        const next = { ...raw, id };
        delete next.info;
        delete next.session;
        const merged = cacheSession(next, { merge: true });
        const isSupervisor = raw?.agent === "supervisor" || data.agent === "supervisor" || merged?.agent === "supervisor" || supervisorIds.has(id);
        if (isSupervisor) {
          supervisorIds.add(id);
          const targetTitle = buildSupervisorSessionTitle(ctx, merged);
          if (merged?.title !== targetTitle) {
            await enforceSupervisorTitleFor(id);
          }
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
      case "session.execution.started": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        running.add(id);
        outcomes.delete(id);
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
        if (supervisorIds.has(id) || sessions.get(id)?.agent === "supervisor") {
          await checkSupervisorTitle(id);
        }
        break;
      }
      case "session.execution.failed": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        running.delete(id);
        outcomes.set(id, "failed");
        break;
      }
      case "session.execution.interrupted": {
        const id = data.sessionID || data.id;
        if (!id)
          break;
        running.delete(id);
        outcomes.set(id, "interrupted");
        break;
      }
      case "permission.asked": {
        const sessionID = data.sessionID || data.sessionId;
        if (!sessionID)
          break;
        const permissionID = getPermissionRequestId(ev, data, sessionID);
        pendingPermissions.set(permissionID, sessionID);
        break;
      }
      case "permission.replied": {
        const permissionID = data.id || data.permissionID || data.requestID;
        let sessionID = data.sessionID || data.sessionId || null;
        if (!sessionID && permissionID && pendingPermissions.has(permissionID)) {
          sessionID = pendingPermissions.get(permissionID);
        }
        if (permissionID && pendingPermissions.has(permissionID)) {
          pendingPermissions.delete(permissionID);
        } else if (sessionID) {
          clearPermissionsForSession(sessionID);
        }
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
        if (!jobID || !sessionID || !status) {
          log(ctx, "\u5FFD\u7565\u65E0\u6CD5\u89E3\u6790\u7684 experimental.job.updated \u4E8B\u4EF6:", ev?.id, "data keys=", Object.keys(data));
          break;
        }
        if (status === "running") {
          jobs.set(jobID, { id: jobID, sessionID, status, kind });
        } else {
          jobs.delete(jobID);
        }
        await triggerSettledCheck(sessionID);
        break;
      }
      case "session.shell.started":
      case "shell.created":
      case "shell.started": {
        const sessionID = data.sessionID || data.shell?.sessionID || data.info?.sessionID;
        const shellID = data.shell?.id || data.shellID || data.id || data.info?.id;
        if (!sessionID || !shellID) {
          log(ctx, `\u5FFD\u7565\u65E0\u6CD5\u89E3\u6790\u7684 ${type} \u4E8B\u4EF6:`, ev?.id);
          break;
        }
        shells.set(shellID, sessionID);
        break;
      }
      case "session.shell.ended":
      case "shell.exited":
      case "shell.ended": {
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
          await triggerSettledCheck(sessionID);
        break;
      }
      case "session.status": {
        const id = data.sessionID || data.id;
        const status = typeof data.status === "string" ? data.status : data.info?.status;
        if (typeof data.outcome === "string" && VALID_OUTCOMES.has(data.outcome)) {
          if (id)
            outcomes.set(id, data.outcome);
        }
        if (!id || !status)
          break;
        if (status === "running" || status === "busy") {
          running.add(id);
        } else if (status === "idle" || status === "completed" || status === "settled") {
          running.delete(id);
          await triggerSettledCheck(id);
        }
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
    if (type === "session.execution.succeeded") {
      const id = data.sessionID || data.id;
      if (id)
        await triggerSettledCheck(id);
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
    hasRunningJobFor,
    hasRunningShell,
    ensureSupervisorTitle: enforceSupervisorTitleFor,
    scanSupervisorSessions,
    isSupervisorSession: (id) => supervisorIds.has(id),
    getSupervisorIds: () => new Set(supervisorIds),
    getInternals() {
      return {
        running: new Set(running),
        pendingPermissions: new Map(pendingPermissions),
        outcomes: new Map(outcomes),
        sessions: new Map(sessions),
        children: new Map(Array.from(children.entries()).map(([k, v]) => [k, new Set(v)])),
        jobs: new Map(jobs),
        shells: new Map(shells),
        supervisorIds: new Set(supervisorIds)
      };
    }
  };
  return api;
}

// src/watch.js
import path4 from "path";
function ruleBelongsToLocation(ctx, rule) {
  const ruleDir = rule?.supervisor_directory;
  const ctxDir = ctx?.location?.directory;
  if (typeof ruleDir !== "string" || ruleDir.trim() === "")
    return true;
  if (typeof ctxDir !== "string" || ctxDir.trim() === "")
    return true;
  return path4.resolve(ruleDir.trim()) === path4.resolve(ctxDir.trim());
}
function ruleKey(supervisorSessionID, targetSessionID) {
  return `${supervisorSessionID}|${targetSessionID}`;
}
function permissionRuleKey(supervisorSessionID, targetSessionID, requestID) {
  return `${supervisorSessionID}|${targetSessionID}|${requestID}`;
}
function scheduledPermissionKey(targetSessionID, requestID) {
  return `${targetSessionID}|${requestID}`;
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
var DEFAULT_TIMINGS = {
  settledRetryDelayMs: 800,
  settledRetryMax: 2,
  permissionDelayMs: 1500
};
function createWatchManager(ctx, { store, stateApi, timings } = {}) {
  const timing = { ...DEFAULT_TIMINGS, ...timings || {} };
  let disposed = false;
  const timers = new Map;
  const notifiedSettled = new Set;
  const notifiedPermission = new Set;
  const settledRetryTimers = new Map;
  const scheduledPermissionChecks = new Map;
  const repliedPermissions = new Set;
  function clearTimer(key) {
    const entry = timers.get(key);
    if (entry?.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {}
    }
    timers.delete(key);
  }
  async function sendToSupervisor(supervisorSessionID, text, metadata = {}) {
    await ctx.session.synthetic({
      sessionID: supervisorSessionID,
      text,
      delivery: "queue",
      metadata: { source: "opencode-simple-supervisor", ...metadata }
    });
  }
  function getTargetRules(targetSessionID, eventName) {
    return store.listWatchesForTarget(targetSessionID).filter((r) => ruleBelongsToLocation(ctx, r) && r.supervisor_session_id !== targetSessionID && Array.isArray(r.events) && r.events.includes(eventName));
  }
  function scheduleRule(rule) {
    if (disposed)
      return;
    if (!rule || rule.supervisor_session_id === rule.target_session_id)
      return;
    if (!ruleBelongsToLocation(ctx, rule))
      return;
    const key = ruleKey(rule.supervisor_session_id, rule.target_session_id);
    clearTimer(key);
    const supervisorID = rule.supervisor_session_id;
    const targetID = rule.target_session_id;
    const intervalMinutes = Number(rule.interval_minutes);
    if (!Number.isFinite(intervalMinutes) || intervalMinutes <= 0)
      return;
    const delayMs = Math.max(1, Math.round(intervalMinutes * 60000));
    const entry = { supervisorID, targetID, timer: null, intervalMinutes };
    timers.set(key, entry);
    const run = async () => {
      if (disposed)
        return;
      const current = timers.get(key);
      if (!current)
        return;
      current.timer = null;
      try {
        const liveRule = store.getWatch(supervisorID, targetID);
        if (!liveRule || !(Number(liveRule.interval_minutes) > 0) || !ruleBelongsToLocation(ctx, liveRule)) {
          timers.delete(key);
          return;
        }
        const details = await stateApi.getStatusDetails(targetID, {
          includeOutput: true,
          includeDescendants: false
        });
        const text = formatPeriodicWatchMessage({ targetDetails: details });
        await sendToSupervisor(supervisorID, text, {
          kind: "watch-periodic",
          targetSessionID: targetID
        });
      } catch (err) {
        logError(ctx, `watch \u5468\u671F\u68C0\u67E5\u5931\u8D25 supervisor=${supervisorID} target=${targetID}:`, err);
      }
      if (disposed)
        return;
      const still = timers.get(key);
      if (!still)
        return;
      const liveRule = store.getWatch(supervisorID, targetID);
      if (!liveRule || !(Number(liveRule.interval_minutes) > 0) || !ruleBelongsToLocation(ctx, liveRule)) {
        timers.delete(key);
        return;
      }
      const nextDelay = Math.max(1, Math.round(Number(liveRule.interval_minutes) * 60000));
      const nextTimer = setTimeout(run, nextDelay);
      if (nextTimer && typeof nextTimer.unref === "function")
        nextTimer.unref();
      still.timer = nextTimer;
    };
    const timer = setTimeout(run, delayMs);
    if (timer && typeof timer.unref === "function")
      timer.unref();
    entry.timer = timer;
  }
  function syncTimers() {
    const existingKeys = Array.from(timers.keys());
    for (const key of existingKeys)
      clearTimer(key);
    if (disposed)
      return;
    const rules = store.listWatches();
    for (const rule of rules) {
      if (!ruleBelongsToLocation(ctx, rule))
        continue;
      if (Number(rule.interval_minutes) > 0)
        scheduleRule(rule);
    }
  }
  function clearSettledRetryTimer(targetSessionID) {
    const entry = settledRetryTimers.get(targetSessionID);
    if (!entry)
      return;
    if (entry.timer != null) {
      try {
        clearTimeout(entry.timer);
      } catch {}
    }
    settledRetryTimers.delete(targetSessionID);
  }
  function scheduleSettledRetry(targetSessionID, nextAttempt) {
    if (disposed)
      return;
    if (nextAttempt > timing.settledRetryMax)
      return;
    if (settledRetryTimers.has(targetSessionID))
      return;
    const timer = setTimeout(async () => {
      if (disposed)
        return;
      if (!settledRetryTimers.has(targetSessionID))
        return;
      settledRetryTimers.delete(targetSessionID);
      try {
        await handleSettledCheck(ctx, targetSessionID, stateApi, { retryAttempt: nextAttempt });
      } catch (err) {
        logError(ctx, `watch settled \u91CD\u67E5\u5931\u8D25 ${targetSessionID}:`, err);
      }
    }, timing.settledRetryDelayMs);
    if (timer && typeof timer.unref === "function")
      timer.unref();
    settledRetryTimers.set(targetSessionID, { timer, attempt: nextAttempt });
  }
  function clearSettledFlagsForTarget(targetSessionID) {
    for (const key of Array.from(notifiedSettled)) {
      if (keyMatchesTarget(key, targetSessionID))
        notifiedSettled.delete(key);
    }
  }
  async function handleSettledCheck(_ctxArg, sessionID, _stateApiArg, meta = {}) {
    if (disposed || !sessionID)
      return;
    const target = sessionID;
    const rules = getTargetRules(target, "settled");
    if (rules.length === 0) {
      clearSettledRetryTimer(target);
      return;
    }
    let check;
    try {
      check = await stateApi.isSettledDetailed(target);
    } catch (err) {
      logError(ctx, `watch settled \u68C0\u67E5\u5F02\u5E38 ${target}:`, err);
      return;
    }
    if (!check?.settled) {
      log(ctx, `settled \u672A\u6EE1\u8DB3 ${target}: ${check?.reason || "unknown"}`);
      const attempt = meta.retryAttempt ?? 0;
      if (attempt < timing.settledRetryMax)
        scheduleSettledRetry(target, attempt + 1);
      return;
    }
    let details = null;
    try {
      details = await stateApi.getStatusDetails(target, {
        includeOutput: true,
        includeDescendants: false
      });
    } catch (err) {
      logError(ctx, `watch \u8BFB\u53D6\u5DF2\u5C31\u7EEA\u4F1A\u8BDD\u8BE6\u60C5\u5931\u8D25 ${target}:`, err);
      details = null;
    }
    const currentlySettled = Boolean(details && details.state === "idle" && details.outcome === "succeeded" && details.settled === true);
    if (!currentlySettled) {
      log(ctx, `watch settled \u53D1\u9001\u524D\u590D\u6838\u672A\u901A\u8FC7 ${target}: state=${details?.state ?? "unknown"} outcome=${details?.outcome ?? "unknown"} settled=${details?.settled}`);
      const attempt = meta.retryAttempt ?? 0;
      if (attempt < timing.settledRetryMax)
        scheduleSettledRetry(target, attempt + 1);
      return;
    }
    clearSettledRetryTimer(target);
    const latestRules = getTargetRules(target, "settled");
    for (const rule of latestRules) {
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
        logError(ctx, `watch settled \u901A\u77E5\u53D1\u9001\u5931\u8D25 supervisor=${rule.supervisor_session_id} target=${target}:`, err);
        notifiedSettled.delete(key);
      }
    }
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
    if (typeof stateApi.getPendingPermissionIds === "function") {
      try {
        const ids = stateApi.getPendingPermissionIds(targetSessionID);
        if (Array.isArray(ids))
          return ids.includes(requestID);
      } catch (err) {
        logError(ctx, `watch \u67E5\u8BE2 pending \u6743\u9650\u5931\u8D25 ${targetSessionID}:`, err);
      }
    }
    if (typeof stateApi.hasPendingPermissions === "function") {
      try {
        return Boolean(stateApi.hasPendingPermissions(targetSessionID));
      } catch (err) {
        logError(ctx, `watch \u67E5\u8BE2 pending \u6743\u9650\u5931\u8D25 ${targetSessionID}:`, err);
        return false;
      }
    }
    return false;
  }
  async function checkAndNotifyPermission(targetSessionID, requestID, payload = {}) {
    if (disposed)
      return;
    if (!isRequestPending(targetSessionID, requestID))
      return;
    if (getTargetRules(targetSessionID, "permission-waiting").length === 0)
      return;
    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false
      });
    } catch (err) {
      logError(ctx, `watch \u8BFB\u53D6\u6743\u9650\u7B49\u5F85\u4F1A\u8BDD\u72B6\u6001\u5931\u8D25 ${targetSessionID}:`, err);
      details = null;
    }
    if (disposed || !isRequestPending(targetSessionID, requestID))
      return;
    const latestRules = getTargetRules(targetSessionID, "permission-waiting");
    if (latestRules.length === 0)
      return;
    const baseDetails = details || {};
    const targetDetails = {
      ...baseDetails,
      sessionID: targetSessionID,
      title: baseDetails.title || stateApi.peekSession?.(targetSessionID)?.title || "(\u65E0\u6807\u9898)",
      state: "permission-waiting"
    };
    const extra = {
      sessionID: targetSessionID,
      state: "permission-waiting",
      action: typeof payload.action === "string" ? payload.action : null,
      resources: Array.isArray(payload.resources) ? payload.resources : [],
      requestID
    };
    for (const rule of latestRules) {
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
        logError(ctx, `watch \u6743\u9650\u7B49\u5F85\u901A\u77E5\u53D1\u9001\u5931\u8D25 supervisor=${rule.supervisor_session_id} target=${targetSessionID}:`, err);
        notifiedPermission.delete(key);
      }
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
    if (getTargetRules(targetSessionID, "permission-waiting").length === 0)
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
        logError(ctx, `watch \u6743\u9650\u7B49\u5F85\u901A\u77E5\u5904\u7406\u5931\u8D25 target=${targetSessionID}:`, err);
      }
    }, timing.permissionDelayMs);
    if (timer && typeof timer.unref === "function")
      timer.unref();
    scheduledPermissionChecks.set(sKey, { timer });
  }
  async function notifyEvent(eventName, targetSessionID, extra = {}) {
    if (!targetSessionID)
      return;
    const rules = getTargetRules(targetSessionID, eventName);
    if (rules.length === 0)
      return;
    let details = null;
    try {
      details = await stateApi.getStatusDetails(targetSessionID, {
        includeOutput: false,
        includeDescendants: false
      });
    } catch (err) {
      logError(ctx, `watch \u8BFB\u53D6\u76EE\u6807\u4F1A\u8BDD\u72B6\u6001\u5931\u8D25 ${targetSessionID}:`, err);
      details = null;
    }
    const targetDetails = details || {
      sessionID: targetSessionID,
      title: stateApi.peekSession?.(targetSessionID)?.title || "(\u65E0\u6807\u9898)",
      state: extra.state || eventName,
      outcome: extra.outcome ?? null
    };
    for (const rule of rules) {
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
        logError(ctx, `watch \u901A\u77E5\u53D1\u9001\u5931\u8D25 supervisor=${rule.supervisor_session_id} target=${targetSessionID} event=${eventName}:`, err);
      }
    }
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
  }
  async function handleSessionEvent(_ctxArg, ev, _stateApiArg) {
    if (disposed || !ev || typeof ev !== "object")
      return;
    const type = typeof ev.type === "string" ? ev.type : "";
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    const target = data.sessionID || data.id;
    if (type === "session.execution.started") {
      if (target) {
        clearSettledFlagsForTarget(target);
        clearSettledRetryTimer(target);
      }
      return;
    }
    if (type === "session.status") {
      const status = typeof data.status === "string" ? data.status : data.info?.status;
      if (target && (status === "running" || status === "busy")) {
        clearSettledFlagsForTarget(target);
        clearSettledRetryTimer(target);
      }
      return;
    }
    if (type === "session.execution.failed") {
      await notifyEvent("failed", target, { outcome: "failed", state: "failed" });
      return;
    }
    if (type === "session.execution.interrupted") {
      await notifyEvent("interrupted", target, { outcome: "interrupted", state: "interrupted" });
      return;
    }
    if (type === "permission.asked") {
      if (!target)
        return;
      const requestID = extractPermissionRequestId(ev, data, target);
      schedulePermissionCheck(target, requestID, {
        action: typeof data.action === "string" ? data.action : null,
        resources: Array.isArray(data.resources) ? data.resources : []
      });
      return;
    }
    if (type === "permission.replied") {
      if (!target)
        return;
      const requestID = data.id || data.permissionID || data.requestID || null;
      if (requestID) {
        const sKey = scheduledPermissionKey(target, requestID);
        cancelScheduledPermissionCheck(sKey);
        repliedPermissions.add(sKey);
        removeNotifiedPermissionForRequest(target, requestID);
      } else {
        cancelAllScheduledPermissionsForTarget(target);
        clearPermissionFlagsForTarget(target);
      }
      return;
    }
  }
  function dispose() {
    disposed = true;
    for (const key of Array.from(timers.keys()))
      clearTimer(key);
    timers.clear();
    for (const target of Array.from(settledRetryTimers.keys()))
      clearSettledRetryTimer(target);
    settledRetryTimers.clear();
    for (const key of Array.from(scheduledPermissionChecks.keys())) {
      cancelScheduledPermissionCheck(key);
    }
    scheduledPermissionChecks.clear();
    notifiedSettled.clear();
    notifiedPermission.clear();
    repliedPermissions.clear();
  }
  return {
    syncTimers,
    handleSessionEvent,
    handleSettledCheck,
    clearFlagsForSupervisor,
    clearSettledFlagsForTarget,
    dispose,
    _getTimerCount: () => timers.size,
    _getPendingRetryCount: () => settledRetryTimers.size + scheduledPermissionChecks.size,
    _getNotifiedState: () => ({
      settled: new Set(notifiedSettled),
      permission: new Set(notifiedPermission)
    })
  };
}

// src/policy.js
var POLICY_TOOLS = new Set(["subagent", "task"]);
function pickAgentInput(input) {
  const raw = input.agent ?? input.subagent ?? input.subagent_type ?? input.subagentType;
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
  const e = new Error(`\u5DF2\u963B\u6B62\u590D\u7528 ${requestedAgent} \u65E7\u5B50\u4F1A\u8BDD ${reuseID}\uFF1A\u4F1A\u8BDD ${caller} \u7684 ${requestedAgent} \u5B50\u4EE3\u7406\u7B56\u7565\u5DF2\u53D8\u66F4\uFF0C` + `\u5F53\u524D\u7B56\u7565\u6A21\u578B ${modelStr}\uFF0C\u65E7\u5B50\u4F1A\u8BDD\u6A21\u578B ${oldModelStr}\u3002` + `\u8BF7\u7701\u7565 sessionID \u91CD\u65B0\u8C03\u7528 subagent(agent="${requestedAgent}", ...) \u65B0\u5EFA ${requestedAgent} \u5B50\u4EE3\u7406\uFF1B` + `\u5982\u9700\u8C03\u6574\u7B56\u7565\u8BF7\u8BA9 supervisor \u8C03\u7528 supervisor_set_subagent_model\u3002`);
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
      throw new Error(`[opencode-simple-supervisor] \u5B50\u4EE3\u7406\u6A21\u578B\u7B56\u7565\u5E94\u7528\u5931\u8D25\uFF08caller=${caller}, agent=${requestedAgent}\uFF09\uFF1A${reason}\u3002` + `\u4E3A\u907F\u514D\u7B56\u7565\u9759\u9ED8\u5931\u6548\uFF0C\u672C\u6B21 subagent \u8C03\u7528\u5DF2\u963B\u6B62\uFF1B\u8BF7\u68C0\u67E5\u7B56\u7565\u6216\u8BA9 supervisor \u91CD\u65B0\u8C03\u7528 supervisor_set_subagent_model\u3002`);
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
      const disposers = [];
      const store = createStore(ctx);
      await store.load();
      const state = createStateTracker(ctx);
      const watch = createWatchManager(ctx, { store, stateApi: state });
      state.setWatchManager(watch);
      const agentReg = toDisposer(await registerSupervisorAgent(ctx));
      if (agentReg)
        disposers.push(agentReg);
      const promptRefreshReg = toDisposer(await registerSupervisorPromptRefreshHook(ctx));
      if (promptRefreshReg)
        disposers.push(promptRefreshReg);
      for (const reg of await registerTools(ctx, { config, store, state, watch })) {
        const disposer = toDisposer(reg);
        if (disposer)
          disposers.push(disposer);
      }
      const visibilityReg = toDisposer(await registerToolVisibilityHook(ctx));
      if (visibilityReg)
        disposers.push(visibilityReg);
      const policyReg = toDisposer(await registerPolicyHook(ctx, { store }));
      if (policyReg)
        disposers.push(policyReg);
      state.start();
      try {
        watch.syncTimers(ctx);
      } catch (err) {
        logError(ctx, "\u6062\u590D watch \u5B9A\u65F6\u5668\u5931\u8D25:", err);
      }
      state.scanSupervisorSessions().catch((err) => {
        logError(ctx, "\u626B\u63CF supervisor \u4F1A\u8BDD\u5931\u8D25:", err);
      });
      log(ctx, `\u5DF2\u542F\u52A8\uFF08default_agent=${config.default_agent}\uFF0C\u5DE5\u5177\u6570=${SUPERVISOR_TOOL_NAMES.length}\uFF09`);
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
