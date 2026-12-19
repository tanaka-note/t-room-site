import { WorkerEntrypoint } from 'cloudflare:workers';
import { serviceRollingSession, ROLLING_SESSION_VERSION } from '../../assets/passkey-rolling.mjs';
import { sessionCookieValue, sessionPolicyForAuthMethod } from '../../assets/session-policy.mjs';
import { recordSecurityAudit } from '../../assets/security-audit-worker.js';
import { HttpError, json, readJson } from './http.js';

export const BASE = '/study-log', SERVICE = 'study-log';
const COOKIE = 'troom_study_log_session', OWNER = 'owner', IDENTITY = 'primary-admin';
const encoder = new TextEncoder();
const sessionVersion = (env, account) => `${env.SESSION_VERSION || '1'}:${account.session_version}`;
const enabled = env => String(env.PASSKEY_ENABLED) === 'true';
const accountRecord = (env, id) => id === OWNER
  ? env.DB.prepare('SELECT id, display_name, role, session_version FROM study_log_accounts WHERE id=? AND is_active=1').bind(id).first()
  : null;

export class SecurityIntegration extends WorkerEntrypoint {
  async getSessionRuntimeState(input) {
    const account = await accountRecord(this.env, input?.serviceAccountId);
    return account ? { sessionVersion: sessionVersion(this.env, account), passkeyEnabled: enabled(this.env) } : null;
  }
  async listLinkTargets() {
    return { service: SERVICE, displayName: '学習記録', targets: [] };
  }
  async describeAccount(input) {
    const account = input?.rootFolderId == null ? await accountRecord(this.env, input?.accountId) : null;
    return account ? { valid: true, accountId: account.id, displayLabel: account.display_name, role: account.role,
      roleLabel: 'オーナー', privileged: true, exclusive: true, shared: false, rootFolderId: null } : { valid: false };
  }
}

export async function handoff(request, env, url) {
  if (!enabled(env) || !env.SECURITY) throw new HttpError(503, '認証の準備ができていません。');
  const body = await readJson(request);
  const token = typeof body.handoffToken === 'string' && /^[A-Za-z0-9_-]{20,200}$/.test(body.handoffToken) ? body.handoffToken : '';
  const value = token ? await env.SECURITY.redeemHandoff(token, SERVICE) : null;
  const account = value ? await accountRecord(env, value.serviceAccountId) : null;
  if (!account || value.identityId !== IDENTITY || value.cloudRootFolderId != null) {
    await recordSecurityAudit(env, request, { service: SERVICE, eventType: 'passkey_authentication_failure', outcome: 'failure', authMethod: 'passkey' });
    throw new HttpError(401, '利用できるパスキーを確認できませんでした。');
  }
  const session = { service: SERVICE, identityId: value.identityId, credentialId: value.credentialId, serviceLinkId: value.serviceLinkId,
    serviceAccountId: account.id, role: account.role, passkeySessionEpoch: value.sessionEpoch, authMethod: 'passkey',
    rollingSessionVersion: ROLLING_SESSION_VERSION, sessionId: crypto.randomUUID(), startedAt: new Date().toISOString(),
    sessionVersion: sessionVersion(env, account), expiresAt: Math.floor(Date.now() / 1000) + sessionPolicyForAuthMethod(env, 'passkey').ttlSeconds };
  if (!(await serviceRollingSession(env, SERVICE, session, 'register')).valid) throw new HttpError(503, 'セッションを開始できませんでした。');
  await audit(env, request, session, 'passkey_login_success');
  return json(sessionView(session, account), 200, { 'Set-Cookie': await signedCookie(session, url, env) });
}

export function sessionView(session, account) {
  return { displayName: account.display_name, expiresAt: session.expiresAt, sessionContext: session.sessionId };
}

export async function requireSession(request, env) {
  const raw = (request.headers.get('Cookie') || '').split(';').map(s => s.trim()).find(s => s.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  let session;
  try {
    const [data, signature, extra] = (raw || '').split('.');
    if (data && signature && !extra && await crypto.subtle.verify('HMAC', await signingKey(env.SESSION_SECRET), decode64(signature), encoder.encode(data))) {
      session = JSON.parse(new TextDecoder().decode(decode64(data)));
    }
  } catch { /* Malformed or invalid cookies stay unauthenticated. */ }
  const account = session ? await accountRecord(env, session.serviceAccountId) : null;
  if (!account || !enabled(env) || session.service !== SERVICE || session.authMethod !== 'passkey' || session.role !== account.role
    || session.identityId !== IDENTITY || session.sessionVersion !== sessionVersion(env, account)
    || !Number.isSafeInteger(session.expiresAt) || session.expiresAt <= Math.floor(Date.now() / 1000)
    || session.rollingSessionVersion !== ROLLING_SESSION_VERSION || !(await serviceRollingSession(env, SERVICE, session, 'read')).valid) {
    throw new HttpError(401, 'パスキーでログインしてください。');
  }
  return { session, account };
}

export async function logout(request, env, url, session) {
  if (!(await serviceRollingSession(env, SERVICE, session, 'end')).valid) throw new HttpError(503, 'ログアウトを完了できませんでした。');
  await audit(env, request, session, 'logout');
  const expired = `${COOKIE}=; Path=${BASE}; Max-Age=0; HttpOnly; SameSite=Strict${url.protocol === 'https:' ? '; Secure' : ''}`;
  return json({ ok: true }, 200, { 'Set-Cookie': expired });
}

async function audit(env, request, session, eventType) {
  await recordSecurityAudit(env, request, { service: SERVICE, eventType, outcome: 'success', identityId: session.identityId,
    serviceLinkId: session.serviceLinkId, serviceAccountId: session.serviceAccountId, role: session.role, authMethod: 'passkey',
    sessionId: session.sessionId, credentialId: session.credentialId, expiresAt: session.expiresAt, startedAt: session.startedAt,
    sessionVersion: session.sessionVersion, passkeySessionEpoch: session.passkeySessionEpoch });
}

async function signingKey(secret) {
  return crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
const encode64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
function decode64(value) {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) throw new Error('Invalid encoding');
  return Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')), c => c.charCodeAt(0));
}

export async function signedCookie(session, url, env) {
  const encoded = encode64(encoder.encode(JSON.stringify(session)));
  const signature = await crypto.subtle.sign('HMAC', await signingKey(env.SESSION_SECRET), encoder.encode(encoded));
  const token = `${encoded}.${encode64(new Uint8Array(signature))}`;
  return sessionCookieValue(COOKIE, token, BASE, sessionPolicyForAuthMethod(env, 'passkey'), url.protocol === 'https:');
}
