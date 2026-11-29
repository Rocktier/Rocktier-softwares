// 签名参数漂移扫描器 —— 所有 Developer ID 签名都必须带安全时间戳
//
// 为什么需要它（2026-11-30）：
//   PDF / OCR / Compressor 三款的 macOS 腿在 11-27 全红，表面症状是
//   `APPLE_CERT_P12 is set but contains no Developer ID Application identity`
//   之后的 `status: Invalid` → `Cloudflare record not found` → `staple
//   failed, Error 65`。看着像证书坏了，实际证书一直是好的：
//   **那三款的 codesign 少了 `--timestamp`**。公证服务要求每个签名都带
//   安全时间戳，缺了它上传照样成功，只在审核阶段判 Invalid。
//   同一天 Write / Journal / Markdown 三款带了这个参数，公证一次过。
//
//   根因不是谁手滑，是**同一段签名命令被抄了 6 份**，改一份不会同步。
//   这条闸门把「抄漏」变成红字，成本远低于一次 30 分钟的 macOS 构建。
//
// 抓什么：
//   `.github/workflows/*.yml` 与 `apps/*/scripts/*.sh`、`scripts/*.sh` 里
//   凡是拿 $identity 去 codesign 的地方（含 `sign_app=( ... )` 数组形态），
//   必须同时出现 `--timestamp`。ad-hoc 的 `codesign -s -` 不管。
//
// 抓不到什么：
//   · 时间戳之外的公证失败原因（entitlements 缺项、嵌套二进制没签）；
//   · tauri.conf.json 里另配的签名身份。
//   所以本闸门绿 ≠ 公证一定过，只保证「参数形状」这件事不再漂。
//
// 用法: node signing-args.mjs         （cwd 需为 monorepo 根）
// 退出码 0 = 全部带；1 = 有遗漏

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

const targets = [];
const wfDir = join(ROOT, ".github", "workflows");
if (existsSync(wfDir)) {
  for (const f of readdirSync(wfDir)) {
    if (/\.ya?ml$/.test(f)) targets.push(join(".github/workflows", f));
  }
}
const appsDir = join(ROOT, "apps");
if (existsSync(appsDir)) {
  for (const app of readdirSync(appsDir)) {
    const sd = join(appsDir, app, "scripts");
    if (!existsSync(sd)) continue;
    for (const f of readdirSync(sd)) {
      if (f.endsWith(".sh")) targets.push(join("apps", app, "scripts", f));
    }
  }
}
const repoScripts = join(ROOT, "scripts");
if (existsSync(repoScripts)) {
  for (const f of readdirSync(repoScripts)) {
    if (f.endsWith(".sh")) targets.push(join("scripts", f));
  }
}

// 扫 0 个文件必须红：绿得像个通过、实际什么都没看，是最危险的形状。
if (targets.length === 0) {
  console.log("✗ 一个签名脚本都没扫到 —— cwd 不是 monorepo 根？本次结果无意义");
  process.exit(1);
}

const hits = [];
let checkedLines = 0;

for (const rel of targets) {
  const src = readFileSync(join(ROOT, rel), "utf8");
  for (const { line, text } of logicalLines(src)) {
    if (!isIdentitySign(text)) continue;
    checkedLines += 1;
    if (!text.includes("--timestamp")) {
      hits.push({ file: rel, line, text: text.trim() });
    }
  }
}

console.log(`已扫 ${targets.length} 个文件，Developer ID 签名点 ${checkedLines} 处`);

if (checkedLines === 0) {
  console.log("✗ 一处 Developer ID 签名都没找到 —— 正则或目录结构变了，本结果无意义");
  process.exit(1);
}

if (hits.length === 0) {
  console.log("✓ 全部带 --timestamp");
  process.exit(0);
}

console.log("");
for (const h of hits) {
  console.log(`✗ ${h.file}:${h.line}`);
  console.log(`    ${h.text}`);
}
console.log(`\n✗ ${hits.length} 处签名缺 --timestamp。后果：上传公证成功，`);
console.log("  审核判 Invalid，staple 报 Error 65 —— 症状极像证书失效。");
process.exit(1);
