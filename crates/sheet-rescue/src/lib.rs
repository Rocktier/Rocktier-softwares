//! `sheet-rescue` 内核：把「导出的电子表格里型号/编号/条码被当成数字存了」
//! 这一类读数损坏，在本地读回成原样文本，并给出可核对的改动清单。
//!
//! # 边界
//! - 输入是 `.xlsx`（OOXML）包时，输出仍是 `.xlsx`：**除被改单元格、派生样式
//!   条目与新增的浮动图片部件（drawing / rels / `[Content_Types]` 补项）之外，
//!   其余字节一字不改**。不做「读一遍再用写手重写」的事，那会把条件格式、
//!   图表、批注、共享公式等本内核不认识的东西一起抹平。
//! - 输入是老 `.xls`（OLE2 复合文档 + BIFF8）时，整份转成标准 `.xlsx`：单元格
//!   文本与数值、行列尺寸、合并格、常见字体/边框/填充/数字格式、以及按原位
//!   锚定的浮动图片；公式带缓存结果，图表/宏/透视表等不搬。转换后的包可用
//!   同一流程再次核验。
//! - 全程无网络、无落盘、无服务端参与。同一份逻辑既给 Web Worker 用（编成
//!   `.wasm`），也给桌面端 `Rocktier Table` 用。
//!
//! # Phase 1 覆盖的两类损坏
//! - 读数损坏（[`protect`]）：15 位以上有效数字被双精度截断、`2025-01-02`
//!   被认成日期、`1E5` 被认成科学计数法、前导零被吞——把格子锁回原样文本。
//! - 格内嵌图（`images`）：新版表源的 `xl/richData` `vm` 绑定与图片函数公式
//!   （`DISPIMG("ID_…")`，配套 `xl/cellimages.xml`）——把格子里的图片抬成
//!   传统 `xl/drawings` 浮动图片，锚在所在格子范围内，媒体沿用原
//!   `xl/media/*`、不重编码。

pub mod protect;

mod images;
mod sheet;
mod styles;
mod xls;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Cursor, Read, Write};

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;
use zip::read::ZipArchive;
use zip::write::{FileOptions, ZipWriter};
use zip::CompressionMethod;

/// 本 crate 一律用 `Cursor<&[u8]>` 打开输入包，helper 直接钉死这个具体类型，
/// 免得为一次调用铺一层泛型。
type Package<'a> = ZipArchive<Cursor<&'a [u8]>>;

/// 单个被改单元格的记录，供前端「缩略图 ↔ 单元格」核对条直接渲染。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Change {
    /// 工作表名（取自包内的 workbook 定义，读不到时退回包内路径）
    pub sheet: String,
    /// 单元格坐标，如 `B7`
    pub cell: String,
    /// 被改写的原始存储值文本（仍是文件里的字面量，不含实体反转义）
    pub value: String,
    /// 命中的判据名，见 [`protect::protection_reason`] 与 `images` 的两个判据
    pub reason: &'static str,
}

/// 一次 rescue 的结果汇总。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Report {
    /// 扫过的工作表数
    pub sheets: usize,
    /// 被锁成文本的单元格数
    pub locked: usize,
    /// 被抬成浮动图片的格内嵌图数（老 `.xls` 转换时是摆好的图片张数）
    pub images: usize,
    /// 输入是老 `.xls`，整份转成了 `.xlsx`；此时 `changes` 为空，`images` 是
    /// 摆好的图片张数
    pub converted: bool,
    /// 按判据聚合的条数，按条数从多到少排列
    pub reasons: Vec<(&'static str, usize)>,
    /// 明细，最多 [`MAX_CHANGES`] 条；超出时 `truncated` 为真
    pub changes: Vec<Change>,
    /// `changes` 是否被截断
    pub truncated: bool,
}

impl Report {
    fn is_clean(&self) -> bool {
        !self.converted && self.locked == 0 && self.images == 0
    }
}

/// `Report::changes` 的上限。Web Worker 跑在 WASM32（4 GB 地址空间，实际可用
/// 远小于此）里，一个十万行的表如果每条改动都带三个字符串会把内存吃掉一大块，
/// 而核对条本身只需要人眼能扫过去的那几十条。
const MAX_CHANGES: usize = 1_000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Error {
    /// 不是 `.xlsx` 包也不是老 `.xls` 容器：纯 CSV 改了后缀，或文件已损坏
    NotXlsx,
    /// 包里/老格式里没有一张工作表
    NoWorksheet,
    /// 结构读不下去，或包内条目写不出去
    Malformed(String),
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::NotXlsx => f.write_str("NOT_XLSX"),
            Error::NoWorksheet => f.write_str("NO_WORKSHEET"),
            Error::Malformed(detail) => write!(f, "MALFORMED: {detail}"),
        }
    }
}

impl std::error::Error for Error {}

pub struct Output {
    /// 修好的完整 `.xlsx` 字节。没有需要改的地方时就是输入的原样字节；
    /// 老 `.xls` 输入则总是新转出的 `.xlsx`
    pub bytes: Vec<u8>,
    pub report: Report,
}

/// 快速判断输入是否 OOXML 包（zip 起始 `PK\x03\x04`），用于调用方在
/// 真正的解码之前先给出「这是老格式还是坏了」的区别。
pub fn is_xlsx(input: &[u8]) -> bool {
    input.starts_with(b"PK\x03\x04")
}

/// 快速判断输入是否老 `.xls` 容器（OLE2 复合文档起始 `D0 CF 11 E0 A1 B1 1A E1`）。
pub fn is_xls(input: &[u8]) -> bool {
    xls::is_xls(input)
}

/// 读入一个 `.xlsx` 或老 `.xls`，把读数损坏的数值单元格锁成文本 / 把格内
/// 嵌图抬成浮动图片，产出标准 `.xlsx` 与改动清单；老 `.xls` 则整份转成
/// `.xlsx`，转换后的图片与工作表数记入报告。
pub fn rescue(input: &[u8]) -> Result<Output, Error> {
    if xls::is_xls(input) {
        return xls::convert(input);
    }
    let mut archive = ZipArchive::new(Cursor::new(input)).map_err(|_| Error::NotXlsx)?;
    // zip 9 的 `by_index` 返 `ZipFile<'_>`（借用 archive），迭代器闭包带不出去，
    // 所以这里用普通 for 循环逐条取名字。
    let mut names: Vec<String> = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        let file = archive
            .by_index(index)
            .map_err(|err| Error::Malformed(format!("entry {index}: {err}")))?;
        if let Ok(name) = file.name() {
            names.push(name.into_owned());
        }
    }
    let worksheets: Vec<String> = names
        .iter()
        .filter(|n| is_worksheet_part(n))
        .cloned()
        .collect();
    if worksheets.is_empty() {
        return Err(Error::NoWorksheet);
    }
    let labels = sheet_labels(&mut archive, &worksheets);
    let name_set: HashSet<String> = names.iter().cloned().collect();
    let image_index = images::ImageIndex::load(&mut archive, &name_set)?;

    let mut styles: Option<styles::Styles> = match read_entry(&mut archive, "xl/styles.xml") {
        Ok(Some(bytes)) => styles::Styles::load(&bytes),
        Ok(None) => None,
        Err(err) => return Err(err),
    };

    let mut replaced: HashMap<String, Vec<u8>> = HashMap::new();
    let mut additions: Vec<(String, Vec<u8>)> = Vec::new();
    let mut placements: Vec<(String, Vec<images::Placement>)> = Vec::new();
    let mut all: Vec<Change> = Vec::new();
    for part in &worksheets {
        let Some(bytes) = read_entry(&mut archive, part)? else {
            continue;
        };
        let label = labels
            .get(part.as_str())
            .cloned()
            .unwrap_or_else(|| part.rsplit('/').next().unwrap_or(part.as_str()).to_string());
        let edit = sheet::rewrite(&bytes, &label, &mut styles, &image_index)?;
        if !edit.placements.is_empty() {
            placements.push((part.clone(), edit.placements));
        }
        if !edit.changes.is_empty() {
            all.extend(edit.changes);
            replaced.insert(part.clone(), edit.bytes);
        }
    }

    let image_cells = all
        .iter()
        .filter(|change| images::is_image_reason(change.reason))
        .count();
    let locked = all.len() - image_cells;
    let mut tally: BTreeMap<&'static str, usize> = BTreeMap::new();
    for change in &all {
        *tally.entry(change.reason).or_insert(0) += 1;
    }
    let mut reasons: Vec<(&'static str, usize)> = tally.into_iter().collect();
    reasons.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(b.0)));
    let truncated = all.len() > MAX_CHANGES;
    all.truncate(MAX_CHANGES);
    let report = Report {
        sheets: worksheets.len(),
        locked,
        images: image_cells,
        converted: false,
        reasons,
        changes: all,
        truncated,
    };

    // 没有要改的东西就把原字节交回去：保证「干净文件进，干净文件出」是逐字
    // 相同的，前端可以放心地用它做前后哈希对比。
    if report.is_clean() {
        return Ok(Output {
            bytes: input.to_vec(),
            report,
        });
    }

    images::plan(
        &mut archive,
        &name_set,
        &placements,
        &mut replaced,
        &mut additions,
    )?;
    let styles_bytes = styles.as_ref().map(styles::Styles::render);
    let bytes = rebuild(input, &replaced, styles_bytes, &additions)?;
    Ok(Output { bytes, report })
}

fn is_worksheet_part(name: &str) -> bool {
    name.starts_with("xl/worksheets/") && name.ends_with(".xml")
}

/// 包内条目 → workbook 里的真实表名。顺序与 `r:id` 都由
/// `xl/_rels/workbook.xml.rels` 权威给出，不按文件名猜序号：核对条上写错表名
/// 比写不出来更坏。读不到关系时退回条目名（`sheet1.xml`），调用方仍能定位。
fn sheet_labels(archive: &mut Package<'_>, worksheets: &[String]) -> HashMap<String, String> {
    let mut labels = HashMap::new();
    let Ok(Some(rels)) = read_entry(archive, "xl/_rels/workbook.xml.rels") else {
        for part in worksheets {
            let stem = part.rsplit('/').next().unwrap_or(part.as_str()).to_string();
            labels.insert(part.clone(), stem);
        }
        return labels;
    };
    let Ok(Some(workbook)) = read_entry(archive, "xl/workbook.xml") else {
        return labels;
    };
    let targets = relationship_targets(&rels);
    for (name, rid) in sheet_entries(&workbook) {
        let Some(target) = targets.get(rid.as_str()) else {
            continue;
        };
        let part = normalize_target(target);
        if worksheets.contains(&part) {
            labels.insert(part, name);
        }
    }
    labels
}

fn read_entry<R: Read + std::io::Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<Option<Vec<u8>>, Error> {
    let mut file = match archive.by_name(name) {
        Ok(file) => file,
        Err(zip::result::ZipError::FileNotFound) => return Ok(None),
        Err(err) => return Err(Error::Malformed(format!("{name}: {err}"))),
    };
    let mut buf = Vec::new();
    file.read_to_end(&mut buf)
        .map_err(|err| Error::Malformed(format!("{name}: {err}")))?;
    Ok(Some(buf))
}

fn relationship_targets(xml: &[u8]) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let Ok(text) = std::str::from_utf8(xml) else {
        return out;
    };
    let mut reader = Reader::from_str(text);
    loop {
        match reader.read_event() {
            Err(_) => break,
            Ok(Event::Eof) => break,
            Ok(Event::Start(e) | Event::Empty(e))
                if tag_local(e.name().as_ref()) == "Relationship" =>
            {
                let mut id = String::new();
                let mut target = String::new();
                if let Ok(attrs) = collect_attrs(&e) {
                    for (key, value) in &attrs {
                        if key == "Id" {
                            id = value.clone();
                        } else if key == "Target" {
                            target = value.clone();
                        }
                    }
                }
                if !id.is_empty() && !target.is_empty() {
                    out.insert(id, target);
                }
            }
            _ => {}
        }
    }
    out
}

fn sheet_entries(xml: &[u8]) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let Ok(text) = std::str::from_utf8(xml) else {
        return out;
    };
    let mut reader = Reader::from_str(text);
    loop {
        match reader.read_event() {
            Err(_) => break,
            Ok(Event::Eof) => break,
            Ok(Event::Empty(e) | Event::Start(e)) if tag_local(e.name().as_ref()) == "sheet" => {
                let mut name = String::new();
                let mut rid = String::new();
                if let Ok(attrs) = collect_attrs(&e) {
                    for (key, value) in &attrs {
                        if key == "name" {
                            name = value.clone();
                        } else if key.ends_with(":id") || key == "id" {
                            rid = value.clone();
                        }
                    }
                }
                if !name.is_empty() && !rid.is_empty() {
                    out.push((name, rid));
                }
            }
            _ => {}
        }
    }
    out
}

/// rels 的 Target 是相对 `xl/` 的路径（`worksheets/sheet1.xml`），也可能是绝对
/// 路径或带 `../`。归一化成 zip 里的实际条目名。
fn normalize_target(target: &str) -> String {
    let trimmed = target.trim_start_matches('/');
    let joined = if trimmed.starts_with("xl/") {
        trimmed.to_string()
    } else {
        format!("xl/{trimmed}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for seg in joined.split('/') {
        match seg {
            "." | "" => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

fn rebuild(
    input: &[u8],
    replaced: &HashMap<String, Vec<u8>>,
    styles: Option<Vec<u8>>,
    additions: &[(String, Vec<u8>)],
) -> Result<Vec<u8>, Error> {
    let mut archive = ZipArchive::new(Cursor::new(input)).map_err(|_| Error::NotXlsx)?;
    // zip 9 的 `ZipWriter<W>` 要求 `W: Write + Seek`（要回填本地头与中央目录），
    // `Vec<u8>` 不实现 Seek，故套一层 Cursor。
    let mut out = ZipWriter::new(Cursor::new(Vec::new()));
    for index in 0..archive.len() {
        let mut file = archive
            .by_index(index)
            .map_err(|err| Error::Malformed(format!("entry {index}: {err}")))?;
        // zip 9 里 `name()` 返回 `ZipResult<Cow<str>>`：条目名不保证是合法 UTF-8。
        let name = file
            .name()
            .map_err(|err| Error::Malformed(format!("entry {index}: {err}")))?
            .into_owned();
        let override_bytes = if let Some(replacement) = replaced.get(&name) {
            Some(replacement.clone())
        } else if name == "xl/styles.xml" {
            styles.clone()
        } else {
            None
        };
        let payload = match override_bytes {
            Some(bytes) => bytes,
            None => {
                let mut bytes = Vec::new();
                file.read_to_end(&mut bytes)
                    .map_err(|err| Error::Malformed(format!("{name}: {err}")))?;
                bytes
            }
        };
        // 图片等已是压缩格式的条目不再压一遍：Web Worker 里那几千万字节的
        // deflate 时间是用户能直接感知的卡顿，而重复压缩的收益率接近 0。
        let method = if name.starts_with("xl/media/") {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        // `FileOptions` 的扩展参数 `T` 有 `()` 与 `ExtendedFileOptions` 两个实现，
        // 不写死就推不出来（E0283）；本内核不用扩展元数据，取默认的 `()`。
        let options = FileOptions::<()>::default().compression_method(method);
        out.start_file(name.as_str(), options)
            .map_err(|err| Error::Malformed(format!("{name}: {err}")))?;
        out.write_all(&payload)
            .map_err(|err| Error::Malformed(format!("{name}: {err}")))?;
    }
    for (name, payload) in additions {
        let method = if name.starts_with("xl/media/") {
            CompressionMethod::Stored
        } else {
            CompressionMethod::Deflated
        };
        let options = FileOptions::<()>::default().compression_method(method);
        out.start_file(name.as_str(), options)
            .map_err(|err| Error::Malformed(format!("{name}: {err}")))?;
        out.write_all(payload)
            .map_err(|err| Error::Malformed(format!("{name}: {err}")))?;
    }
    out.finish()
        .map(|cursor| cursor.into_inner())
        .map_err(|err| Error::Malformed(format!("finish: {err}")))
}

pub(crate) type Attr = (String, String);
pub(crate) type Rendered = Vec<u8>;

/// `x:c` → `c`。工作表通常用默认命名空间（无前缀），但导出工具不都守这个习惯。
pub(crate) fn tag_local(name: &str) -> &str {
    match name.rfind(':') {
        Some(at) => &name[at + 1..],
        None => name,
    }
}

/// 取属性原文（quick-xml 的 `Attribute::value` 是未归一化的源字面量）：
/// 实体在源文件里本就是转义形态，逐字搬回新标签仍然正确，先 unescape 反而要
/// 自己承担一遍转义责任。
pub(crate) fn collect_attrs(e: &BytesStart) -> Result<Vec<Attr>, Error> {
    let mut out: Vec<Attr> = Vec::new();
    for attr in e.attributes().with_checks(false) {
        let attr = attr.map_err(|err| Error::Malformed(format!("attribute: {err}")))?;
        out.push((attr.key.as_ref().to_string(), attr.value.into_owned()));
    }
    Ok(out)
}

/// 自关闭或带子元素的完整元素。`inner` 为源文件里的原文，逐字搬运。
pub(crate) fn render_element(name: &str, attrs: &[Attr], inner: Option<&[u8]>) -> Rendered {
    let mut out = render_open_tag(name, attrs);
    match inner {
        Some(body) => {
            out.extend_from_slice(body);
            out.extend_from_slice(b"</");
            out.extend_from_slice(name.as_bytes());
            out.push(b'>');
        }
        None => {
            out.pop(); // 去掉 open tag 末尾的 '>'
            out.extend_from_slice(b"/>");
        }
    }
    out
}

pub(crate) fn render_open_tag(name: &str, attrs: &[Attr]) -> Rendered {
    let mut out: Rendered = Vec::with_capacity(name.len() + 16 * attrs.len());
    out.push(b'<');
    out.extend_from_slice(name.as_bytes());
    for (key, value) in attrs {
        out.push(b' ');
        out.extend_from_slice(key.as_bytes());
        out.extend_from_slice(b"=\"");
        out.extend_from_slice(value.as_bytes());
        out.push(b'"');
    }
    out.push(b'>');
    out
}
