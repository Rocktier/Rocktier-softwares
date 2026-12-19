/* 设置节标题旁的 (i)：把解释性段落从面板里挪出去，按需悬停取。
 *
 * 沿用家族既有约定 —— 图标按钮同时带 title 与 aria-label
 * （见 App.tsx 顶栏 theme / lang 两个 icon-btn，与行内 ↔ 对比按钮）。
 * 不用 CSS 气泡：rail 是 overflow-y:auto 的滚动容器，绝对定位的浮层会被裁切，
 * 而原生 title 由系统绘制，不受容器裁剪。
 */
export function InfoTip({ text }: { text: string }) {
  return (
    <button type="button" className="info-tip" title={text} aria-label={text}>
      i
    </button>
  );
}
