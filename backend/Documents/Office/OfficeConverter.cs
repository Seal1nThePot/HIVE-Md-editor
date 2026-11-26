using System.ComponentModel;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Xml.Linq;
using static Hive.J;

namespace Hive.Documents.Office;

sealed class OfficeConverter(string? root)
{
    const int EditorBinaryFormat = 8192;
    const int WindowsWorkingPathLimit = 180;
    static readonly TimeSpan Deadline = TimeSpan.FromSeconds(45);
    readonly SemaphoreSlim slots = new(2);
    string Executable => Path.Combine(root!, "converter", "x2t.exe");
    string FontRoot => Path.Combine(root!, "converter-fonts");
    string ThemeRoot => Path.Combine(root!, "web", "sdkjs", "slide", "themes");

    public bool Available => root != null && File.Exists(Executable);

    public async Task Run(string source, string output, int? from, int? to, string working, CancellationToken cancel)
    {
        if (!Available) throw new ApiException("本地 Office 编辑引擎不可用。", 503, "OFFICE_ENGINE_UNAVAILABLE");
        OfficeStorage.ValidateUnder(root!, Executable);
        if (Directory.Exists(FontRoot)) OfficeStorage.ValidateUnder(root!, FontRoot);
        if (Directory.Exists(ThemeRoot)) OfficeStorage.ValidateUnder(root!, ThemeRoot);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(Deadline);
        // x2t adds its own unpacked-document directories below this one.
        var job = Path.Combine(Path.GetDirectoryName(working)!, "convert-" + RandomNumberGenerator.GetHexString(12, lowercase: true));
        if (OperatingSystem.IsWindows() && job.Length > WindowsWorkingPathLimit)
            throw new ApiException("Office 临时目录路径过长，无法安全解包文档。", 422, "OFFICE_WORK_PATH_TOO_LONG");
        var entered = false;
        try
        {
            await slots.WaitAsync(deadline.Token);
            entered = true;
            Directory.CreateDirectory(job);
            var config = Path.Combine(job, "task.xml");
            var allFonts = Path.Combine(FontRoot, "AllFonts.js");
            if (File.Exists(allFonts)) OfficeStorage.ValidateUnder(root!, allFonts);
            var xml = new XDocument(new XElement("TaskQueueDataConvert",
                new XElement("m_sKey", "hive_office"),
                new XElement("m_sFileFrom", source),
                from is int inputFormat ? new XElement("m_nFormatFrom", inputFormat) : null,
                new XElement("m_sFileTo", output),
                new XElement("m_nFormatTo", to ?? EditorBinaryFormat),
                new XElement("m_sTitle", Path.GetFileName(output)),
                new XElement("m_bFromChanges", false),
                new XElement("m_sTempDir", job),
                Directory.Exists(FontRoot) ? new XElement("m_sFontDir", FontRoot) : null,
                File.Exists(allFonts) ? new XElement("m_sAllFontsPath", allFonts) : null,
                Directory.Exists(ThemeRoot) ? new XElement("m_sThemeDir", ThemeRoot) : null,
                new XElement("m_sJsonParams", "{}"),
                new XElement("options",
                    new XElement("allowNetworkRequest", false),
                    new XElement("allowPrivateIP", false))));
            await File.WriteAllTextAsync(config, xml.ToString(), new UTF8Encoding(false), deadline.Token);
            var start = new ProcessStartInfo(Executable)
            {
                WorkingDirectory = Path.GetDirectoryName(Executable)!,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true
            };
            start.ArgumentList.Add(config);
            start.Environment["TEMP"] = job;
            start.Environment["TMP"] = job;
            start.Environment.Remove("HIVE_API_KEY");
            deadline.Token.ThrowIfCancellationRequested();
            using var process = Start(start);
            var stdout = process.StandardOutput.BaseStream.CopyToAsync(Stream.Null, deadline.Token);
            var stderr = process.StandardError.BaseStream.CopyToAsync(Stream.Null, deadline.Token);
            try
            {
                await process.WaitForExitAsync(deadline.Token);
                await Task.WhenAll(stdout, stderr).WaitAsync(deadline.Token);
            }
            catch
            {
                try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
                catch (Exception e) when (e is InvalidOperationException or Win32Exception) { }
                try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(2)); }
                catch (TimeoutException) { }
                try { await Task.WhenAll(stdout, stderr).WaitAsync(TimeSpan.FromSeconds(1)); }
                catch (Exception e) when (e is TimeoutException or OperationCanceledException or IOException) { }
                throw;
            }
            if (process.ExitCode != 0 || !File.Exists(output) || new FileInfo(output).Length == 0)
                throw new ApiException($"Office 文件转换失败（x2t：{process.ExitCode}）。", 422, "OFFICE_CONVERSION_FAILED");
            OfficeStorage.ValidateUnder(working, output);
        }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
        {
            throw new ApiException("Office 文件转换超时。", 504, "OFFICE_CONVERSION_TIMEOUT");
        }
        finally
        {
            if (entered) slots.Release();
            OfficeStorage.RemoveDirectory(job);
        }
    }

    public Task Export(string editor, string output, int format, string working, CancellationToken cancel) =>
        Run(editor, output, EditorBinaryFormat, format, working, cancel);

    static Process Start(ProcessStartInfo info)
    {
        try { return Process.Start(info) ?? throw new InvalidOperationException(); }
        catch (Exception e) when (e is Win32Exception or InvalidOperationException)
        { throw new ApiException("无法启动本地 Office 转换器。", 503, "OFFICE_ENGINE_UNAVAILABLE"); }
    }
}
