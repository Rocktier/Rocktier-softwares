// ─── i18n: 中英双语模块（2026-10-13 起，全家收敛为 en/zh 两门）────────────────────────────────────────

import { FORMAT_ALIASES } from "./formats.js";

// 拖放区那行提示写死了格式清单，而 HEIC/HEIF 只有 macOS 版能收 —— 平台判断
// 已经在 formats.js 里做过一次，这里直接问它，不要抄第二份后缀表。
const HEIC_HINT = FORMAT_ALIASES.heic ? " / HEIC" : "";

const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "zh", label: "中文" },
];

const dict = {
  en: {
    "subtitle": "Images to WebP · processed locally",
    "cmdk.placeholder": "Type a command…",
    "cmdk.empty": "No matching command",
    "cmdk.groupFile": "File",
    "cmdk.groupView": "View",
    "cmdk.groupApp": "App",
    "cmdk.langToZh": "切换为中文",
    "cmdk.website": "Rocktier website",
    "cmdk.feedback": "Send feedback",
    "inspector": "Inspector",
    "themeBtn": "Theme",
    "langBtn": "Language",
    "theme-mode-light": "Light",
    "theme-mode-dark": "Dark",
    "dropzone-text": "Drop images here",
    "dropzone-hint": "or click to select · JPG / PNG / GIF / BMP / TIFF / WebP" + HEIC_HINT,
    "empty-hint": "Drop images here to start · WebP or AVIF output, processed locally",
    "empty-pick": "Choose images…",
    "empty-sample": "Try a sample",
    "file-count": "{n} file(s) selected",
    "clear": "Clear",
    "output-quality": "Output Quality",
    "small-file": "Smaller",
    "q-balanced": "Balanced",
    "high-quality": "Better",
    "recursive": "Include subdirectories",
    "delete-source": "Delete source",
    "output-dir": "Output Directory",
    "same-dir": "Same as source",
    "select": "Browse",
    "naming-rule": "Naming",
    "overwrite": "Overwrite",
    "timestamp": "Timestamp",
    "success": "Done",
    "skip": "Skip",
    "fail": "Failed",
    "saved": "Saved",
    "start-convert": "Convert",
    /* 2026-11-07 重设计（Apple 桌面规范）新增。按钮文案带数量与结果，
       让「按下去会发生什么」不用去列表里数；检查器与 ⋯ 菜单各自成组。 */
    "convert-n": "Convert {n} Image(s)",
    "add-images": "Add images",
    "confirm-recursive": "This folder has subfolders. Convert the images inside them too?",
    "mi-clear-all": "Clear All",
    "share-output": "Share converted images…",
    "share-none": "Nothing converted yet — share needs a result",
    "mi-include-subfolders": "Include Subfolders",
    "mi-remove-originals": "Remove Originals After Convert",
    "mi-format-webp": "Output: WebP",
    "mi-format-avif": "Output: AVIF (no lossless, no animation)",
    "section-size": "Size",
    "section-batch": "Batch",
    "section-images": "Images",
    "section-source": "Source",
    /* 2026-10-30 状态栏 / 瓦片重构新增：见 app.js updateStatusbar / updateFileSummary /
       pctBadge / updateStatusMeta。数字只来自真实计数，不编造。 */
    "statusbar-idle": "Drop images to get started — everything is processed on this device",
    "statusbar-ready": "{n} file(s) ready",
    "statusbar-converting": "Converting {done} / {total}…",
    "statusbar-final": "Finished: {parts}",
    "statusbar-final-ok": "{n} converted",
    "statusbar-final-elapsed": "in {d}",
    "elapsed": "Elapsed",
    "open-out-dir": "Open output folder",
    "statusbar-final-fail": "{n} failed",
    "statusbar-final-skip": "{n} skipped",
    "statusbar-final-saved": "saved {saved}",
    "statusbar-final-saved-pct": "{saved} ({pct}% saved)",
    "statusbar-output-dir": "to {dir}",
    "statusbar-local": "On-device",
    "lossy": "Lossy",
    "avifLosslessNotice": "AVIF has no lossless mode \u2014 switched to quality 95, the closest option.",
    "badge-pending": "Queued",
    "badge-skipped": "Skipped",
    "summary-todo": "{n} to convert",
    "summary-done": "{n} done",
    "summary-skip": "{n} skipped",
    "summary-fail": "{n} failed",
    "quality-note": "Balanced is about quality 80. Turn on Lossless for a pixel-perfect copy.",
    "cancel-convert": "Cancel",
    "canceling": "Cancelling…",
    "re-convert": "Convert Again",
    "status-pending": "Pending",
    "status-converting": "Converting",
    "status-done": "Done",
    "status-skipped": "Skipped",
    "status-failed": "Failed",
    "converting_no_anim": "Converting (no animation support)",
    "saved-bytes": "Saved {size}",
    "convert-failed": "Failed to start conversion",
    "large-file-warn": "{name} ({size}) is large, conversion may use significant memory",
    "batch-warn": "{n} files loaded — consider smaller batches",
    "select-output-dir": "Select output directory",
    "select-folder": "Add Folder…",
    "folder-hint": "Subfolders skipped. Turn on Include Subfolders from the \u22ef menu to add them.",
    "folder-tip": "Scan a folder and add the images inside it",
    "band-cap": "saved this batch",
    "band-count": "{n} file(s)",
    "cmp-before": "Before",
    "cmp-after": "After",
    "cmp-split": "Before / After split",
    "cmp-inline-hint": "Drag the slider to compare",
    "cmp-inline-close": "Hide comparison",
    /* 目录行：后端把目录展开成若干实际文件，目录行自己收不到进度事件，
       这三句是它唯一的说明文字（见 app.js finalizeFolderRows）。 */
    "folder-files": "{n} file(s) inside",
    "folder-files-failed": "{n} file(s) inside · {m} failed",
    "folder-empty": "No convertible files inside",
    "folder-recursion-off": "Recursion off — folder not expanded",
    "folder-cancelled": "Cancelled — not expanded",
    "folder-cancelled-partial": "Cancelled · {n} file(s) processed",
    "overwrite-warn": "Existing .webp files will be overwritten, cannot be undone",
    "retry": "Retry",
    "msg-converting": "Converting to WebP...",
    "msg-already-converting": "Already converting. Wait for the current batch to finish.",
    "msg-saved": "Saved {n} KB",
    "msg-grew": "Grew to {n} KB",
    "msg-skipped": "Not smaller — skipped",
    /* 跳过分因：三种成因原先共用「WebP not smaller」，撞名与超限也被这么说，
       语义是错的；英文压到 26 字符内，卡片一行放得下。 */
    "msg-skipped-bigger": "Output would be bigger — skipped",
    "msg-skipped-same": "Same file as source — skipped",
    "msg-write-fail": "Write failed: {e}",
    "msg-delete-fail": "Converted, but failed to delete source: {e}",
    "msg-encode-fail": "Encoding failed: {e}",
    "msg-open-fail": "Cannot open image: {e}",
    "msg-decode-fail": "Decode failed: {e}",
    "msg-ext-mismatch": "This file is named .{ext} but is actually {actual} data. It was read as {actual} — rename it to .{actual} to stop seeing this.",
    "msg-too-large": "Image too large ({e}) — over the 150 MP limit, skipped",
    "msg-file-too-large": "File too large ({e}) — over the 100 MB limit, skipped",
    "msg-gif-fail": "Animated GIF conversion failed",
    "msg-format-fail": "Unrecognized image format: {e}",
    "msg-heic-unsupported": "HEIC/HEIF is only supported in the macOS build. Convert it to JPEG first, or run Pic2WebP on a Mac.",
    "msg-heic-fail": "Cannot decode this HEIC: the file may be damaged, or it is not really a HEIC.",
    "unsupported-dropped": "{n} unsupported file(s) ignored",
    "confirm-close": "Conversion in progress. Are you sure you want to quit?",
    "confirm-delete": "Source files will be deleted after conversion. This cannot be undone. Continue?",
    "confirm-disk-space": "Only {free} free on the destination drive — this batch could need up to {need}. Continue anyway?",
    "unsupported-heic": "{n} HEIC file(s) ignored — HEIC/HEIF is not supported; export as JPG first",
    "retry-all": "Retry All Failed",
    "export-failed": "Export failed list…",
    "export-failed-note": "Nothing was written for these files. Attach the last column when reporting an issue.",
    "export-failed-done": "Failed list saved — {n} item(s).",
    "fail-toggle": "Show {n} failure(s)",
    "fail-reason-unknown": "No reason was reported",
    "fail-more": "{n} more — export the list to see all",
    "fail-show-all": "Show all {n}",
    "fail-collapse": "Collapse",
    "locate-hint": "Click to locate this file",
    "lossless": "Lossless",
    "advanced": "Advanced",
    "resize": "Resize",
    "resize-width": "W",
    "resize-height": "H",
    "resize-fit": "Fit",
    "resize-fill": "Fill",
    "resize-shrink": "Shrink only",
    "preserve-structure": "Preserve folder structure",
    "responsive": "Responsive 800w + 1200w",
    "copy-picture": "Copy <picture> HTML",
    "copy-picture-done": "Copied <picture> HTML for {n} image(s)",
    "copy-picture-none": "Nothing converted yet",
    "paste-failed": "Could not read the pasted image",
    "paste-added": "Pasted image added to the queue",
    "copy-failed": "Could not copy to clipboard",
    "remove-file": "Remove",
    "license.title": "License",
    "license.loading": "Checking…",
    "license.trialLeft": "Free trial — {days} day(s) left.",
    "license.trialChip": "Trial · {days}d",
    "license.expiredChip": "Not activated",
    "license.expired": "Your trial has ended. Browsing and previewing still work; converting needs a license.",
    "license.revokedNotice": "This licence has been revoked — usually after a refund or a payment dispute. Your licence status has been reset. Activate again below to continue, or write to hello@rocktier.com (with your order number) if you believe this is a mistake.",
    "license.licensed": "Licensed. Thank you.",
    "license.licensedFamily": "Licensed — family bundle. Every Rocktier app is unlocked.",
    "license.licensedNote": "This copy is activated. No further checks, and no network access.",
    "license.storeNote": "This copy came from the Microsoft Store, so the Store handles the license for it.",
    "license.masNote": "This copy came from the App Store. One-time purchase, no subscription; every Mac signed in with your Apple account unlocks saving and exporting.",
    "license.restore": "Restore purchase",
    "license.purchasing": "Opening the App Store…",
    "license.purchasePending": "Waiting for approval. Reopen this window after it is approved to unlock automatically.",
    "license.purchaseFailed": "The purchase did not complete. Please try again, or use \"Restore purchase\".",
    "license.notConfigured": "This build cannot activate a code yet — it carries no verification key. Please write to hello@rocktier.com.",
    "license.codeLabel": "Activation code",
    "license.codePlaceholder": "RKT-…",
    "license.activate": "Activate",
    "license.activating": "Activating…",
    "license.buy": "Buy — $4.99",
    "license.bundleNote": "Own all 9 Rocktier tools forever for $29.99 (one-time)",
    "license.close": "Close",
    "license.invalid": "That code was not accepted. Check it for a typo — the code is not case-sensitive.",
    "license.wrongProduct": "That code belongs to a different Rocktier app. Each app has its own code — or the family bundle, which unlocks all of them.",
    "license.refunded": "That code was refunded, so it no longer unlocks anything. If this is a mistake, write to hello@rocktier.com with your order number.",
    "license.offline": "Could not reach rocktier.com. Activating needs one connection; after that the app stays offline.",
    "license.deviceLimit": "This code has reached its device limit. Deactivate a device at rocktier.com/license, then try again.",
    "update.check": "Check for updates",
    "update.checking": "Checking…",
    "update.upToDate": "You're up to date",
    "update.available": "Version {v} is available",
    "update.failed": "Couldn't check for updates",
    "update.lastChecked": "Last checked {date}",
    "update.never": "Never",
    "update.download": "Get {v}",
    "update.privacyNote": "Only checks when you click — the app never checks on its own",
    "update.close": "Close",
    "update.openReleases": "Open releases",
    "update.openReleasesHint": "You can also open the releases page directly.",
    "license.whereToFind": "Your code was shown on the page right after payment, and is in the purchase email too.",
    "license.privacyNote": "Activating sends the code to rocktier.com once and stores the signed reply locally. Nothing else is sent.",
  },

  zh: {
    "subtitle": "图片转 WebP · 本地处理",
    "cmdk.placeholder": "输入命令…",
    "cmdk.empty": "没有匹配的命令",
    "cmdk.groupFile": "文件",
    "cmdk.groupView": "查看",
    "cmdk.groupApp": "应用",
    "cmdk.langToZh": "切换为中文",
    "cmdk.website": "Rocktier 官网",
    "cmdk.feedback": "发送反馈",
    "inspector": "检查器",
    "themeBtn": "主题",
    "langBtn": "语言",
    "theme-mode-light": "浅色",
    "theme-mode-dark": "深色",
    "dropzone-text": "拖拽图片到此处",
    "dropzone-hint": "或点击选择文件 · 支持 JPG / PNG / GIF / BMP / TIFF / WebP" + HEIC_HINT,
    "empty-hint": "拖入图片即可开始 · 输出 WebP 或 AVIF，本地处理不上传",
    "empty-pick": "选择图片…",
    "empty-sample": "用示例试一试",
    "file-count": "已选择 {n} 个文件",
    "clear": "清空",
    "output-quality": "输出质量",
    "small-file": "小文件",
    "q-balanced": "均衡",
    "high-quality": "高质量",
    "recursive": "递归子目录",
    "delete-source": "删除源文件",
    "output-dir": "输出目录",
    "same-dir": "与源文件同目录",
    "select": "选择",
    "naming-rule": "命名规则",
    "overwrite": "覆盖",
    "timestamp": "时间戳",
    "success": "成功",
    "skip": "跳过",
    "fail": "失败",
    "saved": "节省",
    "start-convert": "开始转换",
    "convert-n": "转换 {n} 张图片",
    "add-images": "添加图片",
    "confirm-recursive": "这个文件夹里还有子文件夹，要连里面的图片一起转换吗？",
    "mi-clear-all": "清空全部",
    "share-output": "共享转换结果…",
    "share-none": "还没有转换结果 —— 先转换再共享",
    "mi-include-subfolders": "包含子文件夹",
    "mi-remove-originals": "转换后删除原图",
    "mi-format-webp": "输出格式：WebP",
    "mi-format-avif": "输出格式：AVIF（不支持无损与动图）",
    "section-size": "尺寸",
    "section-batch": "本批",
    "section-images": "图片数",
    "section-source": "原始体积",
    /* 2026-10-30 状态栏 / 瓦片重构新增（与 en 块一一对应） */
    "statusbar-idle": "拖入图片即可开始 · 全程本机处理，不上传",
    "statusbar-ready": "已选择 {n} 个文件，就绪",
    "statusbar-converting": "正在转换 {done} / {total}…",
    "statusbar-final": "转换完成：{parts}",
    "statusbar-final-ok": "成功 {n} 张",
    "statusbar-final-elapsed": "耗时 {d}",
    "elapsed": "耗时",
    "open-out-dir": "打开输出目录",
    "statusbar-final-fail": "失败 {n} 张",
    "statusbar-final-skip": "跳过 {n} 张",
    "statusbar-final-saved": "共节省 {saved}",
    "statusbar-final-saved-pct": "共节省 {saved}（约 {pct}%）",
    "statusbar-output-dir": "存至 {dir}",
    "statusbar-local": "本机处理",
    "lossy": "有损",
    "avifLosslessNotice": "AVIF 不支持无损 \u2014 已切换为高质量 95，最接近的一档。",
    "badge-pending": "待转",
    "badge-skipped": "跳过",
    "summary-todo": "{n} 张待转换",
    "summary-done": "{n} 张已转换",
    "summary-skip": "{n} 张跳过",
    "summary-fail": "{n} 张失败",
    "quality-note": "「均衡」约等于质量 80。要像素级一致就打开「无损」。",
    "cancel-convert": "取消转换",
    "canceling": "正在取消…",
    "re-convert": "重新转换",
    "status-pending": "等待中",
    "status-converting": "转换中",
    "status-done": "完成",
    "status-skipped": "跳过",
    "status-failed": "失败",
    "converting_no_anim": "转换中（无动画支持）",
    "saved-bytes": "节省 {size}",
    "convert-failed": "启动转换失败",
    "large-file-warn": "{name} ({size}) 体积较大，转换可能占用较多内存",
    "batch-warn": "已添加 {n} 个文件，建议分批处理",
    "select-output-dir": "选择输出目录",
    "select-folder": "添加文件夹…",
    "folder-hint": "已跳过子文件夹。需要时从 \u22ef 菜单开启「包含子文件夹」。",
    "folder-tip": "扫描文件夹并添加其中的图片",
    "band-cap": "本轮已节省",
    "band-count": "{n} 个文件",
    "cmp-before": "之前",
    "cmp-after": "之后",
    "cmp-split": "之前 / 之后 分割线",
    "cmp-inline-hint": "拖动滑杆对比",
    "cmp-inline-close": "收起对比",
    "folder-files": "内含 {n} 个文件",
    "folder-files-failed": "内含 {n} 个文件 · {m} 个失败",
    "folder-empty": "内无可转换文件",
    "folder-recursion-off": "未开启递归，未展开",
    "folder-cancelled": "已取消，未展开",
    "folder-cancelled-partial": "已取消 · 已处理 {n} 个文件",
    "overwrite-warn": "同名 .webp 文件将被直接覆盖，不可恢复",
    "retry": "重试",
    "msg-converting": "转换为 WebP...",
    "msg-already-converting": "正在转换中。请等当前这批处理完。",
    "msg-saved": "已保存 {n} KB",
    "msg-grew": "变大到 {n} KB",
    "msg-skipped": "未更小，已跳过",
    "msg-skipped-bigger": "转出来更大，已跳过",
    "msg-skipped-same": "输出即源文件，已跳过",
    "msg-write-fail": "写入失败: {e}",
    "msg-delete-fail": "已转换，但删除源文件失败: {e}",
    "msg-encode-fail": "编码失败: {e}",
    "msg-open-fail": "无法打开图片: {e}",
    "msg-decode-fail": "解码失败: {e}",
    "msg-ext-mismatch": "此文件扩展名是 .{ext}，实际内容是 {actual} 格式。已按 {actual} 读取 —— 改名为 .{actual} 即可不再看到此提示。",
    "msg-too-large": "图片过大（{e}），超过 1.5 亿像素上限，已跳过",
    "msg-file-too-large": "文件过大（{e}），超过 100 MB 上限，已跳过",
    "msg-gif-fail": "动图 GIF 转换失败",
    "msg-format-fail": "图片格式无法识别：{e}",
    "msg-heic-unsupported": "HEIC/HEIF 只有 macOS 版支持。请先转成 JPEG，或在 Mac 上使用本应用。",
    "msg-heic-fail": "这个 HEIC 解不开：文件可能已损坏，或者根本不是 HEIC。",
    "unsupported-dropped": "已忽略 {n} 个不支持的文件",
    "confirm-close": "正在转换中，确定要退出吗？",
    "confirm-delete": "转换后将删除原始文件，此操作不可撤销。确定继续吗？",
    "confirm-disk-space": "目标磁盘仅剩 {free}，本批最多可能写入 {need}。仍要继续吗？",
    "unsupported-heic": "已忽略 {n} 个 HEIC 文件——暂不支持 HEIC/HEIF，请先导出为 JPG 再拖入",
    "retry-all": "重试全部失败",
    "export-failed": "导出失败清单…",
    "export-failed-note": "这些文件没有产出任何输出。报问题时请一并附上最后一列。",
    "export-failed-done": "失败清单已保存 —— 共 {n} 条。",
    "fail-toggle": "查看 {n} 个失败项",
    "fail-reason-unknown": "后端未返回原因",
    "fail-more": "另有 {n} 项，导出清单可看全部",
    "fail-show-all": "展开全部 {n} 项",
    "fail-collapse": "收起",
    "locate-hint": "点击定位到这个文件",
    "lossless": "无损",
    "advanced": "高级选项",
    "resize": "缩放",
    "resize-width": "宽",
    "resize-height": "高",
    "resize-fit": "等比",
    "resize-fill": "填充",
    "resize-shrink": "仅缩小",
    "preserve-structure": "保留目录结构",
    "responsive": "响应式 800w + 1200w",
    "copy-picture": "复制 <picture> HTML",
    "copy-picture-done": "已复制 {n} 张图片的 <picture> HTML",
    "copy-picture-none": "还没有转换结果",
    "paste-failed": "读取剪贴板图片失败",
    "paste-added": "已粘贴图片入队",
    "copy-failed": "复制到剪贴板失败",
    "remove-file": "移除",
    "license.title": "许可与激活",
    "license.loading": "正在检查…",
    "license.trialLeft": "免费试用中 —— 还剩 {days} 天。",
    "license.trialChip": "试用 · {days} 天",
    "license.expiredChip": "未激活",
    "license.expired": "试用已结束。浏览与预览仍可用；转换需要激活。",
    "license.revokedNotice": "该许可已被吊销 —— 通常是退款或支付争议导致。授权状态已重置。在下方重新激活即可继续使用；若你认为这是误判，请把订单号发到 hello@rocktier.com。",
    "license.licensed": "已激活。谢谢。",
    "license.licensedFamily": "已激活 —— 全家桶，所有 Rocktier 应用均已解锁。",
    "license.licensedNote": "此副本已激活。此后不再有任何校验，也不联网。",
    "license.storeNote": "此副本购自微软商店，许可由商店负责。",
    "license.masNote": "此副本购自 App Store。一次买断、无订阅；用你的 Apple 账户登录的每台 Mac 都会解锁保存与导出。",
    "license.restore": "恢复购买",
    "license.purchasing": "正在打开 App Store…",
    "license.purchasePending": "等待批准。批准后重新打开此窗口即可自动解锁。",
    "license.purchaseFailed": "购买未完成。请重试，或使用“恢复购买”。",
    "license.notConfigured": "此构建尚未配置验签公钥，暂时无法激活。请写信到 hello@rocktier.com。",
    "license.codeLabel": "激活码",
    "license.codePlaceholder": "RKT-…",
    "license.activate": "激活",
    "license.activating": "正在激活…",
    "license.buy": "购买 — $4.99",
    "license.bundleNote": "一次 $29.99，永久拥有全部 9 款 Rocktier 工具。",
    "license.close": "关闭",
    "license.invalid": "该激活码未被接受。请检查是否输错（不区分大小写）。",
    "license.wrongProduct": "这个激活码属于另一个 Rocktier 应用。每个应用各有自己的码，或者用全家桶（可解锁全部）。",
    "license.refunded": "这个激活码对应的购买已退款，因此不能再解锁。如属误判，请把订单号发到 hello@rocktier.com。",
    "license.offline": "连不上 rocktier.com。激活需要一次联网，之后便不再联网。",
    "license.deviceLimit": "这张激活码的设备数已达上限。请先到 rocktier.com/license 解绑一台设备，再重试。",
    "update.check": "检查更新",
    "update.checking": "正在检查…",
    "update.upToDate": "已是最新版本",
    "update.available": "有新版本 {v}",
    "update.failed": "检查失败，请稍后再试",
    "update.lastChecked": "上次检查：{date}",
    "update.never": "从未检查",
    "update.download": "获取 {v}",
    "update.privacyNote": "点击才会联网，应用不会自动检查",
    "update.close": "关闭",
    "update.openReleases": "打开发布页",
    "update.openReleasesHint": "也可以直接打开发布页查看。",
    "license.whereToFind": "付款后页面上会显示激活码，购买确认邮件里也有一份。",
    "license.privacyNote": "激活会把激活码发送到 rocktier.com 一次，并把签名回执保存在本机。除此之外不传输任何内容。",
    /* 2026-10-04 清掉 4 个死键。
     *
     * `failed` 在 zh 块内、其余 7 个语种都没有；`source`/`image`/`format` 的缩进是
     * 2 空格 —— 与 `zh:`/`ja:` 同级，也就是**漂在所有语言块之外**。
     * t() 的兜底链是 `langDict[key] || dict.en[key] || dict.zh[key] || key`，
     * 所以漂在外面的键取不到任何翻译，会把**键名本身**当文案显示出来。
     *
     * 而这 4 个键一次都没被引用过（t("failed") / t("source") / … 全为 0 处），
     * 属于纯粹的字典垃圾 —— 与其补齐 8 份翻译，不如直接删。
     * 顺带说明：family-check 的 i18n 对账此前 8 年如一日报「适配表未取到键」，
     * 从没真正比对过，所以这几个错位一直没被发现（见 tools/family-check.mjs
     * blockKeysFor 的转义陷阱注释）。 */
},
};

// ─── State ──────────────────────────────────────────────────────────

let currentLang = "en";

// ─── Public API ─────────────────────────────────────────────────────

/**
 * 系统语言 → 家族支持语种（en / zh）。
 *
 * 2026-11-07 用户拍板：界面语言跟随系统，工具栏不再放语言选择器
 * （Apple HIG：语言归系统管）。zh-* 一律落到简体 zh —— 繁体区
 * （zh-HK / zh-TW）暂用简体词条，将来补齐 zh-Hant 再分叉。
 * 按偏好顺序取第一个支持的语种：ja-JP, en-US → en；取不到 → 家族默认 en。
 *
 * 允许传数组是为了能零依赖验收；不传时读 navigator.languages。
 */
export function detectSystemLang(list) {
  const tags = Array.isArray(list)
    ? list
    : ((typeof navigator !== "undefined" && navigator.languages?.length)
      ? navigator.languages
      : [(typeof navigator !== "undefined" && navigator.language) || "en"]);
  for (const tag of tags) {
    if (typeof tag !== "string") continue;
    if (/^zh\b/i.test(tag)) return "zh";
    if (/^en\b/i.test(tag)) return "en";
  }
  return "en";
}

export function getLanguages() {
  return LANGUAGES;
}

export function initLang() {
  // 2026-11-19 起与 PDF 仓同构：固定英文默认（不嗅探系统语言），
  // 用户手动切换后持久化到 rocktier.pic2webp.lang；
  // 旧键 rocktier.lang 仅作读取回落（半年前的旧偏好不丢）。
  try {
    const saved = localStorage.getItem("rocktier.pic2webp.lang") || localStorage.getItem("rocktier.lang");
    if (saved === "en" || saved === "zh") currentLang = saved;
  } catch (e) { /* storage unavailable */ }
  applyLang();
}

export function getLang() { return currentLang; }

/** 保留给未来的显式覆盖入口（调试 / 偏好设置）；当前无 UI 调用方，
 *  且不再落盘 —— 免得又造出一个与系统语言打架的持久化状态。 */
export function setLang(code) {
  const codes = LANGUAGES.map((l) => l.code);
  if (codes.includes(code)) {
    currentLang = code;
    try { localStorage.setItem("rocktier.pic2webp.lang", code); } catch (e) { /* ignore */ }
    applyLang();
  }
}

export function toggleLang() {
  const codes = LANGUAGES.map((l) => l.code);
  const idx = codes.indexOf(currentLang);
  currentLang = codes[(idx + 1) % codes.length];
  applyLang();
  return currentLang;
}

export function t(key, params = {}) {
  const langDict = dict[currentLang] || dict.en;
  let str = langDict[key] || dict.en[key] || dict.zh[key] || key;
  for (const [k, v] of Object.entries(params)) {
    str = str.replace(new RegExp(`\\{${k}\\}`, "g"), v);
  }
  return str;
}

export function applyLang() {
  const langCode = currentLang === "zh" ? "zh-CN" : currentLang;
  document.documentElement.lang = langCode;
  document.querySelectorAll("[data-i18n]").forEach((el) => {
    const key = el.getAttribute("data-i18n");
    const paramsAttr = el.getAttribute("data-i18n-params");
    let params = {};
    if (paramsAttr) { try { params = JSON.parse(paramsAttr); } catch (_) {} }
    el.textContent = t(key, params);
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.getAttribute("data-i18n-placeholder"));
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    const label = t(el.getAttribute("data-i18n-aria"));
    el.setAttribute("aria-label", label);
    el.title = label;
  });
  window.dispatchEvent(new CustomEvent("lang-changed", { detail: currentLang }));
}

export function translateBackendMessage(message) {
  if (!message) return "";
  const patterns = [
    { regex: /^converting$/, key: "msg-converting" },
    { regex: /^converting_no_anim$/, key: "converting_no_anim" },
    { regex: /^skipped$/, key: "msg-skipped" },
    { regex: /^skipped_bigger$/, key: "msg-skipped-bigger" },
    { regex: /^skipped_same_file$/, key: "msg-skipped-same" },
    { regex: /^saved:(\d+)kb$/, key: "msg-saved", extract: (m) => ({ n: m[1] }) },
    { regex: /^grew:(\d+)kb$/, key: "msg-grew", extract: (m) => ({ n: m[1] }) },
    { regex: /^write_fail:(.+)$/, key: "msg-write-fail", extract: (m) => ({ e: m[1] }) },
    { regex: /^encode_fail:(.+)$/, key: "msg-encode-fail", extract: (m) => ({ e: m[1] }) },
    { regex: /^open_fail:(.+)$/, key: "msg-open-fail", extract: (m) => ({ e: m[1] }) },
    { regex: /^decode_fail:(.+)$/, key: "msg-decode-fail", extract: (m) => ({ e: m[1] }) },
    // 扩展名与实际内容不符（微信/网页「另存为」的典型产物：名为 .jpg 实为 PNG）。
    // 这类错误原先会漏出 `Illegal start bytes:8950` 这种十六进制，用户完全看不懂，
    // 也不知道「改个扩展名就能用」—— 所以给一条可操作的提示。
    { regex: /^ext_mismatch:([a-z]+):([a-z0-9]+)$/, key: "msg-ext-mismatch", extract: (m) => ({ actual: m[1], ext: m[2] }) },
    { regex: /^delete_fail:(.+)$/, key: "msg-delete-fail", extract: (m) => ({ e: m[1] }) },
    // 体积超限与像素超限是两道独立的闸，文案不能共用：共用时 `too_large:120MB`
    // 会渲染成「尺寸过大（120MB）」，量纲对不上（见 lib.rs MAX_PIXELS 注释）。
    { regex: /^file_too_large:(.+)$/, key: "msg-file-too-large", extract: (m) => ({ e: m[1] }) },
    { regex: /^too_large:(.+)$/, key: "msg-too-large", extract: (m) => ({ e: m[1] }) },
    { regex: /^gif_convert_fail$/, key: "msg-gif-fail" },
    { regex: /^format_fail:(.+)$/, key: "msg-format-fail", extract: (m) => ({ e: m[1] }) },
    // HEIC 只在 macOS 上解得了。Windows 上万一有文件绕过了面板过滤（拖放、
    // 命令行、文件关联），给一条说清楚「为什么不行、怎么办」的提示，
    // 而不是把 heic_unsupported_platform 这个内部码甩到用户脸上。
    { regex: /^heic_unsupported_platform$/, key: "msg-heic-unsupported" },
    { regex: /^(heic_decode_fail|heic_open_fail)$/, key: "msg-heic-fail" },
    // 转换互斥锁被占用（lib.rs convert 入口）。正常点不到 —— 前端按钮已禁用 ——
    // 属防御路径，但防御路径也要说人话：重复点击时用户看到的是「已在转换」，
    // 而不是 ERR_ALREADY_CONVERTING 这种内部码。
    { regex: /^ERR_ALREADY_CONVERTING$/, key: "msg-already-converting" },
  ];
  for (const p of patterns) {
    const m = message.match(p.regex);
    if (m) return t(p.key, p.extract ? p.extract(m) : {});
  }
  return message;
}