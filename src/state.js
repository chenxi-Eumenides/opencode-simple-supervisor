// 会话状态聚合：订阅事件流、维护运行状态/权限请求/outcome/后台任务缓存，
// 并提供 determineState（状态推导）与 isSettled（“输出就绪”判定）。
import {
  log,
  logError,
  normalizeSessionList,
  normalizeMessages,
  normalizeAgentList,
  normalizeModelRef,
  extractAssistantText,
  findLastAssistantText,
  findLatestAssistantModel,
  findLatestAssistantError,
  formatErrorReason,
  summarizeTokenUsage,
  findLatestAssistantUsage,
  findModelInfo,
  getPermissionRequestId,
  shorten,
} from "./format.js";

const MAX_DESCENDANT_DEPTH = 5;
const OUTPUT_PREVIEW_CHARS = 500;
const MAX_FIXED_TITLE_WRITE_ATTEMPTS = 3;

/**
 * 判断 session.time 是否表示“当前仍在运行”。
 * 注意：OpenCode 的 time.busy 是“最近一次开始忙”的时间戳，完成后仍会保留；
 * 只有 busy 存在且（idle 不存在/为空/falsy，或 busy > idle）时才表示仍在运行。
 * 时间戳可能是数字、字符串或可转数字的对象；无法转换成数字时保守视为 busy。
 */
export function isTimeBusy(time) {
  if (!time || typeof time !== "object") return false;
  const busyRaw = time.busy;
  if (busyRaw == null || busyRaw === false) return false;
  const busyNum = Number(busyRaw);
  if (Number.isNaN(busyNum)) return true;
  const idleRaw = time.idle;
  if (idleRaw == null || idleRaw === false) return true;
  const idleNum = Number(idleRaw);
  // idle 为 0 / 空串 / NaN 等 falsy 值按“不存在”处理
  if (!idleNum || Number.isNaN(idleNum)) return true;
  return busyNum > idleNum;
}

/**
 * 纯逻辑状态推导（便于单元测试）。
 * 优先级：permission-waiting > running > failed > interrupted > idle > unknown
 * isTimeBusy(info.time) 为 true 时视为 running（快照校正）。
 */
export function computeDerivedState({ running = false, permissionWaiting = false, outcome = null, info = null } = {}) {
  const busy = isTimeBusy(info?.time);
  const finalOutcome = outcome ?? info?.outcome ?? null;
  let state;
  if (permissionWaiting) state = "permission-waiting";
  else if (running || busy) state = "running";
  else if (finalOutcome === "failed") state = "failed";
  else if (finalOutcome === "interrupted") state = "interrupted";
  else if (finalOutcome === "succeeded") state = "idle";
  else if (info) state = "idle";
  else state = "unknown";
  return { state, outcome: finalOutcome };
}

export const SUPERVISOR_TITLE_SUFFIX = "supervisor";
const titleFixInFlight = new Set();

/**
 * 从目录路径取项目名（basename）：同时支持 / 与 \ 分隔符，忽略末尾斜杠与空段。
 * 根路径/空值/纯盘符根（如 C:\）返回 ""。
 */
export function getProjectNameFromDirectory(directory) {
  if (typeof directory !== "string") return "";
  const trimmed = directory.trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/[\\/]+/).filter((seg) => seg.length > 0);
  if (parts.length === 0) return "";
  // Windows 盘符根（C:\ 或 C:/）没有项目名
  if (parts.length === 1 && /^[A-Za-z]:$/.test(parts[0])) return "";
  return parts[parts.length - 1];
}

/**
 * 解析 supervisor 会话对应项目名：
 * 会话 location.directory（或测试对象的 directory）的目录名 >
 * ctx.location.project.directory 的目录名 > ctx.location.directory 的目录名 > ""。
 */
export function resolveSupervisorProjectName(ctx, info) {
  const candidates = [
    info?.location?.directory,
    info?.directory,
    ctx?.location?.project?.directory,
    ctx?.location?.directory,
  ];
  for (const dir of candidates) {
    const name = getProjectNameFromDirectory(dir);
    if (name) return name;
  }
  return "";
}

/**
 * supervisor 会话标题：`<项目名> supervisor`；无项目名时回退为 `supervisor`。
 */
export function buildSupervisorSessionTitle(ctx, info) {
  const projectName = resolveSupervisorProjectName(ctx, info);
  return projectName ? `${projectName} ${SUPERVISOR_TITLE_SUFFIX}` : SUPERVISOR_TITLE_SUFFIX;
}

/**
 * 描述会话所属项目/工作区/路径（供状态与详情输出）：
 * - projectID: info.projectID > ctx.location.project.id
 * - workspace: info.location.directory > ctx.location.directory
 * - projectDirectory: 会话与当前 ctx 属于同一 projectID 时取 ctx 项目目录，否则取 workspace
 * - projectName: projectDirectory 的目录名
 * - sessionPath: workspace + subpath（去前导斜杠）
 */
export function describeProject(ctx, info) {
  const ctxLocation = ctx?.location && typeof ctx.location === "object" ? ctx.location : {};
  const ctxProject =
    ctxLocation.project && typeof ctxLocation.project === "object" ? ctxLocation.project : null;
  const projectID = info?.projectID ?? ctxProject?.id ?? null;
  const workspace = info?.location?.directory ?? ctxLocation.directory ?? null;
  const subpath = info?.subpath ?? null;
  const sameProject =
    info?.projectID != null && ctxProject?.id != null && info.projectID === ctxProject.id;
  const projectDirectory = sameProject
    ? ctxProject.directory || ctxProject.canonical || workspace
    : workspace;
  const projectName = getProjectNameFromDirectory(projectDirectory) || null;
  let sessionPath = null;
  if (typeof workspace === "string" && workspace.trim() !== "") {
    const cleanSubpath = typeof subpath === "string" ? subpath.replace(/^\/+/, "") : "";
    sessionPath = cleanSubpath ? `${workspace}/${cleanSubpath}` : workspace;
  }
  return { projectID, projectName, projectDirectory, workspace, subpath, sessionPath };
}

/**
 * 将持续 supervisor 会话的标题固定为 `<项目名> supervisor`（无项目名时为 `supervisor`）。
 * sessionIdOrInfo 可以是会话 ID（需 options.agent === "supervisor"）或含 { id/sessionID, agent, title, location } 的会话信息对象。
 * options.title 可显式指定目标标题；否则按 info（缺失时回退 ctx.location）计算。
 * 使用模块级 in-flight Set 防止并发/事件循环重复调用；失败记录错误并返回 false，不抛出。
 */
export async function ensureSupervisorTitle(ctx, sessionIdOrInfo, options = {}) {
  const info = sessionIdOrInfo && typeof sessionIdOrInfo === "object" ? sessionIdOrInfo : null;
  const sessionID =
    typeof sessionIdOrInfo === "string" ? sessionIdOrInfo : info?.id || info?.sessionID || null;
  if (!sessionID) return false;
  const agent = info ? info.agent ?? options.agent ?? null : options.agent ?? null;
  if (agent !== "supervisor") return false;
  const targetTitle =
    typeof options.title === "string" && options.title
      ? options.title
      : buildSupervisorSessionTitle(ctx, info);
  if (info && info.title === targetTitle) return false;
  if (titleFixInFlight.has(sessionID)) return false;
  if (!ctx?.session || typeof ctx.session.update !== "function") {
    logError(ctx, `固定 supervisor 会话标题失败 ${sessionID}: ctx.session.update 不可用`);
    return false;
  }
  titleFixInFlight.add(sessionID);
  try {
    await ctx.session.update({ sessionID, title: targetTitle });
    if (info) info.title = targetTitle;
    return true;
  } catch (err) {
    logError(ctx, `固定 supervisor 会话标题失败 ${sessionID}:`, err);
    return false;
  } finally {
    titleFixInFlight.delete(sessionID);
  }
}

export function createStateTracker(ctx, _options = {}) {
  let watchManager = null;

  // 运行时状态
  const running = new Set(); // sessionID
  const pendingPermissions = new Map(); // permissionID -> { id, sessionID, action, resources, save, metadata, source, message, askedAt }
  const pendingForms = new Map(); // formID（String）-> { id, sessionID, title, fields, metadata, createdAt, ... }
  const outcomes = new Map(); // sessionID -> "succeeded" | "failed" | "interrupted"
  const sessions = new Map(); // sessionID -> 缓存的会话信息
  const children = new Map(); // parentID -> Set<childID>（来自事件缓存）
  const jobs = new Map(); // jobID -> { id, sessionID, kind, status, childSessionID, title, command }（仅保存 running）
  const shells = new Map(); // shellID -> sessionID（仅保存 running）
  const inbox = new Map(); // inboxID -> { sessionID, delivery?, kind? }（未投递/未取消的 inbox 消息）
  const lastErrors = new Map(); // sessionID -> string（最近一次失败原因）
  const lastInterruptReasons = new Map(); // sessionID -> string（最近一次中断原因）
  const syntheticPending = new Set(); // 收到 session.synthetic 后等待新一轮执行（避免瞬时 settled）
  const fixedTitles = new Map(); // sessionID -> string（create_session(title) 期间防自动改名的固定标题）
  const fixedTitleWriteAttempts = new Map(); // sessionID -> 写回尝试次数（上限 3 次，防死循环）
  const fixedTitleUpdateInFlight = new Set(); // sessionID：正在写回固定标题（防抖/防循环）
  const supervisorIds = new Set(); // 已知的 supervisor agent 会话 ID（用于固定标题）

  let stopped = false;
  let started = false;
  let activeIterator = null;
  let loopPromise = null;
  const ignoredEventTypes = new Set();

  /* ----------------------------- 基础辅助 ------------------------------ */

  function addChild(parentID, childID) {
    if (!parentID || !childID) return;
    let set = children.get(parentID);
    if (!set) {
      set = new Set();
      children.set(parentID, set);
    }
    set.add(childID);
  }

  function removeChild(parentID, childID) {
    const set = children.get(parentID);
    if (set) {
      set.delete(childID);
      if (set.size === 0) children.delete(parentID);
    }
  }

  function hasPendingPermissions(sessionID) {
    for (const record of pendingPermissions.values()) {
      if (record.sessionID === sessionID) return true;
    }
    return false;
  }

  function pendingPermissionCount(sessionID) {
    let count = 0;
    for (const record of pendingPermissions.values()) {
      if (record.sessionID === sessionID) count += 1;
    }
    return count;
  }

  function clearPermissionsForSession(sessionID) {
    for (const [pid, record] of Array.from(pendingPermissions.entries())) {
      if (record.sessionID === sessionID) pendingPermissions.delete(pid);
    }
  }

  function getPendingPermissionIds(sessionID) {
    const ids = [];
    for (const [pid, record] of pendingPermissions.entries()) {
      if (record.sessionID === sessionID) ids.push(pid);
    }
    return ids;
  }

  function getPendingPermissions(sessionID) {
    const out = [];
    for (const record of pendingPermissions.values()) {
      if (sessionID == null || record.sessionID === sessionID) out.push(record);
    }
    return out;
  }

  function getPendingPermission(requestID) {
    if (requestID == null) return null;
    return pendingPermissions.get(String(requestID)) || pendingPermissions.get(requestID) || null;
  }

  function clearPendingPermission(requestID) {
    if (requestID == null) return false;
    return pendingPermissions.delete(String(requestID)) || pendingPermissions.delete(requestID);
  }

  function normalizePermissionResources(value) {
    if (Array.isArray(value)) return value.filter((item) => item != null);
    if (value == null) return [];
    return [value];
  }

  // 从 permission.list 结果解析记录列表（支持数组 / {data} / {items}）；无法解析返回 null
  function normalizePermissionList(result) {
    if (Array.isArray(result)) return result;
    if (result && typeof result === "object") {
      if (Array.isArray(result.data)) return result.data;
      if (Array.isArray(result.items)) return result.items;
    }
    return null;
  }

  async function refreshPendingPermissions(sessionID) {
    if (!sessionID) return;
    if (!ctx?.permission || typeof ctx.permission.list !== "function") return;
    let result;
    try {
      result = await ctx.permission.list({ sessionID });
    } catch (err) {
      log(ctx, `刷新待处理权限失败 ${sessionID}:`, err?.message || err);
      return;
    }
    const items = normalizePermissionList(result);
    if (items == null) return; // 返回形状不可解析时保持现有记录
    const seen = new Set();
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const sid = item.sessionID || item.sessionId || sessionID;
      const id = getPermissionRequestId(null, item, sid);
      if (!id) continue;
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
        askedAt: prev?.askedAt ?? item.askedAt ?? Date.now(),
      });
    }
    // 移除该会话中已不在宿主列表里的记录（已回复/过期）
    for (const [rid, record] of Array.from(pendingPermissions.entries())) {
      if (record.sessionID === sessionID && !seen.has(rid)) pendingPermissions.delete(rid);
    }
  }

  function hasRunningJobFor(sessionID) {
    for (const job of jobs.values()) {
      if (job.sessionID === sessionID || job.childSessionID === sessionID) return true;
    }
    return false;
  }

  function hasRunningShell(sessionID) {
    for (const sid of shells.values()) {
      if (sid === sessionID) return true;
    }
    return false;
  }

  function hasPendingInbox(sessionID) {
    for (const item of inbox.values()) {
      if (item.sessionID === sessionID) return true;
    }
    return false;
  }

  function pendingInboxCount(sessionID) {
    let count = 0;
    for (const item of inbox.values()) {
      if (item.sessionID === sessionID) count += 1;
    }
    return count;
  }

  /* ----------------------------- 待回答表单（Form） ----------------------------- */

  // 解析 form.list 返回：兼容数组、{data:[...]}、{items:[...]}、{data:{...单个}} 等；无法解析返回 null
  function normalizeFormList(result) {
    if (Array.isArray(result)) return result;
    if (!result || typeof result !== "object") return null;
    if (Array.isArray(result.data)) return result.data;
    if (Array.isArray(result.items)) return result.items;
    if (Array.isArray(result.forms)) return result.forms;
    if (result.data && typeof result.data === "object") {
      const dataObj = result.data;
      if (Array.isArray(dataObj.forms)) return dataObj.forms;
      if (Array.isArray(dataObj.items)) return dataObj.items;
      if (Array.isArray(dataObj.entries)) return dataObj.entries;
      if (dataObj.id != null || dataObj.formID != null) return [dataObj];
    }
    if (result.id != null || result.formID != null) return [result];
    return null;
  }

  // 规范化为内部表单记录：{ id, sessionID, title, fields, metadata, createdAt, ... }
  function normalizeFormRecord(raw, fallbackSessionID = null, prev = null) {
    if (!raw || typeof raw !== "object") return null;
    const formObj = raw.form && typeof raw.form === "object" ? raw.form : raw;
    const rawId = formObj.id ?? formObj.formID ?? raw.formID ?? null;
    if (rawId == null || String(rawId).trim() === "") return null;
    const sessionID =
      formObj.sessionID ||
      formObj.sessionId ||
      raw.sessionID ||
      raw.sessionId ||
      fallbackSessionID ||
      prev?.sessionID ||
      null;
    if (!sessionID) return null;
    return {
      ...(prev || {}),
      ...formObj,
      id: rawId,
      sessionID,
      title:
        typeof formObj.title === "string"
          ? formObj.title
          : typeof prev?.title === "string"
            ? prev.title
            : "",
      metadata: formObj.metadata ?? prev?.metadata ?? null,
      fields: Array.isArray(formObj.fields)
        ? formObj.fields
        : Array.isArray(prev?.fields)
          ? prev.fields
          : [],
      createdAt: prev?.createdAt ?? formObj.createdAt ?? raw.createdAt ?? Date.now(),
    };
  }

  function cloneFormRecord(record) {
    if (!record || typeof record !== "object") return record;
    return {
      ...record,
      fields: Array.isArray(record.fields)
        ? record.fields.map((field) =>
            field && typeof field === "object" ? { ...field } : field,
          )
        : [],
    };
  }

  // 返回该会话（或全部，无参数）pending 表单记录副本
  function getPendingForms(sessionID = null) {
    const out = [];
    for (const record of pendingForms.values()) {
      if (sessionID == null || record.sessionID === sessionID) out.push(cloneFormRecord(record));
    }
    return out;
  }

  // 按 formID 取 pending 表单记录（可选 sessionID 校验）；无则 null
  function getPendingForm(formID, sessionID = null) {
    if (formID == null) return null;
    const record = pendingForms.get(String(formID));
    if (!record) return null;
    if (sessionID != null && record.sessionID !== sessionID) return null;
    return cloneFormRecord(record);
  }

  function clearPendingForm(formID) {
    if (formID == null) return false;
    return pendingForms.delete(String(formID));
  }

  function clearFormsForSession(sessionID) {
    if (!sessionID) return;
    for (const [key, record] of Array.from(pendingForms.entries())) {
      if (record.sessionID === sessionID) pendingForms.delete(key);
    }
  }

  // 通过 ctx.session.form.list 刷新/对账；list 不可用或失败时保留本地事件记录的待回答表单
  async function refreshPendingForms(sessionID) {
    if (!sessionID) return [];
    if (!ctx?.session?.form || typeof ctx.session.form.list !== "function") {
      return getPendingForms(sessionID);
    }
    let result;
    try {
      result = await ctx.session.form.list({ sessionID });
    } catch (err) {
      log(ctx, `刷新待回答表单失败 ${sessionID}:`, err?.message || err);
      return getPendingForms(sessionID);
    }
    const items = normalizeFormList(result);
    if (items == null) return getPendingForms(sessionID);
    const seen = new Set();
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const idGuess = item.id ?? item.formID ?? item.form?.id ?? null;
      const prev = idGuess != null ? pendingForms.get(String(idGuess)) || null : null;
      const record = normalizeFormRecord(item, sessionID, prev);
      if (!record) continue;
      if (record.sessionID === sessionID) seen.add(String(record.id));
      pendingForms.set(String(record.id), record);
    }
    // 移除该会话中已不在宿主列表里的记录（已回复/取消/过期）；注意不误删其他 session
    for (const [key, record] of Array.from(pendingForms.entries())) {
      if (record.sessionID === sessionID && !seen.has(key)) pendingForms.delete(key);
    }
    return getPendingForms(sessionID);
  }

  // 待回答表单数量：优先刷新宿主列表，list 不可用/失败时回退本地事件记录
  async function getPendingFormsCount(sessionID) {
    const list = await refreshPendingForms(sessionID);
    return Array.isArray(list) ? list.length : 0;
  }

  function resolveDirectory(info) {
    return info?.location?.directory || ctx?.location?.directory || null;
  }

  function cacheSession(info, { merge = false } = {}) {
    if (!info || typeof info !== "object") return null;
    const id = info.id || info.sessionID;
    if (!id) return null;
    const prev = sessions.get(id) || null;
    const next = merge && prev ? { ...prev, ...info, id } : { ...info, id };
    sessions.set(id, next);
    if (next.parentID && next.parentID !== id) addChild(next.parentID, id);
    return next;
  }

  function peekSession(sessionID) {
    return sessions.get(sessionID) || null;
  }

  async function refreshSession(sessionID) {
    if (!sessionID) return null;
    try {
      const res = await ctx.session.get({ sessionID });
      const info = res?.data ?? res;
      if (info && typeof info === "object") {
        const cached = sessions.get(sessionID) || null;
        const merged = { ...info, id: info.id || sessionID };
        // 仅当新快照缺失时才沿用缓存的 location/parentID，避免旧 outcome 污染新快照
        if (merged.location == null && cached?.location != null) merged.location = cached.location;
        if (merged.parentID === undefined && cached?.parentID !== undefined) merged.parentID = cached.parentID;
        sessions.set(sessionID, merged);
        if (merged.parentID && merged.parentID !== sessionID) addChild(merged.parentID, sessionID);
        return merged;
      }
      return sessions.get(sessionID) || null;
    } catch (err) {
      log(ctx, `读取会话信息失败 ${sessionID}:`, err?.message || err);
      return sessions.get(sessionID) || null;
    }
  }

  async function getSessionInfo(sessionID, { refresh = false } = {}) {
    if (!refresh) {
      const cached = sessions.get(sessionID);
      if (cached) return cached;
    }
    return refreshSession(sessionID);
  }

  /* ----------------------------- 清理会话状态 ------------------------------ */

  // 清理单个会话的本地缓存/运行态/父子引用（删除会话或收到 session.deleted 时使用）
  function forgetSession(sessionID) {
    if (!sessionID) return;
    // 同步清理 watch 中与该会话相关的定时器/去重状态（若 watch 管理器提供）
    try {
      watchManager?.cleanupSession?.(sessionID);
    } catch (err) {
      logError(ctx, `清理 watch 会话状态失败 ${sessionID}:`, err);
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
      if (job.sessionID === sessionID || job.childSessionID === sessionID) jobs.delete(job.id);
    }
    for (const [shellID, sid] of Array.from(shells.entries())) {
      if (sid === sessionID) shells.delete(shellID);
    }
    for (const [inboxID, item] of Array.from(inbox.entries())) {
      if (item.sessionID === sessionID) inbox.delete(inboxID);
    }
    const cached = sessions.get(sessionID);
    sessions.delete(sessionID);
    if (cached?.parentID) removeChild(cached.parentID, sessionID);
    // 清理 children 关系：既作为父节点也作为子节点
    for (const [parentID, set] of Array.from(children.entries())) {
      if (parentID === sessionID) {
        children.delete(parentID);
        continue;
      }
      if (set.has(sessionID)) {
        set.delete(sessionID);
        if (set.size === 0) children.delete(parentID);
      }
    }
  }

  function forgetSessions(sessionIDs) {
    if (!Array.isArray(sessionIDs)) {
      if (sessionIDs) forgetSession(sessionIDs);
      return;
    }
    for (const id of sessionIDs) forgetSession(id);
  }

  /* ----------------------------- 模型解析兜底 ------------------------------ */

  async function fetchAgentDefaultModel(agentName) {
    if (!agentName || typeof ctx?.agent?.list !== "function") return null;
    try {
      const res = await ctx.agent.list();
      const agents = normalizeAgentList(res);
      const key = String(agentName).trim().toLowerCase();
      let found = agents.find(
        (a) => a && typeof a.id === "string" && a.id.trim().toLowerCase() === key,
      );
      if (!found) {
        found = agents.find(
          (a) => a && typeof a.name === "string" && a.name.trim().toLowerCase() === key,
        );
      }
      if (!found) return null;
      return normalizeModelRef(found.model);
    } catch (err) {
      logError(ctx, `读取 agent 默认模型失败（agent=${agentName}）:`, err);
      return null;
    }
  }

  async function fetchGlobalDefaultModel(directory) {
    if (!ctx?.model || typeof ctx.model.default !== "function") return null;
    const calls = [];
    if (directory) calls.push(() => ctx.model.default({ location: { directory } }));
    calls.push(() => ctx.model.default());
    for (const call of calls) {
      try {
        const res = await call();
        const info = res?.data ?? res;
        const model = normalizeModelRef(info?.model ?? info);
        if (model) return model;
      } catch (err) {
        logError(ctx, `读取全局默认模型失败${directory ? `（${directory}）` : ""}:`, err);
      }
    }
    return null;
  }

  // 模型解析优先级：session info.model > 最新 assistant 消息 > agent 默认 > 全局默认
  async function resolveModelWithFallback(info, { latestModel = null, directory = null } = {}) {
    const dir = directory || resolveDirectory(info) || null;
    const infoModel = normalizeModelRef(info?.model);
    if (infoModel) return { model: infoModel, source: "session" };
    const latest = normalizeModelRef(latestModel);
    if (latest) return { model: latest, source: "latest_message" };
    const agentModel = await fetchAgentDefaultModel(info?.agent);
    if (agentModel) return { model: agentModel, source: "agent_default" };
    const globalModel = await fetchGlobalDefaultModel(dir);
    if (globalModel) return { model: globalModel, source: "global_default" };
    return { model: null, source: null };
  }

  // agent 默认 > 全局默认（供 supervisor_session_create 等在会话尚未创建/无 model 时解析）
  async function resolveDefaultModelForAgent(agentName, directory) {
    const dir = directory || ctx?.location?.directory || null;
    const agentModel = await fetchAgentDefaultModel(agentName);
    if (agentModel) return { model: agentModel, source: "agent_default" };
    const globalModel = await fetchGlobalDefaultModel(dir);
    if (globalModel) return { model: globalModel, source: "global_default" };
    return { model: null, source: null };
  }

  // 查模型信息（名称/limit）：先按目录查，失败或找不到回退无参全局查询
  async function fetchModelInfoFor(modelRef, directory) {
    const ref = normalizeModelRef(modelRef);
    if (!ref || !ctx?.model || typeof ctx.model.list !== "function") return null;
    const attempts = [];
    if (directory) attempts.push({ location: { directory } });
    attempts.push(undefined);
    for (const input of attempts) {
      try {
        const res = input ? await ctx.model.list(input) : await ctx.model.list();
        const info = findModelInfo(res, ref);
        if (info) return info;
      } catch (err) {
        logError(ctx, `读取模型信息失败${directory ? `（${directory}）` : ""}:`, err);
      }
    }
    return null;
  }

  /* --------------------------- supervisor 固定标题 --------------------------- */

  async function enforceSupervisorTitleFor(idOrInfo) {
    let info = typeof idOrInfo === "string" ? sessions.get(idOrInfo) : idOrInfo;
    const id = typeof idOrInfo === "string" ? idOrInfo : info?.id || info?.sessionID;
    if (!id) return false;
    if (
      !supervisorIds.has(id) &&
      info?.agent !== "supervisor" &&
      sessions.get(id)?.agent !== "supervisor"
    ) {
      return false;
    }
    supervisorIds.add(id);
    // 需要 agent/title 字段才能判断：缓存缺失或不完整时先取一次最新快照
    if (!info || info.agent == null || info.title === undefined) {
      const fresh = await refreshSession(id);
      if (fresh) info = fresh;
    }
    if (!info || info.agent !== "supervisor") return false;
    const targetTitle = buildSupervisorSessionTitle(ctx, info);
    if (info.title === targetTitle) return false;
    const changed = await ensureSupervisorTitle(ctx, info, { title: targetTitle });
    if (changed) {
      const cached = sessions.get(id);
      if (cached) cached.title = targetTitle;
      info.title = targetTitle;
    }
    return changed;
  }

  // 对已知 supervisor 会话：先获取最新快照，再检查标题是否被自动起名覆盖
  async function checkSupervisorTitle(sessionID) {
    if (!sessionID) return false;
    if (!supervisorIds.has(sessionID) && sessions.get(sessionID)?.agent !== "supervisor") {
      return false;
    }
    supervisorIds.add(sessionID);
    const fresh = await refreshSession(sessionID);
    if (!fresh || fresh.agent !== "supervisor") return false;
    const targetTitle = buildSupervisorSessionTitle(ctx, fresh);
    if (fresh.title === targetTitle) return false;
    const changed = await ensureSupervisorTitle(ctx, fresh, { title: targetTitle });
    if (changed) {
      const cachedNow = sessions.get(sessionID);
      if (cachedNow) cachedNow.title = targetTitle;
    }
    return changed;
  }

  // setup 时扫描当前会话列表，补齐已存在的 supervisor 会话（历史会话或插件重启前创建）
  // 列表项若带各自 location，会按各自项目名得到不同标题（可跨项目）
  async function scanSupervisorSessions() {
    try {
      const res = await ctx.session.list({ limit: 100 });
      const list = normalizeSessionList(res);
      let fixed = 0;
      for (const s of list) {
        if (!s || s.agent !== "supervisor") continue;
        const id = s.id || s.sessionID;
        if (!id) continue;
        supervisorIds.add(id);
        cacheSession(s);
        if (await enforceSupervisorTitleFor(s)) fixed += 1;
      }
      if (fixed > 0) log(ctx, `已固定 ${fixed} 个 supervisor 会话标题`);
      return fixed;
    } catch (err) {
      logError(ctx, "扫描 supervisor 会话失败:", err);
      return 0;
    }
  }

  /* ----------------------------- 状态计算 ------------------------------ */

  function deriveState(sessionID, info) {
    const mergedInfo = info ?? sessions.get(sessionID) ?? null;
    const outcome = outcomes.get(sessionID) ?? mergedInfo?.outcome ?? null;
    return computeDerivedState({
      running: running.has(sessionID),
      permissionWaiting: hasPendingPermissions(sessionID),
      outcome,
      info: mergedInfo,
    });
  }

  async function listChildrenFromHost(parentID, directory) {
    const input = { parentID, limit: 100 };
    if (directory) input.directory = directory;
    try {
      const res = await ctx.session.list(input);
      return normalizeSessionList(res);
    } catch (err) {
      logError(ctx, `列出子会话失败 parentID=${parentID}:`, err?.message || err);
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
        if (node.depth >= maxDepth) continue;
        const listed = await listChildrenFromHost(node.id, node.directory || rootDir);
        const candidates = new Map(); // childID -> listed info
        for (const child of listed) {
          if (child && child.id) candidates.set(child.id, child);
        }
        for (const cachedChildID of children.get(node.id) || []) {
          if (!candidates.has(cachedChildID)) candidates.set(cachedChildID, null);
        }
        for (const [childID, listedInfo] of candidates) {
          if (visited.has(childID)) continue;
          visited.add(childID);
          const fresh = (await refreshSession(childID)) || listedInfo || sessions.get(childID) || null;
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
            info: fresh,
          };
          result.push(entry);
          next.push({
            id: childID,
            depth: node.depth + 1,
            directory: resolveDirectory(fresh) || node.directory || rootDir,
          });
        }
      }
      frontier = next;
    }
    return result;
  }

  /**
   * settled（输出就绪）判定：
   * 1. 本会话不在运行；2. 无未决权限；3. 无待投递 inbox 消息；
   * 4. 无待回答表单；5. 无活跃后代；6. 无运行中的后台 job/shell；
   * 7. outcome=succeeded；8. 存在最终 assistant 文本输出；9. 无待处理的 session.synthetic。
   */
  async function isSettledDetailed(sessionID, providedInfo) {
    const no = (reason) => ({ settled: false, reason });

    const fresh = providedInfo ?? (await refreshSession(sessionID));
    if (!fresh && !running.has(sessionID) && !outcomes.has(sessionID) && !sessions.has(sessionID)) {
      return no("会话信息不可用");
    }

    // 1) 本会话是否仍在运行
    if (running.has(sessionID)) return no("execution 仍在运行（事件状态）");
    if (isTimeBusy(fresh?.time)) {
      return no("session.time.busy 晚于 idle（或 idle 缺失），仍在运行");
    }
    if (syntheticPending.has(sessionID)) {
      return no("收到新的 synthetic 消息，等待新一轮执行");
    }

    // 2) 未决权限
    if (hasPendingPermissions(sessionID)) return no("存在未处理的权限请求");

    // 3) 待投递/未消费的 inbox 消息
    if (hasPendingInbox(sessionID)) {
      return no(`存在未投递/未处理的 inbox 消息（${pendingInboxCount(sessionID)} 条）`);
    }

    // 4) 待回答的表单/问题
    const pendingFormsTotal = await getPendingFormsCount(sessionID);
    if (pendingFormsTotal > 0) {
      return no(`存在未回答的表单/问题（${pendingFormsTotal} 个）`);
    }

    // 5) 后代会话检查（递归，深度上限 5）
    const descendants = await getDescendants(sessionID, { rootInfo: fresh });
    const descendantIds = new Set(descendants.map((d) => d.id));
    for (const d of descendants) {
      if (d.running || d.state === "running") {
        return no(`后代会话 ${d.id} 仍在运行`);
      }
      if (d.permissionWaiting || d.state === "permission-waiting") {
        return no(`后代会话 ${d.id} 正在等待权限`);
      }
      if (hasRunningJobFor(d.id)) return no(`后代会话 ${d.id} 有运行中的后台 job`);
      if (hasRunningShell(d.id)) return no(`后代会话 ${d.id} 有运行中的 shell`);
    }

    // 6) 本会话及后代的后台 job / shell（含 childSessionID 归属）
    for (const job of jobs.values()) {
      if (
        job.sessionID === sessionID ||
        job.childSessionID === sessionID ||
        descendantIds.has(job.sessionID) ||
        (job.childSessionID && descendantIds.has(job.childSessionID))
      ) {
        return no(`存在运行中的后台 job ${job.id}（kind=${job.kind || "unknown"}）`);
      }
    }
    if (hasRunningShell(sessionID)) return no("存在运行中的 shell");

    // 7) outcome 必须为 succeeded
    const outcome = outcomes.get(sessionID) ?? fresh?.outcome ?? null;
    if (outcome !== "succeeded") {
      return no(`outcome 不是 succeeded（当前：${outcome ?? "未知"}）`);
    }

    // 8) 最终 assistant 文本输出 + shell 消息兜底检查
    try {
      const raw = await ctx.session.context({ sessionID });
      const messages = normalizeMessages(raw);
      for (const msg of messages) {
        if (msg && msg.type === "shell" && msg.status === "running") {
          return no("上下文中存在运行中的 shell 消息");
        }
      }
      const hasAssistantText = messages.some(
        (msg) => msg && msg.type === "assistant" && extractAssistantText(msg).trim() !== "",
      );
      if (!hasAssistantText) return no("没有可供读取的 assistant 文本输出");
    } catch (err) {
      // 极端情况下无法读取上下文：记录日志，仍按其余条件判断
      logError(ctx, `读取会话上下文失败（impact: settled 判定跳过输出检查）${sessionID}:`, err?.message || err);
    }

    return { settled: true, reason: "ok" };
  }

  async function isSettled(sessionID, info) {
    try {
      const result = await isSettledDetailed(sessionID, info);
      return result.settled;
    } catch (err) {
      logError(ctx, `isSettled 检查异常 ${sessionID}:`, err);
      return false;
    }
  }

  async function getStatusDetails(sessionID, opts = {}) {
    const { includeDescendants = false, includeOutput = true } = opts;
    // 尽量刷新待处理权限与待回答表单，使返回准确（不可用时忽略/回退本地记录）
    try {
      await refreshPendingPermissions(sessionID);
    } catch (err) {
      log(ctx, `刷新待处理权限失败 ${sessionID}:`, err?.message || err);
    }
    try {
      await refreshPendingForms(sessionID);
    } catch (err) {
      log(ctx, `刷新待回答表单失败 ${sessionID}:`, err?.message || err);
    }
    let info = await refreshSession(sessionID);
    if (!info) {
      const cached = sessions.get(sessionID);
      if (!cached) {
        const err = new Error(`会话不存在或无法读取：${sessionID}`);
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
      logError(ctx, `计算 settled 失败 ${sessionID}:`, err);
      settled = false;
      settledReason = "检查 settled 时发生异常";
    }

    const descendants = await getDescendants(sessionID, { rootInfo: info });
    const activeDescendants = descendants
      .filter(
        (d) =>
          d.running ||
          d.state === "running" ||
          d.permissionWaiting ||
          d.state === "permission-waiting" ||
          hasRunningJobFor(d.id) ||
          hasRunningShell(d.id),
      )
      .map((d) => ({
        id: d.id,
        title: d.title,
        agent: d.agent,
        state: d.state,
        outcome: d.outcome,
        parentID: d.parentID,
        depth: d.depth,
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
            preview: shorten(text, OUTPUT_PREVIEW_CHARS),
          };
        }
      } catch (err) {
        logError(ctx, `读取会话输出失败 ${sessionID}:`, err?.message || err);
        lastOutputError = err?.message || String(err);
      }
    }

    const directory = resolveDirectory(info);
    // 模型兜底：info.model > 最新 assistant 消息（仅已读取消息时） > agent 默认 > 全局默认
    const modelResolution = await resolveModelWithFallback(info, {
      latestModel: contextMessages ? findLatestAssistantModel(contextMessages) : null,
      directory,
    });
    const modelInfo = modelResolution.model
      ? await fetchModelInfoFor(modelResolution.model, directory)
      : null;

    const failureReason =
      lastErrors.get(sessionID) ??
      (contextMessages ? findLatestAssistantError(contextMessages) : null) ??
      null;
    const interruptReason = lastInterruptReasons.get(sessionID) ?? null;
    const pendingPermissionsForSession = getPendingPermissions(sessionID);
    const pendingFormsForSession = getPendingForms(sessionID);
    const project = describeProject(ctx, info);

    return {
      sessionID,
      title: info?.title || "(无标题)",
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
      lastOutputOmitted: !includeOutput,
    };
  }

  /**
   * 单会话详细信息（用量/元数据）：复用 getStatusDetails 的状态部分，不读输出摘要。
   * - 累计 tokens/cost 来自 session info；
   * - 最近一次调用来自最后一条带 tokens 的 assistant 消息；
   * - 模型上下文限制来自 ctx.model.list（失败/缺失时标注未知，不报错）。
   */
  async function getSessionDetails(sessionID) {
    const base = await getStatusDetails(sessionID, {
      includeDescendants: false,
      includeOutput: false,
    });
    const info = (await getSessionInfo(sessionID)) || {};
    const directory = base.directory || resolveDirectory(info) || null;

    const cumulativeTokens = summarizeTokenUsage(info.tokens);
    const cost =
      typeof info.cost === "number" && Number.isFinite(info.cost) ? info.cost : null;

    let latestCall = null;
    let messages = null;
    try {
      const raw = await ctx.session.context({ sessionID });
      messages = normalizeMessages(raw);
      latestCall = findLatestAssistantUsage(messages);
    } catch (err) {
      logError(ctx, `读取会话最近调用用量失败 ${sessionID}:`, err);
    }

    // 模型解析兜底：info.model > 最新 assistant 消息（含无 tokens 的） > agent 默认 > 全局默认
    const latestMessageModel = messages ? findLatestAssistantModel(messages) : null;
    const modelResolution = await resolveModelWithFallback(info, {
      latestModel: latestMessageModel ?? latestCall?.model ?? null,
      directory,
    });
    const modelRef = modelResolution.model;
    const modelInfo = modelRef ? await fetchModelInfoFor(modelRef, directory) : null;

    const contextLimit =
      modelInfo?.limit?.context != null && Number.isFinite(Number(modelInfo.limit.context))
        ? Number(modelInfo.limit.context)
        : null;
    const latestInputContext =
      latestCall?.usage?.inputContext != null ? latestCall.usage.inputContext : null;
    const contextUsagePercent =
      latestInputContext != null && contextLimit != null && contextLimit > 0
        ? (latestInputContext / contextLimit) * 100
        : null;

    const failureReason =
      base.failureReason ??
      lastErrors.get(sessionID) ??
      (messages ? findLatestAssistantError(messages) : null) ??
      null;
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
      contextUsagePercent,
    };
  }

  /* --------------------------- 固定标题（create_session title） --------------------------- */

  // 记录固定标题（trim 后非空才生效），并尽量同步已缓存会话标题；返回规范化标题或 null
  function registerFixedTitle(sessionID, title) {
    if (!sessionID) return null;
    if (typeof title !== "string" || title.trim() === "") return null;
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
    if (!sessionID) return false;
    fixedTitleWriteAttempts.delete(sessionID);
    return fixedTitles.delete(sessionID);
  }

  function getFixedTitle(sessionID) {
    if (!sessionID) return null;
    return fixedTitles.get(sessionID) ?? null;
  }

  // 宿主把固定标题改成别的（如自动命名）时写回；in-flight 防抖避免并发/循环
  async function writeBackFixedTitle(sessionID, fixedTitle) {
    if (!sessionID || !fixedTitle) return false;
    if (fixedTitleUpdateInFlight.has(sessionID)) return false;
    fixedTitleUpdateInFlight.add(sessionID);
    try {
      if (!ctx?.session || typeof ctx.session.update !== "function") {
        logError(ctx, `写回固定标题失败 ${sessionID}: ctx.session.update 不可用`);
        return false;
      }
      await ctx.session.update({ sessionID, title: fixedTitle });
      const cached = sessions.get(sessionID);
      if (cached) sessions.set(sessionID, { ...cached, title: fixedTitle });
      else sessions.set(sessionID, { id: sessionID, title: fixedTitle });
      return true;
    } catch (err) {
      logError(ctx, `写回固定标题失败 ${sessionID}:`, err);
      return false;
    } finally {
      fixedTitleUpdateInFlight.delete(sessionID);
    }
  }

  /* ----------------------------- 事件处理 ------------------------------ */

  async function triggerSettledCheck(sessionID) {
    if (!sessionID || stopped) return;
    try {
      await watchManager?.handleSettledCheck?.(ctx, sessionID, api);
    } catch (err) {
      logError(ctx, `watch settled 检查失败 ${sessionID}:`, err);
    }
  }

  async function handleEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    const type = typeof ev.type === "string" ? ev.type : "";
    const data = ev.data && typeof ev.data === "object" ? ev.data : {};
    let watchEvent = ev;
    // 所有状态更新与 watch 事件处理完成后再触发 settled 检查（避免被同一事件取消）
    const settledTargets = new Set();
    const addSettledTarget = (id) => {
      if (id) settledTargets.add(id);
    };

    switch (type) {
      case "session.created": {
        const id = data.sessionID || data.id;
        if (!id) break;
        const info = {
          id,
          parentID: data.parentID,
          projectID: data.projectID,
          title: data.title,
          agent: data.agent,
          model: data.model,
          location:
            data.location ||
            (ev.location?.directory ? { directory: ev.location.directory } : undefined),
          metadata: data.metadata,
          time: data.time || { created: ev.created, updated: ev.created },
          outcome: data.outcome,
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
        if (!id) break;
        forgetSession(id);
        break;
      }
      case "session.renamed": {
        const id = data.sessionID || data.id;
        if (!id) break;
        const newTitle = typeof data.title === "string" ? data.title : undefined;
        // 先更新缓存标题
        const cached = sessions.get(id);
        if (cached) {
          sessions.set(id, { ...cached, title: newTitle ?? cached.title });
        } else if (newTitle !== undefined) {
          cacheSession({ id, title: newTitle });
        }
        const isSupervisor =
          supervisorIds.has(id) || sessions.get(id)?.agent === "supervisor";
        if (isSupervisor) {
          // supervisor 标题由专用机制固定；清理固定标题避免两套机制互相覆盖形成死循环
          releaseFixedTitle(id);
          await checkSupervisorTitle(id);
          break;
        }
        // 固定标题保护：仅当事件带 title 且与固定值不同时写回；限制总尝试次数防循环
        const fixed = fixedTitles.get(id);
        if (
          fixed &&
          newTitle !== undefined &&
          newTitle !== fixed &&
          !fixedTitleUpdateInFlight.has(id)
        ) {
          const attempts = fixedTitleWriteAttempts.get(id) || 0;
          if (attempts >= MAX_FIXED_TITLE_WRITE_ATTEMPTS) {
            logError(
              ctx,
              `固定标题写回次数超过上限（${MAX_FIXED_TITLE_WRITE_ATTEMPTS}） ${id}: 期望="${fixed}" 当前="${newTitle}"，已释放固定标题`,
            );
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
        if (!id) break;
        const cached = sessions.get(id);
        const patch = { id };
        if (data.location !== undefined) patch.location = data.location;
        if (data.projectID !== undefined) patch.projectID = data.projectID;
        if (data.subpath !== undefined) patch.subpath = data.subpath;
        if (data.directory !== undefined) patch.directory = data.directory;
        if (cached) sessions.set(id, { ...cached, ...patch });
        else cacheSession(patch);
        break;
      }
      case "session.execution.started": {
        const id = data.sessionID || data.id;
        if (!id) break;
        running.add(id);
        outcomes.delete(id); // 新一轮执行开始，清除上一轮结果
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
        if (!id) break;
        running.delete(id);
        outcomes.set(id, "succeeded");
        syntheticPending.delete(id);
        // 首次一轮执行结束：释放固定标题，避免后续永久覆盖用户手动改名
        releaseFixedTitle(id);
        if (supervisorIds.has(id) || sessions.get(id)?.agent === "supervisor") {
          await checkSupervisorTitle(id);
        }
        addSettledTarget(id);
        break;
      }
      case "session.execution.failed": {
        const id = data.sessionID || data.id;
        if (!id) break;
        running.delete(id);
        outcomes.set(id, "failed");
        syntheticPending.delete(id);
        releaseFixedTitle(id);
        const reason = formatErrorReason(data.error ?? data.reason);
        if (reason) lastErrors.set(id, reason);
        break;
      }
      case "session.step.failed": {
        const id = data.sessionID || data.sessionId || data.id;
        if (!id) break;
        const reason = formatErrorReason(data.error ?? data.reason);
        if (reason) lastErrors.set(id, reason);
        // 不改变 outcome
        break;
      }
      case "session.execution.interrupted": {
        const id = data.sessionID || data.id;
        if (!id) break;
        running.delete(id);
        outcomes.set(id, "interrupted");
        syntheticPending.delete(id);
        releaseFixedTitle(id);
        const reason = formatErrorReason(data.reason ?? data.error);
        if (reason) lastInterruptReasons.set(id, reason);
        break;
      }
      case "session.synthetic": {
        // 宿主向目标注入 synthetic 消息（如 background-result）：即将开始新一轮，避免误报 settled
        const id = data.sessionID || data.sessionId || data.id;
        if (!id) break;
        syntheticPending.add(id);
        break;
      }
      case "session.inbox.enqueued": {
        const inboxID = data.inboxID ?? data.id ?? data.item?.id;
        const sessionID =
          data.sessionID ||
          data.sessionId ||
          data.item?.sessionID ||
          data.item?.sessionId ||
          data.sessions?.sessionID;
        if (!inboxID || !sessionID) {
          log(ctx, "忽略无法解析的 session.inbox.enqueued 事件:", ev?.id);
          break;
        }
        const item = data.item && typeof data.item === "object" ? data.item : {};
        inbox.set(inboxID, {
          sessionID,
          delivery: item.delivery ?? data.delivery ?? null,
          kind: item.kind ?? item.type ?? null,
        });
        break;
      }
      case "session.inbox.delivered":
      case "session.inbox.cancelled": {
        const inboxID = data.inboxID ?? data.id ?? data.item?.id;
        const prev = inboxID ? inbox.get(inboxID) : null;
        const sessionID =
          data.sessionID ||
          data.sessionId ||
          data.item?.sessionID ||
          data.item?.sessionId ||
          data.sessions?.sessionID ||
          prev?.sessionID ||
          null;
        if (inboxID) inbox.delete(inboxID);
        if (sessionID && type === "session.inbox.cancelled") addSettledTarget(sessionID);
        break;
      }
      case "session.inbox.delivery.changed": {
        const inboxID = data.inboxID ?? data.id ?? data.item?.id;
        if (inboxID && inbox.has(inboxID)) {
          const rec = inbox.get(inboxID);
          inbox.set(inboxID, {
            ...rec,
            delivery: data.delivery ?? data.item?.delivery ?? rec.delivery ?? null,
          });
        }
        break;
      }
      case "form.created": {
        const rawForm = data.form && typeof data.form === "object" ? data.form : data;
        const idGuess = rawForm.id ?? rawForm.formID ?? data.formID ?? data.id ?? null;
        if (idGuess == null) {
          log(ctx, "忽略无法解析的 form.created 事件:", ev?.id);
          break;
        }
        const prev = pendingForms.get(String(idGuess)) || null;
        const record = normalizeFormRecord(data, null, prev);
        if (!record) {
          log(ctx, "忽略无法解析的 form.created 事件:", ev?.id);
          break;
        }
        pendingForms.set(String(record.id), record);
        watchEvent = {
          ...ev,
          data: {
            ...data,
            sessionID: record.sessionID,
            formID: record.id,
            form: record,
          },
        };
        break;
      }
      case "form.replied":
      case "form.cancelled": {
        const formID =
          data.id ?? data.formID ?? data.form?.id ?? data.form?.formID ?? null;
        let sessionID =
          data.sessionID ||
          data.sessionId ||
          data.form?.sessionID ||
          data.form?.sessionId ||
          null;
        const record = formID != null ? pendingForms.get(String(formID)) || null : null;
        if (!sessionID && record) sessionID = record.sessionID;
        if (formID != null) pendingForms.delete(String(formID));
        else if (sessionID) clearFormsForSession(sessionID);
        if (sessionID) addSettledTarget(sessionID);
        if (sessionID || formID != null) {
          watchEvent = {
            ...ev,
            data: {
              ...data,
              ...(sessionID ? { sessionID } : {}),
              ...(formID != null ? { formID } : {}),
            },
          };
        }
        break;
      }
      case "permission.asked": {
        const sessionID = data.sessionID || data.sessionId;
        if (!sessionID) break;
        const reqData =
          data.request && typeof data.request === "object"
            ? { ...data, ...data.request }
            : data;
        const permissionID = getPermissionRequestId(ev, reqData, sessionID);
        const prev = pendingPermissions.get(permissionID) || null;
        pendingPermissions.set(permissionID, {
          id: permissionID,
          sessionID,
          action:
            typeof reqData.action === "string"
              ? reqData.action
              : typeof reqData.permission === "string"
                ? reqData.permission
                : (prev?.action ?? null),
          resources: normalizePermissionResources(reqData.resources ?? prev?.resources),
          save: reqData.save ?? prev?.save ?? null,
          metadata: reqData.metadata ?? prev?.metadata ?? null,
          source: reqData.source ?? prev?.source ?? null,
          message:
            typeof reqData.message === "string" ? reqData.message : (prev?.message ?? null),
          askedAt: prev?.askedAt ?? Date.now(),
        });
        break;
      }
      case "permission.replied": {
        const permissionID =
          data.id || data.permissionID || data.requestID || data.request?.id;
        // 先根据权限 ID 找回所属会话，供 watch 清除 permission-waiting 去重标记
        let sessionID = data.sessionID || data.sessionId || null;
        const record = permissionID ? pendingPermissions.get(permissionID) : null;
        if (!sessionID && record) sessionID = record.sessionID;
        if (permissionID) {
          // 有具体请求 ID 时只删该请求；即使已被删除也不清空同会话其他待处理请求
          pendingPermissions.delete(permissionID);
        } else if (sessionID) {
          clearPermissionsForSession(sessionID);
        }
        if (sessionID) addSettledTarget(sessionID);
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
        const childSessionID =
          rawInfo.childSessionID ?? rawInfo.childSessionId ?? prev?.childSessionID ?? null;
        if (!jobID || !sessionID || !status) {
          log(ctx, "忽略无法解析的 experimental.job.updated 事件:", ev?.id, "data keys=", Object.keys(data));
          break;
        }
        if (status === "running") {
          jobs.set(jobID, {
            id: jobID,
            sessionID,
            status,
            kind,
            childSessionID,
            title: typeof rawInfo.title === "string" ? rawInfo.title : (prev?.title ?? null),
            command: typeof rawInfo.command === "string" ? rawInfo.command : (prev?.command ?? null),
          });
        } else {
          jobs.delete(jobID);
          // 仅非 running（完成/失败/取消）变化才重新评估 settled，避免 running 更新重复触发
          addSettledTarget(sessionID);
          if (childSessionID) addSettledTarget(childSessionID);
        }
        break;
      }
      case "session.shell.started": {
        const sessionID = data.sessionID || data.shell?.sessionID || data.info?.sessionID;
        const shellID = data.shell?.id || data.shellID || data.id || data.info?.id;
        if (!sessionID || !shellID) {
          log(ctx, `忽略无法解析的 ${type} 事件:`, ev?.id);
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
        if (sessionID) addSettledTarget(sessionID);
        break;
      }
      default: {
        if (type && !ignoredEventTypes.has(type)) {
          ignoredEventTypes.add(type);
          log(ctx, "忽略未处理事件类型:", type);
        }
        break;
      }
    }

    // 先让内部状态更新完成后，再通知 watch 模块处理事件级通知/去重
    try {
      await watchManager?.handleSessionEvent?.(ctx, watchEvent, api);
    } catch (err) {
      logError(ctx, `watch 事件处理失败 ${type}:`, err);
    }

    // 执行成功（以及后续 job/shell 结束、inbox 取消、权限回复）再触发 settled 检查
    for (const target of settledTargets) {
      await triggerSettledCheck(target);
    }
  }

  function start() {
    if (started) return loopPromise;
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
            if (!stopped) logError(ctx, "事件流读取失败:", err);
            break;
          }
          if (stopped || step.done) break;
          try {
            await handleEvent(step.value);
          } catch (err) {
            logError(ctx, `处理事件异常（已继续监听）:`, step.value?.type, err);
          }
        }
      } catch (err) {
        if (!stopped) logError(ctx, "事件订阅初始化失败:", err);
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
        if (ret && typeof ret.catch === "function") ret.catch(() => {});
      }
    } catch {
      // 忽略关闭时的异常
    }
  }

  const api = {
    // 生命周期
    start,
    stop,
    isStopped: () => stopped,
    handleEvent,
    setWatchManager(manager) {
      watchManager = manager;
    },
    // 状态读取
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
    // 待回答表单（Form）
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
    // create_session(title) 固定标题支持
    registerFixedTitle,
    releaseFixedTitle,
    getFixedTitle,
    // supervisor 会话标题固定
    ensureSupervisorTitle: enforceSupervisorTitleFor,
    scanSupervisorSessions,
    isSupervisorSession: (id) => supervisorIds.has(id),
    getSupervisorIds: () => new Set(supervisorIds),
    // 调试/测试用快照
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
        supervisorIds: new Set(supervisorIds),
      };
    },
  };

  return api;
}
