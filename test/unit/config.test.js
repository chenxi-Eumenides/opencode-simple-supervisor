import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  resolveConfig,
  readJsonFileSafe,
  DEFAULT_AGENT,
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
