using System.Xml.Linq;
using Hive.Documents.Preview;
using static Hive.J;

namespace Hive.Documents.Word;

static class WordLocalEdit
{
    public static bool SingleLine(string value) => value.IndexOfAny(['\n', '\r', '\t']) < 0;

    public static bool IsProtected(OpenXmlPackage package)
    {
        var settings = package.PartOfType(package.MainPart, "settings");
        var root = settings == null ? null : package.RequiredXml(settings, "settings");
        return root.Child("writeProtection") != null || root.Child("documentProtection") is { } protection &&
            protection.Attr("enforcement") is not (null or "0" or "off" or "false");
    }

    public static XElement? PlainText(XElement? paragraph)
    {
        if (paragraph == null) return null;
        var ns = paragraph.Name.Namespace;
        var children = paragraph.Elements().Take(3).ToArray();
        var run = children switch
        {
            [var item] => item,
            [var properties, var item] when properties.Name == ns + "pPr" => item,
            _ => null,
        };
        if (run?.Name != ns + "r") return null;
        var contents = run.Elements().Take(3).ToArray();
        var text = contents switch
        {
            [var item] => item,
            [var properties, var item] when properties.Name == ns + "rPr" => item,
            _ => null,
        };
        return text?.Name == ns + "t" && !text.HasElements ? text : null;
    }

    public static OfficePartEdit Apply(OpenXmlPackage package, OfficeEditRequest edit)
    {
        Require(edit.Paragraph is >= 0 && edit.Sheet == null && edit.Address == null, "Word 段落编辑目标无效。");
        Require(!IsProtected(package), "这个 Word 文件启用了编辑保护。", 409);
        Require(SingleLine(edit.Value),
            "请输入单段文字，换行和制表符留待完整编辑支持。");
        var document = package.DocumentForEdit(package.MainPart, "document");
        var root = document.Root!;
        var body = root.Element(root.Name.Namespace + "body");
        var paragraph = body?.Elements(root.Name.Namespace + "p").ElementAtOrDefault(edit.Paragraph.Value);
        var text = PlainText(paragraph);
        Require(text != null, "这个段落含有多段格式或其他对象，目前只能预览。", 409);
        OfficePartEdit.ReplaceText(text, edit.Value);
        text.SetAttributeValue(XNamespace.Xml + "space", "preserve");
        return new(package.MainPart, document);
    }
}
