//! T2-2「视觉样式转数据列」：把 `.xlsx` 里的合并单元格、底色与删除线还原成能排序的数据。
//!
//! calamine 只交值，`xl/styles.xml` 的填充色 / 删除线和 `<mergeCells>` 必须自己从 zip 里读。
//! 这里按行流式重写 CSV（不物化整张表），产物直接交给既有的开表管线，排序/筛选/导出/比对全部复用。

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;

use calamine::{Data, Reader as WorkbookReader};
use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use serde::Serialize;

use crate::engine;

/// 带样式的单元格上限：超过说明整片刷过底色，还原成列已经没有信息量，只可能是误选。
const MAX_MARK_CELLS: usize = 2_000_000;
/// 单个合并区的格子上限：更大的区间通常是整屏装饰，铺满只会造出假数据。
const MAX_MERGE_AREA: u64 = 100_000;

pub const FILL_COLUMN: &str = "_fill_color";
pub const STRIKE_COLUMN: &str = "_strikethrough";

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct NormalizeOptions {
    /// 合并区的值向下、向右铺满，得到干净的矩形表。
    pub unmerge: bool,
    /// 每行出现最多的填充色写入 `_fill_color`（`#RRGGBB`）。
    pub fill_color: bool,
    /// 行内有删除线单元格则 `_strikethrough` 为 `true`。
    pub strikethrough: bool,
    /// 清理零宽字符、全角空格、内嵌换行与首尾空白。
    pub clean: bool,
}

/// 默认四项全开：提示条的语义就是「这张表需要归一化」，逐项确认反而更累。
impl Default for NormalizeOptions {
    fn default() -> Self {
        Self { unmerge: true, fill_color: true, strikethrough: true, clean: true }
    }
}

/// 提示条要说的话：这张表里有多少只有 Excel 才看得见的数据。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarksReport {
    pub sheet: String,
    pub merged_ranges: u64,
    pub merged_cells: u64,
    pub colored_cells: u64,
    pub distinct_colors: u64,
    /// 按出现次数排序的前三种底色，让提示条能直接展示「标黄 / 标红」。
    pub top_colors: Vec<String>,
    pub strike_cells: u64,
    pub dirty_cells: u64,
    /// 四项全为零：这张表没有只有 Excel 才看得见的数据，提示条不必出现。
    pub clean: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizeResult {
    /// 归一化后的 CSV 路径，前端拿它重开会话即可，后续一切能力照旧。
    pub path: String,
    pub sheet: String,
    pub rows: u64,
    pub data_columns: u64,
    pub added_columns: Vec<String>,
    pub merged_filled_cells: u64,
    pub merges_skipped: u64,
    pub colored_rows: u64,
    pub strike_rows: u64,
    pub cleaned_cells: u64,
}

struct Merge {
    min_row: u32,
    min_col: u32,
    max_row: u32,
    max_col: u32,
}

struct Carry {
    until_row: u32,
    col: u32,
    value: String,
}

/// 一张工作表的视觉标记，坐标一律是表内绝对 0-based 行列。
struct SheetMarks {
    merges: Vec<Merge>,
    colors: HashMap<(u32, u32), String>,
    struck: BTreeSet<(u32, u32)>,
}

impl SheetMarks {
    fn empty() -> Self {
        Self { merges: Vec::new(), colors: HashMap::new(), struck: BTreeSet::new() }
    }
}

// ── 隐形字符 ────────────────────────────────────────────────────────

/// 值里是否带着 Excel 看不见、却会毁掉匹配与透视的字符。
pub fn text_needs_clean(text: &str) -> bool {
    text.chars()
        .any(|ch| matches!(ch, '\u{200b}'..='\u{200d}' | '\u{feff}' | '\u{3000}' | '\u{00a0}' | '\r' | '\n'))
        || text != text.trim()
}

/// 零宽字符删掉，全角空格 / 不间断空格 / 换行统一成一个空格，最后去掉首尾空白。
pub fn clean_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '\u{200b}'..='\u{200d}' | '\u{feff}' => {}
            '\u{3000}' | '\u{00a0}' | '\r' | '\n' => out.push(' '),
            other => out.push(other),
        }
    }
    out.trim().to_string()
}

// ── 坐标与颜色解析 ──────────────────────────────────────────────────

/// 去掉命名空间前缀，只留标签本地名（quick-xml 0.42 的名字都是 `str`）。
fn tag_local(name: &str) -> &str {
    match name.rfind(':') {
        Some(at) => &name[at + 1..],
        None => name,
    }
}

/// 属性原文。这里要的都是结构性取值（单元格坐标、样式索引、颜色、关系 Id），
/// 不含 XML 实体，直接读原值比归一化更少分配、也少一处依赖 `XmlVersion` 的写法。
fn attr_text(node: &BytesStart, key: &str) -> Option<String> {
    node.attributes()
        .with_checks(false)
        .flatten()
        .find(|a| tag_local(a.key.as_ref()) == key)
        .map(|a| a.value.into_owned())
}

/// `AB12` → `(11, 27)`，0-based 行列。
fn split_cell_ref(text: &str) -> Option<(u32, u32)> {
    let mut col: u32 = 0;
    let mut row: u32 = 0;
    let mut in_row = false;
    for ch in text.chars() {
        if ch.is_ascii_digit() {
            in_row = true;
            row = row * 10 + (ch as u32 - u32::from(b'0'));
        } else {
            if in_row {
                return None;
            }
            let letter = ch.to_ascii_uppercase() as u32;
            if !(u32::from(b'A')..=u32::from(b'Z')).contains(&letter) {
                return None;
            }
            col = col * 26 + (letter - u32::from(b'A') + 1);
        }
    }
    if col == 0 || row == 0 {
        return None;
    }
    Some((row - 1, col - 1))
}

/// `A3:B9` → `(min_row, min_col, max_row, max_col)`，端点乱序也会摆正。
fn split_range_ref(text: &str) -> Option<(u32, u32, u32, u32)> {
    let (first, last) = text.split_once(':')?;
    let (r1, c1) = split_cell_ref(first.trim())?;
    let (r2, c2) = split_cell_ref(last.trim())?;
    Some((r1.min(r2), c1.min(c2), r1.max(r2), c1.max(c2)))
}

/// `FFFFFF00`（ARGB）或 `FFFF00` → `#FFFF00`；拿不到 rgb 就返回 None。
///
/// 只认 `rgb`：`theme` / `indexed` 指向主题色板，脱离 `theme1.xml` 无法还原成确定色值，
/// 与其猜一个不如留空——填错的颜色比没有颜色更容易骗人。
fn normalise_rgb(text: &str) -> Option<String> {
    let hex = text.trim();
    let digits = match hex.len() {
        8 => &hex[2..],
        6 => hex,
        _ => return None,
    };
    if !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let upper = digits.to_ascii_uppercase();
    Some(format!("#{upper}"))
}

// ── xlsx 部件定位 ───────────────────────────────────────────────────

fn read_part(zip: &mut zip::ZipArchive<File>, name: &str) -> Option<Vec<u8>> {
    let mut file = zip.by_name(name).ok()?;
    let mut buf = Vec::new();
    file.read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// 顺序扫过 XML 的每个开始/自关闭标签，第一个给出 `Some` 的结果即为返回值。
fn parse_xml<T>(bytes: &[u8], mut visit: impl FnMut(&BytesStart) -> Option<T>) -> Option<T> {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return None;
    };
    let mut reader = Reader::from_str(text);
    loop {
        match reader.read_event() {
            Ok(Event::Start(node)) | Ok(Event::Empty(node)) => {
                if let Some(out) = visit(&node) {
                    return Some(out);
                }
            }
            Ok(Event::Eof) | Err(_) => return None,
            _ => {}
        }
    }
}

/// 第 `index` 张工作表（按 `<sheets>` 文档序，与 calamine 的 `sheet_names()` 同序同数）
/// 在 zip 里的部件路径。按序号而不是按名字匹配：名字要过 XML 实体，路径不用。
fn sheet_part(zip: &mut zip::ZipArchive<File>, index: usize) -> Result<String, String> {
    let workbook = read_part(zip, "xl/workbook.xml").ok_or("NOT_XLSX")?;
    let rels = read_part(zip, "xl/_rels/workbook.xml.rels").ok_or("NOT_XLSX")?;
    let mut counted = 0usize;
    let target_id = parse_xml(&workbook, |node| {
        if tag_local(node.name().as_ref()) != "sheet" {
            return None;
        }
        if counted == index {
            node.attributes()
                .with_checks(false)
                .flatten()
                .find(|a| a.key.as_ref().ends_with(":id"))
                .map(|a| a.value.into_owned())
        } else {
            counted += 1;
            None
        }
    })
    .ok_or("NO_SHEET")?;
    let target = rels_target(&rels, &target_id).ok_or("NO_SHEET")?;
    Ok(if let Some(absolute) = target.strip_prefix('/') {
        absolute.to_string()
    } else {
        format!("xl/{target}")
    })
}

/// `.rels` 里 `Id` 对应的那条 `Target`；相对写法留给调用方补 `xl/`。
fn rels_target(rels: &[u8], target_id: &str) -> Option<String> {
    parse_xml(rels, |node| {
        if tag_local(node.name().as_ref()) != "Relationship" {
            return None;
        }
        if attr_text(node, "Id").as_deref() == Some(target_id) {
            attr_text(node, "Target")
        } else {
            None
        }
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum StyleSection {
    None,
    Fonts,
    Fills,
    CellXfs,
}

/// `xl/styles.xml` → 每条 `cellXfs` 的 (底色, 删除线)，按 `s` 属性下标取用。
fn load_styles(zip: &mut zip::ZipArchive<File>) -> Vec<(Option<String>, bool)> {
    let Some(xml) = read_part(zip, "xl/styles.xml") else {
        return Vec::new();
    };
    let Ok(text) = std::str::from_utf8(&xml) else {
        return Vec::new();
    };
    let mut fills: Vec<Option<String>> = Vec::new();
    let mut strikes: Vec<bool> = Vec::new();
    let mut xfs: Vec<(u32, u32)> = Vec::new();
    let mut section = StyleSection::None;
    let mut pending_fill: Option<String> = None;
    let mut pending_strike = false;

    let mut reader = Reader::from_str(text);
    loop {
        // `open` 为 false 表示自关闭标签：`<fill/>` / `<font/>` 没有子元素，也要立刻入表。
        let (node, open) = match reader.read_event() {
            Ok(Event::Start(node)) => (node, true),
            Ok(Event::Empty(node)) => (node, false),
            Ok(Event::End(node)) => {
                match (section, tag_local(node.name().as_ref())) {
                    (_, "fonts" | "fills" | "cellXfs") => section = StyleSection::None,
                    (StyleSection::Fonts, "font") => strikes.push(pending_strike),
                    (StyleSection::Fills, "fill") => fills.push(pending_fill.take()),
                    _ => {}
                }
                continue;
            }
            Ok(Event::Eof) => break,
            Err(_) => return Vec::new(),
            _ => continue,
        };
        let name = node.name();
        let tag = tag_local(name.as_ref());
        match section {
            StyleSection::Fonts => match tag {
                "font" => {
                    pending_strike = false;
                    if !open {
                        strikes.push(false);
                    }
                }
                // `<strike/>` 与 `<strike val="1"/>` 都是删除线；`val="0"`/`"false"` 才是关。
                "strike" => {
                    if !matches!(attr_text(&node, "val").as_deref(), Some("0") | Some("false")) {
                        pending_strike = true;
                    }
                }
                _ => {}
            },
            StyleSection::Fills => match tag {
                "fill" => {
                    pending_fill = None;
                    if !open {
                        fills.push(None);
                    }
                }
                "patternFill" => {
                    if attr_text(&node, "patternType").as_deref() == Some("none") {
                        pending_fill = None;
                    }
                }
                "fgColor" => {
                    if let Some(rgb) = attr_text(&node, "rgb").as_deref().and_then(normalise_rgb) {
                        pending_fill = Some(rgb);
                    }
                }
                _ => {}
            },
            // 只有 <cellXfs> 里的 <xf> 是「单元格实际用的样式」；<cellStyleXfs> 是命名样式，忽略。
            StyleSection::CellXfs if tag == "xf" => {
                let fill_id = attr_text(&node, "fillId").and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
                let font_id = attr_text(&node, "fontId").and_then(|v| v.parse::<u32>().ok()).unwrap_or(0);
                xfs.push((fill_id, font_id));
            }
            StyleSection::None => {
                section = match tag {
                    "fonts" => StyleSection::Fonts,
                    "fills" => StyleSection::Fills,
                    "cellXfs" => StyleSection::CellXfs,
                    _ => StyleSection::None,
                };
            }
            _ => {}
        }
    }

    xfs.into_iter()
        .map(|(fill_id, font_id)| {
            let color = fills.get(fill_id as usize).cloned().flatten();
            let struck = strikes.get(font_id as usize).copied().unwrap_or(false);
            (color, struck)
        })
        .collect()
}

fn read_marks(
    zip: &mut zip::ZipArchive<File>,
    part: &str,
    styles: &[(Option<String>, bool)],
) -> Result<SheetMarks, String> {
    // 工作表部件解出来能比整个进程的驻留内存还大，套着 BufReader 一个事件一个事件地过，
    // 绝不落一整份 xml 到内存——大表本来就是这功能的主场。
    let Ok(entry) = zip.by_name(part) else {
        return Err("NO_WORKSHEET".to_string());
    };
    let mut marks = SheetMarks::empty();
    let mut reader = Reader::from_reader(BufReader::new(entry));
    let mut buf = Vec::new();
    loop {
        // 读到解析不动就收尾，不整单拒绝：值域已经由 calamine 取全，
        // 样式列缺几格只是信息少一点，比让用户拿不到这张表好。
        let node = match reader.read_event_into(&mut buf) {
            Ok(Event::Start(node)) | Ok(Event::Empty(node)) => node,
            Ok(Event::Eof) => break,
            Err(_) => break,
            _ => {
                buf.clear();
                continue;
            }
        };
        match tag_local(node.name().as_ref()) {
            "c" => {
                if let Some(cell) = attr_text(&node, "r").as_deref().and_then(split_cell_ref) {
                    let style = attr_text(&node, "s").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
                    if let Some((color, struck)) = styles.get(style).cloned() {
                        if struck {
                            marks.struck.insert(cell);
                        }
                        if let Some(color) = color {
                            if marks.colors.len() >= MAX_MARK_CELLS {
                                return Err("MARKS_TOO_MANY".to_string());
                            }
                            marks.colors.insert(cell, color);
                        }
                    }
                }
            }
            "mergeCell" => {
                if let Some((min_row, min_col, max_row, max_col)) =
                    attr_text(&node, "ref").as_deref().and_then(split_range_ref)
                {
                    marks.merges.push(Merge { min_row, min_col, max_row, max_col });
                }
            }
            _ => {}
        }
        buf.clear();
    }
    Ok(marks)
}

/// 选表：返回 (calamine 用的表名, 它在 `<sheets>` 里的序号)。
fn pick_sheet(sheets: &[String], wanted: Option<&str>) -> Result<(String, usize), String> {
    if sheets.is_empty() {
        return Err("NO_WORKSHEET".to_string());
    }
    match wanted {
        Some(name) => sheets
            .iter()
            .position(|s| s == name)
            .map(|index| (name.to_string(), index))
            .ok_or_else(|| "NO_SHEET".to_string()),
        None => Ok((sheets[0].clone(), 0)),
    }
}

/// 打开 xlsx 并读标记，值域用 calamine 的已用区间，样式与合并区自己解析。
struct Opened {
    range: calamine::Range<Data>,
    active: String,
    marks: SheetMarks,
}

fn open_marks(path: &Path, sheet: Option<&str>) -> Result<Opened, String> {
    let mut workbook = calamine::open_workbook_auto(path).map_err(|_| "NOT_XLSX".to_string())?;
    let sheets = workbook.sheet_names();
    let (active, index) = pick_sheet(&sheets, sheet)?;
    let range = workbook.worksheet_range(&active).map_err(|e| format!("MALFORMED: {e}"))?;
    let file = File::open(path).map_err(|e| format!("IO_ERROR: {e}"))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| "NOT_XLSX".to_string())?;
    let part = sheet_part(&mut zip, index)?;
    let styles = load_styles(&mut zip);
    let marks = read_marks(&mut zip, &part, &styles)?;
    Ok(Opened { range, active, marks })
}

/// 只数标记、不写文件：开表后的提示条用它。
pub fn scan(path: &Path, sheet: Option<&str>) -> Result<MarksReport, String> {
    let Opened { range, active, marks } = open_marks(path, sheet)?;
    let (start_row, start_col) = range.start().unwrap_or((0, 0));
    let (height, width) = range.get_size();
    let in_used = |row: u32, col: u32| {
        row >= start_row && col >= start_col && ((row - start_row) as usize) < height && ((col - start_col) as usize) < width
    };

    let mut color_counts: HashMap<&String, u64> = HashMap::new();
    for (cell, color) in &marks.colors {
        if in_used(cell.0, cell.1) {
            *color_counts.entry(color).or_insert(0) += 1;
        }
    }
    let mut ranked: Vec<(&String, u64)> = color_counts.iter().map(|(color, count)| (*color, *count)).collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    let colored_cells: u64 = color_counts.values().sum();

    let merged: Vec<&Merge> = marks.merges.iter().filter(|m| in_used(m.min_row, m.min_col)).collect();
    let merged_cells: u64 = merged
        .iter()
        .map(|m| u64::from(m.max_row - m.min_row + 1) * u64::from(m.max_col - m.min_col + 1))
        .sum();
    let strike_cells = marks.struck.iter().filter(|(row, col)| in_used(*row, *col)).count() as u64;

    let mut dirty_cells = 0u64;
    for r in 0..height as u32 {
        for c in 0..width as u32 {
            if let Some(Data::String(text)) = range.get((r as usize, c as usize)) {
                if text_needs_clean(text) {
                    dirty_cells += 1;
                }
            }
        }
    }

    Ok(MarksReport {
        sheet: active,
        merged_ranges: merged.len() as u64,
        merged_cells,
        colored_cells,
        distinct_colors: color_counts.len() as u64,
        top_colors: ranked.iter().take(3).map(|(color, _)| (*color).clone()).collect(),
        strike_cells,
        dirty_cells,
        clean: merged.is_empty() && colored_cells == 0 && strike_cells == 0 && dirty_cells == 0,
    })
}

/// 行内出现次数最多的底色；并列时取列号最小的那个，保证同一份文件每次结果一致。
fn dominant_color(entries: &[(u32, String)]) -> Option<String> {
    let mut tally: Vec<(&String, u32, u32)> = Vec::new();
    for (col, color) in entries {
        match tally.iter_mut().find(|(known, _, _)| *known == color) {
            Some(slot) => {
                slot.1 += 1;
                slot.2 = slot.2.min(*col);
            }
            None => tally.push((color, 1, *col)),
        }
    }
    tally.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.2.cmp(&b.2)));
    tally.first().map(|(color, _, _)| (*color).clone())
}

/// 按选项把标记写回数据，产出一份可以直接当作新表打开的 UTF-8 CSV。
pub fn apply(path: &Path, sheet: Option<&str>, dest: &Path, opts: &NormalizeOptions) -> Result<NormalizeResult, String> {
    let Opened { range, active, marks } = open_marks(path, sheet)?;
    let (start_row, start_col) = range.start().unwrap_or((0, 0));
    let (height, width) = range.get_size();
    if height == 0 || width == 0 {
        return Err("EMPTY_FILE".to_string());
    }

    // 标记先按行分桶，主循环只做一次查表，不必逐格哈希。表外的装饰色不算数据。
    let in_used = |row: u32, col: u32| {
        row >= start_row && col >= start_col && ((row - start_row) as usize) < height && ((col - start_col) as usize) < width
    };
    let mut colors_by_row: BTreeMap<u32, Vec<(u32, String)>> = BTreeMap::new();
    for ((row, col), color) in &marks.colors {
        if in_used(*row, *col) {
            colors_by_row.entry(*row).or_default().push((*col, color.clone()));
        }
    }
    for entries in colors_by_row.values_mut() {
        entries.sort_by_key(|(col, _)| *col);
    }
    let strike_rows: BTreeSet<u32> = marks
        .struck
        .iter()
        .filter(|(row, col)| in_used(*row, *col))
        .map(|(row, _)| *row)
        .collect();
    let mut merges_by_start: BTreeMap<u32, Vec<&Merge>> = BTreeMap::new();
    for merge in &marks.merges {
        merges_by_start.entry(merge.min_row).or_default().push(merge);
    }

    if let Some(parent) = dest.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(parent).map_err(|e| format!("IO_ERROR: {e}"))?;
    }
    let file = File::create(dest).map_err(|e| format!("IO_ERROR: {e}"))?;
    let mut writer = BufWriter::new(file);

    let mut added: Vec<String> = Vec::new();
    if opts.fill_color {
        added.push(FILL_COLUMN.to_string());
    }
    if opts.strikethrough {
        added.push(STRIKE_COLUMN.to_string());
    }

    let mut carries: Vec<Carry> = Vec::new();
    let mut rows = 0u64;
    let mut merged_filled_cells = 0u64;
    let mut merges_skipped = 0u64;
    let mut colored_rows = 0u64;
    let mut strike_rows_out = 0u64;
    let mut cleaned_cells = 0u64;

    for r in 0..height as u32 {
        let absolute_row = start_row + r;
        let mut row: Vec<String> = (0..width as u32)
            .map(|c| match range.get((r as usize, c as usize)) {
                Some(value) => engine::calamine_cell_text(value),
                None => String::new(),
            })
            .collect();
        if opts.clean {
            for cell in &mut row {
                if text_needs_clean(cell) {
                    *cell = clean_text(cell);
                    cleaned_cells += 1;
                }
            }
        }

        if opts.unmerge {
            carries.retain(|carry| carry.until_row >= absolute_row && carry.col >= start_col);
            if let Some(starting) = merges_by_start.get(&absolute_row) {
                for merge in starting {
                    // 起点在数据区之外，或区域大得像整屏装饰：都不铺，只记账。
                    let area = u64::from(merge.max_row - merge.min_row + 1) * u64::from(merge.max_col - merge.min_col + 1);
                    if !in_used(merge.min_row, merge.min_col) || area > MAX_MERGE_AREA {
                        merges_skipped += 1;
                        continue;
                    }
                    let Some(anchor) = row.get((merge.min_col - start_col) as usize) else {
                        continue;
                    };
                    if anchor.is_empty() {
                        continue;
                    }
                    for col in merge.min_col..=merge.max_col {
                        carries.push(Carry { until_row: merge.max_row, col, value: anchor.clone() });
                    }
                }
            }
            for carry in &carries {
                let Some(cell) = row.get_mut((carry.col - start_col) as usize) else {
                    continue;
                };
                if cell.is_empty() {
                    *cell = carry.value.clone();
                    merged_filled_cells += 1;
                }
            }
        }

        let mut out = std::mem::take(&mut row);
        if !added.is_empty() {
            if r == 0 {
                out.extend(added.iter().cloned());
            } else {
                let color = if opts.fill_color {
                    dominant_color(colors_by_row.get(&absolute_row).map(Vec::as_slice).unwrap_or(&[]))
                } else {
                    None
                };
                let struck = opts.strikethrough && strike_rows.contains(&absolute_row);
                if color.is_some() {
                    colored_rows += 1;
                }
                if struck {
                    strike_rows_out += 1;
                }
                if opts.fill_color {
                    out.push(color.unwrap_or_default());
                }
                if opts.strikethrough {
                    out.push(if struck { "true" } else { "false" }.to_string());
                }
            }
        }
        engine::write_csv_row(&mut writer, &out, b',', false).map_err(|e| format!("IO_ERROR: {e}"))?;
        rows += 1;
    }
    writer.flush().map_err(|e| format!("IO_ERROR: {e}"))?;

    Ok(NormalizeResult {
        path: dest.to_string_lossy().into_owned(),
        sheet: active,
        rows,
        data_columns: width as u64,
        added_columns: added,
        merged_filled_cells,
        merges_skipped,
        colored_rows,
        strike_rows: strike_rows_out,
        cleaned_cells,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use rust_xlsxwriter::{Color, Format, Workbook};
    use std::path::PathBuf;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rocktier-table-{}-{}", tag, std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// 一张「业务人员真实会用 Excel 做的表」：合并区、标黄、删除线、隐形字符各来一处。
    fn sample_workbook(path: &Path) {
        let mut workbook = Workbook::new();
        let worksheet = workbook.add_worksheet();
        let yellow = Format::new().set_background_color(Color::RGB(0x00FFFF00));
        let struck = Format::new().set_font_strikethrough();
        let plain = Format::new();

        worksheet.write_with_format(0, 0, "季度", &plain).unwrap();
        worksheet.write_with_format(0, 1, "项目", &plain).unwrap();
        worksheet.write_with_format(0, 2, "金额", &plain).unwrap();
        worksheet.merge_range(1, 0, 3, 0, "Q1", &plain).unwrap();
        worksheet.write_with_format(1, 1, "已审合同", &yellow).unwrap();
        worksheet.write_with_format(1, 2, 1200, &plain).unwrap();
        worksheet.write_with_format(2, 1, "作废预算", &struck).unwrap();
        worksheet.write_with_format(2, 2, 900, &plain).unwrap();
        worksheet.write_with_format(3, 1, "  尾款\u{200b}\n说明 ", &plain).unwrap();
        worksheet.write_with_format(3, 2, 300, &plain).unwrap();
        workbook.save(path).unwrap();
    }

    fn csv_lines(path: &Path) -> Vec<String> {
        fs::read_to_string(path).unwrap().lines().map(|line| line.to_string()).collect()
    }

    #[test]
    fn invisible_characters_are_detected_and_removed() {
        assert!(text_needs_clean("  尾款\u{200b}\n说明 "));
        assert!(text_needs_clean("全角　空格"));
        assert!(!text_needs_clean("普通文本"));
        assert_eq!(clean_text("  尾款\u{200b}\n说明 "), "尾款 说明");
        assert_eq!(clean_text("a\u{feff}b"), "ab");
    }

    #[test]
    fn cell_references_and_colors_round_trip() {
        assert_eq!(split_cell_ref("A1"), Some((0, 0)));
        assert_eq!(split_cell_ref("AB12"), Some((11, 27)));
        assert_eq!(split_cell_ref("B"), None);
        assert_eq!(split_range_ref("A3:B9"), Some((2, 0, 8, 1)));
        assert_eq!(split_range_ref("B9:A3"), Some((2, 0, 8, 1)));
        assert_eq!(normalise_rgb("FFFFFF00").as_deref(), Some("#FFFF00"));
        assert_eq!(normalise_rgb("ff0000").as_deref(), Some("#FF0000"));
        assert_eq!(normalise_rgb("auto"), None);
        assert_eq!(tag_local("x:cellXfs"), "cellXfs");
        assert_eq!(tag_local("sheet"), "sheet");
    }

    #[test]
    fn scan_counts_merges_colors_and_strikes() {
        let dir = temp_dir("scan");
        let src = dir.join("marks.xlsx");
        sample_workbook(&src);
        let report = scan(&src, None).unwrap();
        assert_eq!(report.merged_ranges, 1, "one merged block expected");
        assert_eq!(report.merged_cells, 3, "the block covers three cells");
        assert_eq!(report.top_colors, vec!["#FFFF00".to_string()]);
        assert!(report.strike_cells >= 1, "strike cell missing");
        assert!(report.dirty_cells >= 1, "dirty cell missing");
        assert!(!report.clean);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_fills_merges_and_appends_style_columns() {
        let dir = temp_dir("apply");
        let src = dir.join("marks.xlsx");
        sample_workbook(&src);
        let dest = dir.join("normalized.csv");
        let result = apply(&src, None, &dest, &NormalizeOptions::default()).unwrap();
        assert_eq!(result.rows, 4);
        assert_eq!(result.added_columns, vec![FILL_COLUMN.to_string(), STRIKE_COLUMN.to_string()]);
        // A2:A4 合并块里 A3、A4 两格靠铺满拿到 Q1。
        assert_eq!(result.merged_filled_cells, 2, "merged fill count wrong");
        assert_eq!(result.merges_skipped, 0);
        assert_eq!(result.colored_rows, 1);
        assert_eq!(result.strike_rows, 1);
        assert_eq!(result.cleaned_cells, 1);

        let lines = csv_lines(&dest);
        assert_eq!(lines[0], "季度,项目,金额,_fill_color,_strikethrough");
        assert_eq!(lines[1], "Q1,已审合同,1200,#FFFF00,false");
        assert_eq!(lines[2], "Q1,作废预算,900,,true");
        assert_eq!(lines[3], "Q1,尾款 说明,300,,false");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn options_switch_off_leaves_the_marks_untouched() {
        let dir = temp_dir("off");
        let src = dir.join("marks.xlsx");
        sample_workbook(&src);
        let dest = dir.join("clean-only.csv");
        let opts = NormalizeOptions { unmerge: false, fill_color: false, strikethrough: false, clean: true };
        let result = apply(&src, None, &dest, &opts).unwrap();
        assert!(result.added_columns.is_empty());
        assert_eq!(result.merged_filled_cells, 0);
        assert_eq!(result.cleaned_cells, 1);
        let lines = csv_lines(&dest);
        assert_eq!(lines[0], "季度,项目,金额");
        assert_eq!(lines[1], "Q1,已审合同,1200");
        assert_eq!(lines[2], ",作废预算,900");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_csv_and_unknown_sheet() {
        let dir = temp_dir("reject");
        let csv = dir.join("plain.csv");
        fs::write(&csv, b"a,b\n1,2\n").unwrap();
        assert_eq!(scan(&csv, None).err().as_deref(), Some("NOT_XLSX"));
        let xlsx = dir.join("marks.xlsx");
        sample_workbook(&xlsx);
        assert_eq!(scan(&xlsx, Some("不存在")).err().as_deref(), Some("NO_SHEET"));
        let _ = fs::remove_dir_all(&dir);
    }
}
