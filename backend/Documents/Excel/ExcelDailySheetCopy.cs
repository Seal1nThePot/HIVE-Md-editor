using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Excel.Editing;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel;

sealed partial class ExcelDailyWorkbook
{
    void CopySheet(XElement declaration, JsonElement args)
    {
        var previous = declarations.Children("sheet").ToArray();
        var source = LoadSheet(declaration);
        var worksheet = source.Document.Root!;
        Require(workbookRoot.Child("calcPr").Attr("refMode") != "R1C1", "该工作簿使用暂不支持的引用模式。", 409);
        Require(!worksheet.Elements().Any(item => item.Name.LocalName is "extLst" or "customSheetViews" or "drawing" or
            "legacyDrawing" or "legacyDrawingHF" or "picture" or "oleObjects" or "controls" or "tableParts"),
            "此工作表包含表格、图表、批注或其他暂不支持复制的扩展部件。", 409);

        var relationshipPath = OpenXmlPackage.RelationPath(source.Path);
        var relationships = package.HasPart(relationshipPath) ? package.DocumentForEdit(relationshipPath, "Relationships") : null;
        Require(relationships == null || relationships.Root!.Name == (XNamespace)RelationshipNamespace + "Relationships" &&
            relationships.Root!.Elements().All(item => item.Name == (XNamespace)RelationshipNamespace + "Relationship" &&
                item.Attr("Type")?.EndsWith("/hyperlink", StringComparison.Ordinal) == true && item.Attr("TargetMode") == "External" &&
                Uri.TryCreate(item.Attr("Target"), UriKind.Absolute, out _)),
            "此工作表包含不能安全复制的关联部件。", 409);

        var name = NextCopyName(source.Name, previous);
        var localNames = ExcelDailyEdit.CopyLocalSheetNames(workbookRoot, System.Array.IndexOf(previous, declaration), source.Name, name);
        worksheet.Child("sheetPr")?.Attribute("codeName")?.Remove();
        foreach (var view in worksheet.Child("sheetViews").Children("sheetView")) view.Attribute("tabSelected")?.Remove();
        var (path, index) = InsertSheet(name, OptionalId(args), source.Document);
        foreach (var item in localNames)
        {
            item.SetAttributeValue("localSheetId", index);
            workbookRoot.Child("definedNames")!.Add(item);
        }
        if (relationships != null)
        {
            var copyPath = OpenXmlPackage.RelationPath(path);
            Require(!package.HasPart(copyPath), "Excel 工作表关系部件路径已存在。", 409);
            added.Add(copyPath);
            changes[copyPath] = relationships;
        }
        UpdateSharedStringCount(worksheet);
        RemoveCalculationChain();
    }

    static string NextCopyName(string source, XElement[] sheets)
    {
        var names = sheets.Select(sheet => sheet.Attr("name")).ToHashSet(StringComparer.OrdinalIgnoreCase);
        for (var attempt = 2; attempt <= sheets.Length + 2; attempt++)
        {
            var suffix = " (" + attempt.ToString(CultureInfo.InvariantCulture) + ")";
            var length = Math.Min(source.Length, 31 - suffix.Length);
            if (length > 0 && char.IsHighSurrogate(source[length - 1])) length--;
            var candidate = source[..length] + suffix;
            if (!names.Contains(candidate)) return ExcelDailyEdit.ValidateNewName(candidate);
        }
        throw new ApiException("无法为工作表副本分配名称。", 409);
    }

    void UpdateSharedStringCount(XElement worksheet)
    {
        var path = package.PartOfType(package.MainPart, "sharedStrings");
        if (path == null) return;
        var additional = ExcelFormulaEdit.WorksheetCells(worksheet).Count(item => item.Cell.Attr("t") == "s");
        if (additional == 0) return;
        var document = package.DocumentForEdit(path, "sst");
        var count = document.Root!.Attribute("count");
        if (count == null) return;
        Require(uint.TryParse(count.Value, NumberStyles.None, CultureInfo.InvariantCulture, out var existing) &&
            existing + (ulong)additional <= uint.MaxValue, "共享字符串计数无效，无法复制工作表。", 409);
        count.SetValue(existing + (ulong)additional);
        changes[path] = document;
    }
}
