// i18n —— 2026-11-19 起与 PDF 仓同构：嵌套字典 + 点路径查找 + {var} 插值 +
// en 兜底 + 固定英文默认（不嗅探系统语言）。
// 存储键按 PDF 的每应用命名空间：rocktier.ocr.lang；
// 旧键 rocktier.lang / rocktier-ocr-lang 仅作读取回落，一次迁移后不再使用。
// 注意：原 lang.js 的函数值文案已全部改为 {var} 占位字符串，调用点改为 t(path, vars)。

const DICTS = {
  en: {
    title: 'Rocktier OCR',
    tagline: 'Scans into text',
    formats: 'PDF · PNG · JPG',
    pickCta: 'Choose file…',
    trySample: 'Try a sample',
    pasteHint: 'Or press Cmd/Ctrl+V to paste a screenshot',
    pasteRecognising: 'Pasted screenshot — recognising…',
    pasteNoImage: 'No image found in clipboard.',
    dropBig: 'Drop a PDF or an image',
    dropSub1: 'Scans and image-only PDFs get a searchable text layer',
    dropSub2: 'An image becomes a one-page searchable PDF; pages that already have text are skipped',
    pickFile: 'Choose file',
    changeFile: 'Replace file',
    goHint: 'Pages that already carry text are skipped, never overwritten',
    resultTitle: 'Result',
    statPages: 'Pages',
    statOcr: 'Recognised',
    statSkipped: 'Skipped',
    statLines: 'Lines',
    statElapsed: 'Elapsed',
    proofread: 'Proofread',
    proofreadHint: 'Low-confidence lines are marked. Click one to locate it on the image.',
    proofreadImageOnly: 'The image preview works for image inputs; PDF pages are listed as text only.',
    proofreadLines: 'lines',
    proofreadEmpty: 'No recognised lines to proofread.',
    proofreadCheck: 'Check',
    proofreadEditHint: 'Edit any line \u2014 exports carry your text, not the raw recogniser output.',
    proofreadEditAria: 'Correct this line',
    proofreadEdited: '{n} edited',
    proofApplied: 'Applied your edits on {n} page(s) before exporting.',
    proofApplyFailed: 'Could not apply your edits: ',
    revealOutMac: 'Show in Finder',
    revealOutWin: 'Show in File Explorer',
    shareOut: 'Share result…',
    shareNeedExport: 'Export first, then share',
    outputLabel: 'Output',
    outputPending: 'Not written yet — export to save',
    exportLabel: 'Export',
    details: 'Details',
    statusIdle: 'Choose a PDF or an image to start',
    needFileExport: 'Choose a PDF or an image first — export needs a result',
    statusReady: 'Ready — press Recognise text',
    statusProgress: 'Recognising · page {p} of {t}',
    statusSummary: 'Done · {pages_total} page(s) · {pages_ocr} recognised · {pages_skipped} skipped · {lines} lines',
    statusAlready: 'Already searchable — nothing to recognise',
    offlineNote: 'Offline · your file stays on this device',
    imageDone: 'This image will be wrapped into a one-page searchable PDF with {lines} lines of text. Nothing written yet — export below.',
    start: 'Recognise text',
    exportPdf: 'Export PDF',
    cancel: 'Cancel',
    exportDocx: 'Export Word',
    exportTxt: 'Export TXT',
    copyText: 'Copy text',
    reflowLines: 'Merge line breaks',
    reflowTitle: 'Join soft line breaks into clean paragraphs when copying or exporting TXT',
    copied: 'Copied {n} characters to the clipboard.',
    exportDone: 'TXT exported: {pages} page(s), {lines} lines, {chars} characters.',
    txtName: 'Text',
    docxName: 'Word document',
    docxDefault: '-word',
    docxDone: 'Word document exported: <b>{paragraphs} paragraph(s)</b> from {pages} page(s).',
    pdfName: 'PDF document',
    recognised: 'Done — every page that needed one now has a text layer. Nothing written yet; export below.',
    recognisedLog: 'Recognised: {pages_ocr} page(s) layered, {pages_skipped} skipped, {lines} lines of text.',
    pdfDone: 'Searchable PDF exported: <b>{pages} page(s)</b>.',
    copyFailed: 'Copy failed: ',
    exportFailed: 'Export failed: ',
    preparing: 'Preparing…',
    already: 'This PDF is already searchable — every page carries its own text layer (typically exported from Word or Excel). There are no pixels to recognise, so nothing was changed.',
    alreadyLog: 'The document already has a text layer; no recognition needed.',
    output: 'Output',
    finished: 'Done ✅ output: ',
    cancelled: 'Cancelled.',
    failed: 'Failed: ',
    statusCancelled: 'Cancelled — nothing was written to disk',
    statusFailed: 'Failed',
    // R3：失败分四类。原文照旧接在后面 —— 分类是给人判断下一步的，
    // 原文是给支持和日志对账的，两者都要。
    errDamaged: 'the file looks damaged or unsupported · ',
    errEngine: 'the recognition engine is not ready · ',
    errLicense: 'the licence has expired · ',
    errOther: 'unexpected failure · ',
    statusDone: 'Done',
    dialogFailed: 'Could not open the file dialog: ',
    saveDialogFailed: 'Could not open the save dialog: ',
    notFile: 'That drop was not a file, or the system gave no path.',
    dragNotEnabled: 'Drag-and-drop listener unavailable: ',
    startLog: 'Processing: ',
    saveDefault: '-searchable',
    themeToLight: 'Switch to light',
    themeToDark: 'Switch to dark',
    themeLabel: 'Theme',
    themeModeLight: 'Light',
    themeModeDark: 'Dark',
    prepTitle: 'Pre-processing',
    prepHint: 'For photos: straighten the page, remove screen moiré, lift contrast. Off by default — a clean scan needs none of it.',
    prepRectify: 'Straighten & fix perspective',
    prepRectifyHint: 'Photos taken at an angle. Skipped for PDFs, which keep their own page geometry.',
    prepDemoire: 'Remove moiré',
    prepDemoireHint: 'Photos of a screen or a projected slide.',
    prepEnhance: 'Enhance contrast',
    prepEnhanceHint: 'Dim, uneven or yellowed lighting.',
    prepPreview: 'Preview result',
    prepPreviewing: 'Rendering preview…',
    prepPreviewFailed: 'Preview failed: ',
    prepStraightened: 'Straightened {deg}°',
    prepPerspective: 'Perspective corrected',
    prepNoChange: 'Nothing to correct — the page is already straight',
    prepPdfNote: 'PDF pages keep their original geometry: straightening is for images only.',
    license: {
      title: 'License',
      loading: 'Checking…',
      trialLeft: 'Free trial — {d} day(s) left.',
      trialChip: 'Trial · {d}d',
      expiredChip: 'Not activated',
      expired: 'Your trial has ended. Recognition still works; exporting PDF/Word/TXT needs a license.',
      licensed: 'Licensed. Thank you.',
      licensedFamily: 'Licensed — family bundle. Every Rocktier app is unlocked.',
      licensedNote: 'This copy is activated. No further checks, and no network access.',
      storeNote: 'This copy came from the Microsoft Store, so the Store handles the license for it.',
      masNote: 'This copy came from the App Store. One-time purchase, no subscription; every Mac signed in with your Apple account unlocks exporting.',
      restore: 'Restore purchase',
      purchasing: 'Opening the App Store…',
      purchasePending: 'Waiting for approval. Reopen this window after it is approved to unlock automatically.',
      purchaseFailed: 'The purchase did not complete. Please try again, or use “Restore purchase”.',
      notConfigured: 'This build cannot activate a code yet — it carries no verification key. Please write to hello@rocktier.com.',
      codeLabel: 'Activation code',
      codePlaceholder: 'RKT-…',
      activate: 'Activate',
      activating: 'Activating…',
      buy: 'Buy — $14.99',
      bundleNote: 'Own all 9 Rocktier tools forever for $29.99 (one-time)',
      close: 'Close',
      invalid: 'That code was not accepted. Check it for a typo — the code is not case-sensitive.',
      wrongProduct: 'That code belongs to a different Rocktier app. Each app has its own code — or the family bundle, which unlocks all of them.',
      refunded: 'That code was refunded, so it no longer unlocks anything. If this is a mistake, write to hello@rocktier.com with your order number.',
      offline: 'Could not reach rocktier.com. Activating needs one connection; after that the app stays offline.',
      deviceLimit: 'This code has reached its device limit. Deactivate a device at rocktier.com/license, then try again.',
      whereToFind: 'Your code was shown on the page right after payment, and is in the purchase email too.',
      privacyNote: 'Activating sends the code to rocktier.com once and stores the signed reply locally. Nothing else is sent.',
      exportHintTrial: 'Exporting PDF/Word/TXT needs a license — {d} day(s) left in your trial.',
      exportHintExpired: 'Your trial has ended — activate to export PDF/Word/TXT.',
    },
    cmdk: {
      placeholder: 'Type a command…',
      empty: 'No matching command',
      groupFile: 'File',
      groupView: 'View',
      groupApp: 'App',
      langToZh: '切换为中文',
      theme: 'Theme',
      license: 'License & activation',
      website: 'Rocktier website',
      feedback: 'Send feedback',
    },
    update: {
      check: 'Check for updates',
      checking: 'Checking…',
      upToDate: 'You\'re up to date',
      avail: 'New version available:',
      failed: 'Couldn\'t check for updates',
      get: 'Get',
      privacy: 'Only checks when you click — the app never checks on its own',
      lastPrefix: 'Last checked: ',
      never: 'Never',
      close: 'Close',
      openReleases: 'Open releases',
      openReleasesHint: 'You can also open the releases page directly.',
    },
  },
  zh: {
    title: 'Rocktier OCR',
    tagline: '扫描件转文字',
    formats: 'PDF · PNG · JPG',
    pickCta: '选择文件…',
    trySample: '用示例试一试',
    pasteHint: '也可直接按 Cmd/Ctrl+V 粘贴截图识别',
    pasteRecognising: '已粘贴截图，正在识别…',
    pasteNoImage: '剪贴板里没有图片。',
    dropBig: '把 PDF 或图片拖到这里',
    dropSub1: '扫描件与图片型 PDF 会被识别，并加上可搜索的文字层',
    dropSub2: '图片会被包成一页可搜索的 PDF；已含文字层的页面整页跳过',
    pickFile: '选择文件',
    changeFile: '换一份文件',
    goHint: '已含文字层的页面整页跳过，不重复识别',
    resultTitle: '识别结果',
    statPages: '页数',
    statOcr: '识别页',
    statSkipped: '跳过页',
    statLines: '行数',
    statElapsed: '耗时',
    proofread: '图文校对',
    proofreadHint: '低置信度的行已标出。点一行，在左侧图上定位它。',
    proofreadImageOnly: '图片输入才有预览图；PDF 只列文本行。',
    proofreadLines: '行',
    proofreadEmpty: '没有可校对的识别行。',
    proofreadCheck: '待查',
    proofreadEditHint: '直接改任意一行\u2014\u2014导出的就是你改后的文字，不是识别原文。',
    proofreadEditAria: '改正这一行',
    proofreadEdited: '已改 {n} 行',
    proofApplied: '导出前已写入你改过的 {n} 页。',
    proofApplyFailed: '改动没能写入：',
    revealOutMac: '在访达中显示',
    revealOutWin: '在文件资源管理器中显示',
    shareOut: '共享识别结果…',
    shareNeedExport: '先导出，再共享',
    outputLabel: '输出',
    outputPending: '尚未写入 —— 导出后这里是保存路径',
    exportLabel: '导出',
    details: '详情',
    statusIdle: '选择一份 PDF 或图片开始',
    needFileExport: '请先选择 PDF 或图片并完成识别，再导出',
    statusReady: '就绪 —— 点「识别文字」开始',
    statusProgress: '识别中 · 第 {p} 页 / 共 {t} 页',
    statusSummary: '完成 · 共 {pages_total} 页 · 识别 {pages_ocr} 页 · 跳过 {pages_skipped} 页 · {lines} 行',
    statusAlready: '本来就带文字层，无需识别',
    offlineNote: '离线 · 文件不出本机',
    imageDone: '这张图会包成一页可搜索的 PDF，识别出 {lines} 行文本。还没落盘 —— 用下面的按钮导出。',
    start: '识别文字',
    exportPdf: '导出 PDF',
    cancel: '取消',
    exportDocx: '导出 Word',
    exportTxt: '导出 TXT',
    copyText: '复制文本',
    reflowLines: '合并断行',
    reflowTitle: '复制文本或导出 TXT 时自动把 PDF/截图里的硬换行拼回自然段落',
    copied: '已复制 {n} 字符到剪贴板。',
    exportDone: '已导出 TXT：{pages} 页、{lines} 行、{chars} 字符。',
    txtName: '文本',
    docxName: 'Word 文档',
    docxDefault: '-word',
    docxDone: '已导出 Word：<b>{paragraphs} 段</b>，来自 {pages} 页。',
    pdfName: 'PDF 文档',
    recognised: '识别完成 —— 需要识别的页面都已加上文字层。还没落盘，用下面的按钮导出。',
    recognisedLog: '识别完成：{pages_ocr} 页加层、{pages_skipped} 页原生跳过，{lines} 行文本。',
    pdfDone: '已导出可搜索 PDF：<b>{pages} 页</b>。',
    copyFailed: '复制失败：',
    exportFailed: '导出失败：',
    preparing: '准备中…',
    already: '这份 PDF 本来就可搜索 —— 每一页都已带有文字层（通常是 Word/Excel 导出的），没有需要识别的像素，所以原样保留，一个字符都没有动。',
    alreadyLog: '该文档已含文字层，无需识别。',
    output: '输出',
    finished: '完成 ✅ 输出：',
    cancelled: '已取消。',
    failed: '失败：',
    statusCancelled: '已取消 —— 没有写出任何文件',
    statusFailed: '失败',
    errDamaged: '图片文件损坏或格式不受支持 · ',
    errEngine: '识别引擎未就绪 · ',
    errLicense: '许可已过期 · ',
    errOther: '未分类的失败 · ',
    statusDone: '完成',
    dialogFailed: '打开文件对话框失败：',
    saveDialogFailed: '打开保存对话框失败：',
    notFile: '拖入的不是文件，或系统未提供路径。',
    dragNotEnabled: '拖拽监听未启用：',
    startLog: '开始处理：',
    saveDefault: '-searchable',
    themeToLight: '切换到浅色',
    themeToDark: '切换到深色',
    themeLabel: '主题',
    themeModeLight: '浅色',
    themeModeDark: '深色',
    prepTitle: '识别前处理',
    prepHint: '手机拍的文档用：拉直页面、去屏幕摩尔纹、提对比度。默认全关 —— 好的扫描件不需要任何处理。',
    prepRectify: '拉直与去透视',
    prepRectifyHint: '倾斜拍摄的照片。PDF 不适用：PDF 页保持原页面几何。',
    prepDemoire: '去摩尔纹',
    prepDemoireHint: '翻拍屏幕、投影幕布，出现彩色网纹时。',
    prepEnhance: '增强对比度',
    prepEnhanceHint: '光线偏暗、不均匀或发黄。',
    prepPreview: '预览效果',
    prepPreviewing: '正在生成预览…',
    prepPreviewFailed: '预览失败：',
    prepStraightened: '已拉直 {deg}°',
    prepPerspective: '已做透视校正',
    prepNoChange: '不需要校正 —— 页面本来就端正',
    prepPdfNote: 'PDF 页保持原页面几何：拉直只对图片生效。',
    license: {
      title: '许可与激活',
      loading: '正在检查…',
      trialLeft: '免费试用中 —— 还剩 {d} 天。',
      trialChip: '试用 · {d} 天',
      expiredChip: '未激活',
      expired: '试用已结束。识别仍可用；导出 PDF/Word/TXT 需要激活。',
      licensed: '已激活。谢谢。',
      licensedFamily: '已激活 —— 全家桶，所有 Rocktier 应用均已解锁。',
      licensedNote: '此副本已激活。此后不再有任何校验，也不联网。',
      storeNote: '此副本购自微软商店，许可由商店负责。',
      masNote: '此副本购自 App Store。一次买断、无订阅；用你的 Apple 账户登录的每台 Mac 都会解锁导出。',
      restore: '恢复购买',
      purchasing: '正在打开 App Store…',
      purchasePending: '等待批准。批准后重新打开此窗口即可自动解锁。',
      purchaseFailed: '购买未完成。请重试，或使用“恢复购买”。',
      notConfigured: '此构建尚未配置验签公钥，暂时无法激活。请写信到 hello@rocktier.com。',
      codeLabel: '激活码',
      codePlaceholder: 'RKT-…',
      activate: '激活',
      activating: '正在激活…',
      buy: '购买 — $14.99',
      bundleNote: '一次 $29.99，永久拥有全部 9 款 Rocktier 工具。',
      close: '关闭',
      invalid: '该激活码未被接受。请检查是否输错（不区分大小写）。',
      wrongProduct: '这个激活码属于另一个 Rocktier 应用。每个应用各有自己的码，或者用全家桶（可解锁全部）。',
      refunded: '这个激活码对应的购买已退款，因此不能再解锁。如属误判，请把订单号发到 hello@rocktier.com。',
      offline: '连不上 rocktier.com。激活需要一次联网，之后便不再联网。',
      deviceLimit: '这张激活码的设备数已达上限。请先到 rocktier.com/license 解绑一台设备，再重试。',
      whereToFind: '付款后页面上会显示激活码，购买确认邮件里也有一份。',
      privacyNote: '激活会把激活码发送到 rocktier.com 一次，并把签名回执保存在本机。除此之外不传输任何内容。',
      exportHintTrial: '导出 PDF/Word/TXT 需要授权 —— 试用还剩 {d} 天。',
      exportHintExpired: '试用已结束，导出 PDF/Word/TXT 需要先激活。',
    },
    cmdk: {
      placeholder: '输入命令…',
      empty: '没有匹配的命令',
      groupFile: '文件',
      groupView: '查看',
      groupApp: '应用',
      langToZh: '切换为中文',
      theme: '主题',
      license: '许可与激活',
      website: 'Rocktier 官网',
      feedback: '发送反馈',
    },
    update: {
      check: '检查更新',
      checking: '正在检查…',
      upToDate: '已是最新版本',
      avail: '有新版本：',
      failed: '检查失败，请稍后再试',
      get: '获取',
      privacy: '点击才会联网，应用不会自动检查',
      lastPrefix: '上次检查：',
      never: '从未检查',
      close: '关闭',
      openReleases: '打开发布页',
      openReleasesHint: '也可以直接打开发布页查看。',
    },
  }
};

const LANG_KEY = "rocktier.ocr.lang";
const LANG_KEY_LEGACY_1 = "rocktier.lang";
const LANG_KEY_LEGACY_2 = "rocktier-ocr-lang";
const LANG_ORDER = ["en", "zh"];

/* 2026-12-09（阶段 346 P2-1）：文件管理器名称随平台走。
   macOS 叫访达（Finder），Windows 叫文件资源管理器（File Explorer）。
   UA 判据与家族其它产品一致（/Mac/i），同一台机器上不会出现
   「快捷键显示 Ctrl、按钮却说 Finder」的错位。 */
var IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

function platformKey(key) {
  if (key === "revealOut") return IS_MAC ? "revealOutMac" : "revealOutWin";
  return key;
}
const LANG_NAMES = { en: "EN", zh: "中文" };
var current = (function () {
  try {
    var saved = localStorage.getItem(LANG_KEY) || localStorage.getItem(LANG_KEY_LEGACY_1) || localStorage.getItem(LANG_KEY_LEGACY_2);
    return LANG_ORDER.includes(saved) ? saved : "en";
  } catch (e) { return "en"; }
})();
const STRINGS = DICTS;

function lookup(dict, path) {
  return path.split(".").reduce(function (acc, k) {
    return acc && typeof acc === "object" && k in acc ? acc[k] : undefined;
  }, dict);
}

/** 当前语言 → en 兜底 → key。缺键绝不能把路径露给用户。 */
function t(path, vars) {
  var key = platformKey(path);
  var dict = DICTS[current] || DICTS.en;
  var hit = lookup(dict, key);
  if (hit === undefined) hit = lookup(DICTS.en, key);
  if (hit === undefined) hit = path;
  if (vars) {
    for (var k in vars) {
      hit = hit.split("{" + k + "}").join(String(vars[k]));
    }
  }
  return hit;
}

function tr() {
  return DICTS[current] || DICTS.en;
}

function getLang() {
  return current;
}

function applyLang() {
  document.querySelectorAll("[data-i18n]").forEach(function (node) {
    var key = platformKey(node.getAttribute("data-i18n"));
    var hit = lookup(DICTS[current] || DICTS.en, key);
    if (hit !== undefined) node.innerHTML = hit;
  });
  document.documentElement.lang = current;
  var toggle = document.getElementById("rocktier.lang");
  if (toggle) {
    var next = LANG_ORDER[(LANG_ORDER.indexOf(current) + 1) % LANG_ORDER.length];
    var tip = (LANG_NAMES[current] || current) + " → " + (LANG_NAMES[next] || next);
    toggle.title = tip;
    toggle.setAttribute("aria-label", tip);
  }
  try { localStorage.setItem(LANG_KEY, current); } catch (e) {}
}

function toggleLang() {
  current = LANG_ORDER[(LANG_ORDER.indexOf(current) + 1) % LANG_ORDER.length];
  if (typeof window.applyLang === "function") {
    window.applyLang();
  } else {
    applyLang();
  }
}

/* 启动自举（2026-11-29）：applyLang 此前只在「切换语言」时被调用，于是首次
   打开时所有 data-i18n 元素都停在 HTML 里写的英文默认值 —— 中文用户看到的是
   「顶栏中文 + 正文英文」的半成品界面（UI 截图闸门 2026-11-29 实拍抓出）。
   走 window.applyLang 而不是本地函数引用：app.js 会包一层，用来重建原生菜单。 */
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", function () {
    window.applyLang();
  });
} else {
  window.applyLang();
}
