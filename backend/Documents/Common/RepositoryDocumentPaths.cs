using Hive.Documents.Office;
using static Hive.J;

namespace Hive.Documents.Common;

static class RepositoryDocumentPaths
{
    static readonly char[] InvalidPartCharacters = ":*?\"<>|\0".ToCharArray();

    public static bool PlainText(string path) => Path.GetExtension(path).Equals(".txt", StringComparison.OrdinalIgnoreCase);
    public static bool Browsable(string path) => Document(path) || PlainText(path) || OfficeFormats.Supports(path);

    public static void ValidateRelative(string relative) =>
        Require(!string.IsNullOrWhiteSpace(relative) && !Path.IsPathRooted(relative) &&
            !relative.Split(['/', '\\']).Any(part =>
                part.Length == 0 || part.StartsWith('.') || part.IndexOfAny(InvalidPartCharacters) >= 0),
            "文件名称无效。");

    public static string Resolve(string root, string relative)
    {
        ValidateRelative(relative);
        return ResolveValidated(root, relative);
    }

    public static string ResolveValidated(string root, string relative)
    {
        var target = Path.GetFullPath(Path.Combine(root, relative));
        var local = Path.GetRelativePath(root, target);
        Require(local is not "." and not ".." && !Path.IsPathRooted(local) &&
            !local.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal), "文件必须位于工作空间内。");
        var current = root;
        Plain(current);
        foreach (var part in local.Split(Path.DirectorySeparatorChar))
        {
            current = Path.Combine(current, part);
            if (Exists(current))
                Require((File.GetAttributes(current) & FileAttributes.ReparsePoint) == 0, "原型不跟随符号链接或目录联接。");
        }
        return target;
    }
}
