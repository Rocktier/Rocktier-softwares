//! 格内嵌图抬成浮动图片的端到端断言：真 zip 进、真 zip 出、calamine 回读。
//!
//! 两路来源各有样张：
//! - `xl/richData` 的 `vm` 绑定（`<v>#VALUE!</v>` / 自闭合空单元格，含媒体去重）；
//! - 图片函数公式 `_xlfn.DISPIMG("ID_…")`，且工作表原本已有一张 drawing，新锚点
//!   追加进既有 drawing 与其 rels，不新建部件、不重复声明 Content_Types。

use std::io::{Cursor, Read, Write};

use calamine::{Data, Reader};
use sheet_rescue::rescue;
use zip::read::ZipArchive;
use zip::write::{FileOptions, ZipWriter};
use zip::CompressionMethod;

const CONTENT_TYPES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>"#;

const ROOT_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;

const WORKBOOK: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="订单明细" sheetId="1" r:id="rId1"/></sheets></workbook>"#;

const WORKBOOK_RELS: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>"#;

const STYLES: &str = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="常规" xfId="0" builtinId="0"/></cellStyles></styleSheet>"#;

const DRAWING_REL_TYPE: &str =
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";

fn pack(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    for (name, body) in parts {
        let options = FileOptions::<()>::default().compression_method(CompressionMethod::Deflated);
        writer.start_file(*name, options).unwrap();
        writer.write_all(body).unwrap();
    }
    writer.finish().unwrap().into_inner()
}

fn entry(bytes: &[u8], name: &str) -> String {
    String::from_utf8(entry_bytes(bytes, name)).unwrap()
}

fn entry_bytes(bytes: &[u8], name: &str) -> Vec<u8> {
    let mut archive = ZipArchive::new(Cursor::new(bytes.to_vec())).unwrap();
    let mut body = Vec::new();
    archive
        .by_name(name)
        .unwrap()
        .read_to_end(&mut body)
        .unwrap();
    body
}

fn names(bytes: &[u8]) -> Vec<String> {
    let mut archive = ZipArchive::new(Cursor::new(bytes.to_vec())).unwrap();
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

fn number(range: &calamine::Range<Data>, row: u32, col: u32) -> Option<f64> {
    match range.get_value((row, col)) {
        Some(Data::Int(value)) => Some(*value as f64),
        Some(Data::Float(value)) => Some(*value),
        _ => None,
    }
}

#[test]
fn lifts_richdata_cell_images_into_a_new_drawing() {
    let sheet_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>图</t></is></c></row><row r="2"><c r="B2" s="0" vm="1" t="e"><v>#VALUE!</v></c><c r="C2"><v>42.5</v></c><c r="F2" vm="2" t="e"/></row><row r="5"><c r="D5" s="0" vm="2" t="e"><v>#VALUE!</v></c></row></sheetData></worksheet>"#;
    let metadata = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xlrd="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><metadataTypes count="1"><metadataType name="XLRICHVALUE" minSupportedVersion="120000"/></metadataTypes><futureMetadata name="XLRICHVALUE" count="2"><bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="0"/></ext></extLst></bk><bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="1"/></ext></extLst></bk></futureMetadata><valueMetadata count="2"><bk><rc t="1" v="0"/></bk><bk><rc t="1" v="1"/></bk></valueMetadata></metadata>"#;
    let rdrich = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<rvData xmlns="http://schemas.microsoft.com/office/spreadsheetml/2017/richdata"><rv s="0"><v>0</v><v>5</v></rv><rv s="0"><v>1</v></rv></rvData>"#;
    let rich_value_rel = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<richValueRels xmlns="http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><rel r:id="rId1"/><rel r:id="rId2"/></richValueRels>"#;
    let rich_value_rel_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image2.jpeg"/></Relationships>"#;
    let png: &[u8] = &[0x89, b'P', b'N', b'G', 1, 2, 3];
    let jpeg: &[u8] = &[0xFF, 0xD8, 0xFF, 0xE0, 9, 8];
    let input = pack(&[
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("xl/workbook.xml", WORKBOOK.as_bytes()),
        ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS.as_bytes()),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet_xml.as_bytes()),
        ("xl/metadata.xml", metadata.as_bytes()),
        ("xl/richData/rdrichvalue.xml", rdrich.as_bytes()),
        ("xl/richData/richValueRel.xml", rich_value_rel.as_bytes()),
        (
            "xl/richData/_rels/richValueRel.xml.rels",
            rich_value_rel_rels.as_bytes(),
        ),
        ("xl/media/image1.png", png),
        ("xl/media/image2.jpeg", jpeg),
    ]);

    let out = rescue(&input).expect("rescue 应成功");

    assert_eq!(out.report.locked, 0, "嵌图不该算成锁文本");
    assert_eq!(out.report.images, 3, "B2、F2、D5 三格各抬一张图");
    assert_eq!(out.report.reasons, vec![("CELL_IMAGE_RICHDATA", 3)]);
    assert_eq!(out.report.changes.len(), 3);
    let cells: Vec<&str> = out
        .report
        .changes
        .iter()
        .map(|change| change.cell.as_str())
        .collect();
    assert_eq!(cells, vec!["B2", "F2", "D5"]);
    assert_eq!(out.report.changes[0].value, "#VALUE!");
    assert_eq!(out.report.changes[1].value, "", "自闭合嵌图格没有原值");
    assert_eq!(out.report.changes[0].sheet, "订单明细");
    assert!(!out.report.truncated);

    let body = entry(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(body.contains(r#"<c r="B2" s="0"/>"#), "B2 应摘成保留样式的空单元格：{body}");
    assert!(body.contains(r#"<c r="F2"/>"#), "自闭合嵌图格应只摘 vm 与 t：{body}");
    assert!(body.contains(r#"<c r="D5" s="0"/>"#), "D5 应摘成保留样式的空单元格：{body}");
    assert!(!body.contains("vm="), "vm 绑定应全部摘除：{body}");
    assert!(!body.contains(r#"t="e""#), "错误类型应摘除：{body}");
    assert!(!body.contains("#VALUE!"), "错误缓存值应摘除：{body}");
    assert!(
        body.contains(r#"<c r="C2"><v>42.5</v></c>"#),
        "普通数值不该被动：{body}"
    );
    assert!(body.contains(r#"<drawing r:id="rId1"/>"#), "应补上 drawing 引用：{body}");

    let sheet_rels = entry(&out.bytes, "xl/worksheets/_rels/sheet1.xml.rels");
    assert!(sheet_rels.contains(r#"Id="rId1""#), "{sheet_rels}");
    assert!(sheet_rels.contains(DRAWING_REL_TYPE), "{sheet_rels}");
    assert!(
        sheet_rels.contains(r#"Target="../drawings/drawing1.xml""#),
        "{sheet_rels}"
    );

    let drawing = entry(&out.bytes, "xl/drawings/drawing1.xml");
    assert_eq!(drawing.matches("<xdr:twoCellAnchor").count(), 3, "{drawing}");
    assert!(drawing.contains("<xdr:col>1</xdr:col>"), "B2 列：{drawing}");
    assert!(drawing.contains("<xdr:row>1</xdr:row>"), "B2 行：{drawing}");
    assert!(drawing.contains("<xdr:col>3</xdr:col>"), "D5 列：{drawing}");
    assert!(drawing.contains("<xdr:row>4</xdr:row>"), "D5 行：{drawing}");
    assert!(drawing.contains("<xdr:col>5</xdr:col>"), "F2 列：{drawing}");
    assert!(
        drawing.contains(r#"<xdr:cNvPr id="1001" name="Picture 1001"/>"#),
        "{drawing}"
    );
    assert!(
        drawing.contains(r#"<xdr:cNvPr id="1003" name="Picture 1003"/>"#),
        "{drawing}"
    );
    // F2 与 D5 用同一份媒体：rels 去重后共三条锚点却只有两条图片关系
    assert_eq!(
        drawing.matches(r#"<a:blip r:embed="rId2"/>"#).count(),
        2,
        "同一媒体应复用同一条 rId：{drawing}"
    );

    let drawing_rels = entry(&out.bytes, "xl/drawings/_rels/drawing1.xml.rels");
    assert_eq!(drawing_rels.matches("<Relationship ").count(), 2, "{drawing_rels}");
    assert!(
        drawing_rels.contains(r#"Target="../media/image1.png""#),
        "{drawing_rels}"
    );
    assert!(
        drawing_rels.contains(r#"Target="../media/image2.jpeg""#),
        "{drawing_rels}"
    );

    let content_types = entry(&out.bytes, "[Content_Types].xml");
    assert!(
        content_types.contains(r#"<Default Extension="png" ContentType="image/png"/>"#),
        "{content_types}"
    );
    assert!(
        content_types.contains(r#"<Default Extension="jpeg" ContentType="image/jpeg"/>"#),
        "{content_types}"
    );
    assert!(
        content_types.contains(
            r#"<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>"#
        ),
        "{content_types}"
    );

    assert_eq!(entry_bytes(&out.bytes, "xl/media/image1.png"), png);
    assert_eq!(entry_bytes(&out.bytes, "xl/media/image2.jpeg"), jpeg);

    let range = read_sheet(&out.bytes, "订单明细");
    assert_eq!(
        range.get_value((0, 0)),
        Some(&Data::String("图".into())),
        "未改动的文本单元格应读回原样"
    );
    assert_eq!(number(&range, 1, 2), Some(42.5));

    let again = rescue(&out.bytes).expect("二次 rescue 应成功");
    assert_eq!(again.report.locked, 0);
    assert_eq!(again.report.images, 0);
    assert_eq!(again.bytes, out.bytes, "修过的包再跑一次必须逐字不变");
}

#[test]
fn appends_dispimg_anchors_to_an_existing_drawing_and_still_locks_numbers() {
    let sheet_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetData><row r="3"><c r="A3" s="0"><f>_xlfn.DISPIMG("ID_ABC",1)</f><v>#VALUE!</v></c><c r="B3" t="inlineStr"><is><t>说明</t></is></c><c r="C3"><v>1234567890123456</v></c></row></sheetData><drawing r:id="rId1"/></worksheet>"#;
    let sheet_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing7.xml"/></Relationships>"#;
    let cell_images = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<etc:cellImages xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData"><etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="ID_ABC"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill></xdr:pic></etc:cellImage></etc:cellImages>"#;
    let cell_images_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image10.png"/></Relationships>"#;
    let drawing7 = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><xdr:twoCellAnchor editAs="oneCell"><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1001" name="Old"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/></xdr:blipFill></xdr:pic><xdr:clientData/></xdr:twoCellAnchor></xdr:wsDr>"#;
    let drawing7_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image9.png"/></Relationships>"#;
    let content_types = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/drawings/drawing7.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>"#;
    let image9: &[u8] = &[0x89, b'P', b'N', b'G', 9];
    let image10: &[u8] = &[0x89, b'P', b'N', b'G', 10];
    let input = pack(&[
        ("[Content_Types].xml", content_types.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("xl/workbook.xml", WORKBOOK.as_bytes()),
        ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS.as_bytes()),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet_xml.as_bytes()),
        ("xl/worksheets/_rels/sheet1.xml.rels", sheet_rels.as_bytes()),
        ("xl/cellimages.xml", cell_images.as_bytes()),
        ("xl/_rels/cellimages.xml.rels", cell_images_rels.as_bytes()),
        ("xl/drawings/drawing7.xml", drawing7.as_bytes()),
        ("xl/drawings/_rels/drawing7.xml.rels", drawing7_rels.as_bytes()),
        ("xl/media/image9.png", image9),
        ("xl/media/image10.png", image10),
    ]);

    let out = rescue(&input).expect("rescue 应成功");

    assert_eq!(out.report.locked, 1, "只有 C3 的 16 位单号算锁文本");
    assert_eq!(out.report.images, 1, "A3 的图片函数应抬成浮动图片");
    assert_eq!(
        out.report.reasons,
        vec![("CELL_IMAGE_DISPIMG", 1), ("LONG_DIGITS", 1)]
    );
    assert_eq!(out.report.changes.len(), 2);
    let image_change = &out.report.changes[0];
    assert_eq!(image_change.cell, "A3");
    assert_eq!(image_change.value, r#"_xlfn.DISPIMG("ID_ABC",1)"#);
    assert_eq!(image_change.reason, "CELL_IMAGE_DISPIMG");
    let lock_change = &out.report.changes[1];
    assert_eq!(lock_change.cell, "C3");
    assert_eq!(lock_change.reason, "LONG_DIGITS");

    let body = entry(&out.bytes, "xl/worksheets/sheet1.xml");
    assert!(body.contains(r#"<c r="A3" s="0"/>"#), "A3 应摘成空单元格：{body}");
    assert!(!body.contains("DISPIMG"), "图片函数公式应移除：{body}");
    assert!(!body.contains("#VALUE!"), "{body}");
    assert!(body.contains(r#"<c r="B3" t="inlineStr"><is><t>说明</t></is></c>"#), "{body}");
    assert!(body.contains(r#"<c r="C3" s="1" t="inlineStr"><is><t>1234567890123456</t></is></c>"#), "{body}");
    assert_eq!(
        body.matches("<drawing r:id").count(),
        1,
        "已有 drawing 引用不得重复插入：{body}"
    );
    assert_eq!(
        entry(&out.bytes, "xl/worksheets/_rels/sheet1.xml.rels"),
        sheet_rels,
        "已有工作表 rels 不该被动"
    );

    let part_names = names(&out.bytes);
    assert!(
        !part_names.iter().any(|name| name == "xl/drawings/drawing8.xml"),
        "已有 drawing 时应复用，不新建部件：{part_names:?}"
    );
    assert_eq!(
        part_names
            .iter()
            .filter(|name| *name == "xl/drawings/drawing7.xml")
            .count(),
        1,
        "drawing7 不得重复条目：{part_names:?}"
    );

    let merged_drawing = entry(&out.bytes, "xl/drawings/drawing7.xml");
    assert!(merged_drawing.contains(r#"name="Old""#), "原有锚点应保留：{merged_drawing}");
    assert_eq!(
        merged_drawing.matches("<xdr:twoCellAnchor").count(),
        2,
        "{merged_drawing}"
    );
    assert!(merged_drawing.contains("<xdr:col>0</xdr:col>"), "{merged_drawing}");
    assert!(merged_drawing.contains("<xdr:row>2</xdr:row>"), "{merged_drawing}");
    assert!(merged_drawing.contains(r#"<a:blip r:embed="rId2"/>"#), "{merged_drawing}");
    assert!(
        merged_drawing.contains(r#"<xdr:cNvPr id="1002" name="Picture 1002"/>"#),
        "新形状 id 应接在既有最大值之后：{merged_drawing}"
    );

    let merged_rels = entry(&out.bytes, "xl/drawings/_rels/drawing7.xml.rels");
    assert_eq!(merged_rels.matches("<Relationship ").count(), 2, "{merged_rels}");
    assert!(merged_rels.contains(r#"Id="rId1""#), "{merged_rels}");
    assert!(merged_rels.contains(r#"Target="../media/image9.png""#), "{merged_rels}");
    assert!(merged_rels.contains(r#"Id="rId2""#), "{merged_rels}");
    assert!(merged_rels.contains(r#"Target="../media/image10.png""#), "{merged_rels}");

    let out_types = entry(&out.bytes, "[Content_Types].xml");
    assert_eq!(
        out_types.matches(r#"Extension="png""#).count(),
        1,
        "已声明的 png Default 不得重复：{out_types}"
    );
    assert_eq!(
        out_types
            .matches(r#"PartName="/xl/drawings/drawing7.xml""#)
            .count(),
        1,
        "已声明的 drawing7 Override 不得重复：{out_types}"
    );
    assert!(!out_types.contains("drawing8"), "{out_types}");

    let range = read_sheet(&out.bytes, "订单明细");
    assert!(
        matches!(range.get_value((2, 0)), None | Some(Data::Empty)),
        "A3 改写后应为空，实际 {:?}",
        range.get_value((2, 0))
    );
    assert_eq!(
        range.get_value((2, 1)),
        Some(&Data::String("说明".into())),
        "B3 文本不该被动"
    );
    assert_eq!(
        range.get_value((2, 2)),
        Some(&Data::String("1234567890123456".into())),
        "C3 锁成文本后 calamine 应读回原样"
    );

    let again = rescue(&out.bytes).expect("二次 rescue 应成功");
    assert_eq!(again.report.locked, 0);
    assert_eq!(again.report.images, 0);
    assert_eq!(again.bytes, out.bytes, "修过的包再跑一次必须逐字不变");
}

#[test]
fn leaves_unmatched_image_cells_untouched() {
    let sheet_xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" vm="9" t="e"><v>#VALUE!</v></c><c r="B1"><f>_xlfn.DISPIMG("ID_NOPE",1)</f><v>#VALUE!</v></c><c r="C1"><v>7</v></c></row></sheetData></worksheet>"#;
    let metadata = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:xlrd="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><futureMetadata name="XLRICHVALUE" count="1"><bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="0"/></ext></extLst></bk></futureMetadata><valueMetadata count="1"><bk><rc t="1" v="0"/></bk></valueMetadata></metadata>"#;
    let rdrich = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<rvData xmlns="http://schemas.microsoft.com/office/spreadsheetml/2017/richdata"><rv s="0"><v>0</v></rv></rvData>"#;
    let rich_value_rel = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<richValueRels xmlns="http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><rel r:id="rId1"/></richValueRels>"#;
    let rich_value_rel_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>"#;
    let cell_images = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<etc:cellImages xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:etc="http://www.wps.cn/officeDocument/2017/etCustomData"><etc:cellImage><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="1" name="ID_OTHER"/><xdr:cNvPicPr/></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill></xdr:pic></etc:cellImage></etc:cellImages>"#;
    let cell_images_rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/></Relationships>"#;
    let png: &[u8] = &[0x89, b'P', b'N', b'G', 1];
    let input = pack(&[
        ("[Content_Types].xml", CONTENT_TYPES.as_bytes()),
        ("_rels/.rels", ROOT_RELS.as_bytes()),
        ("xl/workbook.xml", WORKBOOK.as_bytes()),
        ("xl/_rels/workbook.xml.rels", WORKBOOK_RELS.as_bytes()),
        ("xl/styles.xml", STYLES.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet_xml.as_bytes()),
        ("xl/metadata.xml", metadata.as_bytes()),
        ("xl/richData/rdrichvalue.xml", rdrich.as_bytes()),
        ("xl/richData/richValueRel.xml", rich_value_rel.as_bytes()),
        (
            "xl/richData/_rels/richValueRel.xml.rels",
            rich_value_rel_rels.as_bytes(),
        ),
        ("xl/cellimages.xml", cell_images.as_bytes()),
        ("xl/_rels/cellimages.xml.rels", cell_images_rels.as_bytes()),
        ("xl/media/image1.png", png),
    ]);

    let out = rescue(&input).expect("rescue 应成功");
    assert_eq!(out.report.locked, 0);
    assert_eq!(out.report.images, 0, "映射不到的图片 ID 不该乱抬");
    assert!(out.report.changes.is_empty());
    assert_eq!(out.bytes, input, "没改到任何格子时必须逐字交回原文件");
}
