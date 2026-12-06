/**
 * Stage 330 task 3 — Before/After comparison for one converted image.
 *
 * Why: the grid thumbnail (~130px) cannot show "did the webp lose detail".
 * The Quick Look overlay answers "what does the output look like"; this adds
 * "what changed vs the source" with a draggable split, reusing the same
 * .ql-overlay visual contract so there is no second modal language.
 *
 * Backend: the `convert-progress` event now carries `output_path` (Pic2WebP
 * lib.rs FileProgress). We read it from the live `files` array, then render
 * source on the left and `generate_thumbnail(outPath, 1600)` on the right.
 */
import { invoke, isTauri } from "@tauri-apps/api/core";

const BIG_SIZE = 1600;

function setupComparison({ getFile }) {
  const overlay = document.getElementById("cmp-overlay");
  const frame = document.getElementById("cmp-frame");
  const before = document.getElementById("cmp-before");
  const after = document.getElementById("cmp-after");
  const range = document.getElementById("cmp-range");
  if (!overlay || !frame || !before || !after || !range) return;

  let currentPath = null;

  function hide() {
    overlay.classList.remove("open");
    setTimeout(() => { overlay.hidden = true; }, 180);
    currentPath = null;
    before.removeAttribute("src");
    after.removeAttribute("src");
  }

  async function open(filePath) {
    if (!filePath || !isTauri()) return;
    const f = getFile?.(filePath);
    if (!f?.outputPath) return;
    currentPath = filePath;
    before.src = filePath;
    range.value = "50";
    after.style.clipPath = "inset(0 0 0 50%)";
    overlay.hidden = false;
    requestAnimationFrame(() => overlay.classList.add("open"));
    try {
      const url = await invoke("generate_thumbnail", { path: f.outputPath, size: BIG_SIZE });
      if (currentPath !== filePath) return;
      after.src = url || "";
    } catch (_) {
      if (currentPath !== filePath) return;
      after.style.visibility = "hidden";
    }
  }

  range.addEventListener("input", () => {
    after.style.clipPath = `inset(0 0 0 ${range.value}%)`;
  });
  overlay.addEventListener("click", (e) => {
    if (!frame.contains(e.target)) hide();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !overlay.hidden) { e.preventDefault(); hide(); }
  });

  return { open };
}

export function initCompare({ getFile } = {}) {
  return setupComparison({ getFile });
}