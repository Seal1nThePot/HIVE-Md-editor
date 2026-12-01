namespace Hive.Documents.Excel.Formula;

static class ExcelFormulaEngine
{
    const int MaxFormulas = 20_000;
    const int MaxWorkbookFormulaCharacters = 4_000_000;
    const int MaxWorkbookFormulaNodes = 300_000;
    const int MaxRangeCells = 50_000;
    const int MaxDependencyCells = 300_000;
    const int MaxRegionChecks = 300_000;

    public static FormulaRecalculation Recalculate(FormulaWorkbook workbook, FormulaCellAddress changed, bool manualCalculation = false) =>
        Recalculate(workbook, new[] { changed }, manualCalculation);

    public static FormulaRecalculation Recalculate(FormulaWorkbook workbook, IReadOnlyCollection<FormulaCellAddress> changed,
        bool manualCalculation = false) => new Calculation(workbook).Run(changed, manualCalculation);

    sealed class Calculation(FormulaWorkbook workbook)
    {
        sealed record Sheet(string Name, FormulaSheet Data);

        sealed class Plan(ParsedFormula? parsed, FormulaSkipReason? skip)
        {
            public ParsedFormula? Parsed { get; } = parsed;
            public FormulaSkipReason? Skip { get; set; } = skip;
            public HashSet<FormulaCellAddress> Dependencies { get; } = [];
        }

        readonly Dictionary<string, Sheet> sheets = new(StringComparer.OrdinalIgnoreCase);
        readonly Dictionary<FormulaCellAddress, Plan> plans = [];
        readonly Dictionary<FormulaCellAddress, List<FormulaCellAddress>> readers = [];
        readonly Dictionary<FormulaCellAddress, FormulaValue> results = [];
        readonly HashSet<FormulaCellAddress> dirty = [];
        long dependencyCells;
        int regionChecks;

        public FormulaRecalculation Run(IReadOnlyCollection<FormulaCellAddress> changed, bool manual)
        {
            if (!LoadPlans()) return WorkbookLimit();
            foreach (var edited in changed)
                if (sheets.TryGetValue(edited.Sheet, out var sheet))
                    dirty.Add(edited with { Sheet = sheet.Name });

            if (!IndexDependencies()) return WorkbookLimit();
            var affected = FindAffected();
            var outcomes = new Dictionary<FormulaCellAddress, FormulaOutcome>(affected.Count);
            if (manual)
            {
                foreach (var address in affected)
                    outcomes.Add(address, FormulaOutcome.Skipped(plans[address].Skip ?? FormulaSkipReason.ManualCalculation));
                return new(outcomes);
            }

            var evaluationOrder = DependencyOrder(affected);
            RecordCycles(evaluationOrder);
            foreach (var address in evaluationOrder)
            {
                if (results.ContainsKey(address)) continue;
                var plan = plans[address];
                if (plan.Skip is { } skip)
                    results.Add(address, FormulaValue.Unavailable(skip));
                else if (plan.Dependencies.Any(input => results[input].Kind == FormulaValueKind.Unavailable))
                    results.Add(address, FormulaValue.Unavailable(FormulaSkipReason.UnsupportedDependency));
                else
                    results.Add(address, FormulaEvaluator.Evaluate(plan.Parsed!.Expression,
                        reference => ReadReference(address.Sheet, reference)));
            }
            foreach (var address in affected)
                outcomes.Add(address, FormulaOutcome.FromValue(results[address]));
            return new(outcomes);
        }

        bool LoadPlans()
        {
            long characters = 0;
            var nodes = 0;
            foreach (var (name, data) in workbook.Sheets)
            {
                if (!sheets.TryAdd(name, new Sheet(name, data))) return false;
                foreach (var (position, definition) in data.Formulas)
                {
                    if (plans.Count == MaxFormulas) return false;
                    var skip = definition.Unavailable;
                    ParsedFormula? parsed = null;
                    if (skip == null)
                    {
                        characters += definition.Expression.Length;
                        if (characters > MaxWorkbookFormulaCharacters) return false;
                        parsed = FormulaParser.Parse(definition.Expression, out skip);
                        nodes += parsed?.NodeCount ?? 0;
                        if (nodes > MaxWorkbookFormulaNodes) return false;
                    }
                    plans.Add(new(name, position.Row, position.Column), new Plan(parsed, skip));
                }
            }
            return true;
        }

        bool IndexDependencies()
        {
            foreach (var (address, plan) in plans)
            {
                if (plan.Parsed == null) continue;
                if (plan.Parsed.References.Any(reference => Area(reference) > MaxRangeCells))
                {
                    plan.Skip = FormulaSkipReason.ResourceLimit;
                    continue;
                }
                foreach (var reference in plan.Parsed.References)
                {
                    if (!sheets.TryGetValue(reference.Sheet ?? address.Sheet, out var sheet)) continue;
                    if (sheet.Data.UnavailableRegions is { } regions)
                    {
                        foreach (var region in regions)
                        {
                            if (++regionChecks > MaxRegionChecks) return false;
                            if (!region.Intersects(reference.Top, reference.Left, reference.Bottom, reference.Right)) continue;
                            plan.Skip = FormulaSkipReason.UnsupportedDependency;
                            break;
                        }
                        if (plan.Skip != null) break;
                    }
                    dependencyCells += Area(reference);
                    if (dependencyCells > MaxDependencyCells) return false;
                    for (var row = reference.Top; row <= reference.Bottom; row++)
                    for (var column = reference.Left; column <= reference.Right; column++)
                    {
                        var input = new FormulaCellAddress(sheet.Name, row, column);
                        if (plans.ContainsKey(input))
                        {
                            if (plan.Dependencies.Add(input)) AddReader(input, address);
                        }
                        else if (dirty.Contains(input))
                        {
                            AddReader(input, address);
                        }
                    }
                }
                if (plan.Skip != null) plan.Dependencies.Clear();
            }
            return true;
        }

        static long Area(FormulaReference reference) =>
            (long)(reference.Bottom - reference.Top + 1) * (reference.Right - reference.Left + 1);

        void AddReader(FormulaCellAddress input, FormulaCellAddress reader)
        {
            if (!readers.TryGetValue(input, out var list)) readers.Add(input, list = []);
            list.Add(reader);
        }

        HashSet<FormulaCellAddress> FindAffected()
        {
            // A formula whose full dependencies are unknown might be stale after any edit.
            var affected = plans.Where(entry => entry.Value.Skip != null).Select(entry => entry.Key).ToHashSet();
            affected.UnionWith(dirty.Where(plans.ContainsKey));
            var pending = new Queue<FormulaCellAddress>(affected.Concat(dirty.Where(address => !plans.ContainsKey(address))));
            while (pending.TryDequeue(out var modified))
            {
                if (!readers.TryGetValue(modified, out var dependents)) continue;
                foreach (var dependent in dependents)
                    if (affected.Add(dependent)) pending.Enqueue(dependent);
            }
            return affected;
        }

        List<FormulaCellAddress> DependencyOrder(IEnumerable<FormulaCellAddress> roots)
        {
            var order = new List<FormulaCellAddress>();
            var seen = new HashSet<FormulaCellAddress>();
            var stack = new Stack<(FormulaCellAddress Address, bool VisitedInputs)>();
            foreach (var root in roots)
            {
                stack.Push((root, false));
                while (stack.TryPop(out var entry))
                {
                    if (entry.VisitedInputs)
                    {
                        order.Add(entry.Address);
                        continue;
                    }
                    if (!seen.Add(entry.Address)) continue;
                    stack.Push((entry.Address, true));
                    foreach (var dependency in plans[entry.Address].Dependencies)
                        stack.Push((dependency, false));
                }
            }
            return order;
        }

        void RecordCycles(List<FormulaCellAddress> evaluationOrder)
        {
            // Reverse traversal in reverse finish order yields the strongly connected formula groups.
            var remaining = evaluationOrder.ToHashSet();
            var stack = new Stack<FormulaCellAddress>();
            var component = new List<FormulaCellAddress>();
            for (var i = evaluationOrder.Count - 1; i >= 0; i--)
            {
                var root = evaluationOrder[i];
                if (!remaining.Remove(root)) continue;
                component.Clear();
                stack.Push(root);
                while (stack.TryPop(out var current))
                {
                    component.Add(current);
                    if (!readers.TryGetValue(current, out var related)) continue;
                    foreach (var reader in related)
                        if (plans[reader].Dependencies.Contains(current) && remaining.Remove(reader))
                            stack.Push(reader);
                }
                if (component.Count == 1 && !plans[root].Dependencies.Contains(root)) continue;
                foreach (var member in component) results.Add(member, FormulaValue.Unavailable(FormulaSkipReason.Cycle));
            }
        }

        IEnumerable<FormulaValue> ReadReference(string localSheet, FormulaReference reference)
        {
            if (!sheets.TryGetValue(reference.Sheet ?? localSheet, out var sheet))
            {
                yield return FormulaValue.Error("#REF!");
                yield break;
            }
            for (var row = reference.Top; row <= reference.Bottom; row++)
            for (var column = reference.Left; column <= reference.Right; column++)
            {
                var address = new FormulaCellAddress(sheet.Name, row, column);
                if (plans.ContainsKey(address))
                    yield return results[address];
                else
                    yield return sheet.Data.Values.GetValueOrDefault((row, column));
            }
        }

        static FormulaRecalculation WorkbookLimit() =>
            new(new Dictionary<FormulaCellAddress, FormulaOutcome>(), FormulaSkipReason.ResourceLimit);
    }
}
