#!/usr/bin/env node
/**
 * 闸门 family-deps —— 八款 src-tauri/Cargo.toml 的同名依赖必须版本一致。
 *
 * 为什么需要它（2026-11-30，D-206）：
 *   `tauri-plugin-window-state` 原本八款都写 `"2"`。11-29 为了绕开
 *   「2.5.0 要求 tauri >= 2.12 → Windows 上 windows-core 0.61/0.62 两份 →
 *   `cast: method not found in ICoreWebView2Settings`」这个坑，把 6 款钉成
 *   `"~2.4"`，**漏了 compressor 与 pic2webp**。漏掉的两款 lock 里安静地漂到
 *   2.5.0 + tauri 2.12.x，构建还能过，但它正是 Write 红色那一天的那个组合。
 *
 *   这是同一形状的第 N 次：一段配置被复制到 8 个文件，改的时候只改看得见的。
 *   闸门能做的只有一件事 —— 让「漏改的那份」在合并前就变红。
 *
 * 判据：
 *   1. 只比 [dependencies] 与 [build-dependencies] 里的 `version`；
 *   2. 按 cargo 语义归一后比较 —— `"2"`、`"2.0"`、`"2.0.0"`、`"^2"` 都是 `^2.0.0`，
 *      不算差异（八款里这类写法本来就混着用，报红全是噪音）；
 *      `"~2.4"` 归一为 `~2.4`，与 `^2.0.0` 不同，这才是要抓的；
 *   3. 只报「八款都声明了、但归一后不一致」的包。某款独有或某款不用的依赖
 *      （pic2webp 的 image / webp，markdown 的 pulldown-cmark）不在此列；
 *   4. features 不比较 —— tauri 的 protocol-asset 只有两款需要，属合理差异。
 *
 * 退出码：0 一致；1 有不一致；2 扫不到文件（不许空转绿）。
 */

import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../..");
const APPS_DIR = join(ROOT, "apps");

/** cargo 版本语义归一：^ 是默认，x / x.y / x.y.z 都等价于 ^x.y.z */
function normVersion(raw) {
  let v = String(raw).trim().replace(/^"|"$/g, "");
  if (v.startsWith("=")) return v; // 精确钉版原样比较
  if (v.startsWith("~")) {
    const p = v.slice(1).split(".");
    while (p.length < 2) p.push("0");
    return "~" + p.slice(0, 2).join(".");
  }
  v = v.replace(/^\^/, "");
  const p = v.split(".");
  while (p.length < 3) p.push("0");
  return "^" + p.slice(0, 3).join(".");
}

function parseCargoToml(file) {
  const out = new Map();
  let section = null;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const sec = /^\[(.+)\]$/.exec(s);
    if (sec) { section = sec[1]; continue; }
    if (section !== "dependencies" && section !== "build-dependencies") continue;
    const m = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(s);
    if (!m) continue;
    const name = m[1];
    const val = m[2].split("#")[0].trim();
    const v = /version\s*=\s*"([^"]+)"/.exec(val);
    const raw = v ? v[1] : val.replace(/"/g, "");
    /* path 依赖单独记下来，供判据 5 校验目录是否真的存在（2026-12-04 加） */
    const p = /path\s*=\s*"([^"]+)"/.exec(val);
    out.set(name, { raw, norm: normVersion(raw), section, path: p ? p[1] : null });
  }
  return out;
}

if (!existsSync(APPS_DIR)) {
  console.log("✗ 找不到 apps/ 目录，本结果无意义");
  process.exit(2);
}

const apps = readdirSync(APPS_DIR)
  .filter((d) => existsSync(join(APPS_DIR, d, "src-tauri", "Cargo.toml")))
  .sort();

if (apps.length < 2) {
  console.log(`✗ 只扫到 ${apps.length} 款，本结果无意义`);
  process.exit(2);
}

/** name -> Map(app -> {raw, norm}) */
const table = new Map();
let declCount = 0;
for (const app of apps) {
  const deps = parseCargoToml(join(APPS_DIR, app, "src-tauri", "Cargo.toml"));
  for (const [name, info] of deps) {
    if (!table.has(name)) table.set(name, new Map());
    table.get(name).set(app, info);
    declCount++;
  }
}

const problems = [];
for (const [name, byApp] of [...table].sort(([a], [b]) => a.localeCompare(b))) {
  if (byApp.size !== apps.length) continue; // 不是八款都有，跳过
  const kinds = new Set([...byApp.values()].map((i) => i.norm));
  if (kinds.size > 1) problems.push({ name, byApp, kinds: [...kinds] });
}

console.log(`已扫 ${apps.length} 款 Cargo.toml，${declCount} 条依赖声明，${table.size} 个包名`);

/* ---------- 判据 5：path 依赖必须指向真实存在的 crate 目录 ----------
   由来（2026-12-04）：把 8 份 trial.rs 抽成共享 crate 时，path 写成
   `../../crates/rocktier-core`。src-tauri 在 `apps/<app>/` 之下，退两级只到
   `apps/`，要退三级才到仓库根 —— 于是解析成 `apps/crates/rocktier-core`，
   8 款全错。本机没有 cargo（家族铁律不装），本地闸门全绿，推 CI 后
   macOS 四个 job + Windows 构建一起红，回来才发现是一个 `../` 的问题。
   cargo 的报错是「no matching package named `rocktier-core` found / location
   searched: .../apps/crates/rocktier-core」—— 它不告诉你少退了一级。
   这条判据就是把「路径算术」变成合并前必红。 */
const pathProblems = [];
for (const app of apps) {
  const toml = join(APPS_DIR, app, "src-tauri", "Cargo.toml");
  for (const [name, info] of parseCargoToml(toml)) {
    if (!info.path) continue;
    const target = resolve(dirname(toml), info.path);
    if (!existsSync(join(target, "Cargo.toml"))) {
      pathProblems.push(
        `${app}  ${name} = { path = "${info.path}" } → 解析为 ${relative(ROOT, target) || "."}` +
          `（该目录下没有 Cargo.toml）`
      );
    }
  }
}
if (pathProblems.length) {
  console.log(`\n✗ ${pathProblems.length} 处 path 依赖指不到 crate 目录\n`);
  for (const p of pathProblems) console.log("  " + p);
  console.log("\n修法：path 相对的是**该 Cargo.toml 所在目录**（apps/<app>/src-tauri/），");
  console.log("      到仓库根要退三级：../../../crates/<name>");
  process.exit(1);
}

if (!problems.length) {
  console.log(`✓ 八款共同声明的依赖版本一致（${table.size} 个包名逐个按 cargo 语义比对）`);
  process.exit(0);
}

console.log(`\n✗ ${problems.length} 个依赖在八款间写法不等价 —— 漂移的那几款会各自解析出不同版本\n`);
for (const { name, byApp, kinds } of problems) {
  console.log(`  ${name}（${kinds.join(" vs ")}）`);
  const groups = new Map();
  for (const [app, info] of byApp) {
    if (!groups.has(info.norm)) groups.set(info.norm, []);
    groups.get(info.norm).push(`${app}(${info.raw})`);
  }
  for (const [norm, list] of groups) console.log(`    ${norm.padEnd(10)} ${list.join(", ")}`);
  console.log("");
}
console.log("修法：统一成一款里已经被验证过的写法。改完记得跑 cargo update 让 lock 跟上，");
console.log("      否则 --locked 构建会立刻红（lock 与 toml 对不上）。");
process.exit(1);
