using System.Globalization;
using System.Xml.Linq;
using Hive.Documents.Excel.Formula;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel;

sealed class ExcelFormulaEdit
{
    const int MaxWorksheetCells = 250_000;
    const int MaxWorksheets = 128;
    readonly Dictionary<FormulaCellAddress, FormulaOutcome> outcomes = [];
    readonly Dictionary<string, Dictionary<(int Row, int Column), SavedCache>> written = new(StringComparer.Ordinal);
    bool limited;

    sealed record SavedCache(string? Type, string Value, XElement Formula);

    public (int Recalculated, int Skipped) Counts
    {
        get
        {
            var skipped = outcomes.Values.Count(item => item.SkipReason != null);
            return (outcomes.Count - skipped, skipped);
        }
    }
    public bool Limited => limited;

    public (string? Status, string? Reason) Status(string sheet, int row, int column)
    {
        if (limited) return ("skipped", "resourceLimit");
        if (!outcomes.TryGetValue(new(sheet, row, column), out var outcome)) return (null, null);
        return outcome.SkipReason is { } reason ? ("skipped", Reason(reason)) : ("recalculated", null);
    }

    public static string Reason(FormulaSkipReason reason) => reason switch
    {
        FormulaSkipReason.UnsupportedSyntax => "unsupportedSyntax",
        FormulaSkipReason.UnsupportedFormulaKind => "unsupportedFormulaKind",
        FormulaSkipReason.ExternalReference => "externalReference",
        FormulaSkipReason.UnsupportedDependency => "unsupportedDependency",
        FormulaSkipReason.Cycle => "cycle",
        FormulaSkipReason.ResourceLimit => "resourceLimit",
        FormulaSkipReason.ManualCalculation => "manualCalculation",
        FormulaSkipReason.UnsupportedInput => "unsupportedInput",
        _ => throw new ArgumentOutOfRangeException(nameof(reason)),
    };

    public static ExcelFormulaEdit Recalculate(OpenXmlPackage package, XElement workbook, FormulaCellAddress changed,
        Dictionary<string, XDocument> changes) => Recalculate(package, workbook, [changed], changes);

    public static ExcelFormulaEdit Recalculate(OpenXmlPackage package, XElement workbook, IReadOnlyCollection<FormulaCellAddress> changed,
        Dictionary<string, XDocument> changes, bool full = false)
    {
        var result = new ExcelFormulaEdit();
        var declarations = workbook.Child("sheets").Children("sheet").Take(MaxWorksheets + 1).ToArray();
        if (declarations.Length > MaxWorksheets)
        {
            result.limited = true;
            return result;
        }

        var sharedPath = package.PartOfType(package.MainPart, "sharedStrings");
        var sharedTable = sharedPath == null ? null : changes.GetValueOrDefault(sharedPath)?.Root ?? package.Xml(sharedPath);
        var shared = sharedTable.Children("si").Select(ExcelPreview.RichText).ToArray();
        var sheets = new Dictionary<string, FormulaSheet>(StringComparer.OrdinalIgnoreCase);
        var paths = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var sheetParts = new HashSet<string>(StringComparer.Ordinal);
        var cellCount = 0;

        foreach (var declaration in declarations)
        {
            var name = declaration.Attr("name");
            var path = package.LinkedPart(package.MainPart, declaration.Attr("id"));
            if (name == null || path == null) continue;
            var sheet = changes.GetValueOrDefault(path)?.Root ?? package.Xml(path);
            if (sheet?.Name.LocalName != "worksheet") continue;
            Require(paths.TryAdd(name, path) && sheetParts.Add(path), "Excel 工作簿含有重复工作表。", 422);
            var values = new Dictionary<(int Row, int Column), FormulaValue>();
            var formulas = new Dictionary<(int Row, int Column), FormulaDefinition>();
            var regions = new List<FormulaRegion>();
            var addresses = new HashSet<(int Row, int Column)>();
            foreach (var (position, cell) in WorksheetCells(sheet))
            {
                if (++cellCount > MaxWorksheetCells)
                {
                    result.limited = true;
                    return result;
                }
                Require(addresses.Add(position), "Excel 工作表含有重复单元格。", 422);
                if (cell.Child("f") is not { } formula)
                {
                    var value = ReadValue(cell, shared);
                    if (value.Kind != FormulaValueKind.Blank) values.Add(position, value);
                    continue;
                }
                formulas.Add(position, new(formula.Value, UnsupportedKind(cell, formula)));
                if (TryRange(formula.Attr("ref"), out var top, out var left, out var bottom, out var right))
                    regions.Add(new(top, left, bottom, right, FormulaSkipReason.UnsupportedFormulaKind));
            }
            sheets.Add(name, new(values, formulas, regions));
        }

        var settings = workbook.Child("calcPr");
        var manual = settings.Attr("calcMode") is "manual";
        var fullPrecision = settings.Attr("fullPrecision") is not ("0" or "false");
        var seeds = full ? sheets.SelectMany(sheet => sheet.Value.Formulas.Keys.Select(cell => new FormulaCellAddress(sheet.Key, cell.Row, cell.Column))).ToArray() : changed;
        var recalculation = ExcelFormulaEngine.Recalculate(new(sheets), seeds, manual);
        if (recalculation.WorkbookSkipReason != null)
        {
            result.limited = true;
            return result;
        }
        foreach (var (address, outcome) in recalculation.Outcomes)
        {
            result.outcomes.Add(address, outcome.Value != null && !fullPrecision
                ? FormulaOutcome.Skipped(FormulaSkipReason.UnsupportedInput) : outcome);
        }

        foreach (var sheetGroup in result.outcomes.Where(item => item.Value.Value != null).GroupBy(item => item.Key.Sheet))
        {
            var path = paths[sheetGroup.Key];
            var document = changes.GetValueOrDefault(path) ?? package.DocumentForEdit(path, "worksheet");
            var remaining = sheetGroup.ToDictionary(item => (item.Key.Row, item.Key.Column), item => item.Value.Value!.Value);
            var verified = new Dictionary<(int Row, int Column), SavedCache>();
            foreach (var (position, cell) in WorksheetCells(document.Root!))
            {
                if (!remaining.Remove(position, out var value)) continue;
                var formula = cell.Child("f")!;
                var ns = cell.Name.Namespace;
                var (type, encoded) = EncodeCache(cell, value);
                cell.SetAttributeValue("t", type);
                if (cell.Element(ns + "v") is { } cache) OfficePartEdit.ReplaceText(cache, encoded);
                else formula.AddAfterSelf(new XElement(ns + "v", encoded));
                verified.Add(position, new(type, encoded, new XElement(formula)));
            }
            Require(remaining.Count == 0, "无法定位 Excel 公式结果，已保留原文件。", 422);
            changes[path] = document;
            result.written.Add(path, verified);
        }
        return result;
    }

    public void Validate(OpenXmlPackage package)
    {
        foreach (var (path, expected) in written)
        {
            var document = package.DocumentForEdit(path, "worksheet");
            var remaining = expected.Count;
            foreach (var (position, cell) in WorksheetCells(document.Root!))
            {
                if (!expected.TryGetValue(position, out var cache)) continue;
                Require(cell.Attr("t") == cache.Type && cell.Child("v")?.Value == cache.Value &&
                    XNode.DeepEquals(cell.Child("f"), cache.Formula), "无法验证保存后的 Excel 公式结果，已保留原文件。", 422);
                remaining--;
            }
            Require(remaining == 0, "无法验证保存后的 Excel 公式位置，已保留原文件。", 422);
        }
        written.Clear();
    }

    static (string? Type, string Encoded) EncodeCache(XElement cell, FormulaValue value) => value.Kind switch
    {
        FormulaValueKind.Number => (cell.Attr("t") is "n" ? "n" : null, value.NumericValue.ToString("R", CultureInfo.InvariantCulture)),
        FormulaValueKind.Text => ("str", ExcelLocalEdit.EncodeText(value.TextValue!)),
        FormulaValueKind.Boolean => ("b", value.BooleanValue ? "1" : "0"),
        FormulaValueKind.Error => ("e", value.TextValue!),
        _ => throw new InvalidOperationException("Unexpected Excel formula cache type."),
    };

    public static FormulaSkipReason? UnsupportedKind(XElement cell, XElement formula) =>
        cell.Attr("cm") != null || cell.Attr("vm") != null || formula.Attr("t") is not (null or "normal") ||
        formula.Attr("ref") != null || formula.Attr("si") != null || formula.HasElements ||
        cell.Children("f").Skip(1).Any() || cell.Children("v").Skip(1).Any() || cell.Child("v")?.HasElements == true ||
        cell.Child("is") != null ? FormulaSkipReason.UnsupportedFormulaKind : null;

    static FormulaValue ReadValue(XElement cell, string[] shared)
    {
        var value = cell.Child("v")?.Value;
        if (cell.Attr("cm") != null || cell.Attr("vm") != null) return FormulaValue.Unavailable(FormulaSkipReason.UnsupportedInput);
        return cell.Attr("t") switch
        {
            null or "n" when string.IsNullOrEmpty(value) => FormulaValue.Blank,
            null or "n" when value.Number() is double number => FormulaValue.Number(number),
            "s" when value.Integer(-1) is var index && index >= 0 && index < shared.Length => FormulaValue.Text(shared[index]),
            "inlineStr" => FormulaValue.Text(ExcelPreview.RichText(cell.Child("is"))),
            "str" when value != null => FormulaValue.Text(ExcelLocalEdit.DecodeText(value)),
            "b" when value is "0" or "1" => FormulaValue.Boolean(value == "1"),
            "e" when !string.IsNullOrEmpty(value) => FormulaValue.Error(value),
            _ => FormulaValue.Unavailable(FormulaSkipReason.UnsupportedInput),
        };
    }

    public static IEnumerable<((int Row, int Column) Position, XElement Cell)> WorksheetCells(XElement sheet)
    {
        var nextRow = 1;
        foreach (var row in sheet.Child("sheetData").Children("row"))
        {
            var rowNumber = row.Attr("r")?.Integer(-1) ?? nextRow;
            Require(rowNumber is >= 1 and <= 1048576, "Excel 工作表行号无效。", 422);
            nextRow = rowNumber + 1;
            var nextColumn = 1;
            foreach (var cell in row.Children("c"))
            {
                if (cell.Attr("r") is { } address)
                    Require(ExcelPreview.Position(address, out var actualRow, out nextColumn) && actualRow == rowNumber,
                        "Excel 单元格位置无效。", 422);
                Require(nextColumn is >= 1 and <= 16384, "Excel 单元格列号无效。", 422);
                yield return ((rowNumber, nextColumn++), cell);
            }
        }
    }

    public static bool TryRange(string? reference, out int top, out int left, out int bottom, out int right)
    {
        top = left = bottom = right = 0;
        var ends = reference?.Split(':');
        if (ends is not { Length: 1 or 2 } || !ExcelPreview.Position(ends[0], out top, out left)) return false;
        if (ends.Length == 2)
            return ExcelPreview.Position(ends[1], out bottom, out right) && top <= bottom && left <= right;
        bottom = top;
        right = left;
        return true;
    }
}
