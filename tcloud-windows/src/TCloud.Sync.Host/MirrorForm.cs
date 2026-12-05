using System.Diagnostics;
using System.Security.Cryptography;
using TCloud.Sync.Windows;

namespace TCloud.Sync.Host;

internal sealed class MirrorForm : Form
{
    private readonly WindowsDeviceRegistrationFile registrationFile;
    private readonly Button choose = new() { Text = "外付けドライブを選ぶ", Width = 364, Height = 34 };
    private readonly Button enroll = new() { Text = "パスキーでログイン", Width = 364, Height = 44, Enabled = false };
    private readonly Button history = new() { Text = "同期履歴", Width = 364, Height = 36, Enabled = false };
    private readonly Button setupDiary = new() { Text = "日記写真を登録", Width = 364, Height = 32, Enabled = false };
    private readonly Label diaryStatus = new() { Width = 364, Height = 64 };
    private readonly Button check = new() { Text = "今すぐ照合", Width = 174, Height = 34, Enabled = false };
    private readonly Button open = new() { Text = "HDDを開く", Width = 174, Height = 34, Enabled = false };
    private readonly Label status = new() { Width = 364, Height = 95, Text = "外付けNTFSドライブを選択してください。" };
    private readonly Label selected = new() { Width = 364, Height = 32 };
    private readonly ProgressBar progress = new() { Width = 364, Height = 12 };
    private readonly System.Windows.Forms.Timer timer = new() { Interval = 60_000 };
    private readonly CancellationTokenSource life = new();
    private readonly NotifyIcon tray;
    private readonly string diaryRegistrationPath;
    private Task diaryRefresh=Task.CompletedTask;
    private CancellationTokenSource? diaryCancellation;
    private bool diaryPairing;
    private bool changingDrive;
    private string? staging;
    private string? destination;
    private WindowsMirrorWorkspace? currentWorkspace;
    private bool busy;
    private bool exit;
    private bool historyOpen;

    public MirrorForm(string data, bool background, bool preview = false)
    {
        registrationFile = new WindowsDeviceRegistrationFile(Path.Combine(data, "device.dat"));
        diaryRegistrationPath=Path.Combine(data,"diary-photo-device.json");
        Text = "T-Cloud HDD閲覧専用同期";
        ClientSize = new(500, 650);
        MinimumSize = MaximumSize = Size;
        StartPosition = FormStartPosition.CenterScreen;
        Font = new("Yu Gothic UI", 10);
        BackColor = Color.FromArgb(244, 246, 243);
        ForeColor = Color.FromArgb(41, 56, 49);
        var card = new FlowLayoutPanel { Location = new(30, 26), Size = new(440, 595), Padding = new(36, 24, 36, 24),
            BackColor = Color.White, FlowDirection = FlowDirection.TopDown, WrapContents = false };
        var inline = new FlowLayoutPanel { Width = 364, Height = 40, Margin = new(0), WrapContents = false };
        inline.Controls.AddRange([check, open]);
        card.Controls.AddRange([new Label { Text = "T-Cloud", Width = 364, Height = 48, Font = new(Font.FontFamily, 20, FontStyle.Bold) },
            new Label { Text = "パスキーを使ってログインしてください。", Width = 364, Height = 32 },
            enroll, choose, selected, progress, status, inline, history, setupDiary, diaryStatus]);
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
        choose.Click += async (_, _) =>
        {
            if (changingDrive||diaryPairing||busy) return;
            changingDrive=true;
            try
            {
                diaryCancellation?.Cancel();
                await diaryRefresh;
                Choose();
            }
            finally { changingDrive=false; }
            if (registrationFile.Exists) await RefreshAsync();
        };
        enroll.Click += async (_, _) => await EnrollAsync();
        check.Click += async (_, _) => await RefreshAsync();
        open.Click += (_, _) =>
        {
            if (destination is not null) Process.Start(new ProcessStartInfo(destination) { UseShellExecute = true });
        };
        history.Click += async (_, _) => await ShowHistoryAsync();
        setupDiary.Click += async (_, _) => await BeginDiaryAsync();
        timer.Tick += async (_, _) => await RefreshAsync();
        Shown += async (_, _) =>
        {
            if (!preview && registrationFile.Exists)
            {
                SetRegistered();
                if (background) Hide();
                timer.Start();
                await RefreshAsync();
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
        if (check.Bottom > row.ClientSize.Height || open.Bottom > row.ClientSize.Height || open.Right > row.ClientSize.Width
            || diaryStatus.Bottom > diaryStatus.Parent!.ClientSize.Height)
            throw new InvalidOperationException("HDD同期操作が表示領域からはみ出しています。");
        foreach (var phase in new[] {DiaryPhotoSyncPhase.ReadingCatalog,DiaryPhotoSyncPhase.ApplyingPhotos})
        {
            UpdateDiaryProgress(new("tanaka-household",phase,1804,2450));
            var measured=TextRenderer.MeasureText(diaryStatus.Text,diaryStatus.Font,diaryStatus.ClientSize,TextFormatFlags.WordBreak);
            if(measured.Height>diaryStatus.ClientSize.Height)
                throw new InvalidOperationException($"Diary progress {phase}: measured {measured.Height}px, available {diaryStatus.ClientSize.Height}px.");
        }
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
                currentWorkspace = null;
                history.Enabled = false;
                setupDiary.Enabled = false;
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
            timer.Start();
            await RefreshAsync();
        }
        else choose.Enabled = enroll.Enabled = true;
    }

    private async Task RefreshAsync()
    {
        if (changingDrive || exit || !registrationFile.Exists) return;
        var diaryScheduled = ScheduleDiaryOnOwnedRoot();
        if (busy) return;
        busy = true;
        check.Enabled = false;
        WindowsMirrorWorkspace? disk = null;
        var report = new Progress<WindowsMirrorProgress>(p => UpdateProgress(p, "原本を照合しています。"));
        try
        {
            if (currentWorkspace is null && File.Exists(diaryRegistrationPath))
                diaryStatus.Text = "日記写真の保存先を確認しています。";
            var opened = await Task.Run(() =>
            {
                var registration = registrationFile.Load();
                return (Registration: registration, Disk: new WindowsMirrorWorkspace(registration));
            }, life.Token);
            disk = opened.Disk;
            UpdateWorkspace(disk);
            if (!diaryScheduled) diaryScheduled = ScheduleDiaryOnOwnedRoot();

            var synced = await Task.Run(async () =>
            {
                var result = await SyncWorkspaceAsync(opened.Registration, opened.Disk, report, life.Token);
                if (!opened.Disk.Published && result.Unavailable == 0 && result.Complete == result.Total)
                    await opened.Disk.PublishAsync(life.Token);
                return result;
            }, life.Token);
            UpdateWorkspace(disk);
            UpdateProgress(synced, disk.Published ? "照合が完了しました。" : "原本を準備しています。");
        }
        catch (Exception error) when (Expected(error))
        {
            status.Text = SafeMessage(error);
            UpdateWorkspace(disk);
            if (disk is null && File.Exists(diaryRegistrationPath))
                diaryStatus.Text = "日記写真は保存先の確認を待っています。";
        }
        finally
        {
            busy = false;
            check.Enabled = true;
            if (!exit && !diaryScheduled && currentWorkspace is {} ready) StartDiaryRefresh(ready);
        }
    }

    private void UpdateWorkspace(WindowsMirrorWorkspace? disk)
    {
        currentWorkspace = disk is {Published: true} ? disk : null;
        destination = currentWorkspace?.Target;
        selected.Text = disk is null ? "" : "保存先 " + Path.GetPathRoot(disk.Target);
        open.Enabled = currentWorkspace is not null;
        history.Enabled = currentWorkspace is not null && !historyOpen;
        setupDiary.Enabled = currentWorkspace is not null && !diaryPairing;
    }

    private bool ScheduleDiaryOnOwnedRoot()
    {
        // Allocate a new Diary root after the T-Cloud pass. Existing roots already have their own verified workspace.
        if (currentWorkspace is not {} disk || !WindowsDiaryPhotoMirror.OwnsRoot(disk)) return false;
        StartDiaryRefresh(disk);
        return true;
    }

    private async Task BeginDiaryAsync()
    {
        if (currentWorkspace is null || diaryPairing || changingDrive || !setupDiary.Enabled) return;
        diaryPairing=true;
        setupDiary.Enabled = false;
        try
        {
            diaryCancellation?.Cancel();
            await diaryRefresh;
            var pair=await WindowsDiaryPhotoClient.BeginAsync(diaryRegistrationPath,life.Token);
            diaryStatus.Text="日記写真の確認コード "+pair.Code;
            Process.Start(new ProcessStartInfo(pair.Address.AbsoluteUri) {UseShellExecute=true});
        }
        catch (Exception error) when (Expected(error)) { diaryStatus.Text=SafeMessage(error); }
        finally { diaryPairing=false; setupDiary.Enabled=currentWorkspace is not null; }
    }

    private void StartDiaryRefresh(WindowsMirrorWorkspace workspace)
    {
        if (diaryPairing || changingDrive || !diaryRefresh.IsCompleted || !File.Exists(diaryRegistrationPath)) return;
        diaryCancellation?.Dispose();
        diaryCancellation=CancellationTokenSource.CreateLinkedTokenSource(life.Token);
        diaryRefresh=RefreshDiaryAsync(workspace,diaryCancellation.Token);
    }

    private async Task RefreshDiaryAsync(WindowsMirrorWorkspace workspace,CancellationToken token)
    {
        try
        {
            var registration=await WindowsDiaryPhotoClient.LoadAsync(diaryRegistrationPath,token);
            if (registration is null) return;
            if (registration.Approved) diaryStatus.Text="日記写真の端末認可を確認しています。";
            else if (!diaryStatus.Text.StartsWith("日記写真の確認コード ",StringComparison.Ordinal))
                diaryStatus.Text="日記写真の初回登録を確認しています。";
            var progress=new Progress<DiaryPhotoSyncProgress>(UpdateDiaryProgress);
            var count=await Task.Run(async()=>{
                using var client=new WindowsDiaryPhotoClient(registration);
                return await new WindowsDiaryPhotoMirror(workspace).SyncAsync(client,token,progress);
            },token);
            if (!registration.Approved) await WindowsDiaryPhotoClient.MarkApprovedAsync(diaryRegistrationPath,registration,token);
            diaryStatus.Text=count==0?"日記写真の照合が完了しました。":$"日記写真の変更 {count:N0} 件を照合しました。";
            setupDiary.Text="日記写真の登録を更新";
        }
        catch (HttpRequestException error) when (error.StatusCode==System.Net.HttpStatusCode.Forbidden)
        {
            if (!diaryStatus.Text.StartsWith("日記写真の確認コード ",StringComparison.Ordinal))
                diaryStatus.Text="日記写真の登録・認可の確認を待っています。";
        }
        catch (HttpRequestException error) when (error.StatusCode==System.Net.HttpStatusCode.Conflict)
        {
            diaryStatus.Text="日記写真の一覧を待っています。自動で再試行します。";
        }
        catch (HttpRequestException)
        {
            diaryStatus.Text="日記写真の通信を確認できません。自動で再試行します。";
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        catch (Exception error) when (Expected(error)) { diaryStatus.Text=SafeMessage(error); }
    }

    private void UpdateDiaryProgress(DiaryPhotoSyncProgress progress)
    {
        var owner=WindowsDiaryPhotoMirror.HouseholdName(progress.Household);
        diaryStatus.Text=progress.Phase switch
        {
            DiaryPhotoSyncPhase.ReadingCatalog=>$"{owner}の日記写真一覧を確認中\r\n確認済み {progress.Completed:N0} 記事",
            _ when progress.Total==0=>$"日記写真の変更を反映中（{owner}）",
            _=>$"{owner}の日記写真を保存・照合中\r\n確認済み {progress.Completed:N0} / {progress.Total:N0} 枚"
        };
    }

    private async Task ShowHistoryAsync()
    {
        if (historyOpen || currentWorkspace is not {} disk) return;
        historyOpen = true;
        history.Enabled = false;
        try
        {
            var entries = await Task.Run(async () =>
            {
                disk.Verify();
                return await new WindowsMirrorHistory(disk.Work).ReadAsync(life.Token);
            }, life.Token);
            using var window = new MirrorHistoryForm(entries);
            window.ShowDialog(this);
        }
        catch (Exception error) when (Expected(error)) { status.Text = SafeMessage(error); }
        finally
        {
            historyOpen = false;
            history.Enabled = currentWorkspace is not null;
        }
    }

    private void UpdateProgress(WindowsMirrorProgress value, string label)
    {
        progress.Maximum = Math.Max(1, value.Total);
        progress.Value = value.Complete;
        status.Text = $"{label}\r\n確認済み {value.Complete:N0} / {value.Total:N0} 件"
            + (value.Unavailable > 0 ? $"\r\n一覧で確認できないため保持中 {value.Unavailable:N0} 件" : "");
    }

    private static async Task<WindowsMirrorProgress> SyncWorkspaceAsync(WindowsDeviceRegistration registration,
        WindowsMirrorWorkspace workspace, IProgress<WindowsMirrorProgress> report, CancellationToken token)
    {
        using var transport = WindowsDeviceClient.CreateTransport();
        using var device = new WindowsDeviceClient(transport, registration);
        using var key = WindowsPrivateKey.Open(registration.DataKeyId);
        if (!workspace.Published && workspace.PublicationPending)
        {
            _ = await device.ReadKeysAsync(token);
            await workspace.PublishAsync(token);
        }
        var anchor = registration with { Destination = workspace.Staging, RootFileId = WindowsFileState.Read(workspace.Staging).Id };
        var catalog = new LocalSyncCatalog(Path.Combine(workspace.Work, "catalog.json"), anchor);
        var synchronizer = new WindowsCatalogSynchronizer(new WindowsCatalogClient(device), catalog);
        var engine = new WindowsMirrorEngine(workspace.Work, () => workspace.Target, workspace.Verify, device, synchronizer, key,
            WindowsMirrorWorkspace.ProtectNew, WindowsDiaryPhotoMirror.OwnsRoot(workspace) ? "日記" : null);
        return await engine.SyncAsync(report, token);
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
