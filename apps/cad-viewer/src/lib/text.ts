import type { Scene } from "./scene";
import type { Camera } from "./camera";
import type { SnapHit } from "./snap";

export interface TextDrawOptions {
  autoColor: string;
  hidden: Set<number>;
  dpr: number;
  /** Render into a surface of this CSS size instead of the canvas element's. */
  viewport?: { w: number; h: number };
  /** Draw every label in `autoColor` — the print/export mode. */
  mono?: boolean;
  /** 文字描边色，用来把字从线稿里托出来。暗底查看器传近黑，白纸导出传近白。 */
  haloColor?: string;
  /**
   * Turn upside-down text upright (default in the UI).  Drawings routinely
   * hold unit blocks inserted with a 180° rotation, so half the room labels
   * read flipped — AutoCAD shows them exactly like that, but a viewer that
   * cannot rotate the sheet should still let people read what they see.
   */
  upright?: boolean;
}

/**
 * Normalize an upside-down rotation to a readable one.
 *
 * Returns the adjusted rotation plus the alignment flags with their axes
 * swapped, so the flipped text still occupies the same box around the anchor
 * (a 180° turn about the anchor alone would mirror the box to the other
 * side).  Vertical text (90°/270°) is left alone — dimension text reads
 * bottom-up on one side of a dimension line and top-down on the other, by
 * convention.
 */
export function uprightRot(
  rot: number,
  ha: number,
  va: number,
): { rot: number; ha: number; va: number } {
  const n = ((rot % 360) + 360) % 360;
  if (n <= 90.001 || n >= 269.999) return { rot, ha, va };
  return {
    rot: n - 180,
    ha: ha === 0 ? 2 : ha === 2 ? 0 : ha,
    va: va === 3 ? 1 : va === 1 ? 3 : va,
  };
}

/**
 * Match a canvas backing store to its CSS box.
 *
 * A canvas that never gets `width`/`height` set keeps the 300×150 default, and
 * the browser stretches that tiny buffer over the whole element — magnifying
 * everything drawn on it several times, non-uniformly, and clipping past it.
 */
export function syncCanvasSize(canvas: HTMLCanvasElement, dpr: number): void {
  const bw = Math.max(1, Math.round(canvas.clientWidth * dpr));
  const bh = Math.max(1, Math.round(canvas.clientHeight * dpr));
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
}

/**

 * The family stack used when the drawing asks for nothing.
 *
 * Uses the system stack so CJK content renders correctly.
 */
export const DEFAULT_FONT_STACK =
  '"Geist", -apple-system, "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

/** CJK fallbacks per style class, both platforms, in priority order. */
const SANS_TAIL = '"PingFang SC", "Heiti SC", "Microsoft YaHei", "SimHei", sans-serif';
const SERIF_TAIL = '"Songti SC", "STSong", "SimSun", "NSimSun", serif';
const KAI_TAIL = '"Kaiti SC", "STKaiti", "KaiTi", "KaiTi_GB2312", serif';
const ROUND_TAIL = '"Yuanti SC", "STYuanti", "YouYuan", "Microsoft YaHei", sans-serif';
const FANG_TAIL = '"Fangsong SC", "STFangsong", "FangSong", "FangSong_GB2312", serif';

/**
 * AutoCAD font name → CSS family list.
 *
 * Chinese plans name the font they were drawn with (`\fNSimSun|b0|i0|c134|p49;`)
 * and expect the glyphs to match: a 宋体 note and a 黑体 title are different
 * weights of meaning, not decoration.  The named family goes first so a machine
 * that actually has it wins; the tail is the closest family the *other*
 * platform ships, because e.g. macOS has no SimSun and Windows has no Songti SC.
 *
 * SHX stroke fonts (`txt`, `simplex`, `romans`, `hztxt`, `gbenor`) have no
 * system equivalent — their name simply misses and the sans tail draws them,
 * which is what AutoCAD's own TTF fallback does.
 */
export function fontStack(name?: string): string {
  if (!name) return DEFAULT_FONT_STACK;
  // `@SimHei` is the vertical-writing variant; the `@` is a layout prefix, not
  // part of the family.  Extensions appear when the name came from a style.
  // Only letters, digits, spaces and the three separators a family name may
  // contain survive: a stray `;` or `:` would turn the whole `ctx.font` value
  // into a parse error, and canvas keeps the previous font without saying so.
  const family = name
    .trim()
    .replace(/^@+/, "")
    .replace(/\.(shx|ttf|ttc|otf)$/i, "")
    .replace(/[^\p{L}\p{N} ._-]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!family) return DEFAULT_FONT_STACK;
  const key = family.toLowerCase().replace(/[\s_.-]/g, "");
  const tail = /kai|楷/.test(key)
    ? KAI_TAIL
    : /fangsong|仿宋/.test(key)
      ? FANG_TAIL
      : /youyuan|yuanti|圆/.test(key)
        ? ROUND_TAIL
        : /sun|song|宋|ming|明朝/.test(key)
          ? SERIF_TAIL
          : /hei|黑|yahei|pingfang|gothic/.test(key)
            ? SANS_TAIL
            : SANS_TAIL;
  return `"${family}", ${tail}`;
}

/** `fontStack` is called per text item; families repeat heavily, so memoise. */
const stackCache = new Map<string, string>();

function memoStack(name: string): string {
  const s = fontStack(name);
  // Drawings name a handful of families; the cap only guards against a file
  // that generates a unique name per label.
  if (stackCache.size > 64) stackCache.clear();
  stackCache.set(name, s);
  return s;
}

/**
 * 暗底查看器的可读性修正：ACI 8/9 灰是 AutoCAD 的设计色，0x808080 的细体
 * 压在线稿上几乎读不出来。只提亮「中性灰」——彩色实体（黄色标注、洋红墙线）
 * 保持原色，才能让图层的颜色语义继续有效。
 *
 * 提亮克制：中灰 +0x2E、浅灰 +0x12，仍比 ACI 7 的纯白暗一档，不会把
 * 「房间名（白）」和「材料标注（灰）」的层级抹平。白纸打印模式不走这里。
 */
export function liftNeutralGrey(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  // 三通道差得开 → 有彩色语义，原样保留。
  if (max - min > 12) return [r, g, b];
  // 已经接近黑的字不该被提亮成亮字（会把被关掉的层误读成有效标注）。
  if (max < 70) return [r, g, b];
  const lift = max <= 160 ? 46 : 18;
  return [Math.min(255, r + lift), Math.min(255, g + lift), Math.min(255, b + lift)];

}

/**
 * Renders text entities on a 2D canvas overlay above the WebGL canvas.
 */
export function drawTexts(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  scene: Scene,
  layoutIdx: number,
  cam: Camera,
  opts: TextDrawOptions,
) {
  const dpr = opts.dpr;
  const vw = opts.viewport?.w ?? canvas.clientWidth;
  const vh = opts.viewport?.h ?? canvas.clientHeight;
  if (opts.viewport) {
    // Offscreen export surface: it has no layout box, so the size is explicit.
    canvas.width = Math.max(1, Math.round(vw * dpr));
    canvas.height = Math.max(1, Math.round(vh * dpr));
  } else {
    syncCanvasSize(canvas, dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, vw, vh);

  const layout = scene.meta.layouts[layoutIdx];
  if (!layout) return;
  // Viewport bounds in world space for culling.
  const tl = cam.worldFromScreen(0, 0);
  const br = cam.worldFromScreen(vw, vh);
  const margin = 2;

  // Bug 4: 阈值以 CSS 像素（无关 DPR）衡量，避免 Retina 下本应显示的
  // 文字因为 hPx * dpr 被过滤成透明。
  const MIN_CSS_PX = 2.0;
  const MAX_CSS_PX = 4000.0;

  for (const item of scene.meta.texts) {
    if (item.layout !== layoutIdx || opts.hidden.has(item.layer)) continue;
    const hPx = item.h * cam.scale;
    if (hPx < MIN_CSS_PX || hPx > MAX_CSS_PX) continue;
    if (item.x < tl.x - margin || item.x > br.x + margin) continue;
    if (item.y < br.y - margin || item.y > tl.y + margin) continue;

    const p = cam.screenFromWorld(item.x, item.y);
    const lines = item.text.split("\n");
    const lineH = hPx * 1.66;
    const rgb = liftNeutralGrey(item.r, item.g, item.b);
    const fill =
      opts.mono || item.a === 0 ? opts.autoColor : `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.fillStyle = fill;

    // 描边色随画布：暗底用近黑，白纸导出用近白。宽度跟字号走但有上下限，
    // 保证放大到几十 px 的标注有足够轮廓，又不至于把笔画本身吃掉。
    ctx.strokeStyle = opts.haloColor ?? "rgba(10,10,10,0.92)";
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(2, Math.min(hPx * 0.14, 5));
    const family = item.font ? stackCache.get(item.font) ?? memoStack(item.font) : DEFAULT_FONT_STACK;
    ctx.font = `${hPx.toFixed(2)}px ${family}`;


    let { ha, va } = item;
    let rot = item.rot;
    if (opts.upright) ({ rot, ha, va } = uprightRot(item.rot, item.ha, item.va));
    ctx.textAlign = ha === 1 ? "center" : ha === 2 ? "right" : "left";

    ctx.save();
    ctx.translate(p.sx, p.sy);
    if (rot) ctx.rotate((-rot * Math.PI) / 180);
    // Horizontal-only scale: AutoCAD's width factor (0.5…0.8 on Chinese
    // drawings) stretches the glyphs, not the line height.
    if (item.wf && item.wf !== 1) ctx.scale(item.wf, 1);

    for (let i = 0; i < lines.length; i++) {
      const n = lines.length;
      let baseline: CanvasTextBaseline;
      let dy: number;
      if (va === 1) {
        // bottom: stack grows upward
        baseline = "bottom";
        dy = -(n - 1 - i) * lineH;
      } else if (va === 2) {
        // middle: block centered on anchor
        baseline = "middle";
        dy = (i - (n - 1) / 2) * lineH;
      } else if (va === 3) {
        // top: stack grows downward
        baseline = "top";
        dy = i * lineH;
      } else {
        // baseline: first line on the anchor baseline
        baseline = "alphabetic";
        dy = i * lineH;
      }
      ctx.textBaseline = baseline;
      // 先描边再填字：线稿穿过字身时仍有一圈底色托着，不再糊成一团。
      ctx.strokeText(lines[i], 0, dy);
      ctx.fillText(lines[i], 0, dy);
    }
    ctx.restore();
  }
}

/** Overlay for the active measure segment, its live readout and the snap marker. */
export interface MeasureOverlay {
  /** First picked point, or null. */
  pending: { x: number; y: number } | null;
  /** Completed measurement. */
  result: { x1: number; y1: number; x2: number; y2: number; dist: number } | null;
  /** Current pointer (already snapped when `snap` is set). */
  cursor: { x: number; y: number } | null;
  snap: SnapHit | null;
  dpr: number;
  red: string;
  /** Distance text for whichever segment is active. */
  label: string | null;
  /** Caption for the snap marker (e.g. "端点"). */
  snapLabel: string | null;
}

export function drawMeasure(ctx: CanvasRenderingContext2D, cam: Camera, o: MeasureOverlay) {
  ctx.setTransform(o.dpr, 0, 0, o.dpr, 0, 0);
  // No clearRect here: this overlay runs *after* drawTexts on the same canvas
  // and must not wipe the just-drawn text.
  ctx.lineWidth = 1.25;
  ctx.font = `11px "SF Mono", ui-monospace, monospace`;

  const seg = (x1: number, y1: number, x2: number, y2: number) => {
    const a = cam.screenFromWorld(x1, y1);
    const b = cam.screenFromWorld(x2, y2);
    ctx.strokeStyle = o.red;
    ctx.beginPath();
    ctx.moveTo(a.sx, a.sy);
    ctx.lineTo(b.sx, b.sy);
    ctx.stroke();
    for (const pt of [a, b]) {
      ctx.fillStyle = o.red;
      ctx.beginPath();
      ctx.arc(pt.sx, pt.sy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const label = (text: string, x: number, y: number) => {
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.strokeText(text, x, y);
    ctx.fillStyle = o.red;
    ctx.fillText(text, x, y);
  };

  const active = o.result
    ? ({ x1: o.result.x1, y1: o.result.y1, x2: o.result.x2, y2: o.result.y2 } as const)
    : o.pending && o.cursor
      ? ({ x1: o.pending.x, y1: o.pending.y, x2: o.cursor.x, y2: o.cursor.y } as const)
      : null;

  if (active) {
    seg(active.x1, active.y1, active.x2, active.y2);
    if (o.label) {
      const mid = cam.screenFromWorld((active.x1 + active.x2) / 2, (active.y1 + active.y2) / 2);
      label(o.label, mid.sx, mid.sy - 8);
    }
  }

  if (o.snap) drawSnapMarker(ctx, cam, o.snap, o.red, o.snapLabel);
}

/**
 * AutoCAD-style aperture marker: a square for endpoints, a triangle for
 * midpoints, haloed so it stays readable over dense linework.
 */
function drawSnapMarker(
  ctx: CanvasRenderingContext2D,
  cam: Camera,
  snap: SnapHit,
  red: string,
  caption: string | null,
) {
  const p = cam.screenFromWorld(snap.x, snap.y);
  const r = 5.5;
  const path = () => {
    ctx.beginPath();
    if (snap.kind === "midpoint") {
      ctx.moveTo(p.sx, p.sy - r);
      ctx.lineTo(p.sx + r, p.sy + r * 0.85);
      ctx.lineTo(p.sx - r, p.sy + r * 0.85);
      ctx.closePath();
    } else {
      ctx.rect(p.sx - r, p.sy - r, r * 2, r * 2);
    }
  };

  path();
  ctx.lineWidth = 3.5;
  ctx.strokeStyle = "rgba(255,255,255,0.9)";
  ctx.stroke();
  path();
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = red;
  ctx.stroke();

  if (caption) {
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.strokeText(caption, p.sx + r + 5, p.sy - r - 4);
    ctx.fillStyle = red;
    ctx.fillText(caption, p.sx + r + 5, p.sy - r - 4);
  }
}
