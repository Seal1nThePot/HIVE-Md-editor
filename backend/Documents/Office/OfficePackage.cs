using System.IO.Compression;
using System.Xml;

namespace Hive.Documents.Office;

static class OfficePackage
{
    const int ExpandedDocumentLimit = 256 * 1024 * 1024;

    public static bool Verify(Stream file, string main, Func<ZipArchive, ZipArchiveEntry, bool> inspect)
    {
        try
        {
            using var zip = new ZipArchive(file, ZipArchiveMode.Read);
            if (zip.Entries.Count > 8192 || zip.GetEntry(main) == null || zip.GetEntry("[Content_Types].xml") == null)
                throw new InvalidDataException();
            long total = 0;
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var entry in zip.Entries)
            {
                if (!names.Add(entry.FullName) || entry.FullName.Contains('\\') || entry.FullName.Contains(':') ||
                    entry.FullName.StartsWith('/') || entry.FullName.Split('/').Any(piece => piece is "." or "..") ||
                    ((entry.ExternalAttributes >> 16) & 0xF000) == 0xA000 ||
                    (entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0)
                    throw new InvalidDataException();
                if (entry.Length > ExpandedDocumentLimit - total) throw new InvalidDataException();
                total += entry.Length;
                if (entry.FullName.EndsWith(".rels", StringComparison.OrdinalIgnoreCase)) VerifyRelationships(entry);
            }
            return inspect(zip, zip.GetEntry(main)!);
        }
        catch (Exception error) when (error is InvalidDataException or XmlException)
        { throw new ApiException("Office 文件内容无效、已加密或超出实验范围。", 422, "OFFICE_INVALID_DOCUMENT"); }
    }

    internal static XmlReader ReadPart(Stream content, long characters) =>
        XmlReader.Create(content, new XmlReaderSettings
        {
            DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = characters
        });

    static void VerifyRelationships(ZipArchiveEntry entry)
    {
        using var content = entry.Open();
        using var reader = ReadPart(content, 8 * 1024 * 1024);
        try
        {
            while (reader.Read())
            {
                if (reader.NodeType != XmlNodeType.Element || reader.LocalName != "Relationship") continue;
                var target = reader.GetAttribute("Target") ?? "";
                var type = reader.GetAttribute("Type") ?? "";
                var external = string.Equals(reader.GetAttribute("TargetMode"), "External", StringComparison.OrdinalIgnoreCase);
                if (!external && PackageTarget(entry.FullName, target) != null) continue;
                if (external && type.EndsWith("/hyperlink", StringComparison.Ordinal) &&
                    Uri.TryCreate(target, UriKind.Absolute, out var link) && link.Scheme is "https" or "http" or "mailto")
                    continue;
                throw ExternalRelationship(type, entry.FullName, external);
            }
        }
        catch (XmlException) { throw new InvalidDataException(); }
    }

    static ApiException ExternalRelationship(string type, string part, bool external)
    {
        var description = type[(type.LastIndexOf('/') + 1)..] switch
        {
            "image" => "链接图片",
            "attachedTemplate" => "外部模板",
            "externalLink" or "externalLinkPath" => "外部工作簿",
            "oleObject" or "package" => "外部文档对象",
            "hyperlink" => "本地或不支持的超链接",
            _ => "外部对象"
        };
        if (!external) description = "越出文件包的关系";
        var source = new string(part.Where(ch => !char.IsControl(ch) &&
            char.GetUnicodeCategory(ch) != System.Globalization.UnicodeCategory.Format).Take(96).ToArray());
        return new ApiException($"Office 文件包含暂不支持的外部资源引用（{description}，包内来源 {source}）。原文件已保留。",
            422, "OFFICE_EXTERNAL_RESOURCE");
    }

    internal static string? PackageTarget(string relationship, string target)
    {
        var path = target.Split('?', '#')[0];
        for (var pass = 0; pass < 4; pass++)
        {
            var decoded = Uri.UnescapeDataString(path);
            if (decoded == path) break;
            path = decoded;
        }
        if (path.Length > 32767 || path.Contains(':') || path.Contains('\\') ||
            path.StartsWith("//", StringComparison.Ordinal) || path.Any(char.IsControl) ||
            Uri.UnescapeDataString(path) != path)
            return null;
        var marker = relationship.LastIndexOf("/_rels/", StringComparison.Ordinal);
        if (marker < 0 && !relationship.StartsWith("_rels/", StringComparison.Ordinal)) return null;
        var parts = path.StartsWith('/') || marker < 0 ? new List<string>() : relationship[..marker].Split('/').ToList();
        foreach (var segment in path.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (segment == ".") continue;
            if (segment == "..")
            {
                if (parts.Count == 0) return null;
                parts.RemoveAt(parts.Count - 1);
            }
            else
            {
                if (segment.EndsWith('.') || segment.EndsWith(' ')) return null;
                parts.Add(segment);
            }
        }
        return string.Join('/', parts);
    }

}
