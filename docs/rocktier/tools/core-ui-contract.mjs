#!/usr/bin/env node
/**
 * 闸门 core-ui-contract —— 家族前端共享层的接入契约。
 *
 * 为什么需要它（2026-12-04）：
 *   `packages/core-ui` 走的是「源码级共享」而不是 npm 包 —— 8 款各自 `npm ci`，
 *   做成 `file:` 依赖会让 8 份 lock 全部变动，而 `npm ci` 对 lock 的精确性要求
 *   与 `cargo --locked` 同类，手改必红（Rust 侧刚在这上面栽过一次，D-224）。
 *   源码级共享的代价是**路径由人手写**：`apps/<app>/src/family-core.ts` 里那句
 *   `../../../packages/core-ui/src/index` 数错一层，本地一切正常，CI 才炸
 *   （D-223 的同一形状）。所以路径必须被机器验一次。
 *
 * 判据：
 *   1. 六款（pdf / markdown / write / journal / compressor / cad-viewer）的
 *      `src/family-core.ts` 必须存在，且里面的 `from "..."` 解析后必须是仓库内
 *      真实存在的文件；解析结果按**真实路径**打印，数错层级一眼看得出。
 *      注意不能用 family-gate 的软链农场判断 —— 农场里没有 `packages/`，
 *      而且软链会改变相对路径的基准目录。
 *   2. 六款 src 下不得再出现 `export interface LicenseInfo` / `export type UpdateState`
 *      / `export type UpdateResult` 的本地定义。允许回退到「各写一份」正是这类
 *      重构最常见的死法：半年后有人觉得共享层碍事，就地复制一份，闸门不红。
 *   3. `packages/core-ui/src/**{'.ts'}` 里不得出现裸模块 import（非 `.` 开头）。
 *      共享层被 5 个 React 应用与 1 个 Svelte 应用同时编译，而各自的 node_modules
 *      在 `apps/<app>/` 下 —— 从 `packages/core-ui/src/` 往上找不到它们。
 *      引 `react` 或 `@tauri-apps/api` 会在 tsc 阶段 ENOENT，且只在 CI 现形。
 *   4. 四款键表派（pdf / markdown / write / journal）的 `en.ts` 必须含共享层
 *      会返回的 10 个 license 键。共享层负责「状态 → 键名」，字典里没有那个键
 *      时界面会直接显示原文键（如 `license.refunded`），而 tsc 不会报错。
 *      compressor / cad-viewer 不在此列：它们用行内双语，没有键表。
 *
 * 退出码：0 通过；1 有违规；2 扫不到必要目录（不许空转绿）。
 */

import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const CORE = join(ROOT, "packages/core-ui");
const APPS = join(ROOT, "apps");

/** 有 LicenseDialog / UpdateDialog 的六款。ocr 与 pic2webp 是原生 JS，没有这套弹窗。 */
const CONSUMERS = ["pdf", "markdown", "write", "journal", "compressor", "cad-viewer"];

/** 有 i18n 键表的四款（另两款用行内双语 t(zh, en) / L(zh, en)）。 */
const KEY_TABLE_APPS = ["pdf", "markdown", "write", "journal"];

/** 共享层会返回的键 —— 与 packages/core-ui/src/license.ts 里的两张映射表同步。 */
const REQUIRED_LICENSE_KEYS = [
  // LICENSE_STATE_KEYS
  "loading",
  "licensedFamily",
  "licensed",
  "expired",
  "trialLeft",
  // ACTIVATE_ERROR_KEYS
  "offline",
  "wrongProduct",
  "refunded",
  "deviceLimit",
  "invalid",
];

/** 本地重定义判据：这几行出现过就说明有人把类型抄回来了。 */
const REDEFINITION_PATTERNS = [
  { re: /^\s*export\s+interface\s+LicenseInfo\s*\{/m, what: "export interface LicenseInfo" },
  { re: /^\s*export\s+type\s+UpdateState\s*=/m, what: "export type UpdateState =" },
  { re: /^\s*export\s+type\s+UpdateResult\s*=/m, what: "export type UpdateResult =" },
];

let failed = 0;
function fail(msg) {
  console.log(`  ✗ ${msg}`);
  failed += 1;
}
function ok(msg) {
  console.log(`  ✓ ${msg}`);
}

/* ---------- 判据 0：目录存在 ---------- */
if (!existsSync(CORE) || !existsSync(join(CORE, "src"))) {
  console.error(`✗ 扫不到 ${CORE}（不许空转绿）`);
  process.exit(2);
}
if (!existsSync(APPS)) {
  console.error(`✗ 扫不到 ${APPS}`);
  process.exit(2);
}

/* ---------- 判据 1：入口存在且路径可解析 ---------- */
/**
 * 按 TS 的模块解析规则给候选路径补扩展名。
 *
 * 只查字面路径会把 `.../src/index` 判成不存在 —— 真实文件是 `index.ts`，
 * 而 TS / Vite 默认省略扩展名。第一次跑这道闸门时就是这么误报的六款全红，
 * 差点被当成「层级数错」去改路径（那才是真的会把好代码改坏）。
 */
function resolveLikeTs(base) {
  const candidates = ["", ".ts", ".tsx", ".d.ts", ".js", ".mjs"];
  for (const suffix of candidates) {
    const p = base + suffix;
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  for (const suffix of candidates.filter((s) => s !== "")) {
    const p = join(base, "index" + suffix);
    if (existsSync(p) && statSync(p).isFile()) return p;
  }
  return null;
}

console.log("判据 1 · 六款 family-core 入口的路径解析");
for (const app of CONSUMERS) {
  const entry = join(APPS, app, "src/family-core.ts");
  if (!existsSync(entry)) {
    fail(`${app}: 缺 src/family-core.ts`);
    continue;
  }
  const src = readFileSync(entry, "utf8");
  const specs = [...src.matchAll(/from\s+"([^"]+)"/g)].map((m) => m[1]);
  if (!specs.length) {
    fail(`${app}: family-core.ts 里没有 from "..." —— 入口是空的？`);
    continue;
  }
  for (const spec of specs) {
    const base = resolve(dirname(entry), spec);
    const target = resolveLikeTs(base);
    if (!target) {
      fail(
        `${app}: "${spec}" 解析为 ${relative(ROOT, base)}（含 .ts/.tsx/index 候选都不存在）` +
          ` —— 多半是层级数错了`,
      );
    } else {
      ok(`${app} → ${relative(ROOT, target)}`);
    }
  }
}

/* ---------- 判据 2：不得本地重定义共享类型 ---------- */
console.log("判据 2 · 六款不得把类型抄回本地");
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) {
      if (name === "node_modules" || name === "dist") continue;
      walk(p, out);
    } else if (/\.(ts|tsx|svelte)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}
for (const app of CONSUMERS) {
  const srcDir = join(APPS, app, "src");
  if (!existsSync(srcDir)) {
    fail(`${app}: 缺 src 目录`);
    continue;
  }
  let hits = [];
  for (const file of walk(srcDir)) {
    const text = readFileSync(file, "utf8");
    for (const { re, what } of REDEFINITION_PATTERNS) {
      if (re.test(text)) hits.push(`${relative(ROOT, file)}: ${what}`);
    }
  }
  if (hits.length) {
    fail(`${app}: 本地重定义了共享类型\n      ` + hits.join("\n      "));
  } else {
    ok(`${app} 无本地重定义`);
  }
}

/* ---------- 判据 3：共享层必须零外部依赖 ---------- */
console.log("判据 3 · 共享层只许相对导入");
const BARE_IMPORT = /(?:^|\n)\s*(?:import|export)[^;\n]*from\s+"([^"]+)"/g;
let bareHits = [];
let coreFiles = 0;
for (const file of walk(join(CORE, "src"))) {
  coreFiles += 1;
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(BARE_IMPORT)) {
    const spec = m[1];
    if (!spec.startsWith(".")) bareHits.push(`${relative(ROOT, file)}: ${spec}`);
  }
}
if (bareHits.length) {
  fail(
    `共享层出现裸模块导入（各应用的 node_modules 在 apps/<app>/ 下，向上找不到）:\n      ` +
      bareHits.join("\n      "),
  );
} else {
  ok(`共享层 ${coreFiles} 个文件全部只引相对路径`);
}

/* ---------- 判据 4：键表派的字典必须备齐共享层会返回的键 ---------- */
console.log("判据 4 · 四款 i18n 字典备齐共享层返回的键");
for (const app of KEY_TABLE_APPS) {
  const dict = join(APPS, app, "src/i18n/en.ts");
  if (!existsSync(dict)) {
    fail(`${app}: 缺 src/i18n/en.ts`);
    continue;
  }
  const text = readFileSync(dict, "utf8");
  const start = text.search(/^\s*license:\s*\{/m);
  if (start < 0) {
    fail(`${app}: en.ts 里找不到 license: { 块`);
    continue;
  }
  const braceAt = text.indexOf("{", start);
  let depth = 0;
  let end = braceAt;
  for (let i = braceAt; i < text.length; i += 1) {
    if (text[i] === "{") depth += 1;
    else if (text[i] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  const body = text.slice(braceAt + 1, end);
  const keys = new Set([...body.matchAll(/^\s{0,8}([A-Za-z][A-Za-z0-9_]*)\s*:/gm)].map((m) => m[1]));
  const missing = REQUIRED_LICENSE_KEYS.filter((k) => !keys.has(k));
  if (missing.length) {
    fail(`${app}: license 块缺 ${missing.join(", ")}（界面会直接显示原始键名）`);
  } else {
    ok(`${app} 10 个必需键齐`);
  }
}

/* ---------- 判据 5：原生 JS 版面板的副本与母本一致 ---------- */
console.log("判据 5 · 两款无构建前端的命令面板副本");
{
  const canonical = join(CORE, "src/command-palette-dom.js");
  if (!existsSync(canonical)) {
    fail("缺 packages/core-ui/src/command-palette-dom.js（原生 JS 版母本）");
  } else {
    const base = readFileSync(canonical, "utf8");
    /* 副本必须**逐字节**相同。这两款一个是 classic script（OCR 的 ../ui 直发）、
       一个是 Vite module（Pic2Webp），都不能跨仓库根 import 这份母本 ——
       于是「两边各改一点」是必然会发生的漂移，只能靠机器挡。 */
    for (const rel of ["apps/ocr/ui/core-command-palette.js", "apps/pic2webp/src/core-command-palette.js"]) {
      const copy = join(ROOT, rel);
      if (!existsSync(copy)) {
        fail(`${rel}: 副本不存在（应逐字复制 packages/core-ui/src/command-palette-dom.js）`);
        continue;
      }
      if (readFileSync(copy, "utf8") !== base) {
        fail(`${rel}: 与母本不一致（改母本后要重新复制，别就地改副本）`);
      } else {
        ok(`${rel} 与母本一致`);
      }
    }

    /* CSS 常量两版（TS / JS）必须逐字相同：面板外观是同一处契约，
       一边加了个 padding 另一边不知道，同一个家族里就会出现两种面板。 */
    const ts = join(CORE, "src/command-palette.ts");
    if (!existsSync(ts)) {
      fail("缺 packages/core-ui/src/command-palette.ts");
    } else {
      const grab = (text) => {
        /* 两版的声明关键字不同（TS 是 `export const`，原生 JS 是 `var`），
           所以只认「常量名 = 反引号」这一段，剩下的取到收尾的 `` `; ``。 */
        const m = /COMMAND_PALETTE_CSS\s*=\s*`/.exec(text);
        if (!m) return null;
        const from = m.index + m[0].length;
        const to = text.indexOf("`;", from);
        return to < 0 ? null : text.slice(from, to);
      };
      const a = grab(readFileSync(ts, "utf8"));
      const b = grab(base);
      if (!a || !b) fail("CSS 常量提取失败（两版都要用 `const COMMAND_PALETTE_CSS = \\`…\\`;` 的写法）");
      else if (a !== b) fail("TS 版与原生 JS 版的 COMMAND_PALETTE_CSS 已漂移");
      else ok("TS 版与原生 JS 版的面板样式逐字相同");
    }

    /* 输入法组合态守卫：两版各有一份 keydown 处理器（TS 版在 5 份
       CommandPalette.tsx 里，JS 版在母本里）。中文输入法选词时按 Enter 也会
       冒泡到那里 —— 没拦就是「选个字顺手执行了一条命令」，而且只在中文输入法
       下出现，英文环境测不到。这类缺陷必须机器挡，不能指望人工验收撞见。 */
    const GUARD = /e\.isComposing\s*\|\|\s*e\.keyCode\s*===\s*229/;
    if (!GUARD.test(base)) {
      fail("原生 JS 版面板缺输入法组合态守卫（isComposing || keyCode === 229）");
    } else {
      ok("原生 JS 版面板有输入法组合态守卫");
    }
    const TSX = [
      "apps/pdf/src/components/CommandPalette.tsx",
      "apps/markdown/src/components/CommandPalette.tsx",
      "apps/write/src/components/CommandPalette.tsx",
      "apps/compressor/src/components/CommandPalette.tsx",
      "apps/journal/src/components/CommandPalette.tsx",
    ];
    for (const rel of TSX) {
      const p = join(ROOT, rel);
      if (!existsSync(p)) {
        fail(`${rel}: 不存在`);
        continue;
      }
      if (!GUARD.test(readFileSync(p, "utf8"))) {
        fail(`${rel}: 缺输入法组合态守卫（isComposing || keyCode === 229）`);
      }
    }
    if (!failed) ok("5 份 React 版面板都有输入法组合态守卫");
  }
}

/* ---------- 输出 ---------- */
console.log("");
if (failed) {
  console.log(`❌ core-ui-contract FAIL：${failed} 项失败`);
  process.exit(1);
}
console.log("✅ core-ui-contract PASS：0 项失败");
