/**
 * 命令面板（Cmd/Ctrl+K）的**框架无关**逻辑与样式。
 *
 * 三件事在这里统一：命令的数据结构、过滤/导航算法、面板外观。
 * 渲染（DOM 或 JSX）留在各款 —— 5 款 React、1 款 Svelte、2 款原生 JS，
 * 没有一种组件写法能同时喂饱它们。
 *
 * 样式为什么放在 TS 字符串里、运行时注入：
 * 家族母版 `tokens.css` 是 8 份手工副本（靠 token-revert 闸门守一致），
 * 再往里加一段面板样式就得同步 8 次并赌没人漏；而 `@import` 一个仓库外
 * 相对路径又会引入与 `family-core.ts` 同型的层级陷阱。注入方案零配置、
 * 零路径、改一处全家族生效。代价是 contrast 闸门扫不到这里的颜色 ——
 * 所以**只用母版令牌，不写字面色值**，两档对比度由令牌本身保证。
 */

/** 一条命令。`title` / `group` 必须是已翻译的成品文案。 */
export interface PaletteCommand {
  id: string;
  /** 列表主文案（已翻译）。 */
  title: string;
  /** 右侧灰色提示，通常是快捷键（`⌘S`）。 */
  hint?: string;
  /** 额外匹配词：英文功能名、别名。用户可能用英文搜中文界面。 */
  keywords?: string[];
  /** 分组标题（已翻译）。同组相邻显示，不做二次排序。 */
  group?: string;
  run: () => void;
}

/**
 * 过滤。空查询返回全部（保持原顺序 —— 面板默认列的是「最常用」，
 * 排序权在各款手里，不在这里）。
 *
 * 多词按 AND：`保存 pdf` 要求两个词都命中同一条。命中面覆盖
 * 标题、别名、提示与分组名 —— 搜「主题」能搜到「切换主题」，
 * 搜「theme」也一样。
 */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return commands;
  const tokens = q.split(/\s+/).filter(Boolean);
  return commands.filter((c) => {
    const hay = [c.title, c.hint ?? "", c.group ?? "", ...(c.keywords ?? [])]
      .join(" ")
      .toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

/**
 * 上下移动选中项，两端循环。
 *
 * `length === 0` 时返回 0 而不是抛错：面板刚打开、过滤后为空是常态，
 * 不能让空列表把键盘处理打崩。
 */
export function moveActive(index: number, delta: number, length: number): number {
  if (length <= 0) return 0;
  return (((index + delta) % length) + length) % length;
}

/** 面板外观。只用母版令牌，不写字面色值（深浅两档由令牌切换）。 */
export const COMMAND_PALETTE_CSS = `
.cmdk-overlay {
  position: fixed;
  inset: 0;
  z-index: 900;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 14vh;
  background: var(--overlay-scrim, rgba(0, 0, 0, 0.42));
  -webkit-backdrop-filter: blur(var(--glass-blur, 12px));
  backdrop-filter: blur(var(--glass-blur, 12px));
  animation: cmdk-fade var(--dur-enter, 140ms) ease-out;
}
.cmdk-dialog {
  width: min(560px, 86vw);
  max-height: 60vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-secondary);
  color: var(--text-primary);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  box-shadow: 0 24px 60px var(--shadow);
  animation: cmdk-rise var(--dur-enter, 160ms) cubic-bezier(0.22, 1, 0.36, 1);
}
.cmdk-input {
  flex: none;
  width: 100%;
  box-sizing: border-box;
  padding: 14px 16px;
  font-size: 15px;
  color: var(--text-primary);
  background: transparent;
  border: 0;
  border-bottom: 1px solid var(--border);
  outline: none;
}
.cmdk-input::placeholder { color: var(--text-tertiary); }
.cmdk-list {
  flex: 1 1 auto;
  min-height: 0;
  margin: 0;
  padding: 6px;
  overflow-y: auto;
  list-style: none;
}
.cmdk-group {
  padding: 8px 10px 4px;
  font-size: 11px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--text-tertiary);
}
.cmdk-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  color: var(--text-secondary);
  cursor: pointer;
}
.cmdk-item[aria-selected="true"] {
  /* 选中必须有两个通道：深色档阴影为 none，只靠底色会看不出来（R4 判据） */
  color: var(--text-primary);
  background: var(--bg-primary);
  box-shadow: inset 0 0 0 1px var(--border-hover);
}
.cmdk-title { flex: 1 1 auto; }
.cmdk-hint {
  flex: none;
  font-size: 11px;
  color: var(--text-tertiary);
  font-variant-numeric: tabular-nums;
}
.cmdk-empty {
  padding: 22px 16px;
  text-align: center;
  font-size: 12px;
  color: var(--text-tertiary);
}
@keyframes cmdk-fade { from { opacity: 0; } to { opacity: 1; } }
@keyframes cmdk-rise { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) {
  .cmdk-overlay, .cmdk-dialog { animation: none; }
}
`;

let injected = false;

/**
 * 注入面板样式。幂等 —— 各款在打开面板前（或启动时）调一次即可。
 *
 * 只在浏览器环境执行：SSR / 单测里没有 `document`，直接返回。
 */
export function ensurePaletteStyles(): void {
  if (injected) return;
  if (typeof document === "undefined") return;
  const id = "rocktier-cmdk-styles";
  if (document.getElementById(id)) {
    injected = true;
    return;
  }
  const el = document.createElement("style");
  el.id = id;
  el.textContent = COMMAND_PALETTE_CSS;
  document.head.appendChild(el);
  injected = true;
}
