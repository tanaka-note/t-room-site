import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { trackedPasskeySession } from '../../security-worker/src/rolling-sessions.js';

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
      shortCircuit: true
    };
    return next(specifier, context);
  }
});
const { default: Worker } = await import('../src/index.js');
hook.deregister();

export const securityDirectory = new URL('../../security-worker/migrations/', import.meta.url);
export const migration = '0036_study_log_service.sql';

export function database(directory, stopBefore = 'z') {
  const db = new DatabaseSync(':memory:');
  for (const name of readdirSync(directory).filter(name => name.endsWith('.sql') && name < stopBefore).sort()) {
    db.exec(readFileSync(new URL(name, directory), 'utf8'));
  }
  return db;
}

export function seedLegacyRecord(db, { date, subject = 'labor_standards', minutes = 30, scope = '旧版の記録', points = '旧本文' }) {
  const id = crypto.randomUUID(), operation = crypto.randomUUID();
  const createdAt = date + 'T03:00:00.000Z', revision = 1;
  db.prepare(`INSERT INTO study_log_records
    (id,study_date,duration_minutes,subject,study_scope,points,search_text,created_at,revision,last_operation_id)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, date, minutes, subject, scope, points, scope + ' ' + points, createdAt, revision, operation);
  return { id, date, subject, minutes, scope, points, createdAt, revision };
}

const adapter = db => ({
  prepare(sql) {
    let args;
    return {
      bind(...values) { args = values; return this; },
      async first() { return db.prepare(sql).get(...args ?? []) ?? null; },
      async all() { return { results: db.prepare(sql).all(...args ?? []) }; },
      runSync() { return { meta: db.prepare(sql).run(...args ?? []) }; },
      async run() { return this.runSync(); },
      batchResult() {
        return /^SELECT\b/.test(sql) ? { results: db.prepare(sql).all(...args ?? []) } : this.runSync();
      }
    };
  },
  async batch(statements) {
    db.exec('BEGIN');
    try {
      const results = statements.map(statement => statement.batchResult());
      db.exec('COMMIT');
      return results;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
});

const owner = { serviceAccountId: 'owner', identityId: 'primary-admin', serviceLinkId: 'study-log-primary-owner',
  credentialId: 'study-fixture-credential', sessionEpoch: 1 };

export function fixture(claims = owner, bindings = {}) {
  const db = database(new URL('../migrations/', import.meta.url));
  const ledger = database(securityDirectory);
  const audit = [];
  let authorized = true, consumed = false;
  const env = { ...bindings, DB: adapter(db), SESSION_SECRET: randomBytes(32).toString('hex'), PASSKEY_ENABLED: 'true',
    SECURITY: {
      async redeemHandoff(token, service) {
        if (consumed || service !== 'study-log' || token !== 'handoff-study-log-fixture') return null;
        consumed = true;
        return claims;
      },
      passkeyRollingSession(input) {
        return trackedPasskeySession({ DB: adapter(ledger) }, input,
          value => authorized && value.service === 'study-log' && value.identityId === owner.identityId
            && value.serviceAccountId === owner.serviceAccountId && value.serviceLinkId === owner.serviceLinkId);
      },
      async recordAuditEvent(event) { audit.push(event); return { stored: true }; }
    }
  };
  const worker = new Worker({}, env);
  let cookie, session;
  async function request(path, body, headers) {
    const raw = ArrayBuffer.isView(body);
    const response = await worker.fetch(new Request('https://fixture.test/study-log/api' + path, {
      method: body === undefined ? 'GET' : raw ? 'PUT' : 'POST',
      body: raw || body === undefined ? body : JSON.stringify(body),
      headers: { Origin: 'https://fixture.test', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}),
        ...(session ? { 'X-Study-Log-Session': session } : {}), ...headers }
    }));
    if (response.headers.has('Set-Cookie')) cookie = response.headers.get('Set-Cookie').split(';')[0];
    return response;
  }
  async function login() {
    const response = await request('/passkey/handoff', { handoffToken: 'handoff-study-log-fixture' });
    if (response.ok) session = (await response.clone().json()).sessionContext;
    return response;
  }
  return { db, ledger, audit, worker, request, login, revoke: () => { authorized = false; }, close: () => { db.close(); ledger.close(); } };
}
