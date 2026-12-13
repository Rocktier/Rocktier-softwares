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
- 截图上传顺序（`apps/write/store-assets/`）：`win-01-focus.png` → `win-03-weights.png` → `win-04-dark.png` → `win-02-chinese.png`。
- 文案在 `docs/store-upload/content.json` 的 `write` 节（description 1899 字符，注意 Store 上限 10000 字符，无问题）。
- 海报：`apps/write/store-assets/poster.png` → 9:16 招贴画槽位。
- 包：`Rocktier Write_1.5.7.0.msixbundle`（本机在 `C:/Users/Dang/ego/store-update-20261212/dl-write/`，另一台机器可从中央 release `write/v1.5.7` 重新下载 store 通道产物）。
- 试用：类型 `string:TimedAccess` → 等待重渲染 → 时长 `number:1440` → 受众 `string:Everyone`。
- 列表现成 CSV 可参照 `docs/store-upload/listing/p2w-listing.csv` 的字段改法，导出模板后只改 en-us 列。

## OCR 剩余操作

1. 确认 CI 修复已推送（commit `bf259777`：ort-sys 目录预建紧贴构建步骤，防止 rust-cache 恢复清掉）。
2. 派发 `gh workflow run ocr-store-msix.yml --ref main`，产物 artifact 名 `RocktierOCR-store-msix`。
3. 下载 MSIX 后按 Write 同样流程：截图 `win-01-extract.png` → `win-02-chinese.png` → `win-03-drop.png` → `win-04-try-sample.png`，海报 `apps/ocr/store-assets/poster.png`，文案 `content.json` 的 `ocr` 节。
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

- 商店截图（1920×1080）：`apps/{pdf,write,cad-viewer,journal,markdown,ocr,pic2webp}/store-assets/win-*.png`。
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
- **素材与文案真源**：截图 `apps/<slug>/store-assets/win-*.png`（content.json 每款用 4 张；CAD/Journal/PDF 另有第 5 张未用）；海报 `poster.png`（Compressor 缺，且其商店产品为 PDF Squeeze 不可更新）；磁贴 `store-tile-300.png`；caption/description/whatsnew 在 `docs/store-upload/content.json`；截图顺序以 `shots` 数组为准（p2w = 01,02,04,03；write = 01,03,04,02）。
- **CSV 现状**：仅 `cad-listing.csv` / `md-listing.csv` / `p2w-listing.csv` 有 en-us 内容；pdf/journal/ocr/write 导入前先从 overview「导出列表」取模板再改，避免空列清掉 features；导入不会清已上传图片。
