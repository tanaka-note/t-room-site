import { DatabaseSync } from 'node:sqlite';
import { registerHooks } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { trackedPasskeySession } from '../../security-worker/src/rolling-sessions.js';
import '../public/crypto-vault.js';

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers') return {
      url: 'data:text/javascript,export class WorkerEntrypoint { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }',
      shortCircuit: true
    };
    return next(specifier, context);
  }
});
const { default: Workout, SecurityIntegration } = await import('../src/index.js');
export const { default: SecurityWorker } = await import('../../security-worker/src/index.js');
hook.deregister();

export const owner = { identityId: 'primary-admin', credentialId: 'fixture-workout-passkeyX', serviceLinkId: 'workout-primary-owner',
  serviceAccountId: 'owner', sessionEpoch: 1 };

export function database(directory, stopBefore) {
  const sqlite = new DatabaseSync(':memory:');
  for (const name of readdirSync(directory).filter(name => name.endsWith('.sql') && (!stopBefore || name < stopBefore)).sort()) {
    sqlite.exec(readFileSync(new URL(name, directory), 'utf8'));
  }
  return sqlite;
}

export function d1(sqlite) {
  return {
    prepare(sql) {
      let args = [];
      return { bind(...values) { args = values; return this; },
        async first() { return sqlite.prepare(sql).get(...args) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...args) }; },
        runSync() { return { meta: sqlite.prepare(sql).run(...args) }; },
        async run() { return this.runSync(); } };
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.runSync());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    }
  };
}
export async function recoveryFixture() {
  const accountKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  // The shared wallet constructor checks for its password KDF, which this fixture does not invoke.
  globalThis.hashwasm ??= { argon2id() { throw new Error("Unused password KDF"); } };
  const vault = await globalThis.TRoomCrypto.createVault(accountKey);
  const prf = crypto.getRandomValues(new Uint8Array(32));
  const envelope = await globalThis.TRoomCrypto.wrapAdminPrivateKeyForPasskey(accountKey, vault.payload, prf);
  const nextPrf = crypto.getRandomValues(new Uint8Array(32));
  const nextEnvelope = await globalThis.TRoomCrypto.wrapAdminPrivateKeyForPasskey(accountKey, vault.payload, nextPrf);
  return { prf, nextPrf, nextEnvelope, context: { envelope, publicKey: vault.publicKeyJwk } };
}

export async function fixture({ claims = owner, recovery } = {}) {
  const sqlite = database(new URL('../migrations/', import.meta.url));
  const ledger = database(new URL('../../security-worker/migrations/', import.meta.url));
  const audit = [], rolling = [];
  let active = true, cookie = '', sessionContext, consumed = false;
  const db = { DB: d1(ledger) };
  const recoveryState = recovery || await recoveryFixture();
  const env = { DB: d1(sqlite), PASSKEY_ENABLED: 'true', SESSION_SECRET: randomBytes(32).toString('hex'),
    SECURITY: {
      async redeemHandoff(token, service) {
        if (token !== 'test-handoff-for-workout-only' || consumed || service !== 'workout') return null;
        consumed = true;
        return claims;
      },
      passkeyRollingSession(input) {
        rolling.push(input);
        return trackedPasskeySession(db, input, data => active && data.service === 'workout' && data.identityId === owner.identityId
          && data.credentialId === owner.credentialId && data.serviceLinkId === owner.serviceLinkId && data.serviceAccountId === 'owner');
      },
      async getWorkoutRecoveryContext(input) {
        return (await this.passkeyRollingSession({ ...input, action: 'read' })).valid ? recoveryState.context : null;
      },
      async recordAuditEvent(event) { audit.push(event); return { stored: true }; }
    }
  };
  const worker = new Workout({}, env);
  async function request(path, body, extra = {}) {
    const response = await worker.fetch(new Request('https://workout.test/workout/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: 'https://workout.test', 'Content-Type': 'application/json', Cookie: cookie,
        ...(sessionContext ? { 'X-Workout-Session': sessionContext } : {}), ...extra },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }));
    const setCookie = response.headers.get('Set-Cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    if (response.ok && path === '/passkey/handoff') sessionContext = (await response.clone().json()).sessionContext;
    return response;
  }
  return { env, sqlite, ledger, worker, audit, rolling, request, recovery: recoveryState,
    login: () => request('/passkey/handoff', { handoffToken: 'test-handoff-for-workout-only' }),
    revoke: () => { active = false; }, integration: new SecurityIntegration({}, env),
    close() { sqlite.close(); ledger.close(); } };
}
