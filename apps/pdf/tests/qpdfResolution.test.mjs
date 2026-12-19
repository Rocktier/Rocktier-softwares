// qpdf sidecar 的定位契约（零依赖、静态）。
//
// 背景：发布包里 qpdf 在 `Contents/Resources/resources/qpdf/`（macOS）/
// 安装目录的 resources 下，而可执行文件在 `Contents/MacOS/`。定位器曾经只从
// `current_exe()` 往上找，导致 1.3.5 正式包「压缩」全线报 qpdf engine not
// found。Rust 单测本机不能跑（构建只走 CI），所以这条契约在源码层拦住回退：
// 只要命令入口不再把 Tauri 的 resource_dir 传给压缩管线，这里就红。
//
// 同时锁定「失败不能吞成笼统文案」：压缩对话框必须能展示底层错误原文。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (rel) => readFileSync(join(APP, rel), "utf8");

test("qpdf 定位接受包内资源目录，而非只看 current_exe", () => {
  const src = read("src-tauri/src/compress.rs");
  assert.match(
    src,
    /pub fn find_qpdf\(bundle_dirs: &\[PathBuf\]\)/,
    "find_qpdf 必须接收包内资源目录参数",
  );
  assert.match(
    src,
    /for dir in bundle_dirs \{\s*candidates\.push\(dir\.join\(name\)\);/,
    "包内资源目录必须进入候选列表",
  );
});

test("压缩命令把 resource_dir 的两种布局都交给定位器", () => {
  const src = read("src-tauri/src/commands.rs");
  assert.match(src, /app\.path\(\)\.resource_dir\(\)/, "必须解析 Tauri 资源目录");
  assert.match(src, /join\("resources"\)\.join\("qpdf"\)/, "必须覆盖 resources/qpdf 布局");
  assert.match(src, /join\("qpdf"\)/, "必须覆盖 qpdf 直接位于资源根目录的布局");
  assert.match(
    src,
    /compress::compress\([^)]*&bundle_dirs/s,
    "bundle_dirs 必须实际传入压缩管线",
  );
});

test("压缩对话框透传底层错误，不吞成单一失败文案", () => {
  const dialog = read("src/components/CompressDialog.tsx");
  assert.match(
    dialog,
    /onRun: \(profile: CompressProfile, output: string\) => Promise<CompressRunResult>/,
    "onRun 必须把底层错误原文带回来（CompressRunResult.error），失败与产物分开",
  );
  // 成功判定不能是「返回了点什么」：错误分支先走，产物分支只在 error 为空时生效。
  assert.match(dialog, /if \(failure\) \{/, "失败分支必须先判");
  assert.match(dialog, /setError\(failure\)/, "错误原文必须直接上屏");
  assert.match(
    read("src/App.tsx"),
    /return \{ error: raw \}/,
    "App 侧必须把 localizeError 的结果交回去，而不是笼统文案",
  );
});
