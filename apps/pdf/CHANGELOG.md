# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.3.0] — 2026-11-26

### Added

- **Crop pages** — trims margins on the selected pages (or on every page when
  nothing is selected). Margins are given in the orientation you actually see,
  so cropping the left edge of a rotated scan trims the left edge. The new
  `/CropBox` takes effect immediately and is a single undo step.
- **Document properties** — edit Title / Author / Subject / Keywords. Text is
  written as UTF-16 so non-Latin titles survive; clearing a field removes the
  entry instead of storing a blank one.
- **Extract embedded images** — pulls the original image objects out of the
  PDF (JPEG and JPEG 2000 byte-for-byte, 8-bit grey / RGB / with-mask as PNG).
  This is not "Export images": that one renders pages, this one keeps the
  original pixels. Encodings we cannot decode safely are counted in the toast
  rather than written out wrong.

### Changed

- **New visual system (palette v2)** — the whole interface was rebuilt on one
  token set instead of per-screen colours: neutral greys with a single red
  accent, three soft elevation steps in light mode, and layered 1 px hairlines
  in dark mode where the old build used drop shadows. Toolbars, popovers and
  the sidebar share one glass recipe on macOS and fall back to a solid surface
  on Windows.
- **Window size and position are remembered** between launches, per document
  window, and restored only if the saved frame still lands on a connected
  display.
- Text contrast was re-measured against the actual window backdrop (a light
  grey canvas, not white) and raised wherever it fell below WCAG AA. The red
  used for destructive actions and the green used for success messages both
  moved a step darker for this reason.

## [Unreleased]

### Changed

- Focus is drawn from a single ring token, so keyboard focus looks the same in
  every panel instead of inheriting the accent colour of whatever was hovered.
- Switching between light and dark fades the background, borders and text over
  200 ms instead of snapping; the sidebar and rail keep their width animation
  untouched.
- Buttons and list rows give a short press-scale, and popovers run a full
  enter/exit lifecycle rather than disappearing on the next frame. Both
  collapse to nothing when the system asks for reduced motion.
- The toolbar's More menu is grouped into three labelled sections (pages /
  document / export and convert); Merge and Split are icon-only, since their
  labels were the two longest entries in it.

### Fixed

- A batch that fails on some files now lists every failed path, not only the
  ones that came in through the file picker. Dropping a folder could report
  "37 failed" while the details named three.

## [1.2.2] — 2026-11-21

### Fixed

- Closing a window with unsaved changes now actually closes when you pick
  "Don't Save": discarding called `getCurrentWindow().close()`, which re-emits
  the close-requested event, so the guard blocked the window again and the
  user could never exit. The guard now force-closes via `destroy()`.
- Save As now updates the document name and size in the status bar instead of
  leaving the previous file's name on screen.
- "Reveal in File Explorer" selects the file instead of opening the default
  folder (Explorer needs `/select,<path>` as a single argument).
- Rotating with no selection now rotates the page you are looking at, not
  page 1.
- Merge/Split dialog errors are localised; they were hardcoded English.

### Added

- Language toggle (EN / 中) in the toolbar — the locale was previously
  auto-detected with no way to change it.

### Removed

- Unused `get_document` command, `formatSize`/`pageLabel` helpers, `clamp`,
  two unused icons and the `Modal` width prop.

## [0.1.0] — 2026-09-15

First MVP release.

### Added

- **View** — continuous scroll with lazy page rendering, thumbnail rail,
  50–300% zoom, dark/light themes.
- **Organise** — reorder pages by dragging thumbnails, rotate 90° left/right,
  delete selected pages.
- **Merge** — append any number of PDFs into a single document.
- **Split** — one file per page, every *N* pages, or custom ranges
  (`1-3, 5, 8-`).
- **Extract** — write selected pages out as a new PDF, leaving the original
  untouched.
- **Save / Save As** — fully local.
- English (default) and 简体中文 interface.
- OS drag & drop, `Ctrl/Cmd+O`, `Ctrl/Cmd+S`, `Delete` shortcuts.
- Bundled Pdfium engine fetched at build time via `scripts/fetch-pdfium.mjs`.

### Notes

- Encrypted PDFs are not yet supported.
- No undo/redo yet.
- Text editing, annotations, and OCR are deliberately out of scope for v0.1.
