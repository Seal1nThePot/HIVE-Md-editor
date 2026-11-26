using System.Globalization;
using System.Security.Cryptography;
using static Hive.J;
using static Hive.Documents.Office.OfficeStorage;

namespace Hive.Documents.Office;

sealed class OfficeBackups(string root)
{
    const int PerFileLimit = 2;
    const int TotalLimit = 24;
    const string Suffix = ".snapshot";

    // The manifest and original appear together before the source can be replaced.
    public async Task<string> Capture(string target, Stream disk, string expectedHash,
        (uint Device, ulong Index, double Birth) identity, CancellationToken cancel)
    {
        var key = Hash(OperatingSystem.IsWindows() ? target.ToUpperInvariant() : target);
        var timestamp = DateTimeOffset.UtcNow;
        var tag = timestamp.ToString("yyyyMMddHHmmssfffffff", CultureInfo.InvariantCulture) + "-" + key + "-" + Guid.NewGuid().ToString("N");
        var staging = Path.Combine(root, tag + ".tmp");
        var final = Path.Combine(root, tag + Suffix);
        try
        {
            Directory.CreateDirectory(root);
            CheckCanonical(root);
            Directory.CreateDirectory(staging);
            var original = "original" + Path.GetExtension(target);
            using (var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256))
            {
                await using var output = new FileStream(Path.Combine(staging, original),
                    FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, FileOptions.Asynchronous);
                await CopyBounded(disk, output, DocumentLimit, cancel, hash);
                if (Convert.ToHexStringLower(hash.GetHashAndReset()) != expectedHash) throw DiskConflict();
                await output.FlushAsync(cancel);
                output.Flush(flushToDisk: true);
            }
            await Write(Path.Combine(staging, "snapshot.json"), N(new
            {
                target, original, sha256 = expectedHash, timestamp,
                identity = new { device = identity.Device, index = identity.Index.ToString(CultureInfo.InvariantCulture), birth = identity.Birth }
            }));
            cancel.ThrowIfCancellationRequested();
            Directory.Move(staging, final);
            return final;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new ApiException("Office 原稿快照无法保存，已保留磁盘上的当前文件。", 409, "OFFICE_SNAPSHOT_FAILED");
        }
        finally { RemoveDirectory(staging); }
    }

    public void Retain(string current)
    {
        var key = Path.GetFileName(current).Split('-')[1];
        try
        {
            CheckCanonical(root);
            var previous = Directory.EnumerateDirectories(root, "*" + Suffix)
                .Where(path => !SamePath(current, path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0)
                .OrderDescending(StringComparer.Ordinal).ToArray();
            var sameFile = 1;
            var total = 1;
            foreach (var snapshot in previous)
            {
                var parts = Path.GetFileName(snapshot).Split('-');
                if (parts.Length != 3 || parts[0].Length != 21 || parts[1].Length != 64 || parts[2].Length != 32 + Suffix.Length)
                    continue;
                if (total >= TotalLimit || (parts[1] == key && sameFile >= PerFileLimit))
                {
                    RemoveDirectory(snapshot);
                    continue;
                }
                total++;
                if (parts[1] == key) sameFile++;
            }
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ApiException) { }
    }
}
