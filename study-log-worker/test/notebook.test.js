import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, seedLegacyRecord } from './fixture.mjs';
import { japanToday } from '../public/domain.mjs';

function document() {
  return { id: crypto.randomUUID(), operation: crypto.randomUUID(), revision: 0, date: japanToday(),
    subject: 'labor_standards', folder: 'labor_standards/pay', blocks: [{ type: 'title', text: '賃金の検証' }] };
}

test('old rows remain searchable and their cached client cannot overwrite or delete them', async t => {
  const client = fixture();
  t.after(client.close);
  const old = seedLegacyRecord(client.db, { date: japanToday(), scope: '以前の範囲', points: '以前の本文' });
  assert.equal((await client.request('/notebooks/' + old.id)).status, 401);
  await client.login();
  const archived = await (await client.request('/notebooks/' + old.id)).json();
  assert.equal(archived.entry.readonly, true);
  assert.equal(archived.entry.blocks[1].text, '以前の本文');
  assert.equal((await client.request('/records', old)).status, 410);
  assert.equal((await client.request('/records/delete', { id: old.id, revision: 1 })).status, 410);
  assert.equal((await client.request('/notebook-time/delete', { id: old.id, revision: 1 })).status, 409);
  assert.equal((await client.request('/notebooks', { ...document(), id: old.id })).status, 409);
  const matches = await (await client.request('/notebooks?' + new URLSearchParams({ q:'以前の本文' }))).json();
  assert.equal(matches.entries[0].id, old.id);
  assert.equal((await (await client.request('/notebook-time')).json()).records[0].minutes, 30);
});

test('legacy import is revision checked and preserves a single editable note and study session', async t => {
  const client = fixture();
  t.after(client.close);
  const old = seedLegacyRecord(client.db, { date: '2025-09-30' });
  const input = { id: old.id, revision: old.revision, folder: 'labor_standards/pay', operation: crypto.randomUUID() };
  assert.equal((await client.request('/notebooks/import', input)).status, 401);
  await client.login();
  assert.equal((await client.request('/notebooks/import', { ...input, folder: 'employment/basic' })).status, 400);
  assert.equal((await client.request('/notebooks/import', { ...input, revision: 2 })).status, 409);
  const response = await client.request('/notebooks/import', input);
  assert.equal(response.status, 200);
  const { entry } = await response.json();
  assert.deepEqual(entry, {
    id: old.id, subject: old.subject, date: old.date, createdAt: old.createdAt, minutes: 30,
    folder: input.folder, title: old.scope, revision: 2, readonly: false,
    blocks: [{ type: 'title', text: old.scope }, { type: 'text', text: old.points }]
  });
  assert.deepEqual(await (await client.request('/notebooks/import', input)).json(), { entry });
  assert.equal((await client.request('/notebooks/import', { ...input, operation: crypto.randomUUID() })).status, 409);
  assert.equal((await client.request('/notebooks/legacy/delete', { ...input, removeStudyTime: true })).status, 409);
  const { entries } = await (await client.request('/notebooks?' + new URLSearchParams({ q: old.points }))).json();
  assert.deepEqual(entries.map(item => [item.id, item.readonly]), [[old.id, false]]);
  const changed = await client.request('/notebooks', { ...entry, operation: crypto.randomUUID(),
    folder: 'labor_standards/principles', blocks: [{ type: 'title', text: '引き継いだノート' }] });
  assert.equal(changed.status, 200);
  const { records } = await (await client.request('/notebook-time')).json();
  assert.deepEqual(records.map(item => [item.id, item.minutes]), [[old.id, 30]]);
  assert.equal((await client.request('/notebooks/delete', { id: old.id, revision: 3, operation: crypto.randomUUID() })).status, 409);
  const remove = { id: old.id, revision: 3, operation: crypto.randomUUID(), removeStudyTime: true };
  assert.equal((await client.request('/notebooks/delete', remove)).status, 200);
  assert.equal((await client.request('/notebooks/delete', remove)).status, 200);
  assert.equal((await client.request('/notebooks/' + old.id)).status, 404);
  assert.deepEqual((await (await client.request('/notebook-time')).json()).records, []);
  assert.deepEqual((await (await client.request('/notebooks')).json()).entries, []);
});

test('confirmed legacy deletion excludes just one record from notes, search, history and totals', async t => {
  const client = fixture();
  t.after(client.close);
  const date = japanToday();
  const old = seedLegacyRecord(client.db, { date, scope: '削除対象', minutes: 15 });
  const keep = seedLegacyRecord(client.db, { date, scope: '残す記録', minutes: 25 });
  const input = { id: old.id, revision: old.revision, removeStudyTime: true };
  assert.equal((await client.request('/notebooks/legacy/delete', input)).status, 401);
  await client.login();
  assert.equal((await client.request('/notebooks/legacy/delete', { ...input, removeStudyTime: false })).status, 400);
  assert.equal((await client.request('/notebooks/legacy/delete', { ...input, revision: 2 })).status, 409);
  assert.equal((await client.request('/notebooks/legacy/delete', input)).status, 200);
  assert.equal((await client.request('/notebooks/legacy/delete', input)).status, 200);
  assert.equal((await client.request('/notebooks/' + old.id)).status, 404);
  assert.equal((await client.request('/records/' + old.id + '/images')).status, 404);
  assert.equal((await client.request('/notebooks/import', { ...input, folder: 'labor_standards/pay', operation: crypto.randomUUID() })).status, 409);
  const found = await (await client.request('/notebooks?' + new URLSearchParams({ q: old.scope }))).json();
  assert.deepEqual(found.entries, []);
  assert.deepEqual((await (await client.request('/notebook-time')).json()).records.map(item => item.id), [keep.id]);
  const { records, summary } = await (await client.request('/records')).json();
  assert.deepEqual(records.map(item => [item.id, item.dayTotal]), [[keep.id, 25]]);
  assert.deepEqual(summary, { week: 25, month: 25, total: 25 });
  assert.equal(client.db.prepare('SELECT points FROM study_log_records WHERE id=?').get(old.id).points, old.points);
});

test('notebook saves are idempotent, subject-scoped and revision checked', async t => {
  const client = fixture();
  t.after(client.close);
  await client.login();
  const original = document();
  assert.equal((await client.request('/notebooks', {...original, folder: 'employment/basic'})).status, 400);
  const inserted = await client.request('/notebooks', original);
  assert.equal(inserted.status, 200);
  assert.equal((await client.request('/notebooks', original)).status, 200);
  const changed = { ...original, revision: 1, operation: crypto.randomUUID(), blocks: [
    { type: 'title', text: '比較ノート' }, { type: 'heading', text: '基準日' }, { type: 'text', text: '賃金の比較' }
  ] };
  assert.equal((await client.request('/notebooks', changed)).status, 200);
  assert.equal((await client.request('/notebooks', { ...changed, operation: crypto.randomUUID() })).status, 409);
  const wrong = await (await client.request('/notebooks?' + new URLSearchParams({ q: '基準日', subject: 'employment' }))).json();
  assert.deepEqual(wrong.entries, []);
  const found = await (await client.request('/notebooks?' + new URLSearchParams({ q: '基準日' }))).json();
  assert.equal(found.entries[0].id, original.id);
  assert.deepEqual((await (await client.request('/notebooks/' + original.id)).json()).entry.blocks, changed.blocks);
});
