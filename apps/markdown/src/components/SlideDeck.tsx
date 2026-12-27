// Rocktier Markdown — 一键幻灯片演示模式（按 `---` 分页，全屏极简呈现）
import { useEffect, useMemo, useState } from "react";
import { t } from "../i18n";
import { parseMarkdown } from "../services/markdown";
import { clampSlideIndex, splitMarkdownSlides } from "../services/slides";

interface Props {
  content: string;
  onClose: () => void;
}

export function SlideDeck({ content, onClose }: Props) {
  const slides = useMemo(() => splitMarkdownSlides(content), [content]);
  const [index, setIndex] = useState(0);

  const safeIndex = clampSlideIndex(index, slides.length);
  const currentHtml = useMemo(
    () => (slides[safeIndex] ? parseMarkdown(slides[safeIndex]) : ""),
    [slides, safeIndex],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
        e.preventDefault();
        setIndex((i) => clampSlideIndex(i + 1, slides.length));
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        setIndex((i) => clampSlideIndex(i - 1, slides.length));
      } else if (e.key === "Home") {
        e.preventDefault();
        setIndex(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setIndex(slides.length - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [slides.length, onClose]);

  const ratio = slides.length > 0 ? (safeIndex + 1) / slides.length : 1;

  return (
    <div className="slide-deck" role="dialog" aria-modal="true" aria-label={t("toolbar.present")}>
      <div className="slide-progress" aria-hidden="true">
        <i style={{ transform: `scaleX(${ratio})` }} />
      </div>

      <div className="slide-stage">
        {currentHtml ? (
          <article
            className="md-viewer slide-card"
            dangerouslySetInnerHTML={{ __html: currentHtml }}
          />
        ) : (
          <p className="slide-empty">{t("slides.empty")}</p>
        )}
      </div>

      <footer className="slide-hud">
        <span className="slide-hint">{t("slides.hint")}</span>
        <div className="slide-controls">
          <button
            type="button"
            className="slide-btn"
            disabled={safeIndex <= 0}
            onClick={() => setIndex((i) => clampSlideIndex(i - 1, slides.length))}
          >
            {t("slides.prev")}
          </button>
          <span className="slide-counter">
            {safeIndex + 1} / {slides.length}
          </span>
          <button
            type="button"
            className="slide-btn"
            disabled={safeIndex >= slides.length - 1}
            onClick={() => setIndex((i) => clampSlideIndex(i + 1, slides.length))}
          >
            {t("slides.next")}
          </button>
          <button type="button" className="slide-btn slide-exit" onClick={onClose}>
            {t("slides.exit")}
          </button>
        </div>
      </footer>
    </div>
  );
}
