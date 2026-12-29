// 注册 16 个 supervisor_* 工具，并注册按 agent 隔离工具可见性的 context hook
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
  shorten,
  formatTime,
  formatRecentMessages,
  formatSessionList,
  formatStatusDetails,
  formatSessionDetails,
  formatPermissionRequestLines,
  formatPolicyList,
  formatWatchRuleList,
  formatWatchRuleSummary,
  filterOutSupervisorSessions,
} from "./format.js";

export const SUPERVISOR_TOOL_NAMES = [
  "supervisor_list_sessions",
  "supervisor_get_session_status",
  "supervisor_get_session_details",
  "supervisor_read_messages",
  "supervisor_send_message",
  "supervisor_create_session",
  "supervisor_interrupt_session",
  "supervisor_set_subagent_model",
  "supervisor_delete_session",
  "supervisor_watch",
  "supervisor_get_capabilities",
  "supervisor_rename_session",
  "supervisor_list_watches",
  "supervisor_reply_permission",
  "supervisor_automation_create",
  "supervisor_automation_list",
];

export const ALLOWED_WATCH_EVENTS = ["settled", "failed", "interrupted", "permission-waiting"];

export const ALLOWED_DELIVERY = ["queue", "steer"];

export const AUTO_WATCH_EVENTS = ["settled", "failed", "permission-waiting"];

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

  // 自动 watch：无规则则添加默认三事件；已有规则则补齐缺失的默认事件（保留其他事件与周期）；失败不阻断主流程
  // 注意：不改动 interval，因此不调用 watch.syncTimers（避免频繁派发重置其他周期规则）
  async function ensureAutoWatch(supervisorSessionID, targets) {
    const result = { added: [], updated: [], existing: [], failed: [] };
    const canSet = store && typeof store.setWatchRules === "function";
    for (const target of targets) {
      if (!target || target === supervisorSessionID) continue;
      let existingRule = null;
      try {
        if (store && typeof store.getWatch === "function") {
          existingRule = store.getWatch(supervisorSessionID, target);
        } else if (store && typeof store.listWatchesForSupervisor === "function") {
          const rules = store.listWatchesForSupervisor(supervisorSessionID);
          existingRule = Array.isArray(rules)
            ? rules.find((r) => r && r.target_session_id === target) || null
            : null;
        }
      } catch (err) {
        logError(ctx, `检查已有 watch 规则失败 ${target}:`, err);
      }
      if (existingRule) {
        const existingEvents = Array.isArray(existingRule.events) ? existingRule.events : [];
        const merged = [...existingEvents];
        const addedEvents = [];
        for (const ev of AUTO_WATCH_EVENTS) {
          if (!merged.includes(ev)) {
            merged.push(ev);
            addedEvents.push(ev);
          }
        }
        if (addedEvents.length === 0) {
          result.existing.push(target);
          continue;
        }
        if (!canSet) {
          result.failed.push({ target, error: "store.setWatchRules 不可用（无法补齐缺失的默认事件）" });
          continue;
        }
        try {
          await store.setWatchRules(supervisorSessionID, [target], {
            events: merged,
          });
          result.updated.push({ target, events: merged, addedEvents });
        } catch (err) {
          logError(ctx, `补齐已有 watch 规则失败 ${target}:`, err);
          result.failed.push({ target, error: err instanceof Error ? err.message : String(err) });
        }
        continue;
      }
      if (!canSet) {
        result.failed.push({ target, error: "store.setWatchRules 不可用" });
        continue;
      }
      try {
        await store.setWatchRules(supervisorSessionID, [target], {
          events: [...AUTO_WATCH_EVENTS],
        });
        result.added.push(target);
      } catch (err) {
        logError(ctx, `自动开启 watch 失败 ${target}:`, err);
        result.failed.push({ target, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return result;
  }

  function formatAutoWatchLines(autoWatch, result) {
    if (!autoWatch) {
      return [
        '未自动开启 watch（auto_watch=false）。如需等待目标结果，可手动调用 supervisor_watch（如 events=["settled","failed","permission-waiting"]）并结束回合。',
      ];
    }
    const lines = [];
    if (result && result.added.length > 0) {
      lines.push(
        `已自动开启 watch（events=[${AUTO_WATCH_EVENTS.join(", ")}]）：${result.added.join(", ")}；收到通知后请先核实再汇报。`,
      );
    }
    if (result && result.updated.length > 0) {
      for (const u of result.updated) {
        lines.push(
          `已为已有 watch 规则补齐默认事件：${u.target}（新增 ${u.addedEvents.join(", ")}；现 events=[${u.events.join(", ")}]；保留既有周期/其他事件）。`,
        );
      }
    }
    if (result && result.existing.length > 0) {
      lines.push(`已有 watch 规则（保留，无需补齐）：${result.existing.join(", ")}。`);
    }
    if (result && result.failed.length > 0) {
      lines.push(
        `自动开启 watch 失败（不影响主操作）：${result.failed
          .map((f) => `${f.target}: ${f.error}`)
          .join("；")}`,
      );
    }
    if (
      result &&
      result.added.length === 0 &&
      result.updated.length === 0 &&
      result.existing.length === 0 &&
      result.failed.length === 0
    ) {
      lines.push("未添加新的 watch 规则。");
    }
    lines.push("可用 supervisor_list_watches 查看当前监听；需要自定义事件/周期或关闭时用 supervisor_watch。");
    return lines;
  }

  /* 1. supervisor_list_sessions */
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

  /* 2. supervisor_get_session_status */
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
        "如仍需等待结果：通过 send_message/create_session 派发的目标默认已自动 watch（settled/failed/permission-waiting），可结束回合等通知；用 supervisor_list_watches 查看监听；需要自定义/周期时再用 supervisor_watch；不必反复查询。",
      );
    }
    return parts.join("\n\n");
  }

  /* 3. supervisor_get_session_details */
  async function getSessionDetails(input) {
    const id = requiredString(input.session_id, "session_id");
    const details = await state.getSessionDetails(id);
    return formatSessionDetails(details);
  }

  /* 4. supervisor_read_messages */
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

  /* 4. supervisor_send_message */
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

    if (input.auto_watch !== undefined && typeof input.auto_watch !== "boolean") {
      throw new Error("auto_watch 必须是布尔值 true 或 false");
    }
    const autoWatch = input.auto_watch !== false;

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
    const autoWatchResult = autoWatch
      ? await ensureAutoWatch(context.sessionID, successTargets)
      : null;
    return [
      `已向 ${successCount}/${targets.length} 个会话发送消息（不等待执行完成，delivery=${delivery}）：`,
      lines.join("\n"),
      ...formatAutoWatchLines(autoWatch, autoWatchResult),
    ].join("\n");
  }

  /* 5. supervisor_create_session */
  async function createSession(input, context) {
    const title = optionalString(input.title, "title");
    if (title && title.length > 200) {
      throw new Error(`title 过长（${title.length} 字符），最大 200 字符`);
    }
    const directory = optionalString(input.directory, "directory");
    if (input.prompt !== undefined && input.prompt !== null && typeof input.prompt !== "string") {
      throw new Error("prompt 必须是字符串");
    }
    if (input.auto_watch !== undefined && typeof input.auto_watch !== "boolean") {
      throw new Error("auto_watch 必须是布尔值 true 或 false");
    }
    const autoWatch = input.auto_watch !== false;
    const prompt =
      typeof input.prompt === "string" && input.prompt.trim() !== "" ? input.prompt : null;

    let agentName = config.default_agent;
    if (input.agent !== undefined && input.agent !== null && input.agent !== "") {
      if (typeof input.agent !== "string") throw new Error("agent 必须是字符串");
      const trimmedAgent = input.agent.trim();
      if (trimmedAgent) agentName = trimmedAgent;
    }
    if (String(agentName).trim().toLowerCase() === "supervisor") {
      throw new Error(
        "不能通过 supervisor_create_session 创建 agent=supervisor 的会话；supervisor 自身会话由插件自动创建/管理，请使用其他 agent",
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
      modelLine = "- 模型 ID: 未知（无法解析默认模型；可用 supervisor_get_capabilities 查询可用模型 ID 后指定 model）";
    }
    const autoWatchResult = autoWatch
      ? await ensureAutoWatch(context.sessionID, [created.id])
      : null;
    return [
      "已创建会话：",
      `- id: ${created.id}`,
      `- title: ${confirmedTitle ?? created.title ?? "(将由宿主自动命名)"}`,
      `- agent: ${created.agent ?? agentName}`,
      modelLine,
      `- directory: ${created.location?.directory ?? targetDirectory}`,
      `- 初始消息: ${promptStatus}`,
      ...formatAutoWatchLines(autoWatch, autoWatchResult),
    ].join("\n");
  }

  /* 6. supervisor_interrupt_session */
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

  /* supervisor_delete_session */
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
    // 尽力清理本 supervisor 的相关 watch 规则（失败不影响删除结果）
    try {
      if (store && typeof store.removeWatchRules === "function") {
        await store.removeWatchRules(context.sessionID, allIds);
        if (watch && typeof watch.syncTimers === "function") watch.syncTimers(ctx);
      }
    } catch (err) {
      logError(ctx, "清理 watch 规则失败（不影响删除结果）:", err);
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

  /* 7. supervisor_set_subagent_model */
  async function setSubagentModel(input, context) {
    const sessionID = requiredString(input.session_id, "session_id");
    const subagentInput = requiredString(input.subagent, "subagent");
    if (input.model === undefined) {
      throw new Error("必须提供 model：字符串（provider/model 或 provider/model#variant）或 null（清除策略）");
    }

    let agentList = null;
    try {
      agentList = await ctx.agent.list();
    } catch (err) {
      logError(ctx, "读取 agent 列表失败（策略键回退到小写原值）:", err);
    }
    const resolved = resolveAgentKeyFromList(agentList, subagentInput);
    const canonicalKey = resolved.key || subagentInput.trim().toLowerCase();
    if (!canonicalKey) throw new Error("subagent 不能为空");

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

  /* 8. supervisor_watch */
  async function watchTool(input, context) {
    const targets = collectSessionIds(undefined, input.session_ids);
    if (targets.length === 0) throw new Error("session_ids 不能为空（至少指定一个目标会话）");
    if (typeof input.enabled !== "boolean") {
      throw new Error("enabled 必须是布尔值 true 或 false");
    }
    if (targets.includes(context.sessionID)) {
      throw new Error("不能对 supervisor 自身会话开启或关闭 watch");
    }

    let events;
    if (input.events !== undefined && input.events !== null) {
      if (!Array.isArray(input.events)) {
        throw new Error(`events 必须是数组，可选值：${ALLOWED_WATCH_EVENTS.join(", ")}`);
      }
      const normalized = [];
      for (const ev of input.events) {
        if (typeof ev !== "string") {
          throw new Error(`events 中存在非字符串项：${String(ev)}`);
        }
        const trimmed = ev.trim();
        if (!ALLOWED_WATCH_EVENTS.includes(trimmed)) {
          throw new Error(`不支持的 watch 事件 "${ev}"；仅允许：${ALLOWED_WATCH_EVENTS.join(", ")}`);
        }
        if (!normalized.includes(trimmed)) normalized.push(trimmed);
      }
      events = normalized;
    }

    let interval;
    if (input.interval_minutes !== undefined && input.interval_minutes !== null) {
      const n =
        typeof input.interval_minutes === "number"
          ? input.interval_minutes
          : Number(String(input.interval_minutes).trim());
      if (!Number.isFinite(n) || n <= 0) {
        throw new Error("interval_minutes 必须是大于 0 的数字（单位：分钟）");
      }
      interval = n;
    }

    const operationLines = [];
    let watchEnabledWithRules = false;
    if (input.enabled === true) {
      if (!(events && events.length > 0) && interval === undefined) {
        throw new Error(
          "enabled=true 时必须提供非空的 events 或 interval_minutes（>0），否则 watch 不会产生任何通知",
        );
      }
      // 存储已按 location 分 key，规则不再记录 supervisor_directory
      const patch = {};
      if (events !== undefined) patch.events = events;
      if (interval !== undefined) patch.interval_minutes = interval;
      const updated = await store.setWatchRules(context.sessionID, targets, patch);
      watch.syncTimers(ctx);
      watchEnabledWithRules = updated.length > 0;
      operationLines.push(
        `已更新观察规则（目标 ${targets.length} 个）：events=[${(events || updated[0]?.events || []).join(", ") || "（保留/无）"}]，interval=${
          interval !== undefined ? `${interval} 分钟` : updated[0]?.interval_minutes != null ? `${updated[0].interval_minutes} 分钟（保留）` : "（无）"
        }`,
      );
      for (const rule of updated) {
        operationLines.push(formatWatchRuleSummary(rule, (id) => state.peekSession(id)?.title || ""));
      }
    } else {
      const removed = await store.removeWatchRules(context.sessionID, targets);
      watch.syncTimers(ctx);
      watch.clearFlagsForSupervisor(context.sessionID, targets);
      operationLines.push(
        `已关闭观察规则：移除 ${removed.length}/${targets.length} 条目标规则（保留其他 supervisor 与其他规则）`,
      );
    }

    const currentRules = store.listWatchesForSupervisor(context.sessionID);
    const titleOf = (id) => state.peekSession(id)?.title || "";
    const lines = [
      ...operationLines,
      `当前本 supervisor 会话 (${context.sessionID}) 的规则（共 ${currentRules.length} 条）：`,
      formatWatchRuleList(currentRules, titleOf),
    ];
    if (watchEnabledWithRules) {
      lines.push("已开启；可以结束回合等待通知。");
    }
    return lines.join("\n");
  }

  /* 9. supervisor_get_capabilities */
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

    const lines = ["能力信息（supervisor_get_capabilities）：", `- 当前目录: ${directory ?? "未知"}`];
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

  /* 10. supervisor_rename_session */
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

  /* 11. supervisor_list_watches */
  async function listWatches(input, context) {
    if (input.include_status !== undefined && typeof input.include_status !== "boolean") {
      throw new Error("include_status 必须是布尔值 true 或 false");
    }
    const includeStatus = input.include_status !== false;
    const targetFilter = optionalString(input.target_session_id, "target_session_id");
    if (!store || typeof store.listWatchesForSupervisor !== "function") {
      throw new Error("store.listWatchesForSupervisor 不可用，无法列出 watch 规则");
    }
    let rules = store.listWatchesForSupervisor(context.sessionID);
    rules = Array.isArray(rules) ? rules.filter((r) => r && typeof r === "object") : [];
    if (targetFilter) rules = rules.filter((r) => r.target_session_id === targetFilter);

    const lines = [
      `当前本 supervisor 会话 (${context.sessionID}) 的 watch 规则（共 ${rules.length} 条${
        targetFilter ? `，仅目标 ${targetFilter}` : ""
      }）：`,
    ];
    if (rules.length === 0) {
      lines.push("（当前没有 watch 规则）");
      return lines.join("\n");
    }
    for (const rule of rules) {
      const target = rule.target_session_id;
      const cachedTitle = state.peekSession?.(target)?.title || "";
      const events =
        Array.isArray(rule.events) && rule.events.length > 0 ? rule.events.join(", ") : "（无）";
      const interval = rule.interval_minutes != null ? `${rule.interval_minutes} 分钟` : "（无）";
      lines.push(
        `- 目标 ${cachedTitle ? `${cachedTitle} (${target})` : target}: events=[${events}] | interval=${interval} | updated_at=${rule.updated_at ?? "-"}`,
      );
      if (!includeStatus) continue;
      try {
        const details = await state.getStatusDetails(target, {
          includeOutput: false,
          includeDescendants: false,
        });
        const pendingCount =
          details.pendingPermissionCount ??
          (Array.isArray(details.pendingPermissions) ? details.pendingPermissions.length : 0);
        const settledText =
          details.settled === true ? "true" : details.settled === false ? "false" : "unknown";
        lines.push(
          `  状态: state=${details.state ?? "unknown"} | outcome=${details.outcome ?? "-"} | settled=${settledText} | 权限等待=${pendingCount} | 最近活动=${formatTime(details.updatedAt)}`,
        );
      } catch (err) {
        lines.push(`  状态读取失败：${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return lines.join("\n");
  }

  /* 12. supervisor_reply_permission */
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
      "提示：automation 为 experimental 能力（仅用户明确要求时创建）；如需管理/清理请在宿主 OpenCode 设置中处理。",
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
    supervisor_list_sessions: listSessions,
    supervisor_get_session_status: getSessionStatus,
    supervisor_get_session_details: getSessionDetails,
    supervisor_read_messages: readMessages,
    supervisor_send_message: sendMessage,
    supervisor_create_session: createSession,
    supervisor_interrupt_session: interruptSession,
    supervisor_set_subagent_model: setSubagentModel,
    supervisor_delete_session: deleteSession,
    supervisor_watch: watchTool,
    supervisor_get_capabilities: getCapabilities,
    supervisor_rename_session: renameSession,
    supervisor_list_watches: listWatches,
    supervisor_reply_permission: replyPermission,
    supervisor_automation_create: automationCreate,
    supervisor_automation_list: automationList,
  };
}

/* -------------------------------------------------------------------------- */
/* 工具描述与 JSON Schema                                                      */
/* -------------------------------------------------------------------------- */

function buildToolDefinitions() {
  return [
    {
      name: "supervisor_list_sessions",
      description:
        "列出会话（默认当前项目目录下的顶层会话）。会自动忽略所有 agent 为 supervisor 的会话（不列出其他 supervisor，也不列出你自己），并在输出中注明忽略数量。可按 directory/project 跨项目查询；filter 对 id/title/agent/directory/projectName/projectID 做不区分大小写的子串过滤；include_children=true 时包含子会话；limit 默认 20、最大 100。每个会话简洁显示状态/outcome/标题/ID/agent/模型（缺省时用 agent 或全局默认兜底并标注默认，不显示未指定）/项目名称 (projectID)/目录/更新时间（不替代 supervisor_get_session_details）。如无必要不要反复全量列举。",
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
      name: "supervisor_get_session_status",
      description:
        "查询一个或多个会话的当前状态快照：状态（running/idle/interrupted/failed/permission-waiting/unknown）、outcome、settled（输出就绪候选信号）、权限等待、活跃子会话、最近活动时间，以及默认返回最后 assistant 输出摘要（约 500 字符，全文用 supervisor_read_messages）。若目标仍在运行且需要等待结果：通过 supervisor_send_message/create_session 派发的目标已默认自动 watch（settled/failed/permission-waiting），可直接告知用户并结束回合等待通知；需要自定义事件/周期时再用 supervisor_watch；不必反复查询。",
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
      name: "supervisor_get_session_details",
      description:
        "返回单个会话的详细信息：标题/ID、状态/outcome/settled、所属项目（projectName 与 projectID）、所属工作区/会话路径/项目目录、父会话、agent、模型 ID 与来源及上下文限制（模型名仅附加信息；缺省模型显示解析后的默认模型并标注来源，解析不到才显示未知）、失败/中断原因（对应状态时）、待处理权限请求摘要、会话累计 tokens（input/output/reasoning/cache_read/cache_write/total）与 cost、缓存命中率、最近一次模型调用 tokens/cost、基于最近一次调用的上下文占用估算、子会话数量等；数据不可用时标注未知。需要查看元数据/项目归属/用量分析（而非只查状态）时使用；聊天内容仍用 supervisor_read_messages。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标会话 ID（必填，单个）" },
        },
      },
    },
    {
      name: "supervisor_read_messages",
      description:
        "读取指定会话的当前消息快照。last_assistant_only=true 时只返回最后一条 assistant 文本输出全文（最长 12000 字符）；否则返回最后 limit 条消息（默认 10，最大 50），按角色标注 user/synthetic/assistant/idle，assistant 只取文本并简要显示 [tool: name]。等待运行中的会话完成时：派发/新建已默认自动 watch，可结束回合等待通知；需要自定义事件/周期时用 supervisor_watch；不要循环读取。",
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
      name: "supervisor_send_message",
      description:
        "向一个或多个托管会话发送消息作为分派/追问/催办。插件会自动添加 `[SUPERVISOR MESSAGE]` 信封；`message` 只传正文，不要自行包含 `[SUPERVISOR MESSAGE]`、`From:` 或 `---` 信封头。delivery 控制投递时机：queue（默认）等目标当前工作完成后按序处理，适用于常规分派/追问；steer 在目标下一次模型调用前插入（即使正在工作），适用于紧急引导/纠偏。立即返回，不等待目标执行完成。auto_watch 默认 true：成功发送后自动为目标添加 watch 规则（events=[settled, failed, permission-waiting]）；目标已有规则时补齐缺失的默认事件（保留其他事件与既有周期），收到通知再核实汇报；auto_watch=false 时不添加（需要时手动用 supervisor_watch / 用 supervisor_list_watches 查看）。interrupt=true 时先中断目标会话再发送。不能发送给 supervisor 自身会话。",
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
          auto_watch: {
            type: "boolean",
            description: "是否在成功发送后自动添加/补齐 watch 规则（默认 true；已有规则补齐缺失默认事件，保留其他事件与周期；false 不添加）",
          },
        },
      },
    },
    {
      name: "supervisor_create_session",
      description:
        "在指定目录新建一个顶层托管会话（默认 agent 来自配置，初始为 orchestrator；不指定 model 时继承该 agent 的默认模型，可能解析为 agent 默认或全局默认模型）。指定 model 前可先用 supervisor_get_capabilities 查准确的 provider/model#variant。title 可选（trim 非空，≤200 字符）：传入时创建即带标题并回读确认（不符则 update 修正，失败会报错且不发送初始消息），并注册固定标题避免宿主自动命名模型调用；不传 title 时保持 OpenCode 默认自动取名。可同时提供 prompt，标题确认后用来源信封发送初始消息（delivery=queue）。auto_watch 默认 true：创建成功后自动为新会话添加 watch 规则（events=[settled, failed, permission-waiting]；已有规则则补齐缺失默认事件，保留其他事件与周期）；auto_watch=false 时不添加。返回新会话的 id/title/agent/模型 ID（含来源）/directory 与自动 watch 状态；收到通知核实后再汇总。",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "会话标题" },
          prompt: { type: "string", description: "创建后发送的初始消息" },
          agent: { type: "string", description: "会话使用的 agent（默认配置的 default_agent）" },
          model: { type: "string", description: "模型覆盖：provider/model 或 provider/model#variant" },
          directory: { type: "string", description: "会话所在目录（默认当前 ctx.location.directory）" },
          auto_watch: {
            type: "boolean",
            description: "创建成功后是否自动添加 watch 规则（默认 true；false 不添加）",
          },
        },
      },
    },
    {
      name: "supervisor_interrupt_session",
      description:
        "中断指定会话（含其当前执行/后台任务）。仅在确需停止当前执行时使用；不能中断 supervisor 自身会话。返回是否请求中断及当前状态。中断后如需等后续结果，可用 supervisor_watch 观察，无需立即轮询。",
      input: {
        type: "object",
        properties: {
          session_id: { type: "string", description: "目标会话 ID（必填）" },
        },
      },
    },
    {
      name: "supervisor_set_subagent_model",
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
      name: "supervisor_delete_session",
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
      name: "supervisor_watch",
      description:
        "按需开启或关闭对指定托管会话的观察：events 可选 settled/failed/interrupted/permission-waiting；interval_minutes（>0）开启周期反馈。supervisor_send_message 与 supervisor_create_session 默认已自动添加 watch（settled/failed/permission-waiting），一般无需再手动开启；本工具用于自定义事件/周期、覆盖默认事件或关闭。可用 supervisor_list_watches 查看当前规则与目标状态。需要等已派发任务时可确认 events=[\"settled\",\"failed\"]，开启后简短告知用户，完成或不再需要时关闭。开启后插件会向当前 supervisor 会话注入内部通知消息；enabled=false 时移除这些目标在当前 supervisor 名下的规则。",
      input: {
        type: "object",
        properties: {
          session_ids: {
            type: "array",
            items: { type: "string" },
            description: "目标会话 ID 列表（必填）",
          },
          enabled: { type: "boolean", description: "true 开启/更新；false 关闭并移除规则（必填）" },
          events: {
            type: "array",
            items: { type: "string", enum: ALLOWED_WATCH_EVENTS },
            description: "订阅事件：settled / failed / interrupted / permission-waiting",
          },
          interval_minutes: { type: "number", description: "周期反馈间隔（分钟，>0）" },
        },
      },
    },
    {
      name: "supervisor_get_capabilities",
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
      name: "supervisor_rename_session",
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
      name: "supervisor_list_watches",
      description:
        "列出当前 supervisor 会话名下的所有 watch 规则（目标标题/ID、events、interval、updated_at）；include_status=true（默认）时附带每个目标的当前状态（state/outcome/settled/权限等待数/最近活动，单个失败则显示读取失败原因）。可用 target_session_id 只查看某个目标。",
      input: {
        type: "object",
        properties: {
          include_status: { type: "boolean", description: "是否附带目标当前状态，默认 true" },
          target_session_id: { type: "string", description: "只查看指定目标会话的规则" },
        },
      },
    },
    {
      name: "supervisor_reply_permission",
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
  ];
}

export async function registerTools(ctx, deps) {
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
        execute: makeExecutor(ctx, def.name, handler),
      });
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
export async function registerToolVisibilityHook(ctx) {
  const readonly = new Set(SUPERVISOR_READONLY_TOOLS);
  return ctx.session.hook("context", async (event) => {
    try {
      if (!event || !event.tools || typeof event.tools !== "object") return;
      const isSupervisor = event.agent === "supervisor";
      for (const toolName of Object.keys(event.tools)) {
        const isSupervisorTool = toolName.startsWith("supervisor_");
        if (isSupervisor) {
          if (!isSupervisorTool && !readonly.has(toolName)) delete event.tools[toolName];
        } else if (isSupervisorTool) {
          delete event.tools[toolName];
        }
      }
    } catch (err) {
      logError(ctx, "工具可见性过滤失败:", err);
    }
  });
}
