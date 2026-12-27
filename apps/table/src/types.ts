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
}

export interface RowsPage {
  start: number;
  rows: string[][];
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

export type FilterOp = "contains" | "equals" | "nonempty";

export interface ColumnFilter {
  column: number;
  op: FilterOp;
  value: string;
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
