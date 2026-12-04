using System.Security.Principal;
using TCloud.Sync.Windows;

namespace TCloud.Sync.Host;

internal static class Program
{
    [STAThread]
    private static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] is "--render-mirror" or "--render-mirror-history")
        {
            ApplicationConfiguration.Initialize();
            using Form preview = args[0] == "--render-mirror"
                ? new MirrorForm(Path.GetTempPath(), false, preview: true)
                : new MirrorHistoryForm([
                    new(Guid.NewGuid(), MirrorChangeKind.Downloaded, @"写真\旅行.jpg", AppliedAt: DateTimeOffset.Now),
                    new(Guid.NewGuid(), MirrorChangeKind.Moved, @"書類\報告書.pdf", @"仕事\報告書.pdf", DateTimeOffset.Now),
                    new(Guid.NewGuid(), MirrorChangeKind.Deleted, @"書類\旧版.pdf", AppliedAt: DateTimeOffset.Now)
                ]);
            preview.Show();
            Application.DoEvents();
            if (preview is MirrorForm mirror) mirror.VerifyPreviewLayout();
            using var bitmap = new Bitmap(preview.Width, preview.Height);
            preview.DrawToBitmap(bitmap, new Rectangle(Point.Empty, preview.Size));
            using var output = new FileStream(Path.GetFullPath(args[1]), FileMode.CreateNew, FileAccess.Write, FileShare.None);
            bitmap.Save(output, System.Drawing.Imaging.ImageFormat.Png);
            return 0;
        }
        if (args.Any(arg => arg is not ("--mirror" or "--background"))) return 1;
        return RunMirror(args.Contains("--background"));
    }

    private static int RunMirror(bool background)
    {
        var installRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "TCloud Mirror");
        var binary = Environment.ProcessPath!;
        if (!binary.StartsWith(installRoot + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return 1;
        using var identity = WindowsIdentity.GetCurrent();
        if (!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
        {
            if (background) return 1;
            try
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(binary)
                    { UseShellExecute = true, Verb = "runas" });
            }
            catch (System.ComponentModel.Win32Exception) { return 1; }
            return 0;
        }

        var sid = identity.User!.Value;
        using var single = new Mutex(false, @"Local\TCloud.Mirror." + sid);
        bool acquired;
        try { acquired = single.WaitOne(0); }
        catch (AbandonedMutexException) { acquired = true; }
        if (!acquired) return 0;
        try
        {
            ApplicationConfiguration.Initialize();
            using var form = new MirrorForm(Path.Combine(installRoot, "data", sid), background);
            Application.Run(form);
            return 0;
        }
        finally { single.ReleaseMutex(); }
    }
}
