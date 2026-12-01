using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using Hive;
using Hive.Documents.Preview;
using Hive.Host;
using Microsoft.Extensions.FileProviders;
using static Hive.J;

static string Env(string key, string fallback) => Environment.GetEnvironmentVariable(key) is { Length: > 0 } value ? value : fallback;

Console.OutputEncoding = new UTF8Encoding(false);
if (await Updates.TryRunCli(args) is int updateExit) return updateExit;
var project = Path.GetFullPath(Env("HIVE_PROJECT", Directory.GetCurrentDirectory()));
var dist = Path.GetFullPath(Env("HIVE_DIST_DIR", Path.Combine(project, "dist")));
var standalone = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "HIVE-Backend");
var root = Path.GetFullPath(Env("HIVE_DOCUMENTS", Path.Combine(standalone, "documents")));
var local = Path.GetFullPath(Env("HIVE_STATE_DIR", Path.Combine(standalone, "state")));
var appData = Path.GetFullPath(Env("HIVE_APP_DATA_DIR", local));
var shell = new ShellBridge(Env("HIVE_PIPE", "") == "1", Env("HIVE_DESKTOP_SHELL", "") == "1");
var requestedPort = Env("HIVE_PORT", "4324");
if (!int.TryParse(requestedPort, out var port) || port is < 0 or > 65535)
{
    Console.Error.WriteLine("HIVE_PORT 无效。");
    return 1;
}

using var spaces = new Workspaces(local, root, appData, shell);
if (shell.Desktop && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("HIVE_TEMPLATES_SOURCE")))
{
    var templatesSource = DesktopPaths.FindTemplateSource(project);
    if (templatesSource != null) Environment.SetEnvironmentVariable("HIVE_TEMPLATES_SOURCE", templatesSource);
}
await using var catalog = new CatalogService(project, local, appData, shell);
var externalAgent = OperatingSystem.IsWindows() && Env("HIVE_CONTEXT_EXTERNAL_AGENT", "") == "1"
    ? new AgentContextClient(Env("HIVE_CONTEXT_AGENT_PROFILE", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "hive-agent")))
    : null;
var models = new ModelService(local, spaces, externalAgent);
var native = new NativeData(appData, spaces);
var updates = new Updates(appData, shell);
var officeScratch = Path.GetFullPath(Env("HIVE_OFFICE_SESSIONS", Path.Combine(appData, "office-sessions")));
using var preview = new OfficePreview(Path.Combine(officeScratch, "local-edit"));
var development = Env("HIVE_DESKTOP_DEV", "") == "1" && Env("HIVE_DESKTOP_PACKAGED", "") != "1";
var developmentBuild = new Lazy<Task<JsonNode>>(() => Updates.DesktopBuildInfo(project, dist, true));
var builder = WebApplication.CreateSlimBuilder(new WebApplicationOptions { Args = [], ContentRootPath = project });
builder.Logging.ClearProviders();
builder.Configuration.Sources.Clear();
builder.WebHost.ConfigureKestrel(options =>
{
    options.Listen(IPAddress.Loopback, port);
    options.AddServerHeader = false;
    options.Limits.MaxRequestBodySize = Media.MaxImageBytes;
});
builder.Services.Configure<HostOptions>(options => options.ShutdownTimeout = TimeSpan.FromSeconds(2));
await using var app = builder.Build();
using var stopUpdates = app.Lifetime.ApplicationStopping.Register(updates.Stop);

BackendHttp.MapApi(app, project, () => port, spaces, models, externalAgent, catalog, preview);
using var assets = Directory.Exists(dist) ? new PhysicalFileProvider(dist) : null;
if (assets != null)
{
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = assets });
    app.UseStaticFiles(new StaticFileOptions { FileProvider = assets });
}
try { await Run(); }
catch (Exception e) { return Fail(e); }
return 0;

async Task Run()
{
    await spaces.Initialize();
    await models.Initialize();
    await catalog.Initialize();
    await app.StartAsync();
    port = new Uri(app.Urls.Single()).Port;
    Console.WriteLine("HIVE ready: http://127.0.0.1:" + port);
    Console.WriteLine("Documents: " + spaces.Read().S("root"));
    shell.Emit(N(new { type = "hive-ready", port, pid = Environment.ProcessId }));
    _ = shell.ReadInput(app.Lifetime.StopApplication, (method, body) => method switch
    {
        "agent-integration.open" when externalAgent is not null => externalAgent.OpenAsync(body.S("page"), app.Lifetime.ApplicationStopping),
        "about-info" => development ? developmentBuild.Value : Updates.DesktopBuildInfo(project, dist, false),
        "office.open-repository" => OpenRepositoryOffice(body),
        "office.open" => preview.Open(body.S("path"), app.Lifetime.ApplicationStopping),
        _ when method.StartsWith("update-", StringComparison.Ordinal) => updates.Handle(method, body),
        _ => native.Handle(method, body),
    });
    await app.WaitForShutdownAsync();
    await shell.Drain();
    await updates.Drain();
}
Task<JsonNode> OpenRepositoryOffice(JsonNode body)
{
    var id = body.S("workspaceId");
    Require(id.Length > 0, "Office 文件缺少写作空间。");
    var workspace = spaces.Capture(id);
    return preview.OpenRepository(workspace.Root, body.S("path"), app.Lifetime.ApplicationStopping);
}
int Fail(Exception error)
{
    var message = error.Message;
    if (error is IOException { InnerException: Microsoft.AspNetCore.Connections.AddressInUseException })
        message = "端口 " + port + " 已使用，请复用已运行的 HIVE，或设置 HIVE_PORT。";
    Console.Error.WriteLine(message);
    shell.Emit(N(new { type = "hive-startup-error", message }));
    return 1;
}
