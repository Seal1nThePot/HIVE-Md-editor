"""Independently inspect the Office experiment's test files without writing them."""

import argparse
import json
import posixpath
import struct
from hashlib import sha256
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile


W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
X = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
A = "http://schemas.openxmlformats.org/drawingml/2006/main"
NS = {"w": W, "x": X, "r": R, "a": A}


def verify(condition, detail):
    if not condition:
        raise ValueError(detail)


def attr(element, uri, key):
    return element.get(f"{{{uri}}}{key}") if element is not None else None


def read(archive, name):
    return ET.fromstring(archive.read(name))


def text(node, path):
    return "".join(child.text or "" for child in node.findall(path, NS))


def relationships(archive, part):
    folder, filename = posixpath.split(part)
    rel = read(archive, posixpath.join(folder, "_rels", filename + ".rels"))
    return {
        child.get("Id"): (
            child.get("Type").rsplit("/", 1)[-1],
            posixpath.normpath(
                child.get("Target").lstrip("/") if child.get("Target").startswith("/")
                else posixpath.join(folder, child.get("Target"))
            ),
        )
        for child in rel
    }


def file_info(path):
    data = path.read_bytes()
    return {"path": str(path), "length": len(data), "sha256": sha256(data).hexdigest()}


def word_check(path, edited, ribbon=False):
    expected = "HIVE020_WORD_EDITED" if edited else "HIVE020_WORD_ORIGINAL"
    obsolete = "HIVE020_WORD_ORIGINAL" if edited else "HIVE020_WORD_EDITED"
    with ZipFile(path) as archive:
        verify(archive.testzip() is None, "DOCX contains a damaged ZIP part")
        document = read(archive, "word/document.xml")
        styles = read(archive, "word/styles.xml")
        paragraphs = document.findall("w:body/w:p", NS)
        contents = [text(paragraph, ".//w:t") for paragraph in paragraphs]
        verify(expected in contents and all(obsolete not in value for value in contents), f"Unexpected Word text: {contents!r}")
        verify("项目记录：中文与 English。" in contents, "Word Unicode paragraph is missing")
        title = paragraphs[contents.index("Office 实验文档")]
        marker = paragraphs[contents.index(expected)]
        style_nodes = styles.findall("w:style", NS)
        style_by_id = {attr(style, W, "styleId"): style for style in style_nodes}
        default = next((attr(style, W, "styleId") for style in style_nodes
                        if attr(style, W, "type") == "paragraph" and attr(style, W, "default") in ("1", "true")), "Normal")
        title_id = attr(title.find("w:pPr/w:pStyle", NS), W, "val") or default
        body_id = attr(marker.find("w:pPr/w:pStyle", NS), W, "val") or default
        title_style = style_by_id.get(title_id)
        body_style = style_by_id.get(body_id)
        verify(title_style is not None and body_style is not None and title_id != body_id, "Word paragraph styles are missing")
        style_title = attr(title_style.find("w:name", NS), W, "val")
        style_body = attr(body_style.find("w:name", NS), W, "val")
        verify(style_title.casefold().replace(" ", "") == "heading1", f"Word heading style changed: {style_title!r}")
        verify(style_body.casefold() == "normal", f"Word body style changed: {style_body!r}")
        size = attr(title_style.find("w:rPr/w:sz", NS), W, "val")
        bold = title_style.find("w:rPr/w:b", NS)
        verify(size == "36" and bold is not None and attr(bold, W, "val") not in ("0", "false"), "Word title formatting changed")
        title_color = attr(title_style.find("w:rPr/w:color", NS), W, "val")
        marker_alignment = attr(marker.find("w:pPr/w:jc", NS), W, "val")
        marker_bold = any(attr(run, W, "val") not in ("0", "false") for run in marker.findall("w:r/w:rPr/w:b", NS))
        if ribbon:
            verify(title_color is not None and title_color.upper() == "17365D", "Word title's explicit color changed")
            if edited:
                verify(marker_bold and marker_alignment == "center", "Word ribbon formatting did not reach the saved XML")
        tables = document.findall("w:body/w:tbl", NS)
        verify(len(tables) == 1, f"Expected one Word table, found {len(tables)}")
        values = [[text(cell, ".//w:t") for cell in row.findall("w:tc", NS)] for row in tables[0].findall("w:tr", NS)]
        verify(values == [["列名", "数量"], ["项目", "10"]], f"Word table cells changed: {values!r}")
        links = relationships(archive, "word/document.xml")
        blips = document.findall(".//a:blip", NS)
        verify(len(blips) == 1, f"Expected one embedded image, found {len(blips)}")
        kind, image_path = links[attr(blips[0], R, "embed")]
        verify(kind == "image", f"Unexpected Word image relationship: {kind!r}")
        image = archive.read(image_path)
        verify(image[:8] == b"\x89PNG\r\n\x1a\n" and len(image) >= 24, "Word embedded image is no longer PNG")
        dimensions = struct.unpack(">II", image[16:24])
        verify(dimensions == (2, 2), f"Word embedded image dimensions changed: {dimensions!r}")
        return {
            **file_info(path), "paragraphs": contents, "titleStyle": style_title, "bodyStyle": style_body,
            "titleSizeHalfPoints": int(size), "titleColor": title_color, "table": values,
            "markerAlignment": marker_alignment, "markerBold": marker_bold,
            "image": {"entry": image_path, "dimensions": dimensions, "sha256": sha256(image).hexdigest()},
        }


def cell_value(cell, strings):
    kind = cell.get("t")
    value = cell.findtext("x:v", None, NS)
    if kind == "s":
        return strings[int(value)]
    if kind == "inlineStr":
        return text(cell, "x:is//x:t")
    if kind in ("str", "e") or value is None:
        return value
    return float(value)


def normalized_formula(formula):
    return (formula or "").replace("'", "").replace(" ", "").replace("$", "").upper()


def excel_check(path, edited, ribbon=False):
    mark = "EXCEL_EDITED" if edited else "EXCEL_ORIGINAL"
    number = 15 if edited else 10
    sum_value = number + 20
    with ZipFile(path) as archive:
        verify(archive.testzip() is None, "XLSX contains a damaged ZIP part")
        workbook = read(archive, "xl/workbook.xml")
        links = relationships(archive, "xl/workbook.xml")
        sheets = workbook.findall("x:sheets/x:sheet", NS)
        names = [sheet.get("name") for sheet in sheets]
        verify(names == ["Sheet1", "参考"], f"Excel sheet names changed: {names!r}")
        primary, reference = [read(archive, links[attr(sheet, R, "id")][1]) for sheet in sheets]
        cell_map = lambda sheet: {cell.get("r"): cell for cell in sheet.findall("x:sheetData/x:row/x:c", NS)}
        main_cells = cell_map(primary)
        ref_cells = cell_map(reference)
        strings_part = next((target for kind, target in links.values() if kind == "sharedStrings"), None)
        strings = [text(item, ".//x:t") for item in read(archive, strings_part)] if strings_part else []
        expected = {"A1": mark, "B2": number, "B3": 20, "B4": sum_value, "C2": "合并标题"}
        values = {address: cell_value(main_cells[address], strings) for address in expected}
        verify(values == expected, f"Unexpected Excel cells: {values!r}, expected {expected!r}")
        sum_formula = main_cells["B4"].findtext("x:f", None, NS)
        verify(normalized_formula(sum_formula) == "SUM(B2:B3)", f"Excel SUM formula changed: {sum_formula!r}")
        cross_formula = ref_cells["B2"].findtext("x:f", None, NS)
        verify(normalized_formula(cross_formula) == "SHEET1!B4", f"Excel cross-sheet formula changed: {cross_formula!r}")
        cross_value = cell_value(ref_cells["B2"], strings)
        verify(cross_value == sum_value, f"Excel cross-sheet formula cache changed: {cross_value!r}")
        verify(cell_value(ref_cells["A1"], strings) == "静态参考", "Excel reference sheet text changed")
        merges = [node.get("ref") for node in primary.findall("x:mergeCells/x:mergeCell", NS)]
        verify(merges == ["C2:D2"], f"Excel merge changed: {merges!r}")
        format_path = next(target for kind, target in links.values() if kind == "styles")
        styles = read(archive, format_path)
        format_index = int(main_cells["B2"].get("s", "0"))
        xfs = styles.findall("x:cellXfs/x:xf", NS)
        format_id = xfs[format_index].get("numFmtId", "0")
        formats = {node.get("numFmtId"): node.get("formatCode") for node in styles.findall("x:numFmts/x:numFmt", NS)}
        format_code = "0.00" if format_id == "2" else formats.get(format_id)
        verify(format_code == "0.00", f"Excel cell number format changed: {format_code!r}")
        widths = {str(column.get("min")): float(column.get("width")) for column in primary.findall("x:cols/x:col", NS)}
        verify("1" in widths and "2" in widths and widths["1"] > widths["2"] > 12, f"Excel custom column widths changed: {widths!r}")
        fill_id = int(xfs[int(main_cells["C2"].get("s", "0"))].get("fillId", "0"))
        fill = styles.findall("x:fills/x:fill", NS)[fill_id].find("x:patternFill/x:fgColor", NS)
        fill_color = fill.get("rgb") if fill is not None else None
        alignment = xfs[format_index].find("x:alignment", NS)
        horizontal = alignment.get("horizontal") if alignment is not None else None
        font = styles.findall("x:fonts/x:font", NS)[int(xfs[format_index].get("fontId", "0"))]
        bold = font.find("x:b", NS) is not None
        if ribbon:
            verify(fill_color is not None and fill_color.upper() == "FFF4B942", "Excel's explicit fill changed")
            if edited:
                verify(bold and horizontal == "center", "Excel ribbon formatting did not reach the saved XML")
        return {
            **file_info(path), "sheets": names, "sheet1": values, "sumFormula": sum_formula,
            "crossSheetFormula": cross_formula, "crossSheetValue": cross_value, "merges": merges,
            "numberFormat": format_code, "columnWidths": widths, "explicitFill": fill_color,
            "valueAlignment": horizontal, "valueBold": bold,
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("before", "after"))
    parser.add_argument("word", type=Path)
    parser.add_argument("excel", type=Path)
    parser.add_argument("--ribbon", action="store_true", help="Check palette preservation and changed ribbon formatting")
    args = parser.parse_args()
    edited = args.phase == "after"
    result = {
        "phase": args.phase,
        "word": word_check(args.word.resolve(), edited, args.ribbon),
        "excel": excel_check(args.excel.resolve(), edited, args.ribbon),
    }
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
