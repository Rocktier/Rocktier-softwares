import { useCallback, useEffect, useRef, useState } from "react";
import { open as pickPath } from "@tauri-apps/plugin-dialog";
import { invoke } from "@tauri-apps/api/core";
import { getInitialLang, storeLang, type Lang } from "./i18n";
import type { IndexProgress, LicenseInfo, OpenResult, SearchHit, SessionInfo } from "./types";
import * as api from "./services/api";
import { describeError } from "./lib/errors";
import { formatBytes, formatCount, isSpreadsheetPath } from "./lib/table-utils";
import { EmptyState } from "./components/EmptyState";
import { StatusBar, Toolbar } from "./components/Toolbar";
import { FindBar } from "./components/FindBar";
import { VirtualGrid, type GotoTarget } from "./components/VirtualGrid";
import { ExportDialog } from "./components/ExportDialog";
import { LicenseDialog } from "./components/LicenseDialog";
import { ColumnProfiler } from "./components/ColumnProfiler";
import { SheetRescueDialog } from "./components/SheetRescueDialog";

type Theme = "dark" | "light";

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
  const [gotoTarget, setGotoTarget] = useState<GotoTarget | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [licenseOpen, setLicenseOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [profileColumn, setProfileColumn] = useState<number | null>(null);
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

  const applyOpen = useCallback((res: OpenResult, resetChoices: boolean) => {
    setSession(res.info);
    sessionRef.current = res.info;
    setSeed({ job: res.info.job, rows: res.rows.rows });
    setProgress(null);
    setFindHits([]);
    setFindOpen(false);
    setProfileColumn(null);
    setRescuePath(null);
    topRowRef.current = 0;
    if (resetChoices) {
      setEncodingChoice("auto");
      setDelimiterChoice("auto");
    }
  }, []);

  const openPath = useCallback(
    async (path: string) => {
      if (isSpreadsheetPath(path)) {
        setRescuePath(path);
        return;
      }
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
        title: langRef.current === "zh" ? "打开 CSV / TSV 或修复 Excel" : "Open CSV / TSV or repair Excel",
        filters: [
          { name: "CSV / TSV", extensions: ["csv", "tsv", "tab", "txt"] },
          { name: "Excel (Sheet Rescue)", extensions: ["xlsx", "xls"] },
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
        if (isSpreadsheetPath(path)) setRescuePath(path);
        else void openPathRef.current(path);
      }),
    );
    keep(api.onDragEnter(() => setDragging(true)));
    keep(api.onDragLeave(() => setDragging(false)));
    return () => {
      disposed = true;
      unsubs.forEach((un) => un());
    };
  }, []);

  const handleTopRow = useCallback((row: number) => {
    topRowRef.current = row;
  }, []);

  const handleFindGoTo = useCallback((row: number, col: number) => {
    gotoNonceRef.current += 1;
    setGotoTarget({ row, col, nonce: gotoNonceRef.current });
  }, []);

  const indexing = !!session && !!progress && progress.job === session.job && !progress.complete && !progress.capped;
  const progressPercent = progress?.percent ?? 0;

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
          />
          {findOpen && (
            <FindBar
              lang={lang}
              getFromRow={() => topRowRef.current}
              onClose={() => setFindOpen(false)}
              onGoTo={handleFindGoTo}
              onHitsChange={setFindHits}
              onError={showToast}
            />
          )}
          <main className="t-main">
            <VirtualGrid
              lang={lang}
              session={session}
              seed={seed}
              goto={gotoTarget}
              hits={findHits}
              onTopRowChange={handleTopRow}
              onToast={showToast}
              onColumnClick={setProfileColumn}
              activeProfileColumn={profileColumn}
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
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
      {dragging && <div className="t-drop-overlay">{zh ? "松开以打开文件" : "Drop to open"}</div>}
    </div>
  );
}
