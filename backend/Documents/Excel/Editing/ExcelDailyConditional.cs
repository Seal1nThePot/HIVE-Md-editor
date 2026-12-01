using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

sealed record ExcelConditionalStyle(string? Fill, string? Color);
sealed record ExcelConditionalView(int Priority, string[] Ranges, string Operator, string Value, string? Fill, string? Color);

internal static partial class ExcelDailyEdit
{
    sealed record ConditionalRule(int Priority, CellRange[] Ranges, string Operator, string Value, double? Number,
        ExcelConditionalStyle Style, bool Stop, bool CoerceText = false)
    {
        public ExcelConditionalView View() =>
            new(Priority, Ranges.Select(range => range.ToString()).ToArray(), Operator, Value, Style.Fill, Style.Color);
    }

    static string LiteralFormula(string value) => "\"" + value.Replace("\"", "\"\"") + "\"";

    static string SearchPattern(string value) => value.Replace("~", "~~").Replace("*", "~*").Replace("?", "~?");

    static string SearchExpression(Point point, string value) => $"SEARCH({LiteralFormula(SearchPattern(value))},{point})";

    static string TextFormula(Point point, string value, bool contains) => contains
        ? $"AND(ISTEXT({point}),ISNUMBER({SearchExpression(point, value)}))"
        : $"AND(ISTEXT({point}),{point}={LiteralFormula(value)})";

    static ExcelConditionalStyle? ReadDifferentialStyle(XElement style)
    {
        var ns = style.Name.Namespace;
        if (style.Elements().Any(child => child.Name != ns + "font" && child.Name != ns + "fill")) return null;
        string? ReadColor(XElement? color) => color?.Attributes().All(attribute => attribute.IsNamespaceDeclaration || attribute.Name == "rgb") == true
            ? XmlValues.Hex(color.Attribute("rgb")?.Value) : null;
        var font = Element(style, "font");
        var color = ReadColor(font?.Element(ns + "color"));
        if (font != null && (font.Elements().Count() != 1 || color == null)) return null;
        var fill = Element(style, "fill");
        var pattern = fill?.Element(ns + "patternFill");
        string? background = null;
        if (fill != null)
        {
            if (fill.Elements().Count() != 1 || pattern == null ||
                pattern.Elements().Any(child => child.Name != ns + "fgColor" && child.Name != ns + "bgColor")) return null;
            background = pattern.Attribute("patternType")?.Value switch
            {
                "solid" => ReadColor(pattern.Element(ns + "fgColor") ?? pattern.Element(ns + "bgColor")),
                null when pattern.Elements().Count() == 1 => ReadColor(pattern.Element(ns + "bgColor")),
                _ => null,
            };
            if (background == null) return null;
        }
        return color == null && background == null ? null : new(background, color);
    }

    static ConditionalRule? ReadConditionalRule(XElement group, XElement rule, XElement[] styles)
    {
        if (EnabledAttribute(group, "pivot") || !TryRanges(group.Attribute("sqref")?.Value, out var ranges)) return null;
        var priority = rule.Attribute("priority")?.Value.Integer(-1) ?? -1;
        var index = rule.Attribute("dxfId")?.Value.Integer(-1) ?? -1;
        if (priority <= 0 || index < 0 || index >= styles.Length || ReadDifferentialStyle(styles[index]) is not { } style ||
            rule.Elements().ToArray() is not [var formula] || formula.Name != rule.Name.Namespace + "formula" ||
            rule.Attributes().Any(attribute => !attribute.IsNamespaceDeclaration && (attribute.Name.Namespace != XNamespace.None ||
                attribute.Name.LocalName is not ("priority" or "dxfId" or "type" or "operator" or "text" or "stopIfTrue")))) return null;
        var operation = rule.Attribute("operator")?.Value;
        var raw = formula.Value.StartsWith('=') ? formula.Value[1..] : formula.Value;
        var stop = EnabledAttribute(rule, "stopIfTrue");
        if (rule.Attribute("type")?.Value == "cellIs" && raw.Number() is double number)
        {
            var mapped = operation switch { "greaterThan" => "greaterThan", "lessThan" => "lessThan", "equal" => "numberEqual", _ => null };
            return mapped == null ? null : new(priority, ranges, mapped, raw, number, style, stop);
        }
        if (rule.Attribute("type")?.Value == "cellIs" && operation == "equal" && ReadConditionalLiteral(raw, out var cellIsText))
            return new(priority, ranges, "textEqual", cellIsText, null, style, stop);
        var origin = ranges[0].Start;
        if (rule.Attribute("type")?.Value == "containsText" && operation == "containsText" &&
            rule.Attribute("text")?.Value is { Length: > 0 } encoded)
        {
            var text = ExcelLocalEdit.DecodeText(encoded);
            if (raw.Equals(TextFormula(origin, text, contains: true), StringComparison.OrdinalIgnoreCase))
                return new(priority, ranges, "textContains", text, null, style, stop);
            var search = SearchExpression(origin, text);
            if (raw.Equals($"NOT(ISERROR({search}))", StringComparison.OrdinalIgnoreCase) ||
                raw.Equals($"ISNUMBER({search})", StringComparison.OrdinalIgnoreCase))
                return new(priority, ranges, "textContains", text, null, style, stop, CoerceText: true);
        }
        if (rule.Attribute("type")?.Value == "expression")
        {
            var prefix = $"AND(ISTEXT({origin}),{origin}=";
            if (raw.StartsWith(prefix, StringComparison.OrdinalIgnoreCase) && raw.EndsWith(')') &&
                ReadConditionalLiteral(raw[prefix.Length..^1], out var text))
                return new(priority, ranges, "textEqual", text, null, style, stop);
        }
        return null;
    }

    static bool ReadConditionalLiteral(string formula, out string value)
    {
        value = "";
        if (!ReadFormulaString(formula, out _)) return false;
        value = formula[1..^1].Replace("\"\"", "\"");
        return true;
    }

    static XElement[] Differentials(XElement? styles) =>
        styles?.Element(styles.Name.Namespace + "dxfs")?.Elements(styles.Name.Namespace + "dxf").ToArray() ?? [];

    static IEnumerable<(XElement Group, XElement Rule)> StandardRules(XElement sheet) =>
        sheet.Elements(sheet.Name.Namespace + "conditionalFormatting")
            .SelectMany(group => group.Elements(sheet.Name.Namespace + "cfRule"), (group, rule) => (group, rule));

    static int Priority(XElement rule) => rule.Attribute("priority")?.Value.Integer(-1) ?? -1;

    internal sealed class ConditionalPreview
    {
        readonly List<ConditionalRule> rules = [];
        readonly List<(int Priority, CellRange[]? Ranges)> opaqueStops = [];
        public bool Unsupported { get; }
        public ExcelConditionalView[] Views => rules.Select(rule => rule.View()).ToArray();

        public ConditionalPreview(XElement sheet, XElement? stylesheet)
        {
            var styles = Differentials(stylesheet);
            var standard = StandardRules(sheet).ToArray();
            var extensions = Element(sheet, "extLst")?.Descendants().Where(element => element.Name.LocalName == "cfRule").ToArray() ?? [];
            Unsupported = extensions.Length != 0;
            var duplicated = standard.GroupBy(item => Priority(item.Rule)).Where(group => group.Count() > 1)
                .Select(group => group.Key).ToHashSet();
            duplicated.UnionWith(extensions.Select(Priority).Where(priority => priority > 0));
            foreach (var (group, rule) in standard.OrderBy(item => Priority(item.Rule)))
            {
                var priority = Priority(rule);
                if (rules.Count >= 512 || duplicated.Contains(priority) || ReadConditionalRule(group, rule, styles) is not { } parsed)
                {
                    Unsupported = true;
                    if (EnabledAttribute(rule, "stopIfTrue"))
                        opaqueStops.Add((priority, TryRanges(group.Attribute("sqref")?.Value, out var scope) ? scope : null));
                    continue;
                }
                rules.Add(parsed);
            }
        }

        public ExcelConditionalStyle? StyleFor(XElement cell, Point point, IReadOnlyList<string> sharedStrings)
        {
            if (rules.Count == 0) return null;
            var value = ReadScalar(cell, sharedStrings);
            if (value.Kind is ScalarKind.Blank or ScalarKind.Error) return null;
            string? fill = null;
            string? color = null;
            foreach (var rule in rules)
            {
                if (opaqueStops.Any(stop => stop.Priority < rule.Priority &&
                    (stop.Ranges == null || stop.Ranges.Any(range => range.Contains(point))))) break;
                if (!rule.Ranges.Any(range => range.Contains(point)) || !Matches(rule, value)) continue;
                fill ??= rule.Style.Fill;
                color ??= rule.Style.Color;
                if (rule.Stop || fill != null && color != null) break;
            }
            return fill == null && color == null ? null : new(fill, color);
        }

        static bool Matches(ConditionalRule rule, Scalar value) => rule.Operator switch
        {
            "greaterThan" => value.Kind == ScalarKind.Number && value.Number > rule.Number,
            "lessThan" => value.Kind == ScalarKind.Number && value.Number < rule.Number,
            "numberEqual" => value.Kind == ScalarKind.Number && value.Number == rule.Number,
            "textEqual" => value.Kind == ScalarKind.Text && value.Text.Equals(rule.Value, StringComparison.OrdinalIgnoreCase),
            "textContains" => (value.Kind == ScalarKind.Text || rule.CoerceText) &&
                value.Text.Contains(rule.Value, StringComparison.OrdinalIgnoreCase),
            _ => false,
        };
    }

    internal static void ConditionalFormat(XDocument worksheet, XDocument? styles, JsonElement args)
    {
        var sheet = EditableWorksheet(worksheet);
        Object(args);
        var ns = sheet.Name.Namespace;
        var standard = StandardRules(sheet).ToArray();
        var extended = Element(sheet, "extLst")?.Descendants().Where(node => node.Name.LocalName == "cfRule") ?? [];
        var reserved = extended.Select(Priority).Where(priority => priority > 0).ToHashSet();
        var clear = ReadBool(args, "clear");
        int? priority = Property(args, "priority").ValueKind != JsonValueKind.Undefined
            ? ReadInt(args, "priority", 1, int.MaxValue) : null;
        var stylesheet = styles?.Root;
        ConditionalRule? prior = null;
        if (priority != null)
        {
            var matches = standard.Where(item => Priority(item.Rule) == priority).ToArray();
            Require(matches.Length == 1 && !reserved.Contains(priority.Value) &&
                (prior = ReadConditionalRule(matches[0].Group, matches[0].Rule, Differentials(stylesheet))) != null,
                "找不到可编辑的基本条件格式规则。", 409);
            if (!clear) Require(prior!.Ranges.Length == 1, "请为单个矩形区域编辑条件格式。", 409);
            var (group, rule) = matches[0];
            rule.Remove();
            if (!group.HasElements) group.Remove();
        }
        if (clear)
        {
            Require(prior != null, "请选择要清除的条件格式规则。");
            return;
        }
        Require(stylesheet != null && stylesheet.Name == ns + "styleSheet", "Excel 条件格式需要有效的样式部件。", 409);
        var range = Range(ReadString(args, "range"));
        Require(range.Count <= MaxCellsPerOperation, "Excel 条件格式范围过大。", 413);
        var operation = ReadString(args, "operator");
        var value = ValidXmlText(ReadString(args, "value"), 255);
        var fill = StyleColor(args, "fill", false);
        var color = StyleColor(args, "color", false);
        Require(fill != null || color != null, "请选择条件格式的填充颜色或文字颜色。");
        var text = operation is "textEqual" or "textContains";
        Require(value.Length > 0 && value.IndexOfAny(['\r', '\n']) < 0, "请输入有效的条件格式值。");
        if (operation == "textContains") Require(SearchPattern(value).Length <= 255, "条件格式里的搜索文字过长。", 413);
        if (!text)
        {
            Require(operation is "greaterThan" or "lessThan" or "numberEqual" && value.Number() != null,
                "条件格式需要有效的数字和比较方式。");
            value = value.Number()!.Value.ToString("R", CultureInfo.InvariantCulture);
        }
        if (priority == null)
        {
            var last = standard.Select(item => Priority(item.Rule)).Concat(reserved).DefaultIfEmpty(0).Max();
            Require(last < int.MaxValue, "Excel 条件格式规则达到优先级上限。", 413);
            priority = Math.Max(0, last) + 1;
        }
        var dxf = new XElement(ns + "dxf",
            color == null ? null : new XElement(ns + "font", new XElement(ns + "color", new XAttribute("rgb", color))),
            fill == null ? null : new XElement(ns + "fill", new XElement(ns + "patternFill",
                new XElement(ns + "bgColor", new XAttribute("rgb", fill)))));
        var dxfId = SaveStyle(EnsureStyleTable(stylesheet!, "dxfs"), dxf);
        var contains = operation == "textContains";
        var created = new XElement(ns + "cfRule", new XAttribute("type", contains ? "containsText" : text ? "expression" : "cellIs"),
            new XAttribute("dxfId", dxfId), new XAttribute("priority", priority.Value),
            !text ? new XAttribute("operator", operation == "numberEqual" ? "equal" : operation) : null,
            contains ? new XAttribute("operator", "containsText") : null,
            contains ? new XAttribute("text", ExcelLocalEdit.EncodeText(value)) : null,
            prior?.Stop == true ? new XAttribute("stopIfTrue", 1) : null,
            new XElement(ns + "formula", prior?.CoerceText == true && contains
                ? $"NOT(ISERROR({SearchExpression(range.Start, value)}))" : text ? TextFormula(range.Start, value, contains) : value));
        var container = sheet.Elements(ns + "conditionalFormatting").FirstOrDefault(group =>
            group.Attribute("sqref")?.Value == range.ToString() &&
            group.Attributes().All(attribute => attribute.IsNamespaceDeclaration || attribute.Name == "sqref"));
        container ??= AddToWorksheet(sheet, "conditionalFormatting");
        container.SetAttributeValue("sqref", range.ToString());
        container.Add(created);
    }
}
