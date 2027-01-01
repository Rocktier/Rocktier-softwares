import { lookup, type Lang } from "../i18n";
// 许可与激活对话框（家族 L6，拷自 PDF/MD 的 LicenseDialog 并适配 Compressor：
// Compressor 没有 Modal 组件，遮罩/卡片就地实现，样式走 styles.css；
// 文案用 Compressor 的行内双语 t(zh, en) 模式，不引入 i18n 字典）。
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { activate, BUY_URL, BUNDLE_URL, masPurchase, masRestore, type LicenseInfo } from "../services/license";
import {
  classifyActivateError,
  licenseFlags,
  licenseState,
  type ActivateErrorCode,
} from "../family-core";

/**
 * 激活失败的五段双语文案。本款不引入 i18n 字典（惯例见文件头），所以文案就地写；
 * **但归类判定交给家族共享层** —— 本款此前缺 DEVICE_LIMIT 一支，设备到顶的用户
 * 只会看到「该激活码未被接受」，不知道该去网站解绑一台。
 */
const ACTIVATE_ERROR_TEXT: Record<ActivateErrorCode, { zh: string; en: string }> = {
  offline: {
    zh: "连不上 rocktier.com。激活需要一次联网，之后便不再联网。",
    en: "Can't reach rocktier.com. Activating needs one connection; after that it never goes online again.",
  },
  wrongProduct: {
    zh: "这个激活码属于另一个 Rocktier 应用。每个应用各有自己的码，或者用全家桶（可解锁全部）。",
    en: "This code belongs to another Rocktier app. Each app has its own code — or use a family bundle (unlocks everything).",
  },
  refunded: {
    zh: "这个激活码对应的购买已退款，因此不能再解锁。如属误判，请把订单号发到 hello@rocktier.com。",
    en: "The purchase behind this code was refunded, so it can't unlock anything. If that's wrong, email your order number to hello@rocktier.com.",
  },
  deviceLimit: {
    zh: "这张激活码的设备数已达上限。请先到 rocktier.com/license 解绑一台设备，再重试。",
    en: "This code has reached its device limit. Deactivate a device at rocktier.com/license, then try again.",
  },
  invalid: {
    zh: "该激活码未被接受。请检查是否输错（不区分大小写）。",
    en: "That code wasn't accepted. Please check for typos (case-insensitive).",
  },
};

interface LicenseDialogProps {
  info: LicenseInfo | null;
  /** 当前界面语言：行内双语 t(zh, en) 据此取词。 */
  lang: Lang;
  onRefresh: () => void;
  onClose: () => void;
  /** 吊销复检判定 revoked 时为 true —— 顶部显示专属通告（B1：退款客户的正面伤口）。 */
  revoked?: boolean;
}

/** 打开外链：桌面端走 Rust 白名单入口，浏览器 dev 直接开新窗口。 */
function openExternal(url: string) {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    invoke("open_url", { url }).catch(() => {});
  } else {
    window.open(url, "_blank", "noopener");
  }
}

function buy() {
  openExternal(BUY_URL);
}

/**
 * 许可与激活。
 *
 * 三种状态对应三套文案，其中 `store` 渠道**不显示激活码输入框** —— 商店版的付费由
 * 微软代收、授权也由商店判定，在这里再摆一个输入框只会让人以为要在别处再买一次
 * （而且会给商店审核留下"引导外部购买"的口实）。
 */
export function LicenseDialog({ info, lang, onRefresh, onClose, revoked = false }: LicenseDialogProps) {
  /* 8 门语言查表（见 i18n.ts）。签名不变，所以 42 个调用点无需改动。 */
  /* 签名保留 (zh, en) 以免改动调用点；实际按英文原文查表。 */
  /* zh 走内联第一参数，其余 7 门查表。见 App.tsx 同处注释：
     此前 `(_zh, en) => lookup(...)` 把内联中文整个忽略，中文用户永远看到英文。 */
  const t = (zh: string, en: string) => (lang === "zh" ? zh : lookup(lang as Lang, en));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  /* 存语义码而不是译好的句子：切语言时错误提示要跟着变，存文本会留在旧语言。 */
  const [error, setError] = useState<ActivateErrorCode | null>(null);
  const [masError, setMasError] = useState<"pending" | "failed" | null>(null);

  // Esc 关闭
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  /* 三个开关与状态派生都在家族共享层：`activationConfigured` 缺省按 true 处理这条
     规则原先 6 款各写一遍，写反过。 */
  const { isStore, isMas, licensed, canActivate } = licenseFlags(info);

  /* MAS：购买 / 恢复走 StoreKit，成功后立即刷新授权态。 */
  const runMas = async (action: () => Promise<LicenseInfo>) => {
    setBusy(true);
    setMasError(null);
    try {
      await action();
      onRefresh();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message.includes("PURCHASE_PENDING")) setMasError("pending");
      else if (!message.includes("PURCHASE_CANCELLED")) setMasError("failed");
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    if (!code.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await activate(code);
      setCode("");
      onRefresh(); // 激活成功立刻刷新 license_status：无需重启即可继续压缩
    } catch (e) {
      /* 五种原因由共享层归类（判定顺序有讲究，见 packages/core-ui/src/license.ts）。 */
      setError(classifyActivateError(e));
    } finally {
      setBusy(false);
    }
  };

  /* 状态行：五种呈现由共享层判定；本款文案就地双语（不引 i18n 字典）。 */
  const statusText = (() => {
    const days = info?.daysLeft ?? 0;
    switch (licenseState(info)) {
      case "loading":
        return t("正在检查…", "Checking…");
      case "licensedFamily":
        return t(
          "已激活 —— 全家桶，所有 Rocktier 应用均已解锁。",
          "Licensed — family bundle. Every Rocktier app is unlocked.",
        );
      case "licensed":
        return t("已激活。谢谢。", "Licensed. Thank you.");
      case "expired":
        return t(
          "试用已结束。添加与查看文件仍可用；开始压缩需要许可。",
          "Your trial has ended. Adding and viewing files still work; compressing needs a license.",
        );
      case "trial":
      default:
        return t(`免费试用中 —— 还剩 ${days} 天。`, `Free trial — ${days} day(s) left.`);
    }
  })();

  return (
    <div className="license-overlay" onMouseDown={onClose} role="presentation">
      <div
        className="license-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t("许可与激活", "License")}
      >
        <div className="license-header">
          <h3>{t("许可与激活", "License")}</h3>
          <button type="button" className="license-close" onClick={onClose} aria-label={t("关闭", "Close")}>
            ×
          </button>
        </div>
        <div className="license-body">
          <p>{statusText}</p>

          {revoked ? (
            <p className="license-revoked-notice">
              <small>{t("该许可已被吊销 —— 通常是退款或支付争议导致。授权状态已重置。在下方重新激活即可继续使用；若你认为这是误判，请把订单号发到 hello@rocktier.com。", "This licence has been revoked — usually after a refund or a payment dispute. Your licence status has been reset. Activate again below to continue, or write to hello@rocktier.com (with your order number) if you believe this is a mistake.")}</small>
            </p>
          ) : null}

          {licensed ? (
            <p>
              <small>{t("此副本已激活。此后不再有任何校验，也不联网。", "This copy is activated. No further checks, and no network access.")}</small>
            </p>
          ) : isMas ? (
            <>
              <p>
                <small>{t("此副本购自 App Store。一次买断、无订阅；用你的 Apple 账户登录的每台 Mac 都会解锁压缩与导出。", "This copy came from the App Store. One-time purchase, no subscription; every Mac signed in with your Apple account unlocks compressing and exporting.")}</small>
              </p>
              {masError === "pending" ? (
                <p className="license-error">{t("等待批准。批准后重新打开此窗口即可自动解锁。", "Waiting for approval. Reopen this window after it is approved to unlock automatically.")}</p>
              ) : masError === "failed" ? (
                <p className="license-error">{t("购买未完成。请重试，或使用“恢复购买”。", "The purchase did not complete. Please try again, or use “Restore purchase”.")}</p>
              ) : null}
            </>
          ) : !canActivate ? (
            /* 这个构建没有验签公钥：任何回执都验不过。与其让买家以为码错了，不如说清。 */
            <p>
              <small>{t("此构建尚未配置验签公钥，暂时无法激活。请写信到 hello@rocktier.com。", "This build cannot activate a code yet — it carries no verification key. Please write to hello@rocktier.com.")}</small>
            </p>
          ) : isStore ? (
            /* 商店版：说明授权由商店负责，并指向商店页面，不提供任何站外购买入口。 */
            <p>
              <small>{t("此副本购自微软商店，许可由商店负责。", "This copy came from the Microsoft Store, so the Store handles the license for it.")}</small>
            </p>
          ) : (
            <>
              <div className="license-field">
                <label htmlFor="license-code">{t("激活码", "Activation code")}</label>
                <input
                  id="license-code"
                  type="text"
                  value={code}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder="RKT-…"
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submit();
                  }}
                  disabled={busy}
                />
              </div>
              {error ? (
                <p className="license-error">
                  {t(ACTIVATE_ERROR_TEXT[error].zh, ACTIVATE_ERROR_TEXT[error].en)}
                </p>
              ) : null}
              <p>
                <small>{t("付款后页面上会显示激活码，购买确认邮件里也有一份。", "After purchase the code is shown on the page and included in your confirmation email.")}</small>
              </p>
              <p>
                <small>{t("激活会把激活码发送到 rocktier.com 一次，并把签名回执保存在本机。除此之外不传输任何内容。", "Activation sends the code to rocktier.com once and stores a signed receipt on this machine. Nothing else is transmitted.")}</small>
              </p>
            </>
          )}

          {/* 与页脚 Buy 按钮同条件 —— 商店轨（isStore / isMas）不出现任何站外购买入口。 */}
          {!licensed && !isStore && !isMas ? (
            <p className="note">
              <button type="button" className="secondary" onClick={() => openExternal(BUNDLE_URL)}>
                {t("一次 $29.99，永久拥有全部 9 款 Rocktier 工具。", "Own all 9 Rocktier tools forever for $29.99 (one-time)")}
              </button>
            </p>
          ) : null}
        </div>
        <div className="license-footer">
          <button type="button" onClick={onClose}>
            {t("关闭", "Close")}
          </button>
          <span className="license-footer-spacer" />
          {!licensed && !isStore && !isMas ? (
            <button type="button" onClick={buy}>
              {t("购买", "Buy")}
            </button>
          ) : null}
          {!licensed && isMas ? (
            <>
              <button type="button" onClick={() => void runMas(masRestore)} disabled={busy}>
                {t("恢复购买", "Restore purchase")}
              </button>
              <button
                type="button"
                className="license-activate"
                onClick={() => void runMas(masPurchase)}
                disabled={busy}
              >
                {busy ? t("正在打开 App Store…", "Opening the App Store…") : t("购买", "Buy")}
              </button>
            </>
          ) : null}
          {!licensed && !isStore && !isMas && canActivate ? (
            <button
              type="button"
              className="license-activate"
              onClick={() => void submit()}
              disabled={busy || !code.trim()}
            >
              {busy ? t("正在激活…", "Activating…") : t("激活", "Activate")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
