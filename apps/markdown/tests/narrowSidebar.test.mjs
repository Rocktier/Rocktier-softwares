// 阶段 344 · P2-7：Markdown 640×480 最小窗下侧栏不该默认展开。
//
// 判据是静态的：侧栏 260px + 分屏，640px 窗宽每栏只剩 ~190px。
// 实现要求两条同时成立，缺一条窄窗仍会挤：
//   ① 初始 state 依据窗宽（窄窗不展开）；
//   ② 从宽拖到窄时自动收起一次（用户手动展开不被反复强制关闭）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(here, "..", "src", "App.tsx"), "utf8");

test("窄窗阈值是模块常量，且低于 900（260px 侧栏 + 分屏的可用底线）", () => {
  const m = SRC.match(/const NARROW_WINDOW = (\d+);/);
  assert.ok(m, "缺 NARROW_WINDOW 常量");
  const width = Number(m[1]);
  assert.ok(width >= 700 && width <= 900, `阈值 ${width} 不合理`);
});

test("初始侧栏状态按窗宽决定，不再无脑 true", () => {
  assert.match(
    SRC,
    /const \[sidebar, setSidebar\] = useState\(\s*\(\) => typeof window === "undefined" \|\| window\.innerWidth >= NARROW_WINDOW,?\s*\)/,
    "sidebar 初始值必须依据 innerWidth，窄窗不展开",
  );
});

test("从宽拖到窄时自动收起一次，拖回宽不自动展开", () => {
  assert.match(
    SRC,
    /if \(narrow && !narrowRef\.current\) setSidebar\(false\)/,
    "缺「进入窄窗时收起」的边沿判断",
  );
  assert.match(SRC, /window\.addEventListener\("resize", onResize\)/, "缺 resize 监听");
  assert.match(
    SRC,
    /return \(\) => window\.removeEventListener\("resize", onResize\)/,
    "缺 resize 监听清理",
  );
  // 拖回宽不允许出现 setSidebar(true)。
  assert.doesNotMatch(SRC, /!narrow[\s\S]{0,80}setSidebar\(true\)/, "拖回宽时不应强制展开");
});
