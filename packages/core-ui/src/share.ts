/**
 * 系统共享菜单（Share sheet）的调用封装 —— 家族共享层。
 *
 * 为什么放在这里而不是各款各写：8 款的后端命令是同一个（`share_items`，
 * 由 `rocktier_core::share_sheet_command!` 生成），前端要处理的也就三件事
 * —— 空路径别调、非 macOS 别弹错、失败时把原因交回调用方。这三件事写 8 遍
 * 就是 8 个漂移点，而且漂移的方式很难发现（某一款忘了判空，点了没反应）。
 *
 * 文案不在这里：8 款的 i18n 取法有四种（点路径字典 / `t(zh,en)` / `L(zh,en)` /
 * 扁平表），共享层只回状态码，由调用方翻成自己的语言（D-229 的教训）。
 */

/** 后端的命令名。改这里等于改 8 款的调用点，别改。 */
export const SHARE_COMMAND = "share_items";

/**
 * 当前平台有没有系统共享菜单。
 *
 * 只有 macOS 有：Windows / Linux 那边每个 app 自行注册 intent，凑不出一个可
 * 对齐的公共菜单，所以整块入口都不该出现。
 *
 * 用 UA 判断而不是加一条 Rust 探测命令：判错的最坏结果是「这条命令点了没反应」，
 * 而不是功能坏掉 —— 为此在 8 款各加一个命令、各维护一次返回值，代价不成比例。
 * 放在共享层是因为这行判断本身也不该有 8 个副本。
 */
export const HAS_SHARE_SHEET =
  // 判据与家族既有的平台判断（compressor `utils/platform.ts:isMacOS`、各款
  // 快捷键修饰符的 `/Mac/i`）一致 —— 同一台机器不该一处显示 ⌘、一处当成 Windows。
  typeof navigator !== "undefined" && /Mac/i.test(navigator.userAgent);

export type ShareStatus =
  /** 菜单弹出来了。注意：这只代表菜单已显示，不代表用户选了某个服务。 */
  | "shared"
  /** 当前平台没有系统共享菜单（Windows / Linux）。调用方应静默隐藏入口。 */
  | "unsupported"
  /** 没有可共享的路径 —— 调用方在调之前就该拦住，属于编程错误。 */
  | "empty"
  /** 其他失败，`error` 里是后端的原始描述。 */
  | "failed";

export interface ShareResult {
  status: ShareStatus;
  error?: string;
}

/** 后端在非 macOS 平台返回的错误串（`crates/rocktier-core/src/lib.rs`）。 */
const UNSUPPORTED_MARKER = "only available on macOS";

/** 把后端抛回来的错误串归类。字符串匹配很脆，所以标记只在这一处定义。 */
export function classifyShareError(err: unknown): ShareResult {
  const text = typeof err === "string" ? err : err instanceof Error ? err.message : String(err ?? "");
  if (text.includes(UNSUPPORTED_MARKER)) return { status: "unsupported" };
  return { status: "failed", error: text };
}

/** Tauri `invoke` 的形状。只声明用得到的那部分，避免共享层去依赖 tauri 包。 */
export type InvokeLike = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * 弹出系统共享菜单。
 *
 * `paths` 会被去空去重后再交出去 —— 重复的路径在共享菜单里会显示成两个同名
 * 条目，用户以为文件有两份。
 *
 * 注意它**不会**等待用户选择：`showRelativeToRect:` 同步返回，菜单是异步的。
 * 所以 `shared` 只表示「菜单已弹出」，不代表共享完成。
 */
export async function shareFiles(
  invoke: InvokeLike,
  paths: readonly string[],
): Promise<ShareResult> {
  const targets = Array.from(new Set(paths.filter((p) => typeof p === "string" && p.length > 0)));
  if (targets.length === 0) return { status: "empty" };
  try {
    await invoke(SHARE_COMMAND, { paths: targets });
    return { status: "shared" };
  } catch (err) {
    return classifyShareError(err);
  }
}
