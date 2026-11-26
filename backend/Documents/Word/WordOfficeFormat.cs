using System.IO.Compression;
using System.Xml;
using Hive.Documents.Office;

namespace Hive.Documents.Word;

sealed class WordOfficeFormat(string extension) : OfficeFormat(extension)
{
    public override string Kind => "word";
    public override string ModernExtension => "docx";
    public override int ConvertCode => 65;
    protected override string MainPart => "word/document.xml";
    protected override string EditorSignature => "DOCY";
    protected override byte EditorContentTable => 6;

    protected override bool VerifyPackage(ZipArchive archive, ZipArchiveEntry document)
    {
        const string drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
        const string relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
        var embeds = new HashSet<string>(StringComparer.Ordinal);
        try
        {
            using (var content = document.Open())
            using (var reader = OfficePackage.ReadPart(content, OfficeStorage.DocumentLimit))
            {
                const string transitional = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
                const string strict = "http://purl.oclc.org/ooxml/wordprocessingml/main";
                if (reader.MoveToContent() != XmlNodeType.Element || reader.LocalName != "document" ||
                    reader.NamespaceURI is not (transitional or strict))
                    throw new InvalidDataException("无效的 Word 文档主体。");
                while (reader.Read())
                    if (reader.NodeType == XmlNodeType.Element && reader.LocalName == "blip" && reader.NamespaceURI == drawing &&
                        reader.GetAttribute("embed", relationships) is { Length: > 0 } id)
                        embeds.Add(id);
            }
            if (embeds.Count == 0) return false;
            if (archive.GetEntry("word/_rels/document.xml.rels") is { } relations)
            {
                using var content = relations.Open();
                using var reader = OfficePackage.ReadPart(content, 8 * 1024 * 1024);
                while (reader.Read())
                    if (reader.NodeType == XmlNodeType.Element && reader.LocalName == "Relationship" &&
                        reader.GetAttribute("Id") is { } id &&
                        (reader.GetAttribute("Type") ?? "").EndsWith("/image", StringComparison.Ordinal) &&
                        OfficePackage.PackageTarget(relations.FullName, reader.GetAttribute("Target") ?? "") is { } target &&
                        archive.GetEntry(target) is { Length: > 0 })
                        embeds.Remove(id);
            }
        }
        catch (XmlException) { throw new InvalidDataException(); }
        if (embeds.Count > 0)
            throw new ApiException("Word 文件的嵌入图片引用不完整，已保留磁盘上的原文件。", 422, "OFFICE_MISSING_IMAGE");
        return true;
    }
}
