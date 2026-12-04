/**
 * 「那年今日」的筛选逻辑，从组件里抽出来是为了能单测。
 *
 * 这段逻辑有三个容易写错的点，都不报错、只让用户看到不该看到的东西：
 *   ① 今年的今天自己不能算「那年」—— 用户正在写，卡片却提示「今天也写过」
 *   ② 排序方向：近的那年应该在前（去年今天比五年前今天更可能被点开）
 *   ③ 日期字符串长度不足时不能抛异常（历史数据坏过、外部写入过都可能）
 */

export interface DiaryLike {
  date: string;
  word_count: number;
}

/**
 * 从全部日记摘要里挑出「往年同月同日」的那几条。
 *
 * @param list  list_diaries 的返回（顺序不保证）
 * @param today 当前日期 YYYY-MM-DD
 * @param max   上限。一年最多一条，超过三年就不是「那年今日」而是一个列表了
 */
export function pickOnThisDay<T extends DiaryLike>(list: T[], today: string, max = 3): T[] {
  if (today.length < 10) return [];
  const mmdd = today.slice(5, 10);
  const thisYear = today.slice(0, 4);
  return list
    .filter((d) => typeof d?.date === "string" && d.date.length >= 10)
    .filter((d) => d.date.slice(5, 10) === mmdd && d.date.slice(0, 4) < thisYear)
    /* 字符串比较对 YYYY-MM-DD 就是时间序，不需要 Date 对象 */
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
    .slice(0, Math.max(0, max));
}
