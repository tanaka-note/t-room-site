import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { realpathSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fixture, seedLegacyRecord } from './fixture.mjs';
import { imageFixture, png } from './image-fixture.mjs';
import { japanToday } from '../public/domain.mjs';
import { photoKey } from '../src/image-storage.js';
import { exportEnv, exportFetcher } from '../../backup-worker/test/export-fixtures.mjs';
import { Bucket, d1 } from '../../backup-worker/test/fixtures.mjs';
import { saveExport } from '../../backup-worker/src/export-backup.js';
import { STUDY_IMAGES_MIGRATION, STUDY_NOTEBOOK_MIGRATION } from '../../backup-worker/src/registry.js';
import { restoreIsolated } from '../../backup-worker/tools/restore-isolated.mjs';
import { restoreStudyImages } from '../../backup-worker/tools/restore-study-images.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const record = () => ({ id: crypto.randomUUID(), operation: crypto.randomUUID(), revision: 0, date: japanToday(),
  subject: 'contributions', folder: 'contributions/estimate', blocks: [{type:'title',text:'資料の確認'}] });

test('original images are available only after an independent R2 copy and restore with their D1 generation', async t => {
  const media = await imageFixture();
  t.after(media.close);
  const client = fixture(undefined, media.bindings);
  t.after(client.close);
  const next = record();
  const imageId = crypto.randomUUID();
  const path = '/notebooks/' + next.id + '/images';
  const header = { 'Content-Type': 'image/png', 'Content-Length': String(png.length),
    'X-Study-Image-Name': encodeURIComponent('ノート.png'), 'X-Study-Image-Sha256': digest(png) };
  assert.equal((await client.request(path + '/' + imageId, png, header)).status, 401);
  await client.login();
  assert.equal((await client.request('/notebooks', next)).status, 200);

  for (let count = 0; count < 21; count++) {
    const id = count ? crypto.randomUUID() : imageId;
    const saved = await client.request(path + '/' + id, png, header);
    assert.equal(saved.status, 200, saved.ok ? '' : await saved.text());
  }
  assert.equal((await client.request(path + '/' + imageId, png, header)).status, 200);
  const list = await (await client.request(path)).json();
  assert.equal(list.images.length, 20);
  assert.equal((await (await client.request(path + '?after=' + list.next)).json()).images.length, 1);
  const read = await client.request(path + '/' + imageId);
  assert.equal(read.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(digest(Buffer.from(await read.arrayBuffer())), digest(png));
  const backedUp = await media.bindings.STUDY_IMAGE_BACKUP.get(photoKey(next.id, imageId));
  assert.equal(digest(Buffer.from(await backedUp.arrayBuffer())), digest(png));

  const backup = new Bucket();
  const { fetcher } = exportFetcher(client.db, 'study-log', { migration: STUDY_NOTEBOOK_MIGRATION });
  const archived = await saveExport(exportEnv('study-log', d1(client.db), backup), 'study-log', Date.now(), {
    fetcher, sleep: async () => {}
  });
  assert.match(archived.daily, /study-log\/v5\/daily/);
  const restored = await restoreIsolated(backup, archived.daily, 'study-log');
  t.after(() => restored.db.close());
  assert.deepEqual(await restoreStudyImages(restored, media.bindings.STUDY_IMAGE_BACKUP, media.destination), { images: 21 });
  const recovered = await media.destination.get(photoKey(next.id, imageId));
  assert.equal(digest(Buffer.from(await recovered.arrayBuffer())), digest(png));

  assert.equal((await client.request('/notebooks/delete', { id: next.id, revision: 1, operation: crypto.randomUUID() })).status, 200);
  assert.equal((await client.request(path + '/' + imageId)).status, 404);
  assert.ok(await media.bindings.STUDY_IMAGE_BACKUP.head(photoKey(next.id, imageId)));
});

test('an unavailable copy stops publication, then the same picture can resume with the original bytes', async t => {
  const media = await imageFixture();
  t.after(media.close);
  const target = media.bindings.STUDY_IMAGE_BACKUP;
  let unavailable = true;
  const client = fixture(undefined, { ...media.bindings, STUDY_IMAGE_BACKUP: {
    head: key => target.head(key),
    put: (...args) => { if (unavailable) throw new Error('fixture store unavailable'); return target.put(...args); }
  } });
  t.after(client.close);
  await client.login();
  const next = record(), imageId = crypto.randomUUID();
  await client.request('/notebooks', next);
  const path = '/notebooks/' + next.id + '/images';
  const header = { 'Content-Type': 'image/png', 'Content-Length': String(png.length),
    'X-Study-Image-Name': 'notes.png', 'X-Study-Image-Sha256': digest(png) };
  assert.equal((await client.request(path + '/' + imageId, png, header)).status, 503);
  assert.deepEqual((await (await client.request(path)).json()).images, []);
  unavailable = false;
  const retry = await client.request(path + '/' + imageId, png, header);
  assert.equal(retry.status, 200, retry.ok ? '' : await retry.text());
  assert.equal((await client.request(path + '/' + imageId, {})).status, 200);
  assert.equal((await client.request(path + '/' + imageId)).status, 404);
  assert.equal((await client.request(path + '/' + imageId, png, header)).status, 404);
});

test('legacy import reuses the original and backup objects and exposes the image under the notebook', async t => {
  const media = await imageFixture();
  t.after(media.close);
  const client = fixture(undefined, media.bindings);
  t.after(client.close);
  await client.login();
  const old = seedLegacyRecord(client.db, { date: '2025-09-30' });
  const imageId = crypto.randomUUID(), key = photoKey(old.id, imageId), name = '旧ノート.png', sha256 = digest(png);
  const options = { sha256, httpMetadata: { contentType: 'image/png' } };
  await Promise.all([media.bindings.STUDY_IMAGES.put(key, png, options), media.bindings.STUDY_IMAGE_BACKUP.put(key, png, options)]);
  client.db.prepare('INSERT INTO study_log_images VALUES(?,?,?,?,?,?,?,NULL)')
    .run(old.id, imageId, name, 'image/png', png.length, sha256, old.createdAt);
  const archivePath = '/records/' + old.id + '/images/' + imageId;
  const notebookPath = '/notebooks/' + old.id + '/images/' + imageId;
  assert.equal((await client.request(archivePath)).status, 200);
  const response = await client.request('/notebooks/import', {
    id: old.id, revision: old.revision, operation: crypto.randomUUID(), folder: 'labor_standards/pay'
  });
  assert.equal(response.status, 200);
  const { entry } = await response.json();
  assert.deepEqual(entry.blocks.at(-1), { type: 'image', asset: imageId, name, bytes: png.length });
  const image = await client.request(notebookPath);
  assert.equal(image.status, 200);
  assert.equal(digest(Buffer.from(await image.arrayBuffer())), sha256);
  assert.equal((await client.request(archivePath)).status, 404);
  const { entries } = await (await client.request('/notebooks?' + new URLSearchParams({ q: name }))).json();
  assert.deepEqual(entries.map(item => item.id), [old.id]);
  assert.equal((await client.request('/notebooks/delete', {
    id: old.id, revision: entry.revision, operation: crypto.randomUUID(), removeStudyTime: true
  })).status, 200);
  assert.equal((await client.request(notebookPath)).status, 404);
  assert.ok(await media.bindings.STUDY_IMAGES.head(key));
  assert.ok(await media.bindings.STUDY_IMAGE_BACKUP.head(key));
});

test('native Workers stream a request and the original R2 body into a second bucket', async t => {
  const load = createRequire(realpathSync(new URL('../node_modules/wrangler/package.json', import.meta.url)));
  const { Miniflare, convertV4MiniflareOptions } = load('miniflare');
  const { build } = load('esbuild');
  const worker = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
      contents: [
        "import { imagesApi, matchImagePath } from './src/images.js';",
        "export default { async fetch(request, env) {",
        "  const [record,image] = new URL(request.url).pathname.slice(1).split('/');",
        "  try { return await imagesApi(request, env, matchImagePath('/api/notebooks/' + record + '/images/' + image)); }",
        "  catch (error) { return new Response(error.message, {status: 500}); }",
        "} };"
      ].join('\n')
    },
    bundle: true, platform: 'browser', format: 'esm', write: false
  });
  const runtime = new Miniflare(convertV4MiniflareOptions({ modules: true, script: worker.outputFiles[0].text,
    compatibilityDate: '2026-08-11', d1Databases: { DB: 'study-fixture' }, r2Buckets: ['STUDY_IMAGES', 'STUDY_IMAGE_BACKUP'] }));
  t.after(() => runtime.dispose());
  const db = await runtime.getD1Database('DB');
  for (const name of ['0001_study_log.sql', STUDY_IMAGES_MIGRATION, STUDY_NOTEBOOK_MIGRATION]) {
    const sql = readFileSync(new URL('../migrations/' + name, import.meta.url), 'utf8');
    await db.batch(sql.split(';').map(statement => statement.trim()).filter(Boolean).map(statement => db.prepare(statement)));
  }
  const row = record(), id = crypto.randomUUID();
  await db.prepare("INSERT INTO study_notebook_entries VALUES(?,'contributions','contributions/estimate',?,?,'[]','','',1,?,NULL)")
    .bind(row.id, row.date, row.date, row.operation).run();
  const resp = await runtime.dispatchFetch('http://fixture/' + row.id + '/' + id, { method: 'PUT', body: png,
    headers: { 'Content-Type': 'image/png', 'Content-Length': String(png.length),
      'X-Study-Image-Name': 'original.png', 'X-Study-Image-Sha256': digest(png) } });
  assert.equal(resp.status, 200, resp.ok ? '' : await resp.text());
  const copy = await (await runtime.getR2Bucket('STUDY_IMAGE_BACKUP')).get(photoKey(row.id, id));
  assert.equal(digest(Buffer.from(await copy.arrayBuffer())), digest(png));
});
