using System.Text.Json.Nodes;
using static Hive.Documents.Office.OfficeStorage;
using static Hive.J;

namespace Hive.Documents.Word;

sealed record WordWorkingRequest(int Generation, Guid ActionId, string Kind, WordTextEdit? Edit)
{
    public static WordWorkingRequest Read(JsonNode body)
    {
        Require(body is JsonObject fields && fields.All(field => field.Key is "generation" or "actionId" or "kind" or "args"),
            "Word 编辑参数无效。");
        var validId = Guid.TryParseExact(body.S("actionId"), "D", out var actionId) && actionId != Guid.Empty;
        var kind = body.S("kind");
        Require(validId && body["generation"].IsInt() &&
            kind is "edit" or "undo" or "redo" or "save" or "discard", "Word 编辑参数无效。");

        var args = body["args"];
        if (kind != "edit")
        {
            Require(args == null || args is JsonObject { Count: 0 }, "这个 Word 操作无需编辑参数。");
            return new(body.I("generation"), actionId, kind, null);
        }
        Require(args is JsonObject edit && edit.All(field => field.Key is "address" or "value" or "start" or "end") &&
            args["address"].IsString() && args.S("address").Length is > 0 and <= 96 && args["value"].IsString(),
            "Word 文本编辑参数无效。");
        var hasRange = ((JsonObject)args).ContainsKey("start") || ((JsonObject)args).ContainsKey("end");
        Require(!hasRange || args["start"].IsInt() && args["end"].IsInt(), "Word 文本选区无效。");
        var value = args.S("value");
        WordTextEdit.ValidateValue(value, allowSoftBreaks: true);
        return new(body.I("generation"), actionId, kind,
            new(args.S("address"), value, hasRange ? args.I("start") : null, hasRange ? args.I("end") : null));
    }
}

sealed record WordWorkingCopy(string Path, string Hash, long Length);

sealed class WordWorkingHistory(WordWorkingCopy original) : IDisposable
{
    const int MaxFrames = 12;
    const long MaxBytes = 256L * 1024 * 1024;
    readonly List<WordWorkingCopy> frames = [original];
    WordWorkingCopy saved = original;
    int cursor;
    WordWorkingRequest? lastAction;
    byte[]? lastResponse;

    public int Generation { get; private set; }
    public WordWorkingCopy Current => frames[cursor];
    public WordWorkingCopy Saved => saved;
    public byte[]? CurrentResponse => lastResponse;
    public bool CanUndo => cursor > 0;
    public bool CanRedo => cursor < frames.Count - 1;

    public WordWorkingCopy? Find(int direction) =>
        cursor + direction >= 0 && cursor + direction < frames.Count ? frames[cursor + direction] : null;

    public byte[]? Replay(WordWorkingRequest action)
    {
        if (lastAction?.ActionId != action.ActionId) return null;
        Require(lastAction == action, "Word 编辑请求标识已使用。", 409);
        return lastResponse;
    }

    public void Remember(WordWorkingRequest action, byte[] response, int generation)
    {
        lastAction = action;
        lastResponse = response;
        Generation = generation;
    }

    public void Push(WordWorkingCopy copy)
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
        var previous = saved;
        saved = Current;
        RemoveIfUnused(previous);
    }

    public void Discard()
    {
        var dropped = frames.ToArray();
        frames.Clear();
        frames.Add(saved);
        cursor = 0;
        foreach (var item in dropped) RemoveIfUnused(item);
    }

    void RemoveIfUnused(WordWorkingCopy item)
    {
        if (item != saved && !frames.Contains(item)) RemoveFile(item.Path);
    }

    public void Dispose()
    {
        foreach (var item in frames.Append(saved).Distinct()) RemoveFile(item.Path);
    }
}
