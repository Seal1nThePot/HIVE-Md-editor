using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

sealed record ExcelListOption(string Type, string Value);
sealed record ExcelValidationView(string[] Ranges, string[]? Values, string? SourceRange, bool AllowBlank,
    ExcelListOption[] Options, bool Editable, bool ShowDropdown);

internal static partial class ExcelDailyEdit
{
    const int ValidationOptionLimit = 10_000;
    sealed record ListValidation(string[]? Values, CellRange? Source);

    static bool TryRanges(string? value, out CellRange[] ranges)
    {
        ranges = [];
        if (value == null) return false;
        var result = new List<CellRange>();
        foreach (var token in value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries))
        {
            if (!TryRange(token, out var range)) return false;
            result.Add(range);
        }
        ranges = result.ToArray();
        return ranges.Length > 0;
    }

    static bool EnabledAttribute(XElement node, string name) => node.Attribute(name)?.Value is "1" or "true";

    static string AbsoluteAddress(Point point) =>
        "$" + ColumnName(point.Column) + "$" + point.Row.ToString(CultureInfo.InvariantCulture);

    static string AbsoluteRange(CellRange range) => range.Count == 1
        ? AbsoluteAddress(range.Start) : $"{AbsoluteAddress(range.Start)}:{AbsoluteAddress(range.End)}";

    static bool IsListSource(CellRange range) =>
        (range.Width == 1 || range.Height == 1) && range.Count <= ValidationOptionLimit;

    static string FormulaString(string value) => "\"" + ExcelLocalEdit.EncodeText(value).Replace("\"", "\"\"") + "\"";

    static bool ReadFormulaString(string input, out string value)
    {
        value = "";
        if (input.Length < 2 || input[0] != '"' || input[^1] != '"') return false;
        var content = input[1..^1];
        for (var i = 0; i < content.Length; i++)
        {
            if (content[i] == '"' && (++i == content.Length || content[i] != '"')) return false;
        }
        value = ExcelLocalEdit.DecodeText(content.Replace("\"\"", "\""));
        return true;
    }

    static ListValidation? ReadListValidation(XElement validation)
    {
        if (validation.Attribute("type")?.Value != "list" || Element(validation, "formula1") is not { } formula ||
            Element(validation, "formula2") != null) return null;
        var source = formula.Value.TrimStart('=');
        if (ReadFormulaString(source, out var literal))
            return new(literal.Split(','), null);
        if (!TryRange(source.Replace("$", ""), out var range) || !IsListSource(range) ||
            !(source.Equals(AbsoluteRange(range), StringComparison.OrdinalIgnoreCase) ||
              range.Count == 1 && source.Equals($"{AbsoluteAddress(range.Start)}:{AbsoluteAddress(range.End)}", StringComparison.OrdinalIgnoreCase)))
            return null;
        return new(null, range);
    }

    static IEnumerable<CellRange> ValidationSourceRanges(XElement sheet) =>
        (Element(sheet, "dataValidations")?.Elements(sheet.Name.Namespace + "dataValidation") ?? [])
            .Select(ReadListValidation).Where(validation => validation?.Source != null).Select(validation => validation!.Source!.Value);

    static IEnumerable<ExcelListOption> ListOptions(ListValidation validation, Grid? grid, IReadOnlyList<string>? sharedStrings)
    {
        if (validation.Values != null)
        {
            foreach (var value in validation.Values.Distinct(StringComparer.OrdinalIgnoreCase))
                if (value.Length > 0) yield return new("text", value);
            yield break;
        }
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var point in validation.Source!.Value.Points())
        {
            var value = ReadScalar(grid!.Get(point), sharedStrings);
            var type = value.Kind switch
            {
                ScalarKind.Number => "number",
                ScalarKind.Boolean => "boolean",
                ScalarKind.Text => "text",
                _ => null,
            };
            if (type != null && value.Text.Length > 0 && seen.Add(value.Text))
                yield return new(type, value.Text);
        }
    }

    internal static ExcelValidationView[] ReadValidations(XElement sheet, IReadOnlyList<string> sharedStrings, bool editable)
    {
        var validations = Element(sheet, "dataValidations");
        if (validations == null) return [];
        var result = new List<ExcelValidationView>();
        var budget = 150_000;
        Grid? grid = null;
        foreach (var rule in validations.Elements(sheet.Name.Namespace + "dataValidation"))
        {
            if (!TryRanges(rule.Attribute("sqref")?.Value, out var ranges) || ReadListValidation(rule) is not { } list) continue;
            try
            {
                if (list.Source != null) grid ??= new Grid(sheet);
                var options = new List<ExcelListOption>();
                foreach (var option in ListOptions(list, grid, sharedStrings))
                {
                    budget -= option.Value.Length + 25;
                    if (budget < 0) break;
                    options.Add(option);
                }
                result.Add(new(ranges.Select(range => range.ToString()).ToArray(), list.Values, list.Source?.ToString(),
                    EnabledAttribute(rule, "allowBlank"), options.ToArray(), editable, !EnabledAttribute(rule, "showDropDown")));
                if (budget < 0 || result.Count >= 1024) break;
            }
            catch (ApiException) { continue; }
        }
        return result.ToArray();
    }

    static IEnumerable<CellRange> Subtract(CellRange outer, CellRange inner)
    {
        if (!outer.Overlaps(inner)) { yield return outer; yield break; }
        var firstRow = Math.Max(outer.Start.Row, inner.Start.Row);
        var lastRow = Math.Min(outer.End.Row, inner.End.Row);
        if (outer.Start.Row < firstRow) yield return new(outer.Start, new(firstRow - 1, outer.End.Column));
        if (outer.End.Row > lastRow) yield return new(new(lastRow + 1, outer.Start.Column), outer.End);
        if (outer.Start.Column < inner.Start.Column)
            yield return new(new(firstRow, outer.Start.Column), new(lastRow, inner.Start.Column - 1));
        if (outer.End.Column > inner.End.Column)
            yield return new(new(firstRow, inner.End.Column + 1), new(lastRow, outer.End.Column));
    }

    static void ChangeValidation(XElement sheet, JsonElement args)
    {
        var ns = sheet.Name.Namespace;
        var scope = Range(ReadString(args, "range"));
        Require(scope.Count <= MaxCellsPerOperation, "Excel 数据验证范围过大。", 413);
        var rules = Element(sheet, "dataValidations");
        var clear = ReadBool(args, "clear");
        var extensionRules = Element(sheet, "extLst")?.Descendants().Where(item => item.Name.LocalName == "dataValidation") ?? [];
        foreach (var rule in extensionRules)
        {
            var address = rule.Elements().FirstOrDefault(item => item.Name.LocalName == "sqref")?.Value;
            Require(TryRanges(address, out var ranges) && !ranges.Any(scope.Overlaps),
                "此区域包含 Excel 扩展数据验证，无法安全改动。", 409);
        }
        var current = rules?.Elements(ns + "dataValidation").ToArray() ?? [];
        foreach (var rule in current)
        {
            Require(TryRanges(rule.Attribute("sqref")?.Value, out var ranges), "工作表数据验证范围无效。", 409);
            if (!ranges.Any(scope.Overlaps)) continue;
            Require(ReadListValidation(rule) != null, "此区域包含其他类型的数据验证，无法安全改动。", 409);
            var remaining = ranges.SelectMany(range => Subtract(range, scope)).ToArray();
            if (remaining.Length == 0) rule.Remove();
            else rule.SetAttributeValue("sqref", string.Join(" ", remaining.Select(range => range.ToString())));
        }

        if (!clear)
        {
            var values = Property(args, "values");
            var source = OptionalString(args, "sourceRange");
            Require((source == null) != (values.ValueKind == JsonValueKind.Undefined),
                "请选择输入下拉选项或引用同一工作表的单行、单列区域。");
            string formula;
            if (source != null)
            {
                var sourceRange = Range(source.Replace("$", ""));
                Require(IsListSource(sourceRange) && !scope.Overlaps(sourceRange),
                    "下拉来源须为同一工作表中与目标不重叠的单行或单列区域。");
                formula = AbsoluteRange(sourceRange);
            }
            else
            {
                Require(values.ValueKind == JsonValueKind.Array && values.GetArrayLength() is > 0 and <= 255,
                    "请输入至少一个下拉选项。");
                var choices = values.EnumerateArray().Select(option =>
                {
                    Require(option.ValueKind == JsonValueKind.String, "Excel 下拉选项须为文本。");
                    var text = ValidXmlText(option.GetString()!, 255);
                    Require(text.Length > 0 && text.IndexOfAny([',', '\r', '\n']) < 0,
                        "下拉选项不能为空，也不能包含逗号或换行。");
                    return text;
                }).Distinct(StringComparer.OrdinalIgnoreCase);
                formula = FormulaString(string.Join(",", choices));
                Require(formula.Length <= 257, "下拉选项合计最多 255 个字符，请使用来源区域存放较长选项。", 413);
            }
            rules ??= AddToWorksheet(sheet, "dataValidations");
            Require(rules.Elements(ns + "dataValidation").Count() < 65_534, "Excel 数据验证规则达到上限。", 413);
            rules.Add(new XElement(ns + "dataValidation", new XAttribute("type", "list"), new XAttribute("errorStyle", "stop"),
                new XAttribute("allowBlank", ReadBool(args, "allowBlank", true) ? 1 : 0), new XAttribute("showErrorMessage", 1),
                new XAttribute("sqref", scope.ToString()), new XElement(ns + "formula1", formula)));
        }
        if (rules == null) return;
        var count = rules.Elements(ns + "dataValidation").Count();
        if (count == 0 && !rules.HasElements && rules.Attributes().All(attribute => attribute.Name == "count")) rules.Remove();
        else rules.SetAttributeValue("count", count);
    }

    internal static void EnforceListValidation(XElement sheet, IReadOnlyList<string> affected,
        Func<string[]> sharedStrings, string sheetName, ExcelFormulaEdit? calculation)
    {
        var rules = Element(sheet, "dataValidations");
        if (rules == null || affected.Count == 0) return;
        var points = affected.Select(Address).ToArray();
        Grid? grid = null;
        foreach (var rule in rules.Elements(sheet.Name.Namespace + "dataValidation"))
        {
            if (!EnabledAttribute(rule, "showErrorMessage") || rule.Attribute("errorStyle")?.Value is "warning" or "information" ||
                ReadListValidation(rule) is not { } list || !TryRanges(rule.Attribute("sqref")?.Value, out var ranges)) continue;
            var targets = points.Where(point => ranges.Any(range => range.Contains(point))).ToArray();
            if (targets.Length == 0) continue;
            grid ??= new Grid(sheet);
            var strings = sharedStrings();
            var options = ListOptions(list, grid, strings).Select(option => option.Value)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            foreach (var point in targets)
            {
                var cell = grid.Get(point);
                var value = ReadScalar(cell, strings);
                var reliable = cell == null || Element(cell, "f") == null ||
                    calculation?.Status(sheetName, point.Row, point.Column).Status == "recalculated";
                if (reliable && (value.Text.Length == 0 ? EnabledAttribute(rule, "allowBlank") :
                    value.Kind != ScalarKind.Error && options.Contains(value.Text))) continue;
                throw new ApiException($"{point} 的内容不符合下拉列表的数据验证。请选择列表中的值。", 409, "EXCEL_VALIDATION_STOP");
            }
        }
    }
}
