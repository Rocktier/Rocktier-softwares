<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { listen } from "@tauri-apps/api/event";
  import { open } from "@tauri-apps/plugin-dialog";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import BrandMark from "./components/BrandMark.svelte";
  import Stage from "./components/Stage.svelte";
  import LayersPanel from "./components/LayersPanel.svelte";
  import AboutDialog from "./components/AboutDialog.svelte";
  import ExportDialog from "./components/ExportDialog.svelte";
  import LicenseDialog from "./components/LicenseDialog.svelte";
  import UpdateDialog from "./components/UpdateDialog.svelte";
  import CommandPalette from "./components/CommandPalette.svelte";
  import { HAS_SHARE_SHEET, shareFiles, nextLampState, BREATH_DONE_MS } from "./family-core";
  import type { PaletteCommand, BreathLampState } from "./family-core";
  import { app, openFiles, switchTab, closeTab, setStatus, setLang, setUprightText } from "./lib/state.svelte";
  import { openLicense, onLicenseExpired, refreshLicense, revalidateLicence } from "./lib/license";
  import { checkForUpdates, currentVersion, type UpdateResult, type UpdateState } from "./lib/updates";
  import { t } from "./lib/i18n.svelte";
  import { formatCoord, formatCount, formatDuration, unitLabel } from "./lib/format";

  const VERSION = __APP_VERSION__;

  async function pickFile() {
    const sel = await open({
      multiple: true,
      filters: [{ name: "CAD", extensions: ["dxf", "dwg"] }],
    });
    // 一次可多选；返回可能是 string（单）或 string[]（多），统一交给 openFiles 串行打开。
    if (Array.isArray(sel)) await openFiles(sel);
    else if (typeof sel === "string") await openFiles([sel]);
  }

  function toggleTool() {
    app.tool = app.tool === "measure" ? "pan" : "measure";
  }

  function toggleChainTool() {
    app.tool = app.tool === "measureChain" ? "pan" : "measureChain";
  }

  /* ── 界面主题 ───────────────────────────────────────────────────
     两态 light ⇄ dark（2026-11-15 用户令：全家族取消「跟随系统」）。
     注意与「图纸主题」区分：导出时的 dark / print 是画布配色（见 ExportDialog），
     这里的 data-theme 只管界面外壳。
     存储键沿用 "rocktier-cad-ui-theme"：改键会让老用户偏好丢失，不换键。 */
  // 2026-10-04 键改名 → "rocktier.theme"，与家族其余产品同名同形（跨产品记忆负担最小）。
  // 上一行注释担心「改键会让老用户偏好丢失」是对的 —— 所以读取处回落旧键，两条同时成立。
  const THEME_KEY = "rocktier.theme";
  const THEME_KEY_LEGACY = "rocktier-cad-ui-theme";
  const APP_VERSION = currentVersion();

  type UiThemeMode = "light" | "dark";
  let uiTheme = $state<UiThemeMode>("dark");

  /* 抬头呼吸灯三档（规范 v2 §5.1）：读图纸时快呼吸，读完那一拍常亮 3s 再回空闲。
     语义在共享层 nextLampState；这里用普通变量记上一档，避免 $effect 自己读自己。 */
  let lamp = $state<BreathLampState>("idle");
  let lampPrev: BreathLampState = "idle";
  let lampTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const busy = app.loading;
    const next = nextLampState(lampPrev, busy);
    lampPrev = next;
    lamp = next;
    clearTimeout(lampTimer);
    if (!busy) {
      lampTimer = setTimeout(() => {
        lampPrev = "idle";
        lamp = "idle";
      }, BREATH_DONE_MS);
    }
  });

  /* 更新检查。状态只由用户点击推进 —— 没有任何 effect 会自动发起联网请求，
     这是「除非你要求，应用不会联网」这条承诺的落点。 */
  let updateState = $state<UpdateState>("idle");
  let updateResult = $state<UpdateResult | null>(null);
  let updateChecking = false;

  async function runUpdateCheck() {
    if (updateChecking) return;
    updateChecking = true;
    updateState = "checking";
    try {
      const result = await checkForUpdates();
      updateResult = result;
      updateState = result.hasUpdate ? "available" : "uptodate";
      /* 顺带吊销复检：同一次点击、同一承诺（只在点击时联网）。revoked → 清回执，
         授权状态回到未激活并弹激活对话框。 */
      const verdict = await revalidateLicence();
      if (verdict === "revoked") {
        app.licenseRevoked = true;
        refreshLicense();
        openLicense();
      }
    } catch {
      updateState = "failed";
    } finally {
      updateChecking = false;
    }
  }

  function systemTheme(): "dark" | "light" {
    return window.matchMedia?.("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }

  function readUiTheme(): UiThemeMode {
    try {
      const saved = localStorage.getItem(THEME_KEY) ?? localStorage.getItem(THEME_KEY_LEGACY);
      if (saved === "light" || saved === "dark") return saved;
      if (saved === "auto") {
        // 旧「跟随系统」用户：按读取当时的系统值一次性落定并持久化，此后不跟随。
        const resolved = systemTheme();
        try {
          localStorage.setItem(THEME_KEY, resolved);
        } catch {
          /* ignore */
        }
        return resolved;
      }
    } catch {
      /* 隐私模式下读不了，仅本次会话生效 */
    }
    // 从没选过：深色（家族基线；2026-11-15 起不再跟随系统）
    return "dark";
  }

  function applyUiTheme(mode: UiThemeMode) {
    uiTheme = mode;
    document.documentElement.setAttribute("data-theme", mode);
  }

  function toggleUiTheme() {
    const next: UiThemeMode = uiTheme === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(THEME_KEY, next);
    } catch {
      /* 隐私模式下写不了 localStorage，仅本次会话生效 */
    }
    applyUiTheme(next);
  }

  function themeLabel(): string {
    return uiTheme === "light" ? t("themeModeLight") : t("themeModeDark");
  }

  /* 系统共享菜单（macOS）。共享的是**当前打开的图纸文件**本身 —— 而不是导出的
     PNG/PDF：导出是一次有副作用的落盘（要用户选路径），把它塞进共享里会让一次
     「分享」变成两个对话框。图纸发出去，对方装不装我们的软件都能看。 */
  async function shareCurrent() {
    if (!app.filePath) return;
    const result = await shareFiles((command, args) => invoke(command, args), [app.filePath]);
    if (result.status === "failed") setStatus(result.error ?? t("shareFailed"));
  }

  /* 命令面板（⌘K）的命令清单。与原生菜单的 menu-action 分发是同一批动作 ——
     面板里「适应窗口」与工具条那个按钮都落到 app.fitTick++，不另起实现。
     用 $derived 而不是普通 const：命令标题里带 t()，切语言要跟着变。 */
  const paletteCommands: PaletteCommand[] = $derived([
    { id: "open", title: t("open"), hint: "⌘O", group: t("cmdkGroupFile"), keywords: ["open", "drawing", "dxf", "dwg"], run: () => void pickFile() },
    { id: "export", title: t("exportTitle"), hint: "⌘E", group: t("cmdkGroupFile"), keywords: ["export", "png", "save"], run: () => (app.exportOpen = true) },
    ...(HAS_SHARE_SHEET && app.filePath
      ? [{ id: "share", title: t("shareDrawing"), group: t("cmdkGroupFile"), keywords: ["share", "airdrop", "send"], run: () => void shareCurrent() }]
      : []),
    { id: "fit-view", title: t("fitView"), group: t("cmdkGroupView"), keywords: ["fit", "zoom", "window"], run: () => app.fitTick++ },
    { id: "fit-content", title: t("fitContent"), group: t("cmdkGroupView"), keywords: ["fit", "content", "extents"], run: () => app.fitCoreTick++ },
    { id: "measure", title: t("measure"), group: t("cmdkGroupView"), keywords: ["measure", "distance"], run: toggleTool },
    { id: "measure-chain", title: t("chainTool"), group: t("cmdkGroupView"), keywords: ["chain", "area", "angle", "连续"], run: toggleChainTool },
    { id: "upright-text", title: t("uprightText"), group: t("cmdkGroupView"), keywords: ["text", "flip", "upright"], run: () => setUprightText(!app.uprightText) },
    { id: "panel", title: t("panel"), group: t("cmdkGroupView"), keywords: ["layers", "panel", "sidebar"], run: () => (app.panelOpen = !app.panelOpen) },
    { id: "theme", title: `${t("themeBtn")} · ${themeLabel()}`, group: t("cmdkGroupView"), keywords: ["theme", "dark", "light"], run: toggleUiTheme },
    {
      id: "lang",
      title: app.lang === "zh" ? "Switch to English" : "切换为中文",
      group: t("cmdkGroupApp"),
      keywords: ["language", "english", "chinese"],
      run: () => {
        const next = app.lang === "en" ? "zh" : "en";
        setLang(next);
        invoke("build_menu", { lang: next }).catch(() => {});
      },
    },
    { id: "license", title: t("licenseTitle"), group: t("cmdkGroupApp"), keywords: ["license", "activate"], run: openLicense },
    { id: "check-updates", title: t("updateCheck"), group: t("cmdkGroupApp"), keywords: ["update", "version"], run: () => void runUpdateCheck() },
    { id: "about", title: t("about"), group: t("cmdkGroupApp"), keywords: ["about", "version"], run: () => (app.aboutOpen = true) },
    { id: "website", title: t("website"), group: t("cmdkGroupApp"), keywords: ["website", "home"], run: () => { invoke("open_url", { url: "https://rocktier.com" }).catch(() => {}); } },
  ]);

  /** 打开 OS 交给我们的图纸（拖拽 / 文件关联 / 运行中打开事件），支持一次多张。 */
  function openPaths(paths: string[] | null | undefined) {
    void openFiles(paths);
  }

  onMount(() => {
    // 恢复上次选择的界面主题（2026-11-15 起两态：light ⇄ dark，取消「跟随系统」）
    applyUiTheme(readUiTheme());
    const unlisteners: Array<() => void> = [];
    let cancelled = false;
    let dragTimer: ReturnType<typeof setTimeout> | undefined;
    // If the component dies before `unlisten` resolves, drop the listener
    // immediately instead of leaving it attached to a dead view.
    const keep = (p: Promise<() => void>) =>
      p.then((u) => (cancelled ? u() : unlisteners.push(u))).catch(() => {});

    keep(
      getCurrentWindow().onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "enter" || p.type === "over") {
          app.dragging = true;
          // A drag cancelled with Esc leaves no `leave`/`drop` behind; without
          // this the drop overlay would cover the canvas forever.
          clearTimeout(dragTimer);
          dragTimer = setTimeout(() => (app.dragging = false), 1200);
        } else if (p.type === "leave" || p.type === "drop") {
          clearTimeout(dragTimer);
          app.dragging = false;
          if (p.type === "drop") openPaths(p.paths);
        }
      }),
    );

    // 家族标准菜单：按 UI 语言构建，自定义项经 menu-action 事件回到这里。
    invoke("build_menu", { lang: app.lang }).catch(() => {});
    keep(
      listen<string>("menu-action", (e) => {
        switch (e.payload) {
          case "open": void pickFile(); break;
          case "fit": app.fitTick++; break;
          case "fit-core": app.fitCoreTick++; break;
          case "panel": app.panelOpen = !app.panelOpen; break;
          case "theme": toggleUiTheme(); break;
          case "license": openLicense(); break;
          case "check-updates": app.updateOpen = true; void runUpdateCheck(); break;
          case "website": void invoke("open_url", { url: "https://rocktier.com/" }).catch(() => {}); break;
          case "feedback": void invoke("open_url", { url: "mailto:hello@rocktier.com" }).catch(() => {}); break;
        }
      }),
    );

    // 授权（家族 L6）：启动读一次试用状态；导出被拦时由 Rust 发 license-expired 事件
    //（命令层统一发），这里弹激活对话框并刷新状态。前端另有兜底：ExportDialog 的
    // catch 里判错误串含 LICENSE_EXPIRED 也开对话框，防事件丢失时只剩裸失败。
    refreshLicense();
    keep(
      onLicenseExpired(() => {
        openLicense();
      }),
    );

    // 卸载标记：配合下面的 keep() 清理
    let disposed = false;

    // Files opened before the UI existed (cold start) …
    invoke<string[]>("opened_files")
      .then((paths) => {
        // 组件已卸载则丢弃结果：否则卸载后仍会触发打开
        if (!disposed) openPaths(paths);
      })
      .catch(() => {});
    // … and while it was already running.
    keep(listen<string[]>("opened", (e) => openPaths(e.payload)));

    return () => {
      disposed = true;
      cancelled = true;
      clearTimeout(dragTimer);
      unlisteners.forEach((u) => u());
    };
  });
</script>

<div class="app">
  <header class="app-head">
    <div class="brand">
      <BrandMark />
      <span class="brand-word">Rocktier CAD Viewer</span>
      <span class="breath-lamp" data-state={lamp} aria-hidden="true">
        <span class="breath-lamp-core"></span>
      </span>
      <span class="brand-suffix">{t("tagline")}</span>
    </div>

    {#if app.filePath}
      <span class="file-chip" title={app.filePath}>{app.fileName}</span>
    {/if}

    <div class="head-actions">
      <!-- 空态时 EmptyState 已有同款「打开」主 CTA：页头不再并列一个一模一样的
         （2026-10-25 审计 D-78：两个一模一样的 Open drawing 主 CTA 并列） -->
    {#if app.scene}
      <button class="btn ghosty" disabled={app.loading} onclick={pickFile}>{t("open")}</button>
      <!-- 主操作只有一个（家族 §三.2）：导出。05-cad 设计稿把它做成实心主按钮，
           其余查看工具降级到第二行工具条。 -->
      <button class="btn" onclick={() => (app.exportOpen = true)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 3v11m0 0-4-4m4 4 4-4" />
          <path d="M5 19h14" />
        </svg>
        {t("exportTitle")}
      </button>
    {/if}
      <!-- 家族唯一主题按钮：.icon-btn（28×28 + 40×40 命中区），两态 light⇄dark，
           图标只做太阳 / 月亮（2026-11-15 用户令：取消「跟随系统」）。
           此前 CAD 只有显示菜单里的「主题」入口，界面上根本没有按钮。 -->
      <div class="cap-group">
        <button
          class="icon-btn"
          data-mode={uiTheme}
          title={`${t("themeBtn")} · ${themeLabel()}`}
          aria-label={`${t("themeBtn")}: ${themeLabel()}`}
          onclick={toggleUiTheme}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
          </svg>
        </button>
        <span class="cap-sep" aria-hidden="true"></span>
        <button
          class="icon-btn"
          title={t("langLabel")}
          aria-label={t("langLabel")}
          onclick={() => {
            const next = app.lang === "en" ? "zh" : "en";
            setLang(next);
            invoke("build_menu", { lang: next }).catch(() => {});
          }}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="9" />
            <ellipse cx="12" cy="12" rx="3.8" ry="9" />
            <path d="M3 12h18" />
          </svg>
        </button>
      </div>
      <button class="cmdk-pill" onclick={() => {
        const mac = /Mac/i.test(navigator.platform || navigator.userAgent);
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", bubbles: true, metaKey: mac, ctrlKey: !mac }));
      }} aria-label={t("cmdkPlaceholder")} title={t("cmdkPlaceholder")}>
        <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" strokeLinecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/></svg>
        <kbd>⌘K</kbd>
      </button>
      <button class="ghost" title={t("about")} aria-label={t("about")} onclick={() => (app.aboutOpen = true)}>i</button>
    </div>
  </header>

  <!-- 多图纸标签栏：只在 2 张以上时出现。单张时页头已有 file-chip，不重复占高。 -->
  {#if app.tabs.length > 1}
    <div class="tabstrip" role="tablist" aria-label={t("openDrawings")}>
      {#each app.tabs as tab, i}
        <div class="tab" class:active={i === app.activeTab}>
          <button
            class="tab-main"
            role="tab"
            aria-selected={i === app.activeTab}
            title={tab.path}
            onclick={() => switchTab(i)}
          >{tab.name}</button>
          <button
            class="tab-close"
            title={`${t("closeTab")}: ${tab.name}`}
            aria-label={`${t("closeTab")}: ${tab.name}`}
            onclick={() => closeTab(i)}
          >×</button>
        </div>
      {/each}
    </div>
  {/if}

  <!-- 第二行工具条（05-cad 设计稿 .toolbar）：只放真实存在的查看工具 ——
       适应窗口 / 适应内容 / 测距 / 文字转正 / 图层面板。右侧单位来自
       $INSUNITS（unitless 时不显示，不编造）。 -->
  {#if app.scene}
    <div class="toolbar tool-dock" role="toolbar" aria-label={t("toolbarLabel")}>
      <button
        class="tool"
        title={t("fitView")} aria-label={t("fitView")}
        onclick={() => app.fitTick++}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 9V4h5M20 15v5h-5" />
          <path d="M4 4l6 6M20 20l-6-6" />
        </svg>
      </button>
      <button
        class="tool"
        title={t("fitContent")} aria-label={t("fitContent")}
        onclick={() => app.fitCoreTick++}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" />
          <circle cx="12" cy="12" r="2.5" />
        </svg>
      </button>
      <div class="sep" aria-hidden="true"></div>
      <button
        class="tool"
        aria-pressed={app.tool === "measure"}
        title={t("measure")} aria-label={t("measure")}
        onclick={toggleTool}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21.3 8.7 15.3 14.7 9.3 8.7 15.3 2.7 21.3 8.7z" />
          <path d="m2.7 21.3 6-6" />
        </svg>
      </button>
      <button
        class="tool"
        aria-pressed={app.tool === "measureChain"}
        title={t("chainTool")} aria-label={t("chainTool")}
        onclick={toggleChainTool}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 18 9 6l5 9 7-12" />
          <circle cx="3" cy="18" r="1.5" /><circle cx="9" cy="6" r="1.5" /><circle cx="14" cy="15" r="1.5" /><circle cx="21" cy="3" r="1.5" />
        </svg>
      </button>
      <button
        class="tool"
        aria-pressed={app.uprightText}
        title={t("uprightText")} aria-label={t("uprightText")}
        onclick={() => setUprightText(!app.uprightText)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m5 7 7 10m0-10-7 10M6.2 14h11.6" />
          <path d="M17 3v4m0 0 1.8-1.8M17 7l-1.8-1.8" />
        </svg>
      </button>
      <div class="sep" aria-hidden="true"></div>
      <button
        class="tool"
        aria-pressed={app.panelOpen}
        title={t("panel")} aria-label={t("panel")}
        onclick={() => (app.panelOpen = !app.panelOpen)}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <line x1="15" y1="3" x2="15" y2="21" />
        </svg>
      </button>
      <div class="spacer"></div>
      {#if unitLabel(app.scene.meta.insunits)}
        <div class="units"><span>{t("units")}</span><b>{unitLabel(app.scene.meta.insunits)}</b></div>
      {/if}
    </div>
  {/if}

  <!-- main 地标 + 已加载时的文档标题 h1（视觉隐藏）；空态的可见 h1 在 EmptyState 里。
       两种状态互斥，任何时刻恰好一个 h1（2026-10-25 审计 D-78：整屏 0 个标题、无 main） -->
  <main class="app-body">
    {#if app.scene}
      <h1 class="visually-hidden">{app.fileName}</h1>
    {/if}
    <!-- 图层面板在画布左侧（05-cad 设计稿 .body 三栏的第一栏） -->
    {#if app.scene && app.panelOpen}
      <LayersPanel />
    {/if}
    <Stage onOpen={pickFile} />
  </main>

  {#if app.status}
    <div class="app-snackbar" role="status">{app.status}</div>
  {/if}

  <footer class="statusbar">
    {#if app.scene}
      {#if app.scene.meta.layouts.length > 1}
        <span class="layout-tabs">
          {#each app.scene.meta.layouts as lay, i}
            <button
              class="layout-tab"
              class:active={app.activeLayout === i}
              title={lay.name}
              onclick={() => (app.activeLayout = i)}
            >{lay.name}</button>
          {/each}
        </span>
      {/if}
      {#if app.loading}
        <span class="status-item">
          {t("opening")}{#if app.progress.pct >= 0} {Math.round(app.progress.pct)}%{/if}
        </span>
      {:else}
        <!-- 单布局时布局名并入结果句（多布局走上方 tabs），信息不丢 -->
        <span class="status-item">
          {app.scene.meta.layouts[0]?.name ? `${app.scene.meta.layouts[0].name} · ` : ""}{t("loaded")} · {formatCount(app.scene.meta.layers.length)} {t("layers")} · {formatDuration(app.scene.meta.parse_ms + app.scene.meta.convert_ms)}{app.scene.meta.was_dwg ? " (dwg)" : ""}
        </span>
      {/if}
      <span class="grow"></span>
      <span class="status-item mono">X {formatCoord(app.coords?.x ?? NaN, unitLabel(app.scene?.meta.insunits))}</span>
      <span class="status-item mono">Y {formatCoord(app.coords?.y ?? NaN, unitLabel(app.scene?.meta.insunits))}</span>
      {#if app.scene.meta.truncated}
        <!-- 中性色，不用红：家族 §5.2 红色只留给顶栏唯一呼吸灯。 -->
        <span class="status-item mono status-muted" title={t("truncatedHint")}>
          {t("truncated")}
        </span>
      {/if}
      {#if app.scene.meta.skipped > 0}
        <span class="status-item mono status-muted" title={t("skippedHint")}>
          {t("skipped")} {formatCount(app.scene.meta.skipped)}
        </span>
      {/if}
      <!-- 只在真的有字符丢失时出现（text_lost_chars > 0），GBK 正常中文图不报。
           这类图纸以前是静默显示方块，用户以为软件不支持中文。 -->
      {#if (app.scene.meta.text_lost_chars ?? 0) > 0}
        <span class="status-item mono status-muted" title={t("textLostHint")}>
          {t("textLost")} {formatCount(app.scene.meta.text_lost_chars ?? 0)}
        </span>
      {/if}
      <span class="status-item mono">{t("zoom")} {app.zoomPct}%</span>
      <span class="status-item mono">{t("segs")} {formatCount(app.scene.meta.segments)}</span>
      <span class="status-item mono">{t("texts")} {formatCount(app.scene.meta.text_count)}</span>
    {:else}
      {#if app.loading}
        <span class="status-item">
          {t("opening")}{#if app.progress.pct >= 0} {Math.round(app.progress.pct)}%{/if}
        </span>
      {:else}
        <!-- Offline is a feature, not a fault — neutral dot, red stays for in-progress. -->
        <span class="status-item"><i class="status-dot" aria-hidden="true"></i>{t("offline")}</span>
      {/if}
      <span class="grow"></span>
      <span class="status-item mono">v{VERSION}</span>
    {/if}
    <!-- License chip (family L6): shown only for the direct channel before it is
         activated — the Store build is charged by the Store, and an extra
         trial/purchase hint there reads as out-of-store purchasing to review.
         Activated builds render nothing; the Help menu keeps a permanent entry. -->
    {#if app.license && app.license.channel === "direct" && app.license.status !== "licensed"}
      <!-- 徽标颜色统一由 .badge-license（母版 tokens.css）负责，试用/过期同色，
           不再用 expired 修饰类切品牌红（旧 3.98:1 不达 AA）。 -->
      <button
        class="badge-license"
        title={app.license.status === "expired"
          ? (app.lang === "zh" ? "试用已结束 —— 点击激活" : "Trial ended — click to activate")
          : (app.lang === "zh" ? `免费试用中，还剩 ${app.license.daysLeft} 天` : `Free trial, ${app.license.daysLeft} day(s) left`)}
        onclick={openLicense}
      >
        {app.license.status === "expired"
          ? (app.lang === "zh" ? "未激活" : "Not activated")
          : (app.lang === "zh" ? `试用剩 ${app.license.daysLeft} 天` : `Trial · ${app.license.daysLeft}d`)}
      </button>
    {/if}

  </footer>

  <AboutDialog />
  <ExportDialog />
  <LicenseDialog />
  <!-- 检查更新：入口在帮助菜单「检查更新…」，结果弹 UpdateDialog。
       footer 常驻入口已移除（用户要求入口全部收进菜单）。 -->
  <UpdateDialog state={updateState} result={updateResult} currentVersion={APP_VERSION} />
  <CommandPalette commands={paletteCommands} />
</div>
