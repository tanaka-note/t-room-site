import { prepareKeys } from './record-crypto.mjs';
import { cache, createStore, keyBinding, keyCacheId, checkpointCacheId, validKeys } from './store.mjs';
import { $ } from './workout-dom.mjs';
import { createWorkoutEditor } from './workout-editor.mjs';
import { createWorkoutPicker } from './workout-picker.mjs';
import { createWorkoutViews } from './workout-views.mjs';

const navigation = globalThis.TroomDialogNavigation.create({ key: 'workoutDialog' });
const channel = globalThis.BroadcastChannel ? new BroadcastChannel('troom-workout-session') : null;
let session, store, deviceKeys, ready = false, generation = 0, busy = false, activity = Date.now();
let syncing, expiryTimer;

function tell(message = '') {
  $('app-status').hidden = !message;
  $('app-status').textContent = message;
}
function check(current) {
  if (current !== generation) throw new DOMException('セッションが変わりました。', 'AbortError');
}
function setBusy(value) {
  busy = value;
  $('login').disabled = value;
  for (const id of ['save-day', 'logout', 'sync']) $(id).disabled = value || (!ready && id === 'save-day');
  for (const id of ['record-today', 'edit-home-day', 'add-exercise']) {
    const control = $(id);
    control.disabled = !ready;
    if (value && ready) control.setAttribute('aria-disabled', 'true');
    else control.removeAttribute('aria-disabled');
  }
  if (!value) document.dispatchEvent(new Event('troom:auto-update-ready'));
}
function clear(message) {
  const old = session;
  generation++;
  clearTimeout(expiryTimer);
  session = store = deviceKeys = null;
  syncing = null;
  ready = false;
  navigation.reset();
  editor.reset();
  views.reset();
  $('display-name').textContent = '';
  $('app').hidden = true;
  $('login-view').hidden = false;
  $('login-status').textContent = '';
  $('login-error').textContent = message || '';
  setBusy(false);
  if (old) void cache('delete', keyCacheId(old));
}

for (const event of ['pointerdown', 'keydown', 'touchstart', 'wheel']) {
  addEventListener(event, input => { if (input.isTrusted && !document.hidden) activity = Date.now(); }, { passive: true });
}
if (channel) channel.onmessage = () => { if (session) clear('ログイン状態が変わりました。パスキーでログインしてください。'); };
async function api(path, body, foreground = true) {
  const current = generation, context = session?.sessionContext;
  const headers = {};
  if (context && path !== '/passkey/handoff') headers['X-Workout-Session'] = context;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (foreground && !document.hidden && Date.now() - activity < 60000) headers['X-Troom-Activity'] = 'foreground';
  let response;
  try {
    response = await fetch('./api' + path, { method: body === undefined ? 'GET' : 'POST', headers,
      cache: 'no-store', credentials: 'same-origin', body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    check(current);
    throw Object.assign(new Error('通信できませんでした。もう一度お試しください。'), { temporary: true });
  }
  const value = await response.json().catch(() => ({}));
  check(current);
  if (response.status === 401 && context && path !== '/passkey/handoff') {
    clear('ログインの有効期限が切れました。パスキーでログインしてください。');
  }
  if (!response.ok) throw Object.assign(new Error(value.error || '処理を完了できませんでした。'), { status: response.status, code: value.code });
  const expiresAt = Number(response.headers.get('X-Troom-Session-Expires'));
  if (session && expiresAt > session.expiresAt) {
    session.expiresAt = expiresAt;
    watchExpiry();
    if (deviceKeys) void cache('put', keyCacheId(session), { binding: keyBinding(session), keys: deviceKeys, expiresAt });
  }
  return value;
}

async function sync(foreground = false) {
  if (!store) return;
  const current = generation;
  syncing ??= (async () => {
    $('sync-row').hidden = true;
    if (!ready) tell('記録を安全に読み込んでいます…');
    try {
      await store.sync(foreground);
      check(current);
      ready = true;
      tell();
      views.refresh();
    } catch (error) {
      if (current !== generation) return;
      tell(error.message);
      $('sync-row').hidden = false;
    } finally {
      if (current === generation) {
        syncing = null;
        setBusy(busy);
      }
    }
  })();
  await syncing;
}

function watchExpiry() {
  clearTimeout(expiryTimer);
  if (!session) return;
  expiryTimer = setTimeout(() => clear("ログインの有効期限が切れました。パスキーでログインしてください。"),
    Math.max(0, session.expiresAt * 1000 - Date.now()));
}

function showApp(keys) {
  deviceKeys = keys;
  watchExpiry();
  const current = generation;
  store = createStore(api, session, keys, () => check(current));
  $('display-name').textContent = session.displayName;
  $('login-view').hidden = true;
  $('app').hidden = false;
  views.show('home');
  return sync(true);
}
async function unlockApi(path, body) {
  try { return await api(path, body, false); }
  catch (error) {
    if (!error.temporary && error.status !== 503) throw error;
    return api(path, body, false);
  }
}

$('login').onclick = async () => {
  if (busy) return;
  const current = generation;
  let auth;
  setBusy(true);
  $('login-error').textContent = '';
  $('login-status').textContent = 'パスキーを確認しています…';
  try {
    auth = await globalThis.TRoomPasskeys.authenticate('workout');
    check(current);
    if (!auth.prfOutput) throw new Error('この環境ではパスキーで暗号鍵を開けません。対応するブラウザでお試しください。');
    session = await api('/passkey/handoff', { handoffToken: auth.handoff.handoffToken }, false);
    channel?.postMessage('session-changed');
    $('login-status').textContent = '暗号鍵を準備しています…';
    const { keys, keyId } = await prepareKeys(unlockApi, session, auth.prfOutput, () => check(current), async () => {
      const known = await cache('get', checkpointCacheId(session));
      check(current);
      if (known || session.keyId) throw new Error('以前使った暗号鍵を確認できません。新しい鍵の作成を停止しました。');
    });
    check(current);
    session.keyId = keyId;
    await cache('put', keyCacheId(session), { binding: keyBinding(session), keys, expiresAt: session.expiresAt });
    check(current);
    await showApp(keys);
  } catch (error) {
    if (current === generation) {
      if (session) await api('/logout', {}, false).catch(() => {});
      if (current === generation) clear(error.message);
    }
  } finally {
    auth?.prfOutput?.fill(0);
    if (current === generation) setBusy(false);
  }
};

async function resume() {
  const current = generation;
  setBusy(true);
  $('login-status').textContent = 'ログイン状態を確認しています…';
  void cache('prune-keys');
  try {
    const state = await api('/session', undefined, false);
    const cached = await cache('get', keyCacheId(state));
    check(current);
    if (cached?.binding === keyBinding(state) && validKeys(cached.keys)) {
      session = state;
      await showApp(cached.keys);
    } else if (cached) {
      await cache('delete', keyCacheId(state));
    }
  } catch (error) {
    if (current === generation && error.status !== 401) $('login-error').textContent = error.message;
  } finally {
    if (current === generation) {
      $('login-status').textContent = '';
      setBusy(false);
    }
  }
}

$('logout').onclick = async () => {
  if (busy) return;
  const current = generation;
  setBusy(true);
  try {
    await api('/logout', {}, false);
    check(current);
    clear();
    channel?.postMessage('logout');
  } catch (error) {
    if (current === generation) tell(error.message);
  } finally { if (current === generation) setBusy(false); }
};
$('sync').onclick = () => sync(true);
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !session || busy || editor.hasUnsavedChanges() || !store) return;
  if (session.expiresAt <= Date.now() / 1000) clear('ログインの有効期限が切れました。');
  else void sync();
});
document.addEventListener('troom:before-auto-update', event => {
  if (busy || syncing || editor.hasUnsavedChanges() || document.querySelector('dialog[open]')) event.preventDefault();
});

async function runEdit(action, reportError = tell) {
  if (busy || !ready) return;
  const current = generation;
  setBusy(true);
  try {
    await action(store, () => check(current));
  } catch (error) {
    if (current === generation) reportError(error.message);
  } finally {
    if (current === generation) setBusy(false);
  }
}

const getStore = () => ready ? store : null;
const picker = createWorkoutPicker(navigation, () => busy);
const editor = createWorkoutEditor({
  navigation, picker, getStore, isBusy: () => busy, runEdit, refresh: () => views.refresh(),
  onDaySaved: date => views.showSavedDay(date), tell
});
const views = createWorkoutViews({
  picker, getStore, openDay: editor.openDay, openExercise: editor.openExercise, retryRecords: () => sync(true)
});

void resume();
