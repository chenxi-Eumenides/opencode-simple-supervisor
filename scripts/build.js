#!/usr/bin/env node
// 使用 bun build 打包单文件 ESM 产物：dist/opencode-simple-supervisor.js
import { spawnSync } from "node:child_process";
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const entry = path.join(root, "src", "index.js");
const outfile = path.join(root, "dist", "opencode-simple-supervisor.js");

mkdirSync(path.dirname(outfile), { recursive: true });

const result = spawnSync(
  "bun",
  ["build", entry, "--outfile", outfile, "--format", "esm", "--target", "bun"],
  { cwd: root, stdio: "inherit" },
);

if (result.error) {
  console.error("[opencode-simple-supervisor] 构建失败：无法运行 bun：", result.error.message || result.error);
  process.exit(1);
}
if (result.status !== 0) {
  console.error(`[opencode-simple-supervisor] 构建失败：bun build 退出码 ${result.status}`);
  process.exit(result.status ?? 1);
}

const size = statSync(outfile).size;
console.log(`[opencode-simple-supervisor] 构建成功：${path.relative(root, outfile)}（${size} 字节）`);
