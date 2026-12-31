// OpenCode V2 插件入口：opencode-simple-supervisor
// 提供 supervisor primary agent、17 个 supervisor_* 工具、会话状态聚合、
// 子代理模型策略、自动后台通知（含表单/权限等待）、权限/表单回复、定时任务与持久化。
import { loadConfig } from "./config.js";
import { createStore } from "./store.js";
import { registerSupervisorAgent, registerSupervisorPromptRefreshHook } from "./agent.js";
import { registerTools, registerToolVisibilityHook, SUPERVISOR_TOOL_NAMES } from "./tools.js";
import { createStateTracker } from "./state.js";
import { createWatchManager } from "./watch.js";
import { registerPolicyHook } from "./policy.js";
import { log, logError } from "./format.js";

function toDisposer(registration) {
  if (!registration) return null;
  if (typeof registration === "function") return registration;
  if (typeof registration.dispose === "function") return () => registration.dispose();
  return null;
}

export default {
  id: "opencode-simple-supervisor",
  async setup(ctx) {
    try {
      const config = loadConfig(ctx);
      const disposers = [];

      // 1. 持久化存储（policies / watches）
      const store = createStore(ctx);
      await store.load();

      // 2. 会话状态聚合器
      const state = createStateTracker(ctx);

      // 3. 内部自动通知管理器（settled/failed/interrupted/permission-waiting/form-waiting）
      const watch = createWatchManager(ctx, { store, stateApi: state });
      state.setWatchManager(watch);

      // 4. 注册 supervisor agent，并注册 append 提示词热更新 hook（下一次模型请求生效）
      const agentReg = toDisposer(await registerSupervisorAgent(ctx));
      if (agentReg) disposers.push(agentReg);
      const promptRefreshReg = toDisposer(await registerSupervisorPromptRefreshHook(ctx));
      if (promptRefreshReg) disposers.push(promptRefreshReg);

      // 5. 注册 17 个 supervisor_* 工具
      for (const reg of await registerTools(ctx, { config, store, state, watch })) {
        const disposer = toDisposer(reg);
        if (disposer) disposers.push(disposer);
      }

      // 6. 工具可见性隔离（非 supervisor 看不到 supervisor_*；supervisor 只保留 supervisor_*）
      const visibilityReg = toDisposer(await registerToolVisibilityHook(ctx));
      if (visibilityReg) disposers.push(visibilityReg);

      // 7. 子代理模型策略拦截（tool.hook execute.before）
      const policyReg = toDisposer(await registerPolicyHook(ctx, { store }));
      if (policyReg) disposers.push(policyReg);

      // 8. 启动状态事件循环（自动通知管理器由事件流驱动）
      state.start();

      // 9. 异步扫描当前项目已有 supervisor 会话并固定标题（失败只记录日志，不影响启动）
      state.scanSupervisorSessions().catch((err) => {
        logError(ctx, "扫描 supervisor 会话失败:", err);
      });

      log(
        ctx,
        `已启动（default_agent=${config.default_agent}，工具数=${SUPERVISOR_TOOL_NAMES.length}）`,
      );

      return async () => {
        state.stop();
        watch.dispose();
        // 逐个 dispose，单个失败不影响其他清理
        for (const dispose of disposers) {
          try {
            await dispose();
          } catch (err) {
            logError(ctx, "清理插件注册项失败:", err);
          }
        }
        log(ctx, "已停止");
      };
    } catch (err) {
      logError(ctx, "插件启动失败:", err);
      throw err;
    }
  },
};
