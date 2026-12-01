using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Word;

sealed record WordEditTarget(string Address, XElement Paragraph, XElement[] Fragments, bool AllowsSoftBreaks,
    int? LegacyIndex, string? ReadOnlyReason)
{
    public static string FragmentText(XElement fragment) => fragment.Name.LocalName == "br" ? "\n" : fragment.Value;
    public string Value => string.Concat(Fragments.Select(FragmentText));
}

sealed class WordEditTargets
{
    const string Word2010 = "http://schemas.microsoft.com/office/word/2010/wordml";
    static readonly HashSet<string> RevisionMarkup = new(StringComparer.Ordinal)
    {
        "ins", "del", "moveFrom", "moveTo", "delText", "delInstrText", "pPrChange", "rPrChange", "sectPrChange",
        "tblPrChange", "tblGridChange", "tblPrExChange", "trPrChange", "tcPrChange", "cellIns", "cellDel", "cellMerge",
        "numberingChange", "conflictIns", "conflictDel",
    };
    static readonly HashSet<string> RevisionRanges = new(StringComparer.Ordinal)
    {
        "moveFromRange", "moveToRange", "customXmlInsRange", "customXmlDelRange", "customXmlMoveFromRange",
        "customXmlMoveToRange", "customXmlConflictInsertionRange", "customXmlConflictDeletionRange",
    };

    readonly Dictionary<XElement, WordEditTarget> byParagraph = [];
    readonly Dictionary<string, WordEditTarget> byAddress = new(StringComparer.Ordinal);
    readonly Dictionary<XElement, WordParagraphInsertionOptions> insertionOptions = [];
    readonly HashSet<XElement> splitOptions = [];
    readonly string? documentReason;

    public WordEditTargets(OpenXmlPackage package, XElement body, bool offerEdits, bool includeInsertionOptions = false)
    {
        documentReason = offerEdits && !package.Signed ? DocumentReason(package) : "document";
        if (documentReason != null) return;

        var ns = body.Name.Namespace;
        var paths = new Dictionary<XElement, (string Address, int? BodyIndex, bool Revised)>();
        void AddPath(XElement paragraph, string address, int? bodyIndex, bool revised)
        {
            Require(paths.Count < WordPreview.ParagraphLimit, "Word 正文段落超过当前预览上限。", 413);
            paths.Add(paragraph, (address, bodyIndex, revised));
        }
        var paragraphIndex = 0;
        var tableIndex = 0;
        foreach (var block in body.Elements())
        {
            if (block.Name == ns + "p")
            {
                AddPath(block, $"p/{paragraphIndex}", paragraphIndex, false);
                paragraphIndex++;
            }
            else if (block.Name == ns + "tbl")
            {
                var tableAddress = $"t/{tableIndex++}";
                var tableRevised = HasRevision(block.Element(ns + "tblPr"), ns) || HasRevision(block.Element(ns + "tblGrid"), ns);
                var rowIndex = 0;
                foreach (var row in block.Elements(ns + "tr"))
                {
                    var rowAddress = $"{tableAddress}/r/{rowIndex++}";
                    var rowRevised = tableRevised || HasRevision(row.Element(ns + "trPr"), ns) ||
                        HasRevision(row.Element(ns + "tblPrEx"), ns);
                    var cellIndex = 0;
                    foreach (var cell in row.Elements(ns + "tc"))
                    {
                        var cellAddress = $"{rowAddress}/c/{cellIndex++}";
                        var cellRevised = rowRevised || HasRevision(cell.Element(ns + "tcPr"), ns);
                        var cellParagraphIndex = 0;
                        foreach (var paragraph in cell.Elements(ns + "p"))
                            AddPath(paragraph, $"{cellAddress}/p/{cellParagraphIndex++}", null, cellRevised);
                    }
                }
            }
        }

        var fieldDepth = 0;
        var permissionRanges = new HashSet<string>(StringComparer.Ordinal);
        var revisionRanges = new HashSet<(string Range, string Id)>();
        foreach (var item in body.Descendants())
        {
            if (paths.TryGetValue(item, out var path))
            {
                var reason = permissionRanges.Count > 0 ? "protected" : fieldDepth > 0 ? "field" :
                    path.Revised || revisionRanges.Count > 0 ? "revision" : ParagraphReason(item, ns);
                var properties = item.Element(ns + "pPr");
                var allowsSoftBreaks = properties?.Element(ns + "sectPr") == null &&
                    properties?.Element(ns + "pageBreakBefore")?.Enabled() != true;
                var fragments = reason == null ? EditableFragments(item, ns, allowsSoftBreaks) : null;
                if (fragments == null) reason ??= "structure";
                var legacy = reason == null && path.BodyIndex != null && fragments!.Length == 1 && fragments[0].Name == ns + "t" &&
                    item.Elements(ns + "r").Take(2).Count() == 1 ? path.BodyIndex : null;
                var target = new WordEditTarget(path.Address, item, fragments ?? [], allowsSoftBreaks, legacy, reason);
                byParagraph.Add(item, target);
                byAddress.Add(target.Address, target);
                continue;
            }

            if (item.Name.Namespace == ns && (item.Name.LocalName is "fldChar" or "permStart" or "permEnd") &&
                !InsideSeparateStory(item, ns))
            {
                if (item.Name == ns + "fldChar") fieldDepth = FieldDepth(item, ns, fieldDepth);
                else if (item.Name == ns + "permStart") permissionRanges.Add(item.Attribute(ns + "id")?.Value ?? "");
                else permissionRanges.Remove(item.Attribute(ns + "id")?.Value ?? "");
            }
            else if (RevisionRangeOf(item, ns) is { } marker && !InsideSeparateStory(item, ns))
            {
                var key = (marker.Range, item.Attribute(item.Name.Namespace + "id")?.Value ?? item.Attribute(ns + "id")?.Value ?? "");
                if (marker.Begins) revisionRanges.Add(key);
                else revisionRanges.Remove(key);
            }
        }
        if (includeInsertionOptions && byAddress.Count < WordPreview.ParagraphLimit && HasValidBodySections(body))
        {
            var scope = new InsertionScope(ns);
            var splitRules = WordSplitRules.Read(package, ns);
            foreach (var block in body.Elements())
            {
                var before = !scope.Blocked;
                var splitBefore = !scope.SplitBlocked;
                foreach (var node in block.DescendantsAndSelf()) scope.Visit(node);
                var after = !scope.Blocked;
                if (!byParagraph.TryGetValue(block, out var target)) continue;
                if ((before || after) && IsInsertionAnchor(target))
                    insertionOptions.Add(block, new(before, after));
                if (splitBefore && !scope.SplitBlocked && splitRules?.Allows(target) == true) splitOptions.Add(block);
            }
        }
    }

    public WordParagraph Annotate(XElement element, WordParagraph paragraph)
    {
        if (byParagraph.TryGetValue(element, out var target) && target.ReadOnlyReason == null)
        {
            var text = target.Value;
            return paragraph with { EditAddress = target.Address, EditText = text, EditIndex = target.LegacyIndex,
                ParagraphInsertion = insertionOptions.GetValueOrDefault(element),
                CanSplit = splitOptions.Contains(element) && WordSplitRules.HasInnerBoundary(text) ? true : null };
        }
        return paragraph with { ReadOnlyReason = documentReason ?? target?.ReadOnlyReason ?? "structure" };
    }

    public (WordEditTarget Target, string Text) RequireSplit(WordParagraphSplitRequest request)
    {
        var target = RequireEditable(request.Address);
        Require(byAddress.Count < WordPreview.ParagraphLimit, "Word 正文段落超过当前预览上限。", 413);
        var text = target.Value;
        if (!splitOptions.Contains(target.Paragraph) || !WordSplitRules.HasInnerBoundary(text))
            throw new ApiException("此段落暂不支持按光标拆分。", 409, "OFFICE_EDIT_UNSUPPORTED");
        if (!WordSplitRules.IsInnerBoundary(text, request.Offset))
            throw new ApiException("请将光标放在段落内部的字符边界再拆分。", 400, "OFFICE_WORD_SPLIT_OFFSET");
        return (target, text);
    }

    public WordEditTarget RequireEditable(string address)
    {
        if (byAddress.TryGetValue(address, out var target) && target.ReadOnlyReason == null) return target;
        throw new ApiException("这个 Word 段落目前只能预览。", 409, "OFFICE_EDIT_UNSUPPORTED");
    }

    public WordEditTarget RequireInsertion(WordParagraphInsertRequest request)
    {
        var target = RequireEditable(request.Address);
        var anchor = target.Paragraph;
        const string unsupported = "只能在普通正文段落前后插入空段落。";
        if (!IsInsertionAnchor(target) || !HasValidBodySections(anchor.Parent!))
            throw new ApiException(unsupported, 409, "OFFICE_EDIT_UNSUPPORTED");
        if (ScopedInsertionGap(anchor, request.Before))
            throw new ApiException("不能在书签、批注、域或受保护的 Word 范围内插入段落。", 409, "OFFICE_EDIT_UNSUPPORTED");
        Require(byAddress.Count < WordPreview.ParagraphLimit, "Word 正文段落超过当前预览上限。", 413);
        return target;
    }

    static bool IsInsertionAnchor(WordEditTarget target)
    {
        var anchor = target.Paragraph;
        var ns = anchor.Name.Namespace;
        return target.ReadOnlyReason == null && anchor.Parent?.Name == ns + "body" && target.AllowsSoftBreaks &&
            anchor.Element(ns + "pPr")?.Element(ns + "numPr") == null && target.Fragments.All(fragment => fragment.Name == ns + "t");
    }

    static bool HasValidBodySections(XElement body)
    {
        var sections = body.Elements(body.Name.Namespace + "sectPr").Take(2).ToArray();
        return sections.Length == 0 || sections.Length == 1 && sections[0] == body.Elements().Last();
    }

    static bool ScopedInsertionGap(XElement anchor, bool before)
    {
        var previous = anchor.ElementsBeforeSelf();
        if (!before) previous = previous.Append(anchor);
        var scope = new InsertionScope(anchor.Name.Namespace);
        foreach (var node in previous.SelectMany(element => element.DescendantsAndSelf())) scope.Visit(node);
        return scope.Blocked;
    }

    sealed class InsertionScope(XNamespace ns)
    {
        readonly HashSet<(string Kind, string Id)> ranges = [];
        readonly HashSet<string> proofs = new(StringComparer.Ordinal);
        int fields;
        bool duplicate;
        bool ambiguousProof;
        public bool Blocked => duplicate || fields > 0 || ranges.Count > 0;
        public bool SplitBlocked => Blocked || ambiguousProof || proofs.Count > 0;

        public void Visit(XElement node)
        {
            if (node.Name == ns + "fldChar" && !InsideSeparateStory(node, ns)) fields = FieldDepth(node, ns, fields);
            else if (node.Name == ns + "proofErr" && !InsideSeparateStory(node, ns))
            {
                var kind = node.Attribute(ns + "type")?.Value;
                if (kind is "spellStart" or "gramStart") ambiguousProof |= !proofs.Add(kind[..^5]);
                else if (kind is "spellEnd" or "gramEnd") ambiguousProof |= !proofs.Remove(kind[..^3]);
                else ambiguousProof = true;
            }
            else if (InsertionRangeOf(node, ns) is { } marker && !InsideSeparateStory(node, ns))
            {
                var id = node.Attribute(node.Name.Namespace + "id")?.Value ?? node.Attribute(ns + "id")?.Value ?? "";
                if (marker.Begins) duplicate |= !ranges.Add((marker.Range, id));
                else ranges.Remove((marker.Range, id));
            }
        }
    }

    static int FieldDepth(XElement marker, XNamespace ns, int depth) => marker.Attribute(ns + "fldCharType")?.Value switch
    {
        "begin" => depth + 1,
        "separate" => Math.Max(1, depth),
        "end" => Math.Max(0, depth - 1),
        _ => depth,
    };

    static (string Range, bool Begins)? InsertionRangeOf(XElement node, XNamespace ns)
    {
        if (node.Name.Namespace == ns)
        {
            var wordRange = node.Name.LocalName switch
            {
                "bookmarkStart" => ("bookmark", true),
                "bookmarkEnd" => ("bookmark", false),
                "commentRangeStart" => ("comment", true),
                "commentRangeEnd" => ("comment", false),
                "permStart" => ("permission", true),
                "permEnd" => ("permission", false),
                _ => ((string, bool)?)null,
            };
            if (wordRange.HasValue) return wordRange;
        }
        return RevisionRangeOf(node, ns);
    }

    static string? DocumentReason(OpenXmlPackage package)
    {
        var settings = package.PartOfType(package.MainPart, "settings");
        if (settings == null) return null;
        var root = package.RequiredXml(settings, "settings");
        if (root.Child("writeProtection") != null || root.Child("documentProtection") is { } protection &&
            protection.Attr("enforcement") is not (null or "0" or "off" or "false"))
            return "protected";
        return root.Child("trackRevisions")?.Enabled() == true ? "revision" : null;
    }

    static bool InsideSeparateStory(XElement node, XNamespace ns) =>
        node.Ancestors().Any(ancestor => ancestor.Name == ns + "txbxContent");

    static bool HasRevision(XElement? properties, XNamespace ns) =>
        properties?.Descendants().Any(element => IsRevision(element, ns)) == true;

    static bool IsRevisionNamespace(XElement element, XNamespace ns) =>
        element.Name.Namespace == ns || element.Name.NamespaceName == Word2010;

    static bool IsRevision(XElement element, XNamespace ns) =>
        IsRevisionNamespace(element, ns) && RevisionMarkup.Contains(element.Name.LocalName);

    static (string Range, bool Begins)? RevisionRangeOf(XElement element, XNamespace ns)
    {
        if (!IsRevisionNamespace(element, ns)) return null;
        var name = element.Name.LocalName;
        if (name.EndsWith("Start", StringComparison.Ordinal) && RevisionRanges.Contains(name[..^5])) return (name[..^5], true);
        if (name.EndsWith("End", StringComparison.Ordinal) && RevisionRanges.Contains(name[..^3])) return (name[..^3], false);
        return null;
    }

    static string? ParagraphReason(XElement paragraph, XNamespace ns)
    {
        foreach (var element in paragraph.Descendants())
        {
            if (IsRevision(element, ns) || RevisionRangeOf(element, ns) != null) return "revision";
            if (element.Name.Namespace != ns) continue;
            switch (element.Name.LocalName)
            {
                case "fldChar" or "fldSimple" or "instrText": return "field";
                case "hyperlink": return "link";
                case "permStart" or "permEnd" or "sdt": return "protected";
            }
        }
        return null;
    }

    static XElement[]? EditableFragments(XElement paragraph, XNamespace ns, bool allowsSoftBreaks)
    {
        var fragments = new List<XElement>();
        foreach (var run in paragraph.Elements().SkipWhile((child, index) => index == 0 && child.Name == ns + "pPr"))
        {
            if (run.Name != ns + "r") return null;
            foreach (var child in run.Elements().SkipWhile((node, index) => index == 0 && node.Name == ns + "rPr"))
            {
                var text = child.Name == ns + "t" && child.Nodes().All(node => node is XText) && WordLocalEdit.SingleLine(child.Value);
                if (!text && !(allowsSoftBreaks && IsSoftBreak(child, ns))) return null;
                fragments.Add(child);
            }
        }
        return fragments.ToArray();
    }

    static bool IsSoftBreak(XElement node, XNamespace ns) => node.Name == ns + "br" && !node.Nodes().Any() &&
        node.Attributes().All(attribute => attribute.IsNamespaceDeclaration ||
            attribute.Name == ns + "type" && attribute.Value == "textWrapping" ||
            attribute.Name == ns + "clear" && attribute.Value == "none");
}
