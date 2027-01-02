# opencode-simple-supervisor

Lightweight supervisor plugin for [OpenCode](https://opencode.ai) V2. It adds a coordination-only `supervisor` agent plus up to seventeen `supervisor_*` tools (dynamically enabled by host capabilities/config) for managing multiple top-level sessions.

一个轻量的 OpenCode V2 监督插件：通过一个只做协调的 `supervisor` agent 管理多个顶层会话——分派任务（queue/steer）、自动后台通知、查看进度/项目/用量、回复权限与表单、按用户要求管理定时任务、设置子代理模型策略。

- 目标环境：OpenCode V2 插件 API（核心下界 `v2.1.0`，全量 17 工具下界 `v2.4.5`；已在 `v2.6.7` / `v2.7.0` 环境验证）
- 与 `oh-my-opencode-slim` 2.2.x 兼容（无 agent / 工具重名，默认新建会话使用 `orchestrator`）
- 无外部运行时依赖；构建产物已提交在 `dist/`

## 特性

- **协调者，不干活**：`supervisor` 只负责分派、查看、汇总；被禁止写文件、编辑、运行命令、调用 `subagent`（仅约束 supervisor 自身，不限制托管会话使用子代理）。仅开放只读文件工具 `read` / `glob` / `grep` 用于了解项目与核验结果。
- **不限制子代理使用**：默认提示词要求不限制托管会话使用子代理；任务复杂或困难时可适当提醒它多使用子代理，任务简单时不用提子代理，让它自由选择。
- **会话管理**：列出/查找会话（含项目名称与 ID、状态、模型默认兜底）、读取状态与输出、发送带来源信封的消息（`delivery`: `queue`/`steer`，默认 `queue`）、新建/重命名/中断会话。新建时传 `title` 会创建即固定标题并回读确认、避免宿主自动命名模型调用（失败报错且不发初始消息）；不传则由宿主默认自动取名。
- **会话详情与用量**：所属项目/工作区/会话路径/项目目录、失败与中断原因、待处理权限摘要、`settled`（输出就绪候选）、模型 ID 与来源/上下文限制（模型名仅附加信息）、累计 tokens / cost、缓存命中率、最近一次调用用量与上下文占用估算。
- **同步只读旁问**：`supervisor_session_ask` 调用宿主 `ctx.session.generate`（v2.0.0 起；需宿主支持且未配置关闭）对托管会话当前上下文做一次 `/btw` 式同步问答；只读、不写目标历史、不创建会话/不发消息/不触发自动通知；目标不会收到/不知道/无记忆，回答仅作 supervisor 参考（不代表目标已回复/决定/承诺），不要回灌给目标或要求其反思“刚才的 ask”；要让目标执行请用 `supervisor_session_send` 发完整新指令。同步返回回答与 tokens/cost（计入目标仅为用量归属）；默认超时 180000ms（`session_ask_timeout_ms` 可配）；目标不能是 supervisor，运行中也允许；不能替代任务执行/状态核实。本工具不依赖 TUI `side_threads`。
- **能力与模型查询**：`supervisor_capabilities_get` 统一查看当前目录、`default_agent`、全局默认模型、agents（含默认模型/description/hidden）与模型列表（支持 provider/filter/include_variants/include_disabled 过滤）。会话无 `model` 时按“会话信息 → 最新 assistant 消息 → agent 默认模型 → 全局默认模型”解析并标注来源；状态/详情/列表不显示含糊的“未指定”。
- **谨慎删除会话**：`supervisor_session_delete` 仅在用户明确要求删除某个具体会话时使用；会级联删除子会话且不可恢复，支持 `dry_run` 预览与删除后核对，不能删除 supervisor 自身会话。
- **子代理模型策略**：为某个会话的某个子代理（如 `oracle`）固定模型；新子代理从创建时生效，旧模型子会话会被拒绝复用并给出原因与正确做法，不会中途切换模型。
- **自动后台通知**：`supervisor_session_send` 成功的目标与 `supervisor_session_create` 成功创建的会话会自动纳入后台通知追踪（内部 `store.trackTargets`，无需也无法手动订阅）；通知类型含 `settled`/`failed`/`interrupted`/`permission-waiting`/`form-waiting`，带最终输出摘要、失败/中断原因、完整权限请求或表单字段与回复方式。各 location 使用独立 scoped 存储键。
- **权限请求回复**：`supervisor_permission_reply` 按通知/详情中的请求 ID 回复 `once`/`always`/`reject`；先校验仍 pending，不自动批准，由 supervisor 按用户授权范围与风险决定。
- **表单/问题回复**：`supervisor_form_reply` 按 `form_id` 回答或取消待处理表单（OpenCode question/表单）；先刷新并校验归属/仍 pending，按字段校验必填、类型、options、multiselect、external；仅用户明确授权或规则明确时代填，否则转述用户等待决定。
- **定时任务（experimental）**：`supervisor_automation_create` / `supervisor_automation_list` / `supervisor_automation_delete` 封装宿主 `ctx.experimental.automation`（触发 at/every/cron/event，动作 prompt/shell/code）；仅在用户明确要求或约定时创建/删除；delete 只能删除当前 supervisor 创建的任务。
- **精简的默认提示词**：六段各有唯一权威——`<Role>` 硬边界与决策权限、`<Tools>` 已启用工具参数/效果（动态过滤）、`<Workflow>` 步骤顺序、`<StateAndCompletion>` 状态与 settled 判定、`<AutoNotifications>` 通知协议与权限/表单口径、`<Reporting>` 最低汇报结构与内容；跨段重复与冲突已收敛。
- **提示词可扩展**：`supervisor_append.md` 追加自定义规则（用户级 + 项目级叠加，项目级在后），**下一次模型请求生效、不唤醒会话**。
- **清晰的边界**：工具仅对 `supervisor` 可见；`supervisor_session_list` 自动忽略所有 supervisor 会话；supervisor 会话标题固定为 `<项目目录名> supervisor`（如 `bilibili鱼灾屏蔽 supervisor`、`Agent supervisor`；无项目名时为 `supervisor`）。
- **克制啰嗦**：复杂任务/需求的简报可提醒托管会话不要长篇大论地回复、直接给出结论与重点；supervisor 自己的汇报在复杂需求下同样简洁突出重点；不设字符数/字数之类的硬性上限。
- **不替你做决定**：不自动创建 supervisor、不自动创建定时任务、不自动回复权限请求、不自动判断“卡住”或“任务完成”；`settled` 只是候选信号（输出就绪，带摘要），是否完成由 supervisor 阅读输出判断。

## 安装

需要 OpenCode V2（`opencode plugin` 命令可用）。安装后重启 OpenCode 或新建会话。

### 方式 A：`opencode plugin add`（npm）

包发布到 npm 后：

```bash
opencode plugin add opencode-simple-supervisor
# 或指定版本
opencode plugin add opencode-simple-supervisor@2.0.0
```

### 方式 B：本地构建 / 开发（当前最稳妥）

OpenCode 官方文档也支持 Git 包 specifier（如 `github:owner/repo`），但本地 OpenCode v2.6.7 实测 `opencode plugin add github:...` 会在 `git dep preparation` 阶段失败（宿主内置 npm CLI 报 `Unrecognized flag ... in command opencode`）。在宿主修复前，建议 clone 后使用本地插件，或等 npm 发布后用方式 A：

```bash
git clone https://github.com/chenxi-Eumenides/opencode-simple-supervisor.git
cd opencode-simple-supervisor
npm run build
mkdir -p ~/.config/opencode/plugins
cp dist/opencode-simple-supervisor.js ~/.config/opencode/plugins/opencode-simple-supervisor.js
```

或者把本地目录加入 `opencode.jsonc`：

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "./opencode-simple-supervisor"
  ]
}
```

### 方式 C：`opencode.jsonc` 手动配置（已发布包）

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "opencode-simple-supervisor"
  ]
}
```

> Git spec（`github:chenxi-Eumenides/opencode-simple-supervisor`、`git+https://github.com/chenxi-Eumenides/opencode-simple-supervisor.git#main`）在官方文档中受支持；若你的 OpenCode 版本没有上述 npm CLI 问题，也可直接使用。

## 快速开始

1. 打开一个新会话，在 agent 选择器中选择 **`supervisor`**（或 `opencode run --agent supervisor ...`）。
2. 直接用自然语言和它对话，例如：

```text
看看当前项目有哪些会话，谁在跑？

把这件事交给「重构后端接口」会话：先定位问题原因，给出最小修复方案，完成后汇报。

帮我盯着上面那个会话，结束后汇总给我。

把那个会话的 oracle 子代理换成 provider/model。
```

3. supervisor 会自己决定查看、分派、等待与汇报方式；`supervisor_session_send` / `supervisor_session_create` 成功后会自动把目标纳入后台通知追踪（`settled`/`failed`/`interrupted`/`permission-waiting`/`form-waiting`），通常结束回合等待通知即可；收到通知后先核实，再汇报或行动。

> 插件**不会**自动创建 supervisor 会话，也**不会**自动创建定时任务；后台通知追踪由发送/新建自动完成，不会自行判断任务完成，也不会自动回复权限请求或代填表单。

## 工作原理

```text
用户 ──▶ supervisor session（supervisor agent）
              │  仅 supervisor_* + read/glob/grep
              ├── 查看/读取/发送/新建/中断 ──▶ 托管会话（顶层会话，默认 orchestrator）
              │                                   └── 子会话（subagent）
              ├── 自动后台通知（发送/新建自动追踪）──────▶ 推回 supervisor 会话
              ├── 权限回复 / 定时任务（experimental）──────────▶ 宿主 API
              └── 子代理模型策略 ──────────────▶ 拦截 subagent 调用
```

- **supervisor agent**：`id = supervisor`，`mode: primary`，只拥有 `supervisor_*` 工具与只读文件工具 `read/glob/grep`。其他 agent 看不到 `supervisor_*` 工具（通过 `session.hook("context")` 过滤 + 工具内再校验）。
- **托管会话（managed session）**：普通的顶层会话（通常是 omo-slim 的 `orchestrator` 会话），保持自己的完整工具与上下文。插件不会自动改写它们的 agent 或模型，也不会自动改写标题；`supervisor_session_create(title)` 会显式固定标题以避免宿主自动命名模型调用，`supervisor_session_rename` 可显式重命名（不能创建 `agent=supervisor` 的会话，也不能重命名任何 supervisor 会话）；删除仍需用户明确要求。
- **supervisor 会话标题固定为 `<项目目录名> supervisor`**，便于在列表中识别且可预期（例：项目目录 `.../bilibili鱼灾屏蔽` → `bilibili鱼灾屏蔽 supervisor`；`.../Agent` → `Agent supervisor`；无项目名时为 `supervisor`）。项目名取目标会话 `location.directory` 的目录名（basename），会话无 location 时回退 `ctx.location.project.directory`，再回退 `ctx.location.directory`；不依赖 `project.name`。标题在创建、`session.renamed`（检测到标题被宿主改写时写回固定值）、首次执行结束及启动扫描时纠偏（不再依赖旧 `session.updated` 事件），**不受首条用户消息或自动起名影响**。自动置顶（pin）不实现：OpenCode 的 pin 是客户端本地状态（TUI 存在 `~/.local/state/opencode/session.json`），没有服务端 API；需要置顶请在客户端手动 pin。
- **自动读取项目说明**：supervisor 是标准宿主会话，OpenCode 会自动把 `AGENTS.md` 等 instructions 注入它的上下文并自动更新。
- **不抢工作**：supervisor 不执行代码；只读工具用于写清任务简报、核验输出，不用于代替 worker 实现。

## 工具

最多 17 个 `supervisor_*` 工具（按宿主能力与配置动态启用；禁用工具不会进入模型工具清单/提示词，陈旧调用隐藏 stub 会返回明确禁用原因）：

| 工具 | 参数（默认值） | 说明 |
|---|---|---|
| `supervisor_session_list` | `directory?`, `project?`, `filter?`, `include_children=false`, `limit=20`（最大 100） | 列出会话；**自动忽略所有 `agent === "supervisor"` 的会话**并在输出注明忽略数量。默认当前目录顶层会话；每条显示 `[state] 标题 (id)`、`agent`/`outcome`/`model`（缺省用 agent 或全局默认兜底并标注默认）/`updated`、`project=项目名 (projectID)` 与 `dir`；`filter` 匹配 id/title/agent/directory/projectName/projectID；不替代详情工具 |
| `supervisor_capabilities_get` | `directory?`, `provider?`, `filter?`, `include_variants=true`, `include_disabled=false` | 统一查询当前目录、配置 `default_agent`、全局默认模型（失败标注未知）、Agents（id/name/mode/默认模型/description/hidden）与模型列表（模型 ID/变体/名称/状态，支持 provider/filter/include_variants/include_disabled）；写任务简报前确认可用子代理/模型或查模型时使用 |
| `supervisor_session_status` | `session_id?` \| `session_ids?`, `include_descendants=false`, `include_output=true` | 查询一个或多个会话快照：状态、`settled`、项目/工作区字段、权限等待（含待处理请求详情、request id 与 `supervisor_permission_reply` 回复方式）、表单等待（含 form_id 与 `supervisor_form_reply` 回复方式）、活跃子会话、失败/中断原因、最后输出摘要（约 500 字符）；模型行显示解析后的 `模型 ID` 及来源说明 |
| `supervisor_session_details` | `session_id` | 单个会话详细信息：会话名称/ID、状态/outcome/settled、所属项目（projectName 与 projectID）、工作区/会话路径/项目目录、父会话、agent、模型 ID（默认兜底+来源）与上下文限制、失败/中断原因、待处理权限与表单摘要、累计 tokens/cost、缓存命中率、最近一次调用、上下文占用估算、子会话数量 |
| `supervisor_session_messages` | `session_id`, `limit=10`（最大 50）, `last_assistant_only=false` | 读取最近消息或最后一条 assistant 文本全文（最长 12000 字符）；assistant 失败时显示错误原因 |
| `supervisor_session_ask` | `session_id`, `question` | **同步只读旁问**（宿主 `ctx.session.generate`，v2.0.0 起；语义类似 TUI `/btw`；需启用条件：宿主支持 `session.generate` 且 `session_ask_enabled` 不为 `false`）：用目标当前上下文/当前模型回答，不调用工具、不写目标历史、不创建会话、不发消息、不触发自动通知；**目标不会收到/不知道/无记忆**，回答仅返回给 supervisor 参考（不代表目标已回复/决定/承诺），不要回灌或要求目标反思“刚才的 ask”；要让目标执行请用 `supervisor_session_send` 发完整新指令。同步返回“回答 + tokens（计入目标仅为用量归属）+ cost”；目标必须存在且不是 supervisor，运行中也允许（当前上下文快照）；默认超时 180000ms（`session_ask_timeout_ms` 可配），超时不取消宿主请求并可能计入目标用量；不能替代任务执行/状态核实 |
| `supervisor_session_send` | `session_id?` \| `session_ids?`, `message`, `interrupt=false`, `delivery="queue"` | 以 `[SUPERVISOR MESSAGE]` 来源信封发消息；`message` 须自包含，不要引用/复述旁问结果或要求目标反思“刚才的 ask”；`delivery`: `queue`（默认，等目标当前工作完成后按序处理）或 `steer`（目标下一次模型调用前插入，即使正在工作）；成功发送的目标自动纳入后台通知追踪；立即返回；不能发给 supervisor 自身 |
| `supervisor_session_create` | `title?`（≤200 字符）, `prompt?`, `agent?`, `model?`, `directory?`, `subagent_models?` | 新建顶层会话；`agent` 默认配置 `default_agent`（初始 `orchestrator`），禁止 `agent=supervisor`；不传 `model` 时继承/解析默认模型。**传 `title`**（trim 非空）时创建即带标题、回读确认（不符则 `update` 修正并再回读，失败报错且不发初始消息）并注册固定标题，避免宿主自动命名模型调用，标题确认后才发送 prompt；**不传 `title`** 则保持宿主默认自动取名（不改标题/不固定）。`subagent_models` 为 `{ [agent]: "provider/model[#variant]" }`：在发送初始消息前批量写入子代理模型策略（无效或写入失败会报错且不发初始消息/不注册通知追踪）。初始消息用 `queue`；创建成功自动纳入后台通知追踪；返回 id/title/agent/模型 ID（含来源）/子代理模型策略/directory |
| `supervisor_session_interrupt` | `session_id` | 中断指定会话的当前执行；不能中断 supervisor 自身 |
| `supervisor_subagent_set_model` | `session_id`, `subagent`, `model` | 设置/清除 `(会话, 子代理) -> model` 策略；`model: null` 清除 |
| `supervisor_session_delete` | `session_id`, `dry_run=false` | **仅当用户明确要求删除某个具体会话时才可调用**；不得自行清理/删除会话；会级联删除所有子会话且不可恢复；不能删除 supervisor 自身会话；`dry_run=true` 只预览；删除后清理本 supervisor 的通知归属与内部标记，并核对目标与子会话是否已不存在 |
| `supervisor_session_rename` | `session_id`, `title`（非空，trim，≤200 字符） | 重命名非 supervisor 托管会话标题并回读核对（回读不一致如实提示）；已有固定标题时先同步更新固定标题（update 失败恢复旧值）；**不能重命名 supervisor 自身或任何 supervisor 会话** |
| `supervisor_permission_reply` | `session_id`, `request_id`, `decision="once"\|"always"\|"reject"`, `message?`（≤1000 字符） | 回复指定会话的待处理权限请求；先校验仍 pending（含 `refreshPendingPermissions`），成功清理本地记录；不自动批准；错误明确（无 pending/无 API/回复失败） |
| `supervisor_form_reply` | `session_id`, `form_id`, `answer?`, `cancel?`, `message?`（≤1000，仅 cancel） | 回复或取消待处理表单/问题（OpenCode question/表单）；先刷新并校验归属且仍 pending；`answer` 与 `cancel=true` 二选一；按 `form.fields` 校验必填、string/number/integer/boolean/multiselect 类型、options 可选值、multiselect minItems/maxItems、external 字段不可提交；成功清理本地记录；仅用户明确授权/规则明确时代填，否则转述用户等待 |
| `supervisor_automation_create` | `name`, `trigger`, `action`, `target_session_id?`, `expires?`, `timeout?`, `state?` | 创建定时任务（宿主 experimental automation；仅用户明确要求时）。`trigger`: `{type:"at",at,tz?}` / `{type:"every",every,tz?}` / `{type:"cron",cron,tz?}` / `{type:"event",server,event,args?}`；`action`: `{type:"prompt",prompt,to?}` / `{type:"shell",command}` / `{type:"code",code,args?}`；`target_session_id` 在 prompt 且无 `action.to` 时映射 `action.to={session}`，未给时默认提醒当前 supervisor 会话 |
| `supervisor_automation_list` | `automation_id?`, `all=false` | 列出定时任务：默认仅当前 supervisor 创建的（`sessionID`）；`all=true` 按项目目录列全部；指定 `automation_id` 查看单条详情（trigger/action 摘要、target、nextDueAt、expires、timeout、status、runCount、lastRunAt、lastOutcome、lastOutput 摘要、running、state）；找不到报错 |
| `supervisor_automation_delete` | `automation_id`, `dry_run=false` | 删除定时任务（不可恢复）；仅允许删除当前 supervisor 会话创建的任务（按当前会话列表确认归属）；`dry_run=true` 只预览；执行后重新列表核对是否已不存在并报告剩余自有任务数量；仅在用户明确要求或约定时使用；即使过期也不得自行清理 |

可选工具的启用条件（不满足即自动隐藏，配置无法凌驾于宿主缺失之上）：
- `supervisor_session_ask`：`ctx.session.generate` 且 `session_ask_enabled !== false`；
- `supervisor_permission_reply`：`ctx.permission.reply`；`supervisor_form_reply`：`ctx.session.form.list/reply/cancel`；
- `supervisor_subagent_set_model`：`ctx.tool.hook`；`supervisor_session_rename` / `supervisor_session_create`：`ctx.session.update`；`supervisor_session_delete`：`ctx.session.remove`；
- `supervisor_automation_*`：对应 `ctx.experimental.automation.create/list/delete` 且 `automation_enabled !== false`。

查看类工具的定位：

- `supervisor_session_list`：快速浏览/查找会话（状态/outcome/标题/ID/agent/模型默认兜底/项目名称与 projectID/目录/更新时间）。
- `supervisor_session_status`：某个/多个会话的当前状态快照（状态、`settled`、权限等待、子会话、失败/中断原因、最后输出摘要、模型 ID）。
- `supervisor_session_details`：单个会话的归属与用量元数据（项目/工作区/会话路径/项目目录、父会话、模型 ID 与来源、上下文限制、失败/中断原因、待处理权限、tokens、成本、缓存命中、最近一次调用、上下文占用）。
- `supervisor_capabilities_get`：环境能力（目录、default_agent、全局默认模型、agents、模型/变体）。
- `supervisor_session_ask`：对单个托管会话当前上下文的同步只读旁问（目标不会收到/不知道/无记忆；答案仅参考、不可回灌；不写历史、不创建/通知；不是任务执行/核实替代）。

### 投递时机（delivery）

- 不拆成两个工具：`supervisor_session_send` 用单个可选参数 `delivery`（`"queue"` | `"steer"`，默认 `"queue"`），因为目标校验、来源信封、`interrupt`、错误处理完全相同，只差投递时机；单参数避免重复 schema 与提示词膨胀，且默认值保守不意外插话。
- `queue`（默认）：等目标当前工作完成后按序投递，适用于常规分派、追问、催办。
- `steer`：在目标下一次模型调用前插入（即使目标正在工作），适用于紧急引导/纠偏。
- 非法值报明确错误；返回值注明 `delivery`。`supervisor_session_create` 的初始消息固定使用 `queue`（新会话空闲，无差异）。

### 模型 ID 与解析兜底

- 模型 ID 统一写法 `provider/model` 或 `provider/model#variant`（模型 `id` 自身可包含 `/`，如 `magpie/opencode-go/deepseek-v4.1-flash`）；模型名只作附加信息。
- 需要模型/变体/agent 列表或过滤模型统一用 `supervisor_capabilities_get`（原独立的模型列表工具已合并删除；provider/filter/include_variants/include_disabled 能力全部保留）。
- 状态/详情输出使用解析后的 `模型 ID: ...`（无显式 model 时显示默认/推断模型并标注来源），解析不到才显示 `未知`；`supervisor_session_list` 对缺省模型按 agent/全局默认兜底并在 `model=` 后标注 `（默认: agent_default/global_default）`，不显示含糊的“未指定”。
- 会话 `model` 缺失时按优先级解析并记录来源（`modelSource`）：
  1. 会话信息 `info.model` → `session`
  2. 最新一条带 `model` 的 assistant 消息 → `latest_message`
  3. `ctx.agent.list()` 中该会话 agent 的默认 `model` → `agent_default`
  4. `ctx.model.default` 全局默认 → `global_default`
- 所有兜底调用都有 try/catch（失败记录日志且不让工具失败）；`ctx.model.list` 先按会话目录查询，抛错或返回空时回退无参全局查询。
- `supervisor_session_create` 创建后会回读会话信息；仍无 `model` 且未显式指定时用上述 agent 默认 → 全局默认解析并写入缓存；显式指定但创建结果未回读到时标注来源 `requested`；完全无法解析时显示 `未知` 并提示用 `supervisor_capabilities_get` 查询。
- 能力边界：主模型只能在创建会话时用 `supervisor_session_create(model=...)` 指定；已有会话没有修改主模型的工具（切换主模型需新建会话）；`supervisor_subagent_set_model` 仅调整子代理模型策略。

### 删除会话安全约束

- 只有用户明确要求删除某个具体会话时才允许调用 `supervisor_session_delete`；不得以清理、整理、节省空间等理由自行删除会话；永远不删除 supervisor 自身会话。
- 删除会级联删除所有子会话（`ctx.session.remove` 语义）且不可恢复；`dry_run=true` 只展示目标信息与级联子会话列表。
- 执行后会清理本地状态缓存（`forgetSessions`）并尽力清理当前 supervisor 的自动通知归属与内部去重/确认标记；随后逐个核对目标与已列出的子会话，输出“已不存在”或“仍可读取（需检查）”。

### 状态与 `settled`

状态优先级：`permission-waiting` > `running`（事件运行中，或 `time.busy` 晚于 `time.idle`；`time.idle` 缺失时按 busy 处理）> `failed` > `interrupted` > `idle` > `unknown`。

`settled`（“输出就绪”）需要同时满足：本会话不在运行、无未决权限、无排队的 inbox 消息（`session.inbox.*`）、所有后代会话不在运行/不等待权限/无运行中的后台 job 或 shell、本会话无运行中的 job/shell、`outcome === "succeeded"`、上下文不存在未回答表单（`ctx.session.form.list`）且存在 assistant 文本输出。**`settled` 只是候选信号，不代表任务目标完成**；是否完成由 supervisor 阅读输出（通知带 `last_output_summary`）并对照需求判断。

失败与中断原因：`session.execution.failed` / `session.step.failed` 的错误、`session.execution.interrupted` 的原因会被记录；状态/详情输出 `失败原因`/`中断原因`（并尽量从最近 assistant 消息错误兜底），缺失时显示 `未知（宿主未提供错误信息）`。

项目字段：`supervisor_session_details`/`supervisor_session_status` 返回并展示 `projectName`、`projectID`、工作区、会话路径、项目目录（不可得时标注“未知”）；`supervisor_session_list` 每条显示项目名称 (projectID) 与目录。

插件不做“卡住 / 长时间无进展”判定；只如实提供状态与时间信息。

### 用量口径（`supervisor_session_details`）

- 会话累计 tokens 来自 `SessionInfo.tokens`：`total = input + output + reasoning + cache.read + cache.write`；`cost` 原样显示（USD）。
- **缓存命中率** = `cache.read / (input + cache.read + cache.write) × 100%`（分母为 0 时显示未知）。注意这是基于会话**累计** tokens。
- 最近一次调用取自 `ctx.session.context()` 中最后一条带 `tokens` 的 assistant 消息，不输出消息正文。
- **最近一次输入上下文** = 最近调用 tokens 的 `input + cache.read + cache.write`；模型限制来自 `ctx.model.list({ location: { directory } })` 的 `limit.context`。占用率 = 最近一次输入上下文 / `limit.context` × 100%；限制未知时只给数值。
- 任何字段缺失都标注“未知”，不会让工具失败。

## 配置

配置文件均为可选 JSON：

- 用户配置：`$XDG_CONFIG_HOME/opencode/opencode-simple-supervisor.json`（默认 `~/.config/opencode/opencode-simple-supervisor.json`）
- 项目配置：`<项目目录>/.opencode/opencode-simple-supervisor.json`

```json
{
  "default_agent": "orchestrator",
  "debug": false,
  "session_ask_timeout_ms": 180000,
  "session_ask_enabled": true,
  "automation_enabled": true
}
```

| 字段 | 说明 |
|---|---|
| `default_agent` | `supervisor_session_create` 未传 `agent` 时的默认 agent，兜底 `"orchestrator"` |
| `debug` | 为 `true` 时输出调试日志；也可设置环境变量 `OPENCODE_SUPERVISOR_DEBUG=1` |
| `session_ask_timeout_ms` | `supervisor_session_ask` 同步旁问超时（毫秒），默认 `180000`（3 分钟）；仅接受有限正数，无效值忽略并回退上层 |
| `session_ask_enabled` | 是否启用 `supervisor_session_ask`（boolean，默认 `true`；仅 user/project/ctx.options）；设为 `false` 时即使宿主支持也禁用并记录原因 |
| `automation_enabled` | 是否启用 `supervisor_automation_*`（boolean，默认 `true`；仅 user/project/ctx.options）；设为 `false` 时即使宿主支持也禁用并记录原因 |

`default_agent` 优先级（从低到高）：兜底 `"orchestrator"` → 用户配置 → 项目配置 → 环境变量 `OPENCODE_SUPERVISOR_DEFAULT_AGENT` → 插件条目 `ctx.options.default_agent`。

`session_ask_timeout_ms` 优先级（从低到高）：兜底 `180000` → 用户配置 → 项目配置 → 环境变量 `OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS` → 插件条目 `ctx.options.session_ask_timeout_ms`（数字字符串也接受并取整）。`session_ask_enabled` / `automation_enabled` 为布尔配置（默认 `true`），读取 user → project → `ctx.options`；非布尔值忽略。低版本宿主即使配置开启，对应能力缺失时工具仍会自动隐藏并记录原因。

配置读取失败只记录日志并继续，不阻塞启动。

## 自定义提示词（`supervisor_append.md`）

向 supervisor 系统提示词末尾追加自定义 Markdown（例如项目约定或“传声筒/改写”规则）：

- 用户级（全局）：`$XDG_CONFIG_HOME/opencode/opencode-simple-supervisor/supervisor_append.md`
- 项目级：`<项目目录>/.opencode/opencode-simple-supervisor/supervisor_append.md`

行为：

- **叠加顺序：用户级（全局）在前，项目级在后**；两处都存在且非空时用空行拼接后追加到基础提示词末尾；只存在一个时使用该文件；空白文件忽略。
- 读取失败记录错误日志，并继续使用另一处可用内容；不会因为一个文件失败而丢失另一处规则。
- **热更新**：每次 supervisor 模型请求时重新读取；内容变化后仅替换本次请求的 system 提示词部分，**下一次请求生效、不唤醒会话**。
- 宿主对 `AGENTS.md` 等 instructions 的更新由 OpenCode 自动处理，与本机制并行不冲突。

示例：

```markdown
## 项目约定
- 向用户汇报时，同时给出每个会话的最近一次 checkpoint 摘要。
- 除非用户明确要求，不要自动给托管会话发催办消息。
```

## 子代理模型策略

通过 `supervisor_subagent_set_model` 设置 `(session_id, subagent) -> provider/model[#variant]`，持久化在 `ctx.storage` 的按 location 隔离键 `policies:<locationKey>`。

- 拦截 `subagent` 调用（v2 宿主 `agent` 参数）：
  - **新建子代理**（无 `input.sessionID`）：注入策略模型，子会话从创建起使用新模型。
  - **复用旧子代理**（有 `input.sessionID`）：若旧子会话模型与策略一致则放行；不一致则抛错阻止，并返回“发生了什么 / 为什么 / 正确做法（省略 `sessionID` 新建子代理，或让 supervisor 调整策略）”。
- 不会中途切换正在运行的子代理；策略变更只影响后续调用。
- 若无法读取旧子会话信息，会阻止复用并提示新建，避免策略静默失效。

## 后台自动通知（内部追踪）

- **自动追踪**：`supervisor_session_send` 成功的目标与 `supervisor_session_create` 成功创建的会话会自动调用内部 `store.trackTargets(supervisorSessionId, targets)` 追加通知归属（幂等，不覆盖已有数据）；追踪失败只记录日志并在返回中提示“后台自动通知注册失败（不影响操作）”，不阻断发送/创建。v2 不再提供手动 watch 工具或 `auto_watch` 参数。
- **通知事件**（固定）：`settled` / `failed` / `interrupted` / `permission-waiting` / `form-waiting`。
- 通知通过 `ctx.session.synthetic` 注入 supervisor 会话，以 `[opencode-simple-supervisor] 会话通知` 开头（`event`、`session: 标题 (ID)`、`state (outcome)` 与事件专属信息）：
  - `settled` 带 `last_output_summary`（最终输出摘要）；
  - `failed` 带 `error` / `failure_reason`；`interrupted` 带 `reason`；
  - `permission-waiting` 带完整请求（`permission` action/resources、`request`、`save`、`message`、`source`、`metadata`、`options`）与 `supervisor_permission_reply(...)` 回复方式；
  - `form-waiting` 带 `form_id`、`form_title`、`metadata` 与字段列表（key/type/required/options/custom 等）及 `supervisor_form_reply(...)` 回复方式。
- `settled` 稳定性：`handleSessionEvent` 在活动事件（执行/步骤开始、inbox enqueued/delivered/cancelled、job 更新、shell 开始、权限 asked/replied、failed/interrupted 等）及 `session.synthetic` 时清除 settled 标记与确认定时器，避免瞬时误报；`isSettledDetailed` 检查排队 inbox、活跃 job（含 childSessionID 归属）、shell、未回答表单与权限。settled 检查通过后启动 `settledGraceMs`（默认 2000ms）确认定时器，回调复核 `state==="idle" && outcome==="succeeded" && settled===true` 且无 pending inbox/表单/权限才发送；`notifiedSettled` 去重（每轮只通知一次，重新进入活动后重置），发送失败删除标记可重试；复核未通过不发送。通知带 `last_output_summary`，仍只是“输出就绪”信号，需核实是否真正完成。
- `permission-waiting` 按**权限请求 id** 去重：`permission.asked` 后延迟约 1.5s 确认仍 pending 才通知；`permission.replied` 取消待检查与去重。`form-waiting` 同理按 `formID` 去重并在 `form.replied`/`form.cancelled` 时清理；延迟确认后仍 pending 才通知。
- **多 location 隔离**：存储按 location 分 key（`watches:<locationKey>` / `policies:<locationKey>`，仅内部通知归属与策略），各实例只读写本 location 的 scoped key。
- 若宿主事件流不提供 `experimental.job.updated` / shell 事件，`settled` 判定降级为执行事件 + 子会话 + 上下文中的 shell 消息。

## 权限与安全

- `supervisor` 工具可见性：在 `session.hook("context")` 中按 `event.agent` 过滤——非 `supervisor` 删除全部 `supervisor_*`；`supervisor` 只保留 `supervisor_*` 与 `read` / `glob` / `grep`。工具 `execute` 内再次校验 `context.agent === "supervisor"`。
- 不提供 shell / edit / write / apply_patch / subagent 给 supervisor。
- 消息来源以 `[SUPERVISOR MESSAGE]` 信封标注；策略错误的拦截消息会说明原因与正确调用方式。
- 权限请求回复：`supervisor_permission_reply` 先校验请求仍 pending（state 缓存 + `refreshPendingPermissions` 调 `ctx.permission.list`），再调 `ctx.permission.reply({sessionID, requestID, decision, message?})`，成功后 `clearPendingPermission`；不会自动批准任何请求，由 supervisor 按用户授权范围与风险决定（优先 `once`，不擅自 `always`，不确定时报告用户等待指示；`reject` 可在 `message` 写原因/替代方案）。错误信息明确（未找到待处理请求/缺 API/回复失败）。
- 表单回复：`supervisor_form_reply` 先 `refreshPendingForms` 并校验表单属于该会话且仍 pending；`cancel=true` 调 `ctx.session.form.cancel({sessionID, formID, message?})`，否则校验 `answer` 后调 `ctx.session.form.reply({sessionID, formID, answer})`，成功后 `clearPendingForm`；校验失败不调用宿主。表单问题常需用户决策：仅用户明确授权或规则明确时代填，否则转述用户等待决定；`external` 字段不能提交值。
- 定时任务：基于宿主 `ctx.experimental.automation.create/list/delete`（experimental，delete 参数为 `{automationID}`）；仅在用户明确要求/约定时创建；`target_session_id` 仅用于 prompt 动作，未指定目标时默认提醒发起创建的 supervisor 会话。`supervisor_automation_delete` 仅允许删除当前 supervisor 会话创建的任务，先按会话列表确认归属，`dry_run=true` 只预览；执行后重新列表核对并报告剩余自有任务数量；不可恢复。
- 不存储消息正文；`ctx.storage` 只读写本 location 的 scoped key：
  - `policies:<locationKey>`、`watches:<locationKey>`（`locationKey` 为规范化 `ctx.location.directory` 的路径哈希；无 location 时为 `default`），各 location 互不干扰；
  - `policies:<locationKey>` 保存子代理模型策略；`watches:<locationKey>` 是内部自动通知归属表（条目仅 `{supervisor_session_id, target_session_id, updated_at}`，不含事件/周期/目录字段），仅读写本 location 的 scoped key。

## OpenCode 版本与能力兼容

插件不做硬版本号 gate，而是启动时用 `detectHostCapabilities(ctx)` 按函数存在性探测能力（`src/capabilities.js`），再按 `resolveToolAvailability` 解析可用工具：

| 能力 / API | 首次可用版本 | 依据 |
|---|---|---|
| V2 插件 API 首个稳定版（`session.get/context/prompt/create/interrupt/synthetic/hook`、`agent.transform/list`、`tool.transform/hook`、`event.subscribe`（无 types 过滤）、`storage`、`permission`、`session.generate`） | `v2.0.0`（tag `v2.0.0`） | V2 插件 API 基线 |
| `session.update`、顶层 `ctx.model` | `v2.0.4` | 版本记录 |
| `session.remove` | `v2.0.22` | PR #52387 |
| `session.list` | `v2.1.0` | PR #56264 |
| `event.subscribe({ types })` | `v2.2.0` | 当前代码未使用 `types` 参数 |
| `experimental.job.updated` | `v2.4.0` | 版本记录 |
| `ctx.experimental.automation.*` | `v2.4.1` | PR #65747 |
| `ctx.session.form.*` | `v2.4.5` | PR #67863 |

- **核心下界**：`v2.1.0`（核心必需 API 见 `CORE_REQUIRED_CAPABILITIES`：`session.list/get/context/prompt/create/interrupt/update/remove/synthetic/hook`、`event.subscribe`、`agent.transform/list`、`tool.transform`、`model.list/default`、`storage.get/set`；任一缺失时 setup 明确报错并拒绝启动）。
- **全量 17 工具下界**：`v2.4.5`。
- **实机验证环境**：`v2.6.7` / `v2.7.0`；更早版本未实机测试，仅按上述能力探测支持（不声称下载/安装过旧版）。
- 可选能力缺失策略：按探测自动隐藏对应工具并记录原因；配置 `session_ask_enabled` / `automation_enabled`（默认 `true`）可手动关闭，关闭后即使宿主支持也隐藏。隐藏工具不进入模型工具清单与提示词；陈旧调用命中隐藏 stub 时返回明确禁用原因；`supervisor_capabilities_get` 输出格式保持不变。

## 兼容性与限制

- 在 OpenCode `v2.6.7` / `v2.7.0` 隔离环境中测试（源码支持核心下界 `v2.1.0`、全量下界 `v2.4.5`）；需要 V2 插件 API（`ctx.session.hook("context")`、`ctx.tool.transform` 等）。
- 与 `oh-my-opencode-slim` 2.2.x 兼容：无 agent/工具重名；新建托管会话默认 `orchestrator` 并继承其模型；`supervisor` 不调用 `subagent`，避免被 omo-slim 的 task-session-manager 纳入。
- 自动置顶（pin）不可用：无服务端 pin API；固定标题为 `<项目目录名> supervisor`（无项目名时 `supervisor`），需要置顶请手动操作。
- 不做“卡住”自动判定、不自动催办、不自动判定完成、不自动回复权限请求。
- 定时任务依赖宿主 experimental automation API（`ctx.experimental.automation.create/list/delete`）；宿主缺失或配置关闭时相关工具自动隐藏（不进入模型工具清单/提示词），陈旧调用由隐藏 stub 返回明确禁用原因，不阻塞其他功能。
- 本轮为 **v2.0.0**：移除旧 `supervisor_watch`/`supervisor_list_watches` 与 `auto_watch` 参数，改为内部自动通知追踪；工具统一采用资源_动作命名（当前最多 17 个，按能力/配置动态启用；含 `supervisor_session_ask`）。
- 重命名不能修改 supervisor 自身会话标题（固定为 `<项目目录名> supervisor`）；支持 `ctx.session.update` 的宿主才可用。

## 开发

```bash
# 单元测试（Node 内置测试运行器，纯逻辑，不依赖 OpenCode 运行时）
npm test

# 构建单文件 ESM 产物
npm run build

# 校验产物可解析
node --check dist/opencode-simple-supervisor.js
```

- 单元/集成测试：236 项通过。
- 构建需要 `bun`（`bun build`）；当前构建产物约 0.33 MB（333802 字节）。
- 源码结构：

```text
src/index.js    插件入口（id: opencode-simple-supervisor）
src/agent.js    supervisor agent 注册、提示词模板、append 加载与热更新
src/tools.js    最多 17 个 supervisor_* 工具（资源_动作命名，按能力/配置动态启用）与工具可见性 hook（隔离）
src/state.js    事件订阅、状态缓存、settled、会话详情、权限/表单等待、固定标题
src/policy.js   子代理模型策略与 execute.before 拦截
src/watch.js    内部自动通知（settled/failed/interrupted/permission-waiting/form-waiting）去重与延迟确认
src/store.js    ctx.storage 封装（policies / 内部自动通知归属 watches）
src/capabilities.js 宿主能力探测、核心断言与工具可用性解析
src/config.js   配置读取与优先级（含 session_ask_timeout_ms / 布尔开关）
src/format.js   文本格式化、模型/用量工具与日志
scripts/build.js 构建脚本
dist/           构建产物
test/unit/      纯逻辑单元测试
```

## License

[MIT](./LICENSE)

> 本项目为个人开源插件，与 OpenCode 官方团队无隶属关系。
