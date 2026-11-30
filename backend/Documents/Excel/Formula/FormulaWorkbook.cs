namespace Hive.Documents.Excel.Formula;

readonly record struct FormulaCellAddress(string Sheet, int Row, int Column);

sealed record FormulaWorkbook(IReadOnlyDictionary<string, FormulaSheet> Sheets);

sealed record FormulaSheet(
    IReadOnlyDictionary<(int Row, int Column), FormulaValue> Values,
    IReadOnlyDictionary<(int Row, int Column), FormulaDefinition> Formulas,
    IReadOnlyList<FormulaRegion>? UnavailableRegions = null);

sealed record FormulaDefinition(string Expression, FormulaSkipReason? Unavailable = null);

readonly record struct FormulaRegion(int Top, int Left, int Bottom, int Right, FormulaSkipReason Reason)
{
    public bool Intersects(int top, int left, int bottom, int right) =>
        top <= Bottom && bottom >= Top && left <= Right && right >= Left;
}

enum FormulaSkipReason
{
    UnsupportedSyntax,
    UnsupportedFormulaKind,
    ExternalReference,
    UnsupportedDependency,
    Cycle,
    ResourceLimit,
    ManualCalculation,
    UnsupportedInput,
}

enum FormulaValueKind { Blank, Number, Text, Boolean, Error, Unavailable }

readonly record struct FormulaValue
{
    public FormulaValueKind Kind { get; }
    public double NumericValue { get; }
    public string? TextValue { get; }
    public bool BooleanValue { get; }
    public FormulaSkipReason? SkipReason { get; }

    FormulaValue(FormulaValueKind kind, double number = 0, string? text = null, bool boolean = false,
        FormulaSkipReason? skipReason = null)
    {
        Kind = kind;
        NumericValue = number;
        TextValue = text;
        BooleanValue = boolean;
        SkipReason = skipReason;
    }

    public static FormulaValue Blank => default;
    public static FormulaValue Number(double number) => double.IsFinite(number)
        ? new(FormulaValueKind.Number, number)
        : Error("#NUM!");
    public static FormulaValue Text(string text) => new(FormulaValueKind.Text, text: text);
    public static FormulaValue Boolean(bool value) => new(FormulaValueKind.Boolean, boolean: value);
    public static FormulaValue Error(string code) => new(FormulaValueKind.Error, text: code);
    public static FormulaValue Unavailable(FormulaSkipReason reason) => new(FormulaValueKind.Unavailable, skipReason: reason);
}

readonly record struct FormulaOutcome(FormulaValue? Value, FormulaSkipReason? SkipReason)
{
    public static FormulaOutcome FromValue(FormulaValue value) => value.Kind == FormulaValueKind.Unavailable
        ? Skipped(value.SkipReason!.Value)
        : new(value, null);

    public static FormulaOutcome Skipped(FormulaSkipReason reason) => new(null, reason);
}

sealed record FormulaRecalculation(IReadOnlyDictionary<FormulaCellAddress, FormulaOutcome> Outcomes,
    FormulaSkipReason? WorkbookSkipReason = null);
