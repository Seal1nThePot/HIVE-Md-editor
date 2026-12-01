using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using static Hive.J;

namespace Hive;

sealed class ExternalMarkdownDocuments(Workspaces spaces)
{
    readonly SemaphoreSlim documents = new(1);
    readonly HashSet<string> opened = new(OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);

    static string DriveMarkdown(string path)
    {
        Require(path.Length <= 32767 && Regex.IsMatch(path, @"^[a-zA-Z]:[\\/]") &&
            !Regex.IsMatch(path[2..], "[*:?\"<>|\\x00-\\x1f]") && Path.GetExtension(path).Equals(".md", StringComparison.OrdinalIgnoreCase),
            "请输入有效的 Markdown（.md）绝对路径。");
        return Path.GetFullPath(path);
    }
    static string Existing(string target)
    {
        if (!Exists(target)) throw new ApiException("找不到 Markdown 文件，请核对路径。", 404);
        var file = FileSystemIdentity.Canonical(target);
        Require(File.Exists(file), "目标路径必须指向 Markdown 文件。");
        return DriveMarkdown(file);
    }
    static string? Inside(string root, string file)
    {
        var relative = Path.GetRelativePath(root, file);
        return relative is "." or ".." || relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal) || Path.IsPathRooted(relative)
            ? null : Posix(relative);
    }
    public async Task<JsonNode> Handle(string method, JsonNode input)
    {
        var target = DriveMarkdown(input.S("path"));
        await documents.WaitAsync();
        try
        {
            var file = Existing(target);
            if (method == "open-local-markdown")
            {
                var root = spaces.Capture(null).Root;
                Require(root.Equals(input.S("root"), OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal),
                    "写作空间已在其他窗口切换。请刷新页面后继续；当前内容尚未覆盖磁盘。", 409);
                var relative = Inside(FileSystemIdentity.Canonical(root), file);
                if (relative != null) return N(new { relative });
                Require(Inside(root, target) == null, "路径指向仓库外的符号链接或目录联接。");
                var external = await Files.ReadDocument(Posix(file), file);
                opened.Add(file);
                return N(new { external });
            }
            Require(Regex.IsMatch(input.S("baseline"), "^[a-f0-9]{64}$") && opened.Contains(file), "保存前请先打开这个 Markdown 文件。");
            Require(file.Equals(target, StringComparison.OrdinalIgnoreCase), "目标路径已变化，请核对后重新打开。");
            try
            {
                return await Files.SaveDocument(input, Posix(file), file, null, () =>
                {
                    Require(Existing(target).Equals(file, StringComparison.OrdinalIgnoreCase), "目标路径已变化，请核对后重新打开。");
                });
            }
            catch (ApiException e) when (e.Status == 409)
            { throw new ApiException("磁盘文件已变化，已阻止覆盖。请复制需保留的内容，或重新读取磁盘。", 409); }
        }
        finally { documents.Release(); }
    }
}
