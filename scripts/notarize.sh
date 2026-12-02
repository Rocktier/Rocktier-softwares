#!/usr/bin/env bash
# 公证任意可提交物（.dmg / .zip / .app），成功后 staple 票据。
#
# 为什么要有通用版（2026-12-02，D-207）：
#   原来只有 notarize-dmg.sh —— 公证对象是 **dmg**，票据就钉在 dmg 尾部。
#   `.app` 自己从没单独公证过，于是「把 app 从 dmg 里拖出来、断网启动」会被
#   Gatekeeper 拦（联网时它能靠在线查询混过去，所以一直没人发现）。
#   现在两条都要：先给 .app 单独公证 + staple，再打进 dmg、再给 dmg 公证 + staple。
#
# 认证优先级（谁在就用谁；与 notarize-dmg.sh 完全一致，不再各写一份）：
#   1. APPLE_API_KEY_P8 + APPLE_API_KEY_ID + APPLE_API_ISSUER  → --key / --key-id / --issuer
#   2. APPLE_ID + APPLE_APP_PASSWORD (+ APPLE_TEAM_ID)         → --apple-id / --password / --team-id
#   3. 都没有 → 退出码 3（调用方当作「跳过公证」）
#      但若此时 APPLE_CERT_P12 存在，说明「证书配了、凭据没配」——配置错误，退出码 4。
#
# 用法：bash scripts/notarize.sh <path>
#   .app  → 内部 ditto 成 zip 提交，票据 staple 回 .app
#   .zip  → 直接提交，**不 staple**（zip 没有可 staple 的容器，调用方要自己 staple 里面的东西）
#   .dmg  → 提交后 staple 回 dmg
# 退出码：0 成功 / 3 无凭据跳过 / 4 证书已配但无凭据 / 其他 notarytool·stapler 失败码

set -uo pipefail

target="${1:-}"
[ -n "$target" ] || { echo "用法: notarize.sh <app|zip|dmg>" >&2; exit 64; }
[ -e "$target" ] || { echo "路径不存在: $target" >&2; exit 64; }

kick=""
kind_target=""
case "$target" in
  *.app)
    [ -d "$target" ] || { echo "不是 .app 目录: $target" >&2; exit 64; }
    kick="$(mktemp -d)/$(basename "$target").zip"
    ditto -c -k --keepParent "$target" "$kick" || { echo "ditto 打包失败" >&2; exit 64; }
    kind_target="app"
    ;;
  *.zip)
    [ -f "$target" ] || { echo "不是文件: $target" >&2; exit 64; }
    kick="$target"
    kind_target="zip"
    ;;
  *.dmg)
    [ -f "$target" ] || { echo "不是文件: $target" >&2; exit 64; }
    kick="$target"
    kind_target="dmg"
    ;;
  *)
    echo "不认识的类型: ${target}（只处理 .app / .zip / .dmg）" >&2
    exit 64
    ;;
esac

auth=()
kind=""

if [ -n "${APPLE_API_KEY_P8:-}" ] && [ -n "${APPLE_API_KEY_ID:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ]; then
  key_dir="${RUNNER_TEMP:-$(mktemp -d)}"
  key="$key_dir/AuthKey_${APPLE_API_KEY_ID}.p8"
  printf '%s' "$APPLE_API_KEY_P8" | base64 --decode > "$key"
  chmod 600 "$key"
  auth=(--key "$key" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER")
  kind="api-key ${APPLE_API_KEY_ID}"
elif [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_APP_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
  auth=(--apple-id "$APPLE_ID" --password "$APPLE_APP_PASSWORD" --team-id "$APPLE_TEAM_ID")
  kind="apple-id ${APPLE_ID}"
else
  if [ -n "${APPLE_CERT_P12:-}" ]; then
    echo "::error::APPLE_CERT_P12 已配置，但没有任何公证凭据（APPLE_API_KEY_P8/ID/ISSUER 或 APPLE_ID/APPLE_APP_PASSWORD）。这会让产物变成 Unnotarized Developer ID，Gatekeeper 必然拒绝。请把公证凭据一并传进这个步骤的 env。" >&2
    exit 4
  fi
  echo "::warning::没有任何公证凭据（APPLE_API_* 或 APPLE_ID/APPLE_APP_PASSWORD），跳过公证。签名已生效，但下载后 Gatekeeper 仍会拦一次。" >&2
  exit 3
fi

echo "notarizing $(basename "$kick") as $kind (target=$kind_target)"
# 不再用 `|| exit $?` 直接传下去：notarytool 的 `--wait` 在审核判 Invalid 时**退出码仍是 0**，
# 于是下一步 staple 才报 `Record not found / Error 65`，看起来像票据丢了或证书坏了（2026-11-30 查三小时）。
submit_out=$(xcrun notarytool submit "$kick" "${auth[@]}" --wait 2>&1)
submit_rc=$?
printf '%s\n' "$submit_out"
sub_id=$(printf '%s\n' "$submit_out" | sed -n 's/^ *id: *//p' | head -1)

# 用 case 而不是 `grep -q`：pipefail 下 grep 提前退出会让上游吃 SIGPIPE(141)。
case "$submit_out" in
  *"status: Accepted"*) ;;
  *)
    echo ""
    echo "::error::公证未通过（notarytool exit=$submit_rc, id=${sub_id:-unknown}）"
    if [ -n "$sub_id" ]; then
      echo "───── 以下是 Apple 的公证日志（关键看 issues 里的 message）─────"
      xcrun notarytool log "$sub_id" "${auth[@]}" || echo "（取公证日志失败，可能日志还没生成，可稍后 xcrun notarytool log $sub_id 重取）"
    fi
    exit 1
    ;;
esac

if [ "$kind_target" = "zip" ]; then
  echo "::notice::zip 提交完成，但 zip 没有可 staple 的容器 —— 调用方需自行 staple 包里的 .app"
  rm -rf "$(dirname "$kick")" 2>/dev/null || true
  exit 0
fi

xcrun stapler staple "$target" || exit $?
xcrun stapler validate "$target" || exit $?
echo "stapled $(basename "$target")"
[ "$kind_target" = "app" ] && rm -rf "$(dirname "$kick")" 2>/dev/null || true
exit 0
