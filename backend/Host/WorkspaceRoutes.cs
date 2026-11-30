using System.Text.Json;
using System.Text.Json.Nodes;
using static Hive.Host.HttpResponses;
using static Hive.J;

namespace Hive.Host;

sealed class WorkspaceRoutes(Workspaces spaces)
{
    const string ScratchFile = "自由草稿.md";
    const string Attachments = "/references/attachments";
    static readonly string[] ReadOrWrite = ["GET", "POST"];

    readonly Dictionary<string, Endpoint[]> groups = Routes(spaces)
        .GroupBy(endpoint => BackendHttp.FirstSegment(endpoint.Path), StringComparer.Ordinal)
        .ToDictionary(group => group.Key, group => group.ToArray(), StringComparer.Ordinal);

    internal sealed record Endpoint(
        string[] Methods,
        string Path,
        Func<WorkspaceRequest, Task> Handle,
        int? BinaryLimit = null,
        bool RunsConcurrently = false,
        Func<string, string, bool>? MatchPath = null)
    {
        public bool MatchesPath(string path) => MatchPath?.Invoke(Path, path) ?? path == Path;
    }

    internal readonly record struct RouteMatch(bool Owned, Endpoint? Endpoint, bool RunsConcurrently)
    {
        public bool IsBinary => Endpoint?.BinaryLimit != null;
    }

    internal readonly record struct WorkspaceRequest(
        HttpContext Context, Repository Repository, string Method, string Route, JsonNode Body, string QueryPath, string File, string Source)
    {
        public string? Query(string key) => QueryValue(Context, key);
    }

    public RouteMatch Match(string group, string method, string route)
    {
        if (!groups.TryGetValue(group, out var entries)) return default;
        Endpoint? matched = null;
        var runsConcurrently = false;
        foreach (var endpoint in entries)
        {
            if (!endpoint.MatchesPath(route)) continue;
            runsConcurrently |= endpoint.RunsConcurrently;
            if (endpoint.Methods.Contains(method, StringComparer.Ordinal))
                matched = endpoint;
        }
        return new RouteMatch(true, matched, runsConcurrently);
    }

    public async Task Dispatch(HttpContext context, string method, string route, JsonNode body, RouteMatch match)
    {
        var repository = spaces.Capture(context.Request.Headers["x-hive-workspace"].ToString());
        if (method is "POST" or "DELETE" && !match.RunsConcurrently)
        {
            await repository.Mutations.WaitAsync(context.RequestAborted);
            try { await Execute(context, repository, method, route, body, match.Endpoint); }
            finally { repository.Mutations.Release(); }
        }
        else await Execute(context, repository, method, route, body, match.Endpoint);
    }

    static Task Execute(HttpContext context, Repository repository, string method, string route, JsonNode body, Endpoint? endpoint)
    {
        var queryPath = QueryValue(context, "path") ?? "";
        var file = method == "GET" ? QueryValue(context, "file") ?? "" : body.S("file");
        var source = method == "GET" ? QueryValue(context, "source") ?? "" : body.S("source");
        return endpoint != null
            ? endpoint.Handle(new WorkspaceRequest(context, repository, method, route, body, queryPath, file, source))
            : throw new ApiException("接口不存在。", 404);
    }

    static string? QueryValue(HttpContext context, string key) =>
        context.Request.Query.TryGetValue(key, out var value) && value.Count == 1 ? value[0] : null;

    static Endpoint[] Routes(Workspaces spaces) =>
    [
        Json("POST", "/workspace", r => spaces.Change(r.Body, false)),
        Json("POST", "/workspace/repositories", r => spaces.Change(r.Body, true)),
        Json(["POST"], "/workspace/sync", r => Sync(spaces, r), Files.TreeJsonOptions, runsConcurrently: true),
        Json(["GET"], "/tree", ReadTree, Files.TreeJsonOptions),
        Json("GET", "/file", r => r.Repository.Files.Read(r.QueryPath)),
        Json("POST", "/file", r => r.Repository.Files.Save(r.Body)),
        Json("POST", "/folder", CreateFolder),
        Json("POST", "/rename", r => r.Repository.Files.Rename(r.Body, r.Repository.Metadata)),
        Json("GET", "/scratch", ReadScratch),
        Json("POST", "/scratch", SaveScratch),
        Json(ReadOrWrite, "/annotations", Annotations),
        Json(ReadOrWrite, "/outline", r => Outline(r, nodes: false)),
        Json(ReadOrWrite, "/writing-outline", r => Outline(r, nodes: true)),
        Json("GET", "/explorer/trash", async r => await r.Repository.Files.Transaction(r.Repository.Explorer.ListTrash)),
        Json("GET", "/explorer/trash/document", r => r.Repository.Files.Transaction(() => r.Repository.Explorer.ReadTrashed(r.Query("id") ?? ""))),
        Json("POST", "/explorer/trash/preview", r => r.Repository.Files.Transaction(() => r.Repository.Explorer.Preview(r.Body.I("days", -1)))),
        Json("POST", "/explorer/trash/purge", r => r.Repository.Files.Transaction(() => r.Repository.Explorer.Purge(r.Body.S("token")))),
        Json("POST", "/explorer/trash/delete", r => r.Repository.Files.Transaction(() => r.Repository.Explorer.Delete(r.Body.A("ids").Select(n => n.Str()).ToArray()))),
        Json("GET", "/explorer/search", r => r.Repository.Explorer.Search(r.Query("folder") ?? "", r.Query("query") ?? "")),
        Json("POST", "/explorer", r => r.Repository.Explorer.Manage(r.Body)),
        Json("POST", "/references/resolve", r => r.Repository.References.Resolve(r.Body)),
        Binary(Attachments, Files.MaxBytes, (r, bytes) => r.Repository.References.Add(r.Query("name"), bytes)),
        Json(["DELETE"], Attachments, r => Task.FromResult(r.Repository.References.Remove(r.Route[(Attachments.Length + 1)..])),
            matchPath: SingleSubpath),
        Binary("/import", Media.MaxImageBytes, (r, bytes) =>
            r.Repository.Files.Transaction(() => r.Repository.Media.Import(r.Query("name"), r.Query("parent"), bytes))),
        Json("GET", "/import", r => Task.FromResult<JsonNode>(r.Repository.Media.List())),
        Json("GET", "/import/references", r => r.Repository.Media.References(r.QueryPath)),
        new(["GET"], "/import/image", async r => await WriteImage(r.Context, await r.Repository.Media.ReadFile(r.QueryPath, true))),
        Binary("/images", Media.MaxImageBytes, (r, bytes) =>
            r.Repository.Files.Transaction(() => r.Repository.Media.Insert(r.Query("document") ?? "", r.Query("name"), bytes))),
        Json("GET", "/image-file/info", ImageInfo),
        new(["GET"], "/image-file", r => WorkspaceImage(r, directFile: true)),
        new(["GET"], "/images", r => WorkspaceImage(r, directFile: false)),
        Json(ReadOrWrite, "/history", History, matchPath: SelfOrSubpath),
    ];

    static Endpoint Json(string method, string path, Func<WorkspaceRequest, Task<JsonNode>> handle) => Json([method], path, handle);

    static Endpoint Json(string[] methods, string path, Func<WorkspaceRequest, Task<JsonNode>> handle,
        JsonSerializerOptions? options = null, bool runsConcurrently = false, Func<string, string, bool>? matchPath = null) =>
        new(methods, path, async r => await WriteJson(r.Context, await handle(r), options),
            RunsConcurrently: runsConcurrently, MatchPath: matchPath);

    static Endpoint Binary(string path, int limit, Func<WorkspaceRequest, byte[], Task<JsonNode>> handle) =>
        new(["POST"], path, async r =>
        {
            var bytes = await RequestBodies.ReadBinary(r.Context, limit);
            await WriteJson(r.Context, await handle(r, bytes));
        }, BinaryLimit: limit);

    static bool SingleSubpath(string root, string route) =>
        route.StartsWith(root + "/", StringComparison.Ordinal) && !route.AsSpan(root.Length + 1).Contains('/');

    static bool SelfOrSubpath(string root, string route) =>
        route == root || route.StartsWith(root + "/", StringComparison.Ordinal);

    static async Task<JsonNode> Sync(Workspaces spaces, WorkspaceRequest request)
    {
        var repository = request.Repository;
        var body = request.Body;
        Require(body["paths"] is JsonArray && body.A("paths").Count <= 100 && body.A("paths").All(n => n.IsString()), "同步文件列表无效。");
        var paths = body.A("paths").Select(n => n.Str()).Distinct(StringComparer.Ordinal).ToArray();
        var files = new JsonNode?[paths.Length];
        await Parallel.ForEachAsync(Enumerable.Range(0, paths.Length), new ParallelOptions
        {
            MaxDegreeOfParallelism = 4,
            CancellationToken = request.Context.RequestAborted,
        }, async (index, _) =>
        {
            var path = paths[index];
            try { files[index] = await repository.Files.Probe(path, body["baselines"].S(path)); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or ApiException or ArgumentException or NotSupportedException)
            {
                var error = e is FileNotFoundException or DirectoryNotFoundException ? "文件已在磁盘删除或移动。" : e.Message;
                files[index] = N(new { path, error });
            }
        });
        var snapshot = await repository.Files.Snapshot();
        snapshot["workspace"] = spaces.Read(repository);
        snapshot["files"] = Array(files);
        return snapshot;
    }

    static async Task<JsonNode> ReadTree(WorkspaceRequest request)
    {
        var result = await request.Repository.Files.Snapshot(request.Query("refresh") == "1");
        result["root"] = request.Repository.Root;
        return result;
    }

    static Task<JsonNode> CreateFolder(WorkspaceRequest request) => request.Repository.Files.Transaction(() =>
    {
        Directory.CreateDirectory(request.Repository.Files.Resolve(request.Body.S("path"), true));
        return Task.FromResult(N(new { ok = true }));
    });

    static async Task<JsonNode> ReadScratch(WorkspaceRequest request)
    {
        try
        {
            var saved = await request.Repository.Files.Read(ScratchFile);
            return N(new { path = ScratchFile, text = saved.S("text"), hash = saved.S("hash") });
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException)
        {
            return N(new { path = ScratchFile, text = "", hash = (string?)null });
        }
    }

    static async Task<JsonNode> SaveScratch(WorkspaceRequest request)
    {
        JsonNode savedFormat;
        try { savedFormat = await request.Repository.Files.Read(ScratchFile); }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { savedFormat = new JsonObject(); }
        request.Body["path"] = ScratchFile;
        request.Body["eol"] = savedFormat.S("eol", "LF");
        request.Body["bom"] = savedFormat.B("bom");
        return await request.Repository.Files.Save(request.Body);
    }

    static async Task<JsonNode> Annotations(WorkspaceRequest request)
    {
        var file = request.File;
        Require(request.Source is "document" or "scratch", "标注来源无效。");
        if (request.Source == "document") await request.Repository.Files.Read(file);
        else file = "自由草稿";
        if (request.Method == "GET")
            return await request.Repository.Metadata.Read("text-annotations.json", request.Source + ":" + file);
        request.Body["source"] = request.Source;
        request.Body["file"] = file;
        return await request.Repository.Metadata.Annotations(request.Body);
    }

    static async Task<JsonNode> Outline(WorkspaceRequest request, bool nodes)
    {
        await request.Repository.Files.Read(request.File);
        if (request.Method == "GET")
            return await request.Repository.Metadata.Read(nodes ? "writing-outline-nodes.json" : "writing-outlines.json", request.File);
        return nodes ? await request.Repository.Metadata.Nodes(request.Body) : await request.Repository.Metadata.Outline(request.Body);
    }

    static async Task<JsonNode> ImageInfo(WorkspaceRequest request)
    {
        var image = await request.Repository.Media.ReadFile(request.QueryPath);
        return N(new { path = request.QueryPath, mime = image.Mime, bytes = image.Bytes.Length });
    }

    static async Task WorkspaceImage(WorkspaceRequest request, bool directFile)
    {
        var repository = request.Repository;
        Require(request.Query("workspace") == repository.Id, "图片所属写作空间已变化。", 409);
        await WriteImage(request.Context, directFile ? await repository.Media.ReadFile(request.QueryPath) :
            await repository.Media.ReadReference(request.Query("document") ?? "", request.Query("path")));
    }

    static Task<JsonNode> History(WorkspaceRequest request)
    {
        var segments = request.Route.Split('/');
        Require(segments.Length <= 4, "接口不存在。", 404);
        return request.Repository.History.Handle(request.Method, segments.ElementAtOrDefault(2) ?? "", segments.ElementAtOrDefault(3) ?? "", request.Body);
    }
}
