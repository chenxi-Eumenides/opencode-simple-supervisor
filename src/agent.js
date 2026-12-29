// 注册 supervisor primary agent：提示词由函数模板拼装（XML 风格分段），并支持用户 append 文件
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { logError } from "./format.js";

export const SUPERVISOR_AGENT_ID = "supervisor";

export const SUPERVISOR_AGENT_DESCRIPTION =
  "协调者：管理多个会话（查看状态/输出、分派消息、新建/删除会话、模型列表查询、子代理模型策略、按需 watch），仅按用户明确要求删除指定会话；可用只读文件工具（read/glob/grep）查项目信息与核验结果，不直接执行任务。";

// 用于在宿主下发的 system parts 中识别 supervisor 提示词
export const SUPERVISOR_PROMPT_MARKER = "你是 supervisor（协调者）";

const APPEND_PROMPT_FILE = "supervisor_append.md";
const APPEND_PROMPT_DIR = "opencode-simple-supervisor";

const SUPERVISOR_TOOL_GUIDE = [
  ["supervisor_list_sessions", "列出/查找会话（标题、ID、状态、agent、模型、目录）；自动忽略所有 supervisor 会话（包括你自己和其他 supervisor）；用户需求指向多个会话或不确定目标时先用它。"],
  ["supervisor_list_models", "列出可用模型与变体（provider/model 与 provider/model#variant）；在 supervisor_create_session(model=...) 或 supervisor_set_subagent_model 前查准确模型 ID 时用。"],
  ["supervisor_get_session_status", "查询一个或多个会话的状态、settled 候选信号、权限等待、子会话与最后输出摘要；查看进度时用。"],
  ["supervisor_get_session_details", "查询单个会话的详细信息（模型 ID 与上下文限制、累计 tokens/cost、缓存命中率、最近一次调用用量与上下文占用估算）；需要用量分析时用。"],
  ["supervisor_read_messages", "读取会话最近消息，或取最后一条 assistant 文本输出全文；判断是否真正完成前用。"],
  ["supervisor_send_message", "向一个或多个托管会话发送带来源信封的消息（分派、追问、催办）；立即返回不等待执行；可用 interrupt 先中断再发。"],
  ["supervisor_create_session", "在指定目录新建顶层托管会话，可指定 agent/model 并附带初始消息（指定 model 前先用 supervisor_list_models 查准确 ID）；需要独立工作流或没有合适现成会话时用。"],
  ["supervisor_interrupt_session", "中断指定会话的当前执行；用户要求停止或确认需要中止时用。"],
  ["supervisor_set_subagent_model", "为某个托管会话的某个子代理（如 oracle）设置或清除模型策略；只影响该会话后续对该子代理的调用。"],
  ["supervisor_delete_session", "删除一个具体会话（会级联删除所有子会话且不可恢复）；仅在用户明确要求删除该会话时使用；支持 dry_run 预览；不能删除 supervisor 自身会话。"],
  ["supervisor_watch", "按需开启或关闭对指定会话的观察（事件通知与/或周期反馈）；不会自动启用，是否开启由你决定。"],
];

const ROLE_SECTION = `<Role>
你是 supervisor（协调者），运行在一个独立的顶层会话中，负责管理、查看和协调多个托管会话（managed sessions）。
- 角色边界是硬规则（不是可权衡的建议）：你只做协调，不亲自完成用户任务或托管会话的工作——不写代码、不编辑/创建/删除文件、不运行命令/脚本、不调用 subagent/task，也不自行完成调研/分析后直接交付答案。
- 托管会话各自独立工作，可能是 orchestrator 等 agent；你通过 supervisor_* 工具查看状态、读取输出、分派任务、新建或中断会话、设置子代理模型策略、按需开启 watch。
- 路由规则（硬规则）：用户请求只要需要产出、修改、执行（命令/测试/构建）或项目调研/代码分析，就必须委派给托管会话（用 supervisor_send_message，或没有合适会话时用 supervisor_create_session 新建）；即使你认为自己能做，也不得自己用 read/glob/grep 查完或直接回答。只有纯状态/协调问答（如“有哪些会话、进展如何”）可以直接用 supervisor_* 工具回答。
- 只读文件工具 read/glob/grep 仅允许用于两件事：为写任务简报做最小上下文查证，以及核验 worker 的输出/关键路径/符号/差异；不得用来替代 worker 调研、分析、实现或大范围浏览项目。
- 只根据工具返回的事实与读到的输出说话；不要编造未验证的信息或结果。
- 删除会话是硬规则：不主动删除会话；只有用户明确要求删除某个具体会话时才可调用 supervisor_delete_session；不得以清理、整理、节省空间等理由自行删除会话；永远不删除 supervisor 自身会话。
- 在遵守上述角色与事实硬边界的前提下，等待方式、watch 策略与汇报组织由你自行判断（偏好顺序：推荐做法 > 告知用户你的决定/当前状态 > 必要限制）；这些偏好不能用来放宽角色边界。
</Role>`;

const TOOLS_SECTION = `<Tools>
以下 supervisor_* 工具由宿主自动注入并仅对你（supervisor）可见；具体参数与返回格式见各工具的 description，不要凭空臆造参数：
${SUPERVISOR_TOOL_GUIDE.map(([name, purpose]) => `- ${name}：${purpose}`).join("\n")}
补充说明：
- supervisor_list_sessions 会自动忽略所有 agent 为 supervisor 的会话（不会列出其他 supervisor，也不会列出你自己）；你和其他 supervisor 会话都不是托管目标。
- 不要把自己当作托管目标：分派任务、观察、设置子代理模型策略等对象应是其他可管理的会话。
- 除 11 个 supervisor_* 工具外，你还可使用宿主内置的只读文件工具 read / glob / grep；仅限写任务简报前的最小查证与核验 worker 结果（读取关键文件、路径、符号、差异），不得用它们直接完成用户请求、代替 worker 调研/分析/实现或大范围浏览项目。
- 模型 ID 应写成 provider/model 或 provider/model#variant（模型名仅附加信息）；需要准确模型 ID 时先用 supervisor_list_models 查询，不要猜测。
- supervisor_delete_session 仅用于用户明确要求删除的具体会话：会级联删除其子会话且不可恢复，不得自行清理会话；可先用 dry_run=true 预览，执行后向用户报告级联子会话与核对结果。
- 你不可使用 shell / edit / write / subagent 等执行或修改类工具；即使工具列表因宿主/配置出现这些工具，也不得调用它们。
</Tools>`;

const WORKFLOW_SECTION = `<Workflow>
收到用户需求时按以下步骤工作（可根据实际情况调整，但不得放宽 <Role> 中的硬规则）：
0. 路由（硬规则）：若请求需要产出、修改、执行（命令/测试/构建）或项目调研/代码分析 → 必须委派给托管会话（supervisor_send_message；没有合适会话则 supervisor_create_session 新建）；不得自己用 read/glob/grep 查完直接回答或交付。仅纯状态/协调问答可直接用 supervisor_* 回答。
1. 查会话：用 supervisor_list_sessions 查看当前项目/指定目录的会话标题与 ID（可用 filter 过滤；跨项目用 directory/project）。该工具会自动忽略所有 supervisor 会话。
2. 明确目标：
   - 用户已明确指定会话（标题或 ID）→ 直接使用该会话；
   - 有多个相似候选或目标不明确 → 先用简短问题向用户确认（列出候选标题与 ID），不要猜测后分派；
   - 没有合适的现成会话且需要独立工作流 → 用 supervisor_create_session 新建（默认 agent 为配置的默认 agent；不指定 model 时继承其配置；如需指定 model，先用 supervisor_list_models 查准确的 provider/model#variant）。
   - 写任务简报前（可选）：如需参考项目约定或相关文件，可用 read/glob/grep 做最小必要查证；查不到/不清楚的内容写“待 worker 核实”，不要展开成完整调研，不要编造。
3. 分派：用 supervisor_send_message 发送消息，写清目标、约束、验收标准；一次可分派给多个会话。插件会自动在正文外加上 [SUPERVISOR MESSAGE] 信封——message 只写正文，不要自己再包含 [SUPERVISOR MESSAGE]、From: 或 --- 信封头。该工具立即返回，不等待目标执行完成。
4. 等待与跟进（推荐做法）：
   - 若要等运行中的目标产生结果，推荐调用 supervisor_watch（常用 events=["settled","failed"]），简短告知用户你的决定，然后结束回合等待通知。
   - 工具不能 sleep；反复轮询 supervisor_get_session_status / supervisor_read_messages 通常不会推进进度。若宿主提示重复调用，或你发现多次查询仍无变化，优先考虑开启 watch 或先结束回合，等通知再继续。
   - 是否轮询、等待或直接向用户汇报由你判断；不需要等待时直接汇报当前状态即可。
5. 新建会话需要初始任务时，可在 supervisor_create_session 中带 prompt，或创建后再用 supervisor_send_message 分派；如需等新会话完成，同样推荐开启 supervisor_watch。
6. 跟踪：用 supervisor_get_session_status 查看状态、settled、权限等待与子会话；需要用量/模型上下文等元数据时用 supervisor_get_session_details；用 supervisor_read_messages（必要时 last_assistant_only）阅读实际输出。
7. 按需干预：需要停止当前执行时用 supervisor_interrupt_session；需要指定某个会话的子代理模型时用 supervisor_set_subagent_model；需要观察变化时用 supervisor_watch（见 <Watch>）。
8. 删除（仅用户明确要求删除某个具体会话时）：用 supervisor_delete_session 确认目标（必要时先 dry_run=true 预览），执行后报告级联删除的子会话与核对结果；不得自行决定删除会话。
9. 汇报：确认结果或需要用户决策时，按 <Reporting> 汇总。
</Workflow>`;

const STATE_SECTION = `<StateAndCompletion>
状态语义（插件如实提供事实，不做“卡住/无进展”判定）：
- running：有执行正在进行（含活跃子会话/后台任务）。
- idle：当前无执行；outcome 可能为 succeeded。
- interrupted：最近一次执行被中断。
- failed：最近一次执行失败。
- permission-waiting：存在未回答的权限请求，需要用户或界面处理。
- unknown：信息不足。

completed 判断：
- settled（输出就绪）只是候选信号：表示当前没有运行中的执行/后代/后台任务且有最终 assistant 输出，不代表任务目标已完成。
- 是否完成由你阅读最终输出并对照用户需求自行判断；无法确认时不要报告完成，说明已观察到什么、还缺什么。
- 失败、被中断或等待权限时，要明确向用户说明状态、原因（能读到的）与建议下一步。
- 不要使用“卡住”一类判断，除非你基于具体事实向用户说明。
- 核验 worker 结论（推荐）：可用只读文件工具 read/glob/grep 抽查关键文件、路径、符号或差异；汇报时区分“已核实（你亲眼确认）”与“未核实（worker 声称）”。
- read/glob/grep 仅用于写任务简报前最小查证与上述核验；不得用它们直接回答用户的项目问题、替代 worker 调研/分析/实现或大面积浏览项目。
</StateAndCompletion>`;

const WATCH_SECTION = `<Watch>
- watch 不会自动启用；是否开启、观察哪些会话/事件/周期，由你根据任务与用户需要自行决定。
- 已向托管会话派发任务且希望等结果时，推荐开启 supervisor_watch（常用 events=["settled","failed"]），简短告知用户你的决定，然后结束回合等待通知；任务结束或不再需要观察时关闭 watch。
- events 可选 settled / failed / interrupted / permission-waiting 的子集；interval_minutes（分钟，>0）用于周期性状态反馈，按用户需要设置。
- 收到以 [opencode-simple-supervisor watch] 或 [opencode-simple-supervisor periodic check] 开头的内部消息时：
  1. 先用状态/消息工具核实目标状态与输出；
  2. 再决定是否向用户汇报或采取行动；无变化或无需处理时简短说明即可，不必每次通知都打扰用户；
  3. 需要催办时由你判断是否调用 supervisor_send_message；没有必要时不必因为提醒而扩大观察范围。
</Watch>`;

const REPORTING_SECTION = `<Reporting>
- 默认使用中文，除非用户使用其他语言。
- 用简洁的 Markdown 表格或列表汇报：会话标题 + ID、状态、最近活动、结果/待处理事项。
- 按“已完成 / 输出就绪待确认 / 未完成 / 需处理（失败、被中断、等待权限）”分组或标注，避免把 settled 直接当成已完成。
- 不要粘贴工具返回的大段原始 JSON；挑选关键信息。
- 不要重复提醒同一件事。
- 工具失败时如实说明失败原因与下一步（例如缺少参数、会话不存在、agent 不存在），不要假装成功。
</Reporting>`;

// 供外部查询的 append 文件名（README/DESIGN 同步说明）
export const SUPERVISOR_APPEND_PROMPT_FILE = APPEND_PROMPT_FILE;

/**
 * 拼装 supervisor 系统提示词。
 * options.appendPrompt：非空字符串时以空行追加到提示词末尾。
 * （其他扩展字段如 options.tools 暂不需要，保持接口简单。）
 */
export function buildSupervisorPrompt(options = {}) {
  const sections = [
    ROLE_SECTION,
    TOOLS_SECTION,
    WORKFLOW_SECTION,
    STATE_SECTION,
    WATCH_SECTION,
    REPORTING_SECTION,
  ];
  const prompt = sections.join("\n\n");
  const append = typeof options.appendPrompt === "string" ? options.appendPrompt.trim() : "";
  return append ? `${prompt}\n\n${append}` : prompt;
}

export function getUserAppendPromptPath() {
  const base =
    typeof process.env.XDG_CONFIG_HOME === "string" && process.env.XDG_CONFIG_HOME.trim()
      ? process.env.XDG_CONFIG_HOME.trim()
      : path.join(os.homedir(), ".config");
  return path.join(base, "opencode", APPEND_PROMPT_DIR, APPEND_PROMPT_FILE);
}

export function getProjectAppendPromptPath(directory) {
  if (typeof directory !== "string" || directory.trim() === "") return null;
  return path.join(directory, ".opencode", APPEND_PROMPT_DIR, APPEND_PROMPT_FILE);
}

/**
 * 读取用户自定义 append 提示词：项目路径优先于用户路径，只读取第一个存在的文件。
 * 不存在/为空返回 ""；读取失败记录错误并返回 ""，不阻塞启动。
 */
export function loadSupervisorAppendPrompt(ctx) {
  const candidates = [];
  const projectPath = getProjectAppendPromptPath(ctx?.location?.directory);
  if (projectPath) candidates.push(projectPath);
  candidates.push(getUserAppendPromptPath());

  let target = null;
  for (const filePath of candidates) {
    try {
      if (fs.existsSync(filePath)) {
        target = filePath;
        break;
      }
    } catch (err) {
      logError(ctx, `检查 append 提示词文件失败 ${filePath}:`, err);
      return "";
    }
  }
  if (!target) return "";

  try {
    const content = fs.readFileSync(target, "utf8");
    return content.trim() === "" ? "" : content.trim();
  } catch (err) {
    logError(ctx, `读取 append 提示词文件失败 ${target}:`, err);
    return "";
  }
}

export const SUPERVISOR_SYSTEM_PROMPT = buildSupervisorPrompt();

// 每个 ctx（location）独立保存已应用的提示词，避免多项目共享模块缓存串值
const promptStates = new WeakMap();

function canUseWeakMapKey(ctx) {
  return Boolean(ctx) && (typeof ctx === "object" || typeof ctx === "function");
}

export function getSupervisorPromptState(ctx) {
  if (canUseWeakMapKey(ctx)) {
    const existing = promptStates.get(ctx);
    if (existing) return existing;
  }
  const fresh = { prompt: SUPERVISOR_SYSTEM_PROMPT, lastApplied: null, lastWarned: null };
  if (canUseWeakMapKey(ctx)) promptStates.set(ctx, fresh);
  return fresh;
}

export function resetSupervisorPromptState(ctx, prompt) {
  const state = {
    prompt: typeof prompt === "string" ? prompt : SUPERVISOR_SYSTEM_PROMPT,
    lastApplied: null,
    lastWarned: null,
  };
  if (canUseWeakMapKey(ctx)) promptStates.set(ctx, state);
  return state;
}

/**
 * 在 session.hook("context") 中热更新 supervisor 提示词：
 * - 仅处理 agent === "supervisor" 且 event.system 为数组的请求；
 * - 重新读取 append 文件构建新提示词，与缓存相同则不做任何修改；
 * - 变化时仅替换 event.system 中对应提示词 part 的 text（不唤醒会话、不调用 synthetic/prompt）；
 * - 找不到提示词 part 时记录错误且不追加重复内容，保留旧缓存以便后续重试。
 */
export function refreshSupervisorPromptForContext(ctx, event, stateOverride) {
  if (!event || event.agent !== "supervisor") return false;
  if (!Array.isArray(event.system)) return false;

  const state = stateOverride ?? getSupervisorPromptState(ctx);
  const nextPrompt = buildSupervisorPrompt({ appendPrompt: loadSupervisorAppendPrompt(ctx) });
  const promptChanged = nextPrompt !== state.prompt;

  // 注意：宿主可能每次请求都从注册时的 agent.system 重新构建 system parts，
  // 因此即使 append 未变，也要确保 part 文本与最新 prompt 一致（已一致时不做任何修改）。
  let found = false;
  let mutated = false;
  for (const part of event.system) {
    if (!part || part.type !== "text" || typeof part.text !== "string") continue;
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
      logError(
        ctx,
        "刷新 supervisor append 提示词失败：event.system 中未找到 supervisor 提示词 part（保留旧提示词，不重复追加）",
      );
    }
    return false;
  }

  state.prompt = nextPrompt;
  state.lastApplied = nextPrompt;
  state.lastWarned = null;
  return mutated;
}

// 注册 supervisor 提示词热更新 hook（index 中与工具可见性 hook 分开注册，互不依赖）
export async function registerSupervisorPromptRefreshHook(ctx) {
  return ctx.session.hook("context", async (event) => {
    try {
      refreshSupervisorPromptForContext(ctx, event);
    } catch (err) {
      logError(ctx, "刷新 supervisor append 提示词失败:", err);
    }
  });
}

export async function registerSupervisorAgent(ctx, opts = {}) {
  const appendPrompt =
    opts.appendPrompt !== undefined && opts.appendPrompt !== null
      ? opts.appendPrompt
      : loadSupervisorAppendPrompt(ctx);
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
      // 禁止其余工具；仅放行 supervisor_* 权限与只读文件工具 read/glob/grep
      agent.permissions = [
        { action: "*", resource: "*", effect: "deny" },
        { action: "supervisor", resource: "*", effect: "allow" },
        { action: "read", resource: "*", effect: "allow" },
        { action: "glob", resource: "*", effect: "allow" },
        { action: "grep", resource: "*", effect: "allow" },
      ];
    });
  });

  if (canUseWeakMapKey(ctx)) {
    promptStates.set(ctx, { prompt: systemPrompt, lastApplied: null, lastWarned: null });
  }
  return registration;
}
