using System.Globalization;
using System.Security.Cryptography;
using System.Text;

namespace TCloud.Sync.Windows;

internal sealed record DiaryHddFile(string Id, string Path, long FileId, long Size);
internal sealed record DiaryHddRecord(DiaryHddFile[] Files);
internal sealed record DiaryHddFolder(long FileId, string Stage);
internal sealed record DiaryHddChange(string Household,string EntryId,DiaryHddRecord Record,DiaryHddFile? Before,
    DiaryHddFile? After,string? Stage,MirrorChange History);

public enum DiaryPhotoSyncPhase { ReadingCatalog, ApplyingPhotos }

public sealed record DiaryPhotoSyncProgress(string Household, DiaryPhotoSyncPhase Phase, int Completed, int Total = 0);

public sealed class WindowsDiaryPhotoMirror(WindowsMirrorWorkspace workspace)
{
    private string Work => Path.Combine(workspace.Work,"diary-photos");
    private string Pending => Path.Combine(Work,"pending.json");
    private readonly HashSet<string> verifiedFolders=new(StringComparer.OrdinalIgnoreCase);
    public static bool OwnsRoot(WindowsMirrorWorkspace workspace) =>
        File.Exists(Path.Combine(workspace.Work,"diary-photos",FolderMarker("日記")));

    public async Task<int> SyncAsync(WindowsDiaryPhotoClient client,CancellationToken token,IProgress<DiaryPhotoSyncProgress>? progress=null)
    {
        if (!workspace.Published) throw new IOException("HDDの初回配置が完了していません。");
        workspace.Verify();
        var keys=await client.KeysAsync(token);
        try
        {
            Directory.CreateDirectory(Work);
            WindowsMirrorEngine.RequirePlainDirectory(Work);
            File.SetAttributes(Work,File.GetAttributes(Work)|FileAttributes.Hidden);
            await FinishChangeAsync(token);
            var count=0;
            foreach(var household in WindowsDiaryPhotoClient.Households)
            {
                var stamp=Path.Combine(Work,household+".cursor.json");
                var saved=await WindowsAtomicState.LoadAsync<DiaryHddCursor>(stamp,token);
                var since=saved?.Sequence ?? -1;
                var scope=keys[household];
                if(saved is not null&&saved.Epoch>scope.Epoch)
                    throw new InvalidDataException("日記写真の鍵の世代が以前より古くなっています。");
                var (sequence,rows)=await ReadCatalogAsync(client,household,since,scope,token,progress);
                var total=rows.Sum(item=>item.Entry?.Photos.Length??0);
                var applied=0;
                void ReportApplied() => progress?.Report(new(household,DiaryPhotoSyncPhase.ApplyingPhotos,applied,total));
                if(rows.Count>0) ReportApplied();
                foreach(var (row,entry) in rows)
                {
                    await ApplyEntryAsync(client,household,row,entry,()=>{
                        applied++;
                        ReportApplied();
                    },token);
                }
                count+=applied;
                if(sequence!=since||saved?.Epoch!=scope.Epoch)
                {
                    workspace.Verify();
                    await WindowsAtomicState.SaveAsync(stamp,new DiaryHddCursor(sequence,scope.Epoch),token);
                }
            }
            return count;
        }
        finally
        {
            foreach (var scope in keys.Values) CryptographicOperations.ZeroMemory(scope.Key);
        }
    }

    internal static async Task<(long Sequence,List<(DiaryPhotoRow Row,DiaryPhotoEntry? Entry)> Rows)> ReadCatalogAsync(
        WindowsDiaryPhotoClient client,string household,long since,(long Epoch,byte[] Key) scope,CancellationToken token,
        IProgress<DiaryPhotoSyncProgress>? progress=null)
    {
        var sequence=-1L;
        var cursor="";
        var rows=new List<(DiaryPhotoRow,DiaryPhotoEntry?)>();
        var seen=new HashSet<string>(StringComparer.Ordinal);
        progress?.Report(new(household,DiaryPhotoSyncPhase.ReadingCatalog,0));
        do
        {
            var page=await client.CatalogAsync(household,since,sequence,cursor,token);
            if(page.Sequence<0||page.Sequence<since||sequence>=0&&page.Sequence!=sequence||page.Items.Length>20)
                throw new InvalidDataException("日記写真の一覧の版が一致しません。");
            sequence=page.Sequence;
            foreach(var row in page.Items)
            {
                if(!ValidEntryId(row.Id)||!seen.Add(row.Id)||rows.Count>=10_000||row.PhotoIds.Length>5000)
                    throw new InvalidDataException("日記写真の一覧に不正な項目があります。");
                DiaryPhotoEntry? entry=null;
                if(row.PhotoIds.Length>0)
                {
                    if(row.Epoch!=scope.Epoch||row.Revision<1)
                        throw new InvalidDataException("日記写真を開くには、日記写真の登録を更新してください。");
                    entry=WindowsDiaryPhotoClient.OpenIndex(household,row,scope.Key);
                }
                else if(since<0||row.Envelope is not null)
                    throw new InvalidDataException("日記写真の一覧を完全に確認できません。");
                rows.Add((row,entry));
            }
            if(page.Next is not null&&(page.Items.Length!=20||page.Next!=page.Items[^1].Id
                ||StringComparer.Ordinal.Compare(page.Next,cursor)<=0))
                throw new InvalidDataException("日記写真の一覧の続きが不正です。");
            cursor=page.Next ?? "";
            progress?.Report(new(household,DiaryPhotoSyncPhase.ReadingCatalog,rows.Count));
        }while(cursor.Length>0);
        return (sequence,rows);
    }

    private async Task ApplyEntryAsync(WindowsDiaryPhotoClient client,string household,DiaryPhotoRow row,
        DiaryPhotoEntry? entry,Action photoChecked,CancellationToken token)
    {
        workspace.Verify();
        var baseline=await WindowsAtomicState.LoadAsync<DiaryHddRecord>(RecordPath(household,row.Id),token) ?? new([]);
        var files=baseline.Files.ToDictionary(photo=>photo.Id,StringComparer.Ordinal);
        if(entry is not null)
        {
            var wanted=new HashSet<string>(StringComparer.Ordinal);
            for(var i=0;i<entry.Photos.Length;i++)
            {
                token.ThrowIfCancellationRequested();
                var photo=entry.Photos[i];
                if(!wanted.Add(photo.Id)) throw new InvalidDataException("日記写真のIDが重複しています。");
                var path=RelativePath(household,entry.Date,row.Id,i,photo);
                await EnsureFolderAsync(Path.GetDirectoryName(path)!,token);
                files.TryGetValue(photo.Id,out var prior);
                if(prior is not null)
                {
                    RequireOriginal(TargetPath(prior.Path),prior);
                    if(prior.Size!=photo.Size) throw new IOException("保存済みの日記写真のサイズが変わりました。");
                    if(prior.Path!=path)
                    {
                        var moved=prior with {Path=path};
                        files[photo.Id]=moved;
                        await ChangeAsync(household,row.Id,files,prior,moved,null,MirrorChangeKind.Moved,token);
                    }
                }
                else await DownloadAsync(client,household,row,photo,path,files,token);
                photoChecked();
            }
            foreach(var prior in files.Values.Where(photo=>!wanted.Contains(photo.Id)).ToArray())
                await RemoveAsync(household,row.Id,files,prior,token);
        }
        else
        {
            foreach(var prior in baseline.Files) await RemoveAsync(household,row.Id,files,prior,token);
        }
    }

    private async Task DownloadAsync(WindowsDiaryPhotoClient client,string household,DiaryPhotoRow row,
        DiaryPhotoFile photo,string path,Dictionary<string,DiaryHddFile> files,CancellationToken token)
    {
        RequireUnused(TargetPath(path));
        var bytes=await client.OriginalAsync(household,row,photo,token);
        var name="download-"+Guid.NewGuid().ToString("N");
        var stage=WindowsMirrorEngine.Under(Work,name);
        try
        {
            workspace.Verify();
            await using(var output=new FileStream(stage,FileMode.CreateNew,FileAccess.Write,FileShare.None,81920,
                FileOptions.Asynchronous|FileOptions.WriteThrough))
            {
                await output.WriteAsync(bytes,token);
                output.Flush(true);
            }
            WindowsMirrorWorkspace.ProtectNew(stage,false);
            var stamp=WindowsFileState.Read(stage);
            var applied=new DiaryHddFile(photo.Id,path,stamp.Id,stamp.Size);
            files[photo.Id]=applied;
            await ChangeAsync(household,row.Id,files,null,applied,name,MirrorChangeKind.Downloaded,token);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(bytes);
            if(!File.Exists(Pending)&&File.Exists(stage))
            {
                workspace.Verify();
                File.Delete(stage);
            }
        }
    }

    private async Task RemoveAsync(string household,string entry,Dictionary<string,DiaryHddFile> files,DiaryHddFile prior,CancellationToken token)
    {
        RequireOriginal(TargetPath(prior.Path),prior);
        files.Remove(prior.Id);
        await ChangeAsync(household,entry,files,prior,null,null,MirrorChangeKind.Deleted,token);
    }

    private async Task ChangeAsync(string household,string entry,Dictionary<string,DiaryHddFile> files,DiaryHddFile? before,
        DiaryHddFile? after,string? stage,MirrorChangeKind kind,CancellationToken token)
    {
        workspace.Verify();
        var history=new MirrorChange(Guid.NewGuid(),kind,after?.Path??before!.Path,
            kind==MirrorChangeKind.Moved?before!.Path:null);
        await WindowsAtomicState.SaveAsync(Pending,new DiaryHddChange(household,entry,new([..files.Values]),before,after,stage,history),token);
        await FinishChangeAsync(token);
    }

    private async Task FinishChangeAsync(CancellationToken token)
    {
        var pending=await WindowsAtomicState.LoadAsync<DiaryHddChange>(Pending,token);
        if(pending is null) return;
        workspace.Verify();
        if(pending.After is {} after)
        {
            var path=TargetPath(after.Path);
            if(!File.Exists(path))
            {
                RequireUnused(path);
                var from=pending.Stage is not null?WindowsMirrorEngine.Under(Work,pending.Stage):TargetPath(pending.Before!.Path);
                RequireOriginal(from,after);
                File.Move(from,path);
            }
            RequireOriginal(path,after);
        }
        else if(pending.Before is {} prior)
        {
            var path=TargetPath(prior.Path);
            if(File.Exists(path))
            {
                RequireOriginal(path,prior);
                File.Delete(path);
            }
        }
        await WindowsAtomicState.SaveAsync(RecordPath(pending.Household,pending.EntryId),pending.Record,token);
        await new WindowsMirrorHistory(workspace.Work).RecordAsync(pending.History,token);
        File.Delete(Pending);
    }

    private async Task EnsureFolderAsync(string relative,CancellationToken token)
    {
        if(verifiedFolders.Contains(relative))return;
        var parent=Path.GetDirectoryName(relative);
        if(!string.IsNullOrEmpty(parent)) await EnsureFolderAsync(parent,token);
        workspace.Verify();
        var marker=Path.Combine(Work,FolderMarker(relative));
        var folder=await WindowsAtomicState.LoadAsync<DiaryHddFolder>(marker,token);
        var path=TargetPath(relative);
        if(folder is null)
        {
            RequireUnused(path);
            var name="folder-new-"+Guid.NewGuid().ToString("N");
            var local=WindowsMirrorEngine.Under(Work,name);
            Directory.CreateDirectory(local);
            WindowsMirrorWorkspace.ProtectNew(local,true);
            folder=new(WindowsFileState.Read(local).Id,name);
            await WindowsAtomicState.SaveAsync(marker,folder,token);
        }
        if(!Directory.Exists(path))
        {
            RequireUnused(path);
            var stage=WindowsMirrorEngine.Under(Work,folder.Stage);
            RequireDirectory(stage,folder.FileId);
            Directory.Move(stage,path);
        }
        RequireDirectory(path,folder.FileId);
        verifiedFolders.Add(relative);
    }

    public static string HouseholdName(string household) => household switch
    {
        "tanaka-household"=>"田中宏知",
        "chiharu-household"=>"田中千晴",
        _=>throw new InvalidDataException("日記の保存先が不正です。")
    };

    internal static string RelativePath(string household,string date,string entry,int index,DiaryPhotoFile photo)
    {
        var owner=HouseholdName(household);
        if(!Guid.TryParseExact(photo.Id,"D",out var uuid)||!ValidEntryId(entry)||index is <0 or >=5000
            ||!DateOnly.TryParseExact(date,"yyyy-MM-dd",CultureInfo.InvariantCulture,DateTimeStyles.None,out var day))
            throw new InvalidDataException("日記写真の保存名を作成できません。");
        var extension=Path.GetExtension(photo.FileName);
        if(extension.Length is <2 or >10||!extension[1..].All(char.IsAsciiLetterOrDigit)) extension=".img";
        return Path.Combine("日記",owner,day.ToString("yyyy",CultureInfo.InvariantCulture),day.ToString("MM",CultureInfo.InvariantCulture),
            FormattableString.Invariant($"{day.Day:00}_{long.Parse(entry,CultureInfo.InvariantCulture):0000000000000000}_{index+1:0000}_{uuid:N}{extension.ToLowerInvariant()}"));
    }

    private string TargetPath(string path)
    {
        if(path!="日記"&&!path.StartsWith("日記"+Path.DirectorySeparatorChar,StringComparison.Ordinal))
            throw new InvalidDataException("日記写真の保存先が不正です。");
        return WindowsMirrorEngine.Under(workspace.Target,path);
    }

    private string RecordPath(string household,string id) => WindowsDiaryPhotoClient.Households.Contains(household)&&ValidEntryId(id)
        ? Path.Combine(Work,$"entry-{household}-{id}.json") : throw new InvalidDataException("日記写真の記録IDが不正です。");

    private static bool ValidEntryId(string id) => id.Length is >=1 and <=16&&id[0]!='0'&&id.All(char.IsAsciiDigit);
    private static string FolderMarker(string relative) =>
        "folder-"+Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(relative)))+".json";
    private static void RequireUnused(string path)
    {
        if(File.Exists(path)||Directory.Exists(path)) throw new IOException("日記写真の保存先に既存の項目があります。");
    }

    private static void RequireDirectory(string path,long id)
    {
        WindowsMirrorEngine.RequirePlainDirectory(path);
        if(WindowsFileState.Read(path).Id!=id) throw new IOException("日記写真のフォルダが別の項目に変わりました。");
    }

    private static void RequireOriginal(string path,DiaryHddFile recorded)
    {
        if((File.GetAttributes(path)&(FileAttributes.Directory|FileAttributes.ReparsePoint))!=0)
            throw new IOException("日記写真の保存先が別の項目に変わりました。");
        var actual=WindowsFileState.Read(path);
        if(actual.Id!=recorded.FileId||actual.Size!=recorded.Size)
            throw new IOException("保存済みの日記写真の識別情報が一致しません。");
    }

    private sealed record DiaryHddCursor(long Sequence,long Epoch);
}
