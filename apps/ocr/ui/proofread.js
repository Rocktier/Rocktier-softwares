/* OCR 图文校对：纯逻辑，IIFE 挂 globalThis（与 core-command-palette.js 同款）。
 *
 * OCR 前端是 frontendDist 直发静态目录，没有打包器也吃不到 TS，所以这里
 * 只写不依赖 DOM / Tauri 的计算：置信度分档、blocks 展平、四点框转百分比。
 * 渲染层在 app.js 里用这些结果，单测直接 import 这个文件即可跑。
 *
 * 数据来自 ocr_blocks 命令，形状与 commands.rs::blocks_json 一致：
 *   [ [{ box: [[x,y]×4], text, score, words: [...] }, ...], ... ]   // 外层按页
 */
(function (global) {
  "use strict";

  /** 置信度分档。阈值取家族既有口径：0.9 以上可信，0.75 以下必查。 */
  function confidenceTier(score) {
    const n = Number(score);
    if (!Number.isFinite(n)) return "low";
    if (n >= 0.9) return "good";
    if (n >= 0.75) return "fair";
    return "low";
  }

  /** 按页展平成行列表；没识别文本的页自然消失，不给界面塞空行。 */
  function flattenBlocks(pages) {
    const out = [];
    for (let p = 0; p < (pages || []).length; p++) {
      const lines = pages[p] || [];
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i] || {};
        if (!l.text) continue;
        out.push({
          key: `${p}:${i}`,
          page: p,
          index: i,
          text: String(l.text),
          score: Number(l.score) || 0,
          tier: confidenceTier(l.score),
          box: Array.isArray(l.box) ? l.box : [],
        });
      }
    }
    return out;
  }

  /** 低置信度行 —— 界面上默认只把这些标出来，不让满屏都是黄红色。 */
  function suspiciousLines(lines) {
    return (lines || []).filter((l) => l.tier !== "good");
  }

  /**
   * 四点框 → CSS 百分比矩形。取 min/max 而不是假设点序，因为引擎的
   * 四点顺序随文字方向变化；坐标为识别时的像素，除以自然尺寸即可缩放。
   */
  function boxRect(box, naturalWidth, naturalHeight) {
    if (!Array.isArray(box) || box.length < 4) return null;
    const w = Number(naturalWidth);
    const h = Number(naturalHeight);
    if (!(w > 0) || !(h > 0)) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const pt of box) {
      const x = Number(pt && pt[0]);
      const y = Number(pt && pt[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;
    return {
      left: (minX / w) * 100,
      top: (minY / h) * 100,
      width: ((maxX - minX) / w) * 100,
      height: ((maxY - minY) / h) * 100,
    };
  }

  global.FamilyProofread = { confidenceTier, flattenBlocks, suspiciousLines, boxRect };
})(typeof globalThis !== "undefined" ? globalThis : this);
