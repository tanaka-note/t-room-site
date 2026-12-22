import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixture, database, securityDirectory, migration } from './fixture.mjs';
import { currentPeriods, japanToday } from '../public/domain.mjs';
import { assertSchema } from '../../backup-worker/src/schema-guard.js';

const newRecord = overrides => ({
  id: crypto.randomUUID(), operation: crypto.randomUUID(), revision: 0, date: japanToday(),
  subject: 'contributions', minutes: 80, scope: '延納 テキストＡ', points: '納期限を理解した', ...overrides
});

test('deployment status lists only applied migration filenames without a login', async t => {
  const client = fixture();
  t.after(client.close);
  assert.equal((await client.request('/deployment-status')).status, 503);
  client.db.exec('CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
  client.db.prepare('INSERT INTO d1_migrations (name) VALUES (?)').run('0001_study_log.sql');
  const response = await client.request('/deployment-status');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await response.json(), { migrations: ['0001_study_log.sql'] });
  assert.equal((await client.request('/deployment-status', {})).status, 401);
});

test('records require a live owner passkey session, same-origin writes, and matching tab context', async t => {
  const client = fixture();
  t.after(client.close);
  assert.equal((await client.request('/records')).status, 401);
  const login = await client.login();
  assert.equal(login.status, 200);
  assert.match(login.headers.get('Set-Cookie'), /Max-Age=43200/);
  assert.match(login.headers.get('Set-Cookie'), /Path=\/study-log/);
  assert.match(login.headers.get('Set-Cookie'), /HttpOnly/);
  assert.equal(Object.hasOwn(await login.json(), 'displayName'), false);
  assert.equal((await client.login()).status, 401);
  assert.equal((await client.request('/records', undefined, { 'X-Study-Log-Session': 'stale-tab' })).status, 401);
  assert.equal((await client.request('/notebook-time', newRecord(), { Origin: 'https://different.test' })).status, 403);
  assert.equal((await client.request('/records', undefined, { 'X-Troom-Activity': 'foreground' })).status, 200);
  assert.ok(client.audit.some(row => row.eventType === 'passkey_login_success'));
  client.revoke();
  assert.equal((await client.request('/records')).status, 401);
  const unauthorized = fixture({ serviceAccountId: 'owner', identityId: 'another-user' });
  t.after(unauthorized.close);
  assert.equal((await unauthorized.login()).status, 401);
});

test('same-day records are distinct, searchable, summed, and edited without duplicate retries or stale overwrites', async t => {
  const client = fixture();
  t.after(client.close);
  await client.login();
  const original = newRecord();
  const first = await client.request('/notebook-time', original);
  assert.equal(first.status, 200, await first.clone().text());
  const { record } = await first.json();
  assert.deepEqual((await (await client.request('/notebook-time', original)).json()).record, record);
  assert.equal((await client.request('/notebook-time', newRecord({ subject: 'employment', scope: '', points: '', minutes: 10 }))).status, 200);
  const query = new URLSearchParams({ q: 'テキストa 納期限', subject: 'contributions', date: original.date });
  const matches = await (await client.request('/records?' + query)).json();
  assert.equal(matches.records.length, 1);
  assert.equal(matches.records[0].dayTotal, 90);
  assert.deepEqual(matches.summary, { week: 90, month: 90, total: 90 });
  const edit = { ...original, operation: crypto.randomUUID(), revision: record.revision, minutes: 60 };
  assert.equal((await client.request('/notebook-time', edit)).status, 200);
  assert.equal((await client.request('/notebook-time', edit)).status, 200);
  assert.equal((await client.request('/notebook-time', { ...edit, operation: crypto.randomUUID(), minutes: 40 })).status, 409);
  assert.equal((await client.request('/notebook-time', newRecord({ date: '2025-02-29' }))).status, 400);
  assert.equal((await client.request('/notebook-time', newRecord({ minutes: 0 }))).status, 400);
  assert.equal((await client.request('/notebook-time', newRecord({ subject: 'another_exam' }))).status, 400);
  const list = await (await client.request('/records')).json();
  assert.equal(list.records.length, 2);
  assert.deepEqual(list.summary, { week: 70, month: 70, total: 70 });
});

test('pagination traverses equally dated records and calendar boundaries use Japan time', async t => {
  assert.equal(japanToday(new Date('2025-12-31T15:01:00Z')), '2026-01-01');
  assert.deepEqual(currentPeriods('2026-01-01'), { week: '2025-12-29', month: '2026-01-01' });
  const client = fixture();
  t.after(client.close);
  await client.login();
  const records = Array.from({ length: 32 }, () => newRecord({ minutes: 1 }));
  for (const record of records) assert.equal((await client.request('/notebook-time', record)).status, 200);
  const first = await (await client.request('/records')).json();
  const second = await (await client.request('/records?' + new URLSearchParams({ cursor: first.next }))).json();
  assert.equal(first.records.length, 30);
  assert.equal(second.records.length, 2);
  assert.equal(second.next, null);
  assert.equal(new Set([...first.records, ...second.records].map(record => record.id)).size, 32);
});

test('Security migration preserves links and authorization metadata with enforced foreign keys', async t => {
  const db = database(securityDirectory, migration);
  t.after(() => db.close());
  db.exec(`INSERT INTO security_identities(id,display_name,status,is_security_admin)
    VALUES ('primary-admin','田中宏知','active',1),('other','Fixture','active',0);
    INSERT INTO security_credentials(credential_id,identity_id,public_key,status,prf_salt)
    VALUES ('fixture-key','primary-admin','fixture','active','fixture-salt');
    INSERT INTO security_service_links(id,identity_id,service,service_account_id,display_label,status)
    VALUES ('old-cloud','primary-admin','cloud','admin','既存','active'),
    ('old-workout','primary-admin','workout','owner','既存','active');
    INSERT INTO security_tcloud_admin_key_transfers(credential_id,identity_id,service_link_id,public_key_jwk,public_key_fingerprint,receiver_ciphertext,receiver_iv)
    VALUES ('fixture-key','primary-admin','old-cloud','{}','fixture','fixture','fixture');`);
  const links = db.prepare('SELECT * FROM security_service_links ORDER BY id').all();
  const windows = db.prepare('SELECT * FROM security_windows_authority_versions ORDER BY kind,entity_id').all();
  db.exec('BEGIN; ' + readFileSync(new URL(migration, securityDirectory), 'utf8') + ' COMMIT;');
  assert.deepEqual(db.prepare("SELECT * FROM security_service_links WHERE service!='study-log' ORDER BY id").all(), links);
  assert.deepEqual(db.prepare("SELECT * FROM security_windows_authority_versions WHERE entity_id!='study-log-primary-owner' ORDER BY kind,entity_id").all(), windows);
  assert.equal(db.prepare("SELECT status FROM security_service_links WHERE service='study-log'").get().status, 'active');
  assert.equal(db.prepare('SELECT service_link_id FROM security_tcloud_admin_key_transfers').get().service_link_id, 'old-cloud');
  assert.throws(() => db.exec("UPDATE security_service_links SET identity_id='other' WHERE service='study-log'"), /study-log owner required/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  await assertSchema('security', db.prepare("SELECT type,name,tbl_name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type,name").all());
});

test('all-time total includes earlier records and a confirmed revision-checked deletion updates every total', async t => {
  const client = fixture();
  t.after(client.close);
  const old = newRecord({ date: '2024-01-01', minutes: 45 });
  assert.equal((await client.request('/notebook-time/delete', { id: old.id, revision: 1 })).status, 401);
  await client.login();
  const current = newRecord({ minutes: 80 });
  for (const record of [old, current]) assert.equal((await client.request('/notebook-time', record)).status, 200);
  const filtered = await (await client.request('/records?' + new URLSearchParams({ date: current.date }))).json();
  assert.equal(filtered.records.length, 1);
  assert.deepEqual(filtered.summary, { week: 80, month: 80, total: 125 });
  const deletion = { id: current.id, revision: 1 };
  assert.equal((await client.request('/notebook-time/delete', { ...deletion, revision: 2 })).status, 409);
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal((await client.request('/notebook-time/delete', deletion)).status, 200);
  }
  assert.equal((await client.request('/notebook-time', current)).status, 409);
  const list = await (await client.request('/records')).json();
  assert.deepEqual(list.records.map(record => record.id), [old.id]);
  assert.deepEqual(list.summary, { week: 0, month: 0, total: 45 });
});
