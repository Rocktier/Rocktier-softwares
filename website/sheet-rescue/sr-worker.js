/* Sheet Rescue 的处理腿：把内核跑在 Worker 里，主线程只负责画界面。
 *
 * 这是模块 Worker（import 那份 wasm-bindgen 胶水），所以页面里必须
 * `new Worker(url, { type: 'module' })`。Chrome 80 / Safari 15 / Firefox 114 起支持，
 * 老浏览器由页面侧接 error 事件提示升级，不做降级重跑（几十 MB 的文件压主线程不值得）。
 *
 * 帧布局与 crates/sheet-rescue-wasm/src/lib.rs 顶部文档一一对应，全部小端：
 *   u32 abi | u32 status | str message | u32 sheets | u32 locked | u32 images | u32 converted |
 *   u32 truncated | u32 change_count | (str sheet, str cell, str value, str reason)* |
 *   u32 xlsx_len | xlsx
 * str = u32 字节长度 + 原样 UTF-8（内核不做任何转义）。
 * 读完必须正好消耗整帧，多一字节就当场报错，宁可提示「版本对不上」也不给用户看错位的格子。
 */

const ABI = 3;

function post(msg) {
  self.postMessage(msg);
}

let coreReady = null;

// 内核只装载一次，同一页面里连着修多个文件不必重新实例化。
function loadCore() {
  if (!coreReady) {
    coreReady = (async () => {
      const mod = await import('./wasm/sheet_rescue_wasm.js');
      await mod.default();
      const abi = mod.sr_abi_version();
      if (abi !== ABI) {
        throw new Error('页面 expecting ABI ' + ABI + '，内核给的是 ' + abi);
      }
      return mod;
    })();
    coreReady.catch(() => { coreReady = null; });
  }
  return coreReady;
}

function decodeFrame(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  let at = 0;
  const u32 = () => {
    const v = view.getUint32(at, true);
    at += 4;
    return v;
  };
  const str = () => {
    const n = u32();
    const s = decoder.decode(bytes.subarray(at, at + n));
    at += n;
    return s;
  };

  const abi = u32();
  if (abi !== ABI) throw new Error('帧头 ABI 不符：' + abi);
  const status = u32();
  const message = str();
  const sheets = u32();
  const locked = u32();
  const images = u32();
  const converted = u32();
  const truncated = u32();
  const count = u32();
  const changes = [];
  for (let i = 0; i < count; i += 1) {
    changes.push({ sheet: str(), cell: str(), value: str(), reason: str() });
  }
  const xlsxLen = u32();
  const xlsx = bytes.subarray(at, at + xlsxLen);
  at += xlsxLen;
  if (at !== bytes.length) {
    throw new Error('帧没读完：消耗 ' + at + ' 字节，帧长 ' + bytes.length + ' 字节');
  }
  return { status, message, sheets, locked, images, converted: converted === 1, truncated: truncated === 1, changes, xlsx };
}

/* ── 修复结果的轻量预览：只读首张表前几行 + 第一张嵌图 ─────────────
 * 文件始终在本地浏览器里解析，不上传。DecompressionStream 不可用的老浏览器
 * 直接返回 null，页面回退到改动明细，不影响修复与下载。 */
const PREVIEW_ROWS = 8;
const PREVIEW_COLS = 6;
const PREVIEW_IMAGE_MAX = 2 * 1024 * 1024;

function xmlDecode(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, e) {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    if (e.charAt(0) === '#') {
      const code = e.charAt(1) === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch (err) { return m; }
    }
    return m;
  });
}

function joinText(fragment) {
  const parts = [];
  const re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m;
  while ((m = re.exec(fragment))) parts.push(xmlDecode(m[1]));
  if (!parts.length) return xmlDecode(fragment.replace(/<[^>]*>/g, ''));
  return parts.join('');
}

function colIndex(letters) {
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return n - 1;
}

function colLetters(index) {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function resolvePath(basePath, target) {
  if (!target) return '';
  if (target.charAt(0) === '/') return target.slice(1);
  const base = basePath ? basePath.split('/') : [];
  base.pop();
  const parts = base.concat(target.split('/'));
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function attrOf(tag, name) {
  const m = new RegExp('\\b' + name + '="([^"]*)"').exec(tag);
  return m ? xmlDecode(m[1]) : '';
}

function readZipEntries(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no zip eocd');
  const count = dv.getUint16(eocd + 10, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  const entries = new Map();
  let p = cdOffset;
  const decoder = new TextDecoder('utf-8');
  for (let i = 0; i < count && p + 46 <= bytes.length; i += 1) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const elen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nlen));
    entries.set(name, { method: method, csize: csize, off: off });
    p += 46 + nlen + elen + clen;
  }
  return { bytes: bytes, dv: dv, entries: entries };
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') throw new Error('no DecompressionStream');
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function zipEntry(zip, name) {
  const e = zip.entries.get(name);
  if (!e) return null;
  if (zip.dv.getUint32(e.off, true) !== 0x04034b50) throw new Error('bad local header');
  const nlen = zip.dv.getUint16(e.off + 26, true);
  const elen = zip.dv.getUint16(e.off + 28, true);
  const start = e.off + 30 + nlen + elen;
  const raw = zip.bytes.subarray(start, start + e.csize);
  if (e.method === 0) return raw.slice();
  if (e.method === 8) return await inflateRaw(raw);
  throw new Error('unsupported zip method');
}

function parseSheetPreview(xml, shared) {
  const rows = [];
  let maxCol = 0;
  const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
  let rm;
  while ((rm = rowRe.exec(xml))) {
    const rAttr = /\br="(\d+)"/.exec(rm[1]);
    const rowNum = rAttr ? Number(rAttr[1]) : rows.length + 1;
    const cells = {};
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let cm;
    while ((cm = cellRe.exec(rm[2]))) {
      const attrs = cm[1] || '';
      const inner = cm[2] || '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs);
      if (!ref) continue;
      const col = colIndex(ref[1]);
      const t = (/\bt="([^"]*)"/.exec(attrs) || [])[1] || '';
      let val = '';
      if (t === 'inlineStr') {
        const isM = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner);
        val = isM ? joinText(isM[1]) : '';
      } else {
        const vM = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
        const raw = vM ? xmlDecode(vM[1]) : '';
        if (t === 's') val = shared[Number(raw)] || '';
        else if (t === 'b') val = raw === '1' ? 'TRUE' : 'FALSE';
        else val = raw;
      }
      if (val !== '') {
        if (col > maxCol) maxCol = col;
        cells[col] = val;
      }
    }
    rows.push({ num: rowNum, cells: cells });
  }
  rows.sort(function (a, b) { return a.num - b.num; });
  const shown = rows.slice(0, PREVIEW_ROWS);
  const cols = Math.min(maxCol + 1, PREVIEW_COLS);
  const out = shown.map(function (r) {
    const arr = [];
    for (let c = 0; c < cols; c += 1) arr.push(r.cells[c] || '');
    return arr;
  });
  return {
    rows: out,
    rowNums: shown.map(function (r) { return r.num; }),
    truncated: rows.length > PREVIEW_ROWS,
  };
}

async function buildPreview(xlsx) {
  if (!xlsx || typeof DecompressionStream === 'undefined') return null;
  if (xlsx.length > 40 * 1024 * 1024) return null;
  const zip = readZipEntries(xlsx);
  const decoder = new TextDecoder('utf-8');

  let sheetPath = '';
  let sheetName = '';
  const wbBytes = await zipEntry(zip, 'xl/workbook.xml');
  if (wbBytes) {
    const wbXml = decoder.decode(wbBytes);
    const sheetTag = /<sheet\b[^>]*\/?>/.exec(wbXml);
    if (sheetTag) {
      sheetName = attrOf(sheetTag[0], 'name');
      const rid = attrOf(sheetTag[0], 'r:id');
      const relBytes = await zipEntry(zip, 'xl/_rels/workbook.xml.rels');
      if (rid && relBytes) {
        const relXml = decoder.decode(relBytes);
        const relRe = /<Relationship\b[^>]*\/?>/g;
        let m;
        while ((m = relRe.exec(relXml))) {
          if (attrOf(m[0], 'Id') === rid) {
            sheetPath = resolvePath('xl/workbook.xml', attrOf(m[0], 'Target'));
            break;
          }
        }
      }
    }
  }
  if (!sheetPath) {
    for (const name of zip.entries.keys()) {
      if (/^xl\/worksheets\/[^/]+\.xml$/.test(name)) { sheetPath = name; break; }
    }
  }
  if (!sheetPath) return null;

  const shared = [];
  const ssBytes = await zipEntry(zip, 'xl/sharedStrings.xml');
  if (ssBytes) {
    const ssXml = decoder.decode(ssBytes);
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(ssXml))) shared.push(joinText(m[1]));
  }

  const sheetBytes = await zipEntry(zip, sheetPath);
  if (!sheetBytes) return null;
  const parsed = parseSheetPreview(decoder.decode(sheetBytes), shared);

  const images = [];
  try {
    const sheetRelsPath = sheetPath.replace(/([^/]+)$/, '_rels/$1.rels');
    const sheetRelBytes = await zipEntry(zip, sheetRelsPath);
    let drawingPath = '';
    if (sheetRelBytes) {
      const relXml = decoder.decode(sheetRelBytes);
      const relRe = /<Relationship\b[^>]*\/?>/g;
      let m;
      while ((m = relRe.exec(relXml))) {
        if (/\/drawing$/.test(attrOf(m[0], 'Type'))) {
          drawingPath = resolvePath(sheetPath, attrOf(m[0], 'Target'));
          break;
        }
      }
    }
    if (drawingPath) {
      const drawBytes = await zipEntry(zip, drawingPath);
      if (drawBytes) {
        const drawXml = decoder.decode(drawBytes);
        const drawRelsPath = drawingPath.replace(/([^/]+)$/, '_rels/$1.rels');
        const drawRelBytes = await zipEntry(zip, drawRelsPath);
        const mediaByRid = {};
        if (drawRelBytes) {
          const relXml = decoder.decode(drawRelBytes);
          const relRe = /<Relationship\b[^>]*\/?>/g;
          let rm;
          while ((rm = relRe.exec(relXml))) {
            mediaByRid[attrOf(rm[0], 'Id')] = resolvePath(drawingPath, attrOf(rm[0], 'Target'));
          }
        }
        const anchorRe = /<(?:[A-Za-z0-9]+:)?(?:twoCellAnchor|oneCellAnchor)\b[\s\S]*?<\/(?:[A-Za-z0-9]+:)?(?:twoCellAnchor|oneCellAnchor)>/g;
        const cache = {};
        let totalBytes = 0;
        let am;
        while ((am = anchorRe.exec(drawXml)) && images.length < 6) {
          const colM = /<(?:[A-Za-z0-9]+:)?col>\s*(\d+)\s*<\/(?:[A-Za-z0-9]+:)?col>/.exec(am[0]);
          const rowM = /<(?:[A-Za-z0-9]+:)?row>\s*(\d+)\s*<\/(?:[A-Za-z0-9]+:)?row>/.exec(am[0]);
          const blipM = /\br:embed="([^"]+)"/.exec(am[0]);
          if (!colM || !rowM || !blipM) continue;
          const imgPath = mediaByRid[blipM[1]];
          if (!imgPath) continue;
          let imgBytes = cache[imgPath];
          if (imgBytes === undefined) {
            imgBytes = await zipEntry(zip, imgPath);
            cache[imgPath] = imgBytes || null;
          }
          if (!imgBytes || totalBytes + imgBytes.length > PREVIEW_IMAGE_MAX * 2) continue;
          totalBytes += imgBytes.length;
          const ext = (imgPath.split('.').pop() || '').toLowerCase();
          const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[ext] || 'image/png';
          images.push({
            cell: colLetters(Number(colM[1])) + (Number(rowM[1]) + 1),
            row: Number(rowM[1]),
            col: Number(colM[1]),
            mime: mime,
            data: imgBytes,
          });
        }
      }
    }
  } catch (err) {
    /* 图片预览失败不影响表格预览 */
  }

  if (!parsed.rows.length && !images.length) return null;
  return {
    sheet: sheetName || '首张工作表',
    rows: parsed.rows,
    rowNums: parsed.rowNums,
    truncated: parsed.truncated,
    images: images,
  };
}

self.onmessage = async (evt) => {
  const data = evt.data || {};
  if (data.type !== 'repair') return;

  try {
    post({ type: 'stage', stage: 'core' });
    const core = await loadCore();

    post({ type: 'stage', stage: 'repair' });
    const frame = core.sr_rescue(new Uint8Array(data.buffer));

    post({ type: 'stage', stage: 'decode' });
    const out = decodeFrame(frame);
    let preview = null;
    try {
      preview = await buildPreview(out.xlsx);
    } catch (err) {
      preview = null;
    }
    post({
      type: 'done',
      status: out.status,
      message: out.message,
      sheets: out.sheets,
      locked: out.locked,
      images: out.images,
      converted: out.converted,
      truncated: out.truncated,
      changes: out.changes,
      preview: preview,
      xlsx: out.xlsx,
      inputSize: data.size,
      outputSize: out.xlsx.length,
    });
  } catch (err) {
    post({ type: 'error', message: (err && err.message) || String(err) });
  }
};

post({ type: 'hello' });
