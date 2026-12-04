using System.Globalization;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace TCloud.Sync.Windows;

public sealed record DiaryPhotoRegistration(string Id, string SigningKey, string EncryptionKey, long Issued, bool Approved = false);
internal sealed record DiaryPhotoGrant(string Household, long Epoch, string Wrapped);
internal sealed record DiaryPhotoIndex(string Nonce, string Ciphertext);
internal sealed record DiaryPhotoRow(string Id, long Revision, long Epoch, string[] PhotoIds, DiaryPhotoIndex? Envelope);
internal sealed record DiaryPhotoPage(long Sequence, DiaryPhotoRow[] Items, string? Next);
internal sealed record DiaryPhotoFile(string Id, string FileName, long Size, string Key);
internal sealed record DiaryPhotoEntry(string Date, DiaryPhotoFile[] Photos);

public sealed class WindowsDiaryPhotoClient : IDisposable
{
    public const string Origin = "https://diary.tanaka-note.com";
    private const string Api = "/diary/api/hdd-photos/";
    internal static readonly string[] Households = ["tanaka-household", "chiharu-household"];
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly HttpClient transport;
    private readonly DiaryPhotoRegistration registration;

    public WindowsDiaryPhotoClient(DiaryPhotoRegistration registration)
        : this(registration,new HttpClient(new SocketsHttpHandler {AllowAutoRedirect=false}) {Timeout=TimeSpan.FromMinutes(2)}) { }

    internal WindowsDiaryPhotoClient(DiaryPhotoRegistration registration,HttpClient transport)
    {
        this.registration=registration;
        this.transport=transport;
    }

    public static async Task<(Uri Address, string Code)> BeginAsync(string stateFile, CancellationToken token)
    {
        var current=await LoadAsync(stateFile,token);
        if(current is {Approved:false} && DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()-current.Issued is >=0 and <14*60_000)
        {
            using var existing=OpenEncryptionKey(current.EncryptionKey);
            return PairAddress(current,existing);
        }
        var registration = new DiaryPhotoRegistration(Guid.NewGuid().ToString("N"),
            RandomNumberGenerator.GetHexString(64), RandomNumberGenerator.GetHexString(64),
            DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
        WindowsDeviceKey.Create(registration.SigningKey);
        (Uri Address,string Code) result;
        try
        {
            using var rsa = CreateEncryptionKey(registration.EncryptionKey);
            result=PairAddress(registration,rsa);
            await WindowsAtomicState.SaveAsync(stateFile, registration, token);
        }
        catch
        {
            RetireKeys(registration);
            throw;
        }
        if(current is not null)
        {
            try { RetireKeys(current); }
            catch(CryptographicException) { /* The previous record is no longer selected. */ }
        }
        return result;
    }

    private static (Uri Address,string Code) PairAddress(DiaryPhotoRegistration registration,RSA rsa)
    {
        var parameters=rsa.ExportParameters(false);
        var signatureKey=WindowsDeviceKey.PublicKey(registration.SigningKey);
        var modulus=Encode(parameters.Modulus!);
        var pairing = JsonSerializer.SerializeToUtf8Bytes(new
        {
            id = registration.Id, issued = registration.Issued, publicKey = signatureKey,
            encryptionKey = new { kty = "RSA", n = modulus, e = Encode(parameters.Exponent!) }
        });
        var codeInput=Encoding.UTF8.GetBytes(string.Join('\n',registration.Id,
            signatureKey.GetProperty("x").GetString(),signatureKey.GetProperty("y").GetString(),modulus));
        var code=Convert.ToHexString(SHA256.HashData(codeInput).AsSpan(0,4));
        return (new Uri(Origin + "/diary/#hdd-photo-sync=" + Encode(pairing)), code);
    }

    internal static void RetireKeys(DiaryPhotoRegistration registration)
    {
        WindowsDeviceKey.Delete(registration.SigningKey);
        DeleteEncryptionKey(registration.EncryptionKey);
    }

    public static Task<DiaryPhotoRegistration?> LoadAsync(string path, CancellationToken token) =>
        WindowsAtomicState.LoadAsync<DiaryPhotoRegistration>(path, token);

    public static Task MarkApprovedAsync(string path, DiaryPhotoRegistration registration, CancellationToken token) =>
        WindowsAtomicState.SaveAsync(path, registration with { Approved = true }, token);

    internal async Task<Dictionary<string, (long Epoch, byte[] Key)>> KeysAsync(CancellationToken token)
    {
        using var response = await GetAsync("keys", token);
        using var keys = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(token), cancellationToken: token);
        using var rsa = OpenEncryptionKey(registration.EncryptionKey);
        var result = new Dictionary<string, (long, byte[])>(StringComparer.Ordinal);
        try
        {
            foreach (var entry in keys.RootElement.GetProperty("keys").EnumerateArray())
            {
                var grant = entry.Deserialize<DiaryPhotoGrant>(Json)!;
                if (!Households.Contains(grant.Household) || grant.Epoch < 1 || result.ContainsKey(grant.Household))
                    throw new InvalidDataException("日記写真の鍵の対象が一致しません。");
                var key = rsa.Decrypt(WindowsPasskey.Decode(grant.Wrapped,384,384), RSAEncryptionPadding.OaepSHA256);
                result.Add(grant.Household,(grant.Epoch,key));
                if (key.Length != 32) throw new InvalidDataException("日記写真の鍵が不正です。");
            }
            if (result.Count != Households.Length) throw new InvalidDataException("日記写真の鍵を確認できません。");
            return result;
        }
        catch
        {
            foreach (var item in result.Values) CryptographicOperations.ZeroMemory(item.Item2);
            throw;
        }
    }

    internal async Task<DiaryPhotoPage> CatalogAsync(string household,long since,long at,string after,CancellationToken token)
    {
        using var response = await GetAsync(FormattableString.Invariant($"catalog?household={household}&since={since}&at={at}&after={after}"), token);
        return await JsonSerializer.DeserializeAsync<DiaryPhotoPage>(await response.Content.ReadAsStreamAsync(token),Json,token)
            ?? throw new InvalidDataException("日記写真の一覧を取得できません。");
    }

    internal static DiaryPhotoEntry OpenIndex(string household, DiaryPhotoRow row, byte[] key)
    {
        var index=row.Envelope ?? throw new InvalidDataException("日記写真の一覧が未準備です。");
        var binding=Encoding.UTF8.GetBytes(FormattableString.Invariant($"T-ROOM Diary HDD photo index v1\n{household}\n{row.Id}\n{row.Revision}\n{row.Epoch}"));
        var plaintext=Decrypt(key, WindowsPasskey.Decode(index.Nonce,12,12), Decode(index.Ciphertext, 1_200_000),binding);
        try
        {
            var entry=JsonSerializer.Deserialize<DiaryPhotoEntry>(plaintext,Json) ?? throw new InvalidDataException("日記写真の一覧が不正です。");
            if (!entry.Photos.Select(photo=>photo.Id).SequenceEqual(row.PhotoIds) || row.PhotoIds.Distinct().Count()!=row.PhotoIds.Length
                || !DateOnly.TryParseExact(entry.Date,"yyyy-MM-dd",CultureInfo.InvariantCulture,DateTimeStyles.None,out _))
                throw new InvalidDataException("日記写真の参照または日付が一致しません。");
            return entry;
        }
        finally { CryptographicOperations.ZeroMemory(plaintext); }
    }

    internal async Task<byte[]> OriginalAsync(string household, DiaryPhotoRow row, DiaryPhotoFile photo, CancellationToken token)
    {
        if (!Guid.TryParseExact(photo.Id,"D",out _) || photo.Size is < 1 or > 64 * 1024 * 1024)
            throw new InvalidDataException("日記写真の原本情報が不正です。");
        using var response=await GetAsync(FormattableString.Invariant($"original?household={household}&id={row.Id}&rev={row.Revision}&photo={photo.Id}"),token);
        var storedSize=checked((int)photo.Size+33);
        if (response.Content.Headers.ContentLength is {} length&&length!=storedSize)
            throw new InvalidDataException("日記写真の暗号文サイズが一致しません。");
        var stored=new byte[storedSize];
        await using var source=await response.Content.ReadAsStreamAsync(token);
        await source.ReadExactlyAsync(stored,token);
        if (await source.ReadAsync(new byte[1],token)!=0)
            throw new InvalidDataException("日記写真の取得サイズが一致しません。");
        return OpenOriginal(household,photo,stored);
    }

    internal static byte[] OpenOriginal(string household,DiaryPhotoFile photo,byte[] stored)
    {
        if (stored.Length<33 || stored.Length-33!=photo.Size || !Guid.TryParseExact(photo.Id,"D",out _)
            || !Households.Contains(household) || !stored.AsSpan(0,5).SequenceEqual("TDPH\x01"u8))
            throw new InvalidDataException("日記写真の暗号化形式が不正です。");
        var key=WindowsPasskey.Decode(photo.Key,32,32);
        try
        {
            // The Diary Web codec serializes these fields in ordinal key order.
            var binding=Encoding.UTF8.GetBytes($"{{\"household\":\"{household}\",\"id\":\"{photo.Id}\",\"kind\":\"original\",\"protocol\":\"T-lain diary photo\",\"version\":1}}");
            return Decrypt(key,stored.AsSpan(5,12),stored.AsSpan(17),binding);
        }
        finally { CryptographicOperations.ZeroMemory(key); }
    }

    private async Task<HttpResponseMessage> GetAsync(string route,CancellationToken token)
    {
        using var request=new HttpRequestMessage(HttpMethod.Get,Origin+Api+route);
        var uri=request.RequestUri!;
        var stamp=DateTimeOffset.UtcNow.ToUnixTimeSeconds().ToString(CultureInfo.InvariantCulture);
        var proof=Encoding.UTF8.GetBytes($"T-ROOM Diary HDD device v1\n{registration.Id}\n{stamp}\nGET\n{uri.PathAndQuery}");
        using var key=WindowsDeviceKey.Open(registration.SigningKey);
        request.Headers.Add("X-Diary-HDD-Device",registration.Id);
        request.Headers.Add("X-Diary-HDD-Time",stamp);
        request.Headers.Add("X-Diary-HDD-Proof",Encode(key.SignData(proof,HashAlgorithmName.SHA256,DSASignatureFormat.IeeeP1363FixedFieldConcatenation)));
        var response=await transport.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,token);
        if (response.IsSuccessStatusCode) return response;
        var status=response.StatusCode;
        response.Dispose();
        throw new HttpRequestException(status==HttpStatusCode.Forbidden
            ? "日記写真の端末認可を確認できません。"
            : "日記写真の準備または接続を待っています。",null,status);
    }

    private static byte[] Decrypt(byte[] key, ReadOnlySpan<byte> nonce, ReadOnlySpan<byte> encrypted, byte[] binding)
    {
        if (encrypted.Length<16) throw new InvalidDataException("日記写真の暗号文が不正です。");
        var plain=new byte[encrypted.Length-16];
        try
        {
            using var aes=new AesGcm(key,16);
            aes.Decrypt(nonce,encrypted[..^16],encrypted[^16..],plain,binding);
            return plain;
        }
        catch { CryptographicOperations.ZeroMemory(plain); throw; }
    }

    private static RSACng CreateEncryptionKey(string id)
    {
        var parameters=new CngKeyCreationParameters { KeyUsage=CngKeyUsages.Decryption, ExportPolicy=CngExportPolicies.None };
        parameters.Parameters.Add(new CngProperty("Length",BitConverter.GetBytes(3072),CngPropertyOptions.None));
        using var key=CngKey.Create(CngAlgorithm.Rsa,EncryptionKeyName(id),parameters);
        return new RSACng(key);
    }

    private static RSACng OpenEncryptionKey(string id)
    {
        using var key=CngKey.Open(EncryptionKeyName(id),CngProvider.MicrosoftSoftwareKeyStorageProvider,CngKeyOpenOptions.Silent);
        if (key.IsMachineKey || key.ExportPolicy!=CngExportPolicies.None || key.KeyUsage!=CngKeyUsages.Decryption || key.KeySize!=3072)
            throw new CryptographicException("日記写真の端末鍵が不正です。");
        return new RSACng(key);
    }

    private static void DeleteEncryptionKey(string id)
    {
        if (!CngKey.Exists(EncryptionKeyName(id))) return;
        using var key=CngKey.Open(EncryptionKeyName(id));
        key.Delete();
    }

    private static string EncryptionKeyName(string id) => id.Length==64&&id.All(char.IsAsciiHexDigit)
        ? "TCloud.Windows.DiaryPhoto." + id : throw new InvalidDataException("日記写真の端末鍵IDが不正です。");
    private static byte[] Decode(string value,int largest) => WindowsPasskey.Decode(value,16,largest);
    private static string Encode(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+','-').Replace('/','_');
    public void Dispose() => transport.Dispose();
}
