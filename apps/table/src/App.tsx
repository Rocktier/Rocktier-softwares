import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as pickPath } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { getInitialLang, storeLang, type Lang } from "./i18n";
import type {
  ColumnFilter,
  FilterLogic,
  IndexProgress,
  LicenseInfo,
  OpenResult,
  SearchHit,
  SessionInfo,
  SortSpec,
  ViewStatus,
  ViewTransform,
} from "./types";
import * as api from "./services/api";
import { describeError } from "./lib/errors";
import { computeVisibleColumns, cycleSort, formatBytes, formatCount, isSpreadsheetPath, normalizeSummary } from "./lib/table-utils";
import { EmptyState } from "./components/EmptyState";
import { StatusBar, Toolbar } from "./components/Toolbar";
import { FindBar } from "./components/FindBar";
import { VirtualGrid, type GotoTarget } from "./components/VirtualGrid";
import { ExportDialog } from "./components/ExportDialog";
import { LicenseDialog } from "./components/LicenseDialog";
import { ColumnProfiler } from "./components/ColumnProfiler";
import { SheetRescueDialog } from "./components/SheetRescueDialog";
import { FilterPanel, ColumnsPanel } from "./components/ViewPanels";
import { MergeSplitDialog } from "./components/MergeSplitDialog";
import { DiffDialog } from "./components/DiffDialog";
import { NormalizeDialog } from "./components/NormalizeDialog";

type Theme = "dark" | "light";

const EMPTY_VIEW: ViewTransform = {
  sort: null,
  filters: [],
  logic: "and",
  hiddenCols: [],
  colOrder: [],
  frozenCols: 0,
  headerRow: 0,
};

function getInitialTheme(): Theme {
  try {
    const saved = localStorage.getItem("rocktier.theme") ?? localStorage.getItem("rocktier-table-theme");
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // ignore
  }
  try {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function proActive(info: LicenseInfo | null): boolean {
  if (!info) return false;
  return !info.enforcing || info.status !== "expired";
}

let reviewRequested = false;
function requestReviewOnce() {
  if (reviewRequested) return;
  reviewRequested = true;
  invoke("request_app_review").catch(() => { reviewRequested = false; });
}

export default function App() {
  const [lang, setLang] = useState<Lang>(() => getInitialLang());
  const [theme, setTheme] = useState<Theme>(() => getInitialTheme());
  const [license, setLicense] = useState<LicenseInfo | null>(null);
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [seed, setSeed] = useState<{ job: number; rows: string[][] } | null>(null);
  const [progress, setProgress] = useState<IndexProgress | null>(null);
  const [opening, setOpening] = useState(false);
  const [encodingChoice, setEncodingChoice] = useState("auto");
  const [delimiterChoice, setDelimiterChoice] = useState("auto");
  const [findOpen, setFindOpen] = useState(false);
  const [findHits, setFindHits] = useState<SearchHit[]>([]);
  const [rawFindHits, setRawFindHits] = useState<SearchHit[]>([]);
  const [gotoTarget, setGotoTarget] = useState<GotoTarget | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [licenseOpen, setLicenseOpen] = useState(false);
  const [mergeSplitOpen, setMergeSplitOpen] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [viewTransform, setViewTransform] = useState<ViewTransform>(EMPTY_VIEW);
  const [viewStatus, setViewStatus] = useState<ViewStatus | null>(null);
  const [viewVersion, setViewVersion] = useState(0);
  const [rowMenu, setRowMenu] = useState<{ origRow: number; x: number; y: number } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [profileColumn, setProfileColumn] = useState<number | null>(null);
  const [normalizePath, setNormalizePath] = useState<string | null>(null);
  const [rescuePath, setRescuePath] = useState<string | null>(null);

  const sessionRef = useRef<SessionInfo | null>(null);
  sessionRef.current = session;
  const licenseRef = useRef<LicenseInfo | null>(null);
  licenseRef.current = license;
  const langRef = useRef(lang);
  langRef.current = lang;
  const topRowRef = useRef(0);
  const gotoNonceRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const viewTransformRef = useRef<ViewTransform>(EMPTY_VIEW);
  const viewStatusRef = useRef<ViewStatus | null>(null);
  viewStatusRef.current = viewStatus;
  const viewNonceRef = useRef(0);
  const mergeSplitOpenRef = useRef(false);
  mergeSplitOpenRef.current = mergeSplitOpen;

  const zh = lang === "zh";

  const showToast = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("rocktier.theme", theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
    storeLang(lang);
    api.setMenuLanguage(lang).catch(() => {});
  }, [lang]);

  const resetViewLocal = useCallback((headerRow: number) => {
    viewNonceRef.current += 1;
    api.cancelViewTransform().catch(() => {});
    const next = { ...EMPTY_VIEW, headerRow };
    viewTransformRef.current = next;
    setViewTransform(next);
    setViewStatus(null);
    setViewVersion(0);
    setFilterOpen(false);
    setColumnsOpen(false);
    setRowMenu(null);
  }, []);

  const applyOpen = useCallback(
    (res: OpenResult, resetChoices: boolean) => {
      setSession(res.info);
      sessionRef.current = res.info;
      setSeed({ job: res.info.job, rows: res.rows.rows });
      setProgress(null);
      setFindHits([]);
      setRawFindHits([]);
      setFindOpen(false);
      setProfileColumn(null);
      setRescuePath(null);
      setNormalizePath(null);
      resetViewLocal(res.info.headerRow);
      topRowRef.current = 0;
      if (resetChoices) {
        setEncodingChoice("auto");
        setDelimiterChoice("auto");
      }
    },
    [resetViewLocal],
  );

  const applyViewTransform = useCallback(
    async (next: ViewTransform) => {
      const nonce = viewNonceRef.current + 1;
      viewNonceRef.current = nonce;
      viewTransformRef.current = next;
      setViewTransform(next);
      const wasActive = viewStatusRef.current?.active ?? false;
      setViewStatus({
        active: wasActive,
        matchedRows: viewStatusRef.current?.matchedRows ?? 0,
        totalRows: sessionRef.current?.totalRows ?? 0,
        cancelled: false,
        building: true,
      });
      try {
        const res = await api.setViewTransform(next);
        if (nonce !== viewNonceRef.current) return;
        if (res.cancelled) {
          const cancelledStatus: ViewStatus = {
            active: wasActive,
            matchedRows: viewStatusRef.current?.matchedRows ?? 0,
            totalRows: sessionRef.current?.totalRows ?? 0,
            cancelled: true,
            building: false,
          };
          viewStatusRef.current = cancelledStatus;
          setViewStatus(cancelledStatus);
          return;
        }
        const status: ViewStatus = { ...res, building: false };
        viewStatusRef.current = status;
        setViewStatus(status);
        if (res.active || wasActive) setViewVersion((v) => v + 1);
      } catch (e) {
        if (nonce !== viewNonceRef.current) return;
        setViewStatus((prev) => (prev ? { ...prev, building: false } : null));
        showToast(describeError(e, langRef.current));
      }
    },
    [showToast],
  );

  const resetView = useCallback(() => {
    void applyViewTransform({ ...EMPTY_VIEW, headerRow: sessionRef.current?.headerRow ?? 0 });
  }, [applyViewTransform]);

  const openPath = useCallback(
    async (path: string) => {
      setOpening(true);
      try {
        const res = await api.openFile(path);
        applyOpen(res, true);
      } catch (e) {
        showToast(describeError(e, langRef.current));
      } finally {
        setOpening(false);
      }
    },
    [applyOpen, showToast],
  );

  const openSample = useCallback(async () => {
    setOpening(true);
    try {
      const res = await api.openSample();
      applyOpen(res, true);
    } catch (e) {
      showToast(describeError(e, langRef.current));
    } finally {
      setOpening(false);
    }
  }, [applyOpen, showToast]);

  const pickFile = useCallback(async () => {
    try {
      const selected = await pickPath({
        multiple: false,
        title: langRef.current === "zh" ? "打开 CSV / TSV / Excel" : "Open CSV / TSV / Excel",
        filters: [
          { name: "Tables", extensions: ["csv", "tsv", "tab", "txt", "xlsx", "xls"] },
        ],
      });
      if (typeof selected === "string" && selected) await openPath(selected);
    } catch (e) {
      showToast(describeError(e, langRef.current));
    }
  }, [openPath, showToast]);

  const reopen = useCallback(
    async (encoding: string, delimiter: string) => {
      if (!sessionRef.current) return;
      setOpening(true);
      try {
        const res = await api.reopenSession(encoding === "auto" ? null : encoding, delimiter === "auto" ? null : delimiter);
        applyOpen(res, false);
      } catch (e) {
        showToast(describeError(e, langRef.current));
      } finally {
        setOpening(false);
      }
    },
    [applyOpen, showToast],
  );

  const onEncodingChange = (value: string) => {
    setEncodingChoice(value);
    if (value === "auto" && delimiterChoice === "auto") return;
    void reopen(value, delimiterChoice);
  };

  const onDelimiterChange = (value: string) => {
    setDelimiterChoice(value);
    if (value === "auto" && encodingChoice === "auto") return;
    void reopen(encodingChoice, value);
  };

  const onSheetChange = useCallback(
    async (sheet: string) => {
      if (!sessionRef.current || sheet === sessionRef.current.activeSheet) return;
      setOpening(true);
      try {
        const res = await api.switchSheet(sheet);
        applyOpen(res, false);
      } catch (e) {
        showToast(describeError(e, langRef.current));
      } finally {
        setOpening(false);
      }
    },
    [applyOpen, showToast],
  );

  const setHeaderRowFromGrid = useCallback(
    async (origRow: number) => {
      const cur = sessionRef.current;
      setRowMenu(null);
      if (!cur) return;
      const target = cur.headerRow + 1 + origRow;
      setOpening(true);
      try {
        const res = await api.setHeaderRow(target);
        applyOpen(res, false);
        showToast(
          langRef.current === "zh"
            ? `已跳过上方 ${formatCount(target)} 行，设为表头`
            : `Skipped ${formatCount(target)} row(s) above — set as header`,
        );
      } catch (e) {
        showToast(describeError(e, langRef.current));
      } finally {
        setOpening(false);
      }
    },
    [applyOpen, showToast],
  );

  const applyLicense = useCallback(
    async (next: LicenseInfo) => {
      const prev = licenseRef.current;
      const prevPro = prev ? proActive(prev) : null;
      const nextPro = proActive(next);
      licenseRef.current = next;
      setLicense(next);
      if (prevPro !== null && prevPro !== nextPro && sessionRef.current) {
        setOpening(true);
        try {
          const res = await api.reopenSession(null, null);
          applyOpen(res, false);
        } catch (e) {
          showToast(describeError(e, langRef.current));
        } finally {
          setOpening(false);
        }
      }
    },
    [applyOpen, showToast],
  );

  const refreshLicense = useCallback(async () => {
    try {
      const next = await api.licenseStatus();
      await applyLicense(next);
    } catch {
      // 许可状态读取失败不阻塞表格浏览。
    }
  }, [applyLicense]);

  useEffect(() => {
    void refreshLicense();
  }, [refreshLicense]);

  const openLicenseDialog = useCallback(() => {
    if (licenseRef.current && licenseRef.current.channel === "store") return;
    setLicenseOpen(true);
  }, []);

  const actionsRef = useRef({
    pickFile: () => {},
    openSample: () => {},
    openExport: () => {},
    toggleFind: () => {},
    openLicense: () => {},
    openWebsite: () => {},
    openSupport: () => {},
    licenseExpired: () => {},
  });
  actionsRef.current = {
    pickFile: () => void pickFile(),
    openSample: () => void openSample(),
    openExport: () => {
      if (sessionRef.current) setExportOpen(true);
      else showToast(describeError("NO_SESSION", langRef.current));
    },
    toggleFind: () => {
      if (sessionRef.current) setFindOpen((v) => !v);
    },
    openLicense: openLicenseDialog,
    openWebsite: () => void api.openUrl("https://rocktier.com").catch(() => {}),
    openSupport: () => void api.openUrl(api.SUPPORT_URL).catch(() => {}),
    licenseExpired: () => {
      void refreshLicense();
      openLicenseDialog();
    },
  };

  const openPathRef = useRef(openPath);
  openPathRef.current = openPath;

  const reapplyViewRef = useRef<() => void>(() => {});
  reapplyViewRef.current = () => {
    const t = viewTransformRef.current;
    if (t.sort || t.filters.length > 0) void applyViewTransform(t);
  };

  useEffect(() => {
    let disposed = false;
    const unsubs: Array<() => void> = [];
    const keep = (p: Promise<() => void>) => {
      void p
        .then((un) => {
          if (disposed) un();
          else unsubs.push(un);
        })
        .catch(() => {});
    };
    keep(
      api.onMenuAction((id) => {
        const a = actionsRef.current;
        switch (id) {
          case "open":
            a.pickFile();
            break;
          case "export":
            a.openExport();
            break;
          case "find":
            a.toggleFind();
            break;
          case "license":
            a.openLicense();
            break;
          case "website":
            a.openWebsite();
            break;
          case "support":
            a.openSupport();
            break;
          default:
            break;
        }
      }),
    );
    keep(
      api.onIndexProgress((p) => {
        setProgress(p);
        setSession((prev) => {
          if (!prev || prev.job !== p.job) return prev;
          return {
            ...prev,
            totalRows: p.totalRows,
            columns: p.columns,
            warnings: p.warnings,
            complete: p.complete,
            capped: p.capped,
          };
        });
      }),
    );
    keep(api.onLicenseExpired(() => actionsRef.current.licenseExpired()));
    keep(
      api.onDragDrop((path) => {
        setDragging(false);
        if (mergeSplitOpenRef.current) return;
        void openPathRef.current(path);
      }),
    );
    keep(api.onDragEnter(() => setDragging(true)));
    keep(api.onDragLeave(() => setDragging(false)));
    return () => {
      disposed = true;
      unsubs.forEach((un) => un());
    };
  }, []);

  useEffect(() => {
    if (session?.complete) reapplyViewRef.current();
  }, [session?.job, session?.complete]);

  useEffect(() => {
    if (!rowMenu) return;
    const close = () => setRowMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRowMenu(null);
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [rowMenu]);

  const handleTopRow = useCallback((row: number) => {
    topRowRef.current = row;
  }, []);

  const handleFindGoTo = useCallback(async (row: number, col: number) => {
    let targetRow = row;
    let targetCol = col;
    if (viewStatusRef.current?.active) {
      try {
        const mapped = await api.mapRowsToView([row]);
        const vr = mapped[0];
        if (vr === null || vr === undefined) return;
        targetRow = vr;
        const cur = sessionRef.current;
        if (cur) {
          const vt = viewTransformRef.current;
          const visible = computeVisibleColumns(cur.columns, vt.hiddenCols, vt.colOrder);
          const idx = visible.indexOf(col);
          targetCol = idx >= 0 ? idx : 0;
        }
      } catch {
        return;
      }
    }
    gotoNonceRef.current += 1;
    setGotoTarget({ row: targetRow, col: targetCol, nonce: gotoNonceRef.current });
  }, []);

  useEffect(() => {
    if (rawFindHits.length === 0) {
      setFindHits([]);
      return;
    }
    if (!viewStatus?.active) {
      setFindHits(rawFindHits);
      return;
    }
    let cancelled = false;
    api
      .mapRowsToView(rawFindHits.map((h) => h.row))
      .then((mapped) => {
        if (cancelled) return;
        const next: SearchHit[] = [];
        rawFindHits.forEach((hit, i) => {
          const vr = mapped[i];
          if (vr === null || vr === undefined) return;
          next.push({ ...hit, row: vr });
        });
        setFindHits(next);
      })
      .catch(() => {
        if (!cancelled) setFindHits([]);
      });
    return () => {
      cancelled = true;
    };
  }, [rawFindHits, viewStatus?.active, viewVersion, session?.job]);

  const handleSortClick = useCallback(
    (col: number) => {
      const cur = viewTransformRef.current;
      const nextSort: SortSpec | null = cycleSort(cur.sort ?? null, col);
      void applyViewTransform({
        ...cur,
        sort: nextSort,
        headerRow: sessionRef.current?.headerRow ?? cur.headerRow,
      });
    },
    [applyViewTransform],
  );

  const handleFiltersChange = useCallback(
    (filters: ColumnFilter[], logic: FilterLogic) => {
      const cur = viewTransformRef.current;
      void applyViewTransform({
        ...cur,
        filters,
        logic,
        headerRow: sessionRef.current?.headerRow ?? cur.headerRow,
      });
    },
    [applyViewTransform],
  );

  const handleColumnsChange = useCallback(
    (hiddenCols: number[], colOrder: number[], frozenCols: number) => {
      const cur = viewTransformRef.current;
      void applyViewTransform({
        ...cur,
        hiddenCols,
        colOrder,
        frozenCols,
        headerRow: sessionRef.current?.headerRow ?? cur.headerRow,
      });
    },
    [applyViewTransform],
  );

  const indexing = !!session && !!progress && progress.job === session.job && !progress.complete && !progress.capped;
  const progressPercent = progress?.percent ?? 0;

  const viewDirty =
    viewTransform.filters.length > 0 ||
    !!viewTransform.sort ||
    viewTransform.hiddenCols.length > 0 ||
    viewTransform.colOrder.length > 0 ||
    viewTransform.frozenCols > 0;
  const displayedRows = viewStatus?.active ? viewStatus.matchedRows : session?.totalRows ?? 0;
  const visibleColumnCount = useMemo(
    () =>
      session
        ? computeVisibleColumns(session.columns, viewTransform.hiddenCols, viewTransform.colOrder).length
        : 0,
    [session, viewTransform.hiddenCols, viewTransform.colOrder],
  );

  return (
    <div className="app">
      <header className="titlebar">
        <div className="titlebar-drag-region" data-tauri-drag-region>
          <span className="titlebar-brand" data-tauri-drag-region>
            Rocktier Table
          </span>
          {session && (
            <span className="titlebar-doc" data-tauri-drag-region title={session.path ?? session.name}>
              {session.name}
              {session.sheets.length > 1 && session.activeSheet ? ` · ${session.activeSheet}` : ""}
            </span>
          )}
        </div>
        <div className="titlebar-actions">
          <button
            type="button"
            className="t-title-btn"
            onClick={() => setLang(lang === "zh" ? "en" : "zh")}
            aria-label={zh ? "Switch to English" : "切换到中文"}
          >
            {zh ? "EN" : "中文"}
          </button>
          <button
            type="button"
            className="t-title-btn"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            aria-label={zh ? "切换主题" : "Toggle theme"}
          >
            {theme === "dark" ? (zh ? "浅色" : "Light") : zh ? "深色" : "Dark"}
          </button>
        </div>
      </header>

      {session ? (
        <>
          <Toolbar
            lang={lang}
            session={session}
            encodingChoice={encodingChoice}
            delimiterChoice={delimiterChoice}
            findOpen={findOpen}
            busy={opening}
            onOpen={() => void pickFile()}
            onEncodingChange={onEncodingChange}
            onDelimiterChange={onDelimiterChange}
            onToggleFind={() => setFindOpen((v) => !v)}
            onExport={() => setExportOpen(true)}
            onSheetChange={(sheet) => void onSheetChange(sheet)}
            filterCount={viewTransform.filters.length}
            filterOpen={filterOpen}
            onToggleFilter={() => {
              setFilterOpen((v) => !v);
              if (!filterOpen) setColumnsOpen(false);
            }}
            columnsOpen={columnsOpen}
            onToggleColumns={() => {
              setColumnsOpen((v) => !v);
              if (!columnsOpen) setFilterOpen(false);
            }}
            hiddenCount={Math.max(0, session.columns - visibleColumnCount)}
            frozenCols={viewTransform.frozenCols}
            onOpenMergeSplit={() => setMergeSplitOpen(true)}
            onOpenDiff={() => setDiffOpen(true)}
            onOpenNormalize={() => {
              const path = sessionRef.current?.path;
              if (path && /\.xlsx$/i.test(path)) setNormalizePath(path);
            }}
            onOpenRescue={() => {
              const path = sessionRef.current?.path;
              if (path && (isSpreadsheetPath(path) || /\.(csv|tsv|tab|txt)$/i.test(path))) {
                setRescuePath(path);
              }
            }}
          />
          {filterOpen && (
            <FilterPanel
              lang={lang}
              session={session}
              filters={viewTransform.filters}
              logic={viewTransform.logic}
              busy={opening || !!viewStatus?.building}
              onChange={handleFiltersChange}
              onClose={() => setFilterOpen(false)}
            />
          )}
          {columnsOpen && (
            <ColumnsPanel
              lang={lang}
              session={session}
              hiddenCols={viewTransform.hiddenCols}
              colOrder={viewTransform.colOrder}
              frozenCols={viewTransform.frozenCols}
              busy={opening}
              onChange={handleColumnsChange}
              onClose={() => setColumnsOpen(false)}
            />
          )}
          {findOpen && (
            <FindBar
              lang={lang}
              getFromRow={() => (viewStatusRef.current?.active ? 0 : topRowRef.current)}
              onClose={() => setFindOpen(false)}
              onGoTo={(row, col) => void handleFindGoTo(row, col)}
              onHitsChange={setRawFindHits}
              onError={showToast}
            />
          )}
          <main className="t-main">
            <VirtualGrid
              lang={lang}
              session={session}
              seed={viewVersion === 0 ? seed : null}
              goto={gotoTarget}
              hits={findHits}
              onTopRowChange={handleTopRow}
              onToast={showToast}
              onColumnClick={setProfileColumn}
              activeProfileColumn={profileColumn}
              hiddenCols={viewTransform.hiddenCols}
              colOrder={viewTransform.colOrder}
              frozenCols={viewTransform.frozenCols}
              sort={viewTransform.sort ?? null}
              onSortClick={handleSortClick}
              onRowContextMenu={(origRow, x, y) => {
                setRowMenu({ origRow, x: Math.min(x, window.innerWidth - 240), y: Math.min(y, window.innerHeight - 100) });
              }}
              rowCount={displayedRows}
              viewKey={viewVersion}
            />
            {profileColumn !== null && profileColumn < Math.max(1, session.columns) && (
              <ColumnProfiler
                key={`${session.job}-${profileColumn}`}
                lang={lang}
                session={session}
                column={profileColumn}
                onClose={() => setProfileColumn(null)}
              />
            )}
          </main>
          <StatusBar
            lang={lang}
            session={session}
            indexing={indexing}
            progressPercent={progressPercent}
            license={license}
            onUpgrade={openLicenseDialog}
            viewStatus={viewStatus}
            canResetView={viewDirty || !!viewStatus?.active}
            onResetView={resetView}
          />
        </>
      ) : (
        <>
          <main className="t-main t-main-empty">
            <EmptyState lang={lang} busy={opening} onOpen={() => void pickFile()} onSample={() => void openSample()} />
          </main>
          <StatusBar
            lang={lang}
            session={null}
            indexing={false}
            progressPercent={0}
            license={license}
            onUpgrade={openLicenseDialog}
          />
        </>
      )}

      {exportOpen && session && (
        <ExportDialog
          lang={lang}
          session={session}
          view={viewTransform}
          viewActive={viewDirty}
          onClose={() => setExportOpen(false)}
          onExported={(res) => {
            requestReviewOnce();
            const parts = res.files?.length ?? 1;
            showToast(
              zh
                ? `已导出 ${formatCount(res.rows)} 行 · ${formatBytes(res.bytes)}${parts > 1 ? ` · ${parts} 个文件` : ""}`
                : `Exported ${formatCount(res.rows)} rows · ${formatBytes(res.bytes)}${parts > 1 ? ` · ${parts} files` : ""}`,
            );
          }}
          onNeedLicense={openLicenseDialog}
        />
      )}
      {diffOpen && (
        <DiffDialog
          lang={lang}
          session={session}
          view={viewTransform}
          onClose={() => setDiffOpen(false)}
          onDone={showToast}
          onNeedLicense={openLicenseDialog}
        />
      )}
      {mergeSplitOpen && (
        <MergeSplitDialog
          lang={lang}
          session={session}
          onClose={() => setMergeSplitOpen(false)}
          onDone={showToast}
        />
      )}
      {normalizePath && session && (
        <NormalizeDialog
          lang={lang}
          path={normalizePath}
          sheet={session.activeSheet || null}
          onClose={() => setNormalizePath(null)}
          onDone={(res) => {
            setNormalizePath(null);
            void api
              .openFile(res.path)
              .then((r) => {
                applyOpen(r, true);
                showToast(normalizeSummary(res, lang === "zh"));
              })
              .catch((e: unknown) => showToast(describeError(e, lang)));
          }}
        />
      )}
      {rescuePath && (
        <SheetRescueDialog
          lang={lang}
          path={rescuePath}
          onClose={() => setRescuePath(null)}
          onRescued={(res) => {
            const fixed = res.locked + res.images;
            showToast(
              fixed > 0
                ? zh
                  ? `Sheet Rescue 已修复 ${formatCount(fixed)} 处 · ${formatBytes(res.bytes)}`
                  : `Sheet Rescue repaired ${formatCount(fixed)} issue(s) · ${formatBytes(res.bytes)}`
                : zh
                  ? `Sheet Rescue 已导出 · ${formatBytes(res.bytes)}`
                  : `Sheet Rescue exported · ${formatBytes(res.bytes)}`,
            );
          }}
        />
      )}
      {licenseOpen && (
        <LicenseDialog
          lang={lang}
          info={license}
          onClose={() => setLicenseOpen(false)}
          onLicense={(info) => void applyLicense(info)}
        />
      )}
      {rowMenu && session && (
        <div
          className="t-context-menu"
          role="menu"
          style={{ left: rowMenu.x, top: rowMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="t-context-item"
            onClick={() => void setHeaderRowFromGrid(rowMenu.origRow)}
          >
            {zh
              ? `设为表头行（跳过上方 ${formatCount(session.headerRow + 1 + rowMenu.origRow)} 行）`
              : `Set as header row (skip ${formatCount(session.headerRow + 1 + rowMenu.origRow)} row(s) above)`}
          </button>
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {dragging && !mergeSplitOpen && <div className="t-drop-overlay">{zh ? "松开以打开文件" : "Drop to open"}</div>}
    </div>
  );
}
