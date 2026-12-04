using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace TCloud.Sync.Windows;

/// <summary>Verifies and renames the same locked file handle, so an intervening save cannot be adopted.</summary>
internal static class WindowsMirrorSeed
{
    private const uint ReparsePoint = (uint)FileAttributes.ReparsePoint;
    private const uint Placeholder = 1;
    private const uint Partial = 0x30;

    internal const string Suffix = ".moved-seed";
    internal static string Checkpoint(string work, long id) => Path.Combine(work, $"seed-move-{id}.json");

    public static async Task<VerifiedOriginal?> MoveAsync(string source, string destination, long size, string sha256,
        Func<CancellationToken, Task> checkpoint, Action<string>? protect, CancellationToken token)
    {
        using var handle = Native.Open(source, 0xc0010000 /* read, write and delete */, 1 /* share read */, 0, 3,
            0x48000000 /* overlapped and sequential */, 0);
        if (handle.IsInvalid)
        {
            var error = Marshal.GetLastWin32Error();
            if (error is 2 or 3 or 5 or 32 or 33) return null;
            throw new Win32Exception(error);
        }
        VerifyPath(handle, source);
        WindowsFileState metadata;
        try { metadata = WindowsFileState.Read(handle); }
        catch (IOException) { return null; }
        if (metadata.Size != size) return null;
        if (!Native.GetAttributeTag(handle, 9, out var tag, 8))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        var placeholder = (tag.Attributes & ReparsePoint) != 0;
        if (placeholder)
        {
            var state = Native.GetPlaceholderState(tag.Attributes, tag.Tag);
            if ((state & Placeholder) == 0 || (state & Partial) != 0) return null;
        }

        await using var file = new FileStream(handle, FileAccess.Read, 1024 * 1024, isAsync: true);
        var hash = Convert.ToHexString(await SHA256.HashDataAsync(file, token));
        if (!hash.Equals(sha256, StringComparison.OrdinalIgnoreCase)) return null;
        await checkpoint(token);
        token.ThrowIfCancellationRequested();

        if (placeholder)
            Marshal.ThrowExceptionForHR(Native.Revert(handle, 0, 0));
        Rename(handle, destination);
        VerifyPath(handle, destination);
        protect?.Invoke(destination);
        return new(Stream.Null, hash, destination);
    }

    private static void VerifyPath(SafeFileHandle handle, string expected)
    {
        var resolved = new StringBuilder(32768);
        var size = Native.FinalPath(handle, resolved, (uint)resolved.Capacity, 0);
        if (size == 0 || size >= resolved.Capacity ||
            !resolved.ToString().Equals(@"\\?\" + Path.GetFullPath(expected), StringComparison.OrdinalIgnoreCase))
            throw new IOException("原本の実パスが登録した保存先と一致しません。");
    }

    private static void Rename(SafeFileHandle handle, string destination)
    {
        var filename = Encoding.Unicode.GetBytes(Path.GetFullPath(destination));
        var offset = Marshal.OffsetOf<Native.RenameInfo>(nameof(Native.RenameInfo.FirstCharacter)).ToInt32();
        var data = new byte[offset + filename.Length];
        var nameSize = Marshal.OffsetOf<Native.RenameInfo>(nameof(Native.RenameInfo.NameBytes)).ToInt32();
        BitConverter.TryWriteBytes(data.AsSpan(nameSize, sizeof(uint)), (uint)filename.Length);
        filename.CopyTo(data.AsSpan(offset));
        if (!Native.RenameOpenFile(handle, 3 /* FileRenameInfo */, data, (uint)data.Length))
            throw new Win32Exception(Marshal.GetLastWin32Error(), "照合済みの原本を移動できませんでした。");
    }

    private static class Native
    {
        [StructLayout(LayoutKind.Sequential)]
        internal struct AttributeTag
        {
            public uint Attributes;
            public uint Tag;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        internal struct RenameInfo
        {
            public uint ReplaceIfExists;
            public nint RootDirectory;
            public uint NameBytes;
            public char FirstCharacter;
        }

        [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern SafeFileHandle Open(string name, uint access, uint sharing, nint security, uint creation, uint flags, nint template);

        [DllImport("kernel32.dll", EntryPoint = "GetFileInformationByHandleEx", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool GetAttributeTag(SafeFileHandle handle, int informationClass, out AttributeTag attributes, uint size);

        [DllImport("kernel32.dll", EntryPoint = "GetFinalPathNameByHandleW", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern uint FinalPath(SafeFileHandle handle, StringBuilder path, uint capacity, uint flags);

        [DllImport("kernel32.dll", EntryPoint = "SetFileInformationByHandle", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        internal static extern bool RenameOpenFile(SafeFileHandle handle, int informationClass, byte[] information, uint size);

        [DllImport("CldApi.dll", EntryPoint = "CfGetPlaceholderStateFromAttributeTag")]
        internal static extern uint GetPlaceholderState(uint attributes, uint tag);

        [DllImport("CldApi.dll", EntryPoint = "CfRevertPlaceholder")]
        internal static extern int Revert(SafeFileHandle handle, uint flags, nint overlapped);
    }
}
