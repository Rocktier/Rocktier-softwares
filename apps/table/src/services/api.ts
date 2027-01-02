import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  ColumnOverride,
  ColumnProfile,
  DiffExportResult,
  DiffKeySuggestion,
  DiffOptions,
  DiffRow,
  DiffSummary,
  ExportOptions,
  ExportResult,
  IndexProgress,
  LicenseInfo,
  MarksReport,
  MergeOptions,
  MergeResult,
  NormalizeOptions,
  NormalizeResult,
  OpenResult,
  ProfileProgress,
  RescueResult,
  RowsPage,
  SearchResult,
  SplitOptions,
  SplitResult,
  ViewStatus,
  ViewTransform,
  XlsxPlan,
} from "../types";

export const BUY_URL = "https://rocktier.com/table";
export const SUPPORT_URL = "https://rocktier.com/support";
/** 全家桶页：只在直发轨的许可对话框里出现，商店轨不得引导站外购买。 */
export const BUNDLE_URL =
  "https://rocktier.com/pricing?utm_source=in-app&utm_medium=license-dialog&utm_campaign=family-bundle";

export function openFile(path: string): Promise<OpenResult> {
  return invoke<OpenResult>("open_file", { path });
}

export function openSample(): Promise<OpenResult> {
  return invoke<OpenResult>("open_sample");
}

export function reopenSession(encoding: string | null, delimiter: string | null): Promise<OpenResult> {
  return invoke<OpenResult>("reopen_session", { encoding, delimiter });
}

export function getRows(start: number, count: number): Promise<RowsPage> {
  return invoke<RowsPage>("get_rows", { start, count });
}

export function exportTable(dest: string, options: ExportOptions): Promise<ExportResult> {
  return invoke<ExportResult>("export_table", {
    dest,
    format: options.format,
    delimiter: options.delimiter,
    scope: options.scope,
    header: options.header,
    formulaGuard: options.formulaGuard,
    overrides: options.overrides,
    filter: options.filter ?? null,
    dedupeColumn: options.dedupeColumn ?? null,
    view: options.view ?? null,
  });
}

export function profileColumn(column: number): Promise<ColumnProfile> {
  return invoke<ColumnProfile>("profile_column", { column });
}

export function cancelProfile(): Promise<void> {
  return invoke("cancel_profile");
}

export function onProfileProgress(handler: (payload: ProfileProgress) => void): Promise<() => void> {
  return listen<ProfileProgress>("profile-progress", (event) => handler(event.payload));
}

export function rescueSheet(src: string, dest: string): Promise<RescueResult> {
  return invoke<RescueResult>("rescue_sheet", { src, dest });
}

export function planXlsxExport(
  scope: "preview" | "all",
  overrides: ColumnOverride[],
  view?: ViewTransform | null,
): Promise<XlsxPlan> {
  return invoke<XlsxPlan>("plan_xlsx_export", { scope, overrides, view: view ?? null });
}

export function switchSheet(name: string): Promise<OpenResult> {
  return invoke<OpenResult>("switch_sheet", { name });
}

export function setHeaderRow(rowIndex: number): Promise<OpenResult> {
  return invoke<OpenResult>("set_header_row", { rowIndex });
}

export function setViewTransform(transform: ViewTransform): Promise<ViewStatus> {
  return invoke<ViewStatus>("set_view_transform", { transform });
}

export function mapRowsToView(rows: number[]): Promise<Array<number | null>> {
  return invoke<Array<number | null>>("map_rows_to_view", { rows });
}

export function cancelViewTransform(): Promise<void> {
  return invoke("cancel_view_transform");
}

export function mergeTables(paths: string[], dest: string, options: MergeOptions): Promise<MergeResult> {
  return invoke<MergeResult>("merge_tables", { paths, dest, options });
}

export function splitTableByColumn(
  column: number,
  outDir: string,
  options: SplitOptions,
): Promise<SplitResult> {
  return invoke<SplitResult>("split_table_by_column", { column, outDir, options });
}

export function openOutputFolder(path: string): Promise<void> {
  return invoke("open_output_folder", { path });
}

/** 比对只读、可完整预览；差异报告留在后端，明细走 getDiffRows 分页。 */
export function diffTables(right: string, options: DiffOptions, view: ViewTransform | null): Promise<DiffSummary> {
  return invoke<DiffSummary>("diff_tables", { right, options, view });
}

export function getDiffRows(start: number, count: number): Promise<DiffRow[]> {
  return invoke<DiffRow[]>("get_diff_rows", { start, count });
}

export function suggestDiffKeys(right: string): Promise<DiffKeySuggestion[]> {
  return invoke<DiffKeySuggestion[]>("suggest_diff_keys", { right });
}

export function cancelDiff(): Promise<void> {
  return invoke("cancel_diff");
}

export function exportDiffAudit(dest: string): Promise<DiffExportResult> {
  return invoke<DiffExportResult>("export_diff_audit", { dest });
}

export function findCells(query: string, fromRow: number, caseSensitive: boolean): Promise<SearchResult> {
  return invoke<SearchResult>("find_cells", { query, fromRow, caseSensitive });
}

export function cancelSearch(): Promise<void> {
  return invoke("cancel_search");
}

export function licenseStatus(): Promise<LicenseInfo> {
  return invoke<LicenseInfo>("license_status");
}

export function storeReceipt(signed: string): Promise<LicenseInfo> {
  return invoke<LicenseInfo>("store_receipt", { signed });
}

/** 用激活码向服务端换取签名回执，再交给 Rust 验签保存。
    激活码只在服务端校验（本地验码需要把密钥打进二进制）。 */
export async function activate(code: string): Promise<LicenseInfo> {
  let payload: { receipt?: string; error?: string };
  try {
    let fingerprint = "";
    try {
      fingerprint = await invoke<string>("report_machine_fingerprint");
    } catch {
      // 指纹取不到时服务端不计数也不拦激活。
    }
    const res = await fetch("https://rocktier.com/api/activate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: code.trim(),
        fingerprint,
        os: (typeof navigator !== "undefined" && navigator.platform) || "",
      }),
    });
    payload = (await res.json()) as { receipt?: string; error?: string };
    if (!res.ok || !payload.receipt) {
      throw new Error(payload.error || `activation failed (${res.status})`);
    }
  } catch (e) {
    const raw = e instanceof Error && e.message ? e.message : "";
    throw new Error(raw && !/fetch|load failed|network/i.test(raw) ? raw : "offline");
  }
  return storeReceipt(payload.receipt);
}

export function clearReceipt(): Promise<LicenseInfo> {
  return invoke<LicenseInfo>("clear_receipt");
}

export function masPurchase(): Promise<LicenseInfo> {
  return invoke<LicenseInfo>("mas_purchase");
}

export function masRestore(): Promise<LicenseInfo> {
  return invoke<LicenseInfo>("mas_restore");
}

export function openUrl(url: string): Promise<void> {
  return invoke("open_url", { url });
}

export function setMenuLanguage(lang: string): Promise<void> {
  return invoke("build_menu", { lang });
}

export function onIndexProgress(handler: (payload: IndexProgress) => void): Promise<() => void> {
  return listen<IndexProgress>("index-progress", (event) => handler(event.payload));
}

export function onMenuAction(handler: (id: string) => void): Promise<() => void> {
  return listen<string>("menu-action", (event) => handler(event.payload));
}

export function onLicenseExpired(handler: () => void): Promise<() => void> {
  return listen("license-expired", () => handler());
}

export function onDragDrop(handler: (path: string) => void): Promise<() => void> {
  return listen<{ paths?: string[] }>("tauri://drag-drop", (event) => {
    const path = event.payload?.paths?.[0];
    if (path) handler(path);
  });
}

export function onDragDropMany(handler: (paths: string[]) => void): Promise<() => void> {
  return listen<{ paths?: string[] }>("tauri://drag-drop", (event) => {
    const paths = event.payload?.paths;
    if (paths && paths.length > 0) handler(paths);
  });
}

export function onDragEnter(handler: () => void): Promise<() => void> {
  return listen("tauri://drag-enter", () => handler());
}

export function onDragLeave(handler: () => void): Promise<() => void> {
  return listen("tauri://drag-leave", () => handler());
}

/** 探测 xlsx 里的合并区与样式；CSV/TSV 与 .xls 返回 null（没有 OOXML 部件可言）。 */
export function scanMarks(path: string, sheet: string | null): Promise<MarksReport | null> {
  return invoke<MarksReport | null>("scan_marks", { path, sheet });
}

export function normalizeTable(path: string, sheet: string | null, options: NormalizeOptions): Promise<NormalizeResult> {
  return invoke<NormalizeResult>("normalize_table", { path, sheet, options });
}
