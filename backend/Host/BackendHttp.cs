using System.Text.Json.Nodes;
using Hive.Documents.Preview;
using static Hive.Host.HttpResponses;
using static Hive.J;

namespace Hive.Host;

sealed class BackendHttp(string project, Func<int> port, Workspaces spaces, ModelService models,
    AgentContextClient? externalAgent, CatalogService catalog, OfficePreview preview, CancellationToken stopping)
{
    readonly WorkspaceRoutes workspaceRoutes = new(spaces);

    public static void MapApi(WebApplication app, string project, Func<int> port, Workspaces spaces, ModelService models,
        AgentContextClient? externalAgent, CatalogService catalog, OfficePreview preview)
    {
        var http = new BackendHttp(project, port, spaces, models, externalAgent, catalog, preview, app.Lifetime.ApplicationStopping);
        app.Map("/api", (IApplicationBuilder branch) => branch.Run(http.Handle));
    }

    async Task Handle(HttpContext context)
    {
        try
        {
            var request = context.Request;
            var address = port();
            var host = request.Host.Value;
            var origin = request.Headers.Origin.ToString();
            Require(host == "127.0.0.1:" + address || host == "localhost:" + address, "只允许本机访问。", 403);
            Require(origin.Length == 0 || origin == "http://127.0.0.1:" + address || origin == "http://localhost:" + address,
                "请求来源不匹配。", 403);
            context.Response.Headers.CacheControl = "no-store";

            var route = (request.Path.Value ?? "").TrimEnd('/');
            if (await preview.Http(context, route, (c, limit) => RequestBodies.ReadJson(c, limit, allowDuplicateProperties: false), stopping))
                return;
            var method = HttpMethods.IsHead(request.Method) ? "GET" : request.Method;
            var first = FirstSegment(route);
            var workspaceRoute = workspaceRoutes.Match(first, method, route);
            var body = !workspaceRoute.IsBinary && method == "POST" ? await RequestBodies.ReadJson(context) : new JsonObject();

            if (method == "GET" && route == "/health")
            {
                await WriteJson(context, N(new { app = "hive-writing-prototype", pid = Environment.ProcessId, project, ready = true, backend = "dotnet" }));
                return;
            }
            if (method == "GET" && route == "/workspace")
            {
                await WriteJson(context, spaces.Read());
                return;
            }
            if (method == "POST" && route == "/generate")
            {
                if (externalAgent != null) await externalAgent.GenerateAsync(context, body);
                else await models.Generate(context, body);
                return;
            }
            if (first is "config" or "model-services" or "ai-tools")
            {
                if (externalAgent != null && (first == "model-services" ||
                    first == "config" && method == "POST" && (route != "/config" ||
                        body is not JsonObject preferences || preferences.Any(item => item.Key is not ("revision" or "continuationLimit")))))
                    throw new ApiException("模型与密钥请在 Hive-agent 中管理。", 403);
                await WriteJson(context, await models.Handle(context, route, body));
                return;
            }
            if (workspaceRoute.Owned)
            {
                await workspaceRoutes.Dispatch(context, method, route, body, workspaceRoute);
                return;
            }
            if (await catalog.Handle(context, route, body)) return;
            throw new ApiException("接口不存在。", 404);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested || stopping.IsCancellationRequested) { }
        catch (Exception error)
        {
            await WriteError(context, error);
        }
    }

    internal static string FirstSegment(string route) =>
        route.Split('/', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
}
