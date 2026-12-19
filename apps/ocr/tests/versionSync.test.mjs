// 发版铁律：版本 bump 漏一处等于没发。家族闸门 `scripts/family-gate.mjs` 不校验版本一致性，
// 所以本款自己守住六处声明（package.json / package-lock 两处 / tauri.conf / Cargo.toml / Cargo.lock 根包）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const APP = join(here, "..");
const read = (p) => readFileSync(join(APP, p), "utf8");

const pkg = JSON.parse(read("package.json"));
const lock = JSON.parse(read("package-lock.json"));
const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
const cargoToml = read("src-tauri/Cargo.toml").match(/^version = "([^"]+)"/m)?.[1];
const cargoLock = read("src-tauri/Cargo.lock").match(/name = "rocktier-ocr"\nversion = "([^"]+)"/)?.[1];

const declared = {
  "package.json": pkg.version,
  "package-lock.json": lock.version,
  'package-lock.json packages[""]': lock.packages?.[""]?.version,
  "src-tauri/tauri.conf.json": conf.version,
  "src-tauri/Cargo.toml": cargoToml,
  "src-tauri/Cargo.lock": cargoLock,
};

test("六处版本声明同值", () => {
  const values = Object.values(declared);
  assert.ok(values.every((v) => typeof v === "string" && v.length > 0), `有版本声明取不到: ${JSON.stringify(declared)}`);
  assert.equal(new Set(values).size, 1, `版本不一致: ${JSON.stringify(declared)}`);
});

test("版本号是 x.y.z 且与 tag 口径 <app>/vX.Y.Z 一致", () => {
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, `不是 x.y.z: ${pkg.version}`);
});
