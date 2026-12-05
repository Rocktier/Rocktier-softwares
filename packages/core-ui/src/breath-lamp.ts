/**
 * 唯一抬头呼吸灯的状态语义（规范 v2 §5.1，2026-12-05）。
 *
 * 三档：空闲（4s 慢呼吸）/ 工作中（1.6s 快呼吸）/ 完成（常亮 3s 后回空闲）。
 *
 * 为什么只收「状态迁移」而不收组件：八款产品横跨 React / Svelte / 原生 JS
 * 三种运行时，组件抽不出来。真正需要一致的是**什么时刻算完成**——这一条
 * 记在纯函数里，三种运行时各自 4 行 useEffect / 定时器驱动即可，语义只有一份。
 *
 * keyframes 与周期在 tokens.css 的 `.breath-lamp` / `dot-breath-*`，此处只管状态名。
 */

export type BreathLampState = "idle" | "busy" | "done";

/** 完成档常亮时长。与 tokens.css 里 `.breath-lamp[data-state="done"]` 的注释同源。 */
export const BREATH_DONE_MS = 3000;

/**
 * 纯状态迁移：
 *   · 忙 → `busy`
 *   · 刚由忙转闲的那一拍 → `done`（常亮一次的起点）
 *   · `done` 在常亮窗口内保持 `done`（由调用方定时器在窗口结束后送回 `idle`）
 *   · 其余 → `idle`
 *
 * 注意「刚由忙转闲」用 `prev === "busy"` 判定，不看 busy 的历史长度：
 * 一次 20ms 的保存和一次 5 分钟的批处理一样会亮一次完成档 —— 那正是它要表达的
 * 「这一件事做完了」，与耗时无关。
 */
export function nextLampState(prev: BreathLampState, busy: boolean): BreathLampState {
  if (busy) return "busy";
  if (prev === "busy") return "done";
  if (prev === "done") return "done";
  return "idle";
}
