using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http.Features;
using static Hive.J;

namespace Hive.Host;

static class RequestBodies
{
    const int MaxJsonBytes = 3 * 1024 * 1024;

    public static Task<JsonNode> ReadJson(HttpContext context) => ReadJson(context, MaxJsonBytes);

    public static async Task<JsonNode> ReadJson(HttpContext context, int limit, bool allowDuplicateProperties = true)
    {
        if (!context.Request.HasJsonContentType()) return new JsonObject();
        var bytes = await ReadBytes(context, limit);
        if (bytes.Length == 0) return new JsonObject();
        var parsed = JsonNode.Parse(bytes.AsSpan().StartsWith(new byte[] { 0xef, 0xbb, 0xbf }) ? bytes.AsSpan(3) : bytes,
            documentOptions: new JsonDocumentOptions { AllowDuplicateProperties = allowDuplicateProperties });
        return parsed is JsonObject ? parsed : throw new ApiException("请求 JSON 必须是对象。");
    }

    public static async Task<byte[]> ReadBinary(HttpContext context, int limit)
    {
        Require(context.Request.ContentType?.Split(';')[0].Trim().Equals("application/octet-stream", StringComparison.OrdinalIgnoreCase) == true,
            "文件内容无效。");
        return await ReadBytes(context, limit);
    }

    static async Task<byte[]> ReadBytes(HttpContext context, int limit)
    {
        var request = context.Request;
        if (request.ContentLength > limit) throw new ApiException("请求内容过大。", 413);
        var feature = context.Features.Get<IHttpMaxRequestBodySizeFeature>();
        if (feature is { IsReadOnly: false }) feature.MaxRequestBodySize = limit;
        using var bytes = new MemoryStream(request.ContentLength is > 0 ? (int)request.ContentLength.Value : 0);
        var buffer = new byte[65536];
        while (await request.Body.ReadAsync(buffer, context.RequestAborted) is var size && size > 0)
        {
            if (bytes.Length + size > limit) throw new ApiException("请求内容过大。", 413);
            bytes.Write(buffer, 0, size);
        }
        return bytes.ToArray();
    }
}
