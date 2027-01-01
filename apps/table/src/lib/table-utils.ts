/**
 * Rocktier Table 前端纯函数：大小/数字格式化、列宽估算、选区与 TSV 生成、
 * 导出默认文件名与公式加固判定。无 DOM/Tauri 依赖，Node 测试可直接执行。
 */

export interface CellPos {
  row: number;
  col: number;
}

export interface CellSelection {
  anchor: CellPos;
  focus: CellPos;
}

export interface NormalizedSelection {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
}

export interface DelimiterOption {
  value: string;
  label: string;
  labelZh: string;
}

export const DELIMITERS: DelimiterOption[] = [
  { value: ",", label: "Comma ( , )", labelZh: "逗号 ( , )" },
  { value: "\t", label: "Tab", labelZh: "制表符" },
  { value: ";", label: "Semicolon ( ; )", labelZh: "分号 ( ; )" },
  { value: "|", label: "Pipe ( | )", labelZh: "竖线 ( | )" },
];

export const ENCODINGS = [
  { value: "auto", label: "Auto" },
  { value: "utf-8", label: "UTF-8" },
  { value: "gbk", label: "GBK" },
  { value: "gb18030", label: "GB18030" },
  { value: "utf-16le", label: "UTF-16 LE" },
  { value: "utf-16be", label: "UTF-16 BE" },
  { value: "shift_jis", label: "Shift-JIS" },
  { value: "windows-1252", label: "Windows-1252" },
];

export const FORMULA_PREFIXES = ["=", "+", "-", "@", "\t", "\r"];

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "0 B";
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

export function formatCount(n: number): string {
  if (!Number.isFinite(n)) return "0";
  const sign = n < 0 ? "-" : "";
  return sign + Math.trunc(Math.abs(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function delimiterLabel(delim: string): string {
  switch (delim) {
    case ",":
      return "CSV";
    case "\t":
      return "TSV";
    case ";":
      return "Semicolon";
    case "|":
      return "Pipe";
    default:
      return delim;
  }
}

function widthForLen(maxLen: number): number {
  return Math.max(96, Math.min(240, maxLen * 8 + 40));
}

export function columnInitialWidth(header: string, samples?: readonly string[]): number {
  let maxLen = header ? header.length : 0;
  if (samples) {
    for (const value of samples) {
      if (value && value.length > maxLen) maxLen = value.length;
    }
  }
  return widthForLen(maxLen);
}

export function initialColumnWidths(
  headers: readonly string[],
  rows: readonly (readonly string[])[] = [],
): number[] {
  return headers.map((header, c) => {
    let maxLen = header ? header.length : 0;
    for (const row of rows) {
      const value = row[c];
      if (value && value.length > maxLen) maxLen = value.length;
    }
    return widthForLen(maxLen);
  });
}

export function gutterWidth(totalRows: number): number {
  const rows = Number.isFinite(totalRows) ? Math.max(1, Math.trunc(totalRows)) : 1;
  return Math.max(56, Math.min(120, formatCount(rows).length * 7 + 22));
}

export function normalizeSelection(sel: CellSelection): NormalizedSelection {
  const r1 = Math.min(sel.anchor.row, sel.focus.row);
  const r2 = Math.max(sel.anchor.row, sel.focus.row);
  const c1 = Math.min(sel.anchor.col, sel.focus.col);
  const c2 = Math.max(sel.anchor.col, sel.focus.col);
  return { rowStart: r1, rowEnd: r2, colStart: c1, colEnd: c2 };
}

export function isCellSelected(sel: NormalizedSelection, row: number, col: number): boolean {
  return row >= sel.rowStart && row <= sel.rowEnd && col >= sel.colStart && col <= sel.colEnd;
}

function tsvField(value: string): string {
  if (value.includes("\t") || value.includes("\n") || value.includes("\r") || value.includes('"')) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function buildTsv(rows: string[][]): string {
  return rows.map((row) => row.map(tsvField).join("\t")).join("\n");
}

export function needsFormulaGuard(value: string): boolean {
  if (!value) return false;
  return FORMULA_PREFIXES.includes(value[0]);
}

export function guardFormulaFields(row: string[]): string[] {
  return row.map((field) => (needsFormulaGuard(field) ? `'${field}` : field));
}

function stripExtension(name: string): string {
  const base = name.replace(/^.*[\\/]/, "");
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

export const XLSX_MAX_DATA_ROWS = 1_048_575;

export function xlsxVolumeCount(rows: number): number {
  if (!Number.isFinite(rows) || rows <= 0) return 1;
  return Math.max(1, Math.ceil(Math.trunc(rows) / XLSX_MAX_DATA_ROWS));
}

export function defaultExportName(
  sourceName: string,
  scope: "preview" | "all",
  outDelim: string,
  format?: "csv" | "tsv" | "xlsx",
): string {
  const ext = format === "xlsx" ? "xlsx" : outDelim === "\t" ? "tsv" : "csv";
  const stem = stripExtension(sourceName || "table");
  return `${stem}-${scope === "all" ? "export" : "preview"}.${ext}`;
}

export function canExportScope(scope: "preview" | "all", fullAccess: boolean): boolean {
  return scope === "preview" || fullAccess;
}

export function isSpreadsheetPath(path: string): boolean {
  const clean = path.split(/[?#]/)[0] ?? path;
  return /\.(xlsx|xls)$/i.test(clean);
}

export function defaultRescueName(sourceName: string): string {
  const stem = stripExtension(sourceName || "sheet");
  return `${stem}-rescued.xlsx`;
}

/** 列统计面板的数字展示：整数加千分位，小数最多 4 位并去掉尾零。 */
export function formatProfileNumber(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (Number.isInteger(value) && Math.abs(value) < 1e15) return formatCount(value);
  if (Math.abs(value) >= 1e15) return value.toExponential(2);
  const fixed = value.toFixed(4);
  const negative = fixed.startsWith("-");
  const body = negative ? fixed.slice(1) : fixed;
  const [intRaw, fracRaw = ""] = body.split(".");
  const intPart = formatCount(Number(intRaw || "0"));
  const frac = fracRaw.replace(/0+$/, "");
  return `${negative ? "-" : ""}${intPart}${frac ? `.${frac}` : ""}`;
}

export type CleanFilterOp = "contains" | "equals" | "nonempty";

export type ViewFilterOp =
  | "contains"
  | "not_contains"
  | "equals"
  | "not_equals"
  | "starts_with"
  | "empty"
  | "nonempty"
  | "gt"
  | "gte"
  | "lt"
  | "lte";

export interface CleanFilter {
  column: number;
  op: CleanFilterOp;
  value: string;
}

export interface ViewFilterRule {
  column: number;
  op: ViewFilterOp;
  value: string;
}

export const FILTER_OPS: { value: ViewFilterOp; label: string; labelZh: string; needsValue: boolean }[] = [
  { value: "contains", label: "Contains", labelZh: "包含", needsValue: true },
  { value: "not_contains", label: "Does not contain", labelZh: "不包含", needsValue: true },
  { value: "equals", label: "Equals", labelZh: "等于", needsValue: true },
  { value: "not_equals", label: "Does not equal", labelZh: "不等于", needsValue: true },
  { value: "starts_with", label: "Starts with", labelZh: "开头是", needsValue: true },
  { value: "empty", label: "Is empty", labelZh: "为空", needsValue: false },
  { value: "nonempty", label: "Is not empty", labelZh: "非空", needsValue: false },
  { value: "gt", label: ">", labelZh: "大于", needsValue: true },
  { value: "gte", label: "≥", labelZh: "大于等于", needsValue: true },
  { value: "lt", label: "<", labelZh: "小于", needsValue: true },
  { value: "lte", label: "≤", labelZh: "小于等于", needsValue: true },
];

export function filterOpNeedsValue(op: ViewFilterOp): boolean {
  return op !== "empty" && op !== "nonempty";
}

/** 与 Rust `parse_plain_number` 同口径：拒绝前导零、科学计数与超长数字。 */
export function parsePlainNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function compareFilterValues(value: string, needle: string): number {
  const left = parsePlainNumber(value);
  const right = parsePlainNumber(needle);
  if (left !== null && right !== null) return left === right ? 0 : left < right ? -1 : 1;
  const a = value.toLowerCase();
  const b = needle.toLowerCase();
  return a === b ? 0 : a < b ? -1 : 1;
}

/** 与 Rust 引擎 `filter_matches_field` 同口径：字符串大小写不敏感，比较运算符数值优先、失败回退字典序。 */
export function matchesFilterValue(value: string | undefined, op: ViewFilterOp | CleanFilterOp, needle: string): boolean {
  const field = value ?? "";
  const lowerNeedle = needle.toLowerCase();
  switch (op) {
    case "empty":
      return field.length === 0;
    case "nonempty":
      return field.length > 0;
    case "not_contains":
      return !(needle === "" || field.toLowerCase().includes(lowerNeedle));
    case "contains":
      if (needle === "") return true;
      return field.toLowerCase().includes(lowerNeedle);
    case "not_equals":
      return field.toLowerCase() !== lowerNeedle;
    case "equals":
      return field.toLowerCase() === lowerNeedle;
    case "starts_with":
      if (needle === "") return true;
      return field.toLowerCase().startsWith(lowerNeedle);
    case "gt":
      return compareFilterValues(field, needle) > 0;
    case "gte":
      return compareFilterValues(field, needle) >= 0;
    case "lt":
      return compareFilterValues(field, needle) < 0;
    case "lte":
      return compareFilterValues(field, needle) <= 0;
    default:
      return true;
  }
}

export type FilterLogic = "and" | "or";

export function rowMatchesFilters(
  row: readonly string[],
  filters: readonly ViewFilterRule[],
  logic: FilterLogic,
): boolean {
  if (filters.length === 0) return true;
  const results = filters.map((rule) => matchesFilterValue(row[rule.column], rule.op, rule.value));
  return logic === "and" ? results.every(Boolean) : results.some(Boolean);
}

/** 应用列序（colOrder 优先，缺失列追加）与隐藏列，返回可见原始列索引。 */
export function computeVisibleColumns(
  columns: number,
  hiddenCols: readonly number[],
  colOrder: readonly number[],
): number[] {
  if (columns <= 0) return [];
  const hidden = new Set(hiddenCols.filter((c) => Number.isInteger(c) && c >= 0 && c < columns));
  const order: number[] = [];
  const seen = new Set<number>();
  for (const col of colOrder) {
    if (Number.isInteger(col) && col >= 0 && col < columns && !seen.has(col)) {
      seen.add(col);
      order.push(col);
    }
  }
  for (let col = 0; col < columns; col++) {
    if (!seen.has(col)) order.push(col);
  }
  return order.filter((col) => !hidden.has(col));
}

export interface SortSpecLike {
  col: number;
  dir: "asc" | "desc";
  numericAuto: boolean;
}

/** 表头单击循环：无 → 升序 → 降序 → 无；换列则从升序开始。 */
export function cycleSort(current: SortSpecLike | null | undefined, col: number): SortSpecLike | null {
  if (!current || current.col !== col) return { col, dir: "asc", numericAuto: true };
  if (current.dir === "asc") return { col, dir: "desc", numericAuto: current.numericAuto };
  return null;
}

export function formatFilterSummary(filters: readonly ViewFilterRule[], logic: FilterLogic, zh: boolean): string {
  if (filters.length === 0) return zh ? "无筛选" : "No filters";
  return filters
    .map((rule) => {
      const op = FILTER_OPS.find((item) => item.value === rule.op);
      const name = op ? (zh ? op.labelZh : op.label) : rule.op;
      return filterOpNeedsValue(rule.op) ? `${name} ${rule.value}` : name;
    })
    .join(logic === "and" ? (zh ? " 且 " : " AND ") : zh ? " 或 " : " OR ");
}

/** 清洗按列拆表的文件名，与 Rust `safe_group_filename` 同口径。 */
export function sanitizeGroupFilename(value: string, fallback = "group"): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    const bad = /[\\/:*?"<>|]/.test(ch) || code < 32 || code === 127;
    out += bad ? "_" : ch;
  }
  const trimmed = out.trim().replace(/^\.+|\.+$/g, "").trim();
  let name = trimmed.length === 0 ? fallback : trimmed;
  const upper = name.toUpperCase();
  const reserved = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/.test(upper);
  if (reserved || upper.length === 0) name = `${fallback}_`;
  return Array.from(name).slice(0, 80).join("");
}

export function applyColumnFilter(
  rows: readonly (readonly string[])[],
  filter: CleanFilter | null,
): string[][] {
  if (!filter) return rows.map((row) => [...row]);
  return rows
    .filter((row) => matchesFilterValue(row[filter.column], filter.op, filter.value))
    .map((row) => [...row]);
}

export function dedupeRowsByColumn(
  rows: readonly (readonly string[])[],
  column: number | null,
): string[][] {
  if (column === null || column === undefined) return rows.map((row) => [...row]);
  const seen = new Set<string>();
  const out: string[][] = [];
  for (const row of rows) {
    const key = row[column] ?? "";
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([...row]);
  }
  return out;
}

export function cleanRows(
  rows: readonly (readonly string[])[],
  filter: CleanFilter | null,
  dedupeColumn: number | null,
): string[][] {
  return dedupeRowsByColumn(applyColumnFilter(rows, filter), dedupeColumn);
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** 带符号的差异值，用于差额与涨跌幅。整数走千分位，小数保留 digits 位。 */
export function formatSigned(value: number | null, digits = 2): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const rounded = Number(value.toFixed(Math.abs(value) >= 1_000 ? 0 : digits));
  const sign = rounded > 0 ? "+" : rounded < 0 ? "-" : "";
  const magnitude = Math.abs(rounded);
  const body = Number.isInteger(magnitude)
    ? magnitude.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")
    : magnitude.toFixed(digits);
  return `${sign}${body}`;
}

export interface DiffCapsuleCounts {
  added: number;
  removed: number;
  modified: number;
  unchanged: number;
}

/** 差异概览的一句话：`+12 新增 · -3 删除 · ~18 改动 · 90 一致`。零计数项省略。 */
export function diffCapsules(counts: DiffCapsuleCounts, zh: boolean): string {
  const parts: string[] = [];
  if (counts.added > 0) parts.push(`+${formatCount(counts.added)} ${zh ? "新增" : "added"}`);
  if (counts.removed > 0) parts.push(`−${formatCount(counts.removed)} ${zh ? "删除" : "removed"}`);
  if (counts.modified > 0) parts.push(`~${formatCount(counts.modified)} ${zh ? "改动" : "modified"}`);
  if (parts.length === 0) {
    return zh ? `无差异（${formatCount(counts.unchanged)} 行一致）` : `No differences (${formatCount(counts.unchanged)} rows identical)`;
  }
  if (counts.unchanged > 0) parts.push(zh ? `${formatCount(counts.unchanged)} 行一致` : `${formatCount(counts.unchanged)} identical`);
  return parts.join(" · ");
}

/** T2-2 探测结果里适合说给人听的那几个数（结构上就是 MarksReport 的子集）。 */
export interface MarksCounts {
  mergedRanges: number;
  coloredCells: number;
  strikeCells: number;
  dirtyCells: number;
}

/** 提示条一句话：这张表有多少信息只活在 Excel 格式里，零项省略。 */
export function marksHint(marks: MarksCounts, zh: boolean): string {
  const parts: string[] = [];
  if (marks.mergedRanges > 0) parts.push(`${formatCount(marks.mergedRanges)} ${zh ? "处合并单元格" : "merged block(s)"}`);
  if (marks.coloredCells > 0) parts.push(`${formatCount(marks.coloredCells)} ${zh ? "个底色格" : "filled cell(s)"}`);
  if (marks.strikeCells > 0) parts.push(`${formatCount(marks.strikeCells)} ${zh ? "个删除线格" : "struck-through cell(s)"}`);
  if (marks.dirtyCells > 0) parts.push(`${formatCount(marks.dirtyCells)} ${zh ? "格有隐形字符" : "cell(s) with invisible characters"}`);
  if (parts.length === 0) return zh ? "这张表的格式里没有额外数据。" : "This sheet's formatting hides no extra data.";
  return zh
    ? `${parts.join(" · ")} 只存在于 Excel 格式里，排序和筛选都看不见它们。`
    : `${parts.join(" · ")} exist only in Excel's formatting — sorting and filtering can't see them.`;
}

/** 归一化结果里适合说给人听的那几个数（结构上就是 NormalizeResult 的子集）。 */
export interface NormalizeCounts {
  mergedFilledCells: number;
  coloredRows: number;
  strikeRows: number;
  cleanedCells: number;
  mergesSkipped: number;
  addedColumns: string[];
}

/** 归一化完成的一句话，零项省略，末尾补上新增的列名。 */
export function normalizeSummary(result: NormalizeCounts, zh: boolean): string {
  const parts: string[] = [];
  if (result.mergedFilledCells > 0) parts.push(`${formatCount(result.mergedFilledCells)} ${zh ? "格已铺满合并值" : "cell(s) filled from merges"}`);
  if (result.coloredRows > 0) parts.push(`${formatCount(result.coloredRows)} ${zh ? "行标了底色" : "row(s) given a colour"}`);
  if (result.strikeRows > 0) parts.push(`${formatCount(result.strikeRows)} ${zh ? "行有删除线" : "row(s) struck through"}`);
  if (result.cleanedCells > 0) parts.push(`${formatCount(result.cleanedCells)} ${zh ? "格清掉隐形字符" : "cell(s) cleaned of invisible characters"}`);
  const head = parts.length === 0 ? (zh ? "表已重新整理" : "The sheet was rebuilt") : parts.join(" · ");
  const skipped = result.mergesSkipped > 0
    ? zh ? `（${formatCount(result.mergesSkipped)} 个合并区过大，未处理）` : ` (${formatCount(result.mergesSkipped)} oversized merge(s) left alone)`
    : "";
  const columns = result.addedColumns.length > 0
    ? zh ? ` · 新增列 ${result.addedColumns.join("、")}` : ` · added ${result.addedColumns.join(", ")}`
    : "";
  return `${head}${skipped}${columns}`;
}
