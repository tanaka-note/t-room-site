using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using TCloud.Sync.Windows;

internal static class WindowsMirrorTests
{
    public static async Task ReadOnlyRoundTrip()
    {
        var directory = Path.Combine(Path.GetTempPath(), "tcloud-mirror-tests-" + Guid.NewGuid().ToString("N"));
        var target = Path.Combine(directory, "visible");
        var work = Path.Combine(directory, "work");
        Directory.CreateDirectory(target);
        Directory.CreateDirectory(work);
        var hardware = VolumeInspector.ValidateDestination(target, []);
        var signer = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        WindowsDeviceKey.Create(signer);
        try
        {
            var registration = new WindowsDeviceRegistration(1, Guid.NewGuid().ToString("N"), new string('b', 64),
                signer, new string('a', 64), target, hardware, WindowsFileState.Read(target).Id, MirrorReadOnly: true);
            using var rsa = RSA.Create(2048);
            var catalogSource = new Catalog();
            byte[] bytes = [1, 2, 3, 4];
            var downloadCount = 0;
            var access = "mirror-read-only";
            using var handler = new DeviceClientTests.DeviceHandler(registration) { Data = request =>
            {
                var route = request.RequestUri!.AbsoluteUri[WindowsDeviceClient.BaseUrl.Length..];
                if (route == "keys")
                    return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(new {
                        scopeHash = registration.ScopeHash, accessMode = access, folderKeys = Array.Empty<object>() }) };
                Check(request.Method == HttpMethod.Get && route == "content/15", "only expected read requests arrived");
                downloadCount++;
                var range = request.Headers.Range!.Ranges.Single();
                var from = range.From!.Value;
                var to = range.To!.Value;
                var response = new HttpResponseMessage(HttpStatusCode.PartialContent) { Content = new ByteArrayContent(bytes) };
                response.Content.Headers.ContentRange = new ContentRangeHeaderValue(from, to, bytes.Length);
                response.Headers.ETag = new("\"origin-version\"");
                return response;
            } };
            using var transport = new HttpClient(handler);
            using var device = new WindowsDeviceClient(transport, registration);
            var catalog = new LocalSyncCatalog(Path.Combine(work, "cloud.json"), registration);
            var synchronizer = new WindowsCatalogSynchronizer(catalogSource, catalog);
            var engine = new WindowsMirrorEngine(work, () => target, () => {}, device, synchronizer, rsa);
            await Throws<InvalidOperationException>(async () => { using var response = await device.SendDataAsync("windows-updates", HttpMethod.Post); });
            catalogSource.Set(1, Folder(1, "first"), FileItem(1, "notes.txt", 'c'));
            var old = Path.Combine(target, "first", "notes.txt");
            var history = new WindowsMirrorHistory(work);
            access = "sync";
            await Throws<CryptographicException>(async () => { await engine.SyncAsync(); });
            Check(!File.Exists(old) && (await history.ReadAsync(default)).Count == 0, "a legacy grant cannot create a mirror");
            access = "mirror-read-only";
            var verified = await engine.SyncAsync();
            Check(verified.Complete == 1 && verified.Total == 1 && bytes.SequenceEqual(File.ReadAllBytes(old)) && downloadCount == 1,
                "initial placement downloads the verified original");
            var initial = (await history.ReadAsync(default)).Single();
            Check(initial.Kind == MirrorChangeKind.Downloaded && initial.Path == Path.Combine("first","notes.txt"),
                "history reports the downloaded file");
            await engine.SyncAsync();
            Check((await history.ReadAsync(default)).Count == 1 && downloadCount == 1, "unchanged files are not downloaded or logged again");
            var oldId = WindowsFileState.Read(old).Id;
            var unrelated = Path.Combine(target, "unrelated.txt");
            await File.WriteAllTextAsync(unrelated, "keep this");
            catalogSource.Set(2, Folder(2, "second"), FileItem(1, "notes.txt", 'c'));
            await engine.SyncAsync();
            var current = Path.Combine(target, "second", "notes.txt");
            Check(!Directory.Exists(Path.GetDirectoryName(old)) && WindowsFileState.Read(current).Id == oldId, "move follows stable IDs without downloading");

            var moved = (await history.ReadAsync(default)).Single(item => item.Kind == MirrorChangeKind.Moved);
            Check(moved.PreviousPath == Path.Combine("first", "notes.txt") && moved.Path == Path.Combine("second", "notes.txt"),
                "history includes both paths after a move");
            catalogSource.Set(3, Folder(2, "second"), FileItem(3, "notes.txt", 'd'));
            bytes = [4, 3, 2, 1];
            await using (var busy = File.Open(current, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                await Throws<UnauthorizedAccessException>(async () => { await engine.SyncAsync(); });
                Check(File.ReadAllBytes(current).SequenceEqual(new byte[]{1,2,3,4}), "sharing violation keeps the old original");
            }
            Check((await history.ReadAsync(default)).Count == 2, "a blocked replacement does not appear in history");
            engine = new WindowsMirrorEngine(work, () => target, () => {}, device, synchronizer, rsa);
            await engine.SyncAsync();
            Check(File.ReadAllBytes(current).SequenceEqual(bytes) && downloadCount == 2, "restart finishes the verified replacement");

            var updated = (await history.ReadAsync(default)).Single(item => item.Kind == MirrorChangeKind.Updated);
            Check(updated.Path == Path.Combine("second", "notes.txt"), "completed replacement is logged exactly once");
            catalogSource.Epoch = new string('2', 32);
            catalogSource.Set(4);
            var unavailable = await engine.SyncAsync();
            Check(unavailable.Unavailable == 1 && File.Exists(current), "omission in a new catalog does not delete a known file");
            catalogSource.Set(5, new WindowsCatalogEntry("file",15,5,"trashed",null,"2026-10-01","operation"),
                new WindowsCatalogEntry("folder",7,5,"trashed",null,"2026-10-01","operation"));
            var historyPath = Path.Combine(work, "history");
            var savedHistory = Path.Combine(work, "history.fixture");
            Directory.Move(historyPath, savedHistory);
            await File.WriteAllTextAsync(historyPath, "synthetic history interruption");
            try
            {
                await Throws<IOException>(async () => { await engine.SyncAsync(); });
                Check(!File.Exists(current) && File.Exists(Path.Combine(work, "delete.json")),
                    "an interrupted delete retains its pending history operation");
            }
            finally
            {
                File.Delete(historyPath);
                Directory.Move(savedHistory, historyPath);
            }
            engine = new WindowsMirrorEngine(work, () => target, () => {}, device, synchronizer, rsa);
            await engine.SyncAsync();
            Check(!Directory.Exists(Path.GetDirectoryName(current)) && File.ReadAllText(unrelated) == "keep this",
                "a confirmed cloud deletion removes only known items");

            var emptyDrive = Path.Combine(directory, "drive-fixture");
            var workspace = Path.Combine(emptyDrive, "._TCloudMirror-fixture");
            Directory.CreateDirectory(workspace);
            WindowsMirrorWorkspace.CheckEmptyRoot(emptyDrive, workspace);
            var unrelatedOnDrive = Path.Combine(emptyDrive, "keep.txt");
            await File.WriteAllTextAsync(unrelatedOnDrive, "original");
            await Throws<IOException>(() => Task.Run(() => WindowsMirrorWorkspace.CheckEmptyRoot(emptyDrive, workspace)));
            Check(File.ReadAllText(unrelatedOnDrive) == "original", "first setup preserves other files on a populated drive");

            var diaryRoot=Path.Combine(target,"日記");
            Directory.CreateDirectory(diaryRoot);
            var diaryPhoto=Path.Combine(diaryRoot,"leave-in-diary.jpg");
            await File.WriteAllTextAsync(diaryPhoto,"diary-only");
            engine=new WindowsMirrorEngine(work,()=>target,()=>{},device,synchronizer,rsa,reservedRoot:"日記");
            catalogSource.Set(6,Folder(6,"日記"),FileItem(6,"cloud.txt",'e'));
            await engine.SyncAsync();
            Check(File.ReadAllText(diaryPhoto)=="diary-only" && File.Exists(Path.Combine(target,"日記~folder7","cloud.txt")),
                "a Cloud folder with the Diary root name stays in the Cloud mirror without touching Diary originals");
        }
        finally
        {
            WindowsDeviceKey.Delete(signer);
            // The entire generated path is this test's private fixture.
            Directory.Delete(directory, recursive: true);
        }
    }

    private static WindowsCatalogEntry Folder(long revision, string name) => new("folder", 7, revision, "present",
        JsonSerializer.SerializeToElement(new { id = 7, parentId = (long?)null, name, cryptoVersion = 0 }), null, null);
    private static WindowsCatalogEntry FileItem(long revision, string name, char version) => new("file", 15, revision, "present",
        JsonSerializer.SerializeToElement(new { id = 15, folderId = 7, name, sizeBytes = 4, cryptoVersion = 0, contentVersion = new string(version,64) }), null, null);

    private sealed class Catalog : IWindowsCatalogSource
    {
        public string Epoch { get; set; } = new('1',32);
        private long revision;
        private WindowsCatalogEntry[] entries = [];
        public void Set(long revision, params WindowsCatalogEntry[] entries) { this.revision = revision; this.entries = entries; }
        public Task<WindowsCatalogStart> StartAsync(CancellationToken token) => Task.FromResult(new WindowsCatalogStart(Epoch, revision));
        public Task<WindowsCatalogPage> PageAsync(WindowsCatalogStart start, long after, bool snapshot, CancellationToken token)
            => Task.FromResult(new WindowsCatalogPage(Epoch, start.Cursor, start.Cursor, true, entries.Where(e => e.Revision > after).ToArray()));
    }

    private static void Check(bool condition, string explanation)
    {
        if (!condition) throw new Exception(explanation);
    }

    private static async Task Throws<T>(Func<Task> callback) where T : Exception
    {
        try { await callback(); }
        catch (T) { return; }
        throw new Exception("Expected " + typeof(T).Name);
    }
}
