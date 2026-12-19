// 阶段 344 · P2-7：PDF 900×600 下压缩/导出面板不能溢出可视区。
//
// 根因是 flex 布局的经典坑：.modal 有 max-height + overflow:hidden，
// 但 .modal-body 默认 min-height:auto —— 内容一高就撑破容器，页脚按钮
// 被裁掉，看起来像「面板比窗口还高」。
//
// 判据：
//   ① .modal 仍受视口高度约束；
//   ② .modal-body 是 flex:1 + min-height:0 + overflow-y:auto（能收缩、能滚）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const CSS = readFileSync(join(APP, "src/styles/app.css"), "utf8");

/** 抓一个选择器规则的 body（第一层花括号）。 */
function ruleBody(selector) {
  const at = CSS.indexOf(`\n${selector} {`);
  if (at === -1) return "";
  const open = CSS.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < CSS.length; i += 1) {
    if (CSS[i] === "{") depth += 1;
    else if (CSS[i] === "}") {
      depth -= 1;
      if (depth === 0) return CSS.slice(open + 1, i);
    }
  }
  return "";
}

test(".modal 受视口高度约束并裁切", () => {
  const body = ruleBody(".modal");
  assert.match(body, /max-height:\s*82vh/, ".modal 丢了 max-height");
  assert.match(body, /overflow:\s*hidden/, ".modal 必须裁切圆角外的内容");
});

test(".modal-body 必须可收缩且可滚动（否则撑破 max-height 裁掉页脚）", () => {
  const body = ruleBody(".modal-body");
  assert.match(body, /flex:\s*1 1 auto/, "缺 flex:1 1 auto");
  assert.match(body, /min-height:\s*0/, "缺 min-height:0 —— flex 子项默认 auto 不会收缩");
  assert.match(body, /overflow-y:\s*auto/, "缺纵向滚动");
});

test("压缩与导出面板都走同一个 Modal 容器", () => {
  const compress = readFileSync(join(APP, "src/components/CompressDialog.tsx"), "utf8");
  assert.match(compress, /import \{ Modal \} from '\.\/Modal'/);
  assert.match(compress, /<Modal/);
});

// 阶段 349 · P1-②：要看着页面调参数的三个工具不再遮挡正文。
// 判据不是「长得像」，而是挂载点：它们必须是右栏 aside，且不能引用 Modal。
test("水印/裁剪/拆分挂到右栏，不再是中心模态", () => {
  for (const name of ["StampPanel", "CropPanel", "SplitPanel"]) {
    const src = readFileSync(join(APP, "src/components", `${name}.tsx`), "utf8");
    assert.match(src, /from '\.\/ToolPanel'/, `${name} 没走 ToolPanel 外壳`);
    assert.doesNotMatch(src, /\bModal\b/, `${name} 还引用了 Modal`);
  }
  const shell = readFileSync(join(APP, "src/components/ToolPanel.tsx"), "utf8");
  assert.match(shell, /className="inspector tool"/, "外壳不是右栏 aside.inspector.tool");
  assert.doesNotMatch(shell, /aria-modal\s*=/, "非模态面板不该挂 aria-modal 属性");
});

test("被替换的模态组件已删除，且无人再引用", () => {
  for (const [gone, panel] of [
    ["StampDialog", "StampPanel"],
    ["CropDialog", "CropPanel"],
    ["SplitDialog", "SplitPanel"],
  ]) {
    assert.throws(
      () => readFileSync(join(APP, "src/components", `${gone}.tsx`)),
      `${gone}.tsx 还在，右栏改动会被忽略`,
    );
    const app = readFileSync(join(APP, "src/App.tsx"), "utf8");
    assert.doesNotMatch(app, new RegExp(`\\b${gone}\\b`), `App.tsx 仍引用 ${gone}`);
    assert.match(app, new RegExp(`\\b${panel}\\b`), `App.tsx 没挂载 ${panel}`);
  }
});

test("右栏面板把实时预览几何交给主画布", () => {
  const app = readFileSync(join(APP, "src/App.tsx"), "utf8");
  assert.match(app, /useState<PreviewSpec \| null>/, "App 没有 preview 状态");
  assert.match(app, /preview=\{preview\}/, "PageViewer 没收到 preview");
  const viewer = readFileSync(join(APP, "src/components/PageViewer.tsx"), "utf8");
  for (const cls of ["pv-crop", "pv-stamp", "pv-cut"]) {
    assert.ok(viewer.includes(cls), `主画布缺 ${cls}`);
    assert.ok(CSS.includes(`.${cls} {`), `样式缺 .${cls}`);
  }
});
