"""Create local-only synthetic DOCX and XLSX fixtures for the Office experiment."""

import argparse
import json
import struct
import zlib
from hashlib import sha256
from pathlib import Path
from xml.sax.saxutils import quoteattr
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CONTENT_TYPE = "http://schemas.openxmlformats.org/package/2006/content-types"
WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
CELL = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"


def xml(text):
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + text.strip()


def relationships(*targets):
    nodes = [
        f'<Relationship Id="rId{index}" Type="{REL}/{kind}" Target={quoteattr(target)}/>'
        for index, (kind, target) in enumerate(targets, 1)
    ]
    return xml(f'<Relationships xmlns="{PACKAGE_REL}">{"".join(nodes)}</Relationships>')


def content_types(overrides, png=False):
    nodes = [
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
        '<Default Extension="xml" ContentType="application/xml"/>',
    ]
    if png:
        nodes.append('<Default Extension="png" ContentType="image/png"/>')
    for part, mime in overrides.items():
        nodes.append(f'<Override PartName="/{part}" ContentType="{mime}"/>')
    return xml(f'<Types xmlns="{CONTENT_TYPE}">{"".join(nodes)}</Types>')


def image():
    def chunk(kind, payload):
        return struct.pack(">I", len(payload)) + kind + payload + struct.pack(">I", zlib.crc32(kind + payload))

    pixels = bytes(
        [0, 0x17, 0x56, 0x87, 0xEA, 0xAA, 0x47,
         0, 0xAB, 0xD6, 0xDC, 0x27, 0x67, 0x5E]
    )
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 2, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(pixels))
        + chunk(b"IEND", b"")
    )


def word_parts():
    doc = f"""
    <w:document xmlns:w="{WORD}" xmlns:r="{REL}"
        xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
        xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
        xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Office 实验文档</w:t></w:r></w:p>
        <w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>HIVE020_WORD_ORIGINAL</w:t></w:r></w:p>
        <w:p><w:r><w:t>项目记录：中文与 English。</w:t></w:r></w:p>
        <w:tbl>
          <w:tblPr><w:tblW w:w="6000" w:type="dxa"/>
            <w:tblBorders><w:top w:val="single" w:sz="4"/><w:left w:val="single" w:sz="4"/>
              <w:bottom w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/>
              <w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders>
          </w:tblPr>
          <w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>
          <w:tr><w:tc><w:p><w:r><w:t>列名</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>数量</w:t></w:r></w:p></w:tc></w:tr>
          <w:tr><w:tc><w:p><w:r><w:t>项目</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>10</w:t></w:r></w:p></w:tc></w:tr>
        </w:tbl>
        <w:p><w:r><w:drawing>
          <wp:inline distT="0" distB="0" distL="0" distR="0">
            <wp:extent cx="396240" cy="396240"/><wp:effectExtent l="0" t="0" r="0" b="0"/>
            <wp:docPr id="1" name="HIVE fixture image"/>
            <wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>
            <a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
              <pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="image1.png"/><pic:cNvPicPr/></pic:nvPicPr>
                <pic:blipFill><a:blip r:embed="rId2"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>
                <pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="396240" cy="396240"/></a:xfrm>
                  <a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>
              </pic:pic>
            </a:graphicData></a:graphic>
          </wp:inline>
        </w:drawing></w:r></w:p>
        <w:sectPr><w:pgSz w:w="11906" w:h="16838"/>
          <w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720" w:gutter="0"/>
        </w:sectPr>
      </w:body>
    </w:document>
    """
    styles = f"""
    <w:styles xmlns:w="{WORD}">
      <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
        <w:name w:val="Normal"/>
        <w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr>
      </w:style>
      <w:style w:type="paragraph" w:styleId="Heading1">
        <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
        <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
        <w:rPr><w:b/><w:color w:val="17365D"/><w:sz w:val="36"/></w:rPr>
      </w:style>
    </w:styles>
    """
    types = {
        "word/document.xml": "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
        "word/styles.xml": "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
    }
    return {
        "[Content_Types].xml": content_types(types, png=True),
        "_rels/.rels": relationships(("officeDocument", "word/document.xml")),
        "word/document.xml": xml(doc),
        "word/styles.xml": xml(styles),
        "word/_rels/document.xml.rels": relationships(("styles", "styles.xml"), ("image", "media/image1.png")),
        "word/media/image1.png": image(),
    }


def cell_parts():
    workbook = f"""
    <workbook xmlns="{CELL}" xmlns:r="{REL}">
      <bookViews><workbookView activeTab="0"/></bookViews>
      <sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/><sheet name="参考" sheetId="2" r:id="rId2"/></sheets>
      <calcPr calcId="191029" fullCalcOnLoad="1"/>
    </workbook>
    """
    sheet1 = f"""
    <worksheet xmlns="{CELL}">
      <dimension ref="A1:D4"/>
      <sheetViews><sheetView workbookViewId="0"/></sheetViews>
      <sheetFormatPr defaultRowHeight="15"/>
      <cols><col min="1" max="1" width="18" customWidth="1"/><col min="2" max="2" width="17" customWidth="1"/></cols>
      <sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>EXCEL_ORIGINAL</t></is></c></row>
        <row r="2"><c r="B2" s="1"><v>10</v></c><c r="C2" s="2" t="inlineStr"><is><t>合并标题</t></is></c></row>
        <row r="3"><c r="B3"><v>20</v></c></row>
        <row r="4"><c r="B4"><f>SUM(B2:B3)</f><v>30</v></c></row>
      </sheetData>
      <mergeCells count="1"><mergeCell ref="C2:D2"/></mergeCells>
    </worksheet>
    """
    sheet2 = f"""
    <worksheet xmlns="{CELL}">
      <dimension ref="A1:B2"/>
      <sheetViews><sheetView workbookViewId="0"/></sheetViews>
      <sheetFormatPr defaultRowHeight="15"/>
      <sheetData>
        <row r="1"><c r="A1" t="inlineStr"><is><t>静态参考</t></is></c></row>
        <row r="2"><c r="B2"><f>Sheet1!B4</f><v>30</v></c></row>
      </sheetData>
    </worksheet>
    """
    styles = f"""
    <styleSheet xmlns="{CELL}">
      <fonts count="1"><font><sz val="11"/><name val="Arial"/></font></fonts>
      <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFF4B942"/><bgColor indexed="64"/></patternFill></fill></fills>
      <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
      <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
      <cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
        <xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
        <xf numFmtId="0" fontId="0" fillId="2" borderId="0" xfId="0" applyFill="1"/></cellXfs>
      <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
    </styleSheet>
    """
    types = {
        "xl/workbook.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
        "xl/worksheets/sheet1.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
        "xl/worksheets/sheet2.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml",
        "xl/styles.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml",
    }
    return {
        "[Content_Types].xml": content_types(types),
        "_rels/.rels": relationships(("officeDocument", "xl/workbook.xml")),
        "xl/workbook.xml": xml(workbook),
        "xl/_rels/workbook.xml.rels": relationships(
            ("worksheet", "worksheets/sheet1.xml"), ("worksheet", "worksheets/sheet2.xml"), ("styles", "styles.xml"),
        ),
        "xl/worksheets/sheet1.xml": xml(sheet1),
        "xl/worksheets/sheet2.xml": xml(sheet2),
        "xl/styles.xml": xml(styles),
    }


def write_package(path, parts):
    with ZipFile(path, "x", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for part, content in sorted(parts.items()):
            record = ZipInfo(part, (2026, 11, 26, 0, 0, 0))
            archive.writestr(record, content, compress_type=ZIP_DEFLATED, compresslevel=6)
    data = path.read_bytes()
    return {"path": str(path), "bytes": len(data), "sha256": sha256(data).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="New or empty external fixture directory")
    output = parser.parse_args().output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    word = output / "word-fixture.docx"
    cell = output / "excel-fixture.xlsx"
    if word.exists() or cell.exists():
        parser.error("Fixture files already exist. Choose another output directory.")
    result = {"word": write_package(word, word_parts()), "excel": write_package(cell, cell_parts())}
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
