using System.Globalization;
using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

sealed record ExcelFilterOption(string Value, string Label);
sealed record ExcelFilterColumn(int Column, string[]? Selected, ExcelFilterOption[] Options, bool? Complete = null);
sealed record ExcelFilterView(string Range, bool Editable, bool CanClear, ExcelFilterColumn[] Columns);

internal static partial class ExcelDailyEdit
{
    static readonly XNamespace EditNamespace = "urn:hive-context:spreadsheet-editing";
    static readonly XNamespace CompatibilityNamespace = "http://schemas.openxmlformats.org/markup-compatibility/2006";
    static readonly XName FilterHidden = EditNamespace + "filterHidden";
    static readonly XName ManagedFilter = EditNamespace + "managedFilter";
    enum ScalarKind { Number, Text, Boolean, Error, Blank }
    readonly record struct Scalar(ScalarKind Kind, string Text, double Number = 0);

    static Scalar ReadScalar(XElement? cell, IReadOnlyList<string>? sharedStrings)
    {
        if (cell is null) return new(ScalarKind.Blank, "");
        var value = Element(cell, "v")?.Value;
        var type = cell.Attribute("t")?.Value;
        if (type == "inlineStr")
        {
            var inline = Element(cell, "is");
            var text = string.Concat(inline?.Elements().Select(part =>
                part.Name == cell.Name.Namespace + "t" ? part.Value :
                part.Name == cell.Name.Namespace + "r" ? Element(part, "t")?.Value : null) ?? []);
            return new(ScalarKind.Text, ExcelLocalEdit.DecodeText(text));
        }
        if (value is null) return new(ScalarKind.Blank, "");
        return type switch
        {
            "s" => ReadShared(value, sharedStrings),
            "b" => value is "1" or "true" ? new(ScalarKind.Boolean, "TRUE", 1) : new(ScalarKind.Boolean, "FALSE"),
            "e" => new(ScalarKind.Error, value),
            null or "n" when value.Number() is { } number => new(ScalarKind.Number, number.ToString("R", CultureInfo.InvariantCulture), number),
            _ => new(ScalarKind.Text, ExcelLocalEdit.DecodeText(value)),
        };
    }

    static readonly string[] SortDateFormats = ["yyyy-MM-dd", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFFK", "yyyy-MM-dd'T'HH:mmK"];

    static Scalar ReadSortKey(XElement? cell, IReadOnlyList<string>? sharedStrings, bool date1904)
    {
        Require(cell is null || Element(cell, "f") is null &&
            cell.Attribute("cm") is null && cell.Attribute("vm") is null,
            "排序和筛选暂时只支持直接输入的数据列。公式结果可能还未重算。", 409);
        var scalar = ReadScalar(cell, sharedStrings);
        if (scalar.Kind != ScalarKind.Text) return scalar;
        if (scalar.Text.Length == 0) return new(ScalarKind.Blank, "");
        if (cell?.Attribute("t")?.Value != "d" || !DateTimeOffset.TryParseExact(scalar.Text, SortDateFormats,
            CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var date)) return scalar;

        // Normal date cells store numeric serials. Compare ISO date cells on that same scale.
        var epoch = date1904 ? new DateTime(1904, 1, 1) : new DateTime(1899, 12, 31);
        var serial = (date.UtcDateTime - epoch).TotalDays;
        return new(ScalarKind.Number, scalar.Text, serial + (!date1904 && serial >= 60 ? 1 : 0));
    }
    static Scalar ReadShared(string indexText, IReadOnlyList<string>? sharedStrings)
    {
        var index = indexText.Integer(-1);
        Require(index >= 0 && sharedStrings is not null && index < sharedStrings.Count,
            "Excel 共享文本引用不完整，无法继续操作。", 409);
        return new(ScalarKind.Text, sharedStrings[index]);
    }

    readonly record struct SortCriterion(int Column, bool Descending);

    static SortCriterion[] ReadSortCriteria(JsonElement args, CellRange range)
    {
        SortCriterion Criterion(JsonElement value) => new(ReadInt(value, "keyColumn", range.Start.Column, range.End.Column),
            ReadBool(value, "descending"));

        var configured = Property(args, "criteria");
        if (configured.ValueKind == JsonValueKind.Undefined) return [Criterion(args)];
        Require(configured.ValueKind == JsonValueKind.Array && configured.GetArrayLength() is > 0 and <= MaxColumns,
            "请至少添加一条排序条件。排序条件数量不能超过工作表列数。");
        Require(Property(args, "keyColumn").ValueKind == JsonValueKind.Undefined &&
            Property(args, "descending").ValueKind == JsonValueKind.Undefined, "请使用同一种排序参数格式。");

        var criteria = new List<SortCriterion>();
        var columns = new HashSet<int>();
        foreach (var value in configured.EnumerateArray())
        {
            Object(value);
            var criterion = Criterion(value);
            // A duplicate column never breaks a tie after its first comparison.
            if (columns.Add(criterion.Column)) criteria.Add(criterion);
        }
        return criteria.ToArray();
    }

    static IReadOnlyList<string> Sort(XElement sheet, JsonElement args, IReadOnlyList<string>? sharedStrings, bool date1904)
    {
        var range = Range(ReadString(args, "range"));
        var criteria = ReadSortCriteria(args, range);
        var header = ReadBool(args, "header");
        var textComparer = ReadBool(args, "caseSensitive") ? StringComparer.Ordinal : StringComparer.OrdinalIgnoreCase;
        var firstDataRow = range.Start.Row + (header ? 1 : 0);
        Require(firstDataRow < range.End.Row && range.Count <= MaxCellsPerOperation, "请选择要排序的多个数据行。");
        var grid = new Grid(sheet);
        Require(!Merges(sheet).Any(merge => merge.Range.Overlaps(range)) &&
            !SpecialFormulaRanges(grid).Any(range.Overlaps), UnsafeCell, 409);
        RequireSortStructure(sheet, range);
        if (ReadBool(args, "completeRecords")) RequireCompleteSortRecords(sheet, grid, range, sharedStrings);

        var ordered = Enumerable.Range(firstDataRow, range.End.Row - firstDataRow + 1).ToArray();
        var keys = new Scalar[ordered.Length * criteria.Length];
        foreach (var row in ordered)
            for (var index = 0; index < criteria.Length; index++)
                keys[(row - firstDataRow) * criteria.Length + index] = ReadSortKey(
                    grid.Get(new(row, criteria[index].Column)), sharedStrings, date1904);

        System.Array.Sort(ordered, (leftRow, rightRow) =>
        {
            var leftStart = (leftRow - firstDataRow) * criteria.Length;
            var rightStart = (rightRow - firstDataRow) * criteria.Length;
            for (var index = 0; index < criteria.Length; index++)
            {
                var left = keys[leftStart + index];
                var right = keys[rightStart + index];
                var blankOrder = (left.Kind == ScalarKind.Blank).CompareTo(right.Kind == ScalarKind.Blank);
                if (blankOrder != 0) return blankOrder;
                var comparison = criteria[index].Descending ? CompareScalars(right, left, textComparer) : CompareScalars(left, right, textComparer);
                if (comparison != 0) return comparison;
            }
            return leftRow.CompareTo(rightRow);
        });
        var changes = new Dictionary<Point, XElement?>();
        for (var i = 0; i < ordered.Length; i++)
        {
            var destination = firstDataRow + i;
            var source = ordered[i];
            if (source == destination) continue;
            for (var column = range.Start.Column; column <= range.End.Column; column++)
            {
                var origin = new Point(source, column);
                var target = new Point(destination, column);
                var original = grid.Get(origin);
                RequireEditableCell(original);
                if (original is null && grid.Get(target) is null) continue;
                var cell = original is null ? null : new XElement(original);
                if (cell is not null && Element(cell, "f") is { } formula)
                {
                    formula.Value = MoveRelativeFormula(formula.Value, origin, target);
                    Element(cell, "v")?.Remove();
                    cell.Attribute("t")?.Remove();
                }
                changes.Add(target, cell);
            }
        }
        return WriteCells(grid, changes);
    }

    static int CompareScalars(Scalar left, Scalar right, StringComparer textComparer)
    {
        var kind = left.Kind.CompareTo(right.Kind);
        if (kind != 0) return kind;
        return left.Kind is ScalarKind.Number or ScalarKind.Boolean ? left.Number.CompareTo(right.Number) :
            textComparer.Compare(left.Text, right.Text);
    }

    static void RequireSortStructure(XElement sheet, CellRange sort)
    {
        if (Element(sheet, "autoFilter") is { } filter && filter.HasElements)
            Require(!Range(filter.Attribute("ref")?.Value ?? "").Overlaps(sort), "请先清除排序范围内的筛选。", 409);
        Require(!new[] { "tableParts", "drawing", "legacyDrawing", "controls", "extLst", "sortState" }
            .Any(name => Element(sheet, name) is not null), "这个工作表包含暂不支持随排序移动的对象。", 409);
        foreach (var link in Element(sheet, "hyperlinks")?.Elements(sheet.Name.Namespace + "hyperlink") ?? [])
            Require(!Range(link.Attribute("ref")?.Value ?? "").Overlaps(sort), "排序范围包含超链接，无法安全排序。", 409);
    }

    static void RequireCompleteSortRecords(XElement sheet, Grid grid, CellRange range, IReadOnlyList<string>? sharedStrings)
    {
        const string hidden = "选区包含隐藏的行或列。请选择连续可见的区域后重试。";
        const string partial = "选区左右仍有相邻数据。请扩展选区以包含每条完整记录后重试。";
        var format = Element(sheet, "sheetFormatPr");
        var rowsHiddenByDefault = format.Attr("zeroHeight") is "1" or "true" || format.Attr("defaultRowHeight").Number() is <= 0;
        var visibleRowOverrides = 0;
        foreach (var (number, row) in grid.Rows)
        {
            if (number < range.Start.Row) continue;
            if (number > range.End.Row) break;
            var height = row.Attr("ht").Number();
            Require(!IsHidden(row) && height is not <= 0, hidden, 409);
            if (height is > 0) visibleRowOverrides++;
            Require((range.Start.Column == 1 || !HasSortBoundaryValue(grid.Get(new(number, range.Start.Column - 1)), sharedStrings)) &&
                (range.End.Column == MaxColumns || !HasSortBoundaryValue(grid.Get(new(number, range.End.Column + 1)), sharedStrings)), partial, 409);
        }
        Require(!rowsHiddenByDefault || visibleRowOverrides == range.End.Row - range.Start.Row + 1, hidden, 409);

        var visibleColumnOverrides = format.Attr("defaultColWidth").Number() is <= 0
            ? new bool[range.End.Column - range.Start.Column + 1] : null;
        foreach (var column in Element(sheet, "cols").Children("col"))
        {
            var min = Math.Max(1, column.Attr("min").Integer(1));
            var max = Math.Min(MaxColumns, column.Attr("max").Integer(min));
            var first = Math.Max(min, range.Start.Column);
            var last = Math.Min(max, range.End.Column);
            if (last < first) continue;
            var width = column.Attr("width").Number();
            Require(column.Attr("hidden") is not ("1" or "true") && width is not <= 0, hidden, 409);
            if (visibleColumnOverrides is not null && width is > 0)
                System.Array.Fill(visibleColumnOverrides, true, first - range.Start.Column, last - first + 1);
        }
        Require(visibleColumnOverrides is null || visibleColumnOverrides.All(visible => visible), hidden, 409);
    }

    static bool HasSortBoundaryValue(XElement? cell, IReadOnlyList<string>? sharedStrings) =>
        cell is not null && (Element(cell, "f") is not null || ReadScalar(cell, sharedStrings).Text.Length > 0);

    static void AllowEditingMetadata(XElement sheet)
    {
        var prefix = sheet.GetPrefixOfNamespace(EditNamespace);
        if (string.IsNullOrEmpty(prefix))
        {
            prefix = "hiveEdit";
            for (var index = 1; sheet.GetNamespaceOfPrefix(prefix) is not null; index++)
                prefix = "hiveEdit" + index.ToString(CultureInfo.InvariantCulture);
            sheet.SetAttributeValue(XNamespace.Xmlns + prefix, EditNamespace.NamespaceName);
        }
        if (string.IsNullOrEmpty(sheet.GetPrefixOfNamespace(CompatibilityNamespace)))
        {
            var compatibilityPrefix = "mc";
            for (var index = 1; sheet.GetNamespaceOfPrefix(compatibilityPrefix) is not null; index++)
                compatibilityPrefix = "mc" + index.ToString(CultureInfo.InvariantCulture);
            sheet.SetAttributeValue(XNamespace.Xmlns + compatibilityPrefix, CompatibilityNamespace.NamespaceName);
        }
        var attribute = CompatibilityNamespace + "Ignorable";
        var current = sheet.Attribute(attribute)?.Value ?? "";
        if (!current.Split(' ', StringSplitOptions.RemoveEmptyEntries).Contains(prefix))
            sheet.SetAttributeValue(attribute, (current + " " + prefix).Trim());
    }

    sealed record FilterSelection(int Column, HashSet<string> Values);

    static FilterSelection[] ExistingFilters(XElement filter, CellRange range)
    {
        var ns = filter.Name.Namespace;
        var selections = new List<FilterSelection>();
        foreach (var criterion in filter.Elements().Where(child => child.Name != ns + "extLst"))
        {
            var settings = criterion.Elements().ToArray();
            var index = criterion.Attribute("colId")?.Value.Integer(-1) ?? -1;
            Require(criterion.Name == ns + "filterColumn" && index >= 0 && index < range.Width &&
                settings is [var filters] && filters.Name == ns + "filters" &&
                filters.Attributes().All(attribute => attribute.IsNamespaceDeclaration || attribute.Name == "blank") &&
                filters.Elements().All(item => item.Name == ns + "filter" && item.Attribute("val") is not null),
                "已有筛选使用其他规则，无法安全替换。", 409);
            var list = settings[0];
            var values = list.Elements(ns + "filter").Select(element => ExcelLocalEdit.DecodeText(element.Attribute("val")!.Value))
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            if (list.Attribute("blank")?.Value is "1" or "true") values.Add("");
            Require(!selections.Any(item => item.Column == range.Start.Column + index),
                "已有筛选包含重复规则。", 409);
            selections.Add(new(range.Start.Column + index, values));
        }
        return selections.ToArray();
    }

    static bool IsHidden(XElement row) => row.Attribute("hidden")?.Value is "1" or "true";

    static string FilterToken(XElement? cell, IReadOnlyList<string>? sharedStrings) => ReadScalar(cell, sharedStrings).Text;

    static bool Passes(Grid grid, int row, IEnumerable<FilterSelection> filters, IReadOnlyList<string>? sharedStrings)
    {
        return filters.All(filter => filter.Values.Contains(FilterToken(grid.Get(new(row, filter.Column)), sharedStrings)));
    }

    static bool CanManageFilter(Grid grid, XElement filter, CellRange range, FilterSelection[] rules,
        IReadOnlyList<string>? sharedStrings) => filter.Attribute(ManagedFilter)?.Value == "1" || rules.Length == 0 ||
        !grid.Rows.Any(row => row.Key > range.Start.Row && row.Key <= range.End.Row &&
            IsHidden(row.Value) && !Passes(grid, row.Key, rules, sharedStrings));

    internal static ExcelFilterView? ReadFilter(XElement sheet, IReadOnlyList<string> sharedStrings,
        IReadOnlyList<ExcelCell> cells, bool editable)
    {
        var filter = Element(sheet, "autoFilter");
        if (!TryRange(filter?.Attribute("ref")?.Value, out var range)) return null;
        try
        {
            var grid = new Grid(sheet);
            var rules = ExistingFilters(filter!, range);
            var manageable = editable && Element(sheet, "tableParts") is null && CanManageFilter(grid, filter!, range, rules, sharedStrings);
            var canClear = manageable && filter!.Elements().All(child => child.Name.LocalName == "filterColumn");
            editable = manageable && range.Count <= MaxCellsPerOperation;
            var labels = cells.ToDictionary(cell => new Point(cell.Row, cell.Column), cell => cell.Text);
            var data = grid.Existing.Where(item => item.Point.Row > range.Start.Row &&
                item.Point.Column <= ExcelPreview.MaxColumns && range.Contains(item.Point)).ToLookup(item => item.Point.Column);
            var budget = 150_000;
            var columns = new List<ExcelFilterColumn>();
            for (var column = range.Start.Column; column <= Math.Min(range.End.Column, ExcelPreview.MaxColumns); column++)
            {
                var selected = rules.FirstOrDefault(rule => rule.Column == column)?.Values.Order(StringComparer.OrdinalIgnoreCase).ToArray();
                var options = new Dictionary<string, ExcelFilterOption>(StringComparer.OrdinalIgnoreCase);
                if (selected != null)
                    foreach (var value in selected)
                    {
                        budget -= value.Length * 3 + 25;
                        if (budget < 0) return new(range.ToString(), false, canClear, []);
                        options.TryAdd(value, new(value, value));
                    }
                var entries = data[column];
                if (entries.Count() < range.Height - 1 && options.TryAdd("", new("", ""))) budget -= 25;
                foreach (var (point, cell) in entries)
                {
                    if (options.Count >= 10_000 || budget <= 0)
                    {
                        editable = false;
                        break;
                    }
                    var value = FilterToken(cell, sharedStrings);
                    var label = labels.GetValueOrDefault(point, value);
                    if (options.TryAdd(value, new(value, label))) budget -= value.Length + label.Length + 25;
                    else if (value != label && options[value].Label == value) options[value] = new(value, label);
                }
                if (budget < 0) editable = false;
                columns.Add(new(column, selected, options.Values.OrderBy(item => item.Label, StringComparer.OrdinalIgnoreCase).ToArray()));
            }
            return new(range.ToString(), editable, canClear, columns.ToArray());
        }
        catch (ApiException) { return new(range.ToString(), false, false, []); }
    }

    internal static ExcelMerge? ViewportFilterScope(XElement? filter, int? column)
    {
        if (column is not int key || !TryRange(filter?.Attribute("ref")?.Value, out var range) ||
            key < range.Start.Column || key > range.End.Column || range.Height <= 1 || range.Count > MaxCellsPerOperation) return null;
        return new(range.Start.Row + 1, key, range.End.Row, key);
    }

    internal static ExcelFilterColumn? ReadViewportFilterColumn(XElement filter, ExcelMerge scope, IEnumerable<XElement> cells,
        IReadOnlyList<string> sharedStrings, Func<XElement, string, string> label)
    {
        try
        {
            var range = Range(filter.Attribute("ref")!.Value);
            var selected = ExistingFilters(filter, range).FirstOrDefault(rule => rule.Column == scope.Column)?.Values
                .Order(StringComparer.OrdinalIgnoreCase).ToArray();
            var options = new Dictionary<string, ExcelFilterOption>(StringComparer.OrdinalIgnoreCase);
            var budget = 150_000;
            var present = 0;
            var complete = true;
            foreach (var value in selected ?? [])
            {
                budget -= value.Length * 3 + 25;
                if (budget < 0) return new(scope.Column, null, [], false);
                options.TryAdd(value, new(value, value));
            }
            foreach (var cell in cells)
            {
                present++;
                var value = FilterToken(cell, sharedStrings);
                if (options.TryGetValue(value, out var existing))
                {
                    if (existing.Label == existing.Value)
                    {
                        var currentLabel = label(cell, value);
                        if (currentLabel.Length <= budget)
                        {
                            budget -= currentLabel.Length - existing.Label.Length;
                            options[value] = existing with { Label = currentLabel };
                        }
                    }
                    continue;
                }
                var formatted = label(cell, value);
                budget -= value.Length + formatted.Length + 25;
                if (options.Count >= 10_000 || budget < 0)
                {
                    complete = false;
                    break;
                }
                options.Add(value, new(value, formatted));
            }
            if (complete && present < scope.LastRow - scope.Row + 1) options.TryAdd("", new("", ""));
            return new(scope.Column, selected, options.Values.OrderBy(item => item.Label, StringComparer.OrdinalIgnoreCase).ToArray(), complete);
        }
        catch (ApiException) { return null; }
    }

    static void Filter(XElement sheet, JsonElement args, IReadOnlyList<string>? sharedStrings)
    {
        var clear = ReadBool(args, "clear");
        var autoFilter = Element(sheet, "autoFilter");
        if (clear && autoFilter is null) return;
        Require(Element(sheet, "tableParts") is null, "这个工作表包含独立表格筛选，无法安全改动。", 409);
        var oldRange = autoFilter is null ? default : Range(autoFilter.Attribute("ref")?.Value ?? "");
        var oldRules = autoFilter is null ? [] : ExistingFilters(autoFilter, oldRange);
        var columnClear = clear && Property(args, "keyColumn").ValueKind != JsonValueKind.Undefined;
        var clearAll = clear && !columnClear;
        if (clearAll) Require(autoFilter!.Elements().All(child => child.Name.LocalName == "filterColumn"),
            "已有筛选包含扩展设置，无法安全清除。", 409);
        var grid = new Grid(sheet);
        if (autoFilter != null)
            Require(CanManageFilter(grid, autoFilter, oldRange, oldRules, sharedStrings),
                "已有筛选和隐藏行无法区分，请在原工具中清除筛选后再试。", 409);
        if (clearAll)
        {
            UnhideFilteredRows(grid);
            autoFilter!.Remove();
            Element(sheet, "sheetPr")?.Attribute("filterMode")?.Remove();
            return;
        }

        var range = Range(ReadString(args, "range"));
        Require(range.Height is > 1 and <= MaxCellsPerOperation && range.Count <= MaxCellsPerOperation,
            "请选择较小的筛选范围及其标题行。", 413);
        Require(!Merges(sheet).Any(merge => merge.Range.Overlaps(range)),
            "筛选范围包含合并单元格。", 409);
        Require(autoFilter is null || oldRange == range || oldRules.Length == 0 && !autoFilter.HasElements,
            "请先清除已有筛选，再为其他范围建立筛选。", 409);

        int? column = Property(args, "keyColumn").ValueKind == JsonValueKind.Undefined
            ? null : ReadInt(args, "keyColumn", range.Start.Column, range.End.Column);
        var rules = oldRules.Where(rule => rule.Column != column).ToList();
        var input = Property(args, "values");
        Require(column != null || input.ValueKind == JsonValueKind.Undefined, "请选择要筛选的 Excel 列。");
        if (column is { } key && !columnClear)
        {
            Require(input.ValueKind == JsonValueKind.Array && input.GetArrayLength() is > 0 and <= 10_000,
                "请选择要显示的筛选值。");
            var values = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var item in input.EnumerateArray())
            {
                Require(item.ValueKind == JsonValueKind.String, "Excel 筛选值无效。");
                values.Add(ValidXmlText(item.GetString()!, 32_767));
            }
            rules.Add(new(key, values));
        }

        AllowEditingMetadata(sheet);
        autoFilter ??= AddToWorksheet(sheet, "autoFilter");
        autoFilter.SetAttributeValue("ref", range.ToString());
        autoFilter.SetAttributeValue(ManagedFilter, "1");
        var ns = sheet.Name.Namespace;
        if (column is { } selected)
        {
            var index = selected - range.Start.Column;
            var former = autoFilter.Elements(ns + "filterColumn")
                .FirstOrDefault(child => child.Attribute("colId")?.Value.Integer(-1) == index);
            if (columnClear) former?.Remove();
            else
            {
                var values = rules[^1].Values;
                var filters = new XElement(ns + "filters");
                if (values.Contains("")) filters.SetAttributeValue("blank", "1");
                filters.Add(values.Where(value => value.Length > 0).Order(StringComparer.OrdinalIgnoreCase)
                    .Select(value => new XElement(ns + "filter", new XAttribute("val", ExcelLocalEdit.EncodeText(value)))));
                if (former is not null) Element(former, "filters")!.ReplaceWith(filters);
                else
                {
                    var filterColumn = new XElement(ns + "filterColumn", new XAttribute("colId", index), filters);
                    if (Element(autoFilter, "extLst") is { } extension) extension.AddBeforeSelf(filterColumn);
                    else autoFilter.Add(filterColumn);
                }
            }
        }
        ApplyFilterVisibility(sheet, grid, range, rules, sharedStrings);
    }

    internal static void RefreshFilter(XElement sheet, Func<string[]> sharedStrings)
    {
        var filter = Element(sheet, "autoFilter");
        if (filter?.Attribute(ManagedFilter)?.Value != "1" ||
            !TryRange(filter.Attribute("ref")?.Value, out var range)) return;
        var rules = ExistingFilters(filter, range);
        if (rules.Length > 0) ApplyFilterVisibility(sheet, new Grid(sheet), range, rules, sharedStrings());
    }

    static void ApplyFilterVisibility(XElement sheet, Grid grid, CellRange range, IReadOnlyList<FilterSelection> rules,
        IReadOnlyList<string>? sharedStrings)
    {
        UnhideFilteredRows(grid);
        var hide = rules.Count == 0 ? Enumerable.Empty<int>() :
            Enumerable.Range(range.Start.Row + 1, range.Height - 1).Where(row => !Passes(grid, row, rules, sharedStrings));
        foreach (var number in hide)
        {
            var row = grid.Row(number);
            if (IsHidden(row)) continue;
            row.SetAttributeValue("hidden", 1);
            row.SetAttributeValue(FilterHidden, 1);
        }
        if (rules.Count == 0) Element(sheet, "sheetPr")?.Attribute("filterMode")?.Remove();
        else (Element(sheet, "sheetPr") ?? AddToWorksheet(sheet, "sheetPr")).SetAttributeValue("filterMode", 1);
    }

    static void UnhideFilteredRows(Grid grid)
    {
        foreach (var row in grid.Rows.Select(item => item.Value).Where(row => row.Attribute(FilterHidden)?.Value == "1"))
        {
            row.Attribute(FilterHidden)!.Remove();
            row.Attribute("hidden")?.Remove();
        }
    }

    static IReadOnlyList<(Point Point, XElement Cell, Scalar Scalar)> Search(XElement sheet, JsonElement args,
        IReadOnlyList<string>? sharedStrings, out string query, out StringComparison comparison, out bool whole)
    {
        Object(args);
        query = ValidXmlText(ReadString(args, "query"), 32_767);
        Require(query.Length > 0, "请输入要搜索的内容。");
        comparison = ReadBool(args, "matchCase") ? StringComparison.Ordinal : StringComparison.OrdinalIgnoreCase;
        whole = ReadBool(args, "wholeCell");
        var within = OptionalString(args, "range");
        CellRange? range = within is null ? null : Range(within);
        var lookIn = OptionalString(args, "lookIn");
        Require(lookIn is null or "values" or "formulas", "Excel 搜索类型无效。");
        var results = new List<(Point, XElement, Scalar)>();
        foreach (var (point, cell) in new Grid(sheet).Existing)
        {
            if (range is { } box && !box.Contains(point)) continue;
            var value = lookIn == "formulas" && Element(cell, "f") is { } formula
                ? new Scalar(ScalarKind.Text, "=" + formula.Value) : ReadScalar(cell, sharedStrings);
            if (whole ? value.Text.Equals(query, comparison) : value.Text.Contains(query, comparison))
            {
                Require(results.Count < MaxCellsPerOperation, "匹配项太多，请缩小 Excel 搜索范围。", 413);
                results.Add((point, cell, value));
            }
        }
        return results;
    }

    internal static IReadOnlyList<string> Find(XDocument worksheet, JsonElement args, IReadOnlyList<string>? sharedStrings = null)
    {
        Require(worksheet.Root is { } sheet && sheet.Name.LocalName == "worksheet", "找不到工作表。", 404);
        return Search(worksheet.Root!, args, sharedStrings, out _, out _, out _).Select(item => item.Point.ToString()).ToArray();
    }

    static IReadOnlyList<string> Replace(XElement sheet, JsonElement args, IReadOnlyList<string>? sharedStrings)
    {
        var replacement = ValidXmlText(ReadString(args, "replacement"), 32_767);
        var matches = Search(sheet, args, sharedStrings, out var query, out var comparison, out var whole);
        var grid = new Grid(sheet);
        var special = SpecialFormulaRanges(grid);
        var merges = Merges(sheet);
        var formulas = OptionalString(args, "lookIn") == "formulas";
        var changes = new Dictionary<Point, XElement?>();
        foreach (var (point, cell, value) in matches)
        {
            Require(!special.Any(range => range.Contains(point)) &&
                !merges.Any(merge => merge.Range.Contains(point) && merge.Range.Start != point), UnsafeCell, 409);
            RequireEditableCell(cell);
            var type = value.Kind switch
            {
                ScalarKind.Number => "number",
                ScalarKind.Boolean => "boolean",
                ScalarKind.Text => "text",
                _ => throw new ApiException("匹配项包含不可替换的单元格。", 409),
            };
            if (Element(cell, "f") is not null)
            {
                Require(formulas, "匹配项包含公式结果。请选择搜索公式后再替换。", 409);
                type = "formula";
            }
            var next = whole ? replacement : value.Text.Replace(query, replacement, comparison);
            if (next != value.Text) changes.Add(point, WithValue(sheet.Name.Namespace, cell, type, next));
        }
        return WriteCells(grid, changes);
    }
}
