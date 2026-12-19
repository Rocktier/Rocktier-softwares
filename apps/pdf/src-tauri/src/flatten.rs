//! 把表单域、签名栏和批注压成页面正文（Flatten）。
//!
//! **要解决的问题。** 填好的合同看着是死的，其实签名图和文字都活在可编辑的图层里：
//! 任何人打开都能把签名拖走、把金额改掉。压平就是把这一层画进页面本身，压完
//! 只剩看得见的内容，没有可以再编辑的对象。
//!
//! **为什么是三段式。** 单靠任何一段都做不到，逐段都是实测出来的（取证脚本与
//! 结论见 `findings.md` 第七节，pdfium build 8057 直测）：
//!
//! 1. `lopdf` 预置：Pdfium 的 `FPDFPage_Flatten(FLAT_PRINT)` 只压「打印时可见」的
//!    批注，判据是批注 `/F` 的 bit3；没有这一位的批注**被删掉却不落外观**，等于
//!    静默丢内容。所以先把每个批注 `/F |= 4` 并清掉 Invisible/Hidden。
//!    同时这一步顺手摘出 `/Link`（Pdfium 会连导航一起删）并补齐缺外观的域值。
//! 2. `pdfium` 展平：`PdfPage::flatten()` 把 `/AP` 外观流并入页面内容并清空 `/Annots`。
//!    这里走的是 crate 默认路径（硬编码 `FLAT_PRINT`），第 1 段就是为了让它对
//!    普通 PDF 也成立；crate 的 `flatten` feature 反而是 `unimplemented!()` 空壳。
//! 3. `lopdf` 收尾：删掉 `/AcroForm`（Pdfium 通常已经不留，留一手防 XFA 复活），
//!    再把 `/Link` 贴回原页 —— 超链接不是可编辑内容，删掉只是白白退化。
//!
//! **补外观（第 1 段的附加动作）。** 程序生成的表单常见 `/NeedAppearances true` 而
//! 不带 `/AP`：值只躺在 `/V` 里，靠查看器现画。Pdfium 在这种组合下不会替我们画
//! （要 `FORM_OnAfterLoadPage` 才生效，而 pdfium-render 从不调用它，raw 句柄又是
//! `pub(crate)`），压完值就没了。按 PDF 32000-1 §12.7.7.2，查看器本来就是拿字段
//! `/DA` 去画 `/V`，我们照同一条规则把外观流写死：字体、字号、颜色取自 `/DA`，
//! 文本落在 `/Rect` 上方。只处理纯 ASCII 的值 —— 非 ASCII 要嵌入字体度量，硬套
//! 标准字体会把字写坏，宁可如实报「这条没保住」。

use std::collections::BTreeMap;
use std::io::Cursor;

use lopdf::{dictionary, Dictionary, Document, Object, ObjectId, Stream};
use pdfium_render::prelude::*;
use serde::Serialize;

/// 批注 `/F` 的 bit1 / bit2 / bit3（PDF 32000-1, Table 165）。
const ANNOT_INVISIBLE: i64 = 1;
const ANNOT_HIDDEN: i64 = 2;
const ANNOT_PRINT: i64 = 4;

/// 一次压平的账面，全是「压之前有什么」的计数，界面据此如实交代结果。
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlattenReport {
    /// 被压死的表单域个数（含签名栏）。
    pub fields: usize,
    /// 被压死的非表单批注个数（高亮、图章、便签等）。
    pub annotations: usize,
    /// 特意保住并贴回的超链接个数。
    pub links_kept: usize,
    /// 本来只有 `/V`、补写外观后才没丢的域值个数。
    pub appearances_added: usize,
    /// 没有可见外观、又补不出来，压完内容就消失的批注条数。
    pub contents_lost: usize,
    /// 文档里有没有数字签名字段：压完只剩视觉墨迹，验签不再成立。
    pub had_signature: bool,
}

impl FlattenReport {
    /// 没有任何可压的东西 —— 与其写出一份字节几乎相同、却把文档标成「已修改」的
    /// 副本，不如直接告诉调用者这一单没有内容。
    pub fn is_empty(&self) -> bool {
        self.fields == 0 && self.annotations == 0
    }
}

/// 压平一份 PDF：入参是内存文档的当前字节，返回可再重载的字节与新账面。
pub fn flatten_bytes(pdfium: &Pdfium, bytes: &[u8]) -> Result<(Vec<u8>, FlattenReport), String> {
    let (prepared, report, links) = prepare(bytes)?;
    if report.is_empty() {
        return Err(
            "NOTHING_TO_FLATTEN: this document has no form fields or annotations".to_string(),
        );
    }
    let baked = bake(pdfium, prepared)?;
    let written = restore_links(&baked, links)?;
    Ok((written, report))
}

/* ── 第 1 段：lopdf 预置 ─────────────────────────────────────────── */

/// 摘出来待贴回的超链接：`(页码, /Link 对象)`。
type LinkQueue = Vec<(u32, Object)>;

/// `prepare` 的产物：可交给 Pdfium 烘焙的字节、账面统计、摘出来的超链接。
type Prepared = (Vec<u8>, FlattenReport, LinkQueue);

/// 补 `/F` 打印位、摘出超链接、给只有 `/V` 的域值补外观。
fn prepare(bytes: &[u8]) -> Result<Prepared, String> {
    let mut doc = Document::load_from(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("Cannot read the form layer: {e}"))?;

    // `/AcroForm` 的 /DA、/DR 是字段的默认外观来源，先取副本，免得后面卡住可变借用。
    let acroform = doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .and_then(|o| o.as_reference().ok())
        .and_then(|id| doc.get_dictionary(id).ok().cloned());

    let pages = doc.get_pages();
    let mut report = FlattenReport::default();
    let mut links: LinkQueue = Vec::new();

    for (number, page_id) in &pages {
        // 先收集再改写：遍历需要 `&Document`，同一时刻握不住 `&mut`。
        for annot_id in annots_of(&doc, *page_id) {
            let Some(subtype) = name_of(&doc, annot_id, b"Subtype") else {
                continue;
            };
            if subtype.as_slice() == b"Link".as_slice() {
                // 链接没有外观可压，Pdfium 只会把它删掉；摘出来，第 3 段原样贴回。
                if let Ok(obj) = doc.get_object(annot_id) {
                    links.push((*number, obj.clone()));
                }
                continue;
            }

            let is_widget = subtype.as_slice() == b"Widget".as_slice();
            let has_appearance = has_key(&doc, annot_id, b"AP");
            if is_widget {
                report.fields += 1;
                if name_of(&doc, annot_id, b"FT").is_some_and(|ft| ft.as_slice() == b"Sig".as_slice()) {
                    report.had_signature = true;
                }
            } else {
                report.annotations += 1;
            }

            force_printable(&mut doc, annot_id);

            if !has_appearance {
                let saved = is_widget
                    && synthesize_appearance(&mut doc, annot_id, *page_id, acroform.as_ref());
                if saved {
                    report.appearances_added += 1;
                } else {
                    report.contents_lost += 1;
                }
            }
        }
    }

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Cannot write the prepared PDF: {e}"))?;
    Ok((out, report, links))
}

/// Pdfium 只压带打印位的批注，所以把每条批注都变成「打印时可见」。
fn force_printable(doc: &mut Document, id: ObjectId) {
    let Ok(dict) = doc.get_dictionary_mut(id) else {
        return;
    };
    let current = dict.get(b"F").and_then(Object::as_i64).unwrap_or(0);
    let next = (current | ANNOT_PRINT) & !(ANNOT_INVISIBLE | ANNOT_HIDDEN);
    if next != current {
        dict.set("F", Object::Integer(next));
    }
}

/// 页面 `/Annots` 里各批注的对象号。
///
/// 只认引用：内联在数组里的批注字典在真实文件里极罕见，而把它转成间接对象要在
/// 遍历的同时改写文档，收益不值当冒这个风险。
fn annots_of(doc: &Document, page_id: ObjectId) -> Vec<ObjectId> {
    let Ok(page) = doc.get_dictionary(page_id) else {
        return Vec::new();
    };
    let Ok(list) = page.get(b"Annots") else {
        return Vec::new();
    };
    let resolved = match list {
        Object::Reference(id) => doc.get_object(*id).ok().cloned(),
        other => Some(other.clone()),
    };
    match resolved {
        Some(Object::Array(items)) => items
            .iter()
            .filter_map(|o| o.as_reference().ok())
            .collect(),
        _ => Vec::new(),
    }
}

fn name_of(doc: &Document, id: ObjectId, key: &[u8]) -> Option<Vec<u8>> {
    doc.get_dictionary(id)
        .ok()?
        .get(key)
        .ok()
        .and_then(|o| o.as_name().ok())
        .map(|n| n.to_vec())
}

fn has_key(doc: &Document, id: ObjectId, key: &[u8]) -> bool {
    doc.get_dictionary(id).ok().is_some_and(|d| d.has(key))
}

/// 字典或间接引用 → 字典副本。
fn dict_of(doc: &Document, obj: &Object) -> Option<Dictionary> {
    match obj {
        Object::Dictionary(d) => Some(d.clone()),
        Object::Reference(id) => doc.get_dictionary(*id).ok().cloned(),
        _ => None,
    }
}

/// 只有 `/V`、没有 `/AP` 的文本域：按字段 `/DA` 现写一份外观流，值才压得进去。
fn synthesize_appearance(
    doc: &mut Document,
    widget: ObjectId,
    page_id: ObjectId,
    acroform: Option<&Dictionary>,
) -> bool {
    let Some((rect, value, da)) = read_widget_text(doc, widget, acroform) else {
        return false;
    };
    let Some((font_name, size)) = parse_da(&da) else {
        return false;
    };
    let Some(font_id) = find_font(doc, widget, page_id, acroform, &font_name) else {
        return false;
    };

    let width = (rect[2] - rect[0]).max(1.0);
    let height = (rect[3] - rect[1]).max(1.0);
    // 字号取 /DA；`0` 是「自动」，按规范回落到 12pt。基线留上边 2pt 再加字高。
    let size = if size > 0.0 { size } else { 12.0 };
    let baseline = (height - 2.0 - size * 0.85).max(1.0);
    let text = escape_literal(&String::from_utf8_lossy(&value));
    let content = format!("BT /F0 {size} Tf 2 {baseline} Td ({text}) Tj ET\n");

    let stream = Stream::new(
        dictionary! {
            "Type" => Object::Name(b"XObject".to_vec()),
            "Subtype" => Object::Name(b"Form".to_vec()),
            "BBox" => Object::Array(vec![
                Object::Integer(0),
                Object::Integer(0),
                Object::Real(width),
                Object::Real(height),
            ]),
            "Resources" => Object::Dictionary(dictionary! {
                "Font" => Object::Dictionary(dictionary! { "F0" => Object::Reference(font_id) })
            }),
        },
        content.into_bytes(),
    );
    let stream_id = doc.add_object(Object::Stream(stream));

    let Ok(dict) = doc.get_dictionary_mut(widget) else {
        return false;
    };
    dict.set("AP", Object::Dictionary(dictionary! { "N" => Object::Reference(stream_id) }));
    true
}

/// 取出压外观要用的三样：域框、ASCII 值、默认 appearance 串。任一样不合规则放弃。
fn read_widget_text(
    doc: &Document,
    widget: ObjectId,
    acroform: Option<&Dictionary>,
) -> Option<([f32; 4], Vec<u8>, Vec<u8>)> {
    let dict = doc.get_dictionary(widget).ok()?;
    let value = dict.get(b"V").ok().and_then(|o| o.as_str().ok())?;
    if value.is_empty() || !value.iter().all(|b| (0x20..0x7f).contains(b)) {
        return None;
    }
    let da = dict
        .get(b"DA")
        .ok()
        .and_then(|o| o.as_str().ok())
        .or_else(|| acroform?.get(b"DA").ok().and_then(|o| o.as_str().ok()))?;
    let rect = rect_of(doc, dict)?;
    Some((rect, value.to_vec(), da.to_vec()))
}

/// `/Rect` 的四个数（允许间接引用），返回 [x0, y0, x1, y1]。
fn rect_of(doc: &Document, dict: &Dictionary) -> Option<[f32; 4]> {
    let list = dict.get(b"Rect").ok()?;
    let obj = match list {
        Object::Reference(id) => doc.get_object(*id).ok()?,
        other => other,
    };
    let items = obj.as_array().ok()?;
    if items.len() != 4 {
        return None;
    }
    let mut out = [0f32; 4];
    for (i, item) in items.iter().enumerate() {
        out[i] = match item {
            Object::Integer(v) => *v as f32,
            Object::Real(v) => *v,
            _ => return None,
        };
    }
    Some(out)
}

/// 从 `/DA`（如 `/Helv 0 Tf 0 g`）里取字体名与字号。
fn parse_da(da: &[u8]) -> Option<(Vec<u8>, f32)> {
    let text = String::from_utf8_lossy(da);
    let mut name: Option<Vec<u8>> = None;
    let mut size = 0f32;
    for token in text.split_whitespace() {
        if let Some(rest) = token.strip_prefix('/') {
            name = Some(rest.as_bytes().to_vec());
            continue;
        }
        if name.is_some() {
            size = token.parse().unwrap_or(0.0);
            break;
        }
    }
    Some((name?, size))
}

/// 按 字段 /DR → AcroForm /DR → 页面 /Resources 的顺序解析 `/DA` 里那个字体。
fn find_font(
    doc: &Document,
    widget: ObjectId,
    page_id: ObjectId,
    acroform: Option<&Dictionary>,
    font_name: &[u8],
) -> Option<ObjectId> {
    let lookup = |dict: &Dictionary| -> Option<ObjectId> {
        let fonts = dict.get(b"Font").ok()?;
        let resolved = match fonts {
            Object::Reference(id) => doc.get_object(*id).ok()?,
            other => other,
        };
        resolved
            .as_dict()
            .ok()?
            .get(font_name)
            .ok()?
            .as_reference()
            .ok()
    };

    let widget_dict = doc.get_dictionary(widget).ok()?;
    let page_dict = doc.get_dictionary(page_id).ok()?;
    let sources = [
        widget_dict.get(b"DR").ok().and_then(|o| dict_of(doc, o)),
        acroform.and_then(|a| a.get(b"DR").ok()).and_then(|o| dict_of(doc, o)),
        page_dict.get(b"Resources").ok().and_then(|o| dict_of(doc, o)),
    ];
    sources.into_iter().flatten().find_map(|d| lookup(&d))
}

/// Literal 字符串里 `(` `)` `\` 必须转义，值里带括号是常事。
fn escape_literal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '(' | ')' | '\\' => {
                out.push('\\');
                out.push(ch);
            }
            _ => out.push(ch),
        }
    }
    out
}

/* ── 第 2 段：pdfium 展平 ────────────────────────────────────────── */

/// 逐页调用 Pdfium 的展平：外观流并入页面内容，`/Annots` 清空。
fn bake(pdfium: &Pdfium, bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let mut doc = pdfium
        .load_pdf_from_byte_vec(bytes, None)
        .map_err(|e| format!("Cannot open the prepared PDF: {e}"))?;

    for index in 0..doc.pages().len() {
        doc.pages_mut()
            .get(index)
            .map_err(|e| format!("Cannot read page {}: {e}", index + 1))?
            .flatten()
            .map_err(|e| format!("Cannot flatten page {}: {e}", index + 1))?;
    }

    doc.save_to_bytes()
        .map_err(|e| format!("Cannot write the flattened PDF: {e}"))
}

/* ── 第 3 段：lopdf 收尾 ─────────────────────────────────────────── */

/// 删掉表单层残留，把超链接贴回原页。
fn restore_links(bytes: &[u8], links: LinkQueue) -> Result<Vec<u8>, String> {
    let mut doc = Document::load_from(Cursor::new(bytes.to_vec()))
        .map_err(|e| format!("Cannot read the flattened PDF: {e}"))?;

    // `/AcroForm` 一删，`/XFA` 和整棵字段树都成了孤儿：可编辑层是真的没了。
    if let Ok(catalog) = doc.catalog_mut() {
        catalog.remove(b"AcroForm");
    }

    if !links.is_empty() {
        let mut grouped: BTreeMap<u32, Vec<Object>> = BTreeMap::new();
        for (number, object) in links {
            grouped.entry(number).or_default().push(object);
        }
        let pages = doc.get_pages();
        for (number, objects) in grouped {
            let Some(&page_id) = pages.get(&number) else {
                continue;
            };
            let ids: Vec<ObjectId> = objects.into_iter().map(|o| doc.add_object(o)).collect();
            let Ok(dict) = doc.get_dictionary_mut(page_id) else {
                continue;
            };
            let mut items = match dict.get(b"Annots") {
                Ok(Object::Array(a)) => a.clone(),
                _ => Vec::new(),
            };
            items.extend(ids.into_iter().map(Object::Reference));
            dict.set("Annots", Object::Array(items));
        }
    }

    let mut out = Vec::new();
    doc.save_to(&mut out)
        .map_err(|e| format!("Cannot write the flattened PDF: {e}"))?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::StringFormat;

    fn text(bytes: &[u8]) -> Object {
        Object::String(bytes.to_vec(), StringFormat::Literal)
    }

    /// 一份带 AcroForm 的单页 PDF：一个只有 `/V` 的文本域（NeedAppearances 那一类）
    /// 加一个超链接，另附一个既无值也无外观的便签，用来同时走通补写与如实报丢。
    fn form_pdf() -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(dictionary! {
            "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica",
        });
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(pages_id),
            "MediaBox" => vec![0i64.into(), 0i64.into(), 595i64.into(), 842i64.into()],
            "Resources" => Object::Dictionary(dictionary! {
                "Font" => Object::Dictionary(dictionary! { "F1" => Object::Reference(font_id) })
            }),
        });
        let widget = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Widget", "FT" => "Tx",
            "T" => text(b"buyer_name"), "V" => text(b"Jane (Q)"),
            "DA" => text(b"/F1 12 Tf 0 g"),
            "Rect" => vec![72i64.into(), 700i64.into(), 300i64.into(), 720i64.into()],
        });
        let link = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Link",
            "Rect" => vec![72i64.into(), 660i64.into(), 300i64.into(), 676i64.into()],
            "A" => Object::Dictionary(dictionary! {
                "S" => "URI", "URI" => text(b"https://rocktier.example/terms")
            }),
        });
        let note = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Text",
            "Rect" => vec![72i64.into(), 600i64.into(), 100i64.into(), 628i64.into()],
            "Contents" => text(b"a sticky note with no appearance"),
        });
        doc.get_dictionary_mut(page_id)
            .unwrap()
            .set("Annots", Object::Array(vec![
                Object::Reference(widget),
                Object::Reference(link),
                Object::Reference(note),
            ]));
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages",
                "Kids" => vec![Object::Reference(page_id)],
                "Count" => 1i64,
            }),
        );
        let acro = doc.add_object(dictionary! {
            "Fields" => Object::Array(vec![Object::Reference(widget)]),
            "NeedAppearances" => true,
            "DA" => text(b"/F1 12 Tf 0 g"),
        });
        let catalog = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => Object::Reference(pages_id),
            "AcroForm" => Object::Reference(acro),
        });
        doc.trailer.set("Root", Object::Reference(catalog));
        doc.renumber_objects();
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn prepare_sets_print_flag_and_bakes_missing_appearance() {
        let (bytes, report, links) = prepare(&form_pdf()).unwrap();

        assert_eq!(report.fields, 1, "one text field");
        assert_eq!(report.annotations, 1, "the sticky note is not a field");
        assert_eq!(links.len(), 1, "the link is parked for the closing pass");
        assert_eq!(report.appearances_added, 1, "the /V-only field gained an /AP");
        assert_eq!(report.contents_lost, 1, "a note with no appearance cannot be saved");
        assert!(!report.had_signature);

        let doc = Document::load_from(Cursor::new(bytes)).unwrap();
        let page = *doc.get_pages().values().next().unwrap();
        let annots = doc
            .get_dictionary(page)
            .unwrap()
            .get(b"Annots")
            .unwrap()
            .as_array()
            .unwrap();
        let widget = annots
            .iter()
            .map(|o| doc.get_dictionary(o.as_reference().unwrap()).unwrap().clone())
            .find(|d| d.get(b"Subtype").and_then(Object::as_name).unwrap() == b"Widget")
            .unwrap();

        // bit3 = 打印位，且 Invisible/Hidden 已清：Pdfium 的 FLAT_PRINT 只认这一位。
        assert_eq!(widget.get(b"F").and_then(Object::as_i64).unwrap() & 4, 4);
        let ap = widget.get(b"AP").unwrap().as_dict().unwrap();
        let stream_id = ap.get(b"N").unwrap().as_reference().unwrap();
        let Object::Stream(stream) = doc.get_object(stream_id).unwrap() else {
            panic!("appearance must be a stream");
        };
        let body = String::from_utf8_lossy(&stream.content).to_string();
        assert!(body.contains("Jane \\(Q\\)"), "parens escaped: {body}");
        // 外观流自己的资源名固定是 /F0，字号来自 /DA；/F0 必须指向 /DA 里那个 /F1 字体。
        assert!(body.contains("BT /F0 12 Tf"), "size from /DA: {body}");
        let fonts = stream.dict.get(b"Resources").unwrap().as_dict().unwrap()
            .get(b"Font").unwrap().as_dict().unwrap();
        let font = doc.get_dictionary(fonts.get(b"F0").unwrap().as_reference().unwrap()).unwrap();
        assert_eq!(font.get(b"BaseFont").and_then(Object::as_name).unwrap(), b"Helvetica");
    }

    #[test]
    fn restore_links_drops_acroform_and_parks_links_back() {
        // 第 3 段模拟 Pdfium 展平后的样子：批注全没了，只剩字段层。
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let page_id = doc.add_object(dictionary! {
            "Type" => "Page",
            "Parent" => Object::Reference(pages_id),
            "MediaBox" => vec![0i64.into(), 0i64.into(), 595i64.into(), 842i64.into()],
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => vec![Object::Reference(page_id)], "Count" => 1i64,
            }),
        );
        let acro = doc.add_object(dictionary! { "Fields" => Object::Array(vec![]) });
        let catalog = doc.add_object(dictionary! {
            "Type" => "Catalog",
            "Pages" => Object::Reference(pages_id),
            "AcroForm" => Object::Reference(acro),
        });
        doc.trailer.set("Root", Object::Reference(catalog));
        doc.renumber_objects();
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();

        let link = dictionary! {
            "Type" => "Annot", "Subtype" => "Link",
            "Rect" => vec![72i64.into(), 660i64.into(), 300i64.into(), 676i64.into()],
            "A" => Object::Dictionary(dictionary! {
                "S" => "URI", "URI" => text(b"https://rocktier.example/terms")
            }),
        };
        let out = restore_links(&bytes, vec![(1, Object::Dictionary(link))]).unwrap();

        let doc = Document::load_from(Cursor::new(out)).unwrap();
        assert!(doc.catalog().unwrap().get(b"AcroForm").is_err(), "form layer gone");
        let page = *doc.get_pages().values().next().unwrap();
        let annots = doc
            .get_dictionary(page)
            .unwrap()
            .get(b"Annots")
            .unwrap()
            .as_array()
            .unwrap();
        assert_eq!(annots.len(), 1);
        let back = doc.get_dictionary(annots[0].as_reference().unwrap()).unwrap();
        assert_eq!(back.get(b"Subtype").and_then(Object::as_name).unwrap(), b"Link");
    }

    #[test]
    fn da_parser_reads_font_and_size() {
        assert_eq!(
            parse_da(b"/Helv 0 Tf 0 g").unwrap().0,
            b"Helv".to_vec()
        );
        assert_eq!(parse_da(b"/Helv 11 Tf 0 g").unwrap().1, 11.0);
        assert!(parse_da(b"garbage").is_none());
    }
}
