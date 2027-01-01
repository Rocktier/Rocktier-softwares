/* 官网中文（zh）译文。
 *
 * ── 硬约束 ──
 *
 * ① 价格占位符 `{pN}` 必须原样保留，且**个数与顺序**要与英文基线一致。
 *    运行时按序回填 prices[k]（$4.99 等），顺序错了价格就错位。
 *    缺口位符 → 露出 {p1}；多一个 → 删掉价格。
 *
 * ② `about.title` 与 `dev.note` 含 `\n`（原文的 <br>），译文保留换行，
 *    否则 about 标题会挤成一整行。
 *
 * ③ 品牌名 Rocktier PDF / Markdown / OCR / CAD Viewer / Write / Pic2WebP
 *    一律**不译**，保持英文。
 *
 * ④ 术语与家族术语表一致：激活 / 激活码 / 试用 / 订阅。
 *
 * ⑤ 2026-10-21 全文人化过一遍（用户反馈母语者读着尴尬）。改动只动语气和
 *    句式，不动事实、承诺与条款含义；占位符、换行、键名全部原样。
 *    判据是「读出声像人话」：不出现「通过……进行」「由……派生」这类
 *    翻译腔，不出现「尊重你的时间就是尊重你的时间」这类同义反复。
 *
 * ⑥ 2026-10-22 诗人视角二校（海子 / 三毛 / 张爱玲）。第一遍修完了翻译腔，
 *    这一遍补体温，分工：张爱玲管标题与一句话——删闲字、一个准意象、
 *    不自我重复；三毛管正文与自称处——像朋友写信，把系统的生硬翻译成
 *    善意；海子只给两束光（hero.sub、about.tier.body）——对日常物件温柔，
 *    不堆意象。法律页（terms / privacy / refund-policy / p.consent）依旧
 *    不碰：那是文书，不是诗。另修第一遍遗留：「全能直接下载」→「全部可以
 *    直接下载」，「长草稿」→「稿子再长」，「无需账号」统一「不用账号」。
 *
 * 不需要覆盖的键由 tools/gen-site-i18n.mjs 逐条点名（缺键即拒绝生成）。
 */

export default {
  /* ── 关于 ── */
  "about.title": "Rock 与 Tier：做一套顺手耐用的本地工具。",
  "about.sub": "名字的来历，以及我们为什么坚持不做云端订阅。",
  "about.rock.title": "Rock",
  "about.rock.body":
    "Rock（稳）：软件装在自己电脑里，不靠云端服务器活着，也不会某天突然改版涨价或关停服务。",
  "about.tier.title": "Tier",
  "about.tier.body":
    "Tier（层层叠加）：每款工具只专注把一件日常小事做好；九款共用相近的快捷键和界面逻辑，合起来就是一套称手的桌面工具箱。",
  "about.meaning.title": "三条原则",
  "about.meaning.a": "快是对你时间的尊重。点开就干活，没有花哨加载页。",
  "about.meaning.b": "文件永远留在本机，我们看不到、也存不了你的任何内容。",
  "about.meaning.c": "不靠订阅绑架老用户，花一次钱就安心用下去。",
  "about.cta.title": "和我们一起开始。",
  "about.cta.button": "获取更新",
  "about.cta":
    "九款软件均可免费试用 7 天。遇到任何问题欢迎发邮件，我们通常在 48 小时内回复。",
  "about.studio":
    "Rocktier 由位于武汉的小团队——武汉汉阳罗克网络科技工作室——自己设计、自己写代码、自己做售后支持。",

  /* ── 首页 ── */
  "hero.title": "小工具，只在本机运行。",
  "hero.sub":
    "九款 Windows / macOS 桌面工具。文件不上传，一次买断，{p1} 起。",
  "hero.ctaPrimary": "下载免费试用",
  "hero.ctaGhost": "看看工具",
  "hero.ctaFamily": "全部 9 款：{p1}",
  "hero.trust": "7 天试用 · 免注册 · 零上传",
  "index.cta.title": "先试用，再决定买不买。",
  "philosophy.title": "我们做到的三件事。",

  /* ── 导航 / 同意 ── */
  "nav.products": "产品",
  "nav.philosophy": "理念",
  "nav.about": "关于",
  "nav.why": "为什么离线",
  "nav.privacy": "隐私",
  "nav.terms": "条款",
  "nav.contact": "联系",

  /* ── CTA ── */
  "cta.buy": "看看包含哪些内容",
  "cta.sub":
    "直接下载即含 7 天完整试用，无需绑卡。单款 {p1} 起，全家桶 {p2}，买一次一直用。",

  /* ── 产品合集 ── */
  "products.title": "九款工具，都在你自己电脑里。",
  "products.pdf": "本机处理 PDF：阅读、搜索、合并、涂黑、压缩、签名。",
  "products.compressor": "按目标体积批量压缩 PDF、图片和 Office 文件，先预览再保存。",
  "products.journal": "本地 AES-256-GCM 加密日记本，数据只留本机。",
  "products.markdown": "双击直接打开 .md，四视图排版预览，随时导出。",
  "products.ocr": "把扫描件和图片直接变成可搜、可对照校对的文字。（macOS 仅提供 Apple Silicon 版）",
  "products.webp": "批量把 JPG/PNG/HEIC 转成 WebP 或 AVIF，全在本机完成。",
  "products.write": "专注写长文，支持富文本与源码，全程离线。",
  "products.liveStatus": "已上架",

  /* ── 下载 ── */
  "dl.win": "Windows",
  "dl.mac": "macOS",
  "dl.macIntel": "Intel Mac（x86_64）",
  "dl.macBoth": "macOS 仅提供 Apple Silicon 版：OCR 识别引擎没有 Intel 版。",
  "dl.trialWP": "7 天试用，之后 {p1}",
  "dl.trialMD": "7 天试用，之后 {p1}",
  "dl.trialCV": "7 天试用，之后 {p1}",
  "dl.trialWR": "7 天试用，之后 {p1}",
  "dl.trialCP": "7 天试用，之后 {p1}",
  "dl.checksums": "校验和与发布说明在 GitHub 发布页。",
  "dl.smartscreen": "Windows 安装包未购买商业代码签名。如系统提示「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」即可，也可在 /verify 核对 SHA-256。",
  "dlp.title": "九款应用，一处下载。",
  "dlp.sub":
    "Windows 与 macOS 原生客户端。在本机离线运行，无需账号，不收集任何数据。",
  "dlp.updateNote": "每款应用的「帮助」菜单里均内置「检查更新」与「导出诊断报告（脱敏）」。不点不联网，排查问题不传隐私。",
  "dlp.note": "无需注册，无需账号。单款一次买断从 {p1} 起，九款全家桶 {p2}。",
  "dlp.firstRunNote":
    "Windows 安装包未购买商业代码签名。如系统提示「Windows 已保护你的电脑」，点「更多信息」→「仍要运行」即可，也可在 /verify 核对 SHA-256。macOS 包已做 Developer ID 签名并经 Apple 公证；若系统拦截，右键 App 选「打开」即可。",

  /* ── 授权码（购买后回跳页）── */
  "lic.title": "这是你的激活码。",
  "lic.sub": "打开应用，进入「License」，输入下面的码。Windows 与 macOS 通用。",
  "lic.subFamily": "一个码，九款通用。打开每一款 Rocktier 应用，进「License」粘贴同一个码即可。Windows 与 macOS 通用。签名能力已随 Rocktier PDF 1.1.0 一起提供，你手上的 Rocktier Sign 回执在那边照样解锁签名。",
  "lic.retry": "重试",
  "lic.help": "需要帮助？",
  "lic.ctaDl": "下载应用",
  "lic.note": "收好这个码。它绑着你的购买，永久解锁这个应用。",
  "lic.noteFamily": "收好这个码。它绑着你的购买，永久解锁全部九款应用，Rocktier PDF 1.1.0 起的数字签名也在其中。",
  "dev.note": "一个码，最多用在 3 台电脑上。重装过系统、换了机器？在这里解绑旧的那台。",

  /* ── CAD Viewer ── */
  "cad.title": "看 DWG 图纸，不必买昂贵订阅。",
  "cad.sub":
    "在 Windows 与 macOS 上快速打开 DWG 与 DXF，支持图层开关、距离面积测量与导出 PNG/PDF。一次 {p1}。",
  "cad.ctaPrice": "一次性 {p1}",
  "cad.dl.title": "下载适合你平台的 CAD Viewer。",
  "cad.f.title": "一个懂工程师习惯的看图工具。",
  "cad.f1.t": "打开 DWG 与 DXF",
  "cad.f1.b":
    "DWG 用内置转换器直接转，两种格式在同一个看图器里都打得开。双击图纸就能看。",
  "cad.f2.t": "任意缩放都流畅",
  "cad.f2.b":
    "渲染走你自己机器上的 WebGL，平移大图也不卡着等重绘。",
  "cad.f3.t": "测量与查看",
  "cad.f3.b": "在画布上量尺寸、显隐图层，模型空间和图纸空间随时切换；引线与 MULTILEADER 标注一并还原。",
  "cad.f4.t": "默认保护隐私",
  "cad.f4.b": "图纸就在你的设备上处理。不上传，没有「云端看图」——除了你，没人能看到你的图。",
  "cad.q1.t": "能打开哪些文件版本？",
  "cad.q1.a":
    "新的旧的 DWG 都认，DXF 常见版本也没问题。有文件打不开，告诉我们——兼容性是我们最上心的事。",
  "cad.q2.t": "能编辑图纸吗？",
  "cad.q2.a": "不能。这是故意只做查看的工具：读图、量图、看图，绝不拿你的原图冒险。",
  "cad.q3.t": "我的图纸会离开设备吗？",
  "cad.q3.a": "永远不会。看图全在本地，没有上传，也没有云端组件。",
  "table.p.line": "单个应用一次性 {p1}，全家桶 {p2}。没有订阅。",

  /* ── Compressor ── */
  "cp.title": "批量压缩 PDF、图片和 Office 文件。",
  "cp.sub":
    "在本机按目标体积批量压小文件（含 1 / 2 / 5 / 10 / 25 MB 预设），可自主选择移除或保留 EXIF/ICC 元数据。",
  "cp.ctaDl": "下载",
  "cp.ctaGhost": "看看功能",
  "cp.dl.title": "下载适合你平台的 Rocktier Compressor。",
  "cp.dl.sub": "从 GitHub 发布页直接下载。压缩在你的机器上跑，不上传任何东西。",
  "cp.f.title": "占空间的常见格式，一批压完。",
  "cp.f1.t": "PDF、Office 与图片通吃",
  "cp.f1.b":
    "不用切多个网页工具，拖进来一批全压。",
  "cp.f2.t": "预设 + 目标体积",
  "cp.f2.b":
    "选平衡/极限档或直接钉死 2 MB 等目标大小，先压出预览再保存。",
  "cp.f3.t": "隐私元数据开关",
  "cp.f3.b": "默认移除 EXIF/GPS 位置隐私，如需保留会二次弹窗确认。",
  "cp.f4.t": "全程本机",
  "cp.f4.b": "不上传任何合同、证件或客户原图。",
  "cp.q.title": "你问的，都答在这。",
  "cp.q1.t": "能压缩哪些文件类型？",
  "cp.q1.a": "PDF、Office 文档和图片，批量大小不限。",
  "cp.q2.t": "会损失画质吗？",
  "cp.q2.a": "取舍看你选的档位。压缩前挑一个适合这批文件的就行。",
  "cp.q3.t": "磁盘预检怎么工作？",
  "cp.q3.a": "压缩前，应用会先估这批能腾出多少磁盘空间。数字摆出来，你再决定压不压。",
  "cp.q4.t": "需要联网吗？",
  "cp.q4.a": "不需要。压缩完全在本地离线完成。",

  /* ── Markdown ── */
  "md.title": "双击 .md，直接打开。",
  "md.sub":
    "打开就是排版好的成稿。不用建工程、不用装插件、无需账号，笔记永远是硬盘里的普通 .md 文件。",
  "md.ctaPrice": "一次性 {p1}",
  "md.dl.title": "下载适合你平台的 Rocktier Markdown。",
  "md.dl.sub":
    "安装包就在这。写、读、导出都完全离线，你的文件从不出本机。只有三件事需要联网，而且都由你主动触发：激活许可证、点「检查更新」拉取最新版本号，以及已购买的版本随这次点击顺带核对一次授权是否仍然有效。完整请求清单在隐私政策页。",
  "md.f.title": "分心是个 bug。这个编辑器修的就是它。",
  "md.f1.t": "纯文本，永远归你",
  "md.f1.b":
    "你的笔记就是普通的 .md 文件。任何编辑器、任何时候都能打开——哪怕明天 Rocktier 就消失了。",
  "md.f2.t": "实时预览",
  "md.f2.b": "表格、任务列表、代码高亮、公式，边打边渲染；侧栏大纲跟着同步。",
  "md.f3.t": "导出 PDF 或网页",
  "md.f3.b": "把渲染好的预览用系统打印对话框转成 PDF，或者存成一份独立的网页文件，样式和本地图片都嵌在里面。两种文件都不装 Rocktier 也能打开。.md 源文件本身从不被改动。",
  "md.f4.t": "专注而不臃肿",
  "md.f4.b":
    "没有 AI 侧栏，没有插件商店，没有遥测。启动不到一秒，万一崩溃，也给你留一份恢复草稿。",
  "md.q1.t": "我的笔记存在哪里？",
  "md.q1.a":
    "以纯 .md 文件存在你选的文件夹里。没有隐藏数据库，没有云同步。你存的，就是你拥有的。",
  "md.q2.t": "能导出成什么？",
  "md.q2.a": "PDF，从渲染好的预览打印导出；也可以存成一份独立的网页文件，样式和本地图片都嵌在里面，任何浏览器都能打开。网络图片仍保留为链接。源文件始终不动。",
  "md.q3.t": "这是订阅制吗？",
  "md.q3.a": "不是。一次性购买，含后续更新，不用续费。",
  "md.q4.a":
    "写、读、导出都不需要，飞机上、火车上、林间小屋里照样用。需要联网的只有激活许可证，和点「检查更新」拉取最新版本号；应用绝不会自己去做。每一次请求都列在隐私政策页。",
  "md.open.title": "一个文件，三步搞定，不折腾。",
  "md.open.sub": "Rocktier Markdown 在 macOS 和 Windows 上登记了八种 Markdown 扩展名。双击其中任意一个，看到的就是排好版的文档。",
  "md.open.s1t": "装一次就好",
  "md.open.s1b": "打开安装包，把应用拖进应用程序文件夹。它会把自己登记成 Markdown 文件的编辑器。",
  "md.open.s2t": "双击就看",
  "md.open.s2b": "在访达或资源管理器双击 .md 直接打开，无需新建库或导入。",
  "md.open.s3t": "四种视图任选",
  "md.open.s3b": "支持仅源码、分屏预览、仅预览与实验性 CM6 行内实时渲染视图。",
  "md.read.title": "再读一点",
  "markdown.family.cadDesc": "不用装 AutoCAD，本机直接看 DWG / DXF、开关图层与测量。",

  /* ── Journal ── */
  "jr.title": "私密日记。加密。只留本机。",
  "jr.sub":
    "日记写入磁盘前使用 AES-256-GCM 加密，密钥由个人口令派生。没有云端同步，也不需要账号。",
  "jr.maintenance":
    "当前处于维护模式：仅更新安全与数据稳定性修复，已有保险箱与本地备份正常可用。",
  "jr.dl.title": "下载适合你平台的 Rocktier Journal。",
  "jr.dl.sub": "从 GitHub 发布页直接下载。写作、搜索与导出全在你的机器上完成。",
  "jr.f.title": "一天一页，锁好保存。",
  "jr.f1.t": "落盘前就加密",
  "jr.f1.b":
    "AES-256-GCM 加密 + PBKDF2 密钥派生，支持恢复码兜底。",
  "jr.f2.t": "每天一页记心情",
  "jr.f2.b":
    "支持心情标签与 Markdown 排版，方便长期记录。",
  "jr.f3.t": "会慢慢填满的日历",
  "jr.f3.b":
    "热力图标出你写过哪些日子，时间线按顺序带你翻旧记录。",
  "jr.f4.t": "日历、时间线与搜索",
  "jr.f4.b":
    "本机秒搜历史日记，随时打包加密 ZIP 备份。",
  "jr.q1.t": "我的日记存在哪里？",
  "jr.q1.a":
    "在你机器上这个应用的数据文件夹里，AES-256-GCM 加密。没有云端副本，不同步。",
  "jr.q2.t": "什么在保护我的记录？",
  "jr.q2.a":
    "AES-256-GCM 加密，密钥从你的口令经 PBKDF2 算出。没有口令，硬盘里的记录读不出来。",
  "jr.q3.t": "能备份日记吗？",
  "jr.q3.a":
    "能。备份导出是一个加密 ZIP，拷到移动硬盘或你放备份的任何地方都行。",
  "jr.q4.a": "不需要。写作、搜索与导出全在你的机器上离线运行。",

  /* ── 家族区块（各产品页共用同一段；键名取最先出现的产品页）── */
  "family.title": "另外八款工具，同样的承诺。",
  "ocr.family.mdDesc": "双击直接打开 .md，四视图排版预览。",
  "ocr.family.cadDesc": "不用 AutoCAD，本机看 DWG / DXF、开关图层与测量。",
  "family.webpDesc": "批量把图片转成 WebP / AVIF，体积更小、画质保住。",
  "family.writeDesc": "专注写长文，支持三视图与打字机模式。",
  "family.compressorDesc": "按目标体积批量压小 PDF、图片与 Office 文件。",

  /* ── 产品页定价区块（8 页共用这 3 条）── */
  "co.p.title": "一次付费，永久拥有。",
  "co.p.sub": "没有订阅，没有账号，没有续费。",
  "co.p.note": "一次性购买 · Windows 与 macOS",

  /* ── 支付 ── */
  "p.consent":
    "我同意付款后立即交付数字内容；在适用法律允许范围内，交付开始后订单无法撤销。",
  "p.consentHint": "请先勾选上面的方框再付款。",
  "p.paypal": "用 PayPal 购买",

  /* ── Pic2WebP ── */
  "pic2webp.p.line": "单个应用一次性 {p1}，全家桶 {p2}。没有订阅。",

  /* ── PDF ── */
  "pd.title": "PDF，只留在你电脑里处理。",
  "pd.sub":
    "在 Windows 与 macOS 上离线合并、拆分、涂黑、压缩与数字签名。不上传、无需账号、不做追踪。",
  "cp.ctaPrice": "一次性 {p1}",
  "pd.f.title": "常用功能齐备，绝不塞满杂项。",
  "pd.f1.t": "重排页面",
  "pd.f1.b": "合并与拆分文档、任意方向旋转、删除或提取页面，每一步都能撤销。",
  "pd.f2.t": "导出为 Markdown",
  "pd.f2.b": "在本地把 PDF 转成结构化 Markdown：标题、列表、段落，一样样还原好。",
  "pd.f3.t": "真涂黑",
  "pd.f3.b": "把敏感文字永久抹掉，而不是盖一个形状——后者复制粘贴就能撤销。",
  "pd.f4.t": "盖章与填表",
  "pd.f4.b": "加页码和可视印章，或直接填写已有表单的字段，不必打印再扫描。",
  "pd.f5.t": "本机压缩",
  "pd.f5.b": "内置 qpdf 三档压缩，体积变小同时保住文字与表格清晰度。",
  "pd.f6.t": "密码保护",
  "pd.f6.b": "设密码加密，需要时可一键解密另存。",
  "pd.f7.t": "数字签名",
  "pd.f7.b":
    "使用本地 PKCS#7 证书签名或验签，支持自由选择落点页，私钥不离本机。",
  "pd.sign.t": "从旧版 Rocktier Sign 迁移？",
  "pd.sign.b":
    "Rocktier Sign 已并入 Rocktier PDF（1.1.0 起）。首次启动会自动迁移原有证书与授权（含私钥），旧 SG 激活回执继续有效，无需重复购买。",
  "pd.dl.title": "下载适合你平台的 Rocktier PDF。",
  "pd.dl.sub": "直接下载。不用账号，不做追踪，不发遥测。",
  "pd.dl.note":
    "7 天免费试用——不需要信用卡。Intel Mac：选本下载区里的 Intel（x86_64）版本。",
  "pd.q.t": "常见问题",
  "pd.q1.t": "会上传我的文件吗？",
  "pd.q1.a":
    "不会。所有事都在你机器上完成——这个应用存在的意义就是这个。你现在看的这个页面，除静态文件外，也什么都不加载。",
  "pd.q2.a": "不会。{p1} 一次。没有账号要注册，也没有东西要续费。",
  "pd.q3.t": "Markdown 导出怎么处理表格？",
  "pd.q3.a":
    "第一版能认出长得像表格的区域，也会告诉你在哪；但内容仍是纯文本，不去猜列怎么分——猜错的表格，不如老实的文本。",
  "pd.q4.t": "在 Intel Mac 上能用吗？",
  "pd.q4.a":
    "macOS 版面向 Apple Silicon。Intel Mac 请用本页的 Intel（x86_64）下载，它指向发布页最新的 x64 DMG。",
  "pd.cardMd": "双击直接打开 .md，四视图排版预览。",
  "pd.cardWebp": "批量把图片转成 WebP / AVIF，体积更小、画质保住。",
  "pd.cardCad": "不用 AutoCAD，本机看 DWG / DXF、开关图层与测量。",
  "pd.cardOcr": "扫描件与图片转可搜文字，支持图文对照定位。",
  "pd.cardWrite": "专注写长文，支持三视图与打字机模式。",
  "pd.cardJournal": "日记只留在你的设备上。",
  "pd.cardCompressor": "按目标体积批量压小 PDF、图片与 Office 文件。",

  /* ── OCR ── */
  "ocr.title": "扫描件和截图，现在能搜能改了。",
  "ocr.sub":
    "把扫描版 PDF 与图片在本机识别成可搜文字，支持图文对照点击定位与导出 DOCX/PDF。{p1} 买断。",
  "ocr.dl.title": "下载适合你平台的 Rocktier OCR。",
  "ocr.dl.note": "7 天免费试用 · 一次性 {p1} · 模型就内置在应用里，完全离线。",
  "ocr.f.title": "扫描件还是那张脸，字回来了。",
  "ocr.f1.t": "可搜索的 PDF",
  "ocr.f1.b":
    "扫描件、照片，都能加一层看不见的文字。点一下校对行，左侧原图自动蓝框定位；任何 PDF 阅读器里 Ctrl+F 都能搜。",
  "ocr.f2.t": "三种输出方式",
  "ocr.f2.b": "可搜索的 PDF、逐页纯文本，或者整篇直接进剪贴板。识别只要付一次钱。",
  "ocr.f3.t": "图片也收",
  "ocr.f3.b": "照片或截图变成一页可搜索的 PDF，图像按原样嵌入。中英文页面都能识别。",
  "ocr.f4.t": "天生私密",
  "ocr.f4.b":
    "识别就在你的机器上跑。不上传，不用账号，不发遥测——你的合同和票据，连这块硬盘都不出。",
  "ocr.q1.t": "能读哪些文档？",
  "ocr.q1.a":
    "扫描 PDF、照片、截图都行，中英文都能认；本来就是数字文字的页面原样保留，不覆盖。",
  "ocr.q2.t": "我的文档会离开我的设备吗？",
  "ocr.q2.a": "永远不会。识别全在本地：不上传，没有云端组件，模型就内置在应用里。",
  "ocr.q3.t": "导出的 PDF 还像我的扫描件吗？",
  "ocr.q3.a":
    "像，这正是重点。页面图像保持扫描时的原样，只是在上面叠加一层看不见、可选中的文字。",
  "ocr.q4.a": "不是。一次性购买，含 7 天免费试用和后续更新，不用续费。",

  /* ── Pic2WebP ── */
  "webp.title": "批量转 WebP 与 AVIF，不用传图上云。",
  "webp.sub":
    "JPG、PNG、HEIC、GIF 本机一键批量转成 WebP 或 AVIF，支持无损与等比缩放。一次 {p1}，无订阅。",
  "webp.ctaPrice": "一次性 {p1}",
  "webp.dl.title": "下载适合你平台的 Rocktier Pic2WebP。",
  "webp.dl.sub": "直接下载。不用账号，不做追踪。",
  "webp.f.title": "体积变小，画质保住。",
  "webp.f1.t": "批量转换",
  "webp.f1.b": "直接拖进图片或文件夹，连同子目录一并处理，结束后统计总节省空间。",
  "webp.f2.t": "支持 WebP 与 AVIF",
  "webp.f2.b": "内置 4 档质量预设；支持缩放宽高，AVIF 不支持无损时自动清晰提示。",
  "webp.f3.t": "失败单张重试",
  "webp.f3.b": "哪张出错就单独重跑那一张，不用整批推倒重来。",
  "webp.f4.t": "完全离线",
  "webp.f4.b": "断网照样跑，不传照片、没有云端排队与张数上限。",
  "webp.q1.t": "能转换哪些格式？",
  "webp.q1.a": "JPG、PNG、HEIC、GIF 等，输出 WebP 或 AVIF；AVIF 不支持无损时会明确提示。",
  "webp.q2.t": "会上传我的图片吗？",
  "webp.q2.a": "永远不会。转换全在你的设备上做，应用断网也能用。",
  "webp.q3.a": "不是。一次性购买 {p1}，含后续更新，不用续费。",
  "webp.q4.t": "能转回 PNG 吗？",
  "webp.q4.a":
    "这应用故意只做单向：目标就是产出适合网页的格式。放心，转换会生成新文件，绝不覆盖原图——原图还是建议留着。",

  /* ── Write ── */
  "wr.title": "专注写长文，不被打扰。",
  "wr.sub":
    "面向长篇文稿的离线写作工具，支持富文本、源码、预览三种视图与打字机模式。7 天试用，一次 {p1}。",
  "wr.ctaPrice": "一次性 {p1}",
  "wr.dl.title": "下载适合你平台的 Rocktier Write。",
  "wr.dl.sub":
    "免费试用 7 天。下载链接直接给，跟你付钱买到的是同一个安装包。文稿处理完全离线；激活许可证、点「检查更新」拉取最新版本号（以及顺带核对一次授权状态）需要联网，都由你主动触发。完整请求清单在隐私政策页。",
  "wr.f.title": "为长篇工作准备，不是为分心准备。",
  "wr.f1.t": "标题变章节",
  "wr.f1.b": "你的 # 标题会变成侧栏里的大纲，点一下就跳。一百页的稿子也不例外。",
  "wr.f2.t": "专注模式",
  "wr.f2.b": "能关，能按段暗，也能按句暗。除了你正在写的地方，其余统统暗下去。",
  "wr.f3.t": "字数目标",
  "wr.f3.b": "目标摆在状态栏：本次会话多少，整篇多少。稿子再长，也有个节奏。",
  "wr.f4.t": "手稿 DOCX 导出",
  "wr.f4.b": "导出学术排版的 DOCX，或者用系统打印对话框转成 PDF。.md 源文件始终不动。",
  "wr.q1.t": "我的文稿存在哪里？",
  "wr.q1.a": "以普通 .md 文件存在你选的文件夹里。没有隐藏数据库，不做同步。你存的，就是你拥有的。",
  "wr.q2.t": "能导出成什么？",
  "wr.q2.a":
    "学术排版的 DOCX（Times New Roman 12 pt、双倍行距、A4），或者用系统打印对话框导出 PDF。源文件不会被重写。",
  "wr.q4.a":
    "写作和导出不需要，飞机上照样写。需要联网的只有激活许可证，和点「检查更新」拉最新版本号；应用不会自己去做。不用账号，不发遥测，不用登录。",

  /* ── 定价页 ── */
  "pr.title": "买一次，永久拥有。",
  "pr.sub": "没有订阅，没有账号，也不续费。先免费试用 7 天，觉得合适再付一次钱。",
  "pr.trialChip": "7 天",
  "pr.trialNote": "功能全开，不用绑卡",
  "pr.trialF1": "全部功能可用",
  "pr.trialF2": "Windows 与 macOS",
  "pr.trialF3": "不用注册",
  "pr.trialCta": "下载试用版",
  "pr.singleChip": "一次性",
  "pr.singleNote": "一次付款，不续费",
  "pr.singleF1": "任选一款，按应用计价",
  "pr.singleF2": "一份授权覆盖 Windows 与 macOS",
  "pr.singleF3": "永久归你",
  "pr.singleCta": "选一款应用",
  "pr.familyChip": "最划算",
  "pr.familyNote": "全部应用，一次买断",
  "pr.familyF1": "一份授权覆盖全部 Rocktier 应用",
  "pr.familyF3": "以后出的新应用也算在内",
  "pr.familyCta": "买全家桶",
  "pr.familyBuyCta": "9 款全包 {p1}",
  "pay.invoice": "每笔购买都附 PDF 发票，可直接用于公司报销。",
  "pr.familyAlt": "逐款对比",
  "pr.tableTitle": "单应用价格",
  "pr.tableNote": "一次买断，美元计价。每次下载都含 7 天试用。",
  "pr.sameTitle": "三种选择，同样的承诺。",
  "pr.s1": "默认本地",
  "pr.s1b": "试用版和付费版一样：文件只在你自己的机器上处理，绝不上传。",
  "pr.s2": "没有订阅",
  "pr.s2b": "付一次就结束。没有续费，没有账号，也没有要取消的东西。",
  "pr.s3": "先试用再决定",
  "pr.s3b": "每次下载都含 7 天全功能试用，你可以先确认适不适合自己的工作。",
  "pr.payT": "支付与税费",
  "pr.payP":
    "价格以美元显示。该交的销售税或增值税，结账时一并算好收取。银行卡和 PayPal 都行。",
  "pr.buyT": "在哪里买",
  "pr.buyP":
    "想买哪个应用，就去那个应用的页面。打开任一应用，选单应用授权或全家桶。",
  "pr.keepT": "一次付款，不是订阅",
  "pr.keepP":
    "Rocktier 授权是一次买断：没有周期性扣费，没有要打理的账号，断网也能用。",
  "pr.refT": "退款",
  "pr.askT": "其他问题",

  /* ── 定价页 FAQ 与全家桶对账行（2026-11-23，外部评审共识）──
     事实来源：3 台 = license.html 设备区；7 天窗口 = refund-policy §2；
     后续应用 = familyF3；试用到期弹购买框 = 家族准则 §12.3。
     familySave 里的价格由 {pN} 回填，改价只动 pricing.html 并重跑抽取。 */
  "pr.familySave": "九款单买合计 {p1}；全家桶一次付清，省 {p2}（70%）。",
  "pr.faqTitle": "买之前",
  "pr.faqT1": "一份授权能用在几台电脑上？",
  "pr.faqA1":
    "一张码最多绑 3 台电脑，Windows、macOS 或混着用都行。换了新机器，在授权页自己解绑旧的就行。",
  "pr.faqT2": "7 天试用到期后会怎样？",
  "pr.faqA2":
    "应用会请你一次性买断，输入授权码立刻解锁继续用。试用期间做的东西，都还在你自己机器上。",
  "pr.faqT3": "可以退款吗？",
  "pr.faqA3a":
    "每笔购买都带 7 天退款窗口：发邮件附上订单号即可全额退款，不填表、不问原因。欧盟与英国用户的法定权利，",
  "pr.faqT4": "以后新增的应用也算在全家桶里吗？",
  "pr.faqA4": "算。一次付清，既覆盖今天的九款，也覆盖以后加入家族的新应用。",

  /* ── 隐私 ── */
  "privacy.title": "你的文件从不离开你的设备。",
  "privacy.sub":
    "一份隐私政策，覆盖整个 Rocktier 家族。每个应用都在本地处理你的文件，你不开口，它就不联网。没有账号，没有上传，没有追踪。",
  "privacy.scopeT": "适用范围",
  "privacy.scopeP":
    "本政策适用于每一款 Rocktier 应用和 rocktier.com。现在的家族成员：Rocktier PDF、Rocktier Pic2WebP、Rocktier Markdown、Rocktier OCR、Rocktier CAD Viewer、Rocktier Write、Rocktier Journal、Rocktier Compressor 和 Rocktier Table。以后新加入的应用，也照这一份来。",
  "privacy.collectT": "我们收集什么",
  "privacy.collectP1":
    "Rocktier 应用的设计目标：不靠任何个人信息也能干活。我们不要姓名、邮箱、电话、位置，也没有账号体系。没什么要注册的，我们也不做使用分析。",
  "privacy.collectP2":
    "你压缩、转换、编辑、合并、签署的文件，都在你设备上处理，一步不离开。我们没有接收这些文件的服务器，想看也看不了。",
  "privacy.collectP3":
    "应用里没有遥测，没有广告 SDK，没有任何第三方分析。将来哪个版本要是加了崩溃上报，默认也是关的：你同意发那一份，它才发；不同意，你什么也不损失。",
  "privacy.collectP4":
    "Rocktier 应用最多发两类请求，下面细说：激活许可证，和检查更新（已授权的用户点「检查更新」时，会顺带复核一次许可状态）。都得你主动开口才算：输激活码，或者点「检查更新」。不联网照样完整使用。有些从应用商店装的版本连这两个入口都没做进去，购买和更新交给商店；只有两个入口都没做进去的构建，才是一次网络请求都不发的。",
  "privacy.listT": "完整的请求清单",
  "privacy.listP":
    "整个家族里，直发版能发出的请求只有下面三条。它们对应上面那两类：激活，和检查更新（可能同时问我们自己的服务器和 GitHub）。每一条都要你先动手；启动时没有，后台也没有；都不带文件内容、文件名和路径。",
  "privacy.list1":
    "输入激活码时发出。带激活码、用于计算激活次数的设备指纹，以及操作系统名称。",
  "privacy.list2":
    "已持有回执时，点「检查更新」发出。只带回执里已经有的那个交易号。",
  "privacy.list3":
    "点「检查更新」时发出。一次公开接口的读取：没有请求正文，没有网址参数，没有自定义字段；仓库名只出现在网址里。",
  "privacy.listNote":
    "有些从应用商店装的版本没有做进这些菜单项。某份构建还留着哪些，看它自己的帮助菜单就知道；而它们能发出的请求，不会超出上面那两类。",
  "privacy.updateT": "更新检查",
  "privacy.updateP1":
    "没有哪款 Rocktier 应用会自己检查更新：启动时不联网，你干活时不联网，后台也不联网。你点了「检查更新」，它才去要一个小文件——里面只有最新版本号，它也只问这一个。",
  "privacy.updateP2":
    "这个请求就是向 GitHub 公开接口发一次普通的读取：不带请求正文，不带网址参数，也不带任何自定义字段；仓库名只出现在网址里，应用自己设的请求头只有一项格式声明。网络地址、系统自带的浏览器标识（可能含操作系统和 CPU 信息）这类标准请求信息，由 GitHub 按它自己的隐私政策处理，我们收不到。它不带激活码、设备标识，更不带你文件的任何信息。有新版本，应用会告诉你，并给出官方发布页链接。不跟你打招呼，我们不会下载或安装任何东西，也不记你用的哪个版本。",
  "privacy.updateP3":
    "激活许可证是发给我们自己服务器的另一个请求，回复里只有一张签名回执、产品码和设备数，不返回版本号，应用也不会去问。最新版本里，点「检查更新」还会顺带向我们的服务器核对一次许可状态：只带交易号，就你买完收到的回执里那个；已退款的许可会在本地停用。两个入口都没做进去的构建，对我们这边一个请求都不发。",
  "privacy.licenseT": "许可证激活",
  "privacy.licenseP1":
    "激活是唯一会发出标识信息的动作，而且只发生在你主动激活许可证或管理设备的时候。应用会发激活码、设备标识和操作系统名称，好让我们核对激活数有没有超上限，也方便你解绑不再用的机器。",
  "privacy.licenseP2":
    "我们只存激活码、设备标识和激活日期，别的不存。你的文档从来不掺和这些数据。",
  "privacy.processT": "你的数据如何被处理",
  "privacy.processP":
    "所有处理都在你自己的设备上完成，用它自己的能力，不需要联网。卸掉或删掉某个应用，它在你设备上的数据一起走；别的地方，什么都不会留。",
  "privacy.shareT": "与第三方共享",
  "privacy.shareP1": "你的数据，我们不出售、不出租、不交易，也不跟任何人分享——什么理由都不行。",
  "privacy.shareP2":
    "从应用商店（Microsoft Store、Apple App Store 或类似渠道）下载时，商店会按它自己的隐私政策处理标准的交易和设备信息。那是商店的事，不归我们管，我们也收不到你的任何个人信息。",
  "privacy.secureT": "存储与安全",
  "privacy.secureP":
    "你的数据只存在于你的设备上，由操作系统的自带措施保护：应用沙盒、文件权限和静态加密。没有 Rocktier 云、没有 Rocktier 数据库，也没有可以被攻破的数据中心。",
  "privacy.kidsT": "儿童隐私",
  "privacy.kidsP":
    "Rocktier 应用不面向 13 岁以下的儿童，也不会故意收集任何人的数据，孩子的也不行。说实在的：我们手里什么都没有——你的没有，孩子的也没有。",
  "privacy.rightsT": "你的权利",
  "privacy.rightsP":
    "在 GDPR（欧盟/英国）、CCPA/CPRA（加州）和中国《个人信息保护法》下，你有权访问、更正、删除、导出你的个人数据。我们不收集个人数据，这些权利天然就满足了。有疑问？找我们，30 天内回复。",
  "privacy.webT": "关于本网站",
  "privacy.webP":
    "本站不用 cookie，不做分析，不投广告。你的主题与语言偏好存在浏览器的 localStorage 里，只待在你自己的设备上。网站由 Vercel 托管，它会按自己的隐私政策存标准服务器日志（比如 IP 地址和访问时间）。",
  "privacy.changesT": "本政策的变更",
  "privacy.changesP":
    "政策要改，我们会更新上方的「最后更新」日期；改动大，会在本页说明。家族再大，政策还是这一份。",
  "privacy.controllerP":
    "Rocktier 由武汉汉阳罗克网络科技工作室运营。本政策涉及的这点有限的个人信息处理，由该工作室作为数据控制者负责。",
  "privacy.contactP": "隐私问题、应用商店审核，或者任何别的事：",

  /* ── 条款 ── */
  "terms.title": "一份协议，覆盖整个家族。",
  "terms.sub":
    "适用于每一款 Rocktier 应用和 rocktier.com 的规则。写得明白，不玩小字游戏。",
  "terms.lastUpdated": "最后更新：2026 年 10 月 18 日。",
  "terms.entityP":
    "Rocktier 由武汉汉阳罗克网络科技工作室运营，一家在中国武汉的软件工作室。",
  "terms.acceptT": "1. 接受本条款",
  "terms.licenseT": "2. 授权与许可使用",
  "terms.licenseP1":
    "每款 Rocktier 应用授你的权是：在你自己的设备上安装、使用它。这份权利属于你个人，非独占，也不能转让。除法律允许外，不得再分发、转售、出租、出借、分许可或反向工程这些应用。",
  "terms.licenseP2":
    "一个激活码，授一个人使用对应产品（全家桶授权就是整个家族）的权利。码可以在你自己的设备上激活；把码给别人用，就违反了本条款。",
  "terms.licenseP3":
    "许可证是永久的：一次付费，你买的应用后续更新全包，只要 Rocktier 还在。一个码最多激活 3 台设备。全家桶覆盖现在在售的全部应用和以后的新品，不用再掏钱。",
  "terms.ipT": "3. 知识产权",
  "terms.ipP":
    "Rocktier 应用及其代码、设计、名称与标识归 Rocktier 所有。你用我们的应用创建或处理的文件永远属于你。我们不对你的文档、图片或图纸主张任何权利。",
  "terms.trialT": "4. 免费试用",
  "terms.trialP1":
    "部分直接下载的版本，从第一次打开算起有 7 天免费试用。试用期内功能全开。试用一结束，要接着用得先买授权。各产品的试用政策，以它的页面为准。",
  "terms.trialP2": "通过 Microsoft Store 购买的应用适用该商店自己的试用与购买规则。",
  "terms.payT": "5. 购买与支付",
  "terms.payP1":
    "在 rocktier.com 买到的是一次性授权：付一次钱，应用归你。支付由我们的支付服务商处理，发票也由它开。你付款时，同时受你选的那家服务商的条款和隐私政策约束。",
  "terms.payP2":
    "每笔购买都含 7 天无理由退款：应用不合用，购买后 7 天内写信给我们，全额退，不问理由。这是法定权利之外的额外保障。撤回权适用、又没在结账时被你有效放弃的（比如欧盟和英国的消费者），我们全额履行。",
  "terms.payP3": "价格以美元标价。你的银行或发卡机构可能会另加货币转换费用。",
  "terms.thirdT": "6. 第三方服务",
  "terms.thirdP":
    "有几项服务由别的公司运营，各按各的条款来：支付处理、应用分发（Microsoft Store、Apple App Store）和网站托管（Vercel）。这些服务出问题，责任不在我们。应用本身不含任何第三方分析、广告或追踪 SDK。",
  "terms.warrantyT": "7. 免责声明",
  "terms.warrantyP":
    "应用和网站按「现状」和「能用」提供，不附带任何明示或默示的保证，包括适销性和特定用途适用性。我们尽力让工具靠谱，但保证不了没错误，也保证不了正合你的需要。重要文件，请始终留备份。",
  "terms.liabilityT": "8. 责任限制",
  "terms.liabilityP":
    "在法律允许的最大范围内，Rocktier 对因你使用应用或网站而产生的间接、附带、特殊、后果性或惩罚性损害（包括利润损失或数据丢失）不承担责任。我们对任何索赔的总责任，以你为相关产品支付的费用为限。",
  "terms.changesT": "9. 本条款的变更",
  "terms.changesP":
    "本条款可能时不时更新。上方的「最后更新」日期始终对着当前版本。重大变更会在本页说明。变更后继续用应用或网站，就算你接受了更新后的条款。",
  "terms.lawT": "10. 适用法律",
  "terms.lawP":
    "本条款受中华人民共和国法律管辖，不适用法律冲突原则。若任何条款被认定不可执行，其余条款仍然有效。",
  "terms.contactT": "11. 联系方式",
  "terms.contactP": "条款、授权，或者任何别的事：",

  /* ── 页脚 / 联系页 ── */
  "footer.copy": "© 2026 Rocktier · 由武汉汉阳罗克网络科技工作室运营。",
  "contact.title": "和人说上话。",
  "contact.sub": "没有工单号，也没有聊天机器人。一个收件箱，由做这些应用的人亲自读。",
  "contact.reachT": "一个收件箱",
  "contact.reachP": "所有事都汇到一个邮箱：购买、退款、许可问题、Bug 反馈，别的也行。48 小时内回复，通常更快。",
  "contact.beforeT": "写之前",
  "contact.beforeP1": "有两件事自己动手就能解决：换机器、解绑设备，去许可页；7 天内反悔，自动退款。",
  "contact.licenceLink": "许可与设备",
  "contact.refundLink": "退款政策",
  "contact.bizT": "批量或企业授权",
  "contact.bizP": "给团队或公司采购？发同一个邮箱，写明要哪个应用、多少席位、发票怎么开。批量授权和企业授权，邮件里谈。",
  "contact.whoT": "你在给谁写信",
  "contact.whoP1":
    "Rocktier 由武汉汉阳罗克网络科技工作室设计、开发、提供支持，一家在武汉的小软件工作室。这个邮箱背后没有呼叫中心，只有做这些应用的人。",
  "contact.whoP2": "问购买相关的问题？附上订单页给你的订单号，我们好第一时间找到你。",


  /* ── changelog / refund-policy / vs-online-tools ──
   * 这三页原本没有 data-i18n（843 处死属性从一开始就不覆盖它们）。
   * 有了语言切换器后，「有切换器却整页英文」比不做 i18n 更糟 ——
   * 用户切了语言看到英文，会当成 bug。 */
  "changelog.h1.display": "改了什么，用大白话说。",
  "changelog.lead":
    "我们的应用从不联网，所以没法自己宣布更新。最近的版本加了一个手动检查更新（帮助 → 检查更新）：你点一次，才发一次请求。这个页面就是来看版本的地方；你正在用的版本号，在应用的「关于」或「设置」里。",
  "changelog.h2.6": "Rocktier Sign",
  "changelog.write.note":
    "维护性更新：修了编辑器测试宿主里的一个类型错误。本版没有用户可见的变化。",
  "changelog.pdf.sign":
    "新功能：数字签名并入 PDF。填写签名、放到页面上，也能校验文档里已有的签名；旧 Sign 应用的证书与授权首次启动时自动迁移。",
  "changelog.pdf.signNote":
    "Rocktier Sign 不再单独提供下载，说明见下方 Sign 一节。",
  "changelog.md.sync":
    "已修复：两端本来就同步时，预览面板的「已同步」指示器仍可能保持暗色——预览侧从没读过这个状态。这次构建的 CI 类型错误也出自同一处改动。",
  "changelog.sign.note":
    "2026-10-28 补记：Rocktier Sign 不再单独提供下载。数字签名现在随 Rocktier PDF 交付，1.1.0 已于 2026-10-29 发布，证书和授权在首次启动时自动迁移。上面的记录留作历史。",
  "refund-policy.h1.display": "数字软件，讲清楚。",
  "refund-policy.h2.1": "1. 你买到的是什么",
  "refund-policy.h2.2": "2. 7 天无理由退款",
  "refund-policy.p2a":
    "每一笔购买都包含 7 天无理由退款期。如果某款应用不适合你，请从购买之日起 7 天内写信给我们，我们会全额退款。不用填表，不用绕弯，也不用解释理由。",
  "refund-policy.p2b":
    "这么做行得通，是因为一切都是数字的、一次性的：没有库存，没有运费，也没什么要寄回。这个窗口是给真心反悔的人留的。明显滥用的——比如反复买了又退——我们可能会拒绝。",
  "refund-policy.p2c": "要退款，发邮件给我们，附上订单号，后面我们来处理。你的激活码会怎么样，看第 6 节。",
  "refund-policy.h2.3": "3. 欧盟与英国消费者：14 天撤回权",
  "refund-policy.p3a":
    "欧盟或英国的消费者，通常有权在购买后 14 天内撤回。但按欧盟和英国的消费者法律，数字内容一旦交付，这项权利就结束——前提是你同意了立即交付，并在结账时确认放弃撤回权。",
  "refund-policy.p3b":
    "Rocktier 付款后立即交付软件。结账流程会请你同意立即交付、并在下单前放弃这 14 天撤回权。完成购买，就算你确认了；激活码一发出，撤回权即告终止。",
  "refund-policy.p3c": "法定撤回权适用、又没在结账时放弃的，我们全额履行。",
  "refund-policy.p3d": "第 2 节的 7 天无理由退款期适用于所有人、所有国家，包括欧盟和英国。它不替代也不削减任何法定权利：法律给你的更多，你得到的就更多。",
  "refund-policy.h2.4": "4. 如果软件不能用",
  "refund-policy.h2.5": "5. 如何请求帮助",
  "refund-policy.h2.6": "6. 退款对你的激活码有什么影响",
  "vs-online-tools.h2": "离线处理比上传更安全吗？",
  "vs-online-tools.h2.1": "在线 PDF 工具的真正代价是什么？",
  "vs-online-tools.h2.3": "换用之前人们常问的问题",
  "vs-online-tools.h2.4": "试试离线的方式",
  "vs-online-tools.h1": "别再把文件上传到陌生的网页工具里。",
  "idx.priceNote": "美元计价 · 一次买断 · 全家桶 {p1} 省 70%",
  "idx.group.docs": "文档与 PDF",
  "idx.group.images": "图像转换",
  "idx.group.writing": "写作与日记",
  "idx.group.cad": "工程图纸",
  "buy.one": "单个应用",
  "buy.family": "全家桶（9 款）",
  "buy.trial": "免费试用",
  "buy.oneValue": "{p1} 至 {p2}",
  "idx.platform": "Windows · macOS",

  /* ── 2026-10-31：补齐此前未挂 key 的页面（vs-online-tools 正文、退款段、
     下载校验区、页脚链接、产品购买键）。 ── */
  "nav.changelog": "更新日志",
  "nav.licences": "授权",
  "dl.details": "详情",
  "dl.haveLicence": "已经买过了？点击这里取回授权与激活码。",
  "pr.familyRow": "全部应用（家庭授权）",
  "pr.refP1": "如果 Rocktier 应用不适合你，可以申请退款。",
  "pr.refLink": "退款政策",
  "pr.refP2": "里写明了时限和申请方式。",
  "pr.askP1": "发邮件到",
  "pr.askP2": "，我们通常会在 48 小时内回复。",
  "dl.shaTitle": "每个安装包的 SHA-256",
  "dl.shaNote1": "下面每个摘要都来自 GitHub 为该发布资产公布的值。如果你下载的文件对不上，就不要运行。命令：",
  "dl.shaNote2": "（Windows），",
  "dl.shaNote3": "（macOS）。",
  "dl.shaNoscript": "校验和也列在每个 GitHub 发布页的下载项旁边。",
  "cad.p.buy": "购买 {p1}",
  "co.p.buy": "购买 {p1}",
  "md.p.buy": "购买 {p1}",
  "pic.p.buy": "购买 {p1}",
  "wr.p.buy": "购买 {p1}",
  "vs.lead": "流行的在线 PDF 和图片工具都一个套路：文件离开你的设备，传到别人的服务器，在那边处理，再传回来。Rocktier 工具做同样的事，但文件始终不离开你的机器。",
  "vs.thOffline": "Rocktier 应用（离线）",
  "vs.thOnline": "在线工具",
  "vs.fileLabel": "文件离开你的设备",
  "vs.fileOffline": "不会，断网也能用",
  "vs.fileOnline": "一律上传到它们的服务器",
  "vs.confLabel": "机密文件",
  "vs.confOffline": "设计上就安全（合同、档案、客户文件）",
  "vs.confOnline": "取决于它们的保留政策",
  "vs.speedLabel": "速度",
  "vs.speedOffline": "没有上传下载往返，只受磁盘速度限制",
  "vs.speedOnline": "上传和下载都受你的网速限制",
  "vs.batchLabel": "批量限制",
  "vs.batchOffline": "整个文件夹一次处理，没有上限",
  "vs.batchOnline": "免费版有每日配额和文件大小上限",
  "vs.offlineLabel": "离线可用",
  "vs.offlineOffline": "可以：飞机上、咖啡馆里、完全断网的机器",
  "vs.offlineOnline": "必须联网",
  "vs.costLabel": "收费方式",
  "vs.costOffline": "一次买断，{p1} 起，永久可用",
  "vs.costOnline": "订阅制，或按量限制的免费额度",
  "vs.trackLabel": "追踪",
  "vs.trackOffline": "没有。无统计、无遥测",
  "vs.trackOnline": "广告和第三方追踪很常见",
  "vs.note": "免费额度数据取自 iLovePDF 公开的定价页（ilovepdf.com/pricing），2026 年 10 月核对。",
  "vs.safetyLead": "上传一张公开的表情包无所谓，但大多数人真正要压缩或转换的文件，不该这么处理：",
  "vs.safety1Label": "合同与法律文件。",
  "vs.safety1Body": "客户协议和已签文件按定义就是机密；一个压缩工具没有理由留副本。",
  "vs.safety2Label": "医疗、财务和人事档案。",
  "vs.safety2Body": "在很多司法辖区（HIPAA、GDPR），让这些文件经过第三方服务器，可能给你带来从未同意过的合规风险。",
  "vs.safety3Label": "受保密协议约束的客户工作。",
  "vs.safety3Body": "「一小时后自动删除」是政策，不是保证，而且改不改由它们说了算。",
  "vs.safety4Label": "成堆的照片归档。",
  "vs.safety4Body": "把几个 GB 的个人照片上传去转 WebP，浪费的是你本不必花的时间和带宽。",
  "vs.costVerdictLabel": "结论：",
  "vs.safetyVerdict": "只要涉及隐私，离线就赢——什么都没上传，也就没东西可保留、泄露或被读取。",
  "vs.costLead": "订阅定价就是这些工具的赚钱方式，而免费额度存在的意义，是让你看见它自己的上限：",
  "vs.cost1Label": "iLovePDF Premium：",
  "vs.cost1Body": "{p1}/月，或 {p2}/年（约 {p3}/月），2026 年 10 月数据（来源：ilovepdf.com/pricing）。",
  "vs.cost2Label": "免费额度上限：",
  "vs.cost2Body": "iLovePDF 免费版限制文件大小（合并 100 MB，压缩 200 MB）和每日次数（压缩每天 2 个文件）；Smallpdf 限制各工具的每日免费下载次数。",
  "vs.cost3Label": "每一批：",
  "vs.cost3Body": "每批都按量计费，配额重置前只能停下——明天再来。",
  "vs.costVerdict": "Rocktier 应用一次买断，{p1}–{p2}（Rocktier PDF 是 {p3}，大约相当于十周 iLovePDF Premium），此后不再收费，不用账号，也不用联网。",
  "vs.faq1q": "桌面工具比网页更难装吗？",
  "vs.faq1a": "Rocktier 安装包不到 15 MB。装一次就一直在，不占你注意力：不用账号，不开浏览器标签，不等服务器排队。",
  "vs.faq2q": "本地处理比数据中心慢吗？",
  "vs.faq2a": "对常见文件，不会。上传下载通常比处理本身更久。现在的机器压缩一个 PDF 或转换一张照片，大约一秒。",
  "vs.faq3q": "为什么要一次买断，而不是用免费网页工具？",
  "vs.faq3a": "免费在线工具靠广告、配额和你的注意力赚钱（有时还有你的数据）。Rocktier 一次 {p1} 起：不续费、不限额、无广告。",
  "vs.faq4q": "工具还会更新吗？",
  "vs.faq4a": "会。更新包含在一次买断里，不会让你再付钱。",
  "vs.faq5q": "网页工具会把我的文件上传到服务器吗？",
  "vs.faq5a": "会——浏览器工具就是这么工作的：文件被上传，在它们的服务器上处理，再送回来。Rocktier 应用从不上传，文件在你的机器上处理。",
  "vs.faqOss.q": "免费的开源桌面工具也一样吗？",
  "vs.faqOss.a": "开源工具也能干活，但要你自己装运行环境、敲命令、配插件。Rocktier 装一次就能直接打开一个干净的界面。",
  "vs.speedBody": "数据中心算得快，但瓶颈不在算力，而在往返。一个 50 MB 的扫描件，网好时上传也要几秒，网差时要几分钟，处理完还得传回来。同一个文件在本地处理大约一秒，拖进去就开始。",
  "vs.speedVerdict": "对常见文件，本地在速度上赢——没有上传，也没有排队。",
  "vs.ctaLead": "不用账号，不做追踪。Rocktier PDF 可以免费试 7 天，不用信用卡。",

  /* ── 怎么打开 .md 文件（长尾入口页）── */
  "openmd.h1": "怎么打开 .md 文件",
  "openmd.lead": ".md 就是纯文本，任何文本编辑器都能看到里面的字符。想让标题、表格、代码块和图片变成一页排版，就用 Markdown 应用打开。下面是在两个系统上都能用的办法。",
  "openmd.whatTitle": ".md 文件里装的是什么？",
  "openmd.whatBody": "Markdown 用普通标点表示结构：井号是标题，短横是列表，反引号是代码。文件永远读得出，因为它就是文字。Markdown 应用把这些符号排成页面，需要的话，还能让你在旁边改原文。",
  "openmd.macTitle": "在 macOS 上",
  "openmd.mac1": "装一次应用，之后在访达里双击任何 .md 文件就行。如果默认被别的程序占了，右键文件，选「打开方式」，再选 Rocktier Markdown。",
  "openmd.mac2": "也可以把文件拖到程序坞里的应用图标上，或拖进已经开着的窗口。",
  "openmd.mac3": "想一直用它，在「显示简介」里把「打开方式」改好，点「全部更改」，系统就会记住这个扩展名。",
  "openmd.winTitle": "在 Windows 上",
  "openmd.win1": "装一次应用，之后在资源管理器里双击文件就行。如果用记事本打开了，右键选「打开方式」，再选「选择其他应用」，挑 Rocktier Markdown。",
  "openmd.win2": "在那个窗口里勾上「始终使用此应用打开 .md 文件」，以后就是默认了。",
  "openmd.win3": "把文件拖进已经开着的窗口也能打开，完全不用改默认设置。",
  "openmd.extTitle": "哪些扩展名算 Markdown？",
  "openmd.extBody": "Rocktier Markdown 登记了八种常见扩展名。它们都是纯文本，所以就算扩展名奇怪，也能在应用里用「文件」菜单中的「打开」读进来。",
  "openmd.fixTitle": "看着不对的时候",
  "openmd.fix1": "看到的是一堆符号而不是页面：文件被纯文本编辑器打开了。按上面的办法改默认应用。",
  "openmd.fix2": "图片不见了：Markdown 存的是图片路径，不是图片本身。把图片放在 .md 文件旁边，或者让路径从文件所在位置能找到它们。",
  "openmd.fix3": "中文是乱码：文件是用旧编码存的。另存成 UTF-8 就好，Markdown 应用默认认这个。",
  "openmd.offlineTitle": "需要把它传到网上吗？",
  "openmd.offlineBody": "不用。打开、阅读、导出 .md 文件都在你自己的设备上完成。Rocktier Markdown 没有账号，也没有云端，文件从没离开过你选的文件夹。",

  /* ── 反馈与修复记录 ── */
  "fb.h1": "哪里坏了，告诉我们；改了什么，也给你看。",
  "fb.lead": "Rocktier 应用没有分析，也没有遥测。所以除了你主动写信，我们没有别的渠道知道哪里出了问题。这一页写清楚：往哪儿写、什么会公开、以及怎么核对修复是不是真的发了。",
  "fb.reachTitle": "怎么找到我们",
  "fb.reach1": "在任何一款 Rocktier 应用里，打开帮助菜单，选「发送反馈」。它会在你的设备上打开一封邮件草稿。",
  "fb.reach2": "也可以直接写邮件，或者用联系页。写清楚现象、应用版本、你本来以为会发生什么，就够了。",
  "fb.reach3": "请不要附上私密文件。把敏感部分遮掉的截图，通常比原文件更有用。",
  "fb.publishTitle": "我们公开什么，不公开什么",
  "fb.publish1": "目前还没有得到授权、可以公开的用户评价，所以这一页没有星级，没有精选好评，也没有引语。我们不会编。",
  "fb.publish2": "等有人愿意让我们引用，我们会一字不改地登出来，不好听的也登，旁边写明是哪个版本处理的。在那之前，能查的记录就是更新日志。",
  "fb.logTitle": "一份能核对的修复记录",
  "fb.logLead": "下面几条摘自公开的更新日志，版本号都真实可查。它们没有一条被说成是「回应用户来信」：有的来自我们自己的检查，有的来自测试时的发现。点开链接能看完整日志。",
  "fb.log1": "2026 年 11 月 3 日，Rocktier Markdown 1.0.20：两栏已经同步时，预览的同步指示灯却可能一直是暗的。已修。",
  "fb.log2": "2026 年 10 月 24 日，Rocktier Markdown 1.0.17：新增 Intel Mac 构建，老款 Mac 也能用了。",
  "fb.log3": "2026 年 10 月 25 日，Rocktier OCR 0.2.11：早先一次更新误把界面删掉，应用打开是空白窗口。界面已加回。",
  "fb.log4": "2026 年 11 月 4 日，Rocktier Pic2WebP 1.9.20：默认窗口里，转换按钮可能落在可视区外。现在按钮常驻可见，只让设置区滚动。",
  "fb.afterTitle": "你写信之后会发生什么",
  "fb.after1": "我们会在同一个平台上试着复现。复现不了，就回信再问你一个细节。",
  "fb.after2": "修的是原因，不只是表面现象，并补一道能更早发现它的检查。",
  "fb.after3": "改动会带着版本号写进公开的更新日志，你可以去核对，不必只听我们说。",
  "fb.after4": "我们没法保证每条反馈都进下一版。能保证的是不会悄悄丢掉，以及如果决定不做，会告诉你。",

  /* 404 页。2026-11-17 之前这一页没有任何 data-i18n，也没有页头页脚：
     中文访客在这个最需要「往哪走」的页面上，只看到一屏英文和两个英文按钮。 */
  "404.title": "这个页面也离线了。",
  "404.lead": "你要找的页面不存在，但工具都在。",
  "404.home": "回首页",
  "404.browse": "看看产品",

  /* 2026-11-19 首页去截图 + 产品页细节卷轴。 */
  "philosophy.p1": "打开即用、不拖泥带水",
  "philosophy.p2": "默认不碰你的数据",
  "philosophy.p3": "一次买断、长期维护",
  "reel.title": "细节，不是效果图。",
  "reel.sub": "这里的每一张图都来自正式发布版。聚光灯把窗口其余部分柔和压暗，界面上不叠加任何东西。",
  "reel.pause": "暂停",
  "reel.pdf.1": "一页纸，不是一张画",
  "reel.pdf.1b": "真文字：点进去就能拉选。没有被包成图片，复制出去也不会重新排版。",
  "reel.pdf.2": "七件工具，一列排开",
  "reel.pdf.2b": "压缩、加密、填表、页码、转 Markdown、图片进、图片出。七件工具在右侧一列，顺序固定，从来不是一棵菜单树。",
  "reel.pdf.3": "在这台机器上签名",
  "reel.pdf.3b": "在文档里直接签、直接验。两步都在你自己的机器上跑，文件不出门。",
  "reel.pdf.4": "压缩，按你定的目标来",
  "reel.pdf.4b": "最小、平衡、归档三档质量，各自写清取舍，默认选中平衡档。原文件一个字节都不动。",
  "reel.pic2webp.1": "每一张省了多少",
  "reel.pic2webp.1b": "五张照片，五个答案：少了 66% 到 77%，每张卡上都写着原来的体积和现在的体积。",
  "reel.pic2webp.2": "一格，算得清",
  "reel.pic2webp.2b": "1.8 MB 变成 462 KB。角标上的数字，和文件名下面那行是同一个。",
  "reel.markdown.1": "源码，就是你敲的样子",
  "reel.markdown.1b": "左栏就是文件本身：井号、引用符号、你自己敲的换行。没有隐藏的数据库，没有我们自造的格式。",
  "reel.markdown.2": "同一串字节，排好了",
  "reel.markdown.2b": "标题字重、段落节奏、引用用一条竖线让开。导出的 PDF 和 HTML，都从这一版渲染开始。",
  "reel.markdown.3": "每个标题，一条目录",
  "reel.markdown.3b": "目录是从井号读出来的，不是另建的一份索引。点一行，光标就过去，没有东西需要维护。",
  "reel.ocr.1": "一个文件，三种格式",
  "reel.ocr.1b": "扫描件，或者一张图，PDF、PNG、JPG 都收。本来就有文字的页面会被跳过，绝不覆盖。",
  "reel.ocr.2": "结果，用数字说话",
  "reel.ocr.2b": "页数、认出几页、跳过几页、多少行。你不点导出，它就什么都不往磁盘上写。",
  "reel.cad-viewer.1": "按比例画，也读得清",
  "reel.cad-viewer.1b": "房间名、墙体尺寸、门弧从 DXF 里原样带过来。不用 AutoCAD，也不中转一次。",
  "reel.cad-viewer.2": "图层，有名有开关",
  "reel.cad-viewer.2b": "文件里的每个图层都在，按画出来的顺序排好，各自还有一个显隐开关。",
  "reel.compressor.1": "五个文件，五个结论",
  "reel.compressor.1b": "1.8 MB 压到 168 KB，755 KB 压到 94 KB，896 KB 压到 187 KB，304 KB 压到 80 KB，796 KB 压到 172 KB：一次跑完，4.5 MB 变 701 KB，省 85%。",
  "reel.compressor.2": "选一个档位，不是拖一堆滑块",
  "reel.compressor.2b": "选一个质量档位和目标体积，编码器自己调到刚好命中。元数据会在确认一次后剥离，绝不悄悄处理。",
  "reel.write.1": "页面就是界面",
  "reel.write.1b": "Times New Roman、双倍行距、一英寸页边距。没有面板跟正文抢地方，屏幕上是什么，印出来就是什么。",
  "reel.write.2": "富文本、源码、预览",
  "reel.write.2b": "富文本里排版，源码里改细节，预览里读排好的那一页。对比模式把两种并排放在一起。",
  "reel.write.3": "标题自动成章",
  "reel.write.3b": "标题变成章节，各自带着字数。点一行，光标就过去，没有东西需要维护。",
  "reel.journal.1": "一把密码，就这一把",
  "reel.journal.1b": "没有它什么都打不开。磁盘上躺着的是密文，这扇窗是唯一的门。",
  "reel.journal.2": "日子已经写好了",
  "reel.journal.2b": "打开就是今天，想标心情就标。一排工具、一页纸，别的东西都不挡路。",
  "reel.journal.3": "写过的每一天",
  "reel.journal.3b": "新的在上，带「那年今日」回顾与字数统计。点一行，就回到那个晚上。",
  "reel.journal.4": "在密文里搜",
  "reel.journal.4b": "标题和正文一起搜，全在你自己的机器上。库小是瞬时的；库大了，就边搜边在内存里解。",
  "promise.1b": "打开、处理、保存都在你的电脑上完成。不上传、不排队，也不经过任何服务器。",
  "promise.3": "一次买断，三台设备",
  "promise.3b": "单款 {p1}–{p2}，九款全家桶 {p3}。不订阅、不续费，一张码可在自己的 3 台设备上激活。",
  "promise.5": "通用格式不锁死",
  "promise.5b": "Markdown 任意编辑器可开，PDF 任意阅读器可看，WebP/AVIF 全网通用。你的文件不会被锁死在某个私有库里。",
  /* 控件名称。这 6 个键不挂在元素文本上（它们填的是 aria-label），
     所以抽取器看不到、也不会进英文基线；名单见 tools/i18n/js-only-keys.mjs，
     由 gen-site-i18n.mjs 合进 i18n/zh.json，运行时由 js/i18n.js 的
     labelControls() 直读。nav.menu 原本只有一个文字菜单按钮在用，
     2026-11-17 那按钮换成图标后它正式成为 JS-only 键。 */
  /* 下载组的无障碍名称里的动词。产品名是品牌名不翻（Rocktier PDF / Rocktier OCR），
     所以只翻 "Download" 一个词，24 处共用这一个键。 */
  "spec.f1": "九件工具",
  "spec.f2": "Windows + macOS",
  "spec.f3": "无账号",
  "spec.f4": "7 天免费试用",
  "nav.pricing": "定价",
  "changelog.h2.1": "Rocktier Write",
  "changelog.h2.2": "Rocktier PDF",
  "changelog.h2.3": "Rocktier CAD Viewer",
  "changelog.h2.4": "Rocktier OCR",
  "changelog.h2.5": "Rocktier Journal",
  "changelog.h2.7": "Rocktier Markdown",
  "changelog.h2.8": "Rocktier Pic2WebP",
  "changelog.h2.9": "Rocktier Compressor",
  "pr.trialName": "免费试用",

  /* ── Deeplog 隐私政策（/privacy/deeplog，2026-11-30 接入）── */
  "deeplog.title": "Deeplog 隐私政策",
  "deeplog.lead":
    "你的练习记录只存在你的设备和你自己的私有 iCloud 里。我们不运行任何能读到它的服务器，也不收集你的任何信息。",
  "deeplog.updated": "最后更新：2026 年 11 月 29 日。",
  "deeplog.intro":
    "Deeplog（练习计时器）是 Rocktier 出品的一款 iOS 应用。这份政策逐条说明你用这款应用时数据到底发生了什么。一句话版本：你的练习记录只存在你的设备和你自己的私有 iCloud 里。我们不运行任何能读到它的服务器，也不收集你的任何信息。",
  "deeplog.storeT": "Deeplog 存了什么，存在哪",
  "deeplog.storeP":
    "Deeplog 在你的设备上只保留两类记录：你的项目（名称、目标、目标小时数）和你的练习时段（开始与结束时间、累计分钟数，以及你选择填写的专注备注）。整个数据集就这些。",
  "deeplog.storeL1":
    "<strong>不开 iCloud</strong> 时，一切留在你 iPhone 上应用的本地存储里。删掉应用，数据就没了。别处没有副本。",
  "deeplog.storeL2":
    "<strong>开启 iCloud</strong> 时，这些记录会通过<strong>你自己的私有 iCloud 数据库</strong>（Apple CloudKit）同步。那是留给你自己的、在你 Apple 账号里的一块存储：我们读不到、搜不到，也无从知道它存在。存储由 Apple 提供，Rocktier 拿不到其中任何内容，也拿不到关于它的任何元数据。同步在后台自动进行；这是应用唯一会自行发起的网络活动，而且只跟 Apple 通信，永远不跟我们。",
  "deeplog.collectP":
    "什么都不收集。没有账号、姓名、邮箱、电话、位置、设备标识，没有使用统计、广告、崩溃上报，也没有任何第三方 SDK。Deeplog 里没有一行代码会跟 Rocktier 通信。",
  "deeplog.purchaseT": "购买",
  "deeplog.purchaseP":
    "可选的 Deeplog Pro 升级是一次性买断，全程由 Apple 的 App Store（StoreKit）处理。你购买、恢复购买或使用免费试用时，这笔交易由 Apple 按其隐私政策处理。一张签名收据留在你的设备上，用来解锁 Pro 功能。Rocktier 永远不会知道是谁买了什么，也没有任何授权服务器。",
  "deeplog.csvT": "CSV 导出",
  "deeplog.csvP":
    "导出历史会在你的设备上生成一个文件。除非你自己选择分享或保存到别处，它不会离开你的设备，跟你处理其他任何文件一样。",
  "deeplog.notifyT": "通知",
  "deeplog.notifyP": "1.0 版本的 Deeplog 不发送任何通知，也不申请通知权限。",
  "deeplog.kidsP":
    "Deeplog 不面向 13 岁以下儿童，也不会在知情的情况下收集任何人（包括儿童）的数据。你的、或者孩子的数据，我们手上一样都没有。",
  "deeplog.rightsP":
    "依据 GDPR（欧盟/英国）、CCPA/CPRA（加州）与中国的《个人信息保护法》，你有权访问、更正、删除和导出你的个人数据。由于 Rocktier 不收集任何个人数据，这些权利由设计本身满足：你的记录在你的设备和你自己的 iCloud 里，由你掌控。删掉应用会清掉本地副本；删掉应用的 iCloud 数据（或你的 iCloud 账号）会清掉同步副本。",
  "deeplog.webP":
    "如果你是经由 rocktier.com 来到这一页：网站本身不使用 Cookie、统计或广告，托管在 Vercel 上，Vercel 会按其自身的隐私政策保留标准服务器日志。",
  "deeplog.changesP":
    "变更会体现在上方的「最后更新」日期里。若改动重大，也会写进 App Store 的版本说明。",
  "deeplog.contactP1":
    "Deeplog 由 Rocktier 发布，运营方为武汉汉阳 Rock 网络科技工作室，即上述处理活动（实际上：没有）的数据控制者。",
  "deeplog.contactP2": "隐私问题、App Store 审核查询，或其他任何事：",
  "deeplog.back": "查看 Rocktier 家族其余产品的隐私政策 →",

  /* ── Longown 隐私政策（/privacy/longown，2026-12-09 接入）── */
  "longown.title": "Longown 隐私政策",
  "longown.lead":
    "你的物品清单只存在你的设备和你自己的私有 iCloud 里。我们不运行任何能读到它的服务器，也不收集你的任何信息。",
  "longown.updated": "最后更新：2026 年 12 月 9 日。",
  "longown.intro":
    "Longown（每日成本追踪器）是 Rocktier 出品的一款 iOS 应用。这份政策逐条说明你用这款应用时数据到底发生了什么。一句话版本：你的物品清单只存在你的设备和你自己的私有 iCloud 里。我们不运行任何能读到它的服务器，也不收集你的任何信息。",
  "longown.storeT": "Longown 存了什么，存在哪",
  "longown.storeP": "Longown 把你创建的记录保存在你的设备上：",
  "longown.storeItems":
    "你的物品：名称、分类、购入价与币种、购入日期、状态（在用、退役、已卖出）、结束日期与卖出价、保修日期、备注、使用次数，以及追踪方式。",
  "longown.storePhotos":
    "可选照片：当你选择添加时，物品照片和收据照片各一张。照片在保存前会先压缩。",
  "longown.storeIds": "你自己填写的可选标识：序列号和收据明细。",
  "longown.storePrefs":
    "你的偏好：主题、默认币种，以及用于绘制主屏幕小组件的那份小组件快照。",
  "longown.storeL1":
    "<strong>不开 iCloud</strong> 时，一切留在你 iPhone 上应用的本地存储里。删掉应用，数据就没了。别处没有副本。",
  "longown.storeL2":
    "<strong>开启 iCloud</strong> 时，同样的记录和照片会通过<strong>你自己的私有 iCloud 数据库</strong>（Apple CloudKit，容器 <code>iCloud.com.rocktier.longown</code>）同步。那是留给你自己的、在你 Apple 账号里的一块存储：我们读不到、搜不到，也无从知道它存在。存储由 Apple 提供，Rocktier 拿不到其中任何内容，也拿不到关于它的任何元数据。同步在后台自动进行；这是应用唯一会自行发起的网络活动，而且只跟 Apple 通信，永远不跟我们。",
  "longown.photosT": "照片",
  "longown.photosP":
    "只有当你选择添加物品照片或收据照片时，Longown 才会申请照片访问权限。你选中的图片会保存在应用内（开启同步时也在你的私有 iCloud 里）。Longown 不会把照片上传到别处。系统权限弹窗是 Longown 唯一的访问请求，你可以拒绝；不授权照片，应用照常可用。",
  "longown.collectP":
    "什么都不收集。没有账号、姓名、邮箱、电话、位置、设备标识，没有使用统计、广告、崩溃上报，也没有任何第三方 SDK。Longown 里没有一行代码会跟 Rocktier 通信。",
  "longown.purchaseT": "购买",
  "longown.purchaseP":
    "可选的 Longown Pro 升级是一次性买断，全程由 Apple 的 App Store（StoreKit）处理。你购买或恢复购买时，这笔交易由 Apple 按其隐私政策处理。一张签名收据留在你的设备上，用来解锁 Pro 功能。Rocktier 永远不会知道是谁买了什么，也没有任何授权服务器。",
  "longown.exportT": "导出",
  "longown.exportP":
    "CSV 导出、JSON 备份和 PDF 物品清单报告都在你的设备上生成。除非你自己选择分享或保存到别处，文件不会离开你的设备，跟你处理其他任何文件一样。",
  "longown.widgetT": "小组件",
  "longown.widgetP":
    "Longown 的主屏幕小组件读取的是应用写入设备共享容器（App Group）的一小份快照。小组件不会联系 Rocktier，也拿不到你的完整物品清单。",
  "longown.notifyT": "通知",
  "longown.notifyP": "1.0 版本的 Longown 不发送任何通知，也不申请通知权限。",
  "longown.kidsP":
    "Longown 不面向 13 岁以下儿童，也不会在知情的情况下收集任何人（包括儿童）的数据。你的、或者孩子的数据，我们手上一样都没有。",
  "longown.rightsP":
    "依据 GDPR（欧盟/英国）、CCPA/CPRA（加州）与中国的《个人信息保护法》，你有权访问、更正、删除和导出你的个人数据。由于 Rocktier 不收集任何个人数据，这些权利由设计本身满足：你的记录在你的设备和你自己的 iCloud 里，由你掌控。删掉应用会清掉本地副本；删掉应用的 iCloud 数据（或你的 iCloud 账号）会清掉同步副本。",
  "longown.webP":
    "如果你是经由 rocktier.com 来到这一页：网站本身不使用 Cookie、统计或广告，托管在 Vercel 上，Vercel 会按其自身的隐私政策保留标准服务器日志。",
  "longown.changesP":
    "变更会体现在上方的「最后更新」日期里。若改动重大，也会写进 App Store 的版本说明。",
  "longown.contactT": "联系",
  "longown.contactP1":
    "Longown 由 Rocktier 发布，运营方为武汉汉阳 Rock 网络科技工作室，即上述处理活动（实际上：没有）的数据控制者。",
  "longown.contactP2": "隐私问题、App Store 审核查询，或其他任何事：",
  "longown.back": "查看 Rocktier 家族其余产品的隐私政策 →",

  /* ── 自己验证页（/verify，2026-11-30 新增）── */
  "verify.title": "自己验一遍",
  "verify.lead":
    "我们说这些应用离线工作、不收集你任何信息。这话不用你信：把这一页上每句承诺变成命令，两分钟能跑完。",
  "verify.updated": "适用于 Rocktier 全部应用，macOS 与 Windows。更新于 2026 年 11 月 30 日。",
  "verify.fileT": "1. 你下载的那个文件",
  "verify.fileP1":
    "我们发布的每个安装包都有 SHA-256 摘要，两处可查：GitHub 发布页上文件旁边，以及我们的下载页。你手上这份算出来的摘要只要和任一处不同，删掉重下，不要运行，并且告诉我们。",
  "verify.fileCmd1": "macOS，在终端里对你下载的文件执行：",
  "verify.fileCmd2": "Windows，在 PowerShell 里：",
  "verify.fileP2":
    "两个摘要必须逐字符相同。摘要对得上，只说明字节完整地从我们这边到了你这边；它不说明是谁构建的——那正是下面两节要查的。",
  "verify.macT": "2. macOS 版是谁构建的",
  "verify.macP1":
    "macOS 包用 Apple 的 Developer ID 签名，并通过 Apple 公证。三条命令可以确认，严格程度逐条递增。第一条，查应用本身的签名：",
  "verify.macP2":
    "你要看到「valid on disk」与「satisfies its Designated Requirement」，除此之外不该有别的输出。第二条，查证书属于谁：",
  "verify.macP3":
    "找「Authority」那一行，应当是「Developer ID Application」，后面跟着团队标识 7384875SK5。如果团队号不是这个，值得先停下来。",
  "verify.macP4": "第三条，查 Apple 的公证服务有没有见过这一个具体的构建：",
  "verify.macP5":
    "公证过的应用会答「accepted」，并注明「source=Notarized Developer ID」。答「rejected」意味着「Gatekeeper」会拒绝启动，这种情况不要想办法绕过。对磁盘映像本身，还可以查公证票据：",
  "verify.winT": "3. Windows：哪些签了，哪些没签",
  "verify.winP1":
    "Windows 包目前没有代码签名，首次运行会出现 SmartScreen 的「无法识别的应用」。这是预期的，我们宁可把话说在前面，也不想让你自己撞上。你能查的仍然是摘要（方法同上），以及文件从哪来：下载页上的链接直接指向本仓库的 GitHub 发布页，不指向别处。",
  "verify.winP2":
    "微软商店版是另一回事。它随商店提交流程由微软签名，所以从商店安装的那一份，签名可以用 Get-AuthenticodeSignature 查，卸载路径也是你早就信得过的那个。",
  "verify.netT": "4. 关于联网的那句承诺",
  "verify.netP1":
    "这些应用里没有统计、没有崩溃上报、没有广告，也没有任何第三方 SDK。它们唯一会发出的外部请求，是你在菜单里亲手点的「检查更新」——只向 GitHub 问一次发布列表，别的没有。授权校验在你自己的机器上对着签名回执完成，不在我们的服务器上，因为我们没有那样的服务器。",
  "verify.netP2":
    "这句也不用信。装一个能按应用记录连接的防火墙，挂一周就知道了。macOS 上可以用 Little Snitch 的试用模式，或者用系统自带的下面这条，它会列出该进程在你使用期间开过的每一条连接：",
  "verify.netP3":
    "Windows 上用资源监视器（resmon），「网络」选项卡按进程看活动。正常用一周，应该只看到一条连接：你自己点的那个检查更新。",
  "verify.srcT": "5. 源码",
  "verify.srcP1":
    "九款应用都从公开仓库构建，你下载的那个「release」由「GitHub Actions」按仓库里的「tag」打出来。想在运行二进制之前先读代码，从应用自己的目录和共享的设计令牌看起，没有东西被压成看不懂的一坨。",
  "verify.badT": "如果某一项没通过",
  "verify.badP":
    "先别运行，写信给我们。摘要对不上、或者签名来自一个不该出现的团队，说明你手里这份不是我们发布的那份——这种情况我们希望当天就收到消息。",
  "verify.back": "回到下载页 →",
  "dlp.verifyLink": "自己核对摘要、签名与联网承诺 →",
  "promise.1": "默认离线",
  "webtools.compare": "更喜欢离线软件，而不是网页上传？对比 Rocktier 与网页工具。",
  "facts.price": "价格",
  "facts.priceValue": "一次买断",
  "facts.platforms": "平台",
  "facts.platformValue": "Windows 与 macOS",
  "facts.trial": "试用",
  "facts.trialValue": "7 天完整试用",
  "facts.offline": "离线",
  "facts.offlineValue": "文件不离开本机",
  "facts.license": "授权",
  "facts.licenseValue": "买一次，含后续更新",
  "md.facts.ext": "扩展名",
  "md.facts.skip": "不用装",
  "md.facts.skipValue": "不用代码编辑器、笔记库、插件、账号，也不用上传。",
  "webp.seo.h2": "离线转换 WebP，照片不用离开你的电脑。",
  "webp.seo.p1": "网页转换工具要先把每张照片传到别人的服务器，才给你 WebP。Pic2WebP 是<strong>本机离线转换器</strong>：拖进一个文件夹，断着网也能转完。",
  "webp.seo.p2": "这在几种场合特别要紧：",
  "webp.seo.li1": "<strong>家里的照片库。</strong>十几年的家人照片，不该为了省几 MB 先去别人的队列里排一遍。",
  "webp.seo.li2": "<strong>客户与产品图。</strong>签了保密或未到发布期的素材，先在本地转好，再对外发。",
  "webp.seo.li3": "<strong>网站批量优化。</strong>整个目录树递归转成 WebP，质量预设和目标体积都能设，转完直接传到主机。",
  "webp.seo.li4": "<strong>网速慢或按流量计费。</strong>为了「省带宽」先上传几个 GB，方向就反了；本机转换一分钱不花。",
  "webp.seo.p3": "WebP 现代浏览器和图片工具都认，同样画质下体积能小 25%–50%。本机转换是最快、也最私密的做法。",
  "webp.seo.p4": "支持 <strong>macOS 与 Windows</strong>。一次买断，含后续更新。",
  "products.table": "秒开百万行 CSV / TSV，搜索全表，无损导出 XLSX。",
  "family.tableDesc": "秒开百万行 CSV / TSV，搜索全表，无损导出 XLSX。",
  "ocr.family.compressorDesc": "按目标体积批量压小 PDF、图片与 Office 文件。",
  "table.family.compressorDesc": "按目标体积批量压小 PDF、图片与 Office 文件。",
  "idx.group.data": "数据与表格",
  "tb.title": "超大 CSV，一点就开。",
  "tb.sub": "Rocktier Table 在本机打开数百万行的 CSV 与 TSV，支持即时预览、列统计、筛选去重导出，还能用内置 Sheet Rescue 本地修复受损 Excel 文件。",
  "tb.ctaGhost": "看看能做什么",
  "tb.f.title": "专门对付一打开就卡死的表格。",
  "tb.f1.t": "打开不用等",
  "tb.f1.b": "首屏渲染不用把整份文件读进内存。一千万行的 CSV 大约两秒出首屏，再过几秒索引完成。",
  "tb.f2.t": "每一行都能搜",
  "tb.f2.b": "在整份文件里查任意值，直接跳到你要的那一行，不用滚到手腕发酸。",
  "tb.f3.t": "无损导出 XLSX",
  "tb.f3.b": "带前导零的编码、18 位编号和其他长数字会保持文本，不会变成科学计数法；真正的数值仍然是数字。",
  "tb.f4.t": "文件不出电脑",
  "tb.f4.b": "不用账号，不上传，不联网。源文件只读打开，绝不改写。",
  "tb.f5.t": "统计与清洗",
  "tb.f5.b": "点任意列头即可在后台扫描总行数、空值、唯一值，以及数值列的最小值、最大值、合计和平均值；导出时还能按列筛选与去重。",
  "tb.f6.t": "内置 Sheet Rescue",
  "tb.f6.b": "拖入受损 .xlsx 或 .xls 即可本地修复 #VALUE! 嵌图、长编号和老格式，不受浏览器 100 MB 限制。",
  "tb.dl.title": "下载适合你平台的 Rocktier Table。",
  "tb.dl.sub": "从 GitHub 发布页直接下载。前 10,000 行免费预览，Pro 解锁完整文件与 XLSX 导出。",
  "tb.q1.t": "能打开哪些文件？",
  "tb.q1.a": "分隔文本文件：CSV 和 TSV，支持 UTF-8、UTF-16、GBK、GB18030、Shift-JIS、Windows-1252，最多 16,384 列。拖入 .xlsx 或 .xls 会调用本地 Sheet Rescue 修复并导出干净的 .xlsx。暂不支持 JSONL 查看。",
  "tb.q2.t": "免费和 Pro 分别包含什么？",
  "tb.q2.a": "前 10,000 行可免费预览，并可免费导出这份预览的 CSV 或 TSV。一次买断的 Pro 解锁完整文件和无损 XLSX 导出。",
  "tb.q3.t": "会改动我的源文件吗？",
  "tb.q3.a": "不会。源文件只读打开，绝不改写。非 UTF-8 文件会解码到临时缓存副本，关闭文件或退出时删除。",
  "tb.q4.a": "不需要。查看、搜索与导出都在本机运行。只有你主动激活许可证或检查更新时，才会发出联网请求。",
  "tb.q5.t": "没有文件能试吗？",
  "tb.q5.a": "可以。点「试用样例」会在应用内生成 100,000 行的演示表，不用下载任何东西。",
  "tb.q6.t": "导出前能统计和清洗表格吗？",
  "tb.q6.a": "可以。点列头打开列统计，再在导出对话框按包含、等于或非空筛选，并按任意列去重。免费预览覆盖清洗后的前 10,000 行，Pro 解锁完整文件。",
  "tb.q7.t": "Sheet Rescue 能修什么？",
  "tb.q7.a": "把 Excel 365 xl/richData 和 WPS DISPIMG 的格内嵌图抬成标准浮动图片，把长编号和前导零锁回文本，并把老 .xls 转成 .xlsx。源文件绝不改写。",
  "tb.p.title": "一次付费，永久拥有。",
  "tb.p.sub": "没有订阅，没有账号，没有续费。",
  "tb.p.note": "一次性购买 · Windows 与 macOS",
  "tb.p.buy": "购买 {p1}",
};
