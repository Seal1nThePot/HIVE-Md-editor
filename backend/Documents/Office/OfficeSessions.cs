using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.Json.Nodes;
using Hive.Documents.Common;
using static Hive.J;
using static Hive.Documents.Office.OfficeStorage;

namespace Hive.Documents.Office;

sealed class OfficeSessions(string? runtime, string scratch) : IDisposable
{
    const int MaxSessions = 12;
    readonly OfficeConverter converter = new(runtime);
    readonly OfficeBackups backups = new(Path.Combine(scratch, "recovery"));
    readonly ConcurrentDictionary<string, Session> open = new(StringComparer.Ordinal);
    readonly SemaphoreSlim capacity = new(MaxSessions);
    readonly SemaphoreSlim publication = new(1);
    readonly string processDirectory = Path.Combine(scratch, "office-" + RandomNumberGenerator.GetHexString(12, lowercase: true));

    sealed class Session(string id, string directory, string target, OfficeFormat format, string baseline)
    {
        public string Id { get; } = id;
        public string Directory { get; } = directory;
        public string Editor { get; } = Path.Combine(directory, "Editor.bin");
        public string Media { get; } = Path.Combine(directory, "media");
        public SemaphoreSlim Gate { get; } = new(1);
        public string Target { get; set; } = target;
        public OfficeFormat Format { get; set; } = format;
        public string Baseline { get; set; } = baseline;
        public int Revision { get; set; }
        public bool Dirty { get; set; }
        public bool Closed { get; set; }

        public JsonNode State() => N(new
        {
            sessionId = Id, name = Path.GetFileName(Target), kind = Format.Kind, format = Format.Extension,
            revision = Revision, dirty = Dirty
        });

        public void RequireRevision(int revision)
        {
            if (Revision != revision)
                throw new ApiException("Office 编辑内容已更新，请重新确认保存。", 409, "OFFICE_STALE_REVISION");
        }
    }

    public Task<JsonNode> Native(string method, JsonNode input, CancellationToken cancel) => method switch
    {
        "office.open" => Open(input.S("path"), cancel),
        "office.saveAs" => Use(input.S("sessionId"), cancel, session =>
            Save(session, Revision(input), DialogPath(input.S("path")), cancel)),
        _ => throw new ApiException("接口不存在。", 404)
    };

    public Task<JsonNode> OpenRepository(string root, string relative, CancellationToken cancel)
    {
        Require(OfficeFormats.Supports(relative), "请选择 Word 或 Excel 文档。");
        return Open(RepositoryDocumentPaths.Resolve(root, relative), cancel);
    }

    static int Revision(JsonNode body)
    {
        Require((body as JsonObject)?["revision"].IsInt() == true, "Office 会话版本无效。");
        return body.I("revision");
    }

    static int Revision(string? value)
    {
        Require(int.TryParse(value, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture,
            out var revision), "Office 会话版本无效。");
        return revision;
    }

    async Task<JsonNode> Open(string input, CancellationToken cancel)
    {
        var target = DialogPath(input);
        var format = OfficeFormats.For(target);
        if (!converter.Available) throw new ApiException("本地 Office 编辑引擎不可用。", 503, "OFFICE_ENGINE_UNAVAILABLE");
        if (!await capacity.WaitAsync(0, cancel)) throw new ApiException("打开的 Office 文档过多，请关闭几个文档后重试。", 429);
        var sessionId = RandomNumberGenerator.GetHexString(48, lowercase: true);
        var directory = Path.Combine(processDirectory, sessionId[..12]);
        var created = false;
        var registered = false;
        try
        {
            Directory.CreateDirectory(processDirectory);
            CheckCanonical(processDirectory);
            FileSystemIdentity.NewDirectory(directory);
            created = true;
            var source = Path.Combine(directory, "source." + format.Extension);
            var baseline = await Snapshot(target, source, cancel);
            var hasInlinePictures = format.VerifyDocument(source);
            var session = new Session(sessionId, directory, target, format, baseline);
            await converter.Run(source, session.Editor, null, null, directory, cancel);
            format.VerifyEditor(session.Editor);
            var media = OfficeMedia.List(session.Media, directory);
            if (hasInlinePictures && media.Names.Length == 0)
                throw new ApiException("Office 转换没有读出文档图片，已保留原文件。", 422, "OFFICE_MISSING_IMAGE");
            File.Delete(source);
            cancel.ThrowIfCancellationRequested();
            registered = open.TryAdd(sessionId, session);
            if (!registered) throw new ApiException("无法创建 Office 会话，请重试。", 503);
            return session.State();
        }
        finally
        {
            if (!registered)
            {
                if (created) RemoveDirectory(directory);
                capacity.Release();
            }
        }
    }

    async Task<T> Use<T>(string id, CancellationToken cancel, Func<Session, Task<T>> operation)
    {
        static ApiException Unknown() => new("Office 文档会话已关闭或不存在。", 404, "OFFICE_SESSION_NOT_FOUND");
        if (id.Length != 48 || !open.TryGetValue(id, out var session)) throw Unknown();
        await session.Gate.WaitAsync(cancel);
        try
        {
            if (session.Closed) throw Unknown();
            return await operation(session);
        }
        finally { session.Gate.Release(); }
    }

    static async Task<JsonNode> Stage(Session session, HttpRequest request, int revision, CancellationToken cancel)
    {
        session.RequireRevision(revision);
        var nextRevision = checked(session.Revision + 1);
        var temp = Path.Combine(session.Directory, "editor-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            await Upload(request, temp, EditorLimit, cancel);
            session.Format.VerifyEditor(temp);
            cancel.ThrowIfCancellationRequested();
            File.Move(temp, session.Editor, overwrite: true);
            session.Revision = nextRevision;
            session.Dirty = true;
            return session.State();
        }
        finally { RemoveFile(temp); }
    }

    async Task<JsonNode> Save(Session session, int revision, string? destination, CancellationToken cancel)
    {
        session.RequireRevision(revision);
        var target = destination ?? session.Target;
        var format = OfficeFormats.For(target);
        if (format.Legacy || format.Kind != session.Format.Kind)
            throw new ApiException($"请另存为 .{session.Format.ModernExtension} 格式。", 409, "OFFICE_SAVE_AS_REQUIRED");
        if (destination == null && !session.Dirty) return session.State();
        if (destination != null)
        {
            CheckCanonical(Path.GetDirectoryName(destination)!);
            if (Exists(destination)) throw TargetExists();
        }
        var converted = Path.Combine(session.Directory, "output-" + Guid.NewGuid().ToString("N") + "." + format.Extension);
        try
        {
            await converter.Export(session.Editor, converted, format.ConvertCode, session.Directory, cancel);
            format.VerifyDocument(converted);
            var baseline = await HashDocument(converted, cancel);
            await publication.WaitAsync(cancel);
            try { await Publish(converted, target, destination == null ? session.Baseline : null, backups, cancel); }
            finally { publication.Release(); }
            session.Baseline = baseline;
            session.Target = target;
            session.Format = format;
            session.Dirty = false;
            return session.State();
        }
        finally { RemoveFile(converted); }
    }

    static void CheckSource(HttpContext context)
    {
        var origin = context.Request.Headers.Origin.ToString();
        var fetchSite = context.Request.Headers["Sec-Fetch-Site"].ToString();
        Require((origin.Length == 0 || origin == "http://" + context.Request.Host.Value) &&
            (fetchSite.Length == 0 || fetchSite is "same-origin" or "none"), "Office 请求来源不匹配。", 403);
        context.Response.Headers["X-Content-Type-Options"] = "nosniff";
        context.Response.Headers["Referrer-Policy"] = "no-referrer";
    }

    public async Task<JsonNode?> Http(HttpContext context, string route, Func<HttpContext, Task<JsonNode>> readJson,
        CancellationToken stopping)
    {
        CheckSource(context);
        var segments = route.Split('/');
        Require(segments is [_, "office", "sessions", _, ..] && segments.Length <= 6, "接口不存在。", 404);
        var action = segments.ElementAtOrDefault(4);
        var name = segments.ElementAtOrDefault(5);
        var method = context.Request.Method;
        var read = HttpMethods.IsGet(method) || HttpMethods.IsHead(method);
        var request = context.Request;
        string? Query(string key) => request.Query.TryGetValue(key, out var values) && values.Count == 1 ? values[0] : null;
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, stopping);
        var cancel = lifetime.Token;
        if (method == "PUT" && action == "editor" && name == null)
            SetUploadLimit(context, EditorLimit, "application/octet-stream");
        if (method == "POST" && action == "media" && name == null)
            SetUploadLimit(context, MediaLimit, "application/octet-stream");
        return await Use<JsonNode?>(segments[3], cancel, async session =>
        {
            if (action == "editor" && name == null)
            {
                if (read)
                {
                    await Send(context, session.Editor, "application/octet-stream", cancel);
                    return null;
                }
                if (method == "PUT") return await Stage(session, request, Revision(Query("revision")), cancel);
            }
            if (action == "save" && name == null && method == "POST")
                return await Save(session, Revision(await readJson(context)), null, cancel);
            if (action == "media")
            {
                if (read && name == null) return OfficeMedia.Describe(session.Media, session.Directory, session.Id);
                if (read)
                {
                    var media = OfficeMedia.Find(session.Media, session.Directory, name!);
                    await Send(context, media, OfficeMedia.Type(name!), cancel);
                    return null;
                }
                if (method == "POST" && name == null)
                    return await OfficeMedia.Add(session.Media, session.Directory, session.Id, request, Query("filename"), cancel);
            }
            if (action == null && read) return session.State();
            if (action == null && method == "DELETE")
            {
                session.RequireRevision(Revision(Query("revision")));
                if (session.Dirty && Query("discard") != "true")
                    throw new ApiException("Office 文档还有未保存的修改。", 409, "OFFICE_UNSAVED_CHANGES");
                session.Closed = true;
                open.TryRemove(session.Id, out _);
                RemoveDirectory(session.Directory);
                capacity.Release();
                return N(new { ok = true });
            }
            throw new ApiException("接口不存在。", 404);
        });
    }

    static void SetUploadLimit(HttpContext context, int limit, string contentType)
    {
        Require(context.Request.ContentType?.Split(';')[0].Trim().Equals(contentType, StringComparison.OrdinalIgnoreCase) == true,
            "Office 二进制请求格式无效。", 415);
        var feature = context.Features.Get<Microsoft.AspNetCore.Http.Features.IHttpMaxRequestBodySizeFeature>();
        if (feature is { IsReadOnly: false }) feature.MaxRequestBodySize = limit;
    }

    static async Task Send(HttpContext context, string path, string mime, CancellationToken cancel)
    {
        context.Response.Headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
        context.Response.ContentType = mime;
        context.Response.ContentLength = new FileInfo(path).Length;
        if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.SendFileAsync(path, cancel);
    }

    public void Dispose() => RemoveDirectory(processDirectory);
}
