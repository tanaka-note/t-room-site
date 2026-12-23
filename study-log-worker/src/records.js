import { SUBJECTS, currentPeriods, japanToday, searchText, validDate } from '../public/domain.mjs';
import { HttpError, json, readJson } from './http.js';

const PAGE = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const revisionConflict = () => new HttpError(409, 'この記録は別の画面で更新されました。記録を開き直してください。', 'revision_conflict');
const columns = 'id, study_date AS date, duration_minutes AS minutes, subject, study_scope AS scope, points, created_at AS createdAt, revision';

export const activeStudyRecord = alias => `NOT EXISTS (SELECT 1 FROM study_log_deleted_records d WHERE d.id=${alias}.id)`;

function text(value, max) {
  if (typeof value !== 'string' || value.length > max) throw new HttpError(400, '入力内容を確認してください。');
  return value.trim();
}

function parseRecord(body) {
  const { id, operation, revision, date, minutes, subject } = body;
  if (typeof id !== 'string' || !UUID.test(id) || typeof operation !== 'string' || !UUID.test(operation)
    || !Number.isSafeInteger(revision) || revision < 0) throw new HttpError(400, '記録を開き直してください。');
  if (!validDate(date) || date > japanToday()) throw new HttpError(400, '今日以前の学習日を選んでください。');
  if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440) throw new HttpError(400, '学習時間を1分から24時間で入力してください。');
  if (typeof subject !== 'string' || !Object.hasOwn(SUBJECTS, subject)) throw new HttpError(400, '科目を選んでください。');
  const scope = text(body.scope, 300), points = text(body.points, 4000);
  return { id, operation, revision, date, minutes, subject, scope, points,
    search: searchText([SUBJECTS[subject], scope, points].join('\n')) };
}

async function saveRecord(db, data) {
  const { id, operation, revision, date, minutes, subject, scope, points, search } = data;
  const write = revision === 0
    ? db.prepare(`INSERT INTO study_log_records
      (id, study_date, duration_minutes, subject, study_scope, points, search_text, created_at, revision, last_operation_id, notebook_session)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1 WHERE NOT EXISTS (SELECT 1 FROM study_log_deleted_records WHERE id=?)
      ON CONFLICT (id) DO NOTHING`)
      .bind(id, date, minutes, subject, scope, points, search, new Date().toISOString(), operation, id)
    : db.prepare(`UPDATE study_log_records SET study_date=?, duration_minutes=?, subject=?, study_scope=?, points=?,
      search_text=?, revision=revision+1, last_operation_id=? WHERE id=? AND revision=? AND notebook_session=1`)
      .bind(date, minutes, subject, scope, points, search, operation, id, revision);
  const [, result] = await db.batch([
    write,
    db.prepare(`SELECT ${columns}, last_operation_id AS operation FROM study_log_records WHERE id=?`).bind(id)
  ]);
  const record = result.results[0];
  if (!record || record.operation !== operation || record.revision !== revision + 1
    || record.date !== date || record.minutes !== minutes || record.subject !== subject || record.scope !== scope || record.points !== points) {
    throw revisionConflict();
  }
  delete record.operation;
  return json({ record });
}

async function deleteRecord(db, { id, revision }) {
  if (typeof id !== 'string' || !UUID.test(id) || !Number.isSafeInteger(revision) || revision < 1) {
    throw new HttpError(400, '記録を開き直してください。');
  }
  const [, , existing] = await db.batch([
    db.prepare(`INSERT INTO study_log_deleted_records (id)
      SELECT id FROM study_log_records WHERE id=? AND revision=? AND notebook_session=1 ON CONFLICT (id) DO NOTHING`).bind(id, revision),
    db.prepare('DELETE FROM study_log_records WHERE id=? AND revision=? AND notebook_session=1').bind(id, revision),
    db.prepare('SELECT id FROM study_log_records WHERE id=?').bind(id)
  ]);
  if (existing.results.length) throw revisionConflict();
  return json({ ok: true });
}

function filters(query) {
  const clauses = [activeStudyRecord('r')], args = [];
  const subject = query.get('subject'), date = query.get('date');
  if (subject) {
    if (!Object.hasOwn(SUBJECTS, subject)) throw new HttpError(400, '科目を選び直してください。');
    clauses.push('r.subject=?');
    args.push(subject);
  }
  if (date) {
    if (!validDate(date)) throw new HttpError(400, '日付を選び直してください。');
    clauses.push('r.study_date=?');
    args.push(date);
  }
  const keyword = searchText(text(query.get('q') ?? '', 120));
  for (const term of new Set(keyword.split(/\s+/).filter(Boolean))) {
    if (args.length >= 22) throw new HttpError(400, '検索キーワードを短くしてください。');
    clauses.push('instr(r.search_text, ?) > 0');
    args.push(term);
  }
  const cursor = query.get('cursor');
  if (cursor) {
    const [day, created, id, extra] = cursor.split('|');
    if (!validDate(day) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(created)
      || !UUID.test(id) || extra !== undefined) throw new HttpError(400, '一覧を読み直してください。');
    clauses.push('(r.study_date, r.created_at, r.id) < (?, ?, ?)');
    args.push(day, created, id);
  }
  return { where: 'WHERE ' + clauses.join(' AND '), args, cursor };
}

async function listRecords(db, query) {
  const { where, args, cursor } = filters(query);
  const today = japanToday();
  const { week, month } = currentPeriods(today);
  const page = db.prepare(`SELECT ${columns},
    (SELECT SUM(day.duration_minutes) FROM study_log_records day WHERE day.study_date=r.study_date AND ${activeStudyRecord('day')}) AS dayTotal,
    (SELECT COUNT(*) FROM study_log_images p WHERE p.record_id=r.id AND p.removed_at IS NULL) AS imageCount
    FROM study_log_records r ${where} ORDER BY r.study_date DESC, r.created_at DESC, r.id DESC LIMIT ${PAGE + 1}`).bind(...args);
  const summary = db.prepare(`SELECT COALESCE(SUM(CASE WHEN study_date BETWEEN ? AND ? THEN duration_minutes END), 0) AS week,
    COALESCE(SUM(CASE WHEN study_date BETWEEN ? AND ? THEN duration_minutes END), 0) AS month,
    COALESCE(SUM(duration_minutes), 0) AS total
    FROM study_log_records r WHERE ${activeStudyRecord('r')}`).bind(week, today, month, today);
  const [list, totals] = cursor ? [await page.all()] : await db.batch([page, summary]);
  const records = list.results.slice(0, PAGE), last = records.at(-1);
  return json({ records, summary: totals?.results[0] ?? null,
    next: list.results.length > PAGE ? [last.date, last.createdAt, last.id].join('|') : null });
}

export async function recordsApi(request, env, path) {
  if (path === '/api/records/delete' && request.method === 'POST') return deleteRecord(env.DB, await readJson(request));
  if (path !== '/api/records') throw new HttpError(404, 'ページが見つかりません。');
  if (request.method === 'GET') {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/notebook-time') && !url.searchParams.size) {
      const { results } = await env.DB.prepare(`SELECT ${columns} FROM study_log_records r
        WHERE ${activeStudyRecord('r')} ORDER BY study_date DESC,created_at DESC,id DESC`).all();
      return json({ records: results });
    }
    return listRecords(env.DB, url.searchParams);
  }
  if (request.method === 'POST') return saveRecord(env.DB, parseRecord(await readJson(request)));
  throw new HttpError(405, 'この操作は利用できません。');
}
