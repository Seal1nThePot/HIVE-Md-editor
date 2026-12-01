using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    static void ResizeRows(XElement sheet, JsonElement args)
    {
        var start = ReadInt(args, "start", 1, MaxRows);
        var end = ReadInt(args, "end", start, MaxRows);
        var size = ReadDouble(args, "size", 0.1, MaxRowHeight);
        Require(end - start < MaxCellsPerOperation, "Excel 操作范围过大。", 413);
        var grid = new Grid(sheet);
        for (var rowNumber = start; rowNumber <= end; rowNumber++)
            SetRowHeight(grid.Row(rowNumber), size);
    }

    static void SetRowHeight(XElement row, double size, bool manual = true)
    {
        row.SetAttributeValue("ht", size.ToString("R", CultureInfo.InvariantCulture));
        row.SetAttributeValue("customHeight", manual ? "1" : "0");
    }

    readonly record struct ColumnInterval(int Start, int End, XElement Node);

    static XElement? WorksheetColumns(XElement sheet)
    {
        var columns = sheet.Elements(sheet.Name.Namespace + "cols").Take(2).ToArray();
        Require(columns.Length < 2, "工作表包含多组列定义，无法安全调整。", 409);
        return columns.FirstOrDefault();
    }
    static ColumnInterval[] ColumnIntervals(XElement columns)
    {
        var previous = 0;
        return columns.Elements(columns.Name.Namespace + "col").Select(column =>
        {
            var start = column.Attribute("min")?.Value.Integer() ?? 0;
            var end = column.Attribute("max")?.Value.Integer() ?? 0;
            Require(start > previous && end >= start && end <= MaxColumns, "工作表的列定义无效或重叠。", 409);
            previous = end;
            return new ColumnInterval(start, end, column);
        }).ToArray();
    }

    static XElement ColumnSegment(XElement? source, XNamespace ns, int start, int end)
    {
        var node = source is null ? new XElement(ns + "col") : new XElement(source);
        node.SetAttributeValue("min", start);
        node.SetAttributeValue("max", end);
        return node;
    }

    static void ResizeColumns(XElement sheet, JsonElement args)
    {
        var start = ReadInt(args, "start", 1, MaxColumns);
        var end = ReadInt(args, "end", start, MaxColumns);
        var size = ReadDouble(args, "size", 0.1, MaxColumnWidth);
        var columns = WorksheetColumns(sheet) ?? AddToWorksheet(sheet, "cols");
        SetColumnWidth(columns, start, end, size);
    }

    static void SetColumnWidth(XElement columns, int start, int end, double size)
    {
        var intervals = ColumnIntervals(columns);
        var cursor = start;
        XElement Sized(XElement? source, int from, int to)
        {
            var column = ColumnSegment(source, columns.Name.Namespace, from, to);
            column.SetAttributeValue("width", size.ToString("R", CultureInfo.InvariantCulture));
            column.SetAttributeValue("customWidth", 1);
            column.Attribute("bestFit")?.Remove();
            return column;
        }
        foreach (var (left, right, node) in intervals)
        {
            if (right < start) continue;
            if (left > end)
            {
                if (cursor <= end) node.AddBeforeSelf(Sized(null, cursor, end));
                return;
            }
            if (cursor < left) node.AddBeforeSelf(Sized(null, cursor, left - 1));
            if (left < start) node.AddBeforeSelf(ColumnSegment(node, columns.Name.Namespace, left, start - 1));
            node.AddBeforeSelf(Sized(node, Math.Max(left, start), Math.Min(right, end)));
            if (right > end) node.AddBeforeSelf(ColumnSegment(node, columns.Name.Namespace, end + 1, right));
            node.Remove();
            cursor = right + 1;
        }
        if (cursor <= end) columns.Add(Sized(null, cursor, end));
    }

    internal static void FitWrappedRows(XDocument worksheet, JsonElement args, JsonElement format) =>
        AutoFit(EditableWorksheet(worksheet), args, Range(ReadString(format, "range")));

    static void AutoFit(XElement sheet, JsonElement args, CellRange? wrapRange = null)
    {
        var axis = ReadString(args, "axis");
        Require(axis is "row" or "column", "请选择自动适应的行或列。");
        var rows = axis == "row";
        Require(wrapRange == null || rows, "开启自动换行只能同时调整行高。");
        var bounds = rows ? MaxRows : MaxColumns;
        var maxSizes = rows ? ExcelViewportRequest.MaxRows : ExcelViewportRequest.MaxColumns;
        var input = Property(args, "sizes");
        Require(input.ValueKind == JsonValueKind.Array && input.GetArrayLength() is > 0 && input.GetArrayLength() <= maxSizes,
            "Excel 自动适应范围无效。");
        var sizes = new SortedDictionary<int, double>();
        foreach (var item in input.EnumerateArray())
        {
            Object(item);
            var index = ReadInt(item, "index", 1, bounds);
            Require(wrapRange is not { } range || index >= range.Start.Row && index <= range.End.Row,
                "自动换行的行高超出选区。");
            var size = ReadDouble(item, "size", rows ? 0.75 : 0.1, rows ? MaxRowHeight : MaxColumnWidth);
            Require(sizes.TryAdd(index, size), "Excel 自动适应包含重复行列。");
        }
        if (rows)
        {
            var grid = new Grid(sheet);
            foreach (var (index, size) in sizes)
            {
                var row = grid.Row(index);
                if (wrapRange != null && (row.Attr("hidden") is "1" or "true" || row.Attr("ht").Number() is double existing &&
                    (row.Attr("customHeight") is not ("0" or "false") || size <= existing))) continue;
                SetRowHeight(row, size, manual: false);
            }
        }
        else
        {
            var columns = WorksheetColumns(sheet) ?? AddToWorksheet(sheet, "cols");
            foreach (var (index, size) in sizes) SetColumnWidth(columns, index, index, size);
        }
    }

    static void Freeze(XElement sheet, JsonElement args)
    {
        var rows = ReadInt(args, "rows", 0, MaxRows - 1);
        var columns = ReadInt(args, "columns", 0, MaxColumns - 1);
        var ns = sheet.Name.Namespace;
        var views = Element(sheet, "sheetViews");
        if (views is null && rows == 0 && columns == 0) return;
        views ??= AddToWorksheet(sheet, "sheetViews");
        var view = Element(views, "sheetView");
        if (view is null)
        {
            if (rows == 0 && columns == 0) return;
            view = new XElement(ns + "sheetView", new XAttribute("workbookViewId", 0));
            views.AddFirst(view);
        }
        var pane = Element(view, "pane");
        var selections = view.Elements(ns + "selection").ToArray();
        if (rows == 0 && columns == 0)
        {
            pane?.Remove();
            var selection = selections.LastOrDefault();
            foreach (var other in selections.Where(item => item != selection)) other.Remove();
            selection?.Attribute("pane")?.Remove();
            return;
        }
        pane ??= new XElement(ns + "pane");
        if (pane.Parent is null) view.AddFirst(pane);
        var active = rows == 0 ? "topRight" : columns == 0 ? "bottomLeft" : "bottomRight";
        var firstUnfrozen = new Point(rows + 1, columns + 1).ToString();
        pane.SetAttributeValue("state", "frozen");
        pane.SetAttributeValue("activePane", active);
        pane.SetAttributeValue("xSplit", columns == 0 ? null : columns);
        pane.SetAttributeValue("ySplit", rows == 0 ? null : rows);
        pane.SetAttributeValue("topLeftCell", firstUnfrozen);
        foreach (var selection in selections) selection.Remove();
        if (rows > 0 && columns > 0)
        {
            pane.AddAfterSelf(
                new XElement(ns + "selection", new XAttribute("pane", "topRight")),
                new XElement(ns + "selection", new XAttribute("pane", "bottomLeft")),
                new XElement(ns + "selection", new XAttribute("pane", active),
                    new XAttribute("activeCell", firstUnfrozen), new XAttribute("sqref", firstUnfrozen)));
        }
        else pane.AddAfterSelf(new XElement(ns + "selection", new XAttribute("pane", active),
            new XAttribute("activeCell", firstUnfrozen), new XAttribute("sqref", firstUnfrozen)));
    }

    static IReadOnlyList<string> Merge(XElement sheet, CellRange range)
    {
        Require(range.Count is > 1 and <= MaxCellsPerOperation, "请选择可合并的多个单元格。");
        var merges = Merges(sheet);
        if (merges.Any(item => item.Range == range)) return [];
        Require(!merges.Any(item => item.Range.Overlaps(range)), "该范围与已有合并区域重叠。", 409);
        var grid = new Grid(sheet);
        Require(!SpecialFormulaRanges(grid).Any(range.Overlaps) &&
            !grid.Existing.Any(item => item.Point != range.Start && range.Contains(item.Point) && HasValue(item.Cell)),
            "只有左上角可以包含值，合并会隐藏其他单元格的数据。", 409);
        var container = Element(sheet, "mergeCells") ?? AddToWorksheet(sheet, "mergeCells");
        container.Add(new XElement(sheet.Name.Namespace + "mergeCell", new XAttribute("ref", range.ToString())));
        container.SetAttributeValue("count", merges.Count + 1);
        grid.UpdateDimension();
        return [];
    }

    static void Split(XElement sheet, CellRange range)
    {
        var merges = Merges(sheet);
        var splitting = merges.Where(item => item.Range.Overlaps(range)).ToArray();
        if (splitting.Length == 0) return;
        Require(range.Count == 1 || splitting.All(item => range.Contains(item.Range)),
            "请选择完整的合并区域。", 409);
        var container = Element(sheet, "mergeCells")!;
        var grid = new Grid(sheet);
        foreach (var item in splitting) item.Element.Remove();
        var remaining = merges.Count - splitting.Length;
        if (remaining == 0 && !container.Elements().Any()) container.Remove();
        else container.SetAttributeValue("count", remaining);
        grid.UpdateDimension();
    }
}
