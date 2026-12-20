//! 工作表 XML 的单元格改写：只替换需要改的那几个 `<c>`，其余字节原样保留。
//!
//! 口径是**手术式 splice 而不是解析后重新序列化**：一张真实工作表里带着
//! 条件格式、`<f t="array">`、命名空间声明等本内核并不认识的结构，整体重
//! 序列化等于把它们抹掉。rescue 的立身之本是「除读数之外一字不改」，所以
//! 只在定位到目标 `<c>` 时替换那一段。
//!
//! 两类目标：会被读数损坏的数字格锁成文本；格子内嵌图（`vm` 绑定或图片函数
//! 公式）摘成普通空单元格，并把媒体记进 [`SheetEdit::placements`] 交给
//! `images::plan` 抬成浮动图片。
//!
//! 偏移一律取自 `Reader::buffer_position()`（字节数，对着输入 `&[u8]` 算），
//! 事件本身借的是输入切片的 `&str`——quick-xml 0.42 是 UTF-8 口径，没有
//! `from_slice`，只有 `Reader::<&[u8]>::from_str`。

use quick_xml::events::Event;
use quick_xml::Reader;

use crate::images::{ImageIndex, Placement, REASON_DISPIMG};
use crate::protect;
use crate::styles::Styles;
use crate::{tag_local, Attr, Change, Error};

const C: &str = "c";
const V: &str = "v";
const F: &str = "f";
const K_R: &str = "r";
const K_S: &str = "s";
const K_T: &str = "t";
const K_VM: &str = "vm";
const NUMERIC: &str = "n";

pub(crate) struct SheetEdit {
    pub(crate) bytes: Vec<u8>,
    pub(crate) changes: Vec<Change>,
    pub(crate) placements: Vec<Placement>,
}

/// 改写一张工作表。`sheet` 是给人看的表名（`xl/workbook.xml` 里的顺序名），
/// `styles` 为 `None` 时沿用原样式索引——文本语义已经由 `t="inlineStr"` 成立，
/// 不该因为样式表读不懂就整单拒掉。
pub(crate) fn rewrite(
    xml: &[u8],
    sheet: &str,
    styles: &mut Option<Styles>,
    images: &ImageIndex,
) -> Result<SheetEdit, Error> {
    let text = std::str::from_utf8(xml)
        .map_err(|err| Error::Malformed(format!("{sheet}: 工作表不是 UTF-8: {err}")))?;
    let mut reader = Reader::from_str(text);
    let mut out: Vec<u8> = Vec::with_capacity(xml.len());
    let mut cursor = 0usize;
    let mut changes: Vec<Change> = Vec::new();
    let mut placements: Vec<Placement> = Vec::new();

    loop {
        let cell_start = reader.buffer_position() as usize;
        match reader.read_event() {
            Err(err) => return Err(Error::Malformed(format!("{sheet}: {err}"))),
            Ok(Event::Eof) => break,
            Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == C => {
                let attrs = crate::collect_attrs(&e)?;
                let mut style = 0u32;
                let mut reference = String::new();
                let mut numeric = true;
                let mut vm: Option<String> = None;
                for (key, value) in &attrs {
                    if key == K_S {
                        style = parse_index(value);
                    } else if key == K_R {
                        reference = value.clone();
                    } else if key == K_T {
                        numeric = value.is_empty() || value == NUMERIC;
                    } else if key == K_VM {
                        vm = Some(value.clone());
                    }
                }
                // 只在 `</c>` 那条 break 上赋值，别再给个立刻被盖掉的初值。
                let cell_end;
                let mut value: Option<String> = None;
                let mut formula = String::new();
                let mut has_formula = false;
                let mut in_formula = false;
                loop {
                    match reader.read_event() {
                        Err(err) => return Err(Error::Malformed(format!("{sheet}: {err}"))),
                        Ok(Event::Eof) => {
                            return Err(Error::Malformed(format!("{sheet}: 单元格未闭合")))
                        }
                        Ok(Event::End(e)) if tag_local(e.name().as_ref()) == C => {
                            cell_end = reader.buffer_position() as usize;
                            break;
                        }
                        Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == F => {
                            has_formula = true;
                            in_formula = true;
                            formula.clear();
                        }
                        Ok(Event::Empty(e)) if tag_local(e.name().as_ref()) == F => {
                            has_formula = true;
                        }
                        Ok(Event::End(e)) if tag_local(e.name().as_ref()) == F => {
                            in_formula = false;
                        }
                        Ok(Event::Text(t)) if in_formula => {
                            formula.push_str(&t.into_inner());
                        }
                        Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == V => {
                            let mut text = String::new();
                            loop {
                                match reader.read_event() {
                                    Err(err) => {
                                        return Err(Error::Malformed(format!("{sheet}: {err}")))
                                    }
                                    Ok(Event::Text(t)) => {
                                        // into_inner 给的是源文件原文，实体仍是转义形态
                                        text.push_str(&t.into_inner());
                                    }
                                    Ok(Event::End(_)) => break,
                                    Ok(Event::Eof) => {
                                        return Err(Error::Malformed(format!(
                                            "{sheet}: <v> 未闭合"
                                        )))
                                    }
                                    _ => {}
                                }
                            }
                            value = Some(text);
                        }
                        Ok(_) => {}
                    }
                }
                // 格子嵌图：先把目标 `<c>` 摘成空单元格（保留样式与其余属性），
                // 媒体位置另记，等整包扫完统一抬成浮动图片。
                let placement = images
                    .media_for(vm.as_deref(), &formula)
                    .and_then(|(media, reason)| {
                        parse_ref(&reference).map(|(col, row)| (col, row, media, reason))
                    });
                if let Some((col, row, media, reason)) = placement {
                    let cell = rewrite_image_cell(&attrs);
                    out.extend_from_slice(&xml[cursor..cell_start]);
                    out.extend_from_slice(&cell);
                    cursor = cell_end;
                    let mut shown = if reason == REASON_DISPIMG {
                        formula.clone()
                    } else {
                        value.take().unwrap_or_default()
                    };
                    if shown.is_empty() {
                        shown = formula;
                    }
                    changes.push(Change {
                        sheet: sheet.to_string(),
                        cell: reference.clone(),
                        value: shown,
                        reason,
                    });
                    placements.push(Placement {
                        row,
                        col,
                        media: media.to_string(),
                    });
                    continue;
                }
                if !numeric {
                    continue;
                }
                if has_formula {
                    continue;
                }
                let Some(raw) = value else { continue };
                let Some(reason) = protect::numeric_lock_reason(&raw) else {
                    continue;
                };
                let new_style = match styles.as_mut() {
                    Some(editor) => editor.text_style_of(style),
                    None => style,
                };
                // 属性顺序照抄源文件，只摘掉 `t` / `s` 再补在末尾：`r` 在前是
                // OOXML 的惯例，打乱顺序会让某些严格按序校验的读手报警。
                let mut cell: Vec<u8> = Vec::with_capacity(raw.len() + 48);
                cell.extend_from_slice(b"<c");
                for (key, val) in &attrs {
                    if key == K_T || key == K_S {
                        continue;
                    }
                    cell.push(b' ');
                    cell.extend_from_slice(key.as_bytes());
                    cell.extend_from_slice(b"=\"");
                    cell.extend_from_slice(val.as_bytes());
                    cell.push(b'"');
                }
                cell.extend_from_slice(format!(" s=\"{new_style}\" t=\"inlineStr\">").as_bytes());
                cell.extend_from_slice(b"<is><t>");
                cell.extend_from_slice(raw.as_bytes());
                cell.extend_from_slice(b"</t></is></c>");
                out.extend_from_slice(&xml[cursor..cell_start]);
                out.extend_from_slice(&cell);
                cursor = cell_end;
                changes.push(Change {
                    sheet: sheet.to_string(),
                    cell: reference,
                    value: raw,
                    reason,
                });
            }
            Ok(Event::Empty(e)) if tag_local(e.name().as_ref()) == C => {
                let attrs = crate::collect_attrs(&e)?;
                let mut reference = String::new();
                let mut vm: Option<String> = None;
                for (key, value) in &attrs {
                    if key == K_R {
                        reference = value.clone();
                    } else if key == K_VM {
                        vm = Some(value.clone());
                    }
                }
                let Some(vm_value) = vm.as_deref() else {
                    continue;
                };
                let Some((media, reason)) = images.media_for(Some(vm_value), "") else {
                    continue;
                };
                let Some((col, row)) = parse_ref(&reference) else {
                    continue;
                };
                let cell_end = reader.buffer_position() as usize;
                let cell = rewrite_image_cell(&attrs);
                out.extend_from_slice(&xml[cursor..cell_start]);
                out.extend_from_slice(&cell);
                cursor = cell_end;
                changes.push(Change {
                    sheet: sheet.to_string(),
                    cell: reference.clone(),
                    value: String::new(),
                    reason,
                });
                placements.push(Placement {
                    row,
                    col,
                    media: media.to_string(),
                });
            }
            _ => {}
        }
    }
    out.extend_from_slice(&xml[cursor..]);
    Ok(SheetEdit {
        bytes: out,
        changes,
        placements,
    })
}

/// 嵌图单元格的新写法：摘掉 `vm` 绑定，错误类型 `t="e"` 也摘掉，其余属性
/// （`r`、`s` 等）按原顺序保留，写成自闭合空单元格。
fn rewrite_image_cell(attrs: &[Attr]) -> Vec<u8> {
    let mut cell: Vec<u8> = Vec::with_capacity(48);
    cell.extend_from_slice(b"<c");
    for (key, val) in attrs {
        if key == K_VM || (key == K_T && val == "e") {
            continue;
        }
        cell.push(b' ');
        cell.extend_from_slice(key.as_bytes());
        cell.extend_from_slice(b"=\"");
        cell.extend_from_slice(val.as_bytes());
        cell.push(b'"');
    }
    cell.extend_from_slice(b"/>");
    cell
}

/// `B7` → `(列 1, 行 6)`（0-based）。解析不了就放弃这一格，宁可不动。
fn parse_ref(raw: &str) -> Option<(u32, u32)> {
    let mut col = 0u32;
    let mut letters = 0usize;
    for (idx, byte) in raw.bytes().enumerate() {
        if byte.is_ascii_alphabetic() {
            let upper = byte.to_ascii_uppercase();
            col = col
                .checked_mul(26)?
                .checked_add(u32::from(upper - b'A' + 1))?;
            letters = idx + 1;
        } else {
            break;
        }
    }
    if letters == 0 {
        return None;
    }
    let row = raw[letters..].parse::<u32>().ok()?;
    if row == 0 {
        return None;
    }
    Some((col.checked_sub(1)?, row - 1))
}

fn parse_index(raw: &str) -> u32 {
    raw.trim().parse::<u32>().unwrap_or(0)
}
