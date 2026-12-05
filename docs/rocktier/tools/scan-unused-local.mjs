#!/usr/bin/env node
/**
 * unused-local（2026-12-05，阶段 322 的判据缺口）
 *
 * 背景：`9b5b6a5` 修掉 markdown StatusBar 的 TS6133 —— 删掉红点后
 * `const busy = modified || syncing;` 成了孤变量。本机 19 道闸门全绿，
 * CI 的 `tsc --noUnusedLocals` 才抓到。闸门里没有一条编译 TSX，
 * 于是一个「删掉唯一使用者」的改动能安静地过完本地全部检查。
 *
 * 本机没有 tsc、也不许装 node_modules，所以这里做保守的静态扫描：
 * 只看 `const|let NAME = ...` 这种单行声明，若 NAME 在该文件其余位置
 * 一次都没作为值出现，就报红。刻意不做的事：
 *   · 不扫解构（`const [a, b] = ...`）—— 名字多、误报高，漏掉好过误报
 *   · 不扫 export —— 使用者在别的文件，本地计数天然为 0
 *   · 不扫 `_` 开头 —— 约定俗成的占位符
 *   · 不扫 .d.ts / dist / node_modules
 * 这样换来的是可用性：真出现孤变量时能挡住，其余不添乱。
 *
 * 自带 --self-test：四种违规各造一份合成源码必须报红；四种正例必须绿。
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const argv = process.argv.slice(2);
const ROOT = resolve(argv[1] || ".");

const DECL = /^\s*(?:export\s+)?(const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=;]+)?=/;

/** 统计标识符在源码中出现的次数（声明处不计入） */
function countUses(src, name) {
  const re = new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b`, "g");
  let n = 0;
  for (const line of src.split(/\r?\n/)) {
    const bare = new RegExp(`^\\s*(?:export\\s+)?(?:const|let)\\s+${name.replace(/\$/g, "\\$")}\\b`);
    const hits = line.match(re) || [];
    if (bare.test(line)) n += Math.max(0, hits.length - 1);
    else n += hits.length;
  }
  return n;
}

/** 返回 [{file, line, name}] —— 只报真孤量 */
export function scanSource(src, label = "<memory>") {
  const bad = [];
  for (const [i, line] of src.split(/\r?\n/).entries()) {
    const m = line.match(DECL);
    if (!m) continue;
    const [, kind, name] = m;
    if (name.startsWith("_")) continue;
    if (/^\s*export\s+/.test(line)) continue;
    if (/^\s*(const|let)\s*[\{\[]/.test(line)) continue;
    if (countUses(src, name) === 0) bad.push({ file: label, line: i + 1, name, kind });
  }
  return bad;
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "dist" || e.name === "node_modules" || e.name === "target") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

function selfTest() {
  const cases = [
    ["孤 const", `function A(){\n  const busy = modified || syncing;\n  return <span>{t("x")}</span>;\n}`, true],
    ["孤 let", `function A(){\n  let total = 0;\n  doThing();\n}`, true],
    ["JSX 内无引用", `function A(){\n  const label = t("x");\n  return <div />;\n}`, true],
    ["闭包内无引用", `function A(){\n  const handler = () => 1;\n  useEffect(() => {}, []);\n}`, true],
    ["export 豁免", `export const busy = 1;`, false],
    ["解构豁免", `const [busy, setBusy] = useState(0);\nsetBusy(1);`, false],
    ["下划线豁免", `const _busy = 1;`, false],
    ["正常使用", `const busy = 1;\nreturn busy + 1;`, false],
  ];
  let ok = true;
  for (const [name, src, shouldFail] of cases) {
    const hit = scanSource(src).length > 0;
    if (hit !== shouldFail) {
      console.error(`✗ self-test ${name}: ${hit ? "报红" : "绿"}，期望 ${shouldFail ? "报红" : "绿"}`);
      ok = false;
    }
  }
  if (!ok) process.exit(1);
  console.log(`✓ unused-local self-test ${cases.length}/${cases.length}`);
}

if (argv.includes("--self-test")) selfTest();
else {
  const files = [...walk(join(ROOT, "apps")), ...walk(join(ROOT, "packages", "core-ui", "src"))];
  const bad = files.flatMap((f) => scanSource(readFileSync(f, "utf8"), relative(ROOT, f)));
  if (bad.length) {
    console.error(`✗ unused-local：${bad.length} 处孤变量（删掉唯一使用者后残留）`);
    for (const b of bad) console.error(`  ${b.file}:${b.line}  ${b.kind} ${b.name}`);
    process.exit(1);
  }
  console.log(`✓ unused-local：扫描 ${files.length} 个 ts/tsx 文件，无孤变量`);
}
