<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { app, closeSearch } from "../lib/state.svelte";
  import { Renderer } from "../lib/renderer";
  import { Camera, checkProjection } from "../lib/camera";
  import { drawTexts, drawMeasure, syncCanvasSize } from "../lib/text";
  import { formatDist, unitLabel } from "../lib/format";
  import { t } from "../lib/i18n.svelte";
  import { buildSnapIndex, nearestSnap, SNAP_PX, type SnapHit, type SnapIndex } from "../lib/snap";
  import { chainSummary, polygonArea, calibratedLength, areaDisplay, type Pt } from "../lib/measure";

  let wrap: HTMLDivElement;
  let glCanvas: HTMLCanvasElement;
  let uiCanvas: HTMLCanvasElement;

  const cam = new Camera();
  const renderer = new Renderer();
  let glOk = $state(true);
  let glError = $state("");
  /** Set while the GPU context is gone; cleared when the renderer rebuilds. */
  let ctxLost = $state(false);
  const glUsable = $derived(glOk && !ctxLost);

  let raf = 0;
  let ro: ResizeObserver | null = null;
  /** Pending fit: false = none, otherwise which box to use. */
  let fitRequested: false | "all" | "core" = false;
  let lastMiddleDown = 0;
  /** 上次绘制时的标签，用来检测切换并恢复各自的相机。 */
  let lastTab = -1;
  let pending: { x: number; y: number } | null = null;
  let cursorWorld: { x: number; y: number } | null = null;
  let dragging = false;
  let panning = $state(false);
  let last: { sx: number; sy: number } | null = null;
  let snapIndex: SnapIndex = buildSnapIndex(null, 0, new Set());
  let snapHit: SnapHit | null = null;
  /** Where the measure drag started on screen — tells a drag from a click. */
  let dragOrigin: { sx: number; sy: number } | null = null;
  /** Whether the first measured point landed on a snap candidate — pairs with
   *  the end point's flag in `commitMeasure` to fill `measureResult.snapped`. */
  let pendingSnapped = false;
  let dragMoved = false;
  /** Pointer travel (CSS px) that turns a press into a drag, not a jittery click. */
  const DRAG_SLOP_PX = 5;
  /** 查找结果定位的相机缓动。 */
  let tweenRaf = 0;
  let tweenToken = 0;

  const dpr = () => Math.min(window.devicePixelRatio || 1, 2.5);

  // Dark canvas only (CAD convention): ACI 7 renders white, background is
  // near-black.  Coloured entities keep their file colours — yellow dimension
  // text etc. stays readable, unlike on a white canvas.
  function themeColors() {
    return { bg: [10, 10, 10] as [number, number, number], auto: [255, 255, 255] as [number, number, number], autoCss: "rgba(255,255,255,0.95)", red: "#FF4A3D" };
  }

  function draw() {
    raf = 0;
    // 标签切换：恢复目标标签上次的相机；从未看过（camera=null）则整图适配。
    if (app.activeTab !== lastTab) {
      lastTab = app.activeTab;
      cancelTween();
      const tab = app.tabs[app.activeTab];
      if (tab?.camera) {
        cam.cx = tab.camera.cx;
        cam.cy = tab.camera.cy;
        cam.scale = tab.camera.scale;
        cam.fitScale = tab.camera.fitScale;
        app.zoomPct = Math.min(99999, Math.max(1, Math.round((cam.scale / cam.fitScale) * 100)));
      } else {
        // 首屏对准主体：core 现在是最密集单元框（远处图例/坐标毛刺不应把主体缩成点）。
        fitRequested = "core";
      }
    }
    if (fitRequested) {
      const mode = fitRequested;
      fitRequested = false;
      const lay = app.scene?.meta.layouts[app.activeLayout];
      if (lay) {
        // "core" skips the far-flung outliers (a legend parked off the sheet,
        // a coordinate blip) that would otherwise shrink the whole plan.
        // Never implicit: the user asks for it.
        if (mode === "core") {
          cam.fit(lay.core_min_x, lay.core_min_y, lay.core_max_x, lay.core_max_y);
        } else {
          cam.fit(lay.min_x, lay.min_y, lay.max_x, lay.max_y);
        }
        app.zoomPct = 100;
      }
    }
    if (!app.scene) {
      // Clear both canvases when no drawing is open — otherwise the previous
      // drawing stays visible behind the empty state.
      if (glOk) renderer.clear(glCanvas, themeColors().bg, dpr());
      const ctx = uiCanvas?.getContext("2d");
      if (ctx) {
        syncCanvasSize(uiCanvas, dpr());
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, uiCanvas.width, uiCanvas.height);
      }
      return;
    }
    // The exporter needs the live view; a plain snapshot assignment keeps the
    // reactivity graph quiet (nothing renders from these numbers).
    app.camera = { cx: cam.cx, cy: cam.cy, scale: cam.scale, fitScale: cam.fitScale, vw: cam.vw, vh: cam.vh };
    const th = themeColors();
    if (glUsable) {
      checkProjection(cam);
      renderer.draw(glCanvas, cam, app.activeLayout, {
        autoColor: th.auto,
        background: th.bg,
        hidden: app.hidden,
        dpr: dpr(),
      });
    }
    const ctx = uiCanvas.getContext("2d");
    if (ctx) {
      drawTexts(ctx, uiCanvas, app.scene, app.activeLayout, cam, {
        autoColor: th.autoCss,
        hidden: app.hidden,
        dpr: dpr(),
        upright: app.uprightText,
        haloColor: "rgba(10,10,10,0.92)",
      });
      if (app.tool === "measureChain" && app.chainPoints.length) {
        drawChain(ctx, cam, app.chainPoints, cursorWorld, dpr(), th.red);
      }
      if (app.tool === "measure") {
        drawMeasure(ctx, cam, {
          pending,
          result: app.measureResult,
          cursor: cursorWorld,
          snap: snapHit,
          dpr: dpr(),
          red: th.red,
          label: app.measureResult
            ? formatLength(app.measureResult.dist)
            : pending && cursorWorld
              ? formatLength(Math.hypot(cursorWorld.x - pending.x, cursorWorld.y - pending.y))
              : null,
          snapLabel: snapHit
            ? t(snapHit.kind === "midpoint" ? "snapMidpoint" : "snapEndpoint")
            : null,
        });
      }
      if (app.tool === "measureArea" && app.areaPoints.length) {
        drawAreaPolygon(
          ctx,
          cam,
          app.areaPoints,
          app.areaClosed,
          cursorWorld,
          dpr(),
          th.red,
          app.areaResult ? formatArea(app.areaResult.area) : null,
        );
      }
      if (app.tool === "calibrate") {
        const rawUnit = unitLabel(app.scene.meta.insunits);
        drawMeasure(ctx, cam, {
          pending: app.calibrateStart,
          result: app.calibrateEdge,
          cursor: cursorWorld,
          snap: snapHit,
          dpr: dpr(),
          red: th.red,
          label: app.calibrateEdge
            ? formatDist(app.calibrateEdge.dist, rawUnit)
            : app.calibrateStart && cursorWorld
              ? formatDist(Math.hypot(cursorWorld.x - app.calibrateStart.x, cursorWorld.y - app.calibrateStart.y), rawUnit)
              : null,
          snapLabel: snapHit
            ? t(snapHit.kind === "midpoint" ? "snapMidpoint" : "snapEndpoint")
            : null,
        });
      }
      if (app.searchTarget) drawSearchHighlight(ctx, cam, app.searchTarget, dpr());
    }
  }

  function formatLength(raw: number): string {
    const c = calibratedLength(raw, app.calibration);
    return formatDist(c.value, c.unit ?? unitLabel(app.scene?.meta.insunits));
  }

  function formatArea(rawArea: number): string {
    const a = areaDisplay(rawArea, app.areaUnit, app.calibration, app.scene?.meta.insunits);
    return formatDist(a.value, a.label);
  }

  function closeArea() {
    if (app.areaPoints.length < 3) return;
    app.areaClosed = true;
    app.areaResult = { area: polygonArea(app.areaPoints), points: app.areaPoints.length };
    requestDraw();
  }

  function cancelTween() {
    if (tweenRaf) cancelAnimationFrame(tweenRaf);
    tweenRaf = 0;
    tweenToken++;
  }

  function animateCameraTo(cx: number, cy: number, scale: number) {
    cancelTween();
    const token = tweenToken;
    const finish = () => {
      cam.cx = cx;
      cam.cy = cy;
      cam.scale = scale;
      app.zoomPct = Math.min(99999, Math.max(1, Math.round((cam.scale / cam.fitScale) * 100)));
      requestDraw();
    };
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    const fromScale = cam.scale;
    if (reduce || !(fromScale > 0) || !(scale > 0)) {
      finish();
      return;
    }
    const fromCx = cam.cx;
    const fromCy = cam.cy;
    const start = performance.now();
    const dur = 320;
    const step = (now: number) => {
      if (token !== tweenToken) return;
      const t = Math.min(1, (now - start) / dur);
      const k = 1 - Math.pow(1 - t, 3);
      cam.cx = fromCx + (cx - fromCx) * k;
      cam.cy = fromCy + (cy - fromCy) * k;
      cam.scale = fromScale * Math.pow(scale / fromScale, k);
      app.zoomPct = Math.min(99999, Math.max(1, Math.round((cam.scale / cam.fitScale) * 100)));
      requestDraw();
      if (t < 1) tweenRaf = requestAnimationFrame(step);
      else tweenRaf = 0;
    };
    tweenRaf = requestAnimationFrame(step);
  }

  function drawAreaPolygon(
    ctx: CanvasRenderingContext2D,
    cam: Camera,
    points: readonly Pt[],
    closed: boolean,
    cursor: Pt | null,
    ratio: number,
    color: string,
    label: string | null,
  ) {
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const screen = points.map((p) => cam.screenFromWorld(p.x, p.y));
    ctx.lineWidth = 1.5;
    ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    if (screen.length >= 2) {
      ctx.beginPath();
      screen.forEach((pt, i) => (i === 0 ? ctx.moveTo(pt.sx, pt.sy) : ctx.lineTo(pt.sx, pt.sy)));
      if (closed) ctx.closePath();
      else if (cursor) {
        const c = cam.screenFromWorld(cursor.x, cursor.y);
        ctx.lineTo(c.sx, c.sy);
      }
      if (closed) {
        ctx.save();
        ctx.fillStyle = "rgba(255,74,61,0.14)";
        ctx.fill();
        ctx.restore();
      }
      ctx.stroke();
    }
    for (const s of screen) {
      ctx.beginPath();
      ctx.arc(s.sx, s.sy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
    if (!closed && screen.length >= 3) {
      // 起点套环：提示「点这里闭合」
      ctx.beginPath();
      ctx.arc(screen[0].sx, screen[0].sy, 7, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (label && closed && screen.length) {
      let sx = 0;
      let sy = 0;
      for (const s of screen) {
        sx += s.sx;
        sy += s.sy;
      }
      sx /= screen.length;
      sy /= screen.length;
      ctx.font = '12px "SF Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = "rgba(255,255,255,0.9)";
      ctx.strokeText(label, sx, sy - 8);
      ctx.fillStyle = color;
      ctx.fillText(label, sx, sy - 8);
    }
  }

  function drawSearchHighlight(
    ctx: CanvasRenderingContext2D,
    cam: Camera,
    target: { minX: number; minY: number; maxX: number; maxY: number },
    ratio: number,
  ) {
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const tl = cam.screenFromWorld(target.minX, target.maxY);
    const br = cam.screenFromWorld(target.maxX, target.minY);
    const x = Math.min(tl.sx, br.sx) - 4;
    const y = Math.min(tl.sy, br.sy) - 4;
    const w = Math.max(2, Math.abs(br.sx - tl.sx) + 8);
    const h = Math.max(2, Math.abs(br.sy - tl.sy) + 8);
    ctx.fillStyle = "rgba(255, 214, 10, 0.16)";
    ctx.fillRect(x, y, w, h);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(255, 214, 10, 0.95)";
    ctx.strokeRect(x + 1, y + 1, w - 2, h - 2);
  }

  function requestDraw() {
    if (!raf) raf = requestAnimationFrame(draw);
  }

  // React to any relevant state change.
  $effect(() => {
    void app.scene;
    void app.activeLayout;
    void app.tool;
    void app.measureResult;
    void app.areaPoints.length;
    void app.areaClosed;
    void app.areaResult;
    void app.areaUnit;
    void app.calibration;
    void app.calibrateStart;
    void app.calibrateEdge;
    void app.searchTarget;
    void app.hidden.size;
    requestDraw();
  });

  // Upload new scenes to the GPU.
  $effect(() => {
    const s = app.scene;
    if (s) {
      renderer.uploadScene(s);
      fitRequested = "core";
      requestDraw();
    }
  });

  // Refit when switching layouts.
  $effect(() => {
    void app.activeLayout;
    if (app.scene) {
      fitRequested = "core";
      requestDraw();
    }
  });

  // External fit requests (toolbar / F key).
  $effect(() => {
    void app.fitTick;
    if (app.scene) {
      fitRequested = "all";
      requestDraw();
    }
  });

  // "Fit content": same view, minus the outliers.
  $effect(() => {
    void app.fitCoreTick;
    if (app.scene) {
      fitRequested = "core";
      requestDraw();
    }
  });

  // Reset measure state when the tool changes.
  $effect(() => {
    void app.tool;
    pending = null;
    pendingSnapped = false;
    snapHit = null;
    dragOrigin = null;
    if (app.tool !== "measure") {
      app.measureResult = null;
    }
    if (app.tool !== "measureChain") {
      app.chainPoints = [];
      app.chainResult = null;
    }
    if (app.tool !== "measureArea") {
      app.areaPoints = [];
      app.areaClosed = false;
      app.areaResult = null;
    }
    if (app.tool !== "calibrate") {
      app.calibrateStart = null;
      app.calibrateEdge = null;
    }
    requestDraw();
  });

  // 查找结果：平滑移镜到目标包围盒并高亮。每次点击都会 bump searchTick。
  $effect(() => {
    void app.searchTick;
    const target = app.searchTarget;
    if (!target || !app.scene) return;
    const w = Math.max(1e-6, target.maxX - target.minX);
    const h = Math.max(1e-6, target.maxY - target.minY);
    // 目标落在视口内约 48px 高，同时不超出视口宽度/高度。
    const scale = Math.min(48 / h, (cam.vw * 0.75) / w, (cam.vh * 0.5) / h);
    const clamped = Math.min(Math.max(scale, 1e-9), 1e9);
    animateCameraTo((target.minX + target.maxX) / 2, (target.minY + target.maxY) / 2, clamped);
    requestDraw();
  });

  // Snap candidates follow the scene, the active layout and layer visibility.
  $effect(() => {
    void app.scene;
    void app.activeLayout;
    void app.hidden.size;
    snapIndex = buildSnapIndex(app.scene, app.activeLayout, app.hidden);
  });

  /** Pointer position in CSS pixels relative to the canvas, whatever the target. */
  function canvasPoint(e: MouseEvent) {
    const r = glCanvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  /** Cursor in world units, snapped to nearby geometry unless Shift bypasses it. */
  function cursorAt(e: MouseEvent) {
    const p = canvasPoint(e);
    const w = cam.worldFromScreen(p.sx, p.sy);
    snapHit =
      (app.tool === "measure" || app.tool === "measureChain" || app.tool === "measureArea" || app.tool === "calibrate") &&
      !e.shiftKey
        ? nearestSnap(snapIndex, w.x, w.y, SNAP_PX / cam.scale)
        : null;
    cursorWorld = snapHit ?? w;
    app.coords = cursorWorld;
    return { p, w: cursorWorld };
  }

  function commitMeasure(end: { x: number; y: number }, endSnapped: boolean) {
    if (!pending) return;
    app.measureResult = {
      x1: pending.x,
      y1: pending.y,
      x2: end.x,
      y2: end.y,
      dist: Math.hypot(end.x - pending.x, end.y - pending.y),
      /* Honest annotation: only claim "snapped" when BOTH ends landed on real
         geometry.  Shift bypasses snapping, so those measurements stay silent. */
      snapped: pendingSnapped && endSnapped,
    };
    pending = null;
  }

  /** 连续测量的折线画在 UI 层，不动 GL 画布；最后一段跟鼠标走，给「还没落点」的反馈。 */
  function drawChain(ctx: CanvasRenderingContext2D, cam: Camera, points: readonly Pt[], cursor: Pt | null, ratio: number, color: string) {
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.beginPath();
    points.forEach((p, i) => {
      const s = cam.screenFromWorld(p.x, p.y);
      if (i === 0) ctx.moveTo(s.sx, s.sy);
      else ctx.lineTo(s.sx, s.sy);
    });
    if (cursor) {
      const s = cam.screenFromWorld(cursor.x, cursor.y);
      ctx.lineTo(s.sx, s.sy);
    }
    ctx.stroke();
    for (const p of points) {
      const s = cam.screenFromWorld(p.x, p.y);
      ctx.beginPath();
      ctx.arc(s.sx, s.sy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function onWheel(e: WheelEvent) {
    e.preventDefault();
    cancelTween();
    // Normalise deltaMode: Firefox reports lines (≈3) and some Windows drivers
    // report pages (≈100), both of which would make one notch nearly a no-op
    // (or a teleport) against a factor tuned for pixels.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
    const dy = e.deltaY * unit;
    // Sensitivity raised so a single wheel notch (deltaY ≈ ±100) moves ~30%.
    // Trackpad micro-events (deltaY ≈ ±2-5) still feel responsive.
    let factor = dy === 0 ? (e.deltaX < 0 ? 1.15 : 0.85) : Math.exp(-dy * 0.0032);
    factor = Math.min(Math.max(factor, 0.25), 4);
    const p = canvasPoint(e);
    cam.zoomAt(p.sx, p.sy, factor);
    app.zoomPct = Math.min(99999, Math.max(1, Math.round((cam.scale / cam.fitScale) * 100)));
    requestDraw();
  }

  function onDown(e: MouseEvent) {
    // 中键双击 = 适应内容（fit-core）：与工具栏「Fit content」同一入口。
    if (e.button === 1) {
      const now = Date.now();
      if (now - lastMiddleDown < 400) {
        lastMiddleDown = 0;
        app.fitCoreTick++;
        e.preventDefault();
      } else {
        lastMiddleDown = now;
      }
      return;
    }
    if (app.tool === "measureArea" && e.button === 0) {
      cancelTween();
      const { p, w } = cursorAt(e);
      if (app.areaClosed) {
        // 已闭合：下一次点击开始新多边形。
        app.areaPoints = [w];
        app.areaClosed = false;
        app.areaResult = null;
        requestDraw();
        return;
      }
      if (e.detail >= 2) {
        // 双击的第二下不重复落点；已有的点（双击第一下 + 之前点击）满 3 点就闭合。
        closeArea();
        return;
      }
      if (app.areaPoints.length >= 3) {
        const first = app.areaPoints[0];
        const fs = cam.screenFromWorld(first.x, first.y);
        if (Math.hypot(p.sx - fs.sx, p.sy - fs.sy) <= 12) {
          closeArea();
          return;
        }
      }
      app.areaPoints = [...app.areaPoints, w];
      requestDraw();
      return;
    }
    if (app.tool === "calibrate" && e.button === 0) {
      cancelTween();
      const { w } = cursorAt(e);
      if (!app.calibrateStart) {
        app.calibrateStart = w;
        app.calibrateEdge = null;
      } else {
        const start = app.calibrateStart;
        app.calibrateEdge = {
          x1: start.x,
          y1: start.y,
          x2: w.x,
          y2: w.y,
          dist: Math.hypot(w.x - start.x, w.y - start.y),
        };
        app.calibrateStart = null;
      }
      requestDraw();
      return;
    }
    if (app.tool === "measureChain" && e.button === 0) {
      // 逐点累加；吸附与单次量距同一套（Shift 绕过）。
      const { w } = cursorAt(e);
      app.chainPoints = [...app.chainPoints, w];
      app.chainResult = chainSummary(app.chainPoints);
      requestDraw();
      return;
    }
    if (app.tool === "measure" && e.button === 0) {
      const { p, w } = cursorAt(e);
      if (!pending) {
        // First point: remember where the press started so a drag can complete
        // the measurement on release, while a plain click keeps it pending for
        // the click-click workflow.  `cursorAt` already resolved the snap.
        pending = w;
        pendingSnapped = snapHit != null;
        app.measureResult = null;
        dragOrigin = p;
        dragMoved = false;
      } else {
        commitMeasure(w, snapHit != null);
      }
      requestDraw();
      return;
    }
    if (e.button === 0 || e.button === 1 || e.button === 2) {
      cancelTween();
      dragging = true;
      panning = true;
      last = { sx: e.clientX, sy: e.clientY };
    }
  }

  function onMove(e: MouseEvent) {
    const { p } = cursorAt(e);
    if (dragOrigin && Math.hypot(p.sx - dragOrigin.sx, p.sy - dragOrigin.sy) > DRAG_SLOP_PX) {
      dragMoved = true;
    }
    if (dragging && last) {
      cam.panByPixels(e.clientX - last.sx, e.clientY - last.sy);
      last = { sx: e.clientX, sy: e.clientY };
      requestDraw();
    } else if (
      app.tool === "measure" ||
      app.tool === "measureChain" ||
      app.tool === "measureArea" ||
      app.tool === "calibrate"
    ) {
      requestDraw();
    }
  }

  function onUp(e: MouseEvent) {
    const origin = dragOrigin;
    dragOrigin = null;
    if (origin && dragMoved && pending) {
      // Drag-to-measure: releasing with the pointer moved commits the distance.
      const { w } = cursorAt(e);
      commitMeasure(w, snapHit != null);
      requestDraw();
    }
    dragging = false;
    panning = false;
  }

  function onLeave() {
    cursorWorld = null;
    snapHit = null;
    // `null`, not {0,0}: a drawing may legitimately contain the origin, and the
    // status bar must show "—" (unknown) rather than a plausible-looking 0.000.
    app.coords = null;
  }

  function onContext(e: MouseEvent) {
    e.preventDefault();
  }

  function onKey(e: KeyboardEvent) {
    // Don't hijack typing (the layer search box) or browser shortcuts.
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const el = e.target as HTMLElement | null;
    if (el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;

    if (e.key === "Escape") {
      if (app.exportOpen) {
        // The export dialog owns its Escape (it must ignore it while a render
        // is running) — don't cancel the measure behind its back.
        return;
      }
      if (app.searchOpen) {
        closeSearch();
        requestDraw();
        return;
      }
      if (app.aboutOpen) {
        app.aboutOpen = false;
        return;
      }
      pending = null;
      pendingSnapped = false;
      dragOrigin = null;
      app.measureResult = null;
      app.chainPoints = [];
      app.chainResult = null;
      app.areaPoints = [];
      app.areaClosed = false;
      app.areaResult = null;
      app.calibrateStart = null;
      app.calibrateEdge = null;
      app.tool = "pan";
      requestDraw();
    } else if (e.key === "Enter") {
      if (app.tool === "measureArea" && !app.areaClosed && app.areaPoints.length >= 3) {
        e.preventDefault();
        closeArea();
      }
    } else if (e.key === "f" || e.key === "F") {
      if (app.scene) {
        fitRequested = "all";
        requestDraw();
      }
    } else if (e.key === "c" || e.key === "C") {
      if (app.scene) {
        fitRequested = "core";
        requestDraw();
      }
    }
  }

  let dprMq: MediaQueryList | null = null;

  /** Canvas backing stores are only re-sized inside `draw()`, so dragging the
   *  window to a display with a different scale needs an explicit nudge. */
  function watchDpr() {
    dprMq?.removeEventListener("change", onDprChange);
    dprMq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    dprMq.addEventListener("change", onDprChange);
  }

  function onDprChange() {
    cam.setViewport(wrap.clientWidth, wrap.clientHeight);
    requestDraw();
    watchDpr();
  }

  onMount(() => {
    try {
      glOk = renderer.init(glCanvas);
      if (!glOk) glError = "WebGL 初始化失败 / WebGL init failed";
    } catch (err) {
      glOk = false;
      glError = String(err);
    }
    renderer.onContextChange = () => {
      ctxLost = renderer.contextLost;
      requestDraw();
    };
    cam.setViewport(wrap.clientWidth, wrap.clientHeight);
    ro = new ResizeObserver(() => {
      cam.setViewport(wrap.clientWidth, wrap.clientHeight);
      requestDraw();
    });
    ro.observe(wrap);
    watchDpr();
  });

  onDestroy(() => {
    ro?.disconnect();
    dprMq?.removeEventListener("change", onDprChange);
    if (raf) cancelAnimationFrame(raf);
    cancelTween();
    renderer.dispose();
  });
</script>

<svelte:window onkeydown={onKey} onmouseup={onUp} />

<div class="canvas-stack" bind:this={wrap}>
  <canvas
    class="gl"
    class:panning
    bind:this={glCanvas}
    onwheel={onWheel}
    onmousedown={onDown}
    onmousemove={onMove}
    onmouseleave={onLeave}
    oncontextmenu={onContext}
  ></canvas>
  <canvas bind:this={uiCanvas} style="pointer-events:none"></canvas>
  {#if !glUsable}
    <div class="overlay">
      <div class="overlay-card">
        <div class="overlay-title">WebGL</div>
        <div class="overlay-msg">{glError || (ctxLost ? "GPU 上下文丢失，正在恢复…" : "unavailable")}</div>
      </div>
    </div>
  {/if}
</div>

<style>
  .canvas-stack {
    position: absolute;
    inset: 0;
  }
  .canvas-stack canvas {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    display: block;
  }
  canvas.gl {
    cursor: grab;
  }
  canvas.gl.panning {
    cursor: grabbing;
  }
</style>
