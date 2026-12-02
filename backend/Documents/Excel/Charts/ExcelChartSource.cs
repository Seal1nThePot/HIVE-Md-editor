using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Preview;

namespace Hive.Documents.Excel.Charts;

sealed record ExcelChartDatum(double? Number, string? Text, bool Hidden = false);

// Prefer the current sheet values for ordinary range references, including after a working edit.
// Workbook-defined names and other expressions retain their stored chart caches.
sealed class ExcelChartSource(OpenXmlPackage package, XElement workbook, Func<XElement, ExcelChartDatum> readCell)
{
    const int MaxSourceCells = 150_000;
    readonly Dictionary<string, Sheet?> loaded = new(StringComparer.OrdinalIgnoreCase);
    int remainingCells = MaxSourceCells;

    sealed record Sheet(Dictionary<(int Row, int Column), ExcelChartDatum> Cells, HashSet<int> HiddenRows,
        List<(int First, int Last)> HiddenColumns, HashSet<int> VisibleRows, bool DefaultHidden)
    {
        public bool Hidden(int row, int column) => (DefaultHidden ? !VisibleRows.Contains(row) : HiddenRows.Contains(row)) ||
            HiddenColumns.Any(range => range.First <= column && column <= range.Last);
    }

    public ExcelChartDatum[]? Read(string? reference, string owner, bool numeric, int maxPoints)
    {
        if (reference is not { Length: > 0 and <= 240 } || reference.Contains('[')) return null;
        var formula = reference.TrimStart('=');
        var bang = formula.LastIndexOf('!');
        var name = bang < 0 ? owner : formula[..bang];
        if (name.StartsWith('\'') && name.EndsWith('\'') && name.Length >= 2) name = name[1..^1].Replace("''", "'");
        var range = formula[(bang + 1)..].Replace("$", "").ToUpperInvariant();
        if (!ExcelFormulaEdit.TryRange(range, out var top, out var left, out var bottom, out var right) ||
            top != bottom && left != right || (long)(bottom - top + 1) * (right - left + 1) > maxPoints) return null;
        if (!loaded.TryGetValue(name, out var source)) loaded[name] = source = Load(name);
        if (source == null) return null;
        var points = new List<ExcelChartDatum>();
        for (var row = top; row <= bottom; row++)
            for (var column = left; column <= right; column++)
            {
                var point = source.Cells.GetValueOrDefault((row, column)) ?? new(null, null);
                points.Add(point with { Text = numeric && point.Number == null ? null : point.Text, Hidden = source.Hidden(row, column) });
            }
        return points.ToArray();
    }

    Sheet? Load(string name)
    {
        if (remainingCells == 0) return null;
        var declaration = workbook.Child("sheets").Children("sheet")
            .FirstOrDefault(item => string.Equals(item.Attr("name"), name, StringComparison.OrdinalIgnoreCase));
        var path = package.TypedLinkedPart(package.MainPart, declaration.Attr("id"), "worksheet");
        if (path == null) return null;
        using var reader = package.OpenXml(path);
        if (reader?.MoveToContent() != XmlNodeType.Element || reader.LocalName != "worksheet") return null;
        var sheet = new Sheet([], [], [], [], false);
        var defaultHidden = false;
        var nextRow = 1;
        var nextColumn = 1;
        var row = 0;
        while (reader.Read())
        {
            if (reader.NodeType != XmlNodeType.Element) continue;
            if (reader.Depth == 1 && reader.LocalName == "sheetFormatPr") defaultHidden = Enabled(reader.GetAttribute("zeroHeight"));
            if (reader.Depth == 2 && reader.LocalName == "col" && Enabled(reader.GetAttribute("hidden")))
                sheet.HiddenColumns.Add((reader.GetAttribute("min").Integer(), reader.GetAttribute("max").Integer()));
            if (reader.Depth == 2 && reader.LocalName == "row")
            {
                row = reader.GetAttribute("r").Integer(nextRow);
                nextRow = row + 1;
                nextColumn = 1;
                if (Enabled(reader.GetAttribute("hidden"))) sheet.HiddenRows.Add(row);
                else sheet.VisibleRows.Add(row);
            }
            if (reader.Depth != 3 || reader.LocalName != "c") continue;
            if (--remainingCells <= 0) return null;
            using var element = reader.ReadSubtree();
            var cell = XElement.Load(element, LoadOptions.PreserveWhitespace);
            if (cell.Attr("r") is { } address)
            {
                if (!ExcelPreview.Position(address, out var cellRow, out nextColumn) || cellRow != row) continue;
            }
            sheet.Cells.TryAdd((row, nextColumn++), readCell(cell));
        }
        return sheet with { DefaultHidden = defaultHidden };
    }

    static bool Enabled(string? value) => value is "1" or "true";
}
