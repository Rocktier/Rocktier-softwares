/**
 * Stage 330 task 3 — Before/After comparison for one converted image.
 *
 * Why: the grid thumbnail (~130px) cannot show "did the webp lose detail".
 * The Quick Look overlay answers "what does the output look like"; this adds
 * "what changed vs the source" with a draggable split, reusing the same
 * .ql-overlay visual contract so there is no second modal language.
 *
 * §二-2 ② moved the same split into the grid: clicking a tile now shows it
 * in place, double-click still zooms to the full-screen pair. Both surfaces
 * are the *same* binding (`mountPair`) with different element ids — a second
 * copy of the clip logic would drift the moment one side gets a fix.
 *
 * Backend: the `convert-progress` event now carries `output_path` (Pic2WebP
 * lib.rs FileProgress). We read it from the live `files` array, then render
 * source on the left and `generate_thumbnail(outPath, size)` on the right.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";

const BIG_SIZE = 1600; // full-screen pair: detail is the whole point
const INLINE_SIZE = 900; // in-grid pair: never bigger than the canvas it lands in

/**
 * Bind one canvas pair (before / after / split slider) to a set of element ids.
 * @returns {{show: function(string):Promise<boolean>, hide: function():void,
 *            isOpen: function():boolean, current: function():string|null}|null}
 */
function mountPair(ids, getFile, size) {
  const overlay = document.getElementById(ids.overlay);
  const before = document.getElementById(ids.before);
  const after = document.getElementById(ids.after);
  const range = document.getElementById(ids.range);
  const name = ids.name ? document.getElementById(ids.name) : null;
  if (!overlay || !before || !after || !range) return null;

  let path = null; // 异步缩略图回来时以它为准，晚到的旧结果一律丢弃

  function setSplit(pct) {
    range.value = String(pct);
    after.style.clipPath = `inset(0 0 0 ${pct}%)`;
    range.parentElement?.style.setProperty("--split", `${pct}%`);
  }
  range.addEventListener("input", () => setSplit(Number(range.value) || 0));

  async function show(filePath) {
    const f = getFile?.(filePath);
    if (!f?.outputPath || !isTauri()) return false;
    path = filePath;
    setSplit(Number(range.value) || 50);
    before.src = filePath;
    before.alt = "";
    after.style.visibility = "visible";
    after.removeAttribute("src");
    if (name) name.textContent = filePath.split(/[/\\]/).pop();
    overlay.hidden = false;
    try {
      const url = await invoke("generate_thumbnail", { path: f.outputPath, size });
      if (path !== filePath) return true;
      after.src = url || "";
    } catch (_) {
      if (path !== filePath) return true;
      // 产物缩略图取不到时留白，比拿一张错的源图冒充「After」诚实。
      after.style.visibility = "hidden";
    }
    return true;
  }

  function hide() {
    path = null;
    overlay.hidden = true;
    before.removeAttribute("src");
    after.removeAttribute("src");
  }

  const can = (p) => isTauri() && !!getFile?.(p)?.outputPath;

  return { show, hide, can, overlay, current: () => path, isOpen: () => path !== null };
}

function setupComparison({ getFile }) {
  const pair = mountPair(
    { overlay: "cmp-overlay", before: "cmp-before", after: "cmp-after", range: "cmp-range" },
    getFile,
    BIG_SIZE,
  );
  if (!pair) return { open: () => {}, inline: null };
  const { overlay } = pair;
  const frame = document.getElementById("cmp-frame");

  function hide() {
    overlay.classList.remove("open");
    // 等淡出走完再摘 src：先摘的话浮层会在动画里闪成空框。
    setTimeout(() => { overlay.hidden = true; }, 180);
    pair.hide();
  }

  async function open(filePath) {
    // 没有产物的瓦片不要开一个空框：先问一句，再决定露不露这层浮层。
    if (!pair.can(filePath)) return;
    overlay.hidden = false;
    requestAnimationFrame(() => overlay.classList.add("open"));
    await pair.show(filePath);
  }

  overlay.addEventListener("click", (e) => {
    if (!frame.contains(e.target)) hide();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !overlay.hidden) { e.preventDefault(); hide(); }
  });

  return { open };
}

/** 网格里的那份：选中瓦片就地展开，再点同一张收起。 */
function setupInline({ getFile }) {
  const pair = mountPair(
    {
      overlay: "cmp-inline",
      before: "cmpi-before",
      after: "cmpi-after",
      range: "cmpi-range",
      name: "cmpi-name",
    },
    getFile,
    INLINE_SIZE,
  );
  if (!pair) return { toggle: async () => false, hide: () => {}, isOpen: () => false };

  async function toggle(filePath) {
    if (pair.current() === filePath) { pair.hide(); return false; }
    const ok = await pair.show(filePath);
    if (!ok) pair.hide();
    return ok;
  }

  document.getElementById("cmpi-close")?.addEventListener("click", () => pair.hide());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && pair.isOpen()) pair.hide();
  });

  return { toggle, hide: pair.hide, isOpen: pair.isOpen, current: pair.current };
}

export function initCompare({ getFile } = {}) {
  const modal = setupComparison({ getFile });
  return { open: modal.open, inline: setupInline({ getFile }) };
}
