import { wrapMaster, unwrapMaster, recordKeys, keyScope } from './household-crypto.mjs';

const enc = new TextEncoder();
export const scope = (session, keyId) => ({ householdId: 'workout:' + session.accountId, keyId });

export async function prepareKeys(api, session, prf, check, beforeInitialize = () => {}) {
  if (!(prf instanceof Uint8Array) || prf.length !== 32) {
    throw new Error('この環境ではパスキーで暗号鍵を開けません。PRFに対応するブラウザでお試しください。');
  }
  const context = await api('/passkey/keys');
  check();
  const privateKey = await globalThis.TRoomCrypto.unlockAdminPrivateKeyWithPasskey(prf, context.envelope);
  prf.fill(0);
  check();
  let config = context.config;
  if (!config) {
    await beforeInitialize();
    check();
    const keyId = crypto.randomUUID(), master = crypto.getRandomValues(new Uint8Array(32));
    try {
      const wrappedKey = await wrapMaster(master, context.publicKey, keyScope(scope(session, keyId)));
      const hash = await crypto.subtle.digest('SHA-256', enc.encode(JSON.stringify(context.publicKey)));
      const fingerprint = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
      check();
      ({ config } = await api('/passkey/keys', { keyId, wrappedKey, fingerprint }));
    } finally {
      master.fill(0);
    }
  }
  check();
  if (session.keyId && config.keyId !== session.keyId) throw new Error('暗号鍵の世代が変わりました。パスキーでログインし直してください。');
  const master = await unwrapMaster(privateKey, config.wrappedKey, keyScope(scope(session, config.keyId)));
  try {
    return { keys: await recordKeys(master), keyId: config.keyId };
  } finally {
    master.fill(0);
  }
}
