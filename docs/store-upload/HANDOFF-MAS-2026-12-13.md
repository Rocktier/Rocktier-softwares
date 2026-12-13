# MAS 渠道交接（2026-12-13 夜，Windows 侧收尾 → macOS 续作）

> 目标（用户原话）：macOS 剩余应用上架，面向所有地区（**排除中国大陆**），定价与官网一致，
> 给 1~3 天免费试用。已选定模型：**免费下载 + 应用内 3 天全功能试用 + 一次性内购解锁**。
> 本文是给 macOS 机器的操作单。代码已提交并推送（`24d81e5`），CI 已派发。

## 一、当前状态

| 项 | 状态 |
|---|---|
| 代码 | commit `24d81e5 feat(mas): 五款应用接入应用内试用 + StoreKit 内购解锁`，已推 main |
| 静态判据 | markdown `verify-mas-channel.mjs --selftest` 13/13 + 14/14；OCR entitlements 3/3 |
| 本地语法 | 五份 `build-appstore.sh` `bash -n` 通过；pic2webp/ocr 四个 JS 文件 `node --check` 通过 |
| TS 类型检查 | 本机无 node_modules，未跑；由 CI 覆盖 |
| Rust 编译 | 本机无工具链，未跑；**Swift shim 首次编译是最大未知项**，靠 CI 验证 |
| 浏览器 | ego 任务空间 `mas-asc` 停在 ASC 登录处（用户本人接管），未收到「继续」前不操作 |
| CI | 五个 MAS 出包工作流已 dispatch，见第四节 |

## 二、五款应用参数（照抄，别改）

| 应用 | CFDundleIdentifier | 版本 | IAP Product ID（非消耗型） | 官网价 | 试用 |
|---|---|---|---|---|---|
| Rocktier Markdown | `Rocktier.RocktierMarkdown` | 1.0.34 | `com.rocktier.markdown.unlock` | $6.99 | 3 天 |
| Rocktier Write | `com.rocktier.write` | 1.5.7 | `com.rocktier.write.unlock` | $12.99 | 3 天 |
| Rocktier PDF | `Rocktier.RocktierPDF` | 1.3.7 | `com.rocktier.pdf.unlock` | $9.99 | 3 天 |
| Rocktier Pic2WebP | `Rocktier.RocktierPic2WebP` | 1.10.10 | `com.rocktier.pic2webp.unlock` | $4.99 | 3 天 |
| Rocktier OCR | `Rocktier.RocktierOCR` | 1.0.9 | `com.rocktier.ocr.unlock` | $14.99 | 3 天 |

- 常量位置：各应用 `src-tauri/src/license.rs` 的 `MAS_PRODUCT_ID` / `MAS_TRIAL_DAYS = 3`。
  **IAP 一旦在 ASC 注册，Product ID 不可改**；要改必须同时改代码与 ASC，且旧商品作废。
- 定价按官网美元价，ASC 里选最接近的标准价位（$4.99/$6.99/$9.99/$12.99/$14.99 均为标准档）。
- App 本体价格：**Free**。收入全靠 IAP。

## 三、五款应用共同的渠道行为（验收口径）

- 免费下载，首次启动即 3 天全功能试用；到期后**保存/导出**被拦，阅读/预览仍可用。
- 解锁只能走 StoreKit 内购；弹窗有「购买」「恢复购买」，**无激活码、无站外购买入口**。
- Help 菜单在 mas 渠道整块不出现（与已过审 PDF/Pic2WebP 同形，准则 §18.6-6 / §19-4）。
- 启动时 `warm_mas_cache()` 预热 `Transaction.currentEntitlements`；`enforced()` 在 mas
  轨只认 `rocktier_storekit::AVAILABLE`（未链接 shim 则不拦截，失败安全）。
- 沙箱 entitlements 含 `network.client`（StoreKit 必需），但 App Privacy 仍申报
  **Data Not Collected**：应用不直接访问 rocktier.com / GitHub。
- CSP 已去站点外 connect-src；最低系统 macOS 12.0（Swift concurrency 要求）。

## 四、CI 出包（Windows 已派发，Mac 侧查结果）

| 应用 | 工作流 | run |
|---|---|---|
| Markdown | `markdown-mas-package.yml` | https://github.com/Rocktier/Rocktier-softwares/actions/runs/49119570098 |
| Write | `write-mas-package.yml` | https://github.com/Rocktier/Rocktier-softwares/actions/runs/49119579044 |
| PDF | `pdf-mas-package.yml` | https://github.com/Rocktier/Rocktier-softwares/actions/runs/49119584348 |
| Pic2WebP | `pic2webp-mas-package.yml` | https://github.com/Rocktier/Rocktier-softwares/actions/runs/49119588543 |
| OCR | `ocr-mas-package.yml` | https://github.com/Rocktier/Rocktier-softwares/actions/runs/49119592177 |

- artifact 名：`markdown-mas-app` / `write-mas-app` / `pdf-mas-app` / `pic2webp-mas-app` / `ocr-mas-app`
  （每个只含一个 zip：`<BUNDLE_ID>-mas-<version>-<build>.app.zip`，保留 14 天）。
- 下载示例：
  ```
  gh run view <run-id> --repo Rocktier/Rocktier-softwares
  gh run download <run-id> --repo Rocktier/Rocktier-softwares -n markdown-mas-app -D /tmp/mas
  ```
- **若 CI 红**：优先看 `swiftc`/链接段（`rocktier-storekit` 的 Swift shim 是全新代码：
  `@_cdecl`、`Task.detached` + `DispatchSemaphore`、`#available(macOS 12.0, *)`）。
  修完照常提交推送再 dispatch，**不要 force push**。
- CI 只产 `.app.zip`，**不签名**（私钥不出本机）。不要拿旧直发/MSIX 包重签——文件名缺
  `-mas-` 会被 `sign` 的渠道守卫拦下。

## 五、Mac 本机：签名 + 上传

前置：钥匙串里有 `Apple Distribution` 与 `Mac Installer Distribution`（或 3rd Party Mac
Developer Installer）证书；五款 **Mac App Store 类型**描述文件（不得带 ProvisionedDevices），
放 `~/Desktop/rocktier-certs/` 或 `~/Library/MobileDevice/Provisioning Profiles/`
（脚本按 bundle id 后缀自动匹配，也可 `MAS_PROFILE=<路径>` 指定）。

每个应用：

```
cd apps/<app>
bash scripts/build-appstore.sh sign --zip <下载的 .app.zip>
```

脚本会：嵌 `embedded.provisionprofile` → 从描述文件读出
`application-identifier` / `team-identifier` / `keychain-access-groups` 合并进 entitlements →
签嵌套 dylib → 签 `.app`（不加 hardened runtime、不加 `--timestamp`）→ `productbuild` 出 `.pkg`
→ 自校验签名与三项身份 entitlements。产物：`apps/<app>/build/appstore/*.pkg`。

然后 **Transporter.app 上传**（CLT 16.4 已移除 `xcrun altool`，别用 `--upload-app`）。

- OCR 特例：**arm64-only**（ort-sys rc.15 无 x86_64 mac 预编译）。脚本 pack/sign 均只断言
  arm64；产物 pkg 的 `hostArchitectures="arm64"`，Intel Mac 装不上——既定取舍，不是漏配。

## 六、ASC 操作单（每款重复）

1. **App 记录**：已有记录的直接用；没有的新建 macOS App，Bundle ID 用第二节的表值。
2. **内购**：Features → In-App Purchases → `+` → **Non-Consumable**；
   Product ID 严格照抄；价格照官网价；本地化显示名/描述（en-US + zh-Hans）。注册后状态等
   「Ready to Submit」，随版本一起提交。
3. **Pricing & Availability**：App 价格 = Free；**All countries/regions 去掉 China mainland**。
4. **版本页元数据**：
   - 截图：`apps/<app>/store-assets/mas-01.png` … `mas-05.png`（均已核实 **2560×1600**，
     Mac 规格），按序号上传。
   - 文案：`docs/store-upload/content.json` 对应节是**微软商店版**，用作底稿但必须改：
     - `Try the full app free for a day.` → `... free for three days.`
     - `PC` / `Windows` / 微软商店口径 → Mac 口径（如 "lives entirely on your PC" →
       "on your Mac"）。
   - Markdown 另有现成的 macOS 版 `apps/markdown/store-assets/listing-en.md`（含
     promotional text / description），可直接复用；但其中 **Keywords 是旧版**，以下为准。
   - 关键词统一用 `docs/asc-keywords-2026-12-01.md` 的五款定稿词串（均已 ≤100 字符）。
   - Primary Category：效率 Productivity；Pic2WebP 选 摄影 Photography（与 conf 一致）。
   - Support URL 指向 rocktier.com 对应产品页；Privacy Policy 用 rocktier.com/privacy。
5. **构建**：Transporter 上传后等构建处理完（几分钟），在版本页选中它。导出合规
   `ITSAppUsesNonExemptEncryption=false` 已写进 `Info.plist`，ASC 一般不再追问。
6. **App Privacy**：Data Not Collected（与现有已上架几款一致）。
7. **审核备注**（避免 2.1 被问）：
   - 免费下载含 3 天应用内全功能试用；到期后保存/导出需内购 `com.rocktier.<app>.unlock`。
   - 「恢复购买」按钮位置：许可弹窗 / 状态栏胶囊进入。
   - 无账号体系；隐私见 Privacy Policy。
8. **提交**。内购与版本一起送审；内购状态必须是 Ready to Submit。

## 七、运行时验证边界（别把静态判据当验收）

- 购买/恢复在**本地开发签名**下大概率查不到商品（StoreKit 需要 TestFlight/沙盒或
  已上架商品），必须在 ASC 沙盒测试账号或 TestFlight 里实测：购买 → 解锁 → 恢复 → 换机。
- `warm_mas_cache()` 在启动时查询；退款等状态变化要到下次启动或「恢复购买」才刷新。
- 试用计时与直发轨共用逻辑（trial.rs），MAS 轨的 `trial_days()` 返回 3。

## 八、禁区与注意事项

- 不 force push；不改全局 git 配置；提交身份用
  `-c user.name="Rocktier" -c user.email="17469851+Rocktier@users.noreply.github.com"`。
- 不把 token 写进 remote URL。
- 不在 CI 里加签名/证书 secrets；签名只在本机。
- ASC 登录由用户本人完成；ego 浏览器停在登录页，**未收到「继续」不要接管**。
- 同版本 build 号必须严格递增（CI 默认 `run_number`）；重提版本时用 workflow 的
  `build_num` 输入显式指定更大的值。
- 已上架几款 MAS 应用的 store 渠道包（无付费墙）**不能再用于本次提交**；本次必须用
  mas 渠道新包。

## 九、Windows 侧临时文件

无遗留。CI 产物在 GitHub，14 天有效；本机未下载任何 MAS 包。
