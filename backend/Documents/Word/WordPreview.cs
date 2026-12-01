using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Word;

sealed record WordDocument(string Kind, List<WordSection> Sections, Dictionary<string, string> Images, IEnumerable<string> Warnings,
    Dictionary<string, WordStory>? Stories = null)
{
    [System.Text.Json.Serialization.JsonIgnore]
    public string[] BodyWarnings { get; init; } = [];
}
sealed record WordSection(PageLayout Layout, List<WordBlock> Blocks, WordSectionStories? Stories = null);
sealed record WordStory(List<WordBlock> Blocks, Dictionary<string, string>? Images = null);
sealed record WordStorySlots(string? Default = null, string? First = null, string? Even = null);
sealed record WordSectionStories(bool TitlePage, bool EvenAndOddPages, WordStorySlots? Header, WordStorySlots? Footer,
    double HeaderDistance, double FooterDistance, bool? PageVariantsReliable = null);
sealed record PageLayout(double Width, double Height, double Top, double Right, double Bottom, double Left);
sealed record WordBlock(WordParagraph? Paragraph = null, WordTable? Table = null, string? PageBreak = null);
sealed record WordParagraphInsertionOptions(bool Before, bool After);
sealed record WordParagraph(List<WordRun> Runs, int Heading, string? Align, double Before, double After, double Left,
    double Right, double FirstLine, double? LineHeight, bool FixedLineHeight, bool KeepNext, double FontSize, int? EditIndex = null,
    string? EditAddress = null, string? EditText = null, string? ReadOnlyReason = null,
    WordParagraphInsertionOptions? ParagraphInsertion = null, bool? CanSplit = null);
sealed record WordRun(string? Text = null, RunStyle? Style = null, string? Image = null, double? Width = null,
    double? Height = null, string? Alt = null, bool LineBreak = false, bool PageBreak = false);
sealed record RunStyle(string? Font, double FontSize, bool Bold, bool Italic, bool Underline, bool Strike, string? Color);
sealed record WordTable(double[] Columns, List<WordRow> Rows, double? Width, double? Percentage, string? Align);
sealed record WordRow(List<WordCell> Cells);
sealed record WordCell(int Span, string? Fill, List<WordParagraph> Paragraphs);

sealed partial class WordPreview(OpenXmlPackage package, bool offerEdits)
{
    public const int ParagraphLimit = 3000;
    readonly Dictionary<string, XElement> styles = new(StringComparer.Ordinal);
    readonly Dictionary<string, string> images = new(StringComparer.Ordinal);
    readonly Dictionary<string, string> usedImages = new(StringComparer.Ordinal);
    XElement? defaults;
    string? defaultParagraph;
    string? defaultCharacter;
    int paragraphs;
    int runs;
    int tableCells;
    int items;
    int characters;
    long mediaLimit = 12 * 1024 * 1024;

    public WordDocument Read()
    {
        var document = package.DocumentForEdit(package.MainPart, "document").Root!;
        var stylePart = package.PartOfType(package.MainPart, "styles");
        var root = stylePart == null ? null : package.Xml(stylePart);
        defaults = root.Child("docDefaults");
        foreach (var style in root.Children("style"))
        {
            if (style.Attr("styleId") is not { } id) continue;
            styles.TryAdd(id, style);
            if (style.Attr("default") is not ("1" or "true" or "on")) continue;
            if (style.Attr("type") == "paragraph") defaultParagraph = id;
            if (style.Attr("type") == "character") defaultCharacter = id;
        }
        var body = document.Element(document.Name.Namespace + "body");
        Require(body != null, "Word 文件缺少正文。", 422);
        var blocks = new List<WordBlock>();
        var sections = new List<WordSection>();
        var sectionProperties = new List<XElement?>();
        void AddSection(XElement? properties)
        {
            sections.Add(Section(properties, blocks));
            sectionProperties.Add(properties);
        }
        var targets = new WordEditTargets(package, body, offerEdits, includeInsertionOptions: true);
        foreach (var item in body.Elements())
        {
            switch (item.Name.LocalName)
            {
                case "p":
                    AppendParagraph(item, blocks, targets);
                    if (item.Child("pPr").Child("sectPr") is { } end)
                    {
                        AddSection(end);
                        blocks = [];
                    }
                    break;
                case "tbl":
                    blocks.Add(new(Table: Table(item, targets)));
                    break;
                case "sectPr":
                    AddSection(item);
                    blocks = [];
                    break;
                default:
                    package.Warnings.Add("部分 Word 正文对象未显示。");
                    break;
            }
        }
        if (blocks.Count > 0 || sections.Count == 0) AddSection(null);
        var bodyWarnings = package.Warnings.ToArray();
        var stories = ReadStories(package, document.Name.Namespace, sections, sectionProperties);
        return new("word", sections, images, package.Warnings, stories) { BodyWarnings = bodyWarnings };
    }

    WordSection Section(XElement? section, List<WordBlock> blocks)
    {
        var size = section.Child("pgSz");
        var margins = section.Child("pgMar");
        var width = Measure(size.Attr("w"), 816, 192, 2400);
        var height = Measure(size.Attr("h"), 1056, 192, 3200);
        var layout = new PageLayout(width, height,
            Measure(margins.Attr("top"), 96, 0, height / 3), Measure(margins.Attr("right"), 96, 0, width / 3),
            Measure(margins.Attr("bottom"), 96, 0, height / 3), Measure(margins.Attr("left"), 96, 0, width / 3));
        if (section.Child("cols").Attr("num").Integer(1) > 1)
            package.Warnings.Add("分栏按单栏显示。");
        if (section.Child("type").Attr("val") is "continuous" or "evenPage" or "oddPage")
            package.Warnings.Add("连续分节与奇偶页分节按下一页处理。");
        return new(layout, blocks);
    }

    void AppendParagraph(XElement element, List<WordBlock> blocks, WordEditTargets targets)
    {
        var paragraph = targets.Annotate(element, Paragraph(element, true, out var breakBefore));
        if (breakBefore) blocks.Add(new(PageBreak: "before"));
        var start = 0;
        for (var index = 0; index < paragraph.Runs.Count; index++)
        {
            if (!paragraph.Runs[index].PageBreak) continue;
            if (index > start) blocks.Add(new(Paragraph: paragraph with { Runs = paragraph.Runs.GetRange(start, index - start), After = 0, KeepNext = false }));
            blocks.Add(new(PageBreak: "explicit"));
            paragraph = paragraph with { Before = 0, FirstLine = 0 };
            start = index + 1;
        }
        if (start == 0 || start < paragraph.Runs.Count)
            blocks.Add(new(Paragraph: start == 0 ? paragraph : paragraph with { Runs = paragraph.Runs.GetRange(start, paragraph.Runs.Count - start) }));
    }

    WordParagraph Paragraph(XElement node, bool usePageBreaks, out bool breakBefore, StoryMedia? story = null)
    {
        if (story == null) Require(++paragraphs <= ParagraphLimit, "Word 正文段落超过当前预览上限。", 413);
        var properties = node.Child("pPr");
        var style = properties.Child("pStyle").Attr("val") ?? defaultParagraph;
        var chain = StyleChain(style);
        var p = new[] { defaults.Child("pPrDefault").Child("pPr") }.Concat(chain.Select(e => e.Child("pPr"))).Append(properties).ToArray();
        var r = new[] { defaults.Child("rPrDefault").Child("rPr") }.Concat(chain.Select(e => e.Child("rPr"))).ToArray();
        var heading = Property(p, "outlineLvl").Attr("val").Integer(9);
        if (heading == 9 && style is { Length: 8 } && style.StartsWith("Heading", StringComparison.OrdinalIgnoreCase))
            heading = style[^1].ToString().Integer(10) - 1;
        var indent = Value(p, "ind", "start") ?? Value(p, "ind", "left");
        var right = Value(p, "ind", "end") ?? Value(p, "ind", "right");
        var first = Value(p, "ind", "firstLine");
        var hanging = Value(p, "ind", "hanging");
        var rule = Value(p, "spacing", "lineRule");
        var line = Value(p, "spacing", "line").Number();
        var align = Property(p, "jc").Attr("val") switch
        {
            "center" => "center", "right" or "end" => "right", "both" or "distribute" => "justify", _ => null,
        };
        breakBefore = usePageBreaks && Property(p, "pageBreakBefore")?.Enabled() == true;
        if (Property(p, "numPr") != null) package.Warnings.Add("列表编号暂未显示。");
        var output = new List<WordRun>();
        foreach (var run in node.Elements().SelectMany(e => e.Name.LocalName == "r" ? [e] :
            e.Name.LocalName is "hyperlink" or "smartTag" or "ins" or "fldSimple" ? e.Children("r") : []))
        {
            if (story == null) Require(++runs <= 30000, "Word 文本片段超过当前预览上限。", 413);
            var local = run.Child("rPr");
            var format = RunFormat(r.Concat(StyleChain(local.Child("rStyle").Attr("val") ?? defaultCharacter)
                .Select(e => e.Child("rPr"))).Append(local).ToArray());
            foreach (var child in run.Elements())
            {
                if (story == null) Require(++items <= 120000, "Word 正文对象超过当前预览上限。", 413);
                switch (child.Name.LocalName)
                {
                    case "t":
                        if (story == null) Require((characters += child.Value.Length) <= 1_000_000, "Word 文本超过当前预览上限。", 413);
                        output.Add(new(Text: child.Value, Style: format));
                        break;
                    case "tab": output.Add(new(Text: "\t", Style: format)); break;
                    case "noBreakHyphen": output.Add(new(Text: "\u2011", Style: format)); break;
                    case "br" when child.Attr("type") == "page" && usePageBreaks: output.Add(new(PageBreak: true)); break;
                    case "br" or "cr": output.Add(new(LineBreak: true)); break;
                    case "drawing" or "pict": output.Add(ReadImage(child, story)); break;
                    case "AlternateContent":
                        var picture = child.Children("Choice").Select(choice => choice.Child("drawing"))
                            .FirstOrDefault(drawing => drawing.DescendantsNamed("blip").Any()) ?? child.Child("Fallback").Child("pict");
                        if (picture != null) output.Add(ReadImage(picture));
                        else package.Warnings.Add("部分 Word 图形未显示。");
                        break;
                }
            }
        }
        return new(output, heading is >= 0 and < 6 ? heading + 1 : 0, align,
            Measure(Value(p, "spacing", "before"), 0, 0, 240), Measure(Value(p, "spacing", "after"), 0, 0, 240),
            Measure(indent, 0, -240, 480), Measure(right, 0, -240, 480),
            hanging == null ? Measure(first, 0, -240, 480) : -Measure(hanging, 0, -240, 480),
            line == null ? null : rule is "exact" or "atLeast" ? Math.Clamp(line.Value / 15, 1, 240) : Math.Clamp(line.Value / 240, .5, 8),
            rule is "exact" or "atLeast",
            usePageBreaks && Property(p, "keepNext")?.Enabled() == true, RunFormat(r).FontSize);
    }

    RunStyle RunFormat(XElement?[] properties)
    {
        var font = Value(properties, "rFonts", "eastAsia") ?? Value(properties, "rFonts", "ascii") ??
            Value(properties, "rFonts", "hAnsi");
        return new(font is { Length: <= 64 } && font.All(c => char.IsLetterOrDigit(c) || c is ' ' or '-' or '_') ? font : null,
            Math.Clamp((Value(properties, "sz", "val").Number() ?? 22) * 2 / 3, 5, 96),
            Property(properties, "b")?.Enabled() == true, Property(properties, "i")?.Enabled() == true,
            Property(properties, "u") is { } underline && underline.Attr("val") != "none",
            Property(properties, "strike")?.Enabled() == true, XmlValues.Hex(Value(properties, "color", "val")));
    }

    XElement[] StyleChain(string? id)
    {
        var result = new List<XElement>();
        while (id != null && styles.TryGetValue(id, out var style) && result.Count < 16 && !result.Contains(style))
        {
            result.Add(style);
            id = style.Child("basedOn").Attr("val");
        }
        result.Reverse();
        return result.ToArray();
    }

    WordRun ReadImage(XElement drawing, StoryMedia? story = null)
    {
        string? target;
        if (story == null)
        {
            var data = drawing.Descendants().FirstOrDefault(e => e.Name.LocalName is "blip" or "imagedata");
            var id = data.Attr("embed") ?? data.Attr("id");
            target = package.LinkedPart(package.MainPart, id);
        }
        else target = StoryImagePart(package, drawing, story.Part);
        if (target == null)
        {
            package.Warnings.Add("链接图片或无法定位的图片未显示。");
            return new(Text: "[图片未显示]");
        }
        var imageKeys = story?.UsedImages ?? usedImages;
        var imageValues = story?.Images ?? images;
        if (!imageKeys.TryGetValue(target, out var key))
        {
            var bytes = 0;
            var image = story == null ? package.Image(target, mediaLimit, out bytes) : ReadStoryImage(package, target, out bytes);
            if (image == null)
            {
                package.Warnings.Add("部分图片超出预览限额或格式范围。");
                return new(Text: "[图片未显示]");
            }
            key = imageValues.Count.ToString(System.Globalization.CultureInfo.InvariantCulture);
            imageValues.Add(key, image);
            imageKeys.Add(target, key);
            if (story == null) mediaLimit -= bytes;
        }
        var extent = drawing.DescendantsNamed("extent").FirstOrDefault();
        var docPr = drawing.DescendantsNamed("docPr").FirstOrDefault();
        if (drawing.DescendantsNamed("anchor").Any()) package.Warnings.Add("浮动图片按行内图片显示。");
        var width = extent.Attr("cx").Number();
        var height = extent.Attr("cy").Number();
        return new(Image: key, Width: width == null ? null : Math.Clamp(width.Value / 9525, 1, 2000),
            Height: height == null ? null : Math.Clamp(height.Value / 9525, 1, 2000), Alt: docPr.Attr("descr") ?? "文档图片");
    }

    WordTable Table(XElement element, WordEditTargets targets)
    {
        var columns = element.Child("tblGrid").Children("gridCol").Select(col => Measure(col.Attr("w"), 0, 0, 2000)).ToArray();
        var rows = new List<WordRow>();
        foreach (var row in element.Children("tr"))
        {
            Require(rows.Count < 1500, "Word 表格行数超过当前预览上限。", 413);
            var cells = new List<WordCell>();
            foreach (var cell in row.Children("tc"))
            {
                Require(++tableCells <= 12000, "Word 表格单元格超过当前预览上限。", 413);
                var props = cell.Child("tcPr");
                if (props.Child("vMerge") != null || cell.Child("tbl") != null)
                    package.Warnings.Add("Word 表格中的纵向合并或嵌套表格按基础布局显示。");
                var content = cell.Children("p").Select(p => targets.Annotate(p, Paragraph(p, false, out _))).ToList();
                Require(cells.Count < 100, "Word 表格列数超过当前预览上限。", 413);
                cells.Add(new(Math.Clamp(props.Child("gridSpan").Attr("val").Integer(1), 1, 100),
                    XmlValues.Hex(props.Child("shd").Attr("fill")), content));
            }
            rows.Add(new(cells));
        }
        var properties = element.Child("tblPr");
        var width = properties.Child("tblW");
        var quantity = width.Attr("w").Number();
        var unit = width.Attr("type");
        var align = properties.Child("jc").Attr("val") switch
        {
            "center" => "center", "end" or "right" => "right", _ => null,
        };
        return new(columns, rows, unit == "dxa" && quantity > 0 ? Math.Min(quantity.Value / 15, 2400) : null,
            unit == "pct" && quantity > 0 ? Math.Min(quantity.Value / 50, 100) : null, align);
    }

    static XElement? Property(XElement?[] items, string name) => items.Select(p => p.Child(name)).LastOrDefault(p => p != null);

    static string? Value(XElement?[] items, string element, string attribute) =>
        items.Select(p => p.Child(element).Attr(attribute)).LastOrDefault(value => value != null);

    static double Measure(string? twips, double fallback, double min, double max) =>
        Math.Clamp(twips.Number() is double value ? value / 15 : fallback, min, max);
}
