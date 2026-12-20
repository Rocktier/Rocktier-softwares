//! `xl/styles.xml` 的 `cellXfs` 增量改写：给某个既有样式派生一份「同样的外观 +
//! 文本格式」的新样式，其余字节原样保留。
//!
//! 为什么不能直接写 `s="0"`：被锁的单元格往往带着底色、边框、对齐（订单表里
//! 「型号」列通常有高亮）。换索引 = 把用户的格式一起改了，那是比科学计数法更
//! 显眼的破坏。所以派生条目逐字复制原 `xf` 的属性与子元素，只动
//! `numFmtId` / `applyNumberFormat`。`numFmtId` 49 是 OOXML 预置的 `@`（文本），
//! 不需要新增 `numFmts` 条目。

use std::collections::HashMap;

use quick_xml::events::{BytesStart, Event};
use quick_xml::Reader;

use crate::{tag_local, Attr, Rendered};

/// 从 `styles.xml` 载入 `cellXfs`。返回 `None` 表示包里没有可改的样式表
/// （缺文件、`<cellXfs/>` 自关闭、非 UTF-8 等）——此时 rescue 仍会写 `inlineStr`，
/// 只是沿用原样式索引：文本语义已经成立，不该因为样式表读不懂就整单拒掉。
pub(crate) struct Styles {
    source: Vec<u8>,
    tag_start: usize,
    tag_end: usize,
    close_start: usize,
    tag_attrs: Vec<Attr>,
    /// 原 `cellXfs` 里的每一条：属性 + （可选）子元素原文
    xfs: Vec<Xf>,
    /// 自定义 `numFmt` 中 formatCode 以 `@` 开头的 id
    text_numfmts: Vec<u32>,
    appended: Vec<Rendered>,
    cache: HashMap<u32, u32>,
}

struct Xf {
    attrs: Vec<Attr>,
    /// 子元素在 `source` 中的字节区间；`None` 表示自关闭
    inner: Option<(usize, usize)>,
}

impl Styles {
    pub(crate) fn load(xml: &[u8]) -> Option<Styles> {
        let text = std::str::from_utf8(xml).ok()?;
        let mut reader = Reader::from_str(text);
        let mut out = Styles {
            source: xml.to_vec(),
            tag_start: 0,
            tag_end: 0,
            close_start: 0,
            tag_attrs: Vec::new(),
            xfs: Vec::new(),
            text_numfmts: Vec::new(),
            appended: Vec::new(),
            cache: HashMap::new(),
        };
        let mut in_numfmts = false;
        let mut open_xf: Option<(usize, Xf)> = None;
        let mut found = false;
        loop {
            let pos = reader.buffer_position() as usize;
            match reader.read_event() {
                Ok(Event::Eof) => break,
                Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == "cellXfs" => {
                    out.tag_start = pos;
                    out.tag_end = reader.buffer_position() as usize;
                    out.tag_attrs = crate::collect_attrs(&e).ok()?;
                    found = true;
                }
                Ok(Event::Start(e)) if tag_local(e.name().as_ref()) == "numFmts" => {
                    in_numfmts = true;
                }
                Ok(Event::End(e)) if tag_local(e.name().as_ref()) == "numFmts" => {
                    in_numfmts = false;
                }
                Ok(Event::Start(e) | Event::Empty(e))
                    if in_numfmts && tag_local(e.name().as_ref()) == "numFmt" =>
                {
                    if let Some(id) = numfmt_text_id(&e) {
                        out.text_numfmts.push(id);
                    }
                }
                Ok(Event::Empty(e)) if found && tag_local(e.name().as_ref()) == "xf" => {
                    out.xfs.push(Xf {
                        attrs: crate::collect_attrs(&e).ok()?,
                        inner: None,
                    });
                }
                Ok(Event::Start(e)) if found && tag_local(e.name().as_ref()) == "xf" => {
                    open_xf = Some((
                        reader.buffer_position() as usize,
                        Xf {
                            attrs: crate::collect_attrs(&e).ok()?,
                            inner: None,
                        },
                    ));
                }
                Ok(Event::End(e)) if tag_local(e.name().as_ref()) == "cellXfs" => {
                    out.close_start = pos;
                    break;
                }
                Ok(Event::End(e)) if tag_local(e.name().as_ref()) == "xf" => {
                    // 只在真正的 </xf> 上收口：中间的 <alignment/> 等子元素不算
                    if let Some((inner_start, mut xf)) = open_xf.take() {
                        xf.inner = Some((inner_start, pos));
                        out.xfs.push(xf);
                    }
                }
                Err(_) => return None,
                _ => {}
            }
        }
        if !found || out.close_start == 0 {
            return None;
        }
        Some(out)
    }

    fn is_text(&self, attrs: &[Attr]) -> bool {
        let Some(raw) = attr_value(attrs, "numFmtId") else {
            return false;
        };
        let Ok(id) = raw.trim().parse::<u32>() else {
            return false;
        };
        // 49 = 预置 `@`；39/40 是 0.00 / #,##0.00，别顺手算进来
        id == 49 || self.text_numfmts.contains(&id)
    }

    /// 返回一个「外观同 `idx`、格式为文本」的 `cellXfs` 索引。
    pub(crate) fn text_style_of(&mut self, idx: u32) -> u32 {
        if let Some(&cached) = self.cache.get(&idx) {
            return cached;
        }
        let Some(xf) = self.xfs.get(idx as usize).or_else(|| self.xfs.first()) else {
            return idx;
        };
        if self.is_text(&xf.attrs) {
            return idx;
        }
        let mut attrs = xf.attrs.clone();
        set_attr(&mut attrs, "numFmtId", "49");
        set_attr(&mut attrs, "applyNumberFormat", "1");
        let inner = xf.inner.map(|(s, e)| &self.source[s..e]);
        let rendered = crate::render_element("xf", &attrs, inner);
        let base = self.xfs.len() as u32;
        if let Some(hit) = self.appended.iter().position(|r| *r == rendered) {
            let mapped = base + hit as u32;
            self.cache.insert(idx, mapped);
            return mapped;
        }
        self.appended.push(rendered);
        let mapped = base + self.appended.len() as u32 - 1;
        self.cache.insert(idx, mapped);
        mapped
    }

    /// 派生完所有单元格后产出新的 `styles.xml`。没派生过就原样返回。
    pub(crate) fn render(&self) -> Vec<u8> {
        if self.appended.is_empty() {
            return self.source.clone();
        }
        let count = self.xfs.len() + self.appended.len();
        let mut tag_attrs = self.tag_attrs.clone();
        set_attr(&mut tag_attrs, "count", &count.to_string());
        let mut out = Vec::with_capacity(self.source.len() + 64 * self.appended.len());
        out.extend_from_slice(&self.source[..self.tag_start]);
        out.extend(crate::render_open_tag("cellXfs", &tag_attrs));
        out.extend_from_slice(&self.source[self.tag_end..self.close_start]);
        for rendered in &self.appended {
            out.extend_from_slice(rendered);
        }
        out.extend_from_slice(&self.source[self.close_start..]);
        out
    }
}

fn attr_value<'a>(attrs: &'a [Attr], key: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|(k, _)| k == key)
        .map(|(_, v)| v.as_str())
}

/// 就地替换属性值，保持原有顺序；不存在则追加到末尾。
fn set_attr(attrs: &mut Vec<Attr>, key: &str, value: &str) {
    for (k, v) in attrs.iter_mut() {
        if k == key {
            *v = value.to_string();
            return;
        }
    }
    attrs.push((key.to_string(), value.to_string()));
}

/// 自定义 `numFmt` 若其 `formatCode` 以 `@` 开头，视为文本格式。
fn numfmt_text_id(e: &BytesStart) -> Option<u32> {
    let attrs = crate::collect_attrs(e).ok()?;
    let code = attr_value(&attrs, "formatCode").unwrap_or("");
    if !code.starts_with('@') {
        return None;
    }
    let raw = attr_value(&attrs, "id")?;
    raw.trim().parse::<u32>().ok()
}
