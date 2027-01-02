// 注册 17 个 supervisor_* 工具（按宿主能力/配置动态启用），并注册按 agent 隔离工具可见性的 context hook
import path from "node:path";
import {
  logError,
  isNonEmptyString,
  normalizeSessionList,
  normalizeMessages,
  normalizeAgentList,
  normalizeModelRef,
  normalizeModelEntries,
  parseModel,
  formatModel,
  formatModelList,
  findModelInfo,
  resolveAgentKeyFromList,
  buildSupervisorEnvelope,
  findLastAssistantText,
  findLatestAssistantError,
  formatErrorReason,
  shorten,
  formatTime,
  formatRecentMessages,
  formatSessionList,
  formatStatusDetails,
  formatSessionDetails,
  formatPermissionRequestLines,
  formatFormRequestLines,
  formatPolicyList,
  filterOutSupervisorSessions,
} from "./format.js";

export const SUPERVISOR_TOOL_NAMES = [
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
  "supervisor_automation_delete",
];

export const ALLOWED_DELIVERY = ["queue", "steer"];

// 与宿主 /btw 旁问一致的固定提示（只读一次性问答；session.generate 自 v2.0.0 起）
export const SESSION_ASK_INSTRUCTION =
  "The user is asking a quick side question about the conversation so far. Answer directly and concisely in markdown from what you already know. Do not call any tools and do not take any actions. This reply is transient, will not be delivered to this session, and creates no history.";

export const SESSION_ASK_DEFAULT_TIMEOUT_MS = 180000;

function normalizeInput(input) {
  return input && typeof input === "object" && !Array.isArray(input) ? input : {};
}

function requiredString(value, fieldName) {
  if (!isNonEmptyString(value)) {
    throw new Error(`缺少或无效的 ${fieldName}（需要非空字符串）`);
  }
  return value.trim();
}

function optionalString(value, fieldName) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new Error(`${fieldName} 必须是字符串`);
  }
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function collectSessionIds(sessionId, sessionIds) {
  const out = [];
  const pushOne = (value) => {
    if (value === undefined || value === null) return;
    if (typeof value !== "string") {
      throw new Error("会话 ID 必须是字符串");
    }
    const trimmed = value.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  pushOne(sessionId);
  if (Array.isArray(sessionIds)) {
    for (const item of sessionIds) pushOne(item);
  } else if (sessionIds !== undefined && sessionIds !== null) {
    pushOne(sessionIds);
  }
  return out;
}

function assertSupervisor(context, toolName) {
  if (!context || context.agent !== "supervisor") {
    throw new Error(
      `[${toolName}] 拒绝执行：仅 supervisor agent 可调用（当前 agent=${context?.agent ?? "unknown"}）`,
    );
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
      const message = reason.startsWith(`[${toolName}]`) ? reason : `[${toolName}] 失败：${reason}`;
      logError(ctx, "工具执行失败:", message, err instanceof Error ? err.stack : "");
      throw new Error(message);
    }
  };
}

/* -------------------------------------------------------------------------- */
/* 各工具 handler（导出便于阅读；通过 registerTools 注册）                      */
/* -------------------------------------------------------------------------- */

function makeHandlers(ctx, { config, store, state, watch }) {
  async function lookupModelDisplayInfo(modelRef, directory) {
    const ref = normalizeModelRef(modelRef);
    if (!ref || !ctx.model || typeof ctx.model.list !== "function") return null;
    const attempts = [];
    if (directory) attempts.push({ location: { directory } });
    attempts.push(undefined);
    for (const input of attempts) {
      try {
        const res = input ? await ctx.model.list(input) : await ctx.model.list();
        const info = findModelInfo(res, ref);
        if (info) return info;
      } catch {
        // 仅用于附加模型名，失败不影响主流程
      }
    }
    return null;
  }

  // 读取归一化模型条目（capabilities 复用）：先按目录调用，为空/抛错回退无参全局调用
  async function fetchModelEntries(directory) {
    if (!ctx.model || typeof ctx.model.list !== "function") {
      return { available: false, entries: [], sawResponse: false, lastError: null };
    }
    const attempts = [];
    if (directory) attempts.push({ location: { directory } });
    attempts.push(undefined);
    let sawResponse = false;
    let lastError = null;
    let lastEntries = [];
    for (const arg of attempts) {
      try {
        const res = arg ? await ctx.model.list(arg) : await ctx.model.list();
        sawResponse = true;
        const entries = normalizeModelEntries(res);
        if (entries.length > 0) return { available: true, entries, sawResponse, lastError };
        lastEntries = entries;
      } catch (err) {
        lastError = err;
        logError(ctx, `读取模型列表失败${arg ? `（${arg.location?.directory}）` : "（全局）"}:`, err);
      }
    }
    return { available: true, entries: lastEntries, sawResponse, lastError };
  }

  function resolveSupervisorDirectory(context) {
    const fromCtx =
      typeof context?.directory === "string" && context.directory.trim()
        ? context.directory.trim()
        : null;
    if (fromCtx) return fromCtx;
    const fromPlugin = typeof ctx.location?.directory === "string" ? ctx.location.directory.trim() : "";
    return fromPlugin || null;
  }

  // 内部自动通知追踪：将目标会话追加到本 supervisor 的自动通知归属表（不向 supervisor 暴露 watch 概念）
  // 失败只记录日志并返回错误信息，不阻断主操作
  async function trackTargets(supervisorSessionID, targets) {
    if (!store || typeof store.trackTargets !== "function") {
      logError(ctx, "store.trackTargets 不可用，无法注册后台自动通知");
      return { ok: false, error: "store.trackTargets 不可用" };
    }
    try {
      await store.trackTargets(supervisorSessionID, targets);
      return { ok: true, error: null };
    } catch (err) {
      logError(ctx, "注册后台自动通知失败:", err);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  function formatTrackResult(result) {
    if (!result || result.ok) return [];
    return [`后台自动通知注册失败（不影响操作）：${result.error}。`];
  }

  // 解析子代理策略键（优先 agent 列表 id，其次 name；回退小写原值）
  async function resolveSubagentPolicyKey(subagentInput) {
    let agentList = null;
    try {
      agentList = await ctx.agent.list();
    } catch (err) {
      logError(ctx, "读取 agent 列表失败（策略键回退到小写原值）:", err);
    }
    const resolved = resolveAgentKeyFromList(agentList, subagentInput);
    const canonicalKey = resolved.key || subagentInput.trim().toLowerCase();
    if (!canonicalKey) throw new Error("subagent 不能为空");
    return { canonicalKey, resolved, agentList };
  }

  // 校验 create_session 的 subagent_models（普通对象，key 非空，value 可 parseModel）；在创建会话前调用
  function normalizeSubagentModels(input) {
    if (input === undefined || input === null) return null;
    if (typeof input !== "object" || Array.isArray(input)) {
      throw new Error("subagent_models 必须是对象：{ [agent]: provider/model[#variant] }");
    }
    const entries = [];
    for (const [rawAgent, rawModel] of Object.entries(input)) {
      const agentKey = typeof rawAgent === "string" ? rawAgent.trim() : "";
      if (!agentKey) throw new Error("subagent_models 的 key（agent）不能为空");
      if (typeof rawModel !== "string" || !rawModel.trim()) {
        throw new Error(
          `subagent_models["${agentKey}"] 必须是非空模型字符串（provider/model 或 provider/model#variant）`,
        );
      }
      let ref;
      try {
        ref = parseModel(rawModel);
      } catch (err) {
        throw new Error(
          `subagent_models["${agentKey}"] 模型无效：${err instanceof Error ? err.message : String(err)}`,
        );
      }
      entries.push({ agent: agentKey, model: ref });
    }
    return entries;
  }

  /* 1. supervisor_session_list */
  async function listSessions(input) {
    const directory = optionalString(input.directory, "directory");
    const project = optionalString(input.project, "project");
    const filter = optionalString(input.filter, "filter");
    const includeChildren = input.include_children === true;

    let limit = 20;
    if (input.limit !== undefined && input.limit !== null) {
      const n = Number(input.limit);
      if (!Number.isFinite(n)) throw new Error("limit 必须是数字");
      limit = Math.floor(n);
      if (limit < 1) limit = 1;
      if (limit > 100) limit = 100;
    }

    // 多取一些再由工具层过滤 supervisor 会话并截断到用户 limit
    const query = { limit: 100, order: "desc" };
    if (!includeChildren) query.parentID = null;
    if (project) query.project = project;
    if (directory) {
      query.directory = directory;
    } else if (!project) {
      const currentDir = ctx.location?.directory;
      if (currentDir) query.directory = currentDir;
    }

    const raw = await ctx.session.list(query);
    let sessions = normalizeSessionList(raw);
    // 自动忽略所有 supervisor 会话（不限当前/其他项目、不限是否 include_children）
    const { sessions: visibleSessions, ignoredCount } = filterOutSupervisorSessions(sessions);
    sessions = visibleSessions;
    if (!includeChildren) sessions = sessions.filter((s) => s && !s.parentID);
    for (const s of sessions) state.cacheSession(s);

    const describeProjectOf = (s) => {
      if (typeof state.describeProject === "function") {
        try {
          const p = state.describeProject(s);
          if (p && typeof p === "object") return p;
        } catch (err) {
          logError(ctx, `解析会话项目信息失败 ${s?.id}:`, err);
        }
      }
      const workspace = s?.location?.directory ?? null;
      return {
        projectID: s?.projectID ?? s?.projectId ?? ctx.location?.project?.id ?? null,
        projectName: workspace ? path.basename(workspace) : null,
        projectDirectory: workspace,
        workspace,
        subpath: s?.subpath ?? null,
        sessionPath: workspace ? `${workspace}${s?.subpath ? `/${String(s.subpath).replace(/^\/+/, "")}` : ""}` : null,
      };
    };

    if (filter) {
      const f = filter.toLowerCase();
      sessions = sessions.filter((s) => {
        if (!s) return false;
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
          p?.sessionPath,
        ];
        return fields.some((v) => typeof v === "string" && v.toLowerCase().includes(f));
      });
    }
    sessions = sessions.slice(0, limit);

    // 模型缺省兜底按 agent+目录去重缓存，避免每条会话重复解析
    const defaultModelCache = new Map();
    const resolveModelOf = async (s) => {
      const explicit = normalizeModelRef(s?.model);
      if (explicit) return { model: explicit, source: "session" };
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
            logError(ctx, `解析默认模型失败（agent=${agent}）:`, err);
          }
        }
        defaultModelCache.set(key, resolved || { model: null, source: null });
      }
      const cached = defaultModelCache.get(key);
      const model = normalizeModelRef(cached?.model);
      return { model, source: cached?.source || (model ? "agent_default" : null) };
    };
    const modelOf = async (s) => resolveModelOf(s);
    // 先异步解析全部模型，再交给同步格式化器
    const modelMap = new Map();
    for (const s of sessions) modelMap.set(s, await modelOf(s));

    return formatSessionList({
      sessions,
      stateOf: (s) => state.deriveState(s.id, s),
      projectOf: describeProjectOf,
      modelOf: (s) => modelMap.get(s) || null,
      directory: query.directory,
      project,
      filter,
      includeChildren,
      ignoredSupervisorCount: ignoredCount,
    });
  }

  /* 2. supervisor_session_status */
  async function getSessionStatus(input) {
    const ids = collectSessionIds(input.session_id, input.session_ids);
    if (ids.length === 0) throw new Error("需要提供 session_id 或 session_ids（至少一个）");
    const includeDescendants = input.include_descendants === true;
    const includeOutput = input.include_output !== false;

    const blocks = [];
    const errors = [];
    let anyRunning = false;
    for (const id of ids) {
      try {
        const details = await state.getStatusDetails(id, { includeDescendants, includeOutput });
        if (details.state === "running") anyRunning = true;
        blocks.push(formatStatusDetails(details, { includeDescendants }));
      } catch (err) {
        logError(ctx, `读取会话状态失败 ${id}:`, err);
        errors.push(`- ${id}: 无法读取 - ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (blocks.length === 0 && errors.length > 0) {
      throw new Error(errors.join("\n"));
    }
    const parts = blocks;
    if (errors.length > 0) parts.push(`以下会话读取失败：\n${errors.join("\n")}`);
    if (anyRunning) {
      parts.push(
        "如仍需等待结果：通过 supervisor_session_send / supervisor_session_create 派发的目标会自动纳入后台通知（settled/failed/interrupted/permission-waiting/form-waiting），可结束回合等待通知；收到通知先核实再汇报；不必反复查询。",
      );
    }
    return parts.join("\n\n");
  }

  /* 3. supervisor_session_details */
  async function getSessionDetails(input) {
    const id = requiredString(input.session_id, "session_id");
    const details = await state.getSessionDetails(id);
    return formatSessionDetails(details);
  }

  /* 4. supervisor_session_messages */
  async function readMessages(input) {
    const id = requiredString(input.session_id, "session_id");
    const includeTitle = await state.getSessionInfo(id, { refresh: true }).catch(() => null);
    const title = includeTitle?.title || "(未知标题)";

    let raw;
    try {
      raw = await ctx.session.context({ sessionID: id });
    } catch (err) {
      throw new Error(`读取会话 ${id} 的消息失败：${err instanceof Error ? err.message : String(err)}`);
    }
    const messages = normalizeMessages(raw);

    if (input.last_assistant_only === true) {
      const text = findLastAssistantText(messages);
      const errorReason = findLatestAssistantError(messages);
      if (!text) {
        if (errorReason) {
          return `会话 ${title} (${id}) 最后 assistant 失败（无文本输出）：${errorReason}`;
        }
        return `会话 ${title} (${id}) 暂无 assistant 文本输出。`;
      }
      const errorNote = errorReason ? `；最近 assistant 记录有错误：${errorReason}` : "";
      return `会话 ${title} (${id}) 最后 assistant 输出（共 ${text.length} 字符${errorNote}）：\n${shorten(text, 12000)}`;
    }

    let limit = 10;
    if (input.limit !== undefined && input.limit !== null) {
      const n = Number(input.limit);
      if (!Number.isFinite(n)) throw new Error("limit 必须是数字");
      limit = Math.floor(n);
      if (limit < 1) limit = 1;
      if (limit > 50) limit = 50;
    }
    return formatRecentMessages({ sessionID: id, title, messages, limit });
  }

  /* supervisor_session_ask：同步只读旁问（宿主 ctx.session.generate，v2.0.0 起；无后台/pending 状态） */
  async function sessionAsk(input, context) {
    const sessionId = requiredString(input.session_id, "session_id");
    const question = requiredString(input.question, "question");
    if (sessionId === context.sessionID) {
      throw new Error("不能对 supervisor 自身会话发起旁问");
    }

    let targetInfo = null;
    try {
      const res = await ctx.session.get({ sessionID: sessionId });
      targetInfo = res?.data ?? res;
    } catch (err) {
      const reason = formatErrorReason(err) || (err instanceof Error ? err.message : "未知错误");
      throw new Error(`无法读取目标会话 ${sessionId}：${reason}`);
    }
    if (
      !targetInfo ||
      typeof targetInfo !== "object" ||
      Object.keys(targetInfo).length === 0 ||
      ((targetInfo.id || targetInfo.sessionID) && (targetInfo.id || targetInfo.sessionID) !== sessionId)
    ) {
      throw new Error(`目标会话不存在：${sessionId}`);
    }
    if (
      targetInfo.agent === "supervisor" ||
      (typeof state.isSupervisorSession === "function" && state.isSupervisorSession(sessionId))
    ) {
      throw new Error(`不能向 supervisor 会话 ${sessionId} 发起旁问（仅支持托管会话）`);
    }
    if (!ctx.session || typeof ctx.session.generate !== "function") {
      throw new Error(
        "宿主未提供 ctx.session.generate，无法发起旁问（需要支持 session.generate 的 OpenCode）",
      );
    }

    const configuredTimeout = Number(config?.session_ask_timeout_ms);
    const timeoutMs =
      Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? Math.floor(configuredTimeout)
        : SESSION_ASK_DEFAULT_TIMEOUT_MS;
    const prompt = `${SESSION_ASK_INSTRUCTION}\n\n${question}`;

    // 生成 Promise 先挂 catch，避免超时后底层晚到的 reject 变成 unhandled rejection
    const generatePromise = Promise.resolve().then(() =>
      ctx.session.generate({ sessionID: sessionId, prompt }),
    );
    generatePromise.catch(() => {});

    let timer = null;
    let rawResult;
    try {
      rawResult = await Promise.race([
        generatePromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                `旁问超时（${timeoutMs}ms）：目标会话 ${sessionId} 的生成请求未在时限内完成；宿主请求可能仍在执行并计入目标会话用量；可通过配置 session_ask_timeout_ms 调整超时`,
              ),
            );
          }, timeoutMs);
        }),
      ]);
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("旁问超时")) throw err;
      const reason = formatErrorReason(err) || (err instanceof Error ? err.message : "未知错误");
      throw new Error(`旁问失败（会话 ${sessionId}）：${reason}`);
    } finally {
      if (timer) clearTimeout(timer);
    }

    const data =
      rawResult && typeof rawResult === "object" && rawResult.data && typeof rawResult.data === "object"
        ? rawResult.data
        : rawResult;
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    const title = targetInfo.title || "(无标题)";
    const rawTokens = data?.tokens && typeof data.tokens === "object" ? data.tokens : null;
    const rawCache = rawTokens?.cache && typeof rawTokens.cache === "object" ? rawTokens.cache : {};
    const fmtToken = (...values) => {
      for (const value of values) {
        if (typeof value === "number" && Number.isFinite(value)) return String(value);
      }
      return "-";
    };
    const tokensLine = rawTokens
      ? `- tokens: input=${fmtToken(rawTokens.input)} output=${fmtToken(rawTokens.output)} reasoning=${fmtToken(rawTokens.reasoning)} cache_read=${fmtToken(rawCache.read, rawTokens.cacheRead)} cache_write=${fmtToken(rawCache.write, rawTokens.cacheWrite)}`
      : "- tokens: -";
    const costLine =
      typeof data?.cost === "number" && Number.isFinite(data.cost) ? `- cost: $${data.cost}` : "- cost: -";
    return [
      `只读旁问回答（仅 supervisor 可见；目标未收到/不知情；会话 ${title} (${sessionId})）：`,
      text || "（无文本输出）",
      tokensLine,
      costLine,
    ].join("\n");
  }

  /* 4. supervisor_session_send */
  async function sendMessage(input, context) {
    const targets = collectSessionIds(input.session_id, input.session_ids);
    if (targets.length === 0) throw new Error("需要提供 session_id 或 session_ids（至少一个目标）");
    if (!isNonEmptyString(input.message)) throw new Error("message 不能为空");
    const message = input.message;

    if (targets.includes(context.sessionID)) {
      throw new Error(`不能向 supervisor 自身会话 ${context.sessionID} 发送消息`);
    }

    let delivery = "queue";
    if (input.delivery !== undefined && input.delivery !== null) {
      if (typeof input.delivery !== "string") {
        throw new Error(`delivery 必须是字符串，仅允许：${ALLOWED_DELIVERY.join(", ")}`);
      }
      const trimmed = input.delivery.trim();
      if (!ALLOWED_DELIVERY.includes(trimmed)) {
        throw new Error(`不支持的 delivery "${input.delivery}"；仅允许：${ALLOWED_DELIVERY.join(", ")}`);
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
        if (!targetInfo || typeof targetInfo !== "object") targetInfo = null;
      } catch (err) {
        results.push({
          target,
          ok: false,
          text: `- ${target}: 未发送 - 无法读取目标会话（${err instanceof Error ? err.message : String(err)}）`,
        });
        continue;
      }
      if (!targetInfo) {
        results.push({ target, ok: false, text: `- ${target}: 未发送 - 目标会话不存在` });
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
            text: `- ${target}: 未发送 - 中断失败（${err instanceof Error ? err.message : String(err)}）`,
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
            kind: "dispatch",
          },
        });
        successCount += 1;
        successTargets.push(target);
        const title = targetInfo?.title || "(无标题)";
        let suffix = `（delivery=${delivery}）`;
        if (input.interrupt === true) {
          suffix += interrupted ? "（已先请求中断）" : "（目标当前未运行，无需中断）";
        }
        results.push({ target, ok: true, text: `- ${title} (${target}): 已发送${suffix}` });
      } catch (err) {
        results.push({
          target,
          ok: false,
          text: `- ${target}: 发送失败（${err instanceof Error ? err.message : String(err)}）`,
        });
      }
    }

    const lines = results.map((r) => r.text);
    if (successCount === 0) {
      throw new Error(`所有目标均发送失败（不等待目标执行）：\n${lines.join("\n")}`);
    }
    const trackResult = await trackTargets(context.sessionID, successTargets);
    return [
      `已向 ${successCount}/${targets.length} 个会话发送消息（不等待执行完成，delivery=${delivery}）：`,
      lines.join("\n"),
      ...formatTrackResult(trackResult),
    ].join("\n");
  }

  /* 5. supervisor_session_create */
  async function createSession(input, context) {
    const title = optionalString(input.title, "title");
    if (title && title.length > 200) {
      throw new Error(`title 过长（${title.length} 字符），最大 200 字符`);
    }
    const directory = optionalString(input.directory, "directory");
    if (input.prompt !== undefined && input.prompt !== null && typeof input.prompt !== "string") {
      throw new Error("prompt 必须是字符串");
    }
    const prompt =
      typeof input.prompt === "string" && input.prompt.trim() !== "" ? input.prompt : null;
    // 在创建会话前校验子代理模型策略，避免无效参数产生孤儿会话
    const subagentModels = normalizeSubagentModels(input.subagent_models);

    let agentName = config.default_agent;
    if (input.agent !== undefined && input.agent !== null && input.agent !== "") {
      if (typeof input.agent !== "string") throw new Error("agent 必须是字符串");
      const trimmedAgent = input.agent.trim();
      if (trimmedAgent) agentName = trimmedAgent;
    }
    if (String(agentName).trim().toLowerCase() === "supervisor") {
      throw new Error(
        "不能通过 supervisor_session_create 创建 agent=supervisor 的会话；supervisor 自身会话由插件自动创建/管理，请使用其他 agent",
      );
    }

    let modelRef = null;
    if (input.model !== undefined && input.model !== null && input.model !== "") {
      modelRef = parseModel(input.model);
    }

    const targetDirectory = directory || ctx.location?.directory;
    if (!isNonEmptyString(targetDirectory)) {
      throw new Error("无法确定目标目录：未提供 directory 且 ctx.location.directory 不可用");
    }

    const payload = { agent: agentName, location: { directory: targetDirectory } };
    if (title) payload.title = title;
    if (modelRef) payload.model = modelRef;

    let created;
    try {
      const res = await ctx.session.create(payload);
      created = res?.data ?? res;
    } catch (err) {
      throw new Error(
        `创建会话失败（agent=${agentName}）：${err instanceof Error ? err.message : String(err)}。` +
          `请确认 agent 存在（默认 agent 来自配置 default_agent，当前为 "${config.default_agent}"）且目录可访问：${targetDirectory}`,
      );
    }
    if (!created || typeof created !== "object" || !created.id) {
      throw new Error("创建会话失败：session.create 未返回有效的会话 ID");
    }
    created = { ...created, id: created.id };

    // 传 title：创建后立即回读确认标题，不符则 update 修正并再次回读；未确认前不发 prompt（避免宿主自动命名）
    let confirmedTitle = null;
    if (title) {
      try {
        const readRes = await ctx.session.get({ sessionID: created.id });
        const refreshed = readRes?.data ?? readRes;
        if (refreshed && typeof refreshed === "object") {
          created = { ...created, ...refreshed, id: created.id };
        }
      } catch (err) {
        logError(ctx, `创建会话后回读会话信息失败 ${created.id}:`, err);
      }
      let actualTitle = typeof created.title === "string" ? created.title.trim() : "";
      if (actualTitle !== title) {
        if (typeof ctx.session.update !== "function") {
          throw new Error(
            `创建会话已创建（id=${created.id}）但无法设置标题（ctx.session.update 不可用）：期望标题 "${title}"，实际标题 "${actualTitle || "(空)"}"。未发送初始消息；可重试或清理该会话。`,
          );
        }
        try {
          await ctx.session.update({ sessionID: created.id, title });
        } catch (err) {
          throw new Error(
            `创建会话已创建（id=${created.id}）但设置标题失败：期望标题 "${title}"，实际标题 "${actualTitle || "(空)"}"；update 错误：${err instanceof Error ? err.message : String(err)}。未发送初始消息；可重试或清理该会话。`,
          );
        }
        try {
          const readRes = await ctx.session.get({ sessionID: created.id });
          const refreshed = readRes?.data ?? readRes;
          if (refreshed && typeof refreshed === "object") {
            created = { ...created, ...refreshed, id: created.id };
          }
        } catch (err) {
          logError(ctx, `设置标题后回读会话失败 ${created.id}:`, err);
        }
        actualTitle = typeof created.title === "string" ? created.title.trim() : "";
        if (actualTitle !== title) {
          throw new Error(
            `创建会话已创建（id=${created.id}）但标题确认失败：期望标题 "${title}"，回读标题 "${actualTitle || "(空)"}"（update 后仍不一致）。未发送初始消息；可重试或清理该会话。`,
          );
        }
      }
      confirmedTitle = title;
      created = { ...created, title: confirmedTitle };
      if (typeof state.registerFixedTitle === "function") {
        try {
          state.registerFixedTitle(created.id, confirmedTitle);
        } catch (err) {
          logError(ctx, `注册固定标题失败 ${created.id}:`, err);
        }
      }
    }

    // 创建后 model 可能尚未填入：回读一次；仍缺失且未显式指定 model 时解析默认模型
    if (!normalizeModelRef(created.model)) {
      try {
        const readRes = await ctx.session.get({ sessionID: created.id });
        const refreshed = readRes?.data ?? readRes;
        if (refreshed && typeof refreshed === "object") {
          created = { ...created, ...refreshed, id: created.id };
        }
      } catch (err) {
        logError(ctx, `创建会话后回读会话信息失败 ${created.id}:`, err);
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
            modelSource =
              fallback && typeof fallback === "object" && fallback.source
                ? fallback.source
                : "agent_default";
          }
        } catch (err) {
          logError(ctx, `解析默认模型失败（agent=${agentName}）:`, err);
        }
      }
    }
    const resolvedModelInfo = resolvedModel
      ? await lookupModelDisplayInfo(resolvedModel, targetDirectory)
      : null;

    state.cacheSession({
      ...created,
      id: created.id,
      title: confirmedTitle ?? created.title ?? undefined,
      agent: created.agent ?? agentName,
      model: resolvedModel ?? created.model ?? modelRef ?? undefined,
      location: created.location ?? { directory: targetDirectory },
    });

    // 子代理模型策略：在标题确认后、发送初始 prompt 前批量写入；失败则不发送 prompt / 不注册追踪
    const appliedSubagentModels = [];
    if (subagentModels && subagentModels.length > 0) {
      let agentList = null;
      try {
        agentList = await ctx.agent.list();
      } catch (err) {
        logError(ctx, "读取 agent 列表失败（策略键回退到小写原值）:", err);
      }
      for (const entry of subagentModels) {
        const resolved = resolveAgentKeyFromList(agentList, entry.agent);
        const canonicalKey = resolved.key || entry.agent.trim().toLowerCase();
        if (!canonicalKey) {
          throw new Error(
            `创建会话已创建（id=${created.id}）但子代理模型策略写入失败：subagent "${entry.agent}" 无效。未发送初始消息；可重试或清理该会话。`,
          );
        }
        try {
          await store.setPolicy(created.id, canonicalKey, entry.model, context.sessionID);
        } catch (err) {
          throw new Error(
            `创建会话已创建（id=${created.id}）但子代理模型策略写入失败（${entry.agent}: ${formatModel(entry.model)}）：${
              err instanceof Error ? err.message : String(err)
            }。未发送初始消息；可重试或清理该会话。`,
          );
        }
        appliedSubagentModels.push({ agent: entry.agent, key: canonicalKey, model: entry.model });
      }
    }

    let promptStatus = "未提供初始消息";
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
            kind: "dispatch",
          },
        });
        promptStatus = "已发送初始消息（不等待执行）";
      } catch (err) {
        promptStatus = `初始消息发送失败（${err instanceof Error ? err.message : String(err)}）`;
      }
    }

    let modelLine;
    if (resolvedModel) {
      const meta = [];
      if (modelSource) meta.push(`来源: ${modelSource}`);
      if (resolvedModelInfo?.name) meta.push(`模型名: ${resolvedModelInfo.name}`);
      modelLine = `- 模型 ID: ${formatModel(resolvedModel)}${
        meta.length > 0 ? `（${meta.join("，")}）` : ""
      }`;
    } else {
      modelLine = "- 模型 ID: 未知（无法解析默认模型；可用 supervisor_capabilities_get 查询可用模型 ID 后指定 model）";
    }
    const trackResult = await trackTargets(context.sessionID, [created.id]);
    const resultLines = [
      "已创建会话：",
      `- id: ${created.id}`,
      `- title: ${confirmedTitle ?? created.title ?? "(将由宿主自动命名)"}`,
      `- agent: ${created.agent ?? agentName}`,
      modelLine,
      `- directory: ${created.location?.directory ?? targetDirectory}`,
      `- 初始消息: ${promptStatus}`,
    ];
    if (appliedSubagentModels.length > 0) {
      resultLines.push("- 子代理模型策略:");
      for (const applied of appliedSubagentModels) {
        resultLines.push(`  - ${applied.agent}: ${formatModel(applied.model)}`);
      }
    }
    resultLines.push(...formatTrackResult(trackResult));
    return resultLines.join("\n");
  }

  /* 6. supervisor_session_interrupt */
  async function interruptSession(input, context) {
    const id = requiredString(input.session_id, "session_id");
    if (id === context.sessionID) {
      throw new Error("不能中断 supervisor 自身会话");
    }

    let res;
    try {
      res = await ctx.session.interrupt({ sessionID: id });
    } catch (err) {
      throw new Error(`中断会话 ${id} 失败：${err instanceof Error ? err.message : String(err)}`);
    }
    const interrupted = res?.interrupted;
    const info = await state.refreshSession(id);
    const derived = state.deriveState(id, info);
    const title = info?.title || "(无标题)";
    const interruptedText =
      interrupted === false
        ? "未发生中断（会话当前可能未在运行）"
        : interrupted === true
          ? "已请求中断"
          : "已发送中断请求";
    return [
      `会话 ${title} (${id})：${interruptedText}`,
      `当前状态: ${derived.state}（outcome: ${derived.outcome ?? "-"}）`,
    ].join("\n");
  }

  /* supervisor_session_delete */
  async function deleteSession(input, context) {
    const id = requiredString(input.session_id, "session_id");
    if (id === context.sessionID) {
      throw new Error("不能删除 supervisor 自身会话");
    }
    const dryRun = input.dry_run === true;

    // 确认目标存在并取信息
    let info;
    try {
      const res = await ctx.session.get({ sessionID: id });
      info = res?.data ?? res;
    } catch (err) {
      throw new Error(
        `目标会话不存在或无法读取：${id}（${err instanceof Error ? err.message : String(err)}）`,
      );
    }
    if (
      !info ||
      typeof info !== "object" ||
      Object.keys(info).length === 0 ||
      ((info.id || info.sessionID) && (info.id || info.sessionID) !== id)
    ) {
      throw new Error(`目标会话不存在：${id}`);
    }

    // 级联删除的后代（优先 state.getDescendants，缺失时用 session.list 兜底）
    let descendants = [];
    if (typeof state.getDescendants === "function") {
      try {
        descendants = await state.getDescendants(id, { rootInfo: info });
      } catch (err) {
        logError(ctx, `读取待删除会话的子会话失败 ${id}:`, err);
        descendants = [];
      }
    } else if (typeof ctx.session.list === "function") {
      try {
        const raw = await ctx.session.list({ parentID: id, limit: 100 });
        descendants = normalizeSessionList(raw)
          .filter((s) => s && (s.id || s.sessionID))
          .map((s) => ({
            id: s.id || s.sessionID,
            title: s.title || "",
            agent: s.agent ?? null,
            state: state.deriveState?.(s.id || s.sessionID, s)?.state || "unknown",
            depth: 1,
          }));
      } catch (err) {
        logError(ctx, `列出待删除会话的子会话失败 ${id}:`, err);
        descendants = [];
      }
    }
    descendants = (Array.isArray(descendants) ? descendants : []).filter((d) => d && d.id);
    const descendantIds = descendants.map((d) => d.id);
    const allIds = [id, ...descendantIds];
    const targetModel = normalizeModelRef(info.model);

    const lines = [
      "目标会话：",
      `- 标题: ${info.title || "(无标题)"}`,
      `- ID: ${id}`,
      `- agent: ${info.agent ?? "未知"}`,
      `- 模型 ID: ${targetModel ? formatModel(targetModel) : "未知"}`,
      `- 目录: ${info.location?.directory ?? "未知"}`,
    ];
    if (info.agent === "supervisor" || state.isSupervisorSession?.(id)) {
      lines.push("- 警告：目标是 supervisor 会话；只有用户明确要求时才应删除");
    }
    lines.push(`级联删除的子会话（共 ${descendants.length} 个）：`);
    if (descendants.length === 0) {
      lines.push("（无子会话）");
    } else {
      for (const d of descendants) {
        lines.push(
          `- [${d.state || "unknown"}] ${d.title || "(无标题)"} (${d.id}) agent=${d.agent ?? "-"}`,
        );
      }
    }
    lines.push("注意：删除会话会级联删除所有子会话且不可恢复。");

    if (dryRun) {
      return [`【dry_run 预览】未执行删除。`, ...lines, "如需执行删除，请设置 dry_run=false 重新调用。"].join(
        "\n",
      );
    }

    if (typeof ctx.session.remove !== "function") {
      throw new Error("宿主不支持 ctx.session.remove，无法删除会话");
    }
    try {
      await ctx.session.remove({ sessionID: id });
    } catch (err) {
      throw new Error(`删除会话失败 ${id}：${err instanceof Error ? err.message : String(err)}`);
    }

    // 清理本地状态缓存
    try {
      if (typeof state.forgetSessions === "function") {
        state.forgetSessions(allIds);
      } else if (typeof state.forgetSession === "function") {
        for (const x of allIds) state.forgetSession(x);
      }
    } catch (err) {
      logError(ctx, "清理本地会话缓存失败:", err);
    }
    // 尽力清理本 supervisor 的自动通知归属（失败不影响删除结果）
    try {
      if (store && typeof store.removeWatchRules === "function") {
        await store.removeWatchRules(context.sessionID, allIds);
      }
    } catch (err) {
      logError(ctx, "清理自动通知归属失败（不影响删除结果）:", err);
    }
    // 尽力清理 watch 内部去重/确认标记（含被删目标及其子会话；失败不影响删除结果）
    try {
      if (watch && typeof watch.clearFlagsForSupervisor === "function") {
        watch.clearFlagsForSupervisor(context.sessionID, allIds);
      }
    } catch (err) {
      logError(ctx, "清理 watch 标记失败（不影响删除结果）:", err);
    }

    // 删除后核对：目标与已列出的子会话逐个 get，抛错/返回空视为已不存在
    async function isGone(sessionID) {
      try {
        const res = await ctx.session.get({ sessionID });
        const got = res?.data ?? res;
        if (!got) return true;
        if (typeof got === "object" && Object.keys(got).length === 0) return true;
        return false;
      } catch {
        return true;
      }
    }
    const targetGone = await isGone(id);
    const stillReadableChildren = [];
    for (const child of descendants) {
      if (!(await isGone(child.id))) stillReadableChildren.push(child.id);
    }
    const goneChildren = descendants.length - stillReadableChildren.length;

    const resultLines = [
      ...lines,
      "删除结果：成功（已调用 ctx.session.remove）",
      targetGone ? "目标会话：已不存在" : "目标会话：仍可读取（需检查）",
    ];
    if (descendants.length === 0) {
      resultLines.push("子会话核对：无子会话（0/0）");
    } else if (stillReadableChildren.length === 0) {
      resultLines.push(`子会话全部已不存在 ${goneChildren}/${descendants.length}`);
    } else {
      resultLines.push(
        `子会话核对：已不存在 ${goneChildren}/${descendants.length}；仍可读取（需检查）：${stillReadableChildren.join(
          ", ",
        )}`,
      );
    }
    resultLines.push("提示：删除不可恢复。");
    return resultLines.join("\n");
  }

  /* 7. supervisor_subagent_set_model */
  async function setSubagentModel(input, context) {
    const sessionID = requiredString(input.session_id, "session_id");
    const subagentInput = requiredString(input.subagent, "subagent");
    if (input.model === undefined) {
      throw new Error("必须提供 model：字符串（provider/model 或 provider/model#variant）或 null（清除策略）");
    }

    const { canonicalKey, resolved } = await resolveSubagentPolicyKey(subagentInput);

    let action;
    if (input.model === null) {
      const existed = await store.deletePolicy(sessionID, canonicalKey);
      action = existed
        ? `已清除 ${subagentInput}（策略键 ${canonicalKey}）的模型策略`
        : `未找到 ${subagentInput}（策略键 ${canonicalKey}）的模型策略，无需清除`;
    } else if (typeof input.model === "string") {
      const ref = parseModel(input.model);
      await store.setPolicy(sessionID, canonicalKey, ref, context.sessionID);
      action = `已设置 ${subagentInput}（策略键 ${canonicalKey}）的模型策略为 ${formatModel(ref)}`;
    } else {
      throw new Error("model 必须是字符串（provider/model 或 provider/model#variant）或 null");
    }

    const policies = store.listPolicies(sessionID);
    const lines = [`操作：${action}`];
    if (!resolved.resolved) {
      lines.push(
        `提示：未在 agent 列表中找到 "${subagentInput}"，已按小写原值 "${canonicalKey}" 记录，请确认拼写。`,
      );
    }
    lines.push(`策略作用域：会话 ${sessionID}`);
    lines.push(`当前该会话的子代理模型策略（共 ${policies.length} 条）：`);
    lines.push(formatPolicyList(policies));
    return lines.join("\n");
  }

  /* 9. supervisor_capabilities_get */
  async function fetchGlobalDefaultModel(directory) {
    if (!ctx.model || typeof ctx.model.default !== "function") {
      return { available: false, model: null, error: "宿主未提供 ctx.model.default" };
    }
    const attempts = [];
    if (directory) attempts.push({ location: { directory } });
    attempts.push(undefined);
    let lastError = null;
    for (const arg of attempts) {
      try {
        const res = arg ? await ctx.model.default(arg) : await ctx.model.default();
        const info = res?.data ?? res;
        const ref = normalizeModelRef(info?.model ?? info);
        if (ref) return { available: true, model: ref, error: null };
        lastError = "宿主未返回有效默认模型";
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

    const lines = ["能力信息（supervisor_capabilities_get）：", `- 当前目录: ${directory ?? "未知"}`];
    lines.push(`- 配置 default_agent: ${config.default_agent ?? "未知"}`);
    const defaultModel = await fetchGlobalDefaultModel(directory);
    if (!defaultModel.available) {
      lines.push(`- 全局默认模型: 不可用（${defaultModel.error}）`);
    } else if (defaultModel.model) {
      lines.push(`- 全局默认模型: ${formatModel(defaultModel.model)}`);
    } else {
      lines.push(
        `- 全局默认模型: 未知${defaultModel.error ? `（${defaultModel.error}）` : "（宿主未配置/未返回）"}`,
      );
    }
    if (!ctx.agent || typeof ctx.agent.list !== "function") {
      lines.push("Agents: 不可用（宿主未提供 ctx.agent.list）");
    } else {
      try {
        const agents = normalizeAgentList(await ctx.agent.list()).filter(
          (a) => a && typeof a === "object",
        );
        lines.push(`Agents（共 ${agents.length} 个）：`);
        if (agents.length === 0) lines.push("（无）");
        for (const a of agents) {
          const id = a.id ?? "(未知)";
          const name = a.name ?? id;
          const mode = a.mode ?? "未知";
          const hiddenTag = a.hidden === true ? " | hidden: true" : "";
          const agentModelRef = normalizeModelRef(a.model);
          const agentModelText = agentModelRef
            ? formatModel(agentModelRef)
            : "（未显式指定，随全局默认）";
          const desc =
            typeof a.description === "string" && a.description.trim()
              ? shorten(a.description.trim(), 120)
              : "-";
          lines.push(
            `- ${id} | name=${name} | mode=${mode} | 默认模型: ${agentModelText}${hiddenTag} | 描述: ${desc}`,
          );
        }
      } catch (err) {
        logError(ctx, "读取 agent 列表失败:", err);
        lines.push(`Agents: 不可用（${err instanceof Error ? err.message : String(err)}）`);
      }
    }

    const fetched = await fetchModelEntries(directory);
    if (!fetched.available) {
      lines.push("模型: 不可用（宿主未提供 ctx.model.list）");
    } else if (!fetched.sawResponse && fetched.lastError) {
      lines.push(
        `模型: 不可用（${fetched.lastError instanceof Error ? fetched.lastError.message : String(fetched.lastError)}）`,
      );
    } else {
      lines.push(
        formatModelList({
          entries: fetched.entries,
          directory,
          provider,
          filter,
          includeVariants,
          includeDisabled,
        }),
      );
    }
    return lines.join("\n");
  }

  /* 10. supervisor_session_rename */
  async function renameSession(input, context) {
    const id = requiredString(input.session_id, "session_id");
    const rawTitle = requiredString(input.title, "title");
    if (rawTitle.length > 200) {
      throw new Error(`title 过长（${rawTitle.length} 字符），最大 200 字符`);
    }
    if (id === context.sessionID) {
      throw new Error("不能重命名 supervisor 自身会话（标题由插件固定）");
    }
    if (!ctx.session || typeof ctx.session.update !== "function") {
      throw new Error("宿主不支持 ctx.session.update，无法重命名会话");
    }
    let info;
    try {
      const res = await ctx.session.get({ sessionID: id });
      info = res?.data ?? res;
    } catch (err) {
      throw new Error(
        `目标会话不存在或无法读取：${id}（${err instanceof Error ? err.message : String(err)}）`,
      );
    }
    if (
      !info ||
      typeof info !== "object" ||
      Object.keys(info).length === 0 ||
      ((info.id || info.sessionID) && (info.id || info.sessionID) !== id)
    ) {
      throw new Error(`目标会话不存在：${id}`);
    }
    const targetIsSupervisor =
      info.agent === "supervisor" ||
      (typeof state.isSupervisorSession === "function" && state.isSupervisorSession(id));
    if (targetIsSupervisor) {
      throw new Error(
        `不能重命名 supervisor 会话 ${id}：supervisor 会话标题由插件自动固定/管理，不能修改任何 supervisor 会话标题`,
      );
    }
    const oldTitle = info.title || "(无标题)";
    // 若该会话已有固定标题（如 create_session(title) 后首次执行前），先同步为新的固定标题，
    // 防止 session.renamed 事件把标题写回旧固定值；update 失败则恢复旧固定标题。
    const previousFixedTitle =
      typeof state.getFixedTitle === "function" ? state.getFixedTitle(id) : null;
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
          logError(ctx, `恢复固定标题失败 ${id}:`, restoreErr);
        }
      }
      throw new Error(`重命名会话 ${id} 失败：${err instanceof Error ? err.message : String(err)}`);
    }
    let readBack = null;
    try {
      readBack = await state.refreshSession(id);
    } catch (err) {
      logError(ctx, `重命名后回读会话失败 ${id}:`, err);
    }
    if (!readBack) {
      try {
        const res = await ctx.session.get({ sessionID: id });
        readBack = res?.data ?? res;
      } catch (err) {
        logError(ctx, `重命名后读取会话失败 ${id}:`, err);
      }
    }
    const newTitle = readBack?.title ?? null;
    const lines = [`已重命名：${oldTitle} (${id}) -> ${newTitle || rawTitle}`];
    if (newTitle !== rawTitle) {
      lines.push(
        `注意：已调用更新但回读标题为 ${newTitle ? `"${newTitle}"` : "（空）"}（可能目标拒绝或尚未生效）`,
      );
    }
    return lines.join("\n");
  }

  // 校验表单 answer（按 form.fields）：未知 key / external / 必填 / 类型 / options / multiselect min/max
  function validateFormAnswer(form, answer) {
    const fields = Array.isArray(form?.fields) ? form.fields : [];
    const fieldMap = new Map();
    for (const field of fields) {
      if (!field || typeof field !== "object") continue;
      const key = field.key ?? field.name;
      if (typeof key === "string" && key.trim()) fieldMap.set(key, field);
    }
    for (const key of Object.keys(answer)) {
      if (!fieldMap.has(key)) {
        throw new Error(`answer 包含未知字段 "${key}"（表单字段：${Array.from(fieldMap.keys()).join(", ") || "无"}）`);
      }
    }
    for (const [key, field] of fieldMap.entries()) {
      const external = field.external === true || field.type === "external";
      if (external) {
        if (Object.prototype.hasOwnProperty.call(answer, key)) {
          throw new Error(`字段 "${key}" 为 external 字段，不允许提交值`);
        }
        continue;
      }
      const hasValue =
        Object.prototype.hasOwnProperty.call(answer, key) &&
        answer[key] !== null &&
        answer[key] !== undefined;
      const conditional = field.hidden === true || (field.when !== undefined && field.when !== null);
      if (!hasValue) {
        if (field.required === true && !conditional) {
          throw new Error(`缺少必填字段 "${key}"`);
        }
        continue;
      }
      const value = answer[key];
      const type = typeof field.type === "string" ? field.type.trim().toLowerCase() : "";
      if (type === "string") {
        if (typeof value !== "string") {
          throw new Error(`字段 "${key}" 必须是字符串`);
        }
        const options = Array.isArray(field.options) ? field.options : [];
        if (options.length > 0 && field.custom !== true) {
          const allowed = options.map((opt) =>
            opt && typeof opt === "object" ? opt.value ?? opt.id ?? opt : opt,
          );
          if (!allowed.includes(value)) {
            throw new Error(`字段 "${key}" 的值不在可选项中（可选：${allowed.join(", ")}）`);
          }
        }
      } else if (type === "number") {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          throw new Error(`字段 "${key}" 必须是有限数字`);
        }
      } else if (type === "integer") {
        if (typeof value !== "number" || !Number.isInteger(value)) {
          throw new Error(`字段 "${key}" 必须是整数`);
        }
      } else if (type === "boolean") {
        if (typeof value !== "boolean") {
          throw new Error(`字段 "${key}" 必须是布尔值`);
        }
      } else if (type === "multiselect") {
        if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
          throw new Error(`字段 "${key}" 必须是字符串数组`);
        }
        const options = Array.isArray(field.options) ? field.options : [];
        if (options.length > 0 && field.custom !== true) {
          const allowed = options.map((opt) =>
            opt && typeof opt === "object" ? opt.value ?? opt.id ?? opt : opt,
          );
          for (const item of value) {
            if (!allowed.includes(item)) {
              throw new Error(`字段 "${key}" 包含不在可选项中的值 "${item}"（可选：${allowed.join(", ")}）`);
            }
          }
        }
        const minItems = Number.isFinite(Number(field.minItems)) ? Number(field.minItems) : null;
        const maxItems = Number.isFinite(Number(field.maxItems)) ? Number(field.maxItems) : null;
        if (minItems != null && value.length < minItems) {
          throw new Error(`字段 "${key}" 至少需要选择 ${minItems} 项`);
        }
        if (maxItems != null && value.length > maxItems) {
          throw new Error(`字段 "${key}" 最多只能选择 ${maxItems} 项`);
        }
      }
    }
  }

  /* 12b. supervisor_form_reply */
  async function formReply(input) {
    const sessionId = requiredString(input.session_id, "session_id");
    const formId = requiredString(input.form_id, "form_id");
    if (input.cancel !== undefined && typeof input.cancel !== "boolean") {
      throw new Error("cancel 必须是布尔值 true 或 false");
    }
    const cancel = input.cancel === true;
    let message;
    if (input.message !== undefined && input.message !== null) {
      if (typeof input.message !== "string") throw new Error("message 必须是字符串");
      const trimmed = input.message.trim();
      if (trimmed.length > 1000) throw new Error(`message 过长（${trimmed.length} 字符），最大 1000 字符`);
      if (trimmed) message = trimmed;
    }
    if (!cancel && message) {
      throw new Error("message 仅在 cancel=true 时允许");
    }
    const hasAnswer = input.answer !== undefined && input.answer !== null;
    if (cancel && hasAnswer) {
      throw new Error("cancel=true 与 answer 只能二选一，不能同时提供");
    }
    if (!cancel && !hasAnswer) {
      throw new Error("必须提供 answer（表单回答对象）或 cancel=true");
    }
    let answer = null;
    if (!cancel) {
      if (typeof input.answer !== "object" || Array.isArray(input.answer)) {
        throw new Error("answer 必须是对象：{ [fieldKey]: 值 }");
      }
      answer = input.answer;
    }

    if (typeof state.refreshPendingForms === "function") {
      try {
        await state.refreshPendingForms(sessionId);
      } catch (err) {
        logError(ctx, `刷新待回答表单失败 ${sessionId}:`, err);
      }
    }
    const form =
      typeof state.getPendingForm === "function" ? state.getPendingForm(formId, sessionId) : null;
    if (!form) {
      throw new Error(`表单不存在、不属于该会话或已处理：session_id=${sessionId}, form_id=${formId}`);
    }
    const formApi = ctx.session?.form;
    if (!formApi) {
      throw new Error("宿主未提供 ctx.session.form，无法回复或取消表单");
    }
    if (cancel) {
      if (typeof formApi.cancel !== "function") {
        throw new Error("宿主不支持 ctx.session.form.cancel，无法取消表单");
      }
      const payload = { sessionID: sessionId, formID: formId };
      if (message) payload.message = message;
      try {
        await formApi.cancel(payload);
      } catch (err) {
        throw new Error(`取消表单失败：${err instanceof Error ? err.message : String(err)}`);
      }
    } else {
      if (typeof formApi.reply !== "function") {
        throw new Error("宿主不支持 ctx.session.form.reply，无法回复表单");
      }
      validateFormAnswer(form, answer);
      try {
        await formApi.reply({ sessionID: sessionId, formID: formId, answer });
      } catch (err) {
        throw new Error(`回复表单失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (typeof state.clearPendingForm === "function") {
      try {
        state.clearPendingForm(formId);
      } catch (err) {
        logError(ctx, `清理待回答表单记录失败 ${formId}:`, err);
      }
    }
    const title = state.peekSession?.(sessionId)?.title || null;
    const lines = [
      cancel ? "已取消表单请求：" : "已回复表单请求：",
      `- 会话: ${title ? `${title} (${sessionId})` : sessionId}`,
      `- form_id: ${formId}`,
      `- 标题: ${form.title || "(无标题)"}`,
    ];
    if (cancel) {
      if (message) lines.push(`- message: ${message}`);
      lines.push("- 结果: 已取消（表单已处理）");
    } else {
      lines.push(`- 回答: ${shorten(safeJson(answer), 500)}`);
      lines.push("- 结果: 已回答（表单已处理）");
    }
    return lines.join("\n");
  }

  /* 12. supervisor_permission_reply */

  async function replyPermission(input) {
    const sessionId = requiredString(input.session_id, "session_id");
    const requestId = requiredString(input.request_id, "request_id");
    const decisionRaw = requiredString(input.decision, "decision");
    if (!["once", "always", "reject"].includes(decisionRaw)) {
      throw new Error(
        `不支持的 decision "${input.decision}"；仅允许：once（仅本次允许）, always（总是允许）, reject（拒绝）`,
      );
    }
    let message;
    if (input.message !== undefined && input.message !== null) {
      if (typeof input.message !== "string") throw new Error("message 必须是字符串");
      const trimmed = input.message.trim();
      if (trimmed.length > 1000) throw new Error(`message 过长（${trimmed.length} 字符），最大 1000 字符`);
      if (trimmed) message = trimmed;
    }

    const findPending = () => {
      if (typeof state.getPendingPermission === "function") {
        try {
          const rec = state.getPendingPermission(requestId);
          if (
            rec &&
            (rec.sessionID == null || rec.sessionID === sessionId) &&
            (rec.id == null || rec.id === requestId || rec.requestID === requestId)
          ) {
            return rec;
          }
        } catch (err) {
          logError(ctx, `查询待处理权限失败 ${requestId}:`, err);
        }
      }
      if (typeof state.getPendingPermissions === "function") {
        try {
          const list = state.getPendingPermissions(sessionId);
          if (Array.isArray(list)) {
            return (
              list.find((r) => r && (r.id === requestId || r.requestID === requestId)) || null
            );
          }
        } catch (err) {
          logError(ctx, `查询会话待处理权限失败 ${sessionId}:`, err);
        }
      }
      return null;
    };

    let record = findPending();
    if (!record && typeof state.refreshPendingPermissions === "function") {
      try {
        await state.refreshPendingPermissions(sessionId);
      } catch (err) {
        logError(ctx, `刷新待处理权限失败 ${sessionId}:`, err);
      }
      record = findPending();
    }
    if (!record) {
      throw new Error("未找到待处理权限请求（可能已回复/过期/ID 不匹配）");
    }
    if (!ctx.permission || typeof ctx.permission.reply !== "function") {
      throw new Error("宿主不支持 ctx.permission.reply，无法回复权限请求");
    }
    const payload = { sessionID: sessionId, requestID: requestId, decision: decisionRaw };
    if (message) payload.message = message;
    try {
      await ctx.permission.reply(payload);
    } catch (err) {
      throw new Error(`回复权限请求失败：${err instanceof Error ? err.message : String(err)}`);
    }
    if (typeof state.clearPendingPermission === "function") {
      try {
        state.clearPendingPermission(requestId);
      } catch (err) {
        logError(ctx, `清理待处理权限记录失败 ${requestId}:`, err);
      }
    }
    const decisionLabel =
      decisionRaw === "once" ? "once（仅本次允许）" : decisionRaw === "always" ? "always（总是允许）" : "reject（拒绝）";
    const title = state.peekSession?.(sessionId)?.title || null;
    const summaryLines = formatPermissionRequestLines(record).filter(
      (line) => !line.startsWith("options:"),
    );
    const lines = [
      "已回复权限请求：",
      `- 会话: ${title ? `${title} (${sessionId})` : sessionId}`,
      ...summaryLines.map((l) => `- ${l}`),
      `- decision: ${decisionLabel}`,
    ];
    if (message) lines.push(`- message: ${message}`);
    lines.push("目标会话将继续执行；如仍有其他待处理权限请求需逐一回复。");
    return lines.join("\n");
  }

  /* 13. supervisor_automation_create / supervisor_automation_list */
  function normalizeAutomationTrigger(trigger) {
    if (!trigger || typeof trigger !== "object" || Array.isArray(trigger)) {
      throw new Error("trigger 必须是对象（{type, ...}）");
    }
    const type = typeof trigger.type === "string" ? trigger.type.trim() : "";
    const out = { type };
    const requireString = (value, field) => {
      if (typeof value !== "string" || !value.trim()) {
        throw new Error(`trigger.type=${type} 需要非空字符串 ${field}`);
      }
      out[field] = value.trim();
    };
    const optionalTz = () => {
      if (trigger.tz !== undefined && trigger.tz !== null) {
        if (typeof trigger.tz !== "string") throw new Error("trigger.tz 必须是字符串");
        if (trigger.tz.trim()) out.tz = trigger.tz.trim();
      }
    };
    if (type === "at") {
      if (typeof trigger.at === "string" && trigger.at.trim()) out.at = trigger.at.trim();
      else if (typeof trigger.at === "number" && Number.isFinite(trigger.at)) out.at = trigger.at;
      else throw new Error("trigger.type=at 需要 at（时间字符串或时间戳）");
      optionalTz();
    } else if (type === "every") {
      if (typeof trigger.every === "string" && trigger.every.trim()) out.every = trigger.every.trim();
      else if (typeof trigger.every === "number" && Number.isFinite(trigger.every) && trigger.every > 0) {
        out.every = trigger.every;
      } else throw new Error("trigger.type=every 需要 every（正数或非空字符串）");
      optionalTz();
    } else if (type === "cron") {
      requireString(trigger.cron, "cron");
      optionalTz();
    } else if (type === "event") {
      requireString(trigger.server, "server");
      requireString(trigger.event, "event");
      if (trigger.args !== undefined && trigger.args !== null) out.args = trigger.args;
    } else {
      throw new Error(`不支持的 trigger.type "${trigger.type}"；仅允许：at, every, cron, event`);
    }
    return out;
  }

  function normalizeAutomationAction(action, targetSessionId) {
    if (!action || typeof action !== "object" || Array.isArray(action)) {
      throw new Error("action 必须是对象（{type, ...}）");
    }
    const type = typeof action.type === "string" ? action.type.trim() : "";
    const out = { type };
    if (type === "prompt") {
      if (typeof action.prompt !== "string" || !action.prompt.trim()) {
        throw new Error("action.type=prompt 需要非空字符串 prompt");
      }
      out.prompt = action.prompt;
      if (action.to !== undefined && action.to !== null) {
        if (typeof action.to !== "object" || Array.isArray(action.to)) {
          throw new Error("action.to 必须是对象：{session} 或 {subagent, model?}");
        }
        out.to = { ...action.to };
      }
      if (targetSessionId && !out.to) out.to = { session: targetSessionId };
    } else if (type === "shell" || type === "code") {
      const field = type === "shell" ? "command" : "code";
      if (typeof action[field] !== "string" || !action[field].trim()) {
        throw new Error(`action.type=${type} 需要非空字符串 ${field}`);
      }
      out[field] = action[field];
      if (type === "code" && action.args !== undefined && action.args !== null) {
        out.args = action.args;
      }
      if (targetSessionId) throw new Error('target_session_id 仅适用于 action.type="prompt"');
    } else {
      throw new Error(`不支持的 action.type "${action.type}"；仅允许：prompt, shell, code`);
    }
    return out;
  }

  function describeAutomationTrigger(trigger) {
    if (!trigger || typeof trigger !== "object") return "未知";
    const tz = trigger.tz ? ` tz=${trigger.tz}` : "";
    if (trigger.type === "at") return `at ${trigger.at ?? "?"}${tz}`;
    if (trigger.type === "every") return `every ${trigger.every ?? "?"}${tz}`;
    if (trigger.type === "cron") return `cron ${trigger.cron ?? "?"}${tz}`;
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
    if (!action || action.type !== "prompt") return null;
    if (action.to?.session) return `session:${action.to.session}`;
    if (action.to?.subagent) return `subagent:${action.to.subagent}`;
    if (fallbackSessionId) return `session:${fallbackSessionId}`;
    return "当前 supervisor 会话";
  }

  function describeAutomationAction(action, limit = 200, fallbackSessionId = null) {
    if (!action || typeof action !== "object") return "未知";
    if (action.type === "prompt") {
      const targetText = describeAutomationTarget(action, fallbackSessionId) || "当前 supervisor 会话";
      return `prompt -> ${targetText}: ${shorten(action.prompt ?? "", limit)}`;
    }
    if (action.type === "shell") return `shell: ${shorten(action.command ?? "", limit)}`;
    if (action.type === "code") return `code: ${shorten(action.code ?? "", limit)}`;
    return shorten(safeJson(action), limit);
  }

  function normalizeAutomationList(result) {
    if (Array.isArray(result)) return result;
    if (result && typeof result === "object") {
      if (Array.isArray(result.data)) return result.data;
      if (Array.isArray(result.items)) return result.items;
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
      throw new Error(
        "宿主未提供 ctx.experimental.automation.create，无法创建定时任务（需要支持 experimental automation 的 OpenCode 版本）",
      );
    }
    const directory = resolveSupervisorDirectory(context);
    const payload = {
      sessionID: context.sessionID,
      name,
      trigger,
      action,
    };
    if (directory) payload.directory = directory;
    if (input.expires !== undefined && input.expires !== null) payload.expires = input.expires;
    if (input.timeout !== undefined && input.timeout !== null) payload.timeout = input.timeout;
    if (input.state !== undefined && input.state !== null) payload.state = input.state;
    let created;
    try {
      const res = await api.create(payload);
      created = res?.data ?? res;
    } catch (err) {
      throw new Error(
        `创建定时任务失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!created || typeof created !== "object") {
      throw new Error("创建定时任务失败：宿主未返回有效结果");
    }
    return formatAutomationCreated(created, trigger, action, context);
  }

  function formatAutomationCreated(created, trigger, action, context) {
    const triggerInfo = created.trigger ?? trigger;
    const actionInfo = created.action ?? action;
    const targetText = describeAutomationTarget(
      actionInfo,
      created.sessionID ?? context.sessionID,
    );
    const lines = [
      "已创建定时任务：",
      `- id: ${created.id ?? "(未知)"}`,
      `- name: ${created.name ?? "-"}`,
      `- status: ${created.status ?? "未知"}`,
      `- trigger: ${describeAutomationTrigger(triggerInfo)}`,
      `- action: ${describeAutomationAction(actionInfo, 300, created.sessionID ?? context.sessionID)}`,
    ];
    if (targetText) lines.push(`- target: ${targetText}`);
    lines.push(
      `- nextDueAt: ${created.nextDueAt != null ? formatTime(created.nextDueAt) : "-"}`,
      "提示：automation 为 experimental 能力（仅用户明确要求或约定时创建/删除）；可用 supervisor_automation_list 查看；仅用户明确要求或约定时可用 supervisor_automation_delete 删除（不可恢复；即使过期也不得自行清理）。",
    );
    return lines.join("\n");
  }

  async function automationList(input, context) {
    if (input.all !== undefined && typeof input.all !== "boolean") {
      throw new Error("all 必须是布尔值 true 或 false");
    }
    const all = input.all === true;
    const automationId = optionalString(input.automation_id, "automation_id");
    const api = ctx.experimental?.automation;
    if (!api || typeof api.list !== "function") {
      throw new Error(
        "宿主未提供 ctx.experimental.automation.list，无法列出定时任务（需要支持 experimental automation 的 OpenCode 版本）",
      );
    }
    const directory = resolveSupervisorDirectory(context);
    const query = all ? (directory ? { directory } : {}) : { sessionID: context.sessionID };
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
      // 详情：按项目范围查找（找不到再补查本会话范围）
      const projectQuery = directory ? { directory } : {};
      res = await callList(projectQuery);
      let found = res.items.find((item) => item && item.id === automationId);
      if (!found) {
        const own = await callList({ sessionID: context.sessionID });
        found = own.items.find((item) => item && item.id === automationId);
        if (!res.ok && own.ok) res = own;
      }
      if (!found) {
        throw new Error(
          `未找到定时任务：${automationId}${res.error ? `（列表读取失败：${res.error}）` : ""}`,
        );
      }
      return formatAutomationDetail(found);
    }

    res = await callList(query);
    if (!res.ok) {
      throw new Error(`读取定时任务列表失败：${res.error}`);
    }
    const scopeText = all ? `项目范围 directory=${directory ?? "未知"}` : `当前 supervisor 会话 sessionID=${context.sessionID}`;
    const lines = [`定时任务列表（${scopeText}，共 ${res.items.length} 个）：`];
    if (res.items.length === 0) {
      lines.push("（没有定时任务）");
      return lines.join("\n");
    }
    for (const item of res.items) {
      if (!item || typeof item !== "object") continue;
      const targetText = describeAutomationTarget(item.action, item.sessionID);
      lines.push(
        `- [${item.status ?? "未知"}] ${item.name ?? "(未命名)"} (${item.id ?? "?"}) | trigger=${describeAutomationTrigger(item.trigger)} | action=${describeAutomationAction(item.action, 120, item.sessionID)}${targetText ? ` | target=${targetText}` : ""} | nextDueAt=${item.nextDueAt != null ? formatTime(item.nextDueAt) : "-"} | runCount=${item.runCount ?? 0} | lastOutcome=${item.lastOutcome ?? "-"}`,
      );
    }
    lines.push("查看单个任务详情：supervisor_automation_list(automation_id=...)；all=true 可列出项目全部。");
    return lines.join("\n");
  }

  async function automationDelete(input, context) {
    const automationId = requiredString(input.automation_id, "automation_id");
    if (input.dry_run !== undefined && typeof input.dry_run !== "boolean") {
      throw new Error("dry_run 必须是布尔值 true 或 false");
    }
    const dryRun = input.dry_run === true;
    const api = ctx.experimental?.automation;
    if (!api || typeof api.list !== "function") {
      throw new Error(
        "宿主未提供 ctx.experimental.automation.list，无法读取定时任务（需要支持 experimental automation 的 OpenCode 版本）",
      );
    }
    const listOwn = async () => {
      const res = await api.list({ sessionID: context.sessionID });
      return normalizeAutomationList(res);
    };
    let ownItems;
    try {
      ownItems = await listOwn();
    } catch (err) {
      throw new Error(
        `读取当前 supervisor 定时任务失败，无法确认归属：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    const item = ownItems.find((it) => it && it.id === automationId);
    if (!item) {
      throw new Error(
        `未找到定时任务：${automationId}（仅能删除当前 supervisor 会话创建的任务；可先用 supervisor_automation_list 查看）`,
      );
    }
    if (item.sessionID != null && String(item.sessionID) !== String(context.sessionID)) {
      throw new Error(
        `拒绝删除定时任务 ${automationId}：该任务属于会话 ${item.sessionID}，不属于当前 supervisor 会话 ${context.sessionID}`,
      );
    }
    if (dryRun) {
      return [
        "【dry_run 预览】将删除定时任务（未执行删除）：",
        ...formatAutomationDetail(item).split("\n").map((line) => `  ${line}`),
        "如需执行删除，请设置 dry_run=false 重新调用；删除不可恢复。",
      ].join("\n");
    }
    if (typeof api.delete !== "function") {
      throw new Error(
        "宿主未提供 ctx.experimental.automation.delete，无法删除定时任务（需要支持 experimental automation 的 OpenCode 版本）",
      );
    }
    try {
      await api.delete({ automationID: automationId });
    } catch (err) {
      throw new Error(
        `删除定时任务失败 ${automationId}：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    let remaining = null;
    let stillExists = null;
    try {
      const after = await listOwn();
      remaining = after.length;
      stillExists = after.some((it) => it && it.id === automationId);
    } catch (err) {
      logError(ctx, `删除定时任务后核对列表失败 ${automationId}:`, err);
    }
    const lines = [
      "已删除定时任务：",
      `- id: ${automationId}`,
      `- name: ${item.name ?? "(未命名)"}`,
      `- 核对: ${
        stillExists === null ? "读取失败（需检查）" : stillExists ? "仍可读取（需检查）" : "已不存在"
      }`,
    ];
    if (remaining !== null) lines.push(`- 当前自有定时任务剩余：${remaining} 个`);
    lines.push("提示：删除不可恢复。");
    return lines.join("\n");
  }

  function formatAutomationDetail(item) {
    const targetText = describeAutomationTarget(item.action, item.sessionID);
    const lines = [
      `定时任务详情：${item.name ?? "(未命名)"} (${item.id ?? "?"})`,
      `- status: ${item.status ?? "未知"}`,
      `- sessionID: ${item.sessionID ?? "-"} | projectID: ${item.projectID ?? "-"}`,
      `- directory: ${item.directory ?? "-"}`,
      `- trigger: ${describeAutomationTrigger(item.trigger)}`,
      `- action: ${describeAutomationAction(item.action, 500, item.sessionID)}`,
      ...(targetText ? [`- target: ${targetText}`] : []),
      `- nextDueAt: ${item.nextDueAt != null ? formatTime(item.nextDueAt) : "-"}`,
      `- expires: ${item.expires != null ? formatTime(item.expires) : "-"} | timeout: ${item.timeout ?? "-"}`,
      `- runCount: ${item.runCount ?? 0} | lastRunAt: ${item.lastRunAt != null ? formatTime(item.lastRunAt) : "-"} | lastOutcome: ${item.lastOutcome ?? "-"}`,
      `- running: ${item.running === true ? "true" : "false"} | state: ${item.state != null ? shorten(safeJson(item.state), 300) : "-"}`,
    ];
    if (item.lastOutput != null && String(item.lastOutput).trim() !== "") {
      lines.push(`- lastOutput 摘要: ${shorten(String(item.lastOutput), 500)}`);
    } else {
      lines.push("- lastOutput 摘要: （无）");
    }
    return lines.join("\n");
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
    supervisor_automation_delete: automationDelete,
  };
}

/* -------------------------------------------------------------------------- */
/* 工具描述与 JSON Schema                                                      */
/* -------------------------------------------------------------------------- */

function buildToolDefinitions() {
  return [
    {
      name: "supervisor_session_list",
      description:
        "列出会话（默认当前项目目录下的顶层会话）。会自动忽略所有 agent 为 supervisor 的会话（不列出其他 supervisor，也不列出你自己），并在输出中注明忽略数量。可按 directory/project 跨项目查询；filter 对 id/title/agent/directory/projectName/projectID 做不区分大小写的子串过滤；include_children=true 时包含子会话；limit 默认 20、最大 100。每个会话简洁显示状态/outcome/标题/ID/agent/模型（缺省时用 agent 或全局默认兜底并标注默认，不显示未指定）/项目名称 (projectID)/目录/更新时间（不替代 supervisor_session_details）。如无必要不要反复全量列举。",
      input: {
        type: "object",
        properties: {
          directory: { type: "string", description: "目标目录（默认当前 ctx.location.directory）" },
          project: { type: "string", description: "项目 ID（跨项目查询用）" },
          filter: { type: "string", description: "对 id/title/agent/directory/projectName/projectID 的子串过滤（不区分大小写）" },
          include_children: { type: "boolean", description: "是否包含子会话，默认 false（仅顶层会话）" },
          limit: { type: "number", description: "返回数量上限，默认 20，最大 100" },
        },
      },
    },
    {
      name: "supervisor_session_status",
      description:
        "查询一个或多个会话的当前状态快照：状态（running/idle/interrupted/failed/permission-waiting/unknown）、outcome、settled（输出就绪候选信号）、权限等待、活跃子会话、最近活动时间，以及默认返回最后 assistant 输出摘要（约 500 字符，全文用 supervisor_session_messages）。若目标仍在运行且需要等待结果：通过 supervisor_session_send / supervisor_session_create 派发的目标会自动纳入后台通知（settled/failed/interrupted/permission-waiting/form-waiting），可直接告知用户并结束回合等待通知；收到通知先核实再处理；不必反复查询。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "单个会话 ID" },
          session_ids: {
            type: "array",
            items: { type: "string" },
            description: "多个会话 ID（与 session_id 至少提供一个）",
          },
          include_descendants: { type: "boolean", description: "是否列出子会话（含 id/agent/状态）" },
          include_output: { type: "boolean", description: "是否返回最后输出摘要，默认 true" },
        },
      },
    },
    {
      name: "supervisor_session_details",
      description:
        "返回单个会话的详细信息：标题/ID、状态/outcome/settled、所属项目（projectName 与 projectID）、所属工作区/会话路径/项目目录、父会话、agent、模型 ID 与来源及上下文限制（模型名仅附加信息；缺省模型显示解析后的默认模型并标注来源，解析不到才显示未知）、失败/中断原因（对应状态时）、待处理权限请求摘要、会话累计 tokens（input/output/reasoning/cache_read/cache_write/total）与 cost、缓存命中率、最近一次模型调用 tokens/cost、基于最近一次调用的上下文占用估算、子会话数量等；数据不可用时标注未知。需要查看元数据/项目归属/用量分析（而非只查状态）时使用；聊天内容仍用 supervisor_session_messages。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标会话 ID（必填，单个）" },
        },
      },
    },
    {
      name: "supervisor_session_messages",
      description:
        "读取指定会话的当前消息快照。last_assistant_only=true 时只返回最后一条 assistant 文本输出全文（最长 12000 字符）；否则返回最后 limit 条消息（默认 10，最大 50），按角色标注 user/synthetic/assistant/idle，assistant 只取文本并简要显示 [tool: name]。等待运行中的会话完成时：派发/新建的目标会自动纳入后台通知，可结束回合等待通知；不要循环读取。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标会话 ID（必填）" },
          limit: { type: "number", description: "读取最近消息条数，默认 10，最大 50" },
          last_assistant_only: { type: "boolean", description: "只返回最后一条 assistant 文本输出全文" },
        },
      },
    },
    {
      name: "supervisor_session_ask",
      description:
        "同步只读旁问（ctx.session.generate，v2.0.0 起；类 TUI /btw）：临时使用目标会话当前上下文/模型回答，目标会话不会收到、不知道、无记忆；回答仅返回给 supervisor 作参考，不代表目标已回复/决定/承诺，不要回灌给目标或要求其反思“刚才的 ask”；要让目标执行请用 supervisor_session_send 发完整新指令。不调用工具、不执行动作、不修改目标会话历史、不创建会话、不发消息、不注册自动通知；tokens/cost 计入目标仅为用量归属。目标须存在且非 supervisor，运行中也允许（基于上下文快照）；不能替代任务执行、状态核实或事实验证。默认超时 180000ms（可配 session_ask_timeout_ms）；超时不取消宿主请求（宿主无取消 API），请求可能仍计入目标用量。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标托管会话 ID（必填，不能是 supervisor 会话）" },
          question: { type: "string", description: "只读问题（必填；不会发送给目标会话）" },
        },
      },
    },
    {
      name: "supervisor_session_send",
      description:
        "向一个或多个托管会话发送消息作为分派/追问/催办。插件会自动添加 `[SUPERVISOR MESSAGE]` 信封；`message` 只传正文，不要自行包含 `[SUPERVISOR MESSAGE]`、`From:` 或 `---` 信封头。delivery 控制投递时机：queue（默认）等目标当前工作完成后按序处理，适用于常规分派/追问；steer 在目标下一次模型调用前插入（即使正在工作），适用于紧急引导/纠偏。立即返回，不等待目标执行完成；成功发送的目标会自动纳入后台通知追踪（无需手动订阅），收到通知后先核实再处理。interrupt=true 时先中断目标会话再发送。不能发送给 supervisor 自身会话。message 必须自包含；不要引用/复述旁问结果或要求目标反思“刚才的 ask”。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "单个目标会话 ID" },
          session_ids: {
            type: "array",
            items: { type: "string" },
            description: "多个目标会话 ID（与 session_id 至少提供一个）",
          },
          message: { type: "string", description: "消息内容（必填，非空）" },
          interrupt: { type: "boolean", description: "发送前是否先中断目标会话，默认 false" },
          delivery: {
            type: "string",
            enum: ALLOWED_DELIVERY,
            description: "投递时机：queue（默认，等目标当前工作完成后按序处理）或 steer（在目标下一次模型调用前插入，即使正在工作）",
          },
        },
      },
    },
    {
      name: "supervisor_session_create",
      description:
        "在指定目录新建一个顶层托管会话（默认 agent 来自配置，初始为 orchestrator；不指定 model 时继承该 agent 的默认模型，可能解析为 agent 默认或全局默认模型）。指定 model 前可先用 supervisor_capabilities_get 查准确的 provider/model#variant。title 可选（trim 非空，≤200 字符）：传入时创建即带标题并回读确认（不符则 update 修正，失败会报错且不发送初始消息），并注册固定标题避免宿主自动命名模型调用；不传 title 时保持 OpenCode 默认自动取名。subagent_models 可选对象 { [agent]: \"provider/model[#variant]\" }：在会话创建/标题确认后、发送初始消息前批量写入该会话的子代理模型策略；任一无效或写入失败会报错且不发送初始消息（已创建 session id 见错误信息）。可同时提供 prompt，标题确认后用来源信封发送初始消息（delivery=queue）。创建成功后自动纳入后台通知追踪（无需手动订阅）；返回新会话的 id/title/agent/模型 ID（含来源）/子代理模型策略/directory。不能创建 agent=supervisor 的会话。",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "会话标题" },
          prompt: { type: "string", description: "创建后发送的初始消息" },
          agent: { type: "string", description: "会话使用的 agent（默认配置的 default_agent）" },
          model: { type: "string", description: "模型覆盖：provider/model 或 provider/model#variant" },
          directory: { type: "string", description: "会话所在目录（默认当前 ctx.location.directory）" },
          subagent_models: {
            type: "object",
            additionalProperties: { type: "string" },
            description: "可选：为新会话批量设置子代理模型策略，{ [agent]: \"provider/model[#variant]\" }；在发送初始消息前写入",
          },
        },
      },
    },
    {
      name: "supervisor_session_interrupt",
      description:
        "中断指定会话（含其当前执行/后台任务）。仅在确需停止当前执行时使用；不能中断 supervisor 自身会话。返回是否请求中断及当前状态。中断后如需等后续结果，可依赖后台自动通知，无需立即轮询。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标会话 ID（必填）" },
        },
      },
    },
    {
      name: "supervisor_subagent_set_model",
      description:
        "为某个托管会话的某个子代理（如 oracle）设置模型策略（provider/model 或 provider/model#variant），或传 model=null 清除。只影响该会话后续对该子代理的调用：新建子代理注入该模型；复用模型不一致的旧子代理会被拒绝并返回原因与正确做法（省略 sessionID 重新调用 subagent 新建）。返回操作结果与该会话当前全部策略。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "托管会话 ID（必填）" },
          subagent: { type: "string", description: "子代理 agent id/别名，如 oracle（必填）" },
          model: { description: "模型字符串 provider/model 或 provider/model#variant；null 表示清除策略（必填）" },
        },
      },
    },
    {
      name: "supervisor_session_delete",
      description:
        "删除一个会话。仅当用户明确要求删除某个具体会话时才可调用；不得自行清理/删除会话，不得以整理或节省空间等理由删除。会级联删除该会话的所有子会话且不可恢复；不能删除 supervisor 自身会话。可先用 dry_run=true 预览目标与将被级联删除的子会话；执行后会核对目标与子会话是否已不存在，并提示删除不可恢复。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "要删除的会话 ID（必填）" },
          dry_run: { type: "boolean", description: "true 时只返回预览，不执行删除" },
        },
      },
    },
    {
      name: "supervisor_capabilities_get",
      description:
        "统一查询当前环境能力：当前目录、配置 default_agent、全局默认模型（失败标注未知）、Agents 列表（id/name/mode/默认模型/description/hidden）与可用模型列表（模型 ID/变体/名称/状态）。支持 directory（默认当前目录）、provider（按 providerID 精确过滤）、filter（provider/model 与名称子串）、include_variants（默认 true）、include_disabled（默认 false）。需要模型/变体/agent 列表或写任务简报前确认可用子代理时用本工具；模型过滤（provider/filter/include_variants/include_disabled）也由本工具提供。",
      input: {
        type: "object",
        properties: {
          directory: { type: "string", description: "查询目录（默认 ctx.location.directory）" },
          provider: { type: "string", description: "按 providerID 过滤模型（精确、不区分大小写）" },
          filter: { type: "string", description: "对模型 provider/model 与名称做不区分大小写子串过滤" },
          include_variants: { type: "boolean", description: "是否显示模型变体（默认 true）" },
          include_disabled: { type: "boolean", description: "是否包含禁用模型（默认 false）" },
        },
      },
    },
    {
      name: "supervisor_session_rename",
      description:
        "重命名指定托管会话的标题。title 必须非空（去掉首尾空白后 1-200 字符）。不能重命名 supervisor 自身会话（标题由插件固定）；调用后会回读新标题并如实报告（若回读与目标不一致会注明）。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标会话 ID（必填）" },
          title: { type: "string", description: "新标题（必填，非空，最大 200 字符）" },
        },
      },
    },
    {
      name: "supervisor_permission_reply",
      description:
        "回复指定会话的待处理权限请求（decision: once 仅本次允许 / always 总是允许 / reject 拒绝；message 可选≤1000 字符用于说明/替代方案）。会先校验请求仍为 pending；不自动批准：仅在用户明确授权或低风险必要操作时允许，不确定或高风险时先向用户报告请求详情等待决定（不要擅自扩大权限或保存 always）；拒绝时可在 message 写原因/替代方案。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标会话 ID（必填）" },
          request_id: { type: "string", description: "权限请求 ID（必填，来自通知/status/details 的 request）" },
          decision: {
            type: "string",
            enum: ["once", "always", "reject"],
            description: "once（仅本次允许）/ always（总是允许）/ reject（拒绝）",
          },
          message: { type: "string", description: "可选说明（≤1000 字符），拒绝时可写原因或替代方案" },
        },
      },
    },
    {
      name: "supervisor_form_reply",
      description:
        "回复或取消指定会话的待处理表单/问题（OpenCode question/表单）。先刷新并校验 form 属于该会话且仍 pending；answer 按 form.fields 校验（未知 key、external 字段、必填字段、string/number/integer/boolean/multiselect 类型、options 可选值、multiselect minItems/maxItems），校验失败不会调用宿主。cancel=true 与 answer 二选一；message 仅 cancel=true 时允许（≤1000 字符）。表单问题可能需要用户决策：只有用户明确授权或规则明确时才可代填，否则把表单字段与选项转述给用户等待决定。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标会话 ID（必填）" },
          form_id: { type: "string", description: "表单/问题 ID（必填，来自通知或状态/详情的 form_id）" },
          answer: {
            type: "object",
            additionalProperties: {
              anyOf: [
                { type: "string" },
                { type: "number" },
                { type: "boolean" },
                { type: "array", items: { type: "string" } },
              ],
            },
            description: "表单回答：{ [fieldKey]: string|number|boolean|string[] }；与 cancel=true 二选一",
          },
          cancel: { type: "boolean", description: "true 时取消表单请求（与 answer 二选一）" },
          message: { type: "string", description: "可选：取消说明（≤1000 字符，仅 cancel=true 时允许）" },
        },
      },
    },
    {
      name: "supervisor_automation_create",
      description:
        "创建定时任务（宿主 experimental automation，仅在用户明确要求或约定时使用；失败如实报告）。trigger 必填对象：{type:\"at\", at, tz?} | {type:\"every\", every, tz?} | {type:\"cron\", cron, tz?} | {type:\"event\", server, event, args?}；action 必填对象：{type:\"prompt\", prompt, to?:{session}|{subagent, model?}} | {type:\"shell\", command} | {type:\"code\", code, args?}。target_session_id 仅在 action.type=\"prompt\" 且未给 action.to 时映射为 action.to={session: target_session_id}；不指定时默认提醒发起创建的 supervisor 会话。可选 expires/timeout/state 透传宿主。返回任务 id/name/status/trigger/action/target/nextDueAt。",
      input: {
        type: "object",
        properties: {
          name: { type: "string", description: "任务名称（必填）" },
          trigger: { type: "object", description: "触发条件：{type: at|every|cron|event, ...}" },
          action: { type: "object", description: "执行动作：{type: prompt|shell|code, ...}" },
          target_session_id: { type: "string", description: "action.type=prompt 且未给 action.to 时的目标会话 ID" },
          expires: { description: "可选：过期时间（透传宿主）" },
          timeout: { description: "可选：超时（透传宿主）" },
          state: { description: "可选：状态（透传宿主）" },
        },
      },
    },
    {
      name: "supervisor_automation_list",
      description:
        "列出定时任务（默认只列当前 supervisor 会话创建的；all=true 时按当前项目目录列出全部）。指定 automation_id 时按项目范围查找并返回单条详情（trigger/action 摘要、target、nextDueAt、expires、timeout、status、runCount、lastRunAt、lastOutcome、lastOutput 摘要、running、state）；找不到报错。",
      input: {
        type: "object",
        properties: {
          automation_id: { type: "string", description: "要查看详情的定时任务 ID" },
          all: { type: "boolean", description: "true 时列出当前项目全部定时任务；默认 false 仅自己的" },
        },
      },
    },
    {
      name: "supervisor_automation_delete",
      description:
        "删除定时任务（宿主 experimental automation.delete，不可恢复）。仅允许删除当前 supervisor 会话创建的任务；先按当前会话列表确认归属，找不到或不属于当前 supervisor 均拒绝（可先用 supervisor_automation_list 查看）。dry_run=true 仅预览任务信息与将删除提示，不执行删除；执行后重新列表核对是否已不存在并报告剩余自有任务数量。仅在用户明确要求或约定时使用；即使任务已过期也不得自行清理。",
      input: {
        type: "object",
        properties: {
          automation_id: { type: "string", description: "要删除的定时任务 ID（必填）" },
          dry_run: { type: "boolean", description: "true 时只预览不删除，默认 false" },
        },
      },
    },
  ];
}

export async function registerTools(ctx, deps = {}) {
  const handlers = makeHandlers(ctx, deps);
  const definitions = buildToolDefinitions();
  const enabledSet = Array.isArray(deps.enabledToolNames)
    ? new Set(deps.enabledToolNames)
    : new Set(SUPERVISOR_TOOL_NAMES);

  const reasonOf = (name) => {
    const reasonsMap = deps.disabledReasons;
    if (reasonsMap && typeof reasonsMap === "object") {
      const r = reasonsMap[name];
      if (typeof r === "string" && r.trim()) return r.trim();
    }
    const disabledList = Array.isArray(deps.disabled) ? deps.disabled : [];
    for (const item of disabledList) {
      if (typeof item === "string" && item === name) {
        return "当前宿主不支持或配置已禁用";
      }
      if (item && typeof item === "object" && item.name === name) {
        if (typeof item.reason === "string" && item.reason.trim()) return item.reason.trim();
        return "当前宿主不支持或配置已禁用";
      }
    }
    return "当前宿主不支持或配置已禁用";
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
          execute: makeExecutor(ctx, def.name, handlers[def.name]),
        });
      } else {
        const reason = reasonOf(def.name);
        // 禁用工具仍注册隐藏 stub：visibility hook 会把它从模型工具清单移除；
        // 陈旧调用会得到明确禁用原因，不静默失败。
        draft.add({
          name: def.name,
          description: `已禁用：${reason}`,
          input: def.input,
          options,
          execute: makeExecutor(ctx, def.name, async () => {
            throw new Error(reason);
          }),
        });
      }
    }
  });
  return [registration];
}

// supervisor 额外可用的宿主只读文件工具（不开放 shell/edit/write/subagent 等）
export const SUPERVISOR_READONLY_TOOLS = ["read", "glob", "grep"];

/**
 * 按 agent 隔离工具可见性：
 * - 非 supervisor：删除所有 supervisor_* 工具（其他工具如 read/glob/grep/bash 照常保留）
 * - supervisor：保留 supervisor_* 与只读文件工具 read/glob/grep，其余工具删除
 */
export async function registerToolVisibilityHook(ctx, opts = {}) {
  const readonly = new Set(SUPERVISOR_READONLY_TOOLS);
  const enabledSet = Array.isArray(opts?.enabledToolNames) ? new Set(opts.enabledToolNames) : null;
  return ctx.session.hook("context", async (event) => {
    try {
      if (!event || !event.tools || typeof event.tools !== "object") return;
      const isSupervisor = event.agent === "supervisor";
      for (const toolName of Object.keys(event.tools)) {
        const isSupervisorTool = toolName.startsWith("supervisor_");
        if (isSupervisor) {
          const allowedSupervisorTool =
            isSupervisorTool && (!enabledSet || enabledSet.has(toolName));
          if (!allowedSupervisorTool && !readonly.has(toolName)) delete event.tools[toolName];
        } else if (isSupervisorTool) {
          delete event.tools[toolName];
        }
      }
    } catch (err) {
      logError(ctx, "工具可见性过滤失败:", err);
    }
  });
}
