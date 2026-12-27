import { memo } from "react";
import type { ViewMode } from "../types";
import { t, useUiLang } from "../i18n";

interface Props {
  viewMode: ViewMode;
  /** 分段控件语义：点哪项即切到该态（不再用 disabled 表达"选中"） */
  onSelectView: (v: ViewMode) => void;
  onToggleSidebar: () => void;
  onNew: () => void;
  onOpen: () => void;
  onSave: () => void;
  modified: boolean;
  displayName: string;
  /** 当前文档路径：标题栏第二行显示所在目录（设计稿 lenso 的 doc-title） */
  filePath?: string | null;
  themeMode: "dark" | "light" | "sepia" | "contrast";
  onToggleTheme: () => void;
  onFindReplace: () => void;
  onExportPdf: () => void;
  onExportHtml: () => void;
  onStartSlides?: () => void;
  hasFrontmatter: boolean;
  frontmatterOpen: boolean;
  onToggleInfo: () => void;
  onTrySample?: () => void;
}

export const Toolbar = memo(function Toolbar({
  viewMode,
  onSelectView,
  onToggleSidebar,
  onNew,
  onOpen,
  onSave,
  modified,
  displayName,
  filePath,
  themeMode,
  onToggleTheme,
  onFindReplace,
  onExportPdf,
  onExportHtml,
  onStartSlides,
  hasFrontmatter,
  frontmatterOpen,
  onToggleInfo,
  onTrySample,
}: Props) {
  useUiLang(); // 语言切换时重渲染
  /* 标题栏第二行：文档所在目录（设计稿 lenso 的 doc-title）。
     未落盘的新文档没有目录可言，就写「草稿」—— 比留空更能说明状态。 */
  const dirLabel = filePath
    ? filePath.replace(/[/\\][^/\\]+$/, "") || filePath
    : t("doc.noPath");
  return (
    <header className="toolbar" data-tauri-drag-region>
      <div className="toolbar-side">
        <button className="tbar-btn" onClick={onToggleSidebar} title={t("toolbar.toggleSidebar")} aria-label={t("toolbar.toggleSidebar")}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
            <rect x="1.5" y="1.5" width="13" height="13" rx="2" />
            <line x1="5.5" y1="1.5" x2="5.5" y2="14.5" />
          </svg>
        </button>
        {/* 品牌收成 18px 图标 + 唯一抬头呼吸灯（2026-12-05 Apple Tahoe 规范） */}
        <img className="toolbar-mark" src="/favicon.png" alt="" />
        <span className="breath-lamp" data-state={modified ? "busy" : "idle"} aria-hidden="true">
          <span className="breath-lamp-core" />
        </span>
        <div className="doc-title" title={filePath || displayName}>
          <span className="name">{displayName}{modified ? " *" : ""}</span>
          <span className="path">{dirLabel}</span>
        </div>
      </div>

      <div className="toolbar-center">
        {/* 分段控件用和面板里一样的词：仅编辑 / 分屏 / 仅预览。
            aria-pressed 表达选中，视觉上是实底反白，不靠颜色单独编码。 */}
        <div className="view-switch" role="group" aria-label={t("toolbar.viewGroup")}>
          {/* 窄窗（≤720px）只留图标：文字版三枚会被顶掉、切换器整体消失，
              而视图切换是主操作，任何宽度都得在。图标仅窄窗显示，宽窗仍是文字。 */}
          <button
            className="seg-btn"
            aria-pressed={viewMode === "editor"}
            onClick={() => onSelectView("editor")}
            title={t("toolbar.editorOnly")}
          >
            <svg className="seg-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2.5 13.5 3.5 10 11 2.5l2.5 2.5L6 12.5l-3.5 1z" />
            </svg>
            <span className="seg-text">{t("toolbar.editorOnly")}</span>
          </button>
          <button
            className="seg-btn"
            aria-pressed={viewMode === "split"}
            onClick={() => onSelectView("split")}
            title={t("toolbar.split")}
          >
            <svg className="seg-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="1.5" y="2.5" width="5.5" height="11" rx="1" />
              <rect x="9" y="2.5" width="5.5" height="11" rx="1" />
            </svg>
            <span className="seg-text">{t("toolbar.split")}</span>
          </button>
          <button
            className="seg-btn"
            aria-pressed={viewMode === "preview"}
            onClick={() => onSelectView("preview")}
            title={t("toolbar.previewOnly")}
          >
            <svg className="seg-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
              <circle cx="8" cy="8" r="1.8" />
            </svg>
            <span className="seg-text">{t("toolbar.previewOnly")}</span>
          </button>
          <button
            className="seg-btn"
            aria-pressed={viewMode === "live"}
            onClick={() => onSelectView("live")}
            title={t("toolbar.livePreview")}
          >
            <svg className="seg-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 12.5 5 9l2.5 2.5L13 5" />
              <circle cx="13" cy="5" r="1.2" />
            </svg>
            <span className="seg-text">{t("toolbar.livePreview")}</span>
          </button>
        </div>
      </div>

      <div className="toolbar-actions">
        {onTrySample && (
          <button className="tbar-btn tbar-sample" onClick={onTrySample} title={t("toolbar.trySampleTitle")} aria-label={t("toolbar.trySample")}>
            {t("toolbar.trySample")}
          </button>
        )}
        <button className="tbar-btn" onClick={onNew} title={t("toolbar.new")} aria-label={t("toolbar.new")}>
          <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
            <line x1="7.5" y1="2" x2="7.5" y2="13" />
            <line x1="2" y1="7.5" x2="13" y2="7.5" />
          </svg>
        </button>
        <button className="tbar-btn" onClick={onOpen} title={t("toolbar.open")} aria-label={t("toolbar.open")}>
          <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
            <path d="M2 4h4l1.5 1.5H12a1 1 0 0 1 1 1V11a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z" />
          </svg>
        </button>
        {/* 未保存态已由名字旁「未保存」承载；这里不再加裸红点，避免红点单独编码状态 */}
        <button className="tbar-btn" onClick={onSave} title={t("toolbar.save")} aria-label={t("toolbar.save")}>
          <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
            <path d="M3 1v5h8V1M3 14v-4h9v4" />
            <path d="M1 6v8h13V6" />
          </svg>
        </button>
        <button
          className="tbar-btn"
          onClick={onFindReplace}
          title={t("toolbar.find")}
          aria-label={t("toolbar.find")}
        >
          <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
            <circle cx="6.5" cy="6.5" r="4" />
            <line x1="9.5" y1="9.5" x2="13" y2="13" />
          </svg>
        </button>
        {hasFrontmatter && (
          <button
            className={`tbar-btn ${frontmatterOpen ? "active" : ""}`}
            onClick={onToggleInfo}
            title={t("toolbar.info")}
            aria-label={t("toolbar.info")}
          >
            <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" aria-hidden="true">
              <circle cx="7.5" cy="7.5" r="5.5" />
              <circle cx="7.5" cy="5" r="0.8" fill="currentColor" stroke="none" />
              <line x1="7.5" y1="7" x2="7.5" y2="11" />
            </svg>
          </button>
        )}
        {/* 家族唯一主题按钮：.icon-btn（28×28 + 40px 命中区）。
            四档循环 dark → light → sepia → contrast（2026-11-15 取消「跟随系统」，
            2026-11-25 加暖纸 / 高对比两套扩展主题）。
            2026-11-15 二次简化：固定一枚太阳，颜色随主题走（currentColor），
            当前档位由角标 + title/aria 说明。 */}
        <button
          className="icon-btn"
          data-mode={themeMode}
          onClick={onToggleTheme}
          title={`${t("toolbar.theme")} \u00b7 ${t(`theme.mode.${themeMode}`)}`}
          aria-label={`${t("toolbar.theme")}: ${t(`theme.mode.${themeMode}`)}`}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </svg>
        </button>
        {onStartSlides && (
          <button className="tbar-btn" onClick={onStartSlides} title={t("toolbar.present")} aria-label={t("toolbar.present")}>
            <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="1.5" y="2.5" width="12" height="8" rx="1.2" />
              <path d="M5.5 13h4M7.5 10.5V13M6.3 5.2l3 1.3-3 1.3z" />
            </svg>
          </button>
        )}
        {/* 主操作是导出 PDF，图标级的 HTML 导出与它并列：两者都是「把文档
            交给别人」，不抢主按钮的视线，但也不该藏进二级菜单里。 */}
        <button className="tbar-btn" onClick={onExportHtml} title={t("toolbar.exportHtml")} aria-label={t("toolbar.exportHtml")}>
          <svg width="15" height="15" viewBox="0 0 15 15" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3.5 1.5h6l3 3v9h-9z" />
            <path d="M9.5 1.5v3h3" />
            <path d="M6.5 7.5 5.5 9l1 1.5M8.5 7.5 9.5 9l-1 1.5" />
          </svg>
        </button>
        <button className="export-btn" onClick={onExportPdf} title={t("toolbar.exportPdf")}>
          {t("toolbar.export")}
        </button>
      </div>
    </header>
  );
});
