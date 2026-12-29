# opencode-simple-supervisor

Lightweight supervisor plugin for [OpenCode](https://opencode.ai) V2. It adds a coordination-only `supervisor` agent plus eleven `supervisor_*` tools for managing multiple top-level sessions.

一个轻量的 OpenCode V2 监督插件：通过一个只做协调的 `supervisor` agent 管理多个顶层会话——分派任务、查看进度与用量、按需开启 watch、设置子代理模型策略。

- 目标环境：OpenCode `v2.6.7`（V2 插件 API）；已在隔离 OpenCode 环境验证
- 与 `oh-my-opencode-slim` 2.2.x 兼容（无 agent / 工具重名，默认新建会话使用 `orchestrator`）
- 无外部运行时依赖；构建产物已提交在 `dist/`

## 特性

- **协调者，不干活**：`supervisor` 只负责分派、查看、汇总；被禁止写文件、编辑、运行命令、调用 `subagent`。仅开放只读文件工具 `read` / `glob` / `grep` 用于了解项目与核验结果。
- **会话管理**：列出/查找会话、读取状态与输出、发送带来源信封的消息、新建/中断会话。
- **会话详情与用量**：状态、`settled`（输出就绪候选）、模型 ID 与上下文限制（模型名仅附加信息）、累计 tokens / cost、缓存命中率、最近一次调用用量与上下文占用估算。
- **模型列表与解析兜底**：`supervisor_list_models` 查询准确 `provider/model#variant`；会话无 `model` 时按“会话信息 → 最新 assistant 消息 → agent 默认模型 → 全局默认模型”解析并标注来源。
- **谨慎删除会话**：`supervisor_delete_session` 仅在用户明确要求删除某个具体会话时使用；会级联删除子会话且不可恢复，支持 `dry_run` 预览与删除后核对，不能删除 supervisor 自身会话。
- **子代理模型策略**：为某个会话的某个子代理（如 `oracle`）固定模型；新子代理从创建时生效，旧模型子会话会被拒绝复用并给出原因与正确做法，不会中途切换模型。
- **按需 watch**：默认关闭；可选事件通知（`settled` / `failed` / `interrupted` / `permission-waiting`）与周期反馈；多 location 只通知一次。
- **提示词可扩展**：`supervisor_append.md` 追加自定义规则，**下一次模型请求生效、不唤醒会话**。
- **清晰的边界**：工具仅对 `supervisor` 可见；`supervisor_list_sessions` 自动忽略所有 supervisor 会话；supervisor 会话标题固定为 `<项目目录名> supervisor`（如 `bilibili鱼灾屏蔽 supervisor`、`Agent supervisor`；无项目名时为 `supervisor`）。
- **不替你做决定**：不自动创建 supervisor、不自动开启提醒、不自动判断“卡住”或“任务完成”；`settled` 只是候选信号，是否完成由 supervisor 阅读输出判断。

## 安装

需要 OpenCode V2（`opencode plugin` 命令可用）。安装后重启 OpenCode 或新建会话。

### 方式 A：`opencode plugin add`（npm）

包发布到 npm 后：

```bash
opencode plugin add opencode-simple-supervisor
# 或指定版本
opencode plugin add opencode-simple-supervisor@1.0.0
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

3. supervisor 会自己决定查看、分派、等待与汇报方式；需要等待长任务时推荐开启 `supervisor_watch` 并结束回合，由插件在事件发生后唤醒它。

> 插件**不会**自动创建 supervisor 会话，也**不会**默认开启任何提醒或周期任务。

## 工作原理

```text
用户 ──▶ supervisor session（supervisor agent）
              │  仅 supervisor_* + read/glob/grep
              ├── 查看/读取/发送/新建/中断 ──▶ 托管会话（顶层会话，默认 orchestrator）
              │                                   └── 子会话（subagent）
              ├── watch 事件/周期通知（opt-in）──▶ 推回 supervisor 会话
              └── 子代理模型策略 ──────────────▶ 拦截 subagent 调用
```

- **supervisor agent**：`id = supervisor`，`mode: primary`，只拥有 `supervisor_*` 工具与只读文件工具 `read/glob/grep`。其他 agent 看不到 `supervisor_*` 工具（通过 `session.hook("context")` 过滤 + 工具内再校验）。
- **托管会话（managed session）**：普通的顶层会话（通常是 omo-slim 的 `orchestrator` 会话），保持自己的完整工具与上下文。插件不会改写它们的 agent、模型或标题。
- **supervisor 会话标题固定为 `<项目目录名> supervisor`**，便于在列表中识别且可预期（例：项目目录 `.../bilibili鱼灾屏蔽` → `bilibili鱼灾屏蔽 supervisor`；`.../Agent` → `Agent supervisor`；无项目名时为 `supervisor`）。项目名取目标会话 `location.directory` 的目录名（basename），会话无 location 时回退 `ctx.location.project.directory`，再回退 `ctx.location.directory`；不依赖 `project.name`。标题在创建、更新、执行开始/结束及启动扫描时纠偏，**不受首条用户消息或自动起名影响**。自动置顶（pin）不实现：OpenCode 的 pin 是客户端本地状态（TUI 存在 `~/.local/state/opencode/session.json`），没有服务端 API；需要置顶请在客户端手动 pin。
- **自动读取项目说明**：supervisor 是标准宿主会话，OpenCode 会自动把 `AGENTS.md` 等 instructions 注入它的上下文并自动更新。
- **不抢工作**：supervisor 不执行代码；只读工具用于写清任务简报、核验输出，不用于代替 worker 实现。

## 工具

共 11 个 `supervisor_*` 工具：

| 工具 | 参数 | 说明 |
|---|---|---|
| `supervisor_list_sessions` | `directory?`, `project?`, `filter?`, `include_children?`, `limit?` | 列出会话；**自动忽略所有 `agent === "supervisor"` 的会话**并在输出注明忽略数量。默认当前目录顶层会话；`limit` 默认 20，最大 100 |
| `supervisor_list_models` | `directory?`, `provider?`, `filter?`, `include_variants?`, `include_disabled?` | 列出可用模型与变体（`provider/model` 或 `provider/model#variant`），用于在 `supervisor_create_session(model=...)` / `supervisor_set_subagent_model` 前获取准确模型 ID；默认隐藏禁用模型并在末尾注明数量 |
| `supervisor_get_session_status` | `session_id?`, `session_ids?`, `include_descendants?`, `include_output?` | 查询一个或多个会话快照：状态、`settled`、权限等待、活跃子会话、最后输出摘要（约 500 字符）；模型行显示 `模型 ID` |
| `supervisor_get_session_details` | `session_id` | 单个会话详细信息：模型 ID（含来源）与上下文限制、模型名（附加信息）、累计 tokens/cost、缓存命中率、最近一次调用用量、上下文占用估算、子会话数量 |
| `supervisor_read_messages` | `session_id`, `limit?`, `last_assistant_only?` | 读取最近消息（默认 10，最大 50）或最后一条 assistant 文本全文（最长 12000 字符） |
| `supervisor_send_message` | `session_id?`, `session_ids?`, `message`, `interrupt?` | 以 `[SUPERVISOR MESSAGE]` 来源信封向目标会话发消息（`delivery: "queue"`）；立即返回，不等待执行；不能发给 supervisor 自身 |
| `supervisor_create_session` | `title?`, `prompt?`, `agent?`, `model?`, `directory?` | 新建顶层会话；`agent` 默认配置的 `default_agent`（初始 `orchestrator`）；不传 `model` 时继承/解析默认模型；返回 `模型 ID`、来源与目录；指定 model 前可用 `supervisor_list_models` 查准确 ID |
| `supervisor_interrupt_session` | `session_id` | 中断指定会话的当前执行；不能中断 supervisor 自身 |
| `supervisor_set_subagent_model` | `session_id`, `subagent`, `model` | 设置/清除 `(会话, 子代理) -> model` 策略；`model: null` 清除 |
| `supervisor_delete_session` | `session_id`, `dry_run?` | **仅当用户明确要求删除某个具体会话时才可调用**；不得自行清理/删除会话；会级联删除所有子会话且不可恢复；不能删除 supervisor 自身会话；`dry_run=true` 只预览；删除后核对目标与子会话是否已不存在 |
| `supervisor_watch` | `session_ids`, `enabled`, `events?`, `interval_minutes?` | 按需开启/关闭观察。`events` 可选 `settled` / `failed` / `interrupted` / `permission-waiting`；`interval_minutes > 0` 开启周期反馈 |

三个查看工具的定位：

- `supervisor_list_sessions`：快速浏览/查找会话（标题、ID、状态、agent、model、目录）。
- `supervisor_get_session_status`：某个/多个会话的当前状态快照（状态、`settled`、权限等待、子会话、最后输出摘要、模型 ID）。
- `supervisor_get_session_details`：单个会话的用量与元数据（模型 ID 与来源、上下文限制、tokens、成本、缓存命中、最近一次调用、上下文占用）。

### 模型 ID 与解析兜底

- 模型 ID 统一写法 `provider/model` 或 `provider/model#variant`（模型 `id` 自身可包含 `/`，如 `magpie/opencode-go/deepseek-v4.1-flash`）；模型名只作附加信息。
- 状态/详情输出使用 `模型 ID: ...`；缺失时显示 `未知`（不再使用含糊的“未指定”）。
- 会话 `model` 缺失时按优先级解析并记录来源（`modelSource`）：
  1. 会话信息 `info.model` → `session`
  2. 最新一条带 `model` 的 assistant 消息 → `latest_message`
  3. `ctx.agent.list()` 中该会话 agent 的默认 `model` → `agent_default`
  4. `ctx.model.default` 全局默认 → `global_default`
- 所有兜底调用都有 try/catch（失败记录日志且不让工具失败）；`ctx.model.list` 先按会话目录查询，抛错或返回空时回退无参全局查询。
- `supervisor_create_session` 创建后会回读会话信息；仍无 `model` 且未显式指定时用上述 agent 默认 → 全局默认解析并写入缓存；显式指定但创建结果未回读到时标注来源 `requested`；完全无法解析时显示 `未知` 并提示用 `supervisor_list_models` 查询。

### 删除会话安全约束

- 只有用户明确要求删除某个具体会话时才允许调用 `supervisor_delete_session`；不得以清理、整理、节省空间等理由自行删除会话；永远不删除 supervisor 自身会话。
- 删除会级联删除所有子会话（`ctx.session.remove` 语义）且不可恢复；`dry_run=true` 只展示目标信息与级联子会话列表。
- 执行后会清理本地状态缓存（`forgetSessions`）并尽力清理当前 supervisor 的对应 watch 规则；随后逐个核对目标与已列出的子会话，输出“已不存在”或“仍可读取（需检查）”。

### 状态与 `settled`

状态优先级：`permission-waiting` > `running`（事件运行中，或 `time.busy` 晚于 `time.idle`；`time.idle` 缺失时按 busy 处理）> `failed` > `interrupted` > `idle` > `unknown`。

`settled`（“输出就绪”）需要同时满足：本会话不在运行、无未决权限、所有后代会话不在运行/不等待权限/无运行中的后台 job 或 shell、本会话无运行中的 job/shell、`outcome === "succeeded"`、上下文存在 assistant 文本输出。**`settled` 只是候选信号，不代表任务目标完成**；是否完成由 supervisor 阅读输出并对照需求判断。

插件不做“卡住 / 长时间无进展”判定；只如实提供状态与时间信息。

### 用量口径（`supervisor_get_session_details`）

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
  "debug": false
}
```

| 字段 | 说明 |
|---|---|
| `default_agent` | `supervisor_create_session` 未传 `agent` 时的默认 agent，兜底 `"orchestrator"` |
| `debug` | 为 `true` 时输出调试日志；也可设置环境变量 `OPENCODE_SUPERVISOR_DEBUG=1` |

`default_agent` 优先级（从低到高）：兜底 `"orchestrator"` → 用户配置 → 项目配置 → 环境变量 `OPENCODE_SUPERVISOR_DEFAULT_AGENT` → 插件条目 `ctx.options.default_agent`。

配置读取失败只记录日志并继续，不阻塞启动。

## 自定义提示词（`supervisor_append.md`）

向 supervisor 系统提示词末尾追加自定义 Markdown（例如项目约定或“传声筒/改写”规则）：

- 项目级（优先）：`<项目目录>/.opencode/opencode-simple-supervisor/supervisor_append.md`
- 用户级：`$XDG_CONFIG_HOME/opencode/opencode-simple-supervisor/supervisor_append.md`

行为：

- 按“项目级 → 用户级”查找，只读取**第一个存在的文件**；不存在或为空白时不追加。
- **热更新**：每次 supervisor 模型请求时重新读取；内容变化后仅替换本次请求的 system 提示词部分，**下一次请求生效、不唤醒会话**。
- 宿主对 `AGENTS.md` 等 instructions 的更新由 OpenCode 自动处理，与本机制并行不冲突。

示例：

```markdown
## 项目约定
- 向用户汇报时，同时给出每个会话的最近一次 checkpoint 摘要。
- 除非用户明确要求，不要自动给托管会话发催办消息。
```

## 子代理模型策略

通过 `supervisor_set_subagent_model` 设置 `(session_id, subagent) -> provider/model[#variant]`，持久化在 `ctx.storage` 的按 location 隔离键 `policies:<locationKey>`（旧 `policies` 键兼容读取，写入后清理同 key 旧项）。

- 拦截 `subagent` 调用（兼容 `task`）：
  - **新建子代理**（无 `input.sessionID`）：注入策略模型，子会话从创建起使用新模型。
  - **复用旧子代理**（有 `input.sessionID`）：若旧子会话模型与策略一致则放行；不一致则抛错阻止，并返回“发生了什么 / 为什么 / 正确做法（省略 `sessionID` 新建子代理，或让 supervisor 调整策略）”。
- 不会中途切换正在运行的子代理；策略变更只影响后续调用。
- 若无法读取旧子会话信息，会阻止复用并提示新建，避免策略静默失效。

## Watch（观察订阅）

- **完全 opt-in**：安装后不会自动启用任何 watch、timer 或提醒；是否开启、观察哪些事件/周期由 supervisor 决定；任务结束或不再需要时关闭。
- 通知通过 `ctx.session.synthetic` 注入 supervisor 会话：
  - 事件通知以 `[opencode-simple-supervisor watch]` 开头（`event`、`session: 标题 (ID)`、`state (outcome)`）；
  - 周期反馈以 `[opencode-simple-supervisor periodic check]` 开头。
- `settled` 每轮只通知一次（目标重新进入 running 后重置）。**发送前实时复核**：重新读取会话详情，仅当当前 `state === "idle"`、`outcome === "succeeded"` 且 `settled === true` 才发送，通知文本使用最新状态（不会出现 `event: settled` 与 `state: running` 矛盾）；若复核发现目标又进入 running/未就绪，不发送并做有限次短延迟重查（默认 800ms、最多 2 次，同一目标不叠加定时器，目标重新 started 时清理旧重查，迟到定时器不会重复通知）。
- `permission-waiting` 按**权限请求 id** 去重（`permission.asked` 的 id；无 id 时退化用 sessionID+时间；通知 key 为 `<supervisorSessionID>|<targetSessionID>|<requestID>`）：`permission.asked` 后延迟约 1.5s 再确认该请求仍 pending 才通知（快速已 replied 的瞬时请求不打扰；`permission.replied` 取消待检查与去重记录）；同一请求重复 asked 不重复通知，新请求 id 会再次通知。通知文本包含 `permission: <动作> (资源摘要)` 与 `request: <id>`（有则显示）。
- **多 location 隔离与去重**：存储按 location 分 key（`watches:<locationKey>` / `policies:<locationKey>`，见下节），各实例只读写自己的 key，不再互相覆盖规则；规则仍记录 `supervisor_directory`，只有 supervisor 会话所在 location 的插件实例处理与发送通知（规范化路径比较）。旧全局 `watches` 条目按 `supervisor_directory` 归属迁移到对应 location 的 key（无 directory 的旧规则兼容读取，不复制成多份）。
- 若宿主事件流不提供 `experimental.job.updated` / shell 事件，`settled` 判定降级为执行事件 + 子会话 + 上下文中的 shell 消息。

## 权限与安全

- `supervisor` 工具可见性：在 `session.hook("context")` 中按 `event.agent` 过滤——非 `supervisor` 删除全部 `supervisor_*`；`supervisor` 只保留 `supervisor_*` 与 `read` / `glob` / `grep`。工具 `execute` 内再次校验 `context.agent === "supervisor"`。
- 不提供 shell / edit / write / apply_patch / subagent 给 supervisor。
- 消息来源以 `[SUPERVISOR MESSAGE]` 信封标注；策略错误的拦截消息会说明原因与正确调用方式。
- 不存储消息正文；`ctx.storage` 只保存 `policies` 与 `watches` 配置：
  - 按 location 分 key：`policies:<locationKey>`、`watches:<locationKey>`（`locationKey` 为规范化 `ctx.location.directory` 的路径哈希；无 location 时为 `default`），避免多 location 插件实例共享同一 key 时互相覆盖规则/策略；
  - 旧全局 `policies` / `watches` 兼容读取：带 `supervisor_directory` 的旧 watch 规则在加载时按目录归属迁移到本 location 的 key（保留其他 location 与无 directory 的旧规则）；无 `supervisor_directory` 的旧 watch 规则兼容所有 location 且不会被复制到各 location key（避免双通知），在对应规则被显式更新/删除时才清理旧 key 中同项；
  - 旧 `policies` 条目兼容读取（session id 唯一），写入/删除时更新本 location key 并清理旧 key 中同项。

## 兼容性与限制

- 在 OpenCode `v2.6.7` 隔离环境中测试；需要 V2 插件 API（`ctx.session.hook("context")`、`ctx.tool.transform` 等）。
- 与 `oh-my-opencode-slim` 2.2.x 兼容：无 agent/工具重名；新建托管会话默认 `orchestrator` 并继承其模型；`supervisor` 不调用 `subagent`，避免被 omo-slim 的 task-session-manager 纳入。
- 自动置顶（pin）不可用：无服务端 pin API；固定标题为 `<项目目录名> supervisor`（无项目名时 `supervisor`），需要置顶请手动操作。
- 不做“卡住”自动判定、不自动催办、不自动判定完成。

## 开发

```bash
# 单元测试（Node 内置测试运行器，纯逻辑，不依赖 OpenCode 运行时）
npm test

# 构建单文件 ESM 产物
npm run build

# 校验产物可解析
node --check dist/opencode-simple-supervisor.js
```

- 单元测试：118 项通过。
- 构建需要 `bun`（`bun build`）。
- 源码结构：

```text
src/index.js    插件入口（id: opencode-simple-supervisor）
src/agent.js    supervisor agent 注册、提示词模板、append 加载与热更新
src/tools.js    11 个 supervisor_* 工具与工具可见性 hook
src/state.js    事件订阅、状态缓存、settled、会话详情、固定标题
src/policy.js   子代理模型策略与 execute.before 拦截
src/watch.js    watch 事件通知、去重与周期 timer
src/store.js    ctx.storage 封装（policies / watches）
src/config.js   配置读取与优先级
src/format.js   文本格式化、模型/用量工具与日志
scripts/build.js 构建脚本
dist/           构建产物
test/unit/      纯逻辑单元测试
```

## License

[MIT](./LICENSE)

> 本项目为个人开源插件，与 OpenCode 官方团队无隶属关系。
