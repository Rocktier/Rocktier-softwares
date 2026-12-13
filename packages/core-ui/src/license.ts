/**
 * 许可与试用的**框架无关**逻辑（家族共享层）。
 *
 * 为什么不放 JSX：6 款里 5 款 React、1 款 Svelte（cad-viewer），且两套 i18n 策略
 * 完全不同 —— React 侧查 `license.wrongProduct` 这类键，cad-viewer 侧用 `L(zh, en)`
 * 内联双语。视图层强行共享只能靠一层层适配把差异糊起来，反而更难改。
 * 所以这里只放**三种框架都能吃**的东西：类型、错误归类、状态派生。
 *
 * 能在同一处修、全家族生效的，也正是这三样里最容易漂的：
 * 新增一种后端错误码时，原先要改 6 个 if-else 链，漏一个那款就只显示「码未被接受」。
 */

/** 许可快照 —— 与 Rust 侧 `license_status` 返回一致，6 款的字段逐字相同。 */
export interface LicenseInfo {
  status: "trial" | "expired" | "licensed";
  daysLeft: number;
  /** `FL` 表示全家桶；单品是各自的代码。 */
  product: string | null;
  enforcing: boolean;
  /** `direct` 为官网直发，`store` 为微软商店，`mas` 为 Mac App Store。 */
  channel: "direct" | "store" | "mas";
  /** false 表示这个构建没有验签公钥 —— 任何回执都验不过，不该显示激活框。 */
  activationConfigured: boolean;
  /** 仅 licensed 时有值：回执里的交易号（吊销复检凭据）。 */
  txn: string | null;
}

/** 激活失败的五种可区分原因，对应五段不同的下一步动作。 */
export type ActivateErrorCode =
  | "offline"
  | "wrongProduct"
  | "refunded"
  | "deviceLimit"
  | "invalid";

/**
 * 把后端抛出的错误归类成五种。
 *
 * 顺序不能动：后端拿字符串拼错误，`REFUNDED` 与 `DEVICE_LIMIT` 都出现过同时含
 * 两段的回执，现在按 产品不符 → 已退款 → 设备到顶 的优先级取第一个。
 * `offline` 是精确等值判断（前端自己构造的网络失败），不是 includes。
 */
export function classifyActivateError(e: unknown): ActivateErrorCode {
  const detail = e instanceof Error ? e.message : String(e);
  if (detail === "offline") return "offline";
  if (detail.includes("WRONG_PRODUCT")) return "wrongProduct";
  if (detail.includes("REFUNDED")) return "refunded";
  if (detail.includes("DEVICE_LIMIT")) return "deviceLimit";
  return "invalid";
}

/** 状态行的五种呈现。`trial` 需要额外传剩余天数。 */
export type LicenseState =
  | "loading"
  | "licensedFamily"
  | "licensed"
  | "expired"
  | "trial";

export function licenseState(info: LicenseInfo | null): LicenseState {
  if (!info) return "loading";
  if (info.status === "licensed") {
    return info.product === "FL" ? "licensedFamily" : "licensed";
  }
  if (info.status === "expired") return "expired";
  return "trial";
}

/**
 * 状态 → i18n 键。
 *
 * 注意 `trial` 的键是 `license.trialLeft` 而不是 `license.trial` —— 命名是历史遗留，
 * 这里显式列出，避免有人按 `license.${state}` 拼串时正好踩空（拼串不会报错，
 * 界面上会直接显示原始键名）。
 */
export const LICENSE_STATE_KEYS: Record<LicenseState, string> = {
  loading: "license.loading",
  licensedFamily: "license.licensedFamily",
  licensed: "license.licensed",
  expired: "license.expired",
  trial: "license.trialLeft",
};

/** 激活失败的语义码 → i18n 键。同样显式列出，理由同上。 */
export const ACTIVATE_ERROR_KEYS: Record<ActivateErrorCode, string> = {
  offline: "license.offline",
  wrongProduct: "license.wrongProduct",
  refunded: "license.refunded",
  deviceLimit: "license.deviceLimit",
  invalid: "license.invalid",
};

/** 弹窗三个开关的派生规则，抽出来的原因是它们各自被写过一遍、有条件写反过。 */
export interface LicenseFlags {
  /** 商店版：付费与授权都由商店负责，界面不得出现站外购买或激活码入口。 */
  isStore: boolean;
  /** Mac App Store：付费走 StoreKit 内购，界面出现购买 / 恢复按钮，不出现激活码。 */
  isMas: boolean;
  licensed: boolean;
  /** `activationConfigured` 缺省时按 true 处理（老版本后端没有这个字段）。 */
  canActivate: boolean;
}

export function licenseFlags(info: LicenseInfo | null): LicenseFlags {
  return {
    isStore: info?.channel === "store",
    isMas: info?.channel === "mas",
    licensed: info?.status === "licensed",
    canActivate: info?.activationConfigured !== false,
  };
}
