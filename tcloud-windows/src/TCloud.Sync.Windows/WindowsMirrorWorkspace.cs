using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using TCloud.Sync.Core;

namespace TCloud.Sync.Windows;

public sealed class WindowsMirrorWorkspace
{
    private static readonly SecurityIdentifier Administrators = new(WellKnownSidType.BuiltinAdministratorsSid, null);
    private static readonly SecurityIdentifier SystemAccount = new(WellKnownSidType.LocalSystemSid, null);
    private static SecurityIdentifier Reader()
    {
        using var current = WindowsIdentity.GetCurrent();
        return current.User ?? throw new InvalidOperationException("Windows利用者を確認できません。");
    }
    private readonly VolumeBinding volume;
    private readonly string root;
    private readonly string workspace;
    private string PublishPath => Path.Combine(Work, "publish.json");
    private string MoveModePath => Path.Combine(Work, "move-legacy.json");

    public string Staging { get; }
    public string Work { get; }
    public bool Published { get; private set; }
    public bool PublicationPending => File.Exists(PublishPath);
    public bool MovingLegacy => File.Exists(MoveModePath);
    public string Target => Published ? root : Staging;

    public static string CreateStaging(string mount)
    {
        var volume = VolumeInspector.Inspect(mount);
        var root = Root(volume);
        if (!Path.GetFullPath(mount).Equals(root, StringComparison.OrdinalIgnoreCase))
            throw new IOException("外付けNTFSドライブの直下を指定してください。");
        var workspace = Path.Combine(root, "._TCloudMirror-" + Guid.NewGuid().ToString("N"));
        var parent = new DirectoryInfo(workspace);
        parent.Create(FolderSecurity());
        parent.Attributes |= FileAttributes.Hidden;
        var staging = Path.Combine(workspace, "originals");
        new DirectoryInfo(staging).Create(FolderSecurity());
        new DirectoryInfo(Path.Combine(workspace, "work")).Create(FolderSecurity());
        return staging;
    }

    public WindowsMirrorWorkspace(WindowsDeviceRegistration registration)
    {
        if (!registration.MirrorReadOnly)
            throw new InvalidDataException("閲覧専用端末として登録してください。");
        volume = registration.Volume;
        var found = DriveInfo.GetDrives().Where(d => d.DriveType == DriveType.Fixed && d.IsReady)
            .Select(d =>
            {
                try { return VolumeInspector.Inspect(d.RootDirectory.FullName); }
                catch (System.ComponentModel.Win32Exception) { return null; }
            }).FirstOrDefault(d => d?.Matches(volume) == true);
        if (found is null) throw new IOException("登録した外付けドライブの接続を待っています。");
        root = Root(found);
        Staging = LocalPaths.ResolveUnderRoot(root, volume.RelativeRoot);
        workspace = Directory.GetParent(Staging)!.FullName;
        if (Path.GetFileName(Staging) != "originals" || !Path.GetFileName(workspace).StartsWith("._TCloudMirror-",StringComparison.Ordinal)
            || !Path.GetDirectoryName(workspace)!.Equals(root, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("登録した作業フォルダを確認できません。");
        Work = Path.Combine(workspace, "work");
        Verify();
        Published = File.Exists(Path.Combine(Work, "published"));
    }

    public void Verify()
    {
        if (!VolumeInspector.Inspect(root).Matches(volume))
            throw new IOException("登録した外付けドライブが接続されていません。");
        CheckPrivateDirectory(workspace);
        CheckPrivateDirectory(Staging);
        CheckPrivateDirectory(Work);
    }

    public static void ProtectNew(string path, bool directory)
    {
        if (directory)
        {
            new DirectoryInfo(path).SetAccessControl(FolderSecurity(readable: true));
        }
        else
        {
            var security = new FileSecurity();
            security.SetAccessRuleProtection(true, false);
            security.SetOwner(Administrators);
            security.AddAccessRule(new(Administrators, FileSystemRights.FullControl, AccessControlType.Allow));
            security.AddAccessRule(new(SystemAccount, FileSystemRights.FullControl, AccessControlType.Allow));
            security.AddAccessRule(new(Reader(), FileSystemRights.ReadAndExecute, AccessControlType.Allow));
            new FileInfo(path).SetAccessControl(security);
        }
    }

    public void CheckPublication()
    {
        Verify();
        if (PublicationPending || Published) return;
        foreach (var path in Directory.EnumerateFileSystemEntries(Staging))
        {
            var destination = WindowsMirrorEngine.Under(root, Path.GetFileName(path));
            if (File.Exists(destination) || Directory.Exists(destination))
                throw new IOException("ドライブ直下に同名の既存項目があります。配置を確認してください。");
        }
    }

    public async Task PublishAsync(CancellationToken token)
    {
        if (Published) return;
        CheckPublication();
        var list = await WindowsAtomicState.LoadAsync<PublishEntry[]>(PublishPath, token);
        if (list is null)
        {
            list = Directory.EnumerateFileSystemEntries(Staging)
                .Select(path => new PublishEntry(Path.GetFileName(path), WindowsFileState.Read(path).Id, Directory.Exists(path))).ToArray();
            await WindowsAtomicState.SaveAsync(PublishPath, list, token);
        }
        Verify();
        // Existing working folders keep their own security descriptors. The root
        // itself allows ordinary Explorer users to list files and denies creation.
        new DirectoryInfo(root).SetAccessControl(FolderSecurity(readable: true, inherit: false));
        foreach (var entry in list)
        {
            token.ThrowIfCancellationRequested();
            Verify();
            var input = WindowsMirrorEngine.Under(Staging, entry.Name);
            var output = WindowsMirrorEngine.Under(root, entry.Name);
            if (File.Exists(output) || Directory.Exists(output))
            {
                if (File.Exists(input) || Directory.Exists(input) || WindowsFileState.Read(output).Id != entry.FileId)
                    throw new IOException("移動先が別の項目で使われています。処理を中断しました。");
                continue;
            }
            if (WindowsFileState.Read(input).Id != entry.FileId)
                throw new IOException("配置予定の項目を確認できません。");
            if (entry.Directory) Directory.Move(input, output);
            else File.Move(input, output);
        }
        await WindowsAtomicState.SaveAsync(Path.Combine(Work, "published"), true, token);
        Published = true;
        File.Delete(PublishPath);
    }

    public bool UsesLegacyVolume(VolumeBinding legacy) =>
        volume.GuidPath.Equals(legacy.GuidPath, StringComparison.OrdinalIgnoreCase) &&
        legacy.SerialNumber == volume.SerialNumber && legacy.RelativeRoot.Equals("T-Cloud", StringComparison.OrdinalIgnoreCase);

    public async Task EnableLegacyMovesAsync(CancellationToken token)
    {
        Verify();
        await WindowsAtomicState.SaveAsync(MoveModePath, true, token);
    }

    public async Task<VerifiedOriginal?> CopySeedAsync(LocalSyncSnapshot? legacy, long id, string version, long size, CancellationToken token)
    {
        if (legacy is null || !UsesLegacyVolume(legacy.Volume))
            return null;
        var old = legacy.Originals.FirstOrDefault(o => o.Id == id);
        if (old is not { Complete: true, Deleted: false, Sha256: not null }
            || old.ContentVersion != version || old.SizeBytes != size) return null;
        Verify();
        var legacyRoot = LocalPaths.ResolveUnderRoot(root, legacy.Volume.RelativeRoot);
        var input = LocalPaths.ResolveUnderRoot(legacyRoot, old.RelativePath);
        if (MovingLegacy) return await RecoverOrMoveSeedAsync(input, id, version, size, old.Sha256, token);
        if (!File.Exists(input) || new FileInfo(input).LinkTarget is not null || (CloudFilesLocalStorage.PlaceholderState(input) & 0x30) != 0)
            return null;

        // Never adopt an unverified local edit or hydrate an old placeholder.
        await using var source = TryOpen(input);
        if (source is null || source.Length != size) return null;
        var output = Path.Combine(Work, Guid.NewGuid().ToString("N") + ".seed");
        var ready = false;
        var buffer = System.Buffers.ArrayPool<byte>.Shared.Rent(1024 * 1024);
        try
        {
            using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
            await using var destination = new FileStream(output, FileMode.CreateNew, FileAccess.Write, FileShare.None, 1024 * 1024,
                FileOptions.Asynchronous | FileOptions.WriteThrough);
            long copied = 0;
            int count;
            while ((count = await source.ReadAsync(buffer.AsMemory(), token)) != 0)
            {
                hash.AppendData(buffer, 0, count);
                await destination.WriteAsync(buffer.AsMemory(0, count), token);
                copied += count;
            }
            var actual = Convert.ToHexString(hash.GetHashAndReset());
            if (copied != size || !actual.Equals(old.Sha256, StringComparison.OrdinalIgnoreCase)) return null;
            await destination.FlushAsync(token);
            destination.Flush(true);
            Verify();
            ready = true;
            return new(Stream.Null, actual, output);
        }
        finally
        {
            System.Buffers.ArrayPool<byte>.Shared.Return(buffer, clearArray: true);
            if (!ready && File.Exists(output)) File.Delete(output);
        }
    }

    private async Task<VerifiedOriginal?> RecoverOrMoveSeedAsync(string input, long id, string version, long size, string sha256, CancellationToken token)
    {
        var checkpoint = WindowsMirrorSeed.Checkpoint(Work, id);
        var pending = await WindowsAtomicState.LoadAsync<PendingSeed>(checkpoint, token);
        if (pending?.Id == id && pending.Version == version && pending.Size == size && pending.Sha256 == sha256)
        {
            var saved = WindowsMirrorEngine.Under(Work, pending.Name);
            if (File.Exists(saved))
            {
                await using var reader = new FileStream(saved, FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024,
                    FileOptions.Asynchronous | FileOptions.SequentialScan);
                if (reader.Length != size || !Convert.ToHexString(await SHA256.HashDataAsync(reader, token))
                    .Equals(sha256, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("中断した移行の原本を照合できません。移動済みの原本は保持されています。");
                return new(Stream.Null, sha256, saved);
            }
        }
        if (!File.Exists(input) || new FileInfo(input).LinkTarget is not null || (CloudFilesLocalStorage.PlaceholderState(input) & 0x30) != 0)
            return null;

        var name = Guid.NewGuid().ToString("N") + WindowsMirrorSeed.Suffix;
        var destination = WindowsMirrorEngine.Under(Work, name);
        return await WindowsMirrorSeed.MoveAsync(input, destination, size, sha256, async cancellation =>
        {
            Verify();
            await WindowsAtomicState.SaveAsync(checkpoint, new PendingSeed(id, version, size, sha256, name), cancellation);
            Verify();
        }, path => ProtectNew(path, false), token);
    }

    private sealed record PendingSeed(long Id, string Version, long Size, string Sha256, string Name);

    private static FileStream? TryOpen(string path)
    {
        try { return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1024 * 1024, FileOptions.Asynchronous | FileOptions.SequentialScan); }
        catch (IOException) { return null; }
    }

    private static string Root(StorageVolume value)
    {
        if (!value.Supported || !value.MountPoint.Equals(Path.GetPathRoot(value.MountPoint), StringComparison.OrdinalIgnoreCase)
            || value.MountPoint.Equals(Path.GetPathRoot(Environment.SystemDirectory), StringComparison.OrdinalIgnoreCase))
            throw new IOException("Windowsのシステムドライブとは別の外付けNTFSドライブを選択してください。");
        return value.MountPoint;
    }

    private static DirectorySecurity FolderSecurity(bool readable = false, bool inherit = true)
    {
        var security = new DirectorySecurity();
        security.SetAccessRuleProtection(true, false);
        security.SetOwner(Administrators);
        var inheritance = inherit ? InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit : InheritanceFlags.None;
        security.AddAccessRule(new(Administrators, FileSystemRights.FullControl, inheritance, PropagationFlags.None, AccessControlType.Allow));
        security.AddAccessRule(new(SystemAccount, FileSystemRights.FullControl, inheritance, PropagationFlags.None, AccessControlType.Allow));
        if (readable) security.AddAccessRule(new(Reader(), FileSystemRights.ReadAndExecute, inheritance, PropagationFlags.None, AccessControlType.Allow));
        return security;
    }

    private static void CheckPrivateDirectory(string path)
    {
        WindowsMirrorEngine.RequirePlainDirectory(path);
        var security = new DirectoryInfo(path).GetAccessControl();
        if (!Administrators.Equals(security.GetOwner(typeof(SecurityIdentifier))) || !security.AreAccessRulesProtected ||
            security.GetAccessRules(true, true, typeof(SecurityIdentifier)).OfType<FileSystemAccessRule>()
                .Any(r => r.AccessControlType == AccessControlType.Allow
                    && !r.IdentityReference.Equals(Administrators) && !r.IdentityReference.Equals(SystemAccount)))
            throw new IOException("作業フォルダのWindowsアクセス権を確認できません。");
    }

    private sealed record PublishEntry(string Name, long FileId, bool Directory);
}
