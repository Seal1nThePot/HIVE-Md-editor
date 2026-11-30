using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    const string SheetNamePattern = @"(?:'(?:[^']|'')+'|[\p{L}_\\][\p{L}\p{N}_.\\]*)";
    const string CellReferencePattern = @"\$?[A-Za-z]{1,3}\$?[0-9]{1,7}";
    const string ColumnReferencePattern = @"\$?[A-Za-z]{1,3}";
    const string RowReferencePattern = @"\$?[0-9]{1,7}";
    static readonly Regex ReferencePattern = new(@"\G(?:(?<sheet>" + SheetNamePattern + @")!)?(?:" +
        @"(?<firstCell>" + CellReferencePattern + @")(?:[ \t]*:[ \t]*(?:(?<lastSheet>" + SheetNamePattern + @")!)?(?<lastCell>" + CellReferencePattern + @"))?" +
        @"|(?<firstColumn>" + ColumnReferencePattern + @")[ \t]*:[ \t]*(?:(?<lastSheet>" + SheetNamePattern + @")!)?(?<lastColumn>" + ColumnReferencePattern + @")" +
        @"|(?<firstRow>" + RowReferencePattern + @")[ \t]*:[ \t]*(?:(?<lastSheet>" + SheetNamePattern + @")!)?(?<lastRow>" + RowReferencePattern + @"))" +
        @"(?![\p{L}\p{N}_.\\!\[])", RegexOptions.CultureInvariant);
    static readonly Regex ThreeDimensionalPattern = new(@"\G" + SheetNamePattern + ":" + SheetNamePattern + "!",
        RegexOptions.CultureInvariant);
    static readonly Regex QualifiedNamePattern = new(@"\G(?<sheet>" + SheetNamePattern + @")!(?<name>[\p{L}_\\][\p{L}\p{N}_.\\]*|#REF!)",
        RegexOptions.CultureInvariant);
    static readonly Regex QualifierPattern = new(@"\G(?<sheet>" + SheetNamePattern + ")!", RegexOptions.CultureInvariant);

    enum ReferenceKind { Cell, Column, Row }

    readonly record struct ReferenceEndpoint(ReferenceKind Kind, int Row, int Column, bool AbsoluteRow, bool AbsoluteColumn)
    {
        public override string ToString()
        {
            var column = Kind is ReferenceKind.Row ? "" : (AbsoluteColumn ? "$" : "") + ColumnName(Column);
            var row = Kind is ReferenceKind.Column ? "" : (AbsoluteRow ? "$" : "") + Row.ToString(CultureInfo.InvariantCulture);
            return column + row;
        }

        public bool InBounds => (Kind is ReferenceKind.Row || Column is >= 1 and <= MaxColumns) &&
            (Kind is ReferenceKind.Column || Row is >= 1 and <= MaxRows);

        public ReferenceEndpoint Shift(int rows, int columns) => this with
        {
            Row = AbsoluteRow || Kind is ReferenceKind.Column ? Row : Row + rows,
            Column = AbsoluteColumn || Kind is ReferenceKind.Row ? Column : Column + columns,
        };
    }

    readonly record struct FormulaReference(string Prefix, ReferenceEndpoint First, string LastPrefix,
        ReferenceEndpoint? Last, string? DefinedName = null)
    {
        public bool IsExternalOrThreeDimensional => IsExternalOrThreeDimensionalQualifier(Prefix) ||
            IsExternalOrThreeDimensionalQualifier(LastPrefix);

        public override string ToString()
        {
            if (DefinedName is not null) return Prefix + DefinedName;
            return Last is { } last ? $"{Prefix}{First}:{LastPrefix}{last}" : $"{Prefix}{First}";
        }
    }

    static bool IsExternalOrThreeDimensionalQualifier(string prefix) =>
        prefix.Contains('[') || prefix.Contains(':');

    static string? QualifierName(string prefix)
    {
        if (prefix.Length == 0) return null;
        return prefix[0] == '\'' ? prefix[1..^2].Replace("''", "'") : prefix[..^1];
    }

    static string Qualifier(string name) => "'" + name.Replace("'", "''") + "'!";

    static bool HasIdentifierCharacter(char character) =>
        char.IsLetterOrDigit(character) || character is '_' or '.' or '\\' or '$';

    static bool TryEndpoint(string source, ReferenceKind kind, out ReferenceEndpoint endpoint)
    {
        var position = 0;
        var absoluteColumn = kind is not ReferenceKind.Row && source[position] == '$';
        if (absoluteColumn) position++;
        var column = 0;
        if (kind is not ReferenceKind.Row)
        {
            while (position < source.Length && char.IsAsciiLetter(source[position]))
                column = column * 26 + char.ToUpperInvariant(source[position++]) - 'A' + 1;
        }
        var absoluteRow = position < source.Length && source[position] == '$';
        if (absoluteRow) position++;
        var row = 0;
        if (kind is not ReferenceKind.Column)
            int.TryParse(source.AsSpan(position), NumberStyles.None, CultureInfo.InvariantCulture, out row);
        endpoint = new(kind, row, column, absoluteRow, absoluteColumn);
        return endpoint.InBounds;
    }

    static bool ReadEndpoints(Match match, out ReferenceEndpoint first, out ReferenceEndpoint? last)
    {
        var kind = match.Groups["firstCell"].Success ? ReferenceKind.Cell :
            match.Groups["firstColumn"].Success ? ReferenceKind.Column : ReferenceKind.Row;
        var firstText = match.Groups["first" + kind].Value;
        var lastText = match.Groups["last" + kind].Value;
        last = null;
        if (!TryEndpoint(firstText, kind, out first)) return false;
        if (lastText.Length == 0) return true;
        if (!TryEndpoint(lastText, kind, out var endpoint)) return false;
        last = endpoint;
        return true;
    }

    static string Prefix(Group group) => group.Success ? group.Value + "!" : "";

    static int SkipQuoted(string formula, int start)
    {
        var quote = formula[start];
        var position = start + 1;
        while (position < formula.Length)
        {
            if (formula[position++] != quote) continue;
            if (position >= formula.Length || formula[position] != quote) return position;
            position++;
        }
        return position;
    }

    static int SkipBrackets(string formula, int start)
    {
        var depth = 1;
        var position = start + 1;
        while (position < formula.Length && depth > 0)
        {
            switch (formula[position++])
            {
                case '[': depth++; break;
                case ']': depth--; break;
                case '\'' when position < formula.Length: position++; break;
            }
        }
        return position;
    }

    static bool IsFunctionToken(string formula, Match match)
    {
        if (match.Groups["lastCell"].Success || match.Groups["sheet"].Success) return false;
        var following = match.Index + match.Length;
        while (following < formula.Length && char.IsWhiteSpace(formula[following])) following++;
        return following < formula.Length && formula[following] == '(';
    }

    static string RewriteFormula(string formula, Func<FormulaReference, string?> rewrite)
    {
        var result = new StringBuilder(formula.Length);
        var pending = 0;
        var position = 0;
        while (position < formula.Length)
        {
            var character = formula[position];
            if (character == '"')
            {
                position = SkipQuoted(formula, position);
                continue;
            }
            if (character == '[')
            {
                var after = SkipBrackets(formula, position);
                Require(after == formula.Length || formula[after] != '!' && !QualifierPattern.Match(formula, after).Success,
                    "这个公式包含外部工作簿引用，无法安全移动。", 409);
                position = after;
                continue;
            }
            if (position == 0 || !HasIdentifierCharacter(formula[position - 1]) && formula[position - 1] != '!')
            {
                Require(!ThreeDimensionalPattern.Match(formula, position).Success,
                    "这个公式包含跨多张工作表的三维引用，无法安全移动。", 409);
                var match = ReferencePattern.Match(formula, position);
                FormulaReference? reference = null;
                if (match.Success && !IsFunctionToken(formula, match) && ReadEndpoints(match, out var first, out var last))
                    reference = new(Prefix(match.Groups["sheet"]), first, Prefix(match.Groups["lastSheet"]), last);
                else
                {
                    match = QualifiedNamePattern.Match(formula, position);
                    if (match.Success)
                        reference = new(Prefix(match.Groups["sheet"]), default, "", null, match.Groups["name"].Value);
                }
                if (reference is { } parsed)
                {
                    Require(!parsed.IsExternalOrThreeDimensional,
                        "这个公式包含外部工作簿引用或三维引用，无法安全移动。", 409);
                    var changed = rewrite(parsed);
                    if (changed is not null)
                    {
                        result.Append(formula, pending, position - pending).Append(changed);
                        pending = position + match.Length;
                    }
                    position += match.Length;
                    continue;
                }
                if (QualifierPattern.Match(formula, position) is { Success: true } qualifier)
                    Require(!IsExternalOrThreeDimensionalQualifier(qualifier.Value),
                        "这个公式包含外部工作簿引用或三维引用，无法安全移动。", 409);
            }
            if (character == '\'') position = SkipQuoted(formula, position);
            else position++;
        }
        return pending == 0 ? formula : result.Append(formula, pending, formula.Length - pending).ToString();
    }

    static string MoveRelativeFormula(string expression, Point source, Point target) =>
        RewriteFormula(expression, reference =>
        {
            if (reference.DefinedName is not null) return null;
            var rows = target.Row - source.Row;
            var columns = target.Column - source.Column;
            var first = reference.First.Shift(rows, columns);
            var last = reference.Last?.Shift(rows, columns);
            if (!first.InBounds || last is { InBounds: false }) return "#REF!";
            if (first == reference.First && last == reference.Last) return null;
            return (reference with { First = first, Last = last }).ToString();
        });

    static CellRange CopyTarget(CellRange source, string requested)
    {
        var target = Range(requested);
        if (target.Count == 1)
            target = new(target.Start, new Point(target.Start.Row + source.Height - 1,
                target.Start.Column + source.Width - 1));
        Require(source.Height == target.Height && source.Width == target.Width &&
            target.End.Row <= MaxRows && target.End.Column <= MaxColumns,
            "Excel 目标超出工作表或与原范围大小不符。");
        return target;
    }

    static IReadOnlyList<string> Fill(XElement sheet, System.Text.Json.JsonElement args, bool copy)
    {
        var source = Range(ReadString(args, "source"));
        var requested = ReadString(args, "target");
        var target = copy ? CopyTarget(source, requested) : Range(requested);
        if (source == target) return [];
        var grid = new Grid(sheet);
        var special = SpecialFormulaRanges(grid);
        Require(target.Count <= MaxCellsPerOperation && source.Count <= MaxCellsPerOperation, "Excel 填充范围过大。", 413);
        Require(!Merges(sheet).Any(merge => merge.Range.Overlaps(source) || merge.Range.Overlaps(target)) &&
            !special.Any(range => range.Overlaps(source) || range.Overlaps(target)), UnsafeCell, 409);
        var changes = new Dictionary<Point, XElement?>();
        foreach (var destination in target.Points())
        {
            if (!copy && source.Contains(destination)) continue;
            var origin = copy
                ? new Point(source.Start.Row + destination.Row - target.Start.Row,
                    source.Start.Column + destination.Column - target.Start.Column)
                : new Point(source.Start.Row + Modulo(destination.Row - source.Start.Row, source.Height),
                    source.Start.Column + Modulo(destination.Column - source.Start.Column, source.Width));
            var cell = grid.Get(origin);
            RequireEditableCell(cell);
            RequireEditableCell(grid.Get(destination));
            var newCell = cell is null ? null : new XElement(cell);
            if (newCell is not null && Element(newCell, "f") is { } formula)
            {
                formula.Value = MoveRelativeFormula(formula.Value, origin, destination);
                Element(newCell, "v")?.Remove();
                newCell.Attribute("t")?.Remove();
            }
            changes.Add(destination, newCell);
        }
        return WriteCells(grid, changes);
    }

    static int Modulo(int dividend, int divisor) => (dividend % divisor + divisor) % divisor;
}
