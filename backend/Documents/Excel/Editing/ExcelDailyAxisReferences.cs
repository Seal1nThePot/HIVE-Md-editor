using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    readonly record struct ReferenceOffsets(int First, int Last)
    {
        public bool IsEmpty => First == 0 && Last == 0;
    }

    static void PlanOrderReferenceChanges(XElement book, XElement[] declarations, IReadOnlyDictionary<string, XDocument> sheets,
        string target, AxisPermutation permutation, List<Action> edits)
    {
        foreach (var (owner, document) in sheets)
        {
            var worksheet = document.Root;
            Require(worksheet is not null && worksheet.Name.LocalName == "worksheet",
                "工作簿含有不支持的工作表部件，无法安全移动行列。", 409);
            var ns = worksheet.Name.Namespace;
            if (Element(worksheet, "extLst") is { } extensions)
            {
                Require(!extensions.Descendants().Any(node => node.Name.LocalName is "f" or "formula" or "formula1" or "formula2"),
                    "工作簿含有扩展公式，无法安全移动行列。", 409);
            }
            if (Element(worksheet, "sheetData") is { } data)
            {
                foreach (var cell in data.Elements(ns + "row").Elements(ns + "c"))
                {
                    var formula = Element(cell, "f");
                    if (formula is null || formula.Value.Length == 0) continue;
                    var special = IsSpecialFormula(formula);
                    var offsets = new ReferenceOffsets();
                    if (special && formula.Attribute("ref") is { } scope)
                    {
                        var scopeRanges = ReadRangeList(scope.Value);
                        Point? anchor = TryAddress(cell.Attribute("r")?.Value ?? "", out var point) ? point : null;
                        offsets = ScopeOffsets(scopeRanges, permutation, anchor);
                    }

                    var rewritten = RewriteAxisReferences(formula.Value, owner, target, permutation, offsets);
                    if (rewritten == formula.Value) continue;
                    Require(!special, "移动会改动共享公式、数组公式或其他特殊公式的引用。", 409);
                    edits.Add(() => RefreshFormula(cell, formula, rewritten));
                }
            }

            foreach (var formula in worksheet.Descendants().Where(node => node.Name.Namespace == ns &&
                node.Name.LocalName is "formula" or "formula1" or "formula2"))
            {
                var offsets = AuxiliaryOffsets(formula, permutation);
                var rewritten = RewriteAxisReferences(formula.Value, owner, target, permutation, offsets);
                if (rewritten != formula.Value) edits.Add(() => formula.Value = rewritten);
            }
            foreach (var threshold in worksheet.Descendants(ns + "cfvo")
                .Where(node => node.Attribute("type")?.Value == "formula").Attributes("val"))
            {
                var offsets = AuxiliaryOffsets(threshold.Parent!, permutation);
                var rewritten = RewriteAxisReferences(threshold.Value, owner, target, permutation, offsets);
                if (rewritten != threshold.Value) edits.Add(() => threshold.Value = rewritten);
            }
            foreach (var location in worksheet.Descendants(ns + "hyperlink").Attributes("location"))
            {
                var prefix = location.Value.StartsWith('#') ? "#" : "";
                var rewritten = prefix + RewriteAxisReferences(location.Value[prefix.Length..], owner, target, permutation);
                if (rewritten != location.Value) edits.Add(() => location.Value = rewritten);
            }
        }

        foreach (var name in Element(book, "definedNames")?.Elements(book.Name.Namespace + "definedName") ?? [])
        {
            var scope = name.Attribute("localSheetId");
            var index = scope?.Value.Integer(-1) ?? -1;
            Require(scope is null || index >= 0 && index < declarations.Length,
                "Excel 局部名称的工作表索引无效。", 409);
            var owner = index < 0 ? null : declarations[index].Attribute("name")?.Value;
            var rewritten = RewriteAxisReferences(name.Value, owner, target, permutation);
            if (rewritten != name.Value) edits.Add(() => name.Value = rewritten);
        }
    }

    static ReferenceOffsets AuxiliaryOffsets(XElement expression, AxisPermutation permutation)
    {
        var container = expression.Ancestors().FirstOrDefault(node => node.Name.Namespace == expression.Name.Namespace &&
            node.Name.LocalName is "conditionalFormatting" or "dataValidation");
        return container?.Attribute("sqref") is { } scope
            ? ScopeOffsets(ReadRangeList(scope.Value), permutation, null)
            : default;
    }

    static ReferenceOffsets ScopeOffsets(CellRange[] ranges, AxisPermutation permutation, Point? origin)
    {
        Require(ranges.Length > 0, "Excel 公式范围无效，无法安全移动行列。", 409);
        var anchor = permutation.Coordinate(origin ?? ranges[0].Start);
        return new(ranges.Min(range => permutation.Coordinate(range.Start)) - anchor,
            ranges.Max(range => permutation.Coordinate(range.End)) - anchor);
    }

    static string RewriteAxisReferences(string expression, string? owner, string target, AxisPermutation permutation,
        ReferenceOffsets offsets = default) =>
        RewriteFormula(expression, reference =>
        {
            if (reference.DefinedName is not null || !permutation.IsRelevant(reference.First.Kind)) return null;
            var first = reference.First;
            var last = reference.Last ?? first;
            var firstIndex = permutation.Coordinate(first);
            var lastIndex = permutation.Coordinate(last);
            var from = Math.Min(firstIndex, lastIndex);
            var to = Math.Max(firstIndex, lastIndex);
            var firstSheet = QualifierName(reference.Prefix) ?? owner;
            var lastSheet = QualifierName(reference.LastPrefix) ?? firstSheet;

            if (firstSheet is null)
            {
                Require(!permutation.Touches(from, to), "工作簿级名称包含需移动的无工作表引用。", 409);
                return null;
            }
            if (!SheetEquals(firstSheet, target) && !SheetEquals(lastSheet, target)) return null;

            if (!offsets.IsEmpty && (!permutation.IsAbsolute(first) || !permutation.IsAbsolute(last)))
            {
                var minimumOffset = Math.Min(0, offsets.First);
                var maximumOffset = Math.Max(0, offsets.Last);
                Require(!permutation.Touches(from + minimumOffset, to + maximumOffset),
                    "移动会改变共享公式、条件格式或数据验证中的相对引用。", 409);
            }
            if (!permutation.Touches(from, to)) return null;
            Require(SheetEquals(firstSheet, lastSheet), "公式范围引用了不同的工作表。", 409);
            var moved = permutation.Area(firstIndex, lastIndex);
            Require(moved is not null, "移动会使公式引用变成不连续的区域，无法保留原引用。", 409);
            var mappedFirst = permutation.Place(first, moved.Value.First);
            var mappedLast = permutation.Place(last, moved.Value.Last);
            if (mappedFirst == first && mappedLast == last) return null;
            return (reference with { First = mappedFirst, Last = reference.Last is null ? null : mappedLast }).ToString();
        });
}
