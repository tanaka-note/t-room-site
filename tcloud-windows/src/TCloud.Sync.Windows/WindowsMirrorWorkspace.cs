using System.Security.AccessControl;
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

    public string Staging { get; }
    public string Work { get; }
    public bool Published { get; private set; }
    public bool PublicationPending => File.Exists(PublishPath);
    public string Target => Published ? root : Staging;

    public static string CreateStaging(string mount)
    {
        var volume = VolumeInspector.Inspect(mount);
        var root = Root(volume);
        if (!Path.GetFullPath(mount).Equals(root, StringComparison.OrdinalIgnoreCase))
            throw new IOException("外付けNTFSドライブの直下を指定してください。");
        CheckEmptyRoot(root);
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
        if (!Published && !PublicationPending && File.Exists(Path.Combine(Work, "move-legacy.json")))
            throw new IOException("旧版からの原本移行が中断されています。原本を保全し、配置を停止しました。");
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
        CheckEmptyRoot(root, workspace);
    }

    internal static void CheckEmptyRoot(string root, string? workspace = null)
    {
        foreach (var path in Directory.EnumerateFileSystemEntries(root))
        {
            if (path.Equals(workspace, StringComparison.OrdinalIgnoreCase)) continue;
            var attributes = File.GetAttributes(path);
            var name = Path.GetFileName(path);
            if (attributes.HasFlag(FileAttributes.Directory) && attributes.HasFlag(FileAttributes.System)
                && (name.Equals("$RECYCLE.BIN", StringComparison.OrdinalIgnoreCase)
                    || name.Equals("System Volume Information", StringComparison.OrdinalIgnoreCase))) continue;
            const string prefix = "._TCloudMirror-";
            if (attributes.HasFlag(FileAttributes.Hidden) && name.StartsWith(prefix, StringComparison.Ordinal)
                && Guid.TryParseExact(name[prefix.Length..], "N", out _))
            {
                CheckPrivateDirectory(path);
                continue;
            }
            throw new IOException("ドライブ直下に既存の項目があります。空の専用ドライブを選んでください。");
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
