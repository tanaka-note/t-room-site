import { decryptRow, encryptRow, opaqueId } from './household-crypto.mjs';
import { scope } from './record-crypto.mjs';
import { dayValid, dateValid, exerciseValid, indexValid, summarize } from './domain.mjs';

const maxCache = 20_000_000;
const pageYield = () => new Promise(resolve => setTimeout(resolve, 0));
let opening;
export async function cache(action, id, value) {
  if (!globalThis.indexedDB) return null;
  try {
    opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open('troom-workout-v1', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('values');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const db = await opening;
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('values', action === 'get' ? 'readonly' : 'readwrite');
      const store = tx.objectStore('values');
      let request;
      if (action === 'advance') {
        request = store.get(id);
        request.onsuccess = () => {
          const prior = request.result;
          if (prior?.keyId !== value.keyId || prior.revision <= value.revision) store.put(value, id);
        };
      } else if (action === 'prune-keys') {
        request = store.openCursor(IDBKeyRange.bound('key:', 'key:\uffff'));
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          if (!Number.isFinite(cursor.value?.expiresAt) || cursor.value.expiresAt <= Date.now() / 1000) cursor.delete();
          cursor.continue();
        };
      } else {
        request = action === 'get' ? store.get(id) : action === 'put' ? store.put(value, id) : store.delete(id);
      }
      tx.oncomplete = () => resolve(request.result ?? null);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    return null;
  }
}
export const keyCacheId = session => 'key:' + session.sessionContext;
export const checkpointCacheId = session => 'checkpoint:' + session.accountId + ':' + session.identityId;
export const keyBinding = session => JSON.stringify([session.sessionContext, session.identityId, session.credentialId,
  session.linkId, session.accountId, session.epoch, session.version, session.keyId]);
export function validKeys(keys) {
  return keys?.aes instanceof CryptoKey && keys.aes.extractable === false && keys.aes.algorithm.name === 'AES-GCM'
    && keys.aes.algorithm.length === 256 && keys.aes.usages.includes('decrypt') && keys.aes.usages.includes('encrypt')
    && keys.index instanceof CryptoKey && keys.index.extractable === false && keys.index.algorithm.name === 'HMAC'
    && keys.index.algorithm.hash.name === 'SHA-256' && keys.index.usages.includes('sign');
}

export function createStore(api, session, keys, check) {
  const config = scope(session, session.keyId);
  const namespace = session.accountId + ':' + session.identityId;
  const cacheId = 'index:' + namespace, checkpointId = checkpointCacheId(session);
  let rows = new Map(), revision = 0, ready = false, active, pending;
  const exercises = new Map(), days = new Map(), details = new Map();
  const label = row => row.kind + ':' + row.id;
  const invalid = () => new Error('暗号化データの照合に失敗しました。読み込み直してください。');
  const expand = row => ({ kind: row.kind, id: row.id, payload: { ...row, keyId: config.keyId, version: 1 } });

  async function apply(next, row, maximum) {
    if (!['exercise', 'index'].includes(row.kind) || !Number.isSafeInteger(row.revision) || row.revision < 1
      || row.revision > maximum || !/^[A-Za-z0-9_-]{43}$/.test(row.id)) throw invalid();
    if (row.ciphertext === null && row.iv === null) {
      if (row.kind !== 'index') throw invalid();
      next.delete(label(row));
      return;
    }
    const value = await decryptRow(keys, config, expand(row));
    check();
    if (!(row.kind === 'index' ? indexValid(value) : exerciseValid(value))) throw invalid();
    next.set(label(row), { kind: row.kind, id: row.id, revision: row.revision, value });
  }

  function publish(next, version) {
    const nextExercises = new Map(), nextDays = new Map();
    for (const row of next.values()) {
      if (row.kind === 'exercise') nextExercises.set(row.value.id, row.value);
      else nextDays.set(row.value.id, { ...row.value, revision: row.revision });
    }
    for (const day of nextDays.values()) {
      if (day.exercises.some(entry => !nextExercises.has(entry.id))) throw invalid();
    }
    rows = next;
    revision = version;
    exercises.clear();
    days.clear();
    for (const [id, exercise] of nextExercises) exercises.set(id, exercise);
    for (const [date, day] of nextDays) days.set(date, day);
    for (const [date, value] of details) if (days.get(date)?.revision !== value.revision) details.delete(date);
    ready = true;
  }

  async function saveCache(snapshot, version) {
    try {
      check();
      await cache('advance', checkpointId, { keyId: config.keyId, revision: version });
      check();
      const contents = { id: 'index', revision: version, rows: [...snapshot.values()] };
      if (new TextEncoder().encode(JSON.stringify(contents)).byteLength > maxCache / 1.4) {
        await cache('delete', cacheId);
        return;
      }
      const envelope = await encryptRow(keys, config, 'cache', contents);
      check();
      await cache('advance', cacheId, { keyId: config.keyId, revision: version, envelope });
    } catch { /* A cache is optional; the server revision remains authoritative. */ }
  }

  async function cachedSnapshot() {
    const saved = await cache('get', cacheId);
    check();
    const envelope = saved?.envelope;
    if (!envelope || envelope.kind !== 'cache' || envelope.payload.keyId !== config.keyId) return null;
    try {
      const stored = await decryptRow(keys, config, envelope);
      if (stored.id !== 'index' || saved.revision !== stored.revision || !Number.isSafeInteger(stored.revision) || !Array.isArray(stored.rows)) return null;
      const indexed = new Map();
      for (const row of stored.rows) {
        if (row.kind !== 'exercise' && row.kind !== 'index') return null;
        if (!(row.kind === 'index' ? indexValid(row.value) : exerciseValid(row.value))) return null;
        if (indexed.has(label(row)) || !Number.isSafeInteger(row.revision) || row.revision > stored.revision) return null;
        indexed.set(label(row), row);
      }
      return { revision: stored.revision, rows: indexed };
    } catch { return null; }
  }

  async function synchronize(foreground) {
    const checkpoint = await cache('get', checkpointId);
    const saved = !ready ? await cachedSnapshot() : { revision, rows };
    check();
    const base = saved && saved.revision <= (ready ? Math.max(revision, session.revision) : session.revision) ? saved : null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const next = new Map(base?.rows), since = base?.revision ?? 0;
        let version, after = null;
        do {
          const params = new URLSearchParams({ since });
          if (after) { params.set('after', after); params.set('until', version); }
          const response = await api('/records?' + params, undefined, foreground && !after);
          check();
          const seenRevision = checkpoint?.keyId === config.keyId ? checkpoint.revision : 0;
          if (response.revision < seenRevision) throw new Error("サーバーの記録が既知の世代より古いため、表示を停止しました。");
          if (response.keyId !== config.keyId || !Number.isSafeInteger(response.revision) || response.revision < since
            || (version !== undefined && response.revision !== version) || !Array.isArray(response.rows)) throw invalid();
          version = response.revision;
          for (let start = 0; start < response.rows.length; start += 8) {
            await Promise.all(response.rows.slice(start, start + 8).map(row => apply(next, row, version)));
            await pageYield();
            check();
          }
          after = response.next;
        } while (after);
        publish(next, version);
        if (!base || base.revision !== version) void saveCache(new Map(next), version);
        return;
      } catch (error) {
        if (error.code !== 'revision_conflict' || attempt === 2) throw error;
      }
    }
  }

  function sync(foreground = false) {
    active ??= synchronize(foreground).finally(() => { active = null; });
    return active;
  }

  async function loadDay(date, foreground = true) {
    if (!dateValid(date)) throw invalid();
    const entry = days.get(date);
    if (!entry) return { id: date, lines: [] };
    const cached = details.get(date);
    if (cached?.revision === entry.revision) return structuredClone(cached.day);
    const id = await opaqueId(keys, config, 'day', date);
    const row = await api('/day?' + new URLSearchParams({ id, revision: entry.revision }), undefined, foreground);
    const day = await decryptRow(keys, config, expand(row));
    check();
    if (!dayValid(day) || day.id !== date || JSON.stringify(summarize(day).exercises) !== JSON.stringify(entry.exercises)) throw invalid();
    details.set(date, { revision: entry.revision, day });
    if (details.size > 20) details.delete(details.keys().next().value);
    return structuredClone(day);
  }

  async function write(value, kind, expectedRevision) {
    const signature = JSON.stringify({ value, kind, expectedRevision });
    if (pending?.signature !== signature) {
      const writes = [];
      if (kind === 'exercise') {
        if (!exerciseValid(value)) throw new Error('種目名と部位を確認してください。');
        const existing = exercises.get(value.id);
        const registeredRevision = existing ? existing.registeredRevision : expectedRevision + 1;
        writes.push(await encryptRow(keys, config, kind, { ...value, registeredRevision }));
      } else {
        if (!dateValid(value.id) || (value.lines.length && !dayValid(value))) throw new Error('実施日、重量、回数、セット数を確認してください。');
        if (value.lines.some(line => !exercises.has(line.exerciseId))) throw new Error('この種目を取得できません。');
        for (const [type, record] of [['day', value], ['index', summarize(value)]]) {
          if (value.lines.length) writes.push(await encryptRow(keys, config, type, record));
          else writes.push({ kind: type, id: await opaqueId(keys, config, type, value.id), payload: { iv: null, ciphertext: null } });
        }
      }
      pending = { signature, request: { requestId: crypto.randomUUID(), keyId: config.keyId, expectedRevision,
        rows: writes.map(row => ({ kind: row.kind, id: row.id, iv: row.payload.iv, ciphertext: row.payload.ciphertext })) } };
    }
    const result = await api('/mutate', pending.request);
    check();
    const next = new Map(rows);
    // An accepted response can be an old replay; getting the current index
    // avoids publishing an earlier revision over updates from another tab.
    if (result.revision === revision + 1) {
      for (const row of pending.request.rows.filter(row => row.kind !== 'day')) {
        await apply(next, { ...row, revision: result.revision }, result.revision);
      }
      publish(next, result.revision);
      void saveCache(new Map(next), result.revision);
    } else {
      await sync();
    }
    pending = null;
  }

  return { sync, loadDay, write, exercises, days, get revision() { return revision; } };
}
