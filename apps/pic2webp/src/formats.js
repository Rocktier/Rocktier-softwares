// 文件对话框认哪些后缀 —— 单一来源。
//
// 后端能力以 src-tauri/Cargo.toml 的 image crate features 为准
// （jpeg / png / webp / gif / bmp / tiff 都开着，解码走内容嗅探，不看后缀）。
// **HEIC/HEIF 是例外**：image crate 没有这条解码器，macOS 上是走系统 ImageIO
// 解的（lib.rs 的 decode_heic），所以只有 macOS 认这两个后缀。
// 这里只管「让用户在面板里选得到」。
//
// 2026-11-07 事故：这张表当时写在 app.js 的 open() 里，TIFF 只写了 "tiff"。
// macOS 上的老 TIFF 文件后缀绝大多数是 `.tif`，于是在面板里被判灰、点不动 ——
// 拖放能进、点选进不来。四个样张第一次只导进来三个，就是这一行。
// 判据见 tests/formats.test.mjs。

/** 当前运行环境是不是 Apple 平台（Tauri 的 webview UA 与 Safari 同源）。 */
function isApplePlatform(ua) {
  return /Macintosh|Mac OS X/.test(ua || "");
}

/**
 * 按运行平台给出后缀别名表。
 *
 * 抽成「吃 ua 的纯函数」是为了可测：直接读 `navigator.userAgent` 的话，
 * node 里跑测试永远拿不到 Macintosh，那条分支就等于没被测过。
 *
 * HEIC/HEIF 只给 macOS：Windows 上后端只会返回 heic_unsupported_platform，
 * 把它们放进面板等于让用户选一个必然失败的文件。
 */
export function formatAliasesFor(ua) {
  const table = {
    jpeg: ["jpg", "jpeg"],
    png: ["png"],
    webp: ["webp"],
    gif: ["gif"],
    bmp: ["bmp"],
    tiff: ["tif", "tiff"],
  };
  if (isApplePlatform(ua)) {
    table.heic = ["heic", "heif"];
  }
  return table;
}

export const FORMAT_ALIASES = formatAliasesFor(
  typeof navigator !== "undefined" ? navigator.userAgent : "",
);

/** 传给 Tauri dialog `filters.extensions`：小写、无前导点、无重复。 */
export const DIALOG_IMAGE_EXTENSIONS = Object.values(FORMAT_ALIASES).flat();

/** 失败清单导出的对话框过滤器。
 *  与图片白名单同一个理由：后缀数组只许出现在本文件里 —— app.js 里一旦出现
 *  第二份 `extensions: [...]`，就会开始与真值分叉（.tif 那次就是这么漏的，
 *  见 tests/wiring.test.mjs 的判据）。 */
export const TEXT_EXPORT_FILTERS = [{ name: "Text", extensions: ["txt"] }];
