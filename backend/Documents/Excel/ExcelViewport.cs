using System.Globalization;
using System.Text.Json.Nodes;
using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Excel.Editing;
using Hive.Documents.Preview;
using static Hive.J;
using Point = Hive.Documents.Excel.Editing.ExcelDailyEdit.Point;

namespace Hive.Documents.Excel;

sealed record ExcelViewportRequest(string SheetId, int Top, int Left, int Bottom, int Right, int? FilterColumn)
{
    public const int MaxRows = 300;
    public const int MaxColumns = 100;
    public const int MaxCells = 20_000;
    public ExcelMerge Bounds => new(Top, Left, Bottom, Right);

    public static ExcelViewportRequest Read(JsonNode payload)
    {
        var fields = payload as JsonObject;
        Require(fields != null && fields.All(field =>
            field.Key is "sheetId" or "top" or "left" or "bottom" or "right" or "filterColumn"),
            "Excel 视口参数无效。");
        var id = payload.S("sheetId");
        Require(id.Length is > 0 and <= 24, "Excel 工作表标识无效。");
        var top = Axis("top", ExcelDailyEdit.MaxRows);
        var bottom = Axis("bottom", ExcelDailyEdit.MaxRows);
        var left = Axis("left", ExcelDailyEdit.MaxColumns);
        var right = Axis("right", ExcelDailyEdit.MaxColumns);
        var height = bottom - top + 1;
        var width = right - left + 1;
        Require(height > 0 && width > 0, "Excel 视口的起点必须位于终点之前。");
        Require(height <= MaxRows && width <= MaxColumns && (long)height * width <= MaxCells, "Excel 视口范围过大。", 413);
        int? column = fields.ContainsKey("filterColumn") ? Axis("filterColumn", ExcelDailyEdit.MaxColumns) : null;
        return new(id, top, left, bottom, right, column);

        int Axis(string key, int limit)
        {
            var value = payload.I(key, -1);
            Require(payload[key].IsInt() && value >= 1 && value <= limit, "Excel 视口地址超出工作表范围。");
            return value;
        }
    }
}

sealed record ExcelViewport(string SheetId, int Top, int Left, int Bottom, int Right, int Generation, int Revision,
    bool Editable, List<ExcelCell> Cells, List<ExcelMerge> Merges, ExcelMerge[] Blocked, Dictionary<int, double> Widths,
    Dictionary<int, double> Heights, int[] HiddenRows, int[] HiddenColumns, ExcelFreeze? Freeze, double? DefaultWidth,
    double? DefaultHeight, ExcelFilterColumn? FilterColumn, int[] ManualRows);

sealed class ExcelViewportCache
{
    string? copyPath;
    readonly Dictionary<string, ExcelMerge[]> formulaRanges = new(StringComparer.Ordinal);

    public void UseCopy(string path)
    {
        if (copyPath == path) return;
        copyPath = path;
        formulaRanges.Clear();
    }

    public ExcelMerge[]? FormulaRanges(string part) => formulaRanges.GetValueOrDefault(part);

    public void RememberFormulaRanges(string part, ExcelMerge[] ranges)
    {
        if (formulaRanges.Count >= 3) formulaRanges.Clear();
        formulaRanges[part] = ranges;
    }
}

sealed partial class ExcelPreview
{
    sealed record ColumnSpan(int First, int Last, double? Width, bool Hidden);
    sealed record WindowCell(XElement Content, bool HiddenRow);
    sealed class WindowLayout(XNamespace ns)
    {
        public ExcelFreeze? Freeze { get; set; }
        public double? DefaultWidth { get; set; }
        public double? DefaultHeight { get; set; }
        public bool ZeroHeight { get; set; }
        public bool Protected { get; set; }
        public XElement? Filter { get; set; }
        public XElement Conditions { get; } = new(ns + "worksheet");
        public List<ExcelMerge> Merges { get; } = [];
        public List<ColumnSpan> Columns { get; } = [];
    }

    public ExcelViewport ReadViewport(ExcelViewportRequest request, int generation, int revision, ExcelViewportCache cache, CancellationToken cancel)
    {
        var workbook = package.RequiredXml(package.MainPart, "workbook");
        ReadWorkbookSettings(workbook);
        var declaration = VisibleSheet(workbook, request.SheetId);
        var path = package.LinkedPart(package.MainPart, declaration.Attr("id"));
        Require(path != null, "Excel 工作簿缺少工作表关系。", 422);
        var name = declaration.Attr("name");
        var bounds = request.Bounds;
        var layout = ReadWindowLayout(path, bounds, request.FilterColumn != null, cancel);
        var editable = offerEdits && !package.Signed && !ExcelLocalEdit.IsWorkbookReadOnly(workbook) &&
            !layout.Protected && name is { Length: > 0 and <= 31 } && StableId(declaration) != null;
        var anchors = layout.Merges.Select(merge => new Point(merge.Row, merge.Column)).ToHashSet();
        var filterScope = ExcelDailyEdit.ViewportFilterScope(layout.Filter, request.FilterColumn);
        var widths = new Dictionary<int, double>();
        var heights = new Dictionary<int, double>();
        var manualRows = new HashSet<int>();
        var hiddenColumns = new HashSet<int>();
        var hiddenRows = layout.ZeroHeight ? Enumerable.Range(request.Top, request.Bottom - request.Top + 1).ToHashSet() : [];
        foreach (var column in layout.Columns)
        {
            for (var i = Math.Max(column.First, bounds.Column); i <= Math.Min(column.Last, bounds.LastColumn); i++)
            {
                if (column.Width is double width) widths[i] = width;
                if (column.Hidden) hiddenColumns.Add(i);
            }
        }

        var data = ReadWindowData(path, bounds, layout.ZeroHeight, anchors, filterScope, heights, manualRows, hiddenRows, cache, cancel);
        ReadWindowStrings(data.Cells.Values.Select(cell => cell.Content), cancel);
        var styles = ReadRelated("styles");
        ReadStyles(styles);
        var conditional = new ExcelDailyEdit.ConditionalPreview(layout.Conditions, styles);
        var merged = MergedTracks(bounds, layout.Merges);
        var blocked = BlockedTracks(bounds, data.Blocked);
        var hiddenAnchors = layout.Columns.Where(span => span.Hidden)
            .SelectMany(span => anchors.Where(anchor => anchor.Column >= span.First && anchor.Column <= span.Last)).ToHashSet();
        var cells = new List<ExcelCell>();
        foreach (var (point, value) in data.Cells)
        {
            var inBounds = Contains(bounds, point);
            var anchor = anchors.Contains(point);
            if (!inBounds && !anchor) continue;
            var hidden = value.HiddenRow || hiddenColumns.Contains(point.Column) || hiddenAnchors.Contains(point);
            var cell = ReadCell(name ?? "工作表", value.Content, point.Row, point.Column, editable && !hidden);
            var overlay = cell.FormulaStatus is "skipped" or "unverified" ? null : conditional.StyleFor(value.Content, point, strings);
            var insideMerge = anchor || merged.Contains(point);
            var insideSpill = inBounds ? blocked[point.Row - bounds.Row, point.Column - bounds.Column] > 0 :
                data.Blocked.Any(range => Contains(range, point));
            if (insideMerge || insideSpill)
                cell = cell with { EditType = null, EditValue = null, Editable = cell.Editable && !insideSpill && (!insideMerge || anchor) };
            cells.Add(overlay == null ? cell : cell with { ConditionalStyle = overlay });
        }
        var filterColumn = filterScope == null ? null : ExcelDailyEdit.ReadViewportFilterColumn(layout.Filter!, filterScope,
            data.Cells.Where(item => Contains(filterScope, item.Key)).Select(item => item.Value.Content), strings, FilterLabel);
        return new(request.SheetId, request.Top, request.Left, request.Bottom, request.Right, generation, revision, editable, cells,
            layout.Merges, data.Blocked.ToArray(), widths, heights, hiddenRows.Order().ToArray(), hiddenColumns.Order().ToArray(),
            layout.Freeze, layout.DefaultWidth, layout.DefaultHeight, filterColumn, manualRows.Order().ToArray());
    }

    string FilterLabel(XElement cell, string value)
    {
        var index = cell.Attr("s").Integer(-1);
        return index >= 0 && index < styles.Count && cell.Attr("t") is null or "n" && cell.Child("v") is { } content
            ? Format(content.Value, styles[index].Format) : value;
    }

    static string? StableId(XElement sheet) =>
        uint.TryParse(sheet.Attr("sheetId"), NumberStyles.None, CultureInfo.InvariantCulture, out var id) && id > 0
            ? id.ToString(CultureInfo.InvariantCulture) : null;

    static XElement VisibleSheet(XElement workbook, string id)
    {
        var matches = workbook.Child("sheets").Children("sheet").Select((sheet, index) => (Sheet: sheet,
            Id: StableId(sheet) ?? $"preview-{index + 1}"))
            .Where(item => item.Id == id && item.Sheet.Attr("state") is not ("hidden" or "veryHidden")).Take(2).ToArray();
        Require(matches.Length == 1, "找不到可见的 Excel 工作表。", 404);
        return matches[0].Sheet;
    }

    XmlReader OpenWorksheet(string path)
    {
        var reader = package.OpenXml(path);
        Require(reader != null, "Excel 工作簿缺少工作表内容。", 422);
        try
        {
            Require(reader.MoveToContent() == XmlNodeType.Element && reader.LocalName == "worksheet",
                "找不到可见的 Excel 工作表。", 404);
            return reader;
        }
        catch
        {
            reader.Dispose();
            throw;
        }
    }

    static XElement ReadElement(XmlReader reader)
    {
        using var subtree = reader.ReadSubtree();
        return XElement.Load(subtree, LoadOptions.PreserveWhitespace);
    }

    WindowLayout ReadWindowLayout(string path, ExcelMerge bounds, bool wantFilter, CancellationToken cancel,
        Func<ExcelMerge, bool>? fitMerge = null)
    {
        using var reader = OpenWorksheet(path);
        var ns = reader.NamespaceURI;
        var result = new WindowLayout(ns);
        if (reader.IsEmptyElement) return result;
        reader.Read();
        while (!reader.EOF && reader.Depth != 0)
        {
            cancel.ThrowIfCancellationRequested();
            if (reader.NodeType == XmlNodeType.Element && reader.Depth == 1 && reader.NamespaceURI == ns)
            {
                switch (reader.LocalName)
                {
                    case "sheetFormatPr":
                        if (reader.GetAttribute("defaultColWidth").Number() is double width) result.DefaultWidth = ColumnWidth(width);
                        if (reader.GetAttribute("defaultRowHeight").Number() is double height) result.DefaultHeight = RowHeight(height);
                        result.ZeroHeight = XmlFlag(reader.GetAttribute("zeroHeight"));
                        break;
                    case "sheetViews":
                        var pane = ReadElement(reader).Child("sheetView").Child("pane");
                        if (pane.Attr("state") is "frozen" or "frozenSplit")
                            result.Freeze = new(FrozenCount(pane.Attr("ySplit"), ExcelDailyEdit.MaxRows),
                                FrozenCount(pane.Attr("xSplit"), ExcelDailyEdit.MaxColumns));
                        break;
                    case "cols":
                        foreach (var column in ReadElement(reader).Children("col"))
                        {
                            var first = Math.Clamp(column.Attr("min").Integer(1), 1, ExcelDailyEdit.MaxColumns);
                            var last = Math.Min(column.Attr("max").Integer(first), ExcelDailyEdit.MaxColumns);
                            var size = column.Attr("width").Number();
                            if (last >= first) result.Columns.Add(new(first, last, size == null ? null : ColumnWidth(size.Value),
                                XmlFlag(column.Attr("hidden"))));
                        }
                        break;
                    case "sheetProtection":
                        result.Protected |= reader.GetAttribute("sheet") is not ("0" or "false");
                        break;
                    case "mergeCells":
                        using (var merges = reader.ReadSubtree())
                            while (merges.Read())
                            {
                                if (merges.NodeType == XmlNodeType.Element && merges.Depth == 1 && merges.LocalName == "mergeCell" &&
                                    ParseRectangle(merges.GetAttribute("ref")) is { } rectangle &&
                                    (fitMerge?.Invoke(rectangle) ?? Intersects(rectangle, bounds)))
                                {
                                    Require(result.Merges.Count < ExcelViewportRequest.MaxCells, "Excel 视口包含过多合并单元格。", 413);
                                    result.Merges.Add(rectangle);
                                }
                            }
                        break;
                    case "conditionalFormatting":
                        if (fitMerge == null && IntersectsScope(reader.GetAttribute("sqref"), bounds, result.Merges))
                            result.Conditions.Add(ReadElement(reader));
                        break;
                    case "extLst" when fitMerge == null:
                        using (var extensions = reader.ReadSubtree())
                        {
                            var extensionRules = new XElement(XName.Get("extLst", ns));
                            while (extensions.Read())
                                if (extensions.NodeType == XmlNodeType.Element && extensions.LocalName == "cfRule" &&
                                    extensions.GetAttribute("priority") is { } priority)
                                    extensionRules.Add(new XElement("cfRule", new XAttribute("priority", priority)));
                            if (extensionRules.HasElements) result.Conditions.Add(extensionRules);
                        }
                        break;
                    case "autoFilter" when wantFilter:
                        result.Filter = ReadElement(reader);
                        break;
                    default:
                        reader.Skip();
                        continue;
                }
            }
            reader.Read();
        }
        return result;
    }

    (Dictionary<Point, WindowCell> Cells, HashSet<ExcelMerge> Blocked) ReadWindowData(string path, ExcelMerge bounds, bool zeroHeight,
        HashSet<Point> anchors, ExcelMerge? filter, Dictionary<int, double> heights, HashSet<int> manualRows, HashSet<int> hiddenRows, ExcelViewportCache cache,
        CancellationToken cancel)
    {
        var cells = new Dictionary<Point, WindowCell>();
        var blocked = new HashSet<ExcelMerge>();
        var indexed = cache.FormulaRanges(path);
        HashSet<ExcelMerge>? index = indexed != null ? null : [];
        if (indexed != null) blocked.UnionWith(indexed.Where(IsBlocked));
        Require(blocked.Count <= ExcelViewportRequest.MaxCells, "Excel 视口包含过多特殊公式区域。", 413);
        var anchorRows = anchors.Select(point => point.Row).ToHashSet();
        using var reader = OpenWorksheet(path);
        var ns = reader.NamespaceURI;
        while (reader.Read() && !(reader.NodeType == XmlNodeType.Element && reader.Depth == 1 &&
            reader.LocalName == "sheetData" && reader.NamespaceURI == ns)) cancel.ThrowIfCancellationRequested();
        if (reader.EOF) return (cells, blocked);
        using var data = reader.ReadSubtree();
        var row = 0;
        var nextRow = 1;
        var nextColumn = 1;
        var hidden = false;
        while (!data.EOF)
        {
            if (data.NodeType != XmlNodeType.Element || data.NamespaceURI != ns)
            {
                if (!data.Read()) break;
                continue;
            }
            switch (data.Depth)
            {
                case 1 when data.LocalName == "row":
                    cancel.ThrowIfCancellationRequested();
                    row = data.GetAttribute("r").Integer(nextRow);
                    nextRow = row is > 0 and < ExcelDailyEdit.MaxRows ? row + 1 : ExcelDailyEdit.MaxRows + 1;
                    nextColumn = 1;
                    var height = data.GetAttribute("ht").Number();
                    hidden = XmlFlag(data.GetAttribute("hidden")) || zeroHeight && height == null;
                    if (row >= bounds.Row && row <= bounds.LastRow)
                    {
                        if (height is double size)
                        {
                            heights[row] = RowHeight(size);
                            if (data.GetAttribute("customHeight") is not ("0" or "false")) manualRows.Add(row);
                        }
                        if (hidden) hiddenRows.Add(row);
                        else hiddenRows.Remove(row);
                    }
                    else if (indexed != null && !anchorRows.Contains(row) && (filter == null || row < filter.Row || row > filter.LastRow))
                    {
                        data.Skip();
                        continue;
                    }
                    break;
                case 2 when data.LocalName == "c":
                    if (data.GetAttribute("r") is { } address)
                        Require(Position(address, out var referencedRow, out nextColumn) && referencedRow == row,
                            "Excel 单元格位置无效。", 422);
                    var point = new Point(row, nextColumn++);
                    if (!Contains(bounds, point) && !anchors.Contains(point) && (filter == null || !Contains(filter, point)))
                    {
                        if (indexed != null)
                        {
                            data.Skip();
                            continue;
                        }
                        break;
                    }
                    var cell = ReadElement(data);
                    Require(cells.TryAdd(point, new(cell, hidden)), "Excel 工作表含有重复单元格。", 422);
                    if (indexed == null) AddBlocked(cell.Child("f").Attr("ref"));
                    break;
                case 3 when indexed == null && data.LocalName == "f":
                    AddBlocked(data.GetAttribute("ref"));
                    break;
            }
            if (!data.Read()) break;
        }
        if (index != null) cache.RememberFormulaRanges(path, index.ToArray());
        return (cells, blocked);

        void AddBlocked(string? reference)
        {
            if (ParseRectangle(reference) is not { } rectangle) return;
            if (index != null && index.Add(rectangle) && index.Count > ExcelViewportRequest.MaxCells) index = null;
            if (!IsBlocked(rectangle)) return;
            blocked.Add(rectangle);
            Require(blocked.Count <= ExcelViewportRequest.MaxCells, "Excel 视口包含过多特殊公式区域。", 413);
        }

        bool IsBlocked(ExcelMerge rectangle) => Intersects(rectangle, bounds) || anchors.Any(anchor => Contains(rectangle, anchor));
    }

    void ReadWindowStrings(IEnumerable<XElement> cells, CancellationToken cancel)
    {
        var indices = cells.Where(cell => cell.Attr("t") == "s").Select(cell => cell.Child("v")?.Value.Integer(-1) ?? -1)
            .Where(index => index >= 0).ToHashSet();
        if (indices.Count == 0) return;
        var largest = indices.Max();
        Require(largest < 100_000, "Excel 共享文本超过当前预览上限。", 413);
        strings = new string[largest + 1];
        plainStrings = new bool[largest + 1];
        var part = package.PartOfType(package.MainPart, "sharedStrings");
        using var reader = part == null ? null : package.OpenXml(part);
        Require(reader?.MoveToContent() == XmlNodeType.Element && reader.LocalName == "sst", "Excel 共享文本索引无效。", 422);
        var index = -1;
        while (reader.Read())
        {
            if (reader.NodeType != XmlNodeType.Element || reader.Depth != 1 || reader.LocalName != "si") continue;
            cancel.ThrowIfCancellationRequested();
            index++;
            if (!indices.Remove(index)) continue;
            var item = ReadElement(reader);
            strings[index] = RichText(item);
            plainStrings[index] = ExcelLocalEdit.SimpleText(item) != null;
            if (indices.Count == 0) break;
        }
        Require(indices.Count == 0, "Excel 共享文本索引无效。", 422);
    }

    static bool XmlFlag(string? value) => value is "1" or "true";
    static int FrozenCount(string? value, int limit) => value.Number() is double number && number == Math.Floor(number)
        ? (int)Math.Clamp(number, 0, limit - 1) : 0;

    static bool Contains(ExcelMerge rectangle, Point point) => point.Row >= rectangle.Row && point.Row <= rectangle.LastRow &&
        point.Column >= rectangle.Column && point.Column <= rectangle.LastColumn;

    static bool Intersects(ExcelMerge left, ExcelMerge right) => left.Row <= right.LastRow && left.LastRow >= right.Row &&
        left.Column <= right.LastColumn && left.LastColumn >= right.Column;

    static ExcelMerge? ParseRectangle(string? reference) => ExcelFormulaEdit.TryRange(reference, out var top, out var left, out var bottom, out var right)
        ? new(top, left, bottom, right) : null;

    static bool IntersectsScope(string? scope, ExcelMerge bounds, List<ExcelMerge> merges) =>
        scope?.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries)
            .Any(part => ParseRectangle(part) is { } rectangle && (Intersects(rectangle, bounds) ||
                merges.Any(merge => Contains(rectangle, new(merge.Row, merge.Column))))) == true;

    static HashSet<Point> MergedTracks(ExcelMerge bounds, List<ExcelMerge> merges)
    {
        var occupied = new HashSet<Point>();
        foreach (var merge in merges)
            for (var row = Math.Max(bounds.Row, merge.Row); row <= Math.Min(bounds.LastRow, merge.LastRow); row++)
                for (var col = Math.Max(bounds.Column, merge.Column); col <= Math.Min(bounds.LastColumn, merge.LastColumn); col++)
                    Require(occupied.Add(new(row, col)), "Excel 工作表含有重叠的合并区域。", 422);
        return occupied;
    }

    static int[,] BlockedTracks(ExcelMerge bounds, HashSet<ExcelMerge> blocked)
    {
        var rows = bounds.LastRow - bounds.Row + 1;
        var columns = bounds.LastColumn - bounds.Column + 1;
        var cells = new int[rows + 1, columns + 1];
        foreach (var rectangle in blocked.Where(rectangle => Intersects(rectangle, bounds)))
        {
            var r1 = Math.Max(rectangle.Row, bounds.Row) - bounds.Row;
            var r2 = Math.Min(rectangle.LastRow, bounds.LastRow) - bounds.Row + 1;
            var c1 = Math.Max(rectangle.Column, bounds.Column) - bounds.Column;
            var c2 = Math.Min(rectangle.LastColumn, bounds.LastColumn) - bounds.Column + 1;
            cells[r1, c1]++;
            cells[r2, c1]--;
            cells[r1, c2]--;
            cells[r2, c2]++;
        }
        for (var row = 0; row < rows; row++)
            for (var column = 0; column < columns; column++)
                cells[row, column] += (row == 0 ? 0 : cells[row - 1, column]) + (column == 0 ? 0 : cells[row, column - 1]) -
                    (row == 0 || column == 0 ? 0 : cells[row - 1, column - 1]);
        return cells;
    }
}
