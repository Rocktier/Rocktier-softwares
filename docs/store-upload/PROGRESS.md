# Microsoft Store 上架进度（2026-12-12 夜 → 2026-12-13 凌晨）

8 款产品统一要求：价格跟官网；1 天免费全功能试用（Everyone）；英文截图 + 截图标题；情绪化/诗意英文介绍。Partner Center 操作通过 ego-browser 在本机完成，登录态属于用户本人（会话曾过期，需重新登录）。

## 状态表

| 产品 | Product ID | 草稿 Submission | 状态 |
|---|---|---|---|
| Rocktier PDF | 9PMLFQS2V9T8 | 1152921505702688133 | 已提交认证 |
| Rocktier Journal | 9MTDHZZ2ZPRG | 1152921505702688511 | 已提交认证（Submission 3） |
| Rocktier CAD Viewer | 9NBZS9SGWQ9R | 1152921505702688431 | 已提交认证（Submission 5） |
| Rocktier Markdown | 9PGT4TS07GX0 | 1152921505702687961 | 已提交认证（Submission 4） |
| Rocktier Pic2WebP | 9NT2TGLXRHFQ | 1152921505702688398 | 列表/试用/包已保存，**差最后一步：提交进行认证** |
| Rocktier Write | 9MZKFBX396RW | 待读取 | 未开始全流程 |
| Rocktier OCR | 9PPGSGXT9L4C | 待读取 | 等 CI 产出 store 包 |
| Rocktier PDF Squeeze | 9NRL39JZHHCB | — | 已下架且身份不匹配（构建产物为 Rocktier.RocktierCompressor），无法更新，跳过 |

##  Pic2WebP 剩余操作（最优先，约 2 分钟）

1. 打开 `https://partner.microsoft.com/zh-cn/dashboard/products/9NT2TGLXRHFQ/overview`
2. 点 he-button「提交进行认证」（需真实鼠标点击，JS click 常无效）
3. 等出现「正在认证」

## Write 全流程（约 20–30 分钟）

- 从 overview 的 `/submissions/{id}/availability` 链接取当前草稿 submission id。
- 截图上传顺序（`apps/write/store-assets/`，2026-12-15 v2）：`win-01-focus.png` → `win-02-chapters.png` → `win-03-typeset.png` → `win-04-dark.png`。
- 文案在 `docs/store-upload/content.json` 的 `write` 节（description 1899 字符，注意 Store 上限 10000 字符，无问题）。
- 海报：`apps/write/store-assets/poster.png` → 9:16 招贴画槽位。
- 包：`Rocktier Write_1.5.7.0.msixbundle`（本机在 `C:/Users/Dang/ego/store-update-20261212/dl-write/`，另一台机器可从中央 release `write/v1.5.7` 重新下载 store 通道产物）。
- 试用：类型 `string:TimedAccess` → 等待重渲染 → 时长 `number:1440` → 受众 `string:Everyone`。
- 列表现成 CSV 可参照 `docs/store-upload/listing/p2w-listing.csv` 的字段改法，导出模板后只改 en-us 列。

## OCR 剩余操作

1. 确认 CI 修复已推送（commit `bf259777`：ort-sys 目录预建紧贴构建步骤，防止 rust-cache 恢复清掉）。
2. 派发 `gh workflow run ocr-store-msix.yml --ref main`，产物 artifact 名 `RocktierOCR-store-msix`。
3. 下载 MSIX 后按 Write 同样流程：截图（v2）`win-01-extract.png` → `win-02-export.png` → `win-03-preprocess.png` → `win-04-import.png`，海报 `apps/ocr/store-assets/poster.png`，文案 `content.json` 的 `ocr` 节。
4. 若 CI 仍红：报错仍是 `ort-sys ... dynamic_link.rs:42` NotFound，则检查 `.github/workflows/ocr-store-msix.yml` 中预建步骤是否仍位于 Build 步骤紧前。

## Partner Center 操作要点（复用）

- 列表页 URL：`/products/{pid}/submissions/{sid}/listings?languageid=4&languagecode=en-us`。
- **CSV 捷径**：overview 有「导出列表 / 导入列表」。导出得 `listingData-{pid}-{sid}.csv`（Field,ID,Type,default,en-us）。改 en-us 列后从「导入列表」面板的 `#listing-import-filename` 上传，一步写入 Description(2)、ReleaseNotes(3)、ShortDescription(8)、DesktopScreenshotCaption1..30(150–179)、Feature1..20(700–719)。导入会即时保存到服务端草稿，且不会清掉已上传图片。
- 截图上传：删除旧图 = 悬停卡片 → `.image-actions he-button` 阴影内 button 点击；新增 = `#panel-2 .clear-upload-card he-button` 真实鼠标点击触发 filechooser（先 scrollIntoView 并确认在视口内，误点会跳走）。上传后等缩略图从 spinner 变为 img（约 20–40 秒）。
- 列表保存：`button[name="save_button"]` 真实鼠标点击，成功标志是跳回 overview。
- 试用页：`/availability`，隐藏 select（类型/时长/受众），保存 `#saveButtonPricing`（AngularJS），保存成功会跳 overview；重进页面核对 TimedAccess/1440/Everyone。
- 包页：`/packages`，`input[name="fileuploader"]` setInputFiles 上传；保存 `input[type=button][value="Save"]`（JS click 无效时用真实鼠标点击），成功标志是跳回 `/submissions/{sid}`。
- 提交：overview「提交进行认证」he-button，必须真实鼠标点击；结果异步出现「正在认证」，最长约 60 秒。
- 会话过期会弹「需要登录」，刷新一般可恢复；彻底失效需用户重新登录。

## 素材归档

- 商店截图（v2，2560×1600 PNG）：`apps/{pdf,write,cad-viewer,journal,markdown,ocr,pic2webp,compressor}/store-assets/win-*.png`，每款 `win-01`..`win-04` 共 4 张（2026-12-15 重拍入仓；旧版 1920×1080 与 macOS 旧图已删）。
- 9:16 海报（1440×2160）：`apps/*/store-assets/poster.png`。
- 文案与截图标题：`docs/store-upload/content.json`。
- 已用/示例 CSV：`docs/store-upload/listing/`。

## 遗留说明

- Store 的 1 天试用为商店侧计时（TimedAccess/1440），商店通道二进制无应用内强制；license.rs 的 enforced() 仅对 direct 通道生效。
- 本机临时工作目录 `C:/Users/Dang/ego/store-update-20261212/`（含下载的 msixbundle）未删除，可按需清理。

---

## 2026-12-13 · macOS 续传实况（Ego 操作后暂停，晚班换机继续）

> 本节覆盖上表状态。上表 4 款「已提交认证」均已上线（Submission 5/3/4/4）。

### 当前逐款状态

| 产品 | Product ID | 当前状态 | 下一步 |
|---|---|---|---|
| Rocktier CAD Viewer | 9NBZS9SGWQ9R | 已发布 Submission 5；新建草稿 **Submission 6 = `1152921505702693666`**，包 `CAD 0.2.26.0` Validated，4 个截图槽为空、caption 已在（dark → large → multileader → try），`poster.png` 已选上传但**未保存** | 按 caption 顺序补传 `win-02-multileader-dark` / `win-03-large-dwg`（重制版）/ `win-01-multileader` / `win-05-try-sample` → 保存 → 提交认证 |
| Rocktier Pic2WebP | 9NT2TGLXRHFQ | 草稿 Submission 5 = `1152921505702688398`；包 1.10.10 Validated、试用与列表均已更新 | 只差「提交进行认证」 |
| Rocktier OCR | 9PPGSGXT9L4C | 草稿 Submission 5 = `1152921505702688057`；包仍是 `OCR_0.2.13.0`，列表未更新 | 换 `Rocktier.OCR_1.0.9.0.msixbundle`（release `ocr/v1.0.9`）→ 4 图 + 文案 + 试用 → 提交 |
| Rocktier Write | 9MZKFBX396RW | 草稿 Submission 4 = `1152921505702687728`；仍是旧文案（release notes 1.4.15），6 张旧截图 | 换 `Rocktier.Write_1.5.7.0.msixbundle`（release `write/v1.5.7`）→ 列表全量重做 → 试用 → 提交 |
| Rocktier Journal | 9MTDHZZ2ZPRG | 已发布 Submission 3，无草稿；截图已是新 4 图 | 如需补 `poster.png`，新建更新提交 |
| Rocktier Markdown | 9PGT4TS07GX0 | 已发布 Submission 4，无草稿；截图已是新 4 图 | 同上 |
| Rocktier PDF | 9PMLFQS2V9T8 | 已发布 Submission 4，无草稿；截图已是新 4 图 | 同上 |
| Rocktier PDF Squeeze | 9NRL39JZHHCB | 构建身份 `Rocktier.RocktierCompressor` 与产品不匹配 | 无法更新，跳过 |

### 本轮新发现（重要）

- **草稿克隆只带文本不带图**：点「开始更新」新建草稿后，商店截图槽会显示既有 caption 但图片为空/卡 `Progress`，caption 编辑按钮 `disabled`。不要误判为旧图仍在，也不要误判为草稿损坏。
- **会话过期会伪装成资产损坏**：出现「需要登录」时，截图卡同样是永久 Progress + 按钮 disabled；点「登录」可静默续期，续期后刷新页面再判断。
- **图片接口慢**：本机到 `partner.microsoft.com` 建连约 2.5s、TLS 约 6.5s；listing 单张图片请求实测 **13s**。页面 `goto` 常超时但导航已提交，继续操作即可。
- **已验证可用的上传路径**（2026-12-13，本机 Ego）：
  - 截图空槽：卡片内 `he-button.new-image-button`（+ 图标）→ `waitForFileChooser()` + `chooser.setFiles(absPath)`。
  - 9:16 海报：含「9:16 招贴画」的 `.logo-upload-section` 内 `new-image-button`（先 `scrollIntoView` 再按坐标真实点击）。
  - 300×300 磁贴：「1:1 应用磁贴图标」区块的 `image-update-button`。
  - 保存：`button[name=save_button]` 真实鼠标点击，成功跳回 overview。
- **素材与文案真源**：截图 `apps/<slug>/store-assets/win-*.png`（2026-12-15 v2 重拍后每款 `win-01`..`win-04` 产品图 + 第 5 张 `win-05-family.png` 家族统一黑白图，8 款共用同一文件，全部 2560×1600）；海报 `poster.png`（Compressor 缺，且其商店产品为 PDF Squeeze 不可更新）；磁贴 `store-tile-300.png`；caption/description/whatsnew 在 `docs/store-upload/content.json`；截图顺序以 `shots` 数组为准（p2w = 01,02,03,04,05；write = 01,02,03,04,05）。
- **CSV 现状**：仅 `cad-listing.csv` / `md-listing.csv` / `p2w-listing.csv` 有 en-us 内容；pdf/journal/ocr/write 导入前先从 overview「导出列表」取模板再改，避免空列清掉 features；导入不会清已上传图片。

---

## 2026-12-13 晚间 · 收尾完成（全部任务闭环）

### 最终逐款状态

| 产品 | Product ID | 当前状态 |
|---|---|---|
| Rocktier PDF | 9PMLFQS2V9T8 | 已发布（Submission 4） |
| Rocktier Journal | 9MTDHZZ2ZPRG | 已发布（Submission 3） |
| Rocktier Markdown | 9PGT4TS07GX0 | 已发布（Submission 4） |
| Rocktier CAD Viewer | 9NBZS9SGWQ9R | Submission 6 已提交，「更新正在等待发布」 |
| Rocktier Pic2WebP | 9NT2TGLXRHFQ | Submission 5 已提交 |
| Rocktier OCR | 9PPGSGXT9L4C | Submission 5 已提交（包 1.0.9.0、4 图全英文带 caption、试用 1 天） |
| Rocktier Write | 9MZKFBX396RW | Submission 4 已提交（包 1.5.7.0、3 条 feature、试用 1 天） |
| Rocktier PDF Squeeze | 9NRL39JZHHCB | 跳过（构建身份 `Rocktier.RocktierCompressor` 与商店产品不匹配） |

### 「Store 一览 未完成 / 提交按钮禁用」根因（已解决）

- 症状：OCR/Write 的 listing 页面所有必填内容（Description、4 截图、captions、logo、poster、keywords）经 CSV 导出核对全部齐全，但 overview 仍显示「软件包中支持的语言：未完成」，提交按钮带 `disabled` + `disable-submit` class，真实点击静默无效。
- 诊断方法：页面注入 XHR 监听（patch `XMLHttpRequest.prototype.open/send`），从 overview 触发 `/product/api/{pid}/submissions/{sid}/validate` 请求，读取返回 JSON：
  `hasValidationErrors:true` → `resource:"Listing"` → `error:"ShortTitleTooLong"`，`fieldValue` 即污染文本。
- 根因：此前用「所有空白 `input[type=text]` 逐个填充」的方式写入产品功能时，实际命中了 `#feature-0`、`#shortTitle`（短标题，限长约 50 字符）、`#voiceTitle`（语音标题）三个字段；feature 文案 60 字符写进短标题 → 校验失败 → listing 整页判「未完成」→ 提交被禁用。
- 修复：清空 `#shortTitle` / `#voiceTitle`（native setter + input/change + blur）→ 保存（`button[name=save_button]` 真实点击）→ overview「软件包中支持的语言」立刻变「已更新」、提交按钮恢复可用。
- 教训：**多字段批量写入前必须确认每个 input 的 id**；`#feature-N` 只由「添加其他项目」按钮逐行新增。补充字段的短标题/语音标题对桌面应用可选，保持空即可。

### 复用要点（补充）

- 校验 API 是排查「内容齐全但状态未完成」的最快手段：在 overview 上 patch XHR 后刷新/切页即可捕获 `validate` 响应，比逐页对比 CSV 更快定位。
- 修改短标题/语音标题后无需重传图片，保存即触发重新校验；状态徽标与提交按钮同步刷新（约几秒）。
- 本轮临时目录 `C:/Users/Dang/ego/store-update-20261213/` 与 `Downloads/listingData-*.csv` 已清理。

## 2026-12-15 · MAS 新 App 构建上传（关键突破）

- **症状**：CAD/Compressor 新 App 用 iTMSTransporter（旧 IRA 通道）上传报成功，但 ASC 永不生成构建（多次换 build 号无效）。
- **根因**：ASC 新 `buildUploads` API 返回真实错误——包内文件带 `com.apple.quarantine` 扩展属性（本机下载的描述文件/解包残留）。旧通道对此静默失败。
- **修复**：8 款 `build-appstore.sh` 在 codesign 前 `xattr -cr "$app"`、productbuild 后 `xattr -cr "$pkg"`（提交见仓库）。
- **新上传通道**（推荐用于新 App/API 场景）：`POST /v1/buildUploads` → `POST /v1/buildUploadFiles`（assetType=ASSET, uti=com.apple.pkg）→ 分片 PUT → PATCH uploaded=true；状态轮询到 COMPLETE。CAD build 4、Compressor build 3 均已 COMPLETE/VALID。
- **仍待**：两款提交审核所需 ASC 项（年龄分级问卷、登录信息/联系人、内容版权保存确认）；Journal 出口合规仍等 CCATS/ERN。

## 2026-12-16 · Microsoft Store v2 截图换新提交认证（7 款，版本/包不变）

- **范围**：仅替换 Store 一览桌面截图（每款 5 张：`win-01`..`win-04` 产品图 + `win-05-family.png` 家族统一图，2560×1600）与对应 caption，**未上传新包、未改版本号**；内容真源 `docs/store-upload/content.json`（文件名、顺序、caption 与其一致），图源 `apps/<slug>/store-assets/`。
- **家族统一图**：`win-05-family.png` 已去掉 "Windows & macOS" / "PC" 字样，改为设备中性文案（commit `0acaccb`，用户提醒：Windows 商店提及 macOS 曾被拒，macOS 商店同理）；第 5 张 caption 统一为 `One family, one promise: 100% offline, one-time purchase, no account, no cloud — for every Rocktier app.`。
- **逐款结果**（每款新建 Submission 草稿 → 上传 5 图并逐张核对 API `listingModels[0].windowsScreenshots` 文件名/描述/顺序一致 → 保存 → 提交进行认证）：

| 产品 | Product ID | 新 Submission | 包/版本 | 提交后状态 |
|---|---|---|---|---|
| Rocktier PDF | 9PMLFQS2V9T8 | Submission 5 = `1152921505702721158` | 未改（`Rocktier PDF_1.3.7.0.msixbundle` Validated） | 正在认证更新 |
| Rocktier Journal | 9MTDHZZ2ZPRG | Submission 4 = `1152921505702721338` | 未改 | 正在认证更新 |
| Rocktier Markdown | 9PGT4TS07GX0 | Submission 5 = `1152921505702721276` | 未改 | 正在认证更新 |
| Rocktier CAD Viewer | 9NBZS9SGWQ9R | Submission 7 = `1152921505702721523` | 未改（`Rocktier CAD Viewer_0.2.26.0.msixbundle` Validated） | 正在认证更新 |
| Rocktier Pic2WebP | 9NT2TGLXRHFQ | Submission 6 = `1152921505702721232` | 未改 | 正在认证更新 |
| Rocktier OCR | 9PPGSGXT9L4C | Submission 6 = `1152921505702720846` | 未改 | 正在认证更新 |
| Rocktier Write | 9MZKFBX396RW | Submission 5 = `1152921505702721402` | 未改 | 正在认证更新 |
| Rocktier PDF Squeeze | 9NRL39JZHHCB | — | — | 跳过：构建身份 `Rocktier.RocktierCompressor` 不匹配、已下架无法更新；Compressor 无独立有效商店产品 |

- **操作要点（复用）**：新草稿克隆的旧图卡初始为懒加载 spinner，上传第 1 张新图触发滚动加载后再逐张删除旧图；每次上传须等 `tab` 计数增加 + `newBtn>0` + 无 progress + 缩略图 `naturalWidth>0` 才 finalized；Write 保存后提交按钮短暂 disabled，reload overview 等恢复后点击即成功。全程以 API 返回核对 5 张文件名/描述/顺序，7 款均 `VERIFY OK`。
- **版本未动**：本次未触发任何发版/构建，商店包与版本保持各产品已发布 Submission 的原样。

---

## 2026-12-16 · 微软商店图标换新（5 款） + 新建 Rocktier Compressor 商品并提交认证

### 1. 图标换新（300×300 磁贴）

- 素材真源：`apps/<slug>/store-assets/store-tile-300.png`。流程：overview → 开始更新（新建草稿）→ `/listings?languageid=4&languagecode=en-us` → 「1:1 应用磁贴图标 300 x 300」区块 `.logo-upload-section` 内 `he-button.new-image-button` 真实点击 + `waitForFileChooser` → 等 `naturalWidth=300` 且 `he-progress` 结束 → `button[name=save_button]` 保存 → overview「提交进行认证」真实点击 → 等待「正在认证」。
- 结果：

| 产品 | Product ID | 图标 Submission | 状态 |
|---|---|---|---|
| Rocktier CAD Viewer | 9NBZS9SGWQ9R | Submission 8 = `1152921505702721811` | 认证中 |
| Rocktier Pic2WebP | 9NT2TGLXRHFQ | Submission 7 = `1152921505702721754` | 已提交认证 |
| Rocktier OCR | 9PPGSGXT9L4C | Submission 7 = `1152921505702721750` | 认证中 |
| Rocktier Write | 9MZKFBX396RW | Submission 6 = `1152921505702721784` | 认证中 |
| Rocktier Markdown | 9PGT4TS07GX0 | — | Sub 5 仍「正在认证更新」，overview 无「开始更新」入口，**待其发布后再换图标** |
| Rocktier PDF / Journal | — | — | 已是新图标，无需更新 |

### 2. 新建 Rocktier Compressor 商品（旧 PDF Squeeze `9NRL39JZHHCB` 跳过）

- **Product ID**：`9NC925Q7HLCK`；**Submission 1** = `1152921505702721844`（2026-12-16 已提交认证，overview 显示「正在认证」）。
- **包**：`Rocktier.Compressor_0.1.25.0.msixbundle`（Identity `Rocktier.RocktierCompressor`，Publisher `CN=4EA39D7A-401B-4D56-98D0-8ECB1F2B8DF7`，Version `0.1.25.0`，x64 Win10 17763，12,946,058 bytes，sha256 `b97681bb2d530d042adc47930fbf4ca746c90ef17a174d755706afbfae643a27`）→ Validated。
- **定价和可用性**：货币 USD（US）、零售价 `$9.99`、240 市场 Default 组；免费试用 `TimedAccess` / `1440` 分钟（1 天）/ `Everyone`；组织许可不可批量购置。保存后重载核对通过。
- **属性**：类别 `UtilitiesAndTools`（实用工具 + 工具）、子类别 `FileManager`（文件管理器）；隐私政策选是 `https://rocktier.com/privacy`；支持网站 `https://rocktier.com/`。
- **年龄分级**：其他所有应用类型，9 项后续问题全部否；预览评级 IARC 3+ / ESRB Everyone / PEGI 3 / USK 所有人 / PCBP 0+ / CCC·DJCTQ 所有年龄段；勾选条款保存并继续，overview 显示完成。
- **Store 一览（en-us）**：文本通过导出模板生成 `docs/store-upload/listing/compressor-listing.csv` 再导入写入：Title `Rocktier Compressor`、DevStudio `Rocktier`、ShortDescription 88 字符、Description 1354 字符、ReleaseNotes 290 字符（0.1.25 两条修复）、7 条 Feature；ShortTitle/SortTitle/VoiceTitle 留空（避免 ShortTitleTooLong 校验）。
- **截图（5 张，2560×1600，顺序 win-01-target-size → win-02-compare → win-03-batch → win-04-metadata → win-05-family）**：已全部上传并保存；说明：**CSV 导入未写入 DesktopScreenshotCaption1..5**（两次导入后导出仍为空），改用 UI 逐张点击「添加图像标题」→ `#captionTextArea` 输入 → 真实点击「确定」；重载页面后 5 条 caption 全部保留，5 张图 naturalWidth=2560、无 progress。
- **300×300 磁贴**：`store-tile-300.png` 已上传，重载后 `naturalWidth=300`。
- **9:16 海报**：`apps/compressor/store-assets/` **无 `poster.png`**（其余 7 款有），该槽位为空；商店标「强烈建议使用」但非必填，未阻塞提交。
- **提交**：overview 六项全部「完成」（定价和可用性 / 属性 / 年龄分级 / 包 Validated / Store 一览 / 软件包中支持的语言），真实点击「提交进行认证」→ 页面显示「正在认证」。

---

## 2026-12-17 · Microsoft Store 7 款认证结果核销 + Markdown 图标补传（Submission 6）

- **7 款核销（Partner Center 实查）**：PDF Submission 5、Journal Submission 4、OCR Submission 7、Write Submission 6、CAD Viewer Submission 8、Pic2WebP Submission 7 均已发布/商店可见（v2 截图更新与 300×300 图标更新已上线，最新 Submission 状态为已发布）。Markdown Submission 5（v2 截图更新）已发布/商店已更新。
- **Markdown 图标补传**：Sub 5 发布后新建 Submission 6 = `1152921505702747769`，上传 `apps/markdown/store-assets/store-tile-300.png`（300×300）→ 保存 → 点击「提交进行认证」；overview 显示「产品更新: 正在认证（Submission 6，上次修改时间 2026/12/17）」。
- **Rocktier Compressor 新商品 `9NC925Q7HLCK`**：状态「在 Microsoft Store 中」，Submission 1 已发布；`poster.png`（9:16）仍为可选项，未补。
- **待后续**：无。2026-12-17 复查 Partner Center：Markdown Submission 6 已发布，产品页显示 “Your latest product is now available on Microsoft Store.”（7 款换图/图标 + Markdown 图标更新全部上线）。

---

## 2026-12-28 ~ 12-30 · Table 首次建档 + 9 款 ASO 全面更新 + 攒批升级备货

### Table 首次建档（P0-1）
- **Product ID `9MXSPCFNXV8K`**；**Submission 1 = `1152921505702865725`**（2026-12-28 提交，**In certification**）。
- 定价/可用性：USD `$14.99`，240 市场（剔除中国大陆口径），1 天试用 `TimedAccess` / `1440` / `Everyone`，禁止组织批量购置；类别 Utilities + tools；隐私 `https://rocktier.com/privacy`；支持 `https://rocktier.com/table`；IARC 全否生成绿色评级；en-us / es-mx / zh-tw 三语 Listing Complete；5 条截图 Caption UI 逐张填写。
- 首次包 `Rocktier Table_1.0.0.0.msixbundle`（含 `468f582` 自绘 TSelect 深色下拉修复，3,916,187 B，SHA-256 `e2b431fcf73bad37979bcfb47a8c4f632e60135baa4cc8623e58f921b6b71184`）Validated。
- **已知缺陷**：en-us Desktop 截图误多传 `store-tile-300.png` 共 6 张且顺序为 `win-01 → win-03 → win-02 → win-05 → win-04 → tile`；须待 Sub 1 认证结束后下个草稿清理第 6 张并重排，同时核对 Caption1..5 对应顺序。清单已落库 `docs/store-upload/listing/table-listing.csv`。

### 9 款 ASO 更新（P0-2）
- 口径：`docs/windows-store-plan-2026-12-27.md` §二 9 款 7 项独立 Search Terms + `content.json` 新亮点首段 + 5 张英文 UI 截图；es-mx + zh-tw 全语言。
- **已认证上线（7 款）**：Compressor Sub 2（`1152921505702866489`）、OCR Sub 8（`1152921505702867110`）、Pic2WebP Sub 8、Markdown Sub 7、Write Sub 7、PDF Sub 6、CAD Viewer Sub 9。
- **认证中（2 款）**：Journal Sub 5（`1152921505702880284`）、Table Sub 1。

### 攒批升级备货（2026-12-30 晚用户批准发版后）
- 最新 main 派发 8 款 `*-store-msix.yml`（`ROCKTIER_CHANNEL=store`），PDF `52765003231` / CAD `52765012291` / OCR `52765019154` / Pic2WebP `52765026466` / Markdown `52765035415` / Write `52765041892` / Journal `52765047086` / Table `52765052445`。
- PDF 新草稿 Sub 7、CAD 新草稿 Sub 10 已开（In draft），待 store MSIX 产物出件后上传并提交；Table/Journal 当前认证结束前不动其包与截图。

### 攒批升级落地结果（2026-12-31 00:20 复核 Partner Center）

- **已过审上线（8 款最新版在架）**：Compressor Sub 2（12/28）、PDF Sub 7 `Rocktier PDF_1.3.8.0.msixbundle`、CAD Viewer Sub 10 `Rocktier CAD Viewer_0.2.27.0.msixbundle`、Write Sub 8 `Rocktier Write_1.5.9.0.msixbundle`、Journal Sub 6 `Rocktier Journal_0.2.27.0.msixbundle`、Markdown Sub 8 `Rocktier Markdown_1.0.36.0.msixbundle`、Pic2WebP Sub 9 `Rocktier Pic2WebP_1.10.13.0.msixbundle`（overview 均显示 `Congrats! Your product is now updated`，live submission 包版本已逐个核对）。
- **已过审上线**：OCR Sub 9 = `1152921505702893945`（`Rocktier OCR_1.0.11.0.msixbundle`，34.20 MB，CI run `52775118176`；旧 1.0.9.0 随保存移除）→ 过审，live Sub 9 实查包版本 `Rocktier OCR_1.0.11.0.msixbundle`（至此 8 款最新版在架）。
- **未动（首版仍 In certification）**：Table Sub 1；过审后再开新草稿清理 en-us 多余第 6 张 `store-tile-300.png` 并重排截图，同时上传最新 store MSIX（run `52765052445` 产物）。

---

## 2027-01-02 · 商店认证终态复核（Windows 执行方，ego-browser 实查）

- **OCR Sub 11（`1152921505702911588`）已过审上线**：overview 显示「恭喜!你的产品现已更新 / 你的最新产品现已在 Microsoft Store 上架」，状态「在 Microsoft Store 中」（1/1 提交认证，<1 天过审）。OCR 最新版 1.0.12 在架。
- **Table Sub 1（`9MXSPCFNXV8K` / `1152921505702865725`）仍 In certification**：提交 2026/12/28，流程停在「认证」（提交✓ 预处理✓）；今天 1/2 未到 1/4 支持工单阈值，未开工单。
- **待办（Table 过审后）**：新草稿删 en-us 多余第 6 张 `store-tile-300.png`、重排截图、上传 `1.0.2.0` 商店包（run `53161383287`，artifact 8,200,136 B）。
- 截图证据：`C:\RTAudit\win-regression\partner-center\2027-01-02-{ocr,table}-overview.png`（本机）。
