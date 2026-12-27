// OCR 智能段落合并（去 PDF/截图硬换行）：纯函数，无依赖。
// 同时供浏览器 <script src="reflow.js">（挂到 globalThis.reflowOcrText）
// 与 Node 单测执行，保证拷贝文本与导出 TXT 行为一致。
(function (root) {
  "use strict";

  var CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/;
  var PAGE_SEP_RE = /^(?:={2,}|-{3,})\s*(?:Page|第)\s*\d+/i;
  var LIST_ITEM_RE = /^(?:[-*•·▪▸]|(?:\d{1,3}|[a-zA-Z])[.)、]|\(\d{1,3}\))\s*/;
  var HEADING_RE = /^#{1,6}\s+/;

  function endsWithCjk(s) {
    if (!s) return false;
    var last = s.charAt(s.length - 1);
    return CJK_RE.test(last) || /[，。！？；：、）】》」』”’]/.test(last);
  }

  function startsWithCjk(s) {
    if (!s) return false;
    var first = s.charAt(0);
    return CJK_RE.test(first) || /[（【《「『“‘]/.test(first);
  }

  /**
   * 合并扫描件/截图中的硬换行，保留真实空行分段、分页符与列表项。
   * @param {string} raw
   * @returns {string}
   */
  function reflowOcrText(raw) {
    if (typeof raw !== "string" || !raw) return "";
    var lines = raw.replace(/\r\n?/g, "\n").split("\n");
    var out = [];
    var buf = "";

    function flush() {
      if (buf) {
        out.push(buf);
        buf = "";
      }
    }

    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i].trim();
      if (!line) {
        flush();
        if (out.length && out[out.length - 1] !== "") out.push("");
        continue;
      }
      if (PAGE_SEP_RE.test(line) || HEADING_RE.test(line)) {
        flush();
        if (out.length && out[out.length - 1] !== "") out.push("");
        out.push(line);
        out.push("");
        continue;
      }
      if (LIST_ITEM_RE.test(line)) {
        flush();
        buf = line;
        continue;
      }
      if (!buf) {
        buf = line;
      } else if (/[A-Za-z]-$/.test(buf) && /^[a-z]/.test(line)) {
        // 英文跨行连字符断词（如 communi-\ncation -> communication）
        buf = buf.slice(0, -1) + line;
      } else if (endsWithCjk(buf) || startsWithCjk(line)) {
        buf += line;
      } else {
        buf += " " + line;
      }
    }
    flush();

    // 清理首尾多余空行
    while (out.length && out[0] === "") out.shift();
    while (out.length && out[out.length - 1] === "") out.pop();
    return out.join("\n");
  }

  root.reflowOcrText = reflowOcrText;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { reflowOcrText: reflowOcrText };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
