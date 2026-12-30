import type { Lang } from "../i18n";
import type { ColumnFilter, FilterLogic, FilterOp, SessionInfo } from "../types";
import { FILTER_OPS, filterOpNeedsValue } from "../lib/table-utils";
import { TSelect } from "./TSelect";

interface FilterPanelProps {
  lang: Lang;
  session: SessionInfo;
  filters: ColumnFilter[];
  logic: FilterLogic;
  busy: boolean;
  onChange: (filters: ColumnFilter[], logic: FilterLogic) => void;
  onClose: () => void;
}

export function FilterPanel({ lang, session, filters, logic, busy, onChange, onClose }: FilterPanelProps) {
  const zh = lang === "zh";
  const columnOptions = Array.from({ length: Math.max(1, session.columns) }, (_, c) => ({
    value: c,
    label: session.header[c] || (zh ? `列 ${c + 1}` : `Column ${c + 1}`),
  }));
  const opOptions = FILTER_OPS.map((op) => ({ value: op.value, label: zh ? op.labelZh : op.label }));

  const updateRule = (index: number, patch: Partial<ColumnFilter>) => {
    const next = filters.map((rule, i) => (i === index ? { ...rule, ...patch } : rule));
    onChange(next, logic);
  };
  const addRule = () => {
    const used = new Set(filters.map((f) => f.column));
    let col = 0;
    while (used.has(col) && col < session.columns - 1) col += 1;
    onChange([...filters, { column: col, op: "contains", value: "" }], logic);
  };
  const removeRule = (index: number) => {
    onChange(filters.filter((_, i) => i !== index), logic);
  };

  return (
    <div className="t-panel" data-testid="filter-panel">
      <div className="t-panel-head">
        <span className="t-panel-title">{zh ? "筛选条件" : "Filters"}</span>
        {filters.length > 1 && (
          <div className="t-select-wrap">
            <span className="t-select-label">{zh ? "组合" : "Match"}</span>
            <TSelect
              value={logic}
              disabled={busy}
              onChange={(v) => onChange(filters, v === "or" ? "or" : "and")}
              ariaLabel={zh ? "条件组合方式" : "Filter combination"}
              options={[
                { value: "and", label: zh ? "全部满足 (AND)" : "All (AND)" },
                { value: "or", label: zh ? "任意满足 (OR)" : "Any (OR)" },
              ]}
            />
          </div>
        )}
        <span className="t-panel-spacer" />
        <button type="button" className="btn" onClick={addRule} disabled={busy}>
          {zh ? "添加条件" : "Add condition"}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {zh ? "收起" : "Hide"}
        </button>
      </div>
      {filters.length === 0 ? (
        <p className="export-note">
          {zh ? "点击“添加条件”按列组合筛选；筛选结果会直接作用于主网格与导出。" : "Add a condition to filter rows in the main grid and in exports."}
        </p>
      ) : (
        <div className="t-panel-rules">
          {filters.map((rule, index) => {
            const opDef = FILTER_OPS.find((item) => item.value === rule.op);
            const needsValue = opDef ? opDef.needsValue : filterOpNeedsValue(rule.op);
            return (
              <div className="t-rule-row" key={index}>
                <TSelect
                  className="t-rule-col"
                  value={rule.column}
                  disabled={busy}
                  onChange={(v) => updateRule(index, { column: Number(v) })}
                  options={columnOptions}
                  ariaLabel={zh ? "筛选列" : "Filter column"}
                />
                <TSelect
                  className="t-rule-op"
                  value={rule.op}
                  disabled={busy}
                  onChange={(v) => updateRule(index, { op: v as FilterOp })}
                  options={opOptions}
                  ariaLabel={zh ? "筛选条件" : "Filter operator"}
                />
                {needsValue && (
                  <input
                    className="t-input t-rule-value"
                    type="text"
                    value={rule.value}
                    disabled={busy}
                    placeholder={zh ? "匹配值" : "Value"}
                    onChange={(e) => updateRule(index, { value: e.target.value })}
                  />
                )}
                <button
                  type="button"
                  className="t-icon-btn"
                  onClick={() => removeRule(index)}
                  disabled={busy}
                  aria-label={zh ? "删除条件" : "Remove condition"}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface ColumnsPanelProps {
  lang: Lang;
  session: SessionInfo;
  hiddenCols: number[];
  colOrder: number[];
  frozenCols: number;
  busy: boolean;
  onChange: (hiddenCols: number[], colOrder: number[], frozenCols: number) => void;
  onClose: () => void;
}

export function ColumnsPanel({
  lang,
  session,
  hiddenCols,
  colOrder,
  frozenCols,
  busy,
  onChange,
  onClose,
}: ColumnsPanelProps) {
  const zh = lang === "zh";
  const total = Math.max(1, session.columns);
  const fullOrder: number[] = [];
  const seen = new Set<number>();
  for (const c of colOrder) {
    if (c >= 0 && c < total && !seen.has(c)) {
      seen.add(c);
      fullOrder.push(c);
    }
  }
  for (let c = 0; c < total; c++) {
    if (!seen.has(c)) fullOrder.push(c);
  }
  const hidden = new Set(hiddenCols);
  const visibleCount = fullOrder.filter((c) => !hidden.has(c)).length;

  const toggle = (col: number) => {
    const next = new Set(hidden);
    if (next.has(col)) next.delete(col);
    else if (visibleCount > 1) next.add(col);
    onChange(Array.from(next).sort((a, b) => a - b), fullOrder, frozenCols);
  };
  const move = (col: number, dir: -1 | 1) => {
    const idx = fullOrder.indexOf(col);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= fullOrder.length) return;
    const next = [...fullOrder];
    [next[idx], next[target]] = [next[target], next[idx]];
    onChange(hiddenCols, next, frozenCols);
  };

  return (
    <div className="t-panel" data-testid="columns-panel">
      <div className="t-panel-head">
        <span className="t-panel-title">{zh ? "列管理" : "Columns"}</span>
        <div className="t-select-wrap">
          <span className="t-select-label">{zh ? "冻结前" : "Freeze"}</span>
          <TSelect
            value={frozenCols}
            disabled={busy}
            onChange={(v) => onChange(hiddenCols, fullOrder, Number(v))}
            ariaLabel={zh ? "冻结列数" : "Frozen column count"}
            options={[0, 1, 2, 3].map((n) => ({
              value: n,
              label: n === 0 ? (zh ? "不冻结" : "None") : zh ? `${n} 列` : `${n} column(s)`,
            }))}
          />
        </div>
        <span className="t-panel-spacer" />
        <button type="button" className="btn" onClick={onClose}>
          {zh ? "收起" : "Hide"}
        </button>
      </div>
      <div className="t-panel-columns">
        {fullOrder.map((col, idx) => {
          const isHidden = hidden.has(col);
          const name = session.header[col] || (zh ? `列 ${col + 1}` : `Column ${col + 1}`);
          return (
            <div className={`t-column-row${isHidden ? " t-column-row-hidden" : ""}`} key={col}>
              <label className="t-check">
                <input
                  type="checkbox"
                  checked={!isHidden}
                  disabled={busy || (!isHidden && visibleCount <= 1)}
                  onChange={() => toggle(col)}
                />
                <span className="t-column-name" title={name}>
                  {name}
                </span>
              </label>
              <span className="t-column-actions">
                <button
                  type="button"
                  className="t-icon-btn"
                  disabled={busy || idx === 0}
                  onClick={() => move(col, -1)}
                  aria-label={zh ? "上移" : "Move up"}
                  title={zh ? "上移（置顶）" : "Move up"}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="t-icon-btn"
                  disabled={busy || idx === fullOrder.length - 1}
                  onClick={() => move(col, 1)}
                  aria-label={zh ? "下移" : "Move down"}
                  title={zh ? "下移" : "Move down"}
                >
                  ↓
                </button>
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
