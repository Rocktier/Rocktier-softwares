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
