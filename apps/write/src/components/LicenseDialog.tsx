// 许可与激活对话框（家族 L6，拷自 MD 模板的 LicenseDialog 并适配 Write：
// Write 没有 Modal 组件，遮罩/卡片就地实现，样式走 tokens.css 的既有令牌）。
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t, useUiLang } from "../i18n";
import { activate, BUNDLE_URL, BUY_URL, masPurchase, masRestore, type LicenseInfo } from "../services/license";
import {
  ACTIVATE_ERROR_KEYS,
  LICENSE_STATE_KEYS,
  classifyActivateError,
  licenseFlags,
  licenseState,
  type ActivateErrorCode,
} from "../family-core";

interface LicenseDialogProps {
  info: LicenseInfo | null;
  onRefresh: () => void;
  onClose: () => void;
  /** 吊销复检判定 revoked 时为 true —— 顶部显示专属通告（B1：退款客户的正面伤口）。 */
  revoked?: boolean;
}

/** 打开产品页：桌面端走 Rust 白名单入口，浏览器 dev 直接开新窗口。 */
function buy() {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    invoke("open_url", { url: BUY_URL }).catch(() => {});
  } else {
    window.open(BUY_URL, "_blank", "noopener");
  }
}

/** 全家桶页：与 buy 同一出口（Rust 白名单 / 浏览器新窗口），同样只在直发渠道挂出来。 */
function buyBundle() {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    invoke("open_url", { url: BUNDLE_URL }).catch(() => {});
  } else {
    window.open(BUNDLE_URL, "_blank", "noopener");
  }
}

/**
 * 许可与激活。
 *
 * 三种状态对应三套文案，其中 `store` 渠道**不显示激活码输入框** —— 商店版的付费由
 * 微软代收、授权也由商店判定，在这里再摆一个输入框只会让人以为要在别处再买一次
 * （而且会给商店审核留下"引导外部购买"的口实）。
 */
export function LicenseDialog({ info, onRefresh, onClose, revoked = false }: LicenseDialogProps) {
  useUiLang(); // 语言切换时重渲染（Write 的 i18n 契约：弹窗也不能半新半旧）
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  /* 存语义码而不是译好的句子：语言切换时错误提示要跟着变，存文本会留在旧语言。 */
  const [error, setError] = useState<ActivateErrorCode | null>(null);
  /* MAS 内购的错误与激活错误不同：取消是常态（不提示），等待批准要解释，
     失败才需要重试。 */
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

  /* MAS：购买 / 恢复都走 StoreKit 系统面板。成功后立刻刷新授权态，
     无需重启即可继续保存。取消不提示；等待批准给一句说明。 */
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
      onRefresh(); // 激活成功立刻刷新 license_status：无需重启即可继续保存
    } catch (e) {
      /* 五种原因由共享层归类 —— 判定顺序（产品不符 → 已退款 → 设备到顶）有讲究，
         后端会拿字符串拼错误，同时含两段的回执真出现过。 */
      setError(classifyActivateError(e));
    } finally {
      setBusy(false);
    }
  };

  /* 状态行：五种呈现由共享层判定，`trial` 的键名是 `license.trialLeft`（历史命名）。 */
  const statusText = t(LICENSE_STATE_KEYS[licenseState(info)], { days: info?.daysLeft ?? 0 });

  return (
    <div className="license-overlay" onMouseDown={onClose} role="presentation">
      <div
        className="license-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={t("license.title")}
      >
        <div className="license-header">
          <h3>{t("license.title")}</h3>
          <button type="button" className="license-close" onClick={onClose} aria-label={t("license.close")}>
            ×
          </button>
        </div>
        <div className="license-body">
          <p>{statusText}</p>

          {revoked ? (
            <p className="license-revoked-notice">
              <small>{t("license.revokedNotice")}</small>
            </p>
          ) : null}

          {licensed ? (
            <p>
              <small>{t("license.licensedNote")}</small>
            </p>
          ) : isMas ? (
            /* Mac App Store：购买与恢复都交给系统内购面板，不出现激活码输入框。 */
            <>
              <p>
                <small>{t("license.masNote")}</small>
              </p>
              {masError === "pending" ? (
                <p className="license-error">{t("license.purchasePending")}</p>
              ) : masError === "failed" ? (
                <p className="license-error">{t("license.purchaseFailed")}</p>
              ) : null}
            </>
          ) : !canActivate ? (
            /* 这个构建没有验签公钥：任何回执都验不过。与其让买家以为码错了，不如说清。 */
            <p>
              <small>{t("license.notConfigured")}</small>
            </p>
          ) : isStore ? (
            /* 商店版：说明授权由商店负责，并指向商店页面，不提供任何站外购买入口。 */
            <p>
              <small>{t("license.storeNote")}</small>
            </p>
          ) : (
            <>
              <div className="license-field">
                <label htmlFor="license-code">{t("license.codeLabel")}</label>
                <input
                  id="license-code"
                  type="text"
                  value={code}
                  spellCheck={false}
                  autoComplete="off"
                  placeholder={t("license.codePlaceholder")}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void submit();
                  }}
                  disabled={busy}
                />
              </div>
              {error ? <p className="license-error">{t(ACTIVATE_ERROR_KEYS[error])}</p> : null}
              <p>
                <small>{t("license.whereToFind")}</small>
              </p>
              <p>
                <small>{t("license.privacyNote")}</small>
              </p>
            </>
          )}
          {/* 全家桶一行：与底部 Buy 按钮共用同一个直发渠道条件 —— 商店 / MAS 构建
              不许出现站外购买入口，这里必须一起判掉。 */}
          {!licensed && !isStore && !isMas ? (
            <p>
              <small>
                <button type="button" onClick={buyBundle}>
                  {t("license.bundleNote")}
                </button>
              </small>
            </p>
          ) : null}
        </div>
        <div className="license-footer">
          <button type="button" onClick={onClose}>
            {t("license.close")}
          </button>
          <span className="license-footer-spacer" />
          {!licensed && !isStore && !isMas ? (
            <button type="button" onClick={buy}>
              {t("license.buy")}
            </button>
          ) : null}
          {!licensed && !isStore && !isMas && canActivate ? (
            <button
              type="button"
              className="license-activate"
              onClick={() => void submit()}
              disabled={busy || !code.trim()}
            >
              {busy ? t("license.activating") : t("license.activate")}
            </button>
          ) : null}
          {!licensed && isMas ? (
            <>
              <button type="button" onClick={() => void runMas(masRestore)} disabled={busy}>
                {t("license.restore")}
              </button>
              <button
                type="button"
                className="license-activate"
                onClick={() => void runMas(masPurchase)}
                disabled={busy}
              >
                {busy ? t("license.purchasing") : t("license.buy")}
              </button>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
