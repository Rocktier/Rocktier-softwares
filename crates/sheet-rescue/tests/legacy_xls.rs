//! 老 `.xls`（OLE2 + BIFF8）整份转 `.xlsx` 的端到端断言。
//!
//! 样张 `fixtures/legacy-wps.xls` 是脚本确定性拼出的 BIFF8 工作簿：
//! 两张中文表、文本/数值/RK/MULRK/公式缓存/布尔/合并格/行列尺寸、
//! 自定义格式与边框填充、两张表共用一张 BSE 图片。用 `calamine` 回读
//! 输出，确保不是我们自己的 XML 自洽。

use std::io::{Cursor, Read};

use calamine::{Data, Reader};
use sheet_rescue::{rescue, Error};
use zip::read::ZipArchive;

const FIXTURE: &[u8] = include_bytes!("fixtures/legacy-wps.xls");

fn names(bytes: &[u8]) -> Vec<String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut out = Vec::with_capacity(archive.len());
    for index in 0..archive.len() {
        let file = archive.by_index(index).unwrap();
        out.push(file.name().unwrap().to_string());
    }
    out
}

fn entry_bytes(bytes: &[u8], name: &str) -> Vec<u8> {
    let mut archive = ZipArchive::new(Cursor::new(bytes)).unwrap();
    let mut body = Vec::new();
    archive
        .by_name(name)
        .unwrap()
        .read_to_end(&mut body)
        .unwrap();
    body
}

fn entry(bytes: &[u8], name: &str) -> String {
    String::from_utf8(entry_bytes(bytes, name)).unwrap()
}

fn read_sheet(bytes: &[u8], sheet: &str) -> calamine::Range<Data> {
    let mut workbook = calamine::Xlsx::new(Cursor::new(bytes)).unwrap();
    workbook.worksheet_range(sheet).expect("应能按表名读到这张表")
}

fn number(range: &calamine::Range<Data>, row: u32, col: u32) -> Option<f64> {
    match range.get_value((row, col)) {
        Some(Data::Int(value)) => Some(*value as f64),
        Some(Data::Float(value)) => Some(*value),
        _ => None,
    }
}

fn text(range: &calamine::Range<Data>, row: u32, col: u32) -> Option<&str> {
    match range.get_value((row, col)) {
        Some(Data::String(value)) => Some(value.as_str()),
        _ => None,
    }
}

#[test]
fn converts_legacy_wps_workbook_into_standard_xlsx() {
    let out = rescue(FIXTURE).expect("老 .xls 应能转成 .xlsx");
    assert!(out.report.converted);
    assert_eq!(out.report.sheets, 2);
    assert_eq!(out.report.images, 2, "两张表各摆一张图");
    assert_eq!(out.report.locked, 0);
    assert!(out.report.reasons.is_empty());
    assert!(out.report.changes.is_empty());
    assert!(!out.report.truncated);
    assert!(sheet_rescue::is_xlsx(&out.bytes));
    assert!(!sheet_rescue::is_xls(&out.bytes));

    let workbook = calamine::Xlsx::new(Cursor::new(&out.bytes)).unwrap();
    assert_eq!(
        workbook.sheet_names(),
        vec!["报价清单".to_string(), "备注".to_string()]
    );

    let sheet1 = read_sheet(&out.bytes, "报价清单");
    assert_eq!(text(&sheet1, 0, 0), Some("型号"));
    assert_eq!(text(&sheet1, 0, 3), Some("备注"));
    assert_eq!(text(&sheet1, 1, 0), Some("00123"), "前导零原样保留为文本");
    assert_eq!(number(&sheet1, 1, 1), Some(42.0), "RK 整数");
    assert_eq!(number(&sheet1, 1, 2), Some(12.5), "NUMBER");
    assert_eq!(text(&sheet1, 1, 3), Some("第一行"));
    assert_eq!(text(&sheet1, 2, 0), Some("ABC-001"));
    assert_eq!(number(&sheet1, 2, 1), Some(100.0), "MULRK 整数");
    assert_eq!(number(&sheet1, 2, 2), Some(2.5), "MULRK 除以 100");
    assert_eq!(number(&sheet1, 2, 3), Some(0.75));
    assert_eq!(number(&sheet1, 3, 0), Some(30.0), "公式缓存数值");
    assert_eq!(text(&sheet1, 3, 1), Some("公式文本"), "公式缓存字符串");
    assert_eq!(sheet1.get_value((3, 2)), Some(&Data::Bool(true)));
    assert_eq!(text(&sheet1, 4, 0), Some("合并标题"));

    let sheet2 = read_sheet(&out.bytes, "备注");
    assert_eq!(text(&sheet2, 0, 0), Some("备注"));
    assert_eq!(text(&sheet2, 1, 0), Some("老表转新表"));
    assert_eq!(text(&sheet2, 2, 0), Some("第二条\n换行"));

    let sheet1_xml = entry(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(sheet1_xml.contains(r#"<mergeCell ref="A5:B5"/>"#));
    assert!(sheet1_xml.contains(r#"<drawing r:id="rId1"/>"#));
    assert!(sheet1_xml.contains(r#"defaultRowHeight="15""#));
    assert!(sheet1_xml.contains(r#"defaultColWidth="8""#));
    assert!(
        sheet1_xml.contains(r#"<col min="2" max="2" width="26.125" customWidth="1""#),
        "B 列宽 6688/256 = 26.125"
    );
    assert!(sheet1_xml.contains(r#"<row r="1" ht="30" customHeight="1">"#));
    assert!(sheet1_xml.contains(r#"<c r="A2" s="2" t="inlineStr">"#));

    let styles = entry(&out.bytes, "xl/styles.xml");
    assert!(styles.contains(r#"numFmtId="164""#), "自定义格式 5 重映射到 164");
    assert!(styles.contains(r#"formatCode="$#,##0.00""#));
    assert!(styles.contains(r#"<sz val="11"/>"#));
    assert!(styles.contains("<b/>"));
    assert!(styles.contains(r#"<fgColor rgb="FFFF8080"/>"#));
    assert!(styles.contains(r#"<left style="thin">"#));
    assert!(styles.contains(r#"<alignment horizontal="center" vertical="center" wrapText="1"/>"#));

    let zip_names = names(&out.bytes);
    let media: Vec<&String> = zip_names
        .iter()
        .filter(|name| name.starts_with("xl/media/"))
        .collect();
    assert_eq!(media.len(), 1, "两张表共用同一张 BSE，媒体只落一份");
    assert_eq!(media[0], "xl/media/image1.png");
    assert!(zip_names.contains(&"xl/drawings/drawing1.xml".to_string()));
    assert!(zip_names.contains(&"xl/drawings/drawing2.xml".to_string()));
    assert!(zip_names.contains(&"xl/worksheets/_rels/sheet1.xml.rels".to_string()));
    assert!(zip_names.contains(&"xl/worksheets/_rels/sheet2.xml.rels".to_string()));

    let drawing1 = entry(&out.bytes, "xl/drawings/drawing1.xml");
    assert!(drawing1.contains(r#"r:embed="rId1""#));
    assert!(drawing1.contains("<xdr:col>1</xdr:col>"));
    assert!(drawing1.contains("<xdr:row>1</xdr:row>"));
    assert!(drawing1.contains("<xdr:row>1</xdr:row>"));
    let drawing2 = entry(&out.bytes, "xl/drawings/drawing2.xml");
    assert!(drawing2.contains("<xdr:row>2</xdr:row>"));

    let png = entry_bytes(&out.bytes, "xl/media/image1.png");
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));

    let again = rescue(&out.bytes).expect("转出的 .xlsx 应能再走一遍核验");
    assert!(!again.report.converted);
    assert_eq!(again.report.locked, 0);
    assert_eq!(again.report.images, 0);
    assert!(again.report.changes.is_empty());
    assert_eq!(again.bytes, out.bytes, "干净输出应原样返回");
}

#[test]
fn damaged_or_older_legacy_files_report_malformed() {
    let broken = &FIXTURE[..2048];
    match rescue(broken).err() {
        Some(Error::Malformed(message)) => assert!(message.starts_with("XLS:"), "{message}"),
        Some(other) => panic!("截断的 .xls 应报 Malformed，实际 {other:?}"),
        None => panic!("截断的 .xls 应报 Malformed，实际成功返回"),
    }

    let mut older = FIXTURE.to_vec();
    // 512 头 + FAT 扇区 + 目录扇区之后是 Workbook 流，BOF 的版本号在流内偏移 4
    older[1536 + 4] = 0x00;
    older[1536 + 5] = 0x05;
    match rescue(&older).err() {
        Some(Error::Malformed(message)) => {
            assert!(message.contains("BIFF8"), "应说明只支持 BIFF8：{message}")
        }
        Some(other) => panic!("BIFF5 应报 Malformed，实际 {other:?}"),
        None => panic!("BIFF5 应报 Malformed，实际成功返回"),
    }
}
