// 注册 11 个 supervisor_* 工具，并注册按 agent 隔离工具可见性的 context hook
import {
  logError,
  isNonEmptyString,
  normalizeSessionList,
  normalizeMessages,
  normalizeModelRef,
  normalizeModelEntries,
  parseModel,
  formatModel,
  formatModelList,
  findModelInfo,
  resolveAgentKeyFromList,
  buildSupervisorEnvelope,
  findLastAssistantText,
  shorten,
  formatRecentMessages,
  formatSessionList,
  formatStatusDetails,
  formatSessionDetails,
  formatPolicyList,
  formatWatchRuleList,
  formatWatchRuleSummary,
  filterOutSupervisorSessions,
} from "./format.js";

export const SUPERVISOR_TOOL_NAMES = [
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
  "supervisor_watch",
];

export const ALLOWED_WATCH_EVENTS = ["settled", "failed", "interrupted", "permission-waiting"];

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

  /* 0. supervisor_list_models */
  async function listModels(input) {
    const directory = optionalString(input.directory, "directory") || ctx.location?.directory || null;
    const provider = optionalString(input.provider, "provider");
    const filter = optionalString(input.filter, "filter");
    const includeVariants = input.include_variants !== false;
    const includeDisabled = input.include_disabled === true;

    if (!ctx.model || typeof ctx.model.list !== "function") {
      throw new Error("宿主未提供 ctx.model.list，无法列出可用模型");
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
        if (entries.length > 0) {
          return formatModelList({
            entries,
            directory,
            provider,
            filter,
            includeVariants,
            includeDisabled,
          });
        }
        lastEntries = entries;
      } catch (err) {
        lastError = err;
        logError(ctx, `读取模型列表失败${arg ? `（${arg.location?.directory}）` : "（全局）"}:`, err);
      }
    }
    if (!sawResponse && lastError) {
      throw new Error(`读取模型列表失败：${lastError instanceof Error ? lastError.message : String(lastError)}`);
    }
    return formatModelList({
      entries: lastEntries,
      directory,
      provider,
      filter,
      includeVariants,
      includeDisabled,
    });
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

    if (filter) {
      const f = filter.toLowerCase();
      sessions = sessions.filter((s) => {
        if (!s) return false;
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
      parts.push("如仍需等待结果，推荐开启 supervisor_watch 并结束回合，而不是反复查询。");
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
      if (!text) return `会话 ${title} (${id}) 暂无 assistant 文本输出。`;
      return `会话 ${title} (${id}) 最后 assistant 输出（共 ${text.length} 字符）：\n${shorten(text, 12000)}`;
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

    const envelope = buildSupervisorEnvelope(message);
    const results = [];
    let successCount = 0;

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
          delivery: "queue",
          metadata: {
            source: "opencode-simple-supervisor",
            supervisorSessionID: context.sessionID,
            kind: "dispatch",
          },
        });
        successCount += 1;
        const title = targetInfo?.title || "(无标题)";
        let suffix = "";
        if (input.interrupt === true) {
          suffix = interrupted ? "（已先请求中断）" : "（目标当前未运行，无需中断）";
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
    return [
      `已向 ${successCount}/${targets.length} 个会话发送消息（不等待执行完成）：`,
      lines.join("\n"),
      "如需等待目标完成，推荐调用 supervisor_watch（如 settled/failed）并结束回合；结果就绪会自动唤醒你。",
    ].join("\n");
  }

  /* 5. supervisor_create_session */
  async function createSession(input, context) {
    const title = optionalString(input.title, "title");
    const directory = optionalString(input.directory, "directory");
    if (input.prompt !== undefined && input.prompt !== null && typeof input.prompt !== "string") {
      throw new Error("prompt 必须是字符串");
    }
    const prompt =
      typeof input.prompt === "string" && input.prompt.trim() !== "" ? input.prompt : null;

    let agentName = config.default_agent;
    if (input.agent !== undefined && input.agent !== null && input.agent !== "") {
      if (typeof input.agent !== "string") throw new Error("agent 必须是字符串");
      const trimmedAgent = input.agent.trim();
      if (trimmedAgent) agentName = trimmedAgent;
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
      title: created.title ?? title,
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
      modelLine = "- 模型 ID: 未知（无法解析默认模型；可用 supervisor_list_models 查询可用模型 ID 后指定 model）";
    }
    return [
      "已创建会话：",
      `- id: ${created.id}`,
      `- title: ${created.title ?? title ?? "(无标题)"}`,
      `- agent: ${created.agent ?? agentName}`,
      modelLine,
      `- directory: ${created.location?.directory ?? targetDirectory}`,
      `- 初始消息: ${promptStatus}`,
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
    if (context.agent !== "supervisor") {
      throw new Error("仅 supervisor agent 可设置子代理模型策略");
    }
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
      // 记录规则所属 location（优先 ToolContext.directory，其次插件 ctx.location.directory）
      const supervisorDirectory =
        (typeof context?.directory === "string" && context.directory.trim()) ||
        (typeof ctx.location?.directory === "string" && ctx.location.directory.trim()) ||
        null;
      const patch = { supervisor_directory: supervisorDirectory };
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
    supervisor_watch: watchTool,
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
        "列出会话（默认当前项目目录下的顶层会话）。会自动忽略所有 agent 为 supervisor 的会话（不列出其他 supervisor，也不列出你自己），并在输出中注明忽略数量。可按 directory/project 跨项目查询；filter 对 id/title/agent/directory 做不区分大小写的子串过滤；include_children=true 时包含子会话；limit 默认 20、最大 100。返回每个会话的状态、标题、ID、agent、model、目录与更新时间。如无必要不要反复全量列举。",
      input: {
        type: "object",
        properties: {
          directory: { type: "string", description: "目标目录（默认当前 ctx.location.directory）" },
          project: { type: "string", description: "项目 ID（跨项目查询用）" },
          filter: { type: "string", description: "对 id/title/agent/directory 的子串过滤（不区分大小写）" },
          include_children: { type: "boolean", description: "是否包含子会话，默认 false（仅顶层会话）" },
          limit: { type: "number", description: "返回数量上限，默认 20，最大 100" },
        },
      },
    },
    {
      name: "supervisor_list_models",
      description:
        "列出可用模型及其变体，用于在 supervisor_create_session(model=...) 或 supervisor_set_subagent_model 前获取准确的 `provider/model` 或 `provider/model#variant` 写法。支持 directory（默认当前目录）、provider（按 providerID 精确/不区分大小写过滤）、filter（对 provider/model 与名称做不区分大小写子串过滤）、include_variants（默认 true）、include_disabled（默认 false，隐藏的禁用模型会在末尾注明数量）。",
      input: {
        type: "object",
        properties: {
          directory: { type: "string", description: "模型列表所在目录（默认 ctx.location.directory）" },
          provider: { type: "string", description: "按 providerID 过滤（精确、不区分大小写）" },
          filter: { type: "string", description: "对 provider/model 与名称做不区分大小写子串过滤" },
          include_variants: { type: "boolean", description: "是否显示变体（默认 true）" },
          include_disabled: { type: "boolean", description: "是否包含禁用模型（默认 false）" },
        },
      },
    },
    {
      name: "supervisor_get_session_status",
      description:
        "查询一个或多个会话的当前状态快照：状态（running/idle/interrupted/failed/permission-waiting/unknown）、outcome、settled（输出就绪候选信号）、权限等待、活跃子会话、最近活动时间，以及默认返回最后 assistant 输出摘要（约 500 字符，全文用 supervisor_read_messages）。若目标仍在运行且需要等待结果，推荐调用 supervisor_watch(events=[\"settled\",\"failed\"]) 并结束回合等待通知，不必反复查询。",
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
        "返回单个会话的详细信息：状态/outcome/settled、agent、模型 ID 与模型上下文限制（模型名仅附加信息，另标注模型 ID 来源）、会话累计 tokens（input/output/reasoning/cache_read/cache_write/total）与 cost、缓存命中率、最近一次模型调用 tokens/cost、基于最近一次调用的上下文占用估算、子会话数量等；数据不可用时标注未知。需要深入用量分析（而非只查状态）时使用；聊天内容仍用 supervisor_read_messages。",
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
        "读取指定会话的当前消息快照。last_assistant_only=true 时只返回最后一条 assistant 文本输出全文（最长 12000 字符）；否则返回最后 limit 条消息（默认 10，最大 50），按角色标注 user/synthetic/assistant/idle，assistant 只取文本并简要显示 [tool: name]。等待运行中的会话完成时，推荐用 supervisor_watch 并结束回合等待通知，而不是循环读取。",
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
        "向一个或多个托管会话发送消息作为分派/追问/催办。插件会自动添加 `[SUPERVISOR MESSAGE]` 信封；`message` 只传正文，不要自行包含 `[SUPERVISOR MESSAGE]`、`From:` 或 `---` 信封头。立即返回，不等待目标执行完成；如需等结果，推荐随后开启 supervisor_watch 观察 settled/failed 并结束回合，等通知再汇总。interrupt=true 时先中断目标会话再发送。不能发送给 supervisor 自身会话。",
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
        },
      },
    },
    {
      name: "supervisor_create_session",
      description:
        "在指定目录新建一个顶层托管会话（默认 agent 来自配置，初始为 orchestrator；不指定 model 时继承该 agent 的默认模型，可能解析为 agent 默认或全局默认模型）。指定 model 前可先用 supervisor_list_models 查准确的 provider/model#variant。可同时提供 prompt，创建后用来源信封发送初始消息。返回新会话的 id/title/agent/模型 ID（含来源）/directory。如需等待新会话完成，推荐用 supervisor_watch 观察并在通知后再汇总。",
      input: {
        type: "object",
        properties: {
          title: { type: "string", description: "会话标题" },
          prompt: { type: "string", description: "创建后发送的初始消息" },
          agent: { type: "string", description: "会话使用的 agent（默认配置的 default_agent）" },
          model: { type: "string", description: "模型覆盖：provider/model 或 provider/model#variant" },
          directory: { type: "string", description: "会话所在目录（默认当前 ctx.location.directory）" },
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
        "按需开启或关闭对指定托管会话的观察：events 可选 settled/failed/interrupted/permission-waiting；interval_minutes（>0）开启周期反馈。watch 不会自动启用；由你自行决定目标/事件/周期。等待已派发任务时推荐 events=[\"settled\",\"failed\"]，开启后简短告知用户，完成或不再需要时关闭。开启后插件会向当前 supervisor 会话注入内部通知消息；enabled=false 时移除这些目标在当前 supervisor 名下的规则。",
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
