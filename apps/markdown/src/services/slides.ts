// Markdown 幻灯片模式纯切页器：按独立分隔线 `---` 切分，跳过围栏代码块与 YAML Frontmatter。

export function splitMarkdownSlides(source: string): string[] {
  if (typeof source !== "string") return [""];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  let startLine = 0;

  // 跳过开头的 YAML Frontmatter（`---` 到下一个 `---` 或 `...`）
  if (lines.length >= 3 && lines[0].trim() === "---") {
    for (let i = 1; i < lines.length; i += 1) {
      const t = lines[i].trim();
      if (t === "---" || t === "...") {
        startLine = i + 1;
        break;
      }
    }
  }

  const slides: string[] = [];
  let buf: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;

  for (let i = startLine; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      const len = fenceMatch[1].length;
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = len;
      } else if (ch === fenceChar && len >= fenceLen && trimmed.length === len) {
        fenceChar = null;
        fenceLen = 0;
      }
      buf.push(line);
      continue;
    }

    if (!fenceChar && /^-{3,}[ \t]*$/.test(trimmed)) {
      const chunk = buf.join("\n").trim();
      if (chunk) slides.push(chunk);
      buf = [];
      continue;
    }
    buf.push(line);
  }

  const tail = buf.join("\n").trim();
  if (tail) slides.push(tail);
  return slides.length > 0 ? slides : [""];
}

export function clampSlideIndex(index: number, total: number): number {
  if (total <= 0) return 0;
  if (index < 0) return 0;
  if (index >= total) return total - 1;
  return index;
}
