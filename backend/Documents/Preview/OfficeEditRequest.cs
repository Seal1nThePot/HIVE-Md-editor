using System.IO.Compression;
using System.Text.Json.Nodes;
using System.Xml;
using System.Xml.Linq;
using static Hive.J;

namespace Hive.Documents.Preview;

sealed record OfficeEditRequest(int Revision, int? Paragraph, string? Sheet, string? Address, string Value)
{
    public static OfficeEditRequest Read(JsonNode body)
    {
        Require(body is JsonObject fields && fields.All(field => field.Key is "revision" or "paragraph" or "sheet" or "address" or "value"),
            "Office 编辑参数无效。");
        var revision = body["revision"];
        var paragraph = body["paragraph"];
        var sheet = body["sheet"];
        var address = body["address"];
        var value = body["value"];
        Require(revision.IsInt() && (paragraph == null || paragraph.IsInt()) && (sheet == null || sheet.IsString()) &&
            (address == null || address.IsString()) && value.IsString(), "Office 编辑参数无效。");
        var text = value.Str();
        Require(text.Length <= 32767, "单个 Office 编辑内容最多 32,767 字符。", 413);
        try { XmlConvert.VerifyXmlChars(text); }
        catch (XmlException) { throw new ApiException("编辑内容包含 Office 无法保存的字符。"); }
        return new(body.I("revision"), paragraph == null ? null : body.I("paragraph"), sheet?.Str(), address?.Str(), text);
    }
}

sealed record OfficePartEdit(string Path, XDocument Document)
{
    public static void ReplaceText(XElement element, string value)
    {
        foreach (var text in element.Nodes().OfType<XText>().ToArray()) text.Remove();
        element.AddFirst(new XText(value));
    }

    public static void Write(string path, IReadOnlyList<OfficePartEdit> changes)
    {
        using var file = new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
        using (var archive = new ZipArchive(file, ZipArchiveMode.Update, leaveOpen: true))
        {
            foreach (var change in changes)
            {
                var prior = archive.GetEntry(change.Path);
                Require(prior != null, "要修改的 Office 部件不存在。", 422);
                var timestamp = prior.LastWriteTime;
                var attributes = prior.ExternalAttributes;
                prior.Delete();
                var replacement = archive.CreateEntry(change.Path, CompressionLevel.Optimal);
                replacement.LastWriteTime = timestamp;
                replacement.ExternalAttributes = attributes;
                using var stream = replacement.Open();
                using var writer = XmlWriter.Create(stream, new XmlWriterSettings { NewLineHandling = NewLineHandling.Entitize });
                change.Document.Save(writer);
            }
        }
        file.Flush(flushToDisk: true);
    }
}
