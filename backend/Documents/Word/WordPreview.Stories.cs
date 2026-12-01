using System.Globalization;
using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Word;

sealed partial class WordPreview
{
    const string WordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const string StrictWordNamespace = "http://purl.oclc.org/ooxml/wordprocessingml/main";
    const string WordPartType = "application/vnd.openxmlformats-officedocument.wordprocessingml.";
    const string InvalidStory = "部分 Word 页眉或页脚引用无法验证，相关位置留空。";
    const string UnsupportedStory = "页眉或页脚中的域、表格及部分复杂对象未显示。";
    const int StoryPartBytes = 256 * 1024;
    int storyParagraphs;
    int storyRuns;
    int storyItems;
    int storyCharacters;
    int storyImages;
    int storyMediaBytes = 256 * 1024;

    sealed class StoryMedia(string part)
    {
        public string Part { get; } = part;
        public Dictionary<string, string> Images { get; } = new(StringComparer.Ordinal);
        public Dictionary<string, string> UsedImages { get; } = new(StringComparer.Ordinal);
    }

    Dictionary<string, WordStory>? ReadStories(OpenXmlPackage source, XNamespace ns, List<WordSection> sections,
        List<XElement?> properties)
    {
        if (ns.NamespaceName is not (WordNamespace or StrictWordNamespace) || !properties.Any(section =>
            section?.Elements().Any(element => element.Name == ns + "headerReference" || element.Name == ns + "footerReference") == true))
            return null;
        var result = new Dictionary<string, WordStory>(StringComparer.Ordinal);
        var parts = new Dictionary<(string Role, string Part), string?>();
        var relationships = RelationshipsNamespace(ns);
        var (evenOdd, settingsReliable) = EvenAndOddPages(source, ns);
        var priorHeader = new WordStorySlots();
        var priorFooter = new WordStorySlots();
        var ambiguousPages = false;
        var visible = new HashSet<string>(StringComparer.Ordinal);

        string? Resolve(XElement[] references, string role, string slot, string? inherited)
        {
            var matching = references.Where(reference => reference.Attribute(ns + "type")?.Value == slot).Take(2).ToArray();
            if (matching.Length == 0) return inherited;
            if (matching.Length == 1)
            {
                try
                {
                    var name = source.TypedLinkedPart(source.MainPart, matching[0].Attribute(relationships + "id")?.Value, role);
                    if (name != null && source.HasTypedPart(name, WordPartType + role + "+xml"))
                    {
                        var key = (role, name);
                        if (parts.TryGetValue(key, out var cached)) return cached;
                        if (parts.Count >= 48) throw new ApiException("Word 页眉页脚部件超过预览上限。", 413);
                        parts.Add(key, null);
                        var story = ReadStory(source, ns, name, role);
                        if (story != null)
                        {
                            var id = "story-" + result.Count.ToString(CultureInfo.InvariantCulture);
                            result.Add(id, story);
                            return parts[key] = id;
                        }
                    }
                }
                catch (ApiException exception) when (exception.Status == 413) { source.Warnings.Add("部分 Word 页眉或页脚超过预览限额。"); }
                catch (Exception exception) when (BadStoryPart(exception)) { }
            }
            source.Warnings.Add(InvalidStory);
            return null;
        }

        WordStorySlots ReadSlots(XElement? section, string role, WordStorySlots prior)
        {
            var references = section?.Elements(ns + (role + "Reference")).Take(7).ToArray() ?? [];
            if (references.Length == 0) return prior;
            if (references.Length == 7)
            {
                source.Warnings.Add(InvalidStory);
                return new();
            }
            if (references.Any(reference => reference.Attribute(ns + "type")?.Value is not ("default" or "first" or "even")))
            {
                source.Warnings.Add(InvalidStory);
                prior = new();
            }
            return new(Resolve(references, role, "default", prior.Default), Resolve(references, role, "first", prior.First),
                Resolve(references, role, "even", prior.Even));
        }

        for (var index = 0; index < sections.Count; index++)
        {
            var section = properties[index];
            priorHeader = ReadSlots(section, "header", priorHeader);
            priorFooter = ReadSlots(section, "footer", priorFooter);
            var columns = section?.Element(ns + "cols");
            ambiguousPages |= columns.Attr("num").Integer(1) > 1 || columns?.Elements(ns + "col").Skip(1).Any() == true ||
                section?.Element(ns + "pgNumType")?.Attribute(ns + "start") != null ||
                section?.Element(ns + "type")?.Attribute(ns + "val")?.Value is "continuous" or "oddPage" or "evenPage" or "nextColumn";
            var titlePage = StoryFlag(section?.Element(ns + "titlePg"), ns);
            var unreliable = !settingsReliable || ambiguousPages && (titlePage || evenOdd);
            if (unreliable) source.Warnings.Add("Word 分栏、分节方式或页码编号使首页和奇偶页页眉页脚无法准确预览。");
            var margins = section?.Element(ns + "pgMar");
            var maxDistance = sections[index].Layout.Height / 3;
            var header = VisibleSlots(priorHeader, unreliable);
            var footer = VisibleSlots(priorFooter, unreliable);
            foreach (var id in new[] { header?.Default, header?.First, header?.Even, footer?.Default, footer?.First, footer?.Even })
                if (id != null) visible.Add(id);
            sections[index] = sections[index] with { Stories = new(titlePage, evenOdd,
                header, footer,
                Measure(margins?.Attribute(ns + "header")?.Value, 48, 0, maxDistance),
                Measure(margins?.Attribute(ns + "footer")?.Value, 48, 0, maxDistance), unreliable ? false : null) };
        }
        foreach (var id in result.Keys.Where(id => !visible.Contains(id)).ToArray()) result.Remove(id);
        return result.Count != 0 ? result : null;
    }

    static WordStorySlots? VisibleSlots(WordStorySlots slots, bool unreliable)
    {
        if (unreliable) slots = slots with { First = null, Even = null };
        return slots.Default == null && slots.First == null && slots.Even == null ? null : slots;
    }

    static (bool EvenOdd, bool Reliable) EvenAndOddPages(OpenXmlPackage source, XNamespace ns)
    {
        try
        {
            var part = source.TypedPartOfType(source.MainPart, "settings");
            if (part == null && !source.DeclaresTypedRelationship(source.MainPart, "settings")) return (false, true);
            var settings = part != null && source.HasTypedPart(part, WordPartType + "settings+xml") ? source.Xml(part, StoryPartBytes) : null;
            if (settings?.Name == ns + "settings") return (StoryFlag(settings.Element(ns + "evenAndOddHeaders"), ns), true);
        }
        catch (Exception exception) when (BadStoryPart(exception)) { }
        source.Warnings.Add("无法验证 Word 的奇偶页页眉页脚设置。");
        return (false, false);
    }

    static bool StoryFlag(XElement? element, XNamespace ns) => element != null &&
        (element.Attribute(ns + "val")?.Value ?? "true") is "true" or "1" or "on";

    static bool BadStoryPart(Exception error) => error is InvalidDataException or EndOfStreamException or XmlException;

    WordStory? ReadStory(OpenXmlPackage source, XNamespace ns, string name, string role)
    {
        var root = source.Xml(name, StoryPartBytes);
        if (root?.Name != ns + (role == "header" ? "hdr" : "ftr")) return null;
        var blocks = new List<WordBlock>();
        var media = new StoryMedia(name);
        var fields = 0;
        var counts = (storyParagraphs, storyRuns, storyItems, storyCharacters, storyImages, storyMediaBytes);
        var completed = false;
        try
        {
            foreach (var item in root.Elements())
            {
                if (item.Name != ns + "p")
                {
                    source.Warnings.Add(UnsupportedStory);
                    continue;
                }
                Require(++storyParagraphs <= 192, "Word 页眉页脚段落超过预览上限。", 413);
                var clean = StoryParagraph(source, item, ns, ref fields);
                blocks.Add(new(Paragraph: Paragraph(clean, false, out _, media)));
            }
            completed = true;
            return new(blocks, media.Images.Count == 0 ? null : media.Images);
        }
        finally
        {
            if (!completed) (storyParagraphs, storyRuns, storyItems, storyCharacters, storyImages, storyMediaBytes) = counts;
        }
    }

    XElement StoryParagraph(OpenXmlPackage source, XElement item, XNamespace ns, ref int fields)
    {
        var clean = new XElement(ns + "p", item.Element(ns + "pPr"));
        foreach (var child in item.Elements())
        {
            if (child.Name == ns + "pPr" || child.Name == ns + "bookmarkStart" || child.Name == ns + "bookmarkEnd") continue;
            if (child.Name != ns + "r" && child.Name != ns + "hyperlink")
            {
                source.Warnings.Add(UnsupportedStory);
                continue;
            }
            IEnumerable<XElement> runs = child.Name == ns + "r" ? [child] : child.Elements(ns + "r");
            foreach (var run in runs)
            {
                Require(++storyRuns <= 1400, "Word 页眉页脚文本片段超过预览上限。", 413);
                var kept = new XElement(ns + "r", run.Element(ns + "rPr"));
                foreach (var inline in run.Elements())
                {
                    Require(++storyItems <= 5600, "Word 页眉页脚对象超过预览上限。", 413);
                    if (inline.Name == ns + "rPr") continue;
                    if (inline.Name == ns + "fldChar")
                    {
                        fields = inline.Attribute(ns + "fldCharType")?.Value switch
                        {
                            "begin" => fields + 1, "separate" => Math.Max(fields, 1), "end" => Math.Max(fields - 1, 0), _ => fields,
                        };
                    }
                    else if (fields == 0 && SafeStoryInline(inline, ns))
                    {
                        if (inline.Name == ns + "t") Require((storyCharacters += inline.Value.Length) <= 36_000,
                            "Word 页眉页脚文字超过预览上限。", 413);
                        kept.Add(inline);
                        continue;
                    }
                    source.Warnings.Add(UnsupportedStory);
                }
                clean.Add(kept);
            }
        }
        return clean;
    }

    static bool SafeStoryInline(XElement node, XNamespace ns) => node.Name.Namespace == ns && (node.Name.LocalName switch
    {
        "t" => node.Nodes().All(child => child is XText),
        "br" => node.Attribute(ns + "type")?.Value is null or "textWrapping",
        "cr" or "tab" or "noBreakHyphen" => true,
        "drawing" => node.Elements(WordDrawingNamespace(ns) + "inline").Count() == 1 && node.Elements().Count() == 1,
        _ => false,
    });

    static XNamespace RelationshipsNamespace(XNamespace ns) => ns.NamespaceName == StrictWordNamespace ?
        "http://purl.oclc.org/ooxml/officeDocument/relationships" : "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

    static XNamespace WordDrawingNamespace(XNamespace ns) => ns.NamespaceName == StrictWordNamespace ?
        "http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing" : "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";

    static string? StoryImagePart(OpenXmlPackage source, XElement drawing, string part)
    {
        var ns = drawing.Name.Namespace;
        XNamespace drawingml = ns.NamespaceName == StrictWordNamespace ? "http://purl.oclc.org/ooxml/drawingml/main" :
            "http://schemas.openxmlformats.org/drawingml/2006/main";
        var references = drawing.Descendants(drawingml + "blip").Take(2).ToArray();
        if (references.Length != 1) return null;
        try { return source.TypedLinkedPart(part, references[0].Attribute(RelationshipsNamespace(ns) + "embed")?.Value, "image"); }
        catch (Exception exception) when (BadStoryPart(exception)) { return null; }
    }

    string? ReadStoryImage(OpenXmlPackage source, string target, out int bytes)
    {
        bytes = 0;
        if (storyImages >= 8) return null;
        try
        {
            var value = source.Image(target, Math.Min(storyMediaBytes, 128 * 1024), out bytes);
            if (value != null)
            {
                storyImages++;
                storyMediaBytes -= bytes;
            }
            return value;
        }
        catch (Exception exception) when (BadStoryPart(exception)) { return null; }
    }
}
