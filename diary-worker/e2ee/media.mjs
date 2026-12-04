import {validateServicePasskeySession} from '../../assets/passkey-session-validation.mjs';
import { b64,encode,unb64,validateEnvelope } from './crypto.mjs';
import { canRead } from './policy.mjs';
import { readRollout,writeLease } from './rollout.mjs';
import {PHOTO_PREFIX,PHOTO_OVERHEAD,photoHeader} from './photo-crypto.mjs';
import {PHOTO_CONTEXT_HEADER, PHOTO_FORMAT_HEADER, PHOTO_EXPIRY_HEADER, validPhotoEtag} from './session.mjs';
const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const HOUR=3_600_000;
async function photoDigest(file) {
  // Workers' DigestStream avoids a second full-size original in server memory.
  if(typeof crypto.DigestStream==='function') {
    const stream=new crypto.DigestStream('SHA-256');
    const [,digest]=await Promise.all([file.stream().pipeTo(stream),stream.digest]);
    return b64(digest);
  }
  return b64(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()));
}
async function upload(env,actor,id) {
  if(!uuid(id))fail(400,'InvalidUploadId');
  const row=await env.DB.prepare('SELECT * FROM diary_e2ee_uploads WHERE id=? AND household=? AND account_id=?').bind(id,actor.activeHouseholdId,actor.accountId).first();
  if(!row)fail(404,'UploadNotFound');return row;
}
const canReadReference=(actor,row)=>canRead(actor,{...row,retainedFor:JSON.parse(row.retained_for)});
async function referenced(env,id,actor=null) {
  const {results}=await env.DB.prepare(`SELECT r.household,r.state,r.author,r.retained_for FROM diary_e2ee_records r,json_each(r.photo_ids) p WHERE p.value=?`).bind(id).all();
  return actor?results.some(row=>canReadReference(actor,row)):results.length>0;
}
async function readablePhoto(env,id,actor) {
  try {
    const {results}=await env.DB.prepare(`SELECT m.original_key,m.display_key,m.thumbnail_key,r.household,r.state,r.author,r.retained_for
      FROM diary_photo_refs i JOIN diary_e2ee_records r ON r.id=i.record_id
      JOIN diary_e2ee_media m ON m.id=i.photo_id
      WHERE i.photo_id=? AND m.household=? AND m.status<>'retiring'
        AND EXISTS(SELECT 1 FROM json_each(r.photo_ids) p WHERE p.value=i.photo_id)`).bind(id,actor.activeHouseholdId).all();
    return results.find(row=>canReadReference(actor,row));
  } catch(error) {
    // Old backups and databases being prepared can still read canonical records.
    if(!/no such table: diary_photo_refs\b/i.test(error.message))throw error;
  }
  const row=await env.DB.prepare("SELECT original_key,display_key,thumbnail_key FROM diary_e2ee_media WHERE id=? AND household=? AND status<>'retiring'").bind(id,actor.activeHouseholdId).first();
  if(row&&await referenced(env,id,actor))return row;
}
function manage(actor){if(!actor.canManageEntries)fail(403,'AccessDenied');}

export async function retireMedia(env,actor,id,{stage=false}={}) {
  manage(actor);const lease=await writeLease(env.DB);
  const row=await env.DB.prepare('SELECT * FROM diary_e2ee_media WHERE id=? AND household=?').bind(id,actor.activeHouseholdId).first();
  if(!row)fail(404,'PhotoNotFound');
  if(await referenced(env,id))return {ok:true,preserved:true};
  const queued=await env.DB.prepare('SELECT photo_id FROM diary_e2ee_media_gc WHERE photo_id=?').bind(id).first();
  if(!queued&&!(stage&&row.account_id===actor.accountId&&row.status!=='attached'))fail(409,'PhotoRetirementNotAuthorized');
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO diary_e2ee_media_gc VALUES(?,?,?) ON CONFLICT DO NOTHING`).bind(id,row.household,crypto.randomUUID()),
    env.DB.prepare(`UPDATE diary_e2ee_media SET status='retiring' WHERE id=? AND (SELECT generation FROM diary_e2ee_control WHERE id=1)=? AND NOT EXISTS(SELECT 1 FROM diary_e2ee_records r,json_each(r.photo_ids) p WHERE p.value=?)`).bind(id,lease.generation,id)
  ]);
  const marked=await env.DB.prepare('SELECT status FROM diary_e2ee_media WHERE id=?').bind(id).first();if(marked.status!=='retiring')fail(409,'PhotoRetirementConflict');
  await deleteObjects(env,row);return {ok:true};
}
async function deleteObjects(env,row) {
  if((await readRollout(env.DB)).phase!=='encrypted')fail(423,'DiaryWritesPaused');
  if(await referenced(env,row.id))fail(409,'PhotoStillReferenced');
  const results=await Promise.allSettled([...new Set([row.original_key,row.display_key,row.thumbnail_key])].map(key=>env.MEDIA.delete(key)));
  if(results.some(r=>r.status==='rejected'))fail(503,'MediaCleanupPending');
  // Retain the tombstone; retry after the maximum upload lease so late writes
  // cannot turn a cancelled upload into a permanent, untracked R2 orphan.
  if(Date.now()>row.expires_at+HOUR)await env.DB.prepare("UPDATE diary_e2ee_media SET retired_at=? WHERE id=? AND status='retiring'").bind(Date.now(),row.id).run();
}
export async function drainEncryptedMedia(env,{limit=50}={}) {
  if((await readRollout(env.DB)).phase!=='encrypted')return {processed:0};
  await env.DB.batch([
    env.DB.prepare("UPDATE diary_e2ee_media SET status='retiring' WHERE status IN ('uploading','ready') AND expires_at<? AND NOT EXISTS(SELECT 1 FROM diary_e2ee_records r,json_each(r.photo_ids) p WHERE p.value=diary_e2ee_media.id)").bind(Date.now()),
    env.DB.prepare("INSERT INTO diary_e2ee_media_gc SELECT id,household,session_id FROM diary_e2ee_media WHERE status='retiring' ON CONFLICT DO NOTHING"),
    env.DB.prepare("UPDATE diary_e2ee_uploads SET status='retiring' WHERE status='active' AND expires_at<?").bind(Date.now())
  ]);
  const rows=(await env.DB.prepare(`SELECT m.* FROM diary_e2ee_media m JOIN diary_e2ee_media_gc q ON q.photo_id=m.id WHERE m.retired_at IS NULL ORDER BY m.expires_at,m.id LIMIT ?`).bind(Math.min(50,Math.max(1,limit))).all()).results;
  let processed=0;for(const row of rows){if(await referenced(env,row.id))continue;await env.DB.prepare("UPDATE diary_e2ee_media SET status='retiring' WHERE id=?").bind(row.id).run();await deleteObjects(env,row);processed++;}return {processed};
}

export async function handleEncryptedMedia(request,env,url,path,actor,{json,readJson,readMultipartForm,store,photoSession}) {
  const root='/api/encryption/uploads',method=request.method;
  const asset=path.match(/^\/api\/photos\/([0-9a-f-]{36})\/(original|display|thumbnail)$/);
  if(asset&&method==='GET') {
    const row=await readablePhoto(env,asset[1],actor);
    if(!row)fail(404,'PhotoNotFound');
    const kind=asset[2],key=row[`${kind}_key`];
    const encrypted=key.startsWith(PHOTO_PREFIX);
    if(env.DIARY_PHOTO_ENCRYPTED_READS_ONLY==='true'&&!encrypted)fail(409,'PhotoFormatChanged');
    const format=encrypted?'encrypted':'legacy';
    if(photoSession&&request.headers.get(PHOTO_FORMAT_HEADER)!==format)fail(409,'PhotoFormatChanged');
    const validator=photoSession&&kind!=='original'?request.headers.get('If-None-Match'):null;
    const options=validPhotoEtag(validator)?{onlyIf:new Headers({'If-None-Match':validator})}:undefined;
    const object=await env.MEDIA.get(key, options);if(!object)fail(404,'PhotoNotFound');
    const headers=new Headers({'Content-Type':encrypted||kind==='original'?'application/octet-stream':'image/webp',
      'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    if(photoSession) {
      headers.set(PHOTO_CONTEXT_HEADER,photoSession.context);
      headers.set(PHOTO_FORMAT_HEADER,format);
      headers.set(PHOTO_EXPIRY_HEADER,String(photoSession.expiresAt));
      if(validPhotoEtag(object.httpEtag))headers.set('ETag',object.httpEtag);
    }
    if(!object.body) {
      if(!options||validator!==object.httpEtag)fail(503,'PhotoUnavailable');
      return new Response(null,{status:304,headers});
    }
    return new Response(object.body,{headers});
  }
  const retiring=path.match(/^\/api\/encryption\/media\/([0-9a-f-]{36})$/);
  if(retiring&&method==='DELETE')return json(await retireMedia(env,actor,retiring[1]));
  if(!path.startsWith(root))return null;
  manage(actor);
  if(path===root&&method==='POST') {
    const lease=await writeLease(env.DB),body=await readJson(request,4096),target=body.targetEntryId?await store.get(String(body.targetEntryId)):null;
    if(body.targetEntryId&&(!target||target.household!==actor.activeHouseholdId||!['published','draft'].includes(target.state)||!canRead(actor,target)))fail(403,'InvalidUploadTarget');
    const id=crypto.randomUUID();const saved=await env.DB.prepare(`INSERT INTO diary_e2ee_uploads(id,household,account_id,target_id,status,expires_at) SELECT ?,?,?,?,'active',? WHERE (SELECT generation FROM diary_e2ee_control WHERE id=1)=?`).bind(id,actor.activeHouseholdId,actor.accountId,target?.id||null,Date.now()+24*HOUR,lease.generation).run();
    if(saved.meta.changes!==1)fail(423,'DiaryWritesPaused');return json({uploadSession:{id,expiresAt:new Date(Date.now()+24*HOUR).toISOString()}});
  }
  const match=path.match(/^\/api\/encryption\/uploads\/([0-9a-f-]{36})(?:\/(photos)(?:\/([0-9a-f-]{36}))?|\/(commit))?$/);
  if(!match)fail(404,'UnknownUploadRoute');
  const current=await upload(env,actor,match[1]);
  if(method==='GET'&&match[3]) {
    const row=await env.DB.prepare('SELECT id,status,metadata,epoch,original_key FROM diary_e2ee_media WHERE id=? AND session_id=? AND household=? AND account_id=?').bind(match[3],current.id,actor.activeHouseholdId,actor.accountId).first();
    if(!row||!['ready','attached'].includes(row.status))fail(404,'PhotoNotReady');
    if(row.status!=='attached'&&!row.original_key.startsWith(PHOTO_PREFIX))fail(409,'PhotoEncryptionRequired');
    return json({photo:{id:row.id},metadata:JSON.parse(row.metadata),epoch:row.epoch});
  }
  const lease=await writeLease(env.DB);
  if(method==='POST'&&match[4]) {
    const body=await readJson(request,100000),ids=body.photoIds;
    if(!Array.isArray(ids)||ids.length>5000||ids.some(id=>!uuid(id))||new Set(ids).size!==ids.length)fail(400,'InvalidPhotoIds');
    if(current.status==='committed'){if(current.committed_entry!==String(body.entryId)||current.committed_ids!==JSON.stringify(ids))fail(409,'UploadCommitConflict');return json({ok:true});}
    const entry=await store.get(String(body.entryId));if(!entry||entry.household!==actor.activeHouseholdId||!canRead(actor,entry)||ids.some(id=>!entry.photoIds.includes(id)))fail(409,'PhotoAttachmentRequired');
    const rows=(await env.DB.prepare(`SELECT id,status FROM diary_e2ee_media WHERE session_id=? AND account_id=? AND id IN (SELECT value FROM json_each(?))`).bind(current.id,actor.accountId,JSON.stringify(ids)).all()).results;
    if(rows.length!==ids.length||rows.some(row=>row.status!=='attached'))fail(409,'PhotoAttachmentRequired');
    const result=await env.DB.prepare(`UPDATE diary_e2ee_uploads SET status='committed',committed_entry=?,committed_ids=? WHERE id=? AND status='active' AND (SELECT generation FROM diary_e2ee_control WHERE id=1)=?`).bind(entry.id,JSON.stringify(ids),current.id,lease.generation).run();if(!result.meta.changes)fail(409,'UploadCommitConflict');return json({ok:true});
  }
  if(method==='DELETE') {
    const rows=(await env.DB.prepare(`SELECT id FROM diary_e2ee_media WHERE session_id=? AND status IN ('uploading','ready','retiring') ${match[3]?'AND id=?':''}`).bind(current.id,...(match[3]?[match[3]]:[])).all()).results;
    for(const row of rows)await retireMedia(env,actor,row.id,{stage:true});
    if(!match[3])await env.DB.prepare("UPDATE diary_e2ee_uploads SET status='retiring' WHERE id=? AND status='active'").bind(current.id).run();return json({ok:true});
  }
  if(method!=='POST'||!match[2]||match[3])fail(405,'MethodNotAllowed');
  if(current.status!=='active'||current.expires_at<=Date.now())fail(409,'UploadExpired');
  const form=await readMultipartForm(request,80*1024*1024);
  if([...form.keys()].some(k=>!['id','epoch','metadata','original','display','thumbnail'].includes(k)))fail(400,'PlaintextMetadataRejected');
  const encoded=form.get('metadata');if(typeof encoded!=='string'||encoded.length>20000)fail(400,'InvalidMetadata');
  let metadata;try{metadata=JSON.parse(encoded);}catch{fail(400,'InvalidMetadata');}
  const id=form.get('id'),epoch=Number(form.get('epoch'));
  if(!uuid(id)||!Number.isSafeInteger(epoch)||epoch<1)fail(400,'InvalidPhoto');validateEnvelope(metadata);
  const digests={};for(const kind of ['original','display','thumbnail']){
    const file=form.get(kind);
    if(!(file instanceof Blob)||file.type!=='application/octet-stream'||file.name!==`${kind}.bin`||file.size<=PHOTO_OVERHEAD||file.size>(kind==='original'?64:kind==='display'?8:2)*1024*1024+PHOTO_OVERHEAD)fail(400,'InvalidPhotoPart');
    if(!photoHeader(new Uint8Array(await file.slice(0,PHOTO_OVERHEAD).arrayBuffer())))fail(409,'PhotoEncryptionRequired');
    digests[kind]=await photoDigest(file);
  }
  const hash=b64(await crypto.subtle.digest('SHA-256',encode({id,epoch,metadata,digests}))),prefix=`${PHOTO_PREFIX}${actor.activeHouseholdId}/${current.id}/${id}`;
  await env.DB.prepare(`INSERT INTO diary_e2ee_media(id,household,account_id,session_id,status,original_key,display_key,thumbnail_key,metadata,epoch,request_hash,expires_at) SELECT ?,?,?,?,'uploading',?,?,?,?,?,?,? WHERE (SELECT generation FROM diary_e2ee_control WHERE id=1)=? ON CONFLICT DO NOTHING`).bind(id,actor.activeHouseholdId,actor.accountId,current.id,`${prefix}/original`,`${prefix}/display`,`${prefix}/thumbnail`,JSON.stringify(metadata),epoch,hash,current.expires_at,lease.generation).run();
  const row=await env.DB.prepare('SELECT * FROM diary_e2ee_media WHERE id=?').bind(id).first();
  if(!row||row.session_id!==current.id||row.account_id!==actor.accountId||row.request_hash!==hash||row.status==='retiring')fail(409,'PhotoUploadConflict');
  if(!['ready','attached'].includes(row.status)) {
    const writes=await Promise.allSettled(['original','display','thumbnail'].map(kind=>env.MEDIA.put(row[`${kind}_key`],form.get(kind).stream(),{httpMetadata:{contentType:'application/octet-stream'}})));
    if(writes.some(write=>write.status==='rejected'))fail(503,'PhotoUploadIncomplete');
    const result=await env.DB.prepare(`UPDATE diary_e2ee_media SET status='ready' WHERE id=? AND status='uploading' AND (SELECT generation FROM diary_e2ee_control WHERE id=1)=? AND EXISTS(SELECT 1 FROM diary_e2ee_uploads WHERE id=? AND status='active' AND expires_at>?)`).bind(id,lease.generation,current.id,Date.now()).run();
    if(!result.meta.changes){const saved=await env.DB.prepare('SELECT status FROM diary_e2ee_media WHERE id=?').bind(id).first();if(!['ready','attached'].includes(saved?.status))fail(409,'PhotoUploadConflict');}
  }
  return json({photo:{id},metadata,epoch});
}

const base = "/api/hdd-photos";
export const hddHouseholds = ["tanaka-household", "chiharu-household"];
const prefix = "diary/hdd-photo-sync/v1";
const guid = /^[0-9a-f]{32}$/;
const photoId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const recordId = /^[1-9][0-9]{0,15}$/;
const utf8 = new TextEncoder();
const validId = value => typeof value === "string" && guid.test(value);
const validHousehold = value => hddHouseholds.includes(value);
const validInt = value => Number.isSafeInteger(value) && value > 0;
const deviceKey = id => `${prefix}/devices/${id}`;
const indexKey = (household, id, revision) => `${prefix}/index/${household}/${id}/${revision}`;

const json = (value, status = 200) => Response.json(value, {status, headers: {"Cache-Control": "no-store"}});
const problem = (status, code) => json({code}, status);

export function hddProof(id, stamp, pathname, search) {
  return utf8.encode(`T-ROOM Diary HDD device v1\n${id}\n${stamp}\nGET\n${pathname}${search}`);
}

async function signKey(value) {
  if (value?.kty !== "EC" || value.crv !== "P-256" || unb64(value.x, 43).length !== 32 || unb64(value.y, 43).length !== 32)
    throw new Error("InvalidDeviceKey");
  return crypto.subtle.importKey("jwk", {kty:"EC", crv:"P-256", x:value.x, y:value.y},
    {name:"ECDSA", namedCurve:"P-256"}, false, ["verify"]);
}

async function body(request, limit) {
  const reader = request.body?.getReader();
  if (!reader) throw new Error("MissingBody");
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.length;
      if (length > limit) throw new Error("BodyTooLarge");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return new Response(new Blob(chunks)).json();
}

async function htmlSession(env, session) {
  return session?.authMethod === "passkey" && session.serviceAccountId === session.accountId
    && await validateServicePasskeySession(session, env, "diary");
}

async function register(request, env, session) {
  if (!session.isGlobalOwner || session.accountId !== "main-admin" || session.identityId !== "primary-admin")
    return problem(403, "OwnerRequired");
  const age = Date.now() - Date.parse(session.startedAt);
  if (!Number.isFinite(age) || age < 0 || age > 300_000)
    return problem(403, "RecentPasskeyRequired");
  const value = await body(request, 8000);
  if (!validId(value?.id) || !Array.isArray(value.keys) || value.keys.length !== hddHouseholds.length
      || !hddHouseholds.every(h => value.keys.some(key => key.household === h && validInt(key.epoch)
        && unb64(key.wrapped, 512).length === 384))) return problem(400, "InvalidDevice");
  await signKey(value.publicKey);
  const stored = {
    publicKey:{kty:"EC", crv:"P-256", x:value.publicKey.x, y:value.publicKey.y},
    keys:value.keys.map(({household,epoch,wrapped})=>({household,epoch,wrapped})),
    authority:{identityId:session.identityId,credentialId:session.credentialId,serviceLinkId:session.serviceLinkId,
      serviceAccountId:session.serviceAccountId,passkeySessionEpoch:session.passkeySessionEpoch,authMethod:"passkey"},
    registered:Date.now()
  };
  const result = await env.MEDIA.put(deviceKey(value.id), JSON.stringify(stored), {onlyIf:{etagDoesNotMatch:"*"}});
  if (result) return json({registered:true});
  const existing = await (await env.MEDIA.get(deviceKey(value.id)))?.json();
  const sameAuthority = existing && Object.keys(stored.authority).every(k=>existing.authority[k]===stored.authority[k]);
  const sameKey = existing && Object.keys(stored.publicKey).every(k=>existing.publicKey[k]===stored.publicKey[k]);
  const sameScopes = existing && stored.keys.every(k=>existing.keys.some(old=>old.household===k.household&&old.epoch===k.epoch));
  return sameAuthority&&sameKey&&sameScopes ? json({registered:true,reused:true}) : problem(409,"DeviceAlreadyRegistered");
}

async function writeIndex(request, env, session, url) {
  const household = url.searchParams.get("household"), id = url.searchParams.get("id");
  const revision = Number(url.searchParams.get("rev"));
  if (!validHousehold(household) || household !== session.activeHouseholdId || !recordId.test(id)
      || !validInt(revision)) return problem(400, "InvalidPhotoIndex");
  const row = await env.DB.prepare("SELECT author,epoch,photo_ids FROM diary_e2ee_records WHERE household=? AND id=? AND revision=? AND state='published'")
    .bind(household,id,revision).first();
  if (!row || !JSON.parse(row.photo_ids).length) return problem(409,"RecordChanged");
  if (!session.isGlobalOwner && !session.canManageEntries) return problem(403,"PhotoIndexDenied");
  const index = await body(request, 1_500_000);
  if (index?.epoch !== row.epoch || !index.envelope || unb64(index.envelope.nonce,16).length !== 12
      || unb64(index.envelope.ciphertext,1_490_000).length < 16) return problem(400,"InvalidPhotoIndex");
  // An index is visible only next to its exact published D1 revision.
  // A later edit does not overwrite an index in a previous snapshot.
  await env.MEDIA.put(indexKey(household,id,revision), JSON.stringify({
    nonce:index.envelope.nonce,ciphertext:index.envelope.ciphertext
  }), {onlyIf:{etagDoesNotMatch:"*"}});
  return json({saved:true});
}

async function device(request, env, url) {
  const id = request.headers.get("X-Diary-HDD-Device");
  const stamp = request.headers.get("X-Diary-HDD-Time");
  const signature = request.headers.get("X-Diary-HDD-Proof");
  const now = Math.floor(Date.now()/1000);
  if (!validId(id) || !/^\d{10}$/.test(stamp) || Math.abs(now-Number(stamp)) > 90 || !signature) return null;
  const saved = await env.MEDIA.get(deviceKey(id));
  if (!saved) return null;
  const grant = await saved.json();
  const key = await signKey(grant.publicKey);
  if (!await crypto.subtle.verify({name:"ECDSA",hash:"SHA-256"}, key, unb64(signature,86),
      hddProof(id,stamp,url.pathname,url.search))) return null;
  if (grant.authority?.serviceAccountId !== "main-admin" || grant.authority?.identityId !== "primary-admin"
      || !await validateServicePasskeySession(grant.authority,env,"diary")) return null;
  return grant;
}

async function catalog(env, url) {
  const household = url.searchParams.get("household");
  const since = Number(url.searchParams.get("since") ?? -1);
  const fixed = Number(url.searchParams.get("at") ?? -1);
  const after = url.searchParams.get("after") ?? "";
  if (!validHousehold(household) || !Number.isSafeInteger(since) || since < -1
      || !Number.isSafeInteger(fixed) || fixed < -1 || (after && !recordId.test(after))) return problem(400,"InvalidCatalog");
  const head = () => env.DB.prepare("SELECT COALESCE(MAX(seq),0) AS seq FROM diary_e2ee_changes WHERE household=?").bind(household);
  const query = since < 0
    ? env.DB.prepare("SELECT id,revision,epoch,state,photo_ids FROM diary_e2ee_records WHERE household=? AND id>? AND state='published' AND json_array_length(photo_ids)>0 ORDER BY id LIMIT 21").bind(household,after)
    : env.DB.prepare(`SELECT c.id,r.revision,r.epoch,r.state,r.photo_ids
        FROM (SELECT DISTINCT id FROM diary_e2ee_changes WHERE household=? AND seq>? AND id>?) c
        LEFT JOIN diary_e2ee_records r ON r.household=? AND r.id=c.id
        WHERE c.id NOT GLOB '*[^0-9]*' ORDER BY c.id LIMIT 21`).bind(household,since,after,household);
  const [sequence,result] = await env.DB.batch([head(),query]);
  const seq = sequence.results[0].seq;
  if (seq < since || fixed >= 0 && seq !== fixed) return problem(409,"CatalogChanged");
  if (since === seq) return json({sequence:seq,items:[],next:null});
  const selected = result.results.slice(0,20);
  const items = [];
  for (const row of selected) {
    const photoIds = row.state === "published" ? JSON.parse(row.photo_ids) : [];
    let envelope = null;
    if (photoIds.length) {
      const entry = await env.MEDIA.get(indexKey(household,row.id,row.revision));
      if (!entry) return problem(409,"PhotoIndexPreparing");
      envelope = await entry.json();
    }
    items.push({id:row.id,revision:row.revision ?? 0,epoch:row.epoch ?? 0,photoIds,envelope});
  }
  if ((await head().first()).seq !== seq) return problem(409,"CatalogChanged");
  return json({sequence:seq,items,next:result.results.length>20?selected.at(-1).id:null});
}

async function original(env, url) {
  const household=url.searchParams.get("household"), id=url.searchParams.get("id"), photo=url.searchParams.get("photo");
  const revision=Number(url.searchParams.get("rev"));
  if (!validHousehold(household)||!recordId.test(id)||!photoId.test(photo)||!validInt(revision)) return problem(400,"InvalidOriginal");
  const row=await env.DB.prepare(`SELECT m.original_key AS key FROM diary_e2ee_records r
    JOIN diary_e2ee_media m ON m.id=? AND m.household=r.household AND m.status='attached'
    WHERE r.household=? AND r.id=? AND r.revision=? AND r.state='published'
    AND EXISTS (SELECT 1 FROM json_each(r.photo_ids) WHERE value=m.id)`).bind(photo,household,id,revision).first();
  if (!row?.key?.startsWith(PHOTO_PREFIX)) return problem(404,"OriginalUnavailable");
  const object=await env.MEDIA.get(row.key);
  return object?.body ? new Response(object.body,{headers:{"Content-Type":"application/octet-stream",
    "Content-Length":String(object.size),"Cache-Control":"no-store"}}) : problem(404,"OriginalUnavailable");
}

export async function handleHddPhotos(request, env, url, path, getSession, validMutation, auditRegistration = async()=>{}) {
  if (env.DIARY_HDD_PHOTOS_ENABLED !== "true" || url.origin !== env.DIARY_ENCRYPTION_ORIGIN) return problem(404,"Unavailable");
  async function ready() {
    const control=await readRollout(env.DB);
    return control.phase==="encrypted"&&control.everEncrypted&&env.DIARY_PHOTO_ENCRYPTED_READS_ONLY==="true";
  }
  try {
    if (request.method === "POST" && [`${base}/register`,`${base}/index`].includes(path)) {
      if (!validMutation) return problem(403,"OriginDenied");
      const session=await getSession();
      if (!await htmlSession(env,session)) return problem(401,"AuthenticationRequired");
      if (!await ready()) return problem(423,"DiaryUnavailable");
      if (path.endsWith("/index")) return await writeIndex(request,env,session,url);
      const response=await register(request,env,session);
      if (response.ok) await auditRegistration(session);
      return response;
    }
    if (request.method !== "GET") return problem(405,"ReadOnly");
    if (![`${base}/keys`,`${base}/catalog`,`${base}/original`].includes(path)) return problem(404,"NotFound");
    const grant=await device(request,env,url);
    if (!grant) return problem(403,"DeviceDenied");
    if (!await ready()) return problem(423,"DiaryUnavailable");
    if (path.endsWith("/keys")) return json({keys:grant.keys});
    if (path.endsWith("/catalog")) return await catalog(env,url);
    return await original(env,url);
  } catch (error) {
    if (/Invalid|MissingBody|BodyTooLarge|base64/i.test(error?.message ?? "")) return problem(400,"InvalidRequest");
    return problem(503,"DiaryUnavailable");
  }
}
