using System.IO.Compression;
using System.Xml;
using Hive.Documents.Office;

namespace Hive.Documents.Excel;

sealed class ExcelOfficeFormat(string extension) : OfficeFormat(extension)
{
    public override string Kind => "cell";
    public override string ModernExtension => "xlsx";
    public override int ConvertCode => 257;
    protected override string MainPart => "xl/workbook.xml";
    protected override string EditorSignature => "XLSY";
    protected override byte EditorContentTable => 4;

    protected override bool VerifyPackage(ZipArchive archive, ZipArchiveEntry document)
    {
        using var content = document.Open();
        using var reader = OfficePackage.ReadPart(content, OfficeStorage.DocumentLimit);
        const string transitional = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
        const string strict = "http://purl.oclc.org/ooxml/spreadsheetml/main";
        if (reader.MoveToContent() != XmlNodeType.Element || reader.LocalName != "workbook" ||
            reader.NamespaceURI is not (transitional or strict))
            throw new InvalidDataException("无效的 Excel 工作簿主体。");
        var workbookNamespace = reader.NamespaceURI;
        var sheetListDepth = -1;
        var hasSheet = false;
        while (reader.Read())
        {
            if (reader.NamespaceURI != workbookNamespace) continue;
            if (reader.NodeType == XmlNodeType.Element && reader.Depth == 1 && reader.LocalName == "sheets" && !reader.IsEmptyElement)
                sheetListDepth = reader.Depth;
            if (reader.NodeType == XmlNodeType.EndElement && reader.Depth == sheetListDepth)
                sheetListDepth = -1;
            if (reader.NodeType == XmlNodeType.Element && sheetListDepth >= 0 &&
                reader.Depth == sheetListDepth + 1 && reader.LocalName == "sheet")
                hasSheet = true;
        }
        if (!hasSheet) throw new InvalidDataException("Excel 工作簿缺少工作表。");
        return false;
    }
}
