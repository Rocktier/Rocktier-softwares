// 拿 CI 编出的**真 wasm 产物**验一遍 ABI：加载 wasm-bindgen 胶水 → 喂四种输入 → 逐字段解帧。
//
// 为什么要有这个文件：`cargo build --target wasm32-unknown-unknown` 只证明能编译，
// 不证明页面能加载它。会漏的三类问题都在这里挡：
//   1) 产物需要页面给不了的 host import——首版就是这里抓住的：zip 9 在 wasm32 上强开
//      getrandom/wasm_js，裸二进制带出 6 个 `__wbindgen_*` import，`instantiate` 直接抛；
//   2) `#[wasm_bindgen]` 导出的名字或签名与页面约定不符，JS 侧调到一个 undefined 上；
//   3) 帧的字节布局与 lib.rs 文档写的不一致——错位后页面列的是「另一个单元格」。
// 内核逻辑本身不在这里验，那是 crates/sheet-rescue 的 CI 测试（那边有 calamine 回读）。
//
// 用法：node crates/sheet-rescue-wasm/tools/verify-wasm.mjs [nodejs 胶水目录]
//       node crates/sheet-rescue-wasm/tools/verify-wasm.mjs --dump-fixture /tmp/f.xlsx
// 后者只把内嵌样张写出去，供本机（零编译铁律下）用 unzip -t 先验样张本身是合法 zip。

import { createRequire } from 'node:module';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PKG = resolve(HERE, '../dist/nodejs');
const ABI = 3;
const ST = { OK: 0, NOT_XLSX: 1, NO_WORKSHEET: 2, MALFORMED: 3, EMPTY_INPUT: 4 };

let checks = 0;
function fail(message) {
  console.error(`FAIL ${message}`);
  process.exit(1);
}
function expect(actual, expected, what) {
  checks += 1;
  if (actual !== expected) {
    fail(`${what}: 实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}`);
  }
}
function expectTrue(cond, what) {
  checks += 1;
  if (!cond) fail(what);
}

// ── 手写 STORE 法 zip：只为产出一个真能被内核打开的包，不引第三方依赖 ──
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function zipStore(parts) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, text, bytes: rawBytes } of parts) {
    const nameBytes = encoder.encode(name);
    const data = rawBytes ?? encoder.encode(text);
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 文件名
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, 0, true); // time
    lv.setUint16(12, 0x0021, true); // date = 1980-01-01
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    locals.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x0021, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centrals.push(central);
    offset += local.length;
  }
  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, parts.length, true);
  ev.setUint16(10, parts.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

// 样张与内核集成测试 lock_numbers.rs 同源：中文表名钉住 rels 映射，
// 16 位纯数字钉住 LONG_DIGITS 判据（这条不锁住，说明 wasm 里内核根本没跑到）。
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const CONTENT_TYPES = `${XML_HEAD}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
const ROOT_RELS = `${XML_HEAD}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
const WORKBOOK = `${XML_HEAD}
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="订单明细" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const WORKBOOK_RELS = `${XML_HEAD}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
const STYLES = `${XML_HEAD}
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
const SHEET = `${XML_HEAD}
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>单号</t></is></c></row><row r="2"><c r="A2" s="0"><v>1234567890123456</v></c><c r="B2"><v>42.5</v></c></row></sheetData></worksheet>`;

const FIXTURE_PARTS = [
  { name: '[Content_Types].xml', text: CONTENT_TYPES },
  { name: '_rels/.rels', text: ROOT_RELS },
  { name: 'xl/workbook.xml', text: WORKBOOK },
  { name: 'xl/_rels/workbook.xml.rels', text: WORKBOOK_RELS },
  { name: 'xl/styles.xml', text: STYLES },
  { name: 'xl/worksheets/sheet1.xml', text: SHEET },
];
const fixture = () => zipStore(FIXTURE_PARTS);

// 格内嵌图样张（图片函数路）：A1 的公式指向 cellimages 里的 ID_CARD，媒体是指向
// xl/media/image1.png 的 1×1 透明 PNG。跑完 images 应为 1、locked 为 0。
const IMAGE_SHEET = `${XML_HEAD}
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" s="0" t="e"><f>_xlfn.DISPIMG("ID_CARD",1)</f><v>#VALUE!</v></c><c r="B1"><v>42.5</v></c></row></sheetData></worksheet>`;
const CELLIMAGES = `${XML_HEAD}
<etc:cellImages xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData"><etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="ID_CARD"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill></xdr:pic></etc:cellImage></etc:cellImages>`;
const CELLIMAGES_RELS = `${XML_HEAD}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>`;
const PNG_1X1 = Uint8Array.from(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
);
const IMAGE_PARTS = [
  { name: '[Content_Types].xml', text: CONTENT_TYPES },
  { name: '_rels/.rels', text: ROOT_RELS },
  { name: 'xl/workbook.xml', text: WORKBOOK },
  { name: 'xl/_rels/workbook.xml.rels', text: WORKBOOK_RELS },
  { name: 'xl/styles.xml', text: STYLES },
  { name: 'xl/worksheets/sheet1.xml', text: IMAGE_SHEET },
  { name: 'xl/cellimages.xml', text: CELLIMAGES },
  { name: 'xl/_rels/cellimages.xml.rels', text: CELLIMAGES_RELS },
  { name: 'xl/media/image1.png', bytes: PNG_1X1 },
];

const dumpAt = process.argv.indexOf('--dump-fixture');
if (dumpAt >= 0) {
  const target = process.argv[dumpAt + 1] ?? fail('--dump-fixture 需要一个路径');
  writeFileSync(target, fixture());
  console.log(`fixture written: ${target}`);
  process.exit(0);
}

const pkgDir = process.argv[2] && !process.argv[2].startsWith('--') ? resolve(process.argv[2]) : DEFAULT_PKG;
const gluePath = join(pkgDir, 'sheet_rescue_wasm.js');
const wasmPath = join(pkgDir, 'sheet_rescue_wasm_bg.wasm');
if (!existsSync(gluePath) || !existsSync(wasmPath)) {
  fail(`胶水目录缺文件（要 sheet_rescue_wasm.js + sheet_rescue_wasm_bg.wasm）：${pkgDir}\n` +
    '先跑 wasm-bindgen --target nodejs --out-dir dist/nodejs');
}

let wasmBytes;
try {
  wasmBytes = readFileSync(wasmPath);
} catch {
  fail(`读不到 wasm：${wasmPath}`);
}
console.log(`artifact ${wasmPath} ${wasmBytes.length} bytes`);
expectTrue(wasmBytes.length > 10_000, `产物小到不像话（${wasmBytes.length} 字节），八成是编错目标或空文件`);
// 页面每次打开都要拉它，超过这个体积就先想想要不要 -C opt-level=z 或 wasm-opt。
expectTrue(wasmBytes.length < 3_000_000, `产物 ${wasmBytes.length} 字节，超了 3 MB 的页面预算`);

// 加载胶水 = 用产物自带的 import 真正实例化一次，这一步就是首版红的那一步。
// 页面侧 Worker 走 --target web 那份，import 面一模一样，差别只在加载方式。
const require = createRequire(import.meta.url);
let sr;
try {
  sr = require(gluePath);
} catch (err) {
  fail(`加载 nodejs 胶水失败（产物与胶水版本可能不匹配）：${err && err.message}`);
}
for (const name of ['sr_abi_version', 'sr_rescue']) {
  checks += 1;
  if (typeof sr[name] !== 'function') {
    fail(`胶水没导出可调用的 ${name}（实际：${Object.keys(sr).join(', ')}）`);
  }
}
expect(sr.sr_abi_version(), ABI, 'sr_abi_version');

const decoder = new TextDecoder('utf-8');

function decode(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const state = { at: 0 };
  const u32 = () => {
    const v = view.getUint32(state.at, true);
    state.at += 4;
    return v;
  };
  const text = () => {
    const n = u32();
    const s = decoder.decode(bytes.subarray(state.at, state.at + n));
    state.at += n;
    return s;
  };
  expect(u32(), ABI, '帧头 abi');
  const status = u32();
  const message = text();
  const sheets = u32();
  const locked = u32();
  const images = u32();
  const converted = u32();
  const truncated = u32();
  const changeCount = u32();
  const changes = [];
  for (let i = 0; i < changeCount; i += 1) {
    changes.push({ sheet: text(), cell: text(), value: text(), reason: text() });
  }
  const xlsxLen = u32();
  const xlsx = bytes.subarray(state.at, state.at + xlsxLen);
  state.at += xlsxLen;
  expect(state.at, bytes.length, `解帧后剩余字节（声明 xlsx_len=${xlsxLen}，帧长 ${bytes.length}）`);
  return { status, message, sheets, locked, images, converted, truncated, changes, xlsx };
}

function run(bytes) {
  const frame = sr.sr_rescue(bytes);
  expectTrue(frame instanceof Uint8Array, `sr_rescue 返回 ${Object.prototype.toString.call(frame)}，不是 Uint8Array`);
  expectTrue(frame.length > 0, '空帧：胶水或 ABI 版本对不上');
  // 拷一份再解：wasm-bindgen 交出来的 Vec<u8> 是线性内存上的视图，由 GC 负责还。
  // 后面还要再调 wasm，攥着旧视图不放就会读到下一块分配的内容。
  return decode(frame.slice());
}

// 1) 空入参：走边界自己的分支
const empty = run(new Uint8Array(0));
expect(empty.status, ST.EMPTY_INPUT, '空输入的 status');
expect(empty.message, 'EMPTY_INPUT 0', '空输入的 message');

// 2) 非 xlsx：走内核 Error::NotXlsx，message 必须是内核 Display 文本
const csv = new TextEncoder().encode('id,name\n1,x\n');
const notXlsx = run(csv);
expect(notXlsx.status, ST.NOT_XLSX, 'CSV 输入的 status');
expect(notXlsx.message, 'NOT_XLSX', 'CSV 输入的 message');
expect(notXlsx.xlsx.length, 0, '非 xlsx 分支不该带产出包');

// 3) 真样张：内核在 wasm 里跑完全程
const input = fixture();
expectTrue(input.length > 500, `样张只有 ${input.length} 字节，zip 大概拼坏了`);
const out = run(input);
expect(out.status, ST.OK, `样张的 status（message=${JSON.stringify(out.message)}）`);
expect(out.sheets, 1, '扫过的工作表数');
expect(out.locked, 1, '被锁成文本的单元格数——为 0 说明 wasm 里判据没命中');
expect(out.images, 0, '无嵌图样张的图片数');
expect(out.converted, 0, 'xlsx 样张不应报 converted');
expect(out.truncated, 0, 'truncated');
expect(out.changes.length, 1, '明细条数');
expect(out.changes[0].sheet, '订单明细', '明细表名（rels 映射）');
expect(out.changes[0].cell, 'A2', '明细坐标');
expect(out.changes[0].value, '1234567890123456', '明细原值');
expect(out.changes[0].reason, 'LONG_DIGITS', '命中判据');
// 产出比输入小是正常的：样张是 STORE 法拼的（不压缩），内核写包走 deflate。
// 「产出是不是一个真能被再次打开的包」不靠体积猜，靠下面第 4 个场景去证。
expectTrue(out.xlsx.length > 500, `产出包 ${out.xlsx.length} 字节，不像一个完整包`);
expect(out.xlsx[0], 0x50, '产出包首字节（应为 PK）');
expect(out.xlsx[1], 0x4b, '产出包次字节（应为 PK）');

// 4) 幂等：修好的包再跑一次应当「零改动 + 原样返回」，这条同时验 wasm 里的 zip 写入
const again = run(out.xlsx);
expect(again.status, ST.OK, `二次修复 status（message=${JSON.stringify(again.message)}）`);
expect(again.locked, 0, '二次修复不应再锁任何格子');
expect(again.images, 0, '二次修复不应再有图片改动');
expect(again.converted, 0, '二次修复不应报 converted');
expect(again.changes.length, 0, '二次修复不应有明细');
expectTrue(again.xlsx.length === out.xlsx.length && again.xlsx.every((b, i) => b === out.xlsx[i]),
  `二次修复的干净输入被改写了：${again.xlsx.length} vs ${out.xlsx.length} 字节`);

// 5) 格内嵌图样张：图片函数路在 wasm 里命中，抬成浮动图片，并报清张数
const imageInput = zipStore(IMAGE_PARTS);
const imageOut = run(imageInput);
expect(imageOut.status, ST.OK, `图片样张的 status（message=${JSON.stringify(imageOut.message)}）`);
expect(imageOut.sheets, 1, '图片样张的工作表数');
expect(imageOut.locked, 0, '图片样张不应锁文本');
expect(imageOut.images, 1, '被抬成浮动图片的格内嵌图数——为 0 说明图片路没命中');
expect(imageOut.converted, 0, 'xlsx 图片样张不应报 converted');
expect(imageOut.changes.length, 1, '图片样张明细条数');
expect(imageOut.changes[0].sheet, '订单明细', '图片样张明细表名');
expect(imageOut.changes[0].cell, 'A1', '图片样张明细坐标');
expect(imageOut.changes[0].value, '_xlfn.DISPIMG("ID_CARD",1)', '图片样张明细原值');
expect(imageOut.changes[0].reason, 'CELL_IMAGE_DISPIMG', '图片样张命中判据');
expect(imageOut.xlsx[0], 0x50, '图片样张产出包首字节');
expect(imageOut.xlsx[1], 0x4b, '图片样张产出包次字节');

// 6) 图片样张幂等：再跑一次零改动、原样返回
const imageAgain = run(imageOut.xlsx);
expect(imageAgain.status, ST.OK, `图片样张二次修复 status（message=${JSON.stringify(imageAgain.message)}）`);
expect(imageAgain.locked, 0, '图片样张二次修复不应锁文本');
expect(imageAgain.images, 0, '图片样张二次修复不应再抬图片');
expect(imageAgain.converted, 0, '图片样张二次修复不应报 converted');
expect(imageAgain.changes.length, 0, '图片样张二次修复不应有明细');
expectTrue(imageAgain.xlsx.length === imageOut.xlsx.length && imageAgain.xlsx.every((b, i) => b === imageOut.xlsx[i]),
  `图片样张二次修复的干净输入被改写了：${imageAgain.xlsx.length} vs ${imageOut.xlsx.length} 字节`);

// 7) 老 .xls（OLE2 + BIFF8）整份转 .xlsx：样张与 tests/legacy_xls.rs 同一份
const legacyPath = resolve(HERE, '../../sheet-rescue/tests/fixtures/legacy-wps.xls');
let legacyInput;
try {
  legacyInput = readFileSync(legacyPath);
} catch {
  fail(`读不到老 .xls 样张：${legacyPath}`);
}
const legacyOut = run(legacyInput);
expect(legacyOut.status, ST.OK, `老 xls 样张的 status（message=${JSON.stringify(legacyOut.message)}）`);
expect(legacyOut.sheets, 2, '老 xls 样张的工作表数');
expect(legacyOut.locked, 0, '老 xls 转换不应锁文本');
expect(legacyOut.images, 2, '老 xls 样张的摆图张数');
expect(legacyOut.converted, 1, '老 xls 样张应报 converted');
expect(legacyOut.truncated, 0, '老 xls 样张的 truncated');
expect(legacyOut.changes.length, 0, '老 xls 转换不应有明细');
expect(legacyOut.xlsx[0], 0x50, '老 xls 产出包首字节');
expect(legacyOut.xlsx[1], 0x4b, '老 xls 产出包次字节');

// 8) 老 xls 转出的 .xlsx 再跑一次：converted=0、零改动、原样返回
const legacyAgain = run(legacyOut.xlsx);
expect(legacyAgain.status, ST.OK, `老 xls 产出包二次核验 status（message=${JSON.stringify(legacyAgain.message)}）`);
expect(legacyAgain.locked, 0, '老 xls 产出包二次核验不应锁文本');
expect(legacyAgain.images, 0, '老 xls 产出包二次核验不应再有图片改动');
expect(legacyAgain.converted, 0, '老 xls 产出包二次核验不应再报 converted');
expect(legacyAgain.changes.length, 0, '老 xls 产出包二次核验不应有明细');
expectTrue(legacyAgain.xlsx.length === legacyOut.xlsx.length && legacyAgain.xlsx.every((b, i) => b === legacyOut.xlsx[i]),
  `老 xls 产出包二次核验被改写了：${legacyAgain.xlsx.length} vs ${legacyOut.xlsx.length} 字节`);

console.log(`PASS ${checks} assertions — artifact ${(wasmBytes.length / 1024).toFixed(1)} KB, ` +
  `fixture ${(input.length / 1024).toFixed(1)} KB -> fixed ${(out.xlsx.length / 1024).toFixed(1)} KB, ` +
  `image ${(imageInput.length / 1024).toFixed(1)} KB -> fixed ${(imageOut.xlsx.length / 1024).toFixed(1)} KB, ` +
  `legacy ${(legacyInput.length / 1024).toFixed(1)} KB -> fixed ${(legacyOut.xlsx.length / 1024).toFixed(1)} KB`);
