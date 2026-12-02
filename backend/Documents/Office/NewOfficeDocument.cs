using System.IO.Compression;
using System.Xml.Linq;
using static Hive.J;

namespace Hive.Documents.Office;

static class NewOfficeDocument
{
    static readonly XNamespace Types = "http://schemas.openxmlformats.org/package/2006/content-types";
    static readonly XNamespace Relationships = "http://schemas.openxmlformats.org/package/2006/relationships";
    static readonly XNamespace Office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    static readonly XNamespace Word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    static readonly XNamespace Excel = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const string MimePrefix = "application/vnd.openxmlformats-officedocument.";

    public static void Create(string target, string format)
    {
        var temp = Path.Combine(Path.GetDirectoryName(target)!, "." + Id() + ".tmp");
        try
        {
            using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                using (var archive = new ZipArchive(output, ZipArchiveMode.Create, leaveOpen: true))
                {
                    var contentTypes = new XElement(Types + "Types",
                        new XElement(Types + "Default", new XAttribute("Extension", "rels"),
                            new XAttribute("ContentType", "application/vnd.openxmlformats-package.relationships+xml")),
                        new XElement(Types + "Default", new XAttribute("Extension", "xml"), new XAttribute("ContentType", "application/xml")));
                    if (format == "docx") WriteWord(archive, contentTypes);
                    else WriteExcel(archive, contentTypes);
                    WriteXml(archive, "[Content_Types].xml", contentTypes);
                }
                output.Flush(flushToDisk: true);
            }
            try { File.Move(temp, target); }
            catch (IOException) when (Exists(target)) { throw new ApiException("同名文件已存在，已阻止覆盖。", 409); }
        }
        finally { File.Delete(temp); }
    }

    static void WriteWord(ZipArchive archive, XElement types)
    {
        const string document = "word/document.xml";
        AddType(types, document, "wordprocessingml.document.main");
        WriteRelationship(archive, "_rels/.rels", "officeDocument", document);
        WriteXml(archive, document, new XElement(Word + "document", new XAttribute(XNamespace.Xmlns + "w", Word.NamespaceName),
            new XElement(Word + "body", new XElement(Word + "p", new XElement(Word + "r", new XElement(Word + "t"))))));
    }

    static void WriteExcel(ZipArchive archive, XElement types)
    {
        const string workbook = "xl/workbook.xml";
        const string worksheet = "worksheets/sheet1.xml";
        AddType(types, workbook, "spreadsheetml.sheet.main");
        AddType(types, "xl/" + worksheet, "spreadsheetml.worksheet");
        WriteRelationship(archive, "_rels/.rels", "officeDocument", workbook);
        WriteRelationship(archive, "xl/_rels/workbook.xml.rels", "worksheet", worksheet);
        WriteXml(archive, workbook, new XElement(Excel + "workbook", new XAttribute(XNamespace.Xmlns + "r", Office.NamespaceName),
            new XElement(Excel + "sheets", new XElement(Excel + "sheet", new XAttribute("name", "工作表1"),
                new XAttribute("sheetId", 1), new XAttribute(Office + "id", "rId1")))));
        WriteXml(archive, "xl/" + worksheet, new XElement(Excel + "worksheet", new XElement(Excel + "sheetData")));
    }

    static void AddType(XElement types, string path, string mime) => types.Add(new XElement(Types + "Override",
        new XAttribute("PartName", "/" + path), new XAttribute("ContentType", MimePrefix + mime + "+xml")));

    static void WriteRelationship(ZipArchive archive, string path, string type, string target) => WriteXml(archive, path,
        new XElement(Relationships + "Relationships", new XElement(Relationships + "Relationship", new XAttribute("Id", "rId1"),
            new XAttribute("Type", Office.NamespaceName + "/" + type), new XAttribute("Target", target))));

    static void WriteXml(ZipArchive archive, string path, XElement root)
    {
        using var stream = archive.CreateEntry(path).Open();
        new XDocument(root).Save(stream, SaveOptions.DisableFormatting);
    }
}
