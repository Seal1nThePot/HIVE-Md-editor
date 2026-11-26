using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using static Hive.J;

namespace Hive;

sealed record OfficeFormat(string Extension, string Kind, string ModernExtension, int ConvertCode)
{
    public bool Legacy => Extension != ModernExtension;

    public static OfficeFormat For(string path) => Path.GetExtension(path).ToLowerInvariant() switch
    {
        ".docx" => new("docx", "word", "docx", 65),
        ".xlsx" => new("xlsx", "cell", "xlsx", 257),
        ".doc" => new("doc", "word", "docx", 65),
        ".xls" => new("xls", "cell", "xlsx", 257),
        _ => throw new ApiException("请选择 .docx、.xlsx、.doc 或 .xls 文件。", 400, "OFFICE_FORMAT_UNSUPPORTED")
    };
}

static class OfficeFiles
{
    public const int DocumentLimit = 64 * 1024 * 1024;
    public const int EditorLimit = 128 * 1024 * 1024;
    public const int MediaLimit = 12 * 1024 * 1024;
    public const int MediaTotalLimit = 128 * 1024 * 1024;
    const int ExpandedDocumentLimit = 256 * 1024 * 1024;
    static readonly StringComparison Comparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    public static bool SamePath(string a, string b) => a.Equals(b, Comparison);

    public static string DialogPath(string input)
    {
        Require(input.Length is > 0 and <= 32767 && Path.IsPathFullyQualified(input), "请选择有效的 Office 文件。");
        if (OperatingSystem.IsWindows())
            Require(Regex.IsMatch(input, @"^[a-zA-Z]:[\\/]") && !Regex.IsMatch(input[2..], "[*:?\"<>|\\x00-\\x1f]"),
                "Office 实验只支持本地磁盘文件。");
        var path = Path.GetFullPath(input);
        Require(!path.EndsWith(Path.DirectorySeparatorChar), "请选择有效的 Office 文件。");
        return path;
    }

    public static void CheckCanonical(string path)
    {
        var actual = FileSystemIdentity.Canonical(path);
        Require(SamePath(path, actual), "Office 文件路径经过重定向，请直接打开其所在位置。", 409);
        Plain(path);
    }

    public static void ValidateUnder(string root, string target)
    {
        var relative = Path.GetRelativePath(root, target);
        Require(relative != ".." && !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal)
            && !Path.IsPathRooted(relative), "Office 资源路径无效。", 404);
        var current = target;
        while (!SamePath(current, root))
        {
            Plain(current);
            current = Path.GetDirectoryName(current)!;
        }
        Plain(root);
    }

    static FileStream Read(string path, FileShare share) =>
        new(path, FileMode.Open, FileAccess.Read, share, 65536, FileOptions.Asynchronous | FileOptions.SequentialScan);

    static FileStream Create(string path) =>
        new(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, FileOptions.Asynchronous | FileOptions.SequentialScan);

    public static async Task CopyBounded(Stream from, Stream to, int limit, CancellationToken cancel, IncrementalHash? hash = null)
    {
        var total = 0;
        var buffer = new byte[65536];
        while (await from.ReadAsync(buffer, cancel) is var read && read > 0)
        {
            total += read;
            if (total > limit) throw new ApiException("Office 文件超过实验大小限制。", 413, "OFFICE_FILE_LIMIT");
            hash?.AppendData(buffer, 0, read);
            await to.WriteAsync(buffer.AsMemory(0, read), cancel);
        }
        Require(total > 0, "Office 文件内容为空。");
    }

    public static async Task<string> Snapshot(string source, string snapshot, CancellationToken cancel)
    {
        Require(File.Exists(source), "找不到 Office 文件。", 404);
        CheckCanonical(source);
        await using var input = Read(source, FileShare.Read);
        CheckCanonical(source);
        await using var output = Create(snapshot);
        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        await CopyBounded(input, output, DocumentLimit, cancel, hash);
        return Convert.ToHexStringLower(hash.GetHashAndReset());
    }

    public static async Task Upload(HttpRequest request, string temporary, int limit, CancellationToken cancel)
    {
        Require(request.ContentLength is not long size || size <= limit, "Office 文件超过实验大小限制。", 413);
        await using var output = Create(temporary);
        await CopyBounded(request.Body, output, limit, cancel);
    }

    public static async Task Publish(string source, string target, string? baseline, OfficeBackups backups, CancellationToken cancel)
    {
        var parent = Path.GetDirectoryName(target)!;
        CheckCanonical(parent);
        var temporary = Path.Combine(parent, ".hive-office-" + Guid.NewGuid().ToString("N") + ".tmp");
        try
        {
            await using (var output = Create(temporary))
            {
                await using var input = Read(source, FileShare.Read);
                await CopyBounded(input, output, DocumentLimit, cancel);
                await output.FlushAsync(cancel);
                output.Flush(flushToDisk: true);
            }
            CheckCanonical(parent);
            if (baseline == null)
            {
                if (Exists(target)) throw TargetExists();
                cancel.ThrowIfCancellationRequested();
                try { File.Move(temporary, target, overwrite: false); }
                catch (IOException) when (Exists(target)) { throw TargetExists(); }
                return;
            }
            string? captured = null;
            try
            {
                CheckCanonical(target);
                var identity = FileSystemIdentity.Stat(target);
                // Exclude in-place disk writes while hashing, but allow the atomic replacement.
                await using var disk = Read(target, FileShare.Read | FileShare.Delete);
                if (disk.Length is <= 0 or > DocumentLimit) throw DiskConflict();
                if (FileSystemIdentity.Stat(target) != identity) throw DiskConflict();
                captured = await backups.Capture(target, disk, baseline, identity, cancel);
                CheckCanonical(target);
                if (FileSystemIdentity.Stat(target) != identity) throw DiskConflict();
                cancel.ThrowIfCancellationRequested();
                Replace(temporary, target);
            }
            catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { throw DiskConflict(); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            { throw new ApiException("Office 原文件暂不可写。请关闭占用文件的软件后重试，或另存。", 409, "OFFICE_TARGET_BUSY"); }
            finally
            {
                if (captured != null) backups.Retain(captured);
            }
        }
        finally { RemoveFile(temporary); }
    }

    static void Replace(string temporary, string target)
    {
        if (!OperatingSystem.IsWindows())
        {
            File.Move(temporary, target, overwrite: true);
            return;
        }
        // ReplaceFile supports an already-open target with delete sharing on Windows.
        var prior = temporary + ".previous";
        try { File.Replace(temporary, target, prior, ignoreMetadataErrors: false); }
        catch (IOException)
        {
            if (Exists(prior))
            {
                if (Exists(target))
                    throw new ApiException("Office 文件替换未完成。原稿可从本地快照恢复。", 409, "OFFICE_RECOVERY_REQUIRED");
                try { File.Move(prior, target, overwrite: false); }
                catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                { throw new ApiException("Office 文件替换未完成。原稿可从本地快照恢复。", 409, "OFFICE_RECOVERY_REQUIRED"); }
            }
            throw;
        }
        RemoveFile(prior);
    }

    public static async Task<string> HashDocument(string path, CancellationToken cancel)
    {
        await using var input = Read(path, FileShare.Read);
        return Convert.ToHexStringLower(await SHA256.HashDataAsync(input, cancel));
    }

    public static void VerifyEditor(string path, OfficeFormat format)
    {
        using var file = Read(path, FileShare.Read);
        if (file.Length > EditorLimit)
            throw new ApiException("Office 编辑数据超过实验大小限制。", 413, "OFFICE_FILE_LIMIT");
        Span<byte> prefix = stackalloc byte[32];
        var length = file.ReadAtLeast(prefix, prefix.Length, throwOnEndOfStream: false);
        var signature = format.Kind == "word" ? "DOCY" : "XLSY";
        var header = Regex.Match(Encoding.ASCII.GetString(prefix[..length]),
            "^" + signature + @";v10;([0-9]{1,10});", RegexOptions.CultureInvariant);
        static ApiException Invalid() =>
            new("Office 编辑数据无效或与当前文稿格式不符。", 422, "OFFICE_INVALID_EDITOR");
        if (!header.Success || header.Length == file.Length) throw Invalid();
        var declared = long.Parse(header.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture);
        if (declared != 0 && declared != file.Length && declared != file.Length - header.Length) throw Invalid();
        file.Position = header.Length;
        using var binary = new BinaryReader(file);
        var count = binary.ReadByte();
        var indexEnd = header.Length + 1 + count * 5;
        if (indexEnd > file.Length) throw Invalid();
        long required = -1;
        var offsets = new List<long>();
        var requiredType = format.Kind == "word" ? 6 : 4; // Document or Worksheets in the pinned SDK.
        for (var i = 0; i < count; i++)
        {
            var type = binary.ReadByte();
            var offset = binary.ReadUInt32();
            if (offset < indexEnd || offset >= file.Length) throw Invalid();
            offsets.Add(offset);
            if (type != requiredType) continue;
            if (required != -1) throw Invalid();
            required = offset;
        }
        if (required < 0 || required + sizeof(uint) > file.Length) throw Invalid();
        file.Position = required;
        var dataLength = binary.ReadUInt32();
        var nextTable = offsets.Where(offset => offset > required).DefaultIfEmpty(file.Length).Min();
        if (dataLength == 0 || required + sizeof(uint) + dataLength > nextTable) throw Invalid();
    }

    public static bool VerifyDocument(string path, OfficeFormat format)
    {
        using var file = Read(path, FileShare.Read);
        if (file.Length > DocumentLimit)
            throw new ApiException("Office 文件超过实验大小限制。", 413, "OFFICE_FILE_LIMIT");
        if (format.Legacy)
        {
            Span<byte> header = stackalloc byte[8];
            Require(file.ReadAtLeast(header, header.Length, throwOnEndOfStream: false) == header.Length &&
                header.SequenceEqual(new byte[] { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 }),
                "旧版 Office 文件必须是标准 OLE 文档。", 422);
            return false;
        }
        try
        {
            using var zip = new ZipArchive(file, ZipArchiveMode.Read);
            var main = format.Kind == "word" ? "word/document.xml" : "xl/workbook.xml";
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
            return format.Kind == "word" && VerifyWordPictures(zip, zip.GetEntry(main)!);
        }
        catch (InvalidDataException)
        { throw new ApiException("Office 文件内容无效、已加密或超出实验范围。", 422, "OFFICE_INVALID_DOCUMENT"); }
    }

    static XmlReader ReadPart(Stream content, long characters) =>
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
                var external = string.Equals(reader.GetAttribute("TargetMode"), "External", StringComparison.OrdinalIgnoreCase);
                if (!external && PackageTarget(entry.FullName, target) != null) continue;
                if (external && (reader.GetAttribute("Type") ?? "").EndsWith("/hyperlink", StringComparison.Ordinal) &&
                    Uri.TryCreate(target, UriKind.Absolute, out var link) && link.Scheme is "https" or "http" or "mailto")
                    continue;
                throw new ApiException("Office 文件包含外部资源引用，当前无法离线打开或保存。", 422, "OFFICE_EXTERNAL_RESOURCE");
            }
        }
        catch (XmlException) { throw new InvalidDataException(); }
    }

    static bool VerifyWordPictures(ZipArchive archive, ZipArchiveEntry document)
    {
        const string drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
        const string relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        var embeds = new HashSet<string>(StringComparer.Ordinal);
        try
        {
            using (var content = document.Open())
            using (var reader = ReadPart(content, DocumentLimit))
            {
                while (reader.Read())
                    if (reader.NodeType == XmlNodeType.Element && reader.LocalName == "blip" && reader.NamespaceURI == drawing &&
                        reader.GetAttribute("embed", relationships) is { Length: > 0 } id)
                        embeds.Add(id);
            }
            if (embeds.Count == 0) return false;
            if (archive.GetEntry("word/_rels/document.xml.rels") is { } relations)
            {
                using var content = relations.Open();
                using var reader = ReadPart(content, 8 * 1024 * 1024);
                while (reader.Read())
                    if (reader.NodeType == XmlNodeType.Element && reader.LocalName == "Relationship" &&
                        reader.GetAttribute("Id") is { } id &&
                        (reader.GetAttribute("Type") ?? "").EndsWith("/image", StringComparison.Ordinal) &&
                        PackageTarget(relations.FullName, reader.GetAttribute("Target") ?? "") is { } target &&
                        archive.GetEntry(target) is { Length: > 0 })
                        embeds.Remove(id);
            }
        }
        catch (XmlException) { throw new InvalidDataException(); }
        if (embeds.Count > 0)
            throw new ApiException("Word 文件的嵌入图片引用不完整，已保留磁盘上的原文件。", 422, "OFFICE_MISSING_IMAGE");
        return true;
    }

    static string? PackageTarget(string relationship, string target)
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

    public static ApiException TargetExists() =>
        new("已存在同名 Office 文件，请选择其他文件名。", 409, "OFFICE_TARGET_EXISTS");

    public static ApiException DiskConflict() =>
        new("磁盘上的 Office 文件已变化，已阻止覆盖。请另存，或重开后核对。", 409, "OFFICE_DISK_CONFLICT");

    public static void RemoveDirectory(string path)
    {
        try { Directory.Delete(path, recursive: true); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }

    public static void RemoveFile(string path)
    {
        try { File.Delete(path); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { }
    }
}
