# Changelog

All notable changes to this project are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This file starts at 1.5.0. Write shipped as 1.4.x for a year before it, and
those releases were never written down; rather than reconstruct them from
commit messages and guess at what users actually saw, they are simply not
listed here.

## [Unreleased]

### Changed

- Focus is drawn from a single ring token, so keyboard focus looks the same in
  every panel instead of inheriting the accent colour of whatever was hovered.
- Switching between light and dark fades the background, borders and text over
  200 ms instead of snapping. The sidebar keeps its width animation untouched.
- Buttons and menu rows give a short press-scale, and popovers run a full
  enter/exit lifecycle rather than disappearing on the next frame. Both
  collapse to nothing when the system asks for reduced motion.
- Text contrast was re-measured against the actual window backdrop (a light
  grey canvas, not white) and raised wherever it fell below WCAG AA. This is
  why the red used for destructive actions and the green used for confirmations
  are a step darker than in 1.5.0.

### Fixed

- The status bar showed the literal string `status.unsaved` in builds where the
  document had not been saved yet, because three dictionary keys
  (`unsaved`, `unsavedTitle`, `draftTitle`) were missing.

## [1.5.0] — 2026-11-26

### Added

- **Convert to Traditional or Simplified Chinese** — converts the body text and
  leaves code blocks, inline code, link targets and frontmatter alone. A
  document about Chinese text can mention `简体` in a code sample without
  having that sample rewritten.
- **Window size and position are remembered** between launches, per document
  window, and restored only if the saved frame still lands on a connected
  display.
- The window title now carries the file name and a dot for unsaved changes, so
  the Dock and the window switcher distinguish two open drafts.
- Closing with unsaved changes offers **Save and Close** instead of forcing a
  choice between losing the work and staying put.

### Changed

- **New visual system (palette v2)** — the interface was rebuilt on one token
  set: neutral greys with a single red accent, three soft elevation steps in
  light mode, and layered 1 px hairlines in dark mode where the old build used
  drop shadows. Toolbars, popovers and the sidebar share one glass recipe on
  macOS and fall back to a solid surface on Windows.
- Update checks now read the monorepo's release feed and pick the newest entry
  for this app's prefix, so a Write build never offers a PDF download.
- Menu labels on Windows are localised; the full-screen item used to stay
  English.

### Fixed

- Open, save and print failures report the actual reason instead of one generic
  sentence, which used to hide "permission denied" behind "could not save".
- The outbound-link buttons in the About panel did nothing on macOS: the command
  they invoked was never registered, and the family releases page was not in the
  allow-list.
