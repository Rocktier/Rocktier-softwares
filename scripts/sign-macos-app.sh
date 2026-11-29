#!/usr/bin/env bash
# 由内向外签一个 .app —— 先把包内所有 Mach-O 单独签掉，最后再签整个 bundle。
#
# 为什么需要它（2026-11-30）：
#   原先是 `codesign -s "$identity" --options runtime --timestamp -fv --deep "$app"`。
#   对 Write / Markdown / Journal / Pic2WebP 这类「包内没有任何 Mach-O」的应用没问题，
#   所以公证一直是过的；但 PDF 与 OCR 把第三方二进制放在 Contents/Resources 里
#   （pdfium 的 libpdfium.dylib、qpdf、sign-engine），而这些位置**不是** codesign
#   眼中的标准嵌套代码位置，`--deep` 不保证给它们加上硬化运行时与安全时间戳。
#   公证阶段于是判 Invalid，staple 报 Error 65 —— 报错链里不会出现「哪个文件没签对」。
#
#   Apple 对 --deep 的原话是「用于测试，不用于发行签名」，正解是由内向外逐个签。
#
# 用法: sign-macos-app.sh <app 路径> <identity> [entitlements 路径]
#       identity 传 "-" 表示 ad-hoc（不公证，仅保证 arm64 能加载）
# 退出码 0 = 签完且 --verify --strict 通过

set -uo pipefail

app="${1:-}"
identity="${2:-}"
ents="${3:-}"

[ -n "$app" ] || { echo "用法: sign-macos-app.sh <app> <identity> [entitlements]" >&2; exit 64; }
[ -n "$identity" ] || { echo "用法: sign-macos-app.sh <app> <identity> [entitlements]" >&2; exit 64; }
[ -d "$app" ] || { echo "::error::.app 不存在: $app" >&2; exit 1; }

ad_hoc=0
[ "$identity" = "-" ] && ad_hoc=1

signed=0
skipped=0

# ── 第一轮：包内所有 Mach-O（除主可执行文件）──
# 主可执行文件在 Contents/MacOS 下，稍后随 bundle 一起签，那时才带 entitlements。
while IFS= read -r -d '' f; do
  case "$f" in
    "$app"/Contents/MacOS/*) skipped=$((skipped + 1)); continue ;;
  esac
  kind=$(file -b "$f" 2>/dev/null || true)
  case "$kind" in
    *Mach-O*) ;;
    *) skipped=$((skipped + 1)); continue ;;
  esac
  if [ "$ad_hoc" -eq 1 ]; then
    codesign -s - -f "$f" >/dev/null 2>&1 || { echo "::error::ad-hoc 签名失败: $f" >&2; exit 1; }
  else
    codesign -s "$identity" --options runtime --timestamp -f "$f" >/dev/null 2>&1 \
      || { echo "::error::签名失败: $f" >&2; exit 1; }
  fi
  signed=$((signed + 1))
  echo "    signed nested: ${f#"$app"/}"
done < <(find "$app" -type f -print0)

# ── 第二轮：整个 bundle ──
if [ "$ad_hoc" -eq 1 ]; then
  if [ -n "$ents" ]; then
    codesign -s - -f --deep --entitlements "$ents" "$app" || exit 1
  else
    codesign -s - -f --deep "$app" || exit 1
  fi
else
  if [ -n "$ents" ]; then
    codesign -s "$identity" --options runtime --timestamp -f --deep --entitlements "$ents" "$app" || exit 1
  else
    codesign -s "$identity" --options runtime --timestamp -f --deep "$app" || exit 1
  fi
fi

codesign --verify --deep --strict "$app" || { echo "::error::签名校验未通过: $app" >&2; exit 1; }
echo "    包内 Mach-O 已单独签 ${signed} 个，其余 ${skipped} 个非代码文件跳过"

# ── 断言：真身份签名必须带安全时间戳 ──
if [ "$ad_hoc" -eq 0 ]; then
  info=$(codesign -dv --verbose=4 "$app" 2>&1 || true)
  case "$info" in
    *"Timestamp="*) ;;
    *) echo "::error::.app 签名缺少 secure timestamp" >&2; exit 1 ;;
  esac
fi

exit 0
