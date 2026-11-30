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

sealed class OfficePreview(string scratch) : IDisposable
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

    sealed class Session(string? target, string contentType, string? baseline, EditableTargets targets, byte[] data)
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
    }

    public async Task<JsonNode> Open(string path, CancellationToken cancellation)
    {
        var extension = Path.GetExtension(path).ToLowerInvariant();
        Require(extension is ".docx" or ".xlsx", "Office 预览支持 .docx 和 .xlsx。旧格式请先转换。", 415);
        Require(Path.IsPathFullyQualified(path) && File.Exists(path), "找不到要预览的 Office 文件。", 404);
        path = Path.GetFullPath(path);
        Require((File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0, "Office 预览不跟随符号链接。");
        await gate.WaitAsync(cancellation);
        try
        {
            lock (sessions)
            {
                var now = DateTimeOffset.UtcNow;
                foreach (var expired in sessions.Where(entry => entry.Value.Data != null && entry.Value.Expires <= now).Select(entry => entry.Key).ToArray())
                    sessions.Remove(expired);
                Require(sessions.Count < 12 && sessions.Values.Count(item => item.Data != null) < 4,
                    "打开的 Office 文档过多，请关闭文档后重试。", 429);
            }

            var type = extension == ".docx" ? WordContentType : ExcelContentType;
            using var package = new OpenXmlPackage(path, type);
            var content = Read(package, type, !package.Signed && CanEditPath(path));
            var data = Serialize(content, ContentLimit);
            var targets = EditableTargets.From(content);
            var baseline = targets.Any ? await package.HashAsync(cancellation) : null;
            var id = RandomNumberGenerator.GetHexString(48, lowercase: true);
            cancellation.ThrowIfCancellationRequested();
            lock (sessions) sessions.Add(id, new(targets.Any ? path : null, type, baseline, targets, data));
            return N(new { sessionId = id, name = Path.GetFileName(path), kind = extension == ".docx" ? "word" : "cell",
                format = extension[1..], preview = true, editable = targets.Any, revision = 0, dirty = false });
        }
        catch (Exception error) when (error is InvalidDataException or XmlException or EndOfStreamException)
        {
            throw new ApiException("无法读取 Office 文件。文件可能已损坏、加密或超出预览支持范围。", 422);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ApiException("无法读取 Office 文件。请检查文件是否可访问，或是否被其他应用独占。", 422);
        }
        finally { gate.Release(); }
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
            if (session.Target == null || session.Expires <= DateTimeOffset.UtcNow) sessions.Remove(id);
            if (session.Expires <= DateTimeOffset.UtcNow) throw NoSession();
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
                response = Serialize(new { revision, content }, ContentLimit + 128);
                if (replay) return response;
                baseline = await package.HashAsync(cancel);
            }
            await Publish(candidate, target, session.Baseline, backups, cancel);
            session.Baseline = baseline;
            session.Targets = targets;
            session.Revision = revision;
            session.LastEdit = edit;
            session.LastCalculation = calculation;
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
        var id = route[Prefix.Length..];
        Require(id.Length == 48 && id.All(Uri.IsHexDigit), "预览会话无效。", 404);

        byte[] data;
        if (HttpMethods.IsGet(request.Method)) data = TakePreview(id);
        else
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, stopping);
            var cancel = linked.Token;
            var deletion = HttpMethods.IsDelete(request.Method);
            OfficeEditRequest? edit;
            try { edit = deletion ? null : OfficeEditRequest.Read(await readJson(context, 256 * 1024)); }
            catch (InvalidOperationException) { throw new ApiException("Office 编辑参数中的 Unicode 文本无效。"); }
            await gate.WaitAsync(cancel);
            try
            {
                if (deletion)
                {
                    lock (sessions) sessions.Remove(id);
                    context.Response.StatusCode = 204;
                    return true;
                }
                data = await Save(id, edit!, cancel);
            }
            finally { gate.Release(); }
        }
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.XContentTypeOptions = "nosniff";
        await context.Response.Body.WriteAsync(data, context.RequestAborted);
        return true;
    }

    public void Dispose() => RemoveDirectory(staging);
}
