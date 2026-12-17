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

export interface ExportOptions {
  scope: "preview" | "all";
  format: ExportFormat;
  delimiter: "," | "\t";
  header: boolean;
  formulaGuard: boolean;
  overrides: ColumnOverride[];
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
