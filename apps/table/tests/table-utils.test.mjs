import test from "node:test";
import assert from "node:assert/strict";
import {
  applyColumnFilter,
  buildTsv,
  computeVisibleColumns,
  cycleSort,
  canExportScope,
  clamp,
  cleanRows,
  columnInitialWidth,
  dedupeRowsByColumn,
  defaultExportName,
  defaultRescueName,
  delimiterLabel,
  diffCapsules,
  formatBytes,
  formatCount,
  formatProfileNumber,
  formatSigned,
  guardFormulaFields,
  gutterWidth,
  initialColumnWidths,
  isCellSelected,
  isSpreadsheetPath,
  marksHint,
  matchesFilterValue,
  needsFormulaGuard,
  normalizeSelection,
  normalizeSummary,
  parsePlainNumber,
  rowMatchesFilters,
  sanitizeGroupFilename,
  formatFilterSummary,
  XLSX_MAX_DATA_ROWS,
  xlsxVolumeCount,
} from "../src/lib/table-utils.ts";
import { describeError } from "../src/lib/errors.ts";

test("formatBytes handles bytes and unit steps", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1023), "1023 B");
  assert.equal(formatBytes(1024), "1.00 KB");
  assert.equal(formatBytes(1536), "1.50 KB");
  assert.equal(formatBytes(10 * 1024), "10.0 KB");
  assert.equal(formatBytes(100 * 1024), "100 KB");
  assert.equal(formatBytes(1024 * 1024), "1.00 MB");
  assert.equal(formatBytes(-5), "0 B");
  assert.equal(formatBytes(Number.NaN), "0 B");
});

test("formatCount adds thousands separators", () => {
  assert.equal(formatCount(0), "0");
  assert.equal(formatCount(999), "999");
  assert.equal(formatCount(10000), "10,000");
  assert.equal(formatCount(1234567), "1,234,567");
  assert.equal(formatCount(-1234), "-1,234");
  assert.equal(formatCount(Number.POSITIVE_INFINITY), "0");
});

test("delimiterLabel maps known delimiters and passes others through", () => {
  assert.equal(delimiterLabel(","), "CSV");
  assert.equal(delimiterLabel("\t"), "TSV");
  assert.equal(delimiterLabel(";"), "Semicolon");
  assert.equal(delimiterLabel("|"), "Pipe");
  assert.equal(delimiterLabel("^"), "^");
});

test("columnInitialWidth clamps between 96 and 240", () => {
  assert.equal(columnInitialWidth(""), 96);
  assert.equal(columnInitialWidth("Name"), 96);
  assert.equal(columnInitialWidth("Order Date"), 120);
  assert.equal(columnInitialWidth("x".repeat(60)), 240);
});

test("columnInitialWidth widens to fit sample values", () => {
  assert.equal(columnInitialWidth("Order ID"), 104);
  assert.equal(columnInitialWidth("Order ID", ["ORD-0000001"]), 128);
  assert.equal(columnInitialWidth("Order ID", ["A", "ORD-0000001"]), 128);
  assert.equal(columnInitialWidth("Order ID", ["x".repeat(60)]), 240);
  assert.equal(columnInitialWidth("Order ID", []), 104);
});

test("initialColumnWidths computes per-column widths from header and sample rows", () => {
  assert.deepEqual(
    initialColumnWidths(
      ["Order ID", "Name"],
      [
        ["ORD-0000001", "Bo"],
        ["ORD-0000002", "Alexandria"],
      ],
    ),
    [128, 120],
  );
  assert.deepEqual(initialColumnWidths(["Ticket", "Code"], []), [96, 96]);
});

test("gutterWidth grows with formatted row number length", () => {
  assert.equal(gutterWidth(0), 56);
  assert.equal(gutterWidth(999), 56);
  assert.equal(gutterWidth(1000), 57);
  assert.equal(gutterWidth(100_000), 71);
  assert.equal(gutterWidth(10_000_000), 92);
  assert.equal(gutterWidth(Number.NaN), 56);
});

test("selection normalization and membership", () => {
  const sel = { anchor: { row: 5, col: 3 }, focus: { row: 2, col: 1 } };
  const norm = normalizeSelection(sel);
  assert.deepEqual(norm, { rowStart: 2, rowEnd: 5, colStart: 1, colEnd: 3 });
  assert.equal(isCellSelected(norm, 2, 1), true);
  assert.equal(isCellSelected(norm, 4, 2), true);
  assert.equal(isCellSelected(norm, 5, 3), true);
  assert.equal(isCellSelected(norm, 1, 1), false);
  assert.equal(isCellSelected(norm, 3, 4), false);
});

test("buildTsv quotes fields containing tabs, newlines or quotes", () => {
  const rows = [
    ["a", "b\tc"],
    ['he said "hi"', "line1\nline2"],
    ["plain", ""],
  ];
  assert.equal(
    buildTsv(rows),
    'a\t"b\tc"\n"he said ""hi"""\t"line1\nline2"\nplain\t',
  );
});

test("defaultExportName strips directories and extensions", () => {
  assert.equal(defaultExportName("sales.csv", "preview", ","), "sales-preview.csv");
  assert.equal(defaultExportName("data.v2.tsv", "all", "\t"), "data.v2-export.tsv");
  assert.equal(defaultExportName("C:\\data\\orders.csv", "all", ","), "orders-export.csv");
  assert.equal(defaultExportName("", "preview", ","), "table-preview.csv");
  assert.equal(defaultExportName("orders.v2.csv", "all", ",", "xlsx"), "orders.v2-export.xlsx");
  assert.equal(defaultExportName("orders.csv", "preview", ",", "xlsx"), "orders-preview.xlsx");
});

test("xlsx volume count splits past Excel row limit", () => {
  assert.equal(XLSX_MAX_DATA_ROWS, 1048575);
  assert.equal(xlsxVolumeCount(0), 1);
  assert.equal(xlsxVolumeCount(10000), 1);
  assert.equal(xlsxVolumeCount(1048575), 1);
  assert.equal(xlsxVolumeCount(1048576), 2);
  assert.equal(xlsxVolumeCount(3 * 1048575 + 1), 4);
  assert.equal(xlsxVolumeCount(Number.NaN), 1);
});

test("canExportScope gates all rows on Pro", () => {
  assert.equal(canExportScope("preview", false), true);
  assert.equal(canExportScope("preview", true), true);
  assert.equal(canExportScope("all", false), false);
  assert.equal(canExportScope("all", true), true);
});

test("formula guard detects dangerous prefixes", () => {
  for (const prefix of ["=", "+", "-", "@", "\t", "\r"]) {
    assert.equal(needsFormulaGuard(`${prefix}cmd`), true, `prefix ${JSON.stringify(prefix)}`);
  }
  assert.equal(needsFormulaGuard(""), false);
  assert.equal(needsFormulaGuard("1+1"), false);
  assert.equal(needsFormulaGuard("'=1"), false);
  assert.deepEqual(guardFormulaFields(["=SUM(A1)", "safe", "@x"]), ["'=SUM(A1)", "safe", "'@x"]);
});

test("clamp keeps values in range", () => {
  assert.equal(clamp(5, 0, 10), 5);
  assert.equal(clamp(-1, 0, 10), 0);
  assert.equal(clamp(99, 0, 10), 10);
});

test("describeError maps backend error codes in both languages", () => {
  assert.match(describeError("EMPTY_FILE", "en"), /empty/i);
  assert.match(describeError("EMPTY_FILE", "zh"), /空/);
  assert.match(describeError("FORMAT_NOT_YET_SUPPORTED", "en"), /Excel/);
  assert.match(describeError("SAME_AS_SOURCE", "zh"), /源文件/);
  assert.match(describeError("INDEX_LIMITED", "en"), /10,000/);
  assert.match(describeError("LICENSE_EXPIRED", "zh"), /许可/);
  assert.match(describeError("IO_ERROR: disk full", "en"), /disk full/);
  assert.match(describeError("MMAP_ERROR: bad handle", "zh"), /bad handle/);
  assert.match(describeError("INVALID_FORMAT", "en"), /format/i);
  assert.match(describeError("TOO_MANY_COLUMNS", "zh"), /16,384/);
  assert.match(describeError("XLSX_WRITE_ERROR: disk full", "en"), /disk full/);
  assert.match(describeError("XLSX_VERIFY_FAILED: mismatch", "zh"), /校验/);
  assert.match(describeError("NOT_XLSX", "en"), /Excel/);
  assert.match(describeError("NO_WORKSHEET", "zh"), /工作表/);
  assert.match(describeError("MALFORMED: bad zip", "en"), /damaged/i);
  assert.equal(describeError("weird thing", "en"), "weird thing");
  assert.equal(describeError("", "en"), "Something went wrong.");
  assert.equal(describeError("", "zh"), "操作失败。");
  assert.match(describeError(new Error("DECODE_ERROR"), "en"), /decode/i);
});

test("profile number formatting uses tabular-friendly decimals", () => {
  assert.equal(formatProfileNumber(0), "0");
  assert.equal(formatProfileNumber(1234567), "1,234,567");
  assert.equal(formatProfileNumber(12.5), "12.5");
  assert.equal(formatProfileNumber(-3.25), "-3.25");
  assert.equal(formatProfileNumber(1234.5), "1,234.5");
  assert.equal(formatProfileNumber(1 / 3), "0.3333");
  assert.equal(formatProfileNumber(Number.NaN), "—");
});

test("filter predicates match engine semantics", () => {
  assert.equal(matchesFilterValue("Paid", "equals", "paid"), true);
  assert.equal(matchesFilterValue("Paid", "equals", "Pa"), false);
  assert.equal(matchesFilterValue("Paid", "contains", "AI"), true);
  assert.equal(matchesFilterValue("", "contains", ""), true);
  assert.equal(matchesFilterValue("", "nonempty", ""), false);
  assert.equal(matchesFilterValue("x", "nonempty", ""), true);
  assert.equal(matchesFilterValue(undefined, "nonempty", ""), false);
});

test("filter and dedupe keep the first matching row per dedupe column", () => {
  const rows = [
    ["Alice", "Paid", "10"],
    ["Bob", "paid", "20"],
    ["Cara", "Unpaid", "30"],
    ["Alice", "Paid", "40"],
    ["", "Paid", "50"],
  ];
  const filtered = applyColumnFilter(rows, { column: 1, op: "equals", value: "PAID" });
  assert.deepEqual(filtered.map((r) => r[0]), ["Alice", "Bob", "Alice", ""]);
  const deduped = dedupeRowsByColumn(filtered, 0);
  assert.deepEqual(deduped.map((r) => r[0]), ["Alice", "Bob", ""]);
  assert.deepEqual(deduped[0], ["Alice", "Paid", "10"]);
  const cleaned = cleanRows(rows, { column: 0, op: "nonempty", value: "" }, 0);
  assert.deepEqual(cleaned.map((r) => r[0]), ["Alice", "Bob", "Cara"]);
  assert.deepEqual(cleanRows(rows, null, null), rows);
});

test("spreadsheet rescue helpers detect extensions and default output names", () => {
  assert.equal(isSpreadsheetPath("report.xlsx"), true);
  assert.equal(isSpreadsheetPath("C:\\data\\OLD.XLS"), true);
  assert.equal(isSpreadsheetPath("report.xlsx?download=1"), true);
  assert.equal(isSpreadsheetPath("orders.csv"), false);
  assert.equal(isSpreadsheetPath("xls"), false);
  assert.equal(defaultRescueName("C:\\data\\orders.xlsx"), "orders-rescued.xlsx");
  assert.equal(defaultRescueName(""), "sheet-rescued.xlsx");
});


test("extended filter operators mirror engine numeric and string semantics", () => {
  assert.equal(matchesFilterValue("Alice", "not_contains", "zz"), true);
  assert.equal(matchesFilterValue("Alice", "not_contains", "LIC"), false);
  assert.equal(matchesFilterValue("Paid", "not_equals", "unpaid"), true);
  assert.equal(matchesFilterValue("Alice", "starts_with", "ali"), true);
  assert.equal(matchesFilterValue("", "empty", ""), true);
  assert.equal(matchesFilterValue("x", "empty", ""), false);
  assert.equal(matchesFilterValue("10", "gt", "9"), true);
  assert.equal(matchesFilterValue("9", "gt", "10"), false);
  assert.equal(matchesFilterValue("10", "gte", "10"), true);
  assert.equal(matchesFilterValue("9", "lt", "10"), true);
  assert.equal(matchesFilterValue("10", "lte", "10"), true);
  assert.equal(matchesFilterValue("2025-01-02", "gt", "2024"), true);
  assert.equal(parsePlainNumber("001234"), null);
  assert.equal(parsePlainNumber("1E5"), null);
  assert.equal(parsePlainNumber("-12.5"), -12.5);
});

test("rowMatchesFilters combines rules with AND / OR", () => {
  const row = ["Alice", "Paid", "10"];
  assert.equal(rowMatchesFilters(row, [], "and"), true);
  assert.equal(
    rowMatchesFilters(row, [{ column: 0, op: "starts_with", value: "ali" }, { column: 1, op: "equals", value: "paid" }], "and"),
    true,
  );
  assert.equal(
    rowMatchesFilters(row, [{ column: 0, op: "equals", value: "bob" }, { column: 1, op: "equals", value: "paid" }], "or"),
    true,
  );
  assert.equal(
    rowMatchesFilters(row, [{ column: 0, op: "equals", value: "bob" }, { column: 1, op: "equals", value: "unpaid" }], "or"),
    false,
  );
});

test("computeVisibleColumns applies order, appends missing and hides columns", () => {
  assert.deepEqual(computeVisibleColumns(4, [], []), [0, 1, 2, 3]);
  assert.deepEqual(computeVisibleColumns(4, [1], []), [0, 2, 3]);
  assert.deepEqual(computeVisibleColumns(4, [2], [2, 0]), [0, 1, 3]);
  assert.deepEqual(computeVisibleColumns(3, [], [1, 99, 1]), [1, 0, 2]);
  assert.deepEqual(computeVisibleColumns(0, [], []), []);
});

test("cycleSort walks none -> asc -> desc -> none", () => {
  assert.deepEqual(cycleSort(null, 2), { col: 2, dir: "asc", numericAuto: true });
  assert.deepEqual(cycleSort({ col: 2, dir: "asc", numericAuto: true }, 2), { col: 2, dir: "desc", numericAuto: true });
  assert.equal(cycleSort({ col: 2, dir: "desc", numericAuto: true }, 2), null);
  assert.deepEqual(cycleSort({ col: 2, dir: "desc", numericAuto: true }, 1), { col: 1, dir: "asc", numericAuto: true });
});

test("sanitizeGroupFilename mirrors Rust safe filename rules", () => {
  assert.equal(sanitizeGroupFilename("a/b:c*?\"<>|"), "a_b_c______");
  assert.equal(sanitizeGroupFilename("  . "), "group");
  assert.equal(sanitizeGroupFilename("CON"), "group_");
  assert.equal(sanitizeGroupFilename("x".repeat(120)).length, 80);
});

test("formatFilterSummary renders bilingual summaries", () => {
  const filters = [{ column: 0, op: "contains", value: "foo" }, { column: 1, op: "nonempty", value: "" }];
  assert.match(formatFilterSummary(filters, "and", false), /Contains foo AND Is not empty/);
  assert.match(formatFilterSummary(filters, "or", true), /包含 foo 或 非空/);
  assert.equal(formatFilterSummary([], "and", false), "No filters");
});

/* ── T2-1 双表差异比对 ────────────────────────────────────────────── */

test("formatSigned keeps sign, decimals and thousands separators", () => {
  assert.equal(formatSigned(-1), "-1");
  assert.equal(formatSigned(5), "+5");
  assert.equal(formatSigned(0), "0");
  assert.equal(formatSigned(-20, 1), "-20");
  assert.equal(formatSigned(-0.5), "-0.50");
  assert.equal(formatSigned(1234.567), "+1,235");
  assert.equal(formatSigned(-123456), "-123,456");
  assert.equal(formatSigned(null), "—");
  assert.equal(formatSigned(Number.NaN), "—");
});

test("diffCapsules renders the summary line in both languages", () => {
  const counts = { added: 12, removed: 3, modified: 18, unchanged: 90 };
  assert.equal(diffCapsules(counts, true), "+12 新增 · −3 删除 · ~18 改动 · 90 行一致");
  assert.equal(diffCapsules(counts, false), "+12 added · −3 removed · ~18 modified · 90 identical");
  assert.equal(diffCapsules({ added: 2, removed: 0, modified: 0, unchanged: 0 }, true), "+2 新增");
  assert.equal(diffCapsules({ added: 0, removed: 0, modified: 0, unchanged: 40 }, true), "无差异（40 行一致）");
  assert.equal(diffCapsules({ added: 0, removed: 0, modified: 0, unchanged: 0 }, false), "No differences (0 rows identical)");
});

test("describeError explains every diff failure mode", () => {
  assert.match(describeError("KEY_REQUIRED", "en"), /key columns/);
  assert.match(describeError("KEY_TOO_MANY", "zh"), /最多选 2 列/);
  assert.match(describeError("KEY_NOT_FOUND: sku", "en"), /"sku"/);
  assert.match(describeError("KEY_NOT_FOUND: sku", "zh"), /sku/);
  assert.match(describeError("NO_COMMON_COLUMNS", "en"), /no column names/);
  assert.match(describeError("DIFF_TOO_LARGE", "zh"), /400 万/);
  assert.match(describeError("NO_DIFF", "en"), /run a diff/);
});

test("marksHint names every kind of mark the sheet carries", () => {
  const full = { mergedRanges: 12, coloredCells: 3400, strikeCells: 6, dirtyCells: 2 };
  assert.equal(
    marksHint(full, true),
    "12 处合并单元格 · 3,400 个底色格 · 6 个删除线格 · 2 格有隐形字符 只存在于 Excel 格式里，排序和筛选都看不见它们。",
  );
  assert.match(marksHint({ ...full, strikeCells: 0, dirtyCells: 0 }, false), /^12 merged block\(s\) · 3,400 filled cell\(s\) exist only/);
  assert.equal(marksHint({ mergedRanges: 0, coloredCells: 0, strikeCells: 0, dirtyCells: 0 }, true), "这张表的格式里没有额外数据。");
});

test("normalizeSummary drops zero items and names the added columns", () => {
  const base = { mergedFilledCells: 0, coloredRows: 0, strikeRows: 0, cleanedCells: 0, mergesSkipped: 0, addedColumns: [] };
  assert.equal(normalizeSummary(base, true), "表已重新整理");
  assert.equal(
    normalizeSummary({ ...base, coloredRows: 3, strikeRows: 1, addedColumns: ["_fill_color", "_strikethrough"] }, false),
    "3 row(s) given a colour · 1 row(s) struck through · added _fill_color, _strikethrough",
  );
  assert.equal(
    normalizeSummary({ ...base, mergedFilledCells: 42, mergesSkipped: 2, addedColumns: ["_fill_color"] }, true),
    "42 格已铺满合并值（2 个合并区过大，未处理） · 新增列 _fill_color",
  );
});

test("describeError explains an over-styled sheet", () => {
  assert.match(describeError("MARKS_TOO_MANY", "en"), /no style information left/);
  assert.match(describeError("MARKS_TOO_MANY", "zh"), /刷了底色/);
});
