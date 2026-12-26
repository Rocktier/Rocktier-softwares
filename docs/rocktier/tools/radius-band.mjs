#!/usr/bin/env node
/**
 * 闸门 radius-band —— 圆角收编进 L0 母版，字面像素只减不增。
 *
 * 为什么需要它（2026-12-19）：
 *   母版原本只有 xs(3) / sm(12) / md(20) / lg(28) / pill 五个档，
 *   **4–11px 这一整带是空的**。产品要一个「不那么圆的小控件」时没有令牌可引用，
 *   只能写像素。实测全仓 141 处字面 border-radius，落在 1/2/3/4/5/6/6.5/7/8/9/10/
 *   12/14/18/20 十五个值上——同一个「控件圆角」家族里有八种写法，8px 与 9px 的区别
 *   没有任何人能解释。已有的 scan-token-revert 看不见它：那条闸门只比
 *   :root / [data-theme] 里的**令牌重定义**，组件规则里的字面量从来不在射程内。
 *
 *   所以这一道补的不是「值对不对」，而是**不许再多一处**：把在用的值登记成具名令牌
 *   （母版新增 --radius-4/5/6/7/8/9/10/14），新代码引用名字；存量按文件记账，
 *   只允许下降。折叠档位（5/6/7 并进 8）是一次视觉改动，必须真机目测后在母版一处改完，
 *   不在本闸门职责内。
 *
 * 判据（三条）：
 *   1. 母版必须在四个主题块（:root/dark、light、sepia、contrast）里都定义整套圆角令牌。
 *      圆角不随主题变，但 light-theme-token-parity 只查 light，另两档靠这条兜住。
 *   2. 九份 tokens.css 快照必须与母版**字节一致**。family-check 的快照比对只覆盖
 *      REPOS 里的八款，apps/table 不在名单上（这条把它一并纳进来）。
 *   3. 每个 CSS/HTML 文件里的字面 border-radius 处数不得超过 docs/rocktier/radius-baseline.json
 *      的记录。新增未登记的违规文件同样报红。降了不拦，只提示可以 --bless 收尾。
 *
 * 排除：tokens.css 本身（母版就是写给组件引用的，含母版组件层）、
 *   design/ 与 .mock.html（设计稿不是产品代码）、website/（自带一套局部令牌，
 *   它的 --radius-sm 是 6px 而不是母版的 12px，换成 var() 等于改视觉，另案处理）。
 *
 * 用法：
 *   node radius-band.mjs [repoRoot]           # 校验，退出码 0 绿 / 1 红 / 2 扫不到东西
 *   node radius-band.mjs --bless              # 用当前实测值重写 baseline（收敛后收尾）
 *   node radius-band.mjs --self-test          # 三类违规各造一份合成样本，必须报红
 */

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const SELF = argv.includes("--self-test");
const BLESS = argv.includes("--bless");
const ROOT = resolve(argv.find((a) => !a.startsWith("--")) || join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".."));

const MASTER = join(ROOT, "docs", "rocktier", "tokens.css");
const BASELINE = join(ROOT, "docs", "rocktier", "radius-baseline.json");
const SNAPSHOT_GLOBS = [
  "src/styles/tokens.css", "ui/styles/tokens.css", "src/tokens.css", "src/css/tokens.css",
];

/* 圆角令牌全集。母版少任何一个、或少任何一个主题块，都算「产品引用会解析成空」。 */
const BAND = ["--radius-xs", "--radius-sm", "--radius-md", "--radius-lg", "--radius-pill",
  "--radius-4", "--radius-5", "--radius-6", "--radius-7", "--radius-8", "--radius-9", "--radius-10", "--radius-14"];
const SCOPES = [":root", "[data-theme=\"light\"]", "[data-theme=\"sepia\"]", "[data-theme=\"contrast\"]"];

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, " ");
const DECL = /border-radius:\s*([^;{}]+)/g;

/** 一条 border-radius 声明里是否有写死的像素档位。
 *  引用了 var() 的（含 calc(var(--x) - 2.5px) 这种同心推导）不算字面量。 */
const isLiteral = (val) => !val.includes("var(") && /(^|[\s(,])\d+(?:\.\d+)?px/.test(val);

/** 列 git 已跟踪文件——与 scan-token-revert 同款理由：CI 只看得到已跟踪文件，
 *  本地把 gitignore 的残留算进来会造出「本地红、CI 绿」的不可复现数字。 */
function tracked(relDir) {
  try {
    return execFileSync("git", ["-C", ROOT, "ls-files", "-z", "--", relDir], { encoding: "utf8", maxBuffer: 64 << 20 })
      .split("\0").filter(Boolean).map((p) => join(ROOT, p));
  } catch { return null; }
}
function walk(dir, acc = []) {
  for (const e of existsSync(dir) ? readdirSync(dir) : []) {
    if (e === "node_modules" || e === "dist" || e === "target" || e === ".git") continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(css|html)$/.test(e)) acc.push(p);
  }
  return acc;
}
const SKIP = [/\/design\//, /\.mock\.html$/, /(^|\/)design\//];

function countLiterals(text) {
  const css = stripComments(text);
  let n = 0;
  for (const m of css.matchAll(DECL)) if (isLiteral(m[1])) n++;
  return n;
}

/** 母版四个主题块是否都写齐整套圆角令牌 */
function bandGaps(masterText) {
  const css = stripComments(masterText);
  const gaps = [];
  for (const scope of SCOPES) {
    const at = css.indexOf(scope);
    if (at < 0) { gaps.push(`母版缺 ${scope} 块`); continue; }
    let depth = 0, i = css.indexOf("{", at);
    const start = i;
    for (; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") { depth--; if (depth === 0) break; }
    }
    const body = css.slice(start, i);
    const miss = BAND.filter((t) => !body.includes(`${t}:`));
    if (miss.length) gaps.push(`${scope} 缺 ${miss.length} 档：${miss.slice(0, 5).join(" ")}`);
  }
  return gaps;
}

/** 九份快照与母版字节一致（含 family-check 名单外的 table） */
function snapshotGaps(masterText) {
  const gaps = [];
  const appsDir = join(ROOT, "apps");
  const apps = readdirSync(appsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  let seen = 0;
  for (const a of apps) {
    const hit = SNAPSHOT_GLOBS.map((g) => join(appsDir, a, g)).find((p) => existsSync(p));
    if (!hit) { gaps.push(`apps/${a} 没有 tokens.css 快照`); continue; }
    seen++;
    if (readFileSync(hit, "utf8") !== masterText) gaps.push(`apps/${a} 的 ${relative(ROOT, hit)} 与母版不再字节一致`);
  }
  return { gaps, seen };
}

function scan() {
  const perFile = new Map();
  for (const dir of ["apps"]) {
    const files = tracked(dir) || walk(join(ROOT, dir));
    for (const f of files) {
      const rel = relative(ROOT, f).replace(/\\/g, "/");
      if (!/\.(css|html)$/.test(rel)) continue;
      if (rel.endsWith("tokens.css")) continue;
      if (SKIP.some((re) => re.test(rel))) continue;
      const n = countLiterals(readFileSync(f, "utf8"));
      if (n) perFile.set(rel, n);
    }
  }
  return perFile;
}

function readBaseline() {
  try { return JSON.parse(readFileSync(BASELINE, "utf8")).files || {}; } catch { return null; }
}

function bless(perFile) {
  const old = readBaseline();
  const doc = {
    $why: [
      "字面 border-radius 的存量记账（2026-12-19 立，闸门 docs/rocktier/tools/radius-band.mjs）。",
      "这里的数字不是「合格线」，是**此刻的欠债**。组件圆角请引用母版档位 --radius-4/5/6/7/8/9/10/12/14/20/28，",
      "别在这里加数字。收敛后用 `node docs/rocktier/tools/radius-band.mjs --bless` 把记账降到实测值。",
      "website/ 不在账上：它自带一套局部令牌（--radius-sm 是 6px），与家族 L0 不是一个尺度，另案处理。",
    ],
    files: Object.fromEntries([...perFile.entries()].sort((a, b) => b[1] - a[1])),
  };
  writeFileSync(BASELINE, JSON.stringify(doc, null, 2) + "\n");
  console.log(`✓ baseline 已按实测重写：${perFile.size} 个文件，合计 ${[...perFile.values()].reduce((a, b) => a + b, 0)} 处` +
    (old ? `（上一版 ${Object.keys(old).length} 个文件 / ${Object.values(old).reduce((a, b) => a + b, 0)} 处）` : ""));
}

function check(perFile, baseline) {
  const bad = [];
  const improved = [];
  for (const [f, n] of perFile) {
    const cap = baseline[f];
    if (cap === undefined) bad.push(`${f} 新增 ${n} 处字面圆角（未登记）—— 请引用母版 --radius-N 档位`);
    else if (n > cap) bad.push(`${f} 字面圆角 ${cap} → ${n}（+${n - cap}）—— 组件圆角请写 var(--radius-N)`);
    else if (n < cap) improved.push(`${f} ${cap} → ${n}`);
  }
  for (const f of Object.keys(baseline)) if (!perFile.has(f)) improved.push(`${f} ${baseline[f]} → 0（已清零）`);
  return { bad, improved };
}

/* ───────────────────────── self-test ───────────────────────── */
if (SELF) {
  let pass = 0, fail = 0;
  const ok = (name, cond) => { console.log(`${cond ? "  ok  " : "  ✗FAIL"} ${name}`); cond ? pass++ : fail++; };
  const master = readFileSync(MASTER, "utf8");
  ok("真实仓库必须绿", bandGaps(master).length === 0 && check(scan(), readBaseline() || {}).bad.length === 0);
  ok("母版任意一处缺档 → 报红", bandGaps(master.replace(/^\s*--radius-8: 8px;$/m, "")).length > 0);
  const perFile = scan();
  const base = Object.fromEntries(perFile);
  const worstEntry = [...perFile.entries()].sort((a, b) => b[1] - a[1])[0] || ["apps/pdf/src/styles/app.css", 1];
  if (!base[worstEntry[0]]) base[worstEntry[0]] = 1;
  const cutRoot = master.replace(/^\s*--radius-8: 8px;[^\n]*\n/m, "");
  const cutAll14 = master.replace(/^\s*--radius-14: 14px;[^\n]*\n/gm, "");
  ok("抽掉母版 --radius-8 → 报红", bandGaps(cutRoot).some((g) => g.includes(":root")));
  ok("整带抽掉 --radius-14 → 四个主题块全报缺档", bandGaps(cutAll14).length === SCOPES.length);
  ok("快照与母版不一致 → 报红", snapshotGaps(cutRoot).gaps.length >= 8);
  ok("快照一致（真实状态）→ 绿", snapshotGaps(master).gaps.length === 0);
  ok("存量文件 +1 → 报红", check(new Map(perFile).set(worstEntry[0], worstEntry[1] + 1), base).bad.length === 1);
  ok("新文件带字面圆角 → 报红", check(new Map(perFile).set("apps/pdf/src/styles/new.css", 1), base).bad.length === 1);
  ok("只降不升 → 绿", check(new Map(perFile).set(worstEntry[0], 0), base).bad.length === 0);
  console.log(`\nself-test: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
}

/* ───────────────────────── 主流程 ───────────────────────── */
if (!existsSync(MASTER)) { console.error(`✗ 找不到母版 ${MASTER}`); process.exit(2); }
const perFile = scan();
/* 全部归零时 perFile 为空是正确终态；但仍要确认 apps/ 下真的扫得到样式文件，防止空转绿。 */
const hasStyles = (tracked("apps") || walk(join(ROOT, "apps"))).some((f) => {
  const rel = relative(ROOT, f).replace(/\\/g, "/");
  return /\.(css|html)$/.test(rel) && !rel.endsWith("tokens.css") && !SKIP.some((re) => re.test(rel));
});
if (!hasStyles) { console.error("✗ 一个 apps/ 下的样式文件都没扫到 —— 不许空转绿"); process.exit(2); }
const total = [...perFile.values()].reduce((a, b) => a + b, 0);

if (BLESS) { bless(perFile); process.exit(0); }

let red = 0;
const gaps = bandGaps(readFileSync(MASTER, "utf8"));
if (gaps.length) {
  red += gaps.length;
  console.log("✗ 母版圆角档位不齐：");
  for (const g of gaps) console.log(`    ${g}`);
}
const { gaps: sg, seen } = snapshotGaps(readFileSync(MASTER, "utf8"));
if (sg.length) {
  red += sg.length;
  console.log(`✗ tokens.css 快照漂移（覆盖 ${seen} 款，含 family-check 名单外的产品）：`);
  for (const g of sg) console.log(`    ${g}`);
}
const baseline = readBaseline();
if (!baseline) {
  console.error("✗ 没有 docs/rocktier/radius-baseline.json（或其 JSON 坏了）—— 闸门不许空转绿");
  process.exit(1);
}
const { bad, improved } = check(perFile, baseline);
if (bad.length) {
  red += bad.length;
  console.log("✗ 字面 border-radius 超出记账：");
  for (const b of bad) console.log(`    ${b}`);
}
if (improved.length) {
  console.log(`ℹ ${improved.length} 个文件的字面圆角已下降（记账偏高，收尾跑 --bless）：`);
  for (const i of improved.slice(0, 8)) console.log(`    ${i}`);
  if (improved.length > 8) console.log(`    …另 ${improved.length - 8} 项`);
}
console.log(`\n实测 ${perFile.size} 个文件 / ${total} 处字面圆角；母版 ${SCOPES.length} 档主题块 × ${BAND.length} 个令牌；快照 ${seen} 份`);
if (red) { console.log(`✗ ${red} 项不合规`); process.exit(1); }
console.log("✅ 圆角档位齐平、快照一致、字面量未增长");
