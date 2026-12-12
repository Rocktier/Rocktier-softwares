import { describe, expect, it } from "vitest";
import { computeLiveTokens } from "../editor/livePreview";

describe("computeLiveTokens", () => {
  it("识别 ATX 标题层级，光标不在行内时隐藏标记", () => {
    const t = computeLiveTokens("## Hello\nbody", 20);
    const h = t.find((x) => x.kind === "heading");
    expect(h?.level).toBe(2);
    if (h?.kind === "heading") expect(h.markTo).toBe(h.from + 3);
  });

  it("光标在标题行时保留标记", () => {
    const t = computeLiveTokens("## Hello", 4);
    const h = t.find((x) => x.kind === "heading");
    if (h?.kind === "heading") expect(h.markTo).toBe(h.from);
  });

  it("粗体：光标不在段内时给出隐藏标记与文本区间", () => {
    const text = "a **bold** b";
    const t = computeLiveTokens(text, 0);
    const strong = t.find((x) => x.kind === "strong");
    expect(strong).toBeTruthy();
    expect(strong!.from).toBe(2);
    expect(strong!.to).toBe(10);
  });

  it("光标在粗体内时保留原始标记可编辑", () => {
    const text = "a **bold** b";
    const t = computeLiveTokens(text, 5);
    expect(t.some((x) => x.kind === "strong")).toBe(false);
  });

  it("图片产出可渲染 widget token", () => {
    const t = computeLiveTokens("![alt](https://x/y.png)", 99);
    const img = t.find((x) => x.kind === "image");
    expect(img).toBeTruthy();
    if (img?.kind === "image") {
      expect(img.url).toBe("https://x/y.png");
      expect(img.alt).toBe("alt");
    }
  });

  it("链接区分文本与 URL 区间", () => {
    const t = computeLiveTokens("[docs](https://a.b)", 99);
    const link = t.find((x) => x.kind === "link");
    expect(link).toBeTruthy();
    if (link?.kind === "link") {
      const text = "[docs](https://a.b)";
      expect(text.slice(link.textFrom, link.textTo)).toBe("docs");
      expect(text.slice(link.urlFrom, link.urlTo)).toBe("https://a.b");
    }
  });

  it("水平线与引用行产出 line token", () => {
    const t = computeLiveTokens("---\n> quote", 99);
    expect(t.some((x) => x.kind === "rule")).toBe(true);
    expect(t.some((x) => x.kind === "blockquote")).toBe(true);
  });
});