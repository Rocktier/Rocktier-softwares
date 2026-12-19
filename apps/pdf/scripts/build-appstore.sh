#!/bin/bash
# Rocktier PDF —— Mac App Store 打包（两段式）
#
#   用法:
#     bash scripts/build-appstore.sh pack                 # 编 mas 渠道 arm64 .app（CI 或本机有 Rust 时）
#     bash scripts/build-appstore.sh pack --build-num 812 # 指定 CFBundleVersion
#     bash scripts/build-appstore.sh sign --zip <路径>    # 本机：嵌描述文件 + 签名 + 出 .pkg
#     bash scripts/build-appstore.sh sign --app <路径>
#
#   环境变量:
#     MAS_PROFILE       描述文件路径（默认自动按 bundle id 匹配）
#     MAS_SIGN_ID       覆盖 .app 签名身份（默认从钥匙串探测 Apple Distribution）
#     MAS_INSTALLER_ID  覆盖 .pkg 签名身份（默认从钥匙串探测 Installer 证书）
#     BUILD_NUM         pack 的 CFBundleVersion（默认 git 提交数；CI 传 run_number）
#
# ─────────────────────────────────────────────────────────────────────
# 为什么拆成 pack / sign 两段
# ─────────────────────────────────────────────────────────────────────
# 1) 渠道是**编译期常量**：src-tauri/src/license.rs 里
#      option_env!("ROCKTIER_CHANNEL") == Some("mas")
#    决定启用 MAS 的 3 天试用 + StoreKit 内购解锁；直发 / 微软商店渠道的 .app
#    无法靠重签变成 MAS 渠道版，二进制里已经写死了 —— 必须重新编译。
#    MAS 包不许出现站外购买入口（Apple 3.1.1），解锁只能走系统内购。
#
# 2) 本机没有 Rust 工具链（家族准则 §14 铁律 #7）：编译放 CI，签名留本机。
#    这样私钥永远不出本机，CI 也不需要任何证书 secrets —— 与直发轨的
#    APPLE_CERT_P12（Developer ID）那套完全解耦，两套证书不可混用。
#
# 3) 本机有 productbuild / codesign（CLT 已装），产 .pkg 这一段完全够用。
#
# ─────────────────────────────────────────────────────────────────────
# 两个已实测的坑（别再踩）
# ─────────────────────────────────────────────────────────────────────
# · codesign 传 --entitlements 时**不会**自动从 embedded.provisionprofile 补
#   com.apple.application-identifier / com.apple.developer.team-identifier。
#   缺这两项的包 codesign --verify 照样绿，只在 ASC 上传阶段被拒 —— 所以本脚本
#   从描述文件里读出来显式注入，并逐项断言。
# · 不要加 --timestamp：MAS 签名不需要可信时间戳，而本机点该参数会去连 Apple
#   时间戳服务，网络不通时会整条命令挂死（实测被 SIGTERM 掐掉，还留下 .cstemp
#   残骸让下一次 --verify 报「a sealed resource is missing」）。

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$SCRIPT_DIR"

VERSION=$(node -p "require('./package.json').version")
BUNDLE_ID=$(node -p "require('./src-tauri/tauri.conf.json').identifier")
APP_NAME=$(node -p "require('./src-tauri/tauri.conf.json').productName")
OUT_DIR="$SCRIPT_DIR/build/appstore"

TMP_PATHS=()
cleanup() {
    local p
    for p in ${TMP_PATHS[@]+"${TMP_PATHS[@]}"}; do
        [ -n "$p" ] && rm -rf "$p"
    done
}
trap cleanup EXIT

die() { echo "❌ $*" >&2; exit 1; }
say() { echo "   $*"; }

# 注意：macOS 的 mktemp 要求模板**以 XXXXXX 结尾**。写成
#   mktemp /tmp/xxx-XXXXXX.plist
# 不会随机化 —— 它把整串当固定路径，第一次成功、第二次报 File exists。
# 所以这里一律不带后缀，扩展名对后续 plist/codesign 都无所谓。
#
# 也**不能**写成 `f=$(tmpfile ...)`：命令替换会开子 shell，TMP_PATHS+= 的修改
# 传不回父 shell，trap 就清不掉临时文件（实测 /tmp 里堆了 rocktier-pdf-mas-app-*）。
# 统一用 TMP_LAST 回传。
TMP_LAST=""
tmpfile() {
    TMP_LAST=$(mktemp "$1")
    TMP_PATHS+=("$TMP_LAST")
}

tmpdir() {
    TMP_LAST=$(mktemp -d "$1")
    TMP_PATHS+=("$TMP_LAST")
}

# 读 Info.plist 的字符串键。
# 不用 plutil -extract：键缺失时它把报错写进 stdout，`$(...) || echo ""` 会把
# 错误文本当成取值带出来（实测「分类」一行打印成了一整条 plutil 报错）。
plist_str() {
    /usr/libexec/PlistBuddy -c "Print :$2" "$1" 2>/dev/null || true
}

# ─────────────────────────────────────────────────────────────────────
# pack：编 MAS 渠道 arm64 单架构 .app（口径见函数内注释，2026-12-19 定案）
# ─────────────────────────────────────────────────────────────────────
cmd_pack() {
    local build_num="$1"

    # 无条件设死：本脚本唯一合理的渠道就是 mas（Mac App Store）。
    # mas 与微软商店轨的 store 不同：它带「3 天应用内试用 + StoreKit 内购解锁」，
    # 依 Apple 3.1.1 只能走系统内购，不能出现站外购买入口。
    export ROCKTIER_CHANNEL=mas
    # StoreKit 2 需要 macOS 12；与 tauri.appstore.conf.json 的 minimumSystemVersion 同步。
    export MACOSX_DEPLOYMENT_TARGET=12.0

    command -v npx >/dev/null 2>&1 || die "缺 npx（需要 Node.js）"

    echo "=============================================="
    echo "  MAS pack：mas 渠道 arm64 .app"
    echo "=============================================="
    say "产品:     ${APP_NAME}"
    say "版本:     ${VERSION}（build ${build_num}）"
    say "渠道:     ROCKTIER_CHANNEL=${ROCKTIER_CHANNEL}"
    say "配置:     src-tauri/tauri.appstore.conf.json"

    # bundleVersion 只在 CI 注入：写进临时合并配置，不改仓库里的文件
    local tmp_conf
    tmpfile /tmp/rocktier-pdf-mas-conf-XXXXXX
    tmp_conf="$TMP_LAST"
    MAS_TMP_CONF="$tmp_conf" MAS_BUILD_NUM="$build_num" node -e '
      const fs = require("fs");
      const conf = JSON.parse(fs.readFileSync("src-tauri/tauri.appstore.conf.json", "utf8"));
      conf.bundle = conf.bundle || {};
      conf.bundle.macOS = conf.bundle.macOS || {};
      conf.bundle.macOS.bundleVersion = process.env.MAS_BUILD_NUM;
      fs.writeFileSync(process.env.MAS_TMP_CONF, JSON.stringify(conf, null, 2) + "\n");
    '

    # ROCKTIER_CHANNEL 是 option_env! 的编译期常量：cargo 只按源码内容判断要不要
    # 重编，环境变量变了它不知道。target 里若留着上一次 direct / store 渠道的产物，
    # 本次「MAS 包」会原样复用它 —— 包能传能审，但里面没有 StoreKit 解锁
    # （MSIX 工作流吃过同一个亏，见 store-msix.yml 第 6 行）。touch 一下强制重编
    # 本 crate，依赖的编译缓存照旧，只多几十秒。
    touch src-tauri/src/lib.rs src-tauri/src/main.rs

    # 架构口径（2026-12-19 定案，改自 universal）：MAS 轨出 **arm64 单架构**包。
    # 原因是包内三个原生 sidecar 补不齐 x86_64，不是嫌麻烦：
    #   · qpdf / libqpdf / libcrypto / libjpeg 由 brew 归集，而 Homebrew 官方
    #     formulae API 现在只发 arm64_golden_gate / arm64_sequoia / arm64_tahoe 与
    #     x86_64_linux —— **没有任何 x86_64 macOS bottle**，要就得从源码给 Intel 编。
    #   · libpdfium 虽有 mac-x64 切片，但 stage_pdfium() 按 cargo 的 TARGET 往同一个
    #     resources/pdfium-runtime/ 里写（src-tauri/build.rs:52-92）。universal 会跑
    #     两遍编译，后一遍把前一遍覆盖掉 —— 包里那份 dylib 的架构取决于「最后完成的
    #     target」，与构建机无关。1.3.8 在 arm64 池实测仍是 x86_64 单切片即为此。
    # 主程序 universal + sidecar 单架构 = 两个架构各坏一半，比老实出 arm64 更糟。
    # 代价（已确认接受）：productbuild 会把 hostArchitectures 写成 arm64，Intel Mac
    # 的 MAS 用户不再收到新版；OCR 早已因同一问题走这条，先例一致。
    echo ""
    echo "📦 Tauri build（arm64，mas feature，只产 .app）..."
    npm run tauri -- build \
        --config "$tmp_conf" \
        --target aarch64-apple-darwin \
        --features mas \
        --bundles app

    local bundle_dir="src-tauri/target/aarch64-apple-darwin/release/bundle/macos"
    local app
    app=$(find "$bundle_dir" -maxdepth 1 -name '*.app' -print -quit 2>/dev/null)
    [ -n "$app" ] || die "构建后找不到 .app（${bundle_dir}）"

    # 架构硬断言：MAS 轨要 arm64，主程序与包内每一个 Mach-O 都得带。
    local bin archs
    bin=$(find "$app/Contents/MacOS" -maxdepth 1 -type f -perm -111 -print -quit)
    [ -n "$bin" ] || die "找不到可执行文件"
    archs=$(lipo -archs "$bin" 2>/dev/null || echo "")
    say "架构: ${archs}"
    case "$archs" in *arm64*) ;; *) die ".app 缺 arm64 架构（lipo -archs 输出：${archs}）" ;; esac

    # 主程序带 arm64 不等于跑得起来：1.3.8 的教训是主程序 universal、sidecar 单架构，
    # 装上去 open 报 POSIX 153、进程卡 UE，只有真机看得见的缺陷提前到出件处判。
    local thin="" macho
    while IFS= read -r -d '' macho; do
        file -b "$macho" | grep -q "Mach-O" || continue
        lipo -archs "$macho" 2>/dev/null | grep -q arm64 || thin="${thin}$(basename "$macho") "
    done < <(find "$app/Contents" -type f \( -name '*.dylib' -o -perm -111 \) -print0)
    [ -z "$thin" ] || die "包内有 Mach-O 缺 arm64 切片，Apple Silicon 上必死：${thin}"

    # CFBundleVersion 复核：注入没生效的话 ASC 会因为 build 号重复拒收
    local got_build
    got_build=$(plist_str "$app/Contents/Info.plist" CFBundleVersion)
    [ "$got_build" = "$build_num" ] \
        || die "CFBundleVersion 注入失败（期望 ${build_num}，实际 ${got_build:-空}）"

    mkdir -p "$OUT_DIR"
    local zip="$OUT_DIR/${BUNDLE_ID}-mas-${VERSION}-${build_num}.app.zip"
    rm -f "$zip"
    ditto -c -k --keepParent "$app" "$zip"
    [ -s "$zip" ] || die "zip 为空：${zip}"

    echo ""
    echo "=============================================="
    echo "  ✅ pack 完成"
    echo "=============================================="
    say "产物: ${zip}"
    say "大小: $(du -h "$zip" | cut -f1)"
    echo ""
    echo "下一步（本机）:"
    echo "  bash scripts/build-appstore.sh sign --zip ${zip}"
}

# ─────────────────────────────────────────────────────────────────────
# sign：嵌描述文件 + 沙箱 entitlements + Apple Distribution 签名 + productbuild
# ─────────────────────────────────────────────────────────────────────
find_profile_for() {
    # $1 = 期望的 bundle id（不带 TEAMID 前缀）
    # 按后缀匹配而不是精确匹配：team id 前缀无需由调用方猜出来。
    # 注意不能用 `PlistBuddy ... /dev/stdin` —— 实测报
    #   Cannot parse a NULL or zero-length data / Error Reading File: /dev/stdin
    # 必须落成真实文件再读。
    local want="$1" cand app_id probe
    for cand in "$HOME/Desktop/rocktier-certs/"*.provisionprofile \
                "$HOME/Library/MobileDevice/Provisioning Profiles/"*.provisionprofile; do
        [ -f "$cand" ] || continue
        probe=$(mktemp /tmp/rocktier-pdf-prof-probe-XXXXXX)
        if security cms -D -i "$cand" > "$probe" 2>/dev/null; then
            app_id=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' "$probe" 2>/dev/null || true)
            rm -f "$probe"
            case "$app_id" in
                ?*."${want}") echo "$cand"; return 0 ;;
            esac
        else
            rm -f "$probe"
        fi
    done
    return 1
}

cmd_sign() {
    local app="$1" profile="$2"

    command -v productbuild >/dev/null 2>&1 || die "缺 productbuild（需要 Command Line Tools）"

    echo "=============================================="
    echo "  MAS sign：签名 + 出 .pkg"
    echo "=============================================="

    local bin_id
    bin_id=$(plist_str "$app/Contents/Info.plist" CFBundleIdentifier)
    [ -n "$bin_id" ] || die "读不到 .app 的 CFBundleIdentifier"

    # ── 架构 ────────────────────────────────────────────────────
    # productbuild 会把二进制架构写进 Distribution 的 hostArchitectures。
    # MAS 轨自 2026-12-19 起就是 arm64 单架构包（原因见 cmd_pack 里的注释：brew 不再
    # 发 x86_64 的 macOS bottle，sidecar 补不齐，而「主程序 universal + sidecar 单
    # 架构」会让两个架构各坏一半）。所以这里只判 arm64，hostArchitectures="arm64"
    # 是设计结果而非缺陷；缺 arm64 才是必须拦下来的。
    local bin_file archs
    bin_file=$(find "$app/Contents/MacOS" -maxdepth 1 -type f -perm -111 -print -quit)
    [ -n "$bin_file" ] || die "找不到可执行文件"
    archs=$(lipo -archs "$bin_file" 2>/dev/null || echo "")
    say "架构:     ${archs:-未知}（MAS 轨口径：arm64 单架构）"
    case "$archs" in
        *arm64*) ;;
        *)
            if [ "$ALLOW_NONSTORE" = "1" ]; then
                echo "⚠️  包内无 arm64 切片（${archs:-未知}）已按 --allow-nonstore 放行 —— 该包不可提交 ASC"
            else
                die ".app 缺 arm64 切片（实际：${archs:-未知}）。Apple Silicon 上装得上也起不来，
   请用 scripts/build-appstore.sh pack 产出的 zip。"
            fi
            ;;
    esac

    # 每个 Mach-O 都要有 arm64：1.3.8 那次 codesign 与 CI 全绿、真机即死，就死在
    # libpdfium / qpdf 这些 sidecar 上，主程序的架构断言看不见它们。
    local thin="" macho
    while IFS= read -r -d '' macho; do
        file -b "$macho" | grep -q "Mach-O" || continue
        lipo -archs "$macho" 2>/dev/null | grep -q arm64 || thin="${thin}$(basename "$macho") "
    done < <(find "$app/Contents" -type f \( -name '*.dylib' -o -perm -111 \) -print0)
    [ -z "$thin" ] || die "包内有 Mach-O 缺 arm64 切片：${thin}"

    # ── 分类（缺失不致命，ASC 页面上仍可手选，但两处不一致会被审核问）──
    local app_cat
    app_cat=$(plist_str "$app/Contents/Info.plist" LSApplicationCategoryType)
    if [ -z "$app_cat" ]; then
        say "分类:     未设置（ASC 里 Primary Category 请手选「效率」）"
    else
        say "分类:     ${app_cat}"
    fi

    # ── 证书探测 ────────────────────────────────────────────────
    # 注意：不能加 -p codesigning —— Installer 证书属于 installer policy，
    # 不在该过滤结果里，会假报「0 张」（mac-signing-preflight.sh 踩过）。
    local sign_id installer_id
    if [ -n "${MAS_SIGN_ID:-}" ]; then
        sign_id="$MAS_SIGN_ID"
    else
        sign_id=$(security find-identity -v | awk -F'"' '/Apple Distribution:/ {print $2; exit}')
    fi
    [ -n "$sign_id" ] || die "钥匙串里没有 Apple Distribution 身份（跑 security find-identity -v 核对；不要加 -p codesigning）"

    if [ -n "${MAS_INSTALLER_ID:-}" ]; then
        installer_id="$MAS_INSTALLER_ID"
    else
        installer_id=$(security find-identity -v | awk -F'"' '/Installer:/ && !/Developer ID/ {print $2; exit}')
    fi
    [ -n "$installer_id" ] || die "钥匙串里没有 Installer 身份（Mac Installer Distribution / 3rd Party Mac Developer Installer）"

    say "产品:     ${APP_NAME}"
    say "Bundle:   ${bin_id}"
    say ".app 身份: ${sign_id}"
    say ".pkg 身份: ${installer_id}"

    # ── 描述文件 ────────────────────────────────────────────────
    if [ -z "$profile" ]; then
        profile=$(find_profile_for "$bin_id" || true)
    fi
    [ -n "$profile" ] && [ -f "$profile" ] \
        || die "找不到匹配 ${bin_id} 的描述文件。用 MAS_PROFILE=<路径> 或 --profile <路径> 指定"

    local prof_plist
    tmpfile /tmp/rocktier-pdf-mas-profile-XXXXXX
    prof_plist="$TMP_LAST"
    security cms -D -i "$profile" > "$prof_plist" 2>/dev/null \
        || die "无法解析描述文件：${profile}"

    local app_id team_id kcg_name expiry
    app_id=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' "$prof_plist" 2>/dev/null || true)
    team_id=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.developer.team-identifier' "$prof_plist" 2>/dev/null || true)
    [ -n "$app_id" ] || die "描述文件里没有 application-identifier —— 拿错成开发/其他类型的描述文件了"
    [ -n "$team_id" ] || die "描述文件里没有 team-identifier"

    # 正向确认这是 Mac App Store 类型：MAS 描述文件没有 ProvisionedDevices
    if /usr/libexec/PlistBuddy -c 'Print :ProvisionedDevices' "$prof_plist" >/dev/null 2>&1; then
        die "描述文件带 ProvisionedDevices，是 development 类型，不能用于 App Store 提交"
    fi

    kcg_name=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:keychain-access-groups:0' "$prof_plist" 2>/dev/null || echo "${team_id}.*")

    # ExpirationDate 是 plist 的 <date> 类型，PlistBuddy 打印格式不可直接给 date -j 用，
    # 所以仍走 plutil；但先探一次成功与否，避免失败时错误文本被当成日期。
    local expiry=""
    if plutil -extract ExpirationDate raw -o - "$prof_plist" >/dev/null 2>&1; then
        expiry=$(plutil -extract ExpirationDate raw -o - "$prof_plist" 2>/dev/null || echo "")
    fi
    if [ -n "$expiry" ]; then
        local exp_s now_s
        exp_s=$(date -j -f "%Y-%m-%dT%H:%M:%SZ" "$expiry" "+%s" 2>/dev/null || echo 0)
        now_s=$(date "+%s")
        [ "$exp_s" -gt "$now_s" ] || die "描述文件已过期（${expiry}）"
        say "描述文件: $(basename "$profile")（有效期至 ${expiry}）"
    fi

    # bundle id 必须与描述文件里的完全一致，否则装上也起不来
    local want_id="${app_id#*.}"
    [ "$want_id" = "$bin_id" ] \
        || die "bundle id 不匹配：.app 是 ${bin_id}，描述文件是 ${want_id}"
    say "描述文件 ID 匹配 ✓"

    # ── 嵌描述文件 ──────────────────────────────────────────────
    cp "$profile" "$app/Contents/embedded.provisionprofile"
    say "已嵌入 embedded.provisionprofile"

    # ── 合并 entitlements ───────────────────────────────────────
    # 模板只写「能力」，身份三项由描述文件注入（见 Entitlements.appstore.plist 头部注释）
    local merged
    tmpfile /tmp/rocktier-pdf-mas-ent-XXXXXX
    merged="$TMP_LAST"
    cp "$SCRIPT_DIR/src-tauri/Entitlements.appstore.plist" "$merged"
    /usr/libexec/PlistBuddy -c "Add :com.apple.application-identifier string ${app_id}" "$merged"
    /usr/libexec/PlistBuddy -c "Add :com.apple.developer.team-identifier string ${team_id}" "$merged"
    /usr/libexec/PlistBuddy -c "Add :keychain-access-groups array" "$merged"
    /usr/libexec/PlistBuddy -c "Add :keychain-access-groups:0 string ${kcg_name}" "$merged"

    # ── 签名 ────────────────────────────────────────────────────
    local nested
    find "$app/Contents" -type f \( -name '*.dylib' -o -name '*.so' \) -print 2>/dev/null \
    | while IFS= read -r nested; do
        codesign --force --sign "$sign_id" "$nested"
    done

    # Resources 下的侧车（qpdf / sign-engine）是 Mach-O 可执行文件，必须各自带
    # app-sandbox + inherit；漏签时 codesign --verify 仍绿，但 ASC 上传直接 409：
    # "App sandbox not enabled ... qpdf, sign-engine-macos"（2026-12-14 实测）。
    local helper_ent="$SCRIPT_DIR/src-tauri/Entitlements.helper.plist"
    if [ -f "$helper_ent" ]; then
        find "$app/Contents/Resources" -type f -perm -111 -print 2>/dev/null \
        | while IFS= read -r nested; do
            if file "$nested" | grep -q "Mach-O"; then
                codesign --force --sign "$sign_id" --entitlements "$helper_ent" "$nested"
            fi
        done
    fi

    echo ""
    # ASC 拒收带 com.apple.quarantine 的包内文件（下载的描述文件/素材常带）。
    # 必须在 codesign 之前清掉：签名后再删会破坏密封，verify 会报损坏。
    xattr -cr "$app" 2>/dev/null || true

    echo "🔏 签名 .app（不加 --options runtime / 不加 --timestamp）..."
    codesign --force --sign "$sign_id" --entitlements "$merged" "$app"

    # ── 硬断言 ──────────────────────────────────────────────────
    codesign --verify --deep --strict "$app" || die ".app 签名自校验失败"

    if [ -f "$helper_ent" ]; then
        find "$app/Contents/Resources" -type f -perm -111 -print 2>/dev/null \
        | while IFS= read -r nested; do
            file "$nested" | grep -q "Mach-O" || continue
            codesign -d --entitlements :- "$nested" 2>/dev/null \
                | grep -q "com.apple.security.app-sandbox" \
                || { echo "侧车缺 app-sandbox：$nested" >&2; exit 1; }
        done || die "侧车 entitlements 自校验失败（ASC 上传会 409）"
    fi

    local info
    info=$(codesign -dv --verbose=4 "$app" 2>&1 || true)
    case "$info" in
        *"Authority=Apple Distribution"*) ;;
        *) die ".app 不是 Apple Distribution 签名（而是：$(printf '%s' "$info" | awk -F'Authority=' '/Authority=/{print $2; exit}')）" ;;
    esac
    case "$info" in
        *"runtime)"*) die ".app 带 hardened runtime —— MAS 轨不要它（是不是用直发轨的 Entitlements.plist 签过？）" ;;
    esac

    local ents
    ents=$(codesign -d --entitlements :- "$app" 2>/dev/null || true)
    local k
    for k in com.apple.security.app-sandbox com.apple.application-identifier com.apple.developer.team-identifier; do
        case "$ents" in
            *"$k"*) ;;
            *) die "签名缺 ${k} —— ASC 会在上传阶段拒（而 codesign --verify 是绿的，所以必须显式断言）" ;;
        esac
    done
    say "entitlements 三项齐 ✓（app-sandbox / application-identifier / team-identifier）"

    # ── productbuild 出 .pkg ────────────────────────────────────
    local build_num
    build_num=$(plist_str "$app/Contents/Info.plist" CFBundleVersion)
    [ -n "$build_num" ] || build_num="$VERSION"

    mkdir -p "$OUT_DIR"
    local pkg="$OUT_DIR/${BUNDLE_ID}-${VERSION}-${build_num}.pkg"
    rm -f "$pkg"

    echo ""
    echo "📦 productbuild 出 .pkg..."
    productbuild --component "$app" /Applications --sign "$installer_id" "$pkg"
    xattr -cr "$pkg" 2>/dev/null || true
    [ -s "$pkg" ] || die "pkg 为空：${pkg}"

    local sig
    sig=$(pkgutil --check-signature "$pkg" 2>&1 || true)
    case "$sig" in
        *"3rd Party Mac Developer Installer"*|*"Mac Installer Distribution"*) ;;
        *) die ".pkg 签名不是 Installer 证书：$(printf '%s' "$sig" | head -2)" ;;
    esac

    echo ""
    echo "=============================================="
    echo "  ✅ sign 完成"
    echo "=============================================="
    say "产物: ${pkg}"
    say "大小: $(du -h "$pkg" | cut -f1)"
    say "版本: ${VERSION} (build ${build_num})"
    echo ""
    echo "下一步（都要人工做）:"
    echo "  1) Transporter.app 上传 —— CLT 16.4 已移除 xcrun altool，别再用 --upload-app"
    echo "  2) ASC 的 Primary Category 选「效率」（对应 tauri.appstore.conf.json 的 Productivity）"
    echo "  3) 付费应用协议（Paid Applications）必须已生效，否则构建卡在「等待协议」"
    echo "  4) 在 ASC 里确认构建版本到达后，绑定到版本页再提交审核"
}

# ─────────────────────────────────────────────────────────────────────
# 入口
# ─────────────────────────────────────────────────────────────────────
usage() {
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

[ $# -ge 1 ] || usage 1
cmd="$1"; shift

APP_PATH=""
ZIP_PATH=""
PROFILE_PATH="${MAS_PROFILE:-}"
BUILD_NUM_ARG=""
ALLOW_NONSTORE=0

while [ $# -gt 0 ]; do
    case "$1" in
        --app)     APP_PATH="${2:-}"; shift 2 ;;
        --zip)     ZIP_PATH="${2:-}"; shift 2 ;;
        --profile) PROFILE_PATH="${2:-}"; shift 2 ;;
        --build-num) BUILD_NUM_ARG="${2:-}"; shift 2 ;;
        --allow-nonstore) ALLOW_NONSTORE=1; shift ;;
        -h|--help) usage 0 ;;
        *) die "未知参数：$1" ;;
    esac
done

case "$cmd" in
    pack)
        build_num="${BUILD_NUM_ARG:-${BUILD_NUM:-}}"
        if [ -z "$build_num" ]; then
            build_num=$(git rev-list --count HEAD 2>/dev/null || date +%Y%m%d%H%M)
        fi
        case "$build_num" in
            ''|*[!0-9]*) die "build 号必须是纯数字（当前：${build_num}）" ;;
        esac
        cmd_pack "$build_num"
        ;;
    sign)
        if [ -n "$ZIP_PATH" ]; then
            [ -f "$ZIP_PATH" ] || die "找不到 zip：${ZIP_PATH}"
            # 渠道守卫：CI 产物名带 -mas-，直发 / store 包重签进 MAS 会被 3.1.1 拒
            case "$(basename "$ZIP_PATH")" in
                *-mas-*) ;;
                *)
                    if [ "$ALLOW_NONSTORE" != "1" ]; then
                        die "这个 zip 不是 mas 渠道产物（文件名缺 -mas-）：$(basename "$ZIP_PATH")
   直发 / 微软商店渠道的 .app 没有 StoreKit 解锁，进 App Store 会被审核指南 3.1.1 拒。
   确认无误可加 --allow-nonstore 强制继续（仅用于联调签名链路）。"
                    fi
                    echo "⚠️  已按 --allow-nonstore 放行：签名后的包**不可提交 ASC**（内容仍是直发渠道）"
                    ;;
            esac
            tmpdir /tmp/rocktier-pdf-mas-app-XXXXXX
            extract_dir="$TMP_LAST"
            ditto -x -k "$ZIP_PATH" "$extract_dir"
            APP_PATH=$(find "$extract_dir" -maxdepth 1 -name '*.app' -print -quit 2>/dev/null || true)
        fi
        [ -n "$APP_PATH" ] && [ -d "$APP_PATH" ] \
            || die "需要 --zip <mas 产物 zip> 或 --app <已有 .app 路径>"
        cmd_sign "$APP_PATH" "$PROFILE_PATH"
        ;;
    -h|--help|help) usage 0 ;;
    *) usage 1 ;;
esac
