import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDiaryEntryDomain } from '../src/entry-domain.js';

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const domain = createDiaryEntryDomain({ HttpError, basePath: '/diary' });
const valid = { entryDate: '2026-10-07', title: '日記', content: '本文', tags: [' 写真 ', '写真', '旅行'], weather: 'sunny' };
const invalid = action => assert.throws(action, error => error instanceof HttpError && error.status === 400);

test('entry and photo identifiers accept v4 and stable migration v5, with RFC variant validation', () => {
  const migrationId = '20000000-0000-5000-8000-000000000001';
  assert.equal(domain.isUuid('20000000-0000-4000-8000-000000000001'), true);
  assert.equal(domain.isUuid(migrationId), true);
  assert.deepEqual(domain.parsePhotoIdList([migrationId, migrationId.toUpperCase()]), [migrationId]);
  for (const invalidId of [migrationId.replace('-5000-', '-0000-'), migrationId.replace('-8000-', '-7000-'), `${migrationId}/original`, 'invalid']) {
    assert.equal(domain.isUuid(invalidId), false);
  }
});

test('published entries require a title and accept an empty body', () => {
  const titleOnly = { entryDate: valid.entryDate, title: ' 日記 ', content: '' };
  assert.equal(domain.validateEntryInput(titleOnly).title, '日記');
  assert.equal(domain.validateEntryInput(titleOnly).content, '');
  assert.equal(domain.validateEntryInput({ ...titleOnly, content: ' \n ' }).content, '');
  invalid(() => domain.validateEntryInput({ ...titleOnly, title: ' \n ' }));
  invalid(() => domain.validateEntryInput({ ...valid, title: '' }));
  invalid(() => domain.validateEntryInput({ ...valid, content: 'a'.repeat(200001) }));
  assert.equal(domain.validateEntryInput({ ...valid, title: '', content: '' }, { draft: true }).content, '');
});

test('entries normalize tags and reject invalid dates, weather and tags', () => {
  assert.deepEqual(domain.validateEntryInput(valid).tags, ['写真', '旅行']);
  invalid(() => domain.validateEntryInput({ ...valid, entryDate: '2026-02-30' }));
  invalid(() => domain.validateEntryInput({ ...valid, weather: 'unknown' }));
  invalid(() => domain.validateEntryInput({ ...valid, tags: ['a'.repeat(31)] }));
});

test('rich text rejects overlapping ranges and unsupported colors', () => {
  const format = runs => ({ version: 1, runs });
  assert.deepEqual(JSON.parse(domain.validateContentFormat(format([{ start: 0, end: 1, bold: true }]), '本文')).runs, [
    { start: 0, end: 1, bold: true, italic: false, underline: false, color: null }
  ]);
  invalid(() => domain.validateContentFormat(format([{ start: 0, end: 2, bold: true }, { start: 1, end: 2, italic: true }]), '本文'));
  invalid(() => domain.validateContentFormat(format([{ start: 0, end: 3, bold: true }]), '本文'));
  invalid(() => domain.validateContentFormat(format([{ start: 0, end: 1, color: 'black' }]), '本文'));
  assert.equal(domain.parseContentFormat('{broken'), null);
});

test('public records retain revision, draft, favorite and photo URL contracts', () => {
  const id = 'AAAAAAAA-AAAA-4AAA-AAAA-AAAAAAAAAAAA';
  assert.deepEqual(domain.parsePhotoIdList([id, id, 'invalid']), [id.toLowerCase()]);
  const entry = domain.serializeEntry({ id: '7', revision: '3', tags: '["旅行"]', is_favorite: 1, draft_of_entry_id: '6', draft_of_revision: '2', draft_excluded_photo_ids: JSON.stringify([id]) });
  assert.equal(entry.id, 7); assert.equal(entry.revision, 3);
  assert.equal(entry.isFavorite, true); assert.equal(entry.draftOfEntryId, 6);
  assert.deepEqual(entry.excludedPhotoIds, [id.toLowerCase()]);
  assert.deepEqual(entry.tags, ['旅行']);
  assert.deepEqual(domain.serializeEntry({ tags: '{broken' }).tags, []);
  const photo = domain.serializePhoto({ id: id.toLowerCase(), entry_id: '7', original_size: '100', width: null, height: '80' });
  assert.equal(photo.entryId, 7); assert.equal(photo.width, null); assert.equal(photo.height, 80);
  assert.equal(photo.originalUrl, `/diary/api/photos/${id.toLowerCase()}/original`);
});
