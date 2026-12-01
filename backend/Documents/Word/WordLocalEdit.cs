using System.Globalization;
using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Word;

sealed record WordTextEdit(string Address, string Value, int? Start = null, int? End = null)
{
    public const int TextLimit = 32767;

    public static void ValidateValue(string value, bool allowSoftBreaks = false)
    {
        Require(value.Length <= TextLimit, "单次 Word 文本编辑最多 32,767 字符。", 413);
        if (allowSoftBreaks)
            Require(value.IndexOfAny(['\r', '\t']) < 0, "请输入段落文字或用换行符表示软换行。制表符暂不可编辑。");
        else Require(WordLocalEdit.SingleLine(value), "请输入单段文字。段内换行与制表符暂不可编辑。");
        try { XmlConvert.VerifyXmlChars(value); }
        catch (XmlException) { throw new ApiException("编辑内容包含 Word 无法保存的字符。"); }
    }
}

sealed record WordMutation(OfficePartEdit Part, string Address, string ExpectedText, WordParagraphInsertion? Insertion = null,
    string? ExpectedLeft = null)
{
    public void Validate(OpenXmlPackage package)
    {
        var actual = package.DocumentForEdit(Part.Path, "document");
        Require(XNode.DeepEquals(actual, Part.Document), "无法验证 Word 工作副本的 XML 修改。", 422);
        var targets = WordLocalEdit.Targets(package, actual);
        var target = targets.RequireEditable(Address);
        Require(target.Value == ExpectedText, "无法验证 Word 工作副本的文本修改。", 422);
        if (Insertion is { SplitOffset: not null } split)
        {
            var left = targets.RequireEditable(split.SourceAfter);
            Require(left.Value == ExpectedLeft && left.Paragraph.ElementsAfterSelf().FirstOrDefault() == target.Paragraph,
                "无法验证拆分后的相邻 Word 段落。", 422);
        }
        else if (Insertion is { } insertion)
        {
            Require(!target.Paragraph.HasAttributes && !target.Paragraph.Nodes().Any(), "无法验证新增的空段落。", 422);
            targets.RequireEditable(insertion.SourceAfter);
        }
    }
}

static class WordLocalEdit
{
    public static bool SingleLine(string value) => value.IndexOfAny(['\n', '\r', '\t']) < 0;

    public static WordEditTargets Targets(OpenXmlPackage package, XDocument document, bool includeInsertionOptions = false)
    {
        var root = document.Root!;
        var body = root.Element(root.Name.Namespace + "body");
        Require(body != null, "Word 文件缺少正文。", 422);
        return new(package, body, offerEdits: true, includeInsertionOptions);
    }

    public static OfficePartEdit Apply(OpenXmlPackage package, OfficeEditRequest edit)
    {
        Require(edit.Paragraph is >= 0 && edit.Sheet == null && edit.Address == null, "Word 段落编辑目标无效。");
        WordTextEdit.ValidateValue(edit.Value);
        var document = package.DocumentForEdit(package.MainPart, "document");
        var target = Targets(package, document).RequireEditable($"p/{edit.Paragraph.Value}");
        Require(target.LegacyIndex != null, "这个段落目前只能预览。", 409);
        SetText(target.Fragments[0], edit.Value);
        return new(package.MainPart, document);
    }

    public static WordMutation? Apply(OpenXmlPackage package, WordTextEdit edit)
    {
        var document = package.DocumentForEdit(package.MainPart, "document");
        var target = Targets(package, document).RequireEditable(edit.Address);
        Require(target.AllowsSoftBreaks || !edit.Value.Contains('\n'), "此段落包含分页或分节标记，不能插入软换行。", 409);
        var original = target.Value;
        int start, end;
        string replacement;
        if (edit.Start is int from && edit.End is int to)
        {
            Require(from <= to && to <= original.Length && IsBoundary(original, from) && IsBoundary(original, to),
                "Word 文本选区无效。");
            (start, end, replacement) = (from, to, edit.Value);
        }
        else
        {
            (start, end, replacement) = ChangedRange(original, edit.Value);
        }

        Require(original.Length - (end - start) + replacement.Length <= Math.Max(WordTextEdit.TextLimit, original.Length),
            "Word 段落文本超过当前编辑上限。", 413);
        if (original.AsSpan(start, end - start).SequenceEqual(replacement)) return null;
        var expected = string.Concat(original.AsSpan(0, start), replacement, original.AsSpan(end));

        if (target.Fragments.Length == 0)
        {
            var ns = target.Paragraph.Name.Namespace;
            var run = target.Paragraph.Element(ns + "r");
            if (run == null) target.Paragraph.Add(new XElement(ns + "r", InlineContent(ns, replacement)));
            else run.Add(InlineContent(ns, replacement));
        }
        else
        {
            ReplaceRange(target.Fragments, start, end, replacement);
        }
        return new(new(package.MainPart, document), edit.Address, expected);
    }

    public static WordMutation InsertParagraph(OpenXmlPackage package, WordParagraphInsertRequest request)
    {
        var document = package.DocumentForEdit(package.MainPart, "document");
        var anchor = Targets(package, document).RequireInsertion(request);
        var insertion = new WordParagraphInsertion(int.Parse(anchor.Address.AsSpan(2), CultureInfo.InvariantCulture), request.Before);
        var blank = new XElement(anchor.Paragraph.Name);
        if (request.Before) anchor.Paragraph.AddBeforeSelf(blank);
        else anchor.Paragraph.AddAfterSelf(blank);
        return new(new(package.MainPart, document), insertion.Inserted, "", insertion);
    }

    public static WordMutation SplitParagraph(OpenXmlPackage package, WordParagraphSplitRequest request)
    {
        var document = package.DocumentForEdit(package.MainPart, "document");
        var (target, text) = Targets(package, document, includeInsertionOptions: true).RequireSplit(request);
        var anchor = target.Paragraph;
        var ns = anchor.Name.Namespace;
        var continuation = new XElement(anchor.Name);
        if (anchor.Element(ns + "pPr") is { } properties) continuation.Add(new XElement(properties));

        var remaining = request.Offset;
        foreach (var run in anchor.Elements(ns + "r").ToArray())
        {
            if (remaining == 0)
            {
                run.Remove();
                continuation.Add(run);
                continue;
            }

            var fragments = run.Elements().Where(element => element.Name != ns + "rPr").ToArray();
            var length = fragments.Sum(fragment => WordEditTarget.FragmentText(fragment).Length);
            if (remaining >= length)
            {
                remaining -= length;
                continue;
            }

            // Only this run crosses the caret; everything after it is moved as intact XML.
            var right = new XElement(run.Name, run.Attributes());
            if (run.Element(ns + "rPr") is { } format) right.Add(new XElement(format));
            foreach (var fragment in fragments)
            {
                if (remaining == 0)
                {
                    fragment.Remove();
                    right.Add(fragment);
                    continue;
                }

                var value = WordEditTarget.FragmentText(fragment);
                if (remaining < value.Length)
                {
                    var suffix = new XElement(fragment.Name, fragment.Attributes());
                    SetText(suffix, value[remaining..]);
                    SetText(fragment, value[..remaining]);
                    right.Add(suffix);
                    remaining = 0;
                }
                else remaining -= value.Length;
            }
            continuation.Add(right);
        }

        anchor.AddAfterSelf(continuation);
        var insertion = new WordParagraphInsertion(int.Parse(target.Address.AsSpan(2), CultureInfo.InvariantCulture),
            Before: false, SplitOffset: request.Offset);
        return new(new(package.MainPart, document), insertion.Inserted, text[request.Offset..], insertion, text[..request.Offset]);
    }

    static (int Start, int End, string Replacement) ChangedRange(string original, string updated)
    {
        var start = 0;
        var end = original.Length;
        var newEnd = updated.Length;
        while (start < end && start < newEnd && original[start] == updated[start]) start++;
        if (!IsBoundary(original, start) || !IsBoundary(updated, start)) start--;
        while (end > start && newEnd > start && original[end - 1] == updated[newEnd - 1])
        {
            end--;
            newEnd--;
        }
        if (!IsBoundary(original, end) || !IsBoundary(updated, newEnd))
        {
            end++;
            newEnd++;
        }
        return (start, end, updated[start..newEnd]);
    }

    static bool IsBoundary(string value, int offset) =>
        offset == 0 || offset == value.Length || offset > 0 && offset < value.Length && !char.IsLowSurrogate(value[offset]);

    static void ReplaceRange(XElement[] fragments, int start, int end, string replacement)
    {
        var offset = 0;
        var insert = true;
        foreach (var fragment in fragments)
        {
            var value = WordEditTarget.FragmentText(fragment);
            var next = offset + value.Length;
            var remove = next > start && offset < end && value.Length > 0;
            // At a boundary, insertion uses the left fragment. Replacement uses the first fragment it touches.
            var place = insert && (start == end ? next >= start : remove);
            if (remove || place)
            {
                var from = Math.Clamp(start - offset, 0, value.Length);
                var to = Math.Clamp(end - offset, 0, value.Length);
                EditFragment(fragment, value, from, to, place ? replacement : "");
                insert &= !place;
            }
            offset = next;
        }
    }

    static void EditFragment(XElement fragment, string value, int from, int to, string replacement)
    {
        var ns = fragment.Name.Namespace;
        if (fragment.Name == ns + "br")
        {
            var content = InlineContent(ns, replacement);
            if (from != to) fragment.ReplaceWith(content);
            else if (from == 0) fragment.AddBeforeSelf(content);
            else fragment.AddAfterSelf(content);
            return;
        }

        var updated = string.Concat(value.AsSpan(0, from), replacement, value.AsSpan(to));
        var firstBreak = updated.IndexOf('\n');
        if (firstBreak < 0) { SetText(fragment, updated); return; }
        SetText(fragment, updated[..firstBreak]);
        fragment.AddAfterSelf(InlineContent(ns, updated[firstBreak..], fragment));
    }

    static IEnumerable<XElement> InlineContent(XNamespace ns, string value, XElement? textSource = null)
    {
        var lines = value.Split('\n');
        for (var index = 0; index < lines.Length; index++)
        {
            if (index > 0) yield return new XElement(ns + "br");
            if (lines[index].Length == 0) continue;
            var text = new XElement(ns + "t", textSource?.Attributes());
            SetText(text, lines[index]);
            yield return text;
        }
    }

    static void SetText(XElement node, string value)
    {
        OfficePartEdit.ReplaceText(node, value);
        if (value.Length > 0 && (char.IsWhiteSpace(value[0]) || char.IsWhiteSpace(value[^1])))
            node.SetAttributeValue(XNamespace.Xml + "space", "preserve");
    }
}
