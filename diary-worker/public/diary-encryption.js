import { EncryptedDiaryClient } from './crypto/e2ee/client.mjs';
import { readSnapshotPages,LARGE_SNAPSHOT_PAGE_SIZE } from './crypto/e2ee/snapshot.mjs';
import { openCipherCache,openThumbnailCache } from './crypto/e2ee/cache.mjs';
import { createPrivateNavigation } from './crypto/e2ee/privacy.mjs';
import { createEncryptedDiaryApi } from './crypto/e2ee/ui-api.mjs';
import { createEncryptedMediaClient } from './crypto/e2ee/media-client.mjs';
import { validatePublicTrust,unb64,DIARY_READER_PROTOCOL } from './crypto/e2ee/crypto.mjs';
import {TRUST_PIN,sameTrust,checkTrustFloor,rememberTrustFloor} from './crypto/e2ee/trust.mjs';
import {saveDevice,loadDevice,clearDevice} from './crypto/e2ee/device.mjs';
import {takePreparedVault,photoReadContext,sealPhotoIndex,wrapPhotoIndexKey} from './crypto/e2ee/session.mjs';
import {readDiaryStartup} from './crypto/e2ee/startup-read.mjs';
const PIN='tlain-diary-authority-public-v1';
const CACHE_OPEN_TIMEOUT_MS = 2500;
export async function importDiaryTrust(file) {
  if(!file||file.size>12000)throw new Error('信頼設定ファイルを確認してください。');
  const value=await validatePublicTrust(JSON.parse(await file.text()));
  localStorage.setItem(PIN,JSON.stringify(value));return value;
}
export async function startEncryptedDiary(session,authentication,startupProfile) {try{return await createEncryptedDiary(session,authentication,startupProfile);}finally{authentication?.prfOutput?.fill(0);if(authentication){authentication.diaryPrivateKeys=null;authentication.diaryPreparedKeys=null;}}}
async function createEncryptedDiary(session,authentication,startupProfile) {
  let pin=authentication?.diaryTrust||JSON.parse(localStorage.getItem(TRUST_PIN)||'null');
  const nativeFetch=window.fetch.bind(window);
  const nativeApi=async(path,init={})=>{
    const headers=new Headers(init.headers);if(init.method&&init.method!=='GET')headers.set('X-Diary-Request','1');
    if(path.startsWith('/encryption/snapshot?'))headers.set('Accept','application/vnd.tlain.diary-snapshot+json');
    let body=init.body;if(body&&typeof body!=='string'&&!(body instanceof FormData)){headers.set('Content-Type','application/json');body=JSON.stringify(body);}
    const response=await nativeFetch(`/diary/api${path}`,{...init,headers,body,credentials:'same-origin',cache:'no-store'});
    const result=await response.json();if(!response.ok)throw Object.assign(new Error(result.error||'暗号化された日記を読み込めません。'),{status:response.status});return result;
  };
  const request=(path,init)=>nativeApi('/encryption'+path,init);
  const initial=startupProfile??await readDiaryStartup(signal=>request('/profile',{signal}));
  if(initial.protocol!==DIARY_READER_PROTOCOL)throw new Error('暗号化対応の最新版で開き直してください。');
  let cached={privateKeys:authentication?.diaryPrivateKeys||takePreparedVault(authentication,initial.profile)};
  if(!cached.privateKeys)cached=undefined;
  if(!authentication?.prfOutput) {
    try{cached=await loadDevice(session,initial.profile);}catch{/* Authenticate again if secure device storage is unavailable. */}
    if(!cached)throw new Error('パスキーでログインしてください。');
    if(pin)await sameTrust(cached.trust,pin);else pin=cached.trust;
  }
  if(!pin)throw new Error('日記の鍵設定を確認するため、パスキーでログインし直してください。');
  await validatePublicTrust(pin);
  await checkTrustFloor(pin,localStorage);
  if(authentication&&initial.profile.webAuthnCredentialId!==authentication.credentialId)throw new Error('ログインしたパスキーが一致しません。');
  const expectedAccount=initial.profile.actor.accountId,expectedCredential=initial.profile.webAuthnCredentialId;
  let client,navigation,api,media,cache,deadline=session.expiresAt||null;
  let liveSession=session,persistDevice=async()=>{},unlocking=true;
  let firstView,releaseFirstView;
  const resetFirstView=()=>{releaseFirstView?.();firstView=new Promise(resolve=>{releaseFirstView=resolve;});};
  resetFirstView();
  async function readSession(signal) {
    if (unlocking) return readDiaryStartup(signal => nativeApi('/session', {signal}));
    return nativeApi('/session', {signal});
  }
  const transport={
    backgroundReady:()=>firstView,
    valid:async signal=>{const generation=client.generation;try{const result=await readSession(signal);signal?.throwIfAborted();const valid=generation===client.generation&&!client.switching&&result.authenticated&&result.encryption?.enabled&&result.encryption.protocol===DIARY_READER_PROTOCOL&&result.encryption.accountId===expectedAccount&&result.encryption.webAuthnCredentialId===expectedCredential&&result.activeHouseholdId===client.household&&result.encryption.generation===initial.rollout.generation&&(!liveSession.keySession||JSON.stringify(liveSession.keySession)===JSON.stringify(result.keySession));if(valid){deadline=result.expiresAt||deadline;liveSession=result;await persistDevice();}return valid;}catch(error){if([401,403].includes(error.status))return false;throw error;}},
    timestamp:async()=>(await request('/time')).timestamp,
    snapshot:(household,since,{onPage,signal}={})=>readSnapshotPages(
      options=>request(`/snapshot?${new URLSearchParams(Object.entries(options).filter(([,value])=>value!==null))}`,{signal}),
      household,since,{onPage,pageLimit:LARGE_SNAPSHOT_PAGE_SIZE,
        fetchHead:h=>request(`/head?${new URLSearchParams({household:h,pageLimit:LARGE_SNAPSHOT_PAGE_SIZE})}`,{signal})}
    ),
    mutation:(proposal,operation)=>request('/mutation',{method:'POST',body:{proposal,operation}}),
    remove:proposal=>request('/remove',{method:'POST',body:proposal}),
    ...(initial.rollout.hddPhotoSync?{photoIndex:(row,entry)=>writeHddPhotoIndex(client,nativeApi,row,entry)}:{})
  };
  try{cache=await openCipherCache(undefined,{openTimeoutMs:CACHE_OPEN_TIMEOUT_MS});}catch{/* A browser without IndexedDB can still decrypt online. */}
  client=new EncryptedDiaryClient({transport,profile:initial.profile,anchor:pin.anchor,minimumGeneration:Math.max(pin.minimumGeneration,initial.minimumGeneration),documentFormat:typeof CompressionStream==='function'?2:1,cache,lazy:true});
  client.onProgress=progress=>{
    const status=document.getElementById('diary-preparation-status');if(!status)return;
    status.hidden=['locked','complete'].includes(progress.phase);
    status.textContent=status.hidden?'':progress.phase==='index'?'日記の一覧を準備しています…':`残りのデータを準備しています（${progress.completed.toLocaleString()} / ${progress.total.toLocaleString()}件）… 日記は利用できます。`;
  };
  try{await client.unlock(authentication?.prfOutput,cached?.privateKeys);}
  catch(error){client.lock();cache?.close();throw error;}
  finally{unlocking=false;}
  cached=null;
  navigation=await createPrivateNavigation(client);
  let photoBinding,thumbnailCache;
  media=createEncryptedMediaClient(client,request,nativeFetch,{
    getThumbnailCache:()=>thumbnailCache??=openThumbnailCache().catch(()=>null),
    encryptedOnly:initial.rollout.photoReadsEncryptedOnly===true,
    photoContext:()=>{
      if(photoBinding?.generation!==client.generation)photoBinding={generation:client.generation,
        context:photoReadContext(liveSession.keySession,client.household,initial.rollout.generation,client.directory.generation)};
      return photoBinding.context;
    },
    onPhotoExpiry:expiresAt=>{deadline=Math.max(deadline||0,expiresAt);}
  });
  api=createEncryptedDiaryApi(client,{session,nativeApi,media,parallelStartupRead:Boolean(startupProfile),prepareNavigation:signal=>navigation.prepareTags(signal),onHousehold:async household=>{
    const reply=await request('/profile');
    if(reply.profile.actor.accountId!==expectedAccount||reply.profile.webAuthnCredentialId!==expectedCredential||reply.profile.household!==household||reply.profile.directory.value.generation!==client.directory.generation){client.lock();throw new Error('パスキーでログインし直してください。');}
    media.reset();resetFirstView();
    navigation.close();
    if (/^\/diary\/tag\//.test(location.pathname)) {
      const historyState = { ...window.history.state };
      delete historyState.troomDiaryReturnView;
      delete historyState.troomDiaryReturnNavigation;
      window.history.replaceState(historyState, "", "/diary/");
    }
    client.records.clear();client.albumCache=null;client.revisionFloor.clear();client.sequence=undefined;client.profile={...client.profile,household};client.background=null;navigation=await createPrivateNavigation(client);
  }});
  await rememberTrustFloor({...pin,minimumGeneration:client.directory.generation},localStorage);
  let lastDeviceSave=0;
  persistDevice=async()=>{
    if(client.closed||Date.now()-lastDeviceSave<60000)return;lastDeviceSave=Date.now();
    try{await saveDevice(liveSession,initial.profile,client.privateKeys,{...pin,minimumGeneration:client.directory.generation});}catch{/* Passkey login remains available without device storage. */}
  };
  await persistDevice();
  const signals=new AbortController();let lastActivity=performance.now();
  for(const type of ['pointerdown','keydown','touchstart','wheel'])document.addEventListener(type,event=>{if(event.isTrusted)lastActivity=performance.now();},{passive:true,signal:signals.signal});
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('tlain-diary-session-change'):null;
  const sessionIdentity=()=>JSON.stringify([liveSession.keySession||null,expectedAccount,expectedCredential,client.household,initial.rollout.generation]);
  let closed=false,external=false;
  const expire=()=>{if(closed)return;external=true;void lock();window.dispatchEvent(new Event('troom-session-expired'));};
  client.onBackgroundError=()=>expire();
  if(channel)channel.onmessage=event=>{
    if(event.data?.type!=='changed')return;
    // Opening another view of the same live session is not a logout. Older
    // readers and genuine session/household changes still invalidate this view.
    if(event.data.reason==='open'&&event.data.session===sessionIdentity())return;
    if(event.data.reason==='closed'&&event.data.session&&event.data.session!==sessionIdentity())return;
    expire();
  };
  const timer=setInterval(()=>{if(deadline&&Date.now()/1000>=deadline)return expire();if(!client.switching&&client.sequence!==undefined&&document.visibilityState==='visible'&&performance.now()-lastActivity<60000){const before=client.sequence,generation=client.generation;void client.sync().then(()=>{if(generation!==client.generation)return;client.startBackground();if(!client.closed&&client.sequence!==before)window.dispatchEvent(new Event('troom-diary-data-changed'));}).catch(error=>{if(generation===client.generation&&!client.switching&&([401,403].includes(error.status)||/Session|Signature|Rollback|GrantDenied|UnknownWriter/.test(error.message)))expire();});}},30000);
  window.addEventListener('troom-session-renewed',event=>{deadline=event.detail.expiresAt;},{signal:signals.signal});
  channel?.postMessage({type:'changed',reason:'open',session:sessionIdentity()});
  let cleanup;
  const lock=({logout=false}={})=>{
    if(cleanup)return cleanup;
    closed=true;releaseFirstView();clearInterval(timer);signals.abort();if(!external)channel?.postMessage({type:'changed',reason:logout?'logout':'closed',session:sessionIdentity()});channel?.close();
    client.lock();media.close();navigation.close();cache?.close();
    void thumbnailCache?.then(store=>store?.close());
    cleanup=clearDevice(liveSession,{all:logout}).catch(()=>{});return cleanup;
  };
  let pairStarted=false;
  const startHddPair=async()=>{
    if(pairStarted||!location.hash.startsWith('#hdd-photo-sync='))return;
    pairStarted=true;
    const indicator=document.getElementById('diary-preparation-status');
    const progress=(text)=>{if(indicator){indicator.hidden=false;indicator.textContent=text;}};
    try {
      const pair=readHddPair(location.hash);
      if(!pair)throw new Error('日記写真の登録情報を確認できません。');
      if(!session.isGlobalOwner)throw new Error('日記の全体オーナーでログインしてください。');
      if(!initial.rollout.hddPhotoSync)throw new Error('日記写真の同期は利用できません。');
      if(!window.confirm(`T-Cloud HDD版で表示した確認コード ${await pairingCode(pair)} を照合し、日記写真の同期を許可しますか？`))return;
      progress('HDD用の日記写真の一覧を準備しています。');
      await prepareHddPair({client,session,pair,request:nativeApi,
        select:householdId=>api('/households/select',{method:'POST',body:{householdId}}),
        progress:(done,total)=>progress(`HDD用の日記写真の一覧を準備中 ${done} / ${total} 件`)});
      history.replaceState(history.state,'',location.pathname+location.search);
      progress('日記写真の登録が完了しました。T-Cloud HDD版に戻ってください。');
    } catch(error) {
      progress('日記写真の登録を完了できませんでした。T-Cloud HDD版から登録を開き直してください。');
    }
  };
  return {
    api:async(path,init)=>{
      try{return Response.json(await api(path,init));}
      catch(error){
        init?.signal?.throwIfAborted();
        if(error.name==='AbortError'||error.name==='TimeoutError')throw error;
        if(path!=='/logout'&&(error.status===401||client.closed))expire();
        // The authorized shell is already visible. Preserve HTTP failures so
        // the UI can close it immediately if the initial sync loses its session.
        const status=Number.isInteger(error.status)&&error.status>=400&&error.status<=599?error.status:500;
        return Response.json({error:status===500?'日記を準備できませんでした。もう一度お試しください。':error.message},{status});
      }finally{if(path==='/logout')await lock({logout:true});}
    },fetch:async(...args)=>{try{const response=await media.fetch(...args);if(response.status===401||client.closed)expire();return response;}catch(error){if(error.status===401||client.closed)expire();throw error;}},readPhoto:async(...args)=>{try{return await media.read(...args);}catch(error){if(error.status===401||client.closed)expire();throw error;}},
    prefetchPhoto:async(...args)=>{try{await media.prefetch(...args);}catch(error){if(error.status===401||client.closed)expire();throw error;}},
    isPhotoCached:(...args)=>media.isPhotoCached(...args),
    presented:()=>{releaseFirstView();void startHddPair();},
    get storage(){return navigation.storage;},get history(){return navigation.history;},tagRoute:tag=>navigation.tagRoute(tag),tagValue:segment=>navigation.tagValue(segment),flush:()=>navigation.flush(),
    lock
  };
}

const households = ["tanaka-household","chiharu-household"];
const requestedPair = /^#hdd-photo-sync=([a-zA-Z0-9_-]{1,2400})$/;

function readHddPair(hash) {
  const request = requestedPair.exec(hash);
  if (!request) return null;
  const value = JSON.parse(new TextDecoder().decode(unb64(request[1],2400)));
  if (!/^[a-f0-9]{32}$/.test(value?.id) || !Number.isSafeInteger(value.issued)
      || Math.abs(Date.now()-value.issued)>15*60_000
      || value.publicKey?.kty!=="EC" || value.publicKey.crv!=="P-256"
      || value.encryptionKey?.kty!=="RSA" || unb64(value.encryptionKey.n,512).length!==384
      || value.encryptionKey.e!=="AQAB") throw new Error("InvalidHddPair");
  return value;
}

async function pairingCode(pair) {
  const message=new TextEncoder().encode([pair.id,pair.publicKey.x,pair.publicKey.y,pair.encryptionKey.n].join("\n"));
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",message)).subarray(0,4)]
    .map(byte=>byte.toString(16).padStart(2,"0")).join("").toUpperCase();
}

async function writeHddPhotoIndex(client, request, row, entry) {
  const seed = client.photoSeeds.get(row.household);
  if (!seed || !row.photoIds.length || row.state!=="published") return;
  const envelope=await sealPhotoIndex(seed,row,entry);
  const query=new URLSearchParams({household:row.household,id:row.id,rev:String(row.revision)});
  for(let attempt=0;;attempt++){
    try {
      await request(`/hdd-photos/index?${query}`,{method:"POST",body:{epoch:row.epoch,envelope}});
      return;
    } catch(error){
      if(attempt>=2||(error.status&&error.status<500))throw error;
      await new Promise(resolve=>setTimeout(resolve,250*(attempt+1)));
    }
  }
}

async function prepareHddPair({client, session, pair, request, select, progress}) {
  if (!session.isGlobalOwner) throw new Error("日記の全体オーナーでログインしてください。");
  const initial = client.household;
  const encryptionKey=await crypto.subtle.importKey("jwk", pair.encryptionKey,
    {name:"RSA-OAEP",hash:"SHA-256"},false,["encrypt"]);
  const keys=[];
  for (const household of households) {
    const epoch=client.directory.epochs[`${household}:published`];
    const seed=client.photoSeeds.get(household);
    if (!seed || !Number.isSafeInteger(epoch)) throw new Error("日記の写真鍵を確認できません。");
    keys.push({household,epoch,wrapped:await wrapPhotoIndexKey(seed,household,epoch,encryptionKey)});
  }
  // Register while the fresh passkey verification is still current. Only
  // records whose photo indexes are ready can be served to the device.
  await request("/hdd-photos/register",{method:"POST",body:{id:pair.id,publicKey:pair.publicKey,keys}});
  try {
    for (const household of households) {
      if (client.household!==household) await select(household);
      await client.sync();
      const entries=[...client.records.values()].filter(record=>record.row.state==="published"&&record.row.photoIds.length);
      let next=0, completed=0;
      await Promise.allSettled(Array.from({length:Math.min(4,entries.length)},async()=>{
        while(next<entries.length) {
          const {row}=entries[next++];
          const entry=await client.hydrate(row.id);
          await writeHddPhotoIndex(client,request,row,entry);
          progress(++completed,entries.length);
        }
      })).then(results=>{
        const failed=results.find(result=>result.status==="rejected");
        if(failed)throw failed.reason;
      });
    }
  } finally {
    if (client.household!==initial&&!client.closed) await select(initial);
  }
}
