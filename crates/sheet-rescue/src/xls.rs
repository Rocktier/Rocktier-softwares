//! 老 `.xls`（OLE2 复合文档 + BIFF8）整份转成标准 `.xlsx`。
//!
//! 目标不是完整复刻旧格式，而是把国内常见办公软件导出的报价单/清单类
//! 工作簿搬进 `.xlsx`：单元格文本与数值、行列尺寸、合并格、常见字体/
//! 边框/填充/数字格式、以及按原位置锚定的图片。公式只带缓存结果，图表、
//! 宏、透视表等复杂对象不搬。

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::io::{Cursor, Write};

use zip::write::{FileOptions, ZipWriter};
use zip::CompressionMethod;

use crate::{Error, Output, Report};

const CFB_MAGIC: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
const END: u32 = 0xFFFF_FFFE;
const FREE: u32 = 0xFFFF_FFFF;

const DRAWING_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";
const IMAGE_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const DRAWING_CONTENT_TYPE: &str = "application/vnd.openxmlformats-officedocument.drawing+xml";
const PNG_SIG: &[u8] = b"\x89PNG\r\n\x1a\n";

pub(crate) fn is_xls(input: &[u8]) -> bool {
    input.starts_with(&CFB_MAGIC)
}

pub(crate) fn convert(input: &[u8]) -> Result<Output, Error> {
    let workbook_stream = extract_workbook(input)?;
    let workbook = parse_workbook(&workbook_stream)?;
    let images = workbook.sheets.iter().map(|sheet| sheet.pictures.len()).sum();
    let sheets = workbook.sheets.len();
    let bytes = write_xlsx(&workbook)?;
    Ok(Output {
        bytes,
        report: Report {
            sheets,
            locked: 0,
            images,
            converted: true,
            reasons: Vec::new(),
            changes: Vec::new(),
            truncated: false,
        },
    })
}

fn malformed(message: impl Into<String>) -> Error {
    let message: String = message.into();
    Error::Malformed(format!("XLS: {message}"))
}

fn u16_at(data: &[u8], at: usize) -> Option<u16> {
    let end = at.checked_add(2)?;
    let bytes = data.get(at..end)?;
    Some(u16::from_le_bytes([bytes[0], bytes[1]]))
}

fn u32_at(data: &[u8], at: usize) -> Option<u32> {
    let end = at.checked_add(4)?;
    let bytes = data.get(at..end)?;
    Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn u64_at(data: &[u8], at: usize) -> Option<u64> {
    let end = at.checked_add(8)?;
    let bytes = data.get(at..end)?;
    Some(u64::from_le_bytes([
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
    ]))
}

fn sector<'a>(data: &'a [u8], sid: u32, size: usize) -> Result<&'a [u8], Error> {
    let start = (sid as usize)
        .checked_add(1)
        .and_then(|v| v.checked_mul(size))
        .ok_or_else(|| malformed("OLE2 扇区偏移溢出"))?;
    let end = start
        .checked_add(size)
        .ok_or_else(|| malformed("OLE2 扇区偏移溢出"))?;
    data.get(start..end).ok_or_else(|| malformed("文件被截断"))
}

fn chain(start: u32, table: &[u32], cap: usize) -> Result<Vec<u32>, Error> {
    if start == END || start == FREE {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    let mut seen: HashSet<u32> = HashSet::new();
    let mut cur = start;
    while cur != END && cur != FREE {
        if out.len() >= cap || !seen.insert(cur) {
            return Err(malformed("OLE2 扇区链成环或过长"));
        }
        let idx = cur as usize;
        if idx >= table.len() {
            return Err(malformed("OLE2 扇区链越界"));
        }
        out.push(cur);
        cur = table[idx];
    }
    Ok(out)
}

struct DirEntry {
    name: String,
    kind: u8,
    start: u32,
    size: u64,
}

fn extract_workbook(input: &[u8]) -> Result<Vec<u8>, Error> {
    if input.len() < 512 {
        return Err(malformed("文件不完整，缺少 OLE2 头"));
    }
    let sec_shift = u16_at(input, 30).ok_or_else(|| malformed("OLE2 头损坏"))? as u32;
    let mini_shift = u16_at(input, 32).ok_or_else(|| malformed("OLE2 头损坏"))? as u32;
    if !(7..=16).contains(&sec_shift) || !(2..=sec_shift).contains(&mini_shift) {
        return Err(malformed("OLE2 扇区参数异常"));
    }
    let sec_size = 1usize << sec_shift;
    let mini_size = 1usize << mini_shift;
    let num_fat = u32_at(input, 44).ok_or_else(|| malformed("OLE2 头损坏"))?;
    let first_dir = u32_at(input, 48).ok_or_else(|| malformed("OLE2 头损坏"))?;
    let cutoff = u32_at(input, 56).ok_or_else(|| malformed("OLE2 头损坏"))?;
    let first_mini_fat = u32_at(input, 60).ok_or_else(|| malformed("OLE2 头损坏"))?;
    let first_difat = u32_at(input, 68).ok_or_else(|| malformed("OLE2 头损坏"))?;
    let num_difat = u32_at(input, 72).ok_or_else(|| malformed("OLE2 头损坏"))?;
    if num_fat == 0 || num_fat > 1_000_000 || num_difat > 1_000_000 {
        return Err(malformed("OLE2 扇区表参数异常"));
    }

    let mut difat: Vec<u32> = Vec::new();
    for i in 0..109usize {
        let value = u32_at(input, 76 + i * 4).ok_or_else(|| malformed("OLE2 头损坏"))?;
        if value != FREE && value != END {
            difat.push(value);
        }
    }
    let per_sector = sec_size / 4;
    let mut next_difat = first_difat;
    for _ in 0..num_difat {
        if next_difat == END || next_difat == FREE {
            break;
        }
        let block = sector(input, next_difat, sec_size)?;
        let mut last = END;
        for i in 0..per_sector {
            let value = u32_at(block, i * 4).ok_or_else(|| malformed("DIFAT 损坏"))?;
            if i + 1 == per_sector {
                last = value;
            } else if value != FREE && value != END {
                difat.push(value);
            }
        }
        next_difat = last;
        if difat.len() > 1_000_000 {
            return Err(malformed("DIFAT 项过多"));
        }
    }

    let wanted_fat = num_fat as usize;
    let fat_sids: Vec<u32> = difat.into_iter().take(wanted_fat).collect();
    if fat_sids.len() < wanted_fat {
        return Err(malformed("OLE2 FAT 扇区不足"));
    }
    let mut fat: Vec<u32> = Vec::with_capacity(fat_sids.len().saturating_mul(per_sector));
    for sid in fat_sids {
        let block = sector(input, sid, sec_size)?;
        for i in 0..per_sector {
            fat.push(u32_at(block, i * 4).ok_or_else(|| malformed("FAT 损坏"))?);
        }
    }

    let dir_chain = chain(first_dir, &fat, fat.len())?;
    if dir_chain.is_empty() {
        return Err(malformed("找不到 OLE2 目录"));
    }
    let mut dir_bytes: Vec<u8> = Vec::new();
    for sid in dir_chain {
        dir_bytes.extend_from_slice(sector(input, sid, sec_size)?);
    }
    let mut entries: Vec<DirEntry> = Vec::new();
    for chunk in dir_bytes.chunks_exact(128) {
        let name_len = u16_at(chunk, 64).unwrap_or(0) as usize;
        let raw_name_len = name_len.saturating_sub(2);
        let name = if name_len >= 2 && name_len <= 64 && raw_name_len % 2 == 0 {
            let mut units = Vec::with_capacity(raw_name_len / 2);
            let mut at = 0;
            while at + 1 < raw_name_len {
                units.push(u16::from_le_bytes([chunk[at], chunk[at + 1]]));
                at += 2;
            }
            String::from_utf16_lossy(&units)
        } else {
            String::new()
        };
        let kind = chunk[66];
        let start = u32_at(chunk, 116).unwrap_or(END);
        let size = u64_at(chunk, 120).unwrap_or(0);
        entries.push(DirEntry {
            name,
            kind,
            start,
            size,
        });
    }
    let root = entries.iter().find(|entry| entry.kind == 5);
    let target = entries.iter().find(|entry| {
        entry.kind == 2
            && (entry.name.eq_ignore_ascii_case("Workbook")
                || entry.name.eq_ignore_ascii_case("Book"))
    });
    let Some(target) = target else {
        return Err(Error::NotXlsx);
    };
    let size = usize::try_from(target.size).map_err(|_| malformed("Workbook 流过大"))?;
    if size == 0 {
        return Err(malformed("Workbook 流为空"));
    }
    if target.size > input.len() as u64 {
        return Err(malformed("Workbook 流长度超过文件大小"));
    }

    if target.size < cutoff as u64 {
        let Some(root) = root else {
            return Err(malformed("缺少 OLE2 根目录项"));
        };
        let root_size =
            usize::try_from(root.size).map_err(|_| malformed("OLE2 小流过大"))?;
        let root_chain = chain(root.start, &fat, fat.len())?;
        let mut mini_stream: Vec<u8> = Vec::new();
        for sid in root_chain {
            mini_stream.extend_from_slice(sector(input, sid, sec_size)?);
        }
        if mini_stream.len() < root_size {
            return Err(malformed("OLE2 小流被截断"));
        }
        mini_stream.truncate(root_size);
        let mini_fat_chain = chain(first_mini_fat, &fat, fat.len())?;
        let mut mini_fat: Vec<u32> = Vec::new();
        for sid in mini_fat_chain {
            let block = sector(input, sid, sec_size)?;
            for i in 0..per_sector {
                mini_fat.push(u32_at(block, i * 4).ok_or_else(|| malformed("MiniFAT 损坏"))?);
            }
        }
        let data_chain = chain(target.start, &mini_fat, mini_fat.len())?;
        let mut out: Vec<u8> = Vec::with_capacity(size);
        for sid in data_chain {
            let start = (sid as usize)
                .checked_mul(mini_size)
                .ok_or_else(|| malformed("OLE2 小流偏移溢出"))?;
            let end = start
                .checked_add(mini_size)
                .ok_or_else(|| malformed("OLE2 小流偏移溢出"))?;
            let block = mini_stream
                .get(start..end)
                .ok_or_else(|| malformed("OLE2 小流被截断"))?;
            out.extend_from_slice(block);
            if out.len() >= size {
                break;
            }
        }
        if out.len() < size {
            return Err(malformed("Workbook 流被截断"));
        }
        out.truncate(size);
        return Ok(out);
    }

    let data_chain = chain(target.start, &fat, fat.len())?;
    let mut out: Vec<u8> = Vec::with_capacity(size.min(data_chain.len() * sec_size));
    for sid in data_chain {
        out.extend_from_slice(sector(input, sid, sec_size)?);
        if out.len() >= size {
            break;
        }
    }
    if out.len() < size {
        return Err(malformed("Workbook 流被截断"));
    }
    out.truncate(size);
    Ok(out)
}

#[derive(Clone)]
struct Boundsheet {
    name: String,
    offset: usize,
    state: u8,
}

#[derive(Clone)]
struct BiffFont {
    height: u16,
    flags: u16,
    color: u16,
    weight: u16,
    underline: u8,
    name: String,
}

#[derive(Clone)]
struct BiffXf {
    font: u16,
    format: u16,
    locked: bool,
    hidden: bool,
    hor: u8,
    wrap: bool,
    vert: u8,
    rotation: u8,
    indent: u8,
    shrink: bool,
    text_dir: u8,
    border_left: u8,
    border_right: u8,
    border_top: u8,
    border_bottom: u8,
    color_left: u8,
    color_right: u8,
    color_top: u8,
    color_bottom: u8,
    diag_down: bool,
    diag_up: bool,
    diag_color: u8,
    diag_style: u8,
    fill_pattern: u8,
    fill_fg: u8,
    fill_bg: u8,
}

struct Global {
    fonts: Vec<Option<BiffFont>>,
    xfs: Vec<BiffXf>,
    formats: BTreeMap<u16, String>,
    palette: [[u8; 3]; 56],
}

#[derive(Clone)]
struct Blip {
    ext: &'static str,
    bytes: Vec<u8>,
}

#[derive(Clone)]
enum CellValue {
    Number(f64),
    Text(String),
    Bool(bool),
    Error(&'static str),
    Blank,
}

#[derive(Clone)]
struct Cell {
    value: CellValue,
    xf: u16,
}

#[derive(Clone)]
struct RowInfo {
    height: u16,
    height_mismatch: bool,
    hidden: bool,
    xf: Option<u16>,
}

#[derive(Clone)]
struct ColInfo {
    first: u32,
    last: u32,
    width: u16,
    xf: u16,
    hidden: bool,
}

#[derive(Clone)]
struct PictureAnchor {
    pib: u32,
    col_l: i16,
    dx_l: i16,
    row_l: i16,
    dy_l: i16,
    col_r: i16,
    dx_r: i16,
    row_r: i16,
    dy_r: i16,
}

struct Sheet {
    name: String,
    state: u8,
    cells: BTreeMap<(u32, u32), Cell>,
    cols: Vec<ColInfo>,
    rows: BTreeMap<u32, RowInfo>,
    merges: Vec<(u32, u32, u32, u32)>,
    pictures: Vec<PictureAnchor>,
    default_row_height: u16,
    default_col_width: u16,
}

struct Workbook {
    global: Global,
    sheets: Vec<Sheet>,
    blips: Vec<Option<Blip>>,
}

fn parse_biff_string(data: &[u8], mut pos: usize, len_bytes: usize) -> Result<String, Error> {
    let cch = if len_bytes == 1 {
        let value = *data
            .get(pos)
            .ok_or_else(|| malformed("字符串长度缺失"))? as usize;
        pos += 1;
        value
    } else {
        let value = u16_at(data, pos).ok_or_else(|| malformed("字符串长度缺失"))? as usize;
        pos += 2;
        value
    };
    let flags = *data.get(pos).ok_or_else(|| malformed("字符串标记缺失"))?;
    pos += 1;
    if flags & 0x08 != 0 {
        let _ = u16_at(data, pos).ok_or_else(|| malformed("字符串富文本头缺失"))?;
        pos += 2;
    }
    if flags & 0x04 != 0 {
        let _ = u32_at(data, pos).ok_or_else(|| malformed("字符串扩展头缺失"))?;
        pos += 4;
    }
    let wide = flags & 0x01 != 0;
    let width = if wide { 2 } else { 1 };
    let byte_len = cch
        .checked_mul(width)
        .ok_or_else(|| malformed("字符串过长"))?;
    let end = pos
        .checked_add(byte_len)
        .ok_or_else(|| malformed("字符串越界"))?;
    let raw = data
        .get(pos..end)
        .ok_or_else(|| malformed("字符串被截断"))?;
    if wide {
        let mut units = Vec::with_capacity(cch);
        let mut at = 0;
        while at + 1 < raw.len() {
            units.push(u16::from_le_bytes([raw[at], raw[at + 1]]));
            at += 2;
        }
        Ok(String::from_utf16_lossy(&units))
    } else {
        Ok(raw.iter().map(|&byte| byte as char).collect())
    }
}

struct SstCursor<'a, 'b> {
    blocks: &'a [&'b [u8]],
    block: usize,
    pos: usize,
}

impl SstCursor<'_, '_> {
    fn read_byte(&mut self) -> Result<u8, Error> {
        loop {
            let Some(block) = self.blocks.get(self.block).copied() else {
                return Err(malformed("SST 数据被截断"));
            };
            if self.pos < block.len() {
                let byte = block[self.pos];
                self.pos += 1;
                return Ok(byte);
            }
            self.block += 1;
            self.pos = 0;
        }
    }

    fn read_u16(&mut self) -> Result<u16, Error> {
        let low = self.read_byte()? as u16;
        let high = self.read_byte()? as u16;
        Ok(low | (high << 8))
    }

    fn read_u32(&mut self) -> Result<u32, Error> {
        let low = self.read_u16()? as u32;
        let high = self.read_u16()? as u32;
        Ok(low | (high << 16))
    }

    fn skip(&mut self, mut count: usize) -> Result<(), Error> {
        while count > 0 {
            let Some(block) = self.blocks.get(self.block).copied() else {
                return Err(malformed("SST 数据被截断"));
            };
            let avail = block.len().saturating_sub(self.pos);
            if avail == 0 {
                self.block += 1;
                self.pos = 0;
                continue;
            }
            let take = count.min(avail);
            self.pos += take;
            count -= take;
        }
        Ok(())
    }
}

fn push_utf16_units(text: &mut String, units: &[u16], pending_high: &mut Option<u16>) {
    for &unit in units {
        if let Some(high) = pending_high.take() {
            if (0xDC00..=0xDFFF).contains(&unit) {
                let code =
                    0x10000 + (((high as u32 - 0xD800) << 10) | (unit as u32 - 0xDC00));
                if let Some(ch) = char::from_u32(code) {
                    text.push(ch);
                } else {
                    text.push('\u{FFFD}');
                }
                continue;
            }
            text.push('\u{FFFD}');
        }
        if (0xD800..=0xDBFF).contains(&unit) {
            *pending_high = Some(unit);
        } else if (0xDC00..=0xDFFF).contains(&unit) {
            text.push('\u{FFFD}');
        } else if let Some(ch) = char::from_u32(unit as u32) {
            text.push(ch);
        } else {
            text.push('\u{FFFD}');
        }
    }
}

fn parse_sst(blocks: &[&[u8]]) -> Result<Vec<String>, Error> {
    let mut cursor = SstCursor {
        blocks,
        block: 0,
        pos: 0,
    };
    let _total = cursor.read_u32()?;
    let unique = cursor.read_u32()? as usize;
    if unique > 5_000_000 {
        return Err(malformed("SST 字符串数量异常"));
    }
    let mut out: Vec<String> = Vec::with_capacity(unique);
    for _ in 0..unique {
        let cch = cursor.read_u16()? as usize;
        let options = cursor.read_byte()?;
        let wide = options & 0x01 != 0;
        let ext = options & 0x04 != 0;
        let rich = options & 0x08 != 0;
        let runs = if rich { cursor.read_u16()? as usize } else { 0 };
        let ext_len = if ext { cursor.read_u32()? as usize } else { 0 };
        let mut remaining = cch;
        let mut high = wide;
        let mut text = String::new();
        let mut pending_high: Option<u16> = None;
        while remaining > 0 {
            loop {
                let Some(block) = blocks.get(cursor.block).copied() else {
                    return Err(malformed("SST 字符串被截断"));
                };
                if cursor.pos < block.len() {
                    break;
                }
                cursor.block += 1;
                cursor.pos = 0;
                let Some(next_block) = blocks.get(cursor.block).copied() else {
                    return Err(malformed("SST 续块缺失"));
                };
                if next_block.is_empty() {
                    return Err(malformed("SST 续块为空"));
                }
                high = next_block[0] & 0x01 != 0;
                cursor.pos = 1;
            }
            let Some(block) = blocks.get(cursor.block).copied() else {
                return Err(malformed("SST 字符串被截断"));
            };
            let width = if high { 2 } else { 1 };
            let avail_bytes = block.len() - cursor.pos;
            let avail_chars = avail_bytes / width;
            let take = remaining.min(avail_chars);
            if take == 0 {
                cursor.pos = block.len();
                continue;
            }
            let start = cursor.pos;
            let end = start + take * width;
            if high {
                let units: Vec<u16> = block[start..end]
                    .chunks_exact(2)
                    .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
                    .collect();
                push_utf16_units(&mut text, &units, &mut pending_high);
            } else {
                if pending_high.take().is_some() {
                    text.push('\u{FFFD}');
                }
                for &byte in &block[start..end] {
                    text.push(byte as char);
                }
            }
            cursor.pos = end;
            remaining -= take;
        }
        if pending_high.is_some() {
            text.push('\u{FFFD}');
        }
        let trailing = runs
            .checked_mul(4)
            .and_then(|v| v.checked_add(ext_len))
            .ok_or_else(|| malformed("SST 附加数据过长"))?;
        cursor.skip(trailing)?;
        out.push(text);
    }
    Ok(out)
}

fn default_palette() -> [[u8; 3]; 56] {
    [
        [0, 0, 0], [255, 255, 255], [255, 0, 0], [0, 255, 0],
        [0, 0, 255], [255, 255, 0], [255, 0, 255], [0, 255, 255],
        [128, 0, 0], [0, 128, 0], [0, 0, 128], [128, 128, 0],
        [128, 0, 128], [0, 128, 128], [192, 192, 192], [128, 128, 128],
        [153, 153, 255], [153, 51, 102], [255, 255, 204], [204, 255, 255],
        [102, 0, 102], [255, 128, 128], [0, 102, 204], [204, 204, 255],
        [0, 0, 128], [255, 0, 255], [255, 255, 0], [0, 255, 255],
        [128, 0, 128], [128, 0, 0], [0, 128, 128], [0, 0, 255],
        [0, 204, 255], [204, 255, 255], [204, 255, 204], [255, 255, 153],
        [153, 204, 255], [255, 153, 204], [204, 153, 255], [255, 204, 153],
        [51, 102, 255], [51, 204, 204], [153, 204, 0], [255, 204, 0],
        [255, 153, 0], [255, 102, 0], [102, 102, 153], [150, 150, 150],
        [0, 51, 102], [51, 153, 102], [0, 51, 0], [51, 51, 0],
        [153, 51, 0], [153, 51, 102], [51, 51, 153], [51, 51, 51],
    ]
}

fn parse_xf(data: &[u8]) -> Result<BiffXf, Error> {
    if data.len() < 20 {
        return Err(malformed("XF 记录过短"));
    }
    let font = u16_at(data, 0).ok_or_else(|| malformed("XF 记录损坏"))?;
    let format = u16_at(data, 2).ok_or_else(|| malformed("XF 记录损坏"))?;
    let type_par = u16_at(data, 4).ok_or_else(|| malformed("XF 记录损坏"))?;
    let align1 = data[6];
    let rotation = data[7];
    let align2 = data[8];
    let b1 = u32_at(data, 10).ok_or_else(|| malformed("XF 记录损坏"))?;
    let b2 = u32_at(data, 14).ok_or_else(|| malformed("XF 记录损坏"))?;
    let b3 = u16_at(data, 18).ok_or_else(|| malformed("XF 记录损坏"))? as u32;
    Ok(BiffXf {
        font,
        format,
        locked: type_par & 0x01 != 0,
        hidden: type_par & 0x02 != 0,
        hor: align1 & 0x07,
        wrap: align1 & 0x08 != 0,
        vert: (align1 >> 4) & 0x07,
        rotation,
        indent: align2 & 0x0F,
        shrink: align2 & 0x10 != 0,
        text_dir: (align2 >> 6) & 0x03,
        border_left: (b1 & 0x0F) as u8,
        border_right: ((b1 >> 4) & 0x0F) as u8,
        border_top: ((b1 >> 8) & 0x0F) as u8,
        border_bottom: ((b1 >> 12) & 0x0F) as u8,
        color_left: ((b1 >> 16) & 0x7F) as u8,
        color_right: ((b1 >> 23) & 0x7F) as u8,
        diag_down: b1 & 0x4000_0000 != 0,
        diag_up: b1 & 0x8000_0000 != 0,
        color_top: (b2 & 0x7F) as u8,
        color_bottom: ((b2 >> 7) & 0x7F) as u8,
        diag_color: ((b2 >> 14) & 0x7F) as u8,
        diag_style: ((b2 >> 21) & 0x1F) as u8,
        fill_pattern: ((b2 >> 26) & 0x3F) as u8,
        fill_fg: (b3 & 0x7F) as u8,
        fill_bg: ((b3 >> 7) & 0x7F) as u8,
    })
}

fn collect_global_records(data: &[u8]) -> Result<Vec<(u16, &[u8])>, Error> {
    let mut out: Vec<(u16, &[u8])> = Vec::new();
    let mut pos = 0usize;
    while pos + 4 <= data.len() {
        let id = u16_at(data, pos).ok_or_else(|| malformed("Workbook 记录损坏"))?;
        let len = u16_at(data, pos + 2).ok_or_else(|| malformed("Workbook 记录损坏"))? as usize;
        pos += 4;
        let end = pos
            .checked_add(len)
            .ok_or_else(|| malformed("Workbook 记录过长"))?;
        if end > data.len() {
            return Err(malformed("Workbook 记录被截断"));
        }
        out.push((id, &data[pos..end]));
        pos = end;
        if id == 0x000A {
            break;
        }
        if out.len() > 2_000_000 {
            return Err(malformed("Workbook 记录过多"));
        }
    }
    if out.is_empty() {
        return Err(malformed("Workbook 流为空"));
    }
    Ok(out)
}

fn parse_workbook(data: &[u8]) -> Result<Workbook, Error> {
    let records = collect_global_records(data)?;
    if records[0].0 != 0x0809 {
        return Err(malformed("找不到 BIFF 文件头"));
    }
    let bof = records[0].1;
    if bof.len() < 4 {
        return Err(malformed("BIFF 文件头过短"));
    }
    let version = u16_at(bof, 0).ok_or_else(|| malformed("BIFF 版本缺失"))?;
    if version != 0x0600 {
        return Err(malformed("只支持 97-2003 的 .xls（BIFF8）"));
    }

    let mut bounds: Vec<Boundsheet> = Vec::new();
    let mut sst: Vec<String> = Vec::new();
    let mut fonts: Vec<Option<BiffFont>> = Vec::new();
    let mut xfs: Vec<BiffXf> = Vec::new();
    let mut formats: BTreeMap<u16, String> = BTreeMap::new();
    let mut palette = default_palette();
    let mut blips: Vec<Option<Blip>> = Vec::new();

    let mut i = 0usize;
    while i < records.len() {
        let (id, payload) = records[i];
        match id {
            0x0085 => {
                if payload.len() < 8 {
                    return Err(malformed("工作表描述记录过短"));
                }
                let offset = u32_at(payload, 0).ok_or_else(|| malformed("工作表偏移缺失"))?;
                let visibility = payload[4];
                let kind = payload[5];
                if kind == 0 {
                    let raw_name = parse_biff_string(payload, 6, 1)?;
                    let name = if raw_name.is_empty() {
                        format!("Sheet{}", bounds.len() + 1)
                    } else {
                        raw_name
                    };
                    bounds.push(Boundsheet {
                        name,
                        offset: offset as usize,
                        state: visibility,
                    });
                }
            }
            0x00FC => {
                let mut blocks: Vec<&[u8]> = vec![payload];
                let mut j = i + 1;
                while j < records.len() && records[j].0 == 0x003C {
                    blocks.push(records[j].1);
                    j += 1;
                }
                sst = parse_sst(&blocks)?;
                i = j;
                continue;
            }
            0x00EB => {
                let mut group: Vec<u8> = payload.to_vec();
                let mut j = i + 1;
                while j < records.len() && records[j].0 == 0x003C {
                    group.extend_from_slice(records[j].1);
                    j += 1;
                }
                blips = parse_officeart_blips(&group);
                i = j;
                continue;
            }
            0x0092 => {
                if payload.len() >= 2 {
                    let count = u16_at(payload, 0).ok_or_else(|| malformed("调色板损坏"))? as usize;
                    for (k, slot) in palette[8..].iter_mut().enumerate().take(count) {
                        let at = 2 + k * 4;
                        if at + 3 > payload.len() {
                            break;
                        }
                        *slot = [payload[at], payload[at + 1], payload[at + 2]];
                    }
                }
            }
            0x041E => {
                if payload.len() < 4 {
                    return Err(malformed("数字格式记录过短"));
                }
                let fmt_id = u16_at(payload, 0).ok_or_else(|| malformed("数字格式损坏"))?;
                let code = parse_biff_string(payload, 2, 2)?;
                formats.insert(fmt_id, code);
            }
            0x0031 => {
                if payload.len() < 14 {
                    return Err(malformed("字体记录过短"));
                }
                let height = u16_at(payload, 0).ok_or_else(|| malformed("字体损坏"))?;
                let flags = u16_at(payload, 2).ok_or_else(|| malformed("字体损坏"))?;
                let color = u16_at(payload, 4).ok_or_else(|| malformed("字体损坏"))?;
                let weight = u16_at(payload, 6).ok_or_else(|| malformed("字体损坏"))?;
                let underline = payload[10];
                let name = parse_biff_string(payload, 14, 1)?;
                if fonts.len() == 4 {
                    fonts.push(None);
                }
                fonts.push(Some(BiffFont {
                    height,
                    flags,
                    color,
                    weight,
                    underline,
                    name,
                }));
            }
            0x00E0 => {
                let xf = parse_xf(payload)?;
                xfs.push(xf);
            }
            0x002F => {
                return Err(malformed("这份 .xls 加了密，读不了"));
            }
            0x000A => break,
            _ => {}
        }
        i += 1;
    }
    if bounds.is_empty() {
        return Err(Error::NoWorksheet);
    }

    let global = Global {
        fonts,
        xfs,
        formats,
        palette,
    };
    let mut sheets: Vec<Sheet> = Vec::with_capacity(bounds.len());
    for bound in &bounds {
        sheets.push(parse_sheet(data, bound, &sst, &blips)?);
    }
    Ok(Workbook {
        global,
        sheets,
        blips,
    })
}

fn error_text(code: u8) -> &'static str {
    match code {
        0x00 => "#NULL!",
        0x07 => "#DIV/0!",
        0x0F => "#VALUE!",
        0x17 => "#REF!",
        0x1D => "#NAME?",
        0x24 => "#NUM!",
        0x2A => "#N/A",
        _ => "#VALUE!",
    }
}

fn decode_rk(rk: u32) -> f64 {
    let flags = rk & 0x03;
    let mut value = if flags & 0x02 != 0 {
        ((rk as i32) >> 2) as f64
    } else {
        f64::from_bits(((rk & 0xFFFF_FFFC) as u64) << 32)
    };
    if flags & 0x01 != 0 {
        value /= 100.0;
    }
    value
}

fn put_cell(sheet: &mut Sheet, row: u16, col: u16, xf: u16, value: CellValue) {
    sheet
        .cells
        .insert((row as u32, col as u32), Cell { value, xf });
}

fn parse_sheet(
    workbook: &[u8],
    bound: &Boundsheet,
    sst: &[String],
    blips: &[Option<Blip>],
) -> Result<Sheet, Error> {
    if bound.offset >= workbook.len() || bound.offset + 4 > workbook.len() {
        return Err(malformed(format!("工作表 {} 的偏移越界", bound.name)));
    }
    let mut sheet = Sheet {
        name: bound.name.clone(),
        state: bound.state,
        cells: BTreeMap::new(),
        cols: Vec::new(),
        rows: BTreeMap::new(),
        merges: Vec::new(),
        pictures: Vec::new(),
        default_row_height: 300,
        default_col_width: 8,
    };
    let mut pos = bound.offset;
    let mut depth = 0i32;
    let mut seen_bof = false;
    let mut pending_formula: Option<(u16, u16, u16)> = None;

    loop {
        if pos + 4 > workbook.len() {
            return Err(malformed(format!("工作表 {} 被截断", bound.name)));
        }
        let id = u16_at(workbook, pos).ok_or_else(|| malformed("工作表记录损坏"))?;
        let len = u16_at(workbook, pos + 2).ok_or_else(|| malformed("工作表记录损坏"))? as usize;
        pos += 4;
        let end = pos
            .checked_add(len)
            .ok_or_else(|| malformed("工作表记录过长"))?;
        if end > workbook.len() {
            return Err(malformed(format!("工作表 {} 的记录被截断", bound.name)));
        }
        let payload = &workbook[pos..end];
        pos = end;

        if !seen_bof {
            if id != 0x0809 {
                return Err(malformed(format!("工作表 {} 缺少 BIFF 头", bound.name)));
            }
            seen_bof = true;
        }
        if id == 0x0809 {
            depth += 1;
            if depth == 1 {
                if payload.len() < 4 {
                    return Err(malformed("工作表 BIFF 头过短"));
                }
                if u16_at(payload, 0).ok_or_else(|| malformed("工作表版本缺失"))? != 0x0600 {
                    return Err(malformed("只支持 BIFF8 工作表"));
                }
            }
            continue;
        }
        if id == 0x000A {
            depth -= 1;
            if depth <= 0 {
                break;
            }
            continue;
        }
        if depth != 1 {
            continue;
        }

        match id {
            0x0208 => {
                if payload.len() < 16 {
                    return Err(malformed("行记录过短"));
                }
                let row = u16_at(payload, 0).ok_or_else(|| malformed("行记录损坏"))? as u32;
                let bits1 = u16_at(payload, 6).ok_or_else(|| malformed("行记录损坏"))?;
                let bits2 = u32_at(payload, 12).ok_or_else(|| malformed("行记录损坏"))?;
                let has_xf = bits2 & 0x80 != 0;
                let xf = if has_xf {
                    Some(((bits2 >> 16) & 0x0FFF) as u16)
                } else {
                    None
                };
                sheet.rows.insert(
                    row,
                    RowInfo {
                        height: bits1 & 0x7FFF,
                        height_mismatch: bits2 & 0x40 != 0,
                        hidden: bits2 & 0x20 != 0,
                        xf,
                    },
                );
            }
            0x007D => {
                if payload.len() < 10 {
                    return Err(malformed("列宽记录过短"));
                }
                let first = u16_at(payload, 0).ok_or_else(|| malformed("列宽记录损坏"))? as u32;
                let last = u16_at(payload, 2).ok_or_else(|| malformed("列宽记录损坏"))? as u32;
                let width = u16_at(payload, 4).ok_or_else(|| malformed("列宽记录损坏"))?;
                let xf = u16_at(payload, 6).ok_or_else(|| malformed("列宽记录损坏"))?;
                let flags = u16_at(payload, 8).ok_or_else(|| malformed("列宽记录损坏"))?;
                if first <= 255 && first <= last {
                    sheet.cols.push(ColInfo {
                        first,
                        last: last.min(255),
                        width,
                        xf,
                        hidden: flags & 0x01 != 0,
                    });
                }
            }
            0x0055 => {
                if payload.len() >= 2 {
                    let width = u16_at(payload, 0).ok_or_else(|| malformed("默认列宽损坏"))?;
                    if width > 0 {
                        sheet.default_col_width = width;
                    }
                }
            }
            0x0225 => {
                if payload.len() >= 4 {
                    let height = u16_at(payload, 2).ok_or_else(|| malformed("默认行高损坏"))?;
                    if height > 0 {
                        sheet.default_row_height = height;
                    }
                }
            }
            0x00E5 => {
                if payload.len() < 2 {
                    continue;
                }
                let count = u16_at(payload, 0).ok_or_else(|| malformed("合并单元格损坏"))? as usize;
                let mut at = 2usize;
                for _ in 0..count {
                    if at + 8 > payload.len() {
                        break;
                    }
                    let r1 = u16_at(payload, at).unwrap_or(0) as u32;
                    let r2 = u16_at(payload, at + 2).unwrap_or(0) as u32;
                    let c1 = u16_at(payload, at + 4).unwrap_or(0) as u32;
                    let c2 = u16_at(payload, at + 6).unwrap_or(0) as u32;
                    at += 8;
                    if r1 <= r2 && c1 <= c2 {
                        sheet.merges.push((r1, r2, c1, c2));
                    }
                }
            }
            0x00FD => {
                if payload.len() >= 10 {
                    let row = u16_at(payload, 0).unwrap_or(0);
                    let col = u16_at(payload, 2).unwrap_or(0);
                    let xf = u16_at(payload, 4).unwrap_or(0);
                    let index = u32_at(payload, 6).unwrap_or(0) as usize;
                    let text = sst.get(index).cloned().unwrap_or_default();
                    put_cell(&mut sheet, row, col, xf, CellValue::Text(text));
                }
            }
            0x0204 | 0x00D6 => {
                if payload.len() >= 6 {
                    let row = u16_at(payload, 0).unwrap_or(0);
                    let col = u16_at(payload, 2).unwrap_or(0);
                    let xf = u16_at(payload, 4).unwrap_or(0);
                    let text = parse_biff_string(payload, 6, 2)?;
                    put_cell(&mut sheet, row, col, xf, CellValue::Text(text));
                }
            }
            0x0203 => {
                if payload.len() >= 14 {
                    let row = u16_at(payload, 0).unwrap_or(0);
                    let col = u16_at(payload, 2).unwrap_or(0);
                    let xf = u16_at(payload, 4).unwrap_or(0);
                    let bits = u64_at(payload, 6).ok_or_else(|| malformed("数值记录损坏"))?;
                    let value = f64::from_bits(bits);
                    let value = if value.is_finite() {
                        CellValue::Number(value)
                    } else {
                        CellValue::Error("#NUM!")
                    };
                    put_cell(&mut sheet, row, col, xf, value);
                }
            }
            0x027E => {
                if payload.len() >= 10 {
                    let row = u16_at(payload, 0).unwrap_or(0);
                    let col = u16_at(payload, 2).unwrap_or(0);
                    let xf = u16_at(payload, 4).unwrap_or(0);
                    let rk = u32_at(payload, 6).ok_or_else(|| malformed("RK 记录损坏"))?;
                    put_cell(
                        &mut sheet,
                        row,
                        col,
                        xf,
                        CellValue::Number(decode_rk(rk)),
                    );
                }
            }
            0x00BD => {
                if payload.len() >= 6 {
                    let row = u16_at(payload, 0).unwrap_or(0);
                    let first = u16_at(payload, 2).unwrap_or(0);
                    let count = (payload.len() - 6) / 6;
                    for k in 0..count {
                        let at = 4 + k * 6;
                        let xf = u16_at(payload, at).unwrap_or(0);
                        let rk = u32_at(payload, at + 2).ok_or_else(|| malformed("MULRK 记录损坏"))?;
                        put_cell(
                            &mut sheet,
                            row,
                            first.wrapping_add(k as u16),
                            xf,
                            CellValue::Number(decode_rk(rk)),
                        );
                    }
                }
            }
            0x0205 => {
                if payload.len() >= 8 {
                    let row = u16_at(payload, 0).unwrap_or(0);
                    let col = u16_at(payload, 2).unwrap_or(0);
                    let xf = u16_at(payload, 4).unwrap_or(0);
                    let value = payload[6];
                    let is_err = payload[7];
                    let value = if is_err != 0 {
                        CellValue::Error(error_text(value))
                    } else {
                        CellValue::Bool(value != 0)
                    };
                    put_cell(&mut sheet, row, col, xf, value);
                }
            }
            0x0201 => {
                if payload.len() >= 6 {
                    let row = u16_at(payload, 0).unwrap_or(0);
                    let col = u16_at(payload, 2).unwrap_or(0);
                    let xf = u16_at(payload, 4).unwrap_or(0);
                    if xf != 0 {
                        put_cell(&mut sheet, row, col, xf, CellValue::Blank);
                    }
                }
            }
            0x0006 => {
                if payload.len() >= 16 {
                    let row = u16_at(payload, 0).unwrap_or(0);
                    let col = u16_at(payload, 2).unwrap_or(0);
                    let xf = u16_at(payload, 4).unwrap_or(0);
                    let result = &payload[8..16];
                    if result[6] == 0xFF && result[7] == 0xFF {
                        match result[0] {
                            0 => pending_formula = Some((row, col, xf)),
                            1 => put_cell(
                                &mut sheet,
                                row,
                                col,
                                xf,
                                CellValue::Bool(result[2] != 0),
                            ),
                            2 => put_cell(
                                &mut sheet,
                                row,
                                col,
                                xf,
                                CellValue::Error(error_text(result[2])),
                            ),
                            3 => put_cell(
                                &mut sheet,
                                row,
                                col,
                                xf,
                                CellValue::Text(String::new()),
                            ),
                            _ => {}
                        }
                    } else {
                        let bits = u64_at(result, 0).unwrap_or(0);
                        let value = f64::from_bits(bits);
                        let value = if value.is_finite() {
                            CellValue::Number(value)
                        } else {
                            CellValue::Error("#NUM!")
                        };
                        put_cell(&mut sheet, row, col, xf, value);
                    }
                }
            }
            0x0207 => {
                if let Some((row, col, xf)) = pending_formula.take() {
                    let text = parse_biff_string(payload, 0, 2)?;
                    put_cell(&mut sheet, row, col, xf, CellValue::Text(text));
                }
            }
            0x00EC => {
                let mut group: Vec<u8> = payload.to_vec();
                loop {
                    if pos + 4 > workbook.len() {
                        break;
                    }
                    let next_id =
                        u16_at(workbook, pos).ok_or_else(|| malformed("图形记录损坏"))?;
                    if next_id != 0x003C {
                        break;
                    }
                    let next_len = u16_at(workbook, pos + 2)
                        .ok_or_else(|| malformed("图形记录损坏"))?
                        as usize;
                    pos += 4;
                    let next_end = pos
                        .checked_add(next_len)
                        .ok_or_else(|| malformed("图形记录过长"))?;
                    if next_end > workbook.len() {
                        return Err(malformed("图形记录被截断"));
                    }
                    group.extend_from_slice(&workbook[pos..next_end]);
                    pos = next_end;
                }
                parse_sheet_drawing(&group, blips, &mut sheet.pictures);
            }
            _ => {}
        }
    }
    Ok(sheet)
}

fn parse_officeart_blips(group: &[u8]) -> Vec<Option<Blip>> {
    let mut out: Vec<Option<Blip>> = Vec::new();
    collect_blips(group, 0, group.len(), &mut out);
    out
}

fn collect_blips(buf: &[u8], start: usize, end: usize, out: &mut Vec<Option<Blip>>) {
    let mut p = start;
    while p + 8 <= end {
        let Some(fbt) = u16_at(buf, p + 2) else {
            break;
        };
        let Some(len) = u32_at(buf, p + 4) else {
            break;
        };
        let body_start = p + 8;
        let decl_end = body_start.saturating_add(len as usize);
        let body_end = decl_end.min(end);
        match fbt {
            0xF000 | 0xF001 => collect_blips(buf, body_start, body_end, out),
            0xF007 => out.push(parse_bse(buf, body_start, body_end)),
            _ => {}
        }
        if decl_end <= p {
            break;
        }
        p = decl_end;
    }
}

fn parse_bse(buf: &[u8], start: usize, end: usize) -> Option<Blip> {
    if end.saturating_sub(start) < 44 {
        return None;
    }
    let blip_at = start + 36;
    if blip_at + 8 > end {
        return None;
    }
    let fbt = u16_at(buf, blip_at + 2)?;
    let len = u32_at(buf, blip_at + 4)? as usize;
    let body_start = blip_at + 8;
    let body_end = body_start.saturating_add(len).min(end);
    if body_start >= body_end {
        return None;
    }
    extract_blip_image(&buf[body_start..body_end], fbt)
}

fn find_sub(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > haystack.len() {
        return None;
    }
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn extract_blip_image(body: &[u8], _fbt: u16) -> Option<Blip> {
    let data = if body.len() > 17 { &body[17..] } else { &[][..] };
    if data.starts_with(PNG_SIG) {
        return Some(Blip {
            ext: "png",
            bytes: data.to_vec(),
        });
    }
    if data.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some(Blip {
            ext: "jpg",
            bytes: data.to_vec(),
        });
    }
    if data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a") {
        return Some(Blip {
            ext: "gif",
            bytes: data.to_vec(),
        });
    }
    if data.starts_with(b"BM") {
        return Some(Blip {
            ext: "bmp",
            bytes: data.to_vec(),
        });
    }
    if data.starts_with(b"II*\0") || data.starts_with(b"MM\0*") {
        return Some(Blip {
            ext: "tif",
            bytes: data.to_vec(),
        });
    }
    if data.len() >= 44 && data[40..44].eq(b" EMF".as_slice()) {
        return Some(Blip {
            ext: "emf",
            bytes: data.to_vec(),
        });
    }
    if data.starts_with(&[0xD7, 0xCD, 0xC6, 0x9A])
        || data.starts_with(&[0x01, 0x00, 0x09, 0x00])
    {
        return Some(Blip {
            ext: "wmf",
            bytes: data.to_vec(),
        });
    }
    let scan_len = body.len().min(64);
    let scan = &body[..scan_len];
    if let Some(at) = find_sub(scan, PNG_SIG) {
        return Some(Blip {
            ext: "png",
            bytes: body[at..].to_vec(),
        });
    }
    if let Some(at) = find_sub(scan, &[0xFF, 0xD8, 0xFF]) {
        return Some(Blip {
            ext: "jpg",
            bytes: body[at..].to_vec(),
        });
    }
    None
}

fn parse_sheet_drawing(group: &[u8], blips: &[Option<Blip>], out: &mut Vec<PictureAnchor>) {
    collect_shapes(group, 0, group.len(), blips, out);
}

fn collect_shapes(
    buf: &[u8],
    start: usize,
    end: usize,
    blips: &[Option<Blip>],
    out: &mut Vec<PictureAnchor>,
) {
    let mut p = start;
    while p + 8 <= end {
        let Some(fbt) = u16_at(buf, p + 2) else {
            break;
        };
        let Some(len) = u32_at(buf, p + 4) else {
            break;
        };
        let body_start = p + 8;
        let decl_end = body_start.saturating_add(len as usize);
        let body_end = decl_end.min(end);
        match fbt {
            0xF002 | 0xF003 => collect_shapes(buf, body_start, body_end, blips, out),
            0xF004 => parse_sp_container(buf, body_start, body_end, blips, out),
            _ => {}
        }
        if decl_end <= p {
            break;
        }
        p = decl_end;
    }
}

fn parse_sp_container(
    buf: &[u8],
    start: usize,
    end: usize,
    blips: &[Option<Blip>],
    out: &mut Vec<PictureAnchor>,
) {
    let mut pib: Option<u32> = None;
    let mut anchor: Option<[i16; 8]> = None;
    let mut p = start;
    while p + 8 <= end {
        let Some(ver_inst) = u16_at(buf, p) else {
            break;
        };
        let Some(fbt) = u16_at(buf, p + 2) else {
            break;
        };
        let Some(len) = u32_at(buf, p + 4) else {
            break;
        };
        let body_start = p + 8;
        let decl_end = body_start.saturating_add(len as usize);
        let body_end = decl_end.min(end);
        let body = &buf[body_start..body_end];
        if fbt == 0xF00B {
            let count = (ver_inst >> 4) as usize;
            for i in 0..count {
                let at = i * 6;
                if at + 6 > body.len() {
                    break;
                }
                let opid = u16_at(body, at).unwrap_or(0);
                let value = u32_at(body, at + 2).unwrap_or(0);
                if opid == 0x4104 || opid == 0x0104 {
                    pib = Some(value);
                }
            }
        } else if fbt == 0xF010 && body.len() >= 18 {
            let mut vals = [0i16; 8];
            for (i, slot) in vals.iter_mut().enumerate() {
                let at = 2 + i * 2;
                *slot = i16::from_le_bytes([body[at], body[at + 1]]);
            }
            anchor = Some(vals);
        }
        if decl_end <= p {
            break;
        }
        p = decl_end;
    }
    let (Some(pib), Some(vals)) = (pib, anchor) else {
        return;
    };
    if pib == 0 {
        return;
    }
    let index = (pib - 1) as usize;
    if !matches!(blips.get(index), Some(Some(_))) {
        return;
    }
    out.push(PictureAnchor {
        pib,
        col_l: vals[0],
        dx_l: vals[1],
        row_l: vals[2],
        dy_l: vals[3],
        col_r: vals[4],
        dx_r: vals[5],
        row_r: vals[6],
        dy_r: vals[7],
    });
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\n' | '\r' => out.push(ch),
            other if (other as u32) < 0x20 => {}
            other => out.push(other),
        }
    }
    out
}

fn format_number(value: f64) -> String {
    if !value.is_finite() || value == 0.0 {
        return "0".to_string();
    }
    if value.fract() == 0.0 && value.abs() < 1e15 {
        return format!("{value:.0}");
    }
    format!("{value}")
}

fn palette_rgb(palette: &[[u8; 3]; 56], index: u16) -> Option<String> {
    let slot = index as usize;
    let color = if slot < 8 {
        palette.get(slot)?
    } else if slot < 64 {
        palette.get(slot - 8)?
    } else {
        return None;
    };
    Some(format!("FF{:02X}{:02X}{:02X}", color[0], color[1], color[2]))
}

fn render_font(font: &BiffFont, palette: &[[u8; 3]; 56]) -> String {
    let mut out = String::from("<font>");
    if font.flags & 0x01 != 0 || font.weight >= 700 {
        out.push_str("<b/>");
    }
    if font.flags & 0x02 != 0 {
        out.push_str("<i/>");
    }
    if font.flags & 0x08 != 0 {
        out.push_str("<strike/>");
    }
    let underline = if font.underline != 0 {
        font.underline
    } else if font.flags & 0x04 != 0 {
        1
    } else {
        0
    };
    match underline {
        1 => out.push_str("<u/>"),
        2 => out.push_str("<u val=\"double\"/>"),
        0x21 => out.push_str("<u val=\"singleAccounting\"/>"),
        0x22 => out.push_str("<u val=\"doubleAccounting\"/>"),
        _ => {}
    }
    let size = if font.height == 0 {
        11.0
    } else {
        font.height as f64 / 20.0
    };
    out.push_str(&format!("<sz val=\"{}\"/>", format_number(size)));
    if let Some(rgb) = palette_rgb(palette, font.color) {
        out.push_str(&format!("<color rgb=\"{rgb}\"/>"));
    }
    let name = if font.name.is_empty() {
        "Calibri"
    } else {
        font.name.as_str()
    };
    out.push_str(&format!("<name val=\"{}\"/>", xml_escape(name)));
    out.push_str("</font>");
    out
}

const PATTERN_NAMES: [&str; 19] = [
    "none",
    "solid",
    "mediumGray",
    "darkGray",
    "lightGray",
    "darkHorizontal",
    "darkVertical",
    "darkDown",
    "darkUp",
    "darkGrid",
    "darkTrellis",
    "lightHorizontal",
    "lightVertical",
    "lightDown",
    "lightUp",
    "lightGrid",
    "lightTrellis",
    "gray125",
    "gray0625",
];

fn render_fill(xf: &BiffXf, palette: &[[u8; 3]; 56]) -> String {
    let pattern = xf.fill_pattern as usize;
    if pattern == 0 || pattern >= PATTERN_NAMES.len() {
        return String::new();
    }
    let mut out = format!(
        "<fill><patternFill patternType=\"{}\">",
        PATTERN_NAMES[pattern]
    );
    if let Some(rgb) = palette_rgb(palette, xf.fill_fg as u16) {
        out.push_str(&format!("<fgColor rgb=\"{rgb}\"/>"));
    }
    if pattern != 1 {
        if let Some(rgb) = palette_rgb(palette, xf.fill_bg as u16) {
            out.push_str(&format!("<bgColor rgb=\"{rgb}\"/>"));
        }
    }
    out.push_str("</patternFill></fill>");
    out
}

fn line_style_name(style: u8) -> Option<&'static str> {
    match style {
        0 => None,
        1 => Some("thin"),
        2 => Some("medium"),
        3 => Some("dashed"),
        4 => Some("dotted"),
        5 => Some("thick"),
        6 => Some("double"),
        7 => Some("hair"),
        8 => Some("mediumDashed"),
        9 => Some("dashDot"),
        10 => Some("mediumDashDot"),
        11 => Some("dashDotDot"),
        12 => Some("mediumDashDotDot"),
        13 => Some("slantDashDot"),
        _ => None,
    }
}

fn border_side(tag: &str, style: u8, color: u8, palette: &[[u8; 3]; 56]) -> String {
    let Some(name) = line_style_name(style) else {
        return format!("<{tag}/>");
    };
    let mut out = format!("<{tag} style=\"{name}\">");
    if let Some(rgb) = palette_rgb(palette, color as u16) {
        out.push_str(&format!("<color rgb=\"{rgb}\"/>"));
    }
    out.push_str(&format!("</{tag}>"));
    out
}

fn render_border(xf: &BiffXf, palette: &[[u8; 3]; 56]) -> Option<String> {
    if xf.border_left == 0
        && xf.border_right == 0
        && xf.border_top == 0
        && xf.border_bottom == 0
        && xf.diag_style == 0
    {
        return None;
    }
    let mut out = String::from("<border");
    if xf.diag_up {
        out.push_str(" diagonalUp=\"1\"");
    }
    if xf.diag_down {
        out.push_str(" diagonalDown=\"1\"");
    }
    out.push('>');
    out.push_str(&border_side("left", xf.border_left, xf.color_left, palette));
    out.push_str(&border_side(
        "right",
        xf.border_right,
        xf.color_right,
        palette,
    ));
    out.push_str(&border_side("top", xf.border_top, xf.color_top, palette));
    out.push_str(&border_side(
        "bottom",
        xf.border_bottom,
        xf.color_bottom,
        palette,
    ));
    if let Some(name) = line_style_name(xf.diag_style) {
        out.push_str(&format!("<diagonal style=\"{name}\">"));
        if let Some(rgb) = palette_rgb(palette, xf.diag_color as u16) {
            out.push_str(&format!("<color rgb=\"{rgb}\"/>"));
        }
        out.push_str("</diagonal>");
    } else {
        out.push_str("<diagonal/>");
    }
    out.push_str("</border>");
    Some(out)
}

fn intern(list: &mut Vec<String>, item: String) -> u16 {
    if let Some(pos) = list.iter().position(|existing| existing == &item) {
        pos as u16
    } else {
        let index = list.len();
        list.push(item);
        index as u16
    }
}

fn render_alignment(xf: &BiffXf) -> String {
    let mut attrs: Vec<String> = Vec::new();
    match xf.hor {
        1 => attrs.push("horizontal=\"left\"".to_string()),
        2 => attrs.push("horizontal=\"center\"".to_string()),
        3 => attrs.push("horizontal=\"right\"".to_string()),
        4 => attrs.push("horizontal=\"fill\"".to_string()),
        5 => attrs.push("horizontal=\"justify\"".to_string()),
        6 => attrs.push("horizontal=\"centerContinuous\"".to_string()),
        7 => attrs.push("horizontal=\"distributed\"".to_string()),
        _ => {}
    }
    match xf.vert {
        0 => attrs.push("vertical=\"top\"".to_string()),
        1 => attrs.push("vertical=\"center\"".to_string()),
        3 => attrs.push("vertical=\"justify\"".to_string()),
        4 => attrs.push("vertical=\"distributed\"".to_string()),
        _ => {}
    }
    if xf.wrap {
        attrs.push("wrapText=\"1\"".to_string());
    }
    if xf.rotation != 0 {
        attrs.push(format!("textRotation=\"{}\"", xf.rotation));
    }
    if xf.indent != 0 {
        attrs.push(format!("indent=\"{}\"", xf.indent.min(15)));
    }
    if xf.shrink {
        attrs.push("shrinkToFit=\"1\"".to_string());
    }
    if xf.text_dir == 1 || xf.text_dir == 2 {
        attrs.push(format!("readingOrder=\"{}\"", xf.text_dir));
    }
    if attrs.is_empty() {
        String::new()
    } else {
        format!("<alignment {}/>", attrs.join(" "))
    }
}

fn render_protection(xf: &BiffXf) -> String {
    if xf.locked && !xf.hidden {
        return String::new();
    }
    let mut attrs = String::new();
    if !xf.locked {
        attrs.push_str(" locked=\"0\"");
    }
    if xf.hidden {
        attrs.push_str(" hidden=\"1\"");
    }
    format!("<protection{attrs}/>")
}

fn build_styles(global: &Global) -> Result<(String, usize), Error> {
    let palette = &global.palette;
    let custom: Vec<(u16, String)> = global
        .formats
        .iter()
        .map(|(id, code)| (*id, code.clone()))
        .collect();
    let mut used_custom: HashSet<u16> = custom
        .iter()
        .filter(|(id, _)| *id >= 164)
        .map(|(id, _)| *id)
        .collect();
    let mut next_custom: u32 = 164;
    let mut remap: HashMap<u16, u16> = HashMap::new();
    let mut emitted_formats: Vec<(u16, String)> = Vec::new();
    for (id, code) in custom {
        let new_id = if id >= 164 {
            id
        } else {
            while next_custom <= 0xFFFF && used_custom.contains(&(next_custom as u16)) {
                next_custom += 1;
            }
            if next_custom > 0xFFFF {
                return Err(malformed("自定义数字格式编号用尽"));
            }
            let assigned = next_custom as u16;
            next_custom += 1;
            used_custom.insert(assigned);
            assigned
        };
        remap.insert(id, new_id);
        emitted_formats.push((new_id, code));
    }
    emitted_formats.sort_by_key(|(id, _)| *id);

    let mut font_xmls: Vec<String> = Vec::new();
    for font in &global.fonts {
        match font {
            Some(font) => font_xmls.push(render_font(font, palette)),
            None => font_xmls.push("<font><sz val=\"11\"/><name val=\"Calibri\"/></font>".to_string()),
        }
    }
    if font_xmls.is_empty() {
        font_xmls.push("<font><sz val=\"11\"/><name val=\"Calibri\"/></font>".to_string());
    }

    let mut fill_xmls: Vec<String> = vec![
        "<fill><patternFill patternType=\"none\"/></fill>".to_string(),
        "<fill><patternFill patternType=\"gray125\"/></fill>".to_string(),
    ];
    let mut border_xmls: Vec<String> =
        vec!["<border><left/><right/><top/><bottom/><diagonal/></border>".to_string()];
    let mut fill_ids: Vec<u16> = Vec::with_capacity(global.xfs.len());
    let mut border_ids: Vec<u16> = Vec::with_capacity(global.xfs.len());
    for xf in &global.xfs {
        let fill = render_fill(xf, palette);
        fill_ids.push(if fill.is_empty() {
            0
        } else {
            intern(&mut fill_xmls, fill)
        });
        let border_id = match render_border(xf, palette) {
            Some(border) => intern(&mut border_xmls, border),
            None => 0,
        };
        border_ids.push(border_id);
    }

    let mut xf_xmls: Vec<String> = Vec::with_capacity(global.xfs.len());
    for (index, xf) in global.xfs.iter().enumerate() {
        let font_id = if (xf.font as usize) < font_xmls.len() {
            xf.font
        } else {
            0
        };
        let num_fmt_id = remap.get(&xf.format).copied().unwrap_or(xf.format);
        let fill_id = fill_ids[index];
        let border_id = border_ids[index];
        let mut attrs = format!(
            "numFmtId=\"{num_fmt_id}\" fontId=\"{font_id}\" fillId=\"{fill_id}\" borderId=\"{border_id}\" xfId=\"0\""
        );
        if num_fmt_id != 0 {
            attrs.push_str(" applyNumberFormat=\"1\"");
        }
        attrs.push_str(" applyFont=\"1\"");
        if fill_id != 0 {
            attrs.push_str(" applyFill=\"1\"");
        }
        if border_id != 0 {
            attrs.push_str(" applyBorder=\"1\"");
        }
        let alignment = render_alignment(xf);
        let protection = render_protection(xf);
        if !alignment.is_empty() {
            attrs.push_str(" applyAlignment=\"1\"");
        }
        if !protection.is_empty() {
            attrs.push_str(" applyProtection=\"1\"");
        }
        if alignment.is_empty() && protection.is_empty() {
            xf_xmls.push(format!("<xf {attrs}/>"));
        } else {
            xf_xmls.push(format!("<xf {attrs}>{alignment}{protection}</xf>"));
        }
    }
    if xf_xmls.is_empty() {
        xf_xmls.push(
            "<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>".to_string(),
        );
    }

    let mut xml = String::new();
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n");
    xml.push_str("<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">");
    if !emitted_formats.is_empty() {
        xml.push_str(&format!("<numFmts count=\"{}\">", emitted_formats.len()));
        for (id, code) in &emitted_formats {
            xml.push_str(&format!(
                "<numFmt numFmtId=\"{id}\" formatCode=\"{}\"/>",
                xml_escape(code)
            ));
        }
        xml.push_str("</numFmts>");
    }
    xml.push_str(&format!("<fonts count=\"{}\">", font_xmls.len()));
    for font in &font_xmls {
        xml.push_str(font);
    }
    xml.push_str("</fonts>");
    xml.push_str(&format!("<fills count=\"{}\">", fill_xmls.len()));
    for fill in &fill_xmls {
        xml.push_str(fill);
    }
    xml.push_str("</fills>");
    xml.push_str(&format!("<borders count=\"{}\">", border_xmls.len()));
    for border in &border_xmls {
        xml.push_str(border);
    }
    xml.push_str("</borders>");
    xml.push_str("<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>");
    xml.push_str(&format!("<cellXfs count=\"{}\">", xf_xmls.len()));
    for xf in &xf_xmls {
        xml.push_str(xf);
    }
    xml.push_str("</cellXfs>");
    xml.push_str("<cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles>");
    xml.push_str("<dxfs count=\"0\"/>");
    xml.push_str("<tableStyles count=\"0\" defaultTableStyle=\"TableStyleMedium9\" defaultPivotStyle=\"PivotStyleLight16\"/>");
    xml.push_str("</styleSheet>");
    Ok((xml, xf_xmls.len()))
}

fn col_name(mut col: u32) -> String {
    let mut bytes: Vec<u8> = Vec::new();
    let mut n = col + 1;
    while n > 0 {
        let rem = ((n - 1) % 26) as u8;
        bytes.push(b'A' + rem);
        n = (n - 1) / 26;
    }
    bytes.reverse();
    String::from_utf8(bytes).unwrap_or_default()
}

struct AnchorPos {
    from_col: u32,
    from_col_off: u64,
    from_row: u32,
    from_row_off: u64,
    to_col: u32,
    to_col_off: u64,
    to_row: u32,
    to_row_off: u64,
}

fn column_emu(sheet: &Sheet, col: u32) -> u64 {
    let coldx = sheet
        .cols
        .iter()
        .rev()
        .find(|info| col >= info.first && col <= info.last)
        .map(|info| info.width)
        .unwrap_or(sheet.default_col_width.saturating_mul(256));
    let pixels = (u64::from(coldx) * 7 + 128) / 256 + 5;
    pixels * 9525
}

fn row_height_emu(sheet: &Sheet, row: u32) -> u64 {
    let twips = sheet
        .rows
        .get(&row)
        .map(|info| info.height)
        .filter(|height| *height > 0)
        .unwrap_or(sheet.default_row_height);
    u64::from(twips) * 635
}

fn compute_anchor(sheet: &Sheet, picture: &PictureAnchor) -> AnchorPos {
    let from_col = picture.col_l.max(0) as u32;
    let from_row = picture.row_l.max(0) as u32;
    let to_col = picture.col_r.max(0) as u32;
    let to_row = picture.row_r.max(0) as u32;
    let dx_l = picture.dx_l.max(0) as u64;
    let dy_l = picture.dy_l.max(0) as u64;
    let dx_r = picture.dx_r.max(0) as u64;
    let dy_r = picture.dy_r.max(0) as u64;
    AnchorPos {
        from_col,
        from_col_off: dx_l * column_emu(sheet, from_col) / 1024,
        from_row,
        from_row_off: dy_l * row_height_emu(sheet, from_row) / 256,
        to_col,
        to_col_off: dx_r * column_emu(sheet, to_col) / 1024,
        to_row,
        to_row_off: dy_r * row_height_emu(sheet, to_row) / 256,
    }
}

fn anchor_xml(pos: &AnchorPos, rid: &str, shape_id: u32) -> String {
    format!(
        r#"  <xdr:twoCellAnchor editAs="oneCell">
    <xdr:from>
      <xdr:col>{}</xdr:col>
      <xdr:colOff>{}</xdr:colOff>
      <xdr:row>{}</xdr:row>
      <xdr:rowOff>{}</xdr:rowOff>
    </xdr:from>
    <xdr:to>
      <xdr:col>{}</xdr:col>
      <xdr:colOff>{}</xdr:colOff>
      <xdr:row>{}</xdr:row>
      <xdr:rowOff>{}</xdr:rowOff>
    </xdr:to>
    <xdr:pic>
      <xdr:nvPicPr>
        <xdr:cNvPr id="{shape_id}" name="Picture {shape_id}"/>
        <xdr:cNvPicPr>
          <a:picLocks noChangeAspect="1"/>
        </xdr:cNvPicPr>
      </xdr:nvPicPr>
      <xdr:blipFill>
        <a:blip r:embed="{rid}"/>
        <a:stretch><a:fillRect/></a:stretch>
      </xdr:blipFill>
      <xdr:spPr>
        <a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></a:xfrm>
        <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      </xdr:spPr>
    </xdr:pic>
    <xdr:clientData/>
  </xdr:twoCellAnchor>
"#,
        pos.from_col,
        pos.from_col_off,
        pos.from_row,
        pos.from_row_off,
        pos.to_col,
        pos.to_col_off,
        pos.to_row,
        pos.to_row_off
    )
}

fn render_sheet_xml(sheet: &Sheet, style_count: usize, has_drawing: bool) -> String {
    let mut out = String::new();
    out.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n");
    out.push_str("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">");
    out.push_str("<sheetViews><sheetView workbookViewId=\"0\"/></sheetViews>");
    let default_height = format_number(f64::from(sheet.default_row_height) / 20.0);
    out.push_str(&format!(
        "<sheetFormatPr defaultRowHeight=\"{default_height}\" defaultColWidth=\"{}\"/>",
        sheet.default_col_width
    ));
    if !sheet.cols.is_empty() {
        let mut cols = sheet.cols.clone();
        cols.sort_by_key(|info| (info.first, info.last));
        out.push_str("<cols>");
        for info in &cols {
            let width = format_number(f64::from(info.width) / 256.0);
            out.push_str(&format!(
                "<col min=\"{}\" max=\"{}\" width=\"{width}\" customWidth=\"1\"",
                info.first + 1,
                info.last + 1
            ));
            if info.hidden {
                out.push_str(" hidden=\"1\"");
            }
            if info.xf != 0 && (info.xf as usize) < style_count {
                out.push_str(&format!(" style=\"{}\"", info.xf));
            }
            out.push_str("/>");
        }
        out.push_str("</cols>");
    }
    out.push_str("<sheetData>");
    let mut row_keys: BTreeSet<u32> = sheet.rows.keys().copied().collect();
    for (row, _) in sheet.cells.keys() {
        row_keys.insert(*row);
    }
    for row in row_keys {
        let mut attrs = format!(" r=\"{}\"", row + 1);
        if let Some(info) = sheet.rows.get(&row) {
            if info.hidden {
                attrs.push_str(" hidden=\"1\"");
            }
            if info.height > 0
                && (info.height != sheet.default_row_height || info.height_mismatch)
            {
                let height = format_number(f64::from(info.height) / 20.0);
                attrs.push_str(&format!(" ht=\"{height}\" customHeight=\"1\""));
            }
            if let Some(xf) = info.xf {
                if xf != 0 && (xf as usize) < style_count {
                    attrs.push_str(&format!(" s=\"{xf}\" customFormat=\"1\""));
                }
            }
        }
        let mut row_xml = String::new();
        for ((_, col), cell) in sheet.cells.range((row, 0)..=(row, u32::MAX)) {
            let cell_ref = format!("{}{}", col_name(*col), row + 1);
            let style_attr = if cell.xf != 0 && (cell.xf as usize) < style_count {
                format!(" s=\"{}\"", cell.xf)
            } else {
                String::new()
            };
            match &cell.value {
                CellValue::Blank => {
                    row_xml.push_str(&format!("<c r=\"{cell_ref}\"{style_attr}/>"));
                }
                CellValue::Number(value) => {
                    row_xml.push_str(&format!(
                        "<c r=\"{cell_ref}\"{style_attr}><v>{}</v></c>",
                        format_number(*value)
                    ));
                }
                CellValue::Text(text) => {
                    row_xml.push_str(&format!(
                        "<c r=\"{cell_ref}\"{style_attr} t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",
                        xml_escape(text)
                    ));
                }
                CellValue::Bool(value) => {
                    row_xml.push_str(&format!(
                        "<c r=\"{cell_ref}\"{style_attr} t=\"b\"><v>{}</v></c>",
                        if *value { 1 } else { 0 }
                    ));
                }
                CellValue::Error(text) => {
                    row_xml.push_str(&format!(
                        "<c r=\"{cell_ref}\"{style_attr} t=\"e\"><v>{}</v></c>",
                        xml_escape(text)
                    ));
                }
            }
        }
        if row_xml.is_empty() {
            out.push_str(&format!("<row{attrs}/>"));
        } else {
            out.push_str(&format!("<row{attrs}>{row_xml}</row>"));
        }
    }
    out.push_str("</sheetData>");
    if !sheet.merges.is_empty() {
        out.push_str(&format!("<mergeCells count=\"{}\">", sheet.merges.len()));
        for (r1, r2, c1, c2) in &sheet.merges {
            out.push_str(&format!(
                "<mergeCell ref=\"{}{}:{}{}\"/>",
                col_name(*c1),
                r1 + 1,
                col_name(*c2),
                r2 + 1
            ));
        }
        out.push_str("</mergeCells>");
    }
    if has_drawing {
        out.push_str("<drawing r:id=\"rId1\"/>");
    }
    out.push_str("</worksheet>");
    out
}

fn write_zip_entry(
    zip: &mut ZipWriter<Cursor<Vec<u8>>>,
    name: &str,
    data: &[u8],
    stored: bool,
) -> Result<(), Error> {
    let method = if stored {
        CompressionMethod::Stored
    } else {
        CompressionMethod::Deflated
    };
    let options = FileOptions::<()>::default().compression_method(method);
    zip.start_file(name, options)
        .map_err(|err| malformed(format!("{name}: {err}")))?;
    zip.write_all(data)
        .map_err(|err| malformed(format!("{name}: {err}")))?;
    Ok(())
}

fn write_xlsx(workbook: &Workbook) -> Result<Vec<u8>, Error> {
    let (styles_xml, style_count) = build_styles(&workbook.global)?;

    let mut media_index: HashMap<u32, usize> = HashMap::new();
    let mut media_list: Vec<(u32, &Blip)> = Vec::new();
    for sheet in &workbook.sheets {
        for picture in &sheet.pictures {
            if media_index.contains_key(&picture.pib) {
                continue;
            }
            let index = (picture.pib - 1) as usize;
            if let Some(Some(blip)) = workbook.blips.get(index) {
                let media_pos = media_list.len();
                media_list.push((picture.pib, blip));
                media_index.insert(picture.pib, media_pos);
            }
        }
    }

    let mut drawing_numbers: Vec<Option<u32>> = Vec::with_capacity(workbook.sheets.len());
    let mut next_drawing = 1u32;
    for sheet in &workbook.sheets {
        let has_pictures = sheet
            .pictures
            .iter()
            .any(|picture| media_index.contains_key(&picture.pib));
        if has_pictures {
            drawing_numbers.push(Some(next_drawing));
            next_drawing += 1;
        } else {
            drawing_numbers.push(None);
        }
    }

    let mut used_exts: Vec<&'static str> = Vec::new();
    for (_, blip) in &media_list {
        if !used_exts.contains(&blip.ext) {
            used_exts.push(blip.ext);
        }
    }

    let mut content_types = String::new();
    content_types.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n");
    content_types.push_str("<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">");
    content_types.push_str("<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>");
    content_types.push_str("<Default Extension=\"xml\" ContentType=\"application/xml\"/>");
    for ext in &used_exts {
        if let Some(mime) = mime_for(ext) {
            content_types.push_str(&format!(
                "<Default Extension=\"{ext}\" ContentType=\"{mime}\"/>"
            ));
        }
    }
    content_types.push_str("<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml\"/>");
    for index in 1..=workbook.sheets.len() {
        content_types.push_str(&format!(
            "<Override PartName=\"/xl/worksheets/sheet{index}.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/>"
        ));
    }
    content_types.push_str("<Override PartName=\"/xl/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml\"/>");
    for drawing in 1..next_drawing {
        content_types.push_str(&format!(
            "<Override PartName=\"/xl/drawings/drawing{drawing}.xml\" ContentType=\"{DRAWING_CONTENT_TYPE}\"/>"
        ));
    }
    content_types.push_str("</Types>");

    let root_rels = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\n<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>\n</Relationships>";

    let mut workbook_xml = String::new();
    workbook_xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n");
    workbook_xml.push_str("<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">");
    workbook_xml.push_str("<sheets>");
    for (index, sheet) in workbook.sheets.iter().enumerate() {
        let state_attr = match sheet.state {
            1 => " state=\"hidden\"",
            2 => " state=\"veryHidden\"",
            _ => "",
        };
        workbook_xml.push_str(&format!(
            "<sheet name=\"{}\" sheetId=\"{}\"{} r:id=\"rId{}\"/>",
            xml_escape(&sheet.name),
            index + 1,
            state_attr,
            index + 1
        ));
    }
    workbook_xml.push_str("</sheets></workbook>");

    let mut workbook_rels = String::new();
    workbook_rels.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n");
    workbook_rels.push_str("<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">");
    for index in 1..=workbook.sheets.len() {
        workbook_rels.push_str(&format!(
            "<Relationship Id=\"rId{index}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet{index}.xml\"/>"
        ));
    }
    workbook_rels.push_str(&format!(
        "<Relationship Id=\"rId{}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>",
        workbook.sheets.len() + 1
    ));
    workbook_rels.push_str("</Relationships>");

    struct SheetDrawing {
        drawing_xml: String,
        drawing_rels: String,
        sheet_rels: String,
    }
    let mut drawings: Vec<Option<SheetDrawing>> = Vec::with_capacity(workbook.sheets.len());
    for (sheet_index, sheet) in workbook.sheets.iter().enumerate() {
        let Some(drawing_no) = drawing_numbers[sheet_index] else {
            drawings.push(None);
            continue;
        };
        let mut rid_by_pib: HashMap<u32, String> = HashMap::new();
        let mut rel_entries: Vec<String> = Vec::new();
        let mut anchors = String::new();
        let mut shape_id = 1u32;
        for picture in &sheet.pictures {
            let Some(media_pos) = media_index.get(&picture.pib).copied() else {
                continue;
            };
            let rid = if let Some(existing) = rid_by_pib.get(&picture.pib).cloned() {
                existing
            } else {
                let rid = format!("rId{}", rel_entries.len() + 1);
                let (_, blip) = media_list[media_pos];
                rel_entries.push(format!(
                    "<Relationship Id=\"{rid}\" Type=\"{IMAGE_REL_TYPE}\" Target=\"../media/image{}.{}\"/>",
                    media_pos + 1,
                    blip.ext
                ));
                rid_by_pib.insert(picture.pib, rid.clone());
                rid
            };
            let pos = compute_anchor(sheet, picture);
            anchors.push_str(&anchor_xml(&pos, &rid, shape_id));
            shape_id += 1;
        }
        let drawing_xml = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<xdr:wsDr xmlns:xdr=\"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\n{anchors}</xdr:wsDr>"
        );
        let drawing_rels = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\n{}\n</Relationships>",
            rel_entries.join("\n")
        );
        let sheet_rels = format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\n<Relationship Id=\"rId1\" Type=\"{DRAWING_REL_TYPE}\" Target=\"../drawings/drawing{drawing_no}.xml\"/>\n</Relationships>"
        );
        drawings.push(Some(SheetDrawing {
            drawing_xml,
            drawing_rels,
            sheet_rels,
        }));
    }

    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    write_zip_entry(&mut zip, "[Content_Types].xml", content_types.as_bytes(), false)?;
    write_zip_entry(&mut zip, "_rels/.rels", root_rels.as_bytes(), false)?;
    write_zip_entry(&mut zip, "xl/workbook.xml", workbook_xml.as_bytes(), false)?;
    write_zip_entry(
        &mut zip,
        "xl/_rels/workbook.xml.rels",
        workbook_rels.as_bytes(),
        false,
    )?;
    write_zip_entry(&mut zip, "xl/styles.xml", styles_xml.as_bytes(), false)?;
    for (sheet_index, sheet) in workbook.sheets.iter().enumerate() {
        let drawing_ref = drawings[sheet_index].as_ref();
        let sheet_xml = render_sheet_xml(sheet, style_count, drawing_ref.is_some());
        let sheet_name = format!("xl/worksheets/sheet{}.xml", sheet_index + 1);
        write_zip_entry(&mut zip, &sheet_name, sheet_xml.as_bytes(), false)?;
        if let Some(drawing) = drawing_ref {
            let rels_name = format!("xl/worksheets/_rels/sheet{}.xml.rels", sheet_index + 1);
            write_zip_entry(&mut zip, &rels_name, drawing.sheet_rels.as_bytes(), false)?;
            let drawing_no = drawing_numbers[sheet_index].unwrap_or(0);
            let drawing_name = format!("xl/drawings/drawing{drawing_no}.xml");
            write_zip_entry(&mut zip, &drawing_name, drawing.drawing_xml.as_bytes(), false)?;
            let drawing_rels_name =
                format!("xl/drawings/_rels/drawing{drawing_no}.xml.rels");
            write_zip_entry(
                &mut zip,
                &drawing_rels_name,
                drawing.drawing_rels.as_bytes(),
                false,
            )?;
        }
    }
    for (index, (_, blip)) in media_list.iter().enumerate() {
        let media_name = format!("xl/media/image{}.{}", index + 1, blip.ext);
        write_zip_entry(&mut zip, &media_name, &blip.bytes, true)?;
    }
    zip.finish()
        .map(|cursor| cursor.into_inner())
        .map_err(|err| malformed(format!("zip: {err}")))
}

fn mime_for(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "tif" | "tiff" => Some("image/tiff"),
        "emf" => Some("image/x-emf"),
        "wmf" => Some("image/x-wmf"),
        _ => None,
    }
}
