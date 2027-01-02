import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (rel) => readFile(path.join(root, rel), "utf8");
const exists = async (rel) => {
  try {
    const s = await stat(path.join(root, rel));
    return s.size > 0;
  } catch {
    return false;
  }
};

async function sourceFiles(dir, exts) {
  const out = [];
  const entries = await readdir(path.join(root, dir), { withFileTypes: true });
  for (const entry of entries) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await sourceFiles(rel, exts)));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(rel);
  }
  return out;
}

test("tauri config identity, CSP and window contract", async () => {
  const conf = JSON.parse(await read("src-tauri/tauri.conf.json"));
  assert.equal(conf.productName, "Rocktier Table");
  assert.equal(conf.mainBinaryName, "RocktierTable");
  assert.equal(conf.identifier, "Rocktier.RocktierTable");
  assert.equal(conf.version, "1.0.3");
  assert.equal(conf.bundle.copyright, "Copyright 2026 Rocktier");
  assert.equal(conf.app.windows[0].label, "main");
  assert.equal(conf.app.windows[0].titleBarStyle, "Overlay");
  const csp = conf.app.security.csp;
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /connect-src [^;]*ipc:/);
  const connectSrc = csp.split(";").find((part) => part.trim().startsWith("connect-src"));
  assert.ok(connectSrc, "connect-src present");
  const connectHosts = connectSrc.trim().replace(/^connect-src\s+/, "").split(/\s+/);
  for (const token of connectHosts) {
    assert.ok(
      ["'self'", "ipc:", "http://ipc.localhost", "https://rocktier.com"].includes(token),
      `unexpected connect-src token: ${token}`,
    );
  }
  /* https://rocktier.com 是 /api/activate 激活与 /api/revalidate 吊销复检的唯一外联目标。 */
  assert.deepEqual(connectHosts, ["'self'", "ipc:", "http://ipc.localhost", "https://rocktier.com"]);
  assert.equal(conf.plugins.updater, undefined);
  assert.deepEqual(Object.keys(conf.plugins), ["dialog"]);
  assert.equal(conf.bundle.fileAssociations, undefined);
});

test("macOS background scan streams via File::read and Table is registered in the family contract", async () => {
  const engine = await read("src-tauri/src/engine.rs");
  assert.match(engine, /scan_path: Option<PathBuf>/);
  assert.match(engine, /fn scan_chunk_streaming\(/);
  assert.match(engine, /file\.read\(&mut buf\)/);
  const family = JSON.parse(await read("../../docs/rocktier/family.json"));
  const table = family.products.find((p) => p.id === "table");
  assert.ok(table, "Table must be registered in docs/rocktier/family.json");
  assert.equal(table.pricing.direct, 14.99);
  const hash = (buf) => createHash("sha256").update(buf).digest("hex");
  const ownIcon = hash(await readFile(path.join(root, "src-tauri/icons/icon.png")));
  const compressorIcon = hash(await readFile(path.join(root, "../compressor/src-tauri/icons/icon.png")));
  assert.notEqual(ownIcon, compressorIcon, "Table must not ship the Compressor placeholder icon");
});

test("bundle icon files exist", async () => {
  const conf = JSON.parse(await read("src-tauri/tauri.conf.json"));
  for (const icon of conf.bundle.icon) {
    assert.equal(await exists(path.join("src-tauri", icon)), true, `missing ${icon}`);
  }
});

test("dependency surface stays offline and lockfile-free", async () => {
  const pkg = JSON.parse(await read("package.json"));
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const forbidden of ["@tauri-apps/plugin-updater", "@tauri-apps/plugin-fs", "@tauri-apps/plugin-http"]) {
    assert.equal(allDeps[forbidden], undefined, `unexpected ${forbidden}`);
  }
  const cargo = await read("src-tauri/Cargo.toml");
  for (const forbidden of ["tauri-plugin-updater", "tauri-plugin-fs", "tauri-plugin-http", "reqwest"]) {
    assert.equal(cargo.includes(forbidden), false, `unexpected ${forbidden}`);
  }
  const caps = JSON.parse(await read("src-tauri/capabilities/main.json"));
  assert.deepEqual(caps.windows, ["main"]);
  assert.deepEqual(caps.permissions, [
    "core:default",
    "core:window:allow-close",
    "core:window:allow-destroy",
    "core:window:allow-start-dragging",
    "dialog:default",
    "opener:default",
  ]);
});

test("renderer source makes no network calls", async () => {
  const files = await sourceFiles("src", [".ts", ".tsx"]);
  assert.ok(files.length > 0);
  for (const file of files) {
    if (file.endsWith("src/services/api.ts")) continue;
    const text = await read(file);
    for (const pattern of [/\bfetch\s*\(/, /XMLHttpRequest/, /WebSocket/, /EventSource/]) {
      assert.equal(pattern.test(text), false, `${file} matches ${pattern}`);
    }
  }
  const apiSource = await read("src/services/api.ts");
  const fetchTargets = [...apiSource.matchAll(/\bfetch\s*\(\s*["'`]([^"'`]+)["'`]/g)].map((m) => m[1]);
  assert.deepEqual(fetchTargets, ["https://rocktier.com/api/activate"]);
  assert.equal((apiSource.match(/\bfetch\s*\(/g) || []).length, 1);
  for (const pattern of [/XMLHttpRequest/, /WebSocket/, /EventSource/]) {
    assert.equal(pattern.test(apiSource), false, `src/services/api.ts matches ${pattern}`);
  }
  const app = await read("src/App.tsx");
  assert.match(app, /onMenuAction/);
  assert.match(app, /onIndexProgress/);
  assert.match(app, /onLicenseExpired/);
  assert.match(app, /EmptyState/);
  const grid = await read("src/components/VirtualGrid.tsx");
  assert.match(grid, /getRows\(/);
  assert.match(grid, /MAX_SCROLL_H/);
  assert.match(grid, /gutterWidth\(totalRows\)/);
  assert.match(grid, /initialColumnWidths\(headers, sampleRows\)/);
  assert.match(grid, /style=\{\{ left: gutterW, width: colWidths\[0\] \}\}/);
  const empty = await read("src/components/EmptyState.tsx");
  assert.match(empty, /data-testid="empty-state"/);
  assert.match(empty, /Try Sample/);
  const api = await read("src/services/api.ts");
  assert.match(api, /invoke<OpenResult>\("open_file"/);
  assert.match(api, /invoke<SearchResult>\("find_cells"/);
  assert.match(api, /invoke<ExportResult>\("export_table"/);
  assert.match(api, /invoke<XlsxPlan>\("plan_xlsx_export"/);
  const dialog = await read("src/components/ExportDialog.tsx");
  assert.match(dialog, /Excel \(\.xlsx\)/);
  assert.match(dialog, /precisionAck/);
  assert.match(dialog, /planXlsxExport/);
});

test("license wiring pins Table product codes and channels", async () => {
  const license = await read("src-tauri/src/license.rs");
  assert.match(license, /MAS_PRODUCT_ID:\s*&\s*str\s*=\s*"com\.rocktier\.table\.unlock"/);
  assert.match(license, /const ENFORCE:\s*bool\s*=\s*true/);
  assert.match(license, /ACCEPTED_PRODUCTS:\s*\[&str;\s*2\]\s*=\s*\["TB",\s*"FL"\]/);
  const lib = await read("src-tauri/src/lib.rs");
  assert.match(lib, /const APP_KEY:\s*&\s*str\s*=\s*"Rocktier\.RocktierTable"/);
  assert.match(lib, /ensure_pro_allowed/);
  assert.match(lib, /fn build_menu/);
  assert.match(lib, /on_menu_event/);
  assert.doesNotMatch(lib, /#\[tauri::command\]\s*\n\s*pub\s/);
  const conf = JSON.parse(await read("src-tauri/tauri.conf.json"));
  assert.equal(lib.includes(conf.identifier), true);
});

test("engine enforces free preview limit and sample size", async () => {
  const engine = await read("src-tauri/src/engine.rs");
  assert.match(engine, /FREE_ROW_LIMIT:\s*u64\s*=\s*10_000/);
  assert.match(engine, /SAMPLE_ROWS:\s*u64\s*=\s*100_000/);
  assert.match(engine, /HEAD_ROWS:\s*(?:u64|usize)\s*=\s*200/);
  assert.match(engine, /fn sample_csv\(/);
  assert.match(engine, /fn find_cells\(/);
  assert.match(engine, /fn export_csv\(/);
  assert.match(engine, /fn scan_chunk\(/);
  assert.match(engine, /fn export_xlsx\(/);
  assert.match(engine, /fn plan_xlsx\(/);
  // 数值判据已上收 sheet-rescue 内核，Table 只引用：留第二份实现就等于允许两边漂移。
  assert.match(engine, /use sheet_rescue::protect::\{[^}]*protection_reason[^}]*\};/);
  assert.doesNotMatch(engine, /fn protection_reason\(/);
  assert.match(engine, /XLSX_MAX_DATA_ROWS:\s*u64\s*=\s*1_048_575/);
  assert.match(engine, /verify_xlsx_volume\(/);
  assert.match(engine, /SCAN_CHUNK_BYTES:\s*usize\s*=\s*4\s*\*\s*1024\s*\*\s*1024/);
  assert.match(engine, /fn scan_record\(/);
  assert.match(engine, /pub fn blocked_format\(/);
  const cargo = await read("src-tauri/Cargo.toml");
  assert.match(cargo, /rust_xlsxwriter/);
  assert.match(cargo, /calamine/);
  assert.match(cargo, /sheet-rescue = \{ path = "\.\.\/\.\.\/\.\.\/crates\/sheet-rescue" \}/);
  const lib = await read("src-tauri/src/lib.rs");
  assert.match(lib, /fn plan_xlsx_export\(/);
  assert.match(lib, /plan_xlsx_export,/);
  assert.match(lib, /engine::export_xlsx\(/);
});

test("devil benchmark harness and workflow stay wired", async () => {
  const bench = await read("src-tauri/examples/table-bench.rs");
  assert.match(bench, /const BIG_ROWS:\s*u64\s*=\s*10_000_000/);
  assert.match(bench, /THRESHOLD_FIRST_SCREEN_MS:\s*f64\s*=\s*200\.0/);
  assert.match(bench, /THRESHOLD_INDEX_MS:\s*f64\s*=\s*10_000\.0/);
  assert.match(bench, /THRESHOLD_PEAK_RSS_MB:\s*f64\s*=\s*300\.0/);
  assert.match(bench, /THRESHOLD_JUMP_P95_MS:\s*f64\s*=\s*50\.0/);
  assert.match(bench, /THRESHOLD_JUMP_MAX_MS:\s*f64\s*=\s*100\.0/);
  assert.match(bench, /THRESHOLD_SINGLE_LINE_MS:\s*f64\s*=\s*2_000\.0/);
  assert.match(bench, /pending_windows_manual/);
  for (const name of [
    "huge_csv_1gb_10m",
    "dirty_csv",
    "mixed_encodings",
    "xlsx_data_protection",
    "extreme_boundaries",
  ]) {
    assert.ok(bench.includes(`"${name}"`), `missing bench group ${name}`);
  }
  const workflow = await readFile(
    path.join(root, "../../.github/workflows/table-bench.yml"),
    "utf8",
  );
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /--example table-bench/);
  assert.match(workflow, /--locked/);
  assert.match(workflow, /--work-dir/);
  assert.match(workflow, /--report/);
});

test("frontend i18n, fonts and private theme tokens stay symmetric", async () => {
  const i18n = await read("src/i18n.ts");
  assert.match(i18n, /"en"/);
  assert.match(i18n, /"zh"/);
  for (const font of [
    "Geist-Variable.woff2",
    "GeistMono-Variable.woff2",
    "RocktierCJK-Subset.woff2",
  ]) {
    assert.equal(await exists(path.join("src/fonts", font)), true, `missing font ${font}`);
  }
  const css = await read("src/styles.css");
  assert.match(css, /@import "\.\/styles\/tokens\.css"/);
  assert.match(css, /@import "\.\/styles\/glass\.css"/);
  assert.doesNotMatch(css, /https?:\/\//);
  const rootBlock = css.match(/:root\s*\{([\s\S]*?)\n\}/);
  const lightBlock = css.match(/\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/);
  assert.ok(rootBlock && lightBlock);
  const tokens = (block) => [...block.matchAll(/(--t-[a-z0-9-]+)\s*:/g)].map((m) => m[1]).sort();
  const rootTokens = tokens(rootBlock[1]);
  const lightTokens = tokens(lightBlock[1]);
  assert.ok(rootTokens.length >= 10);
  assert.deepEqual(lightTokens, rootTokens);
  // 深色档原生 <select>/<option> 弹出层必须声明 color-scheme，否则 WebView2
  // 用浅色底渲染弹层而文字仍是 --text-primary (#F5F5F7)，形成白底白字。
  assert.match(css, /:root,\s*\[data-theme="dark"\]\s*\{[^}]*color-scheme:\s*dark/);
  assert.match(css, /\[data-theme="light"\]\s*\{[^}]*color-scheme:\s*light/);
});

test("UI audit P1: no sub-12px fonts, focus-visible ring, and reduced-motion fallback stay in place", async () => {
  const css = await read("src/styles.css");
  assert.doesNotMatch(css, /font-size:\s*(?:9|10|11)px/);
  assert.match(css, /\.t-input:focus-visible/);
  assert.match(css, /\.t-grid-scroll:focus-visible/);
  assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
});

test("B1 column profiler, clean export and desktop Sheet Rescue stay wired", async () => {
  const engine = await read("src-tauri/src/engine.rs");
  assert.match(engine, /pub const PROFILE_UNIQUE_CAP:\s*usize/);
  assert.match(engine, /pub struct ColumnProfile/);
  assert.match(engine, /pub fn profile_column_bytes\(/);
  assert.match(engine, /fn profile_column\([\s\S]*?scan_path/);
  assert.match(engine, /fn profile_column_streaming\(/);
  assert.match(engine, /pub enum FilterOp/);
  assert.match(engine, /pub struct ColumnFilter/);
  assert.match(engine, /pub fn row_matches_filter\(/);
  assert.match(engine, /pub fn export_clean_csv\(/);
  assert.match(engine, /pub fn export_xlsx_clean\(/);
  assert.match(engine, /pub fn rescue_sheet\(/);
  assert.match(engine, /sheet_rescue::rescue\(/);
  assert.match(engine, /FilterOp::NonEmpty/);

  const lib = await read("src-tauri/src/lib.rs");
  assert.match(lib, /profile_cancel: AtomicBool/);
  assert.match(lib, /profile_gen: AtomicU64/);
  assert.match(lib, /async fn profile_column\(/);
  assert.match(lib, /fn cancel_profile\(/);
  assert.match(lib, /async fn rescue_sheet\(/);
  assert.match(lib, /engine::export_clean_csv\(/);
  assert.match(lib, /engine::export_xlsx_clean\(/);
  assert.match(lib, /profile_column,\s*cancel_profile,\s*rescue_sheet,/);
  assert.match(lib, /dedupe_column: Option<usize>/);
  assert.match(lib, /ensure_pro_allowed/);
  assert.match(lib, /same_path\(&src_path, &dest_path\)/);

  const api = await read("src/services/api.ts");
  assert.match(api, /invoke<ColumnProfile>\("profile_column"/);
  assert.match(api, /invoke\("cancel_profile"\)/);
  assert.match(api, /listen<ProfileProgress>\("profile-progress"/);
  assert.match(api, /invoke<RescueResult>\("rescue_sheet"/);
  assert.match(api, /filter: options\.filter/);
  assert.match(api, /dedupeColumn: options\.dedupeColumn/);

  const app = await read("src/App.tsx");
  assert.match(app, /isSpreadsheetPath/);
  assert.match(app, /ColumnProfiler/);
  assert.match(app, /SheetRescueDialog/);
  assert.match(app, /onColumnClick=\{setProfileColumn\}/);
  const grid = await read("src/components/VirtualGrid.tsx");
  assert.match(grid, /onColumnClick/);
  assert.match(grid, /t-head-clickable/);
  const dialog = await read("src/components/ExportDialog.tsx");
  assert.match(dialog, /filterColumn/);
  assert.match(dialog, /dedupeColumn/);
  assert.match(dialog, /filter: cleanFilter/);
  const profiler = await read("src/components/ColumnProfiler.tsx");
  assert.match(profiler, /totalRows/);
  assert.match(profiler, /numeric/);
  assert.match(profiler, /cancelProfile/);
  const rescue = await read("src/components/SheetRescueDialog.tsx");
  assert.match(rescue, /rescueSheet/);
  assert.match(rescue, /#VALUE!/);
  const css = await read("src/styles.css");
  assert.match(css, /\.t-profiler-value\s*\{[^}]*font-variant-numeric:\s*tabular-nums/);
  assert.doesNotMatch(css, /border-radius:\s*(?!calc\(var\()\s*\d/);
});

test("Table dropdowns use the self-drawn TSelect listbox for WebView2 dark popups", async () => {
  const files = await sourceFiles("src", [".tsx"]);
  for (const file of files) {
    if (file.endsWith("TSelect.tsx")) continue;
    const text = await read(file);
    assert.doesNotMatch(text, /<select\b/, `${file} still uses a native <select>`);
  }
  const tselect = await read("src/components/TSelect.tsx");
  assert.match(tselect, /role="listbox"/);
  assert.match(tselect, /aria-expanded=\{open\}/);
  assert.match(tselect, /t-select-option-selected/);
  const css = await read("src/styles.css");
  assert.match(css, /--t-menu-bg:\s*#1C1D22/);
  assert.match(css, /--t-menu-bg:\s*#FFFFFF/);
  assert.match(css, /\.t-select-list\s*\{[^}]*background:\s*var\(--t-menu-bg\)/);
});


test("T1 view transform, dirty header, sheets, merge/split stay wired end to end", async () => {
  const engine = await read("src-tauri/src/engine.rs");
  for (const pattern of [
    /pub struct ViewTransform/,
    /pub struct SortSpec/,
    /pub struct SortDir|pub enum SortDir/,
    /pub enum FilterLogic/,
    /pub fn build_view\(/,
    /pub fn get_rows_view\(/,
    /pub fn build_seed_from_row\(/,
    /pub fn convert_sheet_to_csv\(/,
    /pub fn list_workbook_sheets\(/,
    /pub fn materialize_view_csv_file\(/,
    /pub enum FilterOp/,
    /NotContains/,
    /NotEquals/,
    /StartsWith/,
    /SortDir::Desc/,
    /VIEW_MAX_ROWS:\s*usize\s*=\s*5_000_000/,
    /pub fn merge_tables\(/,
    /pub struct MergeOptions/,
    /pub enum MergeAlign/,
  ]) {
    assert.match(engine, pattern);
  }
  assert.match(engine, /pub fn split_table_by_column\(/);
  assert.match(engine, /SPLIT_TOO_MANY_GROUPS:/);
  assert.match(engine, /pub fn safe_group_filename\(/);
  assert.match(engine, /SPLIT_MAX_OPEN_FILES:\s*usize\s*=\s*16/);
  assert.match(engine, /XLSX_MAX_DATA_ROWS:\s*u64\s*=\s*1_048_575/);
  assert.match(engine, /pub fn row_matches_filters\(/);
  // G1–G5 契约保持
  assert.match(engine, /fn scan_chunk_streaming\(/);
  assert.match(engine, /pub fn export_xlsx\(/);
  assert.match(engine, /pub fn export_csv\(/);

  const lib = await read("src-tauri/src/lib.rs");
  for (const name of [
    "async fn switch_sheet(",
    "async fn set_header_row(",
    "async fn set_view_transform(",
    "fn cancel_view_transform(",
    "async fn merge_tables(",
    "async fn split_table_by_column(",
    "fn open_output_folder(",
  ]) {
    assert.ok(lib.includes(name), `missing ${name}`);
  }
  for (const reg of [
    "switch_sheet,",
    "set_header_row,",
    "set_view_transform,",
    "cancel_view_transform,",
    "merge_tables,",
    "split_table_by_column,",
    "open_output_folder,",
  ]) {
    assert.ok(lib.includes(reg), `missing command registration ${reg}`);
  }
  assert.match(lib, /view: Option<engine::ViewTransform>/);
  assert.match(lib, /materialized_view_source\(/);
  assert.match(lib, /ensure_pro_allowed/);

  const api = await read("src/services/api.ts");
  assert.match(api, /invoke<ViewStatus>\("set_view_transform"/);
  assert.match(api, /invoke\("cancel_view_transform"\)/);
  assert.match(api, /invoke<OpenResult>\("switch_sheet"/);
  assert.match(api, /invoke<OpenResult>\("set_header_row"/);
  assert.match(api, /invoke<MergeResult>\("merge_tables"/);
  assert.match(api, /invoke<SplitResult>\("split_table_by_column"/);
  assert.match(api, /invoke\("open_output_folder"/);
  assert.match(api, /invoke<XlsxPlan>\("plan_xlsx_export"/);

  const app = await read("src/App.tsx");
  assert.match(app, /FilterPanel/);
  assert.match(app, /ColumnsPanel/);
  assert.match(app, /MergeSplitDialog/);
  assert.match(app, /onSortClick=\{handleSortClick\}/);
  assert.match(app, /onRowContextMenu/);
  assert.match(app, /setViewTransform/);
  assert.match(app, /setHeaderRow/);
  const toolbar = await read("src/components/Toolbar.tsx");
  assert.match(toolbar, /Showing \$\{formatCount\(matched\)\} \/ \$\{formatCount\(session\.totalRows\)\} rows/);
  assert.match(toolbar, /Reset View/);
  assert.match(toolbar, /zh \? "重置视图" : "Reset View"/);
  assert.match(toolbar, /session\.sheets\.length > 1/);
  assert.match(toolbar, /onOpenMergeSplit/);

  const grid = await read("src/components/VirtualGrid.tsx");
  assert.match(grid, /frozen/);
  assert.match(grid, /computeVisibleColumns/);
  assert.match(grid, /aria-sort/);
  assert.match(grid, /onRowContextMenu/);
  assert.match(grid, /t-head-profile/);
  assert.match(grid, /onSortClick/);

  const panels = await read("src/components/ViewPanels.tsx");
  assert.match(panels, /TSelect/);
  assert.match(panels, /export function FilterPanel/);
  assert.match(panels, /export function ColumnsPanel/);
  const mergeSplit = await read("src/components/MergeSplitDialog.tsx");
  assert.match(mergeSplit, /mergeTables/);
  assert.match(mergeSplit, /splitTableByColumn/);
  assert.match(mergeSplit, /SPLIT_TOO_MANY_GROUPS/);
  assert.match(mergeSplit, /onDragDropMany/);
  assert.match(mergeSplit, /openOutputFolder/);

  const dialog = await read("src/components/ExportDialog.tsx");
  assert.match(dialog, /viewForExport/);
  assert.match(dialog, /applyView/);
  assert.match(dialog, /planXlsxExport\(effectiveScope, overrideList, viewForExport\)/);
  assert.match(dialog, /view: viewForExport/);

  const css = await read("src/styles.css");
  const t1Idx = css.indexOf("T1: 视图工具栏");
  assert.ok(t1Idx > 0, "T1 css section present");
  const t1Css = css.slice(t1Idx);
  assert.doesNotMatch(t1Css, /#[0-9A-Fa-f]{3,8}\b/, "T1 CSS must use tokens, no raw hex");
  assert.doesNotMatch(t1Css, /border-radius:\s*(?!calc\(var\()\s*\d/);
  assert.doesNotMatch(t1Css, /font-size:\s*(?:9|10|11)px/);
});

test("T2-1 keyed cross-format diff stays wired end to end", async () => {
  const engine = await read("src-tauri/src/engine.rs");
  for (const pattern of [
    /pub fn diff_tables\(/,
    /pub fn recommend_diff_keys\(/,
    /pub fn export_diff_audit\(/,
    /pub enum DiffMode/,
    /Keyed,/,
    /RowOrder,/,
    /pub enum DiffKind/,
    /pub struct DiffOptions/,
    /pub struct DiffReport/,
    /pub struct DiffSummary/,
    /pub struct DiffKeySuggestion/,
    /pub struct DiffCell/,
    /pub pct_change/,
    /pub duplicate_keys_left/,
    /pub details_truncated/,
    /DIFF_MAX_KEYS:\s*usize\s*=\s*4_000_000/,
    /DIFF_MAX_DETAILS:\s*usize\s*=\s*500_000/,
    /DIFF_MAX_KEY_COLUMNS:\s*usize\s*=\s*2/,
    /add_worksheet_with_constant_memory/,
    /set_background_color\(Color::RGB\(0xE4F4E8\)\)/,
    /set_background_color\(Color::RGB\(0xFBE4E6\)\)/,
    /set_background_color\(Color::RGB\(0xFDF6DE\)\)/,
    /fn diff_keyed_classifies_rows_regardless_of_order\(/,
    /fn export_diff_audit_round_trips_through_a_real_xlsx\(/,
    /fn recommend_diff_keys_prefers_unique_columns\(/,
  ]) {
    assert.match(engine, pattern);
  }
  // 明细截断不得影响计数：计数与明细分开累加。
  assert.match(engine, /report\.(added|removed|modified) \+= 1/);

  const lib = await read("src-tauri/src/lib.rs");
  for (const name of [
    "async fn diff_tables(",
    "fn get_diff_rows(",
    "async fn suggest_diff_keys(",
    "fn cancel_diff(",
    "async fn export_diff_audit(",
    "fn diff_left_path(",
  ]) {
    assert.ok(lib.includes(name), `missing ${name}`);
  }
  for (const reg of [
    "diff_tables,",
    "get_diff_rows,",
    "suggest_diff_keys,",
    "cancel_diff,",
    "export_diff_audit,",
  ]) {
    assert.ok(lib.includes(reg), `missing command registration ${reg}`);
  }
  // 概览与分页过 IPC，完整报告留在 Rust 侧；导出走 Pro，比对本身免费。
  assert.match(lib, /diff: Mutex<Option<engine::DiffReport>>/);
  assert.match(lib, /Result<engine::DiffSummary, String>/);
  assert.match(lib, /report\.page\(start, count\.min\(500\)\)/);
  assert.match(lib, /let row_cap = if full_access\(\)/);
  assert.ok(lib.indexOf("ensure_pro_allowed()?;") < lib.indexOf("async fn export_diff_audit("));
  assert.match(lib, /diff_cancel: AtomicBool::new\(false\)/);
  assert.match(lib, /old\.diff_cancel\.store\(true, Ordering::SeqCst\)/);

  const api = await read("src/services/api.ts");
  assert.match(api, /invoke<DiffSummary>\("diff_tables"/);
  assert.match(api, /invoke<DiffRow\[\]>\("get_diff_rows"/);
  assert.match(api, /invoke<DiffKeySuggestion\[\]>\("suggest_diff_keys"/);
  assert.match(api, /invoke\("cancel_diff"\)/);
  assert.match(api, /invoke<DiffExportResult>\("export_diff_audit"/);

  const dialog = await read("src/components/DiffDialog.tsx");
  assert.doesNotMatch(dialog, /<select\b/, "diff dialogs use TSelect, never a native select");
  assert.match(dialog, /api\.cancelDiff\(\)/);
  assert.match(dialog, /api\.exportDiffAudit\(dest\)/);
  assert.match(dialog, /raw\.includes\("LICENSE_EXPIRED"\)/, "export must route the paywall to the license dialog");
  assert.match(dialog, /diffCapsules\(summary, zh\)/);
  assert.match(dialog, /summary\.previewLimited/, "trial truncation has to be stated in the UI");

  const app = await read("src/App.tsx");
  assert.match(app, /<DiffDialog/);
  assert.match(app, /onOpenDiff=\{\(\) => setDiffOpen\(true\)\}/);
  const toolbar = await read("src/components/Toolbar.tsx");
  assert.match(toolbar, /onOpenDiff\?\.\(\)/);

  const css = await read("src/styles.css");
  const idx = css.indexOf("── 双表差异比对");
  assert.ok(idx > 0, "diff css section present");
  const diffCss = css.slice(idx);
  assert.doesNotMatch(diffCss, /#[0-9A-Fa-f]{3,8}\b/, "diff CSS must use tokens, no raw hex");
  assert.doesNotMatch(diffCss, /border-radius:\s*(?!calc\(var\()\s*\d/);
  assert.doesNotMatch(diffCss, /font-size:\s*(?:9|10|11)px/);
});

test("T2-2 style normalization is wired end to end", async () => {
  const rust = await read("src-tauri/src/normalize.rs");
  assert.match(rust, /pub const FILL_COLUMN: &str = "_fill_color";/, "the fill column keeps its documented name");
  assert.match(rust, /pub const STRIKE_COLUMN: &str = "_strikethrough";/);
  assert.match(rust, /Reader::from_reader\(BufReader::new\(entry\)\)/, "the worksheet part must stream, never buffer");
  assert.doesNotMatch(rust, /read_part\(zip, part\)/, "read_marks may not slurp the whole sheet xml");
  assert.match(rust, /const MAX_MARK_CELLS/, "an over-styled sheet is refused, not rebuilt");
  assert.match(rust, /const MAX_MERGE_AREA/, "oversized merges are skipped instead of fabricated");
  assert.match(rust, /"NOT_XLSX"/);

  const lib = await read("src-tauri/src/lib.rs");
  assert.match(lib, /pub mod normalize;/);
  assert.match(lib, /scan_marks,\n\s*normalize_table,/, "both commands are registered");

  const api = await read("src/services/api.ts");
  assert.match(api, /invoke<MarksReport \| null>\("scan_marks", \{ path, sheet \}\)/);
  assert.match(api, /invoke<NormalizeResult>\("normalize_table", \{ path, sheet, options \}\)/);

  const errors = await read("src/lib/errors.ts");
  assert.match(errors, /case "MARKS_TOO_MANY"/);

  const dialog = await read("src/components/NormalizeDialog.tsx");
  assert.doesNotMatch(dialog, /<select\b/, "normalize dialog uses no native select");
  assert.match(dialog, /\.scanMarks\(path, sheet\)/, "detection runs when the dialog opens");
  assert.match(dialog, /normalizeTable\(path, sheet, opts\)/);
  assert.match(dialog, /原文件只读不改/, "the source-file guarantee is stated to the user");
  assert.match(dialog, /busy \|\| checking \|\| !found \|\| allOff/, "nothing to do means no button");

  const app = await read("src/App.tsx");
  assert.match(app, /<NormalizeDialog/);
  assert.match(app, /setNormalizePath\(null\)/, "opening another file closes the dialog");
  assert.match(app, /normalizeSummary\(res, lang === "zh"\)/);

  const toolbar = await read("src/components/Toolbar.tsx");
  assert.match(toolbar, /onOpenNormalize\?\.\(\)/);
  assert.match(toolbar, /xlsx\$/, "only .xlsx offers the conversion");

  const css = await read("src/styles.css");
  const at = css.indexOf(".normalize-swatch {");
  const swatch = css.slice(at, at + 200);
  assert.match(swatch, /var\(--border\)/);
  assert.match(swatch, /var\(--radius-4\)/);
});
