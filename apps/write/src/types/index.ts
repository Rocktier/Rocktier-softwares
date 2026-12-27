export interface MarkdownDocument {
  /** Stable per-document identity. The path could not be used: every untitled
   *  document shared docId(null), so a second "New" tab collided with the
   *  first (duplicate React keys, both tabs active, close/switch confusion). */
  id: string;
  path: string | null;
  content: string;
  modified: boolean;
}

export const WELCOME_DOCUMENT = `# The Art of Focus

## Why Write?

A blank page, and nothing between you and it. No distractions, no formatting decisions, just your words.

## How to Use This Document

You're in a single focused pane — no preview, no split. Your headings become chapters — navigate them from the sidebar. Type \`# \` for a chapter, \`## \` for a section.

When your draft is ready, export to **DOCX** — a manuscript-formatted file with:

- Times New Roman, 12pt, double-spaced
- 1-inch margins, A4 page
- Page numbers bottom-right

## Focus Mode

Toggle focus from the toolbar:

- **Off** — see everything
- **Paragraph** — dim surrounding paragraphs
- **Sentence** — dim everything but the current sentence

## Word Goals

Set a daily word count goal from the toolbar. Your progress appears in the status bar.

---

*Rocktier Write — Fast. Private. Focused.*
`;

/**
 * 内置长文示范章（C4-b）：空态一键载入，展示多章节、章节标题与长篇节奏。
 * 全部为本地静态文本，不触网、不改变用户的保存路径。
 */
export const TRY_SAMPLE_DOCUMENT = `# 第一章 · 清晨的书桌

天还没亮透，窗外只有路灯把树影压在玻璃上。我把杯子放在书桌左上角，翻开昨晚写到一半的稿子，第一行还停在「第三稿」三个字上。

长文写作最难的不是开头，而是第二天早上还能坐回同一张椅子。椅子不需要新，杯子不需要贵，只要位置没变，思路就认得回来的路。

## 本章目标

- 找回昨天停笔时的语气
- 写下三个具体场景，而不是三个结论
- 允许一段写得慢，但不跳过

# 第二章 · 街角的面馆

中午去街角吃面，老板娘还记得我不要香菜。店里只有六张桌子，墙上挂着一本翻旧的日历，最上面那页被油烟熏得发黄。

我坐在靠窗的位置，听见隔壁桌在聊孩子的学费，也听见后厨勺子碰锅沿的声音。这些声音后来都进了文章，成了人物说话时的背景。

## 本章目标

- 保留一个真实地点和一顿饭的价格
- 让人物说自己的话，不替他们总结
- 结尾停在动作上

# 第三章 · 回到稿子

下午回来，我把上午写的两段删掉了一段。删掉的不是废话，是太像说明书的句子。留下来的那段有点慢，但读起来像一个人坐在对面讲事情。

写作这件事，说到底还是把日子过一遍，再挑出值得留下的部分。桌子、面馆、窗外的路灯，都是路标。

## 本章目标

- 用具体的物件收束情绪
- 不写「总而言之」之类的总结句
- 明天继续从这一页往下写
`;
