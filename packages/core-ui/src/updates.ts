/**
 * 检查更新的**框架无关**逻辑（家族共享层）。
 *
 * 8 款的 `services/updates.ts` 是同一份拷贝（连行号都对得上：类型在 32/34 行），
 * 弹窗的四个分支也逐字相同。这里只抽类型与「弹窗该显示哪个动作」的判定，
 * 抓取逻辑仍留在各款 —— 它依赖各自的 REPO 常量与 invoke 白名单。
 */

/** 检查状态机：idle 未检查 / checking 进行中 / uptodate 已是最新 / available 有新版 / failed 失败。 */
export type UpdateState = "idle" | "checking" | "uptodate" | "available" | "failed";

export type UpdateResult = {
  latest: string;
  url: string;
  hasUpdate: boolean;
  checkedAt: number;
};

/** 弹窗正文里会出现的四种状态（idle 时弹窗不显示）。 */
export type UpdateDialogState = Exclude<UpdateState, "idle">;

/** 状态 → 正文首句的 i18n 键。 */
export const UPDATE_STATE_KEYS: Record<UpdateDialogState, string> = {
  checking: "update.checking",
  uptodate: "update.upToDate",
  available: "update.available",
  failed: "update.failed",
};

/**
 * 页脚该出哪个按钮。
 *
 * `available` 必须同时有 result —— 状态先变、结果后到的中间态出现过（弹窗一闪
 * 就出现「下载 vnull」）。`failed` 给的是发布页兜底入口，不是重试：检查是纯只读
 * 请求，失败多为网络，重试按钮的收益不如直接把人送到能手动下载的地方。
 */
export type UpdateFooterAction = "none" | "openReleases" | "download";

export function updateFooterAction(
  state: UpdateState,
  result: UpdateResult | null,
): UpdateFooterAction {
  if (state === "failed") return "openReleases";
  if (state === "available" && result) return "download";
  return "none";
}

/** 正文第二行的版本对比串。`available` 之外也给当前版本，方便截图报障。 */
export function updateVersionLine(
  state: UpdateState,
  result: UpdateResult | null,
  currentVersion: string,
): string {
  if (state === "available" && result) {
    return `v${currentVersion} → v${result.latest}`;
  }
  return `v${currentVersion}`;
}

/**
 * 第二行小字：要么是还得翻译的键（`privacyNote` / `openReleasesHint`），
 * 要么是拼好的字面串（`v1.2.3` / `v1.2.3 → v1.3.0`）。
 *
 * 分这两种而不是统一成字符串，是因为避讳把版本号硬塞进 i18n 表（表里带 `{v}`
 * 占位符的方案会让「→」两侧的空格随语言变，排版不齐）。
 */
export type UpdateNote = { key: string } | { text: string };

/** 正文一句话 + 第二行。`idle` 时不该开弹窗，返回 null 让调用方什么都不画。 */
export interface UpdateBody {
  messageKey: string;
  note: UpdateNote;
}

export function updateBody(
  state: UpdateState,
  result: UpdateResult | null,
  currentVersion: string,
): UpdateBody | null {
  switch (state) {
    case "checking":
      return { messageKey: "update.checking", note: { key: "update.privacyNote" } };
    case "uptodate":
      return { messageKey: "update.upToDate", note: { text: `v${currentVersion}` } };
    case "failed":
      return { messageKey: "update.failed", note: { key: "update.openReleasesHint" } };
    case "available":
      /* 没有 result 就不画 —— 状态先变、结果后到的中间态出现过，那一帧会显示
         「有新版本 vundefined」。 */
      return result
        ? {
            messageKey: "update.available",
            note: { text: updateVersionLine(state, result, currentVersion) },
          }
        : null;
    case "idle":
    default:
      return null;
  }
}
