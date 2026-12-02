using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    readonly record struct AxisEdit(bool Rows, bool Insert, int Start, int Count)
    {
        public int Limit => Rows ? MaxRows : MaxColumns;
        int End => Start + Count - 1;
        public string Attribute => Rows ? "r" : "c";
        public int Axis(Point point) => Rows ? point.Row : point.Column;
        public Point Place(Point point, int coordinate) =>
            Rows ? point with { Row = coordinate } : point with { Column = coordinate };
        public int? Shift(int index)
        {
            if (index < Start) return index;
            if (Insert) return index + Count;
            return index <= End ? null : index - Count;
        }

        public (int Start, int End)? ShiftInterval(int first, int last)
        {
            var left = Math.Min(first, last);
            var right = Math.Max(first, last);
            if (!Insert)
            {
                if (left >= Start && right <= End) return null;
                if (left >= Start && left <= End) left = End + 1;
                if (right >= Start && right <= End) right = Start - 1;
            }
            var start = Shift(left)!.Value;
            var end = Shift(right)!.Value;
            return first <= last ? (start, end) : (end, start);
        }

        public Point? Move(Point point) => Shift(Axis(point)) is { } coordinate ? Place(point, coordinate) : null;
        public CellRange? Move(CellRange range) => ShiftInterval(Axis(range.Start), Axis(range.End)) is { } span
            ? new(Place(range.Start, span.Start), Place(range.End, span.End)) : null;

        public bool Impacts(CellRange range) => Axis(range.End) >= Start;
        public bool Bounded(Point point) => Axis(point) <= Limit;
        public bool Bounded(CellRange range) => Bounded(range.End);
    }

    internal static void ApplyStructure(XDocument workbook, IReadOnlyDictionary<string, XDocument> sheets,
        string sheetName, string kind, JsonElement args)
    {
        Object(args);
        var book = workbook.Root;
        Require(book is not null && book.Name.LocalName == "workbook", "找不到 Excel 工作簿。", 404);
        Require(!ExcelLocalEdit.IsWorkbookReadOnly(book), "这个 Excel 工作簿设置为只读。", 409);
        var sheetDeclarations = Element(book, "sheets")?.Elements(book.Name.Namespace + "sheet").ToArray() ?? [];
        var selected = System.Array.FindIndex(sheetDeclarations, node => SheetEquals(node.Attribute("name")?.Value, sheetName));
        Require(selected >= 0 && TrySheet(sheets, sheetName) is not null, "找不到要编辑的 Excel 工作表。", 404);
        Require(Element(book, "calcPr")?.Attribute("refMode")?.Value is not "R1C1", "该工作簿使用暂不支持的引用模式。", 409);

        var edits = new List<Action>();
        var structural = kind is "renameSheet" or "deleteSheet";
        AxisEdit? axis = null;
        string? newName = null;
        if (structural)
        {
            Require(Element(book, "workbookProtection")?.Attribute("lockStructure")?.Value is not ("true" or "1"),
                "这个 Excel 工作簿启用了工作表结构保护。", 409);
            if (kind == "renameSheet")
            {
                newName = ValidateNewName(ReadString(args, "name"));
                Require(!sheetDeclarations.Where((_, index) => index != selected).Any(node => SheetEquals(node.Attribute("name")?.Value, newName)),
                    "已有同名的 Excel 工作表。", 409);
            }
            else Require(sheetDeclarations.Length > 1, "工作簿至少需要一张工作表。", 409);
        }
        else
        {
            Require(kind is "insertRows" or "deleteRows" or "insertColumns" or "deleteColumns", "Excel 操作类型无效。");
            var isRows = kind is "insertRows" or "deleteRows";
            var isInsert = kind is "insertRows" or "insertColumns";
            var limit = isRows ? MaxRows : MaxColumns;
            var start = ReadInt(args, "start", 1, limit);
            var count = ReadInt(args, "count", 1, Math.Min(limit - start + 1, MaxCellsPerOperation));
            axis = new(isRows, isInsert, start, count);
        }

        Require(sheets.Count == sheetDeclarations.Length && sheetDeclarations.All(node => TrySheet(sheets, node.Attribute("name")?.Value) is not null),
            "工作簿包含缺失或不受支持的工作表部件，无法安全更新引用。", 409);
        if (axis is { } targetAxis)
        {
            var target = EditableWorksheet(TrySheet(sheets, sheetName)!);
            PlanAxisWorksheet(target, targetAxis, edits);
        }
        foreach (var (owner, document) in sheets)
        {
            var same = SheetEquals(owner, sheetName);
            if (same && kind == "deleteSheet") continue;
            var root = document.Root;
            Require(root is not null && root.Name.LocalName == "worksheet", "工作簿含有不受支持的工作表部件。", 409);
            PlanWorksheetReferences(root, owner, sheetName, newName, axis, edits);
        }
        PlanDefinedNames(book, sheetDeclarations, selected, sheetName, newName, axis, edits);
        foreach (var apply in edits) apply();
    }

    internal static string ValidateNewName(string name)
    {
        Require(ValidXmlText(name, 31).Length > 0 && !string.IsNullOrWhiteSpace(name) &&
            name[0] != '\'' && name[^1] != '\'' && !name.Any(character => char.IsControl(character) || character is '[' or ']' or ':' or '*' or '?' or '/' or '\\') &&
            !SheetEquals(name, "History"), "Excel 工作表名称无效。");
        return name;
    }

    internal static XElement[] CopyLocalSheetNames(XElement workbook, int sourceIndex, string sourceName, string copyName) =>
        Element(workbook, "definedNames")?.Elements(workbook.Name.Namespace + "definedName")
            .Where(item => item.Attribute("localSheetId")?.Value.Integer(-1) == sourceIndex)
            .Select(item =>
            {
                var copy = new XElement(item);
                var formula = ChangeReferences(item.Value, sourceName, sourceName, copyName, null);
                if (formula != item.Value) copy.Value = formula;
                return copy;
            }).ToArray() ?? [];

    static bool SheetEquals(string? left, string? right) => string.Equals(left, right, StringComparison.OrdinalIgnoreCase);

    static XDocument? TrySheet(IReadOnlyDictionary<string, XDocument> sheets, string? name)
    {
        if (name is null) return null;
        if (sheets.TryGetValue(name, out var direct)) return direct;
        return sheets.FirstOrDefault(item => SheetEquals(item.Key, name)).Value;
    }

    static bool IsOverlappingAxis(AxisEdit edit, XAttribute reference)
    {
        var ranges = reference.Value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries);
        return ranges.Length == 0 || ranges.Any(part => !TryRange(part, out var span) || edit.Impacts(span));
    }

    static void PlanAxisWorksheet(XElement sheet, AxisEdit axis, List<Action> edits)
    {
        var ns = sheet.Name.Namespace;
        var grid = new Grid(sheet);
        var merges = Merges(sheet);
        var shift = axis.Rows ? "行" : "列";
        Require(!new[] { "tableParts", "drawing", "legacyDrawing", "legacyDrawingHF", "picture", "oleObjects", "controls",
            "extLst", "scenarios", "dataConsolidate", "customSheetViews", "smartTags", "protectedRanges", "sortState" }
            .Any(name => Element(sheet, name) is not null),
            "这个工作表包含暂不支持随行列移动的对象或设置。", 409);
        Require(!SpecialFormulaRanges(grid).Any(axis.Impacts), "编辑会移动或更改共享公式、数组公式或数据表。", 409);

        foreach (var reference in sheet.Descendants().Where(node => node.Name.Namespace == ns && node.Name.LocalName is
            "conditionalFormatting" or "dataValidation" or "ignoredError" or "cellWatch")
            .SelectMany(node => node.Attributes().Where(attr => attr.Name.LocalName is "sqref" or "r")))
            Require(!IsOverlappingAxis(axis, reference), "编辑会移动暂不支持的条件格式、数据验证或其他标记。", 409);
        Require(!ValidationSourceRanges(sheet).Any(axis.Impacts), "编辑会移动数据验证的下拉来源，请先调整该规则。", 409);
        if (Element(sheet, axis.Rows ? "rowBreaks" : "colBreaks") is { } breaks)
            Require(!breaks.Elements(ns + "brk").Any(node => node.Attribute("id")?.Value.Integer(-1) >= axis.Start),
                "编辑会移动暂不支持的分页符。", 409);
        if (Element(sheet, "autoFilter") is { } filter)
        {
            var filterRange = Range(filter.Attribute("ref")?.Value ?? "");
            Require(!axis.Impacts(filterRange), "编辑会移动已有筛选区域，请先清除筛选。", 409);
        }

        foreach (var (range, node) in merges)
        {
            var moved = axis.Move(range);
            var anchor = axis.Move(range.Start);
            Require(moved is null || axis.Bounded(moved.Value), $"操作会使合并区域超出 Excel {shift}数上限。", 409);
            Require(moved is null || anchor is not null || !HasValue(grid.Get(range.Start)),
                "编辑会删除部分合并区域的首个单元格及其数据，请先拆分合并。", 409);
            if (moved is null or { Count: 1 }) edits.Add(node.Remove);
            else if (moved != range) edits.Add(() => node.SetAttributeValue("ref", moved.Value.ToString()));
        }
        if (Element(sheet, "mergeCells") is { } merged)
            edits.Add(() =>
            {
                var remaining = merged.Elements(ns + "mergeCell").Count();
                if (remaining == 0 && !merged.HasElements) merged.Remove();
                else merged.SetAttributeValue("count", remaining);
            });

        void MoveHyperlink(XElement link)
        {
            var old = Range(link.Attribute("ref")?.Value ?? "");
            var moved = axis.Move(old);
            Require(moved is null || axis.Bounded(moved.Value), $"操作会使超链接超出 Excel {shift}数上限。", 409);
            if (moved is null) edits.Add(link.Remove);
            else if (moved != old) edits.Add(() => link.SetAttributeValue("ref", moved.Value.ToString()));
        }
        foreach (var link in Element(sheet, "hyperlinks")?.Elements(ns + "hyperlink") ?? []) MoveHyperlink(link);
        if (Element(sheet, "hyperlinks") is { } hyperlinks)
            edits.Add(() => { if (!hyperlinks.HasElements) hyperlinks.Remove(); });

        PlanAxisViews(sheet, axis, edits);
        if (axis.Rows)
        {
            foreach (var (number, row) in grid.Rows)
            {
                var next = axis.Shift(number);
                Require(next is null || next <= MaxRows, "操作会使已有行超出 Excel 上限。", 409);
                if (next is null) edits.Add(row.Remove);
                else if (next != number)
                    edits.Add(() =>
                    {
                        row.SetAttributeValue("r", next.Value);
                        foreach (var cell in row.Elements(ns + "c"))
                        {
                            var current = Address(cell.Attribute("r")!.Value);
                            cell.SetAttributeValue("r", new Point(next.Value, current.Column).ToString());
                        }
                    });
            }
        }
        else
        {
            if (WorksheetColumns(sheet) is { } columns)
            {
                foreach (var (start, end, column) in ColumnIntervals(columns))
                {
                    var span = axis.ShiftInterval(start, end);
                    Require(span is null || span.Value.End <= MaxColumns, "操作会使列格式超出 Excel 上限。", 409);
                    if (span is null) edits.Add(column.Remove);
                    else if (span.Value != (start, end))
                        edits.Add(() =>
                        {
                            column.SetAttributeValue("min", span.Value.Start);
                            column.SetAttributeValue("max", span.Value.End);
                        });
                }
                edits.Add(() => { if (!columns.HasElements) columns.Remove(); });
            }
            foreach (var (point, cell) in grid.Existing)
            {
                var next = axis.Move(point);
                Require(next is null || axis.Bounded(next.Value), "操作会使已有单元格超出 Excel 列数上限。", 409);
                if (next == point) continue;
                edits.Add(() =>
                {
                    cell.Parent?.Attribute("spans")?.Remove();
                    if (next is null) cell.Remove();
                    else cell.SetAttributeValue("r", next.ToString());
                });
            }
        }
        edits.Add(() => new Grid(sheet).UpdateDimension());
    }

    static void PlanAxisViews(XElement sheet, AxisEdit axis, List<Action> edits)
    {
        var ns = sheet.Name.Namespace;
        foreach (var view in Element(sheet, "sheetViews")?.Elements(ns + "sheetView") ?? [])
        {
            var pane = Element(view, "pane");
            var split = pane?.Attribute(axis.Rows ? "ySplit" : "xSplit");
            if (split is not null)
            {
                Require(pane!.Attribute("state")?.Value == "frozen" && split.Value.Integer(-1) is >= 0 and var frozen &&
                    axis.Start > frozen, "编辑会移动冻结窗格内的行或列，请先取消冻结。", 409);
            }
            foreach (var attribute in view.DescendantsAndSelf()
                .Where(node => node.Name.Namespace == ns && node.Name.LocalName is "sheetView" or "pane" or "selection")
                .SelectMany(node => node.Attributes().Where(attr => attr.Name.LocalName is "topLeftCell" or "activeCell" or "sqref")))
            {
                var spans = attribute.Value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Select(Range);
                var mapped = spans.Select(axis.Move).Where(range => range is not null && axis.Bounded(range.Value)).ToArray();
                var next = mapped.Length == 0 ? "A1" : string.Join(' ', mapped.Select(range => range!.Value.ToString()));
                if (next != attribute.Value) edits.Add(() => attribute.Value = next);
            }
        }
    }

    static void PlanWorksheetReferences(XElement sheet, string owner, string target, string? renamed, AxisEdit? axis,
        List<Action> edits)
    {
        var ns = sheet.Name.Namespace;
        if (Element(sheet, "sheetData") is { } data)
        {
            foreach (var cell in data.Elements(ns + "row").Elements(ns + "c"))
            {
                var formula = Element(cell, "f");
                if (formula is null || string.IsNullOrEmpty(formula.Value)) continue;
                var isOwnSheet = SheetEquals(owner, target);
                if (isOwnSheet && axis is { } shift && shift.Move(Address(cell.Attribute("r")?.Value ?? "")) is null) continue;
                var affectedSpecial = false;
                var transformed = ChangeReferences(formula.Value, owner, target, renamed, axis, () => affectedSpecial = true);
                Require(!IsSpecialFormula(formula) || !affectedSpecial && transformed == formula.Value,
                    "操作涉及共享公式、数组公式或其他暂不支持的公式结构。", 409);
                if (transformed == formula.Value) continue;
                edits.Add(() =>
                {
                    formula.Value = transformed;
                    Element(cell, "v")?.Remove();
                    cell.Attribute("t")?.Remove();
                });
            }
        }
        foreach (var expression in sheet.Descendants().Where(node => node.Name.Namespace == ns &&
            node.Name.LocalName is "formula" or "formula1" or "formula2"))
        {
            var transformed = ChangeReferences(expression.Value, owner, target, renamed, axis);
            if (transformed != expression.Value) edits.Add(() => expression.Value = transformed);
        }
        foreach (var location in sheet.Descendants(ns + "hyperlink").Attributes("location"))
        {
            var transformed = ChangeReferences(location.Value, owner, target, renamed, axis);
            if (transformed != location.Value) edits.Add(() => location.Value = transformed);
        }
    }

    static void PlanDefinedNames(XElement workbook, XElement[] sheets, int selected, string target, string? renamed,
        AxisEdit? axis, List<Action> edits)
    {
        if (Element(workbook, "definedNames") is not { } names) return;
        var deleting = axis is null && renamed is null;
        foreach (var name in names.Elements(workbook.Name.Namespace + "definedName"))
        {
            var sheetIndex = name.Attribute("localSheetId");
            var index = sheetIndex?.Value.Integer(-1) ?? -1;
            Require(sheetIndex is null || index >= 0 && index < sheets.Length, "Excel 局部名称的工作表索引无效。", 409);
            if (deleting && index == selected)
            {
                edits.Add(name.Remove);
                continue;
            }
            if (deleting && index > selected)
                edits.Add(() => name.SetAttributeValue("localSheetId", index - 1));
            var current = name.Value;
            var owner = index < 0 ? null : sheets[index].Attribute("name")?.Value;
            var rewritten = ChangeReferences(current, owner, target, renamed, axis);
            if (rewritten != current) edits.Add(() => name.Value = rewritten);
        }
        if (deleting) edits.Add(() => { if (!names.HasElements) names.Remove(); });
    }

    static string ChangeReferences(string formula, string? owner, string target, string? renamed, AxisEdit? axis,
        Action? potentiallyAffected = null) =>
        RewriteFormula(formula, reference =>
        {
            var firstQualifier = QualifierName(reference.Prefix);
            var lastQualifier = QualifierName(reference.LastPrefix);
            var firstSheet = firstQualifier ?? owner;
            var lastSheet = lastQualifier ?? firstSheet;
            if (axis is null)
            {
                var firstMatch = firstQualifier is not null && SheetEquals(firstQualifier, target);
                var lastMatch = lastQualifier is not null && SheetEquals(lastQualifier, target);
                if (!firstMatch && !lastMatch) return null;
                potentiallyAffected?.Invoke();
                if (renamed is null) return "#REF!";
                return (reference with
                {
                    Prefix = firstMatch ? Qualifier(renamed) : reference.Prefix,
                    LastPrefix = lastMatch ? Qualifier(renamed) : reference.LastPrefix,
                }).ToString();
            }
            var operation = axis.Value;
            if (reference.DefinedName is not null || reference.First.Kind == (operation.Rows ? ReferenceKind.Column : ReferenceKind.Row)) return null;
            var detectsGlobalRelative = firstSheet is null &&
                (operation.Rows ? reference.First.Row >= operation.Start || reference.Last?.Row >= operation.Start :
                    reference.First.Column >= operation.Start || reference.Last?.Column >= operation.Start);
            Require(!detectsGlobalRelative, "工作簿级名称包含未注明工作表的引用，无法安全移动。", 409);
            if (!SheetEquals(firstSheet, target) && !SheetEquals(lastSheet, target)) return null;
            Require(SheetEquals(firstSheet, lastSheet), "公式的范围包含不同工作表，无法安全移动。", 409);
            potentiallyAffected?.Invoke();
            int Coordinate(ReferenceEndpoint endpoint) => operation.Rows ? endpoint.Row : endpoint.Column;
            ReferenceEndpoint SetCoordinate(ReferenceEndpoint endpoint, int coordinate) =>
                operation.Rows ? endpoint with { Row = coordinate } : endpoint with { Column = coordinate };
            var firstAt = Coordinate(reference.First);
            if (reference.Last is { } last)
            {
                var span = operation.ShiftInterval(firstAt, Coordinate(last));
                if (span is null) return "#REF!";
                var first = SetCoordinate(reference.First, span.Value.Start);
                var end = SetCoordinate(last, span.Value.End);
                if (!first.InBounds || !end.InBounds) return "#REF!";
                return first == reference.First && end == last ? null : (reference with { First = first, Last = end }).ToString();
            }
            var single = operation.Shift(firstAt);
            if (single is null) return "#REF!";
            var adjusted = SetCoordinate(reference.First, single.Value);
            if (!adjusted.InBounds) return "#REF!";
            return adjusted == reference.First ? null : (reference with { First = adjusted }).ToString();
        });
}
