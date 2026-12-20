// 拿 CI 编出的**真 wasm 产物**验一遍 ABI：实例化 → 核对导出 → 喂三种输入 → 逐字段解帧。
//
// 为什么要有这个文件：`cargo build --target wasm32-unknown-unknown` 只证明能编译，
// 不证明页面能加载它。会漏的三类问题都在这里挡：
//   1) 产物带了页面给不了的 import（比如不小心引入了 wasi 依赖）；
//   2) `#[no_mangle]` 的名字或参数与页面约定不符，JS 侧调到一个 undefined 上；
//   3) 帧的字节布局与 lib.rs 文档写的不一致——错位后页面列的是「另一个单元格」。
// 内核逻辑本身不在这里验，那是 crates/sheet-rescue 的 CI 测试（那边有 calamine 回读）。
//
// 用法：node crates/sheet-rescue-wasm/tools/verify-wasm.mjs [wasm 路径]
//       node crates/sheet-rescue-wasm/tools/verify-wasm.mjs --dump-fixture /tmp/f.xlsx
// 后者只把内嵌样张写出去，供本机（零编译铁律下）用 unzip -t 先验样张本身是合法 zip。

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_WASM = resolve(HERE, '../target/wasm32-unknown-unknown/release/sheet_rescue_wasm.wasm');
const ABI = 1;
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
  for (const { name, text } of parts) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(text);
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

const dumpAt = process.argv.indexOf('--dump-fixture');
if (dumpAt >= 0) {
  const target = process.argv[dumpAt + 1] ?? fail('--dump-fixture 需要一个路径');
  writeFileSync(target, fixture());
  console.log(`fixture written: ${target}`);
  process.exit(0);
}

const wasmPath = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : DEFAULT_WASM;
let wasmBytes;
try {
  wasmBytes = readFileSync(wasmPath);
} catch {
  fail(`找不到 wasm 产物：${wasmPath}（先跑 cargo build --release --target wasm32-unknown-unknown）`);
}
console.log(`artifact ${wasmPath} ${wasmBytes.length} bytes`);
expectTrue(wasmBytes.length > 10_000, `产物小到不像话（${wasmBytes.length} 字节），八成是编错目标或空文件`);
// 页面每次打开都要拉它，超过这个体积就先想想要不要 -C opt-level=z 或 wasm-opt。
expectTrue(wasmBytes.length < 3_000_000, `产物 ${wasmBytes.length} 字节，超了 3 MB 的页面预算`);

const module = new WebAssembly.Module(wasmBytes);

// 页面是纯浏览器 Worker，给不出任何 host function：有 import 就是这条链在 wasm 里断了。
const imports = WebAssembly.Module.imports(module);
if (imports.length > 0) {
  fail(`产物需要 ${imports.length} 个 host import，页面无法提供：\n` +
    imports.map((i) => `  ${i.module}.${i.name} (${i.kind})`).join('\n'));
}
const exportsSeen = WebAssembly.Module.exports(module);
for (const name of ['sr_abi_version', 'sr_alloc', 'sr_free', 'sr_rescue', 'sr_frame_len', 'sr_frame_ptr', 'sr_frame_free', 'memory']) {
  const hit = exportsSeen.find((e) => e.name === name);
  expectTrue(hit, `缺少导出 ${name}（实际导出：${exportsSeen.map((e) => e.name).join(', ')}）`);
  expect(hit.kind, name === 'memory' ? 'memory' : 'function', `${name} 的导出种类`);
}

const instance = new WebAssembly.Instance(module, {});
const ex = instance.exports;
expect(ex.sr_alloc.length, 1, 'sr_alloc 参数个数');
expect(ex.sr_rescue.length, 2, 'sr_rescue 参数个数');
expect(ex.sr_abi_version(), ABI, 'sr_abi_version');

const decoder = new TextDecoder('utf-8');

function decode(handle) {
  const len = ex.sr_frame_len(handle);
  expectTrue(len > 0, `handle ${handle} 的帧长度为 0，说明帧没存进去`);
  // 拷一份：后面还会再调 wasm，线性内存一旦增长，旧 view 会失效。
  const bytes = new Uint8Array(ex.memory.buffer, ex.sr_frame_ptr(handle), len).slice();
  const view = new DataView(bytes.buffer);
  const state = { bytes, at: 0 };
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
  return { status, message, sheets, locked, truncated, changes, xlsx };
}

function run(bytes) {
  const ptr = ex.sr_alloc(bytes.length);
  expectTrue(ptr !== 0 || bytes.length === 0, 'sr_alloc 返回空指针');
  new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
  const handle = ex.sr_rescue(ptr, bytes.length);
  ex.sr_free(ptr, bytes.length);
  expectTrue(handle !== 0, 'sr_rescue 返回 0 号 handle');
  const frame = decode(handle);
  const before = ex.memory.buffer;
  ex.sr_frame_free(handle);
  expect(ex.sr_frame_len(handle), 0, `帧释放后 handle ${handle} 仍能读到长度，内存还不了`);
  expectTrue(ex.memory.buffer === before || ex.memory.buffer.byteLength <= before.byteLength,
    'sr_frame_free 之后内存反而涨了');
  return frame;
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
expect(out.truncated, 0, 'truncated');
expect(out.changes.length, 1, '明细条数');
expect(out.changes[0].sheet, '订单明细', '明细表名（rels 映射）');
expect(out.changes[0].cell, 'A2', '明细坐标');
expect(out.changes[0].value, '1234567890123456', '明细原值');
expect(out.changes[0].reason, 'LONG_DIGITS', '命中判据');
expectTrue(out.xlsx.length > input.length - 100 && out.xlsx.length < input.length * 4,
  `产出包 ${out.xlsx.length} 字节，与输入 ${input.length} 字节不成比例`);
expect(out.xlsx[0], 0x50, '产出包首字节（应为 PK）');
expect(out.xlsx[1], 0x4b, '产出包次字节（应为 PK）');

// 4) 幂等：修好的包再跑一次应当「零改动 + 原样返回」，这条同时验 wasm 里的 zip 写入
const again = run(out.xlsx);
expect(again.status, ST.OK, `二次修复 status（message=${JSON.stringify(again.message)}）`);
expect(again.locked, 0, '二次修复不应再锁任何格子');
expect(again.changes.length, 0, '二次修复不应有明细');
expectTrue(again.xlsx.length === out.xlsx.length && again.xlsx.every((b, i) => b === out.xlsx[i]),
  `二次修复的干净输入被改写了：${again.xlsx.length} vs ${out.xlsx.length} 字节`);

console.log(`PASS ${checks} assertions — artifact ${(wasmBytes.length / 1024).toFixed(1)} KB, ` +
  `fixture ${(input.length / 1024).toFixed(1)} KB -> fixed ${(out.xlsx.length / 1024).toFixed(1)} KB`);
