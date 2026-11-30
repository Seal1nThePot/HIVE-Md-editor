using System.Globalization;

namespace Hive.Documents.Excel.Formula;

static class FormulaEvaluator
{
    public static FormulaValue Evaluate(FormulaExpression expression, Func<FormulaReference, IEnumerable<FormulaValue>> read)
    {
        var value = EvaluateScalar(expression, read);
        return value.Kind == FormulaValueKind.Blank ? FormulaValue.Number(0) : value;
    }

    static FormulaValue EvaluateScalar(FormulaExpression expression, Func<FormulaReference, IEnumerable<FormulaValue>> read) =>
        expression switch
        {
            FormulaConstant constant => constant.Value,
            FormulaReference reference => read(reference).First(),
            FormulaUnary unary => Unary(unary, read),
            FormulaBinary binary => Binary(binary, read),
            FormulaAggregate aggregate => Aggregate(aggregate, read),
            _ => throw new InvalidOperationException("Unrecognized formula expression."),
        };

    static FormulaValue Unary(FormulaUnary unary, Func<FormulaReference, IEnumerable<FormulaValue>> read)
    {
        var operand = ToNumber(EvaluateScalar(unary.Operand, read));
        return unary.Operator == '-' && operand.Kind == FormulaValueKind.Number
            ? FormulaValue.Number(-operand.NumericValue)
            : operand;
    }

    static FormulaValue Binary(FormulaBinary binary, Func<FormulaReference, IEnumerable<FormulaValue>> read)
    {
        var left = ToNumber(EvaluateScalar(binary.Left, read));
        var right = ToNumber(EvaluateScalar(binary.Right, read));
        if (left.Kind == FormulaValueKind.Unavailable) return left;
        if (right.Kind == FormulaValueKind.Unavailable) return right;
        if (left.Kind == FormulaValueKind.Error) return left;
        if (right.Kind == FormulaValueKind.Error) return right;
        var l = left.NumericValue;
        var r = right.NumericValue;
        return binary.Operator switch
        {
            '+' => FormulaValue.Number(l + r),
            '-' => FormulaValue.Number(l - r),
            '*' => FormulaValue.Number(l * r),
            '/' when r == 0 => FormulaValue.Error("#DIV/0!"),
            '/' => FormulaValue.Number(l / r),
            _ => throw new InvalidOperationException("Unrecognized formula operator."),
        };
    }

    static FormulaValue Aggregate(FormulaAggregate aggregate, Func<FormulaReference, IEnumerable<FormulaValue>> read)
    {
        var sum = 0.0;
        var count = 0;
        FormulaValue? firstError = null;
        foreach (var argument in aggregate.Arguments)
        {
            var reference = argument as FormulaReference;
            var values = reference == null ? new[] { EvaluateScalar(argument, read) } : read(reference);
            foreach (var value in values)
            {
                if (value.Kind == FormulaValueKind.Unavailable) return value;
                if (value.Kind == FormulaValueKind.Error)
                {
                    firstError ??= value;
                    continue;
                }
                if (reference != null && value.Kind is FormulaValueKind.Blank or FormulaValueKind.Text or FormulaValueKind.Boolean)
                    continue;
                var number = ToNumber(value);
                if (number.Kind == FormulaValueKind.Unavailable) return number;
                if (number.Kind == FormulaValueKind.Error)
                {
                    firstError ??= number;
                    continue;
                }
                sum += number.NumericValue;
                count++;
            }
        }

        if (firstError is { } error) return error;
        if (aggregate.Average && count == 0) return FormulaValue.Error("#DIV/0!");
        if (!double.IsFinite(sum)) return FormulaValue.Error("#NUM!");
        return FormulaValue.Number(aggregate.Average ? sum / count : sum);
    }

    static FormulaValue ToNumber(FormulaValue value) => value.Kind switch
    {
        FormulaValueKind.Blank => FormulaValue.Number(0),
        FormulaValueKind.Boolean => FormulaValue.Number(value.BooleanValue ? 1 : 0),
        FormulaValueKind.Text => CoerceText(value.TextValue!),
        _ => value,
    };

    static FormulaValue CoerceText(string text)
    {
        if (double.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var number) && double.IsFinite(number))
            return FormulaValue.Number(number);
        // Currency, date and localized text conversions depend on Excel's locale.
        return text.Any(char.IsDigit)
            ? FormulaValue.Unavailable(FormulaSkipReason.UnsupportedInput)
            : FormulaValue.Error("#VALUE!");
    }
}
