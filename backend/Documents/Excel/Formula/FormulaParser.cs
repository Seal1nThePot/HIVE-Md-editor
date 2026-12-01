using System.Globalization;
using System.Text;

namespace Hive.Documents.Excel.Formula;

abstract record FormulaExpression;
sealed record FormulaConstant(FormulaValue Value) : FormulaExpression;
sealed record FormulaReference(string? Sheet, int Top, int Left, int Bottom, int Right, bool IsRange) : FormulaExpression;
sealed record FormulaUnary(char Operator, FormulaExpression Operand) : FormulaExpression;
sealed record FormulaBinary(char Operator, FormulaExpression Left, FormulaExpression Right) : FormulaExpression;
sealed record FormulaAggregate(bool Average, IReadOnlyList<FormulaExpression> Arguments) : FormulaExpression;

sealed record ParsedFormula(FormulaExpression Expression, IReadOnlyList<FormulaReference> References, int NodeCount);

sealed class FormulaParser(string formula)
{
    const int MaxCharacters = 8192;
    const int MaxNodes = 512;
    const int MaxDepth = 64;
    const int MaxArguments = 255;
    const int MaxColumns = 16384;
    const int MaxRows = 1048576;
    static readonly string[] Errors = ["#DIV/0!", "#VALUE!", "#REF!", "#NUM!", "#N/A", "#NAME?", "#NULL!"];

    readonly List<FormulaReference> references = [];
    int offset;
    int nodeCount;

    sealed class Rejected(FormulaSkipReason reason) : Exception
    {
        public FormulaSkipReason Reason { get; } = reason;
    }

    public static ParsedFormula? Parse(string text, out FormulaSkipReason? skip)
    {
        if (text.Length > MaxCharacters)
        {
            skip = FormulaSkipReason.ResourceLimit;
            return null;
        }
        try
        {
            var parser = new FormulaParser(text);
            parser.Take('=');
            var expression = RequireScalar(parser.ReadAdditive(0));
            if (parser.offset != text.Length) throw Reject();
            skip = null;
            return new(expression, parser.references, parser.nodeCount);
        }
        catch (Rejected rejected)
        {
            skip = rejected.Reason;
            return null;
        }
    }

    FormulaExpression ReadAdditive(int depth)
    {
        var left = ReadMultiplicative(depth);
        while (Peek() is '+' or '-')
        {
            var op = formula[offset++];
            left = Count(new FormulaBinary(op, RequireScalar(left), RequireScalar(ReadMultiplicative(depth))));
        }
        return left;
    }

    FormulaExpression ReadMultiplicative(int depth)
    {
        var left = ReadUnary(depth);
        while (Peek() is '*' or '/')
        {
            var op = formula[offset++];
            left = Count(new FormulaBinary(op, RequireScalar(left), RequireScalar(ReadUnary(depth))));
        }
        return left;
    }

    FormulaExpression ReadUnary(int depth)
    {
        if (depth >= MaxDepth) throw Reject(FormulaSkipReason.ResourceLimit);
        if (Peek() is '+' or '-')
        {
            var op = formula[offset++];
            return Count(new FormulaUnary(op, RequireScalar(ReadUnary(depth + 1))));
        }
        return ReadPrimary(depth);
    }

    FormulaExpression ReadPrimary(int depth)
    {
        if (Take('('))
        {
            var expression = ReadAdditive(depth + 1);
            if (!Take(')')) throw Reject();
            return expression;
        }
        if (Peek() == '#') return ReadError();
        if (TryReadSheet(out var sheet))
            return Peek() == '#' ? ReadError() : ReadReference(sheet);

        var start = offset;
        while (IsNameCharacter(Current)) offset++;
        var identifier = formula.AsSpan(start, offset - start);
        if (Current == '(' && identifier.Length > 0) return ReadAggregate(identifier, depth);
        if (identifier.Equals("TRUE", StringComparison.OrdinalIgnoreCase)) return Count(new FormulaConstant(FormulaValue.Boolean(true)));
        if (identifier.Equals("FALSE", StringComparison.OrdinalIgnoreCase)) return Count(new FormulaConstant(FormulaValue.Boolean(false)));

        offset = start;
        return char.IsAsciiDigit(Current) || Current == '.' && char.IsAsciiDigit(CharacterAt(offset + 1))
            ? ReadNumber()
            : ReadReference(null);
    }

    FormulaAggregate ReadAggregate(ReadOnlySpan<char> identifier, int depth)
    {
        var isAverage = identifier.Equals("AVERAGE", StringComparison.OrdinalIgnoreCase);
        if (!isAverage && !identifier.Equals("SUM", StringComparison.OrdinalIgnoreCase)) throw Reject();
        offset++;
        var arguments = new List<FormulaExpression>();
        do
        {
            if (arguments.Count == MaxArguments) throw Reject(FormulaSkipReason.ResourceLimit);
            arguments.Add(ReadAdditive(depth + 1));
        } while (Take(','));
        if (!Take(')')) throw Reject();
        return Count(new FormulaAggregate(isAverage, arguments));
    }

    FormulaConstant ReadNumber()
    {
        var start = offset;
        while (char.IsAsciiDigit(Current)) offset++;
        if (Current == '.')
        {
            offset++;
            while (char.IsAsciiDigit(Current)) offset++;
        }
        if (Current is 'E' or 'e')
        {
            offset++;
            if (Current is '+' or '-') offset++;
            var exponentStart = offset;
            while (char.IsAsciiDigit(Current)) offset++;
            if (offset == exponentStart) throw Reject();
        }
        if (!double.TryParse(formula.AsSpan(start, offset - start), NumberStyles.Float, CultureInfo.InvariantCulture, out var number))
            throw Reject();
        return Count(new FormulaConstant(FormulaValue.Number(number)));
    }

    FormulaConstant ReadError()
    {
        foreach (var error in Errors)
        {
            if (!formula.AsSpan(offset).StartsWith(error, StringComparison.OrdinalIgnoreCase)) continue;
            offset += error.Length;
            if (error == "#REF!" && (Current == '$' || char.IsAsciiLetter(Current)))
            {
                // The storage grammar also permits a deleted sheet marker before an A1 area.
                ReadPosition();
                if (Take(':')) ReadPosition();
            }
            return Count(new FormulaConstant(FormulaValue.Error(error)));
        }
        throw Reject();
    }

    FormulaReference ReadReference(string? sheet)
    {
        var (row, column) = ReadPosition();
        var reference = new FormulaReference(sheet, row, column, row, column, false);
        if (Take(':'))
        {
            Peek();
            if (TryReadSheet(out var endSheet) && !string.Equals(sheet, endSheet, StringComparison.OrdinalIgnoreCase))
                throw Reject();
            var (endRow, endColumn) = ReadPosition();
            reference = new FormulaReference(sheet, Math.Min(row, endRow), Math.Min(column, endColumn),
                Math.Max(row, endRow), Math.Max(column, endColumn), true);
        }
        references.Add(reference);
        return Count(reference);
    }

    (int Row, int Column) ReadPosition()
    {
        if (Current == '$') offset++;
        var column = 0;
        while (char.IsAsciiLetter(Current))
        {
            column = column * 26 + char.ToUpperInvariant(Current) - 'A' + 1;
            if (column > MaxColumns) throw Reject();
            offset++;
        }
        if (Current == '$') offset++;
        if (Current is < '1' or > '9') throw Reject();
        var row = 0;
        while (char.IsAsciiDigit(Current))
        {
            row = row * 10 + Current - '0';
            if (row > MaxRows) throw Reject();
            offset++;
        }
        if (row == 0 || column == 0) throw Reject();
        return (row, column);
    }

    bool TryReadSheet(out string? name)
    {
        name = null;
        if (Current == '[') throw Reject(FormulaSkipReason.ExternalReference);
        if (Current == '\'')
        {
            name = ReadQuotedSheet();
            if (Current != '!') throw Reject();
            offset++;
            return true;
        }
        var start = offset;
        while (IsNameCharacter(Current)) offset++;
        if (offset > start && Current == '!')
        {
            name = formula[start..offset++];
            return true;
        }
        offset = start;
        return false;
    }

    string ReadQuotedSheet()
    {
        offset++;
        var name = new StringBuilder();
        while (offset < formula.Length)
        {
            var ch = formula[offset++];
            if (ch == '\'')
            {
                if (Current != '\'')
                {
                    if (name.Length == 0) throw Reject();
                    var value = name.ToString();
                    if (value.Contains('[') || value.Contains(']')) throw Reject(FormulaSkipReason.ExternalReference);
                    if (value.Contains(':')) throw Reject();
                    return value;
                }
                offset++;
            }
            name.Append(ch);
        }
        throw Reject();
    }

    T Count<T>(T node) where T : FormulaExpression
    {
        if (++nodeCount > MaxNodes) throw Reject(FormulaSkipReason.ResourceLimit);
        return node;
    }

    static FormulaExpression RequireScalar(FormulaExpression expression) => expression is FormulaReference { IsRange: true }
        ? throw Reject()
        : expression;

    static Rejected Reject(FormulaSkipReason reason = FormulaSkipReason.UnsupportedSyntax) => new(reason);
    static bool IsNameCharacter(char ch) => char.IsLetterOrDigit(ch) || ch is '_' or '.';
    char CharacterAt(int index) => index < formula.Length ? formula[index] : '\0';
    char Current => CharacterAt(offset);

    char Peek()
    {
        while (Current is ' ' or '\t' or '\r' or '\n') offset++;
        return Current;
    }

    bool Take(char token)
    {
        if (Peek() != token) return false;
        offset++;
        return true;
    }
}
