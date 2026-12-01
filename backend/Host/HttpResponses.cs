using System.Text.Json;
using System.Text.Json.Nodes;
using static Hive.J;

namespace Hive.Host;

static class HttpResponses
{
    public static Task WriteJson(HttpContext context, JsonNode node, JsonSerializerOptions? options = null) =>
        context.Response.WriteAsJsonAsync(node, options ?? Options, context.RequestAborted);

    public static async Task WriteImage(HttpContext context, Media.ImageData image)
    {
        context.Response.Headers["X-Content-Type-Options"] = "nosniff";
        context.Response.Headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
        context.Response.ContentType = image.Mime;
        context.Response.ContentLength = image.Bytes.Length;
        if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(image.Bytes, context.RequestAborted);
    }

    public static async Task WriteError(HttpContext context, Exception error)
    {
        if (context.Response.HasStarted) { context.Abort(); return; }
        var (status, message, code) = error switch
        {
            ApiException e => (e.Status, e.Message, e.Code),
            JsonException => (400, "请求 JSON 格式无效。", null),
            BadHttpRequestException e => (e.StatusCode, "请求内容无效或过大。", null),
            FileNotFoundException or DirectoryNotFoundException => (404, "文件不存在，请刷新文件列表。", null),
            IOException e when (e.HResult & 0xffff) is 80 or 183 => (409, "同名文件已存在，已阻止覆盖。", null),
            _ => (500, error.Message.Length > 0 ? error.Message : "本地操作失败。", null)
        };
        context.Response.StatusCode = status;
        var result = N(new { error = message });
        if (code != null) result["code"] = code;
        await WriteJson(context, result);
    }
}
