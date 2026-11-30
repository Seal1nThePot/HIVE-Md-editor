using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using static Hive.Documents.Office.OfficeStorage;
using static Hive.J;

namespace Hive.Documents.Excel;

sealed record ExcelDailyRequest(int Generation, Guid ActionId, string Kind, string? SheetId, JsonElement Args, string PayloadHash)
{
    public static ExcelDailyRequest Read(JsonNode body)
    {
        Require(body is JsonObject fields && fields.All(field => field.Key is "generation" or "actionId" or "kind" or "sheetId" or "args"),
            "Excel 编辑参数无效。");
        var sheet = body["sheetId"];
        var validId = Guid.TryParseExact(body.S("actionId"), "D", out var actionId) && actionId != Guid.Empty;
        Require(validId && body["generation"].IsInt() && body.I("generation") >= 0 && body["kind"].IsString() &&
            body.S("kind").Length is > 0 and <= 32 && (sheet == null || sheet.IsString()) && (body["args"] is null or JsonObject),
            "Excel 编辑参数无效。");
        return new(body.I("generation"), actionId, body.S("kind"), sheet?.Str(),
            JsonSerializer.SerializeToElement(body["args"] ?? new JsonObject()),
            Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(body.ToJsonString()))));
    }
}

sealed record ExcelWorkingCopy(string Path, string Hash, long Length, ExcelFormulaEdit? Calculation);

sealed class ExcelWorkingHistory(ExcelWorkingCopy original) : IDisposable
{
    const int MaxFrames = 12;
    const long MaxBytes = 256L * 1024 * 1024;
    readonly List<ExcelWorkingCopy> frames = [original];
    ExcelWorkingCopy saved = original;
    int cursor;
    Guid lastAction;
    string? lastPayloadHash;
    byte[]? lastResponse;

    public int Generation { get; private set; }
    public ExcelWorkingCopy Current => frames[cursor];
    public ExcelWorkingCopy Saved => saved;
    public ExcelWorkingCopy? Previous => cursor > 0 ? frames[cursor - 1] : null;
    public ExcelWorkingCopy? Next => cursor + 1 < frames.Count ? frames[cursor + 1] : null;
    public bool HasEarlier => cursor > 1;
    public bool HasLater => cursor + 2 < frames.Count;

    public byte[]? Replay(ExcelDailyRequest action)
    {
        if (lastAction != action.ActionId) return null;
        Require(lastPayloadHash == action.PayloadHash, "Excel 编辑请求标识已使用。", 409);
        return lastResponse;
    }

    public void Remember(ExcelDailyRequest action, byte[] response, int generation)
    {
        lastAction = action.ActionId;
        lastPayloadHash = action.PayloadHash;
        lastResponse = response;
        Generation = generation;
    }

    public void Push(ExcelWorkingCopy copy)
    {
        var dropped = frames.Skip(cursor + 1).ToArray();
        frames.RemoveRange(cursor + 1, frames.Count - cursor - 1);
        frames.Add(copy);
        cursor = frames.Count - 1;
        foreach (var item in dropped) RemoveIfUnused(item);
        while (frames.Count > 2 && (frames.Count > MaxFrames || frames.Append(saved).Distinct().Sum(item => item.Length) > MaxBytes))
        {
            var oldest = frames[0];
            frames.RemoveAt(0);
            cursor--;
            RemoveIfUnused(oldest);
        }
    }

    public void Move(int direction) => cursor += direction;

    public void Save()
    {
        var oldSaved = saved;
        saved = Current;
        RemoveIfUnused(oldSaved);
    }

    public void Discard()
    {
        var dropped = frames.ToArray();
        frames.Clear();
        frames.Add(saved);
        cursor = 0;
        foreach (var item in dropped) RemoveIfUnused(item);
    }

    void RemoveIfUnused(ExcelWorkingCopy item)
    {
        if (item != saved && !frames.Contains(item)) RemoveFile(item.Path);
    }

    public void Dispose()
    {
        foreach (var item in frames.Append(saved).Distinct()) RemoveFile(item.Path);
    }
}
