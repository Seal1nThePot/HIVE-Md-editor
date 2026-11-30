using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Xml;
using Hive.Documents.Common;
using Hive.Documents.Excel;
using Hive.Documents.Word;
using static Hive.J;

namespace Hive.Documents.Preview;

sealed class OfficePreview
{
    const string Prefix = "/office-preview/";
    static readonly JsonSerializerOptions PreviewJson = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Encoder = Options.Encoder
    };
    readonly Dictionary<string, (byte[] Data, DateTimeOffset Expires)> sessions = new(StringComparer.Ordinal);
    readonly SemaphoreSlim parsing = new(1, 1);

    public async Task<JsonNode> Open(string path, CancellationToken cancellation)
    {
        var extension = Path.GetExtension(path).ToLowerInvariant();
        Require(extension is ".docx" or ".xlsx", "只读预览支持 .docx 和 .xlsx。旧格式请先转换。", 415);
        Require(Path.IsPathFullyQualified(path) && File.Exists(path), "找不到要预览的 Office 文件。", 404);
        Require((File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0, "Office 预览不跟随符号链接。");
        await parsing.WaitAsync(cancellation);
        try
        {
            var packageType = extension == ".docx" ?
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml" :
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
            using var package = new OpenXmlPackage(path, packageType);
            object content = extension == ".docx" ? new WordPreview(package).Read() : new ExcelPreview(package).Read();
            var data = JsonSerializer.SerializeToUtf8Bytes(content, PreviewJson);
            Require(data.Length <= 24 * 1024 * 1024, "本文件的预览内容超过当前上限。", 413);
            var id = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(24));
            lock (sessions)
            {
                var now = DateTimeOffset.UtcNow;
                foreach (var expired in sessions.Where(s => s.Value.Expires <= now).Select(s => s.Key).ToArray()) sessions.Remove(expired);
                Require(sessions.Count < 4, "Office 文件打开请求过多，请稍后重试。", 429);
                sessions.Add(id, (data, now.AddMinutes(2)));
            }
            return N(new { sessionId = id, name = Path.GetFileName(path), kind = extension == ".docx" ? "word" : "cell",
                format = extension[1..], preview = true, revision = 0, dirty = false });
        }
        catch (Exception error) when (error is InvalidDataException or XmlException or EndOfStreamException)
        {
            throw new ApiException("无法读取 Office 文件。文件可能已损坏、加密或超出预览支持范围。", 422);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw new ApiException("无法读取 Office 文件。请检查文件是否可访问，或是否被其他应用独占。", 422);
        }
        finally { parsing.Release(); }
    }

    public Task<JsonNode> OpenRepository(string root, string relative, CancellationToken cancellation) =>
        Open(RepositoryDocumentPaths.Resolve(root, relative), cancellation);

    public async Task<bool> Http(HttpContext context, string route)
    {
        if (!route.StartsWith(Prefix, StringComparison.Ordinal)) return false;
        var request = context.Request;
        Require(request.Headers["Sec-Fetch-Site"].ToString() is "" or "same-origin", "不能跨来源读取 Office 预览。", 403);
        Require(HttpMethods.IsGet(request.Method) || HttpMethods.IsDelete(request.Method), "不支持这个预览请求。", 405);
        var id = route[Prefix.Length..];
        Require(id.Length == 48 && id.All(Uri.IsHexDigit), "预览会话无效。", 404);
        (byte[] Data, DateTimeOffset Expires) item;
        lock (sessions) sessions.Remove(id, out item);
        if (HttpMethods.IsDelete(request.Method))
        {
            context.Response.StatusCode = 204;
            return true;
        }
        Require(item.Data != null && item.Expires > DateTimeOffset.UtcNow, "预览已过期，请重新打开文件。", 404);
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.XContentTypeOptions = "nosniff";
        await context.Response.Body.WriteAsync(item.Data, context.RequestAborted);
        return true;
    }
}
