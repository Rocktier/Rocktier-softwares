<script lang="ts">
  import Viewer from "./Viewer.svelte";
  import EmptyState from "./EmptyState.svelte";
  import SearchPanel from "./SearchPanel.svelte";
  import {
    app,
    retryOpen,
    setStatus,
    setAreaUnit,
    setCalibration,
    clearCalibration,
  } from "../lib/state.svelte";
  import { t } from "../lib/i18n.svelte";
  import { formatDist, unitLabel } from "../lib/format";
  import {
    AREA_UNITS,
    AREA_UNIT_LABELS,
    LENGTH_UNITS,
    areaDisplay,
    calibratedLength,
    makeCalibration,
    type LengthUnit,
  } from "../lib/measure";

  type Props = { onOpen: () => void; onTrySample: () => void };
  let { onOpen, onTrySample }: Props = $props();

  /* B2 比例校准：用户在图上选完已知边后填写真实长度。 */
  let calLength = $state("");
  let calUnit = $state<LengthUnit>("mm");
  let calError = $state("");

  const measureText = $derived.by(() => {
    if (!app.measureResult) return null;
    const c = calibratedLength(app.measureResult.dist, app.calibration);
    return formatDist(c.value, c.unit ?? unitLabel(app.scene?.meta.insunits));
  });
  const chainLengthText = $derived.by(() => {
    if (!app.chainResult) return null;
    const c = calibratedLength(app.chainResult.length, app.calibration);
    return formatDist(c.value, c.unit ?? unitLabel(app.scene?.meta.insunits));
  });
  const chainAreaText = $derived.by(() => {
    if (!app.chainResult || app.chainResult.area <= 0) return null;
    const a = areaDisplay(app.chainResult.area, app.areaUnit, app.calibration, app.scene?.meta.insunits);
    return formatDist(a.value, a.label);
  });
  const areaText = $derived.by(() => {
    if (!app.areaResult) return null;
    const a = areaDisplay(app.areaResult.area, app.areaUnit, app.calibration, app.scene?.meta.insunits);
    return formatDist(a.value, a.label);
  });
  const edgeRawText = $derived.by(() => {
    if (!app.calibrateEdge || !app.scene) return "";
    return formatDist(app.calibrateEdge.dist, unitLabel(app.scene.meta.insunits));
  });

  function applyCalibration() {
    if (!app.calibrateEdge) return;
    const cal = makeCalibration(app.calibrateEdge.dist, Number(calLength.trim()), calUnit);
    if (!cal) {
      calError = t("calibrateInvalid");
      return;
    }
    setCalibration(cal);
    calError = "";
    calLength = "";
    app.calibrateEdge = null;
    app.calibrateStart = null;
    app.tool = "pan";
    setStatus(t("calibrateDone"));
  }

  function repickEdge() {
    app.calibrateEdge = null;
    app.calibrateStart = null;
    calError = "";
  }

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
  <div
    class="canvas-wrap"
    class:measuring={app.tool === "measure" ||
      app.tool === "measureChain" ||
      app.tool === "measureArea" ||
      app.tool === "calibrate"}
  >
    <Viewer />
    <SearchPanel />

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
          <b>{t("measured")} {measureText}</b>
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
          <b>{t("chainLength")} {chainLengthText}</b>
          {#if chainAreaText}
            <span class="measure-note">{t("chainArea")} {chainAreaText}</span>
          {/if}
          {#if app.chainResult.angles.length}
            <span class="measure-note">{t("chainAngles")} {app.chainResult.angles.map((a) => `${Math.round(a)}°`).join(" · ")}</span>
          {/if}
        {/if}
      </div>
    {/if}

    {#if app.scene && app.tool === "measureArea"}
      <div class="measure-banner area-banner">
        <span>{t("measuringArea")}</span>
        {#if app.areaPoints.length}
          <span class="measure-note">{t("areaPoints")} {app.areaPoints.length}</span>
        {/if}
        {#if app.areaResult}
          <b>{t("areaResult")} {areaText}</b>
          <span class="measure-note">{t("areaDone")}</span>
        {/if}
        <span class="unit-switch" role="group" aria-label={t("areaUnitLabel")}>
          {#each AREA_UNITS as u}
            <button
              class="unit-btn"
              class:active={app.areaUnit === u}
              aria-pressed={app.areaUnit === u}
              onclick={() => setAreaUnit(u)}
            >{AREA_UNIT_LABELS[u]}</button>
          {/each}
        </span>
      </div>
    {/if}

    {#if app.scene && app.tool === "calibrate"}
      <div class="measure-banner calibrate-banner">
        {#if !app.calibrateEdge}
          <span>{t("calibrating")}</span>
          {#if app.calibration}
            <span class="measure-note">{t("calibrateActive")} {app.calibration.realLength} {app.calibration.unit}</span>
            <button class="unit-btn" onclick={clearCalibration}>{t("calibrateClear")}</button>
          {/if}
        {:else}
          <span>{t("calibrateEdgeReady")} {edgeRawText}</span>
          <label class="cal-field">
            <span>{t("calibrateLength")}</span>
            <input
              class="cal-input"
              type="number"
              min="0"
              step="any"
              inputmode="decimal"
              placeholder="900"
              aria-label={t("calibrateLength")}
              value={calLength}
              oninput={(e) => {
                calLength = e.currentTarget.value;
                calError = "";
              }}
            />
          </label>
          <label class="cal-field">
            <span>{t("calibrateUnit")}</span>
            <select
              class="cal-select"
              aria-label={t("calibrateUnit")}
              value={calUnit}
              onchange={(e) => (calUnit = e.currentTarget.value as LengthUnit)}
            >
              {#each LENGTH_UNITS as u}
                <option value={u}>{u}</option>
              {/each}
            </select>
          </label>
          <button class="unit-btn primary" onclick={applyCalibration}>{t("calibrateApply")}</button>
          <button class="unit-btn" onclick={repickEdge}>{t("calibrateRepick")}</button>
          {#if app.calibration}
            <button class="unit-btn" onclick={clearCalibration}>{t("calibrateClear")}</button>
          {/if}
          {#if calError}
            <span class="cal-error" role="alert">{calError}</span>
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
