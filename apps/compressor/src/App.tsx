import { lookup, type Lang } from "./i18n";
import { PROFILE_I18N } from "./i18n-strings";
import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { LicenseDialog } from "./components/LicenseDialog";
import { nextLampState, BREATH_DONE_MS } from "./family-core";
import type { BreathLampState } from "./family-core";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { InfoTip } from "./components/InfoTip";
import { UpdateDialog } from "./components/UpdateDialog";
import { isMacOS } from "./utils/platform";
import { useTheme } from "./hooks/useTheme";
import { localizeError } from "./services/errorText";
import {
  licenseStatus,
  onLicenseExpired,
  isLicenseExpiredError,
  revalidateLicence,
  type LicenseInfo,
} from "./services/license";
import { checkForUpdates, currentVersion, type UpdateResult, type UpdateState } from "./services/updates";

type Profile = { name: string; label: string; description: string; quality: string };
type CompressResult = {
  inputPath: string;
  outputPath: string;
  originalSize: number;
  compressedSize: number;
  ratio: number;
  format: string;
  error?: string;
  note?: string;
  /** 漏斗 A：未授权时产物只在缓存里，等用户点「保存」。 */
  preview?: boolean;
  /** 引擎剥离的敏感元数据类别（脱敏标签，不含路径/值）。 */
  metadataStripped?: string[];
};

// Preset target sizes (decimal KB/MB, matching real web/gov/mail/chat limits). 0 = off.
const TARGETS: { value: number; label: string; hintZh?: string; hintEn?: string }[] = [
  { value: 0, label: "Off" },
  { value: 300_000, label: "300 KB", hintZh: "网页首屏 / 博客配图", hintEn: "Web Hero / Blog" },
  { value: 500_000, label: "500 KB", hintZh: "签证 / 网申 / 证件照", hintEn: "Visa / Gov upload" },
  { value: 1_000_000, label: "1 MB" },
  { value: 2_000_000, label: "2 MB", hintZh: "邮件附件常用上限", hintEn: "Email attachment" },
  { value: 5_000_000, label: "5 MB" },
  { value: 10_000_000, label: "10 MB", hintZh: "聊天 / Slack 传图", hintEn: "Chat / Slack" },
  { value: 25_000_000, label: "25 MB" },
];

// 图片是唯一会重编码、也是唯一读目标大小的输入；质量档对 PDF（pdfcpu v0.16 无
// 质量参数）与 legacy .xls（走 unsupported 分支）无效，其余格式一律保留。
const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".tif", ".tiff"]);
const QUALITY_IGNORED_EXTS = new Set([".pdf", ".xls", ".xlt"]);
const extOf = (name: string) => name.slice(name.lastIndexOf(".")).toLowerCase();
type FileItem = {
  path: string;
  name: string;
  size?: number;
  status: "pending" | "done" | "error";
  result?: CompressResult;
  error?: string;
};

const SUPPORTED_EXT = [
  ".pdf", ".docx", ".docm", ".xlsx", ".xlsm", ".pptx", ".pptm",
  ".jpg", ".jpeg", ".png", ".tif", ".tiff",
];

/** 一次批量跑完之后的账：只服务「结果总览」那一块，不参与行状态。 */
type RunSummary = {
  /** 这一轮真正处理完的文件数（成功，含「已是最优」）；失败数单独给。 */
  done: number;
  failed: number;
  /** 原始总量 / 输出总量，单位字节。只统计真产出了输出的文件 ——
      把「已是最优」（无 outputPath）算进去会让百分比偏乐观。 */
  orig: number;
  comp: number;
  /** 这一轮的实际耗时（毫秒）。 */
  ms: number;
  /** 输出目录；全是「已是最优」时为 null（没有产物可打开）。 */
  dir: string | null;
};

function fmtBytes(n: number): string {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return (n / Math.pow(1024, i)).toFixed(i ? 1 : 0) + " " + u[i];
}

function basename(p: string): string {
  return p.split(/[/\\]/).pop() || p;
}

/** 输出目录：压缩产物一律落在原文件旁边，所以任取一个输出路径的父目录即可。
 *  自己切而不引 node:path —— 前端跑在 webview 里，没有 node 内置模块。 */
function dirnameOf(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : p;
}

function isSupported(p: string): boolean {
  const lower = p.toLowerCase();
  return SUPPORTED_EXT.some((e) => lower.endsWith(e));
}

// The engine's get_profiles() returns fixed bilingual strings ("默认 / Default")
// — fine for CLI humans, wrong for a UI that switches language. The frontend
// owns i18n: map profile name → [label, description] per language, falling
// back to whatever the engine sent for unknown profiles.
/* 压缩档位文案。键用**英文原文**（跨语言稳定的标识）。
   原本是 `{ zh: [名, 描述], en: [名, 描述] }` 的双语内联结构 ——
   8 门语言放不进去。改为从 i18n-strings 的查表取，
   由 scripts/gen-i18n.mjs 生成译文。 */


/** 拖放区图标：几何线条内联 SVG，随主题变色（家族图标规范 §8）。
 *  原为 48px 文字字符 "↓"，在 Windows 上字形不可控且无 aria 语义。 */
function DropzoneGlyph() {
  return (
    <svg
      className="dropzone-icon"
      width="44"
      height="44"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.25"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 3v11" />
      <path d="M8 10.5 12 14.5 16 10.5" />
      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}
/** 打包时写死，与 tag 同源 —— 不会出现系统里装着新版本而代码里写着旧版本的错位。 */
const APP_VERSION = currentVersion();

let reviewRequested = false;
function requestReviewOnce() {
  if (reviewRequested) return;
  reviewRequested = true;
  invoke("request_app_review").catch(() => { reviewRequested = false; });
}

export default function App() {
  const [lang, setLang] = useState<Lang>(() => {
    // 2026-11-18 起与 PDF 仓同构：每应用命名空间 rocktier.compressor.lang；
    // 旧键 rocktier.lang 仅作读取回落，一次迁移后不再使用。
    const saved =
      localStorage.getItem("rocktier.compressor.lang") ?? localStorage.getItem("rocktier.lang");
    return saved === "zh" || saved === "en" ? (saved as Lang) : "en"; // 家族规范：默认英文，不跟随系统
  });
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profile, setProfile] = useState<string>(() => localStorage.getItem("rocktier.profile") || "default");
  const [quality, setQuality] = useState<"low" | "medium" | "high">(
    () => (localStorage.getItem("rocktier.quality") as "low" | "medium" | "high") || "medium",
  );
  const [target, setTarget] = useState<number>(() => Number(localStorage.getItem("rocktier.target") || 0));
  // 元数据保留默认关闭：家族的隐私底线是「压缩顺手去元数据」，打开是例外。
  const [keepMetadata, setKeepMetadata] = useState(
    () => localStorage.getItem("rocktier.compressor.keepMetadata") === "1",
  );
  const [files, setFiles] = useState<FileItem[]>([]);
  const [busy, setBusy] = useState(false);
  /* 抬头呼吸灯三档：批量跑起来快呼吸，跑完那一拍常亮 3s 再回空闲（规范 v2 §5.1）。
     迁移逻辑在共享层 nextLampState，本文件只管定时器。 */
  const [lamp, setLamp] = useState<BreathLampState>("idle");
  useEffect(() => {
    setLamp((p) => nextLampState(p, busy));
    if (busy) return;
    const id = setTimeout(() => setLamp((s) => (s === "done" ? "idle" : s)), BREATH_DONE_MS);
    return () => clearTimeout(id);
  }, [busy]);
  /* 正在处理的那一行：左上角那枚呼吸灯已上移到顶栏并全屏唯一，
     这里只记路径，供行内文案与「定位」按钮使用。 */
  const [currentPath, setCurrentPath] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  /* 上一轮批量跑完的总览（体积对比 + 耗时 + 输出目录）。
     为什么要单独记一份而不从 files 现算：耗时和「这一轮跑了多少」都只属于
     一次运行，混在行数据里会让「重试失败项」把上一轮的耗时算进新的一轮。
     换一批文件（addPaths / 清空）时清掉 —— 屏上的文件和屏上的总览必须是同一批。 */
  const [runSummary, setRunSummary] = useState<RunSummary | null>(null);

  // Stage 330 task 3: Before/After comparison for a single image result.
  // Kept local to App.tsx (the app's only comparison entry) instead of a new
  // component file to avoid touching other task areas.
  const [compareSrc, setCompareSrc] = useState<string | null>(null);
  const [compareSrcUrl, setCompareSrcUrl] = useState<string | null>(null);
  const [compareOut, setCompareOut] = useState<string | null>(null);
  const [compareOutUrl, setCompareOutUrl] = useState<string | null>(null);
  const [compareSplit, setCompareSplit] = useState(50);

  /* §二-2 ②：对比先行内展开，模态降级成「放大查看」—— 弹层会盖住列表，
     而用户是在逐行核对时才想看的。位图按 900px 取（模态才用 1600），
     一次只展开一行，不批量解码。请求用 token 对齐，切行后旧回执不落盘。 */
  const [expandPath, setExpandPath] = useState<string | null>(null);
  const [expandSplit, setExpandSplit] = useState(50);
  const [expandUrls, setExpandUrls] = useState<{ src: string | null; out: string | null }>({
    src: null,
    out: null,
  });
  const cmpReq = useRef(0);
  const toggleRowCompare = useCallback((srcPath: string, outPath: string) => {
    if (expandPath === srcPath) {
      setExpandPath(null);
      return;
    }
    const token = ++cmpReq.current;
    setExpandPath(srcPath);
    setExpandSplit(50);
    setExpandUrls({ src: null, out: null });
    void Promise.all([
      invoke<string>("generate_thumbnail", { path: srcPath, size: 900 }).catch(() => null),
      invoke<string>("generate_thumbnail", { path: outPath, size: 900 }).catch(() => null),
    ]).then(([src, out]) => {
      if (cmpReq.current === token) setExpandUrls({ src, out });
    });
  }, [expandPath]);

  const openCompare = useCallback((srcPath: string, outPath: string) => {
    setCompareSrc(srcPath);
    setCompareSrcUrl(null);
    setCompareOut(outPath);
    setCompareSplit(50);
  }, []);
  const closeCompare = useCallback(() => {
    setCompareSrc(null);
    setCompareOut(null);
  }, []);

  useEffect(() => {
    if (!compareSrc) return;
    let cancelled = false;
    invoke<string>("generate_thumbnail", { path: compareSrc, size: 1600 })
      .then((url) => { if (!cancelled) setCompareSrcUrl(url); })
      .catch(() => { if (!cancelled) setCompareSrcUrl(null); });
    return () => { cancelled = true; };
  }, [compareSrc]);

  useEffect(() => {
    if (!compareOut) return;
    let cancelled = false;
    invoke<string>("generate_thumbnail", { path: compareOut, size: 1600 })
      .then((url) => { if (!cancelled) setCompareOutUrl(url); })
      .catch(() => { if (!cancelled) setCompareOutUrl(null); });
    return () => { cancelled = true; };
  }, [compareOut]);
  const [dragOver, setDragOver] = useState(false);
  // 授权（家族 L6）：状态记账 + 对话框开关。null = 尚未取到（或浏览器 dev）。
  const [license, setLicense] = useState<LicenseInfo | null>(null);
  const [licenseOpen, setLicenseOpen] = useState(false);
  /* B1：吊销复检判定 revoked 时置位，激活框顶部显示「许可已被吊销」专属通告 ——
     回执已清、info 与试用到期无从区分，verdict 是唯一可靠的传递点。 */
  const [licenseRevoked, setLicenseRevoked] = useState(false);

  // Refs that always hold the latest values, so the once-registered menu /
  // event listeners and the per-file compress loop never read stale state.
  const langRef = useRef<Lang>(lang);
  const filesRef = useRef<FileItem[]>(files);
  const profileRef = useRef(profile);
  const qualityRef = useRef(quality);
  const busyRef = useRef(false);
  const cancelRef = useRef(false);
  const targetRef = useRef(target);
  const keepMetadataRef = useRef(keepMetadata);
  langRef.current = lang;
  filesRef.current = files;
  profileRef.current = profile;
  qualityRef.current = quality;
  targetRef.current = target;
  keepMetadataRef.current = keepMetadata;

  /* 8 门语言查表（见 i18n.ts）。签名不变，所以 42 个调用点无需改动。
   *
   * zh 走调用点内联的第一个参数，不查表：STRINGS 只收 6 门非中英语言
   * （gen-i18n.mjs 的 LANGS），而 zh 文案在 42 个调用点里本来就写着 ——
   * 再生成一份 zh 字典只会造出第二个真源，两处迟早漂移。
   * 此前写成 `(_zh, en) => lookup(lang, en)`，`_zh` 被整个忽略，
   * 于是中文用户永远看到英文（STRINGS.zh 不存在 → 回落英文原文）。 */
  const t = (zh: string, en: string) =>
    langRef.current === "zh" ? zh : lookup(langRef.current as Lang, en);
  // 结果行「显示输出文件」按钮：文件管理器名称随平台（评审罪状 #9，
  // 曾写死「在访达中显示 / Show in Finder」，Windows 用户看到 macOS 术语）。
  const revealLabel = isMacOS()
    ? t("在访达中显示", "Show in Finder")
    : t("在文件资源管理器中显示", "Show in File Explorer");
  // 主题：light ⇄ dark 两态（2026-11-15 用户令：全家族取消「跟随系统」）。label 走 t() 所以要等 lang 定下来。
  const { mode: themeMode, cycleTheme } = useTheme();
  const themeLabel =
    themeMode === "light" ? t("浅色", "Light") : t("深色", "Dark");

  // ── License（家族 L6）：读一次试用状态；写操作被拦时由 Rust 发 license-expired
  //    事件（命令层统一发，界面不用在每个 catch 里各判一次），这里弹激活对话框并
  //    刷新状态。前端另有兜底：invoke 错误串含 LICENSE_EXPIRED 也开对话框。──
  const refreshLicense = useCallback(() => {
    licenseStatus()
      .then(setLicense)
      .catch(() => setLicense(null));
  }, []);

  const openLicense = useCallback(() => {
    setLicenseOpen(true);
    refreshLicense();
  }, [refreshLicense]);

  /* 更新检查。状态只由用户点击推进 —— 没有任何 effect 会自动跑它，
     这是「除非你要求，应用不会联网」这条承诺的落点。 */
  const [updateState, setUpdateState] = useState<UpdateState>("idle");
  const [updateResult, setUpdateResult] = useState<UpdateResult | null>(null);
  /* 结果框的开合。只由菜单「检查更新…」打开 —— 右下角常驻入口已移除
     （fixed 漏 right 会盖住底部内容，v0.1.10 实测），见 UpdateDialog 头注。 */
  const [updateOpen, setUpdateOpen] = useState(false);
  const updateChecking = useRef(false);

  /* 应用内确认框（规范 v2 §7：禁止 window.confirm）。Promise 化的 askConfirm
     保留原先 `const ok = await …` 的调用形态，弹框视觉复用 UpdateDialog。 */
  const [confirmReq, setConfirmReq] = useState<{
    message: string;
    confirmLabel: string;
    danger: boolean;
    resolve: (ok: boolean) => void;
  } | null>(null);
  const askConfirm = useCallback(
    (message: string, confirmLabel: string, danger: boolean) =>
      new Promise<boolean>((resolve) => setConfirmReq({ message, confirmLabel, danger, resolve })),
    []
  );
  const settleConfirm = useCallback((ok: boolean) => {
    setConfirmReq((req) => {
      req?.resolve(ok);
      return null;
    });
  }, []);

  /* 把「保留元数据」当成一次隐私出口，不是普通开关：打开前确认一次。
     GPS 位置、相机型号、拍摄时间、缩略图会跟着图片一起发出去 —— 这正是
     「压缩顺手去元数据」默认项要挡住的东西，所以取消即维持「移除」。
     已开启时再点不重复盘问。 */
  const enableKeepMetadata = async () => {
    const ok = await askConfirm(
      t(
        "保留元数据会把 GPS 位置、相机型号、拍摄时间和缩略图一起留在压缩后的图片里，图片分享出去时这些信息也跟着走。确定保留？",
        "Keeping metadata leaves GPS location, camera model, capture time and the thumbnail inside the compressed image, and they travel with it whenever you share the file. Keep anyway?",
      ),
      t("仍然保留", "Keep anyway"),
      false,
    );
    if (ok) setKeepMetadata(true);
  };

  /* 检查更新。**只有这里会触发联网检查** —— 右下角入口与帮助菜单共用。
     用 ref 而非 state 判重：连点两次不该发出两个请求。 */
  const runUpdateCheck = useCallback(async () => {
    if (updateChecking.current) return;
    updateChecking.current = true;
    setUpdateState("checking");
    try {
      const result = await checkForUpdates();
      setUpdateResult(result);
      setUpdateState(result.hasUpdate ? "available" : "uptodate");
      /* 顺带吊销复检：同一次点击、同一承诺（只在点击时联网）。revoked → 清回执，
         授权状态回到未激活并弹激活对话框。 */
      const verdict = await revalidateLicence();
      if (verdict === "revoked") {
        setLicenseRevoked(true);
        refreshLicense();
        setLicenseOpen(true);
      }
    } catch {
      setUpdateState("failed");
    } finally {
      updateChecking.current = false;
    }
  }, []);

  useEffect(() => {
    refreshLicense();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void onLicenseExpired(() => {
      setLicenseOpen(true);
      refreshLicense();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refreshLicense]);

  const addFile = (p: string) => {
    setFiles((prev) => {
      if (prev.some((f) => f.path === p)) return prev;
      return [...prev, { path: p, name: basename(p), status: "pending" }];
    });
    /* 列表进来了新东西，上一轮的总览就不再描述屏上这一批了 ——
       「省了 68%」配着一批还没跑的文件，是这张卡片最坏的读法。 */
    setRunSummary(null);
    // Input sizes up front: know what you are shrinking before you run.
    invoke<number>("file_size", { path: p })
      .then((sz) => setFiles((prev) => prev.map((f) => (f.path === p ? { ...f, size: sz } : f))))
      .catch(() => {});
  };

  const addPaths = async (paths: string[]) => {
    // 2026-10-24 用户报障：拖入 .xls「无反应」。旧逻辑对不支持的文件静默
    // 忽略（不进列表、无提示），用户完全看不出发生了什么。改为收集被跳过的
    // 路径，最后给一条明确的状态栏提示：跳过了什么、支持哪些格式、旧版 .xls
    // 该怎么办（另存为 .xlsx）——「不要静默丢失用户的拖放」的完整版是
    // 既收下能收的，也说清楚没收的。
    const skipped: string[] = [];
    for (const p of paths) {
      if (isSupported(p)) {
        addFile(p);
        continue;
      }
      // No matching extension — it may be a dropped folder: walk it instead
      // of silently dropping it (first principles: never lose a user's drop).
      let added = 0;
      try {
        const list = await invoke<string[]>("list_files", { dir: p });
        for (const f of list) {
          if (isSupported(f)) {
            addFile(f);
            added++;
          }
        }
      } catch {
        /* neither a supported file nor a readable folder */
      }
      if (added === 0) skipped.push(p);
    }
    if (skipped.length > 0) {
      const shown = skipped.slice(0, 3).map(basename).join(t("、", ", "));
      const more = skipped.length > 3 ? t(`等共 ${skipped.length} 个`, `…and ${skipped.length} in total`) : "";
      const hasXls = skipped.some((p) => p.toLowerCase().endsWith(".xls"));
      setStatus(
        t(
          `已跳过 ${skipped.length} 个不支持的文件：${shown}${more}。支持 PDF / Word / Excel(.xlsx) / PowerPoint / 图片${hasXls ? "；.xls 是旧版格式，请先在 Excel 或 WPS 中另存为 .xlsx" : ""}`,
          `Skipped ${skipped.length} unsupported file${skipped.length === 1 ? "" : "s"}: ${shown}${more}. Supported: PDF / Word / Excel (.xlsx) / PowerPoint / images${hasXls ? ". Legacy .xls must be saved as .xlsx first" : ""}`,
        ),
      );
    }
  };

  const removeFile = (path: string) => {
    // 压缩进行中不摘行：行集合是循环外的快照，摘掉后引擎仍会写出该文件。
    if (busyRef.current) return;
    setFiles((prev) => prev.filter((f) => f.path !== path));
    // 同上：摘掉一行，上一轮的账就对不上屏上这批了。
    setRunSummary(null);
  };

  const openAdd = async () => {
    const sel = await open({
      multiple: true,
      filters: [{ name: t("文档与图片", "Documents & Images"), extensions: ["pdf", "docx", "docm", "xlsx", "xlsm", "pptx", "pptm", "jpg", "jpeg", "png", "tif", "tiff"] }],
    });
    if (sel) addPaths(Array.isArray(sel) ? sel : [sel]);
  };

  const openAddFolder = async () => {
    const dir = await open({ directory: true });
    if (typeof dir === "string") {
      try {
        const list = await invoke<string[]>("list_files", { dir });
        addPaths(list);
      } catch (e) {
        setStatus(localizeError(String(e), langRef.current === "zh"));
      }
    }
  };

  // Per-file compress loop driven from the frontend: real progress (current
  // file + N/M) and a working cancel, without any Rust-side threading.
  //
  // overrideFiles 只给「重试失败项」用：那条路径刚 setFiles 重置状态，
  // 而 filesRef 要等下一次渲染才跟上，直接读 ref 会把刚清掉的 error 又跑一遍。
  const compress = async (overrideFiles?: FileItem[]) => {
    if (busyRef.current) return;
    const pending = (overrideFiles ?? filesRef.current).filter((f) => f.status !== "done");
    if (pending.length === 0) {
      setStatus(t("没有待压缩文件", "No files to compress"));
      return;
    }
    // 进度位在冲突确认之前就占住：双击不能启动第二轮回写同一输出文件。
    busyRef.current = true;
    // 引擎用 os.Create 直接写输出（base_compressed.ext），会静默覆盖已有文件。
    // 开始前先问一次：列出冲突输出，用户确认才继续（P0 覆盖确认）。
    try {
      const conflicts = await invoke<string[]>("check_output_conflicts", {
        paths: pending.map((f) => f.path),
      });
      if (conflicts.length > 0) {
        const shown = conflicts
          .slice(0, 5)
          .map((c) => basename(c))
          .join("\n");
        const more = conflicts.length > 5
          ? t(`\n…等共 ${conflicts.length} 个文件`, `\n…and ${conflicts.length} files in total`)
          : "";
        const ok = await askConfirm(
          t(
            `以下输出文件已存在，继续将覆盖：\n\n${shown}${more}`,
            `These output files already exist and will be overwritten:\n\n${shown}${more}`
          ),
          t("覆盖", "Overwrite"),
          true
        );
        if (!ok) {
          busyRef.current = false;
          return;
        }
      }
    } catch {
      /* conflict check is advisory — never block compression on it */
    }
    cancelRef.current = false;
    setBusy(true);
    /* 新一轮一起跑，上一轮的总览就该让位：它描述的是旧的一批，
       在新一批跑到一半时继续挂在右栏上等于给了个错数。 */
    setRunSummary(null);
    /* 计时从真正开跑那一刻起，不含前面的冲突确认与文件扫描 —— 用户按的是
       「开始压缩」，把等待他自己点确认的时间算进去会让耗时不实。 */
    const startedAt = performance.now();
    /* 这一轮的输出目录：取第一个真产出了输出的文件所在目录。
       压缩产物一律落在原文件旁边，任取一个就代表了这一批的落点。 */
    let outDir: string | null = null;
    let ok = 0;
    let fail = 0;
    let orig = 0;
    let comp = 0;
    let skipped = 0;
    // 实际产出了压缩文件的个数（「已是最优」计 ok 但无 outputPath，
    // 不算 produced）——决定要不要在完成语里提示「原文件还在」。
    let produced = 0;
    for (let i = 0; i < pending.length; i++) {
      if (cancelRef.current) {
        skipped = pending.length - i;
        break;
      }
      const f = pending[i];
      setCurrentPath(f.path);
      setStatus(t(`压缩中 (${i + 1}/${pending.length})：`, `Compressing (${i + 1}/${pending.length}): `) + f.name);
      try {
        const r = await invoke<CompressResult>("compress_file", {
          path: f.path,
          profile: profileRef.current,
          quality: qualityRef.current,
          target_bytes:
            IMAGE_EXTS.has(extOf(f.name)) && targetRef.current > 0 ? targetRef.current : undefined,
          keep_metadata: keepMetadataRef.current || undefined,
        });
        setFiles((prev) =>
          prev.map((x) =>
            x.path === f.path
              ? {
                  ...x,
                  status: r.error ? "error" : "done",
                  result: r,
                  // 行内错误同样过映射：Rust 的 LICENSE_EXPIRED 是机器码，
                  // 直接塞进文件行 = 中文界面里大写英文（阶段 344 P2-5）。
                  error: r.error ? localizeError(r.error, langRef.current === "zh") : undefined,
                }
              : x,
          ),
        );
        if (r.error) fail++;
        else {
          ok++;
          if (r.outputPath) {
            produced++;
            if (!outDir) outDir = dirnameOf(r.outputPath);
          }
          orig += r.originalSize;
          comp += r.compressedSize;
        }
      } catch (e) {
        fail++;
        setFiles((prev) =>
          prev.map((x) =>
            x.path === f.path
              ? { ...x, status: "error", error: localizeError(String(e), langRef.current === "zh") }
              : x,
          ),
        );
        // 双保险（家族 L6）：事件链已弹对话框（license-expired）；这里兜错误串，
        // 防事件丢失时该文件只留一个裸失败标记。
        if (isLicenseExpiredError(e)) openLicense();
      }
      setCurrentPath(null);
    }
    let msg: string;
    // 取消发生在最后一个文件上时 skipped 为 0，也要如实说「已取消」。
    if (cancelRef.current || skipped > 0) {
      msg = t(`已取消（完成 ${ok}，跳过 ${skipped}）`, `Cancelled (${ok} done, ${skipped} skipped)`);
      // 取消最怕的是「留下写坏的半个文件」。引擎每写完一个才动下一个，
      // 跳过的那批连输出文件都没创建 —— 说清楚用户才敢放心收拾战场。
      if (skipped > 0) {
        msg += t(
          "，跳过的文件未生成任何输出",
          " — skipped files produced no output",
        );
      }
    } else if (fail === 0) {
      msg = t(`完成：${ok} 个文件`, `Done: ${ok} file${ok === 1 ? "" : "s"}`);
    } else {
      msg = t(`完成：${ok} 成功，${fail} 失败`, `Done: ${ok} ok, ${fail} failed`);
    }
    if (orig > comp) {
      msg += t(
        `，共节省 ${fmtBytes(orig - comp)}（省 ${(100 - (comp / orig) * 100).toFixed(0)}%）`,
        ` · saved ${fmtBytes(orig - comp)} (${(100 - (comp / orig) * 100).toFixed(0)}% off)`,
      );
    }
    // 2026-10-24 用户要求：压缩从不覆盖原文件（输出是旁边新生成的
    // *_compressed 文件），完成后必须明示「原文件还在，可手动删除」——
    // 否则用户面对一原一压两个文件不知道该留哪个，甚至以为原文件被
    // 替换掉了。仅在确实产出了压缩文件时提示：全部「已是最优」时没有
    // 新文件可对照，劝人删原文件会是坏建议。
    if (produced > 0) {
      msg += t(
        "。原文件仍保留在原位置，如不需要可手动删除",
        ". Originals are left in place; delete them manually if you no longer need them",
      );
    }
    setStatus(msg);
    if (ok > 0 && orig > comp && (orig - comp) * 100 >= orig * 50) {
      requestReviewOnce();
    }
    /* 总览只在「真跑过东西」时留下：取消到 0 个完成、或全都没待办的
       早退分支不会走到这里，所以不需要额外的空判。 */
    setRunSummary({
      done: ok,
      failed: fail,
      orig: produced > 0 ? orig : 0,
      comp: produced > 0 ? comp : 0,
      ms: performance.now() - startedAt,
      dir: outDir,
    });
    busyRef.current = false;
    setBusy(false);
  };

  /**
   * 只重跑失败项，已完成的不动。
   *
   * 为什么需要独立入口：compress() 的 pending 判据是 `status !== "done"`，
   * 所以失败项本来就会被再点「开始压缩」带上 —— 但那会连同所有排队项一起跑，
   * 用户拿不准会不会把已经压好的 300 个再压一遍（不会，但界面没告诉他）。
   * 一个明确写着「重试 3 个失败项」的按钮，比让用户猜安全。
   *
   * 重置 error / result 两个字段：不重置 result 的话，右栏「已节省」会把
   * 上一轮失败的残留算进去。
   */
  const retryFailed = () => {
    if (busyRef.current) return;
    const current = filesRef.current;
    const failed = current.filter((f) => f.status === "error");
    if (failed.length === 0) return;
    const reset = current.map((f) =>
      f.status === "error" ? { ...f, status: "pending" as const, error: undefined, result: undefined } : f,
    );
    setFiles(reset);
    // 传 reset 而不是等 setFiles 生效：filesRef 要下一次渲染才更新。
    void compress(reset);
  };

  /** 单行重试：只重跑这一行，不动别的完成项和失败项。
   *  一张 500 个文件的批次里坏了一个，用户不该为了它去重跑剩下的 3 个失败项。 */
  const retryOne = (path: string) => {
    if (busyRef.current) return;
    const current = filesRef.current;
    const one = current.find((f) => f.path === path);
    if (!one) return;
    const reset = { ...one, status: "pending" as const, error: undefined, result: undefined };
    setFiles(current.map((f) => (f.path === path ? reset : f)));
    void compress([reset]);
  };

  /** 漏斗 A：把预览产物保存到用户目录；授权闸门在这时拦截。 */
  const savePreview = async (f: FileItem) => {
    const previewPath = f.result?.outputPath;
    if (!previewPath) return;
    try {
      const dest = await invoke<string>("save_preview", {
        previewPath,
        originalPath: f.path,
      });
      setFiles((prev) =>
        prev.map((x) =>
          x.path === f.path && x.result
            ? { ...x, result: { ...x.result, outputPath: dest, preview: false } }
            : x,
        ),
      );
      setStatus(t("已保存：", "Saved: ") + basename(dest));
    } catch (e) {
      if (isLicenseExpiredError(e)) {
        openLicense();
        return;
      }
      setFiles((prev) =>
        prev.map((x) =>
          x.path === f.path
            ? { ...x, status: "error" as const, error: localizeError(String(e), langRef.current === "zh") }
            : x,
        ),
      );
    }
  };

  // One-time wiring: frontend readiness, menu, cold-start file, drag-drop, close guard.
  useEffect(() => {
    const un: UnlistenFn[] = [];
    const setup = async () => {
      await invoke("mark_ready"); // close-guard gate: tell Rust the UI is live
      await invoke("build_menu", { lang: langRef.current });
      try {
        const p = await invoke<Profile[]>("get_profiles");
        setProfiles(p);
        // Restore saved settings only if they still exist; otherwise default.
        if (p.length && !p.some((x) => x.name === profileRef.current)) {
          const def = p.find((x) => x.name === "default") || p[0];
          setProfile(def.name);
          setQuality((def.quality as "low" | "medium" | "high") || "medium");
        }
      } catch { /* profiles optional */ }
      try {
        const ini = await invoke<string | null>("initial_file");
        if (ini) addPaths([ini]);
      } catch { /* no initial file */ }

      un.push(
        await listen<string>("menu-action", (e) => {
          const id = e.payload;
          if (id === "add") openAdd();
          else if (id === "add-folder") openAddFolder();
          else if (id === "compress") compress();
          else if (id === "license") openLicense();
          else if (id === "check-updates") { setUpdateOpen(true); void runUpdateCheck(); }
          else if (id === "website") invoke("open_url", { url: "https://rocktier.com" });
          else if (id === "support") invoke("open_url", { url: "https://rocktier.com/support" });
          // 此前菜单项被创建但前端无分支 → 点了完全无反应（家族审查发现）。
          else if (id === "feedback") invoke("open_url", { url: "mailto:hello@rocktier.com?subject=Rocktier%20Compressor%20Feedback" });
        }),
      );
      un.push(await listen<string>("opened-file", (e) => addPaths([e.payload])));
      un.push(
        await listen<{ paths: string[] }>("tauri://drag-drop", (e) => {
          setDragOver(false);
          addPaths(e.payload.paths);
        }),
      );
      // P0-16 残留：drop 只在松手时触发，拖进来时没有任何反馈。enter/leave
      // 切换 dropzone 高亮，让「可以松手了」看得见。
      un.push(await listen("tauri://drag-enter", () => setDragOver(true)));
      un.push(await listen("tauri://drag-leave", () => setDragOver(false)));
      un.push(
        await listen("app-close-requested", async () => {
          const proceed = () => invoke("force_close");
          if (busyRef.current) {
            if (await askConfirm(t("正在压缩，确定退出？", "Compression in progress. Quit anyway?"), t("退出", "Quit"), false)) proceed();
          } else {
            proceed();
          }
        }),
      );
    };
    setup();
    return () => un.forEach((u) => u());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Language switch → persist + rebuild native menu (family standard).
  useEffect(() => {
    localStorage.setItem("rocktier.compressor.lang", lang);
    invoke("build_menu", { lang }).catch(() => {});
    document.title = "Rocktier Compressor";
    // 无障碍底线：屏幕阅读器要用对应语言的语音引擎朗读
    document.documentElement.lang = lang;
  }, [lang]);

  // Settings persist across launches.
  useEffect(() => { localStorage.setItem("rocktier.profile", profile); }, [profile]);
  useEffect(() => { localStorage.setItem("rocktier.quality", quality); }, [quality]);
  useEffect(() => { localStorage.setItem("rocktier.target", String(target)); }, [target]);
  useEffect(() => {
    localStorage.setItem("rocktier.compressor.keepMetadata", keepMetadata ? "1" : "0");
  }, [keepMetadata]);

  const pendingCount = files.filter((f) => f.status !== "done").length;
  const selProfile = profiles.find((p) => p.name === profile);

  // PDF 与 legacy .xls 不吃质量档；只有图片吃目标大小。
  const hasImage = files.some((f) => IMAGE_EXTS.has(extOf(f.name)));
  const hideQuality = files.length > 0 && files.every((f) => QUALITY_IGNORED_EXTS.has(extOf(f.name)));
  const hideTarget = files.length > 0 && !hasImage;

  const profileLabel = (p: Profile) =>
    PROFILE_I18N[lang]?.[p.name]?.[0] ?? p.label;
  const profileDesc = (p: Profile) =>
    PROFILE_I18N[lang]?.[p.name]?.[1] ?? p.description;
  /* 总览里的耗时。三位有效数字就够了：批量压缩本身的耗时取决于磁盘与
     文件内容，「1.8 秒」和「1.83 秒」对用户没有区别，后者只是噪音。 */
  const fmtDuration = (ms: number) => {
    if (!Number.isFinite(ms) || ms < 0) return "—";
    if (ms < 1000) return t(`${Math.max(1, Math.round(ms))} 毫秒`, `${Math.max(1, Math.round(ms))} ms`);
    const sec = ms / 1000;
    if (sec < 60) return t(`${sec.toFixed(1)} 秒`, `${sec.toFixed(1)} s`);
    const m = Math.floor(sec / 60);
    return t(`${m} 分 ${Math.round(sec - m * 60)} 秒`, `${m} min ${Math.round(sec - m * 60)} s`);
  };
  const qualityLabel = (q: "low" | "medium" | "high") =>
    q === "low" ? t("更小", "Smaller") : q === "medium" ? t("均衡", "Balanced") : t("更佳", "Better");
  const activeProfile = selProfile ?? profiles[0];
  const targetLabel = target > 0 ? `${target / 1_000_000} MB` : t("关闭", "Off");

  // 右栏汇总与状态栏口径同源：都从行数据算，不另记一份。
  const doneCount = files.filter((f) => f.status === "done").length;
  // 正在重压的失败文件此刻显示「正在处理」，不再计入失败，避免一行两个状态。
  const errorCount = files.filter((f) => f.status === "error" && f.path !== currentPath).length;
  const queuedCount = files.filter((f) => f.status === "pending" && f.path !== currentPath).length;
  const savedBytes = files.reduce((sum, f) => {
    const r = f.result;
    if (f.status !== "done" || !r?.outputPath) return sum;
    return sum + Math.max(0, r.originalSize - r.compressedSize);
  }, 0);
  /* §二-2 ②：聚合读数带要的是「总量 → 总量」，与 savedBytes 同一判据
     （已写出产物的行才算，预览项没落盘不计），免得带上的数字和列表对不上。 */
  const written = files.filter((f) => f.status === "done" && f.result?.outputPath);
  const totalIn = written.reduce((s, f) => s + (f.result?.originalSize ?? 0), 0);
  const totalOut = written.reduce((s, f) => s + (f.result?.compressedSize ?? 0), 0);
  const savedPct = totalIn > 0 ? Math.max(0, Math.round((1 - totalOut / totalIn) * 100)) : 0;

  // 压缩前的预估：官网承诺「批量到底能省多少空间」，这是它的兑现。
  // 压缩率依内容差异很大（一份纯扫描 PDF 和一份文字 PDF 能差三倍），所以给区间
  // 并标「预计」，不假装是实测值；有了完成项之后一律显示真实节省，避免两套数字打架。
  const pendingItems = files.filter((f) => f.status === "pending" && (f.size ?? 0) > 0);
  const pendingBytes = pendingItems.reduce((sum, f) => sum + (f.size ?? 0), 0);
  const estimate = pendingItems.length
    ? pendingItems.reduce(
        (acc, f) => {
          const e = extOf(f.name);
          const [lo, hi] = IMAGE_EXTS.has(e)
            ? quality === "low"
              ? [0.45, 0.78]
              : quality === "medium"
                ? [0.25, 0.6]
                : [0.1, 0.4]
            : e === ".pdf"
              ? [0.2, 0.55]
              : [0.03, 0.2];
          return { lo: acc.lo + (f.size ?? 0) * lo, hi: acc.hi + (f.size ?? 0) * hi };
        },
        { lo: 0, hi: 0 },
      )
    : null;
  const countParts: string[] = [];
  if (doneCount) countParts.push(t(`${doneCount} 个完成`, `${doneCount} done`));
  if (currentPath) countParts.push(t("1 个处理中", "1 processing"));
  if (queuedCount > 0) countParts.push(t(`${queuedCount} 个排队`, `${queuedCount} queued`));
  if (errorCount) countParts.push(t(`${errorCount} 个失败`, `${errorCount} failed`));
  const summaryCap =
    doneCount > 0 && savedBytes > 0
      ? t("已节省 · ", "Saved · ") + countParts.join(t("，", ", "))
      : estimate
        ? t(
            `预计可省 · 共 ${fmtBytes(pendingBytes)} 待压缩`,
            `Estimated · ${fmtBytes(pendingBytes)} to compress`,
          )
        : countParts.length
          ? countParts.join(t("，", ", "))
          : t("还没有可比较的结果", "Nothing to compare yet");
  const settingsSummary =
    `${activeProfile ? profileLabel(activeProfile) : t("默认", "Default")} · ${qualityLabel(quality)}` +
    (!hideTarget && target > 0 ? ` · ${t("目标", "Target")} ${targetLabel}` : "") +
    (keepMetadata ? ` · ${t("保留元数据", "Keep metadata")}` : "");

  /* 命令面板（⌘K）的命令清单。与原生菜单的 `menu-action` 分发是同一批动作 ——
     面板里「开始压缩」与菜单里那条都落到 compress()，不另起实现。 */
  return (
    <div className="app">
      <header className="titlebar">
        {/* deep：裸属性只有「直接点在这层 div 上」才算拖拽区，点在标题文字上无效；
            deep 让子树整体可拖，button / select 等控件仍会阻断（Tauri 的 isDragRegion
            先看 CLICKABLE_TAGS）。2026-11-14 Pic2WebP 同款改动。 */}
        <div className="titlebar-drag-region" data-tauri-drag-region="deep">
          {/* 唯一抬头呼吸灯（2026-12-05 Apple Tahoe 规范）：空闲 4s / 忙碌 1.6s */}
          <span className="breath-lamp" data-state={lamp} aria-hidden="true">
            <span className="breath-lamp-core" />
          </span>
          {/* 页面主标题：产品名即 h1 —— 工具壳没有文档概念，标题序列从产品名开始
              （2026-10-25 审计 D-78：Compressor 整屏 0 个标题） */}
          <h1 className="title-text">Rocktier Compressor</h1>
          <span className="title-suffix">{t("文件压缩", "File compression")}</span>
        </div>
        <div className="titlebar-right">
          <button className="btn-add" onClick={openAdd}>
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            {t("添加文件", "Add files")}
          </button>
          <div className="cap-group">
            <button
              className="icon-btn"
              data-mode={themeMode}
              onClick={cycleTheme}
              title={`${t("主题", "Theme")} \u00b7 ${themeLabel}`}
              aria-label={`${t("主题", "Theme")}: ${themeLabel}`}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
            </button>
            <span className="cap-sep" aria-hidden="true" />
            <button
              className="icon-btn"
              onClick={() => setLang(lang === "en" ? "zh" : "en")}
              aria-label={t("语言", "Language")}
              title={t("语言", "Language")}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="9" />
                <ellipse cx="12" cy="12" rx="3.8" ry="9" />
                <path d="M3 12h18" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      <div className="body">
        <main className="main">
          {/* 拖放区与「开始压缩」是兄弟按钮，不嵌套：此前外层是 role="button"
              并挂了 onClick=openAdd，里面的 primary 一点就冒泡去开文件框，
              键盘 Enter/Space 也被外层的 preventDefault 吞掉。 */}
          {/* 空态只留中心一套入口：顶部拖放条与「开始压缩」在无文件时不渲染，
              否则「Drop files here」与中心的「拖进来」上下各说一遍，两个按钮
              又都指向同一个文件对话框（stage332 P3）。有文件后拖放照旧可用 ——
              `tauri://drag-drop` 是窗口级监听，不依赖这条 UI。 */}
          {files.length > 0 ? (
            <div className={"drop" + (dragOver ? " dragover" : "")}>
              <button
                type="button"
                className="drop-target"
                onClick={() => { if (!busy) openAdd(); }}
                disabled={busy}
                aria-label={t("把文件拖进来，或点击选择文件", "Drop files here, or click to browse")}
              >
                <span className="drop-glyph"><DropzoneGlyph /></span>
                <span className="drop-copy">
                  <strong>{t("把文件拖进来", "Drop files here")}</strong>
                  <span>{t("PDF、Word、Excel、PPT、JPG、PNG、TIFF", "PDF, Word, Excel, PPT, JPG, PNG, TIFF")}</span>
                </span>
              </button>
              <button className="primary" disabled={pendingCount === 0 || busy} onClick={() => compress()}>
                {busy ? t("压缩中…", "Compressing…") : t("开始压缩", "Compress")}
              </button>
            </div>
          ) : null}

          {/* §二-2 ②：聚合读数带落在主画布头部，与列表同屏 —— 此前「省了多少」
              只写在右栏 .summary，而视线 90% 在列表上。数字与行数据同源（同一
              written 判据），不另记一份，避免两套数打架。 */}
          {files.length > 0 ? (
            <div className="band" aria-live="polite">
              <div className="band-hero">
                <span className="band-big">
                  {savedBytes > 0
                    ? `−${fmtBytes(savedBytes)}`
                    : estimate
                      ? `~${fmtBytes(estimate.lo)}–${fmtBytes(estimate.hi)}`
                      : "—"}
                </span>
                <span className="band-cap">{summaryCap}</span>
              </div>
              {totalIn > 0 ? (
                <div className="band-flow">
                  <span className="band-num">{fmtBytes(totalIn)}</span>
                  <span className="band-arrow" aria-hidden="true">
                    →
                  </span>
                  <span className="band-num">{fmtBytes(totalOut)}</span>
                  <span className={"band-pct" + (savedPct > 0 ? "" : " flat")}>
                    {savedPct > 0 ? `−${savedPct}%` : t("持平", "even")}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* 空表头同理：没有文件时这一行只是「空表格的壳」，与中心空态并存会
              让人以为列表加载失败。 */}
          {files.length > 0 ? (
            <div className="table-head" aria-hidden="true">
              <span>{t("文件", "File")}</span>
              <span>{t("压缩前后", "Before / after")}</span>
              <span className="right">{t("状态", "Status")}</span>
            </div>
          ) : null}

          {files.length > 0 ? (
            <ul className="rows">
            {files.map((f) => {
              const r = f.result;
              const ext = extOf(f.name).replace(".", "").toUpperCase();
              const isProcessing = currentPath === f.path;
              const origSize = r?.originalSize ?? f.size ?? 0;
              const pct = r && r.originalSize > 0
                ? Math.max(0, Math.min(100, Math.round((r.compressedSize / r.originalSize) * 100)))
                : 0;
              const canCompare = Boolean(r?.outputPath && IMAGE_EXTS.has(extOf(f.name)));
              return (
                <li className="row" key={f.path}>
                  <div className="row-name">
                    <span className="ext">{ext}</span>
                    <span className="file">{f.name}</span>
                    {canCompare ? (
                      <button
                        type="button"
                        className="compare-btn"
                        title={t("之前 / 之后", "Before / After")}
                        aria-label={t("展开之前 / 之后对比", "Show before / after")}
                        aria-expanded={expandPath === f.path}
                        onClick={() => toggleRowCompare(f.path, r!.outputPath)}
                      >
                        ↔
                      </button>
                    ) : null}
                    <span className="dim">{origSize ? fmtBytes(origSize) : ""}</span>
                    {r?.metadataStripped && r.metadataStripped.length > 0 ? (
                      <span
                        className="meta-stripped"
                        title={t("已剥离敏感元数据（不含路径与具体值）", "Sensitive metadata stripped (no paths or values shown)")}
                      >
                        {t("已移除：", "Stripped: ")}
                        {r.metadataStripped.join(" · ")}
                      </span>
                    ) : null}
                  </div>
                  <div className="meter">
                    {isProcessing ? (
                      <>
                        <span className="bar"><i className="working" /></span>
                        <span className="size muted">{t("处理中", "Working")}</span>
                      </>
                    ) : f.status === "done" && r?.outputPath ? (
                      <>
                        <span className="bar"><i style={{ width: `${pct}%` }} /></span>
                        <span className="size"><b>{fmtBytes(r.compressedSize)}</b></span>
                        <span className="savepct">-{100 - pct}%</span>
                      </>
                    ) : f.status === "done" ? (
                      <span className="size muted">{t("已是最优", "Already optimized")}</span>
                    ) : f.status === "error" ? (
                      <span className="size warn">{t("未压缩", "Not compressed")}</span>
                    ) : (
                      <>
                        <span className="bar"><i style={{ width: "0%" }} /></span>
                        <span className="size muted">{t("排队中", "Queued")}</span>
                      </>
                    )}
                  </div>
                  <div className={"state" + (f.status === "done" ? " done" : f.status === "error" ? " error" : "")}>
                    {isProcessing ? (
                      <span>{t("正在处理", "Processing")}</span>
                    ) : f.status === "done" ? (
                      <>
                        <span className="done-mark" aria-hidden="true">✓</span>
                        {/* 已是最优的文件没有 outputPath（引擎没写出新文件），
                            和真正压小了的那批不能共用「已压缩」。 */}
                        <span>{r?.preview ? t("预览（未保存）", "Preview (not saved)") : r?.outputPath ? t("已压缩", "Compressed") : t("已是最优", "Already optimized")}</span>
                      </>
                    ) : f.status === "error" ? (
                      <span className="state-msg" title={f.error || t("失败", "Failed")}>
                        {f.error || t("失败", "Failed")}
                      </span>
                    ) : (
                      <span>{t("排队中", "Queued")}</span>
                    )}
                    <div className="row-actions">
                      {f.status === "error" && !busy ? (
                        <button
                          className="row-x"
                          title={t("重试这个文件", "Retry this file")}
                          aria-label={t("重试这个文件", "Retry this file")}
                          onClick={() => retryOne(f.path)}
                        >
                          ↻
                        </button>
                      ) : null}
                      {f.status === "done" && f.result?.preview ? (
                        <button
                          className="row-x"
                          title={t("保存压缩文件", "Save compressed file")}
                          aria-label={t("保存压缩文件", "Save compressed file")}
                          onClick={() => void savePreview(f)}
                        >
                          ⤓
                        </button>
                      ) : null}
                      {f.status === "done" && f.result?.outputPath ? (
                        <button
                          className="row-x"
                          title={revealLabel}
                          aria-label={revealLabel}
                          onClick={() => invoke("reveal_path", { path: f.result!.outputPath })}
                        >
                          ↗
                        </button>
                      ) : null}
                      <button className="row-x" onClick={() => removeFile(f.path)} aria-label={t("移除", "Remove")}>
                        ×
                      </button>
                    </div>
                  </div>
                  {expandPath === f.path ? (
                    <div className="row-cmp">
                      {expandUrls.src && expandUrls.out ? (
                        <div className="cmp-canvas" style={{ ["--split" as string]: `${expandSplit}%` }}>
                          <img className="cmp-img" src={expandUrls.src} alt="" />
                          <img
                            className="cmp-img"
                            src={expandUrls.out}
                            alt=""
                            style={{ clipPath: `inset(0 0 0 ${expandSplit}%)` }}
                          />
                          <span className="cmp-divider" aria-hidden="true">
                            <span className="cmp-handle">‹ ›</span>
                          </span>
                          <span className="cmp-label cmp-label-left">{t("之前", "Before")}</span>
                          <span className="cmp-label cmp-label-right">{t("之后", "After")}</span>
                          <input
                            className="cmp-range"
                            type="range"
                            min={0}
                            max={100}
                            value={expandSplit}
                            aria-label={t("之前 / 之后对比", "Before / After split")}
                            onChange={(e) => setExpandSplit(Number(e.target.value))}
                          />
                        </div>
                      ) : (
                        <p className="cmp-loading">{t("正在载入对比图…", "Loading the comparison…")}</p>
                      )}
                      <div className="row-cmp-foot">
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => openCompare(f.path, r!.outputPath)}
                        >
                          {t("放大查看", "Zoom in")}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
            </ul>
          ) : null}

          {files.length === 0 ? (
            /* 顶部拖放条在空态不渲染，所以拖入的反馈必须落在这一块上（.empty.dragover）。 */
            <div className={"empty" + (dragOver ? " dragover" : "")}>
              <p>{t("还没有文件", "No files yet")}</p>
              {/* R6 空态三件套：主句说「这里是什么」，次要行说「能放什么」，
                  主按钮说「从哪开始」。此前只写「点右上角添加文件」—— 把入口
                  指到屏幕另一头，用户得先找到它再回来。 */}
              <p className="empty-sub">
                {t("拖进来，或选文件开始。支持 PDF / Word / Excel / PowerPoint / 图片。",
                   "Drop them here, or pick files. PDF, Word, Excel, PowerPoint, images.")}
              </p>
              <button className="primary empty-cta" onClick={openAdd} disabled={busy}>
                {t("添加文件", "Add files")}
              </button>
              {/* §二-2 ②：没有文件时也要能「先看一眼效果」。与 Pic2WebP 的
                  #try-sample 同形：内置样张写进缓存目录再入列，不落用户文件夹。 */}
              <button
                className="secondary empty-sample"
                disabled={busy}
                onClick={() => {
                  void invoke<string>("sample_image")
                    .then((p) => addPaths([p]))
                    .catch(() => {});
                }}
              >
                {t("试用样张", "Try a sample")}
              </button>
            </div>
          ) : null}
        </main>

        <aside className="rail" aria-label={t("压缩设置", "Compression settings")}>
          <section>
            <h2>{t("压缩方案", "Profile")}</h2>
            <div className="chips">
              {(profiles.length ? profiles : [{ name: "default", label: "Default", description: "", quality: "medium" }]).map((p) => (
                <button
                  key={p.name}
                  className="chip"
                  aria-pressed={profile === p.name}
                  onClick={() => setProfile(p.name)}
                >
                  {profileLabel(p)}
                </button>
              ))}
            </div>
            {activeProfile && profileDesc(activeProfile) ? (
              <p className="note">{profileDesc(activeProfile)}</p>
            ) : null}
          </section>

          {hideQuality ? null : (
            <section>
              <div className="sec-head">
                <h2>{t("质量", "Quality")}</h2>
                <InfoTip
                  text={t(
                    "设了目标大小时，质量由程序自动调整去命中目标，这三档会暂时禁用。",
                    "With a target size set, quality is auto-tuned to hit it and these three levels are disabled.",
                  )}
                />
              </div>
              <div className="seg" role="group" aria-label={t("质量", "Quality")}>
                {(["low", "medium", "high"] as const).map((q) => (
                  <button
                    key={q}
                    aria-pressed={quality === q}
                    disabled={!hideTarget && target > 0}
                    onClick={() => setQuality(q)}
                  >
                    {qualityLabel(q)}
                  </button>
                ))}
              </div>
            </section>
          )}

          {hideTarget ? null : (
            <section>
              <div className="sec-head">
                <h2>{t("目标大小", "Target size")}</h2>
                <InfoTip
                  text={t(
                    "只对图片生效；列表里没有图片时这一段会自动收起。",
                    "Applies to images only. Hides when the list has no images.",
                  )}
                />
              </div>
              <div className="chips">
                {TARGETS.map((tg) => (
                  <button
                    key={tg.value}
                    className="chip"
                    aria-pressed={target === tg.value}
                    title={tg.hintEn ? t(tg.hintZh || tg.hintEn, tg.hintEn) : undefined}
                    onClick={() => setTarget(tg.value)}
                  >
                    {tg.value === 0 ? t("关闭", "Off") : tg.label}
                  </button>
                ))}
              </div>
              {(() => {
                const activeTarget = TARGETS.find((tg) => tg.value === target && tg.hintEn);
                return activeTarget ? (
                  <p className="target-hint">
                    {activeTarget.label} · {t(activeTarget.hintZh || activeTarget.hintEn!, activeTarget.hintEn!)}
                  </p>
                ) : null;
              })()}
            </section>
          )}

          {/* 阶段 333 任务 1：默认「移除」守住隐私；「保留」是显式例外。
              边界写在 (i) 里，避免用户以为所有格式的所有元数据都会回来。 */}
          <section>
            <div className="sec-head">
              <h2>{t("元数据", "Metadata")}</h2>
              <InfoTip
                text={t(
                  "默认移除以保护隐私，打开前会先确认一次。保留时仅 JPEG 带回 EXIF / ICC；缩放后 EXIF 方向归 1，PNG 的 iCCP 不在范围内。",
                  "Stripped by default for privacy, with one confirmation before it is turned on. When kept, only JPEG restores EXIF / ICC; orientation resets to 1 after resize, and PNG iCCP is out of scope.",
                )}
              />
            </div>
            <div className="seg" role="group" aria-label={t("EXIF / ICC 处理", "EXIF / ICC handling")}>
              <button aria-pressed={!keepMetadata} onClick={() => setKeepMetadata(false)}>
                {t("移除", "Strip")}
              </button>
              <button
                aria-pressed={keepMetadata}
                onClick={() => {
                  if (!keepMetadata) void enableKeepMetadata();
                }}
              >
                {t("保留", "Keep")}
              </button>
            </div>
          </section>

          <div className="rule" />

          {/* 原来的 .summary 已上移为主画布的 .band（§二-2 ②）：省了多少要和列表同屏，
              留在右栏等于没有。这里只留「本轮结果」——耗时与产物目录是另一批信息。 */}

          {/* R3 §三.4：这一轮的总览。状态栏那条消息会在下一次操作时被冲掉，
              而「到底省了多少、花了多久、产物在哪」是用户回头还想看的三件事。
              只在跑完（非 busy）且真有本轮数据时出现。 */}
          {runSummary && !busy ? (
            <section className="run-summary" aria-live="polite">
              <div className="rs-head">
                <span className="rs-title">{t("本轮结果", "This run")}</span>
                <span className="rs-time">{fmtDuration(runSummary.ms)}</span>
              </div>
              {runSummary.orig > 0 ? (
                <div className="rs-flow">
                  <span className="rs-from">{fmtBytes(runSummary.orig)}</span>
                  <span className="rs-arrow" aria-hidden="true">
                    →
                  </span>
                  <span className="rs-to">{fmtBytes(runSummary.comp)}</span>
                  <span className="rs-pct">
                    −{Math.max(0, Math.round(100 - (runSummary.comp / runSummary.orig) * 100))}%
                  </span>
                </div>
              ) : (
                <p className="rs-note">
                  {runSummary.failed > 0 && runSummary.done === 0
                    ? t("本轮没有产出新文件", "Nothing was written this run")
                    : t(
                        "没有产出新文件 —— 原文件已是最优",
                        "Nothing written — the originals were already optimal",
                      )}
                </p>
              )}
              {runSummary.dir ? (
                <button
                  className="secondary rs-open"
                  onClick={() => {
                    /* 打不开目录只影响这一步，不改总览本身 —— 失败静默即可：
                       用户点开 Finder 立刻就知道成没成。 */
                    void invoke("open_dir", { path: runSummary.dir }).catch(() => {});
                  }}
                >
                  {t("打开输出目录", "Open output folder")}
                </button>
              ) : null}
            </section>
          ) : null}

          {/* 只重跑失败项。有失败才出现 —— 常态下多一个按钮只是噪音，
              而压缩失败（加密 PDF、损坏文件）恰恰是最需要「再来一次」的场景：
              此前只能整批重压，用户不知道已完成的那 300 个会不会被重做。 */}
          {!busy && errorCount > 0 ? (
            <button className="secondary retry-failed" onClick={retryFailed}>
              {t(`重试 ${errorCount} 个失败项`, `Retry ${errorCount} failed`)}
            </button>
          ) : null}

          {/* R3：失败原因明细。列表行里的原因被单行截断（窄窗只剩十几个字），
              而「为什么没压下来」恰恰是用户唯一想知道的事。这里给全文，
              默认收起 —— 常态下不占版面，出问题时可展开逐条读。 */}
          {!busy && errorCount > 0 ? (
            <details className="fail-details">
              <summary>
                {t(
                  `展开 ${errorCount} 个失败原因`,
                  `Show ${errorCount} failure reason${errorCount === 1 ? "" : "s"}`,
                )}
              </summary>
              <ul>
                {files
                  .filter((f) => f.status === "error")
                  .map((f) => (
                    <li key={f.path}>
                      <span className="fail-name" title={f.path}>
                        {f.name}
                      </span>
                      <span className="fail-reason">{f.error || t("失败", "Failed")}</span>
                    </li>
                  ))}
              </ul>
            </details>
          ) : null}
        </aside>
      </div>

      <footer className="statusbar">
        <span className="status-text" role="status" aria-live="polite" title={status || t("就绪", "Ready")}>{status || t("就绪", "Ready")}</span>
        <span className="spacer" />
        {/* MAS 版没有 Help 菜单（2.4.5(vii)），也没有右下角悬浮入口，这颗徽标就是
            应用内唯一购买入口 —— Pic2WebP 1.10.10 因 2.1(b)「找不到内购」被拒。
            微软商店版仍不出现：由商店收款，应用内再提会被读成引导站外购买。 */}
        {license && (license.channel === "direct" || license.channel === "mas") && license.status !== "licensed" && (
          <button
            type="button"
            className="badge-license"
            onClick={openLicense}
            title={license.channel === "mas"
              ? t("一次买断，永久解锁保存", "One-time purchase, unlocks saving forever")
              : license.status === "expired"
                ? t("试用已结束 —— 点击激活", "Trial ended — click to activate")
                : t(`免费试用中，还剩 ${license.daysLeft} 天`, `Free trial, ${license.daysLeft} day(s) left`)}
          >
            {license.channel === "mas"
              ? t("购买 — $9.99", "Buy — $9.99")
              : license.status === "expired"
                ? t("未激活", "Not activated")
                : t(`试用 · ${license.daysLeft} 天`, `Trial · ${license.daysLeft}d`)}
          </button>
        )}
        {/* 取消只能在两个文件之间生效：正在跑的那个会做完。说「正在取消」
            会让用户以为当前文件立刻中止，等几秒没动静就以为按钮坏了。 */}
        {busy ? (
          <button className="secondary" onClick={() => { cancelRef.current = true; setStatus(t("当前文件完成后停止…", "Will stop after the current file…")); }}>
            {t("取消", "Cancel")}
          </button>
        ) : null}
        <span className="settings-summary">{settingsSummary}</span>
      </footer>

      {/* 许可与激活（家族 L6）。到期写操作被拦时由 Rust 发 license-expired
          事件弹这里，菜单「许可与激活」也走同一个 openLicense()。 */}
      {/* 更新检查：入口在帮助菜单「检查更新…」，结果弹 UpdateDialog。
          右下角常驻悬浮入口已移除（fixed 漏 right 会盖住底部内容，v0.1.10 实测）。 */}
      {updateOpen && (
        <UpdateDialog
          state={updateState}
          result={updateResult}
          currentVersion={APP_VERSION}
          lang={lang}
          onClose={() => setUpdateOpen(false)}
        />
      )}
      {confirmReq && (
        <ConfirmDialog
          message={confirmReq.message}
          confirmLabel={confirmReq.confirmLabel}
          lang={lang}
          danger={confirmReq.danger}
          onCancel={() => settleConfirm(false)}
          onConfirm={() => settleConfirm(true)}
        />
      )}
      {licenseOpen && (
        <LicenseDialog
          info={license}
          lang={lang}
          revoked={licenseRevoked}
          onRefresh={refreshLicense}
          onClose={() => { setLicenseOpen(false); setLicenseRevoked(false); }}
        />
      )}

      {compareSrc && compareOut ? (
        <div className="cmp-overlay" role="dialog" aria-modal="true" onClick={closeCompare}>
          <div className="cmp-frame" onClick={(e) => e.stopPropagation()}>
            <div className="cmp-canvas" style={{ ["--split" as string]: `${compareSplit}%` }}>
              <img className="cmp-img" src={compareSrcUrl || ""} alt="" />
              <img
                className="cmp-img"
                src={compareOutUrl || ""}
                alt=""
                style={{ clipPath: `inset(0 0 0 ${compareSplit}%)` }}
              />
              <span className="cmp-divider" aria-hidden="true">
                <span className="cmp-handle">‹ ›</span>
              </span>
              <span className="cmp-label cmp-label-left">{t("之前", "Before")}</span>
              <span className="cmp-label cmp-label-right">{t("之后", "After")}</span>
              <input
                className="cmp-range"
                type="range"
                min={0}
                max={100}
                value={compareSplit}
                aria-label={t("之前 / 之后对比", "Before / After split")}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setCompareSplit(Number(e.target.value))}
              />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
