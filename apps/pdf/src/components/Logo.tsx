/**
 * Rocktier PDF brand mark (2026-12-05 logo matrix): folded-corner document,
 * annotation bar and the single top-right #FF4A3D pip. Inline SVG so the
 * toolbar geometry matches `designs/rocktier-8-logos-2026-12-05.fig`.
 */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg
      className="brand-mark"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <rect className="brand-tile" x="0.5" y="0.5" width="23" height="23" rx="6.5" />
      <path
        className="brand-letters"
        d="M6.5 4.5h8L18.5 8.5v11h-12v-15Z"
        stroke="#fff"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <path
        className="brand-letters"
        d="M14.5 4.5v4h4"
        stroke="#fff"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <rect className="brand-badge" x="9" y="11.5" width="6.5" height="1.8" rx=".9" />
      <rect className="brand-badge" x="9" y="15" width="4" height="1" rx=".5" opacity=".55" />
      <circle className="brand-pip" cx="19.5" cy="4.5" r="2.4" />
    </svg>
  );
}

/** Larger mark used on the empty state. */
export function DocumentGlyph() {
  return (
    <svg
      className="dropzone-icon"
      viewBox="0 0 48 48"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 4h16l10 10v30H12V4Z" />
      <path d="M28 4v10h10" />
      <path d="M18 26h14M18 32h14M18 38h9" opacity="0.55" />
    </svg>
  );
}

/** Inline control icons — keep them 16px, single-weight, monochrome. */
type IconProps = { size?: number };

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.4,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
});

export const IconOpen = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.2l1.1 1.4h5.7A1.5 1.5 0 0 1 14 5.9v5.6a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5v-7Z" />
  </svg>
);

export const IconSave = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M3 2.5h7.5L13 5v8.5H3V2.5Z" />
    <path d="M5.5 2.5v4h5v-4M5.5 13.5v-4h5v4" />
  </svg>
);

export const IconCompress = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="5.2" y="5.2" width="5.6" height="5.6" rx="0.8" />
    <path d="M2 2.8 4.2 4.4M14 2.8 11.8 4.4M2 13.2 4.2 11.6M14 13.2 11.8 11.6" />
  </svg>
);

export const IconMerge = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M3 2.5v4a3 3 0 0 0 3 3h4a3 3 0 0 1 3 3v3" />
    <path d="M10.5 12.5 13 15.5 15.5 12.5" />
    <path d="M13 2.5v2.2a3 3 0 0 1-3 3H6" />
  </svg>
);

export const IconSplit = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M8 2.5v4M8 9.5v4" />
    <path d="M2.5 6.5 8 3l5.5 3.5" />
    <path d="M2.5 9.5 8 13l5.5-3.5" />
  </svg>
);

export const IconUndo = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M3 7.5h6.5a3.5 3.5 0 0 1 0 7H6" />
    <path d="M5.5 4.5 2.5 7.5l3 3" />
  </svg>
);

export const IconRedo = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M13 7.5H6.5a3.5 3.5 0 0 0 0 7H10" />
    <path d="M10.5 4.5l3 3-3 3" />
  </svg>
);

export const IconForm = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="2.5" y="3" width="11" height="10" rx="1.2" />
    <path d="M5 6h4M5 8.5h6M5 11h3" />
  </svg>
);

export const IconLock = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1.2" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
  </svg>
);

export const IconSign = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M2.5 11.5c2 0 3-1.1 4-3.3s2-4.2 3.1-4.2c1 0 1.2 1 1.5 2.4.3 1.5.7 2.4 1.7 2.4.5 0 .9-.2 1.2-.5" />
    <path d="M2.5 13.5h11" />
  </svg>
);

export const IconNote = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M3 3.5h10v6.5L9.5 14H3V3.5Z" />
    <path d="M12.5 10H9.5v3.5" />
    <path d="M5.5 6.3h5M5.5 8.4h3" />
  </svg>
);

export const IconHighlight = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M3 13.5h10" />
    <path d="M4.2 11 9.8 3.2a1.4 1.4 0 0 1 2-.4l1 .8a1.4 1.4 0 0 1 .4 2L7 13" />
  </svg>
);

export const IconUnderline = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M4.5 3v5a3.5 3.5 0 0 0 7 0V3" />
    <path d="M3 13.5h10" />
  </svg>
);

export const IconStrikeout = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M4.5 4.5c0-1 .9-1.7 3-1.7 1.6 0 2.6.5 3 1.3" />
    <path d="M11.5 11.5c0 1-.9 1.7-3 1.7-1.6 0-2.6-.5-3-1.3" />
    <path d="M3 8h10" />
  </svg>
);

export const IconExportImages = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="2.5" y="3.5" width="11" height="9" rx="1.2" />
    <path d="M2.5 10.2 5.4 7.8l2.4 1.8 2-1.5 3.2 2.3" />
    <circle cx="5.9" cy="6.3" r="1" />
  </svg>
);

/** 长图：一整张高页 + 两道折线（多页纵向拼接的隐喻） */
export const IconLongImage = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="6.5" y="2.5" width="11" height="19" rx="1.2" />
    <path d="M6.5 9h11M6.5 15h11" strokeDasharray="2 2" />
  </svg>
);

export const IconImagesToPdf = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="2.5" y="2.5" width="7" height="8.5" rx="1" />
    <path d="M2.5 8.6 5 6.7l2.5 1.9" />
    <path d="M11 8.5v5M8.5 11h5" />
  </svg>
);

/** 提取内嵌图片：画框里一张照片 + 右下角向外的箭头（"把原图拿出来"）。 */
export const IconExtractImage = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="1.5" y="2.5" width="8.5" height="7" rx="1" />
    <path d="M1.5 8 3.8 6.2 6 8" />
    <circle cx="4.3" cy="5" r=".7" />
    <path d="M11 6.4v6.2M8.8 10.6 11 12.8l2.2-2.2" />
  </svg>
);

/** 裁剪：两个 L 形角尺（图形界里最通行的裁剪符号）。 */
export const IconCrop = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M4.6 1.5v9.9h9.9" />
    <path d="M1.5 4.6h9.9v9.9" />
  </svg>
);

/** 文档属性：圆圈 + i。 */
export const IconInfo = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="8" cy="8" r="6" />
    <path d="M8 7.4v3.4" />
    <path d="M8 5.1v.01" />
  </svg>
);

/**
 * Markdown 徽标：圆角框 + M + 向下箭头。
 *
 * 手绘而非借用 Unicode「Ⓜ」：图标系统的stroke 宽度（1.4）、圆头圆角、
 * 16×16 画布都得跟其余 30 个图标一致，Unicode 字形做不到，
 * 而且各平台渲染差异会更大。
 */
export const IconMarkdown = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="1.5" y="3" width="13" height="10" rx="2.4" />
    <path d="M3.8 11V5.6l1.5 2 1.5-2V11" />
    <path d="M10.4 7.6v3.8M8.9 10l1.5 1.5 1.5-1.5" />
  </svg>
);

export const IconStamp = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="2.5" y="9.5" width="11" height="4" rx="1" />
    <path d="M4.5 9.5V6a3.5 3.5 0 0 1 7 0v3.5" />
  </svg>
);

/** Redaction: an opaque black bar over a text line. */
export const IconRedact = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M4 3h8" opacity="0.55" />
    <rect x="2.5" y="5.5" width="11" height="4" rx="0.8" fill="currentColor" stroke="none" />
    <path d="M4 12h8" opacity="0.55" />
  </svg>
);

/** Flatten: a floating layer pressed down into the page. */
export const IconFlatten = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M8 2v4.4M5.9 4.4 8 6.6l2.1-2.2" />
    <rect x="2.5" y="8.6" width="11" height="5.4" rx="1" />
    <path d="M4.6 11.2h6.8" opacity="0.55" />
  </svg>
);

/** Page grid: four cells, one filled to read as "current view". */
export const IconGrid = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="2.5" y="2.5" width="4.6" height="4.6" rx="1" />
    <rect x="8.9" y="2.5" width="4.6" height="4.6" rx="1" />
    <rect x="2.5" y="8.9" width="4.6" height="4.6" rx="1" />
    <rect x="8.9" y="8.9" width="4.6" height="4.6" rx="1" opacity="0.45" />
  </svg>
);

/** Two-up spread: two pages side by side with a thin gutter. */
export const IconSpread = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="1.8" y="2.8" width="5.4" height="10.4" rx="1" />
    <rect x="8.8" y="2.8" width="5.4" height="10.4" rx="1" />
    <path d="M8 2.8v10.4" opacity="0.45" />
  </svg>
);

export const IconRotateLeft = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M2.5 8a5.5 5.5 0 1 1 1.8 4.1" />
    <path d="M2.5 4v4h4" />
  </svg>
);

export const IconRotateRight = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M13.5 8a5.5 5.5 0 1 0-1.8 4.1" />
    <path d="M13.5 4v4h-4" />
  </svg>
);

export const IconTrash = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4" />
  </svg>
);

export const IconExtract = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M8 2.5v7M8 9.5 5 7M8 9.5 11 7" />
    <path d="M2.5 11.5v2h11v-2" />
  </svg>
);

export const IconCopy = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
    <path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5" />
  </svg>
);

export const IconPlus = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);

/** 查找：放大镜。搜索框在阅读区浮出，这里只是它的固定入口。 */
export const IconSearch = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="7" cy="7" r="4.2" />
    <path d="M10.2 10.2 13.5 13.5" />
  </svg>
);

/** 更多：三点横排。低频工具收进这里，不占一条图标带。 */
export const IconMore = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <circle cx="3.2" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="8" cy="8" r="0.9" fill="currentColor" stroke="none" />
    <circle cx="12.8" cy="8" r="0.9" fill="currentColor" stroke="none" />
  </svg>
);

export const IconMinus = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M3 8h10" />
  </svg>
);

export const IconClose = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </svg>
);

export const IconMoon = ({ size = 16 }: IconProps) => (
  <svg {...base(size)}>
    <path d="M13 9.7A5.5 5.5 0 0 1 6.3 3a5.5 5.5 0 1 0 6.7 6.7Z" />
  </svg>
);

/* 太阳：**刻意不走本文件的 16 网格 base()**（2026-11-24）。
   家族其余七款的主题按钮都画在 24 网格上，路径逐字节相同；只有 PDF 这一枚是
   早年按 16 网格自画的（射线起止 1.5–14.5 vs 2–22、圆心 r3 vs r4），并排放着
   看得出粗细与留白不一样。跨产品认得出是同一个控件，比单个图标库网格自洽更重要，
   所以这里显式写 24 网格，与 Toolbar 里其余图标混排时视觉重量一致（1.5 描边）。 */
export const IconSun = ({ size = 16 }: IconProps) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.5}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <circle cx="12" cy="12" r="4" />
    <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
  </svg>
);
