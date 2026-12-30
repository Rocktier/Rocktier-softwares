# Release & Tag Conventions

All nine desktop apps live in this monorepo. Every production release follows these rules.

## Tags

- Format: `<slug>/v<MAJOR>.<MINOR>.<PATCH>` (pre-release suffixes such as `-beta.1` are allowed).
- Allowed slugs and GitHub Release product names:

| Tag slug | GitHub Release product |
| --- | --- |
| `pdf` | `Rocktier PDF` |
| `markdown` | `Rocktier Markdown` |
| `write` | `Rocktier Write` |
| `journal` | `Rocktier Journal` |
| `ocr` | `Rocktier OCR` |
| `compressor` | `Rocktier Compressor` |
| `pic2webp` | `Rocktier Pic2WebP` |
| `cad-viewer` | `Rocktier CAD Viewer` |
| `table` | `Rocktier Table` |

- Never reuse a tag or move a published tag. Tag only a commit whose `Checks` and `Family contract` are green (verify with `scripts/release-precheck.sh` in `rocktier-docs`).
- Legacy non-product tags (`verify-20261130`, `cad-viewer/v0.2.27-cm6test`) are kept for history only; do not create new tags outside the format above.

## GitHub Release title

- Always: `Rocktier <Product> v<MAJOR>.<MINOR>.<PATCH>`, for example `Rocktier PDF v1.3.8` or `Rocktier CAD Viewer v0.2.27`.
- The release `tag_name` stays `<slug>/v<MAJOR>.<MINOR>.<PATCH>`.
- Workflows compute the title with `bash scripts/release-title.sh "<tag>"`; the script rejects unknown slugs and malformed versions. `.github/workflows/tag-convention.yml` validates the same format on tag push.
- Releases are created as drafts, assets are uploaded and verified, then published with `gh release edit ... --draft=false --latest`. Main-branch builds never create or overwrite a Release.

## Workflow display names

Product workflows use a uniform `Rocktier <Product> · <kind>` display name:

- `Rocktier <Product> · Build & Release` for tag/manual installers
- `Rocktier <Product> · MAS Package` for Mac App Store `.app` packaging
- `Rocktier <Product> · Store MSIX` for Microsoft Store packaging
- `Rocktier Journal · Build Windows` for the standalone Journal MSI workflow
- `Rocktier Pic2WebP · Encoding Benchmark` and `Rocktier Table · Benchmark` for benchmarks
- Shared workflows (`Checks`, `Family contract`, `Family lockfile sync`, `NPM lock sync`, `Sync site checksums`, `Updater manifest`, `Signing smoke test`, `UI shots`) keep their neutral names.

## Release checklist

1. Bump the app version in the same commit as the release notes and confirm `Checks` is green.
2. Verify `scripts/release-precheck.sh <app> --sha <sha>` is zero (when the docs-repo helper is available).
3. Create and push `<slug>/v<version>` (annotated tag).
4. Let the product's `Build & Release` workflow produce draft assets, verify the asset list, then publish `--draft=false --latest`.
5. Sync the website `checksums.json` (`Sync site checksums`) and check `https://rocktier.com/changelog` / product page.
