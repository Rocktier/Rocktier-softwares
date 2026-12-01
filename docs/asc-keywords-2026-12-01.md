# App Store Connect 关键词定稿（2026-12-01）

> 攒批清单第 ③ 项「五款 ASC 关键词替换」定稿。可直接复制到 ASC 后台粘贴。
> 字符数由脚本实测（`node -e '[...s].length'`），非手写估算（家族准则 §1000 第 6 条）。
> 上限 100，全部通过；禁用词（竞品名 / 平台名 / free / trial / 价格）已逐个校验。

## 定位切分（用户 2026-12-01 拍板）

| 产品 | 定位 | 关键词策略 |
|---|---|---|
| **Markdown** | 临时打开 / 默认 Markdown 应用；侧重**渲染、阅读、查看**，不是创作 | 主打 `viewer` / `reader` / `preview` / `render`；**去掉** `writing` `text`（让给 Write） |
| **Write** | 给**创作者**，一切方向针对 **writer** | 主打 `novel` / `manuscript` / `chapter` / `writer` / `docx`；**去掉** `markdown editor`（让给 Markdown） |

这一刀解决了阶段 299 审计的第 ① 类问题：Write 与 Markdown 原先四词共用
（markdown/editor/writing/text）自家内耗，两款词都落在 Bear/Ulysses 的地盘。

## 五款定稿词串（可直接粘贴）

### 1. Markdown — 76/100

```
markdown,viewer,reader,preview,render,outline,pdf,notes,plain text,md,syntax
```

**改动**：旧词 `markdown,editor,markdown editor,writing,notes,preview,pdf,outline,plain text,reader,text`（台账 85 字符）
- 去掉 `markdown editor`（白扔 15 字符——Apple 自动组合 `markdown`+`editor`，审计第 ③ 类）
- 去掉 `writing` `text`（与 Write 内耗，且不符"查看器"定位）
- 新增 `viewer` `render` `md` `syntax`（查看/渲染导向 + Markdown 高频同义词）

### 2. Write — 88/100

```
novel writing,long-form,manuscript,chapter,word count,focus mode,docx,writer,draft,story
```

**改动**：旧词 `novel writing,long-form writing,markdown editor,chapter outline,word count,focus mode,docx export,offline editor,manuscript,privacy`（本地存档）
- 去掉 `markdown editor`（让给 Markdown，且创作者不搜这个）
- 去掉 `offline` `privacy`（零搜索量，审计第 ② 类，各占 8/7 字符）
- 新增 `writer` `draft` `story`（直接命中创作者人群）
- `word count` 保留：是功能词（字数统计），不是竞品 Microsoft Word

### 3. Pic2WebP — 85/100

```
webp,heic,heif,image converter,batch convert,compress photos,png,jpg,tiff,bmp,convert
```

**改动**：旧词 `webp,image converter,batch convert,offline,compress photos,png,jpg,tiff,bmp,privacy,local`（台账 89 字符）
- 新增 `heic` `heif`：阶段 300 已支持 HEIC/HEIF 输入，此前因不支持不敢写（findings D-211）
  ——这是搜索量最大的入口，补上后关键词才接得住人
- 去掉 `offline` `privacy` `local`（零搜索量，审计第 ② 类，省 21 字符）

### 4. OCR — 96/100

```
ocr,image to text,screenshot,scan to pdf,searchable pdf,photo to text,extract text,document scan
```

**注意**：本地无现役词存档（台账阶段 299 记"五款全读"但未抄录 OCR 旧词）。
此串按产品功能起草（README：scan/screenshot → searchable text layer + searchable PDF）。
**粘贴前请到 ASC 核对旧词**，若旧词有本串未覆盖的高价值词，替换掉本串里搜索量最低的
（`document scan` 或 `photo to text`），仍保持 ≤100 字符。

### 5. PDF — 80/100

```
pdf,merge pdf,split pdf,compress pdf,edit pdf,rotate pdf,pdf editor,organize pdf
```

**注意**：本地无现役词存档。此串按产品功能起草（README：Merge / Split / Compress / rotate / reorder）。
粘贴前同样到 ASC 核对旧词。

## 粘贴步骤

1. 登录 App Store Connect → 对应 App → **App 信息** → 关键词字段（ASC 的关键词是 App 级元数据，
   **不随版本审核走**，改完保存即生效——不必等攒批发版或截图重拍）
2. 逐款粘贴上面对应的词串，保存
3. 保存后用 ASC 的搜索词工具验证几个目标词（如 `markdown viewer`、`heic converter`）有无命中

## 风险提示

- 词串里**无**平台名 / 竞品名 / `free` / `trial` / 价格，符合家族准则 §10.1.3 与 §准则1000 第 6 条
- ASCII 逗号分隔、**无空格**（Apple 要求格式），已按此写
- OCR / PDF 两款旧词未在本地存档，起草串基于功能，**必须 ASC 核对后再贴**
- `word count` 含 "word" 但属功能描述，非竞品名，不构成违规
