import { SvelteSet } from "svelte/reactivity";
import { invoke } from "@tauri-apps/api/core";
import { noteAhaMoment } from "./review";
import { listen } from "@tauri-apps/api/event";
import type { Scene } from "./scene";
import { parseBlob } from "./scene";
import { t } from "./i18n.svelte";
import type { LicenseInfo } from "./license";
import { isCalibration, type AreaUnit, type Calibration } from "./measure";

export type Tool = "pan" | "measure" | "measureChain" | "measureArea" | "calibrate";

export interface SearchTarget {
  id: number;
  text: string;
  layer: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface CalibrateEdge {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  dist: number;
}

function initialAreaUnit(): AreaUnit {
  const saved = stored("rocktier.cad.areaUnit");
  return saved === "mm2" || saved === "m2" || saved === "ft2" ? saved : "mm2";
}

/* 校准按图纸路径存 localStorage（键沿用 rocktier.cad.* 命名空间）；
   localStorage 不可用时只保留在内存，同一会话内仍生效。 */
function readCalibrationStore(): Record<string, Calibration> {
  const raw = stored("rocktier.cad.calibration");
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, Calibration> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (isCalibration(v)) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function storedCalibration(path: string): Calibration | null {
  if (!path) return null;
  return readCalibrationStore()[path] ?? null;
}

function persistCalibration(path: string, cal: Calibration | null) {
  if (!path) return;
  const map = readCalibrationStore();
  if (cal) map[path] = cal;
  else delete map[path];
  const keys = Object.keys(map);
  if (keys.length > 60) {
    for (const k of keys.slice(0, keys.length - 60)) delete map[k];
  }
  try {
    localStorage.setItem("rocktier.cad.calibration", JSON.stringify(map));
  } catch {
    /* storage unavailable — session-level only */
  }
}

/** localStorage throws when cookies/site data are blocked — never let that
 *  take the whole app down at module load. */
function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/* 语言集合的单一真源。2026-10-13 家族收敛裁定后为 en/zh 两门
   （family.json globalRules.$locales_2026_10_13），与 PDF 的
   src/i18n/locales.ts 同构，两边保持一致。
   注意：这里不用 `as const` —— .svelte.ts 里 svelte-check 不接受它
   （"const assertion can only be applied to…"），改成显式类型。 */
type LangCode = "en" | "zh";
export type { LangCode };
export const LOCALES: ReadonlyArray<{ code: LangCode; endonym: string }> = [
    { code: "en", endonym: "English" },
    { code: "zh", endonym: "中文" },
  ];

const CODES: readonly string[] = LOCALES.map((l) => l.code);

function isLang(v: unknown): v is LangCode {
  return typeof v === "string" && CODES.includes(v);
}

/* English is the family default (family.json `defaultLanguage: "en"`), and the
   family deliberately does NOT follow the system locale — the user's manual
   choice is the only thing remembered. Previously this returned "zh" for any
   zh-* system locale, which is backwards for a product aimed overseas. */
function initialLang(): LangCode {
  /* 读 rocktier.lang，回落旧键 rcv.lang —— 61a4ef5 时代的构建把偏好写在
     rcv.* 下，那次用户的数据还在。语言是用户感知最强的偏好，
     重置一次就等于「中文用户变英文界面」（MD 同款改名也是留旧键回落）。 */
  /* 2026-11-18 起与 PDF 仓同构：每应用命名空间 rocktier.cad.lang；
     旧键 rocktier.lang / rcv.lang 仅作读取回落，一次迁移后不再使用。 */
  const saved = stored("rocktier.cad.lang") ?? stored("rocktier.lang") ?? stored("rcv.lang");
  if (isLang(saved)) return saved;
  return "en";
}

export const app = $state({
  lang: initialLang(),
  /** Turn upside-down text upright for readability ("按图纸原样" turns it off). */
  uprightText: (stored("rocktier.upright") ?? stored("rcv.upright")) !== "0",
  loading: false,
  loadingMsg: "",
  /** Live load progress from the Rust side: `pct` < 0 means indeterminate. */
  progress: { pct: -1, phase: "", detail: "" },
  error: "",
  /** Last path handed to `openFile` — lets the error card offer a retry. */
  lastPath: "",
  fileName: "",
  filePath: "",
  scene: null as Scene | null,
  activeLayout: 0,
  hidden: new SvelteSet<number>(),
  /** 上一次批量图层操作（隔离/全显/全隐）前的隐藏集合快照，用于「上一状态」。 */
  prevHidden: null as number[] | null,
  /**
   * 打开的图纸标签页。app.scene / fileName / filePath / activeLayout / hidden
   * 始终是「当前标签」的镜像——渲染器、导出器、图层面板全部只读那几个字段，
   * 所以多开只需在 state 层管好 tab 切换时的同步，消费方一行不用改。
   */
  tabs: [] as DrawingTab[],
  activeTab: -1,
  tool: "pan" as Tool,
  /** `snapped` = both ends landed on real geometry (endpoint/midpoint), so the
   *  measurement tag may honestly say so.  Absent while nothing is measured. */
  measureResult: null as null | { x1: number; y1: number; x2: number; y2: number; dist: number; snapped?: boolean },
  /** 连续测量：逐点累积，Escape 清空。与单次拖拽量距并列，互不覆盖。 */
  chainPoints: [] as { x: number; y: number }[],
  chainResult: null as null | { segments: number; length: number; area: number; angles: number[] },
  /** 面积测量（闭合多边形）：逐点累积，闭合后记录鞋带公式原始面积。 */
  areaPoints: [] as { x: number; y: number }[],
  areaClosed: false,
  areaResult: null as null | { area: number; points: number },
  /** 面积显示单位（mm² / m² / ft²），偏好跨会话记住。 */
  areaUnit: initialAreaUnit() as AreaUnit,
  /** 比例校准（按图纸路径持久化）；距离 × factor、面积 × factor²。 */
  calibration: null as Calibration | null,
  calibrateStart: null as null | { x: number; y: number },
  calibrateEdge: null as null | CalibrateEdge,
  /** 文字查找面板（Cmd/Ctrl+F）与当前高亮目标。 */
  searchOpen: false,
  searchFocusTick: 0,
  searchTarget: null as null | SearchTarget,
  searchTick: 0,
  /** Cursor position in world units; `null` while the pointer is off-canvas. */
  coords: null as null | { x: number; y: number },
  zoomPct: 100,
  aboutOpen: false,
  exportOpen: false,
  /** 检查更新对话框开关。只由菜单「检查更新…」打开 —— footer 常驻入口已移除
      （用户要求入口全部收进菜单；右下角悬浮入口实测还会盖住底部内容）。 */
  updateOpen: false,
  /** 家族 L6 授权：当前状态（null = 尚未取到，或浏览器 dev）+ 对话框开关。 */
  license: null as LicenseInfo | null,
  licenseOpen: false,
  /** B1：吊销复检判定 revoked 时置位，激活框顶部显示「许可已被吊销」专属通告 ——
     回执已清、info 与试用到期无从区分，verdict 是唯一可靠的传递点。 */
  licenseRevoked: false,
  panelOpen: true,
  /** Live camera snapshot — the exporter reproduces the current view from it. */
  camera: { cx: 0, cy: 0, scale: 0, fitScale: 1, vw: 1, vh: 1 },
  dragging: false,
  /** Bumped to request "fit the whole drawing" (includes stray geometry). */
  fitTick: 0,
  /** Bumped to request "fit the content" (trims far-flung outliers). */
  fitCoreTick: 0,
  status: "",
  recents: [] as RecentFile[],
});

export function setLang(lang: LangCode) {
  app.lang = lang;
  try {
    /* 键名必须与 initialLang() 读的一致，且落在家族命名空间 rocktier. 下
       （family.json storageKeyNamespace，storage-key-namespace 闸门守着）。
       1a93a60 归一时只改了写、漏了读，从那时起语言偏好就再也存不住；
       e158b95 发现后把写改回了 rcv.lang —— 修好了功能、违反了契约。
       2026-11-18 起按用户令全家对齐 PDF 的每应用命名空间：
       读写都用 rocktier.cad.lang，旧键只在读时回落。 */
    localStorage.setItem("rocktier.cad.lang", lang);
  } catch {
    /* storage unavailable */
  }
  document.documentElement.lang = lang;
}

export function setUprightText(on: boolean) {
  app.uprightText = on;
  try {
    /* 同 setLang：写 rocktier.upright（命名空间契约），读时回落旧键 rcv.upright。 */
    localStorage.setItem("rocktier.upright", on ? "1" : "0");
  } catch {
    /* storage unavailable */
  }
}

// ---------------------------------------------------------------- recents

export interface RecentFile {
  path: string;
  name: string;
  ts: number;
}

export function getRecent(): RecentFile[] {
  /* 读 rocktier.recent，回落旧键 rcv.recent（61a4ef5 时代的存量数据）。 */
  const raw = stored("rocktier.recent") ?? stored("rcv.recent");
  if (!raw) return [];
  try {
    return JSON.parse(raw) as RecentFile[];
  } catch {
    return [];
  }
}

export function addRecent(path: string) {
  const name = path.split(/[\\/]/).pop() ?? path;
  const list = [{ path, name, ts: Date.now() }, ...getRecent().filter((r) => r.path !== path)];
  const kept = list.slice(0, 6);
  try {
    /* 同前：写 rocktier.recent，与 getRecent() 读的键一致（1a93a60 漏了读那侧，
       导致「最近打开」每次启动都是空的；e158b95 把写改回 rcv.recent 修好了
       功能却违反命名空间契约 —— 正解是读写都回 rocktier.recent）。 */
    localStorage.setItem("rocktier.recent", JSON.stringify(kept));
  } catch {
    /* storage unavailable */
  }
  // Mirror into state: the empty-state list is rendered from here, so it can
  // no longer go stale after opening a file.
  app.recents = kept;
}

app.recents = getRecent();

// ---------------------------------------------------------------- open

export interface DrawingTab {
  path: string;
  name: string;
  scene: Scene;
  activeLayout: number;
  hidden: SvelteSet<number>;
  /** 当前标签独立的「上一图层状态」快照。 */
  prevHidden?: number[] | null;
  /** 当前标签的比例校准（按图纸路径读取 / 切换时回写）。 */
  calibration: Calibration | null;
  /** 每个标签保留自己的相机，切回来不会跳到别的缩放/位置。
   *  fitScale 一起存：它是缩放百分比的分母，丢了会显示假的 zoom%。 */
  camera: { cx: number; cy: number; scale: number; fitScale: number } | null;
}

/** 把当前 tab 的字段镜像到 app.*——渲染/导出/图层面板的统一同步点。 */
function syncTabToApp() {
  const tab = app.tabs[app.activeTab];
  if (!tab) {
    app.scene = null;
    app.fileName = "";
    app.filePath = "";
    app.activeLayout = 0;
    app.hidden.clear();
    app.prevHidden = null;
    app.measureResult = null;
    app.chainPoints = [];
    app.chainResult = null;
    app.areaPoints = [];
    app.areaClosed = false;
    app.areaResult = null;
    app.calibration = null;
    app.calibrateStart = null;
    app.calibrateEdge = null;
    app.searchTarget = null;
    app.searchOpen = false;
    app.tool = "pan";
    return;
  }
  app.scene = tab.scene;
  app.fileName = tab.name;
  app.filePath = tab.path;
  app.activeLayout = tab.activeLayout;
  app.hidden.clear();
  for (const i of tab.hidden) app.hidden.add(i);
  app.prevHidden = tab.prevHidden ? [...tab.prevHidden] : null;
  // 测量状态属于某张图纸，切标签时必须清掉：否则 A 图量出的距离会画在 B 图上。
  app.measureResult = null;
  app.chainPoints = [];
  app.chainResult = null;
  app.areaPoints = [];
  app.areaClosed = false;
  app.areaResult = null;
  app.calibrateStart = null;
  app.calibrateEdge = null;
  app.calibration = tab.calibration;
  app.searchTarget = null;
  app.tool = "pan";
}

let statusTimer: ReturnType<typeof setTimeout> | undefined;
export function setStatus(msg: string) {
  app.status = msg;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => (app.status = ""), 3000);
}

/* 打开请求的兜底时限（毫秒）。open_drawing 永不返回（后端 IPC 挂住）时 app.loading
   会永远为真，而 openFile 开头那句 `if (app.loading)` 从此把每一次重试都挡回来说
   「已有图纸正在打开」—— 除了重启没有第二个出口。时限刻意给得很长：进度事件后端只在
   一处 emit（src-tauri/src/commands.rs:194），大图纸某个阶段合法地能静默几十秒，
   所以「没消息」不能当成「卡住」报，只有彻底不返回才够格。 */
const OPEN_STALL_MS = 60_000;

/* 第几次加载。兜底把 loading 锁放开之后，同一组 app.* 状态可能有两个加载在写
   （旧的迟迟返回 + 用户点重试后的新的）；以最后一次点击为准，迟到者的结果丢弃。 */
let loadSeq = 0;

export async function openFile(path: string, mode: "append" | "replace" = "append") {
  // One load at a time: a second drop while a big drawing is parsing would
  // race the first, and whichever finished last would win.  Say so instead of
  // swallowing the request — a silent no-op reads as a broken button.
  if (app.loading) {
    setStatus(t("busyOpening"));
    return;
  }
  const lower = path.toLowerCase();
  if (!lower.endsWith(".dxf") && !lower.endsWith(".dwg")) {
    app.error = t("unsupportedFmt");
    return;
  }
  const wasDwg = lower.endsWith(".dwg");
  app.error = "";
  app.loading = true;
  const seq = ++loadSeq;
  app.loadingMsg = wasDwg ? t("converting") : t("parsing");
  app.progress = { pct: 0, phase: wasDwg ? "convert" : "parse", detail: "" };
  app.fileName = path.split(/[\\/]/).pop() ?? path;
  app.filePath = path;
  app.lastPath = path;
  /* 兜底，理由见 OPEN_STALL_MS：到点把进行中状态交还给用户。错误卡自带「重试」
     （走 app.lastPath）和「打开其他图纸」，挂住从此不再是死路。 */
  let stalled = false;
  const watchdog = setTimeout(() => {
    if (seq !== loadSeq) return; // 后面已经有一次新请求，不该由这次去改界面
    stalled = true;
    app.loading = false;
    app.error = `${t("errStalled")} — ${path}`;
  }, OPEN_STALL_MS);
  // Subscribe before invoking: the backend emits phases from a worker thread.
  const unlisten = await listen<{ pct: number; phase: string; detail: string }>(
    "load-progress",
    (e) => {
      if (seq !== loadSeq) return; // 迟到事件：别覆盖更新那一次的进度
      app.progress = e.payload;
      app.loadingMsg =
        e.payload.phase === "convert"
          ? t("converting")
          : e.payload.phase === "build"
            ? t("building")
            : t("parsing");
    },
  );
  try {
    const res = await invoke("open_drawing", { path });
    if (seq !== loadSeq) return; // 被更新的请求取代：这次的结果整个丢弃，包括错误
    // 兜底报过「没有返回」、结果它后来还是开成功了：那句话此刻已经不成立，
    // 撤回来，否则图纸都画在屏幕上、错误卡还挂着说它没开成。
    if (stalled) app.error = "";
    app.loadingMsg = t("building");
    app.progress = { pct: 97, phase: "build", detail: "" };
    const scene = parseBlob(res as ArrayBuffer);
    const name = path.split(/[\\/]/).pop() ?? path;
    const hidden = new SvelteSet<number>();
    // Layers switched off inside the drawing start hidden ("Show all" reveals).
    scene.meta.layers.forEach((l, i) => {
      if (l.off) hidden.add(i);
    });
    const tab: DrawingTab = {
      path,
      name,
      scene,
      activeLayout: 0,
      hidden,
      calibration: storedCalibration(path),
      camera: null,
    };
    if (mode === "replace" || app.tabs.length === 0) {
      app.tabs = [tab];
      app.activeTab = 0;
    } else {
      // 同名重复打开：更新那个标签，不开出两个一模一样的。
      const at = app.tabs.findIndex((t) => t.path === path);
      if (at >= 0) {
        app.tabs[at] = tab;
        app.activeTab = at;
      } else {
        app.tabs.push(tab);
        app.activeTab = app.tabs.length - 1;
      }
    }
    syncTabToApp();
    addRecent(path);
    noteAhaMoment();
  } catch (e) {
    if (seq !== loadSeq) return; // 迟到者报错也不该打断更新的那一次
    // 已有别的标签时打开失败：保留当前图纸，别把整个工作区打回空态。
    if (!app.tabs.length) app.scene = null;
    app.error = `${t("errTitle")}: ${e}`;
  } finally {
    clearTimeout(watchdog);
    unlisten();
    if (seq === loadSeq) app.loading = false;
  }
}

/**
 * 打开一批文件（拖拽 / 冷启动 / 运行中打开事件 / Open 对话框共用）。
 * 串行而非并行：openFile 内部有全局 loading 锁和 seq 机制，并发会互相踩。
 * 谁失败都不影响其余文件继续尝试。
 */
export async function openFiles(paths: string[] | null | undefined, mode: "append" | "replace" = "append") {
  if (!paths?.length) return;
  // 过滤掉非 CAD 后缀，免得一个无关文件把整批卡在 unsupportedFmt 错误卡上。
  const valid = paths.filter((p) => /\.(dxf|dwg)$/i.test(p));
  if (!valid.length) return;
  for (let i = 0; i < valid.length; i++) {
    await openFile(valid[i], i === 0 ? mode : "append");
  }
}

/** 切到指定标签；先把当前标签的相机/布局/隐藏层存回去。 */
export function switchTab(i: number) {
  if (i < 0 || i >= app.tabs.length || i === app.activeTab) return;
  const cur = app.tabs[app.activeTab];
  if (cur) {
    cur.activeLayout = app.activeLayout;
    cur.hidden = new SvelteSet(Array.from(app.hidden));
    cur.prevHidden = app.prevHidden ? [...app.prevHidden] : null;
    cur.calibration = app.calibration;
    cur.camera = app.camera.scale > 0
      ? { cx: app.camera.cx, cy: app.camera.cy, scale: app.camera.scale, fitScale: app.camera.fitScale }
      : null;
  }
  app.activeTab = i;
  syncTabToApp();
}

/** 关闭标签。关掉当前标签时退到相邻那个，最后一个关掉回空态。 */
export function closeTab(i: number) {
  if (i < 0 || i >= app.tabs.length) return;
  app.tabs.splice(i, 1);
  if (app.tabs.length === 0) {
    app.activeTab = -1;
    syncTabToApp();
    return;
  }
  if (i < app.activeTab) app.activeTab--;
  else if (i === app.activeTab) app.activeTab = Math.min(i, app.tabs.length - 1);
  syncTabToApp();
}

/** Re-open the drawing that just failed (error card "retry" action). */
export function retryOpen() {
  if (app.lastPath) void openFile(app.lastPath);
}

// ---------------------------------------------------------------- B2 actions

export function setAreaUnit(unit: AreaUnit) {
  app.areaUnit = unit;
  try {
    localStorage.setItem("rocktier.cad.areaUnit", unit);
  } catch {
    /* storage unavailable */
  }
}

export function setCalibration(cal: Calibration | null) {
  app.calibration = cal;
  const tab = app.tabs[app.activeTab];
  if (tab) tab.calibration = cal;
  persistCalibration(app.filePath, cal);
}

export function clearCalibration() {
  setCalibration(null);
}

export function openSearch() {
  if (!app.scene) return;
  app.searchOpen = true;
  app.searchFocusTick++;
}

export function closeSearch() {
  app.searchOpen = false;
  app.searchTarget = null;
}

export function setSearchTarget(target: SearchTarget) {
  app.searchTarget = target;
  app.searchTick++;
}
