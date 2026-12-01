using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    static readonly string[] StyleOrder =
    [
        "numFmts", "fonts", "fills", "borders", "cellStyleXfs", "cellXfs", "cellStyles", "dxfs", "tableStyles", "colors", "extLst",
    ];

    static readonly IReadOnlyDictionary<string, int> NumberFormatIds = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase)
    {
        ["general"] = 0,
        ["integer"] = 1,
        ["number"] = 2,
        ["currency"] = 4,
        ["percent"] = 10,
        ["percentage"] = 10,
        ["scientific"] = 11,
        ["date"] = 14,
        ["time"] = 21,
        ["text"] = 49,
    };

    static XElement DefaultFont(XNamespace ns) =>
        new(ns + "font", new XElement(ns + "sz", new XAttribute("val", 11)),
            new XElement(ns + "color", new XAttribute("theme", 1)),
            new XElement(ns + "name", new XAttribute("val", "Calibri")),
            new XElement(ns + "family", new XAttribute("val", 2)));

    static XElement DefaultFill(XNamespace ns, string pattern) =>
        new(ns + "fill", new XElement(ns + "patternFill", new XAttribute("patternType", pattern)));

    static XElement DefaultXf(XNamespace ns) =>
        new(ns + "xf", new XAttribute("numFmtId", 0), new XAttribute("fontId", 0),
            new XAttribute("fillId", 0), new XAttribute("borderId", 0));

    static XElement StyleTable(XNamespace ns, string name, params XElement[] nodes) =>
        new(ns + name, new XAttribute("count", nodes.Length), nodes);

    internal static XDocument CreateStyles(XNamespace ns)
    {
        var cellXf = DefaultXf(ns);
        cellXf.SetAttributeValue("xfId", 0);
        return new(new XElement(ns + "styleSheet",
            StyleTable(ns, "fonts", DefaultFont(ns)),
            StyleTable(ns, "fills", DefaultFill(ns, "none"), DefaultFill(ns, "gray125")),
            StyleTable(ns, "borders", new XElement(ns + "border", new XElement(ns + "left"), new XElement(ns + "right"),
                new XElement(ns + "top"), new XElement(ns + "bottom"), new XElement(ns + "diagonal"))),
            StyleTable(ns, "cellStyleXfs", DefaultXf(ns)),
            StyleTable(ns, "cellXfs", cellXf),
            StyleTable(ns, "cellStyles", new XElement(ns + "cellStyle", new XAttribute("name", "Normal"),
                new XAttribute("xfId", 0), new XAttribute("builtinId", 0)))));
    }

    static XElement EnsureStyleTable(XElement stylesheet, string name, params XElement[] initial)
    {
        if (Element(stylesheet, name) is { } existing) return existing;
        var table = StyleTable(stylesheet.Name.Namespace, name, initial);
        var order = System.Array.IndexOf(StyleOrder, name);
        var following = stylesheet.Elements().FirstOrDefault(element =>
            element.Name.Namespace == stylesheet.Name.Namespace && System.Array.IndexOf(StyleOrder, element.Name.LocalName) > order);
        if (following is null) stylesheet.Add(table);
        else following.AddBeforeSelf(table);
        return table;
    }

    static int SaveStyle(XElement table, XElement value, int limit = 65_490)
    {
        var styles = table.Elements(value.Name);
        var index = 0;
        foreach (var item in styles)
        {
            if (XNode.DeepEquals(item, value)) return index;
            index++;
        }
        Require(index < limit, "Excel 格式达到可保存数量上限。", 413);
        if (Element(table, "extLst") is { } extension) extension.AddBeforeSelf(value);
        else table.Add(value);
        table.SetAttributeValue("count", index + 1);
        return index;
    }

    static bool? StyleBool(JsonElement args, string name) =>
        Property(args, name).ValueKind == JsonValueKind.Undefined ? null : ReadBool(args, name);

    static string? StyleColor(JsonElement args, string name, bool allowNone)
    {
        var value = OptionalString(args, name);
        if (value is null) return null;
        if (allowNone && value == "none") return value;
        Require(value.Length == 7 && value[0] == '#' && value.AsSpan(1).ToArray().All(Uri.IsHexDigit),
            "Excel 颜色须使用 #RRGGBB 格式。");
        return "FF" + value[1..].ToUpperInvariant();
    }

    static void FontFlag(XElement font, string name, bool? value)
    {
        if (value is null) return;
        Element(font, name)?.Remove();
        if (value == true) font.Add(new XElement(font.Name.Namespace + name));
    }

    static int NumberFormat(XElement stylesheet, string format)
    {
        if (string.Equals(format, "currency", StringComparison.OrdinalIgnoreCase)) format = "$#,##0.00";
        if (NumberFormatIds.TryGetValue(format, out var builtIn)) return builtIn;
        var table = EnsureStyleTable(stylesheet, "numFmts");
        var ns = stylesheet.Name.Namespace;
        var formats = table.Elements(ns + "numFmt").ToArray();
        var match = formats.FirstOrDefault(item => item.Attribute("formatCode")?.Value == format);
        if (match is not null && match.Attribute("numFmtId")?.Value.Integer(-1) is >= 164 and <= 65535 and var id) return id;
        var used = formats.Select(item => item.Attribute("numFmtId")?.Value.Integer(-1) ?? -1).ToHashSet();
        var next = Enumerable.Range(164, 65_535 - 164 + 1).FirstOrDefault(candidate => !used.Contains(candidate));
        Require(next != 0 && formats.Length < 65_535 - 164 + 1, "Excel 自定义数字格式达到数量上限。", 413);
        var added = new XElement(ns + "numFmt", new XAttribute("numFmtId", next), new XAttribute("formatCode", format));
        if (Element(table, "extLst") is { } extension) extension.AddBeforeSelf(added);
        else table.Add(added);
        table.SetAttributeValue("count", formats.Length + 1);
        return next;
    }

    internal static void Format(XDocument worksheet, XDocument styles, JsonElement args, IReadOnlyList<string>? edited = null)
    {
        var sheet = EditableWorksheet(worksheet);
        var stylesheet = styles.Root;
        Require(stylesheet is not null && stylesheet.Name.LocalName == "styleSheet" &&
            stylesheet.Name.Namespace == sheet.Name.Namespace, "工作簿格式表无效。", 409);
        Object(args);
        var points = edited == null ? Range(ReadString(args, "range")).Points() : edited.Select(Address);
        var bold = StyleBool(args, "bold");
        var italic = StyleBool(args, "italic");
        var underline = StyleBool(args, "underline");
        var wrap = StyleBool(args, "wrapText");
        var horizontal = OptionalString(args, "horizontalAlignment");
        var numberFormat = OptionalString(args, "numberFormat");
        var text = StyleColor(args, "textColor", false);
        var fill = StyleColor(args, "fillColor", true);
        Require(horizontal is null or "general" or "left" or "center" or "right", "Excel 对齐方式无效。");
        Require(bold is not null || italic is not null || underline is not null || wrap is not null || horizontal is not null ||
            numberFormat is not null || text is not null || fill is not null, "请选择要改动的 Excel 格式。");
        if (numberFormat is not null)
            Require(ValidXmlText(numberFormat, 255).Length > 0, "Excel 数字格式为空。");

        var ns = stylesheet.Name.Namespace;
        var grid = new Grid(sheet);
        var table = EnsureStyleTable(stylesheet, "cellXfs", DefaultXf(ns));
        var known = table.Elements(ns + "xf").ToArray();
        Require(known.Length != 0, "Excel 单元格格式表为空。", 409);
        var original = points.Select(point =>
        {
            var cell = grid.Get(point);
            var previous = cell?.Attribute("s") is { } attribute ? attribute.Value.Integer(-1) : 0;
            Require(previous >= 0 && previous < known.Length, "单元格格式索引无效。", 409);
            return (Point: point, Cell: cell, Style: previous);
        }).ToArray();
        var changed = new Dictionary<int, int>();
        var formatId = numberFormat is null ? (int?)null : NumberFormat(stylesheet, numberFormat);
        foreach (var old in original.Select(item => item.Style).Distinct())
        {
            var xf = new XElement(known[old]);
            if (bold is not null || italic is not null || underline is not null || text is not null)
            {
                var fonts = EnsureStyleTable(stylesheet, "fonts", DefaultFont(ns));
                var fontId = xf.Attribute("fontId")?.Value.Integer(-1) ?? 0;
                var source = fontId < 0 ? null : fonts.Elements(ns + "font").ElementAtOrDefault(fontId);
                Require(source is not null, "单元格字体索引无效。", 409);
                var font = new XElement(source);
                FontFlag(font, "b", bold);
                FontFlag(font, "i", italic);
                FontFlag(font, "u", underline);
                if (text is not null)
                {
                    Element(font, "color")?.Remove();
                    font.Add(new XElement(ns + "color", new XAttribute("rgb", text)));
                }
                xf.SetAttributeValue("fontId", SaveStyle(fonts, font));
                xf.SetAttributeValue("applyFont", 1);
            }
            if (fill is not null)
            {
                var fills = EnsureStyleTable(stylesheet, "fills", DefaultFill(ns, "none"), DefaultFill(ns, "gray125"));
                var painted = fill == "none" ? DefaultFill(ns, "none") :
                    new XElement(ns + "fill", new XElement(ns + "patternFill", new XAttribute("patternType", "solid"),
                        new XElement(ns + "fgColor", new XAttribute("rgb", fill)),
                        new XElement(ns + "bgColor", new XAttribute("indexed", 64))));
                xf.SetAttributeValue("fillId", SaveStyle(fills, painted));
                xf.SetAttributeValue("applyFill", 1);
            }
            if (horizontal is not null || wrap is not null)
            {
                var current = Element(xf, "alignment");
                var alignment = xf.Attr("applyAlignment") is "0" or "false" ? null : current;
                if (alignment == null)
                {
                    var basis = Element(stylesheet, "cellStyleXfs")?.Elements(ns + "xf").ElementAtOrDefault(xf.Attr("xfId").Integer());
                    var inherited = basis.Child("alignment");
                    alignment = inherited == null ? new XElement(ns + "alignment") : new XElement(inherited);
                    current?.Remove();
                    xf.AddFirst(alignment);
                }
                if (horizontal != null) alignment.SetAttributeValue("horizontal", horizontal);
                if (wrap is bool enabled) alignment.SetAttributeValue("wrapText", enabled ? 1 : 0);
                xf.SetAttributeValue("applyAlignment", 1);
            }
            if (formatId is not null)
            {
                xf.SetAttributeValue("numFmtId", formatId.Value);
                xf.SetAttributeValue("applyNumberFormat", 1);
            }
            changed.Add(old, SaveStyle(table, xf));
        }

        foreach (var (point, cell, old) in original)
        {
            var style = changed[old];
            if (style == old) continue;
            if (cell is null) grid.Put(point, new XElement(ns + "c", new XAttribute("s", style)));
            else cell.SetAttributeValue("s", style);
        }
        grid.UpdateDimension();
    }
}
