using Hive.Documents.Excel;
using Hive.Documents.Word;

namespace Hive.Documents.Office;

static class OfficeFormats
{
    static readonly Dictionary<string, OfficeFormat> Registered = new(StringComparer.OrdinalIgnoreCase)
    {
        [".docx"] = new WordOfficeFormat("docx"),
        [".doc"] = new WordOfficeFormat("doc"),
        [".xlsx"] = new ExcelOfficeFormat("xlsx"),
        [".xls"] = new ExcelOfficeFormat("xls")
    };

    public static bool Supports(string path) => Registered.ContainsKey(Path.GetExtension(path));

    public static OfficeFormat For(string path) =>
        Registered.TryGetValue(Path.GetExtension(path), out var format) ? format :
        throw new ApiException("请选择 .docx、.xlsx、.doc 或 .xls 文件。", 400, "OFFICE_FORMAT_UNSUPPORTED");
}
