using System.Security.Cryptography;
using TCloud.Sync.Core;

namespace TCloud.Sync.Windows;

public sealed record WindowsMirrorProgress(int Complete, int Total, int Unavailable);
internal sealed record MirrorFile(long Id, string Path, string Version, long FileId, long Size, string Sha256, bool Parked);
internal sealed record MirrorFolder(long Id, string Path, long FileId);
internal sealed record MirrorMove(MirrorFile Result, string From, bool FromWork, bool ToWork,
    MirrorFile? Superseded = null, MirrorChange? Change = null);
internal sealed record MirrorDeletion(MirrorFile Original, MirrorChange Change);
internal sealed record MirrorPlacement(WindowsCatalogEntry Entry, string Path);

/// <summary>Places verified ordinary files. The Windows user has read access; this process owns the storage.</summary>
public sealed class WindowsMirrorEngine(string ownedWork, Func<string> getTarget, Action verifyVolume,
    WindowsDeviceClient device, WindowsCatalogSynchronizer catalog, RSA key, Action<string, bool>? protectNew = null,
    string? reservedRoot = null)
{
    private readonly string work = Path.GetFullPath(ownedWork);
    private string Records => Path.Combine(work, "records");
    private string InProgress => Path.Combine(work, "move.json");
    private string PendingDeletion => Path.Combine(work, "delete.json");
    private WindowsMirrorHistory History { get; } = new(ownedWork);

    public async Task<WindowsMirrorProgress> SyncAsync(IProgress<WindowsMirrorProgress>? progress = null,
        CancellationToken token = default)
    {
        verifyVolume();
        var target = getTarget();
        var keys = await device.ReadKeysAsync(token);
        await FinishPendingAsync(token);
        await FinishDeletionAsync(token);
        var state = await catalog.RefreshAsync(token);
        using var resolver = new CloudOriginalResolver(key, state.Remote, keys);
        var (folders, files) = Layout(state.Remote, resolver, reservedRoot);
        LocalPaths.ValidateAllUnderRoot(target, folders.Select(e => e.Path).Concat(files.Select(e => e.Path)));
        var desired = files.ToDictionary(e => e.Entry.Id);
        var removed = state.Remote.Where(e => e.State is "trashed" or "purged").ToLookup(e => e.Kind, e => e.Id);
        RequirePlainDirectory(work);
        Directory.CreateDirectory(Records);
        RequirePlainDirectory(Records);
        var originals = await ReadRecordsAsync<MirrorFile>("file", token);
        var oldFolders = await ReadRecordsAsync<MirrorFolder>("folder", token);
        var stale = originals.Count(old => !desired.ContainsKey(old.Id) && !removed["file"].Contains(old.Id));

        foreach (var old in originals)
        {
            verifyVolume();
            if (removed["file"].Contains(old.Id))
            {
                var change = new MirrorChange(Guid.NewGuid(), MirrorChangeKind.Deleted, old.Path);
                await WindowsAtomicState.SaveAsync(PendingDeletion, new MirrorDeletion(old, change), token);
                await FinishDeletionAsync(token);
            }
            else if (!old.Parked && desired.TryGetValue(old.Id, out var next) && old.Path != next.Path)
            {
                var source = Under(target, old.Path);
                if (File.Exists(source))
                    await MoveAsync(new(old with { Parked = true }, old.Path, false, true), token);
            }
        }

        var desiredFolders = folders.ToDictionary(e => e.Entry.Id);
        foreach (var old in oldFolders.OrderByDescending(e => Depth(e.Path)))
        {
            var present = desiredFolders.TryGetValue(old.Id, out var next);
            if (present && next!.Path == old.Path || !present && !removed["folder"].Contains(old.Id)) continue;
            verifyVolume();
            var path = Under(target, old.Path);
            if (Directory.Exists(path))
            {
                RequirePlainDirectory(path);
                if (WindowsFileState.Read(path).Id != old.FileId)
                    throw new IOException("フォルダの識別情報が変わりました。");
                if (Directory.EnumerateFileSystemEntries(path).Any())
                    throw new IOException("移動または削除を待っているフォルダに別の項目が残っています。");
                Directory.Delete(path);
            }
            File.Delete(RecordPath("folder", old.Id));
        }

        foreach (var item in folders)
        {
            token.ThrowIfCancellationRequested();
            verifyVolume();
            var path = Under(target, item.Path);
            var old = await WindowsAtomicState.LoadAsync<MirrorFolder>(RecordPath("folder", item.Entry.Id), token);
            if (Directory.Exists(path))
            {
                RequirePlainDirectory(path);
                if (old?.Path != item.Path || WindowsFileState.Read(path).Id != old.FileId)
                    throw new IOException("同期先に管理対象外のフォルダがあります。");
                continue;
            }
            // Record the identity before making the folder visible. The source
            // remains in the private working directory when a move is interrupted.
            var pending = Path.Combine(work, "folder-new-" + item.Entry.Id);
            if (!Directory.Exists(pending)) Directory.CreateDirectory(pending);
            RequirePlainDirectory(pending);
            protectNew?.Invoke(pending, true);
            var created = new MirrorFolder(item.Entry.Id, item.Path, WindowsFileState.Read(pending).Id);
            await WindowsAtomicState.SaveAsync(RecordPath("folder", item.Entry.Id), created, token);
            verifyVolume();
            Directory.Move(pending, path);
        }

        var complete = 0;
        foreach (var item in files)
        {
            token.ThrowIfCancellationRequested();
            verifyVolume();
            var entry = item.Entry;
            using var resolved = resolver.Resolve(entry);
            var version = entry.Value!.Value.GetProperty("contentVersion").GetString();
            if (version is null || version.Length != 64 || !version.All(char.IsAsciiHexDigit))
                throw new InvalidDataException("原本の内容版が不正です。");
            var old = await WindowsAtomicState.LoadAsync<MirrorFile>(RecordPath("file", entry.Id), token);
            var nextPath = Under(target, item.Path);
            if (old is { Parked: true } && old.Version == version)
            {
                var change = new MirrorChange(Guid.NewGuid(), MirrorChangeKind.Moved, item.Path, old.Path);
                await MoveAsync(new(old with { Path = item.Path, Parked = false }, ParkName(entry.Id), true, false,
                    Change: change), token);
            }
            else if (old is { Parked: false } && old.Version == version && old.Path == item.Path && File.Exists(nextPath))
            {
                RequireOriginal(nextPath, old);
            }
            else
            {
                if (old is { Parked: false } && File.Exists(nextPath))
                    RequireOriginal(nextPath, old);
                else if (File.Exists(nextPath) || Directory.Exists(nextPath))
                    throw new IOException("同期先に管理対象外の項目があります。");

                var source = new CloudContentSource(device, entry.Id, resolved.StoredBytes, resolved.Revision);
                var incoming = resolved.Layout is {} layout
                    ? await OriginalStager.DownloadAsync(work, layout, resolved.FileKey!, source, token: token, retain: true)
                    : await OriginalStager.DownloadLegacyAsync(work, resolved.SizeBytes, source, token: token, retain: true);
                var path = incoming.PersistedPath!;
                await incoming.DisposeAsync();
                if (!work.Equals(Path.GetDirectoryName(path),StringComparison.OrdinalIgnoreCase))
                    throw new IOException("原本の作業領域が一致しません。");
                verifyVolume();
                protectNew?.Invoke(path, false);
                var stamp = WindowsFileState.Read(path);
                if (stamp.Size != resolved.SizeBytes) throw new IOException("原本のサイズが一致しません。");
                var operation = old is null || old.Version == version ? MirrorChangeKind.Downloaded : MirrorChangeKind.Updated;
                var change = new MirrorChange(Guid.NewGuid(), operation, item.Path,
                    old is not null && old.Path != item.Path ? old.Path : null);
                await MoveAsync(new(new(entry.Id, item.Path, version, stamp.Id, stamp.Size, incoming.Sha256, false),
                    Path.GetFileName(path), true, false, old is { Parked: true } ? old : null, change), token);
            }
            complete++;
            progress?.Report(new(complete, files.Length, stale));
        }
        return new(complete, files.Length, stale);
    }

    private async Task MoveAsync(MirrorMove step, CancellationToken token)
    {
        await WindowsAtomicState.SaveAsync(InProgress, step, token);
        await FinishPendingAsync(token);
    }

    private async Task FinishPendingAsync(CancellationToken token)
    {
        var move = await WindowsAtomicState.LoadAsync<MirrorMove>(InProgress, token);
        if (move is null) return;
        verifyVolume();
        var target = getTarget();
        var output = Under(move.ToWork ? work : target, move.ToWork ? ParkName(move.Result.Id) : move.Result.Path);
        var source = Under(move.FromWork ? work : target, move.From);
        var existing = File.Exists(output) ? WindowsFileState.Read(output).Id : 0;
        if (existing != move.Result.FileId)
        {
            var replace = existing != 0;
            if (replace)
            {
                var prior = await WindowsAtomicState.LoadAsync<MirrorFile>(RecordPath("file", move.Result.Id), token);
                if (move.ToWork || prior is null || prior.Parked || prior.Path != move.Result.Path)
                    throw new IOException("同期先が別のファイルで使われています。");
                RequireOriginal(output, prior);
            }
            RequireOriginal(source, move.Result);
            verifyVolume();
            File.Move(source, output, replace);
        }
        else
        {
            RequireOriginal(output, move.Result);
        }
        await WindowsAtomicState.SaveAsync(RecordPath("file", move.Result.Id), move.Result, token);
        if (move.Superseded is {} parked)
        {
            var path = Under(work, ParkName(parked.Id));
            if (File.Exists(path)) { RequireOriginal(path, parked); File.Delete(path); }
        }
        if (move.Change is {} change) await History.RecordAsync(change, token);
        File.Delete(InProgress);
    }

    private async Task FinishDeletionAsync(CancellationToken token)
    {
        var pending = await WindowsAtomicState.LoadAsync<MirrorDeletion>(PendingDeletion, token);
        if (pending is null) return;
        verifyVolume();
        var old = pending.Original;
        var path = old.Parked ? Under(work, ParkName(old.Id)) : Under(getTarget(), old.Path);
        if (File.Exists(path))
        {
            RequireOriginal(path, old);
            File.Delete(path);
        }
        File.Delete(RecordPath("file", old.Id));
        await History.RecordAsync(pending.Change, token);
        File.Delete(PendingDeletion);
    }

    private async Task<List<T>> ReadRecordsAsync<T>(string kind, CancellationToken token) where T : class
    {
        var records = new List<T>();
        foreach (var path in Directory.EnumerateFiles(Records, kind + "-*.json"))
            records.Add((await WindowsAtomicState.LoadAsync<T>(path, token))!);
        return records;
    }

    private string RecordPath(string kind, long id) => Path.Combine(Records, $"{kind}-{id}.json");
    private static string ParkName(long id) => $"parked-{id}";
    private static int Depth(string path) => path.Count(c => c == Path.DirectorySeparatorChar);

    internal static string Under(string root, string relative)
    {
        var path = LocalPaths.ResolveUnderRoot(root, relative);
        var cursor = root;
        foreach (var part in Path.GetRelativePath(root, path).Split(Path.DirectorySeparatorChar))
        {
            cursor = Path.Combine(cursor, part);
            if (File.Exists(cursor) || Directory.Exists(cursor))
            {
                if ((File.GetAttributes(cursor) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("リンクまたはプレースホルダーを同期先に使用できません。");
            }
        }
        return path;
    }

    internal static void RequirePlainDirectory(string path)
    {
        if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
            throw new IOException("通常のNTFSフォルダが必要です。");
    }

    private static void RequireOriginal(string file, MirrorFile original)
    {
        if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0)
            throw new IOException("原本の保存先がリンクに変更されています。");
        var stamp = WindowsFileState.Read(file);
        if (stamp.Id != original.FileId || stamp.Size != original.Size)
            throw new IOException("保存済み原本の識別情報が一致しません。");
    }

    private static (MirrorPlacement[] Folders, MirrorPlacement[] Files) Layout(WindowsCatalogEntry[] remote, CloudOriginalResolver resolver,
        string? reservedRoot)
    {
        var entries = remote.Where(e => e.State == "present").ToDictionary(e => (e.Kind, e.Id));
        var resolvedFolders = resolver.DescribeFolders().ToDictionary(e => e.Id);
        var relative = new Dictionary<long, string>();
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if (reservedRoot is not null) used.Add(reservedRoot);
        string Unique(string path, WindowsCatalogEntry entry)
        {
            if (used.Add(path)) return path;
            var parent = Path.GetDirectoryName(path) ?? "";
            var name = Path.GetFileName(path);
            var ext = entry.Kind == "file" ? Path.GetExtension(name) : "";
            var mapped = Path.Combine(parent, name[..(name.Length - ext.Length)] + $"~{entry.Kind}{entry.Id}" + ext);
            if (!used.Add(mapped)) throw new IOException("Windowsの保存名が重複しています。");
            return mapped;
        }
        var folders = new List<MirrorPlacement>();
        foreach (var folder in resolvedFolders.Values.OrderBy(e => Depth(e.RelativePath)).ThenBy(e => e.Id))
        {
            var entry = entries[("folder", folder.Id)];
            var parent = folder.ParentId is {} id && Depth(folder.RelativePath) > 0 ? relative[id] : "";
            var path = Unique(Path.Combine(parent, Path.GetFileName(folder.RelativePath)), entry);
            relative.Add(folder.Id, path);
            folders.Add(new(entry, path));
        }
        var files = new List<MirrorPlacement>();
        foreach (var entry in entries.Values.Where(e => e.Kind == "file").OrderBy(e => e.Id))
        {
            using var original = resolver.Resolve(entry);
            var value = entry.Value!.Value;
            var parent = value.GetProperty("folderId").ValueKind == System.Text.Json.JsonValueKind.Null
                ? "" : relative[value.GetProperty("folderId").GetInt64()];
            files.Add(new(entry, Unique(Path.Combine(parent, Path.GetFileName(original.RelativePath)), entry)));
        }
        return ([..folders], [..files]);
    }
}
