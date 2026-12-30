import type { LicenseInfo } from "./family-core";

export type { LicenseInfo };

export interface SessionInfo {
  job: number;
  name: string;
  path: string | null;
  isSample: boolean;
  size: number;
  encoding: string;
  delimiter: string;
  columns: number;
  header: string[];
  totalRows: number;
  complete: boolean;
  capped: boolean;
  warnings: number;
  fullAccess: boolean;
  previewLimit: number;
  sheets: string[];
  activeSheet: string;
  headerRow: number;
}

export interface RowsPage {
  start: number;
  rows: string[][];
  rowIds: number[];
  totalRows: number;
  columns: number;
  complete: boolean;
  capped: boolean;
}

export interface OpenResult {
  info: SessionInfo;
  rows: RowsPage;
}

export interface IndexProgress {
  job: number;
  indexedBytes: number;
  totalBytes: number;
  percent: number;
  totalRows: number;
  columns: number;
  warnings: number;
  complete: boolean;
  capped: boolean;
}

export type ExportFormat = "csv" | "tsv" | "xlsx";

export type ColumnType = "auto" | "text" | "number" | "date";

export interface ColumnOverride {
  column: number;
  kind: ColumnType;
}

export interface ColumnPlan {
  index: number;
  name: string;
  kind: string;
  protected: boolean;
  reasons: string[];
  samples: string[];
  precisionRisk: boolean;
}

export interface XlsxPlan {
  columns: ColumnPlan[];
  protectedColumns: number[];
  maxDataRows: number;
}

export type FilterOp =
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

export interface ColumnFilter {
  column: number;
  op: FilterOp;
  value: string;
}

export type SortDir = "asc" | "desc";

export interface SortSpec {
  col: number;
  dir: SortDir;
  numericAuto: boolean;
}

export type FilterLogic = "and" | "or";

export interface ViewTransform {
  sort?: SortSpec | null;
  filters: ColumnFilter[];
  logic: FilterLogic;
  hiddenCols: number[];
  colOrder: number[];
  frozenCols: number;
  headerRow: number;
}

export interface ViewStatus {
  active: boolean;
  matchedRows: number;
  totalRows: number;
  cancelled: boolean;
  building: boolean;
}

export interface ExportOptions {
  scope: "preview" | "all";
  format: ExportFormat;
  delimiter: "," | "\t";
  header: boolean;
  formulaGuard: boolean;
  overrides: ColumnOverride[];
  filter?: ColumnFilter | null;
  dedupeColumn?: number | null;
  view?: ViewTransform | null;
}

export interface MergeOptions {
  align: "union_by_header" | "by_position";
  includeSource: boolean;
}

export interface MergeResult {
  path: string;
  files: string[];
  rows: number;
  sources: number;
  bytes: number;
  cancelled: boolean;
}

export interface SplitOptions {
  format: "csv" | "xlsx";
  confirmed: boolean;
}

export interface SplitResult {
  outDir: string;
  files: string[];
  fileCount: number;
  rows: number;
  skippedEmpty: number;
  cancelled: boolean;
}

export interface ColumnProfile {
  column: number;
  totalRows: number;
  nonEmpty: number;
  empty: number;
  unique: number;
  uniqueCapped: boolean;
  numeric: boolean;
  numericCount: number;
  min: number | null;
  max: number | null;
  sum: number;
  avg: number;
  cancelled: boolean;
  complete: boolean;
}

export interface ProfileProgress {
  job: number;
  column: number;
  scannedRows: number;
}

export interface RescueReason {
  reason: string;
  count: number;
}

export interface RescueChange {
  sheet: string;
  cell: string;
  value: string;
  reason: string;
}

export interface RescueResult {
  path: string;
  bytes: number;
  sheets: number;
  locked: number;
  images: number;
  converted: boolean;
  truncated: boolean;
  reasons: RescueReason[];
  changes: RescueChange[];
}

export interface ExportResult {
  path: string;
  rows: number;
  bytes: number;
  files?: string[];
}

export interface SearchHit {
  row: number;
  col: number;
  value: string;
}

export interface SearchResult {
  hits: SearchHit[];
  cancelled: boolean;
  scannedRows: number;
  complete: boolean;
}
