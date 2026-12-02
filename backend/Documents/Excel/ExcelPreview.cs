using System.Globalization;
using System.Xml.Linq;
using Hive.Documents.Excel.Charts;
using Hive.Documents.Excel.Editing;
using Hive.Documents.Excel.Formula;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel;

sealed record ExcelDocument(string Kind, List<ExcelSheet> Sheets, int Active, IEnumerable<string> Warnings, ExcelFormulaSummary? FormulaCalculation,
    bool Editable, bool StructureEditable, string? DefaultFontFamily, double? DefaultFontSize, string[]? ThemeColors = null);
sealed record ExcelFormulaSummary(int Recalculated, int Skipped, bool Limited);
sealed record ExcelSheet(string Name, int RowCount, int ColumnCount, List<ExcelCell> Cells, List<ExcelMerge> Merges,
    Dictionary<int, double> Widths, Dictionary<int, double> Heights, List<int> HiddenRows, List<int> HiddenColumns,
    string Id, bool Editable, ExcelFreeze? Freeze, ExcelFilterView? Filter, ExcelValidationView[]? Validations,
    ExcelConditionalView[]? ConditionalFormats, int[]? ManualRows, ExcelChart[]? Charts = null, bool? ChartSheet = null);
sealed record ExcelFreeze(int Rows, int Columns);
sealed record ExcelCell(int Row, int Column, string Text, string? Formula, string? Cache, bool Numeric, CellStyle? Style,
    string? EditType, string? EditValue, string? FormulaStatus, string? FormulaReason, bool Editable, ExcelRawCell? Raw,
    ExcelConditionalStyle? ConditionalStyle = null, ExcelRichTextSpan[]? RichText = null, bool? RichTextEditable = null);
sealed record ExcelRawCell(string Type, string Value);
sealed record ExcelMerge(int Row, int Column, int LastRow, int LastColumn);
sealed record CellStyle(string? Fill, string? Color, bool Bold, bool Italic, bool Underline, string? Align, bool Wrap,
    string? FontFamily = null, double? FontSize = null, bool Strike = false, string? VerticalAlign = null, ExcelCellBorders? Borders = null);

sealed partial class ExcelPreview(OpenXmlPackage package, bool offerEdits, ExcelFormulaEdit? calculation = null)
{
    internal const int MaxRows = 300;
    internal const int MaxColumns = 60;
    static readonly Dictionary<int, string> BuiltIn = new()
    {
        [1] = "0", [2] = "0.00", [3] = "#,##0", [4] = "#,##0.00", [9] = "0%", [10] = "0.00%",
        [11] = "0.00E+00", [14] = "m/d/yy", [15] = "d-mmm-yy", [16] = "d-mmm", [17] = "mmm-yy",
        [18] = "h:mm AM/PM", [19] = "h:mm:ss AM/PM", [20] = "h:mm", [21] = "h:mm:ss", [22] = "m/d/yy h:mm",
        [37] = "#,##0;(#,##0)", [38] = "#,##0;(#,##0)", [39] = "#,##0.00;(#,##0.00)", [40] = "#,##0.00;(#,##0.00)",
        [45] = "mm:ss", [46] = "[h]:mm:ss", [49] = "@",
    };
    readonly Dictionary<int, string> customFormats = [];
    readonly List<(int Format, CellStyle? Style)> styles = [];
    string[] strings = [];
    bool[] plainStrings = [];
    string? defaultFontFamily;
    double? defaultFontSize;
    bool date1904;
    bool manualCalculation;
    int totalCells;
    long totalCharacters;

    public ExcelDocument Read()
    {
        var workbook = package.RequiredXml(package.MainPart, "workbook");
        ReadWorkbookSettings(workbook);
        if (workbook.Child("externalReferences") != null) package.Warnings.Add("外部工作簿未加载。");
        var shared = ReadRelated("sharedStrings");
        var entries = shared.Children("si").Take(100001).ToArray();
        Require(entries.Length <= 100000, "Excel 共享文本超过当前预览上限。", 413);
        strings = new string[entries.Length];
        plainStrings = new bool[entries.Length];
        for (var sharedIndex = 0; sharedIndex < entries.Length; sharedIndex++) ReadSharedText(sharedIndex, entries[sharedIndex]);
        var stylesheet = ReadRelated("styles");
        ReadStyles(stylesheet);
        var editAllowed = offerEdits && !ExcelLocalEdit.IsWorkbookReadOnly(workbook);
        var sheets = new List<ExcelSheet>();
        ExcelChartPreview? charts = null;
        var hasChartSheets = workbook.Child("sheets").Children("sheet").Any(declaration =>
            package.TypedLinkedPart(package.MainPart, declaration.Attr("id"), "chartsheet") != null);
        var sheetNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var current = workbook.Child("bookViews").Child("workbookView").Attr("activeTab").Integer();
        var active = 0;
        var index = 0;
        foreach (var sheet in workbook.Child("sheets").Children("sheet"))
        {
            var isActive = index++ == current;
            if (sheet.Attr("state") is "hidden" or "veryHidden") continue;
            var target = package.LinkedPart(package.MainPart, sheet.Attr("id"));
            Require(target != null, "Excel 工作簿缺少工作表关系。", 422);
            var xml = package.Xml(target);
            Require(xml != null, "Excel 工作簿缺少工作表内容。", 422);
            if (xml.Name.LocalName is not ("worksheet" or "chartsheet"))
            {
                package.Warnings.Add("部分非网格工作表未显示。");
                continue;
            }
            if (sheets.Count == 24)
            {
                package.Warnings.Add("只显示前 24 张可见工作表。");
                break;
            }
            if (isActive) active = sheets.Count;
            var name = sheet.Attr("name");
            if (name != null) Require(sheetNames.Add(name), "Excel 工作簿含有重复的工作表名称。", 422);
            var sheetId = sheet.Attr("sheetId");
            var stable = uint.TryParse(sheetId, NumberStyles.None, CultureInfo.InvariantCulture, out var number) && number > 0;
            var displayName = name ?? "工作表";
            var id = stable ? number.ToString(CultureInfo.InvariantCulture) : $"preview-{index}";
            ExcelChart[]? drawings = null;
            if (xml.Child("drawing") != null)
            {
                charts ??= new(package, new(package, workbook, ReadChartCell),
                    (value, format) => FormatNumber(value, format, value.ToString("G", CultureInfo.InvariantCulture)), date1904);
                drawings = charts.Read(target, xml, displayName);
            }
            if (xml.Name.LocalName == "chartsheet")
                sheets.Add(new(displayName, 0, 0, [], [], [], [], [], [], id, false, null, null, null, null, null, drawings, true));
            else
                sheets.Add(ReadSheet(displayName, xml, id, editAllowed && name is { Length: > 0 and <= 31 }, stable, stylesheet)
                    with { Charts = drawings });
        }
        Require(sheets.Count > 0, "Excel 工作簿没有可预览的工作表。", 422);
        var (recalculated, skipped) = calculation?.Counts ?? (0, 0);
        var summary = calculation?.Limited == true || recalculated != 0 || skipped != 0
            ? new ExcelFormulaSummary(recalculated, skipped, calculation?.Limited == true) : null;
        var structureEditable = editAllowed && !hasChartSheets && workbook.Child("workbookProtection").Attr("lockStructure") is not ("1" or "true");
        return new("cell", sheets, active, package.Warnings, summary, sheets.Any(sheet => sheet.Editable) || structureEditable,
            structureEditable, defaultFontFamily, defaultFontSize, ReadThemePalette());
    }

    void ReadWorkbookSettings(XElement workbook)
    {
        date1904 = workbook.Child("workbookPr").Attr("date1904") is "1" or "true";
        manualCalculation = workbook.Child("calcPr").Attr("calcMode") == "manual";
    }

    XElement? ReadRelated(string type)
    {
        var part = package.PartOfType(package.MainPart, type);
        return part == null ? null : package.Xml(part);
    }

    void ReadStyles(XElement? root)
    {
        foreach (var format in root.Child("numFmts").Children("numFmt"))
        {
            if (format.Attr("formatCode") is { Length: <= 200 } code)
                customFormats.TryAdd(format.Attr("numFmtId").Integer(-1), code);
        }
        var fonts = root.Child("fonts").Children("font").ToArray();
        var fills = root.Child("fills").Children("fill").ToArray();
        var indexedColors = root.Child("colors").Child("indexedColors").Children("rgbColor").Take(64).ToArray();
        richTextIndexedColors = indexedColors;
        var borders = root.Child("borders").Children("border").Take(65000).Select(border => ReadCellBorders(border, indexedColors)).ToArray();
        var bases = root.Child("cellStyleXfs").Children("xf").ToArray();
        var formats = root.Child("cellXfs").Children("xf").Take(65000);
        var defaultFormat = formats.FirstOrDefault();
        var defaultBasis = At(bases, defaultFormat.Attr("xfId").Integer(-1));
        var defaultFont = defaultFormat == null ? At(fonts, 0) : At(fonts, FormatAttribute(defaultFormat, defaultBasis, "fontId", "applyFont"));
        defaultFontFamily = FontFamily(defaultFont);
        defaultFontSize = FontPixels(defaultFont);
        foreach (var format in formats)
        {
            var basis = At(bases, format.Attr("xfId").Integer(-1));
            var font = At(fonts, FormatAttribute(format, basis, "fontId", "applyFont"));
            var family = FontFamily(font);
            var pixels = FontPixels(font);
            var distinctFamily = !string.Equals(family, defaultFontFamily, StringComparison.OrdinalIgnoreCase);
            var distinctSize = pixels != defaultFontSize;
            var fill = At(fills, FormatAttribute(format, basis, "fillId", "applyFill")).Child("patternFill");
            var alignment = (format.Attr("applyAlignment") is "0" or "false" ? null : format.Child("alignment")) ?? basis.Child("alignment");
            var style = new CellStyle(fill.Attr("patternType") == "solid" ? XmlValues.Hex(fill.Child("fgColor").Attr("rgb")) : null,
                XmlValues.Hex(font.Child("color").Attr("rgb")), font.Child("b")?.Enabled() == true, font.Child("i")?.Enabled() == true,
                font.Child("u") is { } underline && underline.Attr("val") != "none" && underline.Enabled(),
                alignment.Attr("horizontal") switch { "left" => "left", "center" => "center", "right" => "right", _ => null },
                alignment.Attr("wrapText") is "1" or "true", distinctFamily ? family : null, distinctSize ? pixels : null,
                font.Child("strike")?.Enabled() == true,
                alignment.Attr("vertical") switch { "top" => "top", "center" => "center", "bottom" => "bottom", _ => null },
                borders.ElementAtOrDefault(FormatAttribute(format, basis, "borderId", "applyBorder")));
            styles.Add((FormatAttribute(format, basis, "numFmtId", "applyNumberFormat"),
                style == new CellStyle(null, null, false, false, false, null, false) ? null : style));
        }
    }

    static string? FontFamily(XElement? font) => font.Child("name").Attr("val") is { Length: > 0 and <= 64 } family &&
        family.All(character => char.IsLetterOrDigit(character) || character is ' ' or '-' or '_') ? family : null;

    static double? FontPixels(XElement? font) => font.Child("sz").Attr("val").Number() is double points && points is >= 1 and <= 409 ?
        points * 4 / 3 : null;

    static T? At<T>(T[] items, int index) where T : class => index >= 0 && index < items.Length ? items[index] : null;

    static int FormatAttribute(XElement format, XElement? basis, string attribute, string apply) =>
        (format.Attr(apply) is "0" or "false" ? basis.Attr(attribute) : format.Attr(attribute) ?? basis.Attr(attribute)).Integer();

    ExcelSheet ReadSheet(string name, XElement sheet, string id, bool editAllowed, bool stable, XElement? stylesheet)
    {
        var cells = new List<ExcelCell>();
        var merges = new List<ExcelMerge>();
        var widths = new Dictionary<int, double>();
        var heights = new Dictionary<int, double>();
        var manualRows = new List<int>();
        var hiddenRows = new List<int>();
        var hiddenColumns = new HashSet<int>();
        var occupied = new HashSet<(int Row, int Column)>();
        var merged = new HashSet<(int Row, int Column)>();
        editAllowed &= !ExcelLocalEdit.IsProtected(sheet);
        var conditional = new ExcelDailyEdit.ConditionalPreview(sheet, stylesheet);
        var formulas = editAllowed ? new int[MaxRows + 2, MaxColumns + 2] : null;
        var rowCount = 24;
        var columnCount = 10;
        var nextRow = 1;
        var clipped = false;
        var defaultWidth = sheet.Child("sheetFormatPr").Attr("defaultColWidth").Number();
        if (defaultWidth is double width)
            for (var col = 1; col <= MaxColumns; col++) widths[col] = ColumnWidth(width);

        foreach (var col in sheet.Child("cols").Children("col"))
        {
            var first = Math.Max(1, col.Attr("min").Integer(1));
            var last = Math.Min(MaxColumns, col.Attr("max").Integer(first));
            for (var column = first; column <= last; column++)
            {
                if (col.Attr("width").Number() is double value) widths[column] = ColumnWidth(value);
                if (col.Attr("hidden") is "1" or "true") hiddenColumns.Add(column);
            }
        }
        var defaultHeight = sheet.Child("sheetFormatPr").Attr("defaultRowHeight").Number();
        var defaultHidden = sheet.Child("sheetFormatPr").Attr("zeroHeight") is "1" or "true";
        if (defaultHeight is double height)
            for (var row = 1; row <= MaxRows; row++) heights[row] = RowHeight(height);

        foreach (var row in sheet.Child("sheetData").Children("row"))
        {
            var rowNumber = row.Attr("r").Integer(nextRow);
            nextRow = rowNumber is > 0 and < 1048576 ? rowNumber + 1 : 1048577;
            if (rowNumber < 1 || rowNumber > MaxRows)
            {
                clipped |= row.Child("c") != null;
                continue;
            }
            if (row.Attr("ht").Number() is double rowHeight)
            {
                heights[rowNumber] = RowHeight(rowHeight);
                if (row.Attr("customHeight") is not ("0" or "false")) manualRows.Add(rowNumber);
            }
            var hidden = row.Attr("hidden") is "1" or "true";
            if (hidden) hiddenRows.Add(rowNumber);
            hidden |= defaultHidden && row.Attr("ht") == null;
            var nextColumn = 1;
            foreach (var cell in row.Children("c"))
            {
                if (cell.Attr("r") is { } address && (!Position(address, out var actualRow, out nextColumn) || actualRow != rowNumber))
                    throw new ApiException("Excel 单元格位置无效。", 422);
                var column = nextColumn++;
                if (column > MaxColumns)
                {
                    clipped = true;
                    continue;
                }
                Require(occupied.Add((rowNumber, column)), "Excel 工作表含有重复单元格。", 422);
                Require(++totalCells <= 50000, "Excel 单元格数量超过当前预览上限。", 413);
                var read = ReadCell(name, cell, rowNumber, column, editAllowed && !hidden && !hiddenColumns.Contains(column));
                var overlay = read.FormulaStatus is "skipped" or "unverified" ? null :
                    conditional.StyleFor(cell, new(rowNumber, column), strings);
                cells.Add(overlay == null ? read : read with { ConditionalStyle = overlay });
                rowCount = Math.Max(rowCount, rowNumber);
                columnCount = Math.Max(columnCount, column);
            }
        }
        foreach (var item in sheet.Child("mergeCells").Children("mergeCell"))
        {
            var range = item.Attr("ref")?.Split(':');
            if (range?.Length != 2 || !Position(range[0], out var row, out var column) ||
                !Position(range[1], out var endRow, out var endColumn) || endRow < row || endColumn < column) continue;
            if (endRow > MaxRows || endColumn > MaxColumns) clipped = true;
            if (row > MaxRows || column > MaxColumns) continue;
            endRow = Math.Min(endRow, MaxRows);
            endColumn = Math.Min(endColumn, MaxColumns);
            for (var r = row; r <= endRow; r++)
                for (var c = column; c <= endColumn; c++)
                    Require(merged.Add((r, c)), "Excel 工作表含有重叠的合并区域。", 422);
            merges.Add(new(row, column, endRow, endColumn));
            rowCount = Math.Max(rowCount, endRow);
            columnCount = Math.Max(columnCount, endColumn);
        }
        if (clipped) package.Warnings.Add($"每张工作表显示前 {MaxRows} 行、前 {MaxColumns} 列。");
        if (conditional.Unsupported) package.Warnings.Add("部分条件格式规则暂未显示。");
        if (formulas != null)
        {
            var anchors = merges.Select(merge => (merge.Row, merge.Column)).ToHashSet();
            foreach (var formula in sheet.Child("sheetData").Children("row").SelectMany(row => row.Children("c")).Select(cell => cell.Child("f")))
                MarkFormulaRange(formulas, formula.Attr("ref"));
            for (var r = 1; r <= MaxRows; r++)
                for (var c = 1; c <= MaxColumns; c++)
                    formulas[r, c] += formulas[r - 1, c] + formulas[r, c - 1] - formulas[r - 1, c - 1];
            for (var i = 0; i < cells.Count; i++)
            {
                var cell = cells[i];
                var insideMerge = merged.Contains((cell.Row, cell.Column));
                var spill = formulas[cell.Row, cell.Column] > 0;
                var mergeFollower = insideMerge && !anchors.Contains((cell.Row, cell.Column));
                if (spill || insideMerge)
                    cells[i] = cell with { EditType = null, EditValue = null, Editable = cell.Editable && !spill && !mergeFollower };
            }
        }
        var pane = sheet.Child("sheetViews").Child("sheetView").Child("pane");
        var freeze = pane.Attr("state") is "frozen" or "frozenSplit"
            ? new ExcelFreeze(pane.Attr("ySplit").Integer(), pane.Attr("xSplit").Integer()) : null;
        var sheetEditable = editAllowed && stable;
        var filter = ExcelDailyEdit.ReadFilter(sheet, strings, cells, sheetEditable);
        var validations = ExcelDailyEdit.ReadValidations(sheet, strings, sheetEditable);
        var conditions = conditional.Views;
        return new(name, rowCount, columnCount, cells, merges, widths, heights, hiddenRows, hiddenColumns.Order().ToList(),
            id, sheetEditable, freeze, filter, validations.Length == 0 ? null : validations, conditions.Length == 0 ? null : conditions,
            manualRows.Count == 0 ? null : manualRows.ToArray());
    }

    static void MarkFormulaRange(int[,] ranges, string? reference)
    {
        if (!ExcelFormulaEdit.TryRange(reference, out var top, out var left, out var bottom, out var right) || top > MaxRows || left > MaxColumns) return;
        bottom = Math.Min(bottom, MaxRows) + 1;
        right = Math.Min(right, MaxColumns) + 1;
        ranges[top, left]++;
        ranges[bottom, left]--;
        ranges[top, right]--;
        ranges[bottom, right]++;
    }

    ExcelCell ReadCell(string sheet, XElement cell, int row, int column, bool editable)
    {
        var value = cell.Child("v")?.Value;
        var formula = cell.Child("f");
        var type = cell.Attr("t");
        var index = cell.Attr("s").Integer();
        var (format, style) = index >= 0 && index < styles.Count ? styles[index] : (0, null);
        var numeric = type is null or "n" && !string.IsNullOrEmpty(value);
        var cache = formula == null ? null : value == null || value.Length == 0 && type != "str" ? "missing" : "stored";
        var text = type switch
        {
            "inlineStr" => RichText(cell.Child("is")),
            "s" => At(strings, value.Integer(-1)) ?? throw new ApiException("Excel 共享文本索引无效。", 422),
            "b" => value == "1" ? "TRUE" : value == "0" ? "FALSE" : value ?? "",
            "str" => ExcelLocalEdit.DecodeText(value ?? ""),
            _ => numeric ? Format(value!, format) : value ?? "",
        };
        var expression = formula?.Value;
        Require((totalCharacters += text.Length + (expression?.Length ?? 0)) <= 2_000_000, "Excel 文本超过当前预览上限。", 413);
        var shared = type == "s" ? value.Integer(-1) : -1;
        var editType = editable ? ExcelLocalEdit.InputType(cell, shared >= 0 && shared < plainStrings.Length && plainStrings[shared]) : null;
        var (status, reason) = formula == null ? (null, null) : calculation?.Status(sheet, row, column) ?? (null, null);
        if (formula != null && status == null)
        {
            var unsupported = ExcelFormulaEdit.UnsupportedKind(cell, formula);
            if (unsupported == null && manualCalculation) unsupported = FormulaSkipReason.ManualCalculation;
            if (unsupported == null) FormulaParser.Parse(expression!, out unsupported);
            if (unsupported is { } unresolved)
            {
                status = "unverified";
                reason = ExcelFormulaEdit.Reason(unresolved);
            }
        }
        var raw = formula != null ? new ExcelRawCell("formula", "=" + expression) : type switch
        {
            "inlineStr" or "s" or "str" => new("text", text),
            "b" when value is "0" or "1" => new("boolean", text),
            "e" when value != null => new("error", value),
            null or "n" when value.Number() != null => new("number", value!),
            null or "n" when string.IsNullOrEmpty(value) => new("blank", ""),
            _ => null,
        };
        var inline = type == "inlineStr" ? cell.Child("is") : null;
        var rich = type == "inlineStr" && !ExcelRichText.Plain(inline) ? ExcelRichText.Read(inline) : richStrings.GetValueOrDefault(shared);
        var safeCell = editable && raw != null && cell.Attr("r") != null &&
            cell.Attributes().All(attribute => attribute.IsNamespaceDeclaration || attribute.Name.Namespace == XNamespace.None &&
                attribute.Name.LocalName is "r" or "t" or "s") &&
            cell.Elements().All(element => element.Name.Namespace == cell.Name.Namespace && element.Name.LocalName is "v" or "is" or "f") &&
            (formula == null || !formula.HasAttributes && ExcelFormulaEdit.UnsupportedKind(cell, formula) == null);
        var richTextEditable = safeCell && formula == null && cell.Elements().Count() == 1 &&
            (type == "inlineStr" && inline?.Name == cell.Name.Namespace + "is" && (rich is not null || ExcelRichText.Plain(inline)) ||
            type == "s" && cell.Element(cell.Name.Namespace + "v") is { HasElements: false, HasAttributes: false } &&
                (rich is not null || shared >= 0 && shared < plainStrings.Length && plainStrings[shared]));
        var writable = safeCell && (type != "inlineStr" || ExcelLocalEdit.SimpleText(inline) != null);
        return new(row, column, text, expression, cache, numeric, style, editType, editType == "number" ? value : editType == "text" ? text : null,
            status, reason, writable, raw, RichText: ReadRichText(rich), RichTextEditable: richTextEditable ? true : null);
    }

    internal static string RichText(XElement? node) =>
        string.Concat(node?.Elements().Select(part => part.Name.LocalName == "t" ? part.Value : part.Name.LocalName == "r" ? part.Child("t")?.Value : null)
            .Select(text => text == null ? null : ExcelLocalEdit.DecodeText(text)) ?? []);

    internal static bool Position(string value, out int row, out int col)
    {
        row = 0;
        col = 0;
        var offset = 0;
        while (offset < value.Length && value[offset] is >= 'A' and <= 'Z')
        {
            col = col * 26 + value[offset++] - 'A' + 1;
            if (col > 16384) return false;
        }
        return col > 0 && int.TryParse(value.AsSpan(offset), NumberStyles.None, CultureInfo.InvariantCulture, out row) && row is >= 1 and <= 1048576;
    }

    static double ColumnWidth(double value) => Math.Clamp(Math.Floor(value * 7 + 5), 18, ExcelDailyEdit.MaxColumnWidth * 7 + 5);
    static double RowHeight(double value) => Math.Clamp(value * 4 / 3, 12, ExcelDailyEdit.MaxRowHeight * 4d / 3);

    ExcelChartDatum ReadChartCell(XElement cell)
    {
        var type = cell.Attr("t");
        var value = cell.Child("v")?.Value;
        var styleIndex = cell.Attr("s").Integer();
        var format = styleIndex >= 0 && styleIndex < styles.Count ? styles[styleIndex].Format : 0;
        var number = type is null or "n" ? value.Number() : null;
        var text = type switch
        {
            "inlineStr" => RichText(cell.Child("is")),
            "s" => At(strings, value.Integer(-1)),
            "b" => value == "1" ? "TRUE" : value == "0" ? "FALSE" : null,
            "str" => ExcelLocalEdit.DecodeText(value ?? ""),
            "e" => null,
            _ => number != null && value != null ? Format(value, format) : value,
        };
        return new(number, text is { Length: > 360 } ? text[..360] : text);
    }

    string Format(string value, int id)
    {
        if (id == 0 || value.Number() is not double number) return value;
        var code = customFormats.GetValueOrDefault(id) ?? BuiltIn.GetValueOrDefault(id);
        if (code == null) package.Warnings.Add("部分数字格式超出预览范围，按原始值显示。");
        return FormatNumber(number, code, value);
    }

    string FormatNumber(double number, string? code, string value)
    {
        if (code is null or "General" or "@") return value;
        var dateFormat = code?.ToLowerInvariant() switch
        {
            "m/d/yy" => "M/d/yy", "d-mmm-yy" => "d-MMM-yy", "d-mmm" => "d-MMM", "mmm-yy" => "MMM-yy",
            "h:mm am/pm" => "h:mm tt", "h:mm:ss am/pm" => "h:mm:ss tt", "h:mm" => "H:mm", "hh:mm" => "HH:mm",
            "h:mm:ss" => "H:mm:ss", "hh:mm:ss" => "HH:mm:ss", "m/d/yy h:mm" => "M/d/yy H:mm",
            "yyyy-mm-dd" => "yyyy-MM-dd", "yyyy-m-d" => "yyyy-M-d", "yyyy/mm/dd" => "yyyy/MM/dd",
            "dd/mm/yyyy" => "dd/MM/yyyy", "mm/dd/yyyy" => "MM/dd/yyyy", "yyyy-mm-dd hh:mm:ss" => "yyyy-MM-dd HH:mm:ss",
            "mm:ss" => "mm:ss", "yyyy\"年\"m\"月\"d\"日\"" => "yyyy'年'M'月'd'日'", _ => null,
        };
        if (dateFormat != null && number is >= 0 and < 2957004)
        {
            if (!date1904 && Math.Floor(number) == 60 && dateFormat.IndexOfAny(['d', 'M', 'y']) >= 0)
                return new DateTime(1900, 2, 28).AddDays(number % 1).ToString(
                    System.Text.RegularExpressions.Regex.Replace(dateFormat, "d{1,2}", "'29'"), CultureInfo.InvariantCulture);
            var epoch = date1904 ? new DateTime(1904, 1, 1) : new DateTime(1899, 12, 31);
            try { return epoch.AddDays(number - (!date1904 && number >= 60 ? 1 : 0)).ToString(dateFormat, CultureInfo.InvariantCulture); }
            catch (ArgumentOutOfRangeException) { return value; }
        }
        if (code == "[h]:mm:ss" && number is >= 0 and < 2957004)
        {
            var seconds = (long)Math.Round(number * 86400);
            return $"{seconds / 3600}:{seconds / 60 % 60:00}:{seconds % 60:00}";
        }
        if (code != null && code.Any(c => c is '0' or '#') &&
            code.All(c => "#0.,%-+E() ;$¥€£".Contains(c)))
            return number.ToString(code, CultureInfo.InvariantCulture);
        package.Warnings.Add("部分数字格式超出预览范围，按原始值显示。");
        return value;
    }
}
