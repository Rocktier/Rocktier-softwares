import type { Lang } from "../i18n";

/** 把后端错误码/字符串翻成用户能理解的一句话。纯函数，Node 可直接测试。 */
export function describeError(err: unknown, lang: Lang): string {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : String(err ?? "");
  const zh = lang === "zh";
  if (raw.startsWith("IO_ERROR")) {
    const detail = raw.slice("IO_ERROR:".length).trim();
    return zh ? `无法读写文件：${detail}` : `File I/O error: ${detail}`;
  }
  if (raw.startsWith("MMAP_ERROR")) {
    const detail = raw.slice("MMAP_ERROR:".length).trim();
    return zh ? `无法映射文件：${detail}` : `Could not map the file: ${detail}`;
  }
  if (raw.startsWith("XLSX_WRITE_ERROR")) {
    const detail = raw.slice("XLSX_WRITE_ERROR:".length).trim();
    return zh ? `导出 Excel 失败：${detail}` : `Couldn't write the Excel file: ${detail}`;
  }
  if (raw.startsWith("MALFORMED")) {
    const detail = raw.slice("MALFORMED:".length).trim() || raw;
    return zh ? `Excel 文件结构损坏，无法修复：${detail}` : `This Excel file is structurally damaged and couldn't be repaired: ${detail}`;
  }
  if (raw.startsWith("SPLIT_TOO_MANY_GROUPS")) {
    const count = raw.slice("SPLIT_TOO_MANY_GROUPS:".length).trim();
    return zh
      ? `这列有超过 500 个唯一值（至少 ${count} 个），将生成大量小文件。确认后仍可拆分。`
      : `This column has more than 500 unique values (at least ${count}). Confirm to split anyway.`;
  }
  if (raw.startsWith("XLSX_VERIFY_FAILED")) {
    const detail = raw.slice("XLSX_VERIFY_FAILED:".length).trim();
    return zh
      ? `Excel 回读校验未通过，已清理未完成的导出文件。${detail}`
      : `Excel read-back check failed; unfinished export files were removed. ${detail}`;
  }
  switch (raw) {
    case "EMPTY_FILE":
      return zh ? "这个文件是空的，没有可显示的内容。" : "This file is empty, so there is nothing to show.";
    case "FORMAT_NOT_YET_SUPPORTED":
      return zh
        ? "这类文件暂不支持直接作为表格打开。Excel（.xlsx/.xls）与 CSV/TSV 可直接打开；.xlsb/.ods/JSON 将在后续版本支持。"
        : "This file type can't be opened as a table directly. Excel (.xlsx/.xls) and CSV/TSV open directly; .xlsb/.ods/JSON are coming in a later version.";
    case "INVALID_ENCODING":
      return zh ? "不支持的文本编码。" : "That text encoding isn't supported.";
    case "INVALID_DELIMITER":
      return zh ? "不支持的分隔符。" : "That delimiter isn't supported.";
    case "INVALID_DEST":
      return zh ? "导出路径无效。" : "The export path isn't valid.";
    case "INVALID_SCOPE":
      return zh ? "导出范围无效。" : "The export scope isn't valid.";
    case "INVALID_FORMAT":
      return zh ? "不支持这种导出格式。" : "That export format isn't supported.";
    case "TOO_MANY_COLUMNS":
      return zh
        ? "列数超过 Excel 单表上限（16,384 列），请先拆分表格或改用 CSV 导出。"
        : "This table has more than Excel's 16,384-column limit. Split it or export as CSV instead.";
    case "SAME_AS_SOURCE":
      return zh ? "导出目标不能覆盖源文件，请换一个文件名。" : "Choose a different file name — exporting can't overwrite the source file.";
    case "NO_SESSION":
      return zh ? "当前没有打开的文件。" : "No file is open.";
    case "INDEX_BUSY":
      return zh ? "仍在建立索引，请稍候再试。" : "Still indexing this file. Please try again in a moment.";
    case "INDEX_LIMITED":
      return zh ? "免费预览只包含前 10,000 行，全量导出需要 Pro 且索引完整。" : "The free preview covers the first 10,000 rows; full export needs Pro and a complete index.";
    case "LICENSE_EXPIRED":
      return zh ? "试用已结束，全量导出需要许可。" : "Your trial has ended; full export needs a license.";
    case "NOT_XLSX":
      return zh ? "这不是有效的 Excel 文件（.xlsx / .xls）。" : "That isn't a valid Excel workbook (.xlsx / .xls).";
    case "NO_WORKSHEET":
      return zh ? "Excel 文件里没有可修复的工作表。" : "This Excel workbook has no worksheet to repair.";
    case "DECODE_ERROR":
      return zh ? "无法按所选编码解码这个文件，请换一种编码。" : "Couldn't decode this file with the selected encoding. Try another encoding.";
    case "VIEW_TOO_LARGE":
      return zh ? "当前表超过 500 万行，内存排序/筛选索引超出安全上限。请先按列拆表或导出后再处理。" : "This table exceeds the 5 million rows safe limit for in-memory sort/filter indexing. Split it first.";
    case "NO_SHEET":
      return zh ? "找不到指定的工作表。" : "That worksheet no longer exists in this workbook.";
    case "INVALID_HEADER_ROW":
      return zh ? "所选表头行无效。" : "That header row isn't valid.";
    case "INVALID_COLUMN":
      return zh ? "所选列不存在。" : "That column doesn't exist.";
    case "NO_VISIBLE_COLUMNS":
      return zh ? "至少需要保留一列可见列。" : "Keep at least one column visible.";
    case "NO_INPUTS":
      return zh ? "请选择至少一个要合并的表格文件或文件夹。" : "Choose at least one table file or folder to merge.";
    case "CANCELLED":
      return zh ? "操作已取消。" : "Cancelled.";
    default:
      return raw || (zh ? "操作失败。" : "Something went wrong.");
  }
}
