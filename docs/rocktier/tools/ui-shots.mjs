#!/usr/bin/env node
/**
 * UI 截图 —— 在没有 Tauri 运行时的纯 Chromium 里把 8 款前端跑起来拍图。
 *
 * 为什么不用真机：真机装包要签名、要 8 次 dmg 挂载、要在本机来回切应用；
 * 而这些界面的 chrome（顶栏 / 工具栏 / 状态栏 / 玻璃材质 / 空态）全部由
 * CSS 决定，Chromium 的渲染结果与 WKWebView 在这几项上是一致的。真机截图
 * 只剩两件事要看：系统级 vibrancy 透光、以及原生菜单栏 —— 那两件属于
 * 「真机抽检」，不归这里。
 *
 * 空态的 mock 只为让页面不崩：Tauri 的命令一律返回 null / 空数组，
 * 截到的是「空态骨架」—— R6 空态三件套需要被看见的地方，也是每款第一屏
 * 真实的样子（新用户装完就是这个画面）。`--state working` 则给 PDF /
 * CAD Viewer / Pic2WebP 注入现成 fixture，补上有内容的对照。
 *
 * 用法：
 *   node docs/rocktier/tools/ui-shots.mjs --all
 *   node docs/rocktier/tools/ui-shots.mjs --app pdf --app write
 *   node docs/rocktier/tools/ui-shots.mjs --all --theme dark
 *   node docs/rocktier/tools/ui-shots.mjs --all --state working   # 三款 × 2 主题 = 6 张工作态
 *   node docs/rocktier/tools/ui-shots.mjs --all --state empty,working
 *
 * --state 缺省为 empty，文件名带状态后缀：<app>-<theme>-<state>.png。
 * working 只给有 fixture 的 PDF / CAD Viewer / Pic2WebP 注入样本；其余应用跳过。
 *
 * 环境变量：
 *   CHROME_PATH  Chromium/Chrome 可执行文件（缺省自动探测）
 *   SHOT_SCALE   设备像素比，默认 2（retina）
 */

import { createServer } from "node:http";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { createRequire } from "node:module";
import zlib from "node:zlib";

const require = createRequire(resolve(process.cwd(), "package.json"));
let puppeteer;
try {
  puppeteer = require("puppeteer-core");
} catch {
  try {
    puppeteer = require("puppeteer");
  } catch {
    console.error("缺少 puppeteer-core：在仓库根 `npm i --no-save puppeteer-core` 后重试。");
    process.exit(2);
  }
}

/* ── 产品清单 ────────────────────────────────────────────────────────
   窗口尺寸按各款默认 minWidth/minHeight 附近取，不强行拉成同一个尺寸 ——
   把 1180 宽的 Pic2WebP 拉到 1440 会露出设计时没考虑的空白。 */
const APPS = {
  pdf: { root: "apps/pdf", dist: "dist", w: 1440, h: 900 },
  write: { root: "apps/write", dist: "dist", w: 1440, h: 900 },
  markdown: { root: "apps/markdown", dist: "dist", w: 1440, h: 900 },
  journal: { root: "apps/journal", dist: "dist", w: 1280, h: 860 },
  "cad-viewer": { root: "apps/cad-viewer", dist: "dist", w: 1440, h: 900 },
  pic2webp: { root: "apps/pic2webp", dist: "dist", w: 1180, h: 820 },
  compressor: { root: "apps/compressor", dist: "dist", w: 1280, h: 860 },
  ocr: { root: "apps/ocr", dist: "ui", w: 1180, h: 820 },
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
};

/* ── 工作态样本 ──────────────────────────────────────────────────────
   null / [] 的 mock 只能拍到空态骨架。下面只给有现成样本的三款准备「已打开
   内容」的注入数据；其余五款没有样本，--state working 会跳过，免得产出五张
   和空态一模一样的图。文件字节只是拿来填 fileSize —— 页面里的图全是本地
   生成的 dataUrl，不依赖 Tauri 的 convertFileSrc 真去读磁盘。 */
const WORKING_APPS = new Set(["pdf", "cad-viewer", "pic2webp"]);
const FIXTURES = {
  pdf: "apps/pdf/store-assets/demo-report.pdf",
  pdfAlt: "apps/pdf/src-tauri/tests/fixtures/two-col.pdf",
  cad: "apps/cad-viewer/fixtures/01_fan.dxf",
  cadAlt: "apps/cad-viewer/store-assets/office-plan.dxf",
};

/* 最小 PNG 编码器（8bit truecolour / filter 0 / 无隔行）。
   与 apps/pic2webp/bench/lib/png.mjs 同一套做法，只保留本工具要用的形状，
   不引入 sharp / canvas 这类原生依赖。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, crc]);
}

function pngDataUrl(w, h, pixel) {
  const row = w * 3;
  const raw = Buffer.alloc((row + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const base = y * (row + 1); // filter byte 0
    for (let x = 0; x < w; x += 1) {
      const [r, g, b] = pixel(x, y, w, h);
      const o = base + 1 + x * 3;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  return (
    "data:image/png;base64," +
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", zlib.deflateSync(raw)),
      pngChunk("IEND", Buffer.alloc(0)),
    ]).toString("base64")
  );
}

/** 能喂给 scene.ts parseBlob 的最小 RCV1 blob（base64）。
 *  [magic "RCV1"][u32 meta_len LE][meta JSON][geometry]；geometry 是
 *  renderer.ts 的 STRIDE=12 顶点（f32 x/y + u8 r/g/b/a，a=0 走 auto 白）。
 *  meta 的 offset/len 全为 0 或指向这几十条线，上传/绘制路径都不会越界。
 *  注意：这里没有跑 Rust 的 DXF 解析器，几何是合成的线框而不是 01_fan.dxf
 *  的真实解析结果 —— 工作态只用来核对工具条 / 画布 / 品牌标的排版与对比度，
 *  不代表 DXF 解析保真度；真机抽检仍需用真 DXF。 */
function makeRcv1Base64() {
  const pts = [
    [0, 0], [100, 0], [100, 70], [0, 70],
  ];
  const segs = [];
  for (let i = 0; i < pts.length; i += 1) {
    segs.push([...pts[i], ...pts[(i + 1) % pts.length]]);
  }
  segs.push([0, 0, 100, 70], [100, 0, 0, 70], [40, 0, 40, 70], [0, 35, 100, 35]);
  const geom = Buffer.alloc(segs.length * 24);
  segs.forEach((s, i) => {
    const o = i * 24;
    geom.writeFloatLE(s[0], o);
    geom.writeFloatLE(s[1], o + 4);
    geom.writeFloatLE(s[2], o + 8);
    geom.writeFloatLE(s[3], o + 12);
    // r/g/b/a 保持 0 → shader 用 uAuto（深色画布上的白线）
  });
  const meta = {
    layers: [{ name: "0", r: 255, g: 255, b: 255, auto: true, off: false }],
    layouts: [{
      name: "Model",
      min_x: 0, min_y: 0, max_x: 100, max_y: 70,
      core_min_x: 0, core_min_y: 0, core_max_x: 100, core_max_y: 70,
      lines_offset: 0, lines_len: geom.length,
      points_offset: geom.length, points_len: 0,
      tris_offset: geom.length, tris_len: 0,
      masks_offset: geom.length, masks_len: 0,
      line_ranges: [{ layer: 0, offset: 0, len: geom.length }],
      point_ranges: [], tri_ranges: [], mask_ranges: [],
    }],
    texts: [{ layout: 0, layer: 0, x: 8, y: 62, h: 2.5, wf: 1, rot: 0, r: 255, g: 255, b: 255, a: 0, ha: 0, va: 0, text: "OFFICE PLAN" }],
    segments: segs.length,
    text_count: 1,
    parse_ms: 12,
    convert_ms: 0,
    was_dwg: false,
    skipped: 0,
    insunits: 4,
    text_encoding: "utf8",
    text_lost_chars: 0,
  };
  const mb = Buffer.from(JSON.stringify(meta), "utf8");
  const head = Buffer.alloc(8);
  head.write("RCV1", 0, "ascii");
  head.writeUInt32LE(mb.length, 4);
  return Buffer.concat([head, mb, geom]).toString("base64");
}

/** 由真实 fixture 路径 + 内置 PNG 样本拼出注入配置。 */
async function workingConfig(app) {
  const cfg = {};
  if (app === "pdf") {
    const p = resolve(FIXTURES.pdf); // two-col.pdf 亦是现成样本，见 FIXTURES.pdfAlt
    let size = 0;
    try { size = (await stat(p)).size; } catch {}
    cfg.initialFile = p;
    cfg.document = {
      path: p,
      name: "demo-report.pdf",
      pageCount: 3,
      fileSize: size,
      dirty: false,
      pages: [0, 1, 2].map((i) => ({ index: i, width: 595, height: 842, rotation: 0 })),
      readOnly: false,
      hasCryptographicSignature: false,
    };
    cfg.page = {
      // 像一页排版过的报告：白底 + 标题条 + 正文灰线，让工作态不是一块空白
      dataUrl: pngDataUrl(420, 594, (x, y, w, h) => {
        if (y > 54 && y < 74 && x > 40 && x < 300) return [70, 90, 130];
        if (y > 96 && y % 22 < 4 && x > 40 && x < w - 40) return [175, 178, 185];
        return [248, 248, 250];
      }),
      ratio: 842 / 595,
    };
  } else if (app === "cad-viewer") {
    const p = resolve(FIXTURES.cad); // 08_paper_viewport.dxf / store-assets/office-plan.dxf 同目录
    let size = 0;
    try { size = (await stat(p)).size; } catch {}
    cfg.openedFiles = [p];
    cfg.fileSizes = { [p]: size };
    cfg.drawingB64 = makeRcv1Base64();
  } else if (app === "pic2webp") {
    // tests/windows/make_fixtures.py 生成的 in/ 目录不在仓库里；用内置纯色/渐变
    // PNG 当样本，路径是虚拟的（缩略图由 generate_thumbnail 的 mock 给 dataUrl）。
    const a = "/tmp/rocktier-ui-shots/sample-gradient.png";
    const b = "/tmp/rocktier-ui-shots/sample-solid.png";
    cfg.thumbnails = {
      [a]: pngDataUrl(320, 200, (x, y, w, h) => [40 + Math.round(180 * x / w), 90 + Math.round(120 * y / h), 200]),
      [b]: pngDataUrl(320, 200, () => [235, 120, 70]),
    };
    cfg.fileSizes = { [a]: 1830000, [b]: 920000 };
    cfg.emitEvents = [
      { event: "tauri://drag-drop", payload: { paths: [a] } },
      { event: "open-file", payload: b },
    ];
  }
  return cfg;
}

/* ── Tauri mock ──────────────────────────────────────────────────────
   两条路线：v2 的 `__TAURI_INTERNALS__`（React 那几款用 @tauri-apps/api）
   与 `withGlobalTauri` 的 `window.__TAURI__`（OCR / Pic2WebP 的 vanilla 代码）。
   两边都注入，谁用谁取。 */
const MOCK = `
(() => {
  let cbId = 0;
  const callbacks = new Map();
  const eventIds = new Map();          // 事件名 → listen 回来的 id 集合
  const cfg = window.__UI_SHOT_CFG || {};
  // @tauri-apps/api@>=2.x 的 isTauri() 读 (globalThis||window).isTauri（不再看
  // __TAURI_INTERNALS__）。缺了它 Pic2WebP 的 init() 在 if(!isTauri()) return;
  // 提前返回，drag-drop / open-file 监听永不注册，工作态注入落空（空态截图）。
  // 只有 Pic2WebP 引用 isTauri()，其余 7 款不走它，置 true 无回归。
  window.isTauri = true;
  let drawingBlob = null;
  if (cfg.drawingB64) {
    // open_drawing 真机回的是 ArrayBuffer；page.evaluate 不能传它，故走 base64。
    const bin = atob(cfg.drawingB64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    drawingBlob = bytes.buffer;
  }
  const answer = (cmd, args) => {
    // 事件系统：listen 必须回一个 id，否则 await listen 永远悬着，后续初始化不跑。
    // 记录事件名，shoot() 才能把 drag-drop / open-file 派发给真监听者。
    if (cmd === "plugin:event|listen") {
      const id = cbId; // transformCallback 刚刚分配的就是它
      const ev = args && args.event;
      if (ev) {
        if (!eventIds.has(ev)) eventIds.set(ev, new Set());
        eventIds.get(ev).add(id);
      }
      return id;
    }
    if (cmd === "plugin:event|unlisten") {
      const id = args && (args.eventId !== undefined ? args.eventId : args.id);
      for (const set of eventIds.values()) set.delete(id);
      return null;
    }
    if (cmd === "plugin:event|emit") return null;
    // 少数启动即问环境的命令，给真值比给 null 更接近真机
    if (cmd === "plugin:os|platform") return "macos";
    if (cmd === "plugin:window|theme") return "dark";
    if (cmd === "plugin:window|is_maximized") return false;
    if (cmd === "is_dir") return false;
    // ── 工作态样本（空态时 cfg 为空，下面自然回落到 null / [] / 0）──
    if (cmd === "initial_file") return cfg.initialFile !== undefined ? cfg.initialFile : null;
    if (cmd === "open_document") return cfg.document !== undefined ? cfg.document : [];
    if (cmd === "render_page") {
      const tpl = cfg.page || {};
      const idx = (args && args.index) || 0;
      const w = Math.max(16, Math.min(1024, Math.round((args && args.targetWidth) || tpl.width || 420)));
      return { index: idx, dataUrl: tpl.dataUrl || "", width: w, height: Math.round(w * (tpl.ratio || 842 / 595)) };
    }
    if (cmd === "opened_files") return cfg.openedFiles !== undefined ? cfg.openedFiles : [];
    if (cmd === "open_drawing") return drawingBlob !== null ? drawingBlob : [];
    if (cmd === "get_file_size") {
      const p = args && args.path;
      return cfg.fileSizes && cfg.fileSizes[p] !== undefined ? cfg.fileSizes[p] : 0;
    }
    if (cmd === "generate_thumbnail") {
      const p = args && args.path;
      return cfg.thumbnails && cfg.thumbnails[p] !== undefined ? cfg.thumbnails[p] : "";
    }
    if (cmd === "check_disk_space") return 999 * 1024 * 1024 * 1024;
    // 未知命令回空数组而不是 null：读 null 的属性会当场抛（compressor 的
    // result.find(...) 就是这么炸的），空数组既能 .find 也能 .length。
    return [];
  };
  const invoke = async (cmd, args) => answer(cmd, args);
  const transformCallback = (cb, once) => {
    const id = ++cbId;
    callbacks.set(id, { cb, once });
    window["_" + id] = (payload) => {
      const hit = callbacks.get(id);
      if (!hit) return;
      if (hit.once) callbacks.delete(id);
      hit.cb(payload);
    };
    return id;
  };
  // @tauri-apps/api 的 event 模块在 unlisten 时直接读这个全局（不经 invoke）。
  // 缺了它每次取消监听都抛 —— write 一屏挂十几个监听，日志会被刷满。
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: () => {},
    emit: () => {},
  };
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" },
    },
    invoke,
    transformCallback,
    // event 的 unlisten 走这个：缺了它每次 listen 都抛
    // Cannot read properties of undefined (reading 'unregisterListener')。
    unregisterListener: (id) => {
      callbacks.delete(id);
      delete window["_" + id];
    },
    convertFileSrc: (p) => p,
    plugins: {},
  };
  window.__TAURI__ = {
    core: { invoke, transformCallback, convertFileSrc: (p) => p },
    event: { listen: async () => () => {}, emit: async () => {} },
    dialog: { open: async () => null, save: async () => null, message: async () => null },
    webview: {
      getCurrentWebview: () => ({
        onDragDropEvent: async () => () => {},
        listen: async () => () => {},
      }),
    },
    window: {
      getCurrentWindow: () => ({
        theme: async () => "dark",
        isMaximized: async () => false,
        onResized: async () => () => {},
      }),
    },
  };
  // 回调派发：@tauri-apps/api/event 的 listener 收到的是完整事件对象
  // { event, payload, id }，app.js:1903/1920 读的正是 event.payload。
  window.__uiShotListenerCount = (ev) => (eventIds.get(ev) ? eventIds.get(ev).size : 0);
  window.__uiShotEmit = (ev, payload) => {
    const ids = eventIds.get(ev);
    if (!ids) return 0;
    let n = 0;
    for (const id of ids) {
      const fn = window["_" + id];
      if (typeof fn === "function") { fn({ event: ev, payload, id: 0 }); n += 1; }
    }
    return n;
  };
})();
`;

/* ── 实测对比度 ──────────────────────────────────────────────────────
   contrast-gate 判据① 算的是「令牌 × 表面」矩阵：它知道 --danger 压在
   --bg-card 上几比几，但不知道屏幕上那一行到底是 11px 的 --danger、
   也不知道它外面还有一层 0.03 的黑、再外面才是 --bg-primary。
   于是「浅色档某个小字偏淡」这类事只能靠肉眼发现（Journal 解锁页那行
   红字就是这么被看出来的）。

   这里换一条路：在真渲染树里取 getComputedStyle，沿祖先链把
   半透明底色逐层合成到不透明的某一层，再按 WCAG 2.1 算比值。
   好处是 color-mix / opacity / 多层 rgba 全部如实反映；
   代价是只能截到「首屏」（mock 状态下的一屏），覆盖不到交互后的状态。

   WCAG 1.4.3 的豁免项也照实排除，否则会刷出一屏噪音：
     · 禁用控件（disabled / aria-disabled）
     · 装饰性文本（aria-hidden）
     · 大字号（≥24px，或 ≥18.66px 且 bold）按 3:1
   渐变底一律标记 onGradient —— 比值随位置变化，算出来的是近似值。 */
const MEASURE = `(() => {
  const parse = (s) => {
    const m = /rgba?\\(([^)]+)\\)/.exec(s || "");
    if (!m) return null;
    const p = m[1].split(/[,\\/]/).map((x) => parseFloat(x.trim())).filter((x) => !isNaN(x));
    if (p.length < 3) return null;
    return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 };
  };
  const lin = (v) => { v /= 255; return v > 0.03928 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92; };
  const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const ratio = (a, b) => {
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const over = (fg, bg, a) => [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a));
  const hex = (c) => "#" + c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

  /** 沿祖先链合成出文字背后的不透明底色；遇到渐变记一笔 */
  const bgBehind = (el) => {
    const stack = [];
    let gradient = false;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage && cs.backgroundImage !== "none") gradient = true;
      const c = parse(cs.backgroundColor);
      if (c && c.a > 0.001) stack.push(c);
      if (c && c.a >= 1) break;
    }
    let bg = [255, 255, 255];
    for (let i = stack.length - 1; i >= 0; i--) bg = over(stack[i].rgb, bg, stack[i].a);
    return { bg, gradient };
  };

  const label = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    const cls = (el.className && typeof el.className === "string" ? el.className : "")
      .trim().split(/\\s+/).filter(Boolean).slice(0, 3);
    if (cls.length) s += "." + cls.join(".");
    return s;
  };

  const out = [];
  const all = document.querySelectorAll("body *");
  for (const el of all) {
    // 只测「自己直接承载文字」的元素，避免把容器重复计一遍
    let own = "";
    for (const n of el.childNodes) if (n.nodeType === 3) own += n.nodeValue;
    own = own.trim();
    if (!own) continue;
    if (el.closest("[disabled],[aria-disabled='true'],[aria-hidden='true']")) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;

    // opacity 会一路相乘到根：祖先 0.5 + 自己 0.5 = 0.25
    let alpha = 1;
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      const o = parseFloat(getComputedStyle(n).opacity);
      if (!isNaN(o)) alpha *= o;
    }
    const { bg, gradient } = bgBehind(el);
    const fg0 = parse(cs.color);
    if (!fg0) continue;
    const fg = over(fg0.rgb, bg, fg0.a * alpha);
    if (alpha < 0.99) continue; // 正在淡入/淡出的元素不算数（截图当下不是终态）

    const size = parseFloat(cs.fontSize);
    const weight = parseInt(cs.fontWeight, 10) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const min = large ? 3.0 : 4.5;
    const cr = ratio(fg, bg);
    if (cr + 1e-9 >= min) continue;
    out.push({
      sel: label(el),
      text: own.slice(0, 24),
      size: Math.round(size * 10) / 10,
      cr: Math.round(cr * 100) / 100,
      min,
      fg: hex(fg),
      bg: hex(bg),
      gradient,
    });
  }
  out.sort((a, b) => a.cr - b.cr);
  return out;
})()`;

function mimeFor(p) {
  return MIME[extname(p).toLowerCase()] || "application/octet-stream";
}

/** 极简静态服务：SPA fallback 到 index.html，够拍静态首屏。 */
function serve(dir) {
  return new Promise((ok) => {
    const server = createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://127.0.0.1");
        let path = join(dir, decodeURIComponent(url.pathname));
        let st = null;
        try {
          st = await stat(path);
        } catch {
          st = null;
        }
        if (!st || st.isDirectory()) path = join(dir, "index.html");
        const buf = await readFile(path);
        res.writeHead(200, { "content-type": mimeFor(path), "cache-control": "no-store" });
        res.end(buf);
      } catch {
        res.writeHead(404).end("not found");
      }
    });
    server.listen(0, "127.0.0.1", () => ok({ server, port: server.address().port }));
  });
}

async function findChrome() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  // 完整版 puppeteer（CI 里 `npm i puppeteer`）自己知道 chrome 在哪；
  // puppeteer-core 的这个方法会抛，落到下面的手工探测。
  try {
    const p = await puppeteer.executablePath?.();
    if (p && existsSync(p)) return p;
  } catch {}
  const home = process.env.HOME || "";
  const guesses = [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium",
    `${home}/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`,
  ];
  for (const g of guesses) if (existsSync(g)) return g;
  // playwright 缓存版本号会变，扫一层
  const cacheRoot = `${home}/Library/Caches/ms-playwright`;
  if (existsSync(cacheRoot)) {
    for (const name of require("node:fs").readdirSync(cacheRoot)) {
      if (!name.startsWith("chromium-")) continue;
      const p = `${cacheRoot}/${name}/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`;
      if (existsSync(p)) return p;
    }
  }
  return null;
}

function parseArgs(argv) {
  const apps = [];
  const themes = [];
  const states = [];
  let out = "ui-shots";
  let scale = Number(process.env.SHOT_SCALE || 2);
  let all = false;
  let summary = "";
  let repo = "";
  let measure = false;
  let strict = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--all") all = true;
    else if (a === "--app") apps.push(argv[++i]);
    else if (a === "--theme") themes.push(argv[++i]);
    else if (a === "--state") {
      for (const s of String(argv[++i] || "").split(",")) {
        if (s === "empty" || s === "working" || s === "live") states.push(s);
      }
    }
    else if (a === "--out") out = argv[++i];
    else if (a === "--scale") scale = Number(argv[++i]);
    else if (a === "--summary") summary = argv[++i];
    else if (a === "--repo") repo = argv[++i];
    else if (a === "--measure") measure = true;
    else if (a === "--strict") strict = true;
  }
  return {
    apps: all ? Object.keys(APPS) : apps,
    themes: themes.length ? themes : ["dark", "light"],
    // 默认仍是空态：老调用方不带 --state 时产出与从前一致。
    states: [...new Set(states.length ? states : ["empty"])],
    out,
    scale,
    summary,
    repo,
    measure,
    strict,
  };
}

/** job summary 用的 markdown：GitHub 的 raw 域名匿名可读（公开仓），
 *  带 ?v=<sha> 破 CDN 缓存 —— 否则 force push 之后 summary 里还是上一版。 */
function summaryMarkdown(results, repo, themeOrder, stateOrder) {
  const sha = (process.env.GITHUB_SHA || "").slice(0, 7);
  const ver = sha || String(Date.now());
  const head = `## UI 截图${sha ? `（\`${sha}\`）` : ""}\n\n`;
  const intro =
    "Chromium 无 Tauri 运行时渲染：命令默认 mock 成 null / []，拍到的是**空态骨架**" +
    "（每款装完第一眼的样子）；`--state working` 则为 PDF / CAD Viewer / Pic2WebP 注入" +
    "现成 fixture。3 款 × 浅/深 × 空/工作 = **12 张**对照矩阵（本趟若只跑 working 则为其中 6 张）。" +
    "真机 vibrancy 透光与原生菜单栏仍需装包抽检。\n\n" +
    "> 浅 / 深两档截图还用于人工核销 `Logo.tsx` / `JnLogo.tsx` / `BrandMark.svelte` 的内联" +
    "SVG 对比度（尤其浅色下 `.brand-tile` 与白笔画）。本工具不对 SVG 作自动对比度断言：" +
    "`--measure` 只测文本节点，品牌图形请对着两档图肉眼确认。\n\n";
  // 用表格而不是 <div style="grid">：job summary 的 HTML 白名单会剥掉 style，
  // 网格会退化成一条竖图。两列 markdown 表格是 GFM 原生的，稳定。
  const sections = themeOrder
    .map((t) => {
      const states = (stateOrder || ["empty"]).filter((s) =>
        results.some((r) => r.theme === t && r.state === s && r.file));
      if (!states.length) return "";
      const blocks = states.map((s) => {
        const items = results.filter((r) => r.theme === t && r.state === s && r.file);
        const rows = [];
        for (let i = 0; i < items.length; i += 2) {
          const pair = items.slice(i, i + 2);
          const cells = pair.map((r) => {
            const url = `https://raw.githubusercontent.com/${repo}/ui-shots/${r.file.split("/").pop()}?v=${ver}`;
            return `![${r.app} ${r.state}](${url})`;
          });
          while (cells.length < 2) cells.push("");
          rows.push(`| ${cells.join(" | ")} |`);
        }
        return `#### ${t} · ${s}\n\n| | |\n|---|---|\n${rows.join("\n")}\n`;
      });
      return `### ${t}\n\n${blocks.join("\n")}`;
    })
    .join("\n");
  return `${head}${intro}${sections}`;
}

async function shoot(browser, app, theme, outDir, scale, opts = {}) {
  const cfg = APPS[app];
  const dir = resolve(cfg.root, cfg.dist);
  if (!existsSync(dir)) {
    console.log(`  ✗ ${app}：${cfg.dist}/ 不存在，先 npm run build`);
    return null;
  }
  const { server, port } = await serve(dir);
  const page = await browser.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message.split("\n")[0]}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text().slice(0, 120)}`);
  });
  try {
    await page.setViewport({ width: cfg.w, height: cfg.h, deviceScaleFactor: scale });
    await page.evaluateOnNewDocument(
      (mock, t, fixtureCfg) => {
        // MOCK 在 eval 时读这把钥匙；只放本次 app/state 要用的样本。
        window.__UI_SHOT_CFG = fixtureCfg || {};
        try {
          localStorage.setItem("rocktier.theme", t);
          // 语言键是每应用命名空间（2026-10 起统一）。四款 React 应用只读自己那把，
          // 全写一遍比猜哪款读哪把稳。
          for (const k of [
            "rocktier.lang",
            "rocktier.ocr.lang",
            "rocktier.pdf.lang",
            "rocktier.write.lang",
            "rocktier.md.lang",
            "rocktier.cad.lang",
            "rocktier.compressor.lang",
          ]) {
            localStorage.setItem(k, "zh");
          }
          // Journal 用全码（en-US / zh-CN），写 "zh" 会被判为不认识而回落英文。
          localStorage.setItem("rocktier.journal.lang", "zh-CN");
        } catch {}
        // eslint-disable-next-line no-eval
        eval(mock);
      },
      MOCK,
      theme,
      opts.config || {},
    );
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle0", timeout: 30000 });
    // 等字体 + 入场动画落定；tokens.css 的 --dur-enter 是 220ms，留两倍余量
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await new Promise((r) => setTimeout(r, 700));

    // Live 视图场景：Markdown 工具栏第四视图（title 随语言：Live / 实时）。
    if (opts.state === "live") {
      const clicked = await page.evaluate(() => {
        const buttons = [...document.querySelectorAll(".view-switch button")];
        const btn = buttons.find((b) => /\bLive\b|实时/.test(b.getAttribute("title") || ""));
        if (!btn) return false;
        btn.click();
        return true;
      });
      if (!clicked) problems.push("Live 视图按钮未找到");
      await new Promise((r) => setTimeout(r, 500));
    }

    // Pic2WebP 的文件是事件送进来的（app.js:1903 drag-drop / 1920 open-file）。
    // 等真监听者注册好再派发，payload 按 Tauri 的形状包一层 event/payload/id。
    for (const ev of opts.config?.emitEvents || []) {
      try {
        await page.waitForFunction(
          (name) => (window.__uiShotListenerCount?.(name) || 0) > 0,
          { timeout: 5000 },
          ev.event,
        );
        const n = await page.evaluate(
          (name, payload) => window.__uiShotEmit?.(name, payload) || 0,
          ev.event,
          ev.payload,
        );
        if (!n) problems.push(`工作态事件 ${ev.event} 无监听者`);
      } catch {
        problems.push(`工作态事件 ${ev.event} 等待监听者超时`);
      }
    }
    if (opts.config?.emitEvents?.length) {
      // 缩略图走 4 路并发队列 + renderFiles()，多给它一帧落定。
      await new Promise((r) => setTimeout(r, 500));
    }

    // 界面上露出 i18n key（形如 status.unsaved）是最容易被漏掉的一类 bug：
    // 字典缺键时代码直接回退到 key 本身，编译过、闸门绿、只有肉眼能看见。
    // 这里扫一遍可见文本，命中就像「白屏」一样报出来。
    const leaked = await page.evaluate(() => {
      const FILEISH = /\.(pdf|md|markdown|docx?|txt|rtf|png|jpe?g|gif|webp|avif|tiff?|bmp|svg|json|csv|xlsx?|pptx?|html?|css|js|ts|tsx|app|dmg|exe|zip|webp)$/i;
      const HOSTISH = /\.(com|cn|org|net|io|dev|app|local|co|me|tv|xyz)$/i;
      const hits = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = (n.nodeValue || "").trim();
        if (!text || text.length > 60) continue;
        for (const m of text.matchAll(/\b[a-z][A-Za-z0-9]*(?:\.[a-z][A-Za-z0-9]*)+\b/g)) {
          const v = m[0];
          if (FILEISH.test(v) || HOSTISH.test(v)) continue;
          hits.push(v);
        }
      }
      return [...new Set(hits)].slice(0, 8);
    });
    if (leaked.length) problems.push(`界面露出 i18n key：${leaked.join("、")}`);

    // 实测对比度（仅 --measure 时跑：遍历整棵树 + 逐元素取样式，比截图慢数倍）
    let lowContrast = [];
    if (opts.measure) {
      lowContrast = await page.evaluate(MEASURE);
      if (lowContrast.length) {
        console.log(`  ⚠ ${app}-${theme} 低于 WCAG 的文本 ${lowContrast.length} 处：`);
        for (const x of lowContrast.slice(0, 12)) {
          console.log(
            `      ${x.cr.toFixed(2)}:1 (需 ${x.min})  ${x.size}px  ${x.fg} on ${x.bg}` +
              `${x.gradient ? " [渐变底·近似]" : ""}  ${x.sel}  「${x.text}」`,
          );
        }
        if (lowContrast.length > 12) console.log(`      …另 ${lowContrast.length - 12} 处`);
      }
    }

    const info = await page.evaluate(() => {
      const de = document.documentElement;
      const cs = getComputedStyle(de);
      return {
        theme: de.getAttribute("data-theme"),
        chars: (document.body.innerText || "").trim().length,
        nodes: document.querySelectorAll("*").length,
        canvas: cs.getPropertyValue("--canvas").trim(),
        bg: cs.getPropertyValue("--bg-primary").trim(),
        accent: cs.getPropertyValue("--accent").trim(),
      };
    });
    const state = opts.state || "empty";
    const name = `${app}-${theme}-${state}.png`;
    const file = join(outDir, name);
    await page.screenshot({ path: file });
    const kb = Math.round((await stat(file)).size / 1024);
    const blank = info.chars < 12 && info.nodes < 40;
    console.log(
      `  ${blank ? "?" : "✓"} ${name}  ${cfg.w}×${cfg.h}@${scale}x  ` +
        `theme=${info.theme} state=${state} 文字${info.chars}字 节点${info.nodes} canvas=${info.canvas} ${kb}KB`,
    );
    if (blank) problems.push("疑似白屏（文字 < 12 且节点 < 40）");
    if (info.theme !== theme) problems.push(`data-theme=${info.theme}，期望 ${theme}`);
    return { app, theme, state, file, problems, lowContrast, ...info };
  } finally {
    await page.close();
    server.close();
  }
}

async function main() {
  const { apps, themes, states, out, scale, summary, repo, measure, strict } = parseArgs(process.argv.slice(2));
  if (apps.length === 0) {
    console.error("用法：node docs/rocktier/tools/ui-shots.mjs --all | --app <id> … [--state empty|working]");
    process.exit(2);
  }
  const chrome = await findChrome();
  if (!chrome) {
    console.error("找不到 Chromium。设 CHROME_PATH，或 `npx playwright install chromium`。");
    process.exit(2);
  }
  console.log(`Chromium: ${chrome}`);
  const outDir = resolve(out);
  await mkdir(outDir, { recursive: true });

  // args 保持最小集：--force-device-scale-factor 会和 setViewport 的
  // deviceScaleFactor 打架（Chrome 159 实测直接断连），缩放统一交给 setViewport。
  //
  // 不能带 --disable-gpu：CAD Viewer 用 WebGL 画面，禁掉 GPU 后它会弹
  // 「WebGL 初始化失败」，截到的是降级弹窗而不是界面。CI 的 runner 没有显卡，
  // 靠 ANGLE 的 SwiftShader 软件渲染顶上（--enable-unsafe-swiftshader 是
  // Chrome 137 之后开启软渲染 WebGL 的开关）。
  const browser = await puppeteer.launch({
    executablePath: chrome,
    headless: true,
    args: [
      "--no-sandbox",
      "--hide-scrollbars",
      "--enable-unsafe-swiftshader",
      "--use-angle=swiftshader",
    ],
  });

  const results = [];
  try {
    for (const app of apps) {
      if (!APPS[app]) {
        console.log(`  ✗ 未知应用 ${app}（可选：${Object.keys(APPS).join(" ")}）`);
        continue;
      }
      if (states.includes("working") && !WORKING_APPS.has(app)) {
        console.log(`  – ${app}：无工作态 fixture，跳过 --state working`);
      }
      if (states.includes("live") && app !== "markdown") {
        console.log(`  – ${app}：只有 Markdown 有 Live 视图，跳过 --state live`);
      }
      // 同一 app / state 的样本只造一次，两档主题共用。
      const fixtures = {};
      for (const state of states) {
        if (state === "working") {
          if (!WORKING_APPS.has(app)) continue;
          fixtures[state] = await workingConfig(app);
        }
      }
      for (const theme of themes) {
        for (const state of states) {
          if (state === "working" && !WORKING_APPS.has(app)) continue;
          if (state === "live" && app !== "markdown") continue;
          try {
            const r = await shoot(browser, app, theme, outDir, scale, {
              measure,
              state,
              config: fixtures[state] || {},
            });
            if (r) results.push(r);
          } catch (e) {
            console.log(`  ✗ ${app}-${theme}-${state}：${e.message.split("\n")[0]}`);
            results.push({ app, theme, state, problems: [e.message] });
          }
        }
      }
    }
  } finally {
    await browser.close();
  }

  // 索引页：直接扫 outDir —— workflow 分两次 shoot（empty / working），
  // 后一次生成的 index 也得把前一次那批图列进来。老文件名没有 state 后缀，
  // 按 empty 归组。
  const allPng = (await readdir(outDir)).filter((f) => f.endsWith(".png")).sort();
  const groups = new Map();
  for (const f of allPng) {
    const parts = f.slice(0, -4).split("-");
    const tail = parts[parts.length - 1];
    const state = tail === "empty" || tail === "working" || tail === "live" ? parts.pop() : "empty";
    const theme = parts.pop() || "unknown";
    const app = parts.join("-");
    const key = `${theme} / ${state}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ app, file: f });
  }
  const grid = [...groups.entries()]
    .map(
      ([key, items]) =>
        `<h2>${key}</h2><div class="grid">${items
          .map((r) => `<figure><img src="${r.file}"><figcaption>${r.app}</figcaption></figure>`)
          .join("")}</div>`,
    )
    .join("\n");
  await writeFile(
    join(outDir, "index.html"),
    `<!doctype html><meta charset="utf-8"><title>Rocktier UI shots</title>
<style>
  body{margin:0;padding:24px;background:#0b0b0c;color:#e8e8ea;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif}
  h2{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#8a8a90;margin:28px 0 12px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:18px}
  figure{margin:0}
  img{width:100%;display:block;border-radius:10px;border:1px solid #2a2a2e;box-shadow:0 8px 24px rgba(0,0,0,.5)}
  figcaption{font-size:11px;color:#8a8a90;margin-top:6px}
</style>
${grid}`,
  );

  const bad = results.filter((r) => r.problems && r.problems.length);
  const workingCount = allPng.filter((f) => f.endsWith("-working.png")).length;
  console.log(`\n输出 ${out}/ ，共 ${allPng.length} 张（其中工作态 ${workingCount} 张）`);
  if (bad.length) {
    console.log(`\n需要注意 ${bad.length} 张：`);
    for (const r of bad) for (const p of r.problems) console.log(`  ${r.app}-${r.theme}-${r.state || "empty"}  ${p}`);
  }
  if (summary && repo) {
    await writeFile(summary, summaryMarkdown(results, repo, themes, states), "utf8");
    console.log(`summary → ${summary}`);
  }
  // 有白屏 / 主题没生效时以非零退出，好让 CI 红
  const fatal = bad.some((r) => r.problems.some((p) => /白屏|data-theme/.test(p)));
  // --strict 才让「小字对比度不足」变成失败：首屏里还有不少待打磨处，
  // 默认只报告，免得截图工作流天天红。
  const lowTotal = results.reduce((n, r) => n + (r.lowContrast?.length || 0), 0);
  if (measure) {
    console.log(`\n对比度实测：${lowTotal === 0 ? "首屏无可测的不足项" : `${lowTotal} 处低于 WCAG 阈值`}`);
  }
  process.exit(fatal || (strict && measure && lowTotal > 0) ? 1 : 0);
}

main();
