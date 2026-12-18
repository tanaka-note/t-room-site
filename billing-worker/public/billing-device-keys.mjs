const databaseName = "troom-billing-device";
const storeName = "sessions";
const storageTimeoutMs = 1200;
const now = () => Math.floor(Date.now() / 1000);

// This cache holds capabilities for one validated Billing session. It is never
// consulted for credentials, recovery operations or server authorization.
function deviceStore(mode, operation) {
  return new Promise(resolve => {
    let transaction, result = null, finished = false;
    const finish = value => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      resolve(value);
    };
    const timeout = setTimeout(() => {
      finish(null);
      try { transaction?.abort(); } catch { /* It may have already finished. */ }
    }, storageTimeoutMs);
    try {
      const open = indexedDB.open(databaseName, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore(storeName).createIndex("expiry", "expiresAt");
      };
      open.onerror = open.onblocked = () => finish(null);
      open.onsuccess = () => {
        const db = open.result;
        if (finished) { db.close(); return; }
        try {
          transaction = db.transaction(storeName, mode);
          transaction.oncomplete = () => { db.close(); finish(result); };
          transaction.onabort = () => { db.close(); finish(null); };
          operation(transaction.objectStore(storeName), value => { result = value; });
        } catch {
          try { transaction?.abort(); } catch { /* It may have already finished. */ }
          db.close();
          finish(null);
        }
      };
    } catch { finish(null); }
  });
}

function validKey(key, type, algorithm, ...usages) {
  return typeof CryptoKey === "function" && key instanceof CryptoKey && key.type === type
    && key.extractable === false && key.algorithm.name === algorithm
    && key.usages.length === usages.length && usages.every(usage => key.usages.includes(usage));
}

function validVaultKeys(keys, primaryOwner) {
  return validKey(keys?.recipient, "private", "RSA-OAEP", "decrypt")
    && keys.recipient.algorithm.hash.name === "SHA-256" && keys.recipient.algorithm.modulusLength >= 3072
    && (primaryOwner ? validKey(keys.writer, "private", "ECDSA", "sign") && keys.writer.algorithm.namedCurve === "P-256" : keys.writer === null);
}

export function validBillingLedgerKeys(keys) {
  return validKey(keys?.cipher, "secret", "AES-GCM", "encrypt", "decrypt") && keys.cipher.algorithm.length === 256
    && validKey(keys.lookup, "secret", "HMAC", "sign") && keys.lookup.algorithm.hash.name === "SHA-256";
}

function binding(startup, vault) {
  const { generation, vaultContext } = startup;
  if (!generation || !vaultContext?.supportsPrf || !vault?.recipient?.publicKey) return null;
  return JSON.stringify([generation, vaultContext.credentialId, vaultContext.primaryOwner,
    vault.recipient.publicKey, vault.writer?.publicKey ?? null]);
}

function prune(store) {
  const request = store.index("expiry").openCursor(IDBKeyRange.upperBound(now()));
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    cursor.delete();
    cursor.continue();
  };
}

export async function saveBillingDeviceKeys(session, startup, keys, legacyLedgerKeys) {
  const context = binding(startup, keys.vault);
  const { recipient, writer } = keys;
  if (!session.keySession || !context || !(session.expiresAt > now())
    || !validVaultKeys({ recipient, writer }, startup.vaultContext.primaryOwner)) return;
  await deviceStore("readwrite", store => {
    prune(store);
    store.put({ context, recipient, writer, legacyLedgerKeys, expiresAt: session.expiresAt }, session.keySession);
  });
}

export async function loadBillingDeviceKeys(session, startup) {
  const { vaultContext } = startup;
  const context = binding(startup, vaultContext?.vault);
  if (!session.keySession || !context || !(session.expiresAt > now())) return null;
  const saved = await deviceStore("readwrite", (store, resolve) => {
    const request = store.get(session.keySession);
    request.onsuccess = () => {
      const entry = request.result;
      if (entry?.context === context && entry.expiresAt > now() && validVaultKeys(entry, vaultContext.primaryOwner)) resolve(entry);
      else if (entry) store.delete(session.keySession);
    };
    prune(store);
  });
  if (!saved) return null;
  const writerPublicKey = vaultContext.vault.writer?.publicKey;
  return {
    recipient: saved.recipient, writer: saved.writer, cloud: null,
    primaryOwner: vaultContext.primaryOwner, writerPublicKey,
    writerKeys: [...vaultContext.writerKeys, ...(writerPublicKey ? [writerPublicKey] : [])],
    legacyLedgerKeys: saved.legacyLedgerKeys instanceof Map ? saved.legacyLedgerKeys : new Map()
  };
}

export function renewBillingDeviceKeys(session) {
  if (!session.keySession || !(session.expiresAt > now())) return Promise.resolve(null);
  return deviceStore("readwrite", store => {
    const request = store.get(session.keySession);
    request.onsuccess = () => {
      const entry = request.result;
      if (entry && entry.expiresAt < session.expiresAt) {
        store.put({ ...entry, expiresAt: session.expiresAt }, session.keySession);
      }
    };
  });
}

export function clearBillingDeviceKeys(context) {
  return deviceStore("readwrite", store => {
    if (context) store.delete(context);
    prune(store);
  });
}
