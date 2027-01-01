#!/usr/bin/env node
/* Rocktier Markdown · MAS 渠道静态判据
 *
 * 用法:
 *   node scripts/verify-mas-channel.mjs              主检查（真实仓）
 *   node scripts/verify-mas-channel.mjs --selftest   判据自身的正反对照
 *
 * 为什么需要它：
 *   「MAS 渠道 = 3 天试用 + StoreKit 内购解锁、无站外购买入口」这件事由多个文件
 *   共同决定，缺一份都不会在编译期报错，只会静默产出错误渠道的包，到 ASC 审核
 *   才炸（3.1.1）。只数文件是否存在说明不了内容对不对，所以逐项读内容断言。
 *
 * 2026-12-13 渠道变更：MAS 轨由「store（无付费墙）」改为「mas（应用内试用 +
 *   内购解锁）」。因此 network.client 从「不得出现」反转为「必须出现」，
 *   断言与 selftest 对照同步反转。
 *
 * 证据边界：本脚本是**静态**判据，只证明「源码与配置写对了」。它不证明
 *   CI 真的编出 universal .app、不证明描述文件身份三项注入成功、更不证明
 *   运行时内购可用。那三件事分别要 CI run、build-appstore.sh sign 与真机购买。
 *
 * 判据本身也要正反对照（findings D-108 / D-115）：--selftest 会在 /tmp 造一份
 *   只坏一处的副本，断言对应那一项判红、其余仍绿。判据写错时会在这里先红。
 */

import { readFileSync, existsSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const FILES = [
  "../../.github/workflows/markdown-mas-package.yml",
  "scripts/build-appstore.sh",
  "src-tauri/tauri.appstore.conf.json",
  "src-tauri/Entitlements.appstore.plist",
  "src-tauri/src/lib.rs",
  "src-tauri/src/license.rs",
  "src/components/StatusBar.tsx",
  "src/components/LicenseDialog.tsx",
  "src/services/license.ts",
  "src-tauri/Info.plist",
];

/* 家族仓在 Windows 上常是 CRLF：不归一会把 `}\r\n` 判成不匹配（假红）。 */
function read(root, rel) {
  const p = join(root, rel);
  return existsSync(p) ? readFileSync(p, "utf8").replace(/\r\n/g, "\n") : "";
}

function check(root) {
  const out = [];
  const add = (id, ok, detail) => out.push({ id, ok, detail });

  const wf = read(root, "../../.github/workflows/markdown-mas-package.yml");
  add(
    "workflow",
    /workflow_dispatch/.test(wf) && /build-appstore\.sh pack/.test(wf) && /macos-latest/.test(wf),
    "MAS 出包工作流：手动触发 + 调 build-appstore.sh pack + macOS runner",
  );

  const sh = read(root, "scripts/build-appstore.sh");
  add(
    "channel-env",
    /export ROCKTIER_CHANNEL=mas/.test(sh),
    "打包脚本无条件把渠道设死为 mas（漏设会产出错误的商店包）",
  );
  add(
    "mas-wiring",
    /--features mas/.test(sh) && /export MACOSX_DEPLOYMENT_TARGET=12\.0/.test(sh),
    "打包脚本启用 mas feature（链接 StoreKit shim）并把部署目标钉在 macOS 12",
  );

  let conf = null;
  try { conf = JSON.parse(read(root, "src-tauri/tauri.appstore.conf.json")); } catch { /* 判红即可 */ }
  add(
    "appstore-conf",
    !!conf && Array.isArray(conf?.bundle?.targets) && conf.bundle.targets.includes("app") &&
      conf?.bundle?.macOS?.hardenedRuntime === false &&
      conf?.bundle?.macOS?.minimumSystemVersion === "12.0" &&
      conf?.bundle?.macOS?.entitlements === "Entitlements.appstore.plist" &&
      conf?.bundle?.category === "Productivity",
    "MAS 配置：只产 .app / 关 hardenedRuntime / 最低 macOS 12 / 沙箱 entitlements / 效率分类",
  );

  const ent = read(root, "src-tauri/Entitlements.appstore.plist");
  /* 2026-12-13 起这项判据**逆转**：MAS 改用 StoreKit 内购解锁，必须给
     network.client，否则购买与恢复购买全都失败。理由见 plist 里的注释。 */
  add(
    "sandbox",
    /<key>com\.apple\.security\.app-sandbox<\/key>\s*<true\/>/.test(ent) &&
      /com\.apple\.security\.files\.user-selected\.read-write/.test(ent) &&
      /<key>com\.apple\.security\.network\.client<\/key>\s*<true\/>/.test(ent),
    "沙箱 entitlements：app-sandbox + 用户选中文件可读写 + 给 network.client（StoreKit 需要）",
  );

  /* 第二道网：沙盒不给 socket，WebView 层也不许开出站。两道都缺一道就等于没断。 */
  const storeCsp = conf?.app?.security?.csp ?? "";
  add(
    "store-csp",
    !!storeCsp &&
      /connect-src 'self' ipc:/.test(storeCsp) &&
      !/rocktier\.com|api\.github\.com/.test(storeCsp) &&
      !/img-src[^;]*\bhttps:\s/.test(storeCsp),
    "商店版 CSP：connect-src 只剩 self/ipc，img-src 不含 https: 通配（无 rocktier.com / api.github.com）",
  );

  const lib = read(root, "src-tauri/src/lib.rs");
  const help = lib.match(/let help_menu = if[\s\S]*?\n    \};/);
  const elsePart = help ? help[0].split(/else\s*\{/)[1] : "";
  /* 与已过审的 Pic2WebP / OCR 同形：商店版**整个 Help 菜单都不出现**。
     早先的变体是「store 版保留官网与反馈」，但准则 §18.6-6 / §19-4 要求商店构建
     不创建 website 等站外入口，保留官网与准则字面冲突，两款已过审产品也都不保留。 */
  add(
    "help-menu",
    !!help &&
      /channel\(\) == "direct"/.test(help[0]) &&
      !!elsePart &&
      /^\s*None\s*$/m.test(elsePart) &&
      /\bupdate_i\b/.test(help[0]) &&
      /\blicense_i\b/.test(help[0]),
    "Help 菜单分渠道：mas / store 版整个不出现，direct 版四项齐全（无站外更新入口）",
  );

  const lic = read(root, "src-tauri/src/license.rs");
  add(
    "enforced",
    /"direct" => !PUBLIC_KEY_B64\.trim\(\)\.is_empty\(\)/.test(lic) &&
      /"mas" => rocktier_storekit::AVAILABLE/.test(lic),
    "写操作拦截：direct 需公钥、mas 需 StoreKit shim；store 渠道无付费墙",
  );
  add(
    "mas-product",
    /MAS_PRODUCT_ID: &str = "com\.rocktier\.markdown\.unlock"/.test(lic) &&
      /MAS_TRIAL_DAYS: i64 = 3/.test(lic),
    "MAS 商品 ID 与 3 天试用常数（改 ID 必须同步 ASC 注册）",
  );

  add(
    "mas-commands",
    /async fn mas_purchase\(\)/.test(lib) &&
      /async fn mas_restore\(\)/.test(lib) &&
      /mas_purchase,\s*\n\s*mas_restore,/.test(lib) &&
      /warm_mas_cache\(\)/.test(lib),
    "内购 / 恢复命令已注册，且启动时预热 StoreKit 授权缓存",
  );

  const sb = read(root, "src/components/StatusBar.tsx");
  add(
    "license-chip",
    /license\.channel === "direct" \|\| license\.channel === "mas"/.test(sb),
    "试用 / 过期胶囊只在 direct + mas 渠道显示（store 版不出现）",
  );

  const dlg = read(root, "src/components/LicenseDialog.tsx");
  add(
    "mas-dialog",
    /import \{[^}]*masPurchase[^}]*masRestore[^}]*\}/.test(dlg) &&
      /!isMas/.test(dlg) &&
      /!isMas \? \(/.test(dlg),
    "许可弹窗：MAS 分支有购买 / 恢复按钮，且不出现站外购买入口与激活码",
  );

  const info = read(root, "src-tauri/Info.plist");
  add(
    "export-compliance",
    /ITSAppUsesNonExemptEncryption/.test(info) && /<false\/>/.test(info) &&
      /public\.app-category\.productivity/.test(info),
    "出口合规声明为 false + 商店主类别为效率（MD 本地处理，无自研加密）",
  );

  return out;
}

/* 每条判据都要有「修复前应红」的对照：一次只破坏一处，且只允许那一处红。 */
const CASES = [
  { id: "workflow", file: "../../.github/workflows/markdown-mas-package.yml", from: "build-appstore.sh pack", to: "npm run build" },
  { id: "channel-env", file: "scripts/build-appstore.sh", from: "export ROCKTIER_CHANNEL=mas", to: "export ROCKTIER_CHANNEL=direct" },
  { id: "mas-wiring", file: "scripts/build-appstore.sh", from: "--features mas", to: "--features nomad" },
  { id: "appstore-conf", file: "src-tauri/tauri.appstore.conf.json", from: '"hardenedRuntime": false', to: '"hardenedRuntime": true' },
  { id: "sandbox", file: "src-tauri/Entitlements.appstore.plist", from: "com.apple.security.app-sandbox", to: "com.apple.security.cs.allow-jit" },
  /* 反转后的判据要能抓住「有人把 network.client 删掉」这种回退，所以对照是删除。 */
  { id: "sandbox", file: "src-tauri/Entitlements.appstore.plist", from: "    <key>com.apple.security.network.client</key>\n    <true/>\n", to: "" },
  { id: "store-csp", file: "src-tauri/tauri.appstore.conf.json", from: "connect-src 'self' ipc: http://ipc.localhost;", to: "connect-src 'self' ipc: https://rocktier.com;" },
  {
    id: "help-menu",
    file: "src-tauri/src/lib.rs",
    from: '        Some(Submenu::with_items(app, m.help, true, &[&update_i, &license_i, &site_i, &mail_i, &diag_i])?)\n    } else {\n        None\n    };',
    to: '        Some(Submenu::with_items(app, m.help, true, &[&update_i, &license_i, &site_i, &mail_i, &diag_i])?)\n    } else {\n        Some(Submenu::with_items(app, m.help, true, &[&site_i, &mail_i])?)\n    };',
  },
  { id: "enforced", file: "src-tauri/src/license.rs", from: '"mas" => rocktier_storekit::AVAILABLE', to: '"mas" => true' },
  { id: "mas-product", file: "src-tauri/src/license.rs", from: "MAS_TRIAL_DAYS: i64 = 3", to: "MAS_TRIAL_DAYS: i64 = 7" },
  { id: "mas-commands", file: "src-tauri/src/lib.rs", from: "mas_restore,", to: "" },
  { id: "license-chip", file: "src/components/StatusBar.tsx", from: 'license.channel === "direct" || license.channel === "mas"', to: 'license.channel === "direct"' },
  { id: "mas-dialog", file: "src/components/LicenseDialog.tsx", from: "import { activate, BUNDLE_URL, BUY_URL, masPurchase, masRestore, type LicenseInfo }", to: "import { activate, BUNDLE_URL, BUY_URL, type LicenseInfo }" },
  { id: "export-compliance", file: "src-tauri/Info.plist", from: "ITSAppUsesNonExemptEncryption", to: "ITSAppUsesExemptEncryption" },
];

function selftest() {
  let pass = 0;
  const failures = [];
  for (const c of CASES) {
    const tmp = mkdtempSync(join(tmpdir(), "md-mas-selftest-"));
    try {
      for (const rel of FILES) {
        const dest = join(tmp, rel);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, readFileSync(join(ROOT, rel)));
      }
      const target = join(tmp, c.file);
      const before = readFileSync(target, "utf8").replace(/\r\n/g, "\n");
      if (!before.includes(c.from)) {
        failures.push(`${c.id}: 对照样本里找不到 "${c.from}"，判据可能已失效`);
        continue;
      }
      writeFileSync(target, before.replace(c.from, c.to));
      const results = check(tmp);
      const red = results.filter((r) => !r.ok);
      if (red.length === 1 && red[0].id === c.id) pass++;
      else failures.push(`${c.id}: 期望只判红 ${c.id}，实得 [${red.map((r) => r.id).join(", ") || "全绿"}]`);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  console.log(`\n  判据正反对照: ${pass}/${CASES.length} 通过`);
  for (const f of failures) console.log(`  ❌ ${f}`);
  return failures.length === 0 && pass === CASES.length;
}

const results = check(ROOT);
console.log("\n══════ Rocktier Markdown · MAS 渠道静态判据 ══════");
for (const r of results) console.log(`  ${r.ok ? "✅" : "❌"} ${r.id.padEnd(18)} ${r.detail}`);
const mainOk = results.every((r) => r.ok);
console.log(`\n  主检查: ${results.filter((r) => r.ok).length}/${results.length} 通过`);
console.log("  边界: 静态判据，不覆盖 CI 编译 / 签名注入 / 运行时抓包\n");
if (process.argv.includes("--selftest")) {
  const ok = selftest();
  process.exit(mainOk && ok ? 0 : 1);
}
process.exit(mainOk ? 0 : 1);
