using System.Globalization;
using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Preview;

namespace Hive.Documents.Excel;

sealed record ExcelBorderEdge(string Style, string? Color);
sealed record ExcelCellBorders(ExcelBorderEdge? Left, ExcelBorderEdge? Right, ExcelBorderEdge? Top, ExcelBorderEdge? Bottom)
{
    internal static bool Visible(XElement edge) => edge.Attr("style") is { Length: > 0 } and not "none";
}

sealed partial class ExcelPreview
{
    static readonly string[] ThemeSlots = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4",
        "accent5", "accent6", "hlink", "folHlink"];
    static readonly string[] DefaultTheme = ["#FFFFFF", "#000000", "#E7E6E6", "#44546A", "#4472C4", "#ED7D31",
        "#A5A5A5", "#FFC000", "#5B9BD5", "#70AD47", "#0563C1", "#954F72"];
    static readonly string[] IndexedColors = ["#000000", "#FFFFFF", "#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF",
        "#000000", "#FFFFFF", "#FF0000", "#00FF00", "#0000FF", "#FFFF00", "#FF00FF", "#00FFFF",
        "#800000", "#008000", "#000080", "#808000", "#800080", "#008080", "#C0C0C0", "#808080",
        "#9999FF", "#993366", "#FFFFCC", "#CCFFFF", "#660066", "#FF8080", "#0066CC", "#CCCCFF",
        "#000080", "#FF00FF", "#FFFF00", "#00FFFF", "#800080", "#800000", "#008080", "#0000FF",
        "#00CCFF", "#CCFFFF", "#CCFFCC", "#FFFF99", "#99CCFF", "#FF99CC", "#CC99FF", "#FFCC99",
        "#3366FF", "#33CCCC", "#99CC00", "#FFCC00", "#FF9900", "#FF6600", "#666699", "#969696",
        "#003366", "#339966", "#003300", "#333300", "#993300", "#993366", "#333399", "#333333"];

    string[]? themePalette;

    string[] ReadThemePalette()
    {
        if (themePalette is not null) return themePalette;
        XElement? scheme = null;
        var part = package.PartOfType(package.MainPart, "theme");
        if (part is not null)
        {
            try
            {
                scheme = package.Xml(part, 2 * 1024 * 1024).Child("themeElements").Child("clrScheme");
            }
            catch (XmlException) { }
            if (scheme is null) package.Warnings.Add("工作簿主题颜色无法读取，已使用默认颜色。");
        }
        themePalette = ThemeSlots.Select((slot, index) =>
        {
            var value = scheme.Child(slot)?.Elements().FirstOrDefault();
            var rgb = value?.Name.LocalName switch
            {
                "srgbClr" => value.Attr("val"),
                "sysClr" => value.Attr("lastClr"),
                _ => null,
            };
            return XmlValues.Hex(rgb) ?? DefaultTheme[index];
        }).ToArray();
        return themePalette;
    }

    ExcelCellBorders? ReadCellBorders(XElement? border, XElement[] indexedColors)
    {
        if (border is null) return null;
        var left = ReadEdge(border.Child("left")) ?? ReadEdge(border.Child("start"));
        var right = ReadEdge(border.Child("right")) ?? ReadEdge(border.Child("end"));
        var top = ReadEdge(border.Child("top"));
        var bottom = ReadEdge(border.Child("bottom"));
        return left is null && right is null && top is null && bottom is null ? null : new(left, right, top, bottom);

        ExcelBorderEdge? ReadEdge(XElement? edge)
        {
            if (edge is null || !ExcelCellBorders.Visible(edge)) return null;
            var value = edge.Child("color");
            var color = XmlValues.Hex(value.Attr("rgb"));
            if (color is null && value.Attr("theme").Integer(-1) is >= 0 and < 12 and var theme)
                color = ReadThemePalette()[theme];
            if (color is null && value.Attr("indexed").Integer(-1) is >= 0 and < 64 and var index)
                color = XmlValues.Hex(At(indexedColors, index).Attr("rgb")) ?? IndexedColors[index];
            if (color is not null && value.Attr("tint").Number() is double tint && tint is >= -1 and <= 1 && tint != 0)
                color = TintColor(color, tint);
            return new(edge.Attr("style")!, color);
        }
    }

    static string TintColor(string color, double tint)
    {
        var rgb = int.Parse(color.AsSpan(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
        var red = (rgb >> 16) / 255d;
        var green = ((rgb >> 8) & 255) / 255d;
        var blue = (rgb & 255) / 255d;
        var high = Math.Max(red, Math.Max(green, blue));
        var low = Math.Min(red, Math.Min(green, blue));
        var lightness = (high + low) / 2;
        var adjusted = tint < 0 ? lightness * (1 + tint) : lightness + (1 - lightness) * tint;
        var contrast = high == low ? 0 : (1 - Math.Abs(2 * adjusted - 1)) / (1 - Math.Abs(2 * lightness - 1));
        string Channel(double value) => ((int)Math.Round(Math.Clamp(adjusted + (value - lightness) * contrast, 0, 1) * 255)).ToString("X2");
        return "#" + Channel(red) + Channel(green) + Channel(blue);
    }
}
