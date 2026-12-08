// 阶段 344 · P2-5：Compressor 中文界面里许可过期与批量结果不能再露英文。
//
// 两条判据（静态扫描 + 纯函数断言，零依赖）：
//   ① 文件行的 `r.error` 必须过 localizeError（此前直接显示 Rust 原文）；
//   ② 左下批量结果 "Done: 0 ok, 1 failed" 必须包在 t(zh, en) 里且有中文词条。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { localizeError } from "../src/services/errorText.ts";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const APP_TSX = readFileSync(join(APP, "src/App.tsx"), "utf8");

test("文件行错误：r.error 经 localizeError，而不是原样落盘", () => {
  assert.match(
    APP_TSX,
    /error: r\.error \? localizeError\(r\.error, langRef\.current === "zh"\) : undefined/,
    "compress_file 的 r.error 必须本地化后再进文件行",
  );
});

test("左下批量结果：Done 文案包在 t() 里，中文侧是完整中文", () => {
  assert.match(
    APP_TSX,
    /t\(`完成：\$\{ok\} 成功，\$\{fail\} 失败`, `Done: \$\{ok\} ok, \$\{fail\} failed`\)/,
    "失败批次的结果文案必须走 t(zh, en)",
  );
  assert.match(
    APP_TSX,
    /t\(`完成：\$\{ok\} 个文件`, `Done: \$\{ok\} file\$\{ok === 1 \? "" : "s"\}`\)/,
    "全成功批次的结果文案必须走 t(zh, en)",
  );
});

test("英文整句也能翻回中文（旧层直接回传英文时不再半句裸露）", () => {
  assert.match(
    localizeError("Your license has expired. Activate to continue.", true),
    /许可/,
  );
  assert.equal(localizeError("LICENSE_EXPIRED", true), "许可已到期，激活后重试。");
});
