using System.Globalization;
using System.Xml.Linq;

namespace Hive.Documents.Preview;

static class XmlValues
{
    public static XElement? Child(this XElement? node, string name) => node?.Elements().FirstOrDefault(e => e.Name.LocalName == name);
    public static IEnumerable<XElement> Children(this XElement? node, string name) => node?.Elements().Where(e => e.Name.LocalName == name) ?? [];
    public static IEnumerable<XElement> DescendantsNamed(this XElement? node, string name) => node?.Descendants().Where(e => e.Name.LocalName == name) ?? [];
    public static string? Attr(this XElement? node, string name) => node?.Attributes().FirstOrDefault(a => !a.IsNamespaceDeclaration && a.Name.LocalName == name)?.Value;
    public static bool Enabled(this XElement node) => node.Attr("val") is not ("0" or "false" or "off");
    public static double? Number(this string? text) =>
        double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var value) && double.IsFinite(value) ? value : null;
    public static int Integer(this string? text, int fallback = 0) =>
        int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out var value) ? value : fallback;
    public static string? Hex(string? source)
    {
        if (source is { Length: 8 }) source = source[2..];
        return source is { Length: 6 } && source.All(Uri.IsHexDigit) ? "#" + source : null;
    }
}
