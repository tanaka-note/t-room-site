import { WorkerEntrypoint } from 'cloudflare:workers';
import { requireSessionSecret, isValidSessionSecret } from '../../assets/session-secret.mjs';
import { lineBrowserResponse } from '../../assets/line-browser-worker.mjs';
import { LINE_BROWSER_SCRIPT_CSP, LINE_BROWSER_STYLE_CSP } from '../../assets/line-browser-csp.mjs';
import { serviceRollingSession, renewServiceSession, rollingSessionInput, ROLLING_SESSION_VERSION } from '../../assets/passkey-rolling.mjs';
import { sessionCookieValue, sessionPolicyForAuthMethod } from '../../assets/session-policy.mjs';
import { recordSecurityAudit } from '../../assets/security-audit-worker.js';
import { HttpError, json, readJson } from './http.js';
import { recordsApi } from './records.js';
import { APP_BUILD_ID as BUILD } from '../public/build.js';

const BASE = '/workout', SERVICE = 'workout', COOKIE = 'troom_workout_session';
const encoder = new TextEncoder();
const authorized = new WeakMap();
const sessionVersion = (env, account) => `${env.SESSION_VERSION || '1'}:${account.session_version}`;
const enabled = env => String(env.PASSKEY_ENABLED || 'false') === 'true';
const accountRecord = (env,id) => typeof id === 'string' && id.length <= 100 ? env.DB.prepare('SELECT * FROM workout_accounts WHERE id=? AND is_active=1').bind(id).first() : null;

export default class WorkoutWorker extends WorkerEntrypoint {
  async fetch(request) {
    const blocked = lineBrowserResponse(request);
    if (blocked) return blocked;
    try {
      const response = await handleRequest(request, this.env, this.ctx);
      const session = authorized.get(request);
      return secure(await renewServiceSession(request, response, this.env, SERVICE, new URL(request.url).pathname.slice(BASE.length), session,
        async expiresAt => cookie(await signSession({ ...session, expiresAt }, this.env), new URL(request.url), this.env)));
    } catch (error) {
      // Never log exception messages: database or input errors can contain personal data.
      return secure(json({ error: error instanceof HttpError ? error.message : '処理を完了できませんでした。時間を置いて再試行してください。', code: error instanceof HttpError ? error.code : 'unavailable' }, error instanceof HttpError ? error.status : 503));
    }
  }
}

export class SecurityIntegration extends WorkerEntrypoint {
  async getSessionRuntimeState(input) {
    const account = await accountRecord(this.env,input?.serviceAccountId);
    return account ? { sessionVersion: sessionVersion(this.env, account), passkeyEnabled: enabled(this.env) } : null;
  }
  async listLinkTargets() {
    return { service: SERVICE, displayName: 'ワークアウト', targets: [] };
  }
  async describeAccount(input) {
    const account = input?.rootFolderId == null ? await accountRecord(this.env,input?.accountId) : null;
    return account ? { valid: true, ...linkTarget(account) } : { valid: false };
  }
}
function linkTarget(account) {
  return { accountId: account.id, displayLabel: account.display_name, role: account.role, roleLabel: 'オーナー', privileged: true, exclusive: true, shared: false, rootFolderId: null };
}

export async function handleRequest(request, env, context) {
  const url = new URL(request.url);
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new HttpError(403, 'HTTPSでアクセスしてください。');
  if (url.pathname === BASE) return Response.redirect(`${url.origin}${BASE}/`, 308);
  if (!url.pathname.startsWith(`${BASE}/`)) throw new HttpError(404, 'ページが見つかりません。');
  const path = url.pathname.slice(BASE.length);
  if (!path.startsWith('/api/')) {
    if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'この操作は利用できません。');
    const asset = path === '/' || path === '/index.html'
      || /^\/workout-[a-z-]+\.mjs$/.test(path)
      || /^\/(?:workout|domain|store|record-crypto|household-crypto|build|dialog-navigation|date-wheel|troom-date-picker|selection-wheel|tlain-login|pwa-install|app-auto-update|crypto-vault|passkey-client)\.(?:js|mjs|css)$/.test(path)
      || ['/sw.js','/manifest.webmanifest','/icons/favicon.png','/icons/icon-192.png','/icons/icon-512.png','/icons/icon-maskable.png','/icons/apple-touch-icon.png'].includes(path);
    if (!asset) throw new HttpError(404, 'ページが見つかりません。');
    const response = await env.ASSETS.fetch(new Request(new URL(path === '/index.html' ? '/' : path, url.origin), request));
    const headers = new Headers(response.headers);
    const immutable = response.ok && url.searchParams.get('v') === BUILD
      && /\.(?:m?js|css|png)$/.test(path) && path !== '/sw.js';
    headers.set('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-store');
    return new Response(response.body, { status: response.status, headers });
  }
  if(path==='/api/deployment-status'&&request.method==='GET'){const migrations=(await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all()).results.map(r=>r.name);return json({migrations});}
  if (path === '/api/app-version' && request.method === 'GET') return json({ build: BUILD });
  requireSessionSecret(env.SESSION_SECRET, HttpError);
  if (request.method !== 'GET') mutationGuard(request, url);
  if (path === '/api/passkey/handoff' && request.method === 'POST') return handoff(request, env, url);
  const session = await requireSession(request, env);
  const sessionContext = request.headers.get('X-Workout-Session');
  // Bootstrap may discover the cookie, but an open page must remain bound to
  // its session when another tab starts a new session.
  if ((path !== '/api/session' || sessionContext !== null) && sessionContext !== session.sessionId) throw new HttpError(401, 'ログイン状態が変わりました。再ログインしてください。');
  authorized.set(request, session);
  if (path === '/api/session' && request.method === 'GET') return json(await sessionResponse(env, session));
  if (path === '/api/logout' && request.method === 'POST') {
    if (!(await serviceRollingSession(env, SERVICE, session, 'end')).valid) throw new HttpError(503, 'ログアウトを完了できませんでした。');
    await audit(env, request, session, 'logout');
    return json({ ok: true }, 200, { 'Set-Cookie': `${COOKIE}=; Path=${BASE}; Max-Age=0; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}` });
  }
  return recordsApi(request, env, path, session, async () => {
    const context = await env.SECURITY.getWorkoutRecoveryContext(await rollingSessionInput(env, SERVICE, session, 'read'));
    if (!context) throw new HttpError(409, 'パスキーの復号準備を確認できません。Security Centerで承認状況を確認してください。', 'key_unavailable');
    return context;
  }, eventType => audit(env, request, session, eventType));
}

async function handoff(request, env, url) {
  if (!enabled(env) || !env.SECURITY) throw new HttpError(503, '認証の準備ができていません。');
  const body = await readJson(request);
  const token = typeof body.handoffToken === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(body.handoffToken) ? body.handoffToken : '';
  const value = token ? await env.SECURITY.redeemHandoff(token, SERVICE) : null;
  const account = value ? await accountRecord(env,value.serviceAccountId) : null;
  if (!value || !account || account.id !== 'owner' || value.identityId !== 'primary-admin' || value.cloudRootFolderId != null) {
    await recordSecurityAudit(env, request, { service: SERVICE, eventType: 'passkey_authentication_failure', outcome: 'failure', authMethod: 'passkey' });
    throw new HttpError(401, '利用できるパスキーを確認できませんでした。');
  }
  const session = { service: SERVICE, identityId: value.identityId, credentialId: value.credentialId, serviceLinkId: value.serviceLinkId,
    serviceAccountId: account.id, role: account.role, passkeySessionEpoch: value.sessionEpoch, authMethod: 'passkey', rollingSessionVersion: ROLLING_SESSION_VERSION,
    sessionId: crypto.randomUUID(), contextVersion: 1, startedAt: new Date().toISOString(), sessionVersion: sessionVersion(env, account), expiresAt: Math.floor(Date.now() / 1000) + sessionPolicyForAuthMethod(env, 'passkey').ttlSeconds };
  if (!(await serviceRollingSession(env, SERVICE, session, 'register')).valid) throw new HttpError(503, 'セッションを開始できませんでした。');
  await audit(env, request, session, 'passkey_login_success');
  return json(await sessionResponse(env, session), 200, { 'Set-Cookie': cookie(await signSession(session, env), url, env) });
}

async function sessionResponse(env, session) {
  const account = await accountRecord(env, session.serviceAccountId);
  const config = await env.DB.prepare('SELECT key_id,revision FROM workout_state WHERE account_id=?').bind(session.serviceAccountId).first();
  return { displayName: account.display_name, expiresAt: session.expiresAt, sessionContext: session.sessionId,
    identityId: session.identityId, credentialId: session.credentialId, linkId: session.serviceLinkId, accountId: session.serviceAccountId,
    epoch: session.passkeySessionEpoch, version: session.sessionVersion, keyId: config?.key_id ?? null, revision: config?.revision ?? 0 };
}
async function requireSession(request, env) {
  const raw = (request.headers.get('Cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  let session = null;
  try {
    const [payload, signature, extra] = (raw || '').split('.');
    if (payload && signature && !extra && await verifySignature(payload, signature, env.SESSION_SECRET)) session = JSON.parse(new TextDecoder().decode(fromBase64(payload)));
  } catch { /* Invalid cookies never authorize. */ }
  const account = session ? await accountRecord(env,session.serviceAccountId) : null;
  if (!account || !enabled(env) || session.service !== SERVICE || session.authMethod !== 'passkey' || session.role !== account.role
    || account.id !== 'owner' || session.identityId !== 'primary-admin' || session.sessionVersion !== sessionVersion(env, account)
    || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Math.floor(Date.now() / 1000)
    || session.contextVersion !== 1 || session.rollingSessionVersion !== ROLLING_SESSION_VERSION || !(await serviceRollingSession(env, SERVICE, session, 'read')).valid) throw new HttpError(401, 'パスキーでログインしてください。');
  return session;
}
async function audit(env, request, session, eventType) {
  await recordSecurityAudit(env, request, { service: SERVICE, eventType, outcome: 'success', identityId: session.identityId,
    serviceLinkId: session.serviceLinkId, serviceAccountId: session.serviceAccountId, role: session.role, authMethod: 'passkey',
    sessionId: session.sessionId, credentialId: session.credentialId, expiresAt: session.expiresAt, startedAt: session.startedAt,
    sessionVersion: session.sessionVersion, passkeySessionEpoch: session.passkeySessionEpoch });
}
function cookie(token, url, env) { return sessionCookieValue(COOKIE, token, BASE, sessionPolicyForAuthMethod(env, 'passkey'), url.protocol === 'https:'); }
async function signingKey(secret) { return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']); }
async function signSession(payload, env) {
  if (!isValidSessionSecret(env.SESSION_SECRET)) throw new HttpError(503, '認証設定を確認してください。');
  const encoded = toBase64(encoder.encode(JSON.stringify(payload)));
  return `${encoded}.${toBase64(new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env.SESSION_SECRET), encoder.encode(encoded))))}`;
}
async function verifySignature(payload, signature, secret) { return crypto.subtle.verify('HMAC', await signingKey(secret), fromBase64(signature), encoder.encode(payload)); }
function toBase64(bytes) { return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function fromBase64(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw new Error('invalid');
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')), c => c.charCodeAt(0));
}
function mutationGuard(request, url) {
  if (request.headers.get('Origin') !== url.origin || !/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) throw new HttpError(403, '操作元を確認できません。');
}
function secure(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff'); headers.set('X-Frame-Options', 'DENY'); headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  // Shared generated LINE guard uses an exact hash added by the common helper.
  headers.set('Content-Security-Policy', `default-src 'self'; script-src 'self' ${LINE_BROWSER_SCRIPT_CSP}; style-src 'self' 'unsafe-inline' ${LINE_BROWSER_STYLE_CSP}; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  return new Response(response.body, { status: response.status, headers });
}
