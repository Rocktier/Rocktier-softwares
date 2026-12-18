# Rocktier Table（MVP · M0 + M1 + XLSX 导出）

100% 离线的大表格查看器。首版 MVP 覆盖：CSV/TSV 只读打开、mmap + 稀疏锚点索引、免费预览前 10,000 行、虚拟双轴网格、查找跳转、编码/分隔符手动切换、Try Sample（离线合成 100,000 行）、免费预览 CSV/TSV 导出、Pro 全量导出（含公式加固开关）、Excel `.xlsx` 流式导出（文本保护 / 列类型覆盖 / 回读校验 / 超 1,048,575 行分卷）、授权接线（试用/买断/过期后保留免费预览）。

## 约束

- 运行期零网络：CSP 无任何外部域，无 updater、无遥测、前端无 `fetch`。
- 源文件只读永不改写；非 UTF-8 文件转码到应用缓存目录的临时文件再 mmap，退出或切换会话即删除。
- 本机零编译：本地只跑 `npm test`（Node 内建测试）与仓库根 `node scripts/family-gate.mjs`；`cargo`/`vite`/`tsc`/`npm install` 均在 CI 执行。
- 锁文件（`src-tauri/Cargo.lock`、`package-lock.json`）由 CI 的锁同步工作流生成并提交，不要手改或伪造。
- Table 的 `Tests & Lints` CI 任务使用 `macos-15`（Intel）池，避开 `macos-latest`（arm64）的容量排队。

## 未完成（后续里程碑）

- M2：清洗流水线（去重/筛选/列操作/撤销）；魔鬼压测 5 组基准已落 `src-tauri/examples/table-bench.rs` 并由 `.github/workflows/table-bench.yml` 手动/每周执行（1GB/1000 万行样本已纳入，基线数字待首次 CI 报告回填；`protect.xlsx` 用真实 Microsoft Excel 人工打开仍是 Windows 发版前硬门槛）。
- M3：Excel/JSON/JSONL 导入与 JSON/JSONL/Markdown 导出；pipe (`|`) 分隔符导出。
- M4：商店/MAS 产品化（含 MSIX 打包与发布）、Table 专属图标（当前 `public/favicon.*` 与 `src-tauri/icons/*` 复用 Compressor 占位）、`family-gate`/`icon-sync` 纳入 Table、官网支付 map `TB` 同步、商店文案与截图。

## 魔鬼压测基准（M2）

- 只在 CI 运行（`.github/workflows/table-bench.yml`：`workflow_dispatch` + 每周一），本机零编译。
- 两步分离进程：`table-bench generate --work-dir <tmp>` 流式生成 1GB/1000 万行等夹具（临时目录，不入库）；`table-bench run --work-dir <tmp> --report <json>` 执行五组检查，超 PRD §8 预算时以退出码 1 报红。
- 五组覆盖：1GB/10M CSV 首屏/索引/跳转/峰值内存、脏 CSV 解析与 CSV 往返、混合编码（UTF-8 BOM/GBK/UTF-16LE 短长文件）与转码缓存清理、XLSX 文本保护/列覆盖回读、极端边界（0 字节、仅表头、10MB 单行、1,050 列、16,385 列、损坏 xlsx、不可写目标）。
