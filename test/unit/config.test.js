import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveConfig,
  readJsonFileSafe,
  loadConfig,
  normalizePositiveTimeoutMs,
  DEFAULT_AGENT,
  DEFAULT_SESSION_ASK_TIMEOUT_MS,
} from "../../src/config.js";

test("resolveConfig 优先级：fallback < user < project < env < ctx.options", () => {
  assert.equal(resolveConfig({}).default_agent, DEFAULT_AGENT);

  assert.equal(resolveConfig({ user: { default_agent: "u" } }).default_agent, "u");
  assert.equal(
    resolveConfig({ user: { default_agent: "u" }, project: { default_agent: "p" } }).default_agent,
    "p",
  );
  assert.equal(
    resolveConfig({
      user: { default_agent: "u" },
      project: { default_agent: "p" },
      envAgent: "e",
    }).default_agent,
    "e",
  );
  assert.equal(
    resolveConfig({
      user: { default_agent: "u" },
      project: { default_agent: "p" },
      envAgent: "e",
      options: { default_agent: "o" },
    }).default_agent,
    "o",
  );
});

test("resolveConfig 忽略空字符串并合并 debug", () => {
  const cfg = resolveConfig({
    user: { default_agent: "  ", debug: true },
    project: { default_agent: "" },
    envAgent: "   ",
    options: {},
  });
  assert.equal(cfg.default_agent, DEFAULT_AGENT);
  assert.equal(cfg.debug, true);
  const cfg2 = resolveConfig({ user: { debug: true }, project: { debug: false } });
  assert.equal(cfg2.debug, false);
});

test("readJsonFileSafe：不存在返回 null；坏 JSON 记录错误返回 null；合法返回对象", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-simple-supervisor-test-"));
  try {
    assert.equal(readJsonFileSafe(path.join(dir, "missing.json")), null);

    const good = path.join(dir, "good.json");
    fs.writeFileSync(good, JSON.stringify({ default_agent: "x" }));
    assert.deepEqual(readJsonFileSafe(good), { default_agent: "x" });

    const bad = path.join(dir, "bad.json");
    fs.writeFileSync(bad, "{not json");
    const originalError = console.error;
    const calls = [];
    console.error = (...args) => calls.push(args);
    try {
      assert.equal(readJsonFileSafe(bad), null);
    } finally {
      console.error = originalError;
    }
    assert.ok(calls.some((args) => String(args[0]).includes("解析失败")));

    const arr = path.join(dir, "arr.json");
    fs.writeFileSync(arr, "[]");
    const calls2 = [];
    console.error = (...args) => calls2.push(args);
    try {
      assert.equal(readJsonFileSafe(arr), null);
    } finally {
      console.error = originalError;
    }
    assert.ok(calls2.some((args) => String(args[0]).includes("不是 JSON 对象")));

    assert.equal(readJsonFileSafe(null), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveConfig session_ask_timeout_ms：默认 180000 与优先级 user < project < env < options", () => {
  assert.equal(DEFAULT_SESSION_ASK_TIMEOUT_MS, 180000);
  assert.equal(resolveConfig({}).session_ask_timeout_ms, 180000);

  assert.equal(
    resolveConfig({ user: { session_ask_timeout_ms: 1000 } }).session_ask_timeout_ms,
    1000,
  );
  assert.equal(
    resolveConfig({
      user: { session_ask_timeout_ms: 1000 },
      project: { session_ask_timeout_ms: 2000 },
    }).session_ask_timeout_ms,
    2000,
  );
  assert.equal(
    resolveConfig({
      user: { session_ask_timeout_ms: 1000 },
      project: { session_ask_timeout_ms: 2000 },
      envSessionAskTimeoutMs: "3000",
    }).session_ask_timeout_ms,
    3000,
  );
  assert.equal(
    resolveConfig({
      user: { session_ask_timeout_ms: 1000 },
      project: { session_ask_timeout_ms: 2000 },
      envSessionAskTimeoutMs: "3000",
      options: { session_ask_timeout_ms: 4000 },
    }).session_ask_timeout_ms,
    4000,
  );
  // 小数取整
  assert.equal(
    resolveConfig({ user: { session_ask_timeout_ms: 1234.9 } }).session_ask_timeout_ms,
    1234,
  );
});

test("resolveConfig session_ask_timeout_ms：非法/空/非正忽略并回退上层", () => {
  for (const bad of ["", "  ", "abc", 0, -1, -100, null, undefined, NaN, Infinity, -Infinity, true, false, {}]) {
    const cfg = resolveConfig({
      user: { session_ask_timeout_ms: 500 },
      project: { session_ask_timeout_ms: bad },
      envSessionAskTimeoutMs: bad,
      options: { session_ask_timeout_ms: bad },
    });
    assert.equal(cfg.session_ask_timeout_ms, 500, `bad=${String(bad)}`);
  }
  assert.equal(resolveConfig({ envSessionAskTimeoutMs: "0" }).session_ask_timeout_ms, 180000);
  assert.equal(resolveConfig({ envSessionAskTimeoutMs: "180000" }).session_ask_timeout_ms, 180000);
  assert.equal(resolveConfig({ options: { session_ask_timeout_ms: "2500" } }).session_ask_timeout_ms, 2500);
  assert.equal(normalizePositiveTimeoutMs(1500), 1500);
  assert.equal(normalizePositiveTimeoutMs("1500.8"), 1500);
  assert.equal(normalizePositiveTimeoutMs("0"), null);
  assert.equal(normalizePositiveTimeoutMs(-5), null);
});

test("loadConfig 读取 OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS 并可从 options 覆盖", () => {
  const tmpXdg = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-simple-supervisor-cfg-xdg-"));
  const tmpProject = fs.mkdtempSync(path.join(os.tmpdir(), "opencode-simple-supervisor-cfg-proj-"));
  const prevXdg = process.env.XDG_CONFIG_HOME;
  const prevEnv = process.env.OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS;
  try {
    process.env.XDG_CONFIG_HOME = tmpXdg;
    process.env.OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS = "4500";
    fs.mkdirSync(path.join(tmpProject, ".opencode"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpProject, ".opencode", "opencode-simple-supervisor.json"),
      JSON.stringify({ session_ask_timeout_ms: 2500 }),
      "utf8",
    );
    const cfg = loadConfig({ location: { directory: tmpProject }, options: {} });
    assert.equal(cfg.session_ask_timeout_ms, 4500);

    const cfg2 = loadConfig({
      location: { directory: tmpProject },
      options: { session_ask_timeout_ms: "5500" },
    });
    assert.equal(cfg2.session_ask_timeout_ms, 5500);

    // 非法 env 忽略，回退到项目配置
    process.env.OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS = "bad";
    const cfg3 = loadConfig({ location: { directory: tmpProject }, options: {} });
    assert.equal(cfg3.session_ask_timeout_ms, 2500);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdg;
    if (prevEnv === undefined) delete process.env.OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS;
    else process.env.OPENCODE_SUPERVISOR_SESSION_ASK_TIMEOUT_MS = prevEnv;
    fs.rmSync(tmpXdg, { recursive: true, force: true });
    fs.rmSync(tmpProject, { recursive: true, force: true });
  }
});

test("resolveConfig 布尔开关：session_ask_enabled / automation_enabled 默认 true 且优先级 user<project<options", () => {
  const base = resolveConfig({});
  assert.equal(base.session_ask_enabled, true);
  assert.equal(base.automation_enabled, true);

  // user 覆盖
  assert.equal(
    resolveConfig({ user: { session_ask_enabled: false, automation_enabled: false } })
      .session_ask_enabled,
    false,
  );
  assert.equal(
    resolveConfig({ user: { automation_enabled: false } }).automation_enabled,
    false,
  );
  // project 覆盖 user
  assert.equal(
    resolveConfig({
      user: { session_ask_enabled: false, automation_enabled: false },
      project: { session_ask_enabled: true, automation_enabled: true },
    }).session_ask_enabled,
    true,
  );
  assert.equal(
    resolveConfig({
      user: { automation_enabled: false },
      project: { automation_enabled: true },
    }).automation_enabled,
    true,
  );
  // options 覆盖 project
  assert.equal(
    resolveConfig({
      user: { session_ask_enabled: false },
      project: { session_ask_enabled: true },
      options: { session_ask_enabled: false, automation_enabled: true },
    }).session_ask_enabled,
    false,
  );
  assert.equal(
    resolveConfig({
      user: { automation_enabled: true },
      project: { automation_enabled: false },
      options: { automation_enabled: true },
    }).automation_enabled,
    true,
  );
});

test("resolveConfig 布尔开关：非法类型忽略并回退上层", () => {
  const badValues = ["false", "true", 0, 1, null, undefined, {}, [], () => false];
  for (const bad of badValues) {
    const cfg = resolveConfig({
      user: { session_ask_enabled: false, automation_enabled: false },
      project: { session_ask_enabled: bad, automation_enabled: bad },
      options: { session_ask_enabled: bad, automation_enabled: bad },
    });
    assert.equal(cfg.session_ask_enabled, false, `bad=${String(bad)}`);
    assert.equal(cfg.automation_enabled, false, `bad=${String(bad)}`);
  }
  // 上层缺失/非法时保持默认 true
  const cfg = resolveConfig({
    user: { session_ask_enabled: "no", automation_enabled: 0 },
    project: {},
    options: { session_ask_enabled: null },
  });
  assert.equal(cfg.session_ask_enabled, true);
  assert.equal(cfg.automation_enabled, true);
});
