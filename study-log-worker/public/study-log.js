import { createNotebook } from './notebook-browser.mjs';

const $ = id => document.getElementById(id);
const navigation = globalThis.TroomDialogNavigation.create({ key: 'studyLogDialog' });
const channel = globalThis.BroadcastChannel ? new BroadcastChannel('troom-study-log-session') : null;
let session, generation = 0, busy = false, expiryTimer, activity = Date.now();

function setBusy(value) {
  busy = value;
  $('login').disabled = $('logout').disabled = value;
  if (!value) document.dispatchEvent(new Event('troom:auto-update-ready'));
}

function reset(message = '') {
  generation++;
  session = null;
  clearTimeout(expiryTimer);
  navigation.reset();
  notebook.reset();
  $('app').hidden = true;
  $('login-view').hidden = false;
  $('login-status').textContent = '';
  $('login-error').textContent = message;
  setBusy(false);
}

function watchExpiry() {
  clearTimeout(expiryTimer);
  if (session) expiryTimer = setTimeout(() => reset('ログインの有効期限が切れました。パスキーでログインしてください。'),
    Math.max(0, session.expiresAt * 1000 - Date.now()));
}

async function api(path, body, { signal, foreground = true, headers: extraHeaders, blob = false } = {}) {
  const current = generation, context = session?.sessionContext;
  const raw = body instanceof Blob;
  const headers = { ...extraHeaders };
  if (context && path !== '/passkey/handoff') headers['X-Study-Log-Session'] = context;
  if (body !== undefined) headers['Content-Type'] = raw ? body.type : 'application/json';
  if (foreground && !document.hidden && Date.now() - activity < 60000) headers['X-Troom-Activity'] = 'foreground';
  let response;
  try {
    response = await fetch('./api' + path, { method: body === undefined ? 'GET' : raw ? 'PUT' : 'POST', headers, signal,
      cache: 'no-store', credentials: 'same-origin', body: raw || body === undefined ? body : JSON.stringify(body) });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('通信できませんでした。もう一度お試しください。');
  }
  const value = blob && response.ok ? await response.blob() : await response.json().catch(() => ({}));
  if (current !== generation || signal?.aborted) throw new DOMException('ログイン状態が変わりました。', 'AbortError');
  if (response.status === 401 && context) reset('ログイン状態が変わりました。パスキーでログインしてください。');
  if (!response.ok) throw Object.assign(new Error(value.error || '処理を完了できませんでした。'), { status: response.status });
  const expiresAt = Number(response.headers.get('X-Troom-Session-Expires'));
  if (session && expiresAt > session.expiresAt) {
    session.expiresAt = expiresAt;
    watchExpiry();
  }
  return value;
}

const notebook = createNotebook(navigation, api);

function showApp(state) {
  session = state;
  watchExpiry();
  $('login-view').hidden = true;
  $('app').hidden = false;
  void notebook.open();
}

$('login').onclick = async () => {
  if (busy) return;
  const current = generation;
  setBusy(true);
  $('login-error').textContent = '';
  $('login-status').textContent = 'パスキーを確認しています…';
  try {
    const auth = await globalThis.TRoomPasskeys.authenticate('study-log');
    if (current !== generation) return;
    const state = await api('/passkey/handoff', { handoffToken: auth.handoff.handoffToken }, { foreground: false });
    channel?.postMessage('session-changed');
    showApp(state);
  } catch (error) {
    if (current === generation) $('login-error').textContent = error.message;
  } finally {
    if (current === generation) {
      $('login-status').textContent = '';
      setBusy(false);
    }
  }
};

async function resume() {
  setBusy(true);
  $('login-status').textContent = 'ログイン状態を確認しています…';
  try {
    showApp(await api('/session', undefined, { foreground: false }));
  } catch (error) {
    if (error.status !== 401) $('login-error').textContent = error.message;
  } finally {
    $('login-status').textContent = '';
    setBusy(false);
  }
}

$('logout').onclick = async () => {
  if (busy || notebook.pending()) {
    $('announcement').textContent = 'ノートの保存が完了してからログアウトしてください。';
    return;
  }
  setBusy(true);
  try {
    await api('/logout', {}, { foreground: false });
    reset();
    channel?.postMessage('logout');
  } catch (error) {
    $('announcement').textContent = error.message;
  } finally {
    setBusy(false);
  }
};
for (const type of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
  addEventListener(type, event => { if (event.isTrusted && !document.hidden) activity = Date.now(); }, { passive: true });
}
if (channel) channel.onmessage = () => { if (session) reset('ログイン状態が変わりました。パスキーでログインしてください。'); };
document.addEventListener('troom:before-auto-update', event => {
  if (busy || notebook.pending() || document.querySelector('dialog[open]')) event.preventDefault();
});
document.addEventListener('close', () => document.dispatchEvent(new Event('troom:auto-update-ready')), true);

addEventListener('beforeunload', event => { if (notebook.pending()) event.preventDefault(); });
void resume();
