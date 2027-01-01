import { useEffect, useState } from "react";
import type { Lang } from "../i18n";
import type { LicenseInfo } from "../types";
import * as api from "../services/api";
import { classifyActivateError, licenseFlags, licenseState, type ActivateErrorCode } from "../family-core";

interface LicenseDialogProps {
  lang: Lang;
  info: LicenseInfo | null;
  onClose: () => void;
  onLicense: (info: LicenseInfo) => void;
}

export function LicenseDialog({ lang, info, onClose, onLicense }: LicenseDialogProps) {
  const zh = lang === "zh";
  const [receipt, setReceipt] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flags = licenseFlags(info);
  const state = licenseState(info);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  const statusText = (() => {
    switch (state) {
      case "licensedFamily":
        return zh ? "全家桶已激活" : "Family bundle activated";
      case "licensed":
        return zh ? "已激活 Pro" : "Pro activation active";
      case "expired":
        return zh ? "试用已结束" : "Your trial has ended";
      case "trial":
        return zh
          ? `试用中 · 还剩 ${info?.daysLeft ?? 0} 天`
          : `Free trial · ${info?.daysLeft ?? 0} day(s) left`;
      default:
        return zh ? "正在检查许可…" : "Checking license…";
    }
  })();

  const activateErrorText = (code: ActivateErrorCode): string => {
    switch (code) {
      case "offline":
        return zh ? "网络不可用，请检查网络后再试。" : "You appear to be offline. Check your connection and try again.";
      case "wrongProduct":
        return zh ? "这个激活码不是 Rocktier Table 的。" : "That license key isn't for Rocktier Table.";
      case "refunded":
        return zh ? "这个订单已退款，激活码已失效。" : "That order was refunded, so the license is no longer valid.";
      case "deviceLimit":
        return zh ? "已达到设备数量上限。" : "This license has reached its device limit.";
      default:
        return zh ? "激活失败，请检查激活凭据是否完整。" : "Activation failed. Check that the license text is complete.";
    }
  };

  const run = async (fn: () => Promise<LicenseInfo>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      onLicense(next);
    } catch (e) {
      setError(activateErrorText(classifyActivateError(e)));
    } finally {
      setBusy(false);
    }
  };

  const submitReceipt = () => {
    const signed = receipt.trim();
    if (!signed) return;
    void run(() => api.storeReceipt(signed));
  };

  return (
    <div className="modal-overlay" onClick={() => !busy && onClose()}>
      <div className="modal license-dialog" role="dialog" aria-modal="true" aria-label={zh ? "许可证" : "License"} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>{zh ? "Rocktier Table · 许可证" : "Rocktier Table · License"}</h2>
          <button type="button" className="icon-btn" onClick={onClose} disabled={busy} aria-label={zh ? "关闭" : "Close"}>
            ✕
          </button>
        </div>
        <div className="license-status">
          <span className={`license-state license-state-${state}`}>{statusText}</span>
          {info?.status === "licensed" && info.txn && (
            <span className="license-txn">
              {zh ? "凭据" : "Receipt"} · {info.txn}
            </span>
          )}
        </div>

        {flags.isStore ? (
          <p className="license-note">
            {zh
              ? "本版本通过 Microsoft Store 分发，购买与授权由商店管理，无需在此输入激活码。"
              : "This build is distributed through the Microsoft Store. Purchases and licensing are handled by the Store — no code entry needed here."}
          </p>
        ) : flags.isMas ? (
          <>
            <p className="license-note">
              {zh
                ? "解锁 Pro：移除 10,000 行预览限制，启用完整索引、全部清洗流程与全量导出。"
                : "Unlock Pro to remove the 10,000-row preview cap and enable full indexing, the cleaning pipeline, and full exports."}
            </p>
            {!flags.licensed && (
              <div className="modal-actions">
                <button type="button" className="btn primary" disabled={busy} onClick={() => void run(() => api.masPurchase())}>
                  {busy ? (zh ? "处理中…" : "Working…") : zh ? "解锁 Pro" : "Unlock Pro"}
                </button>
                <button type="button" className="btn" disabled={busy} onClick={() => void run(() => api.masRestore())}>
                  {zh ? "恢复购买" : "Restore Purchase"}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            {!flags.licensed && (
              <>
                <p className="license-note">
                  {zh
                    ? "一次买断 $14.99。解锁后：全量索引与查找、清洗流水线、XLSX / JSON / JSONL / Markdown 导出，以及全量 CSV / TSV。"
                    : "One-time purchase, $14.99. Pro unlocks full indexing and search, the cleaning pipeline, XLSX / JSON / JSONL / Markdown export, and full CSV / TSV export."}
                </p>
                <div className="modal-actions">
                  <button type="button" className="btn primary" onClick={() => void api.openUrl(api.BUY_URL).catch(() => {})}>
                    {zh ? "前往购买" : "Buy Pro"}
                  </button>
                </div>
                {flags.canActivate ? (
                  <div className="license-activate">
                    <label className="license-label" htmlFor="license-receipt">
                      {zh ? "粘贴购买后收到的激活凭据" : "Paste the license receipt from your purchase"}
                    </label>
                    <textarea
                      id="license-receipt"
                      className="license-input"
                      rows={3}
                      value={receipt}
                      spellCheck={false}
                      placeholder={zh ? "在此粘贴许可证文本…" : "Paste your license text here…"}
                      onChange={(e) => setReceipt(e.target.value)}
                    />
                    <button type="button" className="btn" disabled={busy || !receipt.trim()} onClick={submitReceipt}>
                      {zh ? "激活" : "Activate"}
                    </button>
                  </div>
                ) : (
                  <p className="license-note">
                    {zh ? "此构建未配置激活公钥，请从官网获取正式版本。" : "This build has no activation key configured. Please use the official release."}
                  </p>
                )}
              </>
            )}
            {flags.licensed && (
              <p className="license-note">
                {zh ? "感谢支持 Rocktier！你的 Pro 许可已在本机生效。" : "Thanks for supporting Rocktier! Your Pro license is active on this device."}
              </p>
            )}
          </>
        )}

        {error && <p className="license-error" role="alert">{error}</p>}

        {/* 与上方「前往购买」同条件：商店轨（isStore / isMas）不得出现站外购买入口。 */}
        {!flags.licensed && !flags.isStore && !flags.isMas && (
          <button
            type="button"
            className="link-btn"
            onClick={() => void api.openUrl(api.BUNDLE_URL).catch(() => {})}
          >
            {zh
              ? "一次 $29.99，永久拥有全部 9 款 Rocktier 工具。"
              : "Own all 9 Rocktier tools forever for $29.99 (one-time)"}
          </button>
        )}

        <div className="modal-foot">
          <button type="button" className="link-btn" onClick={() => void api.openUrl(api.BUY_URL).catch(() => {})}>
            {zh ? "官网" : "Website"}
          </button>
          <button type="button" className="link-btn" onClick={() => void api.openUrl(api.SUPPORT_URL).catch(() => {})}>
            {zh ? "支持" : "Support"}
          </button>
          <span className="modal-spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            {zh ? "关闭" : "Close"}
          </button>
        </div>
      </div>
    </div>
  );
}
