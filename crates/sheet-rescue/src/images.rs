//! 单元格内图片的识别与「抬成浮动图片」：把工作簿里两种把图片嵌死在格子里的
//! 写法——`xl/richData` 的 `vm` 单元格（常见显示 `#VALUE!`）与图片函数公式
//! （`DISPIMG("ID_…")`，配套 `xl/cellimages.xml`）——统一改写成传统
//! `xl/drawings` 的 `twoCellAnchor` 浮动图片，锚在所在格子范围内。
//!
//! 只动必要的东西：目标 `<c>` 摘掉绑定与公式变成普通空单元格（保留样式 `s`），
//! 媒体仍用包里原来的 `xl/media/*`，不重编码。重建走 `xl/drawings/drawingN.xml`
//! 与配套 rels；该表已有 drawing 就追加进去，没有才新建并补 `[Content_Types]`。

use std::collections::{HashMap, HashSet};

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

use crate::{collect_attrs, read_entry, tag_local, Error, Package};

pub(crate) const REASON_RICHDATA: &str = "CELL_IMAGE_RICHDATA";
pub(crate) const REASON_DISPIMG: &str = "CELL_IMAGE_DISPIMG";

const DRAWING_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";
const IMAGE_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";
const DRAWING_CONTENT_TYPE: &str = "application/vnd.openxmlformats-officedocument.drawing+xml";

const RELS_HEAD: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\n</Relationships>";
const DRAWING_HEAD: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<xdr:wsDr xmlns:xdr=\"http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">\n</xdr:wsDr>";

pub(crate) fn is_image_reason(reason: &str) -> bool {
    reason == REASON_RICHDATA || reason == REASON_DISPIMG
}

/// 一个要抬成浮动图片的格子：0-based 行列 + 包里媒体条目名。
#[derive(Debug, Clone)]
pub(crate) struct Placement {
    pub(crate) row: u32,
    pub(crate) col: u32,
    pub(crate) media: String,
}

/// 包内两路「格子内图片」索引：图片函数 ID 与 `vm` 序号各自映射到媒体条目。
pub(crate) struct ImageIndex {
    wps: HashMap<String, String>,
    rich: HashMap<String, String>,
}

impl ImageIndex {
    pub(crate) fn load(archive: &mut Package<'_>, names: &HashSet<String>) -> Result<Self, Error> {
        let cell_images = read_entry(archive, "xl/cellimages.xml")?;
        let cell_images_rels = read_entry(archive, "xl/_rels/cellimages.xml.rels")?;
        let wps = parse_wps(cell_images.as_deref(), cell_images_rels.as_deref(), names);
        let metadata = read_entry(archive, "xl/metadata.xml")?;
        let rdrich = read_entry(archive, "xl/richData/rdrichvalue.xml")?;
        let rv_rel = read_entry(archive, "xl/richData/richValueRel.xml")?;
        let rv_rels = read_entry(archive, "xl/richData/_rels/richValueRel.xml.rels")?;
        let rich = parse_rich(
            metadata.as_deref(),
            rdrich.as_deref(),
            rv_rel.as_deref(),
            rv_rels.as_deref(),
            names,
        );
        Ok(Self { wps, rich })
    }

    /// 格子若嵌着能找回媒体的图片，返回 `(媒体条目, 判据名)`。
    pub(crate) fn media_for(
        &self,
        vm: Option<&str>,
        formula: &str,
    ) -> Option<(&str, &'static str)> {
        if let Some(id) = dispimg_id(formula) {
            if let Some(media) = self.wps.get(id.as_str()) {
                return Some((media.as_str(), REASON_DISPIMG));
            }
        }
        if let Some(vm) = vm {
            if let Some(media) = self.rich.get(vm) {
                return Some((media.as_str(), REASON_RICHDATA));
            }
        }
        None
    }
}

/// 图片函数公式里的首个图片 ID：`DISPIMG("ID_x",1)`，函数名前可能带 `_xlfn.`。
fn dispimg_id(formula: &str) -> Option<String> {
    if formula.is_empty() {
        return None;
    }
    let unescaped = formula
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'");
    let upper = unescaped.to_ascii_uppercase();
    let at = upper.find("DISPIMG(")?;
    let rest = unescaped[at + "DISPIMG(".len()..].trim_start();
    let quote = rest.chars().next()?;
    if quote != '"' && quote != '\'' {
        return None;
    }
    let body = &rest[quote.len_utf8()..];
    let end = body.find(quote)?;
    let id = &body[..end];
    if id.is_empty() {
        None
    } else {
        Some(id.to_string())
    }
}

pub(crate) struct Relationship {
    pub(crate) id: String,
    pub(crate) rel_type: String,
    pub(crate) target: String,
}

pub(crate) fn relationships(xml: &[u8]) -> Vec<Relationship> {
    let mut out = Vec::new();
    let Ok(text) = std::str::from_utf8(xml) else {
        return out;
    };
    let mut reader = Reader::from_str(text);
    loop {
        match reader.read_event() {
            Err(_) | Ok(Event::Eof) => break,
            Ok(Event::Start(e) | Event::Empty(e))
                if tag_local(e.name().as_ref()) == "Relationship" =>
            {
                let mut id = String::new();
                let mut rel_type = String::new();
                let mut target = String::new();
                if let Ok(attrs) = collect_attrs(&e) {
                    for (key, value) in &attrs {
                        match tag_local(key) {
                            "Id" => id = value.clone(),
                            "Type" => rel_type = value.clone(),
                            "Target" => target = value.clone(),
                            _ => {}
                        }
                    }
                }
                if !id.is_empty() && !target.is_empty() {
                    out.push(Relationship {
                        id,
                        rel_type,
                        target,
                    });
                }
            }
            _ => {}
        }
    }
    out
}

/// 把某 part 的 rels `Target` 解析成 zip 里的条目名：`base_dir` 是源 part 所在目录。
pub(crate) fn resolve_part(base_dir: &str, target: &str) -> String {
    let joined = if let Some(abs) = target.strip_prefix('/') {
        abs.to_string()
    } else if base_dir.is_empty() {
        target.to_string()
    } else {
        format!("{base_dir}/{target}")
    };
    let mut stack: Vec<&str> = Vec::new();
    for seg in joined.split('/') {
        match seg {
            "." | "" => {}
            ".." => {
                stack.pop();
            }
            other => stack.push(other),
        }
    }
    stack.join("/")
}

/// WPS 路：`xl/cellimages.xml` 的 `<cellImage>` 块里 `cNvPr@name` 是图片 ID，
/// `a:blip@r:embed` 经 `cellimages.xml.rels` 指向媒体。
fn parse_wps(xml: Option<&[u8]>, rels_xml: Option<&[u8]>, names: &HashSet<String>) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let (Some(xml), Some(rels_xml)) = (xml, rels_xml) else {
        return map;
    };
    let rels: HashMap<String, String> = relationships(rels_xml)
        .into_iter()
        .map(|rel| (rel.id, resolve_part("xl", &rel.target)))
        .collect();
    let Ok(text) = std::str::from_utf8(xml) else {
        return map;
    };
    let mut reader = Reader::from_str(text);
    let mut in_item = false;
    let mut name: Option<String> = None;
    let mut embed: Option<String> = None;
    loop {
        match reader.read_event() {
            Err(_) | Ok(Event::Eof) => break,
            Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == "cellImage" => {
                in_item = true;
                name = None;
                embed = None;
            }
            Ok(Event::End(e)) if tag_local(e.name().as_ref()) == "cellImage" => {
                let found = if in_item {
                    name.take().zip(embed.take()).and_then(|(item_name, rid)| {
                        rels.get(rid.as_str())
                            .filter(|target| names.contains(target.as_str()))
                            .map(|target| (item_name, target.clone()))
                    })
                } else {
                    None
                };
                if let Some((item_name, target)) = found {
                    map.insert(item_name, target);
                }
                in_item = false;
                name = None;
                embed = None;
            }
            Ok(Event::Start(e) | Event::Empty(e))
                if in_item && tag_local(e.name().as_ref()) == "cNvPr" =>
            {
                if let Ok(attrs) = collect_attrs(&e) {
                    for (key, value) in &attrs {
                        if tag_local(key) == "name" {
                            name = Some(value.clone());
                        }
                    }
                }
            }
            Ok(Event::Start(e) | Event::Empty(e))
                if in_item && tag_local(e.name().as_ref()) == "blip" =>
            {
                if let Ok(attrs) = collect_attrs(&e) {
                    for (key, value) in &attrs {
                        if tag_local(key) == "embed" {
                            embed = Some(value.clone());
                        }
                    }
                }
            }
            _ => {}
        }
    }
    map
}

/// richData 路：`metadata.xml` 的 `valueMetadata` 第 N 个 `<rc v="i">` 对应单元格
/// `vm="N"`（1-based）；`i` 经 `futureMetadata name="XLRICHVALUE"` 的 `<xlrd:rvb i>`
/// 换成 `rdrichvalue.xml` 的 `<rv>` 下标，再取首个 `<v>` 作 `richValueRel.xml` 的
/// `<rel>` 槽位，最终经 rels 落到 `xl/media/*`。
fn parse_rich(
    metadata: Option<&[u8]>,
    rdrich: Option<&[u8]>,
    rv_rel: Option<&[u8]>,
    rv_rels: Option<&[u8]>,
    names: &HashSet<String>,
) -> HashMap<String, String> {
    let mut map = HashMap::new();
    let (Some(metadata), Some(rdrich), Some(rv_rel), Some(rv_rels)) =
        (metadata, rdrich, rv_rel, rv_rels)
    else {
        return map;
    };

    let rels: HashMap<String, String> = relationships(rv_rels)
        .into_iter()
        .map(|rel| (rel.id, resolve_part("xl/richData", &rel.target)))
        .collect();

    let mut rel_targets: Vec<Option<String>> = Vec::new();
    if let Ok(text) = std::str::from_utf8(rv_rel) {
        let mut reader = Reader::from_str(text);
        loop {
            match reader.read_event() {
                Err(_) | Ok(Event::Eof) => break,
                Ok(Event::Start(e) | Event::Empty(e))
                    if tag_local(e.name().as_ref()) == "rel" =>
                {
                    let mut rid = String::new();
                    if let Ok(attrs) = collect_attrs(&e) {
                        for (key, value) in &attrs {
                            if tag_local(key) == "id" {
                                rid = value.clone();
                            }
                        }
                    }
                    let target = rels
                        .get(rid.as_str())
                        .filter(|t| names.contains(t.as_str()))
                        .cloned();
                    rel_targets.push(target);
                }
                _ => {}
            }
        }
    }

    let mut rv_media: Vec<Option<String>> = Vec::new();
    if let Ok(text) = std::str::from_utf8(rdrich) {
        let mut reader = Reader::from_str(text);
        let mut in_rv = false;
        let mut seen_v = false;
        let mut in_v = false;
        let mut v_text = String::new();
        let mut slot: Option<usize> = None;
        loop {
            match reader.read_event() {
                Err(_) | Ok(Event::Eof) => break,
                Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == "rv" => {
                    in_rv = true;
                    seen_v = false;
                    in_v = false;
                    slot = None;
                }
                Ok(Event::Empty(e)) if tag_local(e.name().as_ref()) == "rv" => {
                    rv_media.push(None);
                }
                Ok(Event::End(e)) if tag_local(e.name().as_ref()) == "rv" => {
                    let media = slot.take().and_then(|idx| rel_targets.get(idx).cloned().flatten());
                    rv_media.push(media);
                    in_rv = false;
                    in_v = false;
                }
                Ok(Event::Start(e)) if in_rv && !seen_v && tag_local(e.name().as_ref()) == "v" => {
                    seen_v = true;
                    in_v = true;
                    v_text.clear();
                }
                Ok(Event::Text(t)) if in_v => {
                    v_text.push_str(&t.into_inner());
                }
                Ok(Event::End(e)) if in_v && tag_local(e.name().as_ref()) == "v" => {
                    in_v = false;
                    slot = v_text.trim().parse::<usize>().ok();
                }
                _ => {}
            }
        }
    }

    let mut future: Vec<Option<usize>> = Vec::new();
    let mut rcs: Vec<Option<usize>> = Vec::new();
    if let Ok(text) = std::str::from_utf8(metadata) {
        let mut reader = Reader::from_str(text);
        let mut in_future = false;
        let mut in_value_meta = false;
        loop {
            match reader.read_event() {
                Err(_) | Ok(Event::Eof) => break,
                Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == "futureMetadata" => {
                    in_future = has_attr(&e, "name", "XLRICHVALUE");
                }
                Ok(Event::End(e)) if tag_local(e.name().as_ref()) == "futureMetadata" => {
                    in_future = false;
                }
                Ok(Event::Start(e) | Event::Empty(e))
                    if in_future && tag_local(e.name().as_ref()) == "rvb" =>
                {
                    future.push(int_attr(&e, "i"));
                }
                Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == "valueMetadata" => {
                    in_value_meta = true;
                }
                Ok(Event::End(e)) if tag_local(e.name().as_ref()) == "valueMetadata" => {
                    in_value_meta = false;
                }
                Ok(Event::Start(e) | Event::Empty(e))
                    if in_value_meta && tag_local(e.name().as_ref()) == "rc" =>
                {
                    rcs.push(int_attr(&e, "v"));
                }
                _ => {}
            }
        }
    }

    for (position, value) in rcs.into_iter().enumerate() {
        let Some(value) = value else { continue };
        let rv_idx = if future.is_empty() {
            Some(value)
        } else {
            future.get(value).copied().flatten()
        };
        if let Some(media) = rv_idx.and_then(|idx| rv_media.get(idx).cloned().flatten()) {
            map.insert((position + 1).to_string(), media);
        }
    }
    map
}

fn has_attr(e: &BytesStart<'_>, key: &str, want: &str) -> bool {
    match collect_attrs(e) {
        Ok(attrs) => attrs.iter().any(|(k, v)| tag_local(k) == key && v == want),
        Err(_) => false,
    }
}

fn int_attr(e: &BytesStart<'_>, key: &str) -> Option<usize> {
    let attrs = collect_attrs(e).ok()?;
    attrs
        .iter()
        .find(|(k, _)| tag_local(k) == key)
        .and_then(|(_, value)| value.trim().parse::<usize>().ok())
}

/// 把各表的图片格变成浮动锚点：返回 `additions`（包里原本没有的新条目）。
/// 已有条目（工作表、已有 rels/drawing、`[Content_Types].xml`）的改写进 `replaced`。
pub(crate) fn plan(
    archive: &mut Package<'_>,
    names: &HashSet<String>,
    placements: &[(String, Vec<Placement>)],
    replaced: &mut HashMap<String, Vec<u8>>,
    additions: &mut Vec<(String, Vec<u8>)>,
) -> Result<(), Error> {
    let mut next_drawing = max_drawing_index(names) + 1;
    let mut new_drawings: Vec<String> = Vec::new();
    let mut used_exts: Vec<String> = Vec::new();

    for (sheet_part, cells) in placements {
        if cells.is_empty() {
            continue;
        }
        let sheet_bytes = match replaced.get(sheet_part) {
            Some(bytes) => bytes.clone(),
            None => read_entry(archive, sheet_part)?
                .ok_or_else(|| Error::Malformed(format!("{sheet_part}: 找不到工作表")))?,
        };
        let mut sheet_xml = decode_part(sheet_part, &sheet_bytes)?;
        let (sheet_dir, sheet_file) = split_part(sheet_part);

        let rels_part = format!("{sheet_dir}/_rels/{sheet_file}.rels");
        let rels_existing = names.contains(&rels_part);
        let mut rels_xml = match read_entry(archive, &rels_part)? {
            Some(bytes) => decode_part(&rels_part, &bytes)?,
            None => RELS_HEAD.to_string(),
        };
        let sheet_rels = relationships(rels_xml.as_bytes());
        let existing_drawing = sheet_rels
            .iter()
            .find(|rel| rel.rel_type.ends_with("/drawing"));
        let (drawing_part, drawing_rel_id) = if let Some(rel) = existing_drawing {
            (resolve_part(sheet_dir, &rel.target), rel.id.clone())
        } else {
            let index = next_drawing;
            next_drawing += 1;
            let drawing_part = format!("xl/drawings/drawing{index}.xml");
            let new_id = next_rel_id(&sheet_rels);
            let entry = format!(
                "<Relationship Id=\"{new_id}\" Type=\"{DRAWING_REL_TYPE}\" Target=\"../drawings/drawing{index}.xml\"/>"
            );
            rels_xml = insert_before_close(&rels_xml, "</Relationships>", &entry)?;
            let bytes = rels_xml.into_bytes();
            if rels_existing {
                replaced.insert(rels_part, bytes);
            } else {
                additions.push((rels_part, bytes));
            }
            (drawing_part, new_id)
        };

        if !has_drawing_element(&sheet_xml) {
            let tag = format!("<drawing r:id=\"{drawing_rel_id}\"/>");
            sheet_xml = insert_drawing_element(&sheet_xml, &tag)?;
            replaced.insert(sheet_part.clone(), sheet_xml.into_bytes());
        }

        let drawing_exists = names.contains(&drawing_part);
        let mut drawing_xml = match read_entry(archive, &drawing_part)? {
            Some(bytes) => decode_part(&drawing_part, &bytes)?,
            None => DRAWING_HEAD.to_string(),
        };
        let (drawing_dir, drawing_file) = split_part(&drawing_part);
        let drawing_rels_part = format!("{drawing_dir}/_rels/{drawing_file}.rels");
        let drawing_rels_existing = names.contains(&drawing_rels_part);
        let mut drawing_rels_xml = match read_entry(archive, &drawing_rels_part)? {
            Some(bytes) => decode_part(&drawing_rels_part, &bytes)?,
            None => RELS_HEAD.to_string(),
        };
        let drawing_rels = relationships(drawing_rels_xml.as_bytes());
        let mut next_rid = max_rel_number(&drawing_rels) + 1;
        let first_shape_id = next_shape_id(&drawing_xml);

        let mut media_rid: HashMap<String, String> = HashMap::new();
        let mut rel_entries: Vec<String> = Vec::new();
        let mut anchors = String::new();
        for (offset, cell) in cells.iter().enumerate() {
            let ext = extension_of(&cell.media);
            if !ext.is_empty() && !used_exts.contains(&ext) {
                used_exts.push(ext);
            }
            let rid = match media_rid.get(&cell.media) {
                Some(rid) => rid.clone(),
                None => {
                    let rid = format!("rId{next_rid}");
                    next_rid += 1;
                    let target = escape_attr(&drawing_target(&cell.media));
                    rel_entries.push(format!(
                        "<Relationship Id=\"{rid}\" Type=\"{IMAGE_REL_TYPE}\" Target=\"{target}\"/>"
                    ));
                    media_rid.insert(cell.media.clone(), rid.clone());
                    rid
                }
            };
            anchors.push_str(&anchor_xml(
                cell.col,
                cell.row,
                &rid,
                first_shape_id + offset as u32,
            ));
        }
        drawing_xml = insert_before_close(&drawing_xml, "</xdr:wsDr>", &anchors)?;
        drawing_rels_xml =
            insert_before_close(&drawing_rels_xml, "</Relationships>", &rel_entries.join("\n"))?;

        if drawing_exists {
            replaced.insert(drawing_part, drawing_xml.into_bytes());
        } else {
            new_drawings.push(drawing_part.clone());
            additions.push((drawing_part, drawing_xml.into_bytes()));
        }
        if drawing_rels_existing {
            replaced.insert(drawing_rels_part, drawing_rels_xml.into_bytes());
        } else {
            additions.push((drawing_rels_part, drawing_rels_xml.into_bytes()));
        }
    }

    if !used_exts.is_empty() || !new_drawings.is_empty() {
        update_content_types(archive, &used_exts, &new_drawings, replaced)?;
    }
    Ok(())
}

fn update_content_types(
    archive: &mut Package<'_>,
    used_exts: &[String],
    new_drawings: &[String],
    replaced: &mut HashMap<String, Vec<u8>>,
) -> Result<(), Error> {
    let Some(ct_bytes) = read_entry(archive, "[Content_Types].xml")? else {
        return Ok(());
    };
    let mut ct = decode_part("[Content_Types].xml", &ct_bytes)?;
    let (defaults, overrides) = content_type_index(&ct);
    let mut entries: Vec<String> = Vec::new();
    for ext in used_exts {
        if defaults.contains(ext.as_str()) {
            continue;
        }
        let Some(mime) = mime_for(ext) else {
            continue;
        };
        entries.push(format!(
            "<Default Extension=\"{ext}\" ContentType=\"{mime}\"/>"
        ));
    }
    for drawing in new_drawings {
        let part_name = format!("/{drawing}");
        if overrides.contains(&part_name) {
            continue;
        }
        entries.push(format!(
            "<Override PartName=\"{part_name}\" ContentType=\"{DRAWING_CONTENT_TYPE}\"/>"
        ));
    }
    if !entries.is_empty() {
        ct = insert_before_close(&ct, "</Types>", &entries.join("\n"))?;
        replaced.insert("[Content_Types].xml".to_string(), ct.into_bytes());
    }
    Ok(())
}

fn decode_part(name: &str, bytes: &[u8]) -> Result<String, Error> {
    String::from_utf8(bytes.to_vec()).map_err(|err| Error::Malformed(format!("{name}: {err}")))
}

fn split_part(part: &str) -> (&str, &str) {
    match part.rsplit_once('/') {
        Some((dir, file)) => (dir, file),
        None => ("", part),
    }
}

fn max_drawing_index(names: &HashSet<String>) -> u32 {
    let mut max = 0u32;
    for name in names {
        if let Some(rest) = name.strip_prefix("xl/drawings/drawing") {
            if let Some(index) = rest
                .strip_suffix(".xml")
                .and_then(|digits| digits.parse::<u32>().ok())
            {
                if index > max {
                    max = index;
                }
            }
        }
    }
    max
}

fn max_rel_number(rels: &[Relationship]) -> u32 {
    let mut max = 0u32;
    for rel in rels {
        if let Some(number) = rel.id.strip_prefix("rId") {
            if let Ok(parsed) = number.parse::<u32>() {
                if parsed > max {
                    max = parsed;
                }
            }
        }
    }
    max
}

fn next_rel_id(rels: &[Relationship]) -> String {
    format!("rId{}", max_rel_number(rels) + 1)
}

fn next_shape_id(xml: &str) -> u32 {
    let mut max = 1000u32;
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Err(_) | Ok(Event::Eof) => break,
            Ok(Event::Start(e) | Event::Empty(e))
                if tag_local(e.name().as_ref()) == "cNvPr" =>
            {
                if let Some(id) = int_attr(&e, "id") {
                    let id = id as u32;
                    if id > max {
                        max = id;
                    }
                }
            }
            _ => {}
        }
    }
    max + 1
}

fn has_drawing_element(xml: &str) -> bool {
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Err(_) | Ok(Event::Eof) => return false,
            Ok(Event::Start(e) | Event::Empty(e))
                if tag_local(e.name().as_ref()) == "drawing" =>
            {
                return true;
            }
            _ => {}
        }
    }
}

fn content_type_index(xml: &str) -> (HashSet<String>, HashSet<String>) {
    let mut defaults: HashSet<String> = HashSet::new();
    let mut overrides: HashSet<String> = HashSet::new();
    let mut reader = Reader::from_str(xml);
    loop {
        match reader.read_event() {
            Err(_) | Ok(Event::Eof) => break,
            Ok(Event::Start(e) | Event::Empty(e)) => {
                let local = tag_local(e.name().as_ref()).to_string();
                if local == "Default" || local == "Override" {
                    if let Ok(attrs) = collect_attrs(&e) {
                        for (key, value) in &attrs {
                            match (local.as_str(), tag_local(key)) {
                                ("Default", "Extension") => {
                                    defaults.insert(value.to_ascii_lowercase());
                                }
                                ("Override", "PartName") => {
                                    overrides.insert(value.clone());
                                }
                                _ => {}
                            }
                        }
                    }
                }
            }
            _ => {}
        }
    }
    (defaults, overrides)
}

fn extension_of(path: &str) -> String {
    let file = path.rsplit('/').next().unwrap_or(path);
    match file.rsplit_once('.') {
        Some((_, ext)) if !ext.is_empty() => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

fn mime_for(ext: &str) -> Option<&'static str> {
    match ext {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "tif" | "tiff" => Some("image/tiff"),
        "emf" => Some("image/x-emf"),
        "wmf" => Some("image/x-wmf"),
        _ => None,
    }
}

fn drawing_target(media: &str) -> String {
    let rel = media.strip_prefix("xl/").unwrap_or(media);
    format!("../{rel}")
}

fn escape_attr(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

fn insert_before_close(xml: &str, closing: &str, snippet: &str) -> Result<String, Error> {
    let Some(at) = xml.rfind(closing) else {
        return Err(Error::Malformed(format!("找不到 {closing}")));
    };
    let mut out = String::with_capacity(xml.len() + snippet.len() + 2);
    out.push_str(&xml[..at]);
    out.push_str(snippet);
    out.push('\n');
    out.push_str(&xml[at..]);
    Ok(out)
}

/// 工作表 schema 里排在 `<drawing>` 之后的顶层元素：有它们时 drawing 得插在
/// 它们前面，直接塞在 `</worksheet>` 前会坏掉元素顺序。
fn comes_after_drawing(local: &str) -> bool {
    matches!(
        local,
        "legacyDrawing"
            | "legacyDrawingHF"
            | "picture"
            | "oleObjects"
            | "controls"
            | "webPublishItems"
            | "tableParts"
            | "extLst"
    )
}

fn insert_drawing_element(xml: &str, snippet: &str) -> Result<String, Error> {
    let mut insert_at: Option<usize> = None;
    let mut depth = 0usize;
    let mut reader = Reader::from_str(xml);
    loop {
        let pos = reader.buffer_position() as usize;
        match reader.read_event() {
            Err(_) | Ok(Event::Eof) => break,
            Ok(Event::Start(e)) => {
                depth += 1;
                if depth == 2 && comes_after_drawing(tag_local(e.name().as_ref())) {
                    insert_at = Some(pos);
                    break;
                }
            }
            Ok(Event::Empty(e)) => {
                if depth == 1 && comes_after_drawing(tag_local(e.name().as_ref())) {
                    insert_at = Some(pos);
                    break;
                }
            }
            Ok(Event::End(_)) => {
                depth = depth.saturating_sub(1);
            }
            _ => {}
        }
    }
    let Some(at) = insert_at else {
        return insert_before_close(xml, "</worksheet>", snippet);
    };
    let mut out = String::with_capacity(xml.len() + snippet.len() + 2);
    out.push_str(&xml[..at]);
    out.push_str(snippet);
    out.push('\n');
    out.push_str(&xml[at..]);
    Ok(out)
}

fn anchor_xml(col: u32, row: u32, rid: &str, shape_id: u32) -> String {
    let to_col = col + 1;
    let to_row = row + 1;
    format!(
        r#"  <xdr:twoCellAnchor editAs="oneCell">
    <xdr:from>
      <xdr:col>{col}</xdr:col>
      <xdr:colOff>20000</xdr:colOff>
      <xdr:row>{row}</xdr:row>
      <xdr:rowOff>20000</xdr:rowOff>
    </xdr:from>
    <xdr:to>
      <xdr:col>{to_col}</xdr:col>
      <xdr:colOff>-20000</xdr:colOff>
      <xdr:row>{to_row}</xdr:row>
      <xdr:rowOff>-20000</xdr:rowOff>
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
  </xdr:twoCellAnchor>"#
    )
}
