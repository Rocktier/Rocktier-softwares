#!/usr/bin/env node
/**
 * Rocktier family gate —— monorepo 版执行器
 *
 * 背景（2026-11-24）：
 *   家族闸门原本只有一个执行点，在私有台账仓 rocktier-docs 的
 *   `.github/workflows/family-contract.yml`：先 clone 8 个产品仓到 `family/` 平铺，
 *   再跑 5 道闸门。monorepo 合并后那 8 个仓全部删除，于是这条链路有两处同时失效：
 *
 *     ① clone 的全是 404（布局假设没了）；
 *     ② 更早一步就挂了 —— 私有仓 Actions 额度耗尽，job 从未启动
 *        （annotation：「recent account payments have failed or your spending limit
 *        needs to be increased」）。也就是说中央闸门「全绿」的假象已经维持了很久，
 *        实际一次都没跑。
 *
 *   契约本身没有变，22 条判据也没有变。变的只有**布局**：产品从 8 个兄弟目录变成
 *   一个仓里的 `apps/<id>`。所以这里不去改那 20 条判据（1177 行，改判据风险远大于
 *   价值），而是造一个临时「农场」：把 `apps/<id>` 按旧目录名软链过去，布局对新
 *   判据透明。判据认的是 `Rocktier PDF` 这种名字，农场就给它这些名字。
 *
 *   为什么契约也跟着搬进了 monorepo：
 *   旧设计的理由是「私有台账仓是唯一副本，产品仓不许带副本，否则 9 份漂移」。
 *   8 仓合并成一个仓之后，「9 份」这个前提本身消失了 —— 一个仓只能有一份契约。
 *   而执行点必须落在**公开仓**：私有仓的 Actions 已经证明跑不起来（额度），
 *   公开仓的 ubuntu 分钟数不计量。
 *
 * 用法：
 *   node scripts/family-gate.mjs                  # 5 道闸门全跑（CI 用）
 *   node scripts/family-gate.mjs --only family    # 只跑指定闸门，可重复
 *   node scripts/family-gate.mjs --product pdf    # 单款：只跑 family-check
 *   node scripts/family-gate.mjs --keep-farm      # 保留 .family-root 便于排查
 *
 * 退出码：0 = 全绿；1 = 有闸门报红（第一道失败即停，与旧 workflow 一致）
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, ".."); // monorepo 根
const FARM = join(ROOT, ".family-root");
const TOOLS = join(ROOT, "docs", "rocktier", "tools");

const argv = process.argv.slice(2);
const optVal = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
};
const onlyGates = argv.reduce((acc, a, i) => (a === "--only" ? [...acc, argv[i + 1]] : acc), []);
const product = optVal("--product");
const keepFarm = argv.includes("--keep-farm");

/* 产品 id → 旧家族目录名。与 docs/rocktier/tools 下各闸门内的 REPOS / PRODUCTS
   表必须完全一致 —— 名字对不上，闸门就会认为「这款产品不存在」并静默跳过，
   那比报红更坏（family-check 自己的注释里已经踩过一次）。 */
const LEGACY_DIRS = {
  pdf: "Rocktier PDF",
  markdown: "Rocktier MD",
  write: "Rocktier Write",
  pic2webp: "Rocktier Pic2Webp",
  "cad-viewer": "Rocktier CAD Viewer",
  ocr: "Rocktier OCR",
  journal: "Rocktier-Journal",
  compressor: "Rocktier-Compressor",
  table: "Rocktier Table",
};

/* ---------- 建农场 ---------- */

/* 建「目录链接」的跨平台封装。
 *
 * 2026-11-26（Windows 本机）：Node 的 `symlinkSync(target, path, "dir")` 在
 * Windows 上走的是**真符号链接**，需要 SeCreateSymbolicLinkPrivilege
 * （开发者模式或管理员）。本机没开 ⇒ EPERM ⇒ 家族闸门在 Windows 上
 * **一条都跑不起来**（不是判据红，是农场建不出来）。
 * `"junction"`（目录联接）走 NTFS reparse point，**不需要任何特权**，
 * 路径对判据完全透明，且 `rmSync(link, {recursive:true})` 只删链接不动目标
 * （已实测：目标里的文件还在）。POSIX 上 `"junction"` 不认，仍用 `"dir"`。 */
function linkDir(target, path) {
  symlinkSync(target, path, process.platform === "win32" ? "junction" : "dir");
}

function buildFarm() {
  if (existsSync(FARM)) rmSync(FARM, { recursive: true, force: true });
  mkdirSync(FARM, { recursive: true });

  // 闸门都以 <root>/docs/rocktier/tokens.css 为母版。农场里放软链，
  // 保持「母版只有一份」——复制过来就又生出一份会漂移的副本。
  linkDir(resolve(ROOT, "docs"), join(FARM, "docs"));

  const missing = [];
  for (const [id, dir] of Object.entries(LEGACY_DIRS)) {
    const src = join(ROOT, "apps", id);
    if (!existsSync(src)) {
      missing.push(`${id} (apps/${id})`);
      continue;
    }
    linkDir(src, join(FARM, dir));
  }
  if (missing.length) {
    console.error(`✗ 缺产品目录：${missing.join(", ")}`);
    process.exit(1);
  }
}

function cleanupFarm() {
  if (keepFarm) {
    console.log(`\n（农场保留在 ${FARM}，排查完记得删）`);
    return;
  }
  try {
    // 只删自己建的软链与空壳目录，不碰真实产品文件。
    if (existsSync(FARM)) rmSync(FARM, { recursive: true, force: true });
  } catch { /* 清不掉不影响结果 */ }
}

/* ---------- 闸门清单 ----------
 * 与旧 workflow 的 5 步逐一对应，参数形状各不相同，所以显式列出调用方式：
 *   contrast-gate / scan-token-revert 吃**位置参数**，
 *   family-check / macos-hig-check 吃 `--root`，
 *   scan-locale-parity 两者都收（这里用位置参数，与旧 workflow 一致）。
 * 想当然统一成 `--root` 已经踩过一次坑（scan-token-revert 会把字符串 `--root`
 * 当目录，ENOENT，而当时那步带 continue-on-error，静默绿）。 */
const GATES = [
  { id: "family", file: "family-check.mjs", args: ["--root", FARM], crossProduct: false },
  { id: "token-revert", file: "scan-token-revert.mjs", args: [FARM], crossProduct: true },
  /* 2026-11-29 新增：玻璃令牌也有母版了（docs/rocktier/glass.css）。
     在此之前玻璃只有「8 份副本逐字节一致」的口头纪律，没有脚本。 */
  { id: "glass-revert", file: "scan-glass-revert.mjs", args: [FARM], crossProduct: true },
  /* radius-band（2026-12-19）：母版圆角只有 xs(3)/sm(12)/md(20)/lg(28)/pill，
     4–11px 整带是空的，产品只能写像素。实测全仓 141 处字面 border-radius、十五个不同值，
     同一个「控件圆角」家族里有八种写法。scan-token-revert 看不见它——那条闸门只比
     全局作用域里的**令牌重定义**，组件规则里的字面量从来不在射程内。
     这道闸门把在用的值登记成母版档位（--radius-4/5/6/7/8/9/10/14），并对存量按文件记账：
     字面量只减不增，同时守住九份快照字节一致（含 family-check 名单外的 table）。
     自带 --self-test（母版缺档 / 快照漂移 / 新增字面量 / 未登记文件 各报红一次）。 */
  { id: "radius-band", file: "radius-band.mjs", args: [], crossProduct: true },
  /* 2026-11-29 新增：浮层生命周期。全仓实测 --dur-enter 只用过 1 处、
     --dur-exit 0 处 —— 时长令牌摆着没人用。这道闸门守「进入/退出真的存在」，
     并拦 transition:all / 弹性曲线 / 整页滑入 / reduced-motion 里 animation:none。 */
  { id: "motion-lifecycle", file: "motion-lifecycle.mjs", args: [FARM], crossProduct: true },
  { id: "contrast", file: "contrast-gate.mjs", args: [FARM], crossProduct: true },
  { id: "locale-parity", file: "scan-locale-parity.mjs", args: [FARM], crossProduct: true },
  { id: "macos-hig", file: "macos-hig-check.mjs", args: ["--root", FARM], crossProduct: true },
  /* ── 2026-11-24 补进来的三道：一直在仓里，但**没有任何工作流调用过** ──
   * 8 仓各自带 CI 的年代，它们由各仓自己的 workflow 跑；合并后没人接手，就此静默。
   * 三道现在都实测全绿，接进来是为了让它们继续绿着，而不是等哪天坏了才知道。
   *   dangling-import 12 条悬空 import（扫描 212 个文件）
   *   release-i18n    发版命名 + 语言数 + 默认 en（读各仓 workflow 的改名守卫）
   *   menu-click    菜单项逐项有响应路径（含 Rust 侧 as_str / as_ref 两种写法）
   * 它们自己按「哪里有 src-tauri」找产品，所以吃的是仓根而不是农场，cwd 由本脚本给 ROOT。 */
  { id: "dangling-import", file: "scan-dangling-import.mjs", args: [FARM], crossProduct: true },
  { id: "release-i18n", file: "release-i18n-check.mjs", args: [], crossProduct: true },
  { id: "menu-click", file: "menu-clickability.mjs", args: [], crossProduct: true },
  /* file-associations（2026-11-25）：Windows 侧 `fileAssociations[].name` 就是 ProgID，
     同款里重名会让 AppxManifest / 注册表只留最后一条 —— pic2webp 1.9.21 的 MSIX
     因此六个扩展名活下来一个（只剩 .tiff），打包全程不报错。横向一查 compressor、
     ocr 同型。判据自带 --selftest（重名 / 抢占 / 大小写 / tiff 缺 tif 四类各报红
     一次，正确配置与空关联均绿），不做正反对照的判据不敢接进 CI。 */
  { id: "file-associations", file: "check-file-associations.mjs", args: [], crossProduct: true },
  /* batch-result（2026-11-29，R3）：批量跑完要能给「哪几个、为什么」。
     四款产品各自的落点：pic2webp 可展开失败清单、compressor 原因展开块、
     ocr 失败分类、pdf 合并/拆分回执。判据自带 --self-test（每条的必需符号
     各删一次必须报红），不做正反对照的判据不敢接进 CI。 */
  { id: "batch-result", file: "batch-result.mjs", args: [FARM], crossProduct: true },
  /* elevation（2026-11-29，R4）：档位契约（浅色三层淡影 / 深色全 none）只有
     compressor 自己在守，其余 7 款把模态阴影写死成 0 12px 40px rgba(0,0,0,.38)
     —— 浅色档等于压在纸上的一块黑板。三道判据：选中态不得只有阴影、
     ≥20px 字面量阴影必须走令牌、母版深浅两档的档位不得反过来。
     自带 --self-test（三类违规各造一份合成样本必须报红）。 */
  { id: "elevation", file: "elevation-gate.mjs", args: [FARM], crossProduct: true },
  /* empty-state（2026-11-29，R6）：空态三件套。判据只看三件在不在，不管文案与排版；
     markdown / write 没有空态（永远有一份未命名文档），显式记 N/A 而不是假装通过。 */
  { id: "empty-state", file: "empty-state.mjs", args: [FARM], crossProduct: true },
  /* glass-contrast（2026-11-29，R8）：8 款各有一份 verify-glass-contrast.mjs，
     但从来没有工作流调用过。R0 把 markdown 的玻璃令牌抽到 glass.css，那份
     脚本还在读 app.css，当场读到 0 个令牌、报 30 项失败 —— 十四道闸门全绿。
     这道闸门只负责「真的把它们跑一遍」。 */
  { id: "glass-contrast", file: "glass-contrast.mjs", args: [FARM], crossProduct: true },
  /* ci-shell（2026-11-30）：两类「看着没事、上了 CI 才炸」的写法。
     ① Developer ID 签名缺 `--timestamp` —— PDF / OCR / Compressor 三款的 macOS 腿
        11-27 全红，症状是 `status: Invalid` → `staple failed, Error 65`，看着像证书失效。
        真相是那三款的 codesign 少了时间戳，同一天带了这个参数的 Write / Journal /
        Markdown 一次过。根因是同一段签名命令被抄了 6 份，改一份不同步。
     ② 变量后面直接贴全角标点（`$identity（`）—— UTF-8 locale 下 bash 把它算进变量名，
        set -u 直接 unbound variable。pic2webp 第 163 行一直这么写着，因为更早一步
        先死，从来没被执行到，前面修好后立刻变成新的拦路虎。
     它扫的是仓根（`.github` 下的 workflows 与各款 scripts 目录），不吃农场。 */
  { id: "ci-shell", file: "ci-shell-check.mjs", args: [], crossProduct: true },
  /* family-deps（2026-11-30，D-206）：八款 src-tauri/Cargo.toml 的同名依赖必须版本一致。
     11-29 为了绕开 window-state 2.5.0 要求 tauri >= 2.12 的坑，把 6 款钉成 `~2.4`，
     漏了 compressor 与 pic2webp —— 那两款的 lock 安静漂到 2.5.0 + tauri 2.12.x，
     正是 Write 红色那一天的同款组合，只是碰巧还能构建。同一段配置抄 8 份、改一半，
     这是第 N 次；闸门让「漏改的那份」在合并前变红。
     比较按 cargo 语义归一（`"2"` / `"2.0"` / `"^2"` 等价，不算差异），只看
     [dependencies] 的 version，不管 features。 */
  { id: "family-deps", file: "family-deps.mjs", args: [], crossProduct: true },
  /* core-ui-contract（2026-12-04）：家族前端共享层 packages/core-ui 的接入契约。
     共享层走源码级引入而非 npm 包（8 份 lock 不能被 file: 依赖搅动），代价是
     `src/family-core.ts` 里那句 `../../../packages/core-ui/src/index` 由人手写。
     数错一层本地全绿、CI 才炸 —— 与 Rust 侧 path 依赖那次（D-223）完全同形。
     四条判据：入口路径可解析 / 不得把类型抄回本地 / 共享层零外部依赖 /
     四款键表派备齐共享层会返回的 10 个 license 键（缺键时界面直接显示原始键名）。
     自解析仓库根，**不能吃农场** —— 农场里没有 packages/，且软链会改变相对路径基准。 */
  { id: "core-ui-contract", file: "core-ui-contract.mjs", args: [], crossProduct: true },
  /* tabular-nums（2026-12-04，计划 §三.5）：会逐帧变的数字必须等宽。
     母版 tokens.css 早有一条「数字一律等宽」，挂的却是 `.num / .status-bar /
     .file-path / .progress-value` 这四个**规范名**；8 款里只有 markdown 与 write
     的状态栏真叫 `.status-bar`，其余叫 `.statusbar` / `.bottombar`，还有一款
     根本没有状态栏。那条规则在 6 款里一条都选不中，数字照样按比例字宽排。
     后果不是丑，是抖：进度每帧刷新时 1 与 8 字宽不同，整行横向呼吸；
     两端对齐的布局（compressor / cad-viewer）还会带着右侧控件一起挪。
     判据是一张 17 行的表，每行一个「会变的数字区域」；只看该选择器有没有
     tabular-nums，换类名、挪文件、拆成两条规则都仍然绿。自带 --self-test。 */
  { id: "tabular-nums", file: "tabular-nums.mjs", args: [FARM], crossProduct: true },
  /* unused-local（2026-12-05）：阶段 322 暴露的缺口 —— markdown 删掉红点后
     留下孤变量 busy，本机 19 道闸门全绿，靠 CI 的 noUnusedLocals 才抓到。
     保守静态扫描单行 const/let 声明（不扫解构 / export / `_` 前缀），
     自带 8 例正反自检。吃仓根，不吃农场（农场里 apps 是软链）。 */
  { id: "unused-local", file: "scan-unused-local.mjs", args: [ROOT], crossProduct: true },
  /* generated-i18n（2026-12-05）：同阶段的第二个缺口 —— f34d560 把官网文案
     改在生成产物 i18n/*.json 上，下次 extract+gen 静默回滚，且默认英文页与
     切回英文读两套文案。判据在临时副本重跑生成器做键级比对，自带正反自检。
     自解析仓根，不吃农场。 */
  { id: "generated-i18n", file: "generated-i18n-gate.mjs", args: [], crossProduct: true },
  /* icon-sync（2026-12-06，阶段 329 P0-1.2）：阶段 328 只换了 src-tauri/icons/，
     8 款 public/favicon.*（ocr 在 ui/）仍是旧 PPT 图标 — 桌面新、窗内旧。
     判据按字节比对窗内 favicon 与桌面图标源（256x256.png / 128x128@2x.png、
     icon.ico），自带正反自检。自解析仓根，不吃农场。*/
  { id: "icon-sync", file: "icon-sync.mjs", args: [ROOT], crossProduct: true },
];

const selected = onlyGates.length ? GATES.filter((g) => onlyGates.includes(g.id)) : GATES;
if (!selected.length) {
  console.error(`✗ --only 未命中任何闸门。可选：${GATES.map((g) => g.id).join(", ")}`);
  process.exit(1);
}

/* ---------- 跑 ---------- */
buildFarm();

const ran = [];
const skipped = [];
let failed = null;

for (const g of selected) {
  // 单款模式：跨产品的闸门天然要全家族（对比度要母版 × 8、locale 要对账集合），
  // 只跑一半等于给假信号，所以明确跳过并说明理由，不静默当成通过。
  if (product && g.crossProduct) {
    skipped.push(g.id);
    continue;
  }
  const args = [...g.args];
  if (product && g.id === "family") args.push("--product", product);

  console.log(`\n──── ${g.id} ────`);
  try {
    execFileSync(process.execPath, [join(TOOLS, g.file), ...args], { stdio: "inherit", cwd: ROOT });
    ran.push(g.id);
  } catch (e) {
    failed = g.id;
    break;
  }
}

cleanupFarm();

if (skipped.length) console.log(`\n跳过（跨产品闸门，单款模式下不跑）：${skipped.join(", ")}`);
if (failed) {
  console.log(`\n✗ 闸门 ${failed} 报红`);
  process.exit(1);
}
console.log(`\n✓ 全部通过：${ran.join(", ")}`);
