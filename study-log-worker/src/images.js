import { HttpError, json } from './http.js';
import { PHOTO_UUID, PHOTO_HASH, photoKey, imageTypes, imageSignature, matchesImage, copyImage } from './image-storage.js';
import { activeStudyRecord } from './records.js';

const PAGE = 20;
const archive = { images: 'study_log_images', parent: 'study_log_records',
  active: `${activeStudyRecord('parent')} AND NOT EXISTS (SELECT 1 FROM study_notebook_entries e WHERE e.id=parent.id)` };
const notebook = { images: 'study_notebook_images', parent: 'study_notebook_entries', active: 'deleted_at IS NULL' };
const columns = 'id, file_name AS fileName, content_type AS mime, byte_size AS bytes, sha256, created_at AS createdAt';
const getPhoto = (db, scope, record, id) => db.prepare(`SELECT ${columns} FROM ${scope.images}
  WHERE record_id=? AND id=? AND removed_at IS NULL`).bind(record, id).first();
const notFound = () => new HttpError(404, '画像または学習記録が見つかりません。');
const invalid = () => new HttpError(400, '画像ファイルを選び直してください。');

async function listImages(db, scope, record, url) {
  if (!await db.prepare(`SELECT id FROM ${scope.parent} parent WHERE id=? AND ${scope.active}`).bind(record).first()) throw notFound();
  const after = url.searchParams.get('after') || '';
  const [created, id, extra] = after.split('|');
  if (after && (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(created) || !PHOTO_UUID.test(id ?? '') || extra !== undefined)) throw invalid();
  const { results } = await db.prepare(`SELECT ${columns} FROM ${scope.images}
    WHERE record_id=? AND removed_at IS NULL AND (created_at,id)>(?,?)
    ORDER BY created_at,id LIMIT ${PAGE + 1}`).bind(record, created, id || '').all();
  const images = results.slice(0, PAGE);
  const last = images.at(-1);
  return json({ images, next: results.length > PAGE ? last.createdAt + '|' + last.id : null });
}

function photoFacts(request) {
  const mime = request.headers.get('Content-Type');
  const bytes = Number(request.headers.get('Content-Length'));
  const sha256 = request.headers.get('X-Study-Image-Sha256');
  let fileName;
  try { fileName = decodeURIComponent(request.headers.get('X-Study-Image-Name') || ''); }
  catch { throw invalid(); }
  if (!imageTypes.has(mime) || !Number.isSafeInteger(bytes) || bytes < 1 || !PHOTO_HASH.test(sha256 ?? '')
    || !fileName || fileName.length > 255 || /[\x00-\x1f\x7f/\\]/.test(fileName) || !request.body) throw invalid();
  return { mime, bytes, sha256, fileName };
}

async function uploadImage(request, env, scope, record, id) {
  const facts = photoFacts(request);
  if (!await env.DB.prepare(`SELECT id FROM ${scope.parent} parent WHERE id=? AND ${scope.active}`).bind(record).first()) throw notFound();
  const key = photoKey(record, id);
  let primary = await env.STUDY_IMAGES.head(key);
  if (!primary) {
    try {
      primary = await env.STUDY_IMAGES.put(key, request.body, {
        onlyIf: { etagDoesNotMatch: '*' }, sha256: facts.sha256,
        httpMetadata: { contentType: facts.mime }
      }) || await env.STUDY_IMAGES.head(key);
    } catch (error) {
      // R2 checks the digest while consuming the original stream.
      if (/checksum|digest/i.test(error?.message || '')) throw invalid();
      throw error;
    }
  } else {
    await request.body.cancel();
  }
  if (!matchesImage(primary, facts)) throw new HttpError(409, '保存した画像と一致しません。ファイルを選び直してください。');
  const header = await env.STUDY_IMAGES.get(key, { range: { offset: 0, length: Math.min(16, facts.bytes) } });
  if (!header || !imageSignature(new Uint8Array(await header.arrayBuffer()), facts.mime)) throw invalid();
  await copyImage(env.STUDY_IMAGES, env.STUDY_IMAGE_BACKUP, key, facts);

  // Images are visible and included in D1 snapshots only after the verified copy exists.
  const [, selected] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO ${scope.images} (record_id,id,file_name,content_type,byte_size,sha256,created_at)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM ${scope.parent} parent WHERE id=? AND ${scope.active})
      ON CONFLICT(record_id,id) DO NOTHING`).bind(record, id, facts.fileName, facts.mime, facts.bytes, facts.sha256, new Date().toISOString(), record),
    env.DB.prepare(`SELECT ${columns} FROM ${scope.images} WHERE record_id=? AND id=? AND removed_at IS NULL`).bind(record, id)
  ]);
  const image = selected.results[0];
  if (!image) throw notFound();
  if (image.sha256 !== facts.sha256 || image.fileName !== facts.fileName) {
    throw new HttpError(409, '保存した画像と一致しません。ファイルを選び直してください。');
  }
  return json({ image });
}

async function readImage(env, scope, record, id) {
  if (!await env.DB.prepare(`SELECT id FROM ${scope.parent} parent WHERE id=? AND ${scope.active}`).bind(record).first()) throw notFound();
  const image = await getPhoto(env.DB, scope, record, id);
  if (!image) throw notFound();
  const stored = await env.STUDY_IMAGES.get(photoKey(record, id));
  if (!matchesImage(stored, image)) throw new HttpError(503, '画像を読み込めませんでした。');
  return new Response(stored.body, { headers: {
    'Content-Type': image.mime,
    'Content-Length': String(image.bytes),
    'Cache-Control': 'private, no-store'
  } });
}

export function matchImagePath(path) {
  const [api, collection, record, pictures, image, extra] = path.slice(1).split('/');
  if (api !== 'api' || !['records', 'notebooks'].includes(collection) || pictures !== 'images' || extra !== undefined
    || !PHOTO_UUID.test(record ?? '') || (image !== undefined && !PHOTO_UUID.test(image))) return null;
  return { record, image, scope: collection === 'notebooks' ? notebook : archive };
}

export async function imagesApi(request, env, { record, image, scope }) {
  if (!image && request.method === 'GET') return listImages(env.DB, scope, record, new URL(request.url));
  if (image && request.method === 'GET') return readImage(env, scope, record, image);
  if (scope === archive) throw new HttpError(410, '旧版の記録は閲覧専用です。');
  if (image && request.method === 'PUT') return uploadImage(request, env, scope, record, image);
  if (image && request.method === 'POST') {
    await env.DB.prepare('UPDATE study_notebook_images SET removed_at=? WHERE record_id=? AND id=? AND removed_at IS NULL')
      .bind(new Date().toISOString(), record, image).run();
    return json({ ok: true });
  }
  throw new HttpError(405, 'この操作は利用できません。');
}
