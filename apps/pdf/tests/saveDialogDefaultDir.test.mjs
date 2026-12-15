// 保存对话框默认目录契约（零依赖、静态）：另存/导出默认落在源文件所在目录，
// 而不是只给裸文件名、由系统沿用上次目录（实测常落到桌面）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

test("engine 提供源目录拼接并接入三类保存对话框", () => {
  const engine = read("src/services/engine.ts");
  assert.match(engine, /export function defaultSavePath\(defaultName: string, sourcePath\?: string\)/);
  assert.match(engine, /Math\.max\(sourcePath\.lastIndexOf\('\/'\), sourcePath\.lastIndexOf\('\\\\'\)\)/);
  assert.match(engine, /pickSavePath\(defaultName: string, sourcePath\?: string\)[\s\S]*?defaultPath: defaultSavePath\(defaultName, sourcePath\)/);
  assert.match(engine, /pickPngSavePath\(defaultName: string, sourcePath\?: string\)[\s\S]*?defaultPath: defaultSavePath\(defaultName, sourcePath\)/);
  assert.match(engine, /pickMarkdownPath\(defaultName: string, sourcePath\?: string\)[\s\S]*?defaultPath: defaultSavePath\(defaultName, sourcePath\)/);
});

test("App 各保存/导出入口传入源文件路径", () => {
  const app = read("src/App.tsx");
  assert.match(app, /pickSavePath\(pdf\.doc\.name, pdf\.doc\.path\)/);
  assert.match(app, /pickSavePath\(`\$\{fileStem\(pdf\.doc\.name\)\}-extract\.pdf`, pdf\.doc\.path\)/);
  assert.match(app, /pickPngSavePath\(`\$\{fileStem\(pdf\.doc\.name\)\}-long\.png`, pdf\.doc\.path\)/);
  assert.match(app, /pickSavePath\('images\.pdf', imagePaths\[0\]\)/);
  assert.match(app, /pickSavePath\(`\$\{fileStem\(pdf\.doc\.name\)\}-纯图\.pdf`, pdf\.doc\.path\)/);
  assert.match(app, /pickSavePath\(pdf\.doc\.name \|\| 'document\.pdf', pdf\.doc\.path\)/);
  assert.match(app, /sourcePath=\{doc\.path\}/);
});

test("压缩 / 合并 / Markdown 导出对话框透传源路径", () => {
  assert.match(read("src/components/CompressDialog.tsx"), /pickSavePath\(defaultName, sourcePath\)/);
  assert.match(read("src/components/MergeDialog.tsx"), /pickSavePath\(name, files\[0\]\)/);
  assert.match(read("src/components/MarkdownDialog.tsx"), /pickMarkdownPath\(defaultName, sourcePath\)/);
});
