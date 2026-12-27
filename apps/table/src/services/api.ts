import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type {
  ColumnOverride,
  ColumnProfile,
  ExportOptions,
  ExportResult,
  IndexProgress,
  LicenseInfo,
  OpenResult,
  ProfileProgress,
  RescueResult,
  RowsPage,
  SearchResult,
  XlsxPlan,
} from "../types";

export const BUY_URL = "https://rocktier.com/table";
export const SUPPORT_URL = "https://rocktier.com/support";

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

export function planXlsxExport(scope: "preview" | "all", overrides: ColumnOverride[]): Promise<XlsxPlan> {
  return invoke<XlsxPlan>("plan_xlsx_export", { scope, overrides });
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

export function onDragEnter(handler: () => void): Promise<() => void> {
  return listen("tauri://drag-enter", () => handler());
}

export function onDragLeave(handler: () => void): Promise<() => void> {
  return listen("tauri://drag-leave", () => handler());
}
