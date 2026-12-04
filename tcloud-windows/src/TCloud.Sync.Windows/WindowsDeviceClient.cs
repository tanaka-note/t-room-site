using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;

namespace TCloud.Sync.Windows;

public sealed class WindowsDeviceRevokedException() : UnauthorizedAccessException("端末の同期認可が失効しています。保存済みの原本は引き続き利用できます。");
public sealed class WindowsDeviceRegistrationIncompleteException() : InvalidOperationException("端末の初回登録が完了していません。最初の登録を再開してください。保存済み原本は保持されます。");

/// <summary>Windows-only automatic proof renewal; never renews a Web passkey session.</summary>
public sealed class WindowsDeviceClient : IDisposable
{
    private const int MaxAccessLifetimeSeconds = 900;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    public const string BaseUrl = WindowsPasskey.Origin + "/cloud/api/windows-sync/";
    private readonly HttpClient client;
    private readonly WindowsDeviceRegistration registration;
    private readonly SemaphoreSlim renewal = new(1,1);
    private readonly CancellationTokenSource lifetime = new();
    internal SemaphoreSlim ContentReads {get;}=new(2,2);
    private string? accessToken;
    private long expiresAt;
    private bool disposed;

    public WindowsDeviceClient(HttpClient client, WindowsDeviceRegistration registration)
    {
        if (client.DefaultRequestHeaders.Authorization is not null || client.DefaultRequestHeaders.Contains("Cookie")
            || client.DefaultRequestHeaders.Contains("X-TCloud-Session")) throw new ArgumentException("同期には独立した通信設定を使用してください。",nameof(client));
        this.client = client; this.registration = registration;
    }
    public static HttpClient CreateTransport() => new(new HttpClientHandler { AllowAutoRedirect=false, UseCookies=false })
    { Timeout=TimeSpan.FromMinutes(10) };

    public Task<HttpResponseMessage> SendDataAsync(string route, HttpMethod method,
        Func<HttpContent>? content = null, Action<HttpRequestMessage>? configure = null, CancellationToken token = default)
        => SendAsync("data/"+route,method,content,configure,token);

    public async Task<HttpResponseMessage> SendAsync(string route, HttpMethod method,
        Func<HttpContent>? content = null, Action<HttpRequestMessage>? configure = null, CancellationToken token = default)
    {
        ObjectDisposedException.ThrowIf(disposed,this);
        if (registration.MirrorReadOnly && !MirrorRoute(route, method))
            throw new InvalidOperationException("読み取り専用の端末ではこの操作を実行できません。");
        using var linked=CancellationTokenSource.CreateLinkedTokenSource(token,lifetime.Token);token=linked.Token;
        for (var attempt=0; attempt<2; attempt++)
        {
            await EnsureAccessAsync(attempt!=0, token);
            using var request = new HttpRequestMessage(method, BaseUrl + route) { Content=content?.Invoke() };
            if(route.StartsWith("content/",StringComparison.Ordinal)){request.Version=HttpVersion.Version20;request.VersionPolicy=HttpVersionPolicy.RequestVersionOrLower;}
            configure?.Invoke(request);
            ValidateDestination(request.RequestUri, route.Split('/')[0]+(route.Contains('/')?"/":""));
            request.Headers.Authorization=new AuthenticationHeaderValue("Bearer",accessToken);
            var response = await client.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,token);
            if (response.StatusCode!=HttpStatusCode.Unauthorized) return response;
            var error = await ReadJsonAsync(response,token); response.Dispose();
            var code = error.TryGetProperty("code",out var field) ? field.GetString() : null;
            if (code=="device_revoked") throw new WindowsDeviceRevokedException();
            if (code!="access_expired" || attempt!=0) throw new UnauthorizedAccessException("同期の認可を確認できません。");
        }
        throw new UnauthorizedAccessException("同期の認可を確認できません。");
    }

    public async Task<JsonElement> ReadKeysAsync(CancellationToken token=default)
    {
        ObjectDisposedException.ThrowIf(disposed,this);
        using var linked=CancellationTokenSource.CreateLinkedTokenSource(token,lifetime.Token);token=linked.Token;
        using var response=await SendAsync("keys",HttpMethod.Get,token:token);
        var value=await ReadJsonAsync(response,token);
        RequireSuccess(response,value);
        if (value.GetProperty("scopeHash").GetString()!=registration.ScopeHash) throw new CryptographicException("同期範囲が登録と一致しません。");
        if (registration.MirrorReadOnly && (!value.TryGetProperty("accessMode",out var mode) || mode.GetString()!="mirror-read-only"))
            throw new CryptographicException("読み取り専用の端末認可を確認できません。");
        return value;
    }

    public async Task RevokeAsync(CancellationToken token=default)
    {
        try
        {
            using var response=await SendAsync("revoke",HttpMethod.Post,token:token);
            var value=await ReadJsonAsync(response,token);
            RequireSuccess(response,value);
            if (!value.TryGetProperty("revoked",out var revoked) || !revoked.GetBoolean())
                throw new IOException("端末認可が失効したことを確認できません。");
        }
        catch (WindowsDeviceRevokedException) { }
    }

    private static bool MirrorRoute(string route, HttpMethod method) =>
        method==HttpMethod.Get && (route=="keys" || route=="catalog/start"
            || route.StartsWith("catalog/snapshot?",StringComparison.Ordinal)
            || route.StartsWith("catalog/changes?",StringComparison.Ordinal)
            || route.StartsWith("content/",StringComparison.Ordinal))
        || method==HttpMethod.Post && route=="revoke";

    private async Task EnsureAccessAsync(bool force, CancellationToken token)
    {
        ObjectDisposedException.ThrowIf(disposed,this);
        await renewal.WaitAsync(token);
        try
        {
            if (!force && accessToken is not null && expiresAt>DateTimeOffset.UtcNow.ToUnixTimeSeconds()+60) return;
            var challenge=await PostJsonAsync(client,"challenge",new {deviceId=registration.DeviceId},token);
            var value=challenge.Deserialize<WindowsDeviceChallenge>(Json) ?? throw new CryptographicException("端末認可の応答が不正です。");
            if (value.DeviceId!=registration.DeviceId || value.ScopeHash!=registration.ScopeHash) throw new CryptographicException("端末認可の対象が一致しません。");
            var signature=WindowsDeviceKey.SignChallenge(registration.SigningKeyId,value,DateTimeOffset.UtcNow);
            var proof=new { deviceId=value.DeviceId,challengeId=value.ChallengeId,nonce=value.Nonce,signature=Encode(signature) };
            var (granted,serverDate)=await PostJsonResponseAsync(client,"token",proof,token);
            SetAccess(granted,serverDate);
        }
        finally { renewal.Release(); }
    }

    private void SetAccess(JsonElement granted, DateTimeOffset? serverDate)
    {
        ObjectDisposedException.ThrowIf(disposed,this);
        if (granted.GetProperty("deviceId").GetString()!=registration.DeviceId || granted.GetProperty("scopeHash").GetString()!=registration.ScopeHash)
            throw new CryptographicException("同期の認可範囲が一致しません。");
        var value=granted.GetProperty("accessToken").GetString() ?? "";
        _=WindowsPasskey.Decode(value,32,32);
        var expires=granted.GetProperty("expiresAt").GetInt64();var current=DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        var reference=serverDate?.ToUnixTimeSeconds()??current;
        if(expires<=current || expires<=reference || expires>reference+MaxAccessLifetimeSeconds)
            throw new CryptographicException("同期の認可期限が不正です。");
        // Check the server's lifetime against its own clock and never extend the locally cached grant.
        expiresAt=Math.Min(expires,current+(expires-reference));
        accessToken=value;
    }

    public static async Task<JsonElement> PostJsonAsync(HttpClient client,string route,object value,CancellationToken token)
        => (await PostJsonResponseAsync(client,route,value,token)).Value;

    private static async Task<(JsonElement Value, DateTimeOffset? Date)> PostJsonResponseAsync(
        HttpClient client,string route,object value,CancellationToken token)
    {
        var destination=new Uri(BaseUrl+route); ValidateDestination(destination,"");
        using var request=new HttpRequestMessage(HttpMethod.Post,destination) {Content=JsonContent.Create(value)};
        using var response=await client.SendAsync(request,HttpCompletionOption.ResponseHeadersRead,token);
        var result=await ReadJsonAsync(response,token);RequireSuccess(response,result);return (result,response.Headers.Date);
    }
    private static void RequireSuccess(HttpResponseMessage response,JsonElement value)
    {
        if(response.IsSuccessStatusCode)return;
        if(response.StatusCode==HttpStatusCode.Unauthorized && value.TryGetProperty("code",out var code))
        {
            if(code.GetString()=="device_revoked")throw new WindowsDeviceRevokedException();
            if(code.GetString()=="initial_auth_incomplete")throw new WindowsDeviceRegistrationIncompleteException();
        }
        throw new HttpRequestException("同期APIで確認を完了できませんでした。",null,response.StatusCode);
    }
    internal static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response,CancellationToken token,int maxBytes=65536)
    {
        if((int)response.StatusCode>=500||response.StatusCode is HttpStatusCode.RequestTimeout or HttpStatusCode.TooManyRequests)
            throw new HttpRequestException("同期サービスへの接続を待って再試行します。",null,response.StatusCode);
        await response.Content.LoadIntoBufferAsync(maxBytes,token);
        using var document=JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(token));return document.RootElement.Clone();
    }
    private static void ValidateDestination(Uri? destination,string suffix)
    {
        if(destination is null || !destination.IsAbsoluteUri || destination.UserInfo.Length!=0 || destination.Fragment.Length!=0
            || !destination.AbsoluteUri.StartsWith(BaseUrl+suffix,StringComparison.Ordinal))throw new ArgumentException("同期先のURLが不正です。");
    }
    private static string Encode(byte[] bytes)=>Convert.ToBase64String(bytes).TrimEnd('=').Replace('+','-').Replace('/','_');
    public void Dispose() {if(disposed)return;disposed=true;lifetime.Cancel();accessToken=null;expiresAt=0;}
}
