#!/usr/bin/env bash
# Canonical GitHub Release title: Rocktier <Product> v<SemVer>
# Usage: bash scripts/release-title.sh <app-slug>/v<major>.<minor>.<patch>
set -euo pipefail
tag="${1:?usage: release-title.sh <app-slug>/vX.Y.Z}"
slug="${tag%%/*}"
version="${tag#*/}"
case "$slug" in
  pdf)        product="PDF" ;;
  markdown)   product="Markdown" ;;
  write)      product="Write" ;;
  journal)    product="Journal" ;;
  ocr)        product="OCR" ;;
  compressor) product="Compressor" ;;
  pic2webp)   product="Pic2WebP" ;;
  cad-viewer) product="CAD Viewer" ;;
  table)      product="Table" ;;
  *) echo "Unsupported release slug: $slug (tag: $tag)" >&2; exit 1 ;;
esac
if ! [[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "Invalid release tag: $tag (expected <slug>/vX.Y.Z)" >&2
  exit 1
fi
printf 'Rocktier %s %s\n' "$product" "$version"
