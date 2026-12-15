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
  switch (raw) {
    case "EMPTY_FILE":
      return zh ? "这个文件是空的，没有可显示的内容。" : "This file is empty, so there is nothing to show.";
    case "FORMAT_NOT_YET_SUPPORTED":
      return zh
        ? "Excel 和 JSON 文件将在后续版本支持。现在请打开 CSV 或 TSV 文件。"
        : "Excel and JSON files are coming in a later version. Please open a CSV or TSV file for now.";
    case "INVALID_ENCODING":
      return zh ? "不支持的文本编码。" : "That text encoding isn't supported.";
    case "INVALID_DELIMITER":
      return zh ? "不支持的分隔符。" : "That delimiter isn't supported.";
    case "INVALID_DEST":
      return zh ? "导出路径无效。" : "The export path isn't valid.";
    case "INVALID_SCOPE":
      return zh ? "导出范围无效。" : "The export scope isn't valid.";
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
    case "DECODE_ERROR":
      return zh ? "无法按所选编码解码这个文件，请换一种编码。" : "Couldn't decode this file with the selected encoding. Try another encoding.";
    default:
      return raw || (zh ? "操作失败。" : "Something went wrong.");
  }
}
