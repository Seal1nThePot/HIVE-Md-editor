using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using static Hive.J;
using static Hive.Documents.Office.OfficeStorage;

namespace Hive.Documents.Office;

abstract class OfficeFormat(string extension)
{
    public string Extension { get; } = extension;
    public bool Legacy => Extension != ModernExtension;
    public abstract string Kind { get; }
    public abstract string ModernExtension { get; }
    public abstract int ConvertCode { get; }
    protected abstract string MainPart { get; }
    protected abstract string EditorSignature { get; }
    protected abstract byte EditorContentTable { get; }

    // The return value tells the opening pipeline to expect extracted media.
    protected abstract bool VerifyPackage(ZipArchive archive, ZipArchiveEntry document);

    public void VerifyEditor(string path)
    {
        using var file = File.OpenRead(path);
        if (file.Length > EditorLimit)
            throw new ApiException("Office 编辑数据超过实验大小限制。", 413, "OFFICE_FILE_LIMIT");
        Span<byte> prefix = stackalloc byte[32];
        var length = file.ReadAtLeast(prefix, prefix.Length, throwOnEndOfStream: false);
        var header = Regex.Match(Encoding.ASCII.GetString(prefix[..length]),
            "^" + EditorSignature + @";v10;([0-9]{1,10});", RegexOptions.CultureInvariant);
        static ApiException Invalid() =>
            new("Office 编辑数据无效或与当前文稿格式不符。", 422, "OFFICE_INVALID_EDITOR");
        if (!header.Success || header.Length == file.Length) throw Invalid();
        var declared = long.Parse(header.Groups[1].Value, System.Globalization.CultureInfo.InvariantCulture);
        if (declared != 0 && declared != file.Length && declared != file.Length - header.Length) throw Invalid();
        file.Position = header.Length;
        using var binary = new BinaryReader(file);
        var count = binary.ReadByte();
        var indexEnd = header.Length + 1 + count * 5;
        if (indexEnd > file.Length) throw Invalid();
        long required = -1;
        var offsets = new List<long>();
        for (var i = 0; i < count; i++)
        {
            var type = binary.ReadByte();
            var offset = binary.ReadUInt32();
            if (offset < indexEnd || offset >= file.Length) throw Invalid();
            offsets.Add(offset);
            if (type != EditorContentTable) continue;
            if (required != -1) throw Invalid();
            required = offset;
        }
        if (required < 0 || required + sizeof(uint) > file.Length) throw Invalid();
        file.Position = required;
        var dataLength = binary.ReadUInt32();
        var nextTable = offsets.Where(offset => offset > required).DefaultIfEmpty(file.Length).Min();
        if (dataLength == 0 || required + sizeof(uint) + dataLength > nextTable) throw Invalid();
    }

    public bool VerifyDocument(string path)
    {
        using var file = File.OpenRead(path);
        if (file.Length > DocumentLimit)
            throw new ApiException("Office 文件超过实验大小限制。", 413, "OFFICE_FILE_LIMIT");
        if (Legacy)
        {
            Span<byte> header = stackalloc byte[8];
            Require(file.ReadAtLeast(header, header.Length, throwOnEndOfStream: false) == header.Length &&
                header.SequenceEqual(new byte[] { 0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1 }),
                "旧版 Office 文件必须是标准 OLE 文档。", 422);
            return false;
        }
        return OfficePackage.Verify(file, MainPart, VerifyPackage);
    }
}
