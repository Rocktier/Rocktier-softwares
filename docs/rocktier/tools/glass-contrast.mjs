// 玻璃透光对比度闸门 —— 2026-11-29 立（R8）
//
// 为什么要有这一道：
//   8 款产品各有一份 `scripts/verify-glass-contrast.mjs`（算「玻璃底 + 文字」
//   在极端载体上的 WCAG 比值），但**没有任何工作流调用它们**。R0 把 Markdown
//   的玻璃令牌从 app.css 抽到 glass.css，这份脚本还在读 app.css，于是它当场
//   读到 0 个令牌、报 30 项失败 —— 而十四道闸门全绿，没人知道。
//
//   不是脚本没用，是没人跑。这道闸门只做一件事：把 8 份都跑一遍，任何一份
//   非零退出就整体判红。产品内部的判据（极端底、抽屉文字作用域）保持原样，
//   不在这里重写 —— 两份实现迟早会漂。
//
// 为什么不做 --self-test：产品脚本自己的负对照在 R8 已经真实发生过一次
//   （Markdown 读空 → 30 项红），比人造样本更有说服力。这道闸门守的是
//   「被调用」，不是「判据内容」。
//
// 用法: node glass-contrast.mjs <familyRoot>
// 退出码 0 = 8 份全过；1 = 有失败/缺脚本

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";

const root = process.argv[2] || ".";

const LEGACY = {
  pdf: "Rocktier PDF",
  markdown: "Rocktier MD",
  write: "Rocktier Write",
  pic2webp: "Rocktier Pic2Webp",
  "cad-viewer": "Rocktier CAD Viewer",
  ocr: "Rocktier OCR",
  journal: "Rocktier-Journal",
  compressor: "Rocktier-Compressor",
};

const dirOf = (id) => {
  for (const p of [LEGACY[id], join("apps", id)]) {
    if (!p) continue;
    const d = resolve(join(root, p));
    if (existsSync(d)) return d;
  }
  return null;
};

let fails = 0;
console.log("玻璃透光对比度（每款自带的 verify-glass-contrast）");
for (const id of Object.keys(LEGACY)) {
  const dir = dirOf(id);
  if (!dir) {
    console.log(`  ✗ ${id}：找不到产品目录`);
    fails += 1;
    continue;
  }
  const script = join(dir, "scripts", "verify-glass-contrast.mjs");
  if (!existsSync(script)) {
    console.log(`  ✗ ${id}：缺 scripts/verify-glass-contrast.mjs`);
    fails += 1;
    continue;
  }
  try {
    execFileSync(process.execPath, [script], { cwd: dir, stdio: "pipe" });
    console.log(`  ✓ ${id}`);
  } catch (e) {
    const out = `${e.stdout || ""}${e.stderr || ""}`.toString();
    const last = out.trim().split("\n").filter(Boolean).slice(-1)[0] || "(无输出)";
    console.log(`  ✗ ${id}：${last.trim()}`);
    fails += 1;
  }
}

console.log(`\n合计失败 ${fails} 款`);
process.exit(fails > 0 ? 1 : 0);
