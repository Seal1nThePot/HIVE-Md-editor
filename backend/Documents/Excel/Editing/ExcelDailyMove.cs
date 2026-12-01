using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    internal static IReadOnlyList<string> MoveCells(XDocument workbook, IReadOnlyDictionary<string, XDocument> sheets,
        string sheetName, JsonElement args)
    {
        Object(args);
        var book = workbook.Root;
        Require(book is not null && book.Name.LocalName == "workbook", "找不到 Excel 工作簿。", 404);
        Require(!ExcelLocalEdit.IsWorkbookReadOnly(book), "这个 Excel 工作簿设置为只读。", 409);
        Require(Element(book, "calcPr")?.Attribute("refMode")?.Value is not "R1C1",
            "该工作簿使用暂不支持的引用模式。", 409);
        var declared = Element(book, "sheets")?.Elements(book.Name.Namespace + "sheet").ToArray() ?? [];
        Require(sheets.Count == declared.Length && declared.All(node => TrySheet(sheets, node.Attribute("name")?.Value) is not null),
            "工作簿包含缺失或不受支持的工作表部件，无法安全更新引用。", 409);
        var currentWorksheet = TrySheet(sheets, sheetName);
        Require(currentWorksheet is not null, "找不到要编辑的 Excel 工作表。", 404);
        var sheet = EditableWorksheet(currentWorksheet);
        var source = Range(ReadString(args, "source"));
        var destination = CopyTarget(source, ReadString(args, "target"));
        Require(source.Count <= MaxCellsPerOperation, "Excel 剪切范围过大。", 413);
        if (source == destination) return [];

        var grid = new Grid(sheet);
        RequireSafeMove(sheet, grid, source, destination);
        var rowOffset = destination.Start.Row - source.Start.Row;
        var colOffset = destination.Start.Column - source.Start.Column;
        Point Move(Point point) => new(point.Row + rowOffset, point.Column + colOffset);
        var changes = source.Points().ToDictionary(point => point, _ => (XElement?)null);
        foreach (var point in source.Points())
        {
            var target = Move(point);
            var original = grid.Get(point);
            RequireEditableCell(original);
            RequireEditableCell(grid.Get(target));
            var copy = original is null ? null : new XElement(original);
            var formula = copy is null ? null : Element(copy, "f");
            if (formula is not null) RefreshFormula(copy!, formula, RewriteMove(formula.Value, sheetName));
            changes[target] = copy;
        }

        string RewriteMove(string formula, string? formulaOwner) =>
            RewriteMovedCellReferences(formula, formulaOwner, sheetName, source, rowOffset, colOffset);

        var edits = new List<Action>();
        foreach (var (owner, worksheet) in sheets)
        {
            var root = worksheet.Root;
            Require(root is not null && root.Name.LocalName == "worksheet", "工作簿含有不受支持的工作表部件。", 409);
            var ns = root.Name.Namespace;
            if (Element(root, "sheetData") is { } data)
            {
                foreach (var cell in data.Elements(ns + "row").Elements(ns + "c"))
                {
                    var formula = Element(cell, "f");
                    if (formula is null || formula.Value.Length == 0) continue;
                    if (SheetEquals(owner, sheetName))
                    {
                        var point = Address(cell.Attribute("r")?.Value ?? "");
                        if (source.Contains(point) || destination.Contains(point)) continue;
                    }
                    var rewritten = RewriteMove(formula.Value, owner);
                    if (rewritten == formula.Value) continue;
                    Require(!IsSpecialFormula(formula), "剪切会改动共享公式或数组公式。", 409);
                    edits.Add(() => RefreshFormula(cell, formula, rewritten));
                }
            }
            foreach (var formula in root.Descendants().Where(node => node.Name.Namespace == ns &&
                node.Name.LocalName is "formula" or "formula1" or "formula2"))
            {
                var rewritten = RewriteMove(formula.Value, owner);
                if (rewritten != formula.Value) edits.Add(() => formula.Value = rewritten);
            }
            foreach (var location in root.Descendants(ns + "hyperlink").Attributes("location"))
            {
                var rewritten = RewriteMove(location.Value, owner);
                if (rewritten != location.Value) edits.Add(() => location.Value = rewritten);
            }
        }
        foreach (var name in Element(book, "definedNames")?.Elements(book.Name.Namespace + "definedName") ?? [])
        {
            var scope = name.Attribute("localSheetId");
            var index = scope?.Value.Integer(-1) ?? -1;
            Require(scope is null || index >= 0 && index < declared.Length, "Excel 局部名称的工作表索引无效。", 409);
            var rewritten = RewriteMove(name.Value, index < 0 ? null : declared[index].Attribute("name")?.Value);
            if (rewritten != name.Value) edits.Add(() => name.Value = rewritten);
        }
        foreach (var apply in edits) apply();
        return WriteCells(grid, changes);
    }

    static void RefreshFormula(XElement cell, XElement formula, string value)
    {
        if (formula.Value != value) formula.Value = value;
        Element(cell, "v")?.Remove();
        cell.Attribute("t")?.Remove();
    }

    static void RequireSafeMove(XElement sheet, Grid grid, CellRange source, CellRange target)
    {
        bool IsMoved(CellRange range) => source.Overlaps(range) || target.Overlaps(range);
        Require(!Merges(sheet).Any(item => IsMoved(item.Range)) && !SpecialFormulaRanges(grid).Any(IsMoved), UnsafeCell, 409);
        Require(!new[] { "tableParts", "drawing", "legacyDrawing", "controls", "extLst", "sortState", "smartTags", "cellWatches" }
            .Any(name => Element(sheet, name) is not null), "这个工作表包含暂不支持随剪切移动的对象。", 409);
        var ns = sheet.Name.Namespace;
        if (Element(sheet, "autoFilter") is { } filter)
            Require(!IsMoved(Range(filter.Attribute("ref")?.Value ?? "")), "剪切范围包含正在筛选的单元格，请先清除筛选。", 409);
        Require(!ValidationSourceRanges(sheet).Any(IsMoved), "剪切会改变数据验证的下拉来源，请先调整该规则。", 409);
        foreach (var reference in sheet.Descendants().Where(node => node.Name.Namespace == ns &&
            node.Name.LocalName is "dataValidation" or "conditionalFormatting" or "ignoredError" or "hyperlink")
            .SelectMany(node => node.Attributes().Where(attribute => attribute.Name.LocalName is "sqref" or "ref")))
        {
            var spans = reference.Value.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).Select(Range);
            Require(!spans.Any(IsMoved), "剪切范围包含超链接、条件格式或其他暂不支持的设置。", 409);
        }
    }

    static string RewriteMovedCellReferences(string formula, string? owner, string target, CellRange source, int rows, int columns) =>
        RewriteFormula(formula, reference =>
        {
            if (reference.DefinedName is not null || reference.First.Kind is not ReferenceKind.Cell) return null;
            var first = reference.First;
            var last = reference.Last ?? first;
            var geometry = new CellRange(new Point(Math.Min(first.Row, last.Row), Math.Min(first.Column, last.Column)),
                new Point(Math.Max(first.Row, last.Row), Math.Max(first.Column, last.Column)));
            if (!source.Overlaps(geometry)) return null;
            var firstSheet = QualifierName(reference.Prefix) ?? owner;
            var lastSheet = QualifierName(reference.LastPrefix) ?? firstSheet;
            Require(firstSheet is not null, "工作簿级名称包含未注明工作表的引用，无法安全剪切。", 409);
            if (!SheetEquals(firstSheet, target) && !SheetEquals(lastSheet, target)) return null;
            Require(SheetEquals(firstSheet, lastSheet) && source.Contains(geometry),
                "公式引用的区域只有一部分在剪切范围内，无法安全移动。", 409);
            ReferenceEndpoint Move(ReferenceEndpoint endpoint) =>
                endpoint with { Row = endpoint.Row + rows, Column = endpoint.Column + columns };
            return (reference with { First = Move(first), Last = reference.Last is not null ? Move(last) : null }).ToString();
        });
}
