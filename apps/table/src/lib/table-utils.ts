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

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
