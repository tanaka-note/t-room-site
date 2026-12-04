using Microsoft.Win32;
using System.Diagnostics;
using System.Security.Cryptography;
using TCloud.Sync.Windows;

namespace TCloud.Sync.Host;

internal sealed class MirrorForm : Form
{
    private readonly WindowsDeviceRegistrationFile registrationFile;
    private readonly Button choose = new() { Text = "外付けドライブを選ぶ", Width = 364, Height = 34 };
    private readonly Button enroll = new() { Text = "パスキーでログイン", Width = 364, Height = 44, Enabled = false };
    private readonly Button publish = new() { Text = "旧版を終了してドライブ直下へ切り替える", Width = 364, Height = 36, Enabled = false };
    private readonly Button check = new() { Text = "今すぐ照合", Width = 174, Height = 34, Enabled = false };
    private readonly Button open = new() { Text = "HDDを開く", Width = 174, Height = 34, Enabled = false };
    private readonly Label status = new() { Width = 364, Height = 95, Text = "外付けNTFSドライブを選択してください。" };
    private readonly Label selected = new() { Width = 364, Height = 32 };
    private readonly ProgressBar progress = new() { Width = 364, Height = 12 };
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 60_000 };
    private readonly CancellationTokenSource life = new();
    private readonly NotifyIcon tray;
    private string? staging;
    private string? destination;
    private bool busy;
    private bool exit;
    private bool moveLegacyRequested;

    public MirrorForm(string data, bool background, bool preview = false, bool moveLegacy=false)
    {
        moveLegacyRequested = moveLegacy;
        registrationFile = new WindowsDeviceRegistrationFile(Path.Combine(data, "device.dat"));
        Text = "T-Cloud HDD閲覧専用同期";
        ClientSize = new(500, 570);
        MinimumSize = MaximumSize = Size;
        StartPosition = FormStartPosition.CenterScreen;
        Font = new("Yu Gothic UI", 10);
        BackColor = Color.FromArgb(244, 246, 243);
        ForeColor = Color.FromArgb(41, 56, 49);
        var card = new FlowLayoutPanel { Location = new(30, 26), Size = new(440, 515), Padding = new(36, 24, 36, 24),
            BackColor = Color.White, FlowDirection = FlowDirection.TopDown, WrapContents = false };
        var inline = new FlowLayoutPanel { Width = 364, Height = 40, Margin = new(0), WrapContents = false };
        inline.Controls.AddRange([check, open]);
        card.Controls.AddRange([new Label { Text = "T-Cloud", Width = 364, Height = 48, Font = new(Font.FontFamily, 20, FontStyle.Bold) },
            new Label { Text = "パスキーを使ってログインしてください。", Width = 364, Height = 32 },
            enroll, choose, selected, progress, status, inline, publish]);
        Controls.Add(card);
        enroll.BackColor = Color.FromArgb(87, 114, 99);
        enroll.ForeColor = Color.White;
        enroll.FlatStyle = FlatStyle.Flat;
        enroll.FlatAppearance.BorderSize = 0;

        var menu = new ContextMenuStrip();
        menu.Items.Add("同期状況を開く", null, (_, _) => ShowStatus());
        menu.Items.Add("終了", null, (_, _) => { exit = true; Close(); });
        tray = new NotifyIcon { Visible = !preview, Text = "T-Cloud HDD閲覧専用同期", Icon = SystemIcons.Application, ContextMenuStrip = menu };
        tray.DoubleClick += (_, _) => ShowStatus();
        choose.Click += async (_, _) => { Choose(); if (registrationFile.Exists) await RefreshAsync(); };
        enroll.Click += async (_, _) => await EnrollAsync();
        check.Click += async (_, _) => await RefreshAsync();
        open.Click += (_, _) =>
        {
            if (destination is not null) Process.Start(new ProcessStartInfo(destination) { UseShellExecute = true });
        };
        publish.Click += async (_, _) => await PublishAsync();
        timer.Tick += async (_, _) => await RefreshAsync();
        Shown += async (_, _) =>
        {
            if (!preview && registrationFile.Exists)
            {
                SetRegistered();
                if (background) Hide();
                await RefreshAsync();
                timer.Start();
            }
        };
        FormClosing += (_, args) =>
        {
            if (exit || args.CloseReason == CloseReason.WindowsShutDown) { life.Cancel(); return; }
            args.Cancel = true;
            Hide();
        };
        FormClosed += (_, _) => { timer.Dispose(); tray.Dispose(); menu.Dispose(); life.Dispose(); };
    }

    internal void VerifyPreviewLayout()
    {
        var row = check.Parent!;
        if (check.Bottom > row.ClientSize.Height || open.Bottom > row.ClientSize.Height || open.Right > row.ClientSize.Width)
            throw new InvalidOperationException("HDD同期操作が表示領域からはみ出しています。");
    }

    private void ShowStatus()
    {
        Show();
        WindowState = FormWindowState.Normal;
        Activate();
    }

    private void SetRegistered()
    {
        choose.Text = "外付けドライブを交換";
        choose.Enabled = true;
        enroll.Visible = false;
    }

    private void Choose()
    {
        if (busy) return;
        using var dialog = new Form { Text = "外付けドライブを選ぶ", FormBorderStyle = FormBorderStyle.FixedDialog,
            StartPosition = FormStartPosition.CenterParent, ClientSize = new(370, 145), MaximizeBox = false, MinimizeBox = false };
        var selector = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Location = new(22, 23), Width = 326 };
        foreach (var drive in DriveInfo.GetDrives())
        {
            if (drive.DriveType == DriveType.Fixed && drive.IsReady && !drive.RootDirectory.FullName.Equals(
                Path.GetPathRoot(Environment.SystemDirectory), StringComparison.OrdinalIgnoreCase))
                selector.Items.Add(drive.RootDirectory.FullName);
        }
        var ok = new Button { Text = "選択", DialogResult = DialogResult.OK, Location = new(189, 81), Enabled = false };
        var cancel = new Button { Text = "キャンセル", DialogResult = DialogResult.Cancel, Location = new(273, 81), Width = 76 };
        selector.SelectedIndexChanged += (_, _) => ok.Enabled = selector.SelectedIndex >= 0;
        dialog.Controls.AddRange([selector, ok, cancel]);
        dialog.AcceptButton = ok;
        dialog.CancelButton = cancel;
        if (dialog.ShowDialog(this) != DialogResult.OK || selector.SelectedItem is not string mount) return;
        try
        {
            if (registrationFile.Exists)
            {
                var previous = registrationFile.Load();
                var next = VolumeInspector.Inspect(mount);
                if (next.Matches(previous.Volume)) throw new IOException("すでに登録されているドライブです。");
                if (MessageBox.Show(this, "選択したドライブを同期先へ変更します。前のドライブにある原本は保管されます。",
                    Text, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
                var newStage = WindowsMirrorWorkspace.CreateStaging(mount);
                moveLegacyRequested = false;
                registrationFile.Save(previous with { Destination = newStage,
                    Volume = VolumeInspector.ValidateDestination(newStage, []), RootFileId = null });
                destination = null;
                open.Enabled = false;
                selected.Text = mount;
                return;
            }
            staging = WindowsMirrorWorkspace.CreateStaging(mount);
            selected.Text = mount;
            enroll.Enabled = true;
            status.Text = "初回だけ本人確認が必要です。";
        }
        catch (Exception error) when (Expected(error)) { status.Text = SafeMessage(error); }
    }

    private async Task EnrollAsync()
    {
        if (busy || staging is null || registrationFile.Exists) return;
        busy = true;
        choose.Enabled = enroll.Enabled = false;
        try
        {
            await WindowsDeviceEnrollment.EnrollAsync(Handle, false, staging, registrationFile,
                new Progress<string>(value => status.Text = value), life.Token, preferBestRole: true, mirrorReadOnly: true);
        }
        catch (Exception error) when (Expected(error)) { status.Text = SafeMessage(error); }
        finally { busy = false; }
        if (registrationFile.Exists)
        {
            SetRegistered();
            await RefreshAsync();
            timer.Start();
        }
        else choose.Enabled = enroll.Enabled = true;
    }

    private async Task RefreshAsync()
    {
        if (busy || !registrationFile.Exists) return;
        busy = true;
        publish.Enabled = check.Enabled = false;
        var moving = moveLegacyRequested;
        var report = new Progress<WindowsMirrorProgress>(p => UpdateProgress(p,
            moving ? "照合済みの原本を移動しています。" : "原本を照合しています。"));
        try
        {
            var result = await Task.Run(async () =>
            {
                var registration = registrationFile.Load();
                var workspace = new WindowsMirrorWorkspace(registration);
                moving = !workspace.Published && (moveLegacyRequested || workspace.MovingLegacy);
                if (workspace.PublicationPending && !workspace.Published) return (Workspace: workspace, Progress: (WindowsMirrorProgress?)null);
                var synced = await SyncWorkspaceAsync(registration, workspace, report, life.Token, moveLegacyRequested);
                return (Workspace: workspace, Progress: (WindowsMirrorProgress?)synced);
            }, life.Token);
            var disk = result.Workspace;
            destination = disk.Published ? disk.Target : null;
            selected.Text = "保存先 " + Path.GetPathRoot(disk.Target);
            open.Enabled = disk.Published;
            if (disk.MovingLegacy) moveLegacyRequested = false;
            if (result.Progress is {} count)
            {
                publish.Enabled = !disk.Published && count.Unavailable == 0 && count.Complete == count.Total;
                UpdateProgress(count, disk.Published ? "照合が完了しました。" : "原本の準備が完了しました。");
            }
            else
            {
                publish.Enabled = true;
                status.Text = "切り替えを再開できます。";
            }
        }
        catch (Exception error) when (Expected(error)) { status.Text = SafeMessage(error); }
        finally { busy = false; check.Enabled = true; }
    }

    private void UpdateProgress(WindowsMirrorProgress value, string label)
    {
        progress.Maximum = Math.Max(1, value.Total);
        progress.Value = value.Complete;
        status.Text = $"{label}\r\n確認済み {value.Complete:N0} / {value.Total:N0} 件"
            + (value.Unavailable > 0 ? $"\r\n一覧で確認できないため保持中 {value.Unavailable:N0} 件" : "");
    }

    private async Task PublishAsync()
    {
        if (busy || MessageBox.Show(this, "旧版の同期を停止し、旧端末の書き込み可能な認可を失効します。準備済みの原本をドライブ直下へ配置します。",
            Text, MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) return;
        busy = true;
        publish.Enabled = check.Enabled = false;
        try
        {
            var reg = registrationFile.Load();
            var workspace = new WindowsMirrorWorkspace(reg);
            workspace.CheckPublication();
            using var transport = WindowsDeviceClient.CreateTransport();
            using var readOnly = new WindowsDeviceClient(transport, reg);
            _ = await readOnly.ReadKeysAsync(life.Token);
            await StopLegacyAsync(reg, life.Token);
            if (!workspace.PublicationPending)
            {
                var pending = new Progress<WindowsMirrorProgress>(p => UpdateProgress(p, "最終差分を確認しています。"));
                var refreshed = await Task.Run(() => SyncWorkspaceAsync(reg, workspace, pending, life.Token), life.Token);
                if (refreshed.Unavailable > 0 || refreshed.Complete != refreshed.Total)
                    throw new IOException("確認待ちの原本を解決するまで切り替えを保留します。");
            }
            await workspace.PublishAsync(life.Token);
            status.Text = "ドライブ直下への切り替えが完了しました。";
        }
        catch (Exception error) when (Expected(error)) { status.Text = SafeMessage(error); }
        finally { busy = false; check.Enabled = true; }
        if (status.Text == "ドライブ直下への切り替えが完了しました。") await RefreshAsync();
    }

    private static async Task<WindowsMirrorProgress> SyncWorkspaceAsync(WindowsDeviceRegistration registration, WindowsMirrorWorkspace workspace,
        IProgress<WindowsMirrorProgress> report, CancellationToken token, bool moveLegacy = false)
    {
        using var transport = WindowsDeviceClient.CreateTransport();
        using var device = new WindowsDeviceClient(transport, registration);
        using var key = WindowsPrivateKey.Open(registration.DataKeyId);
        var anchor = registration with { Destination = workspace.Staging, RootFileId = WindowsFileState.Read(workspace.Staging).Id };
        var catalog = new LocalSyncCatalog(Path.Combine(workspace.Work, "catalog.json"), anchor);
        var synchronizer = new WindowsCatalogSynchronizer(new WindowsCatalogClient(device), catalog);
        var engine = new WindowsMirrorEngine(workspace.Work, () => workspace.Target, workspace.Verify, device, synchronizer, key,
            WindowsMirrorWorkspace.ProtectNew);
        LocalSyncSnapshot? legacy = null;
        if (!workspace.Published)
        {
            if (moveLegacy && !workspace.MovingLegacy)
            {
                var old = WindowsDeviceRegistrationFile.ForCurrentUser().Load();
                if (old.MirrorReadOnly || !workspace.UsesLegacyVolume(old.Volume))
                    throw new IOException("移動元となる旧版の同期フォルダを確認できません。");
                if (await ReadLegacyAsync(token) is null)
                    throw new IOException("旧版の保存記録を確認できません。");
                _ = await device.ReadKeysAsync(token);
                await synchronizer.RefreshAsync(token);
                await StopLegacyAsync(registration, token);
                await workspace.EnableLegacyMovesAsync(token);
            }
            legacy = await ReadLegacyAsync(token);
        }
        return await engine.SyncAsync((id, version, size, cancellation) =>
            workspace.CopySeedAsync(legacy, id, version, size, cancellation), report, token);
    }

    private static async Task<LocalSyncSnapshot?> ReadLegacyAsync(CancellationToken token)
    {
        var file = WindowsDeviceRegistrationFile.ForCurrentUser();
        if (!file.Exists) return null;
        var registration = file.Load();
        if (registration.RootFileId is null || registration.MirrorReadOnly) return null;
        var legacy = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TCloud", "Windows", "catalog.json");
        return await new LocalSyncCatalog(legacy, registration).LoadAsync(token);
    }

    private static async Task StopLegacyAsync(WindowsDeviceRegistration mirror, CancellationToken token)
    {
        var file = WindowsDeviceRegistrationFile.ForCurrentUser();
        if (!file.Exists) return;
        var legacy = file.Load();
        if (legacy.Volume.GuidPath != mirror.Volume.GuidPath || legacy.Volume.SerialNumber != mirror.Volume.SerialNumber) return;
        var sid = System.Security.Principal.WindowsIdentity.GetCurrent().User!.Value;
        try { using var stop = EventWaitHandle.OpenExisting(@"Local\TCloud.Windows.Quit." + sid); stop.Set(); }
        catch (WaitHandleCannotBeOpenedException) { }
        var basePath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TCloud", "Windows", "app") + "\\";
        using var wait = CancellationTokenSource.CreateLinkedTokenSource(token);
        wait.CancelAfter(TimeSpan.FromSeconds(60));
        foreach (var process in Process.GetProcessesByName("TCloud.Sync.Host"))
        {
            using (process)
            {
                if (process.Id != Environment.ProcessId && process.MainModule?.FileName.StartsWith(basePath, StringComparison.OrdinalIgnoreCase) == true)
                    await process.WaitForExitAsync(wait.Token);
            }
        }
        using (var startup = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", writable: true))
            startup?.DeleteValue("TCloud.Windows", throwOnMissingValue: false);
        using var transport = WindowsDeviceClient.CreateTransport();
        using var device = new WindowsDeviceClient(transport, legacy);
        await device.RevokeAsync(token);
    }

    private static bool Expected(Exception error) => error is IOException or ArgumentException or System.ComponentModel.Win32Exception
        or HttpRequestException or OperationCanceledException or UnauthorizedAccessException or CryptographicException or System.Text.Json.JsonException
        or InvalidOperationException;

    private static string SafeMessage(Exception error) => error switch
    {
        WindowsEnrollmentHttpException or WindowsDeviceRevokedException or InvalidDataException => error.Message,
        OperationCanceledException => "処理を中断しました。必要に応じてもう一度実行してください。",
        IOException => error.Message,
        HttpRequestException => "通信またはサービスの応答を確認できません。再試行します。",
        _ => "端末の認可または保存先を確認できません。"
    };
}
