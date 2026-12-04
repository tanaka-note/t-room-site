namespace TCloud.Sync.Windows;

public enum MirrorChangeKind { Downloaded, Updated, Moved, Deleted }

public sealed record MirrorChange(Guid Id, MirrorChangeKind Kind, string Path, string? PreviousPath = null,
    DateTimeOffset? AppliedAt = null);

public sealed class WindowsMirrorHistory(string work)
{
    private string DirectoryPath => Path.Combine(work, "history");

    internal async Task RecordAsync(MirrorChange change, CancellationToken token)
    {
        var path = Path.Combine(DirectoryPath, change.Id.ToString("N") + ".json");
        if (File.Exists(path)) return;
        await WindowsAtomicState.SaveAsync(path, change with { AppliedAt = DateTimeOffset.UtcNow }, token);
    }

    public async Task<IReadOnlyList<MirrorChange>> ReadAsync(CancellationToken token)
    {
        if (!Directory.Exists(DirectoryPath)) return [];
        WindowsMirrorEngine.RequirePlainDirectory(DirectoryPath);
        var changes = new List<MirrorChange>();
        foreach (var path in Directory.EnumerateFiles(DirectoryPath, "*.json"))
        {
            token.ThrowIfCancellationRequested();
            if (await WindowsAtomicState.LoadAsync<MirrorChange>(path, token) is { AppliedAt: not null } change)
                changes.Add(change);
        }
        return changes.OrderByDescending(change => change.AppliedAt).ThenByDescending(change => change.Id).ToArray();
    }
}
