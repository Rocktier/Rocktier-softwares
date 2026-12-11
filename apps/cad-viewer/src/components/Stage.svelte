<script lang="ts">
  import Viewer from "./Viewer.svelte";
  import EmptyState from "./EmptyState.svelte";
  import { app, retryOpen } from "../lib/state.svelte";
  import { t } from "../lib/i18n.svelte";
  import { formatDist, unitLabel } from "../lib/format";

  type Props = { onOpen: () => void; onTrySample: () => void };
  let { onOpen, onTrySample }: Props = $props();

  /* Esc 关掉错误卡。除了 ✕ 之外再给一条键盘出口：卡片挡在画布上时，用户
     第一反应就是按 Esc，而这之前按了毫无反应（错误卡没有键盘关闭路径）。
     弹窗打开时让给弹窗 —— 它们各自处理 Esc，这里不能再抢。 */
  function onKeydown(e: KeyboardEvent) {
    if (e.key !== "Escape" || !app.error) return;
    if (app.aboutOpen || app.exportOpen || app.updateOpen || app.licenseOpen) return;
    app.error = "";
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div class="stage">
  <div class="canvas-wrap" class:measuring={app.tool === "measure"}>
    <Viewer />

    {#if !app.scene && !app.loading}
      <EmptyState {onOpen} {onTrySample} />
    {/if}

    {#if app.dragging}
      <div class="drop-hint"><span style="font-family:var(--mono);font-size:0.85rem;color:var(--text2)">{t("dropHere")}</span></div>
    {/if}

    {#if app.loading && !app.scene}
      <div class="load-hint">
        <div class="overlay-card">
          {#if app.progress.pct >= 0}
            <div
              class="progress"
              role="progressbar"
              aria-valuenow={Math.round(app.progress.pct)}
              aria-valuemin="0"
              aria-valuemax="100"
            >
              <div class="progress-fill" style="width:{app.progress.pct}%"></div>
            </div>
          {:else}
            <div class="spinner"></div>
          {/if}
          <div class="overlay-title">{app.fileName || "…"}</div>
          <div class="overlay-msg">
            {app.loadingMsg}{#if app.progress.detail}<span class="overlay-detail"> · {app.progress.detail}</span>{/if}
          </div>
          {#if app.progress.pct >= 0}
            <div class="overlay-pct">{Math.round(app.progress.pct)}%</div>
          {/if}
        </div>
      </div>
    {/if}

    {#if app.scene && app.tool === "measure"}
      <div class="measure-banner">
        <span>{t("measuring")}</span>
        {#if app.measureResult}
          <b>{t("measured")} {formatDist(app.measureResult.dist, unitLabel(app.scene?.meta.insunits))}</b>
          <!-- 诚实标注（05-cad 设计稿 .measure-tag 的「两端点已吸附」）：
               只有两端都吸附到真实几何（端点/中点，Viewer 写入 snapped）才出现，
               Shift 关闭吸附的测量保持沉默。 -->
          {#if app.measureResult.snapped}
            <span class="measure-note">{t("measureSnapped")}</span>
          {/if}
        {/if}
      </div>
    {/if}

    {#if app.scene && app.tool === "measureChain"}
      <div class="measure-banner">
        <span>{t("measuringChain")}</span>
        {#if app.chainResult}
          <b>{t("chainLength")} {formatDist(app.chainResult.length, unitLabel(app.scene?.meta.insunits))}</b>
          {#if app.chainResult.area > 0}
            <span class="measure-note">{t("chainArea")} {app.chainResult.area.toFixed(2)} {unitLabel(app.scene?.meta.insunits)}²</span>
          {/if}
          {#if app.chainResult.angles.length}
            <span class="measure-note">{t("chainAngles")} {app.chainResult.angles.map((a) => `${Math.round(a)}°`).join(" · ")}</span>
          {/if}
        {/if}
      </div>
    {/if}

    {#if app.error}
      <!-- An error card, not a one-line toast: backend remedies (install
           LibreDWG, reinstall the app, file too large) are full sentences and
           the user needs a way forward, so carry retry/open actions. -->
      <div class="toast error" role="alert">
        <i></i>
        <div class="toast-body">
          <span class="toast-msg">{app.error}</span>
          <div class="toast-actions">
            {#if app.lastPath}
              <button class="toast-btn" onclick={retryOpen}>{t("retry")}</button>
            {/if}
            <button class="toast-btn primary" onclick={onOpen}>{t("openAnother")}</button>
          </div>
        </div>
        <button class="ghost toast-close" onclick={() => (app.error = "")} aria-label={t("close")}>✕</button>
      </div>
    {/if}
  </div>
</div>
