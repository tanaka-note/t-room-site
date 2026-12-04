using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using TCloud.Sync.Windows;

internal static class DiaryHddPhotoTests
{
    public static async Task RoundTrip()
    {
        var folder=Path.Combine(Path.GetTempPath(),"tcloud-diary-hdd-"+Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(folder);
        var state=Path.Combine(folder,"device.json");
        DiaryPhotoRegistration? registration=null;
        try
        {
            var pair=await WindowsDiaryPhotoClient.BeginAsync(state,default);
            var reused=await WindowsDiaryPhotoClient.BeginAsync(state,default);
            Check(pair==reused,"Registration requests reuse the active pairing keys.");
            registration=await WindowsDiaryPhotoClient.LoadAsync(state,default);
            Check(registration is not null && !registration.Approved,"The photo device starts without approval.");
            var urlBody=pair.Address.Fragment.Split('=',2)[1];
            using var document=JsonDocument.Parse(WindowsPasskey.Decode(urlBody,10,2000));
            var payload=document.RootElement;
            Check(payload.GetProperty("id").GetString()==registration!.Id && pair.Code.Length==8,"The pair code identifies the local device.");
            var publicKey=payload.GetProperty("encryptionKey");
            using var encryption=RSA.Create(new RSAParameters
            {
                Modulus=WindowsPasskey.Decode(publicKey.GetProperty("n").GetString()!,384,384),
                Exponent=WindowsPasskey.Decode(publicKey.GetProperty("e").GetString()!,3,3)
            });
            var key=RandomNumberGenerator.GetBytes(32);
            var shared=WindowsDiaryPhotoClient.Households.Select(h=>new {household=h,epoch=1,wrapped=Encode(encryption.Encrypt(key,RSAEncryptionPadding.OaepSHA256))});
            using var fake=new HttpClient(new Fixture(payload.GetProperty("publicKey"),registration,new {keys=shared}));
            using var client=new WindowsDiaryPhotoClient(registration,fake);
            var keys=await client.KeysAsync(default);
            Check(keys.Count==2 && keys.Values.All(scope=>scope.Key.SequenceEqual(key)),"The device unwraps the two photo-only keys.");

            var household=WindowsDiaryPhotoClient.Households[0];
            await VerifyCatalogProgress(payload.GetProperty("publicKey"),registration,household,key);
            var photo=new DiaryPhotoFile("49bf01d0-8cce-4eda-a65a-4900dbfed9b7","../../test.JPG",3,Encode(key));
            var aad=Encoding.UTF8.GetBytes($"T-ROOM Diary HDD photo index v1\n{household}\n12\n3\n1");
            var plain=JsonSerializer.SerializeToUtf8Bytes(new {date="2026-12-01",photos=new [] {new {id=photo.Id,fileName=photo.FileName,size=photo.Size,key=photo.Key}}});
            var nonce=RandomNumberGenerator.GetBytes(12);
            var row=new DiaryPhotoRow("12",3,1,[photo.Id],new(Encode(nonce),Encode(Seal(plain,key,nonce,aad))));
            var entry=WindowsDiaryPhotoClient.OpenIndex(household,row,key);
            var path=WindowsDiaryPhotoMirror.RelativePath(household,entry.Date,row.Id,0,entry.Photos[0]);
            Check(path.StartsWith(Path.Combine("日記","田中宏知","2026","12","01_"),StringComparison.Ordinal)
                && path.EndsWith(".jpg",StringComparison.Ordinal) && !path.Contains(".."),"Only generated dates and safe extensions form HDD paths.");
            Check(WindowsDiaryPhotoMirror.RelativePath("chiharu-household","2026-12-02",row.Id,1,photo)
                .StartsWith(Path.Combine("日記","田中千晴","2026","12","02_"),StringComparison.Ordinal),"Chiharu has a separate sibling folder.");
            Throws<CryptographicException>(()=>WindowsDiaryPhotoClient.OpenIndex(household,row with {Revision=4},key));
            var originalAad=Encoding.UTF8.GetBytes($"{{\"household\":\"{household}\",\"id\":\"{photo.Id}\",\"kind\":\"original\",\"protocol\":\"T-lain diary photo\",\"version\":1}}");
            byte[] original=[.."TDPH\x01"u8,..nonce,..Seal([1,2,3],key,nonce,originalAad)];
            Check(WindowsDiaryPhotoClient.OpenOriginal(household,photo,original).SequenceEqual(new byte[]{1,2,3}),"A verified original returns exact plaintext bytes.");
            original[^1]^=1;
            Throws<CryptographicException>(()=>WindowsDiaryPhotoClient.OpenOriginal(household,photo,original));
        }
        finally
        {
            if(registration is not null) WindowsDiaryPhotoClient.RetireKeys(registration);
            if(File.Exists(state)) File.Delete(state);
            Directory.Delete(folder);
        }
    }

    private static async Task VerifyCatalogProgress(JsonElement signing,DiaryPhotoRegistration registration,string household,byte[] key)
    {
        var updates=new List<DiaryPhotoSyncProgress>();
        var rows=Enumerable.Range(10,21).Select(id=>new DiaryPhotoRow(id.ToString(),0,0,[],null)).ToArray();
        using var transport=new HttpClient(new Fixture(signing,registration,new {keys=Array.Empty<object>()},uri=>{
            if(uri.Query.Contains("at=-1&after=",StringComparison.Ordinal))
            {
                Check(updates.Select(update=>update.Completed).SequenceEqual([0]),"Catalog progress is visible before the first page arrives.");
                return new DiaryPhotoPage(42,rows[..20],"29");
            }
            Check(uri.Query.EndsWith("at=42&after=29",StringComparison.Ordinal),"The second page uses the same catalog snapshot.");
            Check(updates.Select(update=>update.Completed).SequenceEqual([0,20]),"Progress advances before the next page is requested.");
            return new DiaryPhotoPage(42,rows[20..],null);
        }));
        using var client=new WindowsDiaryPhotoClient(registration,transport);
        var result=await WindowsDiaryPhotoMirror.ReadCatalogAsync(client,household,41,(1,key),default,new ReportTo(updates));
        Check(result.Sequence==42 && result.Rows.Count==21 &&
            updates.Select(update=>update.Completed).SequenceEqual([0,20,21]) &&
            updates.All(update=>update.Household==household && update.Phase==DiaryPhotoSyncPhase.ReadingCatalog),
            "Every verified page reports its count before original application starts.");
    }

    private sealed class ReportTo(List<DiaryPhotoSyncProgress> updates):IProgress<DiaryPhotoSyncProgress>
    {
        public void Report(DiaryPhotoSyncProgress value)=>updates.Add(value);
    }

    private static byte[] Seal(byte[] value,byte[] key,byte[] nonce,byte[] aad)
    {
        var ciphertext=new byte[value.Length];
        var tag=new byte[16];
        using var aes=new AesGcm(key,16);
        aes.Encrypt(nonce,value,ciphertext,tag,aad);
        return [..ciphertext,..tag];
    }

    private static string Encode(byte[] value)=>Convert.ToBase64String(value).TrimEnd('=').Replace('+','-').Replace('/','_');

    private static void Check(bool condition,string message)
    {
        if(!condition)throw new Exception(message);
    }

    private static void Throws<T>(Action action) where T:Exception
    {
        try{action();}
        catch(T){return;}
        throw new Exception("Expected "+typeof(T).Name);
    }

    private sealed class Fixture(JsonElement signing,DiaryPhotoRegistration registration,object value,
        Func<Uri,DiaryPhotoPage>? catalog=null):HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request,CancellationToken token)
        {
            var uri=request.RequestUri!;
            var suffix=catalog is null?"keys":"catalog";
            Check(request.Method==HttpMethod.Get && uri.GetLeftPart(UriPartial.Path)==
                WindowsDiaryPhotoClient.Origin+"/diary/api/hdd-photos/"+suffix,"The Windows request is read-only and pinned to Diary.");
            var id=request.Headers.GetValues("X-Diary-HDD-Device").Single();
            var date=request.Headers.GetValues("X-Diary-HDD-Time").Single();
            var proof=WindowsPasskey.Decode(request.Headers.GetValues("X-Diary-HDD-Proof").Single(),64,64);
            var message=Encoding.UTF8.GetBytes($"T-ROOM Diary HDD device v1\n{id}\n{date}\nGET\n{request.RequestUri!.PathAndQuery}");
            using var publicKey=ECDsa.Create(new ECParameters
            {
                Curve=ECCurve.NamedCurves.nistP256,Q=new ECPoint
                {
                    X=WindowsPasskey.Decode(signing.GetProperty("x").GetString()!,32,32),
                    Y=WindowsPasskey.Decode(signing.GetProperty("y").GetString()!,32,32)
                }
            });
            Check(id==registration.Id && publicKey.VerifyData(message,proof,HashAlgorithmName.SHA256,
                DSASignatureFormat.IeeeP1363FixedFieldConcatenation),"Device proof binds the owner, GET and resource.");
            return Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.OK)
            {Content=System.Net.Http.Json.JsonContent.Create(catalog is null?value:catalog(uri))});
        }
    }
}
