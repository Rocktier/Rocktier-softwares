import { invoke } from "@tauri-apps/api/core";

let ahaMoments = 0;
let reviewRequested = false;

/** MAS 评分飞轮：完成第 2 次成功开图/导出后请求系统评分；直发版由 Rust 侧空操作。 */
export function noteAhaMoment() {
  if (reviewRequested) return;
  ahaMoments += 1;
  if (ahaMoments < 2) return;
  reviewRequested = true;
  invoke("request_app_review").catch(() => { reviewRequested = false; });
}
