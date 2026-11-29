// CI shell 静默陷阱扫描器 —— 两类「看着没事、上了 CI 才炸」的写法
//
// 本文件的前身是 signing-args.mjs。2026-11-30 一天里在同一批文件上踩到两个
// 形状不同的坑，索性合成一道闸门，免得再开第三个文件。
//
// ── 规则 ①：Developer ID 签名必须带 --timestamp ──
//   PDF / OCR / Compressor 三款的 macOS 腿在 11-27 全红，表面症状是
//   `APPLE_CERT_P12 is set but contains no Developer ID Application identity`
//   之后的 `status: Invalid` → `CloudKit ... Record not found` → `staple
//   failed, Error 65`。看着像证书坏了，实际证书一直是好的。
//   公证服务要求每个签名带安全时间戳，缺了它上传照样成功，只在审核阶段判 Invalid。
//   根因不是谁手滑，是**同一段签名命令被抄了 6 份**，改一份不会同步。
//
// ── 规则 ②：变量名后面紧跟全角标点，必须写成 ${var} ──
//   pic2webp 的 build-and-sign.sh 第 163 行原本是
//       echo "签名方式: Developer ID + 公证（$identity）"
//   在 UTF-8 locale 下 bash 把全角 `）` 当成了变量名的一部分，于是
//   `identity）: unbound variable` —— set -u 下直接退出 1。
//   这行在 CI 上从来没被执行到（更早一步就死了），所以潜伏了很久；
//   一旦前面修好，它立刻变成拦路虎。`$MIN_MAJOR（` 同型。
//
// 抓什么：
//   `.github/workflows/*.yml`、`apps/*/scripts/*.sh`、`scripts/*.sh`。
//
// 抓不到什么：
//   · 时间戳之外的公证失败原因（entitlements 缺项、嵌套二进制没签）；
//   · 全角标点之外的 set -u 陷阱（数组越界、空 glob 等）。
//   所以本闸门绿 ≠ 公证一定过，只保证「这两类形状」不再漂。
//
// 用法: node ci-shell-check.mjs      （cwd 需为 monorepo 根）
// 退出码 0 = 干净；1 = 有命中

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();

/** 把 `\` 续行合并成一行，返回 { line, text } 列表（line = 起始行号） */
function logicalLines(src) {
  const raw = src.split(/\r?\n/);
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    let text = raw[i];
    const start = i + 1;
    while (/\\\s*$/.test(text) && i + 1 < raw.length) {
      i += 1;
      text = `${text.replace(/\\\s*$/, " ")}${raw[i]}`;
    }
    out.push({ line: start, text });
  }
  return out;
}

/** 这一行是不是「拿真身份签名」 */
function isIdentitySign(text) {
  if (/\bcodesign\b[^\n]*\$(\{?identity\}?)/.test(text)) return true;
  // sign_app=(-s "$identity" ...) 这种数组形态，真正的 codesign 在后面展开
  if (/sign_app=\([^\n]*\$(\{?identity\}?)/.test(text)) return true;
  return false;
}

/** 变量后面直接贴全角标点 —— UTF-8 locale 下会被吞进变量名 */
const FULLWIDTH_AFTER_VAR = /\$[A-Za-z_][A-Za-z0-9_]*[（）【】「」，。：；、！？《》…—]/;

function collectTargets() {
  const out = [];
  const wfDir = join(ROOT, ".github", "workflows");
  if (existsSync(wfDir)) {
    for (const f of readdirSync(wfDir)) {
      if (/\.ya?ml$/.test(f)) out.push(join(".github/workflows", f));
    }
  }
  const appsDir = join(ROOT, "apps");
  if (existsSync(appsDir)) {
    for (const app of readdirSync(appsDir)) {
      const sd = join(appsDir, app, "scripts");
      if (!existsSync(sd)) continue;
      for (const f of readdirSync(sd)) {
        if (f.endsWith(".sh")) out.push(join("apps", app, "scripts", f));
      }
    }
  }
  const repoScripts = join(ROOT, "scripts");
  if (existsSync(repoScripts)) {
    for (const f of readdirSync(repoScripts)) {
      if (f.endsWith(".sh")) out.push(join("scripts", f));
    }
  }
  return out;
}

const targets = collectTargets();

// 扫 0 个文件必须红：绿得像个通过、实际什么都没看，是最危险的形状。
if (targets.length === 0) {
  console.log("✗ 一个文件都没扫到 —— cwd 不是 monorepo 根？本次结果无意义");
  process.exit(1);
}

const noTimestamp = [];
const unbraced = [];
let signingPoints = 0;

for (const rel of targets) {
  const src = readFileSync(join(ROOT, rel), "utf8");
  for (const { line, text } of logicalLines(src)) {
    if (isIdentitySign(text)) {
      signingPoints += 1;
      if (!text.includes("--timestamp")) {
        noTimestamp.push({ file: rel, line, text: text.trim() });
      }
    }
    if (FULLWIDTH_AFTER_VAR.test(text)) {
      unbraced.push({ file: rel, line, text: text.trim() });
    }
  }
}

console.log(`已扫 ${targets.length} 个文件，Developer ID 签名点 ${signingPoints} 处`);

// 规则 ①b：由内向外签名收敛在 scripts/sign-macos-app.sh 一处，
// 它自己必须带硬化运行时与时间戳。谁把这两个参数删了，这里立刻红。
const SHARED_SIGN = join(ROOT, "scripts", "sign-macos-app.sh");
const sharedProblems = [];
if (!existsSync(SHARED_SIGN)) {
  sharedProblems.push("scripts/sign-macos-app.sh 不存在 —— 由内向外签名没有实现处");
} else {
  const body = readFileSync(SHARED_SIGN, "utf8");
  if (!body.includes("--options runtime")) sharedProblems.push("sign-macos-app.sh 缺 --options runtime");
  if (!body.includes("--timestamp")) sharedProblems.push("sign-macos-app.sh 缺 --timestamp");
}

if (signingPoints === 0 && sharedProblems.length === 0) {
  console.log("✗ 一处 Developer ID 签名都没找到 —— 正则或目录结构变了，本结果无意义");
  process.exit(1);
}

// ── 规则 ③：工作流并发组不得撞车 ──
// `concurrency.group` 用 `${{ github.workflow }}` 时，取的是**工作流显示名**而不是
// 文件名。八款构建工作流的名字都叫「Build & Release」，于是它们共用一个组，
// 同 ref 下并发触发会互相 cancel —— 2026-11-30 一次触发四款，只剩最后触发的在跑。
// 字面量组名（`mas-package`）同理：两个不同产品写同一串，也会互相等。
const wfNames = new Map(); // file -> name
const wfGroups = new Map(); // file -> group 表达式
const wfDir2 = join(ROOT, ".github", "workflows");
if (existsSync(wfDir2)) {
  for (const f of readdirSync(wfDir2)) {
    if (!/\.ya?ml$/.test(f)) continue;
    const rel = join(".github/workflows", f);
    const lines = readFileSync(join(ROOT, rel), "utf8").split(/\r?\n/);
    let name = "";
    let group = "";
    let inConc = false;
    for (const ln of lines) {
      const nm = /^name:\s*(.+?)\s*$/.exec(ln);
      if (nm) { name = nm[1].replace(/^["']|["']$/g, ""); continue; }
      if (/^concurrency:\s*$/.test(ln)) { inConc = true; continue; }
      if (inConc) {
        const gm = /^\s+group:\s*(.+?)\s*$/.exec(ln);
        if (gm) { group = gm[1]; inConc = false; continue; }
        if (/^\S/.test(ln)) inConc = false;
      }
    }
    wfNames.set(rel, name);
    if (group) wfGroups.set(rel, group);
  }
}

// 把 `${{ github.workflow }}` 按该文件自己的 name 代入，再比最终字符串
const resolved = new Map(); // group -> [files]
for (const [file, group] of wfGroups) {
  const key = group.replace(/\$\{\{\s*github\.workflow\s*\}\}/g, wfNames.get(file) || "");
  if (!resolved.has(key)) resolved.set(key, []);
  resolved.get(key).push({ file, group });
}
const groupClashes = [];
for (const [key, list] of resolved) {
  if (list.length > 1) groupClashes.push({ key, list });
}

let bad = false;

if (sharedProblems.length) {
  bad = true;
  console.log("\n①b 共享签名脚本本身不合格：");
  for (const p of sharedProblems) console.log(`  ✗ ${p}`);
}

if (noTimestamp.length) {
  bad = true;
  console.log("\n① 签名缺 --timestamp：");
  for (const h of noTimestamp) {
    console.log(`  ✗ ${h.file}:${h.line}`);
    console.log(`      ${h.text}`);
  }
  console.log("  后果：上传公证成功，审核判 Invalid，staple 报 Error 65 —— 症状极像证书失效。");
}

if (unbraced.length) {
  bad = true;
  console.log("\n② 变量后直接贴全角标点（要写成 ${var}）：");
  for (const h of unbraced) {
    console.log(`  ✗ ${h.file}:${h.line}`);
    console.log(`      ${h.text}`);
  }
  console.log("  后果：UTF-8 locale 下 bash 把全角标点算进变量名，set -u 直接 unbound variable。");
}

if (groupClashes.length) {
  bad = true;
  console.log("\n③ 工作流并发组撞车（同组会互相 cancel / 排队）：");
  for (const c of groupClashes) {
    console.log(`  ✗ 组 "${c.key}" 被 ${c.list.length} 个工作流共用：`);
    for (const it of c.list) console.log(`      ${it.file}   (${it.group})`);
  }
  console.log("  组名要每款唯一：`github.workflow` 取的是显示名，八款都叫「Build & Release」。");
}

if (!bad) {
  console.log("✓ 三类都干净");
  process.exit(0);
}

console.log(`\n✗ 合计 ${noTimestamp.length + unbraced.length + sharedProblems.length} 处参数问题、${groupClashes.length} 处并发组撞车`);
process.exit(1);
