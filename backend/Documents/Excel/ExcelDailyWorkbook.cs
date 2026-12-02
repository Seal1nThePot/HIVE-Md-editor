using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Xml.Linq;
using Hive.Documents.Excel.Editing;
using Hive.Documents.Excel.Formula;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Excel;

sealed record ExcelDailyMutation(OfficePartEdit[] Parts, ExcelFormulaEdit? Calculation);

sealed partial class ExcelDailyWorkbook
{
    const string ContentTypesPath = "[Content_Types].xml";
    const string RelationshipNamespace = "http://schemas.openxmlformats.org/package/2006/relationships";
    const string OfficeRelationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    readonly OpenXmlPackage package;
    readonly XDocument workbook;
    readonly XElement workbookRoot;
    readonly XElement declarations;
    readonly Dictionary<string, XDocument> changes = new(StringComparer.Ordinal);
    readonly HashSet<string> added = new(StringComparer.Ordinal);
    readonly HashSet<string> removed = new(StringComparer.Ordinal);

    public ExcelDailyWorkbook(OpenXmlPackage package)
    {
        this.package = package;
        workbook = package.DocumentForEdit(package.MainPart, "workbook");
        workbookRoot = workbook.Root!;
        declarations = workbookRoot.Child("sheets") ?? throw new ApiException("Excel 工作簿缺少工作表目录。", 422);
    }

    public IReadOnlyList<string> Find(string sheetId, JsonElement args)
    {
        var sheet = LoadSheet(VisibleSheet(sheetId));
        return ExcelDailyEdit.Find(sheet.Document, args, SharedStrings());
    }

    public ExcelDailyMutation Apply(string kind, string? sheetId, JsonElement args)
    {
        Require(!package.Signed && !ExcelLocalEdit.IsWorkbookReadOnly(workbookRoot), "这个 Excel 工作簿只能预览。", 409);
        if (kind is "moveCells" or "copyCells" && args.TryGetProperty("sourceSheetId", out var source))
            Require(source.ValueKind == JsonValueKind.String && source.GetString() == sheetId, "当前仅支持同一工作表内的单元格复制与移动。", 409);
        ExcelFormulaEdit? calculation = null;
        string[]? sharedStrings = null;
        string[] Strings() => sharedStrings ??= SharedStrings();
        if (kind == "addSheet")
        {
            RequireWritableStructure();
            AddSheet(args);
        }
        else
        {
            var declaration = VisibleSheet(sheetId);
            if (kind == "copySheet")
            {
                RequireWritableStructure();
                CopySheet(declaration, args);
            }
            else if (kind == "moveSheet")
            {
                RequireWritableStructure();
                var previous = declarations.Children("sheet").ToArray();
                var before = OptionalId(args);
                if (before != declaration && declaration.ElementsAfterSelf(declarations.Name.Namespace + "sheet").FirstOrDefault() != before)
                {
                    CheckSheetOrdering(previous);
                    declaration.Remove();
                    if (before == null) declarations.Add(declaration);
                    else before.AddBeforeSelf(declaration);
                    RemapSheetIndices(previous, remapLocalNames: true);
                    QueueWorkbook();
                }
            }
            else if (kind is "renameSheet" or "deleteSheet" or "insertRows" or "deleteRows" or "insertColumns" or "deleteColumns" or "moveCells" or "reorderAxis")
            {
                if (ChangeStructure(kind, declaration, args))
                    calculation = ExcelFormulaEdit.Recalculate(package, workbookRoot, [], changes, full: true);
            }
            else
            {
                var sheet = LoadSheet(declaration);
                var previous = new XDocument(sheet.Document);
                IReadOnlyList<string> affected = [];
                if (kind == "format")
                {
                    ApplyFormatting(sheet.Document, args);
                }
                else if (kind == "formatRichText")
                {
                    var sharedPath = package.PartOfType(package.MainPart, "sharedStrings");
                    var stylePath = package.PartOfType(package.MainPart, "styles");
                    var shared = sharedPath is null ? null : package.Xml(sharedPath);
                    affected = ExcelDailyEdit.FormatRichText(sheet.Document, shared, stylePath is null ? null : package.Xml(stylePath), args,
                        out var replacedSharedReference);
                    if (replacedSharedReference) RemoveSharedStringReferences(sharedPath, shared, 1);
                    if (affected.Count > 0 && args.TryGetProperty("wrapText", out var richWrap) && richWrap.ValueKind == JsonValueKind.True)
                    {
                        Require(args.GetProperty("value").GetString()!.Contains('\n'), "请对多行文本应用自动换行。");
                        ApplyFormatting(sheet.Document, JsonSerializer.SerializeToElement(new { wrapText = true }), affected);
                    }
                }
                else if (kind == "copyFormat")
                {
                    var stylePath = package.PartOfType(package.MainPart, "styles");
                    var styles = stylePath == null ? null : Part(stylePath, "styleSheet", workbookRoot.Name.Namespace).Document.Root;
                    ExcelDailyEdit.CopyFormat(sheet.Document, styles, args);
                }
                else if (kind == "conditionalFormat")
                {
                    ApplyConditionalFormatting(sheet.Document, args);
                }
                else affected = ExcelDailyEdit.Apply(sheet.Document, kind, args,
                    kind is "sort" or "filter" or "replace" ? Strings() : null,
                    date1904: kind == "sort" && workbookRoot.Child("workbookPr").Attr("date1904") is "1" or "true");

                if (kind == "setCells" && args.TryGetProperty("wrapText", out var wrap))
                {
                    Require(wrap.ValueKind is JsonValueKind.True or JsonValueKind.False, "Excel 自动换行选项无效。");
                    var enabled = wrap.GetBoolean();
                    Require(affected.Count > 0 && args.GetProperty("cells").EnumerateArray().All(cell =>
                        cell.GetProperty("type").GetString() == "text" && (!enabled || cell.GetProperty("value").GetString()!.Contains('\n'))),
                        "请对本次编辑的多行文本应用自动换行。");
                    ApplyFormatting(sheet.Document, JsonSerializer.SerializeToElement(new { wrapText = enabled }), affected);
                }
                if (kind is "format" or "setCells" or "formatRichText" && args.TryGetProperty("autoFit", out var autoFit))
                {
                    if (kind == "format" && args.TryGetProperty("wrapText", out var formatWrap) && formatWrap.ValueKind == JsonValueKind.True)
                        ExcelDailyEdit.FitWrappedRows(sheet.Document, autoFit, args);
                    else ExcelDailyEdit.Apply(sheet.Document, "autoFit", autoFit);
                }

                if (!XNode.DeepEquals(previous, sheet.Document))
                {
                    changes[sheet.Path] = sheet.Document;
                    if (affected.Count > 0)
                    {
                        if (FormulaDefinitionsChanged(previous.Root!, sheet.Document.Root!)) RemoveCalculationChain();
                        var seeds = affected.Select(address =>
                        {
                            Require(ExcelPreview.Position(address, out var row, out var column), "Excel 单元格地址无效。", 422);
                            return new FormulaCellAddress(sheet.Name, row, column);
                        }).ToArray();
                        calculation = ExcelFormulaEdit.Recalculate(package, workbookRoot, seeds, changes);
                    }
                }
                if (kind is "setCells" or "fill" or "copyCells" or "replace" or "formatRichText")
                    ExcelDailyEdit.EnforceListValidation(sheet.Document.Root!, affected, Strings, sheet.Name, calculation);
            }
        }
        if (calculation != null)
            foreach (var document in changes.Values.Where(document => document.Root?.Name.LocalName == "worksheet"))
                ExcelDailyEdit.RefreshFilter(document.Root!, Strings);
        var parts = changes.Select(item => new OfficePartEdit(item.Key, item.Value, added.Contains(item.Key)))
            .Concat(removed.Select(path => new OfficePartEdit(path, null))).ToArray();
        return new(parts, calculation);
    }

    void ApplyConditionalFormatting(XDocument sheet, JsonElement args)
    {
        var clear = args.TryGetProperty("clear", out var flag) && flag.ValueKind == JsonValueKind.True;
        if (clear)
        {
            var existing = package.PartOfType(package.MainPart, "styles");
            var style = existing == null ? null : Part(existing, "styleSheet", workbookRoot.Name.Namespace).Document;
            ExcelDailyEdit.ConditionalFormat(sheet, style, args);
            return;
        }
        var part = LoadOrCreateStyles();
        var previous = new XDocument(part.Document);
        ExcelDailyEdit.ConditionalFormat(sheet, part.Document, args);
        if (!XNode.DeepEquals(previous, part.Document)) changes[part.Path] = part.Document;
    }

    void ApplyFormatting(XDocument sheet, JsonElement args, IReadOnlyList<string>? edited = null)
    {
        var style = LoadOrCreateStyles();
        var previous = new XDocument(style.Document);
        var sharedPath = package.PartOfType(package.MainPart, "sharedStrings");
        XElement? shared = null;
        XElement[]? entries = null;
        XElement[] SharedEntries() => entries ??= (shared = sharedPath is null ? null : package.Xml(sharedPath)).Children("si").ToArray();
        var replaced = ExcelDailyEdit.Format(sheet, style.Document, args, edited, SharedEntries);
        if (replaced > 0) RemoveSharedStringReferences(sharedPath, shared, replaced);
        if (!XNode.DeepEquals(previous, style.Document)) changes[style.Path] = style.Document;
    }

    void RemoveSharedStringReferences(string? path, XElement? shared, int removed)
    {
        if (path is null || !uint.TryParse(shared.Attr("count"), NumberStyles.None, CultureInfo.InvariantCulture, out var count) || count < removed) return;
        var copy = package.DocumentForEdit(path, "sst");
        copy.Root!.SetAttributeValue("count", count - removed);
        changes[path] = copy;
    }

    static bool FormulaDefinitionsChanged(XElement before, XElement after) => !ExcelFormulaEdit.WorksheetCells(before)
        .Where(item => item.Cell.Child("f") != null).Select(item => (item.Position, item.Cell.Child("f")?.ToString(SaveOptions.DisableFormatting)))
        .SequenceEqual(ExcelFormulaEdit.WorksheetCells(after).Where(item => item.Cell.Child("f") != null)
            .Select(item => (item.Position, item.Cell.Child("f")?.ToString(SaveOptions.DisableFormatting))));

    string[] SharedStrings()
    {
        var path = package.PartOfType(package.MainPart, "sharedStrings");
        return path == null ? [] : package.Xml(path).Children("si").Select(ExcelPreview.RichText).ToArray();
    }

    XElement VisibleSheet(string? id)
    {
        var matches = declarations.Children("sheet").Where(node => SheetId(node) == id && id != null).Take(2).ToArray();
        Require(matches is [var found] && found.Attr("state") is not ("hidden" or "veryHidden"), "找不到可见的 Excel 工作表。", 404);
        return matches[0];
    }

    static string? SheetId(XElement sheet) => uint.TryParse(sheet.Attr("sheetId"), NumberStyles.None, CultureInfo.InvariantCulture, out var value) && value > 0
        ? value.ToString(CultureInfo.InvariantCulture) : null;

    XElement? OptionalId(JsonElement args)
    {
        if (!args.TryGetProperty("beforeSheetId", out var id)) return null;
        Require(id.ValueKind == JsonValueKind.String, "Excel 工作表位置无效。");
        return VisibleSheet(id.GetString());
    }

    (string Name, string Path, XDocument Document) LoadSheet(XElement declaration)
    {
        var path = package.LinkedPart(package.MainPart, declaration.Attr("id"));
        var name = declaration.Attr("name");
        Require(path != null && name != null, "Excel 工作表信息无效。", 422);
        return (name, path, package.DocumentForEdit(path, "worksheet"));
    }

    void RequireWritableStructure() => Require(workbookRoot.Child("workbookProtection").Attr("lockStructure") is not ("1" or "true"),
        "这个 Excel 工作簿启用了工作表结构保护。", 409);

    void CheckSheetOrdering(XElement[] sheets)
    {
        Require(sheets.Length <= 128, "Excel 工作表数量超过当前编辑上限。", 413);
        ExcelDailyEdit.RequireSafeSheetOrdering(workbook, sheets.Select(item => LoadSheet(item).Document));
    }

    DocumentPart Part(string path, string element, XNamespace ns)
    {
        if (changes.TryGetValue(path, out var queued)) return new(path, queued);
        if (package.HasPart(path)) return new(path, package.DocumentForEdit(path, element));
        var document = new XDocument(new XElement(ns + element));
        added.Add(path);
        return new(path, document);
    }

    readonly record struct DocumentPart(string Path, XDocument Document);

    DocumentPart Relations() => Part(OpenXmlPackage.RelationPath(package.MainPart), "Relationships", RelationshipNamespace);
    DocumentPart ContentTypes() => Part(ContentTypesPath, "Types", "http://schemas.openxmlformats.org/package/2006/content-types");
    void QueueWorkbook() => changes[package.MainPart] = workbook;

    string AddRelationship(DocumentPart relations, string suffix, string target)
    {
        var root = relations.Document.Root!;
        var baseType = root.Elements().Select(item => item.Attr("Type")).FirstOrDefault(type =>
            type?.EndsWith("/worksheet", StringComparison.Ordinal) == true);
        var prefix = baseType == null ? OfficeRelationships : baseType[..baseType.LastIndexOf('/')];
        var id = "rId" + RandomNumberGenerator.GetHexString(16, lowercase: true);
        root.Add(new XElement(root.Name.Namespace + "Relationship", new XAttribute("Id", id),
            new XAttribute("Type", prefix + "/" + suffix), new XAttribute("Target", target)));
        changes[relations.Path] = relations.Document;
        return id;
    }

    void AddContentType(string path, string suffix)
    {
        var types = ContentTypes();
        var root = types.Document.Root!;
        root.Add(new XElement(root.Name.Namespace + "Override", new XAttribute("PartName", "/" + path),
            new XAttribute("ContentType", "application/vnd.openxmlformats-officedocument.spreadsheetml." + suffix + "+xml")));
        changes[types.Path] = types.Document;
    }

    string AdjacentPart(string relative) => package.MainPart[..(package.MainPart.LastIndexOf('/') + 1)] + relative;

    void AddSheet(JsonElement args)
    {
        Require(args.TryGetProperty("name", out var nameValue) && nameValue.ValueKind == JsonValueKind.String, "请输入工作表名称。");
        var name = ExcelDailyEdit.ValidateNewName(nameValue.GetString()!);
        var ns = workbookRoot.Name.Namespace;
        InsertSheet(name, OptionalId(args), new XDocument(new XElement(ns + "worksheet", new XElement(ns + "sheetData"))));
    }

    (string Path, int Index) InsertSheet(string name, XElement? before, XDocument content)
    {
        var previous = declarations.Children("sheet").ToArray();
        Require(previous.Length < 128, "Excel 工作表数量超过当前编辑上限。", 413);
        Require(!previous.Any(item => string.Equals(item.Attr("name"), name, StringComparison.OrdinalIgnoreCase)), "已有同名的 Excel 工作表。", 409);
        CheckSheetOrdering(previous);
        int sheetId;
        do sheetId = RandomNumberGenerator.GetInt32(1, 65535);
        while (previous.Any(item => SheetId(item) == sheetId.ToString(CultureInfo.InvariantCulture)));

        var ns = workbookRoot.Name.Namespace;
        var relationshipNamespace = previous.SelectMany(item => item.Attributes()).FirstOrDefault(attribute => attribute.Name.LocalName == "id")?.Name.Namespace
            ?? (XNamespace)OfficeRelationships;
        var target = "worksheets/sheet-" + RandomNumberGenerator.GetHexString(16, lowercase: true) + ".xml";
        var path = AdjacentPart(target);
        Require(!package.HasPart(path), "Excel 工作表部件路径已存在。", 409);
        added.Add(path);
        changes[path] = content;
        var relation = AddRelationship(Relations(), "worksheet", target);
        AddContentType(path, "worksheet");
        var declaration = new XElement(ns + "sheet", new XAttribute("name", name), new XAttribute("sheetId", sheetId),
            new XAttribute(relationshipNamespace + "id", relation));
        if (before == null) declarations.Add(declaration);
        else before.AddBeforeSelf(declaration);
        RemapSheetIndices(previous, remapLocalNames: true);
        QueueWorkbook();
        return (path, before == null ? previous.Length : System.Array.IndexOf(previous, before));
    }

    DocumentPart LoadOrCreateStyles()
    {
        var existing = package.PartOfType(package.MainPart, "styles");
        if (existing != null) return Part(existing, "styleSheet", workbookRoot.Name.Namespace);
        const string target = "styles.xml";
        var path = AdjacentPart(target);
        Require(!package.HasPart(path), "Excel 包内已有未登记的样式部件。", 409);
        var style = new DocumentPart(path, ExcelDailyEdit.CreateStyles(workbookRoot.Name.Namespace));
        added.Add(path);
        AddRelationship(Relations(), "styles", target);
        AddContentType(path, "styles");
        return style;
    }

    void RemovePart(DocumentPart relations, XElement relation)
    {
        var path = OpenXmlPackage.ResolveTarget(package.MainPart, relation);
        Require(path != null && package.HasPart(path), "Excel 包内关系无效。", 422);
        Require(!relations.Document.Root!.Elements().Any(other => other != relation && OpenXmlPackage.ResolveTarget(package.MainPart, other) == path),
            "Excel 部件仍被其他工作表使用。", 409);
        relation.Remove();
        changes[relations.Path] = relations.Document;
        var types = ContentTypes();
        foreach (var item in types.Document.Root!.Elements().Where(item => item.Attr("PartName") == "/" + path).ToArray())
            item.Remove();
        changes[types.Path] = types.Document;
        removed.Add(path);
        changes.Remove(path);
    }

    void RemoveCalculationChain()
    {
        var relations = Relations();
        var chain = relations.Document.Root!.Elements().FirstOrDefault(item => item.Attr("Type")?.EndsWith("/calcChain", StringComparison.Ordinal) == true);
        if (chain != null) RemovePart(relations, chain);
    }

    bool ChangeStructure(string kind, XElement declaration, JsonElement args)
    {
        var before = new XDocument(workbook);
        var deleting = kind == "deleteSheet";
        if (kind is "renameSheet" or "deleteSheet") RequireWritableStructure();
        Require(workbookRoot.Child("externalReferences") == null && workbookRoot.Child("pivotCaches") == null,
            "工作簿含有外部引用或数据透视表，暂不支持变更行列或工作表结构。", 409);
        var previous = declarations.Children("sheet").ToArray();
        Require(previous.Length <= 128, "Excel 工作表数量超过当前编辑上限。", 413);
        var sheets = previous.Select(LoadSheet).ToDictionary(item => item.Name, StringComparer.OrdinalIgnoreCase);
        var current = sheets[declaration.Attr("name")!];
        foreach (var sheet in sheets.Values)
        {
            var relations = package.Xml(OpenXmlPackage.RelationPath(sheet.Path));
            Require(!relations.Children("Relationship").Any(item =>
                item.Attr("Type")?.EndsWith("/hyperlink", StringComparison.Ordinal) != true || item.Attr("Target")?.StartsWith('#') == true),
                "工作簿包含需保留引用的表格、图表或其他工作表部件。", 409);
        }

        var documents = sheets.ToDictionary(item => item.Key, item => item.Value.Document, StringComparer.OrdinalIgnoreCase);
        if (kind is "deleteSheet" or "renameSheet") ExcelDailyEdit.RequireSafeSheetOrdering(workbook, documents.Values);
        if (kind == "moveCells") ExcelDailyEdit.MoveCells(workbook, documents, current.Name, args);
        else if (kind == "reorderAxis") ExcelDailyEdit.ReorderAxis(workbook, documents, current.Name, args);
        else ExcelDailyEdit.ApplyStructure(workbook, documents, current.Name, kind, args);
        if (kind == "renameSheet") declaration.SetAttributeValue("name", args.GetProperty("name").GetString());
        if (deleting)
        {
            Require(previous.Any(item => item != declaration && item.Attr("state") is not ("hidden" or "veryHidden")),
                "工作簿至少需要一张可见工作表。", 409);
            var relations = Relations();
            var link = relations.Document.Root!.Elements().FirstOrDefault(item => item.Attr("Id") == declaration.Attr("id"));
            Require(link != null, "Excel 工作表关系缺失。", 422);
            var sheetRels = OpenXmlPackage.RelationPath(current.Path);
            if (package.HasPart(sheetRels)) removed.Add(sheetRels);
            RemovePart(relations, link);
            declaration.Remove();
            RemapSheetIndices(previous, remapLocalNames: false);
        }
        if (!XNode.DeepEquals(before, workbook)) QueueWorkbook();
        foreach (var sheet in sheets.Values)
        {
            if (!removed.Contains(sheet.Path) && !XNode.DeepEquals(sheet.Document, package.DocumentForEdit(sheet.Path, "worksheet")))
                changes[sheet.Path] = sheet.Document;
        }
        if (changes.Count == 0 && removed.Count == 0) return false;
        RemoveCalculationChain();
        return true;
    }

    void RemapSheetIndices(XElement[] previous, bool remapLocalNames)
    {
        var next = declarations.Children("sheet").ToArray();
        foreach (var view in workbookRoot.Child("bookViews").Children("workbookView"))
        {
            foreach (var name in new[] { "activeTab", "firstSheet" })
            {
                var prior = view.Attr(name).Integer();
                if (prior < 0 || prior >= previous.Length) continue;
                var mapped = System.Array.IndexOf(next, previous[prior]);
                if (mapped < 0) mapped = System.Array.FindIndex(next, item => item.Attr("state") is not ("hidden" or "veryHidden"));
                if (mapped >= 0 && mapped != prior) view.SetAttributeValue(name, mapped);
            }
        }
        if (!remapLocalNames) return;
        foreach (var item in workbookRoot.Child("definedNames").Children("definedName"))
        {
            var prior = item.Attr("localSheetId").Integer(-1);
            if (prior < 0 || prior >= previous.Length) continue;
            var mapped = System.Array.IndexOf(next, previous[prior]);
            if (mapped != prior) item.SetAttributeValue("localSheetId", mapped);
        }
    }
}
