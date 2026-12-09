#!/usr/bin/env node
// 阶段 346：生成 Tauri updater 的 latest.json。
//
// 只读 GitHub Release 资产，不下载安装包本体：
//   · 每个平台找对应的 dmg / NSIS 资产及其 `.sig` 签名；
//   · 签名缺失默认报错退出（updater 客户端会拒绝未签名包）；
//   · `--unsigned` 仅用于骨架联调，产物不能用于真实升级。
//
// 用法：node scripts/gen-updater-manifest.mjs --app pdf --tag pdf/v1.3.6 [--out latest.json]
// 需要 GITHUB_TOKEN（读私有仓库资产）；CI 里用默认令牌即可。

import { writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};
const app = opt("app");
const tag = opt("tag");
const repo = opt("repo", "Rocktier/Rocktier-softwares");
const out = opt("out", "latest.json");
const allowUnsigned = argv.includes("--unsigned");

if (!app || !tag) {
  console.error("usage: gen-updater-manifest.mjs --app <slug> --tag <app/vX.Y.Z> [--out latest.json] [--unsigned]");
  process.exit(2);
}

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!token) {
  console.error("GITHUB_TOKEN missing");
  process.exit(2);
}

const api = `https://api.github.com/repos/${repo}`;
const headers = {
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "User-Agent": "rocktier-updater-manifest",
};

const releaseRes = await fetch(`${api}/releases/tags/${encodeURIComponent(tag)}`, { headers });
if (!releaseRes.ok) {
  console.error(`release lookup failed: ${releaseRes.status} ${releaseRes.statusText}`);
  process.exit(1);
}
const release = await releaseRes.json();
const assets = release.assets || [];

async function signatureOf(asset) {
  const sig = assets.find((a) => a.name === `${asset.name}.sig`);
  if (!sig) return null;
  const res = await fetch(`${api}/releases/assets/${sig.id}`, {
    headers: { ...headers, Accept: "application/octet-stream" },
  });
  if (!res.ok) return null;
  return (await res.text()).trim();
}

const PLATFORMS = [
  { key: "darwin-aarch64", match: /aarch64\.dmg$/i },
  { key: "darwin-x86_64", match: /(?:x86_64|x64)\.dmg$/i },
  { key: "windows-x86_64", match: /x64-setup\.exe$/i },
];

const platforms = {};
const missing = [];
for (const p of PLATFORMS) {
  const asset = assets.find((a) => p.match.test(a.name));
  if (!asset) {
    missing.push(`${p.key}: asset`);
    continue;
  }
  const signature = await signatureOf(asset);
  if (!signature && !allowUnsigned) {
    missing.push(`${p.key}: ${asset.name}.sig`);
    continue;
  }
  platforms[p.key] = { signature: signature || "", url: asset.browser_download_url };
}

if (missing.length && !allowUnsigned) {
  console.error("refusing to emit an unsigned updater manifest; missing:");
  for (const m of missing) console.error(`  - ${m}`);
  console.error("configure TAURI_SIGNING_PRIVATE_KEY and upload .sig assets first, or pass --unsigned for staging only.");
  process.exit(3);
}

const version = tag.split("/").pop().replace(/^v/, "");
const manifest = {
  version,
  notes: `Rocktier ${app} ${version}.`,
  pub_date: release.published_at || new Date().toISOString(),
  platforms,
};
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`wrote ${out}: ${app} ${version}, platforms: ${Object.keys(platforms).join(", ") || "none"}`);