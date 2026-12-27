import { useState, useEffect, useCallback, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import Calendar from "./Calendar";
import Editor from "./Editor";
import { LicenseDialog } from "./LicenseDialog";
import { UpdateDialog } from "./UpdateDialog";
import { checkForUpdates, currentVersion, type UpdateResult, type UpdateState } from "../services/updates";
import Sidebar from "./Sidebar";
import SearchView from "./SearchView";
import Settings from "./Settings";
import Timeline from "./Timeline";
import { todayISO } from "../utils/date";
import {
  AUTO_LOCK_EVENT,
  autoLockIdleMs,
  isQuickLockShortcut,
  readAutoLockMode,
  type AutoLockMode,
} from "../utils/autoLock";
import {
  licenseStatus,
  onLicenseExpired,
  revalidateLicence,
  type LicenseInfo,
} from "../services/license";

type View = "today" | "calendar" | "timeline" | "search" | "settings";

/** 打包时写死，与 tag 同源 —— 不会出现系统里装着新版本而代码里写着旧版本的错位。 */
const APP_VERSION = currentVersion();

interface Props {
  onLock: () => void;
}

export default function AppShell({ onLock }: Props) {
  const [view, setView] = useState<View>("today");
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [sidebarVisible, setSidebarVisible] = useState(true);
  /** 编辑器之外的「上一个视图」——「完成」按钮回到这里（默认时光轴）。
   *  只记非编辑器视图：从设置页进来、按下完成，不该被弹回设置。 */
  const [returnView, setReturnView] = useState<View>("timeline");

  /* L6 家族授权：试用状态 + 到期被拦时的激活对话框。
     事件链为主（Rust 在闸门处 emit），catch 里的错误码判定为双保险 —— 与
     FAMILY-LICENSE.md §2「命令层是唯一入口」一致：两道都漏才会漏。 */
  const [license, setLicense] = useState<LicenseInfo | null>(null);
  const [licenseOpen, setLicenseOpen] = useState(false);
  /* B1：吊销复检判定 revoked 时置位，激活框顶部显示「许可已被吊销」专属通告 ——
     回执已清、info 与试用到期无从区分，verdict 是唯一可靠的传递点。 */
  const [licenseRevoked, setLicenseRevoked] = useState(false);

  const refreshLicense = useCallback(() => {
    licenseStatus()
      .then(setLicense)
      .catch(() => {
        /* 拿不到状态就当作「无授权信息」：不弹窗、不显示胶囊。
           取不到目录不该变成一次锁死（与 Rust 侧失败安全同向）。 */
      });
  }, []);

  /* 打开许可弹窗的唯一入口：侧栏购买徽标与 license-expired 事件共用，
     打开时顺带刷新状态（购买成功后 StoreKit 回执要重新读一遍才落地）。 */
  const openLicense = useCallback(() => {
    refreshLicense();
    setLicenseOpen(true);
  }, [refreshLicense]);

  useEffect(() => {
    refreshLicense();
    const un = onLicenseExpired(openLicense);
    return () => {
      void un.then((fn) => fn()).catch(() => {});
    };
  }, [refreshLicense, openLicense]);

  /* 更新检查。状态只由用户点击推进 —— 没有任何 effect 会自动发起联网请求，
     这是「除非你要求，应用不会联网」这条承诺的落点。 */
  const [updateState, setUpdateState] = useState<UpdateState>("idle");
  const [updateResult, setUpdateResult] = useState<UpdateResult | null>(null);
  /* 结果框的开合。只由菜单「检查更新…」打开 —— 右下角常驻入口已移除
     （fixed 定位不稳定，容易盖住底部内容，Compressor v0.1.10 实测复现）。 */
  const [updateOpen, setUpdateOpen] = useState(false);
  const updateChecking = useRef(false);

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

  const navigate = useCallback((next: View) => {
    if (next !== "today") setReturnView(next);
    setView(next);
  }, []);

  const toggleSidebar = useCallback(() => {
    setSidebarVisible((v) => !v);
  }, []);

  const handleDateSelect = (date: string) => {
    setSelectedDate(date);
    setView("today");
  };

  // Toggle sidebar from menu bar
  useEffect(() => {
    const unlisten = listen("menu:toggle-sidebar", () => {
      toggleSidebar();
    });
    return () => {
      unlisten.then((f) => f()).catch(() => {});
    };
  }, [toggleSidebar]);

  // Lock vault from menu bar (File → Lock Vault)
  useEffect(() => {
    const unlisten = listen("menu:lock-vault", () => {
      onLock();
    });
    return () => {
      unlisten.then((f) => f()).catch(() => {});
    };
  }, [onLock]);

  // 一键老板键（Cmd/Ctrl+Shift+L）与空闲/失焦自动上锁
  const [autoLockMode, setAutoLockMode] = useState<AutoLockMode>(() => readAutoLockMode());
  useEffect(() => {
    const sync = () => setAutoLockMode(readAutoLockMode());
    window.addEventListener(AUTO_LOCK_EVENT, sync);
    return () => window.removeEventListener(AUTO_LOCK_EVENT, sync);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isQuickLockShortcut(e)) {
        e.preventDefault();
        onLock();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onLock]);

  useEffect(() => {
    if (autoLockMode === "off") return;
    if (autoLockMode === "blur") {
      const lockOnBlur = () => onLock();
      const lockOnHidden = () => {
        if (document.hidden) onLock();
      };
      window.addEventListener("blur", lockOnBlur);
      document.addEventListener("visibilitychange", lockOnHidden);
      return () => {
        window.removeEventListener("blur", lockOnBlur);
        document.removeEventListener("visibilitychange", lockOnHidden);
      };
    }
    const idleLimit = autoLockIdleMs(autoLockMode);
    if (!idleLimit) return;
    let lastActive = Date.now();
    const bump = () => { lastActive = Date.now(); };
    const events: Array<keyof WindowEventMap> = ["pointerdown", "keydown", "wheel", "touchstart"];
    for (const ev of events) window.addEventListener(ev, bump, { passive: true });
    const timer = window.setInterval(() => {
      if (Date.now() - lastActive >= idleLimit) onLock();
    }, 15_000);
    return () => {
      for (const ev of events) window.removeEventListener(ev, bump);
      window.clearInterval(timer);
    };
  }, [autoLockMode, onLock]);

  // Switch UI language from menu bar (View → Switch Language) 的监听在
  // App.tsx 的 AppInner（常驻，锁屏页也能切换）；这里不再重复挂，
  // 否则一次点击会连切两次语言。

  // Check for updates from menu bar (Help → 检查更新)：点击才联网
  useEffect(() => {
    const unlisten = listen("menu:check-updates", () => {
      setUpdateOpen(true);
      void runUpdateCheck();
    });
    return () => {
      unlisten.then((f) => f()).catch(() => {});
    };
  }, [runUpdateCheck]);

  return (
    <div className={`app-shell${sidebarVisible ? "" : " sidebar-hidden"}`}>
      <div className="mac-drag-strip" data-tauri-drag-region="deep" aria-hidden="true" />
      {sidebarVisible && (
        <Sidebar
          currentView={view}
          onViewChange={navigate}
          onLock={onLock}
          license={license}
          onLicenseClick={openLicense}
        />
      )}

      <main className="app-main">
        {view === "today" && (
          <Editor
            date={selectedDate ?? todayISO()}
            licenseExpired={license?.status === "expired"}
            onDone={() => navigate(returnView)}
            onOpenDate={handleDateSelect}
          />
        )}
        {view === "calendar" && (
          <Calendar onDateSelect={handleDateSelect} />
        )}
        {view === "timeline" && <Timeline />}
        {view === "search" && <SearchView onSelect={handleDateSelect} />}
        {view === "settings" && <Settings />}
      </main>

      {/* 更新检查：入口在帮助菜单「检查更新…」，结果弹 UpdateDialog。
          右下角常驻悬浮入口已移除（fixed 定位不稳定，容易盖住底部内容）。 */}
      {updateOpen && (
        <UpdateDialog
          state={updateState}
          result={updateResult}
          currentVersion={APP_VERSION}
          onClose={() => setUpdateOpen(false)}
        />
      )}
      {licenseOpen && (
        <LicenseDialog
          info={license}
          revoked={licenseRevoked}
          onRefresh={refreshLicense}
          onClose={() => { setLicenseOpen(false); setLicenseRevoked(false); }}
        />
      )}
    </div>
  );
}
