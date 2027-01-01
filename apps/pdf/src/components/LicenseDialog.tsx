import { useState } from 'react';
import { useT } from '../i18n';
import { activate, masPurchase, masRestore, openUrl, type LicenseInfo } from '../services/engine';
import { Modal } from './Modal';
import {
  ACTIVATE_ERROR_KEYS,
  LICENSE_STATE_KEYS,
  classifyActivateError,
  licenseFlags,
  licenseState,
  type ActivateErrorCode,
} from '../family-core';

interface LicenseDialogProps {
  info: LicenseInfo | null;
  onRefresh: () => void;
  onClose: () => void;
  /** 吊销复检判定 revoked 时为 true —— 顶部显示专属通告（B1：退款客户的正面伤口）。 */
  revoked?: boolean;
}

/** 产品页：购买与试用说明的唯一入口，官方站点上的文案以此为准。 */
const BUY_URL = 'https://rocktier.com/pdf-squeeze';

/** 全家桶页：仅直发轨出现（商店渠道不得引导站外购买），条件见下方渲染处。 */
const BUNDLE_URL =
  'https://rocktier.com/pricing?utm_source=in-app&utm_medium=license-dialog&utm_campaign=family-bundle';

/**
 * 许可与激活。
 *
 * 三种状态对应三套文案，其中 `store` 渠道**不显示激活码输入框** —— 商店版的付费由
 * 微软代收、授权也由商店判定，在这里再摆一个输入框只会让人以为要在别处再买一次
 * （而且会给商店审核留下"引导外部购买"的口实）。
 */
export function LicenseDialog({ info, onRefresh, onClose, revoked = false }: LicenseDialogProps) {
  const t = useT();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  /* 存语义码而不是译好的句子：语言切换时错误提示要跟着变，存文本会留在旧语言。 */
  const [error, setError] = useState<ActivateErrorCode | null>(null);
  /* MAS 内购的错误与激活错误不同：取消是常态（不提示），等待批准要解释，
     失败才需要重试。 */
  const [masError, setMasError] = useState<'pending' | 'failed' | null>(null);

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
      if (message.includes('PURCHASE_PENDING')) setMasError('pending');
      else if (!message.includes('PURCHASE_CANCELLED')) setMasError('failed');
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
      setCode('');
      onRefresh();
    } catch (e) {
      // 把失败原因照实说清：区分"码不对"和"没连上网"，用户才知道下一步做什么。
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
    <Modal
      title={t('license.title')}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t('license.close')}
          </button>
          {!licensed && !isStore && !isMas ? (
            <button type="button" className="btn" onClick={() => void openUrl(BUY_URL)}>
              {t('license.buy')}
            </button>
          ) : null}
          {!licensed && !isStore && !isMas && canActivate ? (
            <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={busy || !code.trim()}>
              {busy ? t('license.activating') : t('license.activate')}
            </button>
          ) : null}
          {!licensed && isMas ? (
            <>
              <button type="button" className="btn" onClick={() => void runMas(masRestore)} disabled={busy}>
                {t('license.restore')}
              </button>
              <button type="button" className="btn btn-primary" onClick={() => void runMas(masPurchase)} disabled={busy}>
                {busy ? t('license.purchasing') : t('license.buy')}
              </button>
            </>
          ) : null}
        </>
      }
    >
      <p>{statusText}</p>

      {revoked ? (
        <p className="license-revoked-notice">
          <small>{t('license.revokedNotice')}</small>
        </p>
      ) : null}

      {licensed ? (
        <p>
          <small>{t('license.licensedNote')}</small>
        </p>
      ) : isMas ? (
        /* Mac App Store：购买与恢复都交给系统内购面板，不出现激活码输入框。 */
        <>
          <p>
            <small>{t('license.masNote')}</small>
          </p>
          {masError === 'pending' ? (
            <p className="error">{t('license.purchasePending')}</p>
          ) : masError === 'failed' ? (
            <p className="error">{t('license.purchaseFailed')}</p>
          ) : null}
        </>
      ) : !canActivate ? (
        /* 这个构建没有验签公钥：任何回执都验不过。与其让买家以为码错了，不如说清。 */
        <p>
          <small>{t('license.notConfigured')}</small>
        </p>
      ) : isStore ? (
        /* 商店版：说明授权由商店负责，并指向商店页面，不提供任何站外购买入口。 */
        <p>
          <small>{t('license.storeNote')}</small>
        </p>
      ) : (
        <>
          <div className="field">
            <label htmlFor="license-code">{t('license.codeLabel')}</label>
            <input
              id="license-code"
              type="text"
              value={code}
              spellCheck={false}
              autoComplete="off"
              placeholder={t('license.codePlaceholder')}
              onChange={(e) => setCode(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void submit();
              }}
              disabled={busy}
            />
          </div>
          {error ? <p className="error">{t(ACTIVATE_ERROR_KEYS[error])}</p> : null}
          <p>
            <small>{t('license.whereToFind')}</small>
          </p>
          <p>
            <small>{t('license.privacyNote')}</small>
          </p>
        </>
      )}

      {/* 与页脚 Buy 按钮同条件 —— 商店轨（isStore / isMas）一律不出现站外购买入口。 */}
      {!licensed && !isStore && !isMas ? (
        <p className="muted">
          <button type="button" className="btn btn-quiet" onClick={() => void openUrl(BUNDLE_URL)}>
            {t('license.bundleNote')}
          </button>
        </p>
      ) : null}
    </Modal>
  );
}
