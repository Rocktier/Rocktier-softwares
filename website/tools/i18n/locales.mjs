/* 官网语言表 —— 单一真源。
 *
 * 2026-11-30 从 tools/gen-site-i18n.mjs 抽出来。原来 5 个工具靠
 * `await import("./gen-site-i18n.mjs")` 取 LOCALES，而那个文件是**带副作用的
 * 生成器**：import 的瞬间它就跑完一整轮生成、缺键时直接 process.exit(1)。
 * 后果是 `npm run i18n:audit` 永远走不到自己的逻辑 —— 先被生成器劝退
 * （`--lang all` 被当成语言名，去找 tools/i18n/all.mjs），报「652 条缺译文」。
 *
 * 语言表是数据，不该藏在会写文件的脚本里。放这里之后：
 *   · 谁能 import 都不会触发副作用；
 *   · LANGS 缩编时只有一处要改（历史上漏改过一次，4 个工具集体仍按 7 门判断）。
 */

export const LANGS = ["zh"];

/* 家族标准语言表。2026-10-13 用户拍板全家族收敛为 en/zh 两种：
   非中英语种原为未审校机翻基线，家族准则既禁机翻直出上库，继续分发等于把
   违反自家规则的产物卖给付费用户。架构保留，后续有审校能力再逐门加回。 */
const ENDONYM = { zh: "中文" };

export const LOCALES = [
  { code: "en", endonym: "English" },
  ...LANGS.map((c) => ({ code: c, endonym: ENDONYM[c] || c })),
];
