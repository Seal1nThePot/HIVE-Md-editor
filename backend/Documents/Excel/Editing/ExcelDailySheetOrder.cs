using System.Text.RegularExpressions;
using System.Xml.Linq;
using static Hive.J;

namespace Hive.Documents.Excel.Editing;

internal static partial class ExcelDailyEdit
{
    static readonly Regex SheetOrderFunction = new(@"\G(?:_xlfn\.)?SHEETS?\s*\(",
        RegexOptions.CultureInvariant | RegexOptions.IgnoreCase);

    internal static void RequireSafeSheetOrdering(XDocument workbook, IEnumerable<XDocument> worksheets)
    {
        var workbookRoot = workbook.Root!;
        var names = Element(workbookRoot, "definedNames")?.Elements(workbookRoot.Name.Namespace + "definedName") ?? [];
        var formulas = worksheets.SelectMany(document => document.Root!.Descendants().Where(element =>
            element.Name.Namespace == document.Root.Name.Namespace &&
            element.Name.LocalName is "f" or "formula" or "formula1" or "formula2"));
        const int scanLimit = 16_000_000;
        var remaining = scanLimit;
        foreach (var cell in names.Concat(formulas))
        {
            var formula = cell.Value;
            remaining -= formula.Length;
            Require(remaining >= 0, "需要检查的公式过多，无法安全调整工作表顺序。", 413);
            Require(!UsesSheetOrder(formula), "工作簿含有三维引用或计算工作表次序的公式，无法安全调整工作表顺序。", 409);
        }
    }

    static bool UsesSheetOrder(string formula)
    {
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
                position = SkipBrackets(formula, position);
                var external = ThreeDimensionalPattern.Match(formula, position);
                if (external.Success) position += external.Length;
                continue;
            }
            if (position == 0 || !HasIdentifierCharacter(formula[position - 1]))
            {
                var span = ThreeDimensionalPattern.Match(formula, position);
                if (span.Success)
                {
                    if (!span.Value.Contains('[')) return true;
                    position += span.Length;
                    continue;
                }
                var sheet = QualifierPattern.Match(formula, position);
                if (sheet.Success)
                {
                    if (sheet.Value.Contains(':') && !sheet.Value.Contains('[')) return true;
                    position += sheet.Length;
                    continue;
                }
                if (SheetOrderFunction.Match(formula, position).Success) return true;
            }
            position = character == '\'' ? SkipQuoted(formula, position) : position + 1;
        }
        return false;
    }
}
