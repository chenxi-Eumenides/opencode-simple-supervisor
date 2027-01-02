import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildSupervisorPrompt,
  buildSupervisorAgentDescription,
  loadSupervisorAppendPrompt,
  registerSupervisorAgent,
  registerSupervisorPromptRefreshHook,
  refreshSupervisorPromptForContext,
  getSupervisorPromptState,
  resetSupervisorPromptState,
  getUserAppendPromptPath,
  SUPERVISOR_AGENT_ID,
  SUPERVISOR_AGENT_DESCRIPTION,
  SUPERVISOR_PROMPT_MARKER,
  SUPERVISOR_SYSTEM_PROMPT,
} from "../../src/agent.js";

const TOOL_NAMES = [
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
function withEnv(key, value, fn) {
  const prev = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env[key];
    else process.env[key] = prev;
  }
}

function makeTempDir(prefix = "opencode-simple-supervisor-agent-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeAppendFile(rootDir, content, kind = "project") {
  const filePath =
    kind === "project"
      ? path.join(rootDir, ".opencode", "opencode-simple-supervisor", "supervisor_append.md")
      : path.join(rootDir, "opencode", "opencode-simple-supervisor", "supervisor_append.md");
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
  return filePath;
}

test("buildSupervisorPrompt 包含 XML 分段、17 个工具与关键规则", () => {
  const prompt = buildSupervisorPrompt();
  for (const tag of ["Role", "Tools", "Workflow", "StateAndCompletion", "AutoNotifications", "Reporting"]) {
    assert.ok(prompt.includes(`<${tag}>`), `缺少 <${tag}>`);
    assert.ok(prompt.includes(`</${tag}>`), `缺少 </${tag}>`);
  }
  for (const name of TOOL_NAMES) {
    assert.ok(prompt.includes(name), `缺少工具名 ${name}`);
  }
  assert.ok(prompt.includes("只做协调"), "包含只协调不执行");
  assert.ok(prompt.includes("角色边界是硬规则"), "角色边界为硬规则");
  assert.ok(prompt.includes("必须委派给托管会话"), "需要产出的任务必须委派");
  assert.ok(prompt.includes("不得自己用 read/glob/grep 查完或直接回答"), "不得自己用只读工具完成调研/回答");
  assert.ok(prompt.includes("即使工具列表因宿主/配置出现这些工具，也不得调用"), "即使出现执行工具也不得调用");
  assert.ok(prompt.includes("不要编造"), "包含不得编造事实");
  assert.ok(prompt.includes("settled") && prompt.includes("候选信号"), "settled 只是候选信号");
  assert.ok(prompt.includes("不要报告完成"), "无法确认不报完成");
  assert.ok(!/watch/i.test(prompt), "提示词不应出现 watch 概念/工具/参数");
  assert.ok(prompt.includes("自动纳入后台通知追踪"), "发送/新建后自动后台通知追踪");
  assert.ok(prompt.includes("无需手动订阅"), "无需手动订阅");
  assert.ok(prompt.includes("推荐做法 > 告知用户你的决定"), "原则：推荐 > 告知 > 限制");
  assert.ok(prompt.includes("由你自行判断"), "工具使用/等待方式由 supervisor 判断");
  assert.ok(prompt.includes("结束回合等待通知"), "结束回合等待通知");
  assert.ok(prompt.includes("反复轮询"), "提示反复轮询通常不推进进度");
  assert.ok(prompt.includes("自动忽略所有") && prompt.includes("supervisor 会话"), "list_sessions 自动忽略 supervisor");
  assert.ok(prompt.includes("read / glob / grep"), "提示可使用只读文件工具 read/glob/grep");
  assert.ok(prompt.includes("不可使用 shell / edit / write / subagent"), "提示不可使用执行/修改类工具");
  assert.ok(prompt.includes("待 worker 核实"), "写简报前查证提示");
  assert.ok(prompt.includes("已核实") && prompt.includes("未核实"), "区分已核实与未核实");
  assert.ok(
    prompt.includes("不得用它们直接完成用户请求") || prompt.includes("不得用它们直接回答用户的项目问题"),
    "不以只读工具替 worker 完成请求/调研",
  );
  assert.ok(prompt.includes("[opencode-simple-supervisor] 会话通知"), "会话通知头");
  assert.ok(prompt.includes("默认使用中文"), "默认中文");
  assert.ok(prompt.includes("permission-waiting") && prompt.includes("form-waiting"), "状态/通知语义");
  assert.ok(prompt.includes("上下文"));
  assert.ok(prompt.includes("supervisor_session_details"), "包含用量详情工具");
  assert.ok(!prompt.includes("supervisor_list_models"), "不应包含已删除的模型列表工具");
  assert.ok(prompt.includes("supervisor_session_delete"), "包含删除会话工具");
  assert.ok(prompt.includes("17 个 supervisor_* 工具"), "工具数量描述为 17");
  assert.ok(prompt.includes("supervisor_session_ask"), "包含同步旁问工具");
  assert.ok(prompt.includes("同步只读旁问"), "包含同步只读旁问说明");
  assert.ok(prompt.includes("不能替代委派") || prompt.includes("不能替代任务执行"), "旁问不能替代任务执行");
  assert.ok(prompt.includes("只读澄清"), "旁问仅用于只读澄清");
  assert.ok(prompt.includes("不写目标历史"), "旁问不写历史");
  assert.ok(prompt.includes("180000ms") && prompt.includes("session_ask_timeout_ms"), "旁问默认超时与配置项");
  assert.ok(prompt.includes("事实验证"), "旁问回答不能替代事实验证");
  assert.ok(prompt.includes("目标会话不会收到、不知道、无记忆"), "旁问目标不可见/无记忆说明");
  assert.ok(prompt.includes("不要回灌给目标或要求其反思“刚才的 ask”"), "禁止回灌/要求目标反思 ask 的说明");
  assert.ok(prompt.includes("supervisor_session_send 发完整新指令"), "需要目标执行时用 send 发完整指令说明");
  assert.ok(prompt.includes("supervisor_capabilities_get"), "包含能力查询工具");
  assert.ok(prompt.includes("supervisor_session_rename"), "包含重命名工具");
  assert.ok(prompt.includes("supervisor_form_reply"), "包含表单回复工具");
  assert.ok(prompt.includes("supervisor_automation_delete"), "包含删除定时任务工具");
  assert.ok(prompt.includes("subagent_models"), "包含 subagent_models 说明");
  assert.ok(prompt.includes("supervisor_permission_reply"), "包含权限回复工具");
  assert.ok(prompt.includes("supervisor_automation_create"), "包含创建定时任务工具");
  assert.ok(prompt.includes("supervisor_automation_list"), "包含列出定时任务工具");
  assert.ok(prompt.includes("delivery"), "包含 delivery 说明");
  assert.ok(prompt.includes("queue") && prompt.includes("steer"), "包含 queue/steer 语义");
  assert.ok(prompt.includes("permission-waiting") && prompt.includes("decision"), "包含权限回复策略");
  assert.ok(prompt.includes("不要擅自扩大权限") && prompt.includes("always"), "不擅自 always 提示");
  assert.ok(prompt.includes("once") && prompt.includes("reject"), "权限决定选项");
  assert.ok(prompt.includes("不要限制托管会话使用子代理"), "明确不限制托管会话使用子代理");
  assert.ok(prompt.includes("任务复杂或困难时"), "复杂任务可适当提醒多使用子代理");
  assert.ok(prompt.includes("任务简单时不用提子代理"), "简单任务不提子代理");
  assert.ok(prompt.includes("让它自由选择"), "让托管会话自由选择是否使用子代理");
  assert.ok(prompt.includes("不要长篇大论地回复"), "复杂任务简报提醒托管会话不要长篇大论");
  assert.ok(prompt.includes("直接给出结论与重点"), "提醒突出结论与重点");
  assert.ok(prompt.includes("不要用字符数、字数之类的硬性限制"), "不使用字符数/字数硬限制");
  assert.ok(prompt.includes("复杂需求下同样保持简洁"), "supervisor 汇报同样保持简洁");
  assert.ok(prompt.includes("避免冗长铺陈"), "避免冗长铺陈");
  assert.ok(!prompt.includes("不要强行提醒") && !prompt.includes("大/可拆分任务"), "不保留限制/强行提醒旧口径");
  assert.ok(prompt.includes("不能重命名 supervisor 自身"), "不能重命名自身");
  assert.ok(prompt.includes("定时任务是硬规则"), "定时任务硬规则");
  assert.ok(prompt.includes("即使任务已过期也不得自行清理"), "过期定时任务也不得自行清理");
  assert.ok(!prompt.includes("清理自己创建的过期任务"), "不应保留可自行清理过期任务的口径");
  assert.ok(prompt.includes("无特殊需求不主动查询或切换模型"), "默认不主动查询/切换模型");
  assert.ok(prompt.includes("主模型只能在创建会话时"), "主模型仅创建时指定");
  assert.ok(prompt.includes("没有修改主模型的工具"), "已有会话无修改主模型工具");
  assert.ok(prompt.includes("supervisor_subagent_set_model 调整子代理策略"), "仅可调子代理策略");
  assert.ok(prompt.includes("最低输出结构") && prompt.includes("汇报详略由你自行判断"), "Reporting 最低结构与自行判断优先级");
  assert.ok(!prompt.includes("汇报组织由你自行判断"), "已移除汇报组织自定与 Reporting 冲突表述");
  assert.ok(prompt.includes("不能仅因“低风险”就自行代填"), "表单不能仅因低风险代填");
  assert.ok(prompt.includes("默认把表单字段与选项转述给用户等待决定"), "表单默认转述用户");
  assert.ok(prompt.includes("用户明确授权或低风险必要操作"), "权限低风险必要可 once");
  assert.ok(prompt.includes("只有用户明确要求") || prompt.includes("用户明确要求或约定"), "automation 仅用户要求");
  assert.ok(prompt.includes("last_output_summary"), "settled 通知带摘要说明");
  for (const token of [
    "include_children=false",
    "limit=20",
    "include_variants=true",
    "include_disabled=false",
    "dry_run=false",
    "all=false",
    "delivery=\"queue\"",
    "include_descendants=false",
    "last_assistant_only=false",
  ]) {
    assert.ok(prompt.includes(token), `工具参数默认值缺少 ${token}`);
  }
  assert.ok(prompt.includes("不主动删除"), "包含不主动删除硬规则");
  assert.ok(prompt.includes("只有用户明确要求"), "包含只有用户明确要求才可删除");
  assert.ok(prompt.includes("不得自行"), "包含不得自行清理/删除");
  assert.ok(prompt.includes("永远不删除 supervisor 自身会话"), "包含不删除自身会话");
  assert.ok(prompt.includes("supervisor_capabilities_get"), "模型 ID 查询提示统一为 capabilities");
  assert.ok(prompt.includes("传 title") || prompt.includes("传 `title`") || prompt.includes("title（trim 非空"), "create_session title 固定说明");
  assert.ok(prompt.includes("自动命名"), "title 避免宿主自动命名说明");
  assert.ok(prompt.includes("不传 title") || prompt.includes("不传则由宿主自动取名"), "不传 title 默认自动取名说明");
  assert.ok(!prompt.includes("auto_watch"), "不应包含 auto_watch");
  assert.ok(!prompt.includes("supervisor_watch") && !prompt.includes("supervisor_list_watches"), "不应包含旧 watch 工具名");
  assert.ok(prompt.includes("仅为用户明确授权") || prompt.includes("只有用户明确授权") || prompt.includes("用户明确授权"), "表单代填边界");
  assert.ok(prompt.includes("supervisor_form_reply"), "表单回复工具名");
  assert.ok(prompt.includes("supervisor_permission_reply"), "权限回复工具名");
  assert.ok(prompt.includes("form-waiting"), "表单等待通知");
  assert.ok(prompt.includes("supervisor_automation_delete"), "automation delete 说明");
  assert.ok(prompt.includes("supervisor_subagent_set_model"), "子代理模型工具名");
  assert.equal(SUPERVISOR_SYSTEM_PROMPT, prompt);
});

test("buildSupervisorPrompt 支持 appendPrompt 以空行追加到末尾", () => {
  const base = buildSupervisorPrompt();
  assert.equal(buildSupervisorPrompt({ appendPrompt: "" }), base);
  assert.equal(buildSupervisorPrompt({ appendPrompt: "   " }), base);
  assert.equal(buildSupervisorPrompt({ appendPrompt: null }), base);

  const withAppend = buildSupervisorPrompt({ appendPrompt: "EXTRA_RULE_123" });
  assert.ok(withAppend.endsWith("EXTRA_RULE_123"));
  assert.ok(withAppend.startsWith(base));
  assert.ok(withAppend.includes(`${base}\n\nEXTRA_RULE_123`));
});

test("loadSupervisorAppendPrompt：文件不存在返回空字符串", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      assert.equal(
        loadSupervisorAppendPrompt({ location: { directory: tmpProject } }),
        "",
      );
      assert.equal(loadSupervisorAppendPrompt({}), "");
    });
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("loadSupervisorAppendPrompt：仅项目文件存在时返回项目内容", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    writeAppendFile(tmpProject, "PROJECT_RULE_ONLY", "project");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      const result = loadSupervisorAppendPrompt({ location: { directory: tmpProject } });
      assert.equal(result, "PROJECT_RULE_ONLY");
    });
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("loadSupervisorAppendPrompt：仅用户文件存在时返回用户内容", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    writeAppendFile(tmpXdg, "USER_RULE_ONLY", "user");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      const result = loadSupervisorAppendPrompt({ location: { directory: tmpProject } });
      assert.equal(result, "USER_RULE_ONLY");
      // 未提供项目目录时也读取用户文件
      assert.equal(loadSupervisorAppendPrompt({}), "USER_RULE_ONLY");
    });
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("loadSupervisorAppendPrompt：用户级与项目级都存在时按用户→项目叠加（空文件忽略）", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    writeAppendFile(tmpXdg, "  USER_RULE  \n", "user");
    writeAppendFile(tmpProject, "PROJECT_RULE\n", "project");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      assert.equal(
        loadSupervisorAppendPrompt({ location: { directory: tmpProject } }),
        "USER_RULE\n\nPROJECT_RULE",
      );
    });

    // 项目文件为空白时只返回用户内容
    writeAppendFile(tmpProject, "   \n", "project");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      assert.equal(
        loadSupervisorAppendPrompt({ location: { directory: tmpProject } }),
        "USER_RULE",
      );
    });

    // 用户文件为空白/空时只返回项目内容
    writeAppendFile(tmpXdg, " \n", "user");
    writeAppendFile(tmpProject, "PROJECT_RULE", "project");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      assert.equal(
        loadSupervisorAppendPrompt({ location: { directory: tmpProject } }),
        "PROJECT_RULE",
      );
    });

    // 两者都空白时返回空字符串
    writeAppendFile(tmpXdg, "", "user");
    writeAppendFile(tmpProject, "  \n", "project");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      assert.equal(loadSupervisorAppendPrompt({ location: { directory: tmpProject } }), "");
    });
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("loadSupervisorAppendPrompt：读取失败记录错误并返回空字符串", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    // 让目标路径是一个目录，readFileSync 会失败
    const filePath = path.join(
      tmpProject,
      ".opencode",
      "opencode-simple-supervisor",
      "supervisor_append.md",
    );
    fs.mkdirSync(filePath, { recursive: true });
    const originalError = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args);
    let result;
    try {
      withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
        result = loadSupervisorAppendPrompt({ location: { directory: tmpProject } });
      });
    } finally {
      console.error = originalError;
    }
    assert.equal(result, "");
    assert.ok(errors.some((args) => String(args.join(" ")).includes("append 提示词")));
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("loadSupervisorAppendPrompt：单个文件读取失败时仍返回另一个文件的内容", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    writeAppendFile(tmpXdg, "USER_RULE_OK", "user");
    const badProjectPath = path.join(
      tmpProject,
      ".opencode",
      "opencode-simple-supervisor",
      "supervisor_append.md",
    );
    fs.mkdirSync(badProjectPath, { recursive: true });
    const originalError = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args);
    let result;
    try {
      withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
        result = loadSupervisorAppendPrompt({ location: { directory: tmpProject } });
      });
    } finally {
      console.error = originalError;
    }
    assert.equal(result, "USER_RULE_OK");
    assert.ok(errors.some((args) => String(args.join(" ")).includes("append 提示词")));
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("refreshSupervisorPromptForContext：append 变化替换对应 part，未变不改，其他 part 不受影响", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    writeAppendFile(tmpProject, "RULE_V1", "project");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      const ctx = { location: { directory: tmpProject } };
      const initialPrompt = buildSupervisorPrompt({ appendPrompt: "RULE_V1" });
      const state = resetSupervisorPromptState(ctx, initialPrompt);

      const otherPart = { type: "text", text: "other system instructions" };
      const promptPart = { type: "text", text: initialPrompt };
      const event = { agent: "supervisor", system: [otherPart, promptPart] };

      // append 未变：不做修改
      assert.equal(refreshSupervisorPromptForContext(ctx, event), false);
      assert.equal(promptPart.text, initialPrompt);
      assert.equal(event.system.length, 2);

      // append 文件热更新
      writeAppendFile(tmpProject, "RULE_V2", "project");
      assert.equal(refreshSupervisorPromptForContext(ctx, event), true);
      assert.ok(promptPart.text.endsWith("RULE_V2"), promptPart.text);
      assert.ok(!promptPart.text.includes("RULE_V1"));
      assert.equal(otherPart.text, "other system instructions");
      assert.equal(event.system.length, 2);
      assert.equal(state.prompt, promptPart.text);
      assert.equal(state.lastApplied, promptPart.text);

      // 再次请求且文件未变、part 已是最新：不重复替换/不修改
      const afterFirst = promptPart.text;
      assert.equal(refreshSupervisorPromptForContext(ctx, event), false);
      assert.equal(promptPart.text, afterFirst);

      // 宿主若每次请求都从初始 agent.system 重建 system part（旧文本），也应纠正为最新 prompt
      const rebuiltPart = { type: "text", text: initialPrompt };
      const rebuiltEvent = { agent: "supervisor", system: [rebuiltPart] };
      assert.equal(refreshSupervisorPromptForContext(ctx, rebuiltEvent), true);
      assert.equal(rebuiltPart.text, afterFirst);

      // 删除 append 文件：回退到基础提示词（同样不唤醒会话，只改 system）
      fs.rmSync(
        path.join(tmpProject, ".opencode", "opencode-simple-supervisor", "supervisor_append.md"),
      );
      assert.equal(refreshSupervisorPromptForContext(ctx, event), true);
      assert.ok(!promptPart.text.includes("RULE_V2"));
      assert.equal(promptPart.text, buildSupervisorPrompt());
    });
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("refreshSupervisorPromptForContext：通过稳定标记识别 part，非 supervisor / 找不到 part 时不乱改", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    writeAppendFile(tmpProject, "MARKER_RULE", "project");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      const ctx = { location: { directory: tmpProject } };
      // 用稳定标记匹配（part 文本与缓存旧 prompt 不同，但包含标记）
      resetSupervisorPromptState(ctx, "旧缓存提示词（与宿主 part 不同）");
      const markedPart = { type: "text", text: `前缀\n${SUPERVISOR_PROMPT_MARKER}\n旧文本` };
      const event = { agent: "supervisor", system: [markedPart] };
      assert.equal(refreshSupervisorPromptForContext(ctx, event), true);
      assert.ok(markedPart.text.endsWith("MARKER_RULE"));

      // 非 supervisor agent：完全不处理
      writeAppendFile(tmpProject, "OTHER_RULE", "project");
      const nonSupPart = { type: "text", text: "unchanged" };
      const nonSupEvent = { agent: "orchestrator", system: [nonSupPart] };
      assert.equal(refreshSupervisorPromptForContext(ctx, nonSupEvent), false);
      assert.equal(nonSupPart.text, "unchanged");

      // 找不到提示词 part：不追加重复、不抛错、缓存不前进（后续仍可重试）
      const ctx2 = { location: { directory: tmpProject } };
      const baseState = resetSupervisorPromptState(ctx2, buildSupervisorPrompt());
      const otherPart = { type: "text", text: "not ours" };
      const missingEvent = { agent: "supervisor", system: [otherPart] };
      const originalError = console.error;
      const errors = [];
      console.error = (...args) => errors.push(args);
      let first;
      let second;
      try {
        first = refreshSupervisorPromptForContext(ctx2, missingEvent);
        second = refreshSupervisorPromptForContext(ctx2, missingEvent);
      } finally {
        console.error = originalError;
      }
      assert.equal(first, false);
      assert.equal(second, false);
      assert.equal(missingEvent.system.length, 1);
      assert.equal(otherPart.text, "not ours");
      assert.equal(baseState.prompt, buildSupervisorPrompt());
      assert.equal(errors.length, 1, "同一新提示词只告警一次");
      assert.ok(String(errors[0].join(" ")).includes("未找到 supervisor 提示词 part"));
    });
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("refreshSupervisorPromptForContext：state 按 ctx 隔离，支持显式 state", () => {
  const ctxA = {};
  const ctxB = {};
  resetSupervisorPromptState(ctxA, "PROMPT_A");
  resetSupervisorPromptState(ctxB, "PROMPT_B");
  assert.equal(getSupervisorPromptState(ctxA).prompt, "PROMPT_A");
  assert.equal(getSupervisorPromptState(ctxB).prompt, "PROMPT_B");

  // 显式传入 state 时覆盖 WeakMap 中的值
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    writeAppendFile(tmpProject, "EXPLICIT_STATE_RULE", "project");
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      const ctx = { location: { directory: tmpProject } };
      const explicitState = resetSupervisorPromptState(ctx, buildSupervisorPrompt());
      const part = { type: "text", text: explicitState.prompt };
      const event = { agent: "supervisor", system: [part] };
      assert.equal(refreshSupervisorPromptForContext(ctx, event, explicitState), true);
      assert.ok(part.text.endsWith("EXPLICIT_STATE_RULE"));
      assert.ok(explicitState.prompt.endsWith("EXPLICIT_STATE_RULE"));
    });
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("registerSupervisorPromptRefreshHook 注册 context hook 并在下一次请求应用新 append", async () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  const prevXdg = process.env.XDG_CONFIG_HOME;
  try {
    process.env.XDG_CONFIG_HOME = tmpXdg;
    writeAppendFile(tmpProject, "HOOK_V1", "project");

    let registered = null;
    let contextHook = null;
    const ctx = {
      location: { directory: tmpProject },
      agent: {
        async transform(cb) {
          cb({
            update(id, fn) {
              const agent = {};
              fn(agent);
              registered = { id, agent };
            },
          });
          return { async dispose() {} };
        },
      },
      session: {
        async hook(name, cb) {
          assert.equal(name, "context");
          contextHook = cb;
          return { async dispose() {} };
        },
      },
    };
    await registerSupervisorAgent(ctx);
    assert.ok(registered.agent.system.endsWith("HOOK_V1"));
    const reg = await registerSupervisorPromptRefreshHook(ctx);
    assert.equal(typeof reg.dispose, "function");
    assert.equal(typeof contextHook, "function");

    // 修改 append 文件后，下一次 context hook 请求生效
    writeAppendFile(tmpProject, "HOOK_V2", "project");
    const other = { type: "text", text: "other" };
    const part = { type: "text", text: registered.agent.system };
    const event = { agent: "supervisor", system: [other, part] };
    await contextHook(event);
    assert.ok(part.text.endsWith("HOOK_V2"));
    assert.equal(other.text, "other");
    assert.equal(event.system.length, 2);

    // hook 内部异常不向外抛（ctx 无 location 也不崩）
    const badCtx = {
      session: {
        async hook(name, cb) {
          contextHook = cb;
          return { async dispose() {} };
        },
      },
    };
    await registerSupervisorPromptRefreshHook(badCtx);
    await contextHook({ agent: "supervisor", system: [] });
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("getUserAppendPromptPath：XDG 未设置时回退 ~/.config", () => {
  const prev = process.env.XDG_CONFIG_HOME;
  try {
    delete process.env.XDG_CONFIG_HOME;
    const p = getUserAppendPromptPath();
    assert.equal(
      p,
      path.join(os.homedir(), ".config", "opencode", "opencode-simple-supervisor", "supervisor_append.md"),
    );
  } finally {
    if (prev !== undefined) process.env.XDG_CONFIG_HOME = prev;
  }
});

test("registerSupervisorAgent 将 append 提示词拼入 agent.system 且保持其余属性", async () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  const prevXdg = process.env.XDG_CONFIG_HOME;
  try {
    process.env.XDG_CONFIG_HOME = tmpXdg;
    writeAppendFile(tmpProject, "CUSTOM_SUPERVISOR_RULE", "project");
    let registered = null;
    const ctx = {
      location: { directory: tmpProject },
      agent: {
        async transform(cb) {
          cb({
            update(id, fn) {
              const agent = {};
              fn(agent);
              registered = { id, agent };
            },
          });
          return { async dispose() {} };
        },
      },
    };
    await registerSupervisorAgent(ctx);
    assert.equal(registered.id, SUPERVISOR_AGENT_ID);
    const agent = registered.agent;
    assert.equal(agent.id, "supervisor");
    assert.equal(agent.name, "supervisor");
    assert.equal(agent.mode, "primary");
    assert.equal(agent.hidden, false);
    assert.equal(agent.description, SUPERVISOR_AGENT_DESCRIPTION);
    assert.ok(agent.system.includes("<Role>"));
    assert.ok(agent.system.endsWith("CUSTOM_SUPERVISOR_RULE"));
    assert.deepEqual(agent.permissions, [
      { action: "*", resource: "*", effect: "deny" },
      { action: "supervisor", resource: "*", effect: "allow" },
      { action: "read", resource: "*", effect: "allow" },
      { action: "glob", resource: "*", effect: "allow" },
      { action: "grep", resource: "*", effect: "allow" },
    ]);
    const allowed = agent.permissions.filter((p) => p.effect === "allow").map((p) => p.action);
    for (const name of ["supervisor", "read", "glob", "grep"]) {
      assert.ok(allowed.includes(name), `permissions allow ${name}`);
    }
    for (const name of ["shell", "bash", "edit", "write", "apply_patch", "subagent", "task"]) {
      assert.ok(!allowed.includes(name), `permissions 不应 allow ${name}`);
    }
    assert.ok(agent.description.includes("read/glob/grep"), "description 提及只读文件工具");

    // 显式传入 appendPrompt 时覆盖文件加载
    let explicit = null;
    const ctx2 = {
      location: { directory: tmpProject },
      agent: {
        async transform(cb) {
          cb({
            update(id, fn) {
              const a = {};
              fn(a);
              explicit = a;
            },
          });
          return { async dispose() {} };
        },
      },
    };
    await registerSupervisorAgent(ctx2, { appendPrompt: "EXPLICIT_RULE" });
    assert.ok(explicit.system.endsWith("EXPLICIT_RULE"));
    assert.ok(!explicit.system.includes("CUSTOM_SUPERVISOR_RULE"));
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

const DISABLED_FOR_SUBSET = [
  "supervisor_session_rename",
  "supervisor_session_interrupt",
  "supervisor_session_delete",
  "supervisor_subagent_set_model",
  "supervisor_automation_create",
  "supervisor_automation_list",
  "supervisor_automation_delete",
];

const SUBSET_ENABLED = TOOL_NAMES.filter((n) => !DISABLED_FOR_SUBSET.includes(n));
const MINIMAL_ENABLED = [
  "supervisor_session_list",
  "supervisor_session_status",
  "supervisor_session_details",
  "supervisor_session_messages",
  "supervisor_session_send",
  "supervisor_capabilities_get",
];
const MINIMAL_DISABLED = TOOL_NAMES.filter((n) => !MINIMAL_ENABLED.includes(n));

test("buildSupervisorPrompt：默认全量与原常量一致，显式全量列表也一致", () => {
  assert.equal(buildSupervisorPrompt(), SUPERVISOR_SYSTEM_PROMPT);
  assert.equal(
    buildSupervisorPrompt({ enabledToolNames: [...TOOL_NAMES] }),
    SUPERVISOR_SYSTEM_PROMPT,
  );
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes("以下是 17 个 supervisor_* 工具"));
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes("除这 17 个工具外仅可使用"));
});

test("buildSupervisorPrompt：enabled 子集动态数量/指南且整段不出现 disabled 工具名", () => {
  const prompt = buildSupervisorPrompt({ enabledToolNames: SUBSET_ENABLED });
  assert.ok(prompt.includes(`以下是 ${SUBSET_ENABLED.length} 个 supervisor_* 工具`), prompt);
  assert.ok(prompt.includes(`除这 ${SUBSET_ENABLED.length} 个工具外仅可使用`), prompt);
  for (const name of SUBSET_ENABLED) {
    assert.ok(prompt.includes(name), `enabled 工具应出现：${name}`);
  }
  for (const name of DISABLED_FOR_SUBSET) {
    assert.ok(!prompt.includes(name), `disabled 工具名不应出现：${name}`);
  }
  // 保留 ask / permission / form 时相关规则仍在
  assert.ok(prompt.includes("旁问边界（supervisor_session_ask）"));
  assert.ok(prompt.includes("supervisor_permission_reply(decision=once)"));
  assert.ok(prompt.includes("默认把表单字段与选项转述给用户等待决定"));
  // 无 automation：定时任务硬规则/期限清理/汇报专项说明均不出现
  assert.ok(!prompt.includes("定时任务是硬规则"));
  assert.ok(!prompt.includes("即使任务已过期"));
  assert.ok(!prompt.includes("创建/删除/查看定时任务时说明"));
  // 无 subagent/rename/delete 的边界切换
  assert.ok(prompt.includes("已有会话不能调整主模型/子代理策略"));
  assert.ok(!prompt.includes("重命名只作用于非 supervisor"));
  assert.ok(!prompt.includes("删除会话是硬规则"));
});

test("buildSupervisorPrompt：最小工具集下权限/表单/旁问/自动化/新建等条件文案正确且无 disabled 名", () => {
  const prompt = buildSupervisorPrompt({ enabledToolNames: MINIMAL_ENABLED });
  assert.ok(prompt.includes(`以下是 ${MINIMAL_ENABLED.length} 个 supervisor_* 工具`), prompt);
  for (const name of MINIMAL_DISABLED) {
    assert.ok(!prompt.includes(name), `disabled 工具名不应出现：${name}`);
  }
  assert.ok(prompt.includes("当前环境未启用权限回复能力"), prompt);
  assert.ok(prompt.includes("当前环境未启用表单回复能力"), prompt);
  assert.ok(!prompt.includes("supervisor_permission_reply"));
  assert.ok(!prompt.includes("supervisor_form_reply"));
  assert.ok(!prompt.includes("旁问边界"));
  assert.ok(!prompt.includes("定时任务是硬规则"));
  assert.ok(!prompt.includes("删除会话是硬规则"));
  assert.ok(!prompt.includes("重命名只作用于"));
  assert.ok(prompt.includes("当前未启用会话创建工具"));
  assert.ok(prompt.includes("主模型只能在创建会话时指定（当前未启用会话创建工具）"));
  assert.ok(prompt.includes("已有会话不能调整主模型/子代理策略（没有修改主模型的工具）"));
  assert.ok(prompt.includes("当前未启用额外干预/回复工具"));
  // send/caps 仍启用
  assert.ok(prompt.includes("supervisor_session_send"));
  assert.ok(prompt.includes("supervisor_capabilities_get"));
  // Workflow 不含被禁用的步骤工具名
  for (const name of MINIMAL_DISABLED) {
    assert.ok(!prompt.includes(name), `Workflow/State 不应出现 ${name}`);
  }
});

test("buildSupervisorAgentDescription：默认全量一致；禁用能力不宣传", () => {
  assert.equal(buildSupervisorAgentDescription(), SUPERVISOR_AGENT_DESCRIPTION);
  assert.equal(
    buildSupervisorAgentDescription([...TOOL_NAMES]),
    SUPERVISOR_AGENT_DESCRIPTION,
  );

  const subsetDesc = buildSupervisorAgentDescription(SUBSET_ENABLED);
  assert.ok(subsetDesc.includes("同步只读旁问"));
  assert.ok(subsetDesc.includes("新建会话"));
  assert.ok(subsetDesc.includes("权限与表单回复"));
  for (const word of ["重命名", "删除", "子代理模型策略", "定时任务", "仅按用户明确要求"]) {
    assert.ok(!subsetDesc.includes(word), `subset 描述不应包含 ${word}: ${subsetDesc}`);
  }
  assert.ok(!subsetDesc.includes("supervisor_"));

  const minimalDesc = buildSupervisorAgentDescription(MINIMAL_ENABLED);
  assert.ok(minimalDesc.includes("分派消息与 delivery 控制"));
  assert.ok(minimalDesc.includes("能力与模型查询"));
  for (const word of [
    "同步只读旁问",
    "新建",
    "重命名",
    "删除",
    "子代理模型策略",
    "权限",
    "表单",
    "定时任务",
    "仅按用户明确要求",
  ]) {
    assert.ok(!minimalDesc.includes(word), `minimal 描述不应包含 ${word}: ${minimalDesc}`);
  }
});


test("registerSupervisorAgent / refresh hook 传 enabledToolNames：动态 system/description 且刷新不出现 disabled 名", async () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  const prevXdg = process.env.XDG_CONFIG_HOME;
  try {
    process.env.XDG_CONFIG_HOME = tmpXdg;
    writeAppendFile(tmpProject, "MIN_APPEND_V1", "project");
    let registered = null;
    let contextHook = null;
    const ctx = {
      location: { directory: tmpProject },
      agent: {
        async transform(cb) {
          cb({
            update(id, fn) {
              const agent = {};
              fn(agent);
              registered = { id, agent };
            },
          });
          return { async dispose() {} };
        },
      },
      session: {
        async hook(name, cb) {
          assert.equal(name, "context");
          contextHook = cb;
          return { async dispose() {} };
        },
      },
    };
    await registerSupervisorAgent(ctx, { enabledToolNames: MINIMAL_ENABLED });
    assert.equal(registered.id, SUPERVISOR_AGENT_ID);
    assert.equal(
      registered.agent.description,
      buildSupervisorAgentDescription(MINIMAL_ENABLED),
    );
    assert.notEqual(registered.agent.description, SUPERVISOR_AGENT_DESCRIPTION);
    assert.ok(registered.agent.system.includes(`以下是 ${MINIMAL_ENABLED.length} 个 supervisor_* 工具`));
    assert.ok(registered.agent.system.endsWith("MIN_APPEND_V1"));
    for (const name of MINIMAL_DISABLED) {
      assert.ok(!registered.agent.system.includes(name), `agent.system 不应含 ${name}`);
    }
    assert.equal(
      getSupervisorPromptState(ctx).prompt,
      buildSupervisorPrompt({
        appendPrompt: "MIN_APPEND_V1",
        enabledToolNames: MINIMAL_ENABLED,
      }),
    );

    await registerSupervisorPromptRefreshHook(ctx, { enabledToolNames: MINIMAL_ENABLED });
    writeAppendFile(tmpProject, "MIN_APPEND_V2", "project");
    const part = { type: "text", text: registered.agent.system };
    const event = { agent: "supervisor", system: [part] };
    await contextHook(event);
    assert.ok(part.text.endsWith("MIN_APPEND_V2"));
    assert.ok(part.text.includes(`以下是 ${MINIMAL_ENABLED.length} 个 supervisor_* 工具`));
    for (const name of MINIMAL_DISABLED) {
      assert.ok(!part.text.includes(name), `刷新后不应含 ${name}`);
    }
    assert.ok(part.text.includes("当前环境未启用权限回复能力"));
    assert.ok(part.text.includes("当前环境未启用表单回复能力"));
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("refreshSupervisorPromptForContext 直接传 options.enabledToolNames 生效", () => {
  const tmpXdg = makeTempDir();
  const tmpProject = makeTempDir();
  try {
    withEnv("XDG_CONFIG_HOME", tmpXdg, () => {
      const ctx = { location: { directory: tmpProject } };
      const base = buildSupervisorPrompt({ enabledToolNames: MINIMAL_ENABLED });
      const state = resetSupervisorPromptState(ctx, base);
      const part = { type: "text", text: base };
      const event = { agent: "supervisor", system: [part] };
      assert.equal(
        refreshSupervisorPromptForContext(ctx, event, state, { enabledToolNames: MINIMAL_ENABLED }),
        false,
      );
      assert.equal(part.text, base);
      for (const name of MINIMAL_DISABLED) assert.ok(!part.text.includes(name));
    });
  } finally {
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

