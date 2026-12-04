// 结构契约 —— 重设计后的界面与 app.js 接线必须对得上。
//
// 为什么需要它：这一版把 814 行内联样式换成了新壳，同时删掉了 8 个控件。
// 「删了控件但 app.js 还在用」不会让 vite 构建失败，也不会让 CI 报错 ——
// 只会在用户拖进第一张图的时候抛 null 异常，页面白掉。2026-10-21 的
// v1.9.14 事故就是这一类（body 被删、构建照绿）。
//
// 判据全部是静态文本比对，零依赖，node --test 直接跑。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");

const html = read("src/index.html");
const app = read("src/app.js");
const css = read("src/styles/macos.css");
const i18n = read("src/i18n.js");
const quicklook = read("src/quicklook.js");

/** app.js 里 $("#id") 静态取到的所有 id */
function referencedIds() {
  const ids = new Set();
  for (const m of app.matchAll(/\$\("#([a-zA-Z0-9_-]+)"\)/g)) ids.add(m[1]);
  return ids;
}

/** index.html 里声明过的所有 id */
function declaredIds() {
  const ids = new Set();
  for (const m of html.matchAll(/\sid="([a-zA-Z0-9_-]+)"/g)) ids.add(m[1]);
  return ids;
}

test("app.js 取用的每个 id 都存在于 index.html", () => {
  const declared = declaredIds();
  // 这些是运行时才创建的元素，或由别处注入
  const runtimeOnly = new Set(["more-menu", "batch-warning", "ql-frame"]);
  const missing = [...referencedIds()].filter(
    (id) => !declared.has(id) && !runtimeOnly.has(id),
  );
  assert.deepEqual(missing, [], `index.html 缺这些元素: ${missing.join(", ")}`);
});

test("已移除的旧控件不得在界面里复活", () => {
  const removed = [
    "quality-pills",   // 三颗药丸 → 一个系统下拉
    "quality-val",     // 质量数值由下拉文字承担
    "chk-recursive",   // → 拖入文件夹时问一次
    "chk-delete",      // → ⋯ 菜单 + 转换前确认
    "chk-structure",   // → 与递归绑定，不再独立
    "chk-lossless",    // → 质量下拉第四项
    "naming-pills",    // → 固定 basename + 撞名确认
    "output-dir",      // → 底栏路径摘要
    "dir-btn",
    "dir-clear",
    "dropzone",        // → 拖放走窗口级事件，整窗都是投放区
    "stats-panel",     // → 检查器 · Batch
    "file-list-header",
    // lang-toggle 于 2026-11-24 撤回：八款统一要有工具栏语言入口，
    // pic2webp 当时是唯一只能从原生菜单换语言的一款。判据见下方「必须有」那条。
  ];
  const survivors = removed.filter((id) => html.includes(`id="${id}"`));
  assert.deepEqual(survivors, [], `这些旧控件还在 index.html 里: ${survivors.join(", ")}`);
});

test("经典控件在新壳里都在位", () => {
  const required = [
    "quality-menu", "status-dot", "file-list", "file-count-text", "clear-btn",
    "folder-btn", "convert-btn", "btn-text", "progress-bar-container",
    "progress-bar-fill", "progress-text", "path-btn", "path-text",
    "inspector", "inspector-btn", "chk-resize", "resize-w", "resize-h",
    "resize-mode", "stat-saved", "stat-success", "stat-skip", "stat-fail",
    "retry-all-btn", "status-text", "status-meta", "theme-toggle",
    "ql-overlay", "ql-image",
  ];
  const declared = declaredIds();
  const missing = required.filter((id) => !declared.has(id));
  assert.deepEqual(missing, [], `新壳缺这些元素: ${missing.join(", ")}`);
});

test("两个 module 入口仍在（2026-10-21 白屏事故的判据）", () => {
  assert.match(html, /<script type="module" src="\/app\.js"><\/script>/);
  assert.match(html, /<script type="module" src="\/updates\.js"><\/script>/);
  assert.match(html, /<\/body>\s*<\/html>/);
});

test("样式加载顺序：母版快照在前，数值层在后", () => {
  const iTokens = html.indexOf("./styles/tokens.css");
  const iMac = html.indexOf("./styles/macos.css");
  assert.ok(iTokens > -1 && iMac > -1, "两份样式表都要引用");
  assert.ok(iTokens < iMac, "macos.css 必须在 tokens.css 之后，否则覆盖不生效");
});

test("数值层确实换成了 macOS 档（圆角 / 时长 / 系统色）", () => {
  assert.match(css, /--radius-sm:\s*5\.5px/);
  assert.match(css, /--radius-md:\s*8px/);
  assert.match(css, /--dur-hover:\s*100ms/);
  assert.match(css, /--dur-state:\s*160ms/);
  assert.match(css, /--accent:\s*#007aff/i);
  assert.match(css, /--red:\s*#ff3b30/i);
});

test("唯一抬头呼吸灯三档语义齐备", () => {
  const tokens = readFileSync(new URL("../src/styles/tokens.css", import.meta.url), "utf8");
  assert.match(tokens, /\.breath-lamp\[data-state="busy"\]/);
  assert.match(tokens, /\.breath-lamp\[data-state="done"\]/);
  assert.match(tokens, /@keyframes\s+dot-breath-idle/);
  assert.match(tokens, /@keyframes\s+dot-breath-busy/);
  assert.match(tokens, /prefers-reduced-motion[\s\S]*\.breath-lamp-core\s*\{\s*animation:\s*none\s*!important/);
});

test("数值层不得复刻 .icon-btn 基座（家族闸门规则 2b）", () => {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const hit = stripped.match(/^(?:button)?\.icon-btn(?::[\w-]+|::[\w-]+|\[[^\]]*\])*(?:\s+svg)?\s*\{/m);
  assert.equal(hit, null, ".icon-btn 只允许在 tokens.css 快照里定义");
});

test("quicklook 模块导出初始化函数，且被 app.js 调用", () => {
  assert.match(quicklook, /export function initQuickLook/);
  assert.match(app, /initQuickLook\(\{/);
});

test("中英词条键集合一致（新增串必须两边都有）", () => {
  const pick = (block) => [...block.matchAll(/^\s*"([a-zA-Z0-9_-]+)":/gm)].map((m) => m[1]);
  const enStart = i18n.indexOf("en: {");
  const zhStart = i18n.indexOf("zh: {");
  assert.ok(enStart > -1 && zhStart > enStart, "i18n 里找不到 en/zh 两个块");
  const en = new Set(pick(i18n.slice(enStart, zhStart)));
  const zh = new Set(pick(i18n.slice(zhStart)));
  const missingZh = [...en].filter((k) => !zh.has(k));
  const missingEn = [...zh].filter((k) => !en.has(k));
  assert.deepEqual(missingZh, [], `中文缺词条: ${missingZh.join(", ")}`);
  assert.deepEqual(missingEn, [], `英文缺词条: ${missingEn.join(", ")}`);
});

test("重设计新增的词条都在", () => {
  const keys = ["convert-n", "add-images", "confirm-recursive", "mi-clear-all",
    "mi-include-subfolders", "mi-remove-originals", "section-size",
    "section-batch", "section-images", "section-source"];
  const missing = keys.filter((k) => !i18n.includes(`"${k}":`));
  assert.deepEqual(missing, [], `缺词条: ${missing.join(", ")}`);
});

test("app.js 里 t(\"…\") 用到的每个键都在字典里", () => {
  // 拼错词条不会抛错，只会把键名原样显示给用户（本次就把 update.check
  // 写成了 check-update，界面会冒出「check-update」这行字）。
  const en = i18n.slice(i18n.indexOf("en: {"), i18n.indexOf("zh: {"));
  const used = new Set([...app.matchAll(/\bt\("([a-zA-Z0-9_.-]+)"/g)].map((m) => m[1]));
  const missing = [...used].filter((k) => !en.includes(`"${k}":`));
  assert.deepEqual(missing, [], `这些键在 en 字典里不存在: ${missing.join(", ")}`);
});

// ─── 语言：跟随系统，工具栏不放选择器（2026-11-07 用户拍板）─────────
//
// 判据存在的理由：删掉切换控件却留着半年前存下的 `rocktier.lang`，
// 会造出一个用户再也改不回来的孤儿偏好 —— 界面看着像「跟随系统」，
// 实际被 localStorage 钉死。这类错没有报错，只能靠契约盯。

// 判据于 2026-11-24 反转：八款统一要有工具栏语言入口（此前 pic2webp 是唯一
// 只能从原生菜单换语言的一款）。现在必须断言「有」——只删断言不改判据的话，
// 下一次重构会把这枚按钮悄悄删掉，八款又缺一个，而且没有任何测试会红。
test("标题栏必须有语言切换入口（家族统一 2026-11-24）", () => {
  assert.ok(html.includes('id="lang-toggle"'), "标题栏缺语言切换按钮");
  assert.ok(/langToggle\?\.addEventListener\("click"/.test(app), "语言按钮没有接线");
  // 切换必须连原生菜单一起重建，否则工具栏换了语言、菜单还是旧的
  assert.ok(/build_menu/.test(app), "切换语言必须重建原生菜单");
});

test("界面语言由系统决定，不再读应用内保存的手动偏好", async () => {
  const m = await import("../src/i18n.js");
  assert.equal(typeof m.detectSystemLang, "function",
    "i18n.js 必须导出 detectSystemLang（纯函数，零依赖可验收）");
  assert.equal(m.detectSystemLang(["zh-CN", "en-US"]), "zh");
  assert.equal(m.detectSystemLang(["zh-TW"]), "zh", "繁体区暂回退简体中文词条");
  assert.equal(m.detectSystemLang(["en-US", "zh-CN"]), "en");
  assert.equal(m.detectSystemLang(["ja-JP", "en-US"]), "en", "按偏好顺序落到第一个支持语种");
  assert.equal(m.detectSystemLang([]), "en", "取不到系统语言时回落家族默认英文");
  const body = i18n.slice(i18n.indexOf("export function initLang"), i18n.indexOf("export function getLang"));
  assert.ok(!/getItem\(\s*["']rocktier\.lang/.test(body),
    "initLang 不得再读 rocktier.lang，否则旧偏好会变成删不掉的孤儿状态");
});

// ─── 2026-12-01：Grok 建议审核后成立的三处交互 bug（阶段 302）──────
// 判据全部静态文本断言：与其余判据同风格，零依赖，Windows/Linux 行尾无关。

test("unsupported-heic 中文文案不得出现 macOS 专有应用名", () => {
  // 这条提示只在 Windows/Linux 触发（macOS 走系统 ImageIO 已支持 HEIC）。
  // 让 Windows 用户「去预览/照片里导出」等于给了一条做不到的指引。
  const zh = i18n.slice(i18n.indexOf("\n  zh: {"));
  const m = zh.match(/"unsupported-heic":\s*"([^"]*)"/);
  assert.ok(m, "中文词条里找不到 unsupported-heic");
  assert.doesNotMatch(
    m[1],
    /预览|照片|Preview|Photos/,
    "unsupported-heic 中文文案串台：Windows 用户看不到 macOS 的「预览/照片」",
  );
  assert.doesNotMatch(m[1], /专利许可/, "「专利许可限制」属自曝，不写给用户");
});

test("全失败批次不得触发庆祝动画", () => {
  // convert-done 里 pulse 必须带成功条件，否则一批全失败也脉冲，
  // 用户会以为转换成功。判据盯「pulse 前有没有 ok_count/saved 条件」。
  const i = app.indexOf('listen("convert-done"');
  assert.notEqual(i, -1, "找不到 convert-done 监听");
  const b = app.slice(i, i + 2200);
  const pulseAt = b.indexOf('inspector.classList.add("pulse")');
  assert.notEqual(pulseAt, -1, "convert-done 里找不到 pulse 调用");
  const before = b.slice(0, pulseAt);
  assert.match(
    before,
    /event\.payload\.success_count\s*>\s*0\s*&&\s*event\.payload\.saved\s*>\s*0/,
    "pulse 无条件触发：全失败批次也会庆祝",
  );
});

test("取消转换时按钮必须给出文字反馈并防连点", () => {
  // 只加 cancel-mode 换配色，按钮文字仍是「转换 n 张图片」——用户看不出点中了。
  // 防连点不能靠 disabled：disabled 会挡住 click 处理器，取消动作本身发不出去。
  // 用已有的 cancelPending latch 做 guard：已在取消中就不再重复 invoke。
  const i = app.indexOf("function updateConvertBtn");
  assert.notEqual(i, -1, "找不到 updateConvertBtn");
  const fn = app.slice(i, i + 700);
  assert.match(fn, /cancelPending[\s\S]{0,200}canceling|isConverting[\s\S]{0,300}canceling/,
    "取消态按钮文字没切到「正在取消…」");
  const click = app.slice(app.indexOf('convertBtn.addEventListener("click"'), app.indexOf('convertBtn.addEventListener("click"') + 600);
  assert.match(click, /if\s*\(\s*isConverting\s*\)\s*\{[\s\S]{0,200}return/,
    "点击处理没有 cancelPending guard，连点会重复 invoke cancel_convert");
  const zh = i18n.slice(i18n.indexOf("\n  zh: {"));
  assert.match(zh, /"canceling":\s*"正在取消/, "缺 canceling 中文词条");
});

test("状态栏完成态的节省汇总必须带百分比", () => {
  // 每行已有 −38% badge，后端 stats.saved_pct 也算好了，
  // 但状态栏汇总只说「共节省 12.4 MB」——用户还得自己算省了多少。
  const i = app.indexOf("function updateStatusbar");
  assert.notEqual(i, -1, "找不到 updateStatusbar");
  const fn = app.slice(i, i + 1600);
  assert.match(fn, /saved_pct/, "状态栏汇总没用后端的 saved_pct");
  assert.match(fn, /statusbar-final-saved-pct|saved-pct/, "缺百分比汇总的 i18n 键");
  assert.match(i18n, /"statusbar-final-saved-pct":\s*"[\s\S]{0,40}\{pct\}/, "缺 saved-pct 词条");
});

test("失败明细行必须可点击定位到左侧源文件行", () => {
  const i = app.indexOf("function renderFailList");
  assert.notEqual(i, -1, "找不到 renderFailList");
  const fn = app.slice(i, i + 1800);
  assert.match(fn, /addEventListener\(\s*["']click["']/, "失败行没有 click 监听");
  assert.match(fn, /scrollIntoView/, "点失败行没滚动到源文件行");
  assert.match(fn, /dataset\.path|data-path/, "失败行没带 data-path，定位不到对应文件");
});

test("失败文件行必须有颜色之外的第二通道", () => {
  // R4 家族规则：不能只靠颜色。去色截图里 status-failed 与 done 无从区分。
  const css = read("src/styles/macos.css");
  assert.match(
    css,
    /\.status-failed\s*\{[^}]*border-left|border-inline-start/,
    "失败状态没有左边线/badge 这类非颜色通道",
  );
});

// ─── 2026-12-01 用户松口后追加的三条（阶段 305）──────

test("空态不得撑满整列：限制在视口中上部 40–55vh", () => {
  const rule = css.match(/\.file-list\.is-empty\s+\.empty-state\s*\{([^}]*)\}/);
  assert.ok(rule, "找不到 .file-list.is-empty .empty-state 规则");
  assert.doesNotMatch(rule[1], /flex:\s*1\s*[;}]/, "空态仍用 flex:1 撑满整列");
  const mh = rule[1].match(/max-height:\s*(\d+)vh/);
  assert.ok(mh, "空态没设 max-height: Nvh 上限");
  const vh = Number(mh[1]);
  assert.ok(vh >= 40 && vh <= 55, `空态上限 ${vh}vh 不在 40–55 区间`);
});

test("状态栏必须在自定义目录时回显缩短路径", () => {
  const i = app.indexOf("function updateStatusMeta");
  assert.notEqual(i, -1, "找不到 updateStatusMeta");
  const fn = app.slice(i, i + 1000);
  assert.match(fn, /selectedDir/, "updateStatusMeta 没判断 selectedDir");
  assert.match(fn, /statusbar-output-dir/, "没用输出目录回显的 i18n 键");
  const hits = [...i18n.matchAll(/"statusbar-output-dir":\s*"[^"]*\{dir\}/g)];
  assert.ok(hits.length >= 2, "statusbar-output-dir 中英词条不齐");
});

test("底栏主按钮 height 必须为 30px（与空态 CTA 同高，层级正确）", () => {
  const m = css.match(/\.btn-primary\s*\{([^}]*)\}/);
  assert.ok(m, "找不到 .btn-primary 规则");
  assert.match(m[1], /height:\s*30px/, "主按钮仍是 24px，次操作比主操作还高");
});

// ─── 2026-12-02 D-214 ②③：跳过要说清原因，变大不许叫「Saved」──────
// 装机跑真实 HEIC 时暴露：①三种成因（更大 / 超体积 / 超像素）全渲染成同一句
// 「WebP not smaller, skipped」；②无损 HEIC 2.4 MB→11 MB 界面写 `Saved 11055 KB`，
// 语义方向反了。判据只看源码文本，零依赖。

const rust = read("src-tauri/src/lib.rs");

test("跳过必须分因：后端不许再发裸 \"skipped\" reason", () => {
  assert.doesNotMatch(
    rust,
    /emit_progress\(app_handle,\s*src_path,\s*"skipped",\s*"skipped"/,
    "还有跳过路径复用裸 \"skipped\"，用户看不出是哪种原因",
  );
  assert.match(rust, /"skipped_bigger"/, "缺「产出更大」的跳过原因");
  assert.match(rust, /"skipped_same_file"/, "缺「输出即源文件」的跳过原因");
});

test("三种跳过原因各配中英词条", () => {
  for (const key of ["msg-skipped-bigger", "msg-skipped-same"]) {
    const hits = [...i18n.matchAll(new RegExp(`"${key}":\\s*"`, "g"))];
    assert.equal(hits.length, 2, `${key} 中英词条不齐（${hits.length} 条）`);
  }
});

test("跳过文案要能一屏看全：英文不超过 40 字符", () => {
  for (const key of ["msg-skipped", "msg-skipped-bigger", "msg-skipped-same"]) {
    const m = i18n.match(new RegExp(`"${key}":\\s*"([^"]+)"`));
    assert.ok(m, `缺词条 ${key}`);
    assert.ok(m[1].length <= 40, `${key} 长 ${m[1].length} 字符，卡片里会被截断`);
  }
});

test("变大时不许说 Saved：后端要发 grew 前缀且 delta 不许 clamp 成 0", () => {
  assert.match(rust, /"grew:\{\}kb"/, "后端没有 grew 消息前缀");
  assert.doesNotMatch(rust, /saved_bytes\s*=\s*\(original_size\s*-\s*new_size\)\.max\(0\)/,
    "delta 被 max(0) 吃掉，前端拿不到「变大了多少」");
});

test("变大时瓦片显示 原图 → 产物 + 加号徽标", () => {
  const i = app.indexOf("function pctBadge");
  assert.ok(i !== -1, "找不到 pctBadge");
  const fn = app.slice(i, i + 600);
  assert.match(fn, /savedPct\s*<\s*0/, "pctBadge 没处理负百分比");
  assert.match(fn, /\+\$\{/, "变大没有 +N% 的加号徽标");
  const j = app.indexOf("function sizeLineText");
  assert.ok(j !== -1, "找不到 sizeLineText");
  assert.match(app.slice(j, j + 700), /savedBytes\s*<\s*0|savedBytes\s*!==\s*0/,
    "sizeLineText 只认正 delta，变大时落回 message 分支");
});

test("状态行允许两行，长了不再一刀切掉", () => {
  const m = css.match(/\.file-size\s*\{([^}]*)\}/);
  assert.ok(m, "找不到 .file-size 规则");
  assert.doesNotMatch(m[1], /white-space:\s*nowrap/, "仍是 nowrap，长文案必然被省略号吃掉");
  assert.match(css, /-webkit-line-clamp:\s*2/, "没有两行上限");
});

// ─── 2026-12-02 阶段 312：NSIS 装完「打开方式」里看不到本程序 ──────
// 实测 1.10.3：`.jpg` 默认值 = `Rocktier JPEG`，但 OpenWithProgids 键不存在，
// Windows 的「打开方式」候选只认那个键。钩子文件里每个扩展名与 ProgID 必须
// 与 tauri.conf.json 的声明逐字对得上，否则写进去的是不存在的 ProgID。

const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
const hooks = read("src-tauri/windows/hooks.nsh");

test("NSIS 钩子已接进 tauri.conf", () => {
  assert.equal(conf.bundle.windows.nsis.installerHooks, "windows/hooks.nsh");
});

test("每个声明的扩展名都在钩子里写了 OpenWithProgids", () => {
  const pairs = conf.bundle.fileAssociations.flatMap((a) => (a.ext ?? []).map((e) => [e, a.name]));
  assert.ok(pairs.length >= 8, `只声明了 ${pairs.length} 个扩展名`);
  for (const [ext, name] of pairs) {
    const line = `WriteRegStr SHCTX "Software\\Classes\\.${ext}\\OpenWithProgids" "${name}" ""`;
    assert.ok(hooks.includes(line), `钩子缺 ${ext} → ${name}`);
    const del = `DeleteRegValue SHCTX "Software\\Classes\\.${ext}\\OpenWithProgids" "${name}"`;
    assert.ok(hooks.includes(del), `卸载没清 ${ext} → ${name}`);
  }
});

// ─── 2026-12-02 失败明细「前 50 条」不可展开 ─────────────────────────
// 1000 张批量跑完失败 200 张时，列表只显示 50 条 + 一句「另有 150 项，导出清单可看全部」。
// 用户要先导出 txt、再回头找——而左边文件列表本来就能定位。改成可展开。

test("失败明细支持展开全部，不再硬截 50 条", () => {
  assert.match(app, /failListExpanded/, "没有展开状态，仍是写死 50 条");
  assert.doesNotMatch(app, /items\.slice\(0,\s*50\)/, "slice 仍写死 50");
});

test("展开与收起都有中英词条", () => {
  for (const key of ["fail-show-all", "fail-collapse"]) {
    const hits = [...i18n.matchAll(new RegExp(`"${key}":\\s*"`, "g"))];
    assert.equal(hits.length, 2, `${key} 中英不齐（${hits.length}）`);
  }
});
