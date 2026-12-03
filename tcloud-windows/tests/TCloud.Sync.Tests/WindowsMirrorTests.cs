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
            var calls = 0;
            var seed = async (long id, string version, long size, CancellationToken token) =>
            {
                calls++;
                Check(id == 15 && version == new string('c', 64) && size == bytes.Length, "legacy seed is matched by identity, version and size");
                var copied = Path.Combine(work, "verified.seed");
                await File.WriteAllBytesAsync(copied, bytes, token);
                return new VerifiedOriginal(Stream.Null, Convert.ToHexString(SHA256.HashData(bytes)), copied);
            };
            access = "sync";
            await Throws<CryptographicException>(async () => { await engine.SyncAsync(seed); });
            Check(!File.Exists(old), "a legacy grant cannot create a mirror");
            access = "mirror-read-only";
            var verified = await engine.SyncAsync(seed);
            Check(verified.Complete == 1 && verified.Total == 1 && bytes.SequenceEqual(File.ReadAllBytes(old)) && downloadCount == 0 && calls == 1,
                "initial placement accepts the verified local copy without downloading it");
            var oldId = WindowsFileState.Read(old).Id;
            var unrelated = Path.Combine(target, "unrelated.txt");
            await File.WriteAllTextAsync(unrelated, "keep this");
            catalogSource.Set(2, Folder(2, "second"), FileItem(1, "notes.txt", 'c'));
            await engine.SyncAsync();
            var current = Path.Combine(target, "second", "notes.txt");
            Check(!Directory.Exists(Path.GetDirectoryName(old)) && WindowsFileState.Read(current).Id == oldId, "move follows stable IDs without downloading");

            catalogSource.Set(3, Folder(2, "second"), FileItem(3, "notes.txt", 'd'));
            bytes = [4, 3, 2, 1];
            await using (var busy = File.Open(current, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                await Throws<UnauthorizedAccessException>(async () => { await engine.SyncAsync(); });
                Check(File.ReadAllBytes(current).SequenceEqual(new byte[]{1,2,3,4}), "sharing violation keeps the old original");
            }
            engine = new WindowsMirrorEngine(work, () => target, () => {}, device, synchronizer, rsa);
            await engine.SyncAsync();
            Check(File.ReadAllBytes(current).SequenceEqual(bytes) && downloadCount == 1, "restart finishes the verified replacement");

            catalogSource.Epoch = new string('2', 32);
            catalogSource.Set(4);
            var unavailable = await engine.SyncAsync();
            Check(unavailable.Unavailable == 1 && File.Exists(current), "omission in a new catalog does not delete a known file");
            catalogSource.Set(5, new WindowsCatalogEntry("file",15,5,"trashed",null,"2026-10-01","operation"),
                new WindowsCatalogEntry("folder",7,5,"trashed",null,"2026-10-01","operation"));
            await engine.SyncAsync();
            Check(!Directory.Exists(Path.GetDirectoryName(current)) && File.ReadAllText(unrelated) == "keep this",
                "a confirmed cloud deletion removes only known items");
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
