#!/usr/bin/env bash
# 兼容壳 —— 只负责把调用转给 scripts/notarize.sh。
#
# 2026-12-02 泛化：原来这里就是唯一实现，对象只有 DMG。修 D-207 时发现还得给 `.app`
# 单独公证（只公证 dmg 时票据钉在 dmg 尾部，把 app 拖出来断网启动会被 Gatekeeper 拦），
# 而认证判断那一段（API Key / Apple ID / 缺凭据 三条分支 + 退出码 3/4 语义）绝不能抄第二份
# —— 抄一次就会两处各自漂移。所以实现搬进 notarize.sh（.app / .zip / .dmg 通用），
# 这里退化成一行转发。
#
# 为什么还留着这个文件名：8 个工作流 + signing-smoke.yml + 若干文档都在调它，
# 直接删要多改九处，漏一处就是发版红。
#
# 退出码语义不变：0 成功 / 3 无凭据跳过 / 4 证书配了但没凭据 / 其他为 notarytool·stapler 失败码。

set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$here/notarize.sh" "$@"
