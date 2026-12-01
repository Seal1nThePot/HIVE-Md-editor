using System.Globalization;
using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Preview;

namespace Hive.Documents.Word;

sealed class WordSplitRules(XNamespace ns, string? defaultParagraph)
{
    const string WordPartType = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
    const string Word2010 = "http://schemas.microsoft.com/office/word/2010/wordml";

    public static WordSplitRules? Read(OpenXmlPackage package, XNamespace ns)
    {
        if (ns.NamespaceName is not ("http://schemas.openxmlformats.org/wordprocessingml/2006/main" or
            "http://purl.oclc.org/ooxml/wordprocessingml/main")) return null;
        try
        {
            if (!HasKnownSettings(package, ns)) return null;
            var part = package.TypedPartOfType(package.MainPart, "styles");
            if (part == null) return !package.DeclaresTypedRelationship(package.MainPart, "styles") &&
                package.PartOfType(package.MainPart, "styles") == null ? new(ns, null) : null;
            if (package.PartOfType(package.MainPart, "styles") != part) return null;
            var styles = package.HasTypedPart(part, WordPartType + "styles+xml") ? package.Xml(part, 512 * 1024) : null;
            if (styles?.Name != ns + "styles") return null;
            var defaults = styles.Element(ns + "docDefaults");
            if (styles.Elements(ns + "docDefaults").Skip(1).Any() || !KnownDefaultProperties(defaults, ns) ||
                !ParagraphProperties(defaults?.Element(ns + "pPrDefault")?.Element(ns + "pPr"), ns, null) ||
                !RunProperties(defaults?.Element(ns + "rPrDefault")?.Element(ns + "rPr"), ns)) return null;
            var paragraphStyles = styles.Elements(ns + "style").Where(style => IsDefault(style, ns, "paragraph")).Take(2).ToArray();
            var characterStyles = styles.Elements(ns + "style").Where(style => IsDefault(style, ns, "character")).Take(2).ToArray();
            if (paragraphStyles.Length > 1 || characterStyles.Length > 1 ||
                !SafeStyleChain(styles, paragraphStyles.FirstOrDefault(), ns, "paragraph") ||
                !SafeStyleChain(styles, characterStyles.FirstOrDefault(), ns, "character")) return null;
            return new(ns, paragraphStyles.FirstOrDefault()?.Attribute(ns + "styleId")?.Value);
        }
        catch (Exception error) when (error is InvalidDataException or EndOfStreamException or XmlException)
        { return null; }
    }

    static bool HasKnownSettings(OpenXmlPackage package, XNamespace ns)
    {
        var part = package.TypedPartOfType(package.MainPart, "settings");
        if (part == null) return !package.DeclaresTypedRelationship(package.MainPart, "settings") &&
            package.PartOfType(package.MainPart, "settings") == null;
        return package.PartOfType(package.MainPart, "settings") == part && package.HasTypedPart(part, WordPartType + "settings+xml") &&
            package.Xml(part, 512 * 1024)?.Name == ns + "settings";
    }

    static bool KnownDefaultProperties(XElement? defaults, XNamespace ns) => Properties(defaults, child =>
        child.Name.Namespace == ns && child.Name.LocalName is "pPrDefault" or "rPrDefault" &&
        Properties(child, property => property.Name == ns + (child.Name.LocalName == "pPrDefault" ? "pPr" : "rPr")));

    static bool IsDefault(XElement style, XNamespace ns, string type) => style.Attribute(ns + "type")?.Value == type &&
        style.Attribute(ns + "default")?.Value is "1" or "true" or "on";

    static bool SafeStyleChain(XElement styles, XElement? style, XNamespace ns, string type)
    {
        var used = new HashSet<string>(StringComparer.Ordinal);
        while (style != null)
        {
            if (used.Count == 16 || style.Attribute(ns + "styleId")?.Value is not { Length: > 0 } id || !used.Add(id) ||
                styles.Elements(ns + "style").Where(candidate => candidate.Attribute(ns + "styleId")?.Value == id).Skip(1).Any() ||
                style.Attribute(ns + "type")?.Value != type || style.Element(ns + "link") != null ||
                !style.Elements().All(item => item.Name.Namespace == ns && item.Name.LocalName is "name" or "aliases" or "basedOn" or
                    "next" or "autoRedefine" or "hidden" or "uiPriority" or "semiHidden" or "unhideWhenUsed" or "qFormat" or
                    "locked" or "personal" or "personalCompose" or "personalReply" or "rsid" or "pPr" or "rPr") ||
                style.Elements(ns + "basedOn").Skip(1).Any() || style.Elements(ns + "next").Skip(1).Any() ||
                style.Elements(ns + "pPr").Skip(1).Any() || style.Elements(ns + "rPr").Skip(1).Any() ||
                !ParagraphProperties(style.Element(ns + "pPr"), ns, null) || !RunProperties(style.Element(ns + "rPr"), ns)) return false;
            if (type == "paragraph" && (IsTitle(id) || IsTitle(style.Element(ns + "name")?.Attribute(ns + "val")?.Value) ||
                style.Element(ns + "next")?.Attribute(ns + "val")?.Value is { } next && next != id)) return false;
            var basis = style.Element(ns + "basedOn");
            if (basis == null) return true;
            var parent = basis.Attribute(ns + "val")?.Value;
            if (string.IsNullOrEmpty(parent)) return false;
            var found = styles.Elements(ns + "style").Where(node => node.Attribute(ns + "styleId")?.Value == parent).Take(2).ToArray();
            if (found.Length != 1) return false;
            style = found[0];
        }
        return true;
    }

    static bool IsTitle(string? name) => name != null && (name.StartsWith("heading", StringComparison.OrdinalIgnoreCase) ||
        name.Equals("title", StringComparison.OrdinalIgnoreCase) || name.Equals("subtitle", StringComparison.OrdinalIgnoreCase));

    public bool Allows(WordEditTarget target)
    {
        var paragraph = target.Paragraph;
        if (target.ReadOnlyReason != null || !target.AllowsSoftBreaks || paragraph.Parent?.Name != ns + "body" ||
            !OnlyElementsAndIndentation(paragraph) || !paragraph.Attributes().All(attribute => ParagraphAttribute(attribute, ns)) ||
            !ParagraphProperties(paragraph.Element(ns + "pPr"), ns, defaultParagraph)) return false;
        foreach (var run in paragraph.Elements(ns + "r"))
        {
            if (!OnlyElementsAndIndentation(run) || !run.Attributes().All(attribute => RevisionStamp(attribute, ns, "rsidR", "rsidRPr")) ||
                !RunProperties(run.Element(ns + "rPr"), ns)) return false;
        }
        return target.Fragments.All(fragment => fragment.Name != ns + "t" || SafeText(fragment));
    }

    static bool ParagraphAttribute(XAttribute attribute, XNamespace ns) =>
        RevisionStamp(attribute, ns, "rsidR", "rsidP", "rsidRDefault", "rsidRPr") ||
        attribute.Name.NamespaceName == Word2010 && attribute.Name.LocalName is "paraId" or "textId" &&
        IsWordId(attribute.Value);

    static bool RevisionStamp(XAttribute attribute, XNamespace ns, params string[] names) => attribute.IsNamespaceDeclaration ||
        attribute.Name.Namespace == ns && names.Contains(attribute.Name.LocalName) && IsWordId(attribute.Value);

    static bool IsWordId(string value) => value.Length == 8 && value.All(Uri.IsHexDigit);

    static bool SafeText(XElement text)
    {
        var xmlSpace = text.Attribute(XNamespace.Xml + "space")?.Value;
        var value = text.Value;
        return (xmlSpace is null or "default" or "preserve") && text.Nodes().All(node => node.GetType() == typeof(XText)) &&
            text.Attributes().All(attribute =>
            attribute.IsNamespaceDeclaration || attribute.Name == XNamespace.Xml + "space") &&
            (xmlSpace == "preserve" || value.Length == 0 || !char.IsWhiteSpace(value[0]) && !char.IsWhiteSpace(value[^1]));
    }

    static bool OnlyElementsAndIndentation(XElement item) => item.Nodes().All(node => node is XElement ||
        node is XText text && node is not XCData && text.Value.All(c => c is ' ' or '\t' or '\r' or '\n'));

    static bool Properties(XElement? item, Func<XElement, bool> safe)
    {
        if (item == null) return true;
        var seen = new HashSet<XName>();
        return item.Attributes().All(attribute => attribute.IsNamespaceDeclaration) && OnlyElementsAndIndentation(item) &&
            item.Elements().All(property => seen.Add(property.Name) && safe(property));
    }

    static bool ParagraphProperties(XElement? item, XNamespace ns, string? normal) => Properties(item, property =>
        property.Name.Namespace == ns && (property.Name.LocalName switch
        {
            "pStyle" => normal != null && property.Attribute(ns + "val")?.Value == normal && Leaf(property, ns, "val"),
            "jc" or "widowControl" or "contextualSpacing" => Leaf(property, ns, "val"),
            "spacing" => Leaf(property, ns, "before", "after", "line", "lineRule", "beforeLines", "afterLines", "beforeAutospacing", "afterAutospacing"),
            "ind" => Leaf(property, ns, "start", "end", "left", "right", "firstLine", "hanging", "startChars", "endChars", "leftChars",
                "rightChars", "firstLineChars", "hangingChars"),
            "rPr" => RunProperties(property, ns),
            _ => false,
        }));

    static bool RunProperties(XElement? item, XNamespace ns) => Properties(item, property => property.Name.Namespace == ns &&
        (property.Name.LocalName switch
        {
            "b" or "bCs" or "i" or "iCs" or "sz" or "szCs" or "strike" or "dstrike" or "vertAlign" or "highlight" or
                "caps" or "smallCaps" or "rtl" or "cs" or "kern" or "position" or "spacing" or "w" => Leaf(property, ns, "val"),
            "color" => Leaf(property, ns, "val", "themeColor", "themeTint", "themeShade"),
            "u" => Leaf(property, ns, "val", "color", "themeColor", "themeTint", "themeShade"),
            "lang" => Leaf(property, ns, "val", "eastAsia", "bidi"),
            "rFonts" => Leaf(property, ns, "ascii", "hAnsi", "eastAsia", "cs", "asciiTheme", "hAnsiTheme", "eastAsiaTheme", "csTheme", "cstheme", "hint"),
            _ => false,
        }));

    static bool Leaf(XElement item, XNamespace ns, params string[] attributes) => !item.Nodes().Any() &&
        item.Attributes().All(attribute => attribute.IsNamespaceDeclaration ||
            attribute.Name.Namespace == ns && attributes.Contains(attribute.Name.LocalName));

    public static bool HasInnerBoundary(string text) => text.Length > 1 &&
        StringInfo.GetNextTextElementLength(text.AsSpan()) < text.Length;

    public static bool IsInnerBoundary(string text, int offset)
    {
        if (offset <= 0 || offset >= text.Length) return false;
        var at = 0;
        while (at < offset) at += StringInfo.GetNextTextElementLength(text.AsSpan(at));
        return at == offset;
    }
}
