using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Hive.Documents.Common;
using static Hive.J;

namespace Hive;

public sealed partial class Files : IDisposable
{
    // A folder contributes both an object and a children array to the response.
    internal static readonly JsonSerializerOptions TreeJsonOptions = new(Options) { MaxDepth = 32_768 };
    public string Root { get; }
    public string State { get; }
    readonly FileTimes fileTimes;
    readonly SemaphoreSlim gate = new(1);
    readonly FileSystemWatcher watcher;
    volatile bool active;
    volatile bool sourceCheckout;
    readonly object publication = new();
    long dirty = 1, scanned;
    JsonObject? cached;
    DateTime lastScan;
    public Files(string root, string state)
    {
        Root = root;
        State = state;
        fileTimes = new(state);
        watcher = new(root) { IncludeSubdirectories = true, NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName | NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.Security };
        watcher.Changed += (_, e) => OnChange(e.Name);
        watcher.Created += (_, e) => OnChange(e.Name);
        watcher.Deleted += (_, e) => OnChange(e.Name);
        watcher.Renamed += (_, e) => { OnChange(e.OldName); OnChange(e.Name); };
        watcher.Error += (_, _) => Invalidate();
    }
    public void Active(bool active)
    {
        lock (publication)
        {
            this.active = active;
            if (!active) cached = null;
            probes.Clear();
        }
        fileTimes.Active(active);
        try { watcher.EnableRaisingEvents = active; }
        catch (IOException) { }
        Invalidate();
    }
    public void Dispose() { watcher.Dispose(); gate.Dispose(); }
    public void Invalidate() => Interlocked.Increment(ref dirty);
    bool Ignored(string relative)
    {
        var lower = Posix(relative).ToLowerInvariant();
        if (lower.Split('/').Any(p => p.StartsWith('.') || p == "node_modules")) return true;
        return sourceCheckout && new[] { "delivery", "release", "dist", "performance/baselines" }.Any(p => lower == p || lower.StartsWith(p + "/", StringComparison.Ordinal));
    }
    void OnChange(string? relative)
    {
        if (relative == null || !Ignored(relative)) Invalidate();
    }
    public async Task<T> Transaction<T>(Func<Task<T>> work)
    {
        await gate.WaitAsync();
        try { return await work(); }
        catch { fileTimes.Clear(); throw; }
        finally { probes.Clear(); Invalidate(); gate.Release(); }
    }
    public async Task<JsonNode> Snapshot(bool force = false)
    {
        await gate.WaitAsync();
        try
        {
            var previous = cached;
            if (!force && previous != null && scanned == Interlocked.Read(ref dirty) && DateTime.UtcNow - lastScan < TimeSpan.FromSeconds(60)) return previous.DeepClone();
            var stamp = Interlocked.Read(ref dirty);
            var times = await fileTimes.Read();
            var timesChanged = false;
            var count = 0;
            long chars = 0;
            var unreadable = new List<string>();
            sourceCheckout = await SourceCheckout();
            var compare = CultureInfo.GetCultureInfo("zh-CN").CompareInfo;
            JsonArray Scan(string dir, string prefix)
            {
                var items = new List<JsonNode>();
                foreach (var p in Directory.EnumerateFileSystemEntries(dir))
                {
                    var name = Path.GetFileName(p); var relative = prefix + name;
                    if (Ignored(relative)) continue;
                    try
                    {
                        var attrs = File.GetAttributes(p);
                        if ((attrs & FileAttributes.ReparsePoint) != 0) continue;
                        var directory = (attrs & FileAttributes.Directory) != 0;
                        if (!directory && !RepositoryDocumentPaths.Browsable(name)) continue;
                        var createdAt = Observe(times, relative, p, null, out var changed);
                        timesChanged |= changed;
                        var item = N(new { name, path = relative, type = directory ? "folder" : "file", modifiedAt = FileSystemIdentity.UnixMilliseconds(File.GetLastWriteTimeUtc(p).Ticks - DateTime.UnixEpoch.Ticks), createdAt });
                        if (directory) item["children"] = Scan(p, relative + "/");
                        items.Add(item);
                        count++;
                        chars += relative.Length + name.Length;
                    }
                    catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { }
                    catch (UnauthorizedAccessException)
                    {
                        unreadable.Add(relative);
                        chars += relative.Length;
                    }
                }
                items.Sort((a, b) =>
                {
                    if (a.S("type") != b.S("type")) return a.S("type") == "folder" ? -1 : 1;
                    var c = compare.Compare(a.S("name"), b.S("name"), CompareOptions.None);
                    return c == 0 ? string.CompareOrdinal(a.S("name"), b.S("name")) : c;
                });
                return new JsonArray(items.ToArray());
            }
            var entries = Scan(Root, "");
            if (timesChanged) await fileTimes.Save(times);
            using var fingerprint = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            void Walk(JsonArray items)
            {
                foreach (var item in items.OfType<JsonObject>())
                {
                    var tuple = Array([item["path"], item["type"], item["modifiedAt"], item["createdAt"]]);
                    fingerprint.AppendData(Encoding.UTF8.GetBytes(tuple.ToJsonString(Options) + "\n"));
                    if (item["children"] is JsonArray children) Walk(children);
                }
            }
            Walk(entries);
            unreadable.Sort(StringComparer.Ordinal);
            foreach (var path in unreadable) fingerprint.AppendData(Encoding.UTF8.GetBytes(N(path).ToJsonString(Options) + "\n"));
            var result = new JsonObject { ["entries"] = entries, ["treeVersion"] = Convert.ToHexStringLower(fingerprint.GetHashAndReset()) };
            if (unreadable.Count > 0) result["warnings"] = N(unreadable.Select(path => new { path, message = "无法读取此项，请检查访问权限。" }));
            bool retained;
            lock (publication)
            {
                retained = active && count + unreadable.Count <= 25000 && chars <= 4_000_000;
                cached = retained ? result : null;
            }
            scanned = stamp;
            lastScan = DateTime.UtcNow;
            return retained ? result.DeepClone() : result;
        }
        catch { fileTimes.Clear(); Invalidate(); throw; }
        finally { gate.Release(); }
    }
    public async Task<JsonArray> Flat(bool fresh = true)
    {
        var result = new JsonArray();
        void Walk(JsonArray entries) { foreach (var item in entries) { if (item.S("type") == "file") result.Add(item.Copy()); else Walk(item.A("children")); } }
        Walk((await Snapshot(fresh)).A("entries")); return result;
    }
    async Task<bool> SourceCheckout()
    {
        var manifest = Path.Combine(Root, "package.json");
        try
        {
            if (!File.Exists(manifest) || (File.GetAttributes(manifest) & FileAttributes.ReparsePoint) != 0 ||
                new FileInfo(manifest).Length > 64000) return false;
            var value = JsonNode.Parse(await File.ReadAllBytesAsync(manifest));
            return value.S("name") == "hive-writing-prototype" && value.S("main") == "desktop/main.mjs" &&
                new[] { "server/files.mjs", "desktop/main.mjs" }.All(relative =>
                {
                    var target = Path.Combine(Root, relative);
                    return File.Exists(target) && (File.GetAttributes(target) & FileAttributes.ReparsePoint) == 0;
                });
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException) { return false; }
    }
    public static double Observe(JsonObject records, string relative, string target, double? created = null) =>
        Observe(records, relative, target, created, out _);
    static double Observe(JsonObject records, string relative, string target, double? created, out bool changed)
    {
        var (dev, ino, birth) = FileSystemIdentity.Stat(target);
        var previous = records[relative] as JsonObject;
        static double? Number(JsonNode? n) => n is JsonValue v && double.TryParse(v.ToJsonString(Options), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) && double.IsFinite(d) ? d : null;
        var priorBirth = Number(previous?["birthtimeMs"]);
        var matching = priorBirth is double recorded && Math.Abs(recorded - birth) < 0.0005 &&
            (ino == 0 || Number(previous?["ino"]) == (double)ino && Number(previous?["dev"]) == dev);
        if (created == null && matching && Number(previous?["createdAt"]) is double recordedCreated)
        {
            changed = false;
            return recordedCreated;
        }
        changed = true;
        var value = created ?? birth;
        records[relative] = N(new { dev, ino, birthtimeMs = birth, createdAt = value });
        return value;
    }
}
