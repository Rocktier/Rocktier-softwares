---
name: Rocktier Design System
colors:
  primary: "#0066D6"
  on-primary: "#FFFFFF"
  accent: "#0A84FF"
  brand-red: "#FF4A3D"
  background: "#0A0B0D"
  surface: "#121317"
  surface-container: "#17181C"
  on-background: "#F5F5F7"
  on-surface: "#F5F5F7"
  on-surface-muted: "rgba(255, 255, 255, 0.72)"
  outline: "rgba(255, 255, 255, 0.08)"
  success: "#30D158"
  warning: "#FF9F0A"
  error: "#FF4A3D"
typography:
  display: "Geist, -apple-system, BlinkMacSystemFont, SF Pro Display, Noto Sans SC, sans-serif"
  body: "Geist, -apple-system, BlinkMacSystemFont, SF Pro Text, Noto Sans SC, sans-serif"
  editorial-serif: "New York, Iowan Old Style, Songti SC, serif"
  mono: "Geist Mono, SF Mono, JetBrains Mono, monospace"
spacing:
  unit: 4px
rounded:
  DEFAULT: 8px
  sm: 12px
  md: 20px
  lg: 28px
  pill: 999px
---

# Design System: Rocktier Family (Desktop & Web)

## 1. Visual Theme & Atmosphere
Quiet Precision & Apple-Native Tactile Craft. Rocktier tools feel like bespoke offline instruments built in Rust: calm, restrained, fast, and free of SaaS noise. Desktop utilities sit on deep charcoal-obsidian surfaces (`#0A0B0D`) in dark mode and clean warm-neutral paper (`#FAFAFA` / `#FFFFFF`) in light mode, using subtle 1px hairline borders, frosted native sidebar vibrancy on macOS, and generous breathing room around the user's actual document.

Density is calibrated by product role: Writing and Journaling apps ("Art Gallery Airy", 3/10) hide chrome while typing so only paper, light, and prose remain; Document/Image/CAD/Table tools ("Daily App Balanced", 5–7/10) dedicate at least 65% of the viewport to the live canvas with crisp right-hand inspectors and read-only status bars.

## 2. Color Palette & Roles

### Primary Foundation (Dark Mode — Default)
- **Obsidian Canvas** (`#0A0B0D`) — Primary application canvas and window background (NEVER pure `#000000`)
- **Deep Slate Sidebar** (`#121317`) — Secondary navigation rails, left sidebars, and macOS vibrancy fallback
- **Elevated Graphite** (`#17181C`) — Panels, inspector cards, dialogs, and popovers
- **Whisper Glass Fill** (`rgba(255, 255, 255, 0.03)`) — Subtle card fills; hover at `0.06`, inputs at `0.04`
- **Hairline Border** (`rgba(255, 255, 255, 0.08)`) — Structural 1px dividers (dark mode uses hairline borders for elevation instead of black shadows); hover `0.16`, strong `0.38`

### Primary Foundation (Light Mode)
- **Gallery Paper** (`#FAFAFA`) — Primary background surface
- **Pure Surface** (`#FFFFFF`) — Elevated cards, modals, and document sheets
- **Ink Primary** (`#171717`) — Primary text and headlines
- **Graphite Secondary** (`#4D4D4D`) — Descriptions and metadata
- **Hairline Light** (`#EBEBEB`) — 1px structural borders; hover `#C9C9C9`

### Accent & Interactive
- **Precision System Blue** (`#0A84FF`) — Text accents, focus rings, active borders, and icons ONLY (never white-text solid fill, which fails WCAG AA at 3.65:1)
- **Solid Action Blue** (`#0066D6`) — Solid primary buttons and badges with `#FFFFFF` text (5.42:1 AA contrast); hover `#0A70E8`
- **Rocktier Signal Red** (`#FF4A3D` dark / `#E64537` light) — Brand dot, destructive confirmation, and editorial callouts; text-safe red ink `#FF4A3D` (dark) / `#C0392B` (light)

### Functional States
- **Verified Emerald** (`rgba(48, 209, 88, 0.9)`) — Completed tasks, saved byte reductions, passed checks
- **Amber Caution** (`#FF9F0A`) — Warnings, trial countdowns, non-blocking import notices
- **Critical Red** (`#FF4A3D`) — Irreversible actions (permanent redaction), errors

## 3. Typography Rules
- **UI Display & Body**: `Geist` paired with system SF Pro / bundled `Noto Sans SC` for crisp CJK rendering on Windows and macOS. Track-tight headlines (`-0.025em`), relaxed body leading (`1.55–1.65`), prose capped at `65ch–72ch` (`720px` in Write, `740px` in Journal).
- **Editorial Serif** (Write & Journal prose/date headers ONLY): `New York` / modern serif. Strictly banned inside dashboards, grids, and toolbars.
- **Monospace**: `Geist Mono` / `SF Mono` with `font-variant-numeric: tabular-nums` for file sizes, byte counts, row numbers, coordinates, and license keys.
- **Minimum Size Floor**: **12px strict minimum** across every UI label, badge, table tag, and inspector hint. Sub-12px (`9px`, `10px`, `11px`) text is forbidden.
- **Banned Fonts**: `Inter`, `Times New Roman`, `Georgia`, `Arial` as primary brand faces.

## 4. Component Stylings
- **Buttons**: Flat, zero neon outer glow, `8px` (`var(--radius-8)`) corner radius, tactile `scale(0.98)` press feedback. Minimum `44px` tap target on web/mobile. Solid primary uses `--accent-fill` (`#0066D6`) or monochrome high-contrast invert; secondary uses ghost hairline border.
- **Cards & Inspectors**: Use cards only when elevation communicates hierarchy; prefer 1px hairline dividers in dense toolbars. Corner radii strictly from L0 band (`4/5/6/7/8/9/10/12/14/20/28px` via `var(--radius-*)`, zero ad-hoc literals).
- **Inputs & Native Selects**: Always declare `color-scheme: dark` / `color-scheme: light` on theme roots so native `<select>` popups never render white-on-white. Every focusable control must show a visible `:focus-visible` ring (`2px solid var(--focus-ring)`).
- **Empty States**: Composed, calm dropzones with a one-click **`Try Sample`** action so users experience real speed before dropping sensitive files.
- **Status Bars**: Strict read-only telemetry (`≤28px` height): row/word count, encoding, elapsed ms, and `100% Offline · Zero Upload`. Never put primary actions inside the status bar.

## 5. Layout Principles
- **Canvas Dominance**: Main work canvas occupies `≥65%` of window area; sidebars stay `220px–260px`.
- **Asymmetric Web Sections**: Split Hero layouts and 2-column feature/limit comparisons. **Three equal-width horizontal cards (`repeat(3, 1fr)`) are strictly banned.**
- **Responsive Collapse**: Single-column collapse below `768px` on web, zero horizontal scroll, `100dvh` instead of `100vh`, `overscroll-behavior: contain` on desktop scroll panes.
- **Zero Chrome Clutter**: Move explanatory inspector prose into `(i)` tooltips; fade chrome to `0.14` opacity while typing in Write.

## 6. Motion & Interaction
- **Easing**: Smooth decelerating ease-out `cubic-bezier(0.22, 1, 0.36, 1)` (`140ms–220ms`); no linear robotic transitions, no `transition: all`.
- **Hardware Acceleration**: Animate only `transform` and `opacity`.
- **Reduced Motion**: Every app and stylesheet MUST honor `@media (prefers-reduced-motion: reduce)`.

## 7. Anti-Patterns (Strictly Banned)
- **No pure black (`#000000`)** on dark canvas surfaces (use `#0A0B0D` Obsidian Canvas)
- **No AI purple/blue neon gradients or glowing button shadows**
- **No raw OS emojis** in product UI (use crisp monochrome/accent SVG icons)
- **No 3-column equal card grids** (`repeat(3, 1fr)`)
- **No sub-12px UI typography** (`9px`, `10px`, `11px` banned)
- **No white text on `#0A84FF`** (use `#0066D6` `--accent-fill`)
- **No `—` em-dashes** on website HTML/JS
- **No price/trial/subscription words in MAS screenshots** (Guideline 2.3.7) and **no cross-platform names**
- **No fabricated metrics or AI clichés** ("Elevate", "Seamless", "Unleash", "Next-Gen")
