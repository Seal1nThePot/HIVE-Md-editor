using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    readonly record struct AxisSegment(int First, int Last, int Offset);

    sealed class AxisPermutation(bool rows, AxisSegment[] moves)
    {
        public bool Rows => rows;
        public bool IsEmpty => moves.Length == 0;
        public int Coordinate(Point point) => Rows ? point.Row : point.Column;
        public int Coordinate(ReferenceEndpoint endpoint) => Rows ? endpoint.Row : endpoint.Column;
        public Point Place(Point point, int index) => Rows ? point with { Row = index } : point with { Column = index };
        public ReferenceEndpoint Place(ReferenceEndpoint endpoint, int index) =>
            Rows ? endpoint with { Row = index } : endpoint with { Column = index };
        public bool IsAbsolute(ReferenceEndpoint endpoint) => Rows ? endpoint.AbsoluteRow : endpoint.AbsoluteColumn;
        public bool IsRelevant(ReferenceKind kind) => kind != (Rows ? ReferenceKind.Column : ReferenceKind.Row);

        public int Map(int index)
        {
            foreach (var segment in moves)
                if (index >= segment.First && index <= segment.Last) return index + segment.Offset;
            return index;
        }

        public bool Touches(int first, int last) => moves.Any(segment => segment.First <= last && segment.Last >= first);
        public bool Touches(CellRange range) => Touches(Coordinate(range.Start), Coordinate(range.End));

        // Visit translated and stationary pieces in source order. There is no per-coordinate expansion.
        public IEnumerable<AxisSegment> Pieces(int first, int last)
        {
            var cursor = first;
            foreach (var segment in moves)
            {
                if (segment.Last < cursor) continue;
                if (segment.First > last) break;
                var start = Math.Max(cursor, segment.First);
                if (cursor < start) yield return new(cursor, start - 1, 0);
                var end = Math.Min(last, segment.Last);
                yield return new(start, end, segment.Offset);
                cursor = end + 1;
            }
            if (cursor <= last) yield return new(cursor, last, 0);
        }

        public (int First, int Last)? Area(int first, int last)
        {
            var lower = Math.Min(first, last);
            var upper = Math.Max(first, last);
            var mappedFirst = int.MaxValue;
            var mappedLast = 0;
            foreach (var piece in Pieces(lower, upper))
            {
                mappedFirst = Math.Min(mappedFirst, piece.First + piece.Offset);
                mappedLast = Math.Max(mappedLast, piece.Last + piece.Offset);
            }
            if (mappedLast - mappedFirst != upper - lower) return null;
            return first <= last ? (mappedFirst, mappedLast) : (mappedLast, mappedFirst);
        }

        public CellRange Translate(CellRange original, string error)
        {
            var pieces = Pieces(Coordinate(original.Start), Coordinate(original.End)).Take(2).ToArray();
            Require(pieces.Length == 1, error, 409);
            return new(Place(original.Start, Coordinate(original.Start) + pieces[0].Offset),
                Place(original.End, Coordinate(original.End) + pieces[0].Offset));
        }
    }

    static AxisPermutation ReadAxisPermutation(JsonElement args)
    {
        Object(args);
        var axis = ReadString(args, "axis");
        Require(axis is "row" or "column", "请选择行或列。");
        var mode = ReadString(args, "mode");
        Require(mode is "move" or "swap", "请选择移动或互换。");
        var rows = axis == "row";
        var limit = rows ? MaxRows : MaxColumns;
        var start = ReadInt(args, "start", 1, limit);
        var count = ReadInt(args, "count", 1, limit - start + 1);
        var target = ReadInt(args, "target", 1, mode == "move" ? limit + 1 : limit - count + 1);
        var end = start + count - 1;
        if (mode == "move")
        {
            if (target >= start && target <= end + 1) return new(rows, []);
            return target < start
                ? new(rows, [new(target, start - 1, count), new(start, end, target - start)])
                : new(rows, [new(start, end, target - (end + 1)), new(end + 1, target - 1, -count)]);
        }
        if (target == start) return new(rows, []);
        var first = Math.Min(start, target);
        var last = Math.Max(start, target);
        Require(last - first >= count, "互换要求两个大小相同且互不重叠的区域。", 409);
        return new(rows, [new(first, first + count - 1, last - first), new(last, last + count - 1, first - last)]);
    }

    internal static void ReorderAxis(XDocument workbook, IReadOnlyDictionary<string, XDocument> sheets,
        string sheetName, JsonElement args)
    {
        var permutation = ReadAxisPermutation(args);
        var book = workbook.Root;
        Require(book is not null && book.Name.LocalName == "workbook", "找不到 Excel 工作簿。", 404);
        Require(!ExcelLocalEdit.IsWorkbookReadOnly(book), "这个 Excel 工作簿设置为只读。", 409);
        var selected = TrySheet(sheets, sheetName);
        Require(selected is not null, "找不到要编辑的 Excel 工作表。", 404);
        var worksheet = EditableWorksheet(selected);
        if (permutation.IsEmpty) return;
        Require(Element(book, "calcPr")?.Attribute("refMode")?.Value is not "R1C1",
            "该工作簿使用暂不支持的引用模式。", 409);
        var declarations = Element(book, "sheets")?.Elements(book.Name.Namespace + "sheet").ToArray() ?? [];
        Require(sheets.Count == declarations.Length && declarations.All(node => TrySheet(sheets, node.Attribute("name")?.Value) is not null),
            "工作簿包含缺失或不受支持的工作表部件，无法安全更新引用。", 409);

        var grid = new Grid(worksheet);
        var edits = new List<Action>();
        CheckAxisLayout(worksheet, permutation);
        PlanAxisRanges(worksheet, grid, permutation, edits);
        PlanOrderReferenceChanges(book, declarations, sheets, sheetName, permutation, edits);
        if (permutation.Rows) PlanRowOrder(worksheet, grid, permutation, edits);
        else PlanColumnOrder(worksheet, grid, permutation, edits);
        foreach (var edit in edits) edit();
        new Grid(worksheet).UpdateDimension();
    }

    static void CheckAxisLayout(XElement sheet, AxisPermutation permutation)
    {
        Require(!new[] { "tableParts", "drawing", "legacyDrawing", "legacyDrawingHF", "picture", "oleObjects",
            "controls", "extLst", "scenarios", "dataConsolidate", "customSheetViews", "smartTags" }
            .Any(name => Element(sheet, name) is not null),
            "这个工作表含有暂不支持随整行或整列移动的表格、绘图或其他对象。", 409);
        var ns = sheet.Name.Namespace;
        foreach (var view in Element(sheet, "sheetViews")?.Elements(ns + "sheetView") ?? [])
        {
            var pane = Element(view, "pane");
            var split = pane?.Attribute(permutation.Rows ? "ySplit" : "xSplit");
            if (split is null) continue;
            var frozen = split.Value.Integer(-1);
            var limit = permutation.Rows ? MaxRows : MaxColumns;
            Require(pane!.Attribute("state")?.Value is "frozen" or "frozenSplit" && frozen >= 0 && frozen < limit,
                "已有分割窗格不支持整行或整列重新排列。", 409);
            Require(frozen == 0 || permutation.Pieces(1, frozen).All(piece => piece.Last + piece.Offset <= frozen),
                "行列不能跨越冻结窗格边界，请先取消冻结。", 409);
        }

        foreach (var geometry in new[] { "autoFilter", "sortState" })
        {
            if (Element(sheet, geometry) is not { } node) continue;
            var area = Range(node.Attribute("ref")?.Value ?? "");
            Require(!permutation.Touches(area), "移动范围会改变筛选或排序区域，请先清除筛选和排序设置。", 409);
        }
        foreach (var node in sheet.Descendants().Where(node => node.Name.Namespace == ns &&
            node.Name.LocalName is "conditionalFormatting" or "dataValidation" or "ignoredError" or "cellWatch" or "protectedRange"))
        {
            var attribute = node.Attribute("sqref") ?? node.Attribute("r");
            if (attribute is not null)
                Require(!ReadRangeList(attribute.Value).Any(permutation.Touches),
                    "移动范围会改变条件格式、数据验证或其他区域设置。", 409);
        }
        Require(!ValidationSourceRanges(sheet).Any(permutation.Touches), "移动会改变数据验证的下拉来源，请先调整该规则。", 409);

        foreach (var geometry in new[] { "rowBreaks", "colBreaks" })
        {
            foreach (var item in Element(sheet, geometry)?.Elements(ns + "brk") ?? [])
            {
                var axis = geometry == (permutation.Rows ? "rowBreaks" : "colBreaks");
                var start = item.Attribute(axis ? "id" : "min")?.Value.Integer(-1) ?? -1;
                var end = axis ? start + 1 : item.Attribute("max")?.Value.Integer(-1) ?? -1;
                Require(start >= 0 && end >= start && !permutation.Touches(Math.Max(1, start), end + (axis ? 0 : 1)),
                    "移动范围会改变分页符位置。", 409);
            }
        }
    }

    static CellRange[] ReadRangeList(string contents) =>
        contents.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Select(Range).ToArray();

    static void PlanAxisRanges(XElement sheet, Grid grid, AxisPermutation permutation, List<Action> edits)
    {
        Require(!SpecialFormulaRanges(grid).Any(permutation.Touches), UnsafeCell, 409);
        foreach (var (range, node) in Merges(sheet))
        {
            if (!permutation.Touches(range)) continue;
            var moved = permutation.Translate(range, "移动会拆散或重排合并单元格，请先拆分该合并区域。");
            edits.Add(() => node.SetAttributeValue("ref", moved.ToString()));
        }
        var ns = sheet.Name.Namespace;
        foreach (var link in Element(sheet, "hyperlinks")?.Elements(ns + "hyperlink") ?? [])
        {
            var range = Range(link.Attribute("ref")?.Value ?? "");
            if (!permutation.Touches(range)) continue;
            var moved = permutation.Translate(range, "移动会拆散一个超链接区域。");
            edits.Add(() => link.SetAttributeValue("ref", moved.ToString()));
        }
        foreach (var (point, cell) in grid.Existing)
        {
            var index = permutation.Coordinate(point);
            if (permutation.Map(index) == index) continue;
            Require(cell.Attribute("cm") is null && cell.Attribute("vm") is null &&
                (Element(cell, "f") is not { } formula || !IsSpecialFormula(formula)), UnsafeCell, 409);
        }
    }

    static void PlanRowOrder(XElement sheet, Grid grid, AxisPermutation permutation, List<Action> edits)
    {
        var ns = sheet.Name.Namespace;
        var current = grid.Rows.ToArray();
        var mapped = current.Select(pair => (Original: pair.Key, Destination: permutation.Map(pair.Key), Row: pair.Value)).ToArray();
        if (!mapped.Any(item => item.Original != item.Destination)) return;
        var rows = mapped.OrderBy(item => item.Destination).Select(item => item.Row).ToArray();
        foreach (var item in mapped)
        {
            if (item.Original == item.Destination) continue;
            Require(item.Row.Attribute("outlineLevel")?.Value.Integer() is null or 0 &&
                item.Row.Attribute("collapsed")?.Value is not ("1" or "true"),
                "移动范围包含分组行或折叠边界，请先取消分组。", 409);
            var cells = item.Row.Elements(ns + "c").Select(cell =>
            {
                var previous = Address(cell.Attribute("r")!.Value);
                return (Cell: cell, Address: (previous with { Row = item.Destination }).ToString());
            }).ToArray();
            edits.Add(() =>
            {
                item.Row.SetAttributeValue("r", item.Destination);
                item.Row.Attribute("spans")?.Remove();
                foreach (var (cell, address) in cells) cell.SetAttributeValue("r", address);
            });
        }
        var existing = current.Select(pair => pair.Value).ToArray();
        edits.Add(() => ApplyElementOrder(existing, rows));
    }

    static void PlanColumnOrder(XElement sheet, Grid grid, AxisPermutation permutation, List<Action> edits)
    {
        var ns = sheet.Name.Namespace;
        if (WorksheetColumns(sheet) is { } columns)
        {
            var intervals = ColumnIntervals(columns);
            if (intervals.Any(item => permutation.Touches(item.Start, item.End)))
            {
                var ordered = new List<(int Start, XElement Column)>();
                foreach (var (start, end, node) in intervals)
                {
                    var pieces = permutation.Pieces(start, end).ToArray();
                    if (pieces.Length == 1 && pieces[0].Offset == 0) ordered.Add((start, node));
                    else
                    {
                        Require(node.Attribute("outlineLevel")?.Value.Integer() is null or 0 &&
                            node.Attribute("collapsed")?.Value is not ("1" or "true"),
                            "移动范围包含分组列或折叠边界，请先取消分组。", 409);
                        foreach (var piece in pieces)
                            ordered.Add((piece.First + piece.Offset,
                                ColumnSegment(node, ns, piece.First + piece.Offset, piece.Last + piece.Offset)));
                    }
                }
                var next = ordered.OrderBy(item => item.Start).Select(item => item.Column).ToArray();
                var existing = intervals.Select(item => item.Node).ToArray();
                edits.Add(() => ApplyElementOrder(existing, next));
            }
        }

        var affectedRows = grid.Existing.Where(item => permutation.Map(item.Point.Column) != item.Point.Column)
            .Select(item => item.Point.Row).ToHashSet();
        foreach (var (rowNumber, row) in grid.Rows)
        {
            if (!affectedRows.Contains(rowNumber)) continue;
            var cells = row.Elements(ns + "c").Select(cell =>
            {
                var point = Address(cell.Attribute("r")!.Value);
                return (Cell: cell, Original: point.Column, Column: permutation.Map(point.Column));
            }).ToArray();
            var original = cells.Select(item => item.Cell).ToArray();
            var next = cells.OrderBy(item => item.Column).Select(item => item.Cell).ToArray();
            edits.Add(() =>
            {
                foreach (var (cell, before, after) in cells)
                    if (before != after) cell.SetAttributeValue("r", new Point(rowNumber, after).ToString());
                row.Attribute("spans")?.Remove();
                ApplyElementOrder(original, next);
            });
        }
    }

    static void ApplyElementOrder(XElement[] existing, XElement[] ordered)
    {
        var parent = existing[0].Parent!;
        var following = existing[^1].NextNode;
        foreach (var node in existing) node.Remove();
        if (following is not null) following.AddBeforeSelf(ordered);
        else parent.Add(ordered);
    }
}
