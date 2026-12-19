import { HttpError, json, readJson } from './http.js';

const encoder = new TextEncoder();
const invalid = () => new HttpError(400, '入力内容を確認してください。');
const changed = () => new HttpError(409, '別の端末で更新されました。保存済みの内容を確認してください。', 'revision_conflict');
const idPattern = /^[a-zA-Z0-9_-]{43}$/;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const base64 = /^[a-zA-Z0-9_-]+$/;
const kinds = new Set(['exercise', 'index', 'day']);

const statement = (db, sql, ...args) => db.prepare(sql).bind(...args);
const state = (db, account) => statement(db, 'SELECT * FROM workout_state WHERE account_id = ?', account).first();
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
const digest = async value => hex(await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(value))));

export async function recordsApi(request, env, path, session, recovery, audit) {
  const db = env.DB, account = session.serviceAccountId;
  if (path === '/api/passkey/keys' && request.method === 'GET') {
    const context = await recovery();
    const existing = await state(db, account);
    if (existing && existing.recovery_fingerprint !== await digest(context.publicKey)) {
      throw new HttpError(409, '登録済みの復旧鍵を確認できません。Security Centerで鍵の状態を確認してください。', 'key_mismatch');
    }
    return json({ ...context, config: existing && config(existing) });
  }
  if (path === '/api/passkey/keys' && request.method === 'POST') {
    const { keyId, wrappedKey, fingerprint } = await readJson(request);
    if (!uuidPattern.test(keyId) || typeof wrappedKey !== 'string' || !base64.test(wrappedKey) || wrappedKey.length !== 512
      || typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) throw invalid();
    const context = await recovery();
    if (await digest(context.publicKey) !== fingerprint) throw new HttpError(409, '復旧鍵の状態が変わりました。再試行してください。', 'key_mismatch');
    const result = await statement(db, `INSERT INTO workout_state (account_id, key_id, recovery_wrapped_key, recovery_fingerprint)
      VALUES (?, ?, ?, ?) ON CONFLICT(account_id) DO NOTHING`, account, keyId, wrappedKey, fingerprint).run();
    if (result.meta.changes) await audit('workout_keys_initialized');
    const existing = await state(db, account);
    if (existing.recovery_fingerprint !== fingerprint) throw new HttpError(409, '登録済みの復旧鍵を確認できません。', 'key_mismatch');
    return json({ config: config(existing) });
  }
  if (!['/api/records', '/api/day', '/api/mutate'].includes(path)) throw new HttpError(404, 'ページが見つかりません。');
  const stored = await state(db, account);
  if (!stored) throw new HttpError(409, '暗号鍵の準備が必要です。', 'key_missing');
  const url = new URL(request.url);
  if (path === '/api/records' && request.method === 'GET') {
    const since = queryRevision(url, 'since', 0), until = queryRevision(url, 'until', stored.revision);
    const after = url.searchParams.get('after') || '';
    if ((after && !/^(exercise|index):[A-Za-z0-9_-]{43}$/.test(after)) || since > until || until !== stored.revision) throw changed();
    const [afterKind, afterId = ''] = after.split(':');
    const { results } = await statement(db, `SELECT kind, id, revision, iv, ciphertext FROM workout_records
      WHERE account_id=? AND kind IN ('exercise', 'index') AND revision>? AND revision<=?
        AND (kind,id)>(?,?) ORDER BY kind, id LIMIT 51`, account, since, until, afterKind, afterId).all();
    // A page reads only one stable revision, even when a write lands mid-query.
    if ((await state(db, account)).revision !== until) throw changed();
    const rows = results.slice(0, 50), last = rows.at(-1);
    return json({ revision: until, keyId: stored.key_id, rows, next: results.length > 50 ? last.kind + ':' + last.id : null });
  }
  if (path === '/api/day' && request.method === 'GET') {
    const id = url.searchParams.get('id'), revision = queryRevision(url, 'revision');
    if (!idPattern.test(id)) throw invalid();
    const row = await statement(db, `SELECT kind, id, revision, iv, ciphertext FROM workout_records
      WHERE account_id=? AND kind='day' AND id=? AND iv IS NOT NULL`, account, id).first();
    if (!row || row.revision !== revision) throw changed();
    return json(row);
  }
  if (path === '/api/mutate' && request.method === 'POST') return write(db, account, stored, await readJson(request));
  throw new HttpError(405, 'この操作は利用できません。');
}

function config(row) {
  return { keyId: row.key_id, wrappedKey: row.recovery_wrapped_key, fingerprint: row.recovery_fingerprint };
}

function queryRevision(url, name, fallback) {
  const raw = url.searchParams.get(name);
  if (raw === null && fallback !== undefined) return fallback;
  if (!/^\d{1,15}$/.test(raw ?? '')) throw invalid();
  return Number(raw);
}

function normalize(body) {
  if (!uuidPattern.test(body.requestId) || !uuidPattern.test(body.keyId)
    || !Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0
    || !Array.isArray(body.rows) || body.rows.length < 1 || body.rows.length > 2) throw invalid();
  const rows = body.rows.map(row => {
    if (!row || !kinds.has(row.kind) || !idPattern.test(row.id)) throw invalid();
    if (row.iv === null && row.ciphertext === null && row.kind !== 'exercise') return { kind: row.kind, id: row.id, iv: null, ciphertext: null };
    if (typeof row.iv !== 'string' || row.iv.length !== 16 || !base64.test(row.iv)
      || typeof row.ciphertext !== 'string' || row.ciphertext.length < 22 || row.ciphertext.length > 96000
      || row.ciphertext.length % 4 === 1 || !base64.test(row.ciphertext)) throw invalid();
    return { kind: row.kind, id: row.id, iv: row.iv, ciphertext: row.ciphertext };
  });
  const layout = rows.map(row => row.kind).sort().join(',');
  if (!['exercise', 'day,index'].includes(layout) || rows.some(row => (row.iv === null) !== (rows[0].iv === null))) throw invalid();
  return rows;
}

async function write(db, account, stored, body) {
  const rows = normalize(body);
  const { requestId, keyId, expectedRevision } = body;
  if (stored.key_id !== keyId) throw changed();
  const fingerprint = await digest({ keyId, expectedRevision, rows });
  const readResult = () => statement(db, 'SELECT fingerprint, revision FROM workout_operations WHERE account_id=? AND id=?', account, requestId).first();
  const existing = await readResult();
  if (existing) {
    if (existing.fingerprint !== fingerprint) throw changed();
    return json({ revision: existing.revision });
  }
  const revision = expectedRevision + 1;
  const operation = `SELECT 1 FROM workout_operations o JOIN workout_state s USING (account_id)
    WHERE o.account_id=? AND o.id=? AND o.fingerprint=? AND o.revision=? AND s.revision=? AND s.key_id=?`;
  const guard = [account, requestId, fingerprint, revision, expectedRevision, keyId];
  await db.batch([
    statement(db, `INSERT INTO workout_operations SELECT ?, ?, ?, ? FROM workout_state
      WHERE account_id=? AND revision=? AND key_id=? ON CONFLICT DO NOTHING`, account, requestId, fingerprint, revision, account, expectedRevision, keyId),
    ...rows.map(({ kind, id, iv, ciphertext }) => statement(db, `INSERT INTO workout_records
      SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (${operation})
      ON CONFLICT(account_id,kind,id) DO UPDATE SET revision=excluded.revision,iv=excluded.iv,ciphertext=excluded.ciphertext`,
      account, kind, id, revision, iv, ciphertext, ...guard)),
    statement(db, `UPDATE workout_state SET revision=? WHERE account_id=? AND EXISTS (${operation})`, revision, account, ...guard)
  ]);
  if ((await readResult())?.fingerprint !== fingerprint) throw changed();
  return json({ revision });
}
