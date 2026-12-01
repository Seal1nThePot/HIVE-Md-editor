using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hive.Documents.Common;
using static Hive.J;

namespace Hive;

public sealed class NativeData(string appData, Workspaces spaces)
{
    static readonly HashSet<string> Keys =
    [
        "hive.modelPicker.recent", "hive.ai.references.v1", "hive.editor-status.v1", "hive.editor-status.v2",
        "hive.editor-status.v3", "hive.table.sizes.v1", "hive.explorer.v1", "hive.annotationPreferences.v1",
        "hive.shortcuts.v1", "hive.appearance.v1", "hive.theme.v1", "hive.frontmatter-visible.v1", "hive.typography.v1",
        "hive.panelIconDragPreferences.v1", "hive.views.v1", "hive.aiButtonLayout.v1", "hive.recentRepositories.v1",
        "hive.aiResponsePreferences.v1"
    ];
    static readonly string[] Prefixes = ["hive.explorer.v1:", "hive.views.v1:", "hive.ai.references.v1:", "hive.recentDocuments.v1:", "hive.quickOpen.v1:"];
    static readonly HashSet<string> Reasoning = ["default", "off", "minimal", "low", "medium", "high", "xhigh", "max"];
    const string ReasoningPrefix = "hive.reasoning.";
    readonly SemaphoreSlim prefs = new(1);
    readonly ExternalMarkdownDocuments documents = new(spaces);
    string? savedPreferences;
    string PreferencesPath => Path.Combine(appData, "ui-preferences.json");

    static bool Allowed(string key)
    {
        if (Keys.Contains(key)) return true;
        if (key.Length <= 4096 && Prefixes.Any(p => key.Length > p.Length && key.StartsWith(p, StringComparison.Ordinal))) return true;
        if (key.Length > 512 || !key.StartsWith(ReasoningPrefix, StringComparison.Ordinal)) return false;
        try { return JsonNode.Parse(key[ReasoningPrefix.Length..]) is JsonArray { Count: 2 } pieces && pieces.All(n => n.IsString()); }
        catch (JsonException) { return false; }
    }
    static JsonObject NormalizePreferences(JsonNode input)
    {
        var source = input as JsonObject ?? throw new ApiException("Invalid preferences");
        Require(source.Count <= 256, "Too many preferences");
        var result = new JsonObject();
        foreach (var (key, node) in source.OrderBy(x => x.Key, StringComparer.Ordinal))
        {
            Require(Allowed(key) && node.IsString() && Encoding.UTF8.GetByteCount(node.Str()) <= 131072, "Invalid preference");
            if (key.StartsWith(ReasoningPrefix, StringComparison.Ordinal)) Require(Reasoning.Contains(node.Str()), "Invalid reasoning preference");
            result[key] = node.Copy();
        }
        Require(Encoding.UTF8.GetByteCount(result.ToJsonString(Options)) <= 524288, "Preferences too large");
        return result;
    }
    async Task<JsonNode> Preferences(string method, JsonNode input)
    {
        await prefs.WaitAsync();
        try
        {
            if (method == "preferences-read")
            {
                try
                {
                    var loaded = NormalizePreferences(await ReadObject(PreferencesPath, "界面偏好"));
                    savedPreferences = loaded.ToJsonString(Options);
                    return loaded;
                }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException or ApiException)
                {
                    Console.Error.WriteLine("Unable to load UI preferences: " + e.Message);
                    return new JsonObject();
                }
            }
            var values = NormalizePreferences(input);
            var serialized = values.ToJsonString(Options);
            if (savedPreferences != serialized)
            {
                await Atomic(PreferencesPath, Encoding.UTF8.GetBytes(serialized));
                savedPreferences = serialized;
            }
            return new JsonObject();
        }
        finally { prefs.Release(); }
    }
    JsonNode ResolveRepositoryText(JsonNode input)
    {
        var workspaceId = input.S("workspaceId");
        Require(workspaceId.Length > 0, "TXT 文件缺少写作空间。");
        var repository = spaces.Capture(workspaceId);
        var path = input.S("path");
        Require(RepositoryDocumentPaths.PlainText(path), "请选择仓库中的 TXT 文件。");
        var target = repository.Files.Resolve(path, true);
        if (!File.Exists(target)) throw new ApiException("找不到仓库中的 TXT 文件。", 404);
        return N(new { path = target });
    }

    public Task<JsonNode> Handle(string method, JsonNode input) => method switch
    {
        "preferences-read" or "preferences-save" => Preferences(method, input),
        "open-local-markdown" or "save-local-markdown" => documents.Handle(method, input),
        "text.open-repository" => Task.FromResult(ResolveRepositoryText(input)),
        _ => throw new ApiException("接口不存在。", 404)
    };
}
