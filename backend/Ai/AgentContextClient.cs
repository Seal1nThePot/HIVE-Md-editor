using System.Buffers.Binary;
using System.IO.Pipes;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using static Hive.J;

namespace Hive;

sealed class AgentContextClient
{
    readonly string pipeName;
    public AgentContextClient(string profile)
    {
        var normalized = Path.TrimEndingDirectorySeparator(Path.GetFullPath(profile)).ToUpperInvariant();
        pipeName = "hive-agent-context-v1-" + Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(normalized)))[..32];
    }

    public async Task<JsonNode> OpenAsync(string page, CancellationToken cancellation)
    {
        Require(page is "chat" or "models", "Hive-agent 页面无效。");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(5));
        await RelayAsync(N(new { version = 1, operation = "open", page }), null, deadline.Token);
        return N(new { opened = true });
    }

    public async Task GenerateAsync(HttpContext context, JsonNode body)
    {
        var cancellation = context.RequestAborted;
        var outputStarted = false;
        async Task Emit(string kind, string? value)
        {
            if (!outputStarted)
            {
                context.Response.ContentType = "text/event-stream; charset=utf-8";
                context.Response.Headers.CacheControl = "no-store";
                outputStarted = true;
            }
            await context.Response.WriteAsync("event: " + kind + "\ndata: " + JsonSerializer.Serialize(value, Options) + "\n\n", cancellation);
            await context.Response.Body.FlushAsync(cancellation);
        }
        try
        {
            await RelayAsync(Generation(body["messages"]), text => Emit("chunk", text), cancellation);
            await Emit("done", null);
        }
        catch (ApiException error) when (outputStarted && !cancellation.IsCancellationRequested)
        {
            await Emit("error", error.Message);
        }
    }

    public async Task<string> PlanToolAsync(JsonNode messages, int limit, CancellationToken cancellation)
    {
        var result = new StringBuilder();
        await RelayAsync(Generation(messages), text =>
        {
            Require(result.Length + text.Length <= limit, "Hive-agent 返回的工具建议过大。", 502);
            result.Append(text);
            return Task.CompletedTask;
        }, cancellation);
        return result.ToString().Trim();
    }

    static JsonNode Generation(JsonNode? messages)
    {
        Require(messages is JsonArray { Count: > 0 and <= 160 }, "文档 AI 请求缺少消息。");
        return new JsonObject { ["version"] = 1, ["operation"] = "generate", ["messages"] = messages.DeepClone() };
    }

    async Task RelayAsync(JsonNode request, Func<string, Task>? chunk, CancellationToken cancellation)
    {
        var body = JsonSerializer.SerializeToUtf8Bytes(request, Options);
        Require(body.Length <= 1024 * 1024, "本次文档 AI 请求超过 1 MiB，请缩小选区或引用范围。", 413);
        await using var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
        try
        {
            await pipe.ConnectAsync(1500, cancellation);
        }
        catch (Exception error) when (error is TimeoutException or IOException or UnauthorizedAccessException)
        {
            cancellation.ThrowIfCancellationRequested();
            throw new ApiException("未连上 Hive-agent。请先打开接入版 Hive-agent，并使用配对的资料目录。", 503, "HIVE_AGENT_UNAVAILABLE");
        }

        try
        {
            var header = new byte[4];
            BinaryPrimitives.WriteInt32LittleEndian(header, body.Length);
            await pipe.WriteAsync(header, cancellation);
            await pipe.WriteAsync(body, cancellation);
            await pipe.FlushAsync(cancellation);
            using var reader = new StreamReader(pipe, new UTF8Encoding(false), leaveOpen: true);
            while (await reader.ReadLineAsync(cancellation) is { } line)
            {
                var frame = JsonNode.Parse(line);
                var data = frame.S("data");
                switch (frame.S("event"))
                {
                    case "chunk" when chunk != null: await chunk(data); break;
                    case "done": return;
                    case "error": throw new ApiException(data.Length > 0 ? data : "Hive-agent 请求失败。", 502, "HIVE_AGENT_REQUEST_FAILED");
                    default: throw new ApiException("Hive-agent 返回了未知响应。", 502);
                }
            }
            throw new ApiException("Hive-agent 连接在完成前中断。", 502);
        }
        catch (Exception error) when (error is IOException or JsonException)
        {
            cancellation.ThrowIfCancellationRequested();
            throw new ApiException("Hive-agent 连接中断或响应格式无效。", 502);
        }
    }
}
