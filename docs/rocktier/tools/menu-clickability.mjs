#!/usr/bin/env node
/* 家族菜单栏可点性检测 —— CLI 入口。
   核心逻辑在 menu-clickability-lib.mjs（中央闸门 family-check.mjs 也用它，
   两份实现会漂移，所以只留一份）。

   用法：
     node tools/menu-clickability.mjs            汇总表
     node tools/menu-clickability.mjs --verbose  每仓明细（含死项定义位置）
   退出码：0 = 全有响应；1 = 有死项。 */

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runMenuCheck, findBareAmpersand, findUnlocalizedPredefined, findWindowsPredefinedMinimize } from "./menu-clickability-lib.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const VERBOSE = process.argv.includes("--verbose");

const m = runMenuCheck(ROOT);
console.log(`\n  ── 家族菜单可点性检测（${m.products} 个产品仓 / 共 ${m.rows.reduce((n, r) => n + r.n, 0)} 个菜单项）──`);

if (VERBOSE) {
  for (const r of m.rows) {
    console.log(`\n  ── ${r.label} ──`);
    console.log(`      菜单项(${r.n}): ${[...r.where.keys()].join(", ")}`);
    console.log(`      分发: ${r.mode}${r.feListened === null ? "" : ` · 前端 listen=${r.feListened}`}`);
    if (r.dead.length) {
      console.log(`      ❌ 点了无反应 (${r.dead.length}):`);
      for (const d of r.dead) console.log(`         ${d.padEnd(20)} 定义于 ${r.where.get(d)}`);
    } else console.log(`      ✅ 全部有响应`);
  }
}

console.log(`\n  ${"仓库".padEnd(30)} ${"项".padEnd(4)} ${"分发".padEnd(22)} 结果`);
console.log(`  ${"-".repeat(76)}`);
for (const r of m.rows) {
  const res = r.dead.length ? `❌ ${r.dead.length} 死项: ${r.dead.join(",")}` : "✅";
  console.log(`  ${r.label.padEnd(30)} ${String(r.n).padEnd(4)} ${r.mode.padEnd(22)} ${res}`);
}
console.log("");
console.log(m.deadAll === 0
  ? "  ✅ 全部菜单项都有响应路径"
  : `  ❌ ${m.deadAll} 个菜单项点了没有任何反应`);
console.log("");

/* 第二道判据（同一支闸门）：文案里的裸 `&`。理由见 lib 里 findBareAmpersand 的注释。
   与「点得动」无关，但同属「菜单条在用户眼里坏没坏」，所以并在这里一起报。 */
const amp = findBareAmpersand(ROOT);
if (amp.length) {
  console.log(`  ❌ ${amp.length} 处菜单文案含未转义的单个 &（必须写 &&，否则两个平台都会吞掉它）：`);
  for (const h of amp) console.log(`     ${h.product}  ${h.file.split("/apps/").pop()}:${h.line}  ${h.text}`);
  console.log("");
} else {
  console.log("  ✅ 没有未转义的 & 文案");
  console.log("");
}

/* 第三道判据：预定义项不能把标题交给操作系统。理由见 lib 里
   findUnlocalizedPredefined 的注释（英文系统 + 中文界面 = 中英混杂）。 */
const unpre = findUnlocalizedPredefined(ROOT);
if (unpre.length) {
  console.log(`  ❌ ${unpre.length} 个预定义菜单项未显式本地化（None 会跟随系统语言）：`);
  for (const h of unpre) console.log(`     ${h.product}  ${h.file.split("/apps/").pop()}:${h.line}  ${h.item}`);
  console.log("");
} else {
  console.log("  ✅ 预定义菜单项全部显式本地化");
  console.log("");
}

/* 第四道判据：Windows Minimize 不得使用预定义项（会渲染无效的 Ctrl+M）。 */
const ctrlM = findWindowsPredefinedMinimize(ROOT);
if (ctrlM.length) {
  console.log(`  ❌ ${ctrlM.length} 处 Minimize 仍走预定义项（Windows 会渲染无效 Ctrl+M）：`);
  for (const h of ctrlM) console.log(`     ${h.product}  ${h.file.split("/apps/").pop()}:${h.line}  ${h.text}`);
  console.log("");
} else {
  console.log("  ✅ Windows Minimize 全部使用自定义项");
  console.log("");
}

process.exit(m.deadAll === 0 && amp.length === 0 && unpre.length === 0 && ctrlM.length === 0 ? 0 : 1);