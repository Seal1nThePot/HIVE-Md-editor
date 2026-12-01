using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Xml;
using Hive.Documents.Common;
using Hive.Documents.Excel;
using Hive.Documents.Office;
using Hive.Documents.Word;
using static Hive.Documents.Office.OfficeStorage;
using static Hive.J;

namespace Hive.Documents.Preview;

sealed partial class OfficePreview(string scratch) : IDisposable
{
    const string Prefix = "/office-preview/";
    const string WordContentType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
    const string ExcelContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
    const int ContentLimit = 24 * 1024 * 1024;
    static readonly JsonSerializerOptions PreviewJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = Options.Encoder
    };
    readonly Dictionary<string, Session> sessions = new(StringComparer.Ordinal);
    readonly SemaphoreSlim gate = new(1, 1);
    readonly OfficeBackups backups = new(Path.Combine(scratch, "recovery"));
    readonly string staging = Path.Combine(scratch, "preview-" + RandomNumberGenerator.GetHexString(24, lowercase: true));

    sealed record EditableTargets(HashSet<int> Paragraphs, HashSet<(string Sheet, int Row, int Column)> Cells)
    {
        public bool Any => Paragraphs.Count > 0 || Cells.Count > 0;

        public bool Allows(OfficeEditRequest edit) => edit.Paragraph is int paragraph
            ? edit.Sheet == null && edit.Address == null && Paragraphs.Contains(paragraph)
            : edit.Sheet != null && edit.Address != null && ExcelPreview.Position(edit.Address, out var row, out var column)
                && Cells.Contains((edit.Sheet, row, column));

        public static EditableTargets From(object content) => content switch
        {
            WordDocument word => new(word.Sections.SelectMany(section => section.Blocks)
                .Select(block => block.Paragraph?.EditIndex).OfType<int>().ToHashSet(), []),
            ExcelDocument excel => new([], excel.Sheets.SelectMany(sheet => sheet.Cells.Where(cell => cell.EditType != null)
                .Select(cell => (sheet.Name, cell.Row, cell.Column))).ToHashSet()),
            _ => throw new InvalidOperationException(),
        };
    }

    sealed class Session(string? target, string contentType, string? baseline, EditableTargets targets, byte[] data) : IDisposable
    {
        public string? Target { get; } = target;
        public string ContentType { get; } = contentType;
        public string? Baseline { get; set; } = baseline;
        public EditableTargets Targets { get; set; } = targets;
        public byte[]? Data { get; set; } = data;
        public DateTimeOffset Expires { get; } = DateTimeOffset.UtcNow.AddMinutes(2);
        public int Revision { get; set; }
        public OfficeEditRequest? LastEdit { get; set; }
        public ExcelFormulaEdit? LastCalculation { get; set; }
        public ExcelWorkingHistory? Excel { get; set; }
        public ExcelWorkingCopy? ExcelView { get; set; }
        public WordWorkingHistory? Word { get; set; }
        public WordWorkingCopy? WordView { get; set; }
        public ExcelViewportCache Viewport { get; } = new();

        public void ReleaseExcelView()
        {
            if (ExcelView is not { } copy) return;
            ExcelView = null;
            RemoveFile(copy.Path);
        }

        public void Dispose()
        {
            Excel?.Dispose();
            ReleaseExcelView();
            Word?.Dispose();
            ReleaseWordView();
        }

        public void ReleaseWordView()
        {
            if (WordView is not { } copy) return;
            WordView = null;
            RemoveFile(copy.Path);
        }
    }

    public async Task<JsonNode> Open(string path, CancellationToken cancellation)
    {
        var extension = Path.GetExtension(path).ToLowerInvariant();
        Require(extension is ".docx" or ".xlsx", "Office 预览支持 .docx 和 .xlsx。旧格式请先转换。", 415);
        Require(Path.IsPathFullyQualified(path) && File.Exists(path), "找不到要预览的 Office 文件。", 404);
        path = Path.GetFullPath(path);
        Require((File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0, "Office 预览不跟随符号链接。");
        await gate.WaitAsync(cancellation);
        string? viewPath = null;
        try
        {
            lock (sessions)
            {
                var now = DateTimeOffset.UtcNow;
                foreach (var expired in sessions.Where(entry => entry.Value.Data != null && entry.Value.Expires <= now).Select(entry => entry.Key).ToArray())
                    if (sessions.Remove(expired, out var discarded)) discarded.Dispose();
                Require(sessions.Count < 12 && sessions.Values.Count(item => item.Data != null) < 4,
                    "打开的 Office 文档过多，请关闭文档后重试。", 429);
            }

            var type = extension == ".docx" ? WordContentType : ExcelContentType;
            using var package = new OpenXmlPackage(path, type);
            var content = Read(package, type, !package.Signed && CanEditPath(path));
            var data = content is WordDocument wordPreview ? SerializeWord(wordPreview, ContentLimit, document => document) : Serialize(content, ContentLimit);
            var targets = EditableTargets.From(content);
            var editable = targets.Any || content is ExcelDocument { Editable: true } ||
                content is WordDocument word && WordHasEditableParagraphs(word);
            var baseline = editable ? await package.HashAsync(cancellation) : null;
            var session = new Session(editable ? path : null, type, baseline, targets, data);
            if (type == ExcelContentType && !editable)
            {
                viewPath = WorkingPath();
                var length = await package.CopySnapshot(viewPath, cancellation);
                session.ExcelView = new(viewPath, "", length, null);
            }
            else if (type == WordContentType && editable)
            {
                viewPath = WorkingPath(".docx");
                var length = await package.CopySnapshot(viewPath, cancellation);
                session.WordView = new(viewPath, baseline!, length);
            }
            var id = RandomNumberGenerator.GetHexString(48, lowercase: true);
            cancellation.ThrowIfCancellationRequested();
            lock (sessions) sessions.Add(id, session);
            viewPath = null;
            return N(new { sessionId = id, name = Path.GetFileName(path), kind = extension == ".docx" ? "word" : "cell",
                format = extension[1..], preview = true, editable, revision = 0, dirty = false });
        }
        catch (Exception error) when (error is InvalidDataException or XmlException or EndOfStreamException)
        {
            throw new ApiException("无法读取 Office 文件。文件可能已损坏、加密或超出预览支持范围。", 422);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ApiException("无法读取 Office 文件。请检查文件是否可访问，或是否被其他应用独占。", 422);
        }
        finally
        {
            if (viewPath != null) RemoveFile(viewPath);
            gate.Release();
        }
    }

    public Task<JsonNode> OpenRepository(string root, string relative, CancellationToken cancellation) =>
        Open(RepositoryDocumentPaths.Resolve(root, relative), cancellation);

    static bool CanEditPath(string path)
    {
        try
        {
            DialogPath(path);
            if (OperatingSystem.IsWindows() && new DriveInfo(Path.GetPathRoot(path)!).DriveType == DriveType.Network) return false;
            CheckCanonical(path);
            return (File.GetAttributes(path) & FileAttributes.ReadOnly) == 0;
        }
        catch (Exception error) when (error is ApiException or IOException or UnauthorizedAccessException) { return false; }
    }

    static object Read(OpenXmlPackage package, string type, bool offerEdits, ExcelFormulaEdit? calculation = null) => type == WordContentType
        ? new WordPreview(package, offerEdits).Read() : new ExcelPreview(package, offerEdits, calculation).Read();

    static byte[] Serialize(object content, int limit)
    {
        var data = JsonSerializer.SerializeToUtf8Bytes(content, PreviewJson);
        Require(data.Length <= limit, "本文件的预览内容超过当前上限。", 413);
        return data;
    }

    static ApiException NoSession() => new("Office 预览已过期或关闭，请重新打开文件。", 404, "OFFICE_SESSION_NOT_FOUND");
    static ApiException LocalEditConflict() => new("磁盘上的 Office 文件已变化。请复制当前输入，再重开文件核对磁盘内容。", 409, "OFFICE_DISK_CONFLICT");

    byte[] TakePreview(string id)
    {
        lock (sessions)
        {
            if (!sessions.TryGetValue(id, out var session) || session.Data is not { } data) throw NoSession();
            var expired = session.Expires <= DateTimeOffset.UtcNow;
            if (expired || session.Target == null && session.ExcelView == null)
            {
                sessions.Remove(id);
                session.Dispose();
            }
            if (expired) throw NoSession();
            session.Data = null;
            return data;
        }
    }

    async Task<byte[]> Save(string id, OfficeEditRequest edit, CancellationToken cancel)
    {
        Session session;
        lock (sessions)
        {
            if (!sessions.TryGetValue(id, out var current) || current.Data != null || current.Target == null) throw NoSession();
            session = current;
        }
        Require(session.Excel == null, "请通过 Excel 工作区保存当前修改。", 409);
        Require(session.Word == null, "请通过 Word 工作区保存当前修改。", 409);
        var target = session.Target!;
        var replay = edit == session.LastEdit;
        if (!replay && edit.Revision != session.Revision)
            throw new ApiException("Office 编辑内容已更新，请重新确认保存。", 409, "OFFICE_STALE_REVISION");
        if (!session.Targets.Allows(edit))
            throw new ApiException("此段落或单元格目前只能预览。", 409, "OFFICE_EDIT_UNSUPPORTED");
        if (!File.Exists(target)) throw LocalEditConflict();
        Require(CanEditPath(target), "Office 原文件暂不可写，请检查文件的属性和位置。", 409);

        var candidate = Path.Combine(staging, RandomNumberGenerator.GetHexString(24, lowercase: true) + ".tmp");
        try
        {
            Directory.CreateDirectory(staging);
            CheckCanonical(staging);
            if (await Snapshot(target, candidate, cancel) != session.Baseline) throw DiskConflict();

            var revision = replay ? session.Revision : checked(session.Revision + 1);
            var calculation = replay ? session.LastCalculation : null;
            if (!replay)
            {
                OfficePartEdit[] changes;
                using (var package = new OpenXmlPackage(candidate, session.ContentType))
                {
                    Require(!package.Signed, "已签名的 Office 文档只能预览。", 409);
                    if (session.ContentType == WordContentType) changes = [WordLocalEdit.Apply(package, edit)];
                    else
                    {
                        var mutation = ExcelLocalEdit.Apply(package, edit);
                        changes = mutation.Parts;
                        calculation = mutation.Calculation;
                    }
                }
                OfficePartEdit.Write(candidate, changes);
            }

            byte[] response;
            string baseline;
            EditableTargets targets;
            using (var package = new OpenXmlPackage(candidate, session.ContentType))
            {
                if (!replay) calculation?.Validate(package);
                var content = Read(package, session.ContentType, offerEdits: true, calculation);
                targets = EditableTargets.From(content);
                Require(targets.Allows(edit) && SavedValueMatches(content, edit), "无法验证保存后的 Office 修改，已保留原文件。", 422);
                response = content is WordDocument wordPreview ? SerializeWord(wordPreview, ContentLimit + 128, document => new { revision, content = document }) :
                    Serialize(new { revision, content }, ContentLimit + 128);
                if (replay) return response;
                baseline = await package.HashAsync(cancel);
            }
            await Publish(candidate, target, session.Baseline, backups, cancel);
            session.Baseline = baseline;
            session.Targets = targets;
            session.Revision = revision;
            session.LastEdit = edit;
            session.LastCalculation = calculation;
            session.ReleaseExcelView();
            session.ReleaseWordView();
            return response;
        }
        catch (Exception error) when (error is InvalidDataException or XmlException or EndOfStreamException)
        {
            throw new ApiException("Office 修改无法验证，已保留原文件。", 422);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or ApiException { Code: "OFFICE_DISK_CONFLICT" })
        { throw LocalEditConflict(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ApiException("Office 原文件暂不可写。请检查文件权限或关闭占用文件的软件后重试。", 409, "OFFICE_TARGET_BUSY");
        }
        finally { RemoveFile(candidate); }
    }

    string WorkingPath(string extension = ".xlsx")
    {
        Directory.CreateDirectory(staging);
        CheckCanonical(staging);
        return Path.Combine(staging, RandomNumberGenerator.GetHexString(24, lowercase: true) + extension);
    }

    async Task<ExcelWorkingCopy> ExcelBase(Session session, CancellationToken cancel)
    {
        if (session.ExcelView != null) return session.ExcelView;
        var original = WorkingPath();
        try
        {
            if (!File.Exists(session.Target) || await Snapshot(session.Target!, original, cancel) != session.Baseline) throw LocalEditConflict();
            return session.ExcelView = new(original, session.Baseline!, new FileInfo(original).Length, session.LastCalculation);
        }
        catch
        {
            RemoveFile(original);
            throw;
        }
    }

    async Task<ExcelWorkingHistory> ExcelHistory(Session session, CancellationToken cancel)
    {
        if (session.Excel != null) return session.Excel;
        var previouslyRead = session.ExcelView != null;
        var original = await ExcelBase(session, cancel);
        if (previouslyRead && (!File.Exists(session.Target) || await HashDocument(session.Target!, cancel) != original.Hash))
            throw LocalEditConflict();
        session.ExcelView = null;
        return session.Excel = new(original);
    }

    async Task<byte[]> ReadExcelSession<T>(string id, Func<ExcelPreview, int, int, ExcelViewportCache, T> read, CancellationToken cancel)
    {
        Session session;
        lock (sessions)
        {
            if (!sessions.TryGetValue(id, out var found) || found.Data != null) throw NoSession();
            session = found;
        }
        Require(session.ContentType == ExcelContentType, "此 Office 会话不是 Excel 工作簿。", 409);
        var history = session.Excel;
        try
        {
            var current = history?.Current ?? await ExcelBase(session, cancel);
            using var package = new OpenXmlPackage(current.Path, ExcelContentType);
            var viewportReader = new ExcelPreview(package, offerEdits: session.Target != null, current.Calculation);
            session.Viewport.UseCopy(current.Path);
            return Serialize(read(viewportReader, history?.Generation ?? 0, session.Revision, session.Viewport)!, ContentLimit);
        }
        catch (Exception error) when (error is InvalidDataException or XmlException or EndOfStreamException)
        { throw new ApiException("无法读取 Excel 工作区，工作簿内容可能已损坏。", 422); }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or ApiException { Code: "OFFICE_DISK_CONFLICT" })
        { throw LocalEditConflict(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { throw new ApiException("暂时无法读取 Excel 工作区。", 409); }
    }

    byte[] ExcelResponse(ExcelWorkingCopy copy, int generation, int revision, bool dirty, bool canUndo, bool canRedo,
        IReadOnlyList<string>? matches = null)
    {
        using var package = new OpenXmlPackage(copy.Path, ExcelContentType);
        var content = new ExcelPreview(package, offerEdits: true, copy.Calculation).Read();
        return Serialize(new { content, generation, revision, dirty, canUndo, canRedo, matches }, ContentLimit + 128 * 1024);
    }

    async Task<byte[]> EditExcel(string id, ExcelDailyRequest action, CancellationToken cancel)
    {
        Session session;
        lock (sessions)
        {
            if (!sessions.TryGetValue(id, out var found) || found.Target == null || found.Data != null) throw NoSession();
            session = found;
        }
        Require(session.ContentType == ExcelContentType, "此 Office 会话不是 Excel 工作簿。", 409);
        var target = session.Target!;
        string? candidate = null;
        try
        {
            if (session.Excel?.Replay(action) is { } replay)
            {
                if (action.Kind == "save" && (!File.Exists(target) || await HashDocument(target, cancel) != session.Baseline)) throw LocalEditConflict();
                return replay;
            }
            Require(action.Generation == (session.Excel?.Generation ?? 0), "Excel 工作簿编辑状态已更新，请重试操作。", 409);
            var state = await ExcelHistory(session, cancel);
            var generation = action.Kind == "find" ? state.Generation : checked(state.Generation + 1);
            var revision = session.Revision;
            var current = state.Current;
            var canUndo = state.Previous != null;
            var canRedo = state.Next != null;
            var dirty = current.Hash != session.Baseline;
            byte[] response;

            switch (action.Kind)
            {
                case "find":
                    Require(action.SheetId != null, "请选择要查找的工作表。");
                    using (var package = new OpenXmlPackage(current.Path, ExcelContentType))
                    {
                        var matches = new ExcelDailyWorkbook(package).Find(action.SheetId, action.Args).Take(5000).ToArray();
                        response = ExcelResponse(current, generation, revision, dirty, canUndo, canRedo, matches);
                    }
                    break;
                case "undo":
                case "redo":
                    var undo = action.Kind == "undo";
                    var selected = undo ? state.Previous : state.Next;
                    Require(selected != null, undo ? "没有可撤销的 Excel 操作。" : "没有可重做的 Excel 操作。", 409);
                    response = ExcelResponse(selected, generation, revision, selected.Hash != session.Baseline,
                        !undo || state.HasEarlier, undo || state.HasLater);
                    state.Move(undo ? -1 : 1);
                    break;
                case "discard":
                    response = ExcelResponse(state.Saved, generation, revision, false, false, false);
                    state.Discard();
                    break;
                case "save":
                    if (!File.Exists(target)) throw LocalEditConflict();
                    Require(CanEditPath(target), "Excel 原文件暂不可写，请检查文件的属性和位置。", 409);
                    Require(await HashDocument(current.Path, cancel) == current.Hash, "Excel 工作副本已变化。", 409);
                    if (dirty) revision = checked(revision + 1);
                    response = ExcelResponse(current, generation, revision, false, canUndo, canRedo);
                    if (dirty) await Publish(current.Path, target, session.Baseline, backups, cancel);
                    else if (await HashDocument(target, cancel) != session.Baseline) throw LocalEditConflict();
                    session.Baseline = current.Hash;
                    session.Revision = revision;
                    state.Save();
                    break;
                default:
                    candidate = WorkingPath();
                    Require(await Snapshot(current.Path, candidate, cancel) == current.Hash, "Excel 工作副本已变化。", 409);
                    ExcelDailyMutation edit;
                    using (var package = new OpenXmlPackage(candidate, ExcelContentType))
                        edit = new ExcelDailyWorkbook(package).Apply(action.Kind, action.SheetId, action.Args);
                    if (edit.Parts.Length == 0)
                    {
                        response = ExcelResponse(current, generation, revision, dirty, canUndo, canRedo);
                        break;
                    }
                    OfficePartEdit.Write(candidate, edit.Parts);
                    ExcelWorkingCopy copy;
                    using (var package = new OpenXmlPackage(candidate, ExcelContentType))
                    {
                        edit.Calculation?.Validate(package);
                        foreach (var part in edit.Parts)
                        {
                            if (part.Document == null) Require(!package.HasPart(part.Path), "无法验证 Excel 部件删除。", 422);
                            else
                            {
                                var reread = package.DocumentForEdit(part.Path, part.Document.Root!.Name.LocalName);
                                var expected = System.Xml.Linq.XDocument.Parse(
                                    part.Document.ToString(System.Xml.Linq.SaveOptions.DisableFormatting), System.Xml.Linq.LoadOptions.PreserveWhitespace);
                                Require(System.Xml.Linq.XNode.DeepEquals(reread.Root, expected.Root), "无法验证 Excel 文件修改。", 422);
                            }
                        }
                        copy = new(candidate, await package.HashAsync(cancel), new FileInfo(candidate).Length, edit.Calculation ?? current.Calculation);
                    }
                    response = ExcelResponse(copy, generation, revision, copy.Hash != session.Baseline, true, false);
                    state.Push(copy);
                    candidate = null;
                    break;
            }
            state.Remember(action, response, generation);
            return response;
        }
        catch (Exception error) when (error is InvalidDataException or XmlException or EndOfStreamException)
        {
            throw new ApiException("Excel 修改无法验证，已保留修改前的版本。", 422);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or ApiException { Code: "OFFICE_DISK_CONFLICT" })
        { throw LocalEditConflict(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { throw new ApiException("Excel 文件暂不可操作。请检查文件权限或关闭占用文件的软件后重试。", 409); }
        finally { if (candidate != null) RemoveFile(candidate); }
    }

    static bool SavedValueMatches(object content, OfficeEditRequest edit)
    {
        if (content is WordDocument word)
        {
            var paragraph = word.Sections.SelectMany(section => section.Blocks).Select(block => block.Paragraph)
                .FirstOrDefault(item => item?.EditIndex == edit.Paragraph && item?.EditIndex != null);
            return paragraph != null && string.Concat(paragraph.Runs.Select(run => run.Text)) == edit.Value;
        }
        if (content is ExcelDocument excel && ExcelPreview.Position(edit.Address!, out var row, out var column))
        {
            var cell = excel.Sheets.FirstOrDefault(sheet => sheet.Name == edit.Sheet)?.Cells
                .FirstOrDefault(item => item.Row == row && item.Column == column);
            return cell?.EditValue == (cell?.EditType == "number" ? edit.Value.Trim() : edit.Value);
        }
        return false;
    }

    public async Task<bool> Http(HttpContext context, string route, Func<HttpContext, int, Task<JsonNode>> readJson, CancellationToken stopping)
    {
        if (!route.StartsWith(Prefix, StringComparison.Ordinal)) return false;
        var request = context.Request;
        var origin = request.Headers.Origin.ToString();
        Require(request.Headers["Sec-Fetch-Site"].ToString() is "" or "same-origin" &&
            (origin.Length == 0 || origin == $"{request.Scheme}://{request.Host.Value}"), "不能跨来源访问 Office 预览。", 403);
        Require(HttpMethods.IsGet(request.Method) || HttpMethods.IsDelete(request.Method) || HttpMethods.IsPost(request.Method),
            "不支持这个预览请求。", 405);
        const string excelSuffix = "/excel";
        const string wordSuffix = "/word";
        const string viewportSuffix = "/excel/viewport";
        const string fitSuffix = "/excel/fit-source";
        var excel = route.EndsWith(excelSuffix, StringComparison.Ordinal);
        var word = route.EndsWith(wordSuffix, StringComparison.Ordinal);
        var viewport = route.EndsWith(viewportSuffix, StringComparison.Ordinal);
        var fit = route.EndsWith(fitSuffix, StringComparison.Ordinal);
        Require(!excel && !viewport && !fit || HttpMethods.IsPost(request.Method), "Excel 操作需要 POST 请求。", 405);
        Require(!word || !HttpMethods.IsDelete(request.Method), "Word 工作区支持 GET 和 POST 请求。", 405);
        var suffix = viewport ? viewportSuffix.Length : fit ? fitSuffix.Length : excel ? excelSuffix.Length : word ? wordSuffix.Length : 0;
        var id = route[Prefix.Length..^suffix];
        Require(id.Length == 48 && id.All(Uri.IsHexDigit), "预览会话无效。", 404);

        byte[] data;
        WordParagraphTransition? wordTransition = null;
        var get = HttpMethods.IsGet(request.Method);
        if (get && !word) data = TakePreview(id);
        else
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, stopping);
            var cancel = linked.Token;
            var deletion = HttpMethods.IsDelete(request.Method);
            OfficeEditRequest? edit = null;
            ExcelDailyRequest? excelEdit = null;
            ExcelViewportRequest? excelViewport = null;
            ExcelFitSourceRequest? fitSource = null;
            WordWorkingRequest? wordEdit = null;
            try
            {
                if (viewport) excelViewport = ExcelViewportRequest.Read(await readJson(context, 4096));
                else if (fit) fitSource = ExcelFitSourceRequest.Read(await readJson(context, 8192));
                else if (excel) excelEdit = ExcelDailyRequest.Read(await readJson(context, 4 * 1024 * 1024));
                else if (word && !get) wordEdit = WordWorkingRequest.Read(await readJson(context, 256 * 1024));
                else if (!deletion && !get) edit = OfficeEditRequest.Read(await readJson(context, 256 * 1024));
            }
            catch (InvalidOperationException) { throw new ApiException("Office 编辑参数中的 Unicode 文本无效。"); }
            await gate.WaitAsync(cancel);
            try
            {
                if (deletion)
                {
                    lock (sessions)
                    {
                        if (sessions.Remove(id, out var closed)) closed.Dispose();
                    }
                    context.Response.StatusCode = 204;
                    return true;
                }
                if (word) (data, wordTransition) = await WorkOnWord(id, wordEdit, cancel);
                else data = excelViewport != null ? await ReadExcelSession(id, (reader, generation, revision, cache) =>
                    reader.ReadViewport(excelViewport, generation, revision, cache, cancel), cancel) :
                    fitSource != null ? await ReadExcelSession(id, (reader, generation, revision, _) =>
                        reader.ReadFitSource(fitSource, generation, revision, cancel), cancel) :
                    excelEdit != null ? await EditExcel(id, excelEdit, cancel) : await Save(id, edit!, cancel);
            }
            finally { gate.Release(); }
        }
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.XContentTypeOptions = "nosniff";
        if (wordTransition != null)
            context.Response.Headers["X-Hive-Word-Paragraph-Transition"] = JsonSerializer.Serialize(wordTransition, PreviewJson);
        await context.Response.Body.WriteAsync(data, context.RequestAborted);
        return true;
    }

    public void Dispose() => RemoveDirectory(staging);
}
