/**
 * 家族前端共享层的唯一入口。
 *
 * 全仓仅此一处允许出现指向 `packages/core-ui` 的深层相对路径 —— 其余模块一律
 * 按 `../family-core`（或 `./family-core`）引入，目录结构变动只改这一行。
 * 注意注释里不要写成 from + 引号 的形式：悬空 import 闸门会把它当真的导入去解析。
 * 层级算式：`apps/<app>/src/` 往上 3 层即仓库根。
 * `family-gate` 的 `core-ui-contract` 判据会校验这行解析到真实文件（D-223 的教训：
 * 层级数错在本地全绿、到 CI 才炸）。
 *
 * 这里只转出**框架无关**的类型与纯函数。JSX / Svelte 模板不共享，原因见
 * `packages/core-ui/README.md`。
 */
export * from "../../../packages/core-ui/src/index";
