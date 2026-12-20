//! 工作表 XML 的单元格改写：只替换需要锁的那几个 `<c>`，其余字节原样保留。
//!
//! 口径是**手术式 splice 而不是解析后重新序列化**：一张真实工作表里带着
//! `xl/richData` 绑定、条件格式、`<f t="array">`、命名空间声明等本内核并不
//! 认识的结构，整体重序列化等于把它们抹掉。rescue 的立身之本是「除读数
//! 之外一字不改」，所以只在定位到目标 `<c>` 时替换那一段。

use quick_xml::events::Event;
use quick_xml::Reader;

use crate::protect;
use crate::styles::Styles;
use crate::{tag_name, Change, Error};

const C: &[u8] = b"c";
const V: &[u8] = b"v";
const F: &[u8] = b"f";
const K_R: &[u8] = b"r";
const K_S: &[u8] = b"s";
const K_T: &[u8] = b"t";
const NUMERIC: &[u8] = b"n";

pub(crate) struct SheetEdit {
    pub(crate) bytes: Vec<u8>,
    pub(crate) changes: Vec<Change>,
}

/// 改写一张工作表。`sheet` 是给人看的表名（`xl/workbook.xml` 里的顺序名），
/// `styles` 为 `None` 时沿用原样式索引——文本语义已经由 `t="inlineStr"` 成立，
/// 不该因为样式表读不懂就整单拒掉。
pub(crate) fn rewrite(
    xml: &[u8],
    sheet: &str,
    styles: &mut Option<Styles>,
) -> Result<SheetEdit, Error> {
    let mut reader = Reader::from_slice(xml);
    let mut buf: Vec<u8> = Vec::new();
    let mut out: Vec<u8> = Vec::with_capacity(xml.len());
    let mut cursor = 0usize;
    let mut changes: Vec<Change> = Vec::new();

    loop {
        let cell_start = reader.buffer_position();
        match reader.read_event(&mut buf) {
            Err(err) => return Err(Error::Malformed(format!("{sheet}: {err}"))),
            Ok(Event::Eof) => break,
            Ok(Event::Start(e)) if tag_name(e.name().into_inner()) == C => {
                let attrs = crate::collect_attrs(&e)?;
                let mut style = 0u32;
                let mut reference = String::new();
                let mut numeric = true;
                for (key, value) in &attrs {
                    if key.as_slice() == K_S {
                        style = parse_index(value);
                    } else if key.as_slice() == K_R {
                        reference = lossy(value);
                    } else if key.as_slice() == K_T {
                        numeric = value.is_empty() || value.as_slice() == NUMERIC;
                    }
                }
                if !numeric {
                    continue;
                }
                let mut cell_end = reader.buffer_position();
                let mut value: Option<Vec<u8>> = None;
                let mut has_formula = false;
                loop {
                    match reader.read_event(&mut buf) {
                        Err(err) => return Err(Error::Malformed(format!("{sheet}: {err}"))),
                        Ok(Event::Eof) => {
                            return Err(Error::Malformed(format!("{sheet}: 单元格未闭合")))
                        }
                        Ok(Event::End(e)) if tag_name(e.name().into_inner()) == C => {
                            cell_end = reader.buffer_position();
                            break;
                        }
                        Ok(Event::Start(e) | Event::Empty(e))
                            if tag_name(e.name().into_inner()) == F =>
                        {
                            has_formula = true;
                        }
                        Ok(Event::Start(e)) if tag_name(e.name().into_inner()) == V => {
                            let mut text: Vec<u8> = Vec::new();
                            loop {
                                match reader.read_event(&mut buf) {
                                    Err(err) => {
                                        return Err(Error::Malformed(format!("{sheet}: {err}")))
                                    }
                                    Ok(Event::Text(t)) => {
                                        let inner = t.into_inner();
                                        text.extend_from_slice(&inner);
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
                if has_formula {
                    continue;
                }
                let Some(raw) = value else { continue };
                // 原样搬运 `<v>` 里的字节：实体（`&amp;` 之类）在源文件里本就是
                // 转义形态，直接进 `<is><t>` 仍然正确；先 unescape 再拼反而要
                // 自己承担一遍转义责任。
                let Some(text) = std::str::from_utf8(&raw).ok() else {
                    continue;
                };
                let Some(reason) = protect::numeric_lock_reason(text) else {
                    continue;
                };
                let new_style = match styles.as_mut() {
                    Some(editor) => editor.text_style_of(style),
                    None => style,
                };
                let mut cell: Vec<u8> = Vec::with_capacity(raw.len() + 48);
                cell.extend_from_slice(b"<c");
                for (key, val) in &attrs {
                    if key.as_slice() == K_T || key.as_slice() == K_S {
                        continue;
                    }
                    cell.push(b' ');
                    cell.extend_from_slice(key);
                    cell.extend_from_slice(b"=\"");
                    cell.extend_from_slice(val);
                    cell.push(b'"');
                }
                cell.extend_from_slice(format!(" s=\"{new_style}\" t=\"inlineStr\">").as_bytes());
                cell.extend_from_slice(b"<is><t>");
                cell.extend_from_slice(&raw);
                cell.extend_from_slice(b"</t></is></c>");
                out.extend_from_slice(&xml[cursor..cell_start]);
                out.extend_from_slice(&cell);
                cursor = cell_end;
                changes.push(Change {
                    sheet: sheet.to_string(),
                    cell: reference,
                    value: lossy(&raw),
                    reason,
                });
            }
            _ => {}
        }
    }
    out.extend_from_slice(&xml[cursor..]);
    Ok(SheetEdit {
        bytes: out,
        changes,
    })
}

fn parse_index(raw: &[u8]) -> u32 {
    std::str::from_utf8(raw)
        .ok()
        .and_then(|v| v.trim().parse::<u32>().ok())
        .unwrap_or(0)
}

fn lossy(raw: &[u8]) -> String {
    String::from_utf8_lossy(raw).into_owned()
}
