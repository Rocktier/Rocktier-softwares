<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { app } from "../lib/state.svelte";
  import { t } from "../lib/i18n.svelte";
  import { activate, BUNDLE_URL, BUY_URL, masPurchase, masRestore, refreshLicense, type LicenseInfo } from "../lib/license";
  import { classifyActivateError, licenseState, type ActivateErrorCode } from "../family-core";

  /** 行内双语（本产品惯例：zh / en 同行成对，见 EmptyState 与 family-check 的 NA 备注）。 */
  const L = (zh: string, en: string) => (app.lang === "zh" ? zh : en);

  let code = $state("");
  let busy = $state(false);
  /* 存语义码而不是译好的句子：切语言时错误提示要跟着变，存文本会留在旧语言。 */
  let error = $state<ActivateErrorCode | null>(null);
  let masError = $state<"pending" | "failed" | null>(null);

  /**
   * 激活失败的五段双语文案。本款不引 i18n 字典（惯例见 L 的定义），所以文案就地写；
   * **归类判定交给家族共享层** —— 本款此前缺 DEVICE_LIMIT 一支，设备到顶的用户
   * 只会看到「该激活码未被接受」。
   */
  const ACTIVATE_ERROR_TEXT: Record<ActivateErrorCode, { zh: string; en: string }> = {
    offline: {
      zh: "连不上 rocktier.com。激活需要一次联网，之后便不再联网。",
      en: "Could not reach rocktier.com. Activating needs one connection; after that the app stays offline.",
    },
    wrongProduct: {
      zh: "这个激活码属于另一个 Rocktier 应用。每个应用各有自己的码，或者用全家桶（可解锁全部）。",
      en: "That code belongs to a different Rocktier app. Each app has its own code — or the family bundle, which unlocks all of them.",
    },
    refunded: {
      zh: "这个激活码对应的购买已退款，因此不能再解锁。如属误判，请把订单号发到 hello@rocktier.com。",
      en: "That code was refunded, so it no longer unlocks anything. If this is a mistake, write to hello@rocktier.com with your order number.",
    },
    deviceLimit: {
      zh: "这张激活码的设备数已达上限。请先到 rocktier.com/license 解绑一台设备，再重试。",
      en: "This code has reached its device limit. Deactivate a device at rocktier.com/license, then try again.",
    },
    invalid: {
      zh: "该激活码未被接受。请检查是否输错（不区分大小写）。",
      en: "That code was not accepted. Check it for a typo — the code is not case-sensitive.",
    },
  };

  /* 模板里的 `{#if error}` 不做 TS 收窄，所以这里收 null —— 别指望调用点先判空。 */
  function errorText(code: ActivateErrorCode | null): string {
    if (!code) return "";
    const { zh, en } = ACTIVATE_ERROR_TEXT[code];
    return L(zh, en);
  }

  /** Escape closes the dialog — activation keeps running in the background and
   *  still lands via refreshLicense when it finishes. */
  function onKeydown(e: KeyboardEvent) {
    if (e.key === "Escape" && app.licenseOpen) {
      e.stopPropagation();
      app.licenseOpen = false;
    }
  }

  function requestClose() {
    app.licenseOpen = false;
    app.licenseRevoked = false;
  }

  /** 打开产品页：桌面端走 Rust 白名单入口，浏览器 dev 直接开新窗口。 */
  function buy() {
    if ("__TAURI_INTERNALS__" in window) {
      invoke("open_url", { url: BUY_URL }).catch(() => {});
    } else {
      window.open(BUY_URL, "_blank", "noopener");
    }
  }

  /** 全家桶入口：与 buy 同一条 open_url 路径，只是换到打包页。 */
  function openBundle() {
    if ("__TAURI_INTERNALS__" in window) {
      invoke("open_url", { url: BUNDLE_URL }).catch(() => {});
    } else {
      window.open(BUNDLE_URL, "_blank", "noopener");
    }
  }

  /** MAS：购买 / 恢复走 StoreKit，成功后立即刷新授权态。 */
  async function runMas(action: () => Promise<LicenseInfo>) {
    busy = true;
    masError = null;
    try {
      await action();
      refreshLicense();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (message.includes("PURCHASE_PENDING")) masError = "pending";
      else if (!message.includes("PURCHASE_CANCELLED")) masError = "failed";
    } finally {
      busy = false;
    }
  }

  async function submit() {
    if (!code.trim() || busy) return;
    busy = true;
    error = null;
    try {
      await activate(code);
      code = "";
      // 激活成功立刻刷新 license_status：无需重启即可继续导出
      refreshLicense();
    } catch (e) {
      /* 五种原因由共享层归类（判定顺序有讲究，见 packages/core-ui/src/license.ts）。 */
      error = classifyActivateError(e);
    } finally {
      busy = false;
    }
  }

  /** 状态行：五种呈现由共享层判定；本款文案就地双语。 */
  function statusText(info: LicenseInfo | null): string {
    const days = info?.daysLeft ?? 0;
    switch (licenseState(info)) {
      case "loading":
        return L("正在检查…", "Checking…");
      case "licensedFamily":
        return L("已激活 —— 全家桶，所有 Rocktier 应用均已解锁。", "Licensed — family bundle. Every Rocktier app is unlocked.");
      case "licensed":
        return L("已激活。谢谢。", "Licensed. Thank you.");
      case "expired":
        return L("试用已结束。查看与测距仍可用；导出需要许可。", "Your trial has ended. Viewing and measuring still work; exporting needs a license.");
      case "trial":
      default:
        return L(`免费试用中 —— 还剩 ${days} 天。`, `Free trial — ${days} day(s) left.`);
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

{#if app.licenseOpen}
  <div
    class="modal-mask"
    role="button"
    tabindex="0"
    aria-label={t("close")}
    onclick={requestClose}
    onkeydown={(e) => { if (e.key === "Enter" || e.key === " ") requestClose(); }}
  >
    <div
      class="modal license-modal"
      role="dialog"
      aria-modal="true"
      aria-label={L("许可与激活", "License")}
      tabindex="0"
      onclick={(e) => e.stopPropagation()}
      onkeydown={(e) => e.stopPropagation()}
    >
      <button class="ghost modal-close" onclick={requestClose} aria-label={t("close")}>✕</button>
      <h3 class="license-title">{L("许可与激活", "License")}</h3>

      <p class="license-status">{statusText(app.license)}</p>

      {#if app.licenseRevoked}
        <p class="license-revoked-notice">
          {L("该许可已被吊销 —— 通常是退款或支付争议导致。授权状态已重置。在下方重新激活即可继续使用；若你认为这是误判，请把订单号发到 hello@rocktier.com。", "This licence has been revoked — usually after a refund or a payment dispute. Your licence status has been reset. Activate again below to continue, or write to hello@rocktier.com (with your order number) if you believe this is a mistake.")}
        </p>
      {/if}

      {#if app.license?.status === "licensed"}
        <p class="license-note">
          {L("此副本已激活。此后不再有任何校验，也不联网。", "This copy is activated. No further checks, and no network access.")}
        </p>
      {:else if app.license && !app.license.activationConfigured}
        <!-- 这个构建没有验签公钥：任何回执都验不过。与其让买家以为码错了，不如说清。 -->
        <p class="license-note">
          {L("此构建尚未配置验签公钥，暂时无法激活。请写信到 hello@rocktier.com。", "This build cannot activate a code yet — it carries no verification key. Please write to hello@rocktier.com.")}
        </p>
      {:else if app.license?.channel === "mas"}
        <p class="license-note">
          {L("此副本购自 App Store。一次买断、无订阅；用你的 Apple 账户登录的每台 Mac 都会解锁导出。", "This copy came from the App Store. One-time purchase, no subscription; every Mac signed in with your Apple account unlocks exporting.")}
        </p>
        {#if masError === "pending"}
          <p class="license-error" role="alert">{L("等待批准。批准后重新打开此窗口即可自动解锁。", "Waiting for approval. Reopen this window after it is approved to unlock automatically.")}</p>
        {:else if masError === "failed"}
          <p class="license-error" role="alert">{L("购买未完成。请重试，或使用“恢复购买”。", "The purchase did not complete. Please try again, or use “Restore purchase”.")}</p>
        {/if}
        <div class="license-actions">
          <button class="btn ghosty" disabled={busy} onclick={() => void runMas(masRestore)}>
            {L("恢复购买", "Restore purchase")}
          </button>
          <button class="btn" disabled={busy} onclick={() => void runMas(masPurchase)}>
            {busy ? L("正在打开 App Store…", "Opening the App Store…") : L("购买 — $14.99", "Buy — $14.99")}
          </button>
        </div>
      {:else if app.license?.channel === "store"}
        <!-- 商店版：说明授权由商店负责，并指向商店页面，不提供任何站外购买入口。 -->
        <p class="license-note">
          {L("此副本购自微软商店，许可由商店负责。", "This copy came from the Microsoft Store, so the Store handles the license for it.")}
        </p>
      {:else}
        <div class="license-field">
          <label for="license-code">{L("激活码", "Activation code")}</label>
          <input
            id="license-code"
            type="text"
            bind:value={code}
            spellcheck="false"
            autocomplete="off"
            placeholder="RKT-…"
            onkeydown={(e) => { if (e.key === "Enter") void submit(); }}
            disabled={busy}
          />
        </div>
        {#if error}
          <p class="license-error" role="alert">{errorText(error)}</p>
        {/if}
        <p class="license-note">
          {L("付款后页面上会显示激活码，购买确认邮件里也有一份。", "Your code was shown on the page right after payment, and is in the purchase email too.")}
        </p>
        <p class="license-note">
          {L("激活会把激活码发送到 rocktier.com 一次，并把签名回执保存在本机。除此之外不传输任何内容。", "Activating sends the code to rocktier.com once and stores the signed reply locally. Nothing else is sent.")}
        </p>

        <div class="license-actions">
          <button class="btn ghosty" onclick={buy}>{L("购买 — $14.99", "Buy — $14.99")}</button>
          <button class="btn" disabled={busy || !code.trim()} onclick={() => void submit()}>
            {busy ? L("正在激活…", "Activating…") : L("激活", "Activate")}
          </button>
          <!-- 走到 {:else} 已经是直发轨：licensed / mas / store 三个分支在上面各自分叉，
               商店包不会出现任何站外购买入口（微软政策 10.8.2、MAS 2.1(b)）。 -->
          <button class="panel-link" onclick={openBundle}>
            {L("一次 $29.99，永久拥有全部 9 款 Rocktier 工具。", "Own all 9 Rocktier tools forever for $29.99 (one-time)")}
          </button>
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .license-modal {
    max-width: 440px;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .license-title {
    font-size: 1rem;
    font-weight: 600;
    letter-spacing: -0.01em;
  }
  .license-status {
    color: var(--text);
    font-size: 0.88rem;
    line-height: 1.6;
  }
  .license-note {
    font-size: 0.75rem;
    color: var(--text3);
    line-height: 1.55;
  }
  .license-error {
    font-size: 0.75rem;
    color: var(--red);
    line-height: 1.55;
  }
  /* 吊销通告（B1）： revoked 标记见 App.svelte 调用点。 */
  .license-revoked-notice {
    border: 1px solid var(--danger, var(--red));
    border-radius: 8px;
    padding: 8px 10px;
    color: var(--danger, var(--red));
    font-size: 0.75rem;
    line-height: 1.55;
  }
  .license-field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .license-field label {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.16em;
    color: var(--text3);
  }
  .license-field input {
    width: 100%;
    min-width: 0;
    padding: 9px 12px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    font: inherit;
    font-size: 0.88rem;
    color: var(--text);
    outline: none;
    transition: border-color 0.2s;
  }
  .license-field input:focus {
    border-color: var(--border-hover);
  }
  .license-field input:disabled {
    opacity: 0.45;
  }
  .license-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    justify-content: flex-end;
    margin-top: 4px;
  }
</style>
