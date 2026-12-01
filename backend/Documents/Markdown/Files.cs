using System.Text;
using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using System.Security.Cryptography;
using Hive.Documents.Common;
using static Hive.J;

namespace Hive;

public sealed partial class Files
{
    public const int MaxBytes = 2_000_000;
    sealed record ProbeResult(long Length, DateTime Modified, DateTime Creation, DateTime Checked, long Generation, string Hash);
    readonly ConcurrentDictionary<string, ProbeResult> probes = new(StringComparer.Ordinal);

    public string Resolve(string relative, bool directory = false)
    {
        RepositoryDocumentPaths.ValidateRelative(relative);
        Require(directory || relative.EndsWith(".md", StringComparison.OrdinalIgnoreCase), "原型只处理 .md 文件。");
        return RepositoryDocumentPaths.ResolveValidated(Root, relative);
    }
    public static async Task<JsonNode> ReadDocument(string relative, string target, string? known = null)
    {
        var raw = await ReadRaw(target);
        var hash = Hash(raw);
        if (known == hash) return N(new { path = relative, hash, unchanged = true });
        return N(new { path = relative, text = Normalize(raw), hash, eol = raw.Contains("\r\n") ? "CRLF" : "LF", bom = raw.StartsWith('\uFEFF') });
    }
    public Task<JsonNode> Read(string relative, string? known = null) => ReadDocument(relative, Resolve(relative), known);

    public async Task<JsonNode> Probe(string relative, string known)
    {
        var path = Resolve(relative);
        var info = new FileInfo(path);
        var length = info.Length;
        var modified = info.LastWriteTimeUtc;
        var creation = info.CreationTimeUtc;
        var stamp = Interlocked.Read(ref dirty);
        if (probes.TryGetValue(relative, out var prior) && prior.Hash == known && prior.Length == length &&
            prior.Modified == modified && prior.Creation == creation && prior.Generation == stamp &&
            DateTime.UtcNow - prior.Checked < TimeSpan.FromSeconds(30) && Interlocked.Read(ref dirty) == stamp)
            return N(new { path = relative, hash = prior.Hash, unchanged = true });
        var result = await ReadDocument(relative, path, known);
        info.Refresh();
        if (Interlocked.Read(ref dirty) == stamp && info.Exists && info.Length == length && info.LastWriteTimeUtc == modified && info.CreationTimeUtc == creation)
        {
            lock (publication)
            {
                if (active && Interlocked.Read(ref dirty) == stamp)
                {
                    if (probes.Count >= 100) probes.Clear();
                    probes[relative] = new(length, modified, creation, DateTime.UtcNow, stamp, result.S("hash"));
                }
            }
        }
        return result;
    }

    static async Task<string> ReadRaw(string target)
    {
        await using var file = new FileStream(target, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536, FileOptions.Asynchronous);
        Require(file.Length <= MaxBytes, "原型支持 2 MB 以内的 Markdown 文件。");
        using var bytes = new MemoryStream((int)file.Length);
        var buffer = new byte[65536];
        while (await file.ReadAsync(buffer) is var length && length > 0)
        {
            Require(bytes.Length + length <= MaxBytes, "原型支持 2 MB 以内的 Markdown 文件。");
            bytes.Write(buffer, 0, length);
        }
        return Encoding.UTF8.GetString(bytes.GetBuffer(), 0, (int)bytes.Length);
    }
    static async Task<string?> ReadPresent(string path)
    {
        try { return await ReadRaw(path); }
        catch (FileNotFoundException) { return null; }
        catch (DirectoryNotFoundException) { return null; }
    }
    public async Task<JsonNode> Save(JsonNode b)
    {
        var relative = b.S("path");
        var target = Resolve(relative);
        return await Transaction(() => SaveDocument(b, relative, target, fileTimes, () => Resolve(relative)));
    }
    internal static async Task<JsonNode> SaveDocument(JsonNode b, string relative, string target, FileTimes? records, Action checkPath)
    {
        Require(b["text"].IsString() && Encoding.UTF8.GetByteCount(b.S("text")) <= MaxBytes, "文件内容无效或超过 2 MB。");
        checkPath();
        var old = await ReadPresent(target);
        Require(old == null ? b["baseline"] == null : Hash(old) == b.S("baseline"), "磁盘文件已变化，已阻止覆盖。请另存，或重新打开后核对。", 409);
        var times = records == null ? null : await records.Read();
        var created = old != null && times != null ? Observe(times, relative, target) : (double?)null;
        var raw = (b.B("bom") ? "\uFEFF" : "") + (b.S("eol") == "CRLF" ? System.Text.RegularExpressions.Regex.Replace(b.S("text"), "\\r?\\n", "\r\n") : b.S("text"));
        var bytes = Encoding.UTF8.GetBytes(raw);
        Directory.CreateDirectory(Path.GetDirectoryName(target)!);
        var temp = Path.Combine(Path.GetDirectoryName(target)!, "." + Path.GetFileName(target) + "." + Id() + ".tmp");
        try
        {
            await using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                await stream.WriteAsync(bytes);
                stream.Flush(true);
            }
            checkPath();
            Require(await ReadPresent(target) == old, "保存期间磁盘文件发生变化，已阻止覆盖。", 409);
            if (old == null) FileSystemIdentity.Link(temp, target);
            else File.Move(temp, target, true);
        }
        finally { File.Delete(temp); }
        var result = N(new { path = relative, hash = Hash(bytes) });
        if (times != null && records != null)
        {
            try { Observe(times, relative, target, created); await records.Save(times); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or ApiException)
            {
                records.Clear();
                result["warning"] = "正文已保存，但未能更新文件时间记录。";
            }
        }
        return result;
    }
    public Task<JsonNode> Rename(JsonNode b, Metadata metadata) => Transaction(async () =>
    {
        var from = b.S("from");
        var to = b.S("to");
        var source = Resolve(from);
        var dest = Resolve(to);
        var original = await ReadRaw(source);
        Require(Hash(original) == b.S("baseline"), "磁盘文件已变化，请重新打开后整理。", 409);
        Directory.CreateDirectory(Path.GetDirectoryName(dest)!);
        Resolve(from);
        Resolve(to);
        Require(await ReadRaw(source) == original, "磁盘文件已变化，请重新打开后整理。", 409);
        FileSystemIdentity.Link(source, dest);
        var deletedSource = false;
        try
        {
            Require(await ReadRaw(source) == original, "磁盘文件已变化，请重新打开后整理。", 409);
            File.Delete(source);
            deletedSource = true;
            await metadata.Remap(Posix(from), Posix(to));
        }
        catch
        {
            if (deletedSource) FileSystemIdentity.Link(dest, source);
            File.Delete(dest);
            throw;
        }
        return await Read(to);
    });

}
