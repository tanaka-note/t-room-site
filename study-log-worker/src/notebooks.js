import { SUBJECTS, japanToday, searchText, validDate } from '../public/domain.mjs';
import { folderFor, LEGACY_FOLDER } from '../public/notebook-folders.mjs';
import { PHOTO_UUID } from './image-storage.js';
import { HttpError, json, readJson } from './http.js';
import { activeStudyRecord } from './records.js';

const columns = 'id, subject, folder, study_date AS date, created_at AS createdAt, title, revision';
const linkedMinutes = '(SELECT duration_minutes FROM study_log_records r WHERE r.id=e.id AND r.notebook_session=0)';
const legacySource = 'r.notebook_session=0 AND NOT EXISTS (SELECT 1 FROM study_notebook_entries e WHERE e.id=r.id)';
const invalid = () => new HttpError(400, 'ノートの入力内容を確認してください。');
const conflict = () => new HttpError(409, '別の画面でノートが更新されました。編集内容を控えてから開き直してください。', 'revision_conflict');
const missing = () => new HttpError(404, 'ノートが見つかりません。');
const isId = value => typeof value === 'string' && PHOTO_UUID.test(value);

function noteContent(subject, folder, blocks, imageName) {
  const title = blocks.find(block => block.text?.trim())?.text.trim().split('\n')[0].slice(0, 120) ?? '';
  const keywords = searchText([SUBJECTS[subject], folderFor(folder, subject).name,
    ...blocks.map(block => block.text ?? imageName(block.asset))].join('\n'));
  return { title, keywords };
}

function parseNote(body) {
  const { id, operation, revision, subject, folder, date } = body;
  if (!isId(id) || !isId(operation) || !Number.isSafeInteger(revision) || revision < 0
    || !Object.hasOwn(SUBJECTS, subject) || !folderFor(folder, subject)
    || !validDate(date) || date > japanToday() || !Array.isArray(body.blocks)) throw invalid();
  const blocks = body.blocks.map(block => {
    if (block?.type === 'image' && isId(block.asset)) return { type: 'image', asset: block.asset };
    if (!['title', 'heading', 'text', 'review'].includes(block?.type) || typeof block.text !== 'string') throw invalid();
    const value = { type: block.type, text: block.text };
    if (block.type === 'review') value.done = block.done === true;
    return value;
  });
  return { id, operation, revision, subject, folder, date, blocks };
}

async function save(db, fields) {
  const { id, operation, revision, subject, folder, date, blocks } = fields;
  const assets = new Map();
  if (blocks.some(block => block.type === 'image')) {
    const { results } = await db.prepare('SELECT id,file_name FROM study_notebook_images WHERE record_id=? AND removed_at IS NULL').bind(id).all();
    for (const image of results) assets.set(image.id, image.file_name);
    if (blocks.some(block => block.type === 'image' && !assets.has(block.asset))) throw invalid();
  }
  const document = JSON.stringify(blocks);
  const { title, keywords } = noteContent(subject, folder, blocks, asset => assets.get(asset));
  const write = revision === 0
    ? db.prepare(`INSERT INTO study_notebook_entries
        (id,subject,folder,study_date,created_at,blocks_json,search_text,title,revision,last_operation_id)
        SELECT ?,?,?,?,?,?,?,?,1,? WHERE NOT EXISTS (SELECT 1 FROM study_log_records WHERE id=?) ON CONFLICT(id) DO NOTHING`)
      .bind(id, subject, folder, date, new Date().toISOString(), document, keywords, title, operation, id)
    : db.prepare(`UPDATE study_notebook_entries SET folder=?,blocks_json=?,search_text=?,title=?,revision=revision+1,last_operation_id=?
        WHERE id=? AND subject=? AND study_date=? AND revision=? AND deleted_at IS NULL`)
      .bind(folder, document, keywords, title, operation, id, subject, date, revision);
  const [, { results }] = await db.batch([write, db.prepare(`SELECT ${columns},blocks_json AS document,last_operation_id AS operation
    FROM study_notebook_entries WHERE id=? AND deleted_at IS NULL`).bind(id)]);
  const stored = results[0];
  if (!stored || stored.operation !== operation || stored.revision !== revision + 1 ||
    stored.subject !== subject || stored.date !== date || stored.folder !== folder || stored.document !== document) throw conflict();
  const { document: _, operation: transient, ...entry } = stored;
  return json({ entry });
}

async function read(db, id) {
  if (!isId(id)) throw missing();
  const entry = await db.prepare(`SELECT ${columns},${linkedMinutes} AS minutes,blocks_json AS document
    FROM study_notebook_entries e WHERE id=? AND deleted_at IS NULL`).bind(id).first();
  if (entry) {
    const { document, ...metadata } = entry;
    const blocks = JSON.parse(document);
    if (blocks.some(block => block.type === 'image')) {
      const { results } = await db.prepare('SELECT id,file_name AS name,byte_size AS bytes FROM study_notebook_images WHERE record_id=? AND removed_at IS NULL').bind(id).all();
      const images = new Map(results.map(image => [image.id, image]));
      for (const block of blocks) if (block.type === 'image') {
        block.name = images.get(block.asset)?.name || '画像';
        block.bytes = images.get(block.asset)?.bytes;
      }
    }
    return json({ entry: { ...metadata, blocks } });
  }
  const archived = await legacyRecord(db, id, legacySource);
  if (!archived || archived.deleted) throw missing();
  const { scope, points, deleted, ...metadata } = archived;
  const { blocks, images } = await legacyContent(db, id, scope || '旧版の学習記録', points);
  const withImages = blocks.map(block => block.type === 'image' ? { type: 'image', ...images.get(block.asset) } : block);
  return json({ entry: { ...metadata, folder: LEGACY_FOLDER, readonly: true, blocks: withImages } });
}

function legacyRecord(db, id, source = 'r.notebook_session=0') {
  return db.prepare(`SELECT id,subject,study_date AS date,created_at AS createdAt,study_scope AS scope,points,
    duration_minutes AS minutes,revision,NOT (${activeStudyRecord('r')}) AS deleted
    FROM study_log_records r WHERE id=? AND ${source}`).bind(id).first();
}

async function legacyContent(db, id, scope, points) {
  const { results } = await db.prepare(`SELECT id AS asset,file_name AS name,byte_size AS bytes FROM study_log_images
    WHERE record_id=? AND removed_at IS NULL ORDER BY created_at,id`).bind(id).all();
  return {
    blocks: [{ type: 'title', text: scope }, { type: 'text', text: points },
      ...results.map(({ asset }) => ({ type: 'image', asset }))],
    images: new Map(results.map(image => [image.asset, image]))
  };
}

async function importLegacy(db, { id, revision, operation, folder }) {
  if (!isId(id) || !Number.isSafeInteger(revision) || revision < 1 || !isId(operation)) throw invalid();
  const archived = await legacyRecord(db, id);
  if (!archived || archived.deleted || archived.revision !== revision) throw conflict();
  if (!folderFor(folder, archived.subject)) throw invalid();
  const { blocks, images } = await legacyContent(db, id, archived.scope, archived.points);
  const { title, keywords } = noteContent(archived.subject, folder, blocks, asset => images.get(asset).name);
  const [, , { results }] = await db.batch([
    db.prepare(`INSERT INTO study_notebook_entries
      (id,subject,folder,study_date,created_at,blocks_json,search_text,title,revision,last_operation_id)
      SELECT r.id,r.subject,?,r.study_date,r.created_at,?,?,?,r.revision+1,? FROM study_log_records r
      WHERE r.id=? AND r.revision=? AND ${legacySource} AND ${activeStudyRecord('r')}`)
      .bind(folder, JSON.stringify(blocks), keywords, title, operation, id, revision),
    // Both image tables resolve to the same object key using the original record and image IDs.
    db.prepare(`INSERT INTO study_notebook_images (record_id,id,file_name,content_type,byte_size,sha256,created_at)
      SELECT p.record_id,p.id,p.file_name,p.content_type,p.byte_size,p.sha256,p.created_at FROM study_log_images p
      JOIN study_notebook_entries e ON e.id=p.record_id
      WHERE e.id=? AND e.revision=? AND e.last_operation_id=? AND e.folder=? AND e.deleted_at IS NULL AND p.removed_at IS NULL
      ON CONFLICT(record_id,id) DO NOTHING`).bind(id, revision + 1, operation, folder),
    db.prepare(`SELECT ${columns},${linkedMinutes} AS minutes FROM study_notebook_entries e
      WHERE id=? AND revision=? AND last_operation_id=? AND folder=? AND deleted_at IS NULL`).bind(id, revision + 1, operation, folder)
  ]);
  if (!results.length) throw conflict();
  return json({ entry: { ...results[0], readonly: false,
    blocks: blocks.map(block => block.type === 'image' ? { type: 'image', ...images.get(block.asset) } : block)
  } });
}

const entrySources = `SELECT ${columns},${linkedMinutes} AS minutes,search_text AS search,0 AS readonly
  FROM study_notebook_entries e WHERE deleted_at IS NULL
  UNION ALL SELECT id,subject,'legacy',study_date,created_at,study_scope,revision,duration_minutes,search_text,1
  FROM study_log_records r WHERE ${legacySource} AND ${activeStudyRecord('r')}`;

async function list(db, query) {
  const subject = query.get('subject') || '';
  const keyword = query.get('q') || '';
  if (keyword.length > 120 || subject && !Object.hasOwn(SUBJECTS, subject)) throw invalid();
  const terms = [...new Set(searchText(keyword).trim().split(/\s+/).filter(Boolean))];
  if (terms.length > 20) throw invalid();
  const where = [...(subject ? ['subject=?'] : []), ...terms.map(() => 'instr(search,?)>0')];
  const filters = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const { results } = await db.prepare(`SELECT id,subject,folder,date,createdAt,title,revision,minutes,readonly
    FROM (${entrySources}) ${filters} ORDER BY date,createdAt,id`).bind(...(subject ? [subject] : []), ...terms).all();
  return json({ entries: results.map(entry => ({ ...entry, readonly: Boolean(entry.readonly) })) });
}

async function removeLegacy(db, { id, revision, removeStudyTime }) {
  if (!isId(id) || !Number.isSafeInteger(revision) || revision < 1 || removeStudyTime !== true) throw invalid();
  const [, check] = await db.batch([
    db.prepare(`INSERT INTO study_log_deleted_records (id)
      SELECT r.id FROM study_log_records r WHERE r.id=? AND r.revision=? AND ${legacySource}
      ON CONFLICT(id) DO NOTHING`).bind(id, revision),
    db.prepare(`SELECT r.id FROM study_log_records r WHERE r.id=? AND r.revision=? AND ${legacySource}
      AND NOT (${activeStudyRecord('r')})`).bind(id, revision)
  ]);
  if (!check.results.length) throw conflict();
  return json({ ok: true });
}

async function remove(db, { id, revision, operation, removeStudyTime }) {
  if (!isId(id) || !Number.isSafeInteger(revision) || revision < 1 || !isId(operation)) throw invalid();
  const consents = removeStudyTime === true ? 1 : 0;
  const [, , check] = await db.batch([
    db.prepare(`UPDATE study_notebook_entries AS e SET deleted_at=?,revision=revision+1,last_operation_id=?
      WHERE id=? AND revision=? AND deleted_at IS NULL AND (?=1 OR ${linkedMinutes} IS NULL)`)
      .bind(new Date().toISOString(), operation, id, revision, consents),
    db.prepare(`INSERT INTO study_log_deleted_records (id)
      SELECT r.id FROM study_log_records r JOIN study_notebook_entries e ON e.id=r.id
      WHERE r.notebook_session=0 AND e.id=? AND e.revision=? AND e.last_operation_id=? AND e.deleted_at IS NOT NULL AND ?=1
      ON CONFLICT(id) DO NOTHING`).bind(id, revision + 1, operation, consents),
    db.prepare(`SELECT revision, last_operation_id AS operation, deleted_at AS deleted
      FROM study_notebook_entries WHERE id=?`).bind(id)
  ]);
  if (!check.results.some(row => row.operation === operation && row.revision === revision + 1 && row.deleted)) throw conflict();
  return json({ ok: true });
}

export async function notebookApi(request, db, path) {
  if (path === '/api/notebooks' && request.method === 'GET') return list(db, new URL(request.url).searchParams);
  if (path === '/api/notebooks' && request.method === 'POST') return save(db, parseNote(await readJson(request)));
  if (path === '/api/notebooks/review' && request.method === 'GET') {
    const { results } = await db.prepare(`SELECT e.id,e.subject,e.title,json_extract(b.value,'$.text') AS text
      FROM study_notebook_entries e, json_each(e.blocks_json) b
      WHERE e.deleted_at IS NULL AND json_extract(b.value,'$.type')='review'
      AND COALESCE(json_extract(b.value,'$.done'),0)=0 ORDER BY e.study_date,e.created_at,e.id`).all();
    return json({ reviews: results });
  }
  if (path === '/api/notebooks/import' && request.method === 'POST') return importLegacy(db, await readJson(request));
  if (path === '/api/notebooks/legacy/delete' && request.method === 'POST') return removeLegacy(db, await readJson(request));
  if (path === '/api/notebooks/delete' && request.method === 'POST') return remove(db, await readJson(request));
  const match = path.match(/^\/api\/notebooks\/([^/]+)$/);
  if (match && request.method === 'GET') return read(db, match[1]);
  throw missing();
}
