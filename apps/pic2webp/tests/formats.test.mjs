// 文件对话框格式白名单的判据。
//
// 背景（2026-11-07）：拖放区文案承诺支持 TIFF，`src-tauri/Cargo.toml` 的 image
// features 也确实开了 tiff，但 `open()` 的 filters 里只写了 "tiff" 没写 "tif"。
// macOS 上老的 TIFF 文件后缀几乎都是 `.tif`，于是它们在文件面板里被判灰、点不动，
// 只有拖放能进。真机导入四个样张时只进来三个，就是这一行造成的。
//
// 判据不是「文案里写了 TIFF 就算支持」，而是「文案承诺的每一种格式，
// 对话框白名单里都要有它实际会出现的后缀」。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { DIALOG_IMAGE_EXTENSIONS, FORMAT_ALIASES, formatAliasesFor } from "../src/formats.js";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..");

/** Cargo.toml 里 image crate 实际开着的 features —— 后端真能解码的格式。 */
function enabledImageFeatures() {
  const cargo = readFileSync(join(repo, "src-tauri/Cargo.toml"), "utf8");
  const line = cargo.split("\n").find((l) => /^image\s*=/.test(l) || /^image=/.test(l));
  assert.ok(line, "src-tauri/Cargo.toml 里找不到 image 依赖");
  const m = line.match(/features\s*=\s*\[([^\]]*)\]/);
  assert.ok(m, `image 依赖没有写 features：${line}`);
  return m[1].split(",").map((s) => s.trim().replace(/^"|"$/g, "")).filter(Boolean);
}

test("TIFF 的两种后缀都要在对话框白名单里（.tif 曾漏过）", () => {
  assert.ok(
    DIALOG_IMAGE_EXTENSIONS.includes("tif"),
    "白名单缺 .tif —— macOS 上的 TIFF 文件多数是 .tif，会变成灰色不可选",
  );
  assert.ok(DIALOG_IMAGE_EXTENSIONS.includes("tiff"), "白名单缺 .tiff");
});

test("后端开着的每种图片格式，白名单里都要有对应后缀", () => {
  const features = enabledImageFeatures();
  const missing = features.filter((f) => !DIALOG_IMAGE_EXTENSIONS.includes(f));
  assert.deepEqual(
    missing,
    [],
    `Cargo.toml 的 image features 开了 ${missing.join(", ")}，但文件对话框不认这些后缀`,
  );
});

test("别名表里的每个后缀都在白名单里（防止只改一处）", () => {
  for (const [canonical, aliases] of Object.entries(FORMAT_ALIASES)) {
    for (const ext of aliases) {
      assert.ok(
        DIALOG_IMAGE_EXTENSIONS.includes(ext),
        `${canonical} 的别名 .${ext} 没进白名单`,
      );
    }
  }
});

test("白名单没有重复项、没有前导点", () => {
  assert.equal(
    new Set(DIALOG_IMAGE_EXTENSIONS).size,
    DIALOG_IMAGE_EXTENSIONS.length,
    "白名单里有重复项",
  );
  const bad = DIALOG_IMAGE_EXTENSIONS.filter((e) => e.startsWith(".") || e !== e.toLowerCase());
  assert.deepEqual(bad, [], "后缀要小写且不带前导点（Tauri filters 的格式要求）");
});

/** 后端那张门表：`const SUPPORTED_EXTS: [&str; N] = [...]` 里的后缀。 */
function backendSupportedExts() {
  const lib = readFileSync(join(repo, "src-tauri/src/lib.rs"), "utf8");
  const m = lib.match(/const SUPPORTED_EXTS:\s*\[&str;\s*\d+\]\s*=\s*\[([^\]]*)\]/);
  assert.ok(m, "src-tauri/src/lib.rs 里找不到 SUPPORTED_EXTS");
  return m[1]
    .split(",")
    .map((s) => s.trim().replace(/^"|"$/g, ""))
    .filter(Boolean);
}

// 2026-11-26：`.tif` 曾漏在后端表里（前端白名单有、Cargo features 有、MSIX 与
// Info.plist 也声明了这个后缀）。后果是静默丢弃 —— 面板里能选、列表里也进得去，
// 点转换一个产物都不出；双击 .tif 更是只开个空窗口。三处各写一份是根因，所以
// 这条判据直接跨语言比对：前端别名表的每个后缀，后端门表都得有。
test("后端门表要覆盖前端别名表的每一个后缀（.tif 曾漏过）", () => {
  const backend = backendSupportedExts();
  const missing = DIALOG_IMAGE_EXTENSIONS.filter((ext) => !backend.includes(ext));
  assert.deepEqual(
    missing,
    [],
    `前端认这些后缀，后端却不认：${missing.join(", ")} —— 会静默丢弃（进得了列表、出不了产物）`,
  );
});

/**
 * `tauri.conf.json` 的 `bundle.fileAssociations` —— **系统会双击送进来的那一批**。
 *
 * 这一组与前两条不同源：前面比的是「用户在面板里能选什么」，这里比的是
 * 「操作系统会把什么丢给应用」。MSIX 清单与 macOS 的 Info.plist 都从这张表
 * 生成，所以只要这张表多出一个后缀，系统就会把它送进来；后端不认 ⇒
 * Windows 上双击 .tif 开出一个空窗口（macOS 上双击走 NSOpenPanel，被前端
 * 的扩展名过滤挡在门外，反而看不见）。
 */
function declaredAssociationExts() {
  const conf = JSON.parse(readFileSync(join(repo, "src-tauri/tauri.conf.json"), "utf8"));
  const list = conf.bundle?.fileAssociations ?? [];
  return [...new Set(list.flatMap((a) => a.ext ?? []))].sort();
}

test("系统会双击送进来的后缀，后端门表都得认（Windows 上否则是空窗口）", () => {
  const backend = backendSupportedExts();
  const missing = declaredAssociationExts().filter((ext) => !backend.includes(ext));
  assert.deepEqual(
    missing,
    [],
    `tauri.conf.json 声明了文件关联 ${missing.join(", ")}，后端却不认 —— ` +
      `双击这类文件会打开一个空窗口（Windows 无文件面板兜底，最先暴露）`,
  );
});

test("系统会双击送进来的后缀，前端面板也得认（否则选了也认不出）", () => {
  const missing = declaredAssociationExts().filter((ext) => !DIALOG_IMAGE_EXTENSIONS.includes(ext));
  assert.deepEqual(
    missing,
    [],
    `tauri.conf.json 声明了文件关联 ${missing.join(", ")}，文件面板却不认这些后缀`,
  );
});

/**
 * 2026-11-26：P0-21 给图形界面补过 EXIF 方向转正，**命令行那条路没补** ——
 * 它自己 `decode()`。后果是同一张图，界面里是正的、脚本跑出来是躺的，
 * 而且两边都"成功"，没有任何报错。
 * Windows 上用 ori5/6/7/8 四张样张实测：命令行 4/4 全躺（期望 300x400，实得 400x300）。
 *
 * 根因是两条路各写各的解码。所以判据不是「转没转」，而是「**是不是同一个入口**」：
 * 命令行里不许再出现裸 `.decode()`。
 *
 * 例外说明：`generate_thumbnail` 仍用裸 decode()，它在 run_cli 之前，
 * 产出的是 48×48 正方形缩略图，EXIF 方向对正方形缩略图没有视觉意义，
 * 且转正会额外改变缩略图的宽高比 —— 有意保持原样。
 */
test("命令行与图形界面必须走同一个解码入口（EXIF 方向只修过一条路的年代）", () => {
  const lib = readFileSync(join(repo, "src-tauri/src/lib.rs"), "utf8");
  const start = lib.indexOf("pub fn run_cli");
  assert.ok(start > 0, "src-tauri/src/lib.rs 里找不到 run_cli");
  const cli = lib.slice(start);
  assert.ok(
    !/\.decode\(\)/.test(cli),
    "run_cli 里出现了裸 .decode() —— EXIF 方向不会被应用，命令行转出来的图是躺的",
  );
  assert.ok(
    /decode_oriented\s*\(/.test(cli),
    "run_cli 没有走 decode_oriented —— 与图形界面不是同一条解码路径",
  );
});


/**
 * 后端 `SUPPORTED_EXTS` 有两条 cfg 分支（macOS 多 heic/heif）。这里按分支取值，
 * 免得「测试读到的只是排在前面的那一条」这种假绿。
 */
function backendExtsFor(platform) {
  const lib = readFileSync(join(repo, "src-tauri/src/lib.rs"), "utf8");
  // 两条分支各写一条静态正则。拼动态正则的话，`cfg(...)` 里的括号与引号
  // 每层转义都要数一遍，写错一次就是「测试永远绿」。
  const re =
    platform === "macos"
      ? /#\[cfg\(target_os = "macos"\)\]\s*const SUPPORTED_EXTS:\s*\[&str;\s*\d+\]\s*=\s*\[([\s\S]*?)\];/
      : /#\[cfg\(not\(target_os = "macos"\)\)\]\s*const SUPPORTED_EXTS:\s*\[&str;\s*\d+\]\s*=\s*\[([\s\S]*?)\];/;
  const m = lib.match(re);
  assert.ok(m, `src-tauri/src/lib.rs 里找不到 cfg(${platform}) 分支的 SUPPORTED_EXTS`);
  return m[1].split(",").map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);
}

/**
 * 2026-12-01：HEIC/HEIF 走 macOS 的 ImageIO（lib.rs 的 decode_heic），
 * image crate 里根本没有这条解码器。所以「哪些平台收 heic」这件事
 * 在前端面板和后端门表里必须是同一个答案：
 * macOS 两边都收；Windows 两边都不收 —— 只改一边就是「能选中、必然失败」，
 * 那比不支持更糟。
 */
test("HEIC/HEIF 的平台边界：前端面板与后端门表必须一致", () => {
  const macUA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15";
  const winUA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36";

  assert.deepEqual(formatAliasesFor(macUA).heic, ["heic", "heif"], "macOS 上面板必须认 .heic/.heif");
  assert.equal(formatAliasesFor(winUA).heic, undefined, "Windows 上面板不该出现 heic（后端给不了）");

  const macBackend = backendExtsFor("macos");
  const otherBackend = backendExtsFor("other");
  assert.ok(macBackend.includes("heic"), "macOS 后端门表缺 heic —— 拖进来会被静默丢弃");
  assert.ok(macBackend.includes("heif"), "macOS 后端门表缺 heif");
  assert.ok(!otherBackend.includes("heic"), "非 macOS 后端门表不该有 heic");
});

/**
 * HEIC 解码不许引 C 依赖：家族规矩是不碰 C 工具链（MSIX 与 MAS 的签名、
 * 沙盒都靠这一条）。core-foundation 必须是 macOS 专属目标段里的依赖 ——
 * 一旦被挪进 `[dependencies]`，三个平台都会开始编它。
 */
test("core-foundation 只能在 macOS 目标段，不能进通用依赖", () => {
  const cargo = readFileSync(join(repo, "src-tauri/Cargo.toml"), "utf8");
  const general = cargo.split(/^\[/m).find((sec) => sec.startsWith("dependencies]")) || "";
  assert.ok(
    !/^core-foundation\s*=/m.test(general),
    "core-foundation 出现在通用 [dependencies] 里 —— Windows/Linux 构建会跟着编",
  );
  assert.match(
    cargo,
    /\[target\.'cfg\(target_os = "macos"\)'\.dependencies\][\s\S]*?core-foundation\s*=/,
    "macOS 目标段里没找到 core-foundation，HEIC 解不了",
  );
});

/**
 * 像素上限与提示文案必须同步。
 *
 * 阈值是 lib.rs 的 `MAX_PIXELS`，而文案里写死了「150 MP / 1.5 亿像素」。
 * 改一个不改另一个，用户看到的数字就是假的 —— 与上一轮「变大却标成
 * Saved 11055 KB」是同一类问题：数字没错，但它描述的事和实际发生的事不是一回事。
 *
 * 同时钉住「两道闸用不同前缀」：体积超限曾与像素超限共用 `too_large:`，
 * 结果 `too_large:120MB` 被渲染成「尺寸过大（120MB）」，量纲都对不上。
 */
test("像素上限 MAX_PIXELS 与跳过文案里的数字一致", () => {
  const lib = readFileSync(join(repo, "src-tauri/src/lib.rs"), "utf8");
  const m = lib.match(/const MAX_PIXELS:\s*u64\s*=\s*([\d_]+)\s*;/);
  assert.ok(m, "src-tauri/src/lib.rs 里找不到 MAX_PIXELS 常量");
  const pixels = Number(m[1].replace(/_/g, ""));

  assert.ok(
    pixels >= 48_770_000,
    `MAX_PIXELS = ${pixels}，容不下 iPhone 48MP（8064×6048 ≈ 4877 万）`,
  );

  const i18n = readFileSync(join(repo, "src/i18n.js"), "utf8");
  const mp = pixels / 1_000_000;      // 150
  const yi = pixels / 100_000_000;    // 1.5
  assert.ok(
    i18n.includes(`${mp} MP limit`),
    `英文文案没写「${mp} MP limit」，与 MAX_PIXELS 不一致`,
  );
  assert.ok(
    i18n.includes(`${yi} 亿像素上限`),
    `中文文案没写「${yi} 亿像素上限」，与 MAX_PIXELS 不一致`,
  );
});

test("体积超限单独走 file_too_large 前缀，不复用像素超限的文案", () => {
  const lib = readFileSync(join(repo, "src-tauri/src/lib.rs"), "utf8");
  assert.match(
    lib,
    /format!\("file_too_large:\{\}MB"/,
    'lib.rs 的体积超限没有用 file_too_large: 前缀，会复用「尺寸过大」的文案',
  );

  const i18n = readFileSync(join(repo, "src/i18n.js"), "utf8");
  assert.ok(i18n.includes('"msg-file-too-large"'), "i18n 里没有 msg-file-too-large");
  assert.match(
    i18n,
    /\/\^file_too_large:\(\.\+\)\$\//,
    "i18n 规则表里没有 file_too_large 的映射 — 会落到原始错误串",
  );
});
