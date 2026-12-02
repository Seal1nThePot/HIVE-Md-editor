using System.Xml.Linq;
using Hive.Documents.Excel.Editing;
using Hive.Documents.Preview;

namespace Hive.Documents.Excel;

sealed record ExcelRichTextSpan(string Text, bool? Bold, bool? Italic, bool? Underline, bool? Strike, string? Color,
    string? FontFamily, double? FontSize, string? Baseline);

sealed partial class ExcelPreview
{
    readonly Dictionary<int, ExcelRichRun[]> richStrings = [];
    XElement[] richTextIndexedColors = [];

    void ReadSharedText(int index, XElement item)
    {
        strings[index] = RichText(item);
        plainStrings[index] = ExcelRichText.Plain(item);
        if (!plainStrings[index] && ExcelRichText.Read(item) is { } runs) richStrings[index] = runs;
    }

    ExcelRichTextSpan[]? ReadRichText(ExcelRichRun[]? runs) => runs?.Select(run =>
    {
        var properties = run.Properties;
        var colorElement = properties.Child("color");
        var color = XmlValues.Hex(colorElement.Attr("rgb"));
        if (color is null && colorElement.Attr("theme").Integer(-1) is >= 0 and < 12 and var theme) color = ReadThemePalette()[theme];
        if (color is null && colorElement.Attr("indexed").Integer(-1) is >= 0 and < 64 and var index)
            color = XmlValues.Hex(At(richTextIndexedColors, index).Attr("rgb")) ?? IndexedColors[index];
        if (color is not null && colorElement.Attr("tint").Number() is double tint && tint is >= -1 and <= 1 && tint != 0)
            color = TintColor(color, tint);
        var family = properties.Child("rFont").Attr("val");
        return new ExcelRichTextSpan(run.Text, properties.Child("b")?.Enabled(), properties.Child("i")?.Enabled(),
            properties.Child("u") is { } underline ? underline.Attr("val") != "none" && underline.Enabled() : null,
            properties.Child("strike")?.Enabled(), color, family is { Length: > 0 and <= 64 } ? family : null,
            FontPixels(properties), properties.Child("vertAlign").Attr("val") switch
            { "superscript" => "super", "subscript" => "sub", _ => null });
    }).ToArray();
}
