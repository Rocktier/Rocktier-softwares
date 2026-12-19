// §二-2 ②「激活主画布」接线判据：聚合读数必须在列表旁边、只有一套数；
// Before/After 先行内展开；空态要有 Try Sample 且后端命令真的注册了。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const read = (p) => readFileSync(join(root, p), "utf8").replace(/\r\n/g, "\n");

const app = read("src/App.tsx");
const css = read("src/styles.css");
const lib = read("src-tauri/src/lib.rs");

test("聚合读数带在主画布，且排在表头之前", () => {
  const band = app.indexOf('className="band"');
  const head = app.indexOf('className="table-head"');
  assert.notEqual(band, -1, "主画布没有 .band");
  assert.notEqual(head, -1, "找不到表头，顺序无从判断");
  assert.ok(band < head, ".band 必须在表头之上，否则读数沉在列表下面");
  assert.match(app, /const totalIn = written\.reduce/, "带的总量没走 written 判据");
  assert.match(app, /const totalOut = written\.reduce/, "输出总量缺失");
});

test("省了多少只有一套数（右栏 .summary 已下线）", () => {
  assert.doesNotMatch(app, /className="summary"/, "右栏 .summary 仍在 —— 两处读数迟早打架");
  assert.doesNotMatch(css, /^\.summary\s*\{/m, "死样式未随 .summary 一起清掉");
  assert.match(css, /\.band\s*\{/, "styles.css 缺 .band");
  for (const cls of [".band-big", ".band-num", ".band-pct"]) {
    assert.ok(css.includes(cls), `${cls} 缺定义`);
  }
  // 家族 tabular-nums 闸门：读数必须等宽，否则批量跑时数字跳动
  const bandBlock = css.slice(css.indexOf(".band"), css.indexOf(".run-summary"));
  assert.equal((bandBlock.match(/font-variant-numeric: tabular-nums/g) ?? []).length >= 3, true,
    ".band 里的数字类必须用 tabular-nums");
});

test("Before/After 先行内展开，模态退为放大查看", () => {
  assert.match(app, /const toggleRowCompare = useCallback/, "没有行内展开函数");
  assert.match(app, /aria-expanded=\{expandPath === f\.path\}/, "↔ 按钮没声明展开态");
  assert.match(app, /className="row-cmp"/, "行内对比面板缺失");
  assert.match(app, /onClick=\{\(\) => openCompare\(f\.path, r!\.outputPath\)\}/, "「放大查看」仍要能开模态");
  assert.match(css, /\.row-cmp \.cmp-canvas \{[\s\S]{0,60}height: 240px/, "行内画布没高度，绝对定位的图会塌成 0");
});

test("空态 Try Sample 三段齐全：按钮、命令、素材", () => {
  assert.match(app, /invoke<string>\("sample_image"\)/, "空态按钮没调用 sample_image");
  assert.match(app, /className="secondary empty-sample"/, "空态没有试用样张入口");
  assert.match(lib, /fn sample_image\(app: tauri::AppHandle\)/, "Rust 侧没有 sample_image 命令");
  assert.match(lib, /generate_handler!\[[\s\S]*?sample_image,/, "sample_image 没注册进 invoke_handler");
  assert.doesNotMatch(lib, /pub fn sample_image/, "命令加 pub 会撞 E0255（本仓约定）");
  const asset = join(root, "src", "sample-image.png");
  assert.ok(existsSync(asset), "include_bytes! 的样张不在仓里 —— CI 会编译失败");
  assert.ok(statSync(asset).size > 10_000, "样张太小，不像真实文件");
});
