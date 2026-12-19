import { PARTS, today, dateValid, limits, kg, partNames, history, previous, statistics } from './domain.mjs';
import { prepareKeys } from './record-crypto.mjs';
import { cache, createStore, keyBinding, keyCacheId, checkpointCacheId, validKeys } from './store.mjs';

const $ = id => document.getElementById(id);
const navigation = globalThis.TroomDialogNavigation.create({ key: 'workoutDialog' });
const channel = globalThis.BroadcastChannel ? new BroadcastChannel('troom-workout-session') : null;
const parts = Object.entries(PARTS);
const week = ['日', '月', '火', '水', '木', '金', '土'];
const fmt = new Intl.NumberFormat('ja-JP');
let session, store, deviceKeys, ready = false, generation = 0, busy = false, activity = Date.now();
let view = 'home', pageSize = 30, draft, exerciseDraft, wheel, confirmation, syncing, expiryTimer;
let dirty = false, exerciseDirty = false, conflictDay = null;

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content != null) element.textContent = content;
  if (className) element.className = className;
  return element;
}
function button(label, action, className) {
  const element = node('button', label, className);
  element.type = 'button';
  element.onclick = action;
  return element;
}
function options(select, items, empty) {
  const current = select.value;
  select.replaceChildren(...(empty === undefined ? [] : [new Option(empty, '')]), ...items.map(([value, label]) => new Option(label, value)));
  if ([...select.options].some(option => option.value === current)) select.value = current;
}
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
  for (const id of ['save-day', 'logout', 'record-today', 'add-exercise', 'sync']) $(id).disabled = value || (!ready && !['logout', 'sync'].includes(id));
  if (!value) document.dispatchEvent(new Event('troom:auto-update-ready'));
}
function clear(message) {
  const old = session;
  generation++;
  clearTimeout(expiryTimer);
  session = store = deviceKeys = null;
  syncing = null;
  draft = exerciseDraft = wheel = confirmation = conflictDay = null;
  ready = dirty = exerciseDirty = false;
  navigation.reset();
  for (const id of ['home-calendar', 'history-list', 'exercise-list', 'day-lines', 'day-saved-lines', 'stats-totals', 'graphs', 'stat-breakdown', 'stat-intervals']) $(id).replaceChildren();
  $('exercise-form').reset();
  for (const id of ['history-exercise', 'day-exercise', 'graph-exercise']) $(id).replaceChildren();
  $('display-name').textContent = '';
  $('month-count').textContent = $('all-count').textContent = '—';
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
      refresh();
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
  showView('home');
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
  if (document.hidden || !session || busy || dirty || exerciseDirty || !store) return;
  if (session.expiresAt <= Date.now() / 1000) clear('ログインの有効期限が切れました。');
  else void sync();
});
document.addEventListener('troom:before-auto-update', event => {
  if (busy || syncing || dirty || exerciseDirty || document.querySelector('dialog[open]')) event.preventDefault();
});

function showView(target) {
  view = target;
  for (const tab of $('tabs').querySelectorAll('[data-view]')) {
    const active = tab.dataset.view === view;
    $(tab.dataset.view).hidden = !active;
    if (active) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current');
  }
  if (ready) refresh();
}
for (const tab of $('tabs').querySelectorAll('[data-view]')) tab.onclick = () => showView(tab.dataset.view);
function names(ids) { return ids.map(id => store.exercises.get(id)?.name ?? '種目').join('、'); }
function exerciseOptions() {
  return [...store.exercises.values()].sort((a, b) => a.name.localeCompare(b.name, 'ja'));
}
function refresh() {
  if (!ready) return;
  const items = exerciseOptions().map(item => [item.id, item.name]);
  options($('history-exercise'), items, 'すべて');
  options($('graph-exercise'), items, '種目を選ぶ');
  const years = [...new Set([today().slice(0, 4), ...[...store.days.keys()].map(day => day.slice(0, 4))])].sort().reverse();
  options($('stat-year'), years.map(year => [year, year + '年']));
  if (view === 'home') renderHome();
  if (view === 'history') renderHistory();
  if (view === 'stats') renderStats();
  if (view === 'exercises') renderExercises();
}
function renderHome() {
  const date = today(), month = date.slice(0, 7), start = new Date(month + '-01T00:00:00Z');
  const days = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
  $('month-count').textContent = fmt.format(history(store.days, '', '', month).length) + '日';
  $('all-count').textContent = fmt.format(store.days.size) + '日';
  const calendar = $('home-calendar');
  calendar.replaceChildren(...week.map(value => node('span', value, 'weekday')));
  for (let blank = 0; blank < start.getUTCDay(); blank++) calendar.append(node('span'));
  for (let day = 1; day <= days; day++) {
    const id = month + '-' + String(day).padStart(2, '0'), entry = store.days.get(id);
    if (!entry && id !== date) { calendar.append(node('span', day)); continue; }
    const cell = button(String(day), () => openDay(id), id === date ? 'today' : '');
    cell.setAttribute('aria-label', id + (entry ? ' ' + names(entry.exercises.map(item => item.id)) : ' 今日'));
    if (entry) cell.dataset.recorded = '';
    calendar.append(cell);
  }
}
function renderHistory() {
  const days = history(store.days, $('history-exercise').value, $('history-part').value);
  const elements = days.slice(0, pageSize).map(day => {
    const item = button(day.id, () => openDay(day.id));
    item.append(node('span', names(day.exercises.map(entry => entry.id)), 'minor'));
    return item;
  });
  $('history-list').replaceChildren(...(elements.length ? elements : [node('p', '該当する記録がありません。')]));
  $('more-history').hidden = days.length <= pageSize;
}
$('more-history').onclick = () => { pageSize += 30; renderHistory(); };
for (const id of ['history-exercise', 'history-part']) $(id).onchange = () => { pageSize = 30; renderHistory(); };
options($('history-part'), parts, 'すべて');
options($('day-part'), parts, 'すべて');

function measure(label, value) {
  const total = node('div', null, 'total');
  total.append(node('span', label), node('strong', value));
  return total;
}
function renderStats() {
  const period = $('period').value;
  $('month-field').hidden = period !== 'month';
  $('year-field').hidden = period !== 'year';
  const data = statistics(store.days, period === 'month' ? $('stat-month').value : period === 'year' ? $('stat-year').value : '');
  $('stats-totals').replaceChildren(measure('実施日数', fmt.format(data.count) + '日'), measure('セット数', fmt.format(data.sets)), measure('合計回数', fmt.format(data.reps)));
  $('stat-intervals').replaceChildren(...(period === 'month' ? [] : [...data.intervals].sort().map(([name, count]) => node('span', name + '　' + count + '日'))));
  const exercise = node('section'), byPart = node('section');
  exercise.append(node('h3', '種目別'), ...[...data.exercises].map(([id, total]) => node('p',
    names([id]) + '　' + total.days + '日 · ' + total.sets + 'セット · ' + total.reps + '回')));
  byPart.append(node('h3', '部位別'), ...parts.filter(([part]) => data.parts.has(part)).map(([part, name]) => node('p', name + '　' + data.parts.get(part) + '日')));
  $('stat-breakdown').replaceChildren(exercise, byPart);
  const chosen = $('graph-exercise').value;
  $('graphs').hidden = !chosen;
  if (!chosen) { $('graphs').replaceChildren(); return; }
  const points = [...(data.exercises.get(chosen)?.points ?? [])].sort((a, b) => a.date.localeCompare(b.date));
  $('graphs').replaceChildren(chart('日別の最高重量', points.filter(point => point.weight !== null), 'weight'), chart('日別の合計回数', points, 'reps'));
}
$('stat-month').value = today().slice(0, 7);
for (const id of ['period', 'stat-month', 'stat-year', 'graph-exercise']) $(id).onchange = renderStats;

function chart(title, points, key) {
  const figure = node('figure'), heading = node('h3', title), caption = node('figcaption');
  figure.append(heading);
  if (!points.length) { figure.append(node('p', 'この期間の記録がありません。')); return figure; }
  const canvas = node('canvas', '矢印キーで値を確認できます。', 'chart');
  canvas.width = 800;
  canvas.height = 180;
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', title + '。左右の矢印キーで日付を選択');
  caption.setAttribute('aria-live', 'polite');
  const maximum = Math.max(...points.map(point => point[key])), offset = 16;
  const ticks = points.map(point => Date.parse(point.date));
  const width = canvas.width - 2 * offset, duration = ticks.at(-1) - ticks[0];
  const x = index => duration ? offset + width * (ticks[index] - ticks[0]) / duration : canvas.width / 2;
  const y = index => 156 - 132 * points[index][key] / maximum;
  let selected = points.length - 1;
  function draw() {
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#aab7af'; ctx.beginPath(); ctx.moveTo(offset, 156); ctx.lineTo(canvas.width - offset, 156); ctx.stroke();
    for (let i = 0; i < points.length; i++) {
      ctx.fillStyle = selected === i ? '#243b2d' : '#739381';
      if (key === 'weight') { ctx.beginPath(); ctx.arc(x(i), y(i), selected === i ? 6 : 3, 0, 2 * Math.PI); ctx.fill(); }
      else ctx.fillRect(x(i) - 3, y(i), 6, 156 - y(i));
    }
    const item = points[selected];
    caption.textContent = item.date + '　' + (key === 'weight' ? kg(item.weight) + ' kg・' + item.weightReps + '回' : item.reps + '回');
  }
  canvas.onkeydown = event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Home') selected = 0;
    else if (event.key === 'End') selected = points.length - 1;
    else selected = Math.min(points.length - 1, Math.max(0, selected + (event.key === 'ArrowRight' ? 1 : -1)));
    draw();
  };
  canvas.onclick = event => {
    const rect = canvas.getBoundingClientRect(), point = (event.clientX - rect.left) / rect.width * canvas.width;
    selected = points.reduce((best, _, index) => Math.abs(x(index) - point) < Math.abs(x(best) - point) ? index : best, 0);
    draw();
  };
  figure.append(canvas, caption);
  draw();
  return figure;
}

function renderExercises() {
  const list = exerciseOptions().map(exercise => {
    const item = button(exercise.name, () => openExercise(exercise));
    const last = previous(store.days, exercise.id, today()).last;
    item.append(node('span', partNames(exercise.parts) + (last ? '　最終 ' + last : '') + (exercise.archived ? '　アーカイブ済み' : ''), 'minor'));
    return item;
  });
  $('exercise-list').replaceChildren(...(list.length ? list : [node('p', '種目を登録してから、筋トレを記録できます。')]));
}
function ask(message, action, label) {
  confirmation = action;
  $('confirm-message').textContent = message;
  $('confirm-action').textContent = label;
  navigation.open('confirm-dialog');
}
function guard(id, changed) {
  if (busy) return false;
  if (!changed) return true;
  ask('入力した内容を破棄しますか？', () => navigation.close(id, { force: true }), '破棄する');
  return false;
}
navigation.register('confirm-dialog', { onClose: () => { confirmation = null; } });
$('confirm-action').onclick = async () => {
  const action = confirmation;
  if (await navigation.close('confirm-dialog')) action?.();
};
navigation.register('day-dialog', { blocked: () => busy, guard: () => guard('day-dialog', dirty),
  onClose: () => { draft = conflictDay = null; dirty = false; $('day-lines').replaceChildren(); } });
navigation.register('exercise-dialog', { blocked: () => busy, guard: () => guard('exercise-dialog', exerciseDirty),
  onClose: () => { exerciseDraft = null; exerciseDirty = false; $('exercise-form').reset(); } });
navigation.register('number-dialog', { onClose: () => { wheel = null; $('number-columns').replaceChildren(); } });
for (const item of document.querySelectorAll('[data-close]')) item.onclick = () => navigation.close(item.dataset.close);
globalThis.TRoomDatePicker.setNavigation(navigation);
globalThis.TRoomDateWheel.initialize(navigation, () => busy);

for (const [id, label] of parts) {
  const element = node('label', null, 'check'), input = node('input');
  input.type = 'checkbox'; input.value = id;
  element.append(input, document.createTextNode(label));
  $('exercise-parts').append(element);
}
function openExercise(existing) {
  if (!ready || busy) return;
  exerciseDraft = { id: existing?.id ?? crypto.randomUUID(), revision: store.revision, existing };
  exerciseDirty = false;
  $('exercise-title').textContent = existing ? '種目を編集' : '種目を登録';
  $('exercise-name').value = existing?.name ?? '';
  $('exercise-archived').checked = existing?.archived ?? false;
  $('exercise-archived').disabled = !existing;
  for (const input of $('exercise-parts').querySelectorAll('input')) input.checked = existing?.parts.includes(input.value) ?? false;
  $('exercise-error').textContent = '';
  navigation.open('exercise-dialog');
}
$('add-exercise').onclick = () => openExercise();
$('add-inline-exercise').onclick = () => openExercise();
$('exercise-form').oninput = () => { exerciseDirty = true; };
$('exercise-form').onsubmit = async event => {
  event.preventDefault();
  if (!exerciseDraft || busy) return;
  const current = generation, draftWasCurrent = draft?.revision === store.revision;
  const name = $('exercise-name').value.trim(), selected = [...$('exercise-parts').querySelectorAll('input:checked')].map(input => input.value);
  const item = { id: exerciseDraft.id, name, parts: selected, archived: $('exercise-archived').checked };
  setBusy(true);
  $('exercise-error').textContent = '';
  try {
    await store.write(item, 'exercise', exerciseDraft.revision);
    check(current);
    if (draft && draftWasCurrent) draft.revision = store.revision;
    refresh();
    if (draft) {
      dayOptions();
      $('day-exercise').value = item.id;
    }
    await navigation.close('exercise-dialog', { force: true });
  } catch (error) {
    if (current !== generation) return;
    $('exercise-error').textContent = error.message;
    if (error.code === 'revision_conflict') {
      try {
        await store.sync();
        check(current);
        const saved = store.exercises.get(item.id);
        $('exercise-error').textContent += saved ? ' 保存済みの内容は「' + saved.name + '」（' + partNames(saved.parts) + '）です。入力を確認して保存してください。' : '';
        exerciseDraft.revision = store.revision;
      } catch (failure) { if (current === generation) $('exercise-error').textContent = failure.message; }
    }
  } finally { if (current === generation) setBusy(false); }
};

function dayOptions() {
  if (!draft) return;
  const part = $('day-part').value;
  options($('day-exercise'), exerciseOptions().filter(item => !item.archived && (!part || item.parts.includes(part)))
    .map(item => {
      const last = previous(store.days, item.id, draft.day.id).last;
      return [item.id, item.name + '（' + partNames(item.parts) + (last ? '・最終 ' + last : '') + '）'];
    }), '種目を選ぶ');
}
$('day-part').onchange = dayOptions;
$('record-today').onclick = () => openDay(today());

async function readDay(date) {
  try { return await store.loadDay(date); }
  catch (error) {
    if (error.code !== 'revision_conflict') throw error;
    await store.sync(true);
    return store.loadDay(date);
  }
}

async function openDay(date) {
  if (!ready || busy || !dateValid(date) || date > today()) return;
  const current = generation;
  setBusy(true);
  try {
    const day = await readDay(date);
    check(current);
    setDay(day);
    navigation.open('day-dialog');
  } catch (error) {
    if (current === generation) tell(error.message);
  } finally { if (current === generation) setBusy(false); }
}

function setDay(day) {
  draft = { day: { ...day, lines: day.lines.map(line => ({ ...line, unweighted: line.weight === null })) }, revision: store.revision, hints: new WeakSet() };
  dirty = false;
  conflictDay = null;
  $('day-conflict').hidden = true;
  $('day-saved-lines').replaceChildren();
  $('day-date').value = day.id;
  $('day-error').textContent = '';
  dayOptions();
  renderDayLines();
}

$('day-date').onchange = () => {
  if (!draft || busy) return;
  const next = $('day-date').value;
  $('day-date').value = draft.day.id;
  if (next === draft.day.id) return;
  if (!dateValid(next) || next > today()) {
    $('day-error').textContent = '今日までの実施日を選んでください。';
    return;
  }
  const change = async () => {
    const current = generation;
    setBusy(true);
    try {
      const day = await readDay(next);
      check(current);
      setDay(day);
    } catch (error) {
      if (current === generation) $('day-error').textContent = error.message;
    } finally { if (current === generation) setBusy(false); }
  };
  const afterPicker = () => {
    if (!draft) return;
    if (dirty) ask('未保存の入力を破棄して、この日付に移動しますか？', change, '日付を変更する');
    else void change();
  };
  const picker = document.querySelector('#date-wheel-dialog[open], #troom-calendar-dialog[open]');
  if (picker) picker.addEventListener('close', afterPicker, { once: true });
  else queueMicrotask(afterPicker);
};

$('add-line').onclick = () => {
  if (!draft || busy) return;
  const item = store.exercises.get($('day-exercise').value);
  if (!item || item.archived) {
    $('day-error').textContent = '追加する種目を選んでください。';
    $('day-exercise').focus();
    return;
  }
  if (draft.day.lines.length >= 100) {
    $('day-error').textContent = '1日の記録に追加できる明細は100件までです。';
    return;
  }
  const { highest } = previous(store.days, item.id, draft.day.id);
  const line = { exerciseId: item.id, parts: [...item.parts], weight: highest, reps: 12, sets: null };
  if (highest !== null) draft.hints.add(line);
  draft.day.lines.push(line);
  dirty = true;
  $('day-error').textContent = '';
  renderDayLines();
  $('day-lines').lastElementChild?.querySelector('button[data-field="sets"]')?.focus({ preventScroll: true });
};

const numberLabels = { weight: '重量', reps: '回数', sets: 'セット数' };
function shownNumber(line, field) {
  if (line[field] === null) {
    if (field === 'weight' && line.unweighted) return '重量なし';
    return '未入力';
  }
  if (field === 'weight') return kg(line.weight) + ' kg';
  return line[field] + (field === 'sets' ? 'セット' : '回');
}

function drawNumber(control, line, field) {
  const hint = field === 'weight' && draft.hints.has(line);
  control.textContent = shownNumber(line, field);
  control.setAttribute('aria-label', numberLabels[field] + ' ' + control.textContent + (hint ? '（過去最高）' : ''));
  control.dataset.field = field;
  if (hint) control.append(node('span', '過去最高', 'minor'));
}
function renderDayLines() {
  if (!draft) return;
  $('day-lines').replaceChildren(...draft.day.lines.map(line => {
    const card = node('article', null, 'item'), header = node('div', null, 'heading'), fields = node('div', null, 'fields');
    header.append(node('h3', names([line.exerciseId])), button('削除', () => {
      if (busy) return;
      ask('この明細を削除しますか？ 保存すると集計に反映されます。', () => {
        draft.day.lines = draft.day.lines.filter(item => item !== line);
        dirty = true;
        renderDayLines();
      }, '明細を削除');
    }));
    card.append(header);
    const editParts = node('details'), chips = node('div', null, 'chips'), title = node('summary', partNames(line.parts));
    for (const [id, label] of parts) {
      const holder = node('label', null, 'check'), input = node('input');
      input.type = 'checkbox'; input.checked = line.parts.includes(id);
      input.onchange = () => {
        if (busy) return;
        if (!input.checked && line.parts.length === 1) { input.checked = true; return; }
        line.parts = input.checked ? [...line.parts, id] : line.parts.filter(part => part !== id);
        title.textContent = partNames(line.parts);
        dirty = true;
      };
      holder.append(input, document.createTextNode(label));
      chips.append(holder);
    }
    editParts.append(title, chips);
    card.append(editParts);
    for (const field of Object.keys(numberLabels)) {
      const wrapper = node('div'), label = node('span', numberLabels[field], 'minor');
      const control = button('', () => showNumber(line, field, control));
      drawNumber(control, line, field);
      wrapper.append(label, control);
      fields.append(wrapper);
    }
    card.append(fields);
    return card;
  }));
}

function numericColumn({ label, minimum, maximum, initial, display }) {
  const column = node('div', null, 'number-wheel');
  column.tabIndex = 0;
  column.setAttribute('role', 'listbox');
  column.setAttribute('aria-label', label);
  const value = () => Math.min(maximum, Math.max(minimum, minimum + Math.round(column.scrollTop / 44)));
  const select = () => {
    const active = column.children[value() - minimum];
    column.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    active?.setAttribute('aria-selected', 'true');
    if (active) column.setAttribute('aria-activedescendant', active.id);
  };
  const scroll = number => { column.scrollTop = (number - minimum) * 44; select(); };
  const fragment = document.createDocumentFragment();
  for (let number = minimum; number <= maximum; number++) {
    const item = button(display(number), () => scroll(number));
    item.tabIndex = -1;
    item.id = 'wheel-' + label + '-' + number;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', 'false');
    fragment.append(item);
  }
  column.append(fragment);
  column.onscroll = select;
  column.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); $('number-done').click(); return; }
    const steps = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 };
    if (!Object.hasOwn(steps, event.key) && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? minimum : event.key === 'End' ? maximum : value() + steps[event.key];
    scroll(Math.min(maximum, Math.max(minimum, next)));
  };
  return { column, value, initialize: () => scroll(initial) };
}
function showNumber(line, field, control) {
  if (busy) return;
  const weight = field === 'weight';
  const columns = weight ? [
    numericColumn({ label: 'kg', minimum: 0, maximum: limits.kg, initial: Math.floor((line.weight ?? 100) / 100), display: value => value + ' kg' }),
    numericColumn({ label: '小数', minimum: 0, maximum: 99, initial: (line.weight ?? 0) % 100, display: value => '.' + String(value).padStart(2, '0') })
  ] : [numericColumn({ label: numberLabels[field], minimum: 1, maximum: limits[field], initial: line[field] ?? 1, display: String })];
  wheel = { columns, line, field, control };
  $('number-title').textContent = numberLabels[field] + 'を選ぶ';
  $('no-weight').hidden = !weight;
  $('number-columns').replaceChildren(...columns.map(item => item.column));
  if (navigation.open('number-dialog')) requestAnimationFrame(() => {
    if (!wheel) return;
    columns.forEach(item => item.initialize());
    columns[0].column.focus({ preventScroll: true });
  });
}
async function commitNumber(unweighted = false) {
  if (!wheel || !draft) return;
  const { field, columns, line, control } = wheel;
  const selected = columns[0].value();
  const value = unweighted ? null : field === 'weight' ? selected * 100 + columns[1].value() : selected;
  if (field === 'weight' && value === 0 && !unweighted) {
    $('number-title').textContent = '0より大きい重量か「重量なし」を選んでください';
    return;
  }
  if (!await navigation.close('number-dialog') || !draft) return;
  line[field] = value;
  if (field === 'weight') {
    line.unweighted = unweighted;
    draft.hints.delete(line);
  }
  dirty = true;
  drawNumber(control, line, field);
}
$('number-done').onclick = () => commitNumber();
$('no-weight').onclick = () => commitNumber(true);

$('save-day').onclick = async () => {
  if (!draft || busy || conflictDay) return;
  const current = generation;
  if (draft.day.lines.some(line => line.reps == null || line.sets == null || (line.weight === null && !line.unweighted))) {
    $('day-error').textContent = '各明細の回数、セット数、重量を入力してください。自重の場合は「重量なし」を選んでください。';
    return;
  }
  const day = { id: draft.day.id, lines: draft.day.lines.map(({ exerciseId, parts, weight, reps, sets }) => ({ exerciseId, parts, weight, reps, sets })) };
  if (!day.lines.length && !store.days.has(day.id)) {
    $('day-error').textContent = '種目を追加してから保存してください。';
    return;
  }
  setBusy(true);
  $('day-error').textContent = '';
  try {
    await store.write(day, 'day', draft.revision);
    check(current);
    await navigation.close('day-dialog', { force: true });
    refresh();
    tell('記録を保存しました。');
  } catch (error) {
    if (current !== generation) return;
    $('day-error').textContent = error.message;
    if (error.code === 'revision_conflict') {
      try {
        await store.sync(true);
        conflictDay = await readDay(day.id);
        check(current);
        $('day-conflict').hidden = false;
        $('day-saved-lines').replaceChildren(...(conflictDay.lines.length ? conflictDay.lines.map(line => node('p',
          names([line.exerciseId]) + '　' + (line.weight === null ? '重量なし' : kg(line.weight) + ' kg') + ' × ' + line.reps + '回 × ' + line.sets + 'セット'))
          : [node('p', '保存済みの明細はありません。')]));
      } catch (failure) { if (current === generation) $('day-error').textContent = failure.message; }
    }
  } finally { if (current === generation) setBusy(false); }
};
$('accept-current').onclick = () => {
  if (!draft || busy || !conflictDay) return;
  draft.revision = store.revision;
  conflictDay = null;
  $('day-conflict').hidden = true;
  $('day-saved-lines').replaceChildren();
  $('day-error').textContent = '';
};
$('accept-saved').onclick = () => {
  if (!draft || busy || !conflictDay) return;
  setDay(conflictDay);
};

void resume();
