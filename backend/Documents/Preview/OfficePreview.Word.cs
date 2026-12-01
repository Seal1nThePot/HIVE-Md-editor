using System.Xml;
using Hive.Documents.Word;
using static Hive.Documents.Office.OfficeStorage;
using static Hive.J;

namespace Hive.Documents.Preview;

sealed partial class OfficePreview
{
    static bool WordHasEditableParagraphs(WordDocument word) =>
        word.Sections.Any(section => section.Blocks.Any(block => block.Paragraph?.EditAddress != null ||
            block.Table?.Rows.Any(row => row.Cells.Any(cell => cell.Paragraphs.Any(p => p.EditAddress != null))) == true));

    async Task<WordWorkingHistory> WordHistory(Session session, CancellationToken cancel)
    {
        if (session.Word != null) return session.Word;
        var original = session.WordView;
        if (original == null)
        {
            var path = WorkingPath(".docx");
            try
            {
                if (!File.Exists(session.Target) || await Snapshot(session.Target!, path, cancel) != session.Baseline)
                    throw LocalEditConflict();
                original = new(path, session.Baseline!, new FileInfo(path).Length);
            }
            catch
            {
                RemoveFile(path);
                throw;
            }
        }
        session.WordView = null;
        return session.Word = new(original);
    }

    static byte[] WordResponse(OpenXmlPackage package, int generation, int revision, bool dirty, bool canUndo, bool canRedo) =>
        Serialize(new { content = new WordPreview(package, offerEdits: true).Read(), generation, revision, dirty, canUndo, canRedo },
            ContentLimit + 128);

    static byte[] WordResponse(WordWorkingCopy copy, int generation, int revision, bool dirty, bool canUndo, bool canRedo)
    {
        using var package = new OpenXmlPackage(copy.Path, WordContentType);
        return WordResponse(package, generation, revision, dirty, canUndo, canRedo);
    }

    async Task<(byte[] Data, WordParagraphTransition? Transition)> WorkOnWord(string id, WordWorkingRequest? action, CancellationToken cancel)
    {
        Session session;
        lock (sessions)
        {
            if (!sessions.TryGetValue(id, out var found) || found.Data != null) throw NoSession();
            session = found;
        }
        Require(session.ContentType == WordContentType, "此 Office 会话不是 Word 文档。", 409);
        if (session.Target is not { } target) throw NoSession();

        string? candidate = null;
        try
        {
            if (action != null)
            {
                if (session.Word is { } history && history.Replay(action) is { } replay)
                {
                    if (action.Kind == "save") await CheckWordBaseline(session, target, cancel);
                    if (replay.Transition != null)
                    {
                        var frame = history.Current;
                        using var package = new OpenXmlPackage(frame.Path, WordContentType);
                        await CheckWordWorkingCopy(package, frame, cancel);
                    }
                    return replay;
                }
                if (action.Generation != (session.Word?.Generation ?? 0))
                    throw new ApiException("Word 文档编辑状态已更新，请重试操作。", 409, "OFFICE_STALE_GENERATION");
            }

            var state = await WordHistory(session, cancel);
            var current = state.Current;
            var dirty = current.Hash != session.Baseline;
            var revision = session.Revision;
            if (action == null)
            {
                using var package = new OpenXmlPackage(current.Path, WordContentType);
                // The last action already serialized this generation. Verify the opened copy before reusing it.
                if (state.CurrentResponse is { } retained && await package.HashAsync(cancel) == current.Hash)
                    return (retained, null);
                return (WordResponse(package, state.Generation, revision, dirty, state.CanUndo, state.CanRedo), null);
            }

            var generation = checked(state.Generation + 1);
            byte[] response;
            WordParagraphTransition? transition = null;
            switch (action.Kind)
            {
                case "undo":
                case "redo":
                    var direction = action.Kind == "undo" ? -1 : 1;
                    var selected = state.Find(direction);
                    Require(selected != null, direction < 0 ? "没有可撤销的 Word 操作。" : "没有可重做的 Word 操作。", 409);
                    var insertion = (direction < 0 ? current : selected).Insertion;
                    using (var destination = new OpenXmlPackage(selected.Path, WordContentType))
                    {
                        if (insertion != null)
                        {
                            using var source = new OpenXmlPackage(current.Path, WordContentType);
                            await CheckWordWorkingCopy(source, current, cancel);
                            await CheckWordWorkingCopy(destination, selected, cancel);
                            transition = insertion.Transition(action, generation, reverse: direction < 0);
                        }
                        response = WordResponse(destination, generation, revision, selected.Hash != session.Baseline,
                            state.Find(direction - 1) != null, state.Find(direction + 1) != null);
                    }
                    state.Move(direction);
                    break;
                case "discard":
                    response = WordResponse(state.Saved, generation, revision, false, false, false);
                    state.Discard();
                    break;
                case "save":
                    if (!File.Exists(target)) throw LocalEditConflict();
                    Require(CanEditPath(target), "Word 原文件暂不可写，请检查文件的属性和位置。", 409);
                    using (var package = new OpenXmlPackage(current.Path, WordContentType))
                    {
                        await CheckWordWorkingCopy(package, current, cancel);
                        if (dirty) revision = checked(revision + 1);
                        response = WordResponse(package, generation, revision, false, state.CanUndo, state.CanRedo);
                        if (dirty) await Publish(current.Path, target, session.Baseline, backups, cancel);
                        else await CheckWordBaseline(session, target, cancel);
                    }
                    session.Baseline = current.Hash;
                    session.Revision = revision;
                    state.Save();
                    break;
                default:
                    candidate = WorkingPath(".docx");
                    Require(await Snapshot(current.Path, candidate, cancel) == current.Hash, "Word 工作副本已变化。", 409);
                    WordMutation? edit;
                    using (var package = new OpenXmlPackage(candidate, WordContentType))
                        edit = action.Paragraph is { } insert ? WordLocalEdit.InsertParagraph(package, insert) :
                            WordLocalEdit.Apply(package, action.Edit!);
                    if (edit == null)
                    {
                        response = WordResponse(current, generation, revision, dirty, state.CanUndo, state.CanRedo);
                        break;
                    }
                    OfficePartEdit.Write(candidate, [edit.Part]);
                    WordWorkingCopy copy;
                    using (var package = new OpenXmlPackage(candidate, WordContentType))
                    {
                        edit.Validate(package);
                        copy = new(candidate, await package.HashAsync(cancel), new FileInfo(candidate).Length, edit.Insertion);
                        response = WordResponse(package, generation, revision, copy.Hash != session.Baseline, true, false);
                    }
                    state.Push(copy);
                    transition = edit.Insertion?.Transition(action, generation, reverse: false);
                    candidate = null;
                    break;
            }
            state.Remember(action, response, generation, transition);
            return (response, transition);
        }
        catch (Exception error) when (error is InvalidDataException or XmlException or EndOfStreamException)
        {
            throw new ApiException("Word 工作副本无法验证，已保留修改前的版本。", 422);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException or ApiException { Code: "OFFICE_DISK_CONFLICT" })
        { throw LocalEditConflict(); }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { throw new ApiException("Word 文件暂不可操作。请检查文件权限或关闭占用文件的软件后重试。", 409, "OFFICE_TARGET_BUSY"); }
        finally { if (candidate != null) RemoveFile(candidate); }
    }

    static async Task CheckWordWorkingCopy(OpenXmlPackage package, WordWorkingCopy copy, CancellationToken cancel) =>
        Require(await package.HashAsync(cancel) == copy.Hash, "Word 工作副本已变化。", 409);

    static async Task CheckWordBaseline(Session session, string target, CancellationToken cancel)
    {
        if (!File.Exists(target)) throw LocalEditConflict();
        CheckCanonical(target);
        if (await HashDocument(target, cancel) != session.Baseline) throw LocalEditConflict();
    }
}
