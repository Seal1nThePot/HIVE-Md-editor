using System.Security.Cryptography;
using System.Text.RegularExpressions;
using static Hive.J;

namespace Hive.Documents.Office;

static class OfficeStorage
{
    public const int DocumentLimit = 64 * 1024 * 1024;
    public const int EditorLimit = 128 * 1024 * 1024;
    public const int MediaLimit = 12 * 1024 * 1024;
    public const int MediaTotalLimit = 128 * 1024 * 1024;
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
