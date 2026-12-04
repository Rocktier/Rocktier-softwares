/** 唯一抬头呼吸灯状态机：空闲（4s 慢呼吸）、工作中（1.6s 快呼吸）、完成（常亮 3s 后回空闲）。 */
export type BreathLampState = "idle" | "busy" | "done";

export interface BreathLampProps {
  "data-state": BreathLampState;
  role: "status";
  "aria-label": string;
}

/** 生成跨框架通用的呼吸灯 DOM 属性，确保无障碍与状态语义一致。 */
export function getBreathLampProps(
  state: BreathLampState,
  label: string,
): BreathLampProps {
  return {
    "data-state": state,
    role: "status",
    "aria-label": label,
  };
}
