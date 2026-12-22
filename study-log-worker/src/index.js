import { WorkerEntrypoint } from 'cloudflare:workers';
import { requireSessionSecret } from '../../assets/session-secret.mjs';
import { lineBrowserResponse } from '../../assets/line-browser-worker.mjs';
import { LINE_BROWSER_SCRIPT_CSP, LINE_BROWSER_STYLE_CSP } from '../../assets/line-browser-csp.mjs';
import { renewServiceSession } from '../../assets/passkey-rolling.mjs';
import { BASE, SERVICE, SecurityIntegration, requireSession, handoff, logout, sessionView, signedCookie } from './session.js';
import { HttpError, json } from './http.js';
import { notebookApi } from './notebooks.js';
import { recordsApi } from './records.js';
import { imagesApi, matchImagePath } from './images.js';
import { APP_BUILD_ID as BUILD } from '../public/build.js';

export { SecurityIntegration };

export default class StudyLogWorker extends WorkerEntrypoint {
  async fetch(request) {
    try {
      const url = new URL(request.url);
      if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) throw new HttpError(403, 'HTTPSでアクセスしてください。');
      if (url.pathname === BASE) return Response.redirect(`${url.origin}${BASE}/`, 308);
      if (!url.pathname.startsWith(BASE + '/')) throw new HttpError(404, 'ページが見つかりません。');
      const path = url.pathname.slice(BASE.length);
      const blocked = lineBrowserResponse(request);
      if (blocked) return secure(blocked);
      return secure(await route(request, this.env, url, path));
    } catch (error) {
      return secure(error instanceof HttpError
        ? json({ error: error.message, code: error.code }, error.status)
        : json({ error: '処理を完了できませんでした。時間を置いて再試行してください。' }, 503));
    }
  }
}

async function route(request, env, url, path) {
  if (!path.startsWith('/api/')) return assetResponse(request, env, url, path);
  if (path === '/api/app-version' && request.method === 'GET') return json({ build: BUILD });
  if (path === '/api/deployment-status' && request.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT name FROM d1_migrations ORDER BY id').all();
    return json({ migrations: results.map(row => row.name) });
  }
  requireSessionSecret(env.SESSION_SECRET, HttpError);
  const imagePath = matchImagePath(path);
  const imageUpload = request.method === 'PUT' && imagePath?.image;
  if (request.method !== 'GET' && (request.headers.get('Origin') !== url.origin
    || (!imageUpload && !/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')))) {
    throw new HttpError(403, '操作元を確認できません。');
  }
  if (path === '/api/passkey/handoff' && request.method === 'POST') return handoff(request, env, url);

  const { session } = await requireSession(request, env);
  const context = request.headers.get('X-Study-Log-Session');
  if ((path !== '/api/session' || context !== null) && context !== session.sessionId) {
    throw new HttpError(401, 'ログイン状態が変わりました。パスキーでログインしてください。');
  }
  if (path === '/api/session' && request.method === 'GET') return json(sessionView(session));
  if (path === '/api/logout' && request.method === 'POST') return logout(request, env, url, session);

  if (path.startsWith('/api/records') && request.method !== 'GET') throw new HttpError(410, '旧版の入力を終了しました。画面を更新してください。');
  const response = await (imagePath ? imagesApi(request, env, imagePath)
    : path.startsWith('/api/notebooks') ? notebookApi(request, env.DB, path)
      : recordsApi(request, env, path.replace(/^\/api\/notebook-time(?=\/|$)/, '/api/records')));
  return renewServiceSession(request, response, env, SERVICE, path, session,
    expiresAt => signedCookie({ ...session, expiresAt }, url, env));
}

async function assetResponse(request, env, url, path) {
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, 'この操作は利用できません。');
  if (path !== '/' && path !== '/index.html' && !/^\/(?:study-log|notebook(?:-[a-z-]+)?|domain|build|tlain-login|passkey-client|dialog-navigation|date-wheel|troom-date-picker|selection-wheel|study-images|study-photo-viewer|diary-photo-viewer|sw)\.(?:m?js|css)$/.test(path)) {
    throw new HttpError(404, 'ページが見つかりません。');
  }
  const response = await env.ASSETS.fetch(new Request(new URL(path === '/index.html' ? '/' : path, url.origin), request));
  const headers = new Headers(response.headers);
  const immutable = response.ok && path !== '/sw.js' && url.searchParams.get('v') === BUILD && /\.(?:m?js|css)$/.test(path);
  headers.set('Cache-Control', immutable ? 'public, max-age=31536000, immutable' : 'no-store');
  return new Response(response.body, { status: response.status, headers });
}

function secure(response) {
  const headers = new Headers(response.headers);
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('X-Frame-Options', 'DENY');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
  headers.set('Content-Security-Policy', `default-src 'self'; script-src 'self' ${LINE_BROWSER_SCRIPT_CSP}; style-src 'self' 'unsafe-inline' ${LINE_BROWSER_STYLE_CSP}; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`);
  return new Response(response.body, { status: response.status, headers });
}
