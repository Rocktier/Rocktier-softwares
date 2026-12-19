// §二-2 ②「OCR 可编辑 + 导出链路」的接线判据（P2 的硬条件）：
// 改过的行必须真的进得了三种导出，而不是只在界面上看着改了。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8").replace(/\r\n/g, "\n");

const app = read("ui/app.js");
const html = read("ui/index.html");
const i18n = read("ui/i18n.js");
const rs = read("src-tauri/src/commands.rs");
const main = read("src-tauri/src/main.rs");

const en = i18n.slice(i18n.indexOf("  en: {"), i18n.indexOf("  zh: {"));
const zh = i18n.slice(i18n.indexOf("  zh: {"));
const render = app.slice(app.indexOf("function renderProofread()"));
const renderBody = render.slice(0, render.indexOf("\n}"));

test("校对行就地可改，选行不再重建整列", () => {
  assert.match(renderBody, /createElement\("input"\)/, "校对行仍是只读 span");
  assert.match(renderBody, /className = "proofread-input"/, "没有 .proofread-input");
  assert.match(renderBody, /setAttribute\("aria-label", t\("proofreadEditAria"\)\)/,
    "输入框没名字，读屏只知道有个框");
  assert.match(renderBody, /proofEdits\.set\(line\.key, v\)/, "改动没记进 proofEdits");
  assert.match(renderBody, /li\.addEventListener\("click", \(\) => selectProofLine\(line\.key\)\)/,
    "点行仍走老路");
  assert.doesNotMatch(renderBody, /renderProofread\(\);/,
    "点击里重渲染会抢走正在输入的光标");
  assert.match(app, /function selectProofLine\(key\)/, "没有 selectProofLine");
});

test("导出前把改动落到后端，四条路一个都不漏", () => {
  assert.match(app, /const edits = \[\.\.\.proofEdits\.entries\(\)\]\.map/, "没有把 Map 变成后端要的数组");
  assert.match(app, /key\.split\(":"\)\.map\(Number\)/, "行键没拆回 {page,index}");
  assert.match(app, /invoke\("ocr_apply_edits", \{ edits \}\)/, "前端没调用 ocr_apply_edits");
  assert.equal((app.match(/await applyProofEditsOrAbort\(\)/g) ?? []).length, 4,
    "导出闸门数量不对：TXT／Word／PDF／复制都要过");
  for (const id of ["docx", "txt", "pdf", "copy"]) {
    const at = app.indexOf(`el("${id}").addEventListener`);
    assert.notEqual(at, -1, `找不到 ${id} 的导出入口`);
    assert.ok(app.slice(at, at + 1400).includes("applyProofEditsOrAbort"),
      `${id} 这条导出路没经过闸门`);
  }
  // 复制没有保存对话框，闸门必须紧跟在 running 守卫之后
  const copy = app.slice(app.indexOf('el("copy").addEventListener'));
  assert.match(copy.slice(0, 260), /if \(!job \|\| running\) return;\n  if \(!\(await applyProofEditsOrAbort\(\)\)\) return;/,
    "复制文本绕过了改动");
});

test("Rust 侧三处数据一起改，命令已注册", () => {
  assert.match(rs, /pub fn ocr_apply_edits\(state: State<'_, AppState>, edits: Vec<LineEdit>\) -> Result<usize, String>/,
    "命令签名不符");
  assert.match(rs, /line\.insert\("text"\.into\(\), serde_json::Value::String\(e\.text\.clone\(\)\)\);/,
    "没改 blocks 里的行文字");
  assert.match(rs, /"words"\.into\(\)/, "没压 words —— writer 优先吃逐词框，只改 text 的话 PDF 文字层还是原文");
  assert.match(rs, /boxed\.text = e\.text;/, "没改 line_boxes —— Word 导出走的是它");
  assert.match(rs, /job\.page_text\.get_mut\(\*p\)/, "没重建 page_text —— TXT 与复制走的是它");
  assert.match(rs, /_ => continue,\n            \};/, "越界的行必须丢弃而不是塞进别的页");
  assert.match(main, /commands::ocr_apply_edits,/, "命令没进 invoke_handler");
});

test("只有被改过的页才重建正文（原生文字层的页不能被识别草稿顶掉）", () => {
  const fn = rs.slice(rs.indexOf("pub fn ocr_apply_edits"));
  const body = fn.slice(0, fn.indexOf("\n}\n"));
  assert.match(body, /for p in dirty\.iter\(\)/, "重建没有按 dirty 走");
  assert.ok(body.indexOf("for p in dirty.iter()") > body.indexOf("for e in edits"),
    "重建必须排在写入之后");
  assert.equal((body.match(/\.push\(serde_json::json!\(\[\]\)\)/g) ?? []).length, 0,
    "命令不该往 blocks 里追加新行");
});

test("样式与文案跟着走", () => {
  assert.doesNotMatch(html, /\.proofread-text \{/, "死样式没随只读 span 一起清掉");
  assert.match(html, /\.proofread-input:focus \{/, "输入框没有聚焦态");
  assert.match(html, /li\[data-edited\]/, "改过的行没有视觉标记");
  assert.match(html, /\.proofread-edited \{[\s\S]{0,80}font-variant-numeric: tabular-nums/,
    "计数不等宽，边改边跳动");
  assert.match(html, /id="proofread-edited" class="proofread-edited" hidden/, "计数条默认必须收起");
  for (const k of ["proofreadEditHint", "proofreadEditAria", "proofreadEdited", "proofApplied", "proofApplyFailed"]) {
    assert.ok(en.includes(`${k}:`), `en 缺 ${k}`);
    assert.ok(zh.includes(`${k}:`), `zh 缺 ${k}`);
  }
});
