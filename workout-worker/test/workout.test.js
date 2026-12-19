import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { database, d1, fixture, owner, recoveryFixture, SecurityWorker } from './fixture.mjs';
import { exportEnv, exportFetcher } from '../../backup-worker/test/export-fixtures.mjs';
import { Bucket, d1 as exportD1 } from '../../backup-worker/test/fixtures.mjs';
import { saveExport } from '../../backup-worker/src/export-backup.js';
import { restoreIsolated } from '../../backup-worker/tools/restore-isolated.mjs';
import { prepareKeys, scope } from '../public/record-crypto.mjs';
import { createStore } from '../public/store.mjs';
import { encryptRow, decryptRow } from '../public/household-crypto.mjs';
import { dateValid, exerciseValid, history, partNames, previous, sortedExercises, statistics, summarize } from '../public/domain.mjs';
import { assertSchema } from '../../backup-worker/src/schema-guard.js';
import { scheduledBackupServices } from '../../backup-worker/src/dispatch.js';

test('exercise groups honor body-part priority, append new exercises and retain older arms records', () => {
  const exercise = (name, parts, registeredRevision) => ({
    id: crypto.randomUUID(), name, parts, archived: false, registeredRevision
  });
  const shoulders = exercise('Z', ['shoulders']);
  const multi = exercise('A', ['chest', 'shoulders'], 5);
  const chest = exercise('B', ['chest'], 2);
  const back = exercise('C', ['back'], 8);
  const arms = exercise('D', ['arms', 'other']);
  const exercises = new Map([chest, arms, multi, back, shoulders].map(item => [item.id, item]));
  assert.ok([...exercises.values()].every(exerciseValid));
  assert.deepEqual(sortedExercises(exercises), [back, shoulders, multi, chest, arms]);
  assert.deepEqual(sortedExercises(exercises, 'chest'), [chest, multi]);
  assert.deepEqual(sortedExercises(exercises, 'other'), [arms]);
  assert.equal(partNames(['core', 'arms', 'other', 'back']), '背中・腹・その他');
  const day = summarize({ id: '2026-12-01', lines: [{ exerciseId: arms.id, parts: arms.parts, weight: null, reps: 12, sets: 1 }] });
  const days = new Map([[day.id, day]]);
  assert.deepEqual(history(days, '', 'other'), [day]);
  assert.equal(statistics(days, '').parts.get('other'), 1);
});

const target = new URL('../../security-worker/migrations/', import.meta.url);
const migration = '0035_workout_service.sql';
const client = fixture => async (path, body) => {
  const response = await fixture.request(path, body);
  const value = await response.json();
  if (response.ok) return value;
  throw Object.assign(new Error(value.error), { status: response.status, code: value.code });
};

test('Security migration adds only the primary owner and preserves existing links and pending key delivery', async () => {
  const db = database(target, migration);
  try {
    db.exec(`INSERT INTO security_identities(id,display_name,status,is_security_admin) VALUES
      ('primary-admin','田中宏知','active',1),('other','Fixture','active',0);
      INSERT INTO security_credentials(credential_id,identity_id,public_key,status,prf_salt) VALUES ('fixture-credential','primary-admin','fixture','active','fixture-salt');
      INSERT INTO security_service_links(id,identity_id,service,service_account_id,display_label,status) VALUES
        ('fixture-cloud','primary-admin','cloud','admin','管理者','active'),
        ('fixture-diary','other','diary','member-fixture','Fixture','active');
      INSERT INTO security_tcloud_admin_key_transfers(credential_id,identity_id,service_link_id,public_key_jwk,public_key_fingerprint,receiver_ciphertext,receiver_iv)
        VALUES ('fixture-credential','primary-admin','fixture-cloud','{}','fixture','encrypted fixture','iv');`);
    const original = db.prepare('SELECT * FROM security_service_links ORDER BY id').all();
    const authority = db.prepare("SELECT * FROM security_windows_authority_versions WHERE kind='link' ORDER BY entity_id").all();
    db.exec('BEGIN; ' + readFileSync(new URL(migration, target), 'utf8') + ' COMMIT;');
    assert.deepEqual(db.prepare("SELECT * FROM security_service_links WHERE service!='workout' ORDER BY id").all(), original);
    assert.deepEqual(db.prepare("SELECT * FROM security_windows_authority_versions WHERE kind='link' AND entity_id!='workout-primary-owner' ORDER BY entity_id").all(), authority);
    assert.equal(db.prepare("SELECT service_link_id FROM security_tcloud_admin_key_transfers").get().service_link_id, 'fixture-cloud');
    const link = db.prepare("SELECT * FROM security_service_links WHERE service='workout'").get();
    assert.equal(link.identity_id, 'primary-admin');
    assert.equal(link.display_label, '田中宏知');
    assert.equal(link.status, 'active');
    assert.throws(() => db.exec("UPDATE security_service_links SET identity_id='other' WHERE service='workout'"), /workout owner required/);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    await assertSchema('security', db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type,name").all());
  } finally { db.close(); }
});

test('registered session, 12-hour common rolling policy, revocation, and owner-only handoff', async () => {
  const state = await fixture();
  try {
    assert.equal((await state.request('/session')).status, 401);
    const login = await state.login();
    assert.equal(login.status, 200);
    assert.match(login.headers.get('Set-Cookie'), /Max-Age=43200; HttpOnly; Secure; SameSite=Strict|Max-Age=43200.*HttpOnly/);
    assert.equal((await login.json()).displayName, '田中宏知');
    assert.equal((await state.login()).status, 401);
    assert.equal((await state.request('/session', undefined, { 'X-Workout-Session': 'foreign' })).status, 401);
    const api = client(state), session = await api('/session');
    const keys = await prepareKeys(api, session, state.recovery.prf.slice(), () => {});
    const quiet = await state.request('/records');
    assert.equal(quiet.status, 200);
    assert.equal(quiet.headers.get('X-Troom-Session-Expires'), null);
    const active = await state.request('/records', undefined, { 'X-Troom-Activity': 'foreground' });
    assert.equal(active.status, 200);
    assert.ok(active.headers.get('X-Troom-Session-Expires'));
    assert.equal(state.rolling.find(input => input.action === 'touch').ttlSeconds, 43200);
    assert.notEqual(keys.keyId, null);
    state.revoke();
    assert.equal((await state.request('/records')).status, 401);
    assert.equal((await state.request('/passkey/keys')).status, 401);
    assert.deepEqual(state.audit.map(event => event.eventType).sort(), ['passkey_authentication_failure', 'passkey_login_success', 'workout_keys_initialized'].sort());
  } finally { state.close(); }
  const other = await fixture({ claims: { ...owner, identityId: 'other' }, recovery: await recoveryFixture() });
  try { assert.equal((await other.login()).status, 401); } finally { other.close(); }
});

test('encrypted index, distinct detail, idempotency, concurrent write protection, and credential transfer', async () => {
  const state = await fixture();
  const api = client(state);
  try {
    await state.login();
    const session = await api('/session');
    const { keys, keyId } = await prepareKeys(api, session, state.recovery.prf.slice(), () => {});
    const config = scope(session, keyId);
    const exercise = { id: crypto.randomUUID(), name: 'ダンベルプレス', parts: ['chest', 'shoulders'], archived: false };
    const day = { id: '2024-02-29', lines: [{ exerciseId: exercise.id, parts: exercise.parts, weight: 1200, reps: 12, sets: 2 },
      { exerciseId: exercise.id, parts: exercise.parts, weight: 1500, reps: 10, sets: 1 }] };
    const pack = row => ({ kind: row.kind, id: row.id, iv: row.payload.iv, ciphertext: row.payload.ciphertext });
    const first = { keyId, expectedRevision: 0, requestId: crypto.randomUUID(), rows: [pack(await encryptRow(keys, config, 'exercise', exercise))] };
    const both = await Promise.all([api('/mutate', first), api('/mutate', first)]);
    assert.deepEqual(both, [{ revision: 1 }, { revision: 1 }]);
    const dayRow = pack(await encryptRow(keys, config, 'day', day));
    const index = pack(await encryptRow(keys, config, 'index', summarize(day)));
    await assert.rejects(api('/mutate', { keyId, expectedRevision: 0, requestId: crypto.randomUUID(), rows: [dayRow,index] }), { status: 409 });
    assert.equal((await api('/mutate', { keyId, expectedRevision: 1, requestId: crypto.randomUUID(), rows: [dayRow,index] })).revision, 2);
    const list = await api('/records?since=1');
    assert.equal(list.rows.length, 1);
    assert.equal(list.rows[0].kind, 'index');
    const raw = JSON.stringify(state.sqlite.prepare('SELECT * FROM workout_records').all());
    assert.ok(!raw.includes('ダンベルプレス') && !raw.includes('2024-02-29'));
    assert.deepEqual(await decryptRow(keys, config, { ...index, payload: { ...index, version: 1, keyId } }), summarize(day));
    const full = await api('/day?id=' + dayRow.id + '&revision=2');
    state.recovery.context.envelope = state.recovery.nextEnvelope;
    const recovered = await prepareKeys(api, await api('/session'), state.recovery.nextPrf.slice(), () => {});
    assert.equal(recovered.keyId, keyId);
    assert.deepEqual(await decryptRow(recovered.keys, config, { ...full, payload: { ...full, version: 1, keyId } }), day);
    assert.equal(state.sqlite.prepare('SELECT COUNT(*) n FROM workout_state').get().n, 1);
    const tombstones = [dayRow,index].map(row => ({ ...row, iv: null, ciphertext: null }));
    await api('/mutate', { keyId, expectedRevision: 2, requestId: crypto.randomUUID(), rows: tombstones });
    assert.deepEqual((await api('/records?since=2')).rows.map(row => row.ciphertext), [null]);
    await assert.rejects(api('/day?id=' + dayRow.id + '&revision=2'), { status: 409 });
    assert.ok(scheduledBackupServices({ WORKOUT_DB: state.env.DB, WORKOUT_DATABASE_ID: crypto.randomUUID() }).includes('workout'));
    await assertSchema('workout', state.sqlite.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type,name").all());
  } finally { state.close(); }
});

test('distinct Japanese calendar days, overlapping body parts and date-bounded personal maximum', () => {
  const id = crypto.randomUUID(), other = crypto.randomUUID();
  const entry = (exerciseId, parts, weight, reps, sets) => ({ exerciseId, parts, weight, reps, sets });
  const days = new Map([
    ['2024-02-29', summarize({ id: '2024-02-29', lines: [entry(id, ['chest','shoulders'], 1200, 12, 2),entry(id, ['chest','shoulders'], 1500, 10, 1)] })],
    ['2024-12-31', summarize({ id: '2024-12-31', lines: [entry(id, ['chest'], 2000, 7, 1),entry(other, ['chest'], null, 12, 1)] })],
    ['2025-01-01', summarize({ id: '2025-01-01', lines: [entry(id, ['shoulders'], 2500, 12, 1)] })]
  ]);
  assert.equal(dateValid('2023-02-29'), false);
  assert.equal(dateValid('2024-02-29'), true);
  assert.equal(statistics(days, '2024-02').sets, 3);
  assert.equal(statistics(days, '2024-02').reps, 34);
  assert.equal(statistics(days, '2024').count, 2);
  assert.equal(statistics(days, '2024').parts.get('chest'), 2);
  assert.equal(statistics(days, '').count, 3);
  assert.deepEqual(previous(days, id, '2024-11-30'), { last: '2024-02-29', highest: 1500 });
});

test('real Security Center binding exchanges one handoff and releases only the approved administrator envelope', async () => {
  const f = await fixture();
  try {
    const db = f.ledger, { context } = f.recovery;
    db.exec(`INSERT INTO security_identities(id,display_name,status,is_security_admin) VALUES ('primary-admin','田中宏知','active',1);
      INSERT INTO security_credentials(credential_id,identity_id,public_key,status,prf_salt,prf_enabled)
        VALUES ('fixture-workout-passkeyX','primary-admin','synthetic','active','fixture-salt',1);
      INSERT INTO security_service_links(id,identity_id,service,service_account_id,display_label,status) VALUES
        ('fixture-cloud','primary-admin','cloud','admin','田中宏知','active'),
        ('workout-primary-owner','primary-admin','workout','owner','田中宏知','active');`);
    db.prepare(`INSERT INTO security_tcloud_key_envelopes (id,identity_id,credential_id,service_link_id,envelope_type,encrypted_payload,payload_iv)
      VALUES ('fixture-envelope','primary-admin',?,'fixture-cloud','admin_private_prf',?,?)`)
      .run(owner.credentialId, context.envelope.encryptedPayload, context.envelope.payloadIv);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('test-handoff-for-workout-only'));
    db.prepare(`INSERT INTO security_handoffs (id,token_hash,identity_id,service_link_id,credential_id,expires_at,session_epoch)
      VALUES ('fixture-handoff',?,'primary-admin','workout-primary-owner',?,unixepoch()+60,1)`)
      .run(Buffer.from(hash).toString('base64url'), owner.credentialId);
    const security = new SecurityWorker({}, {
      DB: d1(db), PASSKEY_ENABLED: 'true', SESSION_SECRET: f.env.SESSION_SECRET,
      WORKOUT_AUTH: f.integration, CLOUD_AUTH: { getPrimaryAdminCryptoConfig: async () => ({ initialized: true, publicKeyJwk: context.publicKey }) }
    });
    f.env.SECURITY = security;
    assert.equal((await f.login()).status, 200);
    const api = client(f), session = await api('/session');
    assert.equal((await api('/passkey/keys')).envelope.encryptedPayload, context.envelope.encryptedPayload);
    await prepareKeys(api, session, f.recovery.prf.slice(), () => {});
    assert.equal(db.prepare("SELECT COUNT(*) n FROM security_active_sessions WHERE service='workout'").get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) n FROM security_audit_events WHERE service='workout' AND event_type='passkey_login_success'").get().n, 1);
    assert.equal((await f.login()).status, 401);
    db.exec("UPDATE security_credentials SET status='revoked' WHERE credential_id='fixture-workout-passkeyX'");
    assert.equal((await f.request('/passkey/keys')).status, 401);
  } finally { f.close(); }
});

test('common export restores encrypted Workout data in isolation and preserves key recovery', async () => {
  const f = await fixture();
  try {
    await f.login();
    const api = client(f), session = await api('/session');
    const { keys, keyId } = await prepareKeys(api, session, f.recovery.prf.slice(), () => {});
    const config = scope(session, keyId);
    const exercise = { id: crypto.randomUUID(), name: '隔離復元ダンベルプレス', parts: ['chest'], archived: false };
    const row = await encryptRow(keys, config, 'exercise', exercise);
    await api('/mutate', { keyId, expectedRevision: 0, requestId: crypto.randomUUID(), rows: [{ kind: row.kind, id: row.id, iv: row.payload.iv, ciphertext: row.payload.ciphertext }] });
    const bucket = new Bucket();
    const env = { ...exportEnv('workout', exportD1(f.sqlite), bucket), WORKOUT_DATABASE_ID: crypto.randomUUID() };
    const { fetcher } = exportFetcher(f.sqlite, 'workout');
    const result = await saveExport(env, 'workout', Date.now(), { fetcher, sleep: async () => {} });
    const restored = await restoreIsolated(bucket, result.daily, 'workout');
    const reopened = restored.db;
    try {
      const account = reopened.prepare("SELECT * FROM workout_accounts WHERE id='owner'").get();
      assert.equal(account.is_active, 0);
      assert.equal(account.session_version, 2);
      const sealed = reopened.prepare("SELECT * FROM workout_records WHERE kind='exercise'").get();
      const savedKey = reopened.prepare("SELECT * FROM workout_state").get();
      const recovered = await prepareKeys(async (path) => {
        assert.equal(path, '/passkey/keys');
        return { ...f.recovery.context, envelope: f.recovery.nextEnvelope,
          config: { keyId: savedKey.key_id, wrappedKey: savedKey.recovery_wrapped_key, fingerprint: savedKey.recovery_fingerprint } };
      }, session, f.recovery.nextPrf.slice(), () => {});
      assert.deepEqual(await decryptRow(recovered.keys, config, { ...sealed, payload: { ...sealed, keyId, version: 1 } }), exercise);
    } finally { reopened.close(); }
  } finally { f.close(); }
});

test('large histories fetch the compact index in pages and defer the encrypted detail bodies', async () => {
  const f = await fixture();
  try {
    await f.login();
    const api = client(f), session = await api('/session');
    const { keys, keyId } = await prepareKeys(api, session, f.recovery.prf.slice(), () => {});
    const config = scope(session, keyId);
    const exercise = { id: crypto.randomUUID(), name: '長期記録の種目', parts: ['legs'], archived: false };
    const insert = f.sqlite.prepare('INSERT INTO workout_records VALUES (?, ?, ?, ?, ?, ?)');
    const seed = async (kind, value, revision) => {
      const row = await encryptRow(keys, config, kind, value);
      insert.run('owner', row.kind, row.id, revision, row.payload.iv, row.payload.ciphertext);
    };
    await seed('exercise', exercise, 1);
    const dayCount = 220;
    for (let index = 0; index < dayCount; index++) {
      const date = new Date(Date.UTC(2025, 0, 1 + index)).toISOString().slice(0, 10);
      const value = { id: date, lines: [{ exerciseId: exercise.id, parts: exercise.parts, weight: 1000, reps: 12, sets: 3 }] };
      await seed('day', value, index + 2);
      await seed('index', summarize(value), index + 2);
    }
    f.sqlite.prepare('UPDATE workout_state SET revision=?').run(dayCount + 1);
    const traffic = [], served = [];
    const store = createStore(async (path, body) => {
      traffic.push(path);
      const response = await api(path, body);
      if (response.rows) served.push(response.rows.length);
      return response;
    }, await api('/session'), keys, () => {});
    const started = performance.now();
    await store.sync();
    const took = performance.now() - started;
    assert.equal(store.days.size, dayCount);
    assert.deepEqual(served, [50, 50, 50, 50, 21]);
    assert.ok(traffic.every(path => path.startsWith('/records')));
    await store.loadDay('2025-01-01');
    assert.equal(traffic.filter(path => path.startsWith('/day')).length, 1);
    await store.sync();
    assert.equal(served.at(-1), 0);
    console.log('220日分の索引取得・復号: ' + Math.round(took) + ' ms（ローカルfixture）');
  } finally { f.close(); }
});
