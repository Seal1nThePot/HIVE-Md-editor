using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal sealed record ExcelRichRun(string Text, XElement? Properties);

internal static class ExcelRichText
{
    internal static readonly string[] FontProperties = ["rFont", "charset", "family", "b", "i", "strike", "outline", "shadow",
        "condense", "extend", "color", "sz", "u", "vertAlign", "scheme"];

    internal static bool Plain(XElement? value) => value is not null && NoAttributes(value) &&
        ExcelLocalEdit.SimpleText(value) is { } text && TextElement(text);

    internal static ExcelRichRun[]? Read(XElement? value)
    {
        if (value is null || !NoAttributes(value)) return null;
        if (Plain(value)) return [new(ExcelLocalEdit.DecodeText(value.Elements().Single().Value), null)];
        var ns = value.Name.Namespace;
        var runs = new List<ExcelRichRun>();
        foreach (var run in value.Elements())
        {
            if (run.Name != ns + "r" || !NoAttributes(run)) return null;
            var parts = run.Elements().ToArray();
            if (parts.Length is < 1 or > 2 || parts[^1].Name != ns + "t" || !TextElement(parts[^1])) return null;
            var properties = parts.Length == 2 ? parts[0] : null;
            if (properties is not null && (properties.Name != ns + "rPr" || !NoAttributes(properties) ||
                !properties.Elements().All(item => FontProperty(item, ns)) ||
                properties.Elements().Select(item => item.Name).Distinct().Count() != properties.Elements().Count())) return null;
            runs.Add(new(ExcelLocalEdit.DecodeText(parts[^1].Value), properties));
        }
        return runs.Count == 0 ? null : runs.ToArray();
    }

    static bool NoAttributes(XElement element) => element.Attributes().All(attribute => attribute.IsNamespaceDeclaration) &&
        !element.Nodes().OfType<XText>().Any(text => !string.IsNullOrWhiteSpace(text.Value));

    static bool FontProperty(XElement item, XNamespace ns) => item.Name.Namespace == ns && FontProperties.Contains(item.Name.LocalName) &&
        !item.HasElements && string.IsNullOrWhiteSpace(item.Value) && item.Attributes().All(attribute => attribute.IsNamespaceDeclaration ||
            attribute.Name.Namespace == XNamespace.None && (item.Name.LocalName == "color" ?
                attribute.Name.LocalName is "rgb" or "indexed" or "theme" or "tint" or "auto" : attribute.Name.LocalName == "val"));

    static bool TextElement(XElement element) => !element.HasElements && element.Attributes().All(attribute =>
        attribute.IsNamespaceDeclaration || attribute.Name == XNamespace.Xml + "space");
}

internal static partial class ExcelDailyEdit
{
    internal sealed record RichFontPatch(bool? Bold, bool? Italic, bool? Underline, bool? Strike, string? Family, double? Size, string? Color);

    static bool ApplyWholeRichFont(XElement cell, XElement stylesheet, Func<XElement[]> shared, RichFontPatch format)
    {
        var ns = cell.Name.Namespace;
        var type = cell.Attr("t");
        if (cell.Child("f") is not null || type is not ("inlineStr" or "s")) return false;
        var text = type == "inlineStr" ? cell.Element(ns + "is") : shared().ElementAtOrDefault(cell.Child("v")?.Value.Integer(-1) ?? -1);
        if (text?.Elements().Any(element => element.Name.LocalName == "r") != true) return false;
        var runs = ExcelRichText.Read(text);
        Require(runs is not null && cell.Attributes().All(attribute => attribute.IsNamespaceDeclaration ||
                attribute.Name.Namespace == XNamespace.None && attribute.Name.LocalName is "r" or "s" or "t") && cell.Elements().Count() == 1,
            "这个单元格的字符格式包含特殊内容，无法安全修改字体。", 409);
        var font = RichTextCellFont(cell, stylesheet, ns);
        var updated = runs.Select(run => run with { Properties = ChangeRunFont(run.Properties ?? font, format, ns) }).ToArray();
        if (runs.Zip(updated).All(pair => XNode.DeepEquals(pair.First.Properties, pair.Second.Properties))) return false;
        cell.RemoveNodes();
        cell.SetAttributeValue("t", "inlineStr");
        cell.Add(InlineRichText(ns, updated, font));
        return type == "s";
    }

    internal static IReadOnlyList<string> FormatRichText(XDocument worksheet, XElement? shared, XElement? stylesheet, JsonElement args,
        out bool replacedSharedReference)
    {
        replacedSharedReference = false;
        var sheet = EditableWorksheet(worksheet);
        Object(args);
        var point = Address(ReadString(args, "address"));
        var grid = new Grid(sheet);
        Require(!Merges(sheet).Any(merge => merge.Range.Contains(point) && merge.Range.Start != point) &&
            !SpecialFormulaRanges(grid).Any(special => special.Contains(point)) &&
            !grid.Rows.Any(row => row.Key == point.Row && IsHidden(row.Value)) &&
            !sheet.Child("cols").Children("col").Any(column => IsHidden(column) && column.Attr("min").Integer() <= point.Column &&
                column.Attr("max").Integer() >= point.Column), UnsafeCell, 409);
        var cell = grid.Get(point);
        var ns = sheet.Name.Namespace;
        var type = cell.Attr("t");
        if (cell is not null)
            Require(cell.Attributes().All(attribute => attribute.IsNamespaceDeclaration || attribute.Name.Namespace == XNamespace.None &&
                attribute.Name.LocalName is "r" or "s" or "t") && cell.Elements().Count() <= 1, UnsafeCell, 409);
        ExcelRichRun[]? runs = type switch
        {
            null or "n" when cell is null || !cell.HasElements ||
                cell.Element(ns + "v") is { HasElements: false, HasAttributes: false, Value.Length: 0 } => [],
            "inlineStr" => ExcelRichText.Read(cell?.Element(ns + "is")),
            "s" when cell?.Element(ns + "v") is { HasElements: false, HasAttributes: false } value &&
                value.Value.Integer(-1) is var index && index >= 0 && index < 100_000 =>
                ExcelRichText.Read(shared.Children("si").ElementAtOrDefault(index)),
            _ => null,
        };
        Require(runs != null, "这个单元格的内容不支持字符格式。", 409);
        var previous = string.Concat(runs.Select(run => run.Text));
        Require(ReadString(args, "original") == previous, "Excel 单元格内容已更新，请重新选择文字。", 409);
        var text = ValidXmlText(ReadString(args, "value"), 32_767);
        var font = RichTextCellFont(cell, stylesheet, ns);
        List<ExcelRichRun> updated = [.. runs];
        var changes = Property(args, "edits");
        if (changes.ValueKind != JsonValueKind.Undefined)
        {
            Require(changes.ValueKind == JsonValueKind.Array && changes.GetArrayLength() <= 256, "Excel 文字修改过多。", 413);
            var working = previous;
            foreach (var change in changes.EnumerateArray())
            {
                Object(change);
                var start = ReadInt(change, "start", 0, working.Length);
                var end = ReadInt(change, "end", start, working.Length);
                var inserted = ValidXmlText(ReadString(change, "text"), 32_767);
                Require(IsTextBoundary(working, start) && IsTextBoundary(working, end), "Excel 文字修改跨越字符边界。");
                updated = ReplaceRichText(updated, start, end, inserted);
                working = working[..start] + inserted + working[end..];
                Require(working.Length <= 32_767, "Excel 内容超过长度上限。", 413);
            }
            Require(working == text, "Excel 文字修改与当前编辑内容不一致。", 409);
        }
        else if (previous != text)
        {
            Require(runs.All(run => run.Properties == null), "Excel 富文本修改缺少原始字符范围。", 409);
            updated = [new(text, null)];
        }

        var format = Property(args, "format");
        if (format.ValueKind != JsonValueKind.Undefined)
        {
            Object(format);
            Require(format.EnumerateObject().Any() && format.EnumerateObject().All(item => item.Name is "bold" or "textColor" or "fontFamily" or "fontSize"),
                "Excel 字符格式无效。");
            var family = OptionalString(format, "fontFamily")?.Trim();
            Require(family is null || ValidFontName(family), "Excel 字体名称无效。");
            double? size = Property(format, "fontSize").ValueKind == JsonValueKind.Undefined ? null : ReadDouble(format, "fontSize", 1, 409);
            var patch = new RichFontPatch(StyleBool(format, "bold"), null, null, null, family, size, StyleColor(format, "textColor", false));
            var start = ReadInt(args, "start", 0, text.Length);
            var end = ReadInt(args, "end", start + 1, text.Length);
            Require(IsTextBoundary(text, start) && IsTextBoundary(text, end), "Excel 文字选区跨越字符边界。");
            updated = [.. RichTextSlice(updated, 0, start), .. RichTextSlice(updated, start, end)
                .Select(run => run with { Properties = ChangeRunFont(run.Properties ?? font, patch, ns) }),
                .. RichTextSlice(updated, end, text.Length)];
        }
        else if (previous == text) return [];

        if (text.Length == 0)
            WriteCells(grid, [KeyValuePair.Create(point, WithValue(ns, cell, "blank", null))]);
        else
        {
            var replacement = cell is null ? new XElement(ns + "c") : new XElement(cell);
            replacement.RemoveNodes();
            replacement.SetAttributeValue("t", "inlineStr");
            replacement.Add(InlineRichText(ns, updated, font));
            WriteCells(grid, [KeyValuePair.Create<Point, XElement?>(point, replacement)]);
        }
        replacedSharedReference = type == "s";
        return previous == text ? [] : [point.ToString()];
    }

    static XElement InlineRichText(XNamespace ns, IEnumerable<ExcelRichRun> runs, XElement font) =>
        new(ns + "is", CombineRichRuns(runs).Select(run => new XElement(ns + "r", run.Properties ?? font,
            new XElement(ns + "t", new XAttribute(XNamespace.Xml + "space", "preserve"), ExcelLocalEdit.EncodeText(run.Text)))));

    static bool IsTextBoundary(string text, int offset) => offset == 0 || offset == text.Length ||
        !char.IsHighSurrogate(text[offset - 1]) || !char.IsLowSurrogate(text[offset]);

    static List<ExcelRichRun> ReplaceRichText(List<ExcelRichRun> runs, int start, int end, string text)
    {
        var before = RichTextSlice(runs, 0, start).ToList();
        var after = RichTextSlice(runs, end, int.MaxValue).ToList();
        if (text.Length == 0) return [.. before, .. after];
        var inherited = RichTextSlice(runs, start, end).FirstOrDefault() ?? before.LastOrDefault() ?? after.FirstOrDefault();
        return [.. before, new(text, inherited?.Properties), .. after];
    }

    static IEnumerable<ExcelRichRun> RichTextSlice(IEnumerable<ExcelRichRun> runs, int start, int end)
    {
        if (start >= end) yield break;
        var offset = 0;
        foreach (var run in runs)
        {
            var length = Math.Min(offset + run.Text.Length, end) - Math.Max(offset, start);
            if (length > 0) yield return run with { Text = run.Text.Substring(Math.Max(start - offset, 0), length) };
            offset += run.Text.Length;
            if (offset >= end) yield break;
        }
    }

    static IEnumerable<ExcelRichRun> CombineRichRuns(IEnumerable<ExcelRichRun> runs)
    {
        ExcelRichRun? pending = null;
        foreach (var run in runs)
        {
            if (pending is not null && XNode.DeepEquals(pending.Properties, run.Properties))
                pending = pending with { Text = pending.Text + run.Text };
            else
            {
                if (pending is not null) yield return pending;
                pending = run;
            }
        }
        if (pending is not null) yield return pending;
    }

    static XElement RichTextCellFont(XElement? cell, XElement? stylesheet, XNamespace ns)
    {
        var style = stylesheet.Child("cellXfs").Children("xf").ElementAtOrDefault(cell.Attr("s").Integer());
        var basis = stylesheet.Child("cellStyleXfs").Children("xf").ElementAtOrDefault(style.Attr("xfId").Integer(-1));
        var id = (style.Attr("applyFont") is "0" or "false" ? basis.Attr("fontId") : style.Attr("fontId") ?? basis.Attr("fontId")).Integer();
        var font = stylesheet.Child("fonts").Children("font").ElementAtOrDefault(id);
        return new XElement(ns + "rPr", font?.Elements().Select(item =>
        {
            var name = item.Name.LocalName == "name" ? "rFont" : item.Name.LocalName;
            return ExcelRichText.FontProperties.Contains(name) ? new XElement(ns + name, item.Attributes()) : null;
        }) ?? []);
    }

    static XElement ChangeRunFont(XElement previous, RichFontPatch format, XNamespace ns)
    {
        var result = new XElement(ns + "rPr", previous.Elements().Select(item => new XElement(ns + item.Name.LocalName, item.Attributes())));
        Flag("b", format.Bold);
        Flag("i", format.Italic);
        Flag("u", format.Underline);
        Flag("strike", format.Strike);
        if (format.Color is not null) Set("color", "rgb", format.Color);
        if (format.Family is not null)
        {
            result.Element(ns + "scheme")?.Remove();
            Set("rFont", "val", format.Family);
        }
        if (format.Size is double size) Set("sz", "val", size.ToString(CultureInfo.InvariantCulture));
        return result;

        void Flag(string name, bool? enabled)
        {
            if (enabled.HasValue) Set(name, "val", name == "u" ? enabled.Value ? "single" : "none" : enabled.Value ? "1" : "0");
        }

        void Set(string name, string attribute, string value)
        {
            var replacement = new XElement(ns + name, new XAttribute(attribute, value));
            var existing = result.Element(ns + name);
            if (existing is null) result.Add(replacement);
            else existing.ReplaceWith(replacement);
        }
    }
}
