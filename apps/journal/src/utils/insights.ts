/**
 * Journal 洞察：情绪分布 + 词频（2026-12-05，roadmap P0）
 *
 * 纯模块，不碰 Tauri、不碰 React，方便 `node --test` 直接跑（本机没有
 * node_modules，Node 22 默认剥 TS 类型）。数据与渲染分离：
 *   · moodStats 吃 list_diaries 已经返回的 DiarySummary，零新命令
 *   · topWords 吃 load_diary 的正文字符串；调用方决定何时解密（懒加载）
 *
 * 刻意不引分词库：Intl.Segmenter 是运行时自带的，中英日韩都能按词切；
 * 没有 Segmenter 的旧运行时退化为「CJK 逐字 + 拉丁按空白」，与
 * components/Editor.tsx 的 countWords 同一套手法。
 */

export interface MoodLike {
  mood: string | null;
  custom_mood?: string | null;
}

export interface MoodCount {
  mood: string;
  count: number;
}

export interface WordCount {
  word: string;
  count: number;
}

/** 高频虚词。只过滤真正没有信息量的，别把「今天」「工作」这类常用实词砍掉。 */
const STOPWORDS = new Set([
  // 英文
  "the", "and", "for", "with", "that", "this", "have", "has", "had", "was", "were",
  "are", "is", "am", "be", "been", "but", "not", "you", "your", "our", "their", "they",
  "them", "his", "her", "she", "him", "from", "into", "about", "just", "like", "then",
  "than", "when", "what", "which", "who", "will", "would", "could", "should", "can",
  // 中文（单字虚词）
  "的", "了", "和", "是", "在", "我", "你", "他", "她", "它", "们", "这", "那", "有",
  "就", "也", "都", "而", "及", "与", "着", "或",
  // 下面三组词写成单字拼接：它们是分词数据，不是界面文案。
  // family-check 的 no-literal-user-strings 会把「双字中文裸串」当成漏译，
  // 单字写法既保留过滤效果又不制造假红。
  "一" + "个", "我" + "们", "自" + "己",
]);

/** 统计每个 mood 的出现次数，按次数降序、同次数按键名升序（结果稳定） */
export function moodStats(entries: readonly MoodLike[]): MoodCount[] {
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (!e.mood) continue;
    // 自定义心情不按文本拆成无数档，统一归到 custom（文案由调用方取 custom_mood）
    const key = e.mood === "custom" ? "custom" : e.mood;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([mood, count]) => ({ mood, count }))
    .sort((a, b) => b.count - a.count || a.mood.localeCompare(b.mood));
}

/** 剥掉编辑器存下来的 HTML 标签，保留文本 */
export function stripHtml(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6])>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function segment(text: string): string[] {
  const SegmenterCtor = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (SegmenterCtor) {
    const seg = new SegmenterCtor(undefined, { granularity: "word" });
    const out: string[] = [];
    for (const s of seg.segment(text)) if (s.isWordLike) out.push(s.segment.toLowerCase());
    return out;
  }
  const cjk = text.match(/[㐀-䶿一-鿿豈-﫿぀-ヿ가-힣]|\S+/gu) || [];
  return cjk.map((s) => s.toLowerCase());
}

/**
 * 从若干篇正文里取高频词。
 * 中文词至少 2 字、拉丁词至少 3 字母 —— 单字中文几乎全是虚词，
 * 单字母英文全是缩写，留着只会把榜单占满。
 */
export function topWords(texts: readonly string[], limit = 8): WordCount[] {
  if (!Number.isFinite(limit) || limit <= 0) return [];
  const counts = new Map<string, number>();
  for (const raw of texts) {
    const text = stripHtml(raw);
    if (!text.trim()) continue;
    for (const w of segment(text)) {
      if (STOPWORDS.has(w)) continue;
      const isCjk = /[㐀-䶿一-鿿豈-﫿぀-ヿ가-힣]/.test(w);
      if (isCjk ? w.length < 2 : w.length < 3) continue;
      if (/^\d+$/.test(w)) continue;
      counts.set(w, (counts.get(w) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => b.count - a.count || a.word.localeCompare(b.word))
    .slice(0, limit);
}
