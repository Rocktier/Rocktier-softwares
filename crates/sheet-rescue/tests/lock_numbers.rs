//! Phase 1 内核的端到端断言：真 zip 进、真 zip 出、真读手回读。
//!
//! 样张用手写 OOXML 片段 zip 出来，而不是拿写手造：写手怎么把一个 f64 落成
//! `<v>` 文本（`1234567890123456` 还是 `1.2345E+15`）不是本内核该迁就的行为，
//! 而「表格软件存进包里的就是这个字面量」才是我们要钉住的现场。
//! 另一头用 `calamine` 回读，保证改动是真实工具链读得出文本，而不只是
//! 我的字符串拼接自洽。

use std::io::{Cursor, Read, Write};

use calamine::{Data, Reader};
use rust_xlsxwriter::Workbook;
use sheet_rescue::{rescue, Error};
use zip::read::ZipArchive;
use zip::write::{FileOptions, ZipWriter};
use zip::CompressionMethod;

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#;

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;

/// 表名故意用中文：核对条要把这个名字给用户看，顺带钉住 rels 映射没走错。
const WORKBOOK: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="订单明细" sheetId="1" r:id="rId1"/></sheets></workbook>"#;

const WORKBOOK_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;

const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#;

const PLAIN_XF: &str = r#"<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>"#;

const ORIGINAL_XF: &str = r#"<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>"#;

/// `[Content_Types].xml` 里声明样式表的那条 Override。
const STYLES_OVERRIDE: &str = r#"<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>"#;

/// `workbook.xml.rels` 里指向样式表的那条关系。
const STYLES_REL: &str = r#"<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>"#;

/// 样式索引 1 已经是预置文本格式 `@`（numFmtId 49）
fn styles_already_text() -> String {
    STYLES.replace(
        PLAIN_XF,
        r#"<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>"#,
    )
}

/// 样式索引 1 带着字体、底色和子元素 `<alignment/>`
fn styles_highlighted() -> String {
    STYLES.replace(
        PLAIN_XF,
        r#"<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="3" applyFont="1" applyFill="1" xfId="0"><alignment horizontal="center"/></xf></cellXfs>"#,
    )
}

fn sheet(rows: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>{rows}</sheetData></worksheet>"#
    )
}

fn xlsx(parts: &[(&str, &str)]) -> Vec<u8> {
    // zip 9 的 ZipWriter 要求 `W: Write + Seek`，Vec 不实现 Seek —— 套 Cursor
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, body) in parts {
        let options = FileOptions::<()>::default().compression_method(CompressionMethod::Deflated);
        writer.start_file(*name, options).unwrap();
        writer.write_all(body.as_bytes()).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn base_parts<'a>(sheet_xml: &'a str, styles_xml: &'a str) -> Vec<(&'a str, &'a str)> {
    vec![
        ("[Content_Types].xml", CONTENT_TYPES),
        ("_rels/.rels", ROOT_RELS),
        ("xl/workbook.xml", WORKBOOK),
        ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS),
        ("xl/styles.xml", styles_xml),
        ("xl/worksheets/sheet1.xml", sheet_xml),
    ]
}

fn entry(bytes: &[u8], name: &str) -> String {
    let mut archive = ZipArchive::new(Cursor::new(bytes.to_vec())).unwrap();
    let mut body = String::new();
    archive
        .by_name(name)
        .unwrap()
        .read_to_string(&mut body)
        .unwrap();
    body
}

fn names(bytes: &[u8]) -> Vec<String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes.to_vec())).unwrap();
    // `by_index` 返的 `ZipFile<'_>` 借用 archive，闭包里带不出去；逐条取名字用 for。
    let mut out = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        let file = archive.by_index(index).unwrap();
        out.push(file.name().unwrap().to_string());
    }
    out
}

fn read_sheet(bytes: &[u8], sheet: &str) -> calamine::Range<Data> {
    let mut workbook = calamine::Xlsx::new(Cursor::new(bytes.to_vec())).unwrap();
    workbook.worksheet_range(sheet).expect("应能按表名读到这张表")
}

/// 数值口径才是断言重点（calamine 把 `<v>7</v>` 读成 Int 还是 Float 属实现细节），
/// 所以 Int/Float 都归一到 f64。
///
/// calamine 的 `Range::get` 收**区间相对**坐标，`get_value` 才收 A1 口径的绝对地址：
/// range 的起点取决于表里第一个有值的格子，用相对坐标断言会在首行空格时静默指错格。
/// 回读一律按绝对地址，断言说的才是「这个单元格」本身。
fn number(range: &calamine::Range<Data>, row: u32, col: u32) -> Option<f64> {
    match range.get_value((row, col)) {
        Some(Data::Int(value)) => Some(*value as f64),
        Some(Data::Float(value)) => Some(*value),
        _ => None,
    }
}

#[test]
fn locks_a_16_digit_order_number_and_keeps_its_format() {
    let rows = r#"<row r="1"><c r="A1" t="inlineStr"><is><t>单号</t></is></c></row><row r="2"><c r="A2" s="0"><v>1234567890123456</v></c><c r="B2"><v>42.5</v></c></row>"#;
    let xml = sheet(rows);
    let input = xlsx(&base_parts(&xml, STYLES));

    let out = rescue(&input).expect("rescue 应成功");

    assert_eq!(out.report.locked, 1, "只应锁掉那个 16 位单号");
    assert_eq!(out.report.sheets, 1);
    assert_eq!(out.report.reasons, vec![("LONG_DIGITS", 1)]);
    let change = &out.report.changes[0];
    assert_eq!(change.cell, "A2");
    // 表名取自 xl/workbook.xml，不是 sheet1.xml 这种包内路径
    assert_eq!(change.sheet, "订单明细");
    assert_eq!(change.value, "1234567890123456");
    assert!(!out.report.truncated);

    let body = entry(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        body.contains(r#"<c r="A2" s="1" t="inlineStr"><is><t>1234567890123456</t></is></c>"#),
        "改写后的单元格形态不对：{body}"
    );
    assert!(!body.contains("<v>1234567890123456</v>"));
    assert!(
        body.contains(r#"<c r="B2"><v>42.5</v></c>"#),
        "普通数值不该被动：{body}"
    );
    assert!(
        body.contains(r#"<c r="A1" t="inlineStr"><is><t>单号</t></is></c>"#),
        "本来就是文本的单元格应原样保留：{body}"
    );

    let styles = entry(&out.bytes, "xl/styles.xml");
    assert!(
        styles.contains(r#"<cellXfs count="2">"#),
        "派生样式应追加进 cellXfs 并同步 count：{styles}"
    );
    assert!(
        styles.contains(r#"<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>"#),
        "新样式应派生自原 xf，只动 numFmtId 与 applyNumberFormat：{styles}"
    );
    assert!(
        styles.contains(ORIGINAL_XF),
        "原样式条目不得被就地改写：{styles}"
    );

    let range = read_sheet(&out.bytes, "订单明细");
    assert_eq!(
        range.get_value((1, 0)),
        Some(&Data::String("1234567890123456".into())),
        "calamine 应读到文本，而不是被截断的浮点"
    );
    assert_eq!(number(&range, 1, 1), Some(42.5));
    assert_eq!(
        range.get_value((0, 0)),
        Some(&Data::String("单号".into())),
        "未改动的文本单元格应读回原样"
    );
}

#[test]
fn preserves_the_style_appearance_of_a_highlighted_cell() {
    let rows = r#"<row r="5"><c r="C5" s="1"><v>9012345678901234</v></c></row>"#;
    let xml = sheet(rows);
    let styles = styles_highlighted();
    let input = xlsx(&base_parts(&xml, &styles));

    let out = rescue(&input).expect("rescue 应成功");
    assert_eq!(out.report.locked, 1);

    let body = entry(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(
        body.contains(r#"s="2""#),
        "应指向新追加的派生样式：{body}"
    );
    let rendered = entry(&out.bytes, "xl/styles.xml");
    assert!(
        rendered.contains(r#"<xf numFmtId="49" fontId="1" fillId="2" borderId="3" applyFont="1" applyFill="1" xfId="0" applyNumberFormat="1"><alignment horizontal="center"/></xf>"#),
        "派生样式必须带上字体、底色与原子元素，否则等于顺手改了用户的表：{rendered}"
    );
    assert!(rendered.contains(r#"<cellXfs count="3">"#));
}

#[test]
fn an_already_text_formatted_cell_derives_no_extra_style() {
    let rows = r#"<row r="2"><c r="A2" s="1"><v>1234567890123456</v></c></row><row r="3"><c r="A3" s="1"><v>2234567890123457</v></c></row>"#;
    let xml = sheet(rows);
    let styles = styles_already_text();
    let input = xlsx(&base_parts(&xml, &styles));

    let out = rescue(&input).expect("rescue 应成功");
    assert_eq!(out.report.locked, 2);
    let rendered = entry(&out.bytes, "xl/styles.xml");
    assert!(
        rendered.contains(r#"<cellXfs count="2">"#),
        "样式已经是文本格式（numFmtId 49），不该再派生第三条：{rendered}"
    );
    let body = entry(&out.bytes, "xl/worksheets/sheet1.xml");
    assert_eq!(body.matches("inlineStr").count(), 2);
}

#[test]
fn shares_one_derived_style_between_cells_of_the_same_original_style() {
    let rows = r#"<row r="2"><c r="A2" s="0"><v>1234567890123456</v></c><c r="B2" s="0"><v>2234567890123457</v></c></row>"#;
    let xml = sheet(rows);
    let input = xlsx(&base_parts(&xml, STYLES));

    let out = rescue(&input).expect("rescue 应成功");
    assert_eq!(out.report.locked, 2);
    let rendered = entry(&out.bytes, "xl/styles.xml");
    assert_eq!(
        rendered.matches("numFmtId=\"49\"").count(),
        1,
        "同一个原样式只派生一份：{rendered}"
    );
    assert!(rendered.contains(r#"<cellXfs count="2">"#));
}

#[test]
fn leaves_formula_and_non_numeric_cells_untouched() {
    let rows = r#"<row r="2"><c r="A2" s="0"><f>MID(B2,1,16)</f><v>1234567890123456</v></c><c r="B2" t="s"><v>0</v></c><c r="C2" t="e"><v>#VALUE!</v></c><c r="D2" t="b"><v>1</v></c></row>"#;
    let xml = sheet(rows);
    let input = xlsx(&base_parts(&xml, STYLES));

    let out = rescue(&input).expect("rescue 应成功");
    assert_eq!(out.report.locked, 0);
    // 没改动就该逐字交回原文件：前端可以放心做前后哈希对比
    assert_eq!(out.bytes, input, "无改动时输出必须与输入完全一致");
}

#[test]
fn keeps_every_other_part_of_the_package_byte_identical() {
    let rows = r#"<row r="2"><c r="A2" s="0"><v>1234567890123456</v></c></row>"#;
    let xml = sheet(rows);
    let input = xlsx(&base_parts(&xml, STYLES));

    let out = rescue(&input).expect("rescue 应成功");
    assert_eq!(names(&out.bytes), names(&input), "包内条目与顺序不得增减");
    for part in [
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/workbook.xml",
        "xl/_rels/workbook.xml.rels",
    ] {
        assert_eq!(entry(&out.bytes, part), entry(&input, part), "{part} 不该被动过");
    }
}

#[test]
fn works_without_a_styles_part() {
    let rows = r#"<row r="2"><c r="A2" s="0"><v>1234567890123456</v></c></row>"#;
    let xml = sheet(rows);
    // 「没有样式表」要连声明一起摘干净：留一条指向不存在条目的 Override / 关系是坏包，
    // 读手对它怎么反应都不说明内核的事。这里要钉的是合法缺样式的包也能被救。
    let content_types = CONTENT_TYPES.replace(STYLES_OVERRIDE, "");
    let workbook_rels = WORKBOOK_RELS.replace(STYLES_REL, "");
    assert_ne!(content_types, CONTENT_TYPES, "样张该真的摘掉 styles 的 Override");
    assert_ne!(workbook_rels, WORKBOOK_RELS, "样张该真的摘掉 styles 关系");
    let parts = [
        ("[Content_Types].xml", content_types.as_str()),
        ("_rels/.rels", ROOT_RELS),
        ("xl/workbook.xml", WORKBOOK),
        ("xl/_rels/workbook.xml.rels", workbook_rels.as_str()),
        ("xl/worksheets/sheet1.xml", xml.as_str()),
    ];
    let input = xlsx(&parts);

    let out = rescue(&input).expect("缺样式表不该整单拒掉");
    assert_eq!(out.report.locked, 1);
    let body = entry(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(body.contains(r#"t="inlineStr""#));
    let range = read_sheet(&out.bytes, "订单明细");
    assert_eq!(
        range.get_value((1, 0)),
        Some(&Data::String("1234567890123456".into())),
        "缺样式表的包也应被 calamine 读回文本，实际 range = {range:?}"
    );
}

#[test]
fn rejects_a_file_that_is_not_a_package() {
    let csv = b"id,name\n1,x\n";
    assert!(!sheet_rescue::is_xlsx(csv));
    assert_eq!(rescue(csv).err(), Some(Error::NotXlsx));
    // 老 OLE2 容器头走 .xls 转换分支；只有 8 字节头的残片应报结构坏而不是 NotXlsx
    let legacy = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];
    assert!(!sheet_rescue::is_xlsx(&legacy));
    assert!(sheet_rescue::is_xls(&legacy));
    assert!(matches!(rescue(&legacy), Err(Error::Malformed(_))));
}

/// 与 `apps/table` 现成的写手栈对一次：Table 导出的 xlsx 走 rescue 必须无损，
/// 这是「同一份内核双端复用」不会打爆现有产品的前提。
#[test]
fn a_table_generated_workbook_round_trips() {
    let mut workbook = Workbook::new();
    let ws = workbook.add_worksheet();
    ws.write_string(0, 0, "型号").unwrap();
    ws.write_string(0, 1, "数量").unwrap();
    ws.write_string(1, 0, "00123456789012345678").unwrap();
    ws.write_number(1, 1, 7.0).unwrap();
    let input = workbook.save_to_buffer().unwrap();
    assert!(sheet_rescue::is_xlsx(&input));

    let out = rescue(&input).expect("Table 产物应能被 rescue 处理");
    let range = read_sheet(&out.bytes, "Sheet1");
    assert_eq!(
        range.get_value((0, 0)),
        Some(&Data::String("型号".into())),
        "表头不该被改动"
    );
    assert_eq!(
        range.get_value((1, 0)),
        Some(&Data::String("00123456789012345678".into())),
        "写手已经存成文本的长编号，rescue 不该把它变成别的形态"
    );
    assert_eq!(number(&range, 1, 1), Some(7.0));
}
