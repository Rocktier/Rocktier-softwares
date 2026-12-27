import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open, ask, save } from "@tauri-apps/plugin-dialog";
import { initLang, getLang, toggleLang, t, translateBackendMessage } from "./i18n.js";
import { runUpdateCheck } from "./updates.js";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  initLicense, openLicenseDialog, isLicenseDialogOpen, isLicenseExpiredError, getLicenseInfo,
} from "./license.js";
import { DIALOG_IMAGE_EXTENSIONS, TEXT_EXPORT_FILTERS } from "./formats.js";
import { hideProgressUi, resetResultUi } from "./result-ui.js";
import { initQuickLook } from "./quicklook.js";
import { initCompare } from "./compare.js";

function reportClientError(code, detail) {
  invoke("record_client_error", { code, detail }).catch(() => {});
}
window.addEventListener("error", () => reportClientError("UI_ERROR", "unhandled script error"));
window.addEventListener("unhandledrejection", () => reportClientError("UI_REJECTION", "unhandled promise rejection"));

let reviewRequested = false;
function requestReviewOnce() {
  if (reviewRequested) return;
  reviewRequested = true;
  invoke("request_app_review").catch(() => { reviewRequested = false; });
}

// ─── State ──────────────────────────────────────────────────────────

let files = [];
let selectedDir = null;
let isConverting = false;
/* 本轮开跑时刻（performance.now()）与上一轮耗时。三处「开跑」入口共用一份 ——
   主转换、重试全部、重试单个；不共用就得各自记一份，漏一处就少个耗时。 */
let runStartedAt = 0;
/* null = 还没跑过（或正在跑）。用 0 当哨兵不行：一批一张图也可能真在 0.4ms 内跑完。 */
let lastRunMs = null;
let stats = null;
const BATCH_WARN_COUNT = 200;
const LARGE_FILE_BYTES = 50 * 1024 * 1024; // 50 MB

// ─── DOM refs ───────────────────────────────────────────────────────

const $ = (s) => document.querySelector(s);

// 瓦片用 innerHTML 拼装，文件名 / 路径 / 后端消息都要过这一层：
// 一个叫 `<img src=x onerror=…>` 的文件就能在 webview 里执行脚本。
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

const gridArea = $("#grid-area");
const fileList = $("#file-list");
const fileCountText = $("#file-count-text");
const clearBtn = $("#clear-btn");

// 质量：一个系统下拉同时表达档位与有损/无损 —— "lossless" 是第四项，
// 不再是「三颗药丸 + 一个独立开关」的两套控件表达同一件事。
let qualityValue = 80;
let lossless = false;
const qualityMenu = $("#quality-menu");
const formatMenu = $("#format-menu");
// 命名固定为「只换扩展名」：IMG_2041.tif → IMG_2041.webp。
// 四个药丸（overwrite / -webp / -q80 / 时间戳）已移除；撞名在转换前确认。
const namingMode = "basename";
// 递归与删源不再是常驻开关：前者在拖入文件夹时问一次，后者在 ⋯ 菜单里显式开启。
// 一个静默生效的全局开关，惩罚的是记性而不是操作 —— 这是它们被拿掉的原因。
let recursiveWanted = false;
// 本批里是否真的因为递归关着而跳过了子文件夹——决定「添加文件夹」按钮的 tooltip 说哪句。
let folderSkipped = false;
let deleteSourceWanted = false;
// 输出格式：产品叫 Pic2WebP，默认就是 WebP；AVIF 是「同一件事的另一种容器」，
// 属低频选择，入口放在 ⋯ 菜单（该菜单的既定职责就是收低频与破坏性操作）。
// 用 localStorage 记住 —— 选了 AVIF 的人，下一批八成还要 AVIF。
const OUTPUT_FORMAT_KEY = "rocktier.output-format";
let outputFormat = (() => {
  try {
    return localStorage.getItem(OUTPUT_FORMAT_KEY) === "avif" ? "avif" : "webp";
  } catch (_) { return "webp"; }
})();

const convertBtn = $("#convert-btn");
const btnText = $("#btn-text");
const btnSpinner = $("#btn-spinner");
const statSuccess = $("#stat-success");
const statSkip = $("#stat-skip");
const statFail = $("#stat-fail");
const statSaved = $("#stat-saved");
const inspImages = $("#insp-images");
const inspSource = $("#insp-source");

const themeToggle = $("#theme-toggle");
const langToggle = $("#lang-toggle");
const chkResize = $("#chk-resize");
const resizeW = $("#resize-w");
const resizeH = $("#resize-h");
const resizeMode = $("#resize-mode");
const chkResponsive = $("#chk-responsive");
const copyPictureBtn = $("#copy-picture-btn");
let lastResponsive = false;

const inspector = $("#inspector");
const inspectorBtn = $("#inspector-btn");
const pathBtn = $("#path-btn");
const pathText = $("#path-text");
const moreBtn = $("#more-btn");

// 状态与红点（三档：待机静态 / 转换中呼吸 / 完成收束，见 syncDot）
const statusDot = $("#status-dot");
const statusText = $("#status-text");
const statusMeta = $("#status-meta");
const formatNotice = $("#format-notice");
const fileSummary = $("#file-summary");
// §二-2 ②：主画布顶部的聚合读数带（数字抄自右栏那几处真值，见 updateBand）
const band = $("#band");
const bandSaved = $("#band-saved");
const bandCount = $("#band-count");
const bandOut = $("#band-out");
// §二-2 ②：行内 Before/After 的三件状态。compare.inline 要到 init 才拿得到，
// 所以是 let；tileClickTimer 用来给双击让路（见 fileList 的 click 委托）。
let inlineCompare = null;
let cmpPath = null;
let tileClickTimer = null;
/* 右栏「本轮结果」两件：耗时行与打开输出目录。都是跑完才出现。 */
const kvElapsed = $("#kv-elapsed");
const statElapsed = $("#stat-elapsed");
const openOutDirBtn = $("#open-out-dir");

// ─── Build convert request ─────────────────────────────────────────
function buildRequest(fileList, { recursive, baseDir } = {}) {
  lastResponsive = chkResponsive?.checked ?? false;
  return {
    files: fileList,
    quality: qualityValue,
    recursive: recursive ?? recursiveWanted,
    delete_source: deleteSourceWanted,
    naming_mode: namingMode,
    output_dir: selectedDir || null,
    lossless,
    output_format: outputFormat,
    // 递归时保持目录结构：目标目录没设时输出仍在源目录，结构自然一致；
    // 设了目录才有意义，所以两者绑定。
    preserve_structure: recursiveWanted && !!selectedDir,
    resize_enabled: chkResize?.checked ?? false,
    resize_width: resizeW ? parseInt(resizeW.value) || null : null,
    resize_height: resizeH ? parseInt(resizeH.value) || null : null,
    resize_mode: resizeMode?.value ?? "fit",
    base_dir: baseDir ?? null,
    responsive: chkResponsive?.checked ?? false,
  };
}

// ─── Format helpers ─────────────────────────────────────────────────

/* 耗时。三位有效数字即可 —— 批量转换的耗时取决于磁盘与图源，
   「1.8 秒」与「1.83 秒」对用户没有区别，后者只是噪音。 */
function fmtDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return Math.max(1, Math.round(ms)) + (getLang() === "zh" ? " 毫秒" : " ms");
  const sec = ms / 1000;
  if (sec < 60) return sec.toFixed(1) + (getLang() === "zh" ? " 秒" : " s");
  const m = Math.floor(sec / 60);
  const rest = Math.round(sec - m * 60);
  return getLang() === "zh" ? `${m} 分 ${rest} 秒` : `${m} min ${rest} s`;
}

function formatBytes(bytes, decimals = 1) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(decimals)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(decimals)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(decimals)} GB`;
}


// ─── Add files ───────────────────────────────────────────────────────

// 白名单只有一份，在 formats.js（对话框 filters 与这里的导入校验共用）。
// 曾经是两份各写一遍、都漏了 `.tif`：面板里 .tif 是灰的，硬拖进来也会被
// 当成「不支持的格式」弹提示 —— 两个环节都挡，而且两处都要改才修得掉。

function fileExt(p) {
  const name = p.split(/[/\\]/).pop() || "";
  const i = name.lastIndexOf(".");
  return i === -1 ? "" : name.slice(i + 1).toLowerCase();
}

async function addFiles(paths) {
  const skippedExt = [];
  for (const p of paths) {
    if (!p || typeof p !== "string") continue;
    // 目录不校验扩展名：递归 / 保留目录结构整条链路依赖目录项能进列表
    let isFolder = false;
    if (isTauri()) {
      try { isFolder = await invoke("is_dir", { path: p }); } catch (_) {}
    }
    if (!isFolder && !DIALOG_IMAGE_EXTENSIONS.includes(fileExt(p))) {
      skippedExt.push(p);
      continue;
    }
    if (!files.some((f) => f.path === p)) {
      // isFolder 必须记下来：后端会把目录展开成若干实际文件，目录行自己
      // 永远收不到进度事件（见 batchEventStatus / finalizeFolderRows）。
      files.push({
        path: p, isFolder, status: "pending", message: "",
        savedBytes: 0, savedPct: 0, size: 0, outputPath: null,
      });
    }
  }
  renderFiles();
  checkFileWarnings();
  updateConvertBtn();
  if (skippedExt.length > 0) showUnsupportedHint(skippedExt);
  // Best-effort fetch file sizes for large-file detection
  fetchFileSizes();
  await maybeAskRecursion(paths);
}

/**
 * 拖入文件夹时问一次「要不要连子文件夹一起转」。
 *
 * 以前这是一个常驻在右栏的 toggle：用户打开过一次就永久生效，之后每次拖文件夹
 * 都静默递归，连他自己都不记得。改成「放进来的那一刻问一句」，同一件事只在
 * 需要它的上下文里出现。⋯ 菜单仍留一个开关兜底。
 */
async function maybeAskRecursion(paths) {
  if (!isTauri() || recursiveWanted) return;
  let hasFolder = false;
  for (const p of paths) {
    try {
      if (await invoke("is_dir", { path: p })) { hasFolder = true; break; }
    } catch (_) { /* 单条查询失败不影响其余 */ }
  }
  if (!hasFolder) return;
  const yes = await ask(t("confirm-recursive"), { title: "Pic2WebP", kind: "question" });
  recursiveWanted = !!yes;
  folderSkipped = !yes;
  syncFolderTip();
}

/* §二-2 ①：「已跳过子文件夹」不再霸占网格顶部一行警告色，改挂回它讲的那个
   控件——「添加文件夹…」的 tooltip。只有真跳过过一次才出现：递归开着时说这句
   与当前设置相反，比不更有害。 */
function syncFolderTip() {
  const btn = $("#folder-btn");
  if (!btn) return;
  btn.title = folderSkipped ? t("folder-hint") : t("folder-tip");
}

// 在文件列表顶部显示一条临时提示：拖入了不支持的文件。
// HEIC 单独说明——它是最常见的"为什么加不进来"（iPhone 默认格式），
// 一句泛泛的"不支持"只会让用户反复重试。
function showUnsupportedHint(skipped) {
  const existing = document.getElementById("batch-warning");
  if (existing) existing.remove();
  const heic = skipped.filter((p) => fileExt(p) === "heic" || fileExt(p) === "heif").length;
  const others = skipped.length - heic;
  let text = "";
  if (heic > 0) text = t("unsupported-heic", { n: heic });
  if (others > 0) text += (text ? " · " : "") + t("unsupported-dropped", { n: others });
  if (!text) return;
  const warn = document.createElement("div");
  warn.id = "batch-warning";
  warn.className = "hint warn";
  warn.textContent = text;
  const header = document.querySelector(".list-head");
  if (header) header.insertAdjacentElement("afterend", warn);
}

function computeBaseDir(fileList) {
  if (!recursiveWanted) return null;
  if (fileList.length === 0) return null;
  const firstParent = fileList[0].path.split(/[/\\]/).slice(0, -1).join('/');
  const allSame = fileList.every((f) => {
    const parent = f.path.split(/[/\\]/).slice(0, -1).join('/');
    return parent === firstParent;
  });
  return allSame ? firstParent : null;
}

// ─── Batch / size warnings ────────────────────────────────────────────

function checkFileWarnings() {
  // Remove existing warning
  const existing = document.getElementById("batch-warning");
  if (existing) existing.remove();

  if (files.length === 0) return;

  // Check for large individual files
  const largeFiles = files.filter((f) => f.size > 0 && f.size >= LARGE_FILE_BYTES);
  // Check for large batch count
  const tooMany = files.length > BATCH_WARN_COUNT;

  if (largeFiles.length === 0 && !tooMany) return;

  const warn = document.createElement("div");
  warn.id = "batch-warning";
  warn.className = "hint warn";

  if (largeFiles.length > 0) {
    const f = largeFiles[0];
    const name = f.path.split(/[/\\]/).pop();
    warn.textContent = t("large-file-warn", { name, size: formatBytes(f.size) });
  } else if (tooMany) {
    warn.textContent = t("batch-warn", { n: files.length });
  }

  // Insert after file-list-header
  const header = document.querySelector(".file-list-header");
  header.insertAdjacentElement("afterend", warn);
}

// Fetch file sizes via Tauri (non-blocking, best-effort, parallel)
async function fetchFileSizes() {
  if (!isTauri()) return;
  const pending = files.filter((f) => f.size === 0);
  if (pending.length === 0) return;

  // Batch requests to avoid overwhelming the backend (max 10 concurrent)
  const BATCH = 10;
  for (let i = 0; i < pending.length; i += BATCH) {
    const batch = pending.slice(i, i + BATCH);
    await Promise.all(
      batch.map(async (f) => {
        try {
          f.size = await invoke("get_file_size", { path: f.path });
        } catch (_) {
          // Non-critical, skip
        }
      })
    );
  }
  renderFiles();
  checkFileWarnings();
}

// ─── Render file list ───────────────────────────────────────────────

// ─── 缩略图加载：并发上限 4 + 缓存去重 ───────────────────────────
const THUMB_MAX = 4;
const thumbCache = new Map();
const thumbInFlight = new Set();
let thumbActive = 0;
const thumbWaiting = [];

function loadThumbnail(path, onDone, onFail, size = 320) {
  if (thumbInFlight.has(path)) return;
  thumbInFlight.add(path);
  const run = () => {
    thumbActive++;
    invoke("generate_thumbnail", { path, size })
      .then((dataUrl) => { thumbCache.set(path, dataUrl); onDone(dataUrl); })
      .catch((e) => { console.warn("Thumbnail failed for", path, e); if (onFail) onFail(); })
      .finally(() => {
        thumbInFlight.delete(path);
        thumbActive--;
        const next = thumbWaiting.shift();
        if (next) next();
      });
  };
  if (thumbActive < THUMB_MAX) run();
  else thumbWaiting.push(run);
}

// ─── 瓦片内容：尺寸行 / 角标 ────────────────────────────────────────
// 不编造数据：原始体积来自 get_file_size，产物体积 = 原始 − saved_bytes
// （saved_bytes 由后端在 convert-progress 里逐文件回报）。

// 目录行的尺寸行：它展开出的文件数（真实事件计数，不是估算）。
function folderNote(f) {
  if (f.folderNote) return f.folderNote;
  const set = batchFolderFiles.get(f.path);
  if (set && set.size > 0) return t("folder-files", { n: set.size });
  return "";
}

function sizeLineText(f) {
  if (f.isFolder) return folderNote(f);
  // 正负都要显示「原图 → 产物」：变大时 savedBytes 是负数（后端不再 max(0)
  // 抹平），`size - savedBytes` 依然等于真实产物大小。旧代码只认正数，
  // 变大时落回 message 分支，把 11 MB 的产物写成 `Saved 11055 KB`（D-214 ③）。
  if (f.size > 0 && f.savedBytes !== 0) {
    const out = f.size - f.savedBytes;
    if (out > 0) return `${formatBytes(f.size)} → ${formatBytes(out)}`;
  }
  if (f.savedBytes > 0) return t("saved-bytes", { size: formatBytes(f.savedBytes) });
  if (f.message) return translateBackendMessage(f.message) || "";
  if (f.size > 0) return formatBytes(f.size);
  return "";
}

// 缩略图角标（设计稿签名元素）：完成后一枚 −N%；待转/跳过是中性灰状态字。
// 产物比原图大时给 `+N%`，绝不能用负号冒充「省了」（D-214 ③）。
function pctBadge(f) {
  if (f.isFolder) return null;
  if (f.savedPct < 0) return { cls: "pct-badge", text: `+${Math.abs(f.savedPct)}%` };
  if (f.savedPct > 0) return { cls: "pct-badge", text: `−${f.savedPct}%` };
  if (f.status === "skipped") return { cls: "pct-badge muted", text: t("badge-skipped") };
  if (f.status === "pending" || f.status === "converting") {
    return { cls: "pct-badge muted", text: t("badge-pending") };
  }
  return null;
}

function statusHtml(f) {
  if (f.status === "converting") {
    return `<span class="file-status status-converting busy">${statusLabel(f.status)}</span>`;
  }
  return `<span class="file-status status-${f.status}">${statusLabel(f.status)}</span>`;
}

// 不用 CSS.escape（它用于 CSS 标识符，不适合属性值），
// 改为遍历查找，兼容 Windows 路径中的反斜杠
function findFileItem(path) {
  for (const el of fileList.querySelectorAll(".file-item")) {
    if (el.dataset.path === path) return el;
  }
  return null;
}

// 目录行的局部刷新：事件密集（每个展开出的文件一条），只改变化的部分，
// 不整表重绘。
function updateFolderRowDom(owner) {
  const item = findFileItem(owner.path);
  if (!item) return;
  const badge = item.querySelector(".file-status");
  if (badge) {
    const cls = `file-status status-${owner.status}` + (owner.status === "converting" ? " busy" : "");
    if (badge.className !== cls) {
      badge.className = cls;
      badge.textContent = statusLabel(owner.status);
    }
  }
  const size = item.querySelector(".file-size");
  if (size) {
    const text = folderNote(owner);
    if (size.textContent !== text) size.textContent = text;
  }
}

function renderFiles() {
  fileList.innerHTML = "";

  if (files.length === 0) {
    // 空态结构必须与 index.html 首帧一致 —— 否则首次拖入再清空会换一张脸
    fileList.innerHTML = `
      <div class="empty-state" id="empty-state">
        <div class="empty-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="3"/>
            <circle cx="8.5" cy="8.5" r="1.6"/>
            <path d="M21 15l-5-5-9 9"/>
          </svg>
        </div>
        <p class="empty-hint" data-i18n="empty-hint">${esc(t("empty-hint"))}</p>
        <small data-i18n="dropzone-hint">${esc(t("dropzone-hint"))}</small>
        <button class="empty-cta" type="button" data-i18n="empty-pick">${esc(t("empty-pick"))}</button>
        <button class="empty-cta" id="try-sample" type="button" data-i18n="empty-sample">${esc(t("empty-sample"))}</button>
      </div>`;
    fileCountText.textContent = t("file-count", { n: files.length });
    clearBtn.hidden = true;
    fileList.classList.add("is-empty");
    updateFileSummary();
    updateStatusbar();
    updateStatusMeta();
    updateInspector();
    cmpPath = null;
    inlineCompare?.hide();
    return;
  }

  fileCountText.textContent = t("file-count", { n: files.length });
  clearBtn.hidden = false;
  fileList.classList.remove("is-empty");

  for (const f of files) {
    if (!f.path || typeof f.path !== "string") continue;

    const item = document.createElement("div");
    item.className = "file-item";
    item.dataset.path = f.path;

    const name = f.path.split(/[/\\]/).pop();
    const ext = name.split('.').pop().toLowerCase().replace(/[^a-z0-9]/g, '');
    // 占位徽标用中性灰阶层级：扩展名文字本身已标明类型，颜色不承载信息，
    // 且琥珀/蓝/绿在家族令牌里属于 warning/info/success 语义，容易被误读为状态。
    const thumbTints = { jpg: 'rgba(120,120,128,0.22)', jpeg: 'rgba(120,120,128,0.22)', png: 'rgba(120,120,128,0.16)', webp: 'rgba(120,120,128,0.10)' };
    const thumbTint = thumbTints[ext] || 'rgba(120,120,128,0.13)';
    const thumbSrc = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="4" fill="' + thumbTint + '"/><text x="16" y="22" text-anchor="middle" fill="#8e8e93" font-size="11" font-weight="600">' + ext.toUpperCase() + '</text></svg>')}`;
    // 缓存命中时直接把 data URL 当首帧写进 innerHTML —— 早先版本先查缓存再设
    // `<img>`，但那一刻 innerHTML 还没写入，querySelector 必然拿到 null，
    // 于是任何一次重渲染后缩略图都永久退回灰底扩展名占位符。
    const cachedThumb = isTauri() ? thumbCache.get(f.path) : null;
    // Async load real thumbnail（并发上限 + 缓存去重：一次拖入几百张不再瞬时 N 个 invoke）
    // 2026-10-30 重构：列表改成瓦片网格后缩略图是主视觉，48px 拉到 ~200px 会糊，
    // 改取 320px（generate_thumbnail 按 box 缩放，后端不用动）。
    if (isTauri() && !cachedThumb) {
      loadThumbnail(f.path,
        (dataUrl) => { const el = item.querySelector(".file-thumb"); if (el) el.src = dataUrl; },
        () => { const el = item.querySelector(".file-thumb"); if (el) el.style.opacity = "0.3"; }, 320);
    }

    const retryBtn = f.status === "failed"
      ? `<button class="retry-btn" data-path="${esc(f.path)}" title="${esc(t("retry"))}">↻</button>`
      : "";
    const deleteBtn = `<button class="file-delete-btn" data-path="${esc(f.path)}" title="${esc(t("remove-file"))}">×</button>`;
    const badge = pctBadge(f);
    const badgeHtml = badge ? `<span class="${badge.cls}">${esc(badge.text)}</span>` : "";

    item.innerHTML = `
      <div class="tile-thumb">
        <img class="file-thumb" src="${cachedThumb || thumbSrc}" alt="" />
        ${badgeHtml}
      </div>
      <div class="file-meta">
        <div class="file-name" title="${esc(name)}">${esc(name)}</div>
        <div class="file-size" title="${esc(sizeLineText(f))}">${esc(sizeLineText(f))}</div>
        ${statusHtml(f)}
      </div>
      ${retryBtn}
      ${deleteBtn}
    `;

    fileList.appendChild(item);

    const retry = item.querySelector(".retry-btn");
    if (retry) {
      retry.addEventListener("click", (e) => {
        e.stopPropagation();
        retrySingleFile(retry.dataset.path);
      });
    }

    // Delete button
    const del = item.querySelector(".file-delete-btn");
    if (del) {
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = files.findIndex((x) => x.path === del.dataset.path);
        if (idx !== -1) {
          files.splice(idx, 1);
          renderFiles();
          updateConvertBtn();
        }
      });
    }
  }

  // 网格末尾的「＋」：加图入口兼拖放落点。它随列表一起重绘，点击走
  // fileList 上的事件委托，不逐个绑。
  const addTile = document.createElement("button");
  addTile.type = "button";
  addTile.className = "add-tile";
  addTile.innerHTML = `<span class="plus">＋</span><span>${esc(t("add-images"))}</span>`;
  fileList.appendChild(addTile);

  updateFileSummary();
  updateStatusbar();
  updateStatusMeta();
  updateInspector();
  // 重渲染会重建所有瓦片：选中环要补回来；那张图已不在列表或产物被清掉时，
  // 行内面板也必须跟着收，否则它会留在网格上方指向一个不存在的文件。
  if (cmpPath && !files.find((f) => f.path === cmpPath && f.outputPath)) {
    cmpPath = null;
    inlineCompare?.hide();
  }
  markSelectedTile();
}

// ─── 状态栏 / 列表摘要：只说真实状态 ─────────────────────────────────
// 本仓发生过「幽灵状态」事故：状态文字必须与真实状态一致，数字只能
// 来自真实计数（files 数组 / 后端 stats），禁止任何估算或假文案。

function updateFileSummary() {
  if (!fileSummary) return;
  if (files.length === 0) { fileSummary.textContent = ""; return; }
  const n = { todo: 0, done: 0, skip: 0, fail: 0 };
  for (const f of files) {
    // 目录行代表它展开出来的若干文件：按事件里的真实状态逐个计数，
    // 否则摘要会与瓦片（1 个目录）对不上，也会与后端统计（展开后的总数）对不上。
    const set = f.isFolder ? batchFolderFiles.get(f.path) : null;
    if (set && set.size > 0) {
      for (const p of set) {
        const st = batchEventStatus.get(p);
        if (st === "done") n.done++;
        else if (st === "skipped") n.skip++;
        else if (st === "failed") n.fail++;
        else n.todo++;
      }
      continue;
    }
    if (f.status === "done") n.done++;
    else if (f.status === "skipped") n.skip++;
    else if (f.status === "failed") n.fail++;
    else n.todo++;
  }
  const parts = [];
  if (n.todo) parts.push(t("summary-todo", { n: n.todo }));
  if (n.done) parts.push(t("summary-done", { n: n.done }));
  if (n.skip) parts.push(t("summary-skip", { n: n.skip }));
  if (n.fail) parts.push(t("summary-fail", { n: n.fail }));
  fileSummary.textContent = parts.join(" · ");
}

/**
 * 唯一抬头呼吸灯三档状态（2026-12-05 Apple Tahoe 规范）：
 * 空闲 4s 慢呼吸 / 转换中 1.6s 快呼吸 / 完成常亮 3s 后回空闲。
 * prefers-reduced-motion 下由 tokens.css 自动降级为静态常亮。
 */
let settleTimer = null;
function syncDot(busy) {
  if (!statusDot) return;
  statusDot.hidden = false;
  if (busy) {
    if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; }
    statusDot.dataset.state = "busy";
  } else if (statusDot.dataset.state !== "done") {
    statusDot.dataset.state = "idle";
  }
}

function settleDot() {
  if (!statusDot) return;
  if (settleTimer) clearTimeout(settleTimer);
  statusDot.dataset.state = "done";
  settleTimer = setTimeout(() => {
    statusDot.dataset.state = "idle";
    settleTimer = null;
  }, 3000);
}

function updateStatusbar() {
  if (!statusText) return;
  if (isConverting) {
    const { done, total } = batchTerminalCount();
    syncDot(true);
    statusText.textContent = t("statusbar-converting", { done, total });
    return;
  }
  syncDot(false);
  if (files.length === 0) {
    statusText.textContent = t("statusbar-idle");
    return;
  }
  const allDone = files.every((f) => f.status === "done" || f.status === "skipped" || f.status === "failed");
  if (allDone && stats) {
    // 计数直接取统计面板上的真实值（updateStats 刚写入的），不二次计算
    const ok = statSuccess ? statSuccess.textContent : "0";
    const skip = statSkip ? statSkip.textContent : "0";
    const fail = statFail ? statFail.textContent : "0";
    const saved = statSaved ? statSaved.textContent : "0 B";
    // 只拼非零段（2026-11-25 窄窗实测）：640 pt 宽时整串会以省略号收尾，而
    // 「· 0 skipped · 0 failed」正好占掉那一段 —— 最该被看见的失败数反而被截掉。
    // 报三个 0 在任何宽度都是噪音；失败紧随成功之后，缩到最窄也先看得见它。
    const parts = [];
    if (ok !== "0") parts.push(t("statusbar-final-ok", { n: ok }));
    if (fail !== "0") parts.push(t("statusbar-final-fail", { n: fail }));
    if (skip !== "0") parts.push(t("statusbar-final-skip", { n: skip }));
    // 汇总补百分比：后端已算好 saved_pct（源文件总大小为分母），
    // 每行虽然有 −38% badge，但汇总里还得用户自己算（2026-12-01）。
    if (saved !== "0 B") {
      const pct = stats?.saved_pct || 0;
      parts.push(pct > 0
        ? t("statusbar-final-saved-pct", { saved, pct })
        : t("statusbar-final-saved", { saved }));
    }
    // 耗时放最后：它是「顺带知道」的信息，前面几段才是用户要核对的结果。
    if (lastRunMs !== null) {
      parts.push(t("statusbar-final-elapsed", { d: fmtDuration(lastRunMs) }));
    }
    statusText.textContent = parts.length
      ? t("statusbar-final", { parts: parts.join(" · ") })
      : t("statusbar-idle");
    return;
  }
  statusText.textContent = t("statusbar-ready", { n: files.length });
}

/** 路径只留末两段：整条绝对路径既挤爆窄条，又把用户的目录结构摊给截屏看。 */
function shortDir(p) {
  return String(p || "").split(/[/\\]/).filter(Boolean).slice(-2).join("/");
}

// 状态栏右侧等宽摘要：当前质量档 · 有损/无损 · 本机处理（全部是真实设置）
function updateStatusMeta() {
  if (!statusMeta) return;
  const q = qualityMenu?.querySelector('.seg-btn[aria-pressed="true"]')?.textContent?.trim() || "";
  // 只在选了 AVIF 时把格式写进摘要：WebP 是这个产品的默认前提，天天念一遍是噪音。
  const parts = outputFormat === "avif" ? ["AVIF", q] : [q];
  // 选了 Lossless 时档位文字本身就是「无损」，不必再说一遍
  if (!lossless) parts.push(t("lossy"));
  parts.push(t("statusbar-local"));
  // 选了自定义输出目录才回显（默认「与源文件同目录」天天念是噪音）。
  // 状态栏比底栏窄得多，只取末两段路径，避免把整行挤成省略号。
  if (selectedDir) parts.push(t("statusbar-output-dir", { dir: shortDir(selectedDir) }));
  statusMeta.textContent = parts.filter(Boolean).join(" · ");
}

/**
 * 检查器里的批次摘要：只写真实数字。
 *
 * 刻意**不做**体积预测 —— 预测值算不准就是假数字，而家族吃过「幽灵状态」
 * 的亏（状态文字必须与真实状态一致）。Source 是已经读到的真实字节数，
 * Saved / Done / Skip / Failed 来自后端 stats。
 */
function updateInspector() {
  if (inspImages) inspImages.textContent = String(files.length);
  updateBand(); // 带上的张数与右栏同源，同一次刷新里写完，不留半新半旧
  if (copyPictureBtn) copyPictureBtn.hidden = !files.some((f) => f.outputPath);
  if (!inspSource) return;
  const known = files.filter((f) => f.size > 0);
  inspSource.textContent = known.length === 0
    ? "—"
    : formatBytes(known.reduce((sum, f) => sum + f.size, 0));
}

/* 聚合读数带：**一律抄**既有那几处的成品文本（stat-saved 的累计串、files.length），
   不在这里重新算一遍。同一个数字算两次，早晚会在界面上打架。 */
function updateBand() {
  if (!band) return;
  band.hidden = files.length === 0;
  if (band.hidden) return;
  if (bandSaved) bandSaved.textContent = statSaved ? statSaved.textContent : "—";
  if (bandCount) bandCount.textContent = t("band-count", { n: files.length });
  if (bandOut) {
    const dir = runOutputDir() || selectedDir;
    bandOut.textContent = dir ? shortDir(dir) : t("same-dir");
    bandOut.title = dir || "";
  }
}

/* 瓦片的选中环与行内面板必须一起变：只剩一个的话，界面会在说
   「这张正在对比」而那块面板已经不在，或反过来。 */
function markSelectedTile() {
  for (const el of fileList.querySelectorAll(".file-item")) {
    el.classList.toggle("selected", el.dataset.path === cmpPath);
  }
}

/** 单击：展开这张的对比，再点同一张收起。没有产物的瓦片不响应（不骗人）。 */
async function toggleTileCompare(path) {
  if (!inlineCompare) return;
  const shown = await inlineCompare.toggle(path);
  cmpPath = shown ? path : null;
  markSelectedTile();
}

/** 双击：先让行内面板落在这张上，再放大——关掉浮层后眼前还是这张的对比。 */
async function showTileCompare(path) {
  if (!inlineCompare) return;
  if (inlineCompare.current && inlineCompare.current() !== path) {
    const ok = await inlineCompare.toggle(path);
    cmpPath = ok ? path : null;
    markSelectedTile();
  }
}

function statusLabel(s) {
  const m = {
    pending: t("status-pending"),
    converting: t("status-converting"),
    done: t("status-done"),
    skipped: t("status-skipped"),
    failed: t("status-failed"),
  };
  return m[s] || s;
}

// ─── Update UI for file progress ────────────────────────────────────

function updateFileProgress(filePath, status, message, savedBytes, savedPct, outputPath) {
  // 后端 panic 时用空路径报失败（ERR_INTERNAL_PANIC），不对应任何文件
  if (!filePath) return;
  batchEventStatus.set(filePath, status);
  if (message) batchEventMessage.set(filePath, message);
  const f = files.find((x) => x.path === filePath);
  if (!f) {
    // 目录展开出来的文件：列表里没有它的瓦片，归到目录行上
    const owner = folderOwnerOf(filePath);
    if (owner) {
      let set = batchFolderFiles.get(owner.path);
      if (!set) { set = new Set(); batchFolderFiles.set(owner.path, set); }
      set.add(filePath);
      syncFolderRow(owner);
      updateFolderRowDom(owner);
    }
    // 无论归属到哪一行，批次计数都要跟着走
    updateProgress();
    updateFileSummary();
    return;
  }
  f.status = status;
  f.message = message;
  f.savedBytes = savedBytes;
  f.savedPct = savedPct;
  if (outputPath) f.outputPath = outputPath;

  // 不用 CSS.escape（它用于 CSS 标识符，不适合属性值），
  // 改为遍历查找，兼容 Windows 路径中的反斜杠
  const items = fileList.querySelectorAll(".file-item");
  let item = null;
  for (const el of items) {
    if (el.dataset.path === filePath) { item = el; break; }
  }
  if (item) {
    const badge = item.querySelector(".file-status");
    badge.className = `file-status status-${status}` + (status === "converting" ? " busy" : "");
    badge.textContent = statusLabel(status);
    const size = item.querySelector(".file-size");
    size.textContent = sizeLineText(f);
    const pct = item.querySelector(".pct-badge");
    const b = pctBadge(f);
    if (pct) {
      if (b) { pct.className = b.cls; pct.textContent = b.text; }
      else pct.remove();
    }

    // Auto-scroll to the file currently being processed
    if (status === "converting") {
      item.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }
  updateProgress();
  // 摘要（待转 / 已完成 / 跳过 / 失败）跟着每个文件的状态走，
  // 否则转换中途它一直停在初始计数
  updateFileSummary();
}

let totalTasks = 0;
// 当前批次：重试只跑其中一部分，进度与状态栏都按批次算，不按整张列表。
// 此前 totalTasks 一直是整表长度，单文件重试时进度条会显示 "9/10" ——
// 用户看到的是「几乎完成」，实际那个文件还在转。
// 总数以后端 convert-total 事件为准（它知道自己要处理几个），批次路径由前端记，
// 用来数「这一批里已经落定的有几个」。
let batchPaths = [];

// 批次台账：进度只认事件流，不认列表长度。
// 目录会被后端展开成若干实际文件（collect_convert_files），展开后的路径
// 不在列表里，目录行自己永远收不到事件 —— 此前目录行永远停在「待转换」，
// 进度条也停在 0/N，整批看上去像卡死。
// batchEventStatus: 路径 → 最后一次事件状态；batchFolderFiles: 目录 → 它展开出的文件。
let batchEventStatus = new Map();
let batchFolderFiles = new Map();
// 失败原因跟着事件一起记：目录展开出来的文件不在 files[] 里，若只记状态，
// 失败清单就只能给出路径、给不出原因（R3 的判据是「能点开看到原因原文」）。
let batchEventMessage = new Map();
// 批次是否被用户取消：取消时后端直接跳出循环，没开始的文件不会补发事件，
// 目录行不能因此被当成「全部跑完」。
let batchCancelled = false;

function resetBatchLedger() {
  batchEventStatus = new Map();
  batchFolderFiles = new Map();
  batchEventMessage = new Map();
  batchCancelled = false;
}

// 目录归属：展开出来的文件路径不在列表里，按路径前缀归到最贴切的目录行。
function folderOwnerOf(filePath) {
  const target = filePath.replace(/\\/g, "/");
  let owner = null;
  let best = -1;
  for (const f of files) {
    if (!f.isFolder) continue;
    const prefix = f.path.replace(/\\/g, "/").replace(/\/+$/, "") + "/";
    if (target.startsWith(prefix) && prefix.length > best) {
      owner = f;
      best = prefix.length;
    }
  }
  return owner;
}

function isTerminalStatus(s) {
  return s === "done" || s === "skipped" || s === "failed";
}

// 「点了取消」不等于「确实没跑完」：后端在文件间隙检查标志，
// 若点下去时最后几个文件已经转完，整批其实完整落定了。
function batchActuallyCancelled() {
  if (!batchCancelled) return false;
  if (totalTasks <= 0) return true;
  let terminal = 0;
  for (const s of batchEventStatus.values()) {
    if (isTerminalStatus(s)) terminal++;
  }
  return terminal < totalTasks;
}

// 目录行的状态由它展开出来的文件推导；批次未结束前一律算「转换中」，
// 因为剩下的文件还没开始，不能提前宣布完成。
function syncFolderRow(owner) {
  const set = batchFolderFiles.get(owner.path);
  if (!set || set.size === 0) return;
  const statuses = [...set].map((p) => batchEventStatus.get(p));
  if (statuses.some((s) => s === "failed")) owner.status = "failed";
  else if (isConverting) owner.status = "converting";
  else if (statuses.every(isTerminalStatus)) owner.status = "done";
}

// 批次结束：目录行落账。一个事件都没有 = 后端没展开它
// （递归没开，或目录里没有可转换的图片）。
function finalizeFolderRows() {
  const cancelled = batchActuallyCancelled();
  for (const f of files) {
    if (!f.isFolder) continue;
    const set = batchFolderFiles.get(f.path);
    if (!set || set.size === 0) {
      if (cancelled) {
        // 取消发生在轮到它之前：它还是待转，不是「没有可转换文件」
        f.status = "pending";
        f.folderNote = t("folder-cancelled");
      } else {
        f.status = "skipped";
        f.folderNote = chkRecursive.checked ? t("folder-empty") : t("folder-recursion-off");
      }
      continue;
    }
    const statuses = [...set].map((p) => batchEventStatus.get(p));
    const failedCount = statuses.filter((s) => s === "failed").length;
    if (cancelled) {
      // 与普通文件同口径：取消后回到待转队列。目录没转完，
      // 不能宣布完成；「已处理 N 个」是事件里的真实计数。
      f.status = "pending";
      f.folderNote = t("folder-cancelled-partial", { n: set.size });
      continue;
    }
    if (failedCount > 0) f.status = "failed";
    else if (statuses.every((s) => s === "skipped")) f.status = "skipped";
    else f.status = "done";
    f.folderNote = failedCount > 0
      ? t("folder-files-failed", { n: set.size, m: failedCount })
      : t("folder-files", { n: set.size });
  }
}

function batchTerminalCount() {
  // 已落定的数量 = 事件流里到达终态的路径数（目录展开出来的也算）。
  let done = 0;
  for (const s of batchEventStatus.values()) {
    if (isTerminalStatus(s)) done++;
  }
  const total = totalTasks > 0 ? totalTasks : (batchPaths.length || files.length);
  return { done, total };
}

function updateProgress() {
  const { container, fill, text } = progressPorts();
  if (!container || !fill || !text) return;
  if (isConverting) {
    const { done, total } = batchTerminalCount();
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    container.hidden = false;
    fill.style.width = pct + "%";
    text.textContent = `${done}/${total} (${pct}%)`;
    // 切走窗口后由 Dock 接力说明「还在跑」
    setDockProgress(pct);
  } else {
    hideProgressUi({ container, fill, text });
    setDockProgress(null);
  }
  updateStatusbar();
}

/** 进度条三个节点：转换中反复读写，收尾时整组交出去清。 */
function progressPorts() {
  return {
    container: document.getElementById("progress-bar-container"),
    fill: document.getElementById("progress-bar-fill"),
    text: document.getElementById("progress-text"),
  };
}

// ─── Update stats ───────────────────────────────────────────────────

// 重试只统计本次批次，界面统计要叠加，否则之前成功的文件会从面板上消失
let retryBase = null;

/* 上一轮产物的落点。优先取真实输出路径的父目录 —— selectedDir 是「用户选的」，
   而 recursive 模式下产物会落在子目录里，两者可能不是同一个地方。 */
function runOutputDir() {
  const hit = files.find((f) => f.outputPath);
  if (hit) {
    const p = hit.outputPath;
    const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    if (i > 0) return p.slice(0, i);
  }
  return selectedDir || null;
}

/* 系统共享菜单（macOS）。共享本轮的转换产物 —— 只列真正写出来的那些，
   未转换/失败的文件没有 outputPath，塞进共享菜单会变成空条目。
   与「打开输出目录」同一批对象，只是粒度更细：分享给谁由系统菜单决定。 */
function shareOutputs() {
  const paths = files.map((f) => f.outputPath).filter(Boolean);
  if (paths.length === 0) {
    if (statusText) statusText.textContent = t("share-none");
    return;
  }
  invoke("share_items", { paths }).catch((err) => {
    if (statusText) statusText.textContent = String(err);
  });
}

/* 右栏的「本轮结果」两件：耗时行 + 打开输出目录。
   跑完才出现 —— 转换中挂着上一轮的耗时，用户会以为那是本轮进度。 */
function updateRunResult() {
  const finished = lastRunMs !== null;
  if (kvElapsed) kvElapsed.hidden = !finished;
  if (statElapsed && finished) statElapsed.textContent = fmtDuration(lastRunMs);
  if (openOutDirBtn) {
    const dir = finished ? runOutputDir() : null;
    openOutDirBtn.hidden = !dir;
    openOutDirBtn.dataset.dir = dir || "";
  }
}

function updateStats(s) {
  stats = s;
  const b = retryBase || { success_count: 0, skip_count: 0, fail_count: 0, saved: 0 };
  statSuccess.textContent = (b.success_count || 0) + (s.success_count || 0);
  statSkip.textContent = (b.skip_count || 0) + (s.skip_count || 0);
  statFail.textContent = (b.fail_count || 0) + (s.fail_count || 0);
  statSaved.textContent = formatBytes((b.saved || 0) + (s.saved || 0));
  updateBand();
  updateStatusbar();
}

// ─── Convert button state ───────────────────────────────────────────

function updateConvertBtn() {
  if (isConverting) {
    // 取消已点下但批次还在收尾时，按钮必须说「正在取消…」——只换配色
    // 用户看不出点中了，还会连点（2026-12-01）。
    convertBtn.disabled = false; // 不能 disabled：会挡住 click 处理器，取消发不出去
    btnText.textContent = cancelRequested ? t("canceling") : t("cancel-convert");
    btnSpinner.hidden = true;
    convertBtn.classList.add("cancel-mode");
    return;
  }
  cancelRequested = false;
  convertBtn.classList.remove("cancel-mode");
  btnSpinner.hidden = true;

  if (files.length === 0) {
    convertBtn.disabled = true;
    btnText.textContent = t("start-convert");
    return;
  }

  const allDone = files.every((f) => f.status === "done" || f.status === "skipped" || f.status === "failed");
  // 动词 + 数量 + 结果：按钮自己说清「按下去会发生什么」，
  // 不再是一个孤零零的 "Convert" 要用户去数列表。
  btnText.textContent = allDone
    ? t("re-convert")
    : t("convert-n", { n: files.length });

  convertBtn.disabled = false;
}

// ─── Start conversion ───────────────────────────────────────────────

// 取消在 IPC 往返途中点击时，后端会在 start_convert 里把取消标志清零
// （防止上一轮的残留取消杀掉新批次）。Promise 解析发生在清零之后，
// 所以这里记住这笔取消，由 startConvert 在 await 之后补发一次。
let cancelPending = false;
// 按钮文案与防连点专用：与 cancelPending（IPC 往返补发 latch）分开，
// startConvert 会清 cancelPending，但按钮在批次收尾前必须一直显示「正在取消…」。
let cancelRequested = false;

async function startConvert() {
  retryBase = null;
  if (isConverting) return;
  cancelPending = false;
  batchPaths = files.map((f) => f.path);
  totalTasks = 0; // 后端 convert-total 事件会填上真实总数
  resetBatchLedger();

  // 删源不再是静默开关：⋯ 菜单里开启时已经确认过一次，这里再兜一道，
  // 因为「拖了一批进来又点了转换」和「开启开关」之间可能隔了很久。
  if (deleteSourceWanted) {
    const yes = await ask(t("confirm-delete"), { title: "Pic2WebP", kind: "warning" });
    if (!yes) return;
  }

  // P0-C1: 整批产物落在同一个卷上。先确认目标卷装得下这一批，
  // 否则会一个接一个 write_fail，用户看到的是一片红色失败。
  if (!(await confirmDiskSpace())) return;

  isConverting = true;
  runStartedAt = performance.now();
  lastRunMs = null;
  updateRunResult();
  updateConvertBtn();

  for (const f of files) {
    f.status = "pending";
    f.message = "";
    f.savedBytes = 0;
    f.savedPct = 0;
    f.folderNote = "";
  }
  renderFiles();

  stats = null;
  const retryAllBtn = document.getElementById("retry-all-btn");
  if (retryAllBtn) retryAllBtn.hidden = true;
  const exportFailedBtn = document.getElementById("export-failed-btn");
  if (exportFailedBtn) exportFailedBtn.hidden = true;
  // 新一轮开始：上一轮的失败明细要收起来，否则它会显示 0 条（状态已重置）
  // 或者残留上一轮的名字。收起而不是清空 failListOpen 之外的任何状态——
  // 事件流会重新填 batchEventMessage。
  renderFailList();

  const baseDir = computeBaseDir(files);
  const req = buildRequest(files.map((f) => f.path), { baseDir });
  try {
    await invoke("start_convert", { request: req });
    // 见 cancelPending：取消若赶在后端清零之前点击，这里补刀。
    if (cancelPending) {
      cancelPending = false;
      invoke("cancel_convert").catch((e) => console.warn("Cancel failed:", e));
    }
  } catch (e) {
    for (const f of files) {
      f.status = "pending";
      f.message = "";
      f.savedBytes = 0;
      f.savedPct = 0;
    }
    renderFiles();
    isConverting = false;
    updateConvertBtn();
    updateStatusbar();
    // 试用过期被拦：弹激活对话框（不是裸错误）。Rust 同时会 emit license-expired，
    // 这里按错误码再判一次作双保险；openLicenseDialog 重复打开只会刷新内容。
    if (isLicenseExpiredError(e)) { openLicenseDialog(); return; }
    alert(t("convert-failed") + ": " + translateBackendMessage(String(e)));
  }
}

// P0-C1: 目标卷剩余空间能否容纳本批。返回 false = 用户叫停。
// 探测失败不阻塞（宁漏报不误报），写盘时报错一样看得见。
async function confirmDiskSpace() {
  if (!isTauri()) return true;
  const need = files.reduce((sum, f) => sum + (f.size > 0 ? f.size : 0), 0);
  if (need <= 0) return true; // 体积未知（目录项/未取到大小）——无法估算，跳过
  const dest = selectedDir || (files[0]?.path
    ? files[0].path.split(/[/\\]/).slice(0, -1).join("/")
    : null);
  if (!dest) return true;
  try {
    const free = await invoke("check_disk_space", { path: dest });
    // +10% 余量：目录元数据、时间戳命名重试都可能放大产物
    if (typeof free === "number" && free < need * 1.1) {
      return await ask(t("confirm-disk-space", {
        free: formatBytes(free),
        need: formatBytes(need),
      }), { title: "Pic2WebP", kind: "warning" });
    }
  } catch (e) {
    console.warn("Disk space probe failed:", e);
  }
  return true;
}

// ─── Retry single failed file ──────────────────────────────────────

async function retrySingleFile(path) {
  retryBase = stats ? { ...stats } : null;
  if (isConverting) return;
  const f = files.find((x) => x.path === path);
  if (!f) return;

  // 本批只有这一个文件：进度与状态栏按 1 个算，不按整张列表
  batchPaths = [path];
  totalTasks = 0;
  resetBatchLedger();

  // Enter converting state so the button becomes "cancel" and concurrent starts are blocked
  isConverting = true;
  runStartedAt = performance.now();
  lastRunMs = null;
  updateRunResult();
  updateConvertBtn();

  f.status = "pending";
  f.message = "";
  f.savedBytes = 0;
  f.savedPct = 0;
  f.folderNote = "";
  renderFiles();

  // 目录行要带递归重跑：不递归的话后端会直接跳过它（它不是文件），
  // 点「重试」会什么都没发生。
  const req = buildRequest([path], { recursive: !!f.isFolder });
  try {
    await invoke("start_convert", { request: req });
  } catch (e) {
    console.warn("Retry failed:", e);
    isConverting = false;
    updateConvertBtn();
    updateStatusbar();
    if (isLicenseExpiredError(e)) { openLicenseDialog(); return; }
    alert(t("convert-failed") + ": " + translateBackendMessage(String(e)));
  }
}

// ─── Export failed list ────────────────────────────────────────────
/**
 * 把当前批次的失败项导出成纯文本。
 *
 * 为什么需要它：1000 张的批次里，用户在结果出来那一刻看到的是「失败 37」，
 * 窗口一关就再也拿不到那 37 个路径。重试能救回一部分，救不回的（磁盘满、
 * 源文件损坏）需要一份能贴给客服或自己回头处理的清单。
 *
 * 格式：制表符分隔的三列 —— 路径 / 本地化原因 / 后端原始码。原始码给支持用，
 * 本地化那列给人看；两者都留着，免得「用户说的」和「日志里的」对不上。
 */
async function exportFailedList() {
  // 与界面上的失败明细共用一份来源：目录展开出来的文件也在里面。
  // 早先这里只扫 files[]，拖文件夹进来的批次导出的是一份残缺清单。
  const failed = failedEntries();
  if (failed.length === 0) return;

  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const lines = [
    `# Rocktier Pic2WebP — ${failed.length} failed item(s)`,
    `# ${t("export-failed-note")}`,
    "# path\treason\tcode",
  ];
  for (const f of failed) {
    // 制表符/换行会把三列挤成一列，先把它们压成空格
    const clean = (v) => String(v ?? "").replace(/[\t\r\n]+/g, " ");
    lines.push([
      clean(f.path),
      clean(f.reason),
      clean(f.code),
    ].join("\t"));
  }

  try {
    const target = await save({
      title: t("export-failed"),
      defaultPath: `pic2webp-failed-${stamp}.txt`,
      filters: TEXT_EXPORT_FILTERS,
    });
    if (!target) return; // 用户取消
    await invoke("export_failed_list", { path: target, content: lines.join("\n") + "\n" });
    if (statusText) statusText.textContent = t("export-failed-done", { n: failed.length });
  } catch (e) {
    alert(t("convert-failed") + ": " + translateBackendMessage(String(e)));
  }
}

// ─── 失败明细（R3）─────────────────────────────────────────────────
/**
 * 从两个来源收集「这一批失败的文件」：
 *   1. files[] —— 用户直接拖进来的文件；
 *   2. batchEventStatus —— 目录展开后才出现的文件。
 *
 * 第 2 条是重点：1000 张的批次几乎都是拖文件夹进来的，这些路径根本不在
 * files[] 里。只读 files[] 会漏掉整整一类失败，页面显示「失败 37」却只能
 * 列出 3 个名字 —— 这正是 R3 要消灭的情形。
 */
function failedEntries() {
  const seen = new Set();
  const out = [];
  const push = (path, reason) => {
    if (!path || seen.has(path)) return;
    seen.add(path);
    out.push({
      path,
      name: path.split(/[\\/]/).pop() || path,
      reason: translateBackendMessage(reason || "") || t("fail-reason-unknown"),
      // 后端原始串单独留一份：本地化那列给人看，这一列给支持对日志。
      code: reason || "",
    });
  };
  for (const f of files) {
    // 目录行不进来：它自己的 message 恒为空，真正的原因挂在子文件上。
    if (f.isFolder) continue;
    if (f.status === "failed") push(f.path, f.message);
  }
  for (const [path, status] of batchEventStatus) {
    if (status === "failed") push(path, batchEventMessage.get(path));
  }
  return out;
}

// 展开状态放在模块级：renderFailList 会在批次结束时被重新调用，
// 用户刚展开的清单不该因为一次重绘又收回去。
let failListOpen = false;
// 「看全部」同理（2026-12-02）：截断只是默认视图，不是能力上限。
let failListExpanded = false;

/**
 * 渲染失败明细的开关与列表。
 *
 * 只渲染前 50 条：再多的条目人眼看不过来，那是导出清单的职责。
 * 剩下的说一句「另有 n 项」，不让用户以为列表被截断得莫名其妙。
 */
function renderFailList() {
  const toggle = document.getElementById("fail-toggle");
  const list = document.getElementById("fail-list");
  const label = document.getElementById("fail-toggle-label");
  if (!toggle || !list) return;

  const items = failedEntries();
  if (items.length === 0) {
    toggle.hidden = true;
    list.hidden = true;
    list.replaceChildren();
    failListOpen = false;
    failListExpanded = false;
    toggle.setAttribute("aria-expanded", "false");
    return;
  }

  toggle.hidden = false;
  toggle.setAttribute("aria-expanded", failListOpen ? "true" : "false");
  if (label) label.textContent = t("fail-toggle", { n: items.length });
  list.hidden = !failListOpen;
  if (!failListOpen) return;

  const frag = document.createDocumentFragment();
  for (const it of items.slice(0, failListExpanded ? items.length : 50)) {
    const li = document.createElement("li");
    li.className = "fail-item";
    // 点失败行 → 滚到左侧对应源文件行并闪一下（2026-12-01）。
    // 50 条失败里逐条找名字太慢，直接带 path，用已有的 findFileItem 定位。
    li.dataset.path = it.path;
    li.tabIndex = 0; // 键盘可达
    li.title = t("locate-hint") || "Locate source file";
    const locate = () => {
      const item = findFileItem(it.path);
      if (!item) return;
      item.scrollIntoView({ behavior: "smooth", block: "center" });
      item.classList.remove("locate-flash");
      void item.offsetWidth; // 强制重排，连点同一次也能重播动画
      item.classList.add("locate-flash");
      setTimeout(() => item.classList.remove("locate-flash"), 900);
    };
    li.addEventListener("click", locate);
    li.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); locate(); }
    });
    const name = document.createElement("span");
    name.className = "fail-name";
    name.textContent = it.name;
    name.title = it.path; // 完整路径放悬停，不占版面
    const reason = document.createElement("span");
    reason.className = "fail-reason";
    reason.textContent = it.reason;
    li.append(name, reason);
    frag.append(li);
  }
  if (items.length > 50) {
    // 2026-12-02：原来这里只是一句「另有 n 项，导出清单可看全部」——
    // 逼用户先导出 txt 再回头找。左边文件列表本来就能点，直接给个展开。
    const more = document.createElement("li");
    more.className = "fail-more";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "fail-more-btn";
    btn.textContent = failListExpanded
      ? t("fail-collapse")
      : t("fail-show-all", { n: items.length });
    btn.addEventListener("click", () => {
      failListExpanded = !failListExpanded;
      renderFailList();
    });
    more.append(btn);
    frag.append(more);
  }
  list.replaceChildren(frag);
}

// ─── Retry all failed files (P1-5) ─────────────────────────────────

async function retryAllFailed() {
  retryBase = stats ? { ...stats } : null;
  if (isConverting) return;
  const failedFiles = files.filter((f) => f.status === "failed");
  if (failedFiles.length === 0) return;

  batchPaths = failedFiles.map((f) => f.path);
  totalTasks = 0;
  resetBatchLedger();

  for (const f of failedFiles) {
    f.status = "pending";
    f.message = "";
    f.savedBytes = 0;
    f.savedPct = 0;
    f.folderNote = "";
  }
  renderFiles();

  isConverting = true;
  runStartedAt = performance.now();
  lastRunMs = null;
  updateRunResult();
  updateConvertBtn();

  // 递归打开：失败列表里可能有目录行（它代表展开后失败的那些文件），
  // 不递归后端会跳过目录，重试等于没点。
  const req = buildRequest(failedFiles.map((f) => f.path), { recursive: true });
  try {
    await invoke("start_convert", { request: req });
  } catch (e) {
    console.warn("Retry all failed:", e);
    isConverting = false;
    updateConvertBtn();
    updateStatusbar();
    if (isLicenseExpiredError(e)) openLicenseDialog();
  }
}

// ─── Event listeners ────────────────────────────────────────────────

/**
 * 打开文件选择器。
 *
 * 拖放横幅在 2026-11-07 的重设计里被整个拿掉 —— 拖放走的是窗口级
 * `tauri://drag-drop`，不是绑在某个元素上的，所以整个窗口天然就是投放区，
 * 不需要一条专门的横幅。但这个「点一下选文件」的入口必须留住：键盘用户、
 * 以及只想鼠标点一下的人都靠它。
 */
async function pickFiles() {
  try {
    const result = await open({
      multiple: true,
      filters: [{ name: "Images", extensions: DIALOG_IMAGE_EXTENSIONS }],
    });
    if (result && Array.isArray(result)) await addFiles(result);
    else if (typeof result === "string") await addFiles([result]);
  } catch (e) {
    console.warn("Dialog not available:", e);
  }
}

// 空态整块与网格末尾的「＋」都是投放/选择入口
fileList.addEventListener("click", (e) => {
  if (e.target.closest("#try-sample")) {
    invoke("sample_image")
      .then((p) => { if (p) addFiles([p]); })
      .catch((err) => console.warn("sample_image failed:", err));
    return;
  }
  // 单击瓦片 = 就地展开 Before/After（§二-2 ②）。延迟一拍再动：双击的第一次
  // 单击也会落进这里，不等等的话「放大查看」会顺手把刚要展开的面板关掉。
  const tile = e.target.closest(".file-item");
  if (tile) {
    const path = tile.dataset.path || "";
    if (tileClickTimer) clearTimeout(tileClickTimer);
    tileClickTimer = setTimeout(() => {
      tileClickTimer = null;
      void toggleTileCompare(path);
    }, 220);
    return;
  }
  if (e.target.closest(".empty-state, .add-tile")) pickFiles();
});

/**
 * 清空列表 —— Clear 按钮与 ⌘⌫ 共用这一份。
 *
 * 此前是两份内联实现，两份都只清了统计面板、没清进度条，于是「转换完 → Clear」
 * 之后右侧还挂着 `4/4 (100%)` 与旧数字，要重启应用才消失（D-121）。
 * 收口成一个函数的目的是：以后加任何结果区元素，只有一个地方要改。
 */
function clearAllFiles() {
  files = [];
  stats = null;
  retryBase = null;
  folderSkipped = false;
  syncFolderTip();
  cmpPath = null;
  inlineCompare?.hide();
  batchPaths = [];
  totalTasks = 0;
  resetBatchLedger();
  resetResultUi({
    progress: progressPorts(),
    stats: { success: statSuccess, skip: statSkip, fail: statFail, saved: statSaved },
    retryAllBtn: document.getElementById("retry-all-btn"),
  });
  const warn = document.getElementById("batch-warning");
  if (warn) warn.remove();
  renderFiles();
  updateConvertBtn();
  // 清空 = 这一批的结果作废，失败明细不能留在界面上指向已经不在列表里的文件。
  failListOpen = false;
  failListExpanded = false;
  renderFailList();
}

clearBtn.addEventListener("click", () => {
  clearAllFiles();
});

/**
 * 质量下拉：一个控件同时表达「档位 + 有损/无损」。
 *
 * "lossless" 是第四项，而不是「三颗药丸 + 一个独立开关」——后者用两套控件
 * 表达同一件事，还留下一个不可能状态（选了 60 又开无损）。无损在 WebP 里
 * 就是另一条编码路径，质量参数对它没有意义。
 */
/** 绑定分段按钮组，提供与原 <select>.value 一致的读写接口。 */
function bindSegmented(el, initial, onChange) {
  if (!el) return;
  let current = el.dataset.value || initial;
  const sync = (val) => {
    current = val;
    el.dataset.value = val;
    el.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.setAttribute("aria-pressed", String(btn.dataset.value === val));
    });
  };
  Object.defineProperty(el, "value", {
    get: () => current,
    set: (v) => sync(String(v)),
    configurable: true,
  });
  sync(current);
  el.addEventListener("click", (e) => {
    const btn = e.target.closest(".seg-btn");
    if (!btn || btn.disabled) return;
    const next = btn.dataset.value;
    if (next && next !== current) {
      sync(next);
      onChange?.(next);
    }
  });
}

bindSegmented(resizeMode, "fit");

function applyQualityMenu() {
  const v = qualityMenu.value;
  if (v === "lossless") {
    lossless = true;
    qualityValue = 80;
  } else {
    lossless = false;
    qualityValue = Math.max(10, Math.min(100, parseInt(v, 10) || 80));
  }
  updateStatusMeta();
}
bindSegmented(qualityMenu, "80", applyQualityMenu);
applyQualityMenu();

/**
 * 输出格式切换（WebP / AVIF）。
 *
 * AVIF 没有无损档（ravif 不暴露 AV1 的 lossless），也不支持动图。这两件事必须
 * 在选中它的那一刻就说清楚，而不是等转换完才发现「无损勾了等于没勾」。
 * 当前正停在「无损」档又改选 AVIF 时落到 95：用户点无损的意图是「要最好的质量」，
 * 95 是同一意图下 AVIF 能给的最接近一档。
 */
function applyOutputFormat(fmt) {
  outputFormat = fmt === "avif" ? "avif" : "webp";
  if (formatMenu && formatMenu.value !== outputFormat) formatMenu.value = outputFormat;
  try { localStorage.setItem(OUTPUT_FORMAT_KEY, outputFormat); } catch (_) {}
  const losslessBtn = qualityMenu?.querySelector('.seg-btn[data-value="lossless"]');
  let fellBackFromLossless = false;
  if (losslessBtn) {
    losslessBtn.disabled = outputFormat === "avif";
    if (outputFormat === "avif" && qualityMenu.value === "lossless") {
      qualityMenu.value = "95";
      applyQualityMenu();
      fellBackFromLossless = true;
    }
  }
  // 回落必须说出来：静默从「无损」跳到 95 会让用户以为无损仍然生效。
  if (fellBackFromLossless) showFormatNotice(t("avifLosslessNotice"));
  updateStatusMeta();
}

let formatNoticeTimer = 0;
function showFormatNotice(text) {
  if (!formatNotice) return;
  formatNotice.textContent = text;
  formatNotice.hidden = false;
  clearTimeout(formatNoticeTimer);
  formatNoticeTimer = setTimeout(() => { formatNotice.hidden = true; }, 6000);
}
bindSegmented(formatMenu, outputFormat, applyOutputFormat);
applyOutputFormat(outputFormat);

// Output dir —— 记住上次选择（localStorage），不必每次开应用重选
/* 2026-10-04 键改名：此前是 "pic2webp-output-dir"，压根不在家族命名空间里。
 * 读取处回落旧键，否则老用户升级后要重选一次输出目录。旧键不删。 */
const OUTPUT_DIR_KEY = "rocktier.output-dir";
const OUTPUT_DIR_KEY_LEGACY = "pic2webp-output-dir";

/**
 * 输出位置：底栏上的一行路径摘要，不再是只读输入框 + Browse 按钮。
 * ⌥ 点击清空回落到「与源文件同目录」，省掉一个常驻的 ✕。
 */
function applyOutputDir(dir) {
  selectedDir = dir || null;
  if (pathText) {
    pathText.textContent = dir || t("same-dir");
    pathText.title = dir || t("same-dir");
  }
  pathBtn?.classList.toggle("is-custom", !!dir);
  if (dir) localStorage.setItem(OUTPUT_DIR_KEY, dir);
  else localStorage.removeItem(OUTPUT_DIR_KEY);
  updateStatusMeta(); // 目录变了，状态栏的「存至 …」同步刷新
  updateBand(); // 带上那截输出落点也是同一件事
}

pathBtn?.addEventListener("click", async (e) => {
  if (e.altKey && selectedDir) { applyOutputDir(null); return; }
  try {
    const dir = await open({ directory: true, title: t("select-output-dir") });
    if (dir) applyOutputDir(dir);
  } catch (err) {
    console.log("Dialog not available:", err);
  }
});

convertBtn.addEventListener("click", () => {
  if (isConverting) {
    // 防连点：第二次点击不再 invoke，也不改状态（2026-12-01）。
    if (cancelRequested) return;
    cancelRequested = true;
    updateConvertBtn(); // 立刻把文字切成「正在取消…」
    // latch：取消若赶在后端清零之前，startConvert 在 await 之后补发
    cancelPending = true;
    // 批次被取消：目录行不能按「跑完了」结账（见 finalizeFolderRows）
    batchCancelled = true;
    invoke("cancel_convert").catch((e) => console.warn("Cancel failed:", e));
  } else {
    startConvert();
  }
});

// P1-5: Retry all failed button
const retryAllBtn = document.getElementById("retry-all-btn");
if (retryAllBtn) {
  retryAllBtn.addEventListener("click", retryAllFailed);
}
document.getElementById("export-failed-btn")
  ?.addEventListener("click", exportFailedList);

/* 打开输出目录。用 open_dir 而不是 reveal：reveal 是把条目在父目录里选中，
   对一个文件夹用它，用户会落在上一层 —— 与按钮上写的「打开」相反。 */
openOutDirBtn?.addEventListener("click", () => {
  const dir = openOutDirBtn.dataset.dir;
  if (!dir) return;
  invoke("open_dir", { path: dir }).catch((e) => console.warn("open_dir failed:", e));
});

function pictureHtmlFor(f) {
  const name = String(f.outputPath || "").split(/[/\\]/).pop() || "";
  if (!name) return "";
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "webp";
  const mime = ext === "avif" ? "image/avif" : "image/webp";
  const safeStem = esc(stem);
  const safeName = esc(name);
  if (lastResponsive) {
    return `<picture>\n  <source type="${mime}" srcset="${safeStem}-800w.${ext} 800w, ${safeStem}-1200w.${ext} 1200w" sizes="(max-width: 800px) 100vw, 1200px">\n  <img src="${safeName}" alt="" loading="lazy" decoding="async">\n</picture>`;
  }
  return `<picture>\n  <img src="${safeName}" alt="" loading="lazy" decoding="async">\n</picture>`;
}

async function copyPictureHtml() {
  const done = files.filter((f) => f.outputPath);
  if (done.length === 0) { showFormatNotice(t("copy-picture-none")); return; }
  const html = done.map(pictureHtmlFor).filter(Boolean).join("\n");
  let ok = false;
  try { await navigator.clipboard.writeText(html); ok = true; } catch (_) {}
  if (!ok) {
    const ta = document.createElement("textarea");
    ta.value = html; ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand("copy"); } catch (_) {}
    ta.remove();
  }
  showFormatNotice(ok ? t("copy-picture-done", { n: done.length }) : t("copy-failed"));
}
copyPictureBtn?.addEventListener("click", () => { void copyPictureHtml(); });


document.getElementById("fail-toggle")?.addEventListener("click", () => {
  failListOpen = !failListOpen;
  renderFailList();
});

document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  // 激活对话框打开时不触发全局转换快捷键（输入框自身的 Enter 走激活流程）
  if (isLicenseDialogOpen()) return;
  const tag = e.target.tagName;
  // 排除表单元素与按钮：按钮自带 Enter 激活，全局再触发一次会双重开始转换
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON") return;
  if (convertBtn && !convertBtn.disabled) startConvert();
});

// Keyboard shortcuts
document.addEventListener("keydown", (e) => {
  const tag = e.target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  
  // Cmd+Backspace clear all files
  if ((e.metaKey || e.ctrlKey) && e.key === "Backspace") {
    if (files.length > 0) clearAllFiles();
  }
});

// ─── Tauri event listeners ──────────────────────────────────────────

async function setupListeners() {
  // P0-2: Close window confirmation during conversion
  await listen("confirm-close", async () => {
    const yes = await ask(t("confirm-close"), { title: "Pic2WebP", kind: "warning" });
    if (yes) {
      await invoke("force_close").catch((e) => console.warn("force_close failed:", e));
    }
  });

  await listen("convert-progress", (event) => {
    const p = event.payload;
    updateFileProgress(p.file, p.status, p.message, p.saved_bytes, p.saved_pct, p.output_path);
  });

  await listen("convert-stats", (event) => {
    updateStats(event.payload);
  });

  await listen("convert-done", (event) => {
    isConverting = false;
    /* 耗时只认本轮：runStartedAt 为 0 说明本轮是从中途接上的（不该发生），
       给 0 而不是拿「上次开跑到此刻」编一个数。 */
    lastRunMs = runStartedAt ? Math.max(0, performance.now() - runStartedAt) : null;
    runStartedAt = 0;
  for (const f of files) {
    // 取消时后端不再为被中断的文件补发状态，否则会永久卡在"转换中"
    if (f.status === "converting") f.status = "pending";
    if (f.status === "pending") {
        f.message = "";
        f.savedBytes = 0;
        f.savedPct = 0;
      }
    }
    // 目录行落账：它自己收不到事件，状态由展开出来的文件推导。
    // 不落账它就永远停在「待转换」——摘要与状态栏都会说假话。
    finalizeFolderRows();
    renderFiles();
    updateStats(event.payload);
    if (event.payload && event.payload.success_count > 0) requestReviewOnce();
    updateConvertBtn();
    // P1-5: Show retry-all button if there are failed files
    const retryAllBtn = document.getElementById("retry-all-btn");
    if (retryAllBtn) {
      retryAllBtn.hidden = (event.payload.fail_count === 0);
    }
    const exportFailedBtn = document.getElementById("export-failed-btn");
    if (exportFailedBtn) {
      exportFailedBtn.hidden = (event.payload.fail_count === 0);
    }
    // R3：失败明细与两个按钮同显同隐，且在批次落定时就备好内容 ——
    // 用户点开的那一刻不该再等一次渲染。
    renderFailList();
    // 结果面板脉冲只在真有成功产物时触发：一批全失败还庆祝会误导用户（2026-12-01）。
    // 用事件负载的真实字段 success_count / saved（不是 ok_count），
    // saved > 0 还顺带挡住「成功但体积没降」的空欢喜。
    if (inspector && event.payload.success_count > 0 && event.payload.saved > 0) {
      inspector.classList.add("pulse");
      setTimeout(() => inspector.classList.remove("pulse"), 1000);
    }
    // 红点收束：从呼吸回到常亮，一次 480ms，不是硬切
    settleDot();
    // 批次已经落定：进度条必须当场收起。此前这里只把 isConverting 置 false，
    // 没人再调 updateProgress()，于是 `4/4 (100%)` 一直挂到下次转换（D-121）。
    updateProgress();
    setDockProgress(null);
    updateRunResult();
  });
}

// ── 主题：light ⇄ dark 两态切换（2026-11-15 用户令：全家族取消「跟随系统」）──
// 存储键沿用既有的 "rocktier.theme"：改键会让老用户的主题偏好丢失，不换键。
const THEME_KEY = "rocktier.theme";
if (themeToggle) {
  const lightMq = window.matchMedia("(prefers-color-scheme: light)");

  function systemTheme() {
    return lightMq.matches ? "light" : "dark";
  }

  function readMode() {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "light" || saved === "dark") return saved;
    if (saved === "auto") {
      // 旧「跟随系统」用户：按读取当时的系统值一次性落定并持久化，此后不跟随。
      const resolved = systemTheme();
      try { localStorage.setItem(THEME_KEY, resolved); } catch (e) {}
      return resolved;
    }
    // 从没选过：深色（家族基线；2026-11-15 起不再跟随系统）
    return "dark";
  }

  function syncButton(mode) {
    themeToggle.dataset.mode = mode;
    const label = t(`theme-mode-${mode}`);
    themeToggle.title = `${t("themeBtn")} · ${label}`;
    themeToggle.setAttribute("aria-label", `${t("themeBtn")}: ${label}`);
  }

  function applyTheme(mode) {
    document.documentElement.setAttribute("data-theme", mode);
    syncButton(mode);
  }

  applyTheme(readMode());

  // 「跟随系统」已取消：不再监听系统外观变化，light/dark 都是明确选择。

  themeToggle.addEventListener("click", () => {
    const next = readMode() === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch (e) {
      // 隐私模式：本次会话仍然生效
    }
    applyTheme(next);
  });

  // 语言切换（2026-11-24 新增工具栏入口，此前只有原生菜单）。
  // toggleLang 内部会 applyLang()：刷新所有 data-i18n / data-i18n-aria 并派发
  // lang-changed，本文件末尾那个监听器据此重渲染动态文本 —— 按钮无需自己画。
  // 菜单必须一起重建，否则工具栏是英文、菜单还是中文。
  langToggle?.addEventListener("click", () => {
    const next = toggleLang();
    if (isTauri()) invoke("build_menu", { lang: next }).catch(() => {});
  });

  // 语言切换后重算 title / aria-label
  window.addEventListener("lang-changed", () => syncButton(readMode()));
}

// 选择文件夹（部分平台拖不进目录，给一个显式入口）
const folderBtn = document.getElementById("folder-btn");
if (folderBtn) {
  folderBtn.addEventListener("click", async () => {
    try {
      const dir = await open({ directory: true, title: t("select-folder") });
      if (dir) await addFiles([dir]);
    } catch (e) {
      console.warn("Folder dialog not available:", e);
    }
  });
}

// ─── Family-standard menu ───────────────────────────────────────────
const menuActions = {
  open: () => dropzone.click(),
  clear: () => clearBtn.click(),
  theme: () => themeToggle.click(),
  website: () => openUrl("https://rocktier.com/pic2webp.html").catch(() => {}),
  // 此前菜单项被创建但 menuActions 无分支 → 点了完全无反应（家族审查发现）。
  feedback: () => openUrl("mailto:hello@rocktier.com?subject=Rocktier%20Pic2WebP%20Feedback").catch(() => {}),
  "check-updates": () => runUpdateCheck(),
};

if (isTauri()) {
  listen("menu-action", (e) => menuActions[e.payload]?.()).catch(() => {});
  // 菜单在 initLang() 之后构建，语言才与系统一致（见 init()）
}

// ─── 检查器 / ⋯ 菜单 / Dock 进度 ────────────────────────────────────

/**
 * 检查器开合。默认收起：主界面只留质量、网格、主操作三样，
 * 尺寸这类「当前这批的属性」按需展开（⌥⌘I）。
 */
function setInspector(open) {
  if (!inspector) return;
  inspector.hidden = !open;
  inspectorBtn?.setAttribute("aria-pressed", String(open));
  try { localStorage.setItem("rocktier.inspector", open ? "1" : "0"); } catch (_) {}
}
inspectorBtn?.addEventListener("click", () => setInspector(inspector.hidden));

/**
 * ⋯ 菜单：放不进主界面、又不该消失的动作。
 *
 * 这里只放三类：破坏性的（清空、删源）、一次性的上下文开关（包含子文件夹）、
 * 以及低频入口（检查更新）。⚠️ 删源每次开启都要用户亲手确认，不做「记住了」——
 * 静默生效的全局开关，惩罚的是记性而不是操作。
 */
function closeMoreMenu() {
  const m = document.getElementById("more-menu");
  if (m) m.remove();
  document.removeEventListener("pointerdown", onMoreMenuOutside, true);
  document.removeEventListener("mousedown", onMoreMenuOutside, true);
  document.removeEventListener("keydown", onMoreMenuKey, true);
  window.removeEventListener("blur", closeMoreMenu);
}
function onMoreMenuOutside(e) {
  const target = e.target;
  if (!(target instanceof Element) || (!target.closest("#more-menu") && !target.closest("#more-btn"))) {
    closeMoreMenu();
  }
}
function onMoreMenuKey(e) {
  if (e.key === "Escape") { e.preventDefault(); closeMoreMenu(); }
}

function openMoreMenu() {
  if (document.getElementById("more-menu")) { closeMoreMenu(); return; }
  const menu = document.createElement("div");
  menu.id = "more-menu";
  menu.className = "popup-menu";
  menu.setAttribute("role", "menu");

  const item = (label, opts = {}) => {
    const b = document.createElement("button");
    b.className = "popup-item" + (opts.danger ? " danger" : "");
    b.setAttribute("role", "menuitem");
    b.textContent = label;
    if (opts.checked !== undefined && opts.checked) {
      const tick = document.createElement("span");
      tick.className = "tick";
      tick.textContent = "✓";
      b.prepend(tick);
    }
    b.addEventListener("click", () => { closeMoreMenu(); opts.run?.(); });
    return b;
  };

  menu.append(
    item(t("mi-clear-all"), { run: () => clearAllFiles() }),
    item(t("mi-include-subfolders"), {
      checked: recursiveWanted,
      run: () => { recursiveWanted = !recursiveWanted; if (recursiveWanted) folderSkipped = false; syncFolderTip(); updateStatusMeta(); },
    }),
    item(t("mi-remove-originals"), {
      checked: deleteSourceWanted,
      danger: true,
      run: () => { deleteSourceWanted = !deleteSourceWanted; },
    }),
    item(t("mi-format-webp"), {
      checked: outputFormat === "webp",
      run: () => applyOutputFormat("webp"),
    }),
    item(t("mi-format-avif"), {
      checked: outputFormat === "avif",
      run: () => applyOutputFormat("avif"),
    }),
  );
  const sep = document.createElement("div");
  sep.className = "popup-sep";
  /* MAS 版不提供应用外更新检查（2.4.5(vii)），也不该留一个点了没结果的按钮；
     同一位置改为显式购买入口，让 App 审核和用户都能直接找到内购。 */
  const masChannel = getLicenseInfo()?.channel === "mas";
  menu.append(
    sep,
    masChannel
      ? item(t("license.buy"), { run: () => openLicenseDialog() })
      : item(t("update.check"), { run: () => runUpdateCheck() }),
  );

  document.body.appendChild(menu);
  const r = moreBtn.getBoundingClientRect();
  menu.style.top = `${Math.round(r.bottom + 6)}px`;
  menu.style.left = `${Math.round(Math.max(8, r.right - 200))}px`;

  document.addEventListener("pointerdown", onMoreMenuOutside, true);
  document.addEventListener("mousedown", onMoreMenuOutside, true);
  document.addEventListener("keydown", onMoreMenuKey, true);
  window.addEventListener("blur", closeMoreMenu);
}
moreBtn?.addEventListener("click", openMoreMenu);

/**
 * Dock 图标下的进度条 —— 红点在窗口被遮住、最小化时什么都说明不了，
 * 「正在干活」这件事得由系统层接着讲。Tauri 原生能力，不引入新控件。
 * 权限缺失时静默降级（capabilities 里已补 core:window:allow-set-progress-bar）。
 */
let dockWindow = null;
async function setDockProgress(percent) {
  if (!isTauri()) return;
  try {
    if (!dockWindow) {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      dockWindow = getCurrentWindow();
    }
    await dockWindow.setProgressBar(
      percent === null ? { status: "none" } : { progress: Math.round(percent) }
    );
  } catch (_) {
    // 旧版 Tauri / 无该权限：不影响转换主流程
  }
}

// ─── Init ────────────────────────────────────────────────────────────

async function init() {
  initLang();
  // 语言已就绪（跟随系统）：此刻构建菜单才能用上同一门语言
  if (isTauri()) invoke("build_menu", { lang: getLang() }).catch(() => {});

  // 检查器默认收起：主界面只留质量、网格、主操作；上次开着的就还是开着
  setInspector(localStorage.getItem("rocktier.inspector") === "1");

  // 恢复上次的输出目录（目录后来被删掉也没关系：后端 create_dir_all 会建回来）
  const savedOutputDir = localStorage.getItem(OUTPUT_DIR_KEY) ?? localStorage.getItem(OUTPUT_DIR_KEY_LEGACY);
  applyOutputDir(savedOutputDir);
  if (!savedOutputDir && isTauri()) {
    // 商店版（macOS 沙箱）写不回源目录，改用 ~/Pictures/Rocktier Pic2WebP；
    // 直链版与 Windows 商店包返回 null，保持「与源文件同目录」。
    invoke("store_default_output_dir").then((dir) => {
      if (dir && !selectedDir) applyOutputDir(dir);
    }).catch(() => {});
  }

  // First render so the empty-state guide toggle gets its click listener bound
  renderFiles();
  syncFolderTip();

  // Re-render on language change (for dynamic content not covered by applyLang)
  window.addEventListener("lang-changed", () => {
    renderFiles();
    updateConvertBtn();
    // 耗时是算出来的字符串（「1.8 秒」/「1.8 s」），data-i18n 管不到它。
    updateRunResult();
    // 按钮 tooltip 同样是 JS 写的，切语言要重刷。
    syncFolderTip();
    // 底栏输出路径与状态摘要都是 JS 写入的，data-i18n 刷不到：切语言时
    // 手动重刷，否则中文界面会残留 "Same as source"。
    if (pathText) {
      const label = selectedDir || t("same-dir");
      pathText.textContent = label;
      pathText.title = label;
    }
    updateStatusMeta();
  });

  updateConvertBtn();

  if (!isTauri()) return;

  await setupListeners();

  // 空格预览：读的是实时 files 数组，不是渲染时快照
  initQuickLook({ getPaths: () => files.map((f) => f.path) });
  // 分屏对比：双击产物入口，读实时 files 数组里的 outputPath
  const compare = initCompare({ getFile: (p) => files.find((f) => f.path === p) });
  inlineCompare = compare.inline;
  document.getElementById("file-list")?.addEventListener("dblclick", (e) => {
    const item = e.target.closest(".file-item");
    if (!item) return;
    if (tileClickTimer) { clearTimeout(tileClickTimer); tileClickTimer = null; }
    const path = item.dataset.path || "";
    void showTileCompare(path);
    compare.open(path);
  });

  // 授权（家族 L6）：启动拉状态更新胶囊；订阅 license-expired 开激活对话框
  initLicense();

  await listen("convert-total", (event) => {
    totalTasks = Number(event.payload) || 0;
  });

  await listen("tauri://drag-drop", async (event) => {
    gridArea?.classList.remove("dragover");
    const raw = event.payload.paths || [];
    const paths = raw.map((p) => (typeof p === "string" ? p : p && p.path)).filter(Boolean);
    if (paths.length > 0) await addFiles(paths);
  });

  // 拖拽悬停：整个窗口都是投放区，所以整块网格给反馈，不再只亮一个角
  await listen("tauri://drag-enter", () => gridArea?.classList.add("dragover"));
  await listen("tauri://drag-leave", () => gridArea?.classList.remove("dragover"));

  // 剪贴板粘贴截图（Cmd/Ctrl+V）：写缓存后进入同一转换队列并直接开转。
  window.addEventListener("paste", async (e) => {
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) {
      return;
    }
    const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
    const imgItem = items.find((it) => it.kind === "file" && /^image\/(png|jpeg|jpg)$/i.test(it.type));
    if (!imgItem) return;
    e.preventDefault();
    const file = imgItem.getAsFile();
    if (!file) { showFormatNotice(t("paste-failed")); return; }
    const ext = /jpe?g/i.test(file.type) ? "jpg" : "png";
    try {
      const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
      const stagedPath = await invoke("stage_clipboard_image", { bytes, ext });
      if (stagedPath) {
        await addFiles([stagedPath]);
        showFormatNotice(t("paste-added"));
        if (!isConverting) void startConvert();
      }
    } catch (_) {
      showFormatNotice(t("paste-failed"));
    }
  });

  // 文件关联（双击 / 「打开方式」）：冷启动路径经 initial_file 拉取，热启动由
  // Rust 的 open-file 事件送达。addFiles 是拖放/选择框共用的装载入口
  // （自带同路径去重与扩展名过滤），复用即可。
  invoke("initial_file").then((p) => {
    if (p) addFiles([p]);
  }).catch(() => {});
  await listen("open-file", (event) => {
    const p = event.payload;
    if (p) addFiles([p]);
  });
}

init();
