import {
  b64,
  unb64,
  encode,
  verifyDirectory,
  unlockVault,
  unwrapGrant,
  signed,
  verifySigned,
} from "./crypto.mjs";
import {validDeviceKeys} from './device.mjs';

export const PHOTO_CONTEXT_HEADER = 'X-Diary-Photo-Context';
export const PHOTO_FORMAT_HEADER = 'X-Diary-Photo-Format';
export const PHOTO_EXPIRY_HEADER = 'X-Diary-Photo-Expires';

export function photoSessionClaims(session) {
  return { id:session.sessionId, identityId:session.identityId, credentialId:session.credentialId,
    serviceLinkId:session.serviceLinkId, accountId:session.accountId, version:session.accountVersion, epoch:session.passkeySessionEpoch };
}

// The digest binds a request to the already authenticated session. It carries
// no authority by itself and never contains the cookie or cryptographic keys.
export async function photoReadContext(keySession, household, rolloutGeneration, directoryGeneration) {
  const {id, identityId, credentialId, serviceLinkId, accountId, version, epoch} = keySession || {};
  if (![id, identityId, credentialId, serviceLinkId, accountId, household].every(value => typeof value === 'string' && value)
    || ![version, epoch, rolloutGeneration, directoryGeneration].every(Number.isSafeInteger)) return null;
  return b64(await crypto.subtle.digest('SHA-256', encode(['diary-photo-read/1', id, identityId,
    credentialId, serviceLinkId, accountId, version, epoch, household, rolloutGeneration, directoryGeneration])));
}

export const validPhotoEtag = value => typeof value === 'string' && /^"[A-Za-z0-9_-]{1,128}"$/.test(value);

const vaultBinding=(accountId,recipientId,vault)=>b64(encode({accountId,recipientId,publicKey:vault.publicKey,signPublicKey:vault.signPublicKey,privateEnvelope:vault.privateEnvelope}));
// Reuse only the non-extractable keys already unlocked by this login's
// preparation. The carrier is memory-only and consumed exactly once. Trust,
// directory, grants and both live session checks still run in unlockSession.
export function rememberPreparedVault(authentication,info,privateKeys) {
  authentication.diaryPreparedKeys={binding:vaultBinding(info.accountId,info.recipientId,info.vault),credentialId:info.webAuthnCredentialId,privateKeys};
}
export function takePreparedVault(authentication,profile) {
  const saved=authentication?.diaryPreparedKeys;
  if(authentication)authentication.diaryPreparedKeys=null;
  if(saved&&saved.credentialId===authentication.credentialId&&saved.credentialId===profile.webAuthnCredentialId&&saved.binding===vaultBinding(profile.actor.accountId,profile.actor.credentialId,profile.vault)&&validDeviceKeys(saved.privateKeys))return saved.privateKeys;
}
// Callers supply an externally pinned trust anchor and last known generation.
// PRF material is consumed and erased, including on validation failures.
export async function unlockSession({
  prf,
  profile,
  anchor,
  minimumGeneration,
  checkSession,
  cachedPrivateKeys,
}) {
  try {
    if(cachedPrivateKeys&&!validDeviceKeys(cachedPrivateKeys))throw new Error('InvalidDeviceKey');
    if (!(await checkSession())) throw new Error("SessionExpired");
    const directory = await verifyDirectory(
      profile.directory,
      anchor,
      minimumGeneration,
    );
    if (b64(encode(profile.epochs)) !== b64(encode(directory.epochs)))
      throw new Error("InvalidEpochRegistry");
    const member = directory.members.find(
      (m) =>
        m.accountId === profile.actor.accountId &&
        m.credentialId === profile.actor.credentialId,
    );
    if (!member || !member.households.includes(profile.household))
      throw new Error("GrantDenied");
    const privateKeys = cachedPrivateKeys || await unlockVault(
      prf,
      profile.actor.credentialId,
      profile.vault,
    );
    await verifySigned(
      await signed({ credentialId: member.credentialId }, privateKeys.sign),
      member.signPublicKey,
    );
    const keys = new Map(),recordKeys=new Map(),photoSeeds=new Map();
    for (const grant of profile.grants) {
      const value = grant.value;
      if (keys.has(value.scope)) throw new Error("DuplicateGrant");
      keys.set(
        value.scope,
        await unwrapGrant(grant, {
          directory,
          anchor,
          accountId: member.accountId,
          credentialId: member.credentialId,
          household: value.household,
          scope: value.scope,
          epoch: profile.epochs[value.scope],
          privateKey: privateKeys.rsa,
        }),
      );
      if (value.scope === `${value.household}:published`)
        photoSeeds.set(value.household,await photoSeedFromVerifiedGrant(grant,privateKeys.rsa));
    }
    if((profile.recordGrants||[]).length>5000)throw new Error("GrantLimit");
    for(const packet of profile.recordGrants||[]){const value=packet.value;if(value.kind!=="record"||!Number.isSafeInteger(value.revision)||value.revision<1||!value.id)throw new Error("InvalidRecordGrant");const id=`${value.id}:${value.revision}`;if(recordKeys.has(id))throw new Error("DuplicateGrant");recordKeys.set(id,await unwrapGrant(packet,{directory,anchor,accountId:member.accountId,credentialId:member.credentialId,household:value.household,scope:value.scope,epoch:profile.epochs[value.scope],privateKey:privateKeys.rsa}));}
    if (member.scopes.some((scope) => !keys.has(scope)))
      throw new Error("IncompleteGrants");
    if (!(await checkSession())) throw new Error("SessionExpired");
    return {directory,keys,privateKeys,recordKeys,photoSeeds};
  } finally {
    prf?.fill(0);
  }
}

const utf8 = new TextEncoder();
const token = /^[a-z0-9-]{1,64}$/;
const entryId = /^[1-9][0-9]{0,15}$/;
const photoId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function photoIndexBinding(household, id, revision, epoch) {
  if (!token.test(household) || !entryId.test(id)
      || !Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(epoch) || epoch < 1)
    throw new Error("InvalidPhotoIndexBinding");
  return utf8.encode(`T-ROOM Diary HDD photo index v1\n${household}\n${id}\n${revision}\n${epoch}`);
}

export async function derivePhotoIndexBytes(seed, household, epoch) {
  if (!token.test(household) || !Number.isSafeInteger(epoch) || epoch < 1) throw new Error("InvalidPhotoIndexScope");
  return new Uint8Array(await crypto.subtle.deriveBits({
    name: "HKDF", hash: "SHA-256", salt: utf8.encode("T-ROOM Diary HDD photo scope v1"),
    info: utf8.encode(`${household}\n${epoch}`)
  }, seed, 256));
}

// The session has already authenticated this packet with unwrapGrant.
export async function photoSeedFromVerifiedGrant(grant,privateKey) {
  const {wrapped,...label}=grant.value;
  const bytes=new Uint8Array(await crypto.subtle.decrypt({name:"RSA-OAEP",label:encode(label)},privateKey,unb64(wrapped,512)));
  try {
    if(bytes.length!==32)throw new Error("InvalidPhotoIndexScope");
    return await crypto.subtle.importKey("raw",bytes,"HKDF",false,["deriveBits"]);
  } finally {
    bytes.fill(0);
  }
}

export async function sealPhotoIndex(seed, row, entry) {
  const { household, id, revision, epoch, photoIds } = row;
  const binding = photoIndexBinding(household, id, revision, epoch);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.entryDate)
      || !Array.isArray(entry.photos) || entry.photos.length !== photoIds.length)
    throw new Error("InvalidPhotoIndexEntry");
  const photos = entry.photos.map((photo, position) => {
    if (!photoId.test(photo.id) || photo.id !== photoIds[position] || photo.crypto?.version !== 1
        || unb64(photo.crypto.key, 43).length !== 32 || !Number.isSafeInteger(photo.originalSize)
        || photo.originalSize < 1 || photo.originalSize > 64 * 1024 * 1024
        || typeof photo.fileName !== "string" || photo.fileName.length > 1024)
      throw new Error("InvalidPhotoIndexOriginal");
    return { id: photo.id, fileName: photo.fileName, size: photo.originalSize, key: photo.crypto.key };
  });
  const bytes = await derivePhotoIndexBytes(seed, household, epoch);
  try {
    const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt"]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const plain = utf8.encode(JSON.stringify({ date: entry.entryDate, photos }));
    try {
      const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: binding }, key, plain);
      return { nonce: b64(nonce), ciphertext: b64(new Uint8Array(ciphertext)) };
    } finally {
      plain.fill(0);
    }
  } finally {
    bytes.fill(0);
  }
}

export async function wrapPhotoIndexKey(seed, household, epoch, publicKey) {
  const bytes = await derivePhotoIndexBytes(seed, household, epoch);
  try {
    return b64(new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, bytes)));
  } finally {
    bytes.fill(0);
  }
}
