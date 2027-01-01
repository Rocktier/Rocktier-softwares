import { useEffect, useState } from "react";
import type { Lang } from "../i18n";
import type { MarksReport, NormalizeOptions, NormalizeResult } from "../types";
import * as api from "../services/api";
import { describeError } from "../lib/errors";
import { marksHint } from "../lib/table-utils";

interface NormalizeDialogProps {
  lang: Lang;
  path: string;
  sheet: string | null;
  onClose: () => void;
  onDone: (result: NormalizeResult) => void;
}

const OPTIONS: { key: keyof NormalizeOptions; zh: string; en: string }[] = [
  {
    key: "unmerge",
    zh: "铺满合并单元格 —— 合并区的值写进每一行，排序和筛选不再漏行。",
    en: "Fill merged cells — the value reaches every row, so sorting and filtering stop skipping rows.",
  },
  {
    key: "fillColor",
    zh: "底色变成 _fill_color 列 —— 每行取出现最多的那格颜色。",
    en: "Turn fills into a _fill_color column — each row takes its most common fill.",
  },
  {
    key: "strikethrough",
    zh: "删除线变成 _strikethrough 列 —— 划掉的行可以筛出来单独统计。",
    en: "Turn strikethrough into a _strikethrough column — crossed-out rows become filterable.",
  },
  {
    key: "clean",
    zh: "清掉隐形字符 —— 零宽空格、全角空格、格内换行与首尾空白。",
    en: "Strip invisible characters — zero-width spaces, ideographic spaces, in-cell line breaks, outer blanks.",
  },
];

export function NormalizeDialog({
  lang,
  path,
  sheet,
  onClose,
  onDone,
}: NormalizeDialogProps) {
  const zh = lang === "zh";
  const [marks, setMarks] = useState<MarksReport | null>(null);
  const [checking, setChecking] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const [opts, setOpts] = useState<NormalizeOptions>({
    unmerge: true,
    fillColor: true,
    strikethrough: true,
    clean: true,
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setChecking(true);
    setProblem(null);
    api
      .scanMarks(path, sheet)
      .then((res) => {
        if (alive) setMarks(res);
      })
      .catch((e: unknown) => {
        if (alive) setProblem(typeof e === "string" ? e : String(e));
      })
      .finally(() => {
        if (alive) setChecking(false);
      });
    return () => {
      alive = false;
    };
  }, [path, sheet]);

  const toggle = (key: keyof NormalizeOptions) => {
    setOpts((prev) => {
      const next: NormalizeOptions = { ...prev };
      next[key] = !next[key];
      return next;
    });
  };

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.normalizeTable(path, sheet, opts);
      onDone(res);
    } catch (e) {
      setError(describeError(e, lang));
      setBusy(false);
    }
  };

  const allOff =
    !opts.unmerge && !opts.fillColor && !opts.strikethrough && !opts.clean;
  const found =
    marks !== null &&
    (marks.mergedCells > 0 ||
      marks.coloredCells > 0 ||
      marks.strikeCells > 0 ||
      marks.dirtyCells > 0);

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div
        className="modal normalize-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={
          zh ? "把 Excel 格式变成数据" : "Turn Excel formatting into data"
        }
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <h2>
            {zh ? "把 Excel 格式变成数据" : "Turn Excel formatting into data"}
          </h2>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            disabled={busy}
            aria-label={zh ? "关闭" : "Close"}
          >
            ×
          </button>
        </div>

        {checking && (
          <p className="export-note">
            {zh ? "正在检查这张表的合并单元格与样式…" : "Looking for merged ranges and styling…"}
          </p>
        )}

        {!checking && problem && (
          <p className="license-error" role="alert">
            {describeError(problem, lang)}
          </p>
        )}

        {!checking && !problem && marks === null && (
          <p className="export-note">
            {zh
              ? "只有 .xlsx 文件才带这些格式；CSV 与 .xls 没有可还原的样式。"
              : "Only .xlsx files carry this kind of formatting — CSV and .xls have no style to recover."}
          </p>
        )}

        {!checking && !problem && marks !== null && !found && (
          <p className="export-note">
            {zh
              ? `工作表 ${marks.sheet} 里没有合并单元格、底色、删除线或隐形字符。`
              : `Sheet ${marks.sheet} has no merged cells, fills, strikethrough or invisible characters.`}
          </p>
        )}

        {!checking && !problem && marks !== null && found && (
          <>
            <div className="export-section">
              <div className="export-section-title">
                {zh ? `工作表 ${marks.sheet}` : `Sheet ${marks.sheet}`}
              </div>
              <p className="export-note">{marksHint(marks, zh)}</p>
              {marks.topColors.length > 0 && (
                <div
                  className="normalize-swatches"
                  aria-label={zh ? "出现的底色" : "Colours present"}
                >
                  {marks.topColors.map((color) => (
                    <span
                      className="normalize-swatch"
                      key={color}
                      title={color}
                      style={{ background: color }}
                    />
                  ))}
                  {marks.distinctColors > marks.topColors.length && (
                    <span className="export-note">
                      {zh
                        ? `另有 ${marks.distinctColors - marks.topColors.length} 种颜色`
                        : `${marks.distinctColors - marks.topColors.length} more colours`}
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="export-section">
              <div className="export-section-title">
                {zh ? "要做哪些" : "What to apply"}
              </div>
              {OPTIONS.map((option) => (
                <label className="t-check normalize-option" key={option.key}>
                  <input
                    type="checkbox"
                    checked={opts[option.key]}
                    disabled={busy}
                    onChange={() => toggle(option.key)}
                  />
                  <span>{zh ? option.zh : option.en}</span>
                </label>
              ))}
              <p className="export-note">
                {zh ? "原文件只读不改，结果写成一张新表重开；排序与筛选会清空。" : "The source file is never modified; the result opens as a new table, so the current sort and filters reset."}
              </p>
            </div>
          </>
        )}

        {error && (
          <p className="license-error" role="alert">
            {error}
          </p>
        )}

        <div className="modal-foot">
          <span className="modal-spacer" />
          <button
            type="button"
            className="btn"
            onClick={onClose}
            disabled={busy}
          >
            {zh ? "取消" : "Cancel"}
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => void run()}
            disabled={busy || checking || !found || allOff}
          >
            {busy ? (zh ? "正在还原…" : "Rebuilding…") : zh ? "还原并重新打开" : "Rebuild & reopen"}
          </button>
        </div>
      </div>
    </div>
  );
}
