using System.Buffers.Binary;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Xml;
using System.Xml.Linq;
using static Hive.J;

namespace Hive.Documents.Preview;

sealed class OpenXmlPackage : IDisposable
{
    const long MiB = 1024 * 1024;
    const string OfficeRelationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
    const string StrictOfficeRelationships = "http://purl.oclc.org/ooxml/officeDocument/relationships/";
    static readonly XNamespace PackageRelationships = "http://schemas.openxmlformats.org/package/2006/relationships";
    static readonly XNamespace ContentTypes = "http://schemas.openxmlformats.org/package/2006/content-types";
    sealed record TypedRelation(string Type, string Target);
    readonly FileStream stream;
    readonly ZipArchive archive;
    readonly Dictionary<string, ZipArchiveEntry> parts = new(StringComparer.Ordinal);
    readonly Dictionary<string, IReadOnlyDictionary<string, string>> relations = new(StringComparer.Ordinal);
    readonly Dictionary<string, IReadOnlyDictionary<string, TypedRelation?>> typedRelations = new(StringComparer.Ordinal);
    readonly XElement contentTypes;
    public HashSet<string> Warnings { get; } = [];
    public string MainPart { get; }
    public bool Signed { get; }

    public OpenXmlPackage(string path, string contentType)
    {
        stream = new(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        try
        {
            Require(stream.Length <= 48 * MiB, "Office 文件超过当前预览的 48 MB 上限。", 413);
            archive = new(stream, ZipArchiveMode.Read);
            long expanded = 0;
            Require(archive.Entries.Count <= 10000, "Office 文件包含过多文件部件。", 413);
            foreach (var entry in archive.Entries)
            {
                if (entry.FullName.EndsWith('/')) continue;
                Require(entry.Length <= 32 * MiB && (expanded += entry.Length) <= 128 * MiB,
                    "Office 文件解压后超过预览上限。", 413);
                Require(parts.TryAdd(entry.FullName, entry), "Office 文件包含重复的包内路径。", 422);
            }
            var rootRels = Xml("_rels/.rels");
            var main = rootRels?.Elements().FirstOrDefault(rel => rel.Attribute("Type")?.Value.EndsWith("/officeDocument", StringComparison.Ordinal) == true);
            var target = ResolveTarget("", main);
            Require(target != null, "Office 文件缺少主文档关系。", 422);
            MainPart = target;
            var types = Xml("[Content_Types].xml");
            Require(types?.Elements().Any(e => e.Attribute("PartName")?.Value == "/" + target &&
                e.Attribute("ContentType")?.Value == contentType) == true, "文件内容与所选 Office 格式不匹配。", 422);
            contentTypes = types;
            Signed = parts.Keys.Any(name => name.StartsWith("_xmlsignatures/", StringComparison.OrdinalIgnoreCase)) ||
                rootRels?.Elements().Any(e => e.Attribute("Type")?.Value.Contains("/digital-signature/", StringComparison.Ordinal) == true) == true ||
                types.Elements().Any(e => e.Attribute("ContentType")?.Value.StartsWith("application/vnd.openxmlformats-package.digital-signature-", StringComparison.Ordinal) == true);
        }
        catch
        {
            archive?.Dispose();
            stream.Dispose();
            throw;
        }
    }

    public XElement? Xml(string path) => Document(path, preserveMarkup: false)?.Root;

    public XElement? Xml(string path, long byteLimit) =>
        parts.TryGetValue(path, out var entry) && entry.Length <= byteLimit ? Xml(path) : null;

    public bool HasTypedPart(string path, string type)
    {
        if (!parts.ContainsKey(path) || contentTypes.Name != ContentTypes + "Types") return false;
        var declarations = contentTypes.Elements(ContentTypes + "Override")
            .Where(entry => entry.Attribute("PartName")?.Value == "/" + path).Take(2).ToArray();
        return declarations.Length == 1 && declarations[0].Attribute("ContentType")?.Value == type;
    }

    public bool HasPart(string path) => parts.ContainsKey(path);

    public XmlReader? OpenXml(string path, bool preserveMarkup = false)
    {
        if (!parts.TryGetValue(path, out var entry)) return null;
        var input = entry.Open();
        try
        {
            return XmlReader.Create(input, new()
            {
                DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 16 * MiB,
                IgnoreComments = !preserveMarkup, IgnoreProcessingInstructions = !preserveMarkup, CloseInput = true
            });
        }
        catch
        {
            input.Dispose();
            throw;
        }
    }

    XDocument? Document(string path, bool preserveMarkup)
    {
        using var reader = OpenXml(path, preserveMarkup);
        return reader == null ? null : XDocument.Load(reader, LoadOptions.PreserveWhitespace);
    }

    public XElement RequiredXml(string path, string rootName)
    {
        var root = Xml(path);
        Require(root?.Name.LocalName == rootName, "Office 文件的主部件缺失或格式无效。", 422);
        return root;
    }

    public XDocument DocumentForEdit(string path, string rootName)
    {
        var document = Document(path, preserveMarkup: true);
        Require(document?.Root?.Name.LocalName == rootName, "Office 文件的编辑部件缺失或格式无效。", 422);
        return document;
    }

    public async Task<string> HashAsync(CancellationToken cancel)
    {
        stream.Position = 0;
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(stream, cancel));
    }

    public async Task<long> CopySnapshot(string path, CancellationToken cancel)
    {
        await using var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, useAsync: true);
        stream.Position = 0;
        await stream.CopyToAsync(output, cancel);
        return stream.Length;
    }

    public string? LinkedPart(string part, string? id) =>
        id != null && Relations(part).TryGetValue(id, out var target) ? target : null;

    public string? TypedLinkedPart(string part, string? id, string type) =>
        id is { Length: > 0 and <= 128 } && TypedRelations(part).TryGetValue(id, out var relation) &&
        relation != null && MatchesType(relation, type) ? relation.Target : null;

    public string? TypedPartOfType(string part, string type)
    {
        var matches = TypedRelations(part).Values.OfType<TypedRelation>().Where(relation => MatchesType(relation, type)).Take(2).ToArray();
        return matches.Length == 1 ? matches[0].Target : null;
    }

    public bool DeclaresTypedRelationship(string part, string type) => Xml(RelationPath(part), 256 * 1024)?
        .Elements(PackageRelationships + "Relationship").Any(item => MatchesType(item.Attribute("Type")?.Value, type)) == true;

    static bool MatchesType(TypedRelation relation, string type) => MatchesType(relation.Type, type);
    static bool MatchesType(string? relationType, string type) =>
        relationType == OfficeRelationships + type || relationType == StrictOfficeRelationships + type;

    IReadOnlyDictionary<string, TypedRelation?> TypedRelations(string part)
    {
        if (typedRelations.TryGetValue(part, out var found)) return found;
        var map = new Dictionary<string, TypedRelation?>(StringComparer.Ordinal);
        var root = Xml(RelationPath(part), 256 * 1024);
        if (root?.Name == PackageRelationships + "Relationships")
        {
            foreach (var item in root.Elements(PackageRelationships + "Relationship"))
            {
                if (item.Attribute("Id")?.Value is not { Length: > 0 and <= 128 } id) continue;
                var target = item.Attribute("Target")?.Value;
                var type = item.Attribute("Type")?.Value;
                var path = item.Attribute("TargetMode")?.Value is null or "Internal" &&
                    target is { Length: > 0 and <= 512 } && !Uri.UnescapeDataString(target).StartsWith("//", StringComparison.Ordinal) ?
                    ResolveTarget(part, item) : null;
                var relation = type != null && path != null && HasPart(path) ? new TypedRelation(type, path) : null;
                if (!map.TryAdd(id, relation)) map[id] = null;
            }
        }
        return typedRelations[part] = map;
    }

    public string? PartOfType(string part, string type)
    {
        var xml = Xml(RelationPath(part));
        return ResolveTarget(part, xml?.Elements().FirstOrDefault(e => e.Attribute("Type")?.Value.EndsWith("/" + type, StringComparison.Ordinal) == true));
    }

    IReadOnlyDictionary<string, string> Relations(string part)
    {
        if (relations.TryGetValue(part, out var current)) return current;
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var rel in Xml(RelationPath(part))?.Elements() ?? [])
        {
            var target = ResolveTarget(part, rel);
            if (target != null && rel.Attribute("Id") is { } id) map.TryAdd(id.Value, target);
        }
        return relations[part] = map;
    }

    internal static string RelationPath(string part)
    {
        var split = part.LastIndexOf('/') + 1;
        return part[..split] + "_rels/" + part[split..] + ".rels";
    }

    internal static string? ResolveTarget(string source, XElement? relation)
    {
        if (relation?.Attribute("TargetMode")?.Value == "External" || relation?.Attribute("Target") is not { } attribute)
            return null;
        var target = Uri.UnescapeDataString(attribute.Value);
        if (target.IndexOfAny(['\\', ':', '?', '#', '\0']) >= 0) return null;
        var full = target.StartsWith('/') ? target : source[..(source.LastIndexOf('/') + 1)] + target;
        var names = new List<string>();
        foreach (var name in full.Split('/', StringSplitOptions.RemoveEmptyEntries))
        {
            if (name == ".") continue;
            if (name != "..") { names.Add(name); continue; }
            if (names.Count == 0) return null;
            names.RemoveAt(names.Count - 1);
        }
        return names.Count == 0 ? null : string.Join('/', names);
    }

    public string? Image(string path, long remaining, out int bytes)
    {
        bytes = 0;
        if (!parts.TryGetValue(path, out var entry) || entry.Length is < 8 or > 5 * MiB || entry.Length > remaining) return null;
        using var input = entry.Open();
        var content = new byte[(int)entry.Length];
        input.ReadExactly(content);
        var mime = content.AsSpan().StartsWith(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }) ? "png" :
            content[0] == 0xff && content[1] == 0xd8 && content[2] == 0xff ? "jpeg" :
            content.AsSpan().StartsWith("GIF87a"u8) || content.AsSpan().StartsWith("GIF89a"u8) ? "gif" : null;
        if (mime == null || !SafeImageSize(mime, content)) return null;
        bytes = content.Length;
        return "data:image/" + mime + ";base64," + Convert.ToBase64String(content);
    }

    static bool SafeImageSize(string mime, ReadOnlySpan<byte> data)
    {
        if (mime == "png")
            return data.Length >= 24 && Fits(BinaryPrimitives.ReadUInt32BigEndian(data[16..]), BinaryPrimitives.ReadUInt32BigEndian(data[20..]));
        if (mime == "gif")
            return data.Length >= 10 && Fits(BinaryPrimitives.ReadUInt16LittleEndian(data[6..]), BinaryPrimitives.ReadUInt16LittleEndian(data[8..]));
        for (var index = 2; index + 3 < data.Length;)
        {
            if (data[index++] != 0xff) return false;
            while (index < data.Length && data[index] == 0xff) index++;
            if (index + 2 >= data.Length) return false;
            var marker = data[index++];
            if (marker is 0xd9 or 0xda) return false;
            var length = BinaryPrimitives.ReadUInt16BigEndian(data[index..]);
            if (length < 2 || index + length > data.Length) return false;
            if (marker is >= 0xc0 and <= 0xcf and not (0xc4 or 0xc8 or 0xcc))
                return length >= 8 && Fits(BinaryPrimitives.ReadUInt16BigEndian(data[(index + 5)..]),
                    BinaryPrimitives.ReadUInt16BigEndian(data[(index + 3)..]));
            index += length;
        }
        return false;
    }

    static bool Fits(uint width, uint height) =>
        width is > 0 and <= 8192 && height is > 0 and <= 8192 && width * height <= 16_000_000;

    public void Dispose()
    {
        archive.Dispose();
        stream.Dispose();
    }
}
