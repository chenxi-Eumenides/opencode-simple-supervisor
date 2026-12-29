// 子代理模型策略：拦截 subagent（兼容 task）工具的 execute.before
// - 新建子代理（无 input.sessionID）：注入 input.model = 策略模型
// - 复用子会话（有 input.sessionID）：模型一致则允许；不一致则阻止并给出明确指引
import {
  log,
  logError,
  formatModel,
  modelsEqual,
  resolveAgentKeyFromList,
  isNonEmptyString,
} from "./format.js";

const POLICY_TOOLS = new Set(["subagent", "task"]);

function pickAgentInput(input) {
  const raw = input.agent ?? input.subagent ?? input.subagent_type ?? input.subagentType;
  return isNonEmptyString(raw) ? raw.trim() : null;
}

function policyRef(policy) {
  return {
    providerID: policy.providerID,
    id: policy.id,
    ...(policy.variant ? { variant: policy.variant } : {}),
  };
}

async function matchPolicy(ctx, policies, requestedAgent) {
  const lower = requestedAgent.trim().toLowerCase();
  const direct = policies.find((p) => String(p.subagent || "").toLowerCase() === lower);
  if (direct) return direct;

  // 输入可能是别名/显示名：尝试通过 agent 列表解析为规范 id 再匹配
  let agentList = null;
  try {
    agentList = await ctx.agent.list();
  } catch (err) {
    log(ctx, "读取 agent 列表失败（策略匹配回退到小写原值）:", err?.message || err);
    return null;
  }
  const resolved = resolveAgentKeyFromList(agentList, requestedAgent);
  if (!resolved.resolved) return null;
  return policies.find((p) => String(p.subagent || "").toLowerCase() === resolved.key) || null;
}

async function applyPolicy(ctx, { input, caller, requestedAgent, policy }) {
  const ref = policyRef(policy);
  const modelStr = formatModel(ref);
  const reuseID = isNonEmptyString(input.sessionID) ? input.sessionID.trim() : null;

  // 新建子代理：直接注入 model，不做其他字段改动
  if (!reuseID) {
    input.model = modelStr;
    log(ctx, `子代理模型策略生效：caller=${caller} agent=${requestedAgent} -> ${modelStr}（新建子代理）`);
    return;
  }

  // 复用已有子会话：先读取子会话当前模型
  let child;
  try {
    const res = await ctx.session.get({ sessionID: reuseID });
    child = res?.data ?? res;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const e = new Error(
      `无法读取待复用的子会话 ${reuseID}（caller=${caller}, agent=${requestedAgent}）：${reason}。` +
        `无法确认旧子会话模型是否符合当前策略模型 ${modelStr}，已阻止本次复用以免策略失效；` +
        `请省略 sessionID 重新调用 subagent(agent="${requestedAgent}", ...) 新建子代理。`,
    );
    e.__supervisorPolicyBlocked = true;
    throw e;
  }

  if (!child || typeof child !== "object") {
    const e = new Error(
      `无法读取待复用的子会话 ${reuseID}（caller=${caller}, agent=${requestedAgent}）：会话接口未返回有效信息。` +
        `无法确认旧子会话模型是否符合当前策略模型 ${modelStr}，已阻止本次复用；` +
        `请省略 sessionID 重新调用 subagent(agent="${requestedAgent}", ...) 新建子代理。`,
    );
    e.__supervisorPolicyBlocked = true;
    throw e;
  }

  if (modelsEqual(child.model, ref)) {
    // 模型一致：允许复用（sessionID 保留），并保持 input.model 与策略一致（无害）
    input.model = modelStr;
    log(ctx, `子代理模型策略命中：caller=${caller} agent=${requestedAgent} 复用会话 ${reuseID}（模型一致 ${modelStr}）`);
    return;
  }

  const oldModelStr = child.model ? formatModel(child.model) : "未知";
  const e = new Error(
    `已阻止复用 ${requestedAgent} 旧子会话 ${reuseID}：会话 ${caller} 的 ${requestedAgent} 子代理策略已变更，` +
      `当前策略模型 ${modelStr}，旧子会话模型 ${oldModelStr}。` +
      `请省略 sessionID 重新调用 subagent(agent="${requestedAgent}", ...) 新建 ${requestedAgent} 子代理；` +
      `如需调整策略请让 supervisor 调用 supervisor_set_subagent_model。`,
  );
  e.__supervisorPolicyBlocked = true;
  throw e;
}

/**
 * 生成 execute.before 回调（导出便于纯逻辑单元测试）。
 */
export function createSubagentBeforeHook(ctx, { store }) {
  return async function handleExecuteBefore(event) {
    if (!event || typeof event !== "object") return;
    if (!POLICY_TOOLS.has(event.tool)) return;
    const input = event.input;
    if (!input || typeof input !== "object" || Array.isArray(input)) return;
    const caller = event.sessionID;
    if (!isNonEmptyString(caller)) return;

    const requestedAgent = pickAgentInput(input);
    if (!requestedAgent) return;

    const policies = store.listPolicies(caller);
    if (!Array.isArray(policies) || policies.length === 0) return;

    const policy = await matchPolicy(ctx, policies, requestedAgent);
    if (!policy) return;

    try {
      await applyPolicy(ctx, { input, caller, requestedAgent, policy });
    } catch (err) {
      if (err && err.__supervisorPolicyBlocked) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      logError(
        ctx,
        `应用子代理模型策略失败 caller=${caller} agent=${requestedAgent}:`,
        err,
      );
      throw new Error(
        `[opencode-simple-supervisor] 子代理模型策略应用失败（caller=${caller}, agent=${requestedAgent}）：${reason}。` +
          `为避免策略静默失效，本次 subagent 调用已阻止；请检查策略或让 supervisor 重新调用 supervisor_set_subagent_model。`,
      );
    }
  };
}

export async function registerPolicyHook(ctx, { store }) {
  const handler = createSubagentBeforeHook(ctx, { store });
  return ctx.tool.hook("execute.before", handler);
}
