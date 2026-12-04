/**
 * 「今天」的唯一权威定义。
 *
 * 为什么单独一个文件：App 内曾有**两处**各算各的（侧栏与编辑器），而且其中
 * 一处用 `toISOString()` —— 它以 UTC 计算，UTC+8 的 00:00–08:00 会把今天的
 * 日记落到昨天。2026-11 统一成现在这份本地日期实现后，只留在 AppShell 里；
 * 「那年今日」要在编辑器里判断「当前看的是不是今天」，于是搬到公共处 ——
 * 再抄一份迟早又会分叉。
 */
export function todayISO(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}
