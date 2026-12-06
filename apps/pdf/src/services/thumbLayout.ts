// thumb 高度纯逻辑（无 import 除类型；Node 22.18+ 可直接 `node --test`）。
//
// `.thumb` 高度 = 8 上内边距 + 画布 + 6 内部 gap + 标签(≈16) + 10 下内边距。
// 画布是固定 104 CSS px 宽、`height:auto`（`.thumb-canvas` min-height:40px），
// 因此真实渲染画布高 = max(40, 104 × 显示高/显示宽)。
// 注意：不要用 `displaySize`（其乘了 ZOOM_BASE=96/72 的 point→CSS 换算），
// 那是给主视图 100% 缩放用的；thumb 画布固定 104px 宽，不含 ZOOM_BASE。
import type { PageInfo } from '../types';

export const THUMB_CSS_WIDTH = 104;
export const THUMB_MIN_CANVAS = 40;
const THUMB_VPAD = 8 + 10;
const THUMB_GAP = 6;
const THUMB_LABEL_H = 16;

/** 单个 thumb 的估算显示高度（旋转感知，与渲染后画布高度一致）。 */
export function thumbHeight(page: PageInfo): number {
  const swapped = page.rotation === 90 || page.rotation === 270;
  const dispW = swapped ? page.height : page.width;
  const dispH = swapped ? page.width : page.height;
  const canvasH = Math.max(
    THUMB_MIN_CANVAS,
    Math.round((THUMB_CSS_WIDTH * dispH) / Math.max(dispW, 1)),
  );
  return THUMB_VPAD + THUMB_GAP + THUMB_LABEL_H + canvasH;
}
