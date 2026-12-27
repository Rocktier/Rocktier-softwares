// Batch C3：Markdown 幻灯片模式切页纯函数与接线单测。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { clampSlideIndex, splitMarkdownSlides } from "../src/services/slides.ts";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "..", p), "utf8");

test("splitMarkdownSlides：按独立 --- 切页，忽略 Frontmatter 与代码块内的 ---", () => {
  const md = [
    "---",
    "title: Demo",
    "---",
    "# Slide 1",
    "```yaml",
    "---",
    "key: value",
    "```",
    "---",
    "## Slide 2",
    "Body text",
    "---",
    "## Slide 3",
  ].join("\n");

  const slides = splitMarkdownSlides(md);
  assert.equal(slides.length, 3);
  assert.match(slides[0], /# Slide 1/);
  assert.match(slides[0], /key: value/);
  assert.match(slides[1], /## Slide 2/);
  assert.equal(slides[2], "## Slide 3");
});

test("splitMarkdownSlides & clampSlideIndex：空文档与边界不越界", () => {
  assert.deepEqual(splitMarkdownSlides(""), [""]);
  assert.equal(clampSlideIndex(-3, 5), 0);
  assert.equal(clampSlideIndex(9, 5), 4);
  assert.equal(clampSlideIndex(2, 5), 2);
});

test("Markdown SlideDeck 接线在位且使用母版圆角与等宽计数", () => {
  const app = read("src/App.tsx");
  const toolbar = read("src/components/Toolbar.tsx");
  const css = read("src/styles/app.css");

  assert.match(app, /SlideDeck/);
  assert.match(toolbar, /onStartSlides/);
  assert.match(css, /\.slide-counter[\s\S]*font-variant-numeric:\s*tabular-nums/);
  assert.match(css, /\.slide-btn[\s\S]*border-radius:\s*var\(--radius-8\)/);
});
