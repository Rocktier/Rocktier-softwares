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
 * 注入的 mock 只为让页面不崩：Tauri 的命令一律返回 null / 空数组。
 * 因此截到的是「空态骨架」，不是「有内容的界面」。这正是 R6 空态三件套
 * 需要被看见的地方，也是每款第一屏真实的样子（新用户装完就是这个画面）。
 *
 * 用法：
 *   node docs/rocktier/tools/ui-shots.mjs --all
 *   node docs/rocktier/tools/ui-shots.mjs --app pdf --app write
 *   node docs/rocktier/tools/ui-shots.mjs --all --theme dark
 *
 * 环境变量：
 *   CHROME_PATH  Chromium/Chrome 可执行文件（缺省自动探测）
 *   SHOT_SCALE   设备像素比，默认 2（retina）
 */

import { createServer } from "node:http";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { createRequire } from "node:module";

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

/* ── Tauri mock ──────────────────────────────────────────────────────
   两条路线：v2 的 `__TAURI_INTERNALS__`（React 那几款用 @tauri-apps/api）
   与 `withGlobalTauri` 的 `window.__TAURI__`（OCR / Pic2WebP 的 vanilla 代码）。
   两边都注入，谁用谁取。 */
const MOCK = `
(() => {
  let cbId = 0;
  const callbacks = new Map();
  const answer = (cmd, args) => {
    // 事件系统：listen 必须回一个 id，否则 await listen 永远悬着，后续初始化不跑。
    if (cmd === "plugin:event|listen") return cbId;
    if (cmd === "plugin:event|unlisten") return null;
    if (cmd === "plugin:event|emit") return null;
    // 少数启动即问环境的命令，给真值比给 null 更接近真机
    if (cmd === "plugin:os|platform") return "macos";
    if (cmd === "plugin:window|theme") return "dark";
    if (cmd === "plugin:window|is_maximized") return false;
    if (cmd === "is_dir") return false;
    if (cmd === "initial_file") return null;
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
function summaryMarkdown(results, repo, themeOrder) {
  const sha = (process.env.GITHUB_SHA || "").slice(0, 7);
  const ver = sha || String(Date.now());
  const head = `## UI 截图${sha ? `（\`${sha}\`）` : ""}\n\n`;
  const intro =
    "Chromium 无 Tauri 运行时渲染，命令一律 mock 成 null —— 所以是**空态骨架**，" +
    "正好是每款装完第一眼的样子。真机 vibrancy 透光仍需装包抽检。\n\n";
  // 用表格而不是 <div style="grid">：job summary 的 HTML 白名单会剥掉 style，
  // 网格会退化成一条竖图。两列 markdown 表格是 GFM 原生的，稳定。
  const sections = themeOrder
    .map((t) => {
      const items = results.filter((r) => r.theme === t && r.file);
      if (!items.length) return "";
      const rows = [];
      for (let i = 0; i < items.length; i += 2) {
        const pair = items.slice(i, i + 2);
        const cells = pair.map((r) => {
          const url = `https://raw.githubusercontent.com/${repo}/ui-shots/${r.file.split("/").pop()}?v=${ver}`;
          return `![${r.app}](${url})`;
        });
        while (cells.length < 2) cells.push("");
        rows.push(`| ${cells.join(" | ")} |`);
      }
      return `### ${t}\n\n| | |\n|---|---|\n${rows.join("\n")}\n`;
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
      (mock, t) => {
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
    );
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle0", timeout: 30000 });
    // 等字体 + 入场动画落定；tokens.css 的 --dur-enter 是 220ms，留两倍余量
    await page.evaluate(() => document.fonts?.ready).catch(() => {});
    await new Promise((r) => setTimeout(r, 700));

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
    const file = join(outDir, `${app}-${theme}.png`);
    await page.screenshot({ path: file });
    const kb = Math.round((await stat(file)).size / 1024);
    const blank = info.chars < 12 && info.nodes < 40;
    console.log(
      `  ${blank ? "?" : "✓"} ${app}-${theme}.png  ${cfg.w}×${cfg.h}@${scale}x  ` +
        `theme=${info.theme} 文字${info.chars}字 节点${info.nodes} canvas=${info.canvas} ${kb}KB`,
    );
    if (blank) problems.push("疑似白屏（文字 < 12 且节点 < 40）");
    if (info.theme !== theme) problems.push(`data-theme=${info.theme}，期望 ${theme}`);
    return { app, theme, file, problems, lowContrast, ...info };
  } finally {
    await page.close();
    server.close();
  }
}

async function main() {
  const { apps, themes, out, scale, summary, repo, measure, strict } = parseArgs(process.argv.slice(2));
  if (apps.length === 0) {
    console.error("用法：node docs/rocktier/tools/ui-shots.mjs --all | --app <id> …");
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
      for (const theme of themes) {
        try {
          const r = await shoot(browser, app, theme, outDir, scale, { measure });
          if (r) results.push(r);
        } catch (e) {
          console.log(`  ✗ ${app}-${theme}：${e.message.split("\n")[0]}`);
          results.push({ app, theme, problems: [e.message] });
        }
      }
    }
  } finally {
    await browser.close();
  }

  // 索引页：把 16 张并排，方便一口气看完一整套主题
  const byTheme = (t) => results.filter((r) => r.theme === t && r.file);
  const grid = themes
    .map(
      (t) => `<h2>${t}</h2><div class="grid">${byTheme(t)
        .map((r) => `<figure><img src="${r.file.split("/").pop()}"><figcaption>${r.app}</figcaption></figure>`)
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
  console.log(`\n输出 ${out}/ ，共 ${results.filter((r) => r.file).length} 张`);
  if (bad.length) {
    console.log(`\n需要注意 ${bad.length} 张：`);
    for (const r of bad) for (const p of r.problems) console.log(`  ${r.app}-${r.theme}  ${p}`);
  }
  if (summary && repo) {
    await writeFile(summary, summaryMarkdown(results, repo, themes), "utf8");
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
