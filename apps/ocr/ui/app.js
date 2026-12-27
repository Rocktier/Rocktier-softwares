/* 语言访问已统一到 ui/i18n.js 的 t(path, vars)（2026-11-19，与 PDF 仓同构） */
/* 语言访问已统一到 ui/i18n.js 的 t(path, vars)（2026-11-19，与 PDF 仓同构） */
/* 语言访问已统一到 ui/i18n.js 的 t(path, vars)（2026-11-19，与 PDF 仓同构） */
// Rocktier OCR 前端：拖拽选文件，调用后端命令，订阅进度事件。
//
// 拖拽路径只在 Tauri 的 webview 拖拽事件里才是真实路径 —— 浏览器自己的
// dataTransfer 给的是披着假路径的 File 对象，所以以 onDragDropEvent 为准，
// 另外两个入口只作兜底。
//
// 界面只有一个状态源 ui.phase：顶栏、主区、状态栏的字都从它推出来，语言切换
// 后整屏重绘，不会留下「切了语言还停在上一种语言的进度句」。
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { open, save } = window.__TAURI__.dialog;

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

const el = (id) => document.getElementById(id);
let inputPath = null;
let running = false;
// 转换完成的文档。识别只做一次，三个产物都从它出。
let job = null;
// 真实落盘路径：只有导出成功后才存在，界面上不预填、不猜。
let outPath = null;
/* 本轮识别耗时（毫秒）。null = 还没跑过；0 是合法值，不能当哨兵。 */
let lastRunMs = null;
/* 呼吸灯「完成档」的 3s 常亮定时器（见 render()）。 */
let lampSettleTimer = null;
/* 图文校对的行列表与当前选中行。数据来自 ocr_blocks，不是重新识别。 */
let proofLines = [];
let proofSelected = null;
// 校对面板里改过、还没写回后端的行：key = "页:行"，value = 新文本。
// 攒着不立刻发：导出前一次 flush，中途反悔还能接着改。
const proofEdits = new Map();

// phase: idle（未选文件）| ready（已选）| running | done | cancelled | failed
const ui = { phase: "idle", page: 0, total: 0, error: "" };

const SUPPORTED = [".pdf", ".png", ".jpg", ".jpeg"];
function isSupported(name) {
  return SUPPORTED.some((ext) => name.toLowerCase().endsWith(ext));
}

function baseName(p) {
  return (p || "").split(/[\\/]/).pop() || p || "";
}

/* 父目录名。界面只显它而不显整条绝对路径 —— 完整路径带用户名，既不该占首屏，
   也是 UI 减法清单 P0-a 要堵的泄漏口。取不到目录段时返回空串，让 span 自然为空。 */
function parentName(p) {
  const parts = (p || "").split(/[\\/]/).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}

/* 识别耗时。三位有效数字：这本 PDF 花 8.2 秒还是 8.24 秒，对用户没区别。 */
function fmtDuration(ms) {
  if (ms === null || ms === undefined || !isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return Math.max(1, Math.round(ms)) + (getLang() === "zh" ? " 毫秒" : " ms");
  var sec = ms / 1000;
  if (sec < 60) return sec.toFixed(1) + (getLang() === "zh" ? " 秒" : " s");
  var m = Math.floor(sec / 60);
  var rest = Math.round(sec - m * 60);
  return getLang() === "zh" ? m + " 分 " + rest + " 秒" : m + " min " + rest + " s";
}

// invoke 的 Err 可能是字符串、Error 实例或序列化对象；对对象直接拼接只会
// 得到 "[object Object]"（真实事故：导出 PDF 失败时用户日志里只剩这行）。
function errMsg(e) {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return (e && e.message) || String(e);
}

/**
 * 把后端错误串归到四类之一，保留原文。
 *
 * 为什么不在 Rust 侧改：那些串已经被日志、工单和用户截图引用过，改字等于
 * 让人对不上旧记录。前端加一层分类前缀，「换文件」「等引擎」「续许可」
 * 三种完全不同的下一步才有区分度 —— 这正是 R3 对 OCR 的要求。
 */
function classifyError(msg) {
  const s = String(msg || "");
  if (/LICENSE_|licen[cs]e/i.test(s)) return t("errLicense") + s;
  if (/无法打开图片|无法识别图片格式|无法读取图片尺寸|image::|corrupt|decode/i.test(s)) {
    return t("errDamaged") + s;
  }
  if (/pdfium|model|tessdata|pipeline|engine|初始化|未就绪/i.test(s)) return t("errEngine") + s;
  return t("errOther") + s;
}

function log(msg) {
  el("log-wrap").hidden = false;
  const box = el("log");
  box.textContent += msg + "\n";
  box.scrollTop = box.scrollHeight;
}

// 菜单动作被守卫拦下时给用户一句即时反馈。日志折叠区不进主视线，
// 状态栏又会被 render() 重绘覆盖，所以单独用固定浮层，不复用那两处。
let toastTimer = null;
let toastExitTimer = null;
/* 退场时长：与 --dur-exit 同值（200ms）。两段式关闭 —— 先挂 .leaving 播完
   淡出，再真正 hidden；直接 hidden 只会「啪」一下消失（R7）。 */
const TOAST_EXIT_MS = 200;
function showToast(msg) {
  const box = el("toast");
  box.textContent = msg;
  box.hidden = false;
  box.classList.remove("leaving");
  if (toastTimer) clearTimeout(toastTimer);
  if (toastExitTimer) clearTimeout(toastExitTimer);
  toastTimer = setTimeout(() => {
    box.classList.add("leaving");
    toastExitTimer = setTimeout(() => {
      box.hidden = true;
      box.textContent = "";
      box.classList.remove("leaving");
      toastExitTimer = null;
    }, TOAST_EXIT_MS);
    toastTimer = null;
  }, 2600);
}

// ── 状态栏文字：进行中说进度，结束说结果，失败说原因 ───────────────────
function statusText() {
    switch (ui.phase) {
    case "running":
      // 后端只在有真实页号时才发页事件；preparing 阶段没有页号就不编。
      return ui.total && ui.page ? t("statusProgress", { p: ui.page, t: ui.total }) : t("preparing");
    case "done":
      if (!job) return t("statusDone");
      return job.already_searchable ? t("statusAlready") : t("statusSummary", job);
    case "failed":
      return t("failed") + ui.error;
    case "cancelled":
      return t("statusCancelled");
    case "ready":
      return t("statusReady");
    default:
      return t("statusIdle");
  }
}

// ── 整屏重绘（同时是语言切换后的重绘入口）──────────────────────────────
function render() {
    const isRunning = ui.phase === "running";
  const canExport = !isRunning && !!job;

  // 语言切换后校对的说明与「待查」徽标也要跟着重渲染；
  // 只有已经展开过的面板才动，没结果时保持隐藏。
  if (!el("proofread").hidden) {
    el("proofread-hint").textContent = `${t("proofreadHint")} ${t("proofreadEditHint")}`;
    renderProofread();
  }

  const status = el("status");
  status.textContent = statusText();
  status.title = status.textContent;

  // 唯一抬头呼吸灯（规范 v2 §5.1）：识别中快呼吸，结束那一拍常亮 3s 再回空闲。
  // 状态文案始终在场 —— 灯只是工作态的指示，不单独编码任何状态。
  const lamp = el("live");
  if (isRunning) {
    if (lampSettleTimer) {
      clearTimeout(lampSettleTimer);
      lampSettleTimer = null;
    }
    lamp.dataset.state = "busy";
  } else if (lamp.dataset.state === "busy") {
    lamp.dataset.state = "done";
    lampSettleTimer = setTimeout(() => {
      lamp.dataset.state = "idle";
      lampSettleTimer = null;
    }, 3000);
  }
  // 已经选好文件后就不该再劝「选择文件」：那块位置这时候属于文件名。
  const dropCta = document.querySelector(".drop-cta");
  if (dropCta) dropCta.hidden = !!inputPath;
  el("bar-wrap").hidden = !isRunning;
  const pct = isRunning ? (ui.total ? Math.min((ui.page / ui.total) * 100, 99) : 0) : 0;
  el("bar").style.width = `${pct.toFixed(1)}%`;

  el("cancel").disabled = !isRunning;
  el("go").disabled = isRunning || !inputPath;
  el("pick").disabled = isRunning;
  el("pdf").disabled = !canExport;
  el("docx").disabled = !canExport;
  el("txt").disabled = !canExport;
  el("copy").disabled = !canExport;

  el("pick-label").textContent = inputPath ? t("changeFile") : t("pickFile");
  el("pick").title = inputPath ? t("changeFile") : t("pickFile");

  // 结果摘要：只在真有识别结果时出现，计数全部来自 ocr_process 返回值
  el("result").hidden = !job;
  if (job) {
    el("result-file").textContent = baseName(inputPath);
    /* 不把完整路径塞进 title：悬停提示同样会泄露用户名与盘符。 */
    el("result-file").title = "";
    el("stat-total").textContent = job.pages_total;
    el("stat-ocr").textContent = job.pages_ocr;
    el("stat-skip").textContent = job.pages_skipped;
    el("stat-lines").textContent = job.lines;
    const elapsedWrap = el("stat-elapsed-wrap");
    elapsedWrap.hidden = lastRunMs === null;
    if (lastRunMs !== null) el("stat-elapsed").textContent = fmtDuration(lastRunMs);

    el("done").innerHTML = job.already_searchable
      ? t("already")
      : job.kind === "image"
        ? t("imageDone", job)
        : t("recognised", job);

    const out = el("out-path");
    /* 「在 Finder 中显示」跟着 outPath 同显同隐：没有产物时它无事可做。 */
    const revealBtn = el("reveal-out");
    revealBtn.hidden = !outPath;
    if (outPath) {
      /* 只显文件名：完整导出路径带用户名与盘符，不该出现在结果区；
         定位交给旁边的「在 Finder 中显示」。 */
      out.textContent = baseName(outPath);
      out.removeAttribute("title");
      out.removeAttribute("data-state");
    } else {
      out.textContent = t("outputPending");
      out.removeAttribute("title");
      out.setAttribute("data-state", "empty");
    }
  }

  syncPrepUi();
}

// ── 图文校对（roadmap P0）───────────────────────────────────────────────
// blocks 是识别时已经算好的数据，没有重新识别也没有额外写盘。
// 图片输入才有左图：PDF 的页面位图要另走 PDFium 渲染，那一层不在这次范围内，
// 所以 PDF 只列文本行，并在说明里讲清楚 —— 不摆一块空画板假冒联动。

async function loadProofread() {
  const section = el("proofread");
  section.hidden = true;
  proofLines = [];
  proofSelected = null;
  proofEdits.clear();
  if (!job) return;
  try {
    const pages = await invoke("ocr_blocks");
    proofLines = globalThis.FamilyProofread.flattenBlocks(pages);
    if (!proofLines.length) return;
    section.hidden = false;
    el("proofread-hint").textContent = `${t("proofreadHint")} ${t("proofreadEditHint")}`;
    const note = `${proofLines.length} ${t("proofreadLines")}`;
    const stage = el("proofread-stage");
    if (job.kind === "image" && inputPath) {
      // 原图走后端读成 data URL。asset 协议的地址在正式包里加载不出来
      // （未启用 assetProtocol），换来的是左侧只有 `?` 破图、点击行定位全废。
      try {
        el("proofread-img").src = await invoke("ocr_source_image", { input: inputPath });
        el("proofread-note").textContent = note;
      } catch (err) {
        el("proofread-img").removeAttribute("src");
        el("proofread-note").textContent = note + " · " + errMsg(err);
      }
      stage.hidden = false;
    } else {
      stage.hidden = true;
      el("proofread-note").textContent = note + " · " + t("proofreadImageOnly");
    }
    renderProofread();
  } catch (err) {
    // 校对是增益层：拿不到 blocks 不该把已经成功的结果标成失败。
    log(t("proofreadEmpty") + " " + errMsg(err));
  }
}

function renderProofread() {
  const ul = el("proofread-lines");
  ul.replaceChildren();
  for (const line of proofLines) {
    const li = document.createElement("li");
    li.dataset.tier = line.tier;
    li.dataset.key = line.key;
    li.setAttribute("aria-current", String(proofSelected === line.key));
    if (proofEdits.has(line.key)) li.dataset.edited = "1";
    // 就地改一行是这款工具欠的那一步：识别错一个字不该整篇重跑。
    // 用 <input> 而不是 contenteditable —— 单行、粘不进富文本、系统撤销原生可用。
    const text = document.createElement("input");
    text.className = "proofread-input";
    text.type = "text";
    text.value = proofEdits.has(line.key) ? proofEdits.get(line.key) : line.text;
    text.setAttribute("aria-label", t("proofreadEditAria"));
    text.addEventListener("focus", () => selectProofLine(line.key));
    text.addEventListener("input", () => {
      const v = text.value;
      if (v === line.text) proofEdits.delete(line.key);
      else proofEdits.set(line.key, v);
      if (proofEdits.has(line.key)) li.dataset.edited = "1";
      else delete li.dataset.edited;
      markProofEdited();
    });
    const pct = Math.round(line.score * 100);
    const badge = document.createElement("span");
    badge.className = "proofread-tier";
    badge.textContent = line.tier === "good" ? `${pct}%` : `${t("proofreadCheck")} ${pct}%`;
    li.append(text, badge);
    // 点行的任意处都能定位；输入框自己那一下由 focus 接管。
    li.addEventListener("click", () => selectProofLine(line.key));
    ul.appendChild(li);
  }
  markProofEdited();
  updateProofBox();
}

/* 选行只翻标记，不重建列表：重建会把正在输入的那一格连光标一起换掉。 */
function selectProofLine(key) {
  if (proofSelected === key) return;
  proofSelected = key;
  for (const node of el("proofread-lines").children) {
    node.setAttribute("aria-current", String(node.dataset.key === key));
  }
  updateProofBox();
}

function markProofEdited() {
  const box = el("proofread-edited");
  if (!box) return;
  box.hidden = proofEdits.size === 0;
  if (proofEdits.size) box.textContent = t("proofreadEdited", { n: proofEdits.size });
}

/* 导出前把改动落到后端那份 Job：TXT／Word／可搜索 PDF 全从它出，写一次三条路
   同时生效。写失败就中止导出 —— 交付一个「你以为改过」的原件比不交付更糟。 */
async function flushProofEdits() {
  if (proofEdits.size === 0) return 0;
  const edits = [...proofEdits.entries()].map(([key, text]) => {
    const [page, index] = key.split(":").map(Number);
    return { page, index, text };
  });
  const applied = await invoke("ocr_apply_edits", { edits });
  proofEdits.clear();
  for (const node of el("proofread-lines").children) delete node.dataset.edited;
  markProofEdited();
  if (applied) log(t("proofApplied", { n: applied }));
  return applied;
}

function updateProofBox() {
  const box = el("proofread-box");
  const img = el("proofread-img");
  const line = proofLines.find((l) => l.key === proofSelected);
  if (!line || !line.box.length || !img.naturalWidth || el("proofread-stage").hidden) {
    box.hidden = true;
    return;
  }
  const r = globalThis.FamilyProofread.boxRect(line.box, img.naturalWidth, img.naturalHeight);
  if (!r) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.style.left = `${r.left}%`;
  box.style.top = `${r.top}%`;
  box.style.width = `${r.width}%`;
  box.style.height = `${r.height}%`;
}

// ── 识别前处理（拉直 / 去摩尔纹 / 增强）────────────────────────────────
// 默认全关：好的扫描件不需要任何处理，而误开的代价（重采样让字变糊）比不开更大。
// 勾选记在本机，下次打开沿用上次的选择。
const PREP_KEY = "rocktier.ocr.prep";
const PREP_BOXES = { rectify: "prep-rectify", demoire: "prep-demoire", enhance: "prep-enhance" };
// 最近一次的处理结果（预览或识别），语言切换后要按新语言重绘这句话
let lastPrep = null;

function isPdfPath(p) {
  return /\.pdf$/i.test(p || "");
}

function prepOpts() {
  const o = { rectify: false, demoire: false, enhance: false };
  for (const k of Object.keys(PREP_BOXES)) o[k] = !!el(PREP_BOXES[k]).checked;
  // PDF 页保持原页面几何：拉直会把文字层坐标弄歪。后端也会强制关掉，
  // 界面必须同步关掉 —— 两套说法只会让用户以为开了却没生效。
  if (isPdfPath(inputPath)) o.rectify = false;
  return o;
}

function prepRectifyOn() {
  return !!el("prep-rectify").checked && !isPdfPath(inputPath);
}

function savePrep() {
  try {
    localStorage.setItem(PREP_KEY, JSON.stringify({
      rectify: !!el("prep-rectify").checked,
      demoire: !!el("prep-demoire").checked,
      enhance: !!el("prep-enhance").checked,
    }));
  } catch (e) { /* 隐私模式写不进去，不影响本次使用 */ }
}

function loadPrep() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(PREP_KEY) || "{}") || {}; } catch (e) { saved = {}; }
  for (const k of Object.keys(PREP_BOXES)) el(PREP_BOXES[k]).checked = !!saved[k];
}

function prepReportText(r) {
  if (!r) return "";
  if (r.perspective) return t("prepPerspective");
  const deg = Number(r.angle_deg) || 0;
  if (Math.abs(deg) >= 0.3) return t("prepStraightened", { deg: deg.toFixed(1) });
  return t("prepNoChange");
}

function showPrepReport(r) {
  lastPrep = r || null;
  el("prep-report").textContent = lastPrep ? prepReportText(lastPrep) : "";
}

function clearPrepPreview() {
  const shot = el("prep-shot");
  shot.hidden = true;
  shot.removeAttribute("src");
  showPrepReport(null);
}

// 禁用态每帧都从 inputPath / running 推出来，不另记一份状态。
function syncPrepUi() {
  const pdf = isPdfPath(inputPath);
  // 识别进行中三个开关一起锁：选项是在点「识别」那一刻读走的，中途可点会让人
  // 以为改动生效了 —— 实际上没有。
  for (const id of Object.values(PREP_BOXES)) el(id).disabled = running;
  el("prep-rectify").disabled = running || pdf;
  el("prep-rectify-row").dataset.disabled = pdf ? "true" : "false";
  el("prep-rectify-row").title = pdf ? t("prepPdfNote") : "";
  el("prep-pdf-note").hidden = !pdf;
  el("prep-preview").disabled = !inputPath || running;
}

loadPrep();
for (const id of Object.values(PREP_BOXES)) {
  el(id).addEventListener("change", () => {
    savePrep();
    // 勾选一变，上一张预览就过期了 —— 留着会让用户对着旧效果做决定。
    clearPrepPreview();
  });
}

el("prep-preview").addEventListener("click", async () => {
  if (!inputPath || running) return;
  const btn = el("prep-preview");
  btn.disabled = true;
  el("prep-report").textContent = t("prepPreviewing");
  try {
    const r = await invoke("ocr_preprocess_preview", { input: inputPath, preprocess: prepOpts() });
    const shot = el("prep-shot");
    shot.src = r.data_url;
    shot.hidden = false;
    showPrepReport(r);
  } catch (err) {
    lastPrep = null;
    el("prep-report").textContent = t("prepPreviewFailed") + errMsg(err);
  }
  btn.disabled = !inputPath || running;
});

// ── 选文件 ────────────────────────────────────────────────────────────
function setPath(p) {
  if (!p) return;
  inputPath = p;
  job = null;
  outPath = null;
  lastRunMs = null;
  ui.phase = "ready";
  ui.page = 0;
  ui.total = 0;
  ui.error = "";
  el("file-name").textContent = baseName(p);
  /* 界面只显父目录名：完整绝对路径既含用户名又不该占首屏。
     与上一行的文件名不重复，又保留「这份文件大概在哪」的位置感；
     要看全路径悬停 title，「在 Finder 中显示」可直接定位（UI 减法清单 P0-a）。 */
  el("path").textContent = parentName(p);
  el("path").title = p;
  el("file").hidden = false;
  el("log").textContent = "";
  el("log-wrap").hidden = true;
  clearPrepPreview();
  render();
}

async function pickFile() {
  if (running) return;
  try {
    const p = await open({
      multiple: false,
      filters: [
        { name: "PDF & Images", extensions: ["pdf", "png", "jpg", "jpeg"] },
        { name: "PDF", extensions: ["pdf"] },
        { name: "Images", extensions: ["png", "jpg", "jpeg"] },
      ],
    });
    if (p) setPath(p);
  } catch (err) {
    log(t('dialogFailed') + errMsg(err));
  }
}

el("pick").addEventListener("click", pickFile);

el("drop").addEventListener("click", pickFile);

// 空态「Try a sample」：内置示例图由后端写入缓存目录，再走正常装载路径。
  el("try-sample").addEventListener("click", (e) => {
  e.stopPropagation();
  invoke("sample_image")
    .then((p) => { if (p) setPath(p); })
    .catch((err) => log(t('failed') + errMsg(err)));
});

// 剪贴板截图秒识（Cmd/Ctrl+V）：焦点不在输入框时读取剪贴板图片写入缓存并立即识别。
const REFLOW_KEY = "rocktier.ocr.reflow";
const reflowBox = el("reflow-lines");
if (reflowBox) {
  try { reflowBox.checked = localStorage.getItem(REFLOW_KEY) === "1"; } catch {}
  reflowBox.addEventListener("change", () => {
    try { localStorage.setItem(REFLOW_KEY, reflowBox.checked ? "1" : "0"); } catch {}
  });
}
function isReflowOn() {
  return !!(reflowBox && reflowBox.checked);
}

window.addEventListener("paste", async (e) => {
  const active = document.activeElement;
  if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) {
    return;
  }
  if (running) return;
  const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
  const imgItem = items.find((it) => it.kind === "file" && /^image\/(png|jpeg|jpg)$/i.test(it.type));
  if (!imgItem) return;
  e.preventDefault();
  const file = imgItem.getAsFile();
  if (!file) { showToast(t("pasteNoImage")); return; }
  const ext = /jpe?g/i.test(file.type) ? "jpg" : "png";
  try {
    const buf = await file.arrayBuffer();
    const bytes = Array.from(new Uint8Array(buf));
    const stagedPath = await invoke("ocr_stage_clipboard_image", { bytes, ext });
    if (stagedPath) {
      setPath(stagedPath);
      showToast(t("pasteRecognising"));
      el("start").click();
    }
  } catch (err) {
    log(t("failed") + errMsg(err));
    showToast(t("failed") + errMsg(err));
  }
});
// role="button" 要能用键盘触发（Enter / Space）
el("drop").addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
    e.preventDefault();
    pickFile();
  }
});
el("drop").addEventListener("dragover", (e) => {
  e.preventDefault();
  el("drop").classList.add("over");
});
el("drop").addEventListener("dragleave", () => el("drop").classList.remove("over"));
el("drop").addEventListener("drop", (e) => {
  e.preventDefault();
  el("drop").classList.remove("over");
  // 兜底：真实路径由 webview 事件给出，这里只在它缺失时尝试。
  if (inputPath || running) return;
  const files = e.dataTransfer?.files;
  if (files && files.length && isSupported(files[0].name)) {
    setPath(files[0].path || null);
  }
});

// 主入口：Tauri 2 的 webview 拖拽事件带真实路径。
async function bindDragDrop() {
  const webview = window.__TAURI__?.webview;
  if (!webview?.getCurrentWebview) return;
  try {
    const unlisten = await webview.getCurrentWebview().onDragDropEvent((event) => {
      const payload = event.payload || {};
      const type = payload.type || event.type || "";
      if (type === "enter" || type === "over") {
        el("drop").classList.add("over");
        return;
      }
      if (type === "leave") {
        el("drop").classList.remove("over");
        return;
      }
      if (type === "drop") {
        el("drop").classList.remove("over");
        // 识别进行中换文件会让展示结果与正在处理的内容对不上，直接忽略。
        if (running) return;
        const paths = payload.paths || [];
        setPath(paths.find((p) => isSupported(p)) || null);
        if (!paths.length) log(t('notFile'));
      }
    });
    void unlisten;
  } catch (err) {
    log(t('dragNotEnabled') + errMsg(err));
  }
}
bindDragDrop();

// 旧式事件名兜底（不同版本的 Tauri 都发过这个）。
listen("tauri://drag-drop", (e) => {
  if (running) return;
  const paths = e.payload?.paths || [];
  setPath(paths.find((p) => isSupported(p)) || null);
});

// 文件关联（双击 / 「打开方式」）：冷启动路径经 initial_file 拉取，热启动由
// Rust 的 open-file 事件送达。setPath 是 pickFile / 拖放共用的同一条装载
// 路径（含界面状态重置），复用即可；isSupported 过滤与拖放同一判据。
invoke("initial_file")
  .then((p) => { if (p && isSupported(p)) setPath(p); })
  .catch(() => {});
listen("open-file", (e) => {
  if (running) return;
  const p = e?.payload;
  if (p && isSupported(p)) setPath(p);
});

// 原生菜单（家族规范第十三章）：挂载即按当前语言构建；applyLang 是挂在
// window 上的函数声明，包一层即可在语言切换时重建（与 index.html 主题脚本
// 的包装法一致，两层包装互不干扰）。
function buildMenu() {
  invoke("build_menu", { lang: getLang() }).catch(() => {});
}
buildMenu();
const origApplyLang = window.applyLang;
window.applyLang = function () {
  if (typeof origApplyLang === "function") origApplyLang();
  buildMenu();
  afterLangChange();
};

const langToggleBtn = document.getElementById("rocktier.lang");
if (langToggleBtn) {
  langToggleBtn.addEventListener("click", () => toggleLang());
}

// 语言切换后：状态栏 / 结果摘要 / 顶栏按钮文案都按新语言重绘
function afterLangChange() {
  render();
  if (lastPrep) el("prep-report").textContent = prepReportText(lastPrep);
}

// 菜单自定义项 → 现有动作链。Rust 侧三个导出菜单项恒 enabled，而按钮在
// 无识别结果时是 disabled 的 —— 点菜单等于点了空气。这里补同一句提示。
listen("menu-action", (e) => {
  const exportIfReady = (id) => {
    if (!job) { showToast(t("needFileExport")); return; }
    el(id).click();
  };
  switch (e.payload) {
    case "open":
      pickFile();
      break;
    case "export-docx":
      exportIfReady("docx");
      break;
    case "export-txt":
      exportIfReady("txt");
      break;
    case "export-pdf":
      exportIfReady("pdf");
      break;
    case "toggle-lang":
      toggleLang();
      break;
    case "toggle-theme":
      el("rocktier.theme").click();
      break;
    case "website":
      void invoke("open_url", { url: "https://rocktier.com/" }).catch(() => {});
      break;
    case "feedback":
      void invoke("open_url", { url: "mailto:hello@rocktier.com" }).catch(() => {});
      break;
    case "check-updates":
      if (window.ocrRunUpdateCheck) window.ocrRunUpdateCheck();
      break;
  }
});

// ── 唯一主操作：识别文字 ───────────────────────────────────────────────
el("go").addEventListener("click", async () => {
  if (!inputPath || running) return;
  running = true;
  const startedAt = performance.now();
  job = null;
  outPath = null;
  lastRunMs = null;
  proofLines = [];
  proofSelected = null;
  proofEdits.clear();
  markProofEdited();
  el("proofread").hidden = true;
  ui.phase = "running";
  ui.page = 0;
  ui.total = 0;
  ui.error = "";
  el("log").textContent = "";
  el("log-wrap").hidden = true;
  render();
  log(t('startLog') + baseName(inputPath));
  try {
    const s = await invoke("ocr_process", { input: inputPath, dpi: 200, preprocess: prepOpts() });
    job = s;
    /* 耗时只记成功的这一轮。失败/取消记下来的数会把「跑完要多久」这件事说假：
       取消是在第 3 页停的，那 0.8 秒不是这本 PDF 的成本。 */
    lastRunMs = Math.max(0, performance.now() - startedAt);
    ui.phase = "done";
    if (s.lines > 0) requestReviewOnce();
    log(t('recognisedLog', s));
    loadProofread();
    // 只有真的请求了「拉直」才汇报几何结果：只开去摩尔纹时说「页面本来就端正」
    // 会让人以为拉直也生效了。
    showPrepReport(prepRectifyOn() && s.kind === "image" ? s : null);
  } catch (err) {
        const msg = errMsg(err);
    const wasCancelled = msg.includes("cancelled");
    ui.phase = wasCancelled ? "cancelled" : "failed";
    ui.error = wasCancelled ? "" : classifyError(msg);
    log(wasCancelled ? t("cancelled") : t("failed") + ui.error);
  }
  running = false;
  render();
});

/* 导出与剪贴板共用的一道闸：先把校对改动落到后端，落不下去就别交件。
   返回 false 表示已经报过状态，调用方直接 return。 */
async function applyProofEditsOrAbort() {
  if (proofEdits.size === 0) return true;
  try {
    await flushProofEdits();
    return true;
  } catch (err) {
    const msg = errMsg(err);
    log(t("proofApplyFailed") + msg);
    el("status").textContent = t("failed") + msg;
    return false;
  }
}

// 复制到剪贴板必须走原生插件：webview 跑在 tauri:// 源上，
// 既不是安全上下文（navigator.clipboard 被拒），execCommand 也被拒。
async function copyToClipboard(text) {
  await invoke("plugin:clipboard-manager|write_text", { text });
}

el("cancel").addEventListener("click", () => invoke("ocr_cancel"));

// 导出 Word：识别结果直接落成 .docx。扫描件给别人改稿时最常用的一条路。
el("docx").addEventListener("click", async () => {
  if (!job || running) return;
  let out;
  try {
    out = await save({
      defaultPath: inputPath.replace(/\.(pdf|png|jpe?g)$/i, "") + t('docxDefault') + ".docx",
      filters: [{ name: t('docxName'), extensions: ["docx"] }],
    });
  } catch (err) {
    log(t('saveDialogFailed') + errMsg(err));
    return;
  }
  if (!out) return;
  if (!(await applyProofEditsOrAbort())) return;
  try {
    const r = await invoke("ocr_export_docx", { output: out });
    outPath = out;
    log(t('finished') + baseName(out));
    render();
    el("status").innerHTML = t('docxDone', r);
  } catch (err) {
    log(t('exportFailed') + errMsg(err));
    el("status").textContent = t('failed') + errMsg(err);
  }
});

// 导出 TXT：原生页用自带文字，扫描页与图片走识别。
el("txt").addEventListener("click", async () => {
  if (!job || running) return;
  let out;
  try {
    out = await save({
      defaultPath: inputPath.replace(/\.(pdf|png|jpe?g)$/i, "") + "-text.txt",
      filters: [{ name: t('txtName'), extensions: ["txt"] }],
    });
  } catch (err) {
    log(t('saveDialogFailed') + errMsg(err));
    return;
  }
  if (!out) return;
  if (!(await applyProofEditsOrAbort())) return;
  log(t('startLog') + baseName(inputPath));
  try {
    let overrideText = null;
    if (isReflowOn() && typeof window.reflowOcrText === "function") {
      const raw = await invoke("ocr_export_txt", {});
      overrideText = window.reflowOcrText(raw.text);
    }
    const s = await invoke("ocr_export_txt", overrideText !== null ? { output: out, overrideText } : { output: out });
    outPath = out;
    log(t('exportDone', s));
    render();
    el("status").innerHTML = t('exportDone', s);
  } catch (err) {
    log(t('exportFailed') + errMsg(err));
    ui.error = errMsg(err);
    el("status").textContent = t('failed') + ui.error;
  }
});

// 复制全文：同一份文本进剪贴板（勾选「合并断行」时先智能拼段）。
el("copy").addEventListener("click", async () => {
  if (!job || running) return;
  if (!(await applyProofEditsOrAbort())) return;
  try {
    const s = await invoke("ocr_export_txt", {});
    const outText = isReflowOn() && typeof window.reflowOcrText === "function"
      ? window.reflowOcrText(s.text)
      : s.text;
    s.chars = [...outText].length;
    await copyToClipboard(outText);
    log(t('copied', { n: s.chars }));
    el("status").textContent = t('copied', { n: s.chars });
  } catch (err) {
    log(t('copyFailed') + errMsg(err));
    el("status").textContent = t('failed') + errMsg(err);
  }
});

// 系统共享菜单（macOS）。共享的是**刚导出的那一份** —— 识别结果还在内存里时
// 没有文件可分享，所以与「在 Finder 中显示」同一条规矩：没有产物就无事可做。
// 不给它单独一个可见按钮：导出是低频动作，产物路径旁边已经有「导出 / 显示」
// 两个入口了，第三个按钮只会让那一行更挤。命令面板足够。
const shareOut = () => {
  if (!outPath) { showToast(t("shareNeedExport")); return; }
  invoke("share_items", { paths: [outPath] }).catch((err) => {
    log(t('exportFailed') + errMsg(err));
  });
};

// 在 Finder 中显示刚导出的文件。导出成功却找不到它是这一步最常见的卡点 ——
// 路径是一长串等宽字，肉眼在一屏里认不出结尾。
el("reveal-out").addEventListener("click", () => {
  if (!outPath) return;
  invoke("reveal_path", { path: outPath }).catch((err) => {
    log(t('exportFailed') + errMsg(err));
  });
});

// 导出可搜索 PDF：把已识别的文字层写进原文档的一份副本。
el("pdf").addEventListener("click", async () => {
  if (!job || running) return;
  let out;
  try {
    out = await save({
      defaultPath: inputPath.replace(/\.(pdf|png|jpe?g)$/i, "") + t('saveDefault') + ".pdf",
      filters: [{ name: t('pdfName'), extensions: ["pdf"] }],
    });
  } catch (err) {
    log(t('saveDialogFailed') + errMsg(err));
    return;
  }
  if (!out) return;
  if (!(await applyProofEditsOrAbort())) return;
  try {
    const r = await invoke("ocr_export_pdf", { output: out });
    outPath = out;
    log(t('finished') + baseName(out));
    render();
    el("status").innerHTML = t('pdfDone', r);
  } catch (err) {
    log(t('exportFailed') + errMsg(err));
    el("status").textContent = t('failed') + errMsg(err);
  }
});

// 进度事件：page / total / phase 都是后端真实值，界面只做映射，不做估算。
listen("ocr-progress", (e) => {
  if (ui.phase !== "running") return;
  const p = e.payload || {};
  ui.page = Number(p.page) || 0;
  ui.total = Number(p.total) || 0;
  render();
});

// 图片尺寸要等 <img> 真正解码完才知道，坐标换算只能在这一刻做。
el("proofread-img").addEventListener("load", updateProofBox);

render();
