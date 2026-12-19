// 旋转页坐标映射测试 —— 数值不是从规范推的，是拿我们随包附带的 pdfium 量出来的。
//
// 量法（probe 脚本留在 .zwork/pdfqa，结论如下）：构造 MediaBox 200×400 的页面，
// 在未旋转用户空间的左下角 (0,0,40,40) 涂黑、左上角 (0,360,40,40) 涂红，
// 再改 /Rotate 用 FPDF_RenderPageBitmap 渲染成位图，读色块落在显示盒哪一角：
//
//   rot   0 → 黑块=显示左下，红块=显示左上
//   rot  90 → 黑块=显示左上，红块=显示右上   （X = y，Y = x）
//   rot 180 → 黑块=显示右上，红块=显示右下
//   rot 270 → 黑块=显示右下，红块=显示左下   （X = H−y，Y = W−x）
//
// 同一页上 `FPDF_GetPageWidthF` 报 400×200（**已含** /Rotate），而
// `FPDFText_GetCharBox` 与插入的页对象都在未旋转空间：把 HELLO 写在用户空间
// (20,100) 40pt，字符盒 left 23.2 / bottom 100 / top 128.6，位图墨迹却是
// x 99..128、y 23..149 —— 正好是 X=y、Y=x。所以前端只能拿未旋转尺寸当分母，
// 这条由 Rust 侧 `page_info_reports_the_unrotated_box` 一起钉住。
import { test } from "node:test";
import assert from "node:assert/strict";

import { displayRectToPdf, displaySize, pdfRectToDisplayFrac } from "../src/utils.ts";

const W = 200;
const H = 400;

// 实测的两枚角标（未旋转用户空间，原点左下）。
const BOTTOM_LEFT = { x: 0, y: 0, w: 40, h: 40 };
const TOP_LEFT = { x: 0, y: 360, w: 40, h: 40 };

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg}: ${a} vs ${b}`);

test("rot 0：未旋转页原样落位（左下角标仍在左下）", () => {
  const box = pdfRectToDisplayFrac(BOTTOM_LEFT.x, BOTTOM_LEFT.y, BOTTOM_LEFT.w, BOTTOM_LEFT.h, 0, W, H);
  near(box.left, 0, "left");
  near(box.top, (H - 0 - 40) / H, "top 贴底边");
  near(box.width, 0.2, "width");
  near(box.height, 0.1, "height");
});

test("rot 90：X=y、Y=x —— 左下标转到显示左上，左上标转到显示右上", () => {
  const bl = pdfRectToDisplayFrac(BOTTOM_LEFT.x, BOTTOM_LEFT.y, BOTTOM_LEFT.w, BOTTOM_LEFT.h, 90, W, H);
  near(bl.left, 0, "黑块贴显示左边");
  near(bl.top, 0, "黑块贴显示顶边");
  near(bl.width, 40 / H, "宽度取 h/H");
  near(bl.height, 40 / W, "高度取 w/W");

  const tl = pdfRectToDisplayFrac(TOP_LEFT.x, TOP_LEFT.y, TOP_LEFT.w, TOP_LEFT.h, 90, W, H);
  near(tl.left, 0.9, "红块贴显示右边");
  near(tl.top, 0, "红块仍在显示顶边");
});

test("rot 180：两轴都从对边读", () => {
  const bl = pdfRectToDisplayFrac(BOTTOM_LEFT.x, BOTTOM_LEFT.y, BOTTOM_LEFT.w, BOTTOM_LEFT.h, 180, W, H);
  near(bl.left, 0.8, "黑块贴显示右边");
  near(bl.top, 0, "黑块贴显示顶边");
  const tl = pdfRectToDisplayFrac(TOP_LEFT.x, TOP_LEFT.y, TOP_LEFT.w, TOP_LEFT.h, 180, W, H);
  near(tl.left, 0.8, "红块贴显示右边");
  near(tl.top, 0.9, "红块贴显示底边");
});

test("rot 270：X=H−y、Y=W−x —— 与 90 互为上下翻转", () => {
  const bl = pdfRectToDisplayFrac(BOTTOM_LEFT.x, BOTTOM_LEFT.y, BOTTOM_LEFT.w, BOTTOM_LEFT.h, 270, W, H);
  near(bl.left, 0.9, "黑块贴显示右边");
  near(bl.top, 0.8, "黑块贴显示底边");
  const tl = pdfRectToDisplayFrac(TOP_LEFT.x, TOP_LEFT.y, TOP_LEFT.w, TOP_LEFT.h, 270, W, H);
  near(tl.left, 0, "红块贴显示左边");
  near(tl.top, 0.8, "红块贴显示底边");
});

test("与实测墨迹对齐：用户空间 (23.2,100)×(126.2,28.6) 的字，在 400×200 位图里是 x99..128、y23..149", () => {
  const g = pdfRectToDisplayFrac(23.2, 100.0, 126.2, 28.6, 90, W, H);
  const DW = 400;
  const DH = 200;
  near(g.left * DW, 100, "墨迹左缘");
  near((g.left + g.width) * DW, 128.6, "墨迹右缘");
  near(g.top * DH, 23.2, "墨迹上缘");
  near((g.top + g.height) * DH, 149.4, "墨迹下缘");
});

test("往返恒等：显示框里的点转回未旋转 PDF 点，四向都不漂", () => {
  const rects = [
    BOTTOM_LEFT,
    TOP_LEFT,
    { x: 23.2, y: 100, w: 126.2, h: 28.6 },
    { x: 150, y: 380, w: 50, h: 20 },
  ];
  for (const rotation of [0, 90, 180, 270]) {
    const swapped = rotation === 90 || rotation === 270;
    const DW = swapped ? H : W;
    const DH = swapped ? W : H;
    for (const r of rects) {
      const f = pdfRectToDisplayFrac(r.x, r.y, r.w, r.h, rotation, W, H);
      const back = displayRectToPdf(
        f.left * DW, f.top * DH, f.width * DW, f.height * DH,
        DW, DH, rotation, W, H,
      );
      near(back.x, r.x, `x @${rotation}`);
      near(back.y, r.y, `y @${rotation}`);
      near(back.width, r.w, `w @${rotation}`);
      near(back.height, r.h, `h @${rotation}`);
    }
  }
});

test("displaySize：/Rotate 90 的竖页显示为横页", () => {
  const page = { index: 0, width: W, height: H, rotation: 90 };
  const size = displaySize(page, 1);
  assert.equal(size.width, Math.round(H * (96 / 72)));
  assert.equal(size.height, Math.round(W * (96 / 72)));
});
