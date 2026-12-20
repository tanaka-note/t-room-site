import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture.mjs';
import { japanToday } from '../public/domain.mjs';

function document() {
  return { id: crypto.randomUUID(), operation: crypto.randomUUID(), revision: 0, date: japanToday(),
    subject: 'labor_standards', folder: 'labor_standards/pay', blocks: [{ type: 'title', text: '賃金の検証' }] };
}

test('old rows remain searchable and their cached client cannot overwrite or delete them', async t => {
  const client = fixture();
  t.after(client.close);
  const old = document();
  client.db.prepare(`INSERT INTO study_log_records
    (id,study_date,duration_minutes,subject,study_scope,points,search_text,created_at,revision,last_operation_id)
    VALUES (?,?,30,?,'以前の範囲','以前の本文','以前の範囲 以前の本文',?,1,?)`)
    .run(old.id, old.date, old.subject, new Date().toISOString(), old.operation);
  assert.equal((await client.request('/notebooks/' + old.id)).status, 401);
  await client.login();
  const archived = await (await client.request('/notebooks/' + old.id)).json();
  assert.equal(archived.entry.readonly, true);
  assert.equal(archived.entry.blocks[1].text, '以前の本文');
  assert.equal((await client.request('/records', old)).status, 410);
  assert.equal((await client.request('/records/delete', { id: old.id, revision: 1 })).status, 410);
  assert.equal((await client.request('/notebook-time/delete', { id: old.id, revision: 1 })).status, 409);
  assert.equal((await client.request('/notebooks', old)).status, 409);
  const matches = await (await client.request('/notebooks?' + new URLSearchParams({ q:'以前の本文' }))).json();
  assert.equal(matches.entries[0].id, old.id);
  assert.equal((await (await client.request('/notebook-time')).json()).records[0].minutes, 30);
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
