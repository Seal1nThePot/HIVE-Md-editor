using System.Text.Json.Nodes;
using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Excel.Editing;
using Hive.Documents.Preview;
using static Hive.J;
using Point = Hive.Documents.Excel.Editing.ExcelDailyEdit.Point;

namespace Hive.Documents.Excel;

sealed record ExcelFitSourceRequest(string SheetId, string Axis, int[] Indices, ExcelMerge? WrapRange)
{
    public static ExcelFitSourceRequest Read(JsonNode payload)
    {
        Require(payload is JsonObject fields && fields.All(field => field.Key is "sheetId" or "axis" or "indices" or "wrapRange"),
            "Excel 自动适应参数无效。");
        var sheetId = payload.S("sheetId");
        var axis = payload.S("axis");
        var rows = axis == "row";
        Require(sheetId.Length is > 0 and <= 24 && axis is "row" or "column" && payload["indices"] is JsonArray,
            "Excel 自动适应参数无效。");
        var indices = (JsonArray)payload["indices"]!;
        var limit = rows ? ExcelViewportRequest.MaxRows : ExcelViewportRequest.MaxColumns;
        Require(indices.Count > 0 && indices.Count <= limit, $"每次最多可自动适应 {limit} {(rows ? "行" : "列")}。", 413);
        var maximum = rows ? ExcelDailyEdit.MaxRows : ExcelDailyEdit.MaxColumns;
        var selected = new HashSet<int>();
        foreach (var node in indices)
        {
            Require(node is JsonValue && ((JsonValue)node).TryGetValue<int>(out _) && (int)node >= 1 && (int)node <= maximum,
                "Excel 自动适应行列超出工作表范围。");
            Require(selected.Add((int)node), "Excel 自动适应包含重复行列。");
        }
        var ordered = selected.Order().ToArray();
        ExcelMerge? wrapRange = null;
        if (payload["wrapRange"] is { } wrap)
        {
            Require(rows && wrap is JsonObject { Count: 4 } && wrap["top"].IsInt() && wrap["left"].IsInt() &&
                wrap["bottom"].IsInt() && wrap["right"].IsInt(), "Excel 换行测量选区无效。");
            var top = wrap.I("top");
            var bottom = wrap.I("bottom");
            var left = wrap.I("left");
            var right = wrap.I("right");
            Require(top == ordered[0] && bottom == ordered[^1] && bottom - top + 1 == ordered.Length &&
                left >= 1 && right >= left && right <= ExcelDailyEdit.MaxColumns, "Excel 换行测量选区无效。");
            wrapRange = new(top, left, bottom, right);
        }
        return new(sheetId, axis, ordered, wrapRange);
    }
}

sealed record ExcelFitTrack(int Index, double Pixels);
sealed record ExcelFitEntry(int Index, string Text, bool Wrap, bool Bold, bool Italic, double? ColumnWidth, string? FontFamily, double? FontSize);
sealed record ExcelFitSource(string SheetId, string Axis, int Generation, int Revision, double DefaultPixels,
    ExcelFitTrack[] Tracks, List<ExcelFitEntry> Entries);

sealed partial class ExcelPreview
{
    const int MaxFitContent = 20_000;

    public ExcelFitSource ReadFitSource(ExcelFitSourceRequest request, int generation, int revision, CancellationToken cancel)
    {
        var workbook = package.RequiredXml(package.MainPart, "workbook");
        ReadWorkbookSettings(workbook);
        var declaration = VisibleSheet(workbook, request.SheetId);
        var path = package.LinkedPart(package.MainPart, declaration.Attr("id"));
        Require(path != null, "Excel 工作簿缺少工作表关系。", 422);
        var rows = request.Axis == "row";
        var bounds = rows ? new ExcelMerge(request.Indices[0], 1, request.Indices[^1], ExcelDailyEdit.MaxColumns)
            : new ExcelMerge(1, request.Indices[0], ExcelDailyEdit.MaxRows, request.Indices[^1]);
        var layout = ReadWindowLayout(path, bounds, wantFilter: false, cancel, merge => request.Indices.Any(index =>
            rows ? index >= merge.Row && index <= merge.LastRow : index >= merge.Column && index <= merge.LastColumn));
        var widths = new double[ExcelDailyEdit.MaxColumns + 1];
        System.Array.Fill(widths, layout.DefaultWidth ?? 84);
        foreach (var span in layout.Columns)
            for (var column = span.First; column <= span.Last; column++)
            {
                if (span.Hidden) widths[column] = 0;
                else if (span.Width is double width && widths[column] != 0) widths[column] = width;
            }

        var defaultPixels = rows ? layout.DefaultHeight ?? 23 : layout.DefaultWidth ?? 84;
        var wrap = request.WrapRange;
        var mergedWidths = new Dictionary<Point, double>();
        if (wrap != null)
        {
            foreach (var merge in layout.Merges.Where(merge => merge.Row >= wrap.Row && merge.Row <= wrap.LastRow &&
                merge.Column >= wrap.Column && merge.Column <= wrap.LastColumn))
            {
                Require(merge.Row == merge.LastRow, "选区包含跨行合并单元格，请手动调整行高。", 413);
                var width = 0d;
                for (var column = merge.Column; column <= merge.LastColumn; column++) width += widths[column];
                mergedWidths.TryAdd(new(merge.Row, merge.Column), width);
            }
        }
        var tracks = request.Indices.Where(index => rows ? !layout.ZeroHeight : widths[index] > 0)
            .ToDictionary(index => index, index => rows ? defaultPixels : widths[index]);
        var cells = ReadFitCells(path, rows, request.Indices, widths, layout, tracks, defaultPixels, cancel, wrap, mergedWidths);
        ReadWindowStrings(cells.Select(item => item.Cell), cancel);
        ReadStyles(ReadRelated("styles"));
        var entries = new List<ExcelFitEntry>(cells.Count);
        foreach (var (point, element) in cells)
        {
            cancel.ThrowIfCancellationRequested();
            var cell = ReadCell(declaration.Attr("name") ?? "工作表", element, point.Row, point.Column, editable: false);
            if (cell.Text.Length == 0 || cell.FormulaStatus is "skipped" or "unverified") continue;
            entries.Add(new(rows ? point.Row : point.Column, cell.Text, wrap != null || cell.Style?.Wrap == true, cell.Style?.Bold == true,
                cell.Style?.Italic == true, rows ? mergedWidths.GetValueOrDefault(point, widths[point.Column]) : null,
                cell.Style?.FontFamily ?? defaultFontFamily, cell.Style?.FontSize ?? defaultFontSize));
        }
        return new(request.SheetId, request.Axis, generation, revision, defaultPixels,
            tracks.OrderBy(track => track.Key).Select(track => new ExcelFitTrack(track.Key, track.Value)).ToArray(), entries);
    }

    static (int First, int Last)[] MergeIntervals(int index, bool rows, List<ExcelMerge> merges)
    {
        var sorted = merges.Where(merge => rows ? index >= merge.Row && index <= merge.LastRow : index >= merge.Column && index <= merge.LastColumn)
            .Select(merge => rows ? (First: merge.Column, Last: merge.LastColumn) : (First: merge.Row, Last: merge.LastRow))
            .OrderBy(span => span.First);
        var result = new List<(int First, int Last)>();
        foreach (var span in sorted)
        {
            if (result.Count != 0 && span.First <= result[^1].Last)
                result[^1] = (result[^1].First, Math.Max(result[^1].Last, span.Last));
            else result.Add(span);
        }
        return result.ToArray();
    }

    static bool IsMerged((int First, int Last)[] intervals, int index)
    {
        var low = 0;
        var high = intervals.Length - 1;
        while (low <= high)
        {
            var middle = (low + high) / 2;
            if (intervals[middle].First > index) high = middle - 1;
            else if (intervals[middle].Last < index) low = middle + 1;
            else return true;
        }
        return false;
    }

    List<(Point Point, XElement Cell)> ReadFitCells(string path, bool rows, int[] indices, double[] widths,
        WindowLayout layout, Dictionary<int, double> tracks, double defaultPixels, CancellationToken cancel,
        ExcelMerge? wrap, Dictionary<Point, double> mergedWidths)
    {
        var cells = new List<(Point, XElement)>();
        var selected = indices.ToHashSet();
        var merged = indices.ToDictionary(index => index, index => MergeIntervals(index, rows, layout.Merges));
        using var reader = OpenWorksheet(path);
        var ns = reader.NamespaceURI;
        while (reader.Read() && !(reader.NodeType == XmlNodeType.Element && reader.Depth == 1 &&
            reader.LocalName == "sheetData" && reader.NamespaceURI == ns)) cancel.ThrowIfCancellationRequested();
        if (reader.EOF) return cells;
        using var data = reader.ReadSubtree();
        var row = 0;
        var nextRow = 1;
        var nextColumn = 1;
        while (!data.EOF)
        {
            if (data.NodeType == XmlNodeType.Element && data.NamespaceURI == ns)
            {
                if (data.Depth == 1 && data.LocalName == "row")
                {
                    cancel.ThrowIfCancellationRequested();
                    row = data.GetAttribute("r").Integer(nextRow);
                    nextRow = row + 1;
                    nextColumn = 1;
                    var height = data.GetAttribute("ht").Number();
                    var hidden = XmlFlag(data.GetAttribute("hidden")) || layout.ZeroHeight && height == null;
                    var chosen = !rows || selected.Contains(row);
                    var fixedHeight = wrap != null && height != null && data.GetAttribute("customHeight") is not ("0" or "false");
                    if (rows && chosen)
                    {
                        if (hidden || fixedHeight) tracks.Remove(row);
                        else tracks[row] = height is double size ? RowHeight(size) : defaultPixels;
                    }
                    if (hidden || fixedHeight || !chosen)
                    {
                        data.Skip();
                        continue;
                    }
                }
                else if (data.Depth == 2 && data.LocalName == "c")
                {
                    if (data.GetAttribute("r") is { } address)
                        Require(Position(address, out var referencedRow, out nextColumn) && referencedRow == row,
                            "Excel 单元格位置无效。", 422);
                    var column = nextColumn++;
                    var axisIndex = rows ? row : column;
                    if (column is < 1 or > ExcelDailyEdit.MaxColumns || widths[column] == 0 || !selected.Contains(axisIndex) ||
                        (wrap != null && (column < wrap.Column || column > wrap.LastColumn)) ||
                        (IsMerged(merged[axisIndex], rows ? column : row) && !mergedWidths.ContainsKey(new(row, column))) || data.IsEmptyElement)
                    {
                        data.Skip();
                        continue;
                    }
                    var content = ReadElement(data);
                    if (content.Child("is") != null || content.Child("v") is { Value.Length: > 0 })
                    {
                        Require(cells.Count < MaxFitContent, "自动适应内容超过 20,000 个单元格，请缩小所选行列。", 413);
                        cells.Add((new(row, column), content));
                    }
                }
            }
            if (!data.Read()) break;
        }
        return cells;
    }
}
