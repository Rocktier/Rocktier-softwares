# Store assets — state and how to re-capture

This folder holds the Store / App Store listing material for Rocktier Markdown.
Screenshots are the v2 Windows set (2560×1600 PNG, real installed build on
Windows, English UI), captured 2026-12-15 from a real app window.

| File | Role |
|---|---|
| `demo.md` | The document shown in the screenshots. A realistic scenario (field notes on offline-first software), not a self-description of the screenshot process. |
| `demo-code-math.md` | Second document used for the code + math screenshot. |
| `listing-en.md` | English listing copy (source of truth for the Markdown listing). |
| `win-01-preview.png` | 2560×1600 — fallback preview view. |
| `win-02-split.png` | 2560×1600 — split view: source + rendered page with scroll sync. |
| `win-03-code-math.png` | 2560×1600 — highlighted code blocks and KaTeX math. |
| `win-04-outline-export.png` | 2560×1600 — outline with density bars and HTML / PDF export. |
| `win-05-family.png` | 2560×1600 — shared black-and-white family promise graphic (same file across all 8 apps). |
| `store-tile-300.png` | 300×300 app tile. |
| `poster.png` | 9:16 Store poster (1440×2160). |

## Capture rules

- **Real app only**: screenshots must be captured from the real installed app,
  never rendered headless. In a headless browser `isTauri()` is false and every
  `invoke()`-backed element degrades to a placeholder.
- **Format**: 2560×1600 RGB PNG (no alpha), English UI, v2 visual system
  (warm paper / cool blue canvas, single accent #2563eb, Noto Sans SC Black
  two-line headline with highlighted keyword).
- **Verify by content**: captions in `docs/store-upload/content.json` must
  match what is on screen; no temp paths or personal usernames.
- The older macOS 1280×800 captures (`screenshot-*.png`) were removed with the
  v2 rollout; captions and order live in `docs/store-upload/content.json`.
