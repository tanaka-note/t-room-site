import assert from "node:assert/strict";
import { test } from "node:test";
import { b64, unb64 } from "../../e2ee/crypto.mjs";
import { derivePhotoIndexBytes, photoIndexBinding, sealPhotoIndex, wrapPhotoIndexKey } from "../../e2ee/session.mjs";
import { handleHddPhotos, hddProof, hddHouseholds } from "../../e2ee/media.mjs";
import { memoryDatabase } from "./sqlite.mjs";

const origin="https://diary.test";
const owner={isGlobalOwner:true,canManageEntries:true,accountId:"main-admin",serviceAccountId:"main-admin",
  identityId:"primary-admin",credentialId:"credential-fixture",serviceLinkId:"link-fixture",
  authMethod:"passkey",passkeySessionEpoch:"epoch-fixture",activeHouseholdId:hddHouseholds[0]};

test("HDD photo keys decrypt the photo-only index and cannot decrypt the diary scope",async()=>{
  const household=hddHouseholds[0], id=crypto.randomUUID();
  const base=crypto.getRandomValues(new Uint8Array(32));
  const seed=await crypto.subtle.importKey("raw",base,"HKDF",false,["deriveBits"]);
  const row={household,id:"123",revision:7,epoch:2,photoIds:[id]};
  const descriptor={entryDate:"2026-12-01",content:"diary body",title:"diary title",
    photos:[{id,fileName:"sample.jpg",originalSize:12,crypto:{version:1,key:b64(new Uint8Array(32))}}]};
  const index=await sealPhotoIndex(seed,row,descriptor);
  const key=await derivePhotoIndexBytes(seed,household,row.epoch);
  assert.notDeepEqual(key,base);
  const pair=await crypto.subtle.generateKey({name:"RSA-OAEP",hash:"SHA-256",modulusLength:3072,
    publicExponent:new Uint8Array([1,0,1])},false,["encrypt","decrypt"]);
  const wrapped=await wrapPhotoIndexKey(seed,household,row.epoch,pair.publicKey);
  const exported=await crypto.subtle.decrypt({name:"RSA-OAEP"},pair.privateKey,unb64(wrapped));
  assert.deepEqual(new Uint8Array(exported),key);
  const aes=await crypto.subtle.importKey("raw",key,"AES-GCM",false,["decrypt"]);
  const open=async(b)=>JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt(
    {name:"AES-GCM",iv:unb64(index.nonce),additionalData:b},aes,unb64(index.ciphertext))));
  const result=await open(photoIndexBinding(household,row.id,row.revision,row.epoch));
  assert.deepEqual(result,{date:"2026-12-01",photos:[{id,fileName:"sample.jpg",size:12,key:descriptor.photos[0].crypto.key}]});
  await assert.rejects(open(photoIndexBinding(hddHouseholds[1],row.id,row.revision,row.epoch)));
  await assert.rejects(open(photoIndexBinding(household,row.id,row.revision+1,row.epoch)));
});

test("HDD device sees only published originals and explicit removals under current owner authority", async()=>{
  const db=memoryDatabase();
  await db.prepare("UPDATE diary_e2ee_control SET phase='encrypted',generation=1,ever_encrypted=1").run();
  let allowed=true;
  const objects=new Map();
  const env={DB:db,DIARY_ENCRYPTION_ORIGIN:origin,DIARY_PHOTO_ENCRYPTED_READS_ONLY:"true",
    DIARY_HDD_PHOTOS_ENABLED:"true",PASSKEY_ENABLED:"true",
    SECURITY:{validatePasskeySession: async input=>({valid:allowed && input.service==="diary" &&
      input.credentialId===owner.credentialId && input.sessionEpoch===owner.passkeySessionEpoch})},
    MEDIA:{
      put:async(key,bytes,options)=>{
        if(options?.onlyIf?.etagDoesNotMatch==="*"&&objects.has(key))return null;
        objects.set(key,bytes);return {};
      },
      get:async key=>objects.has(key)?{json:async()=>JSON.parse(objects.get(key)),body:objects.get(key),
        size:objects.get(key).length}:null
    }
  };
  const id="f".repeat(32), photo=crypto.randomUUID();
  const pair=await crypto.subtle.generateKey({name:"ECDSA",namedCurve:"P-256"},true,["sign","verify"]);
  const publicKey=await crypto.subtle.exportKey("jwk",pair.publicKey);
  const call=async(route,{method="GET",value,session,proof=false,pathOverride,stamp=Math.floor(Date.now()/1000)}={})=>{
    const url=new URL("/diary/api/hdd-photos/"+route,origin);
    const headers=new Headers();
    if (proof) {
      const signature=await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},pair.privateKey,
        hddProof(id,stamp,pathOverride??url.pathname,url.search));
      headers.set("X-Diary-HDD-Device",id);headers.set("X-Diary-HDD-Time",stamp);headers.set("X-Diary-HDD-Proof",b64(new Uint8Array(signature)));
    }
    return handleHddPhotos(new Request(url,{method,headers,...(value?{body:JSON.stringify(value)}:{})}),
      env,url,url.pathname.slice("/diary".length),async()=>session,true);
  };
  const registration={id,publicKey,keys:hddHouseholds.map(household=>({household,epoch:1,wrapped:b64(new Uint8Array(384))}))};
  const register=session=>call("register",{method:"POST",value:registration,session});
  assert.equal((await register({...owner,isGlobalOwner:false})).status,403);
  const recent={...owner,startedAt:new Date().toISOString()};
  assert.equal((await register({...recent,startedAt:new Date(Date.now()-301000).toISOString()})).status,403);
  assert.equal((await register(recent)).status,200);
  assert.equal((await (await register(recent)).json()).reused,true);
  assert.equal((await call("keys")).status,403);
  assert.equal((await call("keys",{proof:true,pathOverride:"/wrong"})).status,403);
  assert.equal((await call("keys",{proof:true,stamp:1000000000})).status,403);
  assert.equal((await call("keys",{proof:true,method:"DELETE"})).status,405);
  assert.equal((await call("entries",{proof:true})).status,404);
  const household=hddHouseholds[0],assetKey="diary/encrypted-photos/v1/fixture/original";
  const add=async(id,state,photos)=>{
    await db.prepare("INSERT INTO diary_e2ee_records VALUES(?,?,?,?,?,1,1,NULL,NULL,'[]','{}','{}',?,?,?,'{}','{}')")
      .bind(id,household,household+":published",state,owner.accountId,JSON.stringify(photos),id,id).run();
  };
  await add("10","published",[photo]);
  await add("15","draft",[]);
  await db.prepare("INSERT INTO diary_e2ee_media VALUES(?,?,?,'fixture','attached',?,?,?,'{}',1,'fixture',0,NULL)")
    .bind(photo,household,owner.accountId,assetKey,assetKey+"-display",assetKey+"-thumb").run();
  objects.set(assetKey,new Uint8Array([4,2]));
  const get=route=>call(route,{proof:true});
  const lookup=`catalog?household=${household}&since=-1`;
  const pending=await get(lookup);assert.equal(pending.status,409);assert.equal((await pending.json()).code,"PhotoIndexPreparing");
  const index={epoch:1,envelope:{nonce:b64(new Uint8Array(12)),ciphertext:b64(new Uint8Array(32))}};
  assert.equal((await call(`index?household=${household}&id=10&rev=1`,{method:"POST",session:owner,value:index})).status,200);
  const catalog=await (await get(lookup)).json();
  assert.deepEqual(catalog.items,[{id:"10",revision:1,epoch:1,photoIds:[photo],envelope:index.envelope}]);
  const original=`original?household=${household}&id=10&rev=1&photo=${photo}`;
  assert.deepEqual(new Uint8Array(await (await get(original)).arrayBuffer()),new Uint8Array([4,2]));
  assert.equal((await get(original.replace(household,hddHouseholds[1]))).status,404);
  await db.prepare("UPDATE diary_e2ee_records SET state='trash',revision=2 WHERE id='10'").run();
  assert.equal((await get(original)).status,404);
  const changed=await (await get(`catalog?household=${household}&since=${catalog.sequence}`)).json();
  assert.deepEqual(changed.items,[{id:"10",revision:2,epoch:1,photoIds:[],envelope:null}]);
  allowed=false;
  assert.equal((await get(lookup)).status,403);
});
