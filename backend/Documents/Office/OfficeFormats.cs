namespace Hive.Documents.Office;

static class OfficeFormats
{
    public static bool Supports(string path) => Path.GetExtension(path).ToLowerInvariant() is ".docx" or ".xlsx" or ".doc" or ".xls";
}
