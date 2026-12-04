# packages/core-ui

Rocktier 家族前端共享层。**不是 npm 包** —— 没有 `package.json`、不进 `node_modules`、
不参与任何 `npm ci`。

## 为什么不是 npm 包

8 款应用各自带独立的 `package-lock.json`、各自 `npm ci`。做成 `file:` 依赖会让 8 份
lock 全部变动，而 `npm ci` 对 lock 的精确性要求与 `cargo --locked` 同类 —— 手改必红
（Rust 侧已经在这上面栽过一次，见 findings D-224）。所以走**源码级共享**：各应用用
相对路径直接引这个目录，Vite 与 tsc 都能编译仓库内的外部文件，零依赖管理。

## 怎么接

每个应用只有一个入口文件 `src/family-core.ts`，里面一行：

```ts
export * from "../../../packages/core-ui/src/index";
```

其余模块一律 `import { ... } from '../family-core'`（或 `'./family-core'`）。
**深层相对路径只允许出现在这一个文件里**，改目录结构只改这一行。

层级算式（`src/` 目录出发，往上 3 层到仓库根）：

```
apps/<app>/src/family-core.ts
      ↑1     ↑2   ↑3
   apps/<app>  apps  <repo root>
```

`family-gate.mjs` 的 `core-ui-contract` 判据会校验这行解析出来的文件真实存在 ——
数错层级在这里是硬红，不会像 Rust 那次一样等到 CI 才炸。

## 放什么 / 不放什么

**放**：类型定义、纯函数、状态派生规则 —— 也就是「改一处必须全家族生效」的东西。

**不放**：JSX / Svelte 模板。6 款里 5 款 React、1 款 Svelte，且两套 i18n 策略不同
（React 查 `license.wrongProduct` 这类键，cad-viewer 用 `L(zh, en)` 内联双语）。
视图层强行共享要靠一层层适配糊差异，比各自写更难维护。

**也不放**：`invoke` 调用、`REPO` 常量、窗口尺寸。这些必须跟着产品走。

## 当前内容

| 文件 | 内容 |
|---|---|
| `src/license.ts` | `LicenseInfo`、`classifyActivateError`、`licenseState`、`LICENSE_STATE_KEYS`、`ACTIVATE_ERROR_KEYS`、`licenseFlags` |
| `src/updates.ts` | `UpdateState`、`UpdateResult`、`UPDATE_STATE_KEYS`、`updateFooterAction`、`updateVersionLine` |
