using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    internal const int MaxRows = 1_048_576;
    internal const int MaxColumns = 16_384;
    internal const int MaxColumnWidth = 255;
    internal const int MaxRowHeight = 409;
    const int MaxCellsPerOperation = 100_000;
    const string UnsafeCell = "这个操作会改动合并、共享公式、数组公式或其他特殊单元格。";
    static readonly Regex EncodedText = new("_(?=[xX][0-9a-fA-F]{4}_)", RegexOptions.CultureInvariant);
    static readonly string[] WorksheetOrder =
    [
        "sheetPr", "dimension", "sheetViews", "sheetFormatPr", "cols", "sheetData", "sheetCalcPr",
        "sheetProtection", "protectedRanges", "scenarios", "autoFilter", "sortState", "dataConsolidate",
        "customSheetViews", "mergeCells", "phoneticPr", "conditionalFormatting", "dataValidations",
        "hyperlinks", "printOptions", "pageMargins", "pageSetup", "headerFooter", "rowBreaks", "colBreaks",
        "customProperties", "cellWatches", "ignoredErrors", "smartTags", "drawing", "legacyDrawing",
        "legacyDrawingHF", "picture", "oleObjects", "controls", "webPublishItems", "tableParts", "extLst",
    ];

    internal static IReadOnlyList<string> Apply(XDocument worksheet, string kind, JsonElement args,
        IReadOnlyList<string>? sharedStrings = null, bool date1904 = false)
    {
        var sheet = EditableWorksheet(worksheet);
        Object(args);
        return kind switch
        {
            "setCells" => SetCells(sheet, args),
            "fill" => Fill(sheet, args, copy: false),
            "copyCells" => Fill(sheet, args, copy: true),
            "resizeRows" => Layout(() => ResizeRows(sheet, args)),
            "resizeColumns" => Layout(() => ResizeColumns(sheet, args)),
            "autoFit" => Layout(() => AutoFit(sheet, args)),
            "freeze" => Layout(() => Freeze(sheet, args)),
            "merge" => Merge(sheet, Range(ReadString(args, "range"))),
            "split" => Layout(() => Split(sheet, Range(ReadString(args, "range")))),
            "sort" => Sort(sheet, args, sharedStrings, date1904),
            "filter" => Layout(() => Filter(sheet, args, sharedStrings)),
            "validation" => Layout(() => ChangeValidation(sheet, args)),
            "replace" => Replace(sheet, args, sharedStrings),
            _ => throw new ApiException("Excel 操作类型无效。", 400),
        };
    }

    static IReadOnlyList<string> Layout(Action operation)
    {
        operation();
        return [];
    }

    static XElement EditableWorksheet(XDocument worksheet)
    {
        var root = worksheet.Root;
        Require(root is not null && root.Name.LocalName == "worksheet", "找不到要编辑的工作表。", 404);
        Require(!ExcelLocalEdit.IsProtected(root), "这个工作表启用了编辑保护。", 409);
        return root;
    }

    static void Object(JsonElement value) =>
        Require(value.ValueKind == JsonValueKind.Object, "Excel 编辑参数无效。");

    static JsonElement Property(JsonElement obj, string name) =>
        obj.TryGetProperty(name, out var value) ? value : default;

    static string ReadString(JsonElement obj, string name)
    {
        var value = Property(obj, name);
        Require(value.ValueKind == JsonValueKind.String, $"Excel 参数 {name} 无效。");
        return value.GetString()!;
    }

    static string? OptionalString(JsonElement obj, string name)
    {
        var value = Property(obj, name);
        return value.ValueKind == JsonValueKind.Undefined ? null : ReadString(obj, name);
    }

    static int ReadInt(JsonElement obj, string name, int min, int max)
    {
        var value = Property(obj, name);
        var number = 0;
        Require(value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out number) && number >= min && number <= max,
            $"Excel 参数 {name} 超出范围。");
        return number;
    }

    static double ReadDouble(JsonElement obj, string name, double min, double max)
    {
        var value = Property(obj, name);
        double number = 0;
        Require(value.ValueKind == JsonValueKind.Number && value.TryGetDouble(out number) && number >= min && number <= max,
            $"Excel 参数 {name} 超出范围。");
        return number;
    }

    static bool ReadBool(JsonElement obj, string name, bool fallback = false)
    {
        var value = Property(obj, name);
        Require(value.ValueKind is JsonValueKind.Undefined or JsonValueKind.True or JsonValueKind.False, $"Excel 参数 {name} 无效。");
        return value.ValueKind == JsonValueKind.Undefined ? fallback : value.GetBoolean();
    }

    static XElement? Element(XElement node, string name) => node.Element(node.Name.Namespace + name);

    static XElement AddToWorksheet(XElement sheet, string name)
    {
        var child = new XElement(sheet.Name.Namespace + name);
        var order = System.Array.IndexOf(WorksheetOrder, name);
        var following = sheet.Elements().FirstOrDefault(element =>
            element.Name.Namespace == sheet.Name.Namespace && System.Array.IndexOf(WorksheetOrder, element.Name.LocalName) > order);
        if (following is null) sheet.Add(child);
        else following.AddBeforeSelf(child);
        return child;
    }

    static Point Address(string address)
    {
        Require(TryAddress(address, out var point), "Excel 单元格地址无效。");
        return point;
    }

    static bool TryAddress(string address, out Point point)
    {
        point = default;
        if (address.Length is < 2 or > 10 ||
            !ExcelPreview.Position(address.ToUpperInvariant(), out var row, out var column)) return false;
        point = new(row, column);
        return true;
    }

    static CellRange Range(string address)
    {
        Require(TryRange(address, out var range), "Excel 单元格范围无效。");
        return range;
    }

    static bool TryRange(string? address, out CellRange range)
    {
        range = default;
        if (address is null or { Length: > 21 }) return false;
        var split = address.IndexOf(':');
        if (!TryAddress(split < 0 ? address : address[..split], out var start) ||
            !TryAddress(split < 0 ? address : address[(split + 1)..], out var end) ||
            start.Row > end.Row || start.Column > end.Column) return false;
        range = new(start, end);
        return true;
    }

    static string ColumnName(int column)
    {
        Span<char> letters = stackalloc char[3];
        var end = letters.Length;
        while (column > 0)
        {
            column--;
            letters[--end] = (char)('A' + column % 26);
            column /= 26;
        }
        return new string(letters[end..]);
    }

    internal readonly record struct Point(int Row, int Column)
    {
        public override string ToString() => ColumnName(Column) + Row.ToString(CultureInfo.InvariantCulture);
    }

    readonly record struct CellRange(Point Start, Point End)
    {
        public int Height => End.Row - Start.Row + 1;
        public int Width => End.Column - Start.Column + 1;
        public long Count => (long)Height * Width;
        public bool Contains(Point point) =>
            point.Row >= Start.Row && point.Row <= End.Row && point.Column >= Start.Column && point.Column <= End.Column;
        public bool Contains(CellRange other) => Contains(other.Start) && Contains(other.End);
        public bool Overlaps(CellRange other) =>
            Start.Row <= other.End.Row && End.Row >= other.Start.Row &&
            Start.Column <= other.End.Column && End.Column >= other.Start.Column;
        public IEnumerable<Point> Points()
        {
            Require(Count <= MaxCellsPerOperation, "Excel 操作范围过大。", 413);
            for (var row = Start.Row; row <= End.Row; row++)
                for (var column = Start.Column; column <= End.Column; column++)
                    yield return new(row, column);
        }
        public override string ToString() => Start == End ? Start.ToString() : $"{Start}:{End}";
    }

    sealed class Grid
    {
        readonly XElement sheet;
        readonly XElement data;
        readonly SortedSet<int> rowNumbers = [];
        readonly Dictionary<int, XElement> rows = [];
        readonly Dictionary<int, SortedDictionary<int, XElement>> cellsByRow = [];
        public Grid(XElement sheet)
        {
            this.sheet = sheet;
            data = Element(sheet, "sheetData") ?? throw new ApiException("Excel 工作表缺少单元格区。", 409);
            var ns = sheet.Name.Namespace;
            var previousRow = 0;
            foreach (var row in data.Elements(ns + "row"))
            {
                var number = row.Attribute("r")?.Value.Integer() ?? 0;
                Require(number > previousRow && number <= MaxRows, "工作表的行地址缺失或顺序异常。", 409);
                previousRow = number;
                rows.Add(number, row);
                rowNumbers.Add(number);
                var rowCells = cellsByRow[number] = [];
                var previousColumn = 0;
                foreach (var cell in row.Elements(ns + "c"))
                {
                    Require(TryAddress(cell.Attribute("r")?.Value ?? "", out var point) &&
                        point.Row == number && point.Column > previousColumn, "工作表的单元格地址缺失或顺序异常。", 409);
                    previousColumn = point.Column;
                    rowCells.Add(point.Column, cell);
                }
            }
        }

        public IEnumerable<KeyValuePair<int, XElement>> Rows =>
            rowNumbers.Select(number => KeyValuePair.Create(number, rows[number]));

        public IEnumerable<(Point Point, XElement Cell)> Existing =>
            cellsByRow.SelectMany(row => row.Value.Select(cell => (new Point(row.Key, cell.Key), cell.Value)));

        public XElement? Get(Point point) => cellsByRow.GetValueOrDefault(point.Row)?.GetValueOrDefault(point.Column);

        public XElement Row(int number)
        {
            if (rows.TryGetValue(number, out var row)) return row;
            row = new XElement(sheet.Name.Namespace + "row", new XAttribute("r", number));
            var followingNumber = number == MaxRows ? 0 : rowNumbers.GetViewBetween(number + 1, MaxRows).Min;
            var following = rows.GetValueOrDefault(followingNumber);
            if (following is null) data.Add(row);
            else following.AddBeforeSelf(row);
            rows[number] = row;
            rowNumbers.Add(number);
            cellsByRow[number] = [];
            return row;
        }

        public void Put(Point point, XElement? cell)
        {
            var old = Get(point);
            if (cell is null)
            {
                if (old is null) return;
                old.Remove();
                cellsByRow[point.Row].Remove(point.Column);
                rows[point.Row].Attribute("spans")?.Remove();
                return;
            }
            cell.SetAttributeValue("r", point.ToString());
            var row = Row(point.Row);
            var rowCells = cellsByRow[point.Row];
            if (old is null)
            {
                var following = rowCells.FirstOrDefault(item => item.Key > point.Column).Value ??
                    row.Elements().FirstOrDefault(element => element.Name != sheet.Name.Namespace + "c");
                if (following is null) row.Add(cell);
                else following.AddBeforeSelf(cell);
            }
            else old.ReplaceWith(cell);
            rowCells[point.Column] = cell;
            row.Attribute("spans")?.Remove();
        }

        public void UpdateDimension()
        {
            Point? start = null;
            Point end = default;
            void Include(Point point)
            {
                start = start is { } current
                    ? new Point(Math.Min(current.Row, point.Row), Math.Min(current.Column, point.Column)) : point;
                end = new Point(Math.Max(end.Row, point.Row), Math.Max(end.Column, point.Column));
            }
            foreach (var (point, _) in Existing) Include(point);
            foreach (var (range, _) in Merges(sheet))
            {
                Include(range.Start);
                Include(range.End);
            }
            var dimension = Element(sheet, "dimension") ?? AddToWorksheet(sheet, "dimension");
            dimension.SetAttributeValue("ref", start is { } first ? new CellRange(first, end).ToString() : "A1");
        }
    }

    static IReadOnlyList<(CellRange Range, XElement Element)> Merges(XElement sheet) =>
        (Element(sheet, "mergeCells")?.Elements(sheet.Name.Namespace + "mergeCell") ?? [])
            .Select(element =>
            {
                Require(TryRange(element.Attribute("ref")?.Value, out var range), "工作表的合并区域地址无效。", 409);
                return (range, element);
            }).ToArray();

    static bool IsSpecialFormula(XElement formula) => formula.HasAttributes;

    static IReadOnlyList<CellRange> SpecialFormulaRanges(Grid grid) => grid.Existing
        .Select(item => Element(item.Cell, "f")?.Attribute("ref")?.Value)
        .Where(address => address is not null)
        .Select(address =>
        {
            Require(TryRange(address, out var range), "工作表的公式区域地址无效。", 409);
            return range;
        }).ToArray();

    static bool HasValue(XElement? cell) => cell?.Elements().Any(element =>
        element.Name.Namespace == cell.Name.Namespace && element.Name.LocalName is "f" or "v" or "is") == true;

    static void RequireEditableCell(XElement? cell)
    {
        if (cell is null) return;
        Require(cell.Attributes().All(attribute => attribute.IsNamespaceDeclaration ||
            attribute.Name.Namespace == XNamespace.None && attribute.Name.LocalName is "r" or "s" or "t") &&
            cell.Elements().All(element => element.Name.Namespace == cell.Name.Namespace &&
                (element.Name.LocalName is "v" or "is" ||
                element.Name.LocalName == "f" && !IsSpecialFormula(element))), UnsafeCell, 409);
        Require(Element(cell, "is") is not { } inline || ExcelLocalEdit.SimpleText(inline) is not null,
            "这个单元格包含富文本，无法安全覆盖。", 409);
    }

    static string ValidXmlText(string value, int max)
    {
        Require(value.Length <= max, "Excel 内容超过长度上限。", 413);
        try { return XmlConvert.VerifyXmlChars(value); }
        catch (XmlException) { throw new ApiException("Excel 内容包含不支持的字符。", 400); }
    }

    static XElement? WithValue(XNamespace ns, XElement? prior, string type, string? value)
    {
        var cell = new XElement(ns + "c");
        if (prior?.Attribute("s") is { } style) cell.Add(new XAttribute(style));
        switch (type)
        {
            case "blank":
                return cell.HasAttributes ? cell : null;
            case "number":
                var number = value?.Trim();
                Require(number.Number() is not null, "请输入有效数字，小数点用英文句点。");
                cell.Add(new XElement(ns + "v", number));
                break;
            case "text":
                Require(value is not null, "请输入 Excel 文本。");
                var literal = EncodedText.Replace(ValidXmlText(value, 32_767), "_x005F_").Replace("\r", "_x000D_");
                cell.SetAttributeValue("t", "inlineStr");
                cell.Add(new XElement(ns + "is", new XElement(ns + "t", new XAttribute(XNamespace.Xml + "space", "preserve"), literal)));
                break;
            case "boolean":
                var boolean = value?.Trim().ToUpperInvariant();
                Require(boolean is "1" or "0" or "TRUE" or "FALSE", "请输入有效的逻辑值。");
                cell.SetAttributeValue("t", "b");
                cell.Add(new XElement(ns + "v", boolean is "1" or "TRUE" ? "1" : "0"));
                break;
            case "formula":
                Require(!string.IsNullOrWhiteSpace(value), "请输入 Excel 公式。");
                var expression = (value.StartsWith('=') ? value[1..] : value).Trim();
                Require(expression.Length > 0 && !expression.StartsWith('='), "请输入有效的 Excel 公式。");
                cell.Add(new XElement(ns + "f", ValidXmlText(expression, 8_192)));
                break;
            default:
                throw new ApiException("Excel 单元格类型无效。", 400);
        }
        return cell;
    }

    static IReadOnlyList<string> SetCells(XElement sheet, JsonElement args)
    {
        var input = Property(args, "cells");
        Require(input.ValueKind == JsonValueKind.Array && input.GetArrayLength() is > 0 and <= MaxCellsPerOperation,
            "Excel 单元格列表为空或过大。");
        var formulaOrigin = OptionalString(args, "formulaOrigin") is { } source ? Address(source) : (Point?)null;
        var foundOrigin = false;
        var grid = new Grid(sheet);
        var merges = Merges(sheet);
        var special = SpecialFormulaRanges(grid);
        var changes = new Dictionary<Point, XElement?>();
        foreach (var item in input.EnumerateArray())
        {
            Object(item);
            var point = Address(ReadString(item, "address"));
            Require(!changes.ContainsKey(point), "Excel 编辑包含重复地址。");
            Require(!merges.Any(merge => merge.Range.Contains(point) && merge.Range.Start != point) &&
                !special.Any(range => range.Contains(point)), UnsafeCell, 409);
            var previous = grid.Get(point);
            RequireEditableCell(previous);
            var type = ReadString(item, "type");
            var value = OptionalString(item, "value");
            if (formulaOrigin is { } origin && type == "formula")
            {
                if (point == origin) foundOrigin = true;
                else if (value != null) value = MoveRelativeFormula(ValidXmlText(value, 8_193), origin, point);
            }
            changes.Add(point, WithValue(sheet.Name.Namespace, previous, type, value));
        }
        Require(formulaOrigin == null || foundOrigin, "批量公式的起始单元格必须是本次编辑的公式。");
        return WriteCells(grid, changes);
    }

    static IReadOnlyList<string> WriteCells(Grid grid, IEnumerable<KeyValuePair<Point, XElement?>> changes)
    {
        var addresses = new List<string>();
        foreach (var (point, cell) in changes.OrderBy(pair => pair.Key.Row).ThenBy(pair => pair.Key.Column))
        {
            grid.Put(point, cell);
            addresses.Add(point.ToString());
        }
        if (addresses.Count > 0) grid.UpdateDimension();
        return addresses;
    }

}
