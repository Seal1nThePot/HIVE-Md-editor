using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using static Hive.J;
using static Hive.Documents.Office.OfficeStorage;

namespace Hive.Documents.Office;

static class OfficeMedia
{
    const int MaxFiles = 1024;
    static readonly Regex SimpleName = new(@"^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,120}$", RegexOptions.CultureInvariant);
    static readonly HashSet<string> UploadTypes = new(StringComparer.OrdinalIgnoreCase) { ".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp" };

    public static string Type(string name) => Path.GetExtension(name).ToLowerInvariant() switch
    {
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".bmp" => "image/bmp",
        ".svg" => "image/svg+xml",
        ".tif" or ".tiff" => "image/tiff",
        _ => "application/octet-stream"
    };

    static bool ValidName(string name) => SimpleName.IsMatch(name) && !name.EndsWith('.');

    static string Url(string id, string name) =>
        $"/api/office/sessions/{id}/media/{Uri.EscapeDataString(name)}";

    public static (string[] Names, long Bytes) List(string directory, string owner)
    {
        if (!Directory.Exists(directory)) return ([], 0);
        ValidateUnder(owner, directory);
        var names = new List<string>();
        long bytes = 0;
        foreach (var item in Directory.EnumerateFileSystemEntries(directory))
        {
            var name = Path.GetFileName(item);
            ValidateUnder(owner, item);
            Require(ValidName(name) && File.Exists(item), "Office 文档包含实验暂不支持的嵌入资源。", 422);
            bytes += new FileInfo(item).Length;
            names.Add(name);
            if (bytes > MediaTotalLimit || names.Count > MaxFiles)
                throw new ApiException("Office 文档的嵌入资源超过实验大小限制。", 413, "OFFICE_FILE_LIMIT");
        }
        names.Sort(StringComparer.Ordinal);
        return (names.ToArray(), bytes);
    }

    public static JsonNode Describe(string directory, string owner, string id)
    {
        var descriptions = new JsonObject();
        foreach (var name in List(directory, owner).Names) descriptions[name] = Url(id, name);
        return descriptions;
    }

    public static string Find(string directory, string owner, string name)
    {
        Require(ValidName(name), "Office 资源不存在。", 404);
        var file = Path.Combine(directory, name);
        Require(File.Exists(file), "Office 资源不存在。", 404);
        ValidateUnder(owner, file);
        return file;
    }

    public static async Task<JsonNode> Add(string directory, string owner, string id, HttpRequest request, string? name, CancellationToken cancel)
    {
        Require(name != null && ValidName(name) && UploadTypes.Contains(Path.GetExtension(name)), "Office 图片文件名或格式无效。", 415);
        Name(name);
        var (names, usedBytes) = List(directory, owner);
        if (names.Length >= MaxFiles || usedBytes >= MediaTotalLimit)
            throw new ApiException("Office 文档的嵌入资源超过实验大小限制。", 413, "OFFICE_FILE_LIMIT");
        var target = Path.Combine(directory, name);
        if (Exists(target)) throw TargetExists();
        Directory.CreateDirectory(directory);
        ValidateUnder(owner, directory);
        var temporary = Path.Combine(owner, "media-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            await Upload(request, temporary, (int)Math.Min(MediaLimit, MediaTotalLimit - usedBytes), cancel);
            cancel.ThrowIfCancellationRequested();
            File.Move(temporary, target, overwrite: false);
            return N(new { filename = name, path = Url(id, name) });
        }
        finally { RemoveFile(temporary); }
    }
}
