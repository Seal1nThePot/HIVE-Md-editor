using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Excel.Editing;
using Hive.Documents.Excel.Formula;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel;

static class ExcelLocalEdit
{
    static readonly Regex EncodedCharacter = new("_[xX]([0-9a-fA-F]{4})_", RegexOptions.CultureInvariant);
    static readonly Regex LiteralEscapeStart = new("_(?=[xX][0-9a-fA-F]{4}_)", RegexOptions.CultureInvariant);

    public static bool IsWorkbookReadOnly(XElement workbook) => workbook.Child("fileSharing") is { } sharing &&
        (sharing.Attr("readOnlyRecommended") is "1" or "true" ||
         sharing.Attr("reservationPassword") != null || sharing.Attr("hashValue") != null);

    public static bool IsProtected(XElement sheet) => sheet.Child("sheetProtection") is { } protection &&
        protection.Attr("sheet") is not ("0" or "false");

    public static string DecodeText(string text) => EncodedCharacter.Replace(text, match =>
        ((char)int.Parse(match.Groups[1].Value, NumberStyles.HexNumber, CultureInfo.InvariantCulture)).ToString());

    internal static string EncodeText(string text)
    {
        text = LiteralEscapeStart.Replace(text, "_x005F_");
        var encoded = new StringBuilder(text.Length);
        for (var i = 0; i < text.Length; i++)
        {
            var character = text[i];
            if (char.IsHighSurrogate(character) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
                encoded.Append(character).Append(text[++i]);
            else if (character != '\r' && XmlConvert.IsXmlChar(character)) encoded.Append(character);
            else encoded.Append("_x").Append(((int)character).ToString("X4", CultureInfo.InvariantCulture)).Append('_');
        }
        return encoded.ToString();
    }

    public static XElement? SimpleText(XElement? richText)
    {
        if (richText == null) return null;
        return richText.Elements().Take(2).ToArray() is [var text] && text.Name == richText.Name.Namespace + "t" &&
            !text.HasElements ? text : null;
    }

    public static string? InputType(XElement cell, bool simpleSharedString)
    {
        if (cell.Attr("r") == null || cell.Attr("cm") != null || cell.Attr("vm") != null ||
            cell.Elements().Take(2).ToArray() is not [var element]) return null;
        var ns = cell.Name.Namespace;
        return cell.Attr("t") switch
        {
            null or "n" when element.Name == ns + "v" && !element.HasElements && element.Value.Number() != null => "number",
            "inlineStr" when element.Name == ns + "is" && SimpleText(element) != null => "text",
            "s" when element.Name == ns + "v" && !element.HasElements && simpleSharedString => "text",
            _ => null,
        };
    }

    public static ExcelLocalMutation Apply(OpenXmlPackage package, OfficeEditRequest edit)
    {
        Require(edit.Paragraph == null && edit.Sheet is { Length: > 0 and <= 31 } &&
            edit.Address != null, "Excel 单元格编辑目标无效。");
        var workbook = package.RequiredXml(package.MainPart, "workbook");
        Require(!IsWorkbookReadOnly(workbook), "这个 Excel 工作簿设置为只读。", 409);
        var declaration = workbook.Child("sheets").Children("sheet").FirstOrDefault(sheet =>
            sheet.Attr("name") == edit.Sheet && sheet.Attr("state") is not ("hidden" or "veryHidden"));
        var file = package.LinkedPart(package.MainPart, declaration.Attr("id"));
        Require(file != null, "找不到要编辑的工作表。", 404);
        var document = package.DocumentForEdit(file, "worksheet");
        var sheet = document.Root!;
        Require(!IsProtected(sheet), "这个工作表启用了编辑保护。", 409);
        Require(ExcelPreview.Position(edit.Address, out var row, out var column), "Excel 单元格编辑目标无效。");
        var cells = sheet.Child("sheetData").Children("row").SelectMany(item => item.Children("c"));
        var cell = cells.FirstOrDefault(item => item.Attr("r") is { } address && ExcelPreview.Position(address, out var r, out var c) && r == row && c == column);
        Require(cell != null, "目前可编辑已有的文本或数字单元格。", 409);

        var changes = new Dictionary<string, XDocument>(StringComparer.Ordinal) { [file] = document };
        var value = cell.Child("v");
        string? sharedPath = null;
        XDocument? sharedDocument = null;
        XElement[] entries = [];
        var sharedIndex = -1;
        if (cell.Attr("t") == "s")
        {
            sharedPath = package.PartOfType(package.MainPart, "sharedStrings");
            if (sharedPath != null) sharedDocument = package.DocumentForEdit(sharedPath, "sst");
            entries = sharedDocument?.Root.Children("si").ToArray() ?? [];
            sharedIndex = value?.Value.Integer(-1) ?? -1;
        }
        var shared = sharedIndex >= 0 && sharedIndex < entries.Length ? SimpleText(entries[sharedIndex]) : null;
        var type = InputType(cell, shared != null);
        Require(type != null, "这个单元格包含公式或其他结构，目前只能预览。", 409);

        if (type == "number")
        {
            var number = edit.Value.Trim();
            Require(number.Number() != null, "请输入有效数字，小数点用英文句点。");
            OfficePartEdit.ReplaceText(value!, number);
        }
        else if (shared != null)
        {
            // Create a new shared entry only when the value is new, leaving other cells with the old reference intact.
            var newIndex = System.Array.FindIndex(entries, entry => SimpleText(entry) is { } text && DecodeText(text.Value) == edit.Value);
            if (newIndex < 0)
            {
                Require(entries.Length < 100000, "Excel 共享文本已达到预览上限。", 413);
                newIndex = entries.Length;
                var sharedTable = sharedDocument!.Root!;
                var ns = sharedTable.Name.Namespace;
                var added = new XElement(ns + "si", new XElement(ns + "t", new XAttribute(XNamespace.Xml + "space", "preserve"), EncodeText(edit.Value)));
                if (sharedTable.Element(ns + "extLst") is { } extensions) extensions.AddBeforeSelf(added);
                else sharedTable.Add(added);
                if (sharedTable.Attribute("uniqueCount") != null) sharedTable.SetAttributeValue("uniqueCount", newIndex + 1);
                changes.Add(sharedPath!, sharedDocument);
            }
            OfficePartEdit.ReplaceText(value!, newIndex.ToString(CultureInfo.InvariantCulture));
        }
        else
        {
            var text = SimpleText(cell.Child("is"))!;
            OfficePartEdit.ReplaceText(text, EncodeText(edit.Value));
            text.SetAttributeValue(XNamespace.Xml + "space", "preserve");
        }
        var calculation = ExcelFormulaEdit.Recalculate(package, workbook, new FormulaCellAddress(edit.Sheet, row, column), changes);
        string[]? strings = null;
        string[] SharedStrings()
        {
            if (strings != null) return strings;
            var path = package.PartOfType(package.MainPart, "sharedStrings");
            return strings = path == null ? [] : (changes.GetValueOrDefault(path)?.Root ?? package.Xml(path)).Children("si")
                .Select(ExcelPreview.RichText).ToArray();
        }
        ExcelDailyEdit.EnforceListValidation(sheet, [edit.Address], SharedStrings, edit.Sheet, calculation);
        foreach (var changed in changes.Values.Where(item => item.Root?.Name.LocalName == "worksheet"))
            ExcelDailyEdit.RefreshFilter(changed.Root!, SharedStrings);
        return new(changes.Select(change => new OfficePartEdit(change.Key, change.Value)).ToArray(), calculation);
    }
}

sealed record ExcelLocalMutation(OfficePartEdit[] Parts, ExcelFormulaEdit Calculation);
