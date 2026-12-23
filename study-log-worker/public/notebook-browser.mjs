import { SUBJECTS, durationLabel, japanToday } from './domain.mjs';
import { folderFor, FOLDERS } from './notebook-folders.mjs';
import { button, element, folderLabel, folderList, folderPath } from './notebook-library.mjs';
import { createNotebookStore } from './notebook-store.mjs';
import { createNotebookEditor } from './notebook-editor.mjs';
import { createNotebookControls } from './notebook-controls.mjs';
import { notebookPage, pageCount } from './notebook-page.mjs';
import { createStudyPhotoViewer } from './study-photo-viewer.mjs';

const $ = id => document.getElementById(id);
const main = $('content');
const defaults = { subject: Object.keys(SUBJECTS)[0], folder: null, note: null, view: 'notes', limit: 5, query: '', scope: '' };
const redact = error => error.name === 'AbortError' ? '' : error.message;
const pathForImage = (entry, asset) => '/' + (entry.readonly ? 'records' : 'notebooks') + '/' + entry.id + '/images/' + asset;
const total = records => records.reduce((sum, record) => sum + record.minutes, 0);

export function createNotebook(navigation, api) {
  const photoViewer = createStudyPhotoViewer(navigation, api, pathForImage);
  let entries = new Map(), sessions = [], route = { ...defaults }, active = false, run = 0;
  let search, searchGeneration = 0, busy = 0, message = '', failure = false, moving, deleting, timeGeneration = 0;
  let initial = false, searchTimer, searchPending = false;
  const locations = new Map(), pictures = new Map(), requests = new Map();
  const mobile = matchMedia('(max-width: 700px)');

  function report(value, error = false) {
    message = value;
    failure = error;
    const status = $('save-state');
    if (status) {
      status.textContent = value;
      status.toggleAttribute('data-error', error);
    }
    $('announcement').textContent = value;
  }

  const store = createNotebookStore(api, report);
  const editor = createNotebookEditor({
    element, button, report,
    change(host) {
      const entry = entries.get(host.dataset.entry);
      if (!entry || entry.readonly || !active) return;
      entry.blocks = editor.serialize(host);
      entry.title = entry.blocks.find(item => item.text?.trim())?.text.split('\n')[0] || '';
      store.schedule(entry);
    },
    openImage(id, block) {
      const entry = entries.get(id);
      if (entry) photoViewer.open(entry, entry.blocks.filter(item => item.type === 'image').map(item => ({
        id: item.asset, fileName: item.name, bytes: item.bytes
      })), block.asset);
    },
    async resolveImage(id, asset) {
      const entry = entries.get(id);
      if (!entry) return;
      const key = pathForImage(entry, asset);
      if (!pictures.has(key)) {
        pictures.set(key, api(key, undefined, { blob: true, foreground: false }).then(blob => URL.createObjectURL(blob)).catch(() => {
          pictures.delete(key);
          return undefined;
        }));
      }
      return pictures.get(key);
    },
    async saveImage(id, file) {
      const entry = entries.get(id);
      if (!entry || entry.readonly) throw Error('画像を添付できません。');
      busy++;
      try {
        await store.flush(entry);
        const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
        const sha = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
        const asset = crypto.randomUUID();
        const suffix = file.name.split('.').at(-1).toLowerCase();
        const original = !file.type && ['heic', 'heif'].includes(suffix) ? file.slice(0, file.size, 'image/' + suffix) : file;
        const { image } = await api(pathForImage(entry, asset), original, {
          headers: { 'X-Study-Image-Name': encodeURIComponent(file.name), 'X-Study-Image-Sha256': sha }
        });
        return { type: 'image', asset, name: image.fileName, bytes: image.bytes };
      } finally {
        busy--;
        document.dispatchEvent(new Event('troom:auto-update-ready'));
      }
    }
  });

  function savePosition() {
    if (route.key) locations.set(route.key, window.scrollY);
  }

  function activate(next, restore = false) {
    route = next;
    if (document.activeElement !== $('search') || restore || route.view !== 'search') $('search').value = route.query;
    const scope = route.scope ? SUBJECTS[route.scope] : 'すべての科目';
    $('search-subject-name').textContent = scope;
    $('search-subject').setAttribute('aria-label', '検索する科目を選ぶ（' + scope + '）');
    $('search-clear').hidden = !$('search').value;
    search = null;
    searchGeneration++;
    if (route.view === 'search' || route.view === 'reviews') void runSearch();
    render();
    if (restore) requestAnimationFrame(() => scrollTo(0, locations.get(route.key) || 0));
    else scrollTo(0, 0);
  }

  function navigationState(values, replace = false) {
    clearTimeout(searchTimer);
    savePosition();
    const next = { ...route, ...values, key: replace && route.key ? route.key : crypto.randomUUID(), run };
    const state = { ...history.state, notebook: next };
    if (replace) history.replaceState(state, '', location.href);
    else history.pushState(state, '', location.href);
    activate(next);
  }

  function book(subject, note = null) {
    const item = entries.get(note);
    navigationState({ subject, note, folder: item?.folder || null, view: 'notes', query: '', limit: 5 });
  }

  function openFolder(folder) {
    const show = () => navigationState({ folder, note: null, view: 'notes', query: '' });
    if ($('index-dialog').open) void navigation.close('index-dialog', { after: show });
    else show();
  }

  const focusNote = id => {
    const row = $('entry-' + id);
    row?.scrollIntoView({ block: 'start' });
    const host = row?.querySelector('.entry-copy');
    if (host) editor.focus(host, host.querySelector('p') || host);
  };

  async function hydrate(row, entry) {
    if (!entry.blocks) {
      let request = requests.get(entry.id);
      if (!request) {
        request = api('/notebooks/' + entry.id, undefined, { foreground: false }).finally(() => requests.delete(entry.id));
        requests.set(entry.id, request);
      }
      try {
        const { entry: current } = await request;
        if (!active || entries.get(entry.id) !== entry) return;
        if (!entry.blocks) Object.assign(entry, current);
      } catch (error) {
        if (row.isConnected && redact(error)) row.replaceChildren(button('本文を再読み込み', () => void hydrate(row, entry), 'outline'));
        return;
      }
    }
    if (row.isConnected) row.replaceChildren(editor.render(entry));
  }

  const bodies = new IntersectionObserver(items => {
    for (const item of items) if (item.isIntersecting) {
      bodies.unobserve(item.target);
      const entry = entries.get(item.target.dataset.note);
      if (entry) void hydrate(item.target, entry);
    }
  }, { rootMargin: '650px' });

  function entryNode(entry) {
    const section = element('section', null, 'entry');
    section.id = 'entry-' + entry.id;
    section.tabIndex = -1;
    const date = element('time', entry.date.slice(5).replace('-', '/'));
    date.dateTime = entry.date;
    const gutter = element('div', null, 'date-gutter');
    gutter.append(date, element('span', entry.date.slice(0, 4) + '年'));
    const writing = element('div', null, 'entry-layout');
    const labels = element('div', null, 'entry-labels');
    labels.append(button(folderLabel(entry.subject, entry.folder), () => openFolder(entry.folder), 'entry-topic'));
    labels.append(button(entry.readonly ? 'ノートに引き継ぐ' : '分類を変更', () => move(entry), 'link-button change-folder'),
      button('削除', () => confirmDelete(entry), 'link-button change-folder'));
    const body = element('div');
    if (entry.blocks) body.append(editor.render(entry));
    else {
      body.dataset.note = entry.id;
      body.append(element('p', entry.title || '本文を読み込んでいます…', 'note-loading'));
      bodies.observe(body);
    }
    writing.append(labels, body);
    section.classList.toggle('note-legacy', entry.readonly);
    section.append(gutter, writing);
    return section;
  }

  function list() {
    return [...entries.values()].filter(entry => entry.subject === route.subject
      && (route.note ? entry.id === route.note : !route.folder || folderPath(entry.subject, entry.folder).some(folder => folder.id === route.folder)))
      .sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || '') || a.id.localeCompare(b.id));
  }

  function showMore(limit) {
    const all = list(), tail = all.slice(route.limit, limit);
    if (!tail.length) return;
    const pager = $('notebook-pagination');
    const nodes = tail.map(entryNode);
    pager.before(...nodes);
    route = { ...route, limit: Math.min(all.length, limit) };
    history.replaceState({ ...history.state, notebook: route }, '', location.href);
    pager.hidden = route.limit >= all.length;
    $('book-page-count').textContent = pageCount(all.length, route.limit);
    nodes[0].scrollIntoView({ block: 'start' });
    nodes[0].focus({ preventScroll: true });
  }

  function addEntry() {
    if (!folderFor(route.folder, route.subject)) return openIndex();
    const entry = { id: crypto.randomUUID(), subject: route.subject, folder: route.folder,
      date: japanToday(), createdAt: new Date().toISOString(), revision: 0, blocks: [{ type: 'title', text: '' }, { type: 'text', text: '' }] };
    entries.set(entry.id, entry);
    store.schedule(entry);
    if (route.note) book(entry.subject, entry.id);
    else render();
    focusNote(entry.id);
  }

  function openIndex() {
    $('index-body').replaceChildren(folderList(route.subject, null, entries.values(), route.folder, openFolder));
    navigation.open('index-dialog');
  }

  function move(entry) {
    moving = { entry };
    $('move-title').textContent = entry.readonly ? '通常のノートに引き継ぐ' : 'フォルダを変更';
    $('move-entry').textContent = entry.title || (entry.readonly ? '旧版の学習記録' : '無題の書き込み');
    $('move-confirm').textContent = entry.readonly ? '引き継ぐ' : '移動する';
    $('move-status').textContent = '';
    $('move-folder').replaceChildren(...FOLDERS.filter(folder => folder.subject === entry.subject).map(folder =>
      new Option(folderLabel(entry.subject, folder.id), folder.id, false, folder.id === entry.folder)));
    navigation.open('move-dialog');
  }

  $('move-form').onsubmit = async event => {
    event.preventDefault();
    const entry = moving?.entry, confirm = $('move-confirm'), folder = $('move-folder');
    const destination = folder.value;
    if (!entry || confirm.disabled || !folderFor(destination, entry.subject)) return;
    confirm.disabled = folder.disabled = true;
    busy++;
    $('move-status').textContent = '';
    try {
      if (entry.readonly) {
        if (moving.destination !== destination) {
          moving.destination = destination;
          moving.operation = crypto.randomUUID();
        }
        const { entry: imported } = await api('/notebooks/import', {
          id: entry.id, revision: entry.revision, operation: moving.operation, folder: destination
        });
        if (entries.get(entry.id) !== entry) return;
        entries.set(imported.id, imported);
        confirm.disabled = false;
        await navigation.close('move-dialog', { after: () => {
          navigationState({ note: imported.id, folder: imported.folder }, route.note === imported.id);
          $('entry-' + imported.id)?.focus({ preventScroll: true });
          report('ノートに引き継ぎました。');
        } });
        return;
      }
      if (!entry.blocks) {
        const { entry: current } = await api('/notebooks/' + entry.id);
        if (!entries.has(entry.id)) return;
        if (!entry.blocks) Object.assign(entry, current);
      }
      confirm.disabled = false;
      await navigation.close('move-dialog', { after: () => {
        entry.folder = destination;
        store.schedule(entry);
        if (route.note === entry.id) navigationState({ folder: destination }, true);
        else render();
      } });
    } catch (error) {
      $('move-status').textContent = redact(error);
    } finally {
      confirm.disabled = folder.disabled = false;
      busy--;
      document.dispatchEvent(new Event('troom:auto-update-ready'));
    }
  };

  function confirmDelete(entry) {
    deleting = { entry, legacy: entry.readonly === true, removeStudyTime: entry.minutes > 0, operation: crypto.randomUUID() };
    const target = entry.title || (deleting.legacy ? '旧版の学習記録' : '無題の書き込み');
    $('delete-note-title').textContent = '「' + target + '」を削除しますか？';
    const impact = $('delete-note-impact');
    impact.hidden = !deleting.removeStudyTime;
    impact.textContent = deleting.removeStudyTime
      ? entry.date + 'の学習時間（' + durationLabel(entry.minutes) + '）も学習履歴と累計から外れます。' : '';
    $('delete-note-status').textContent = '';
    navigation.open('delete-note-dialog');
  }
  $('delete-note-confirm').onclick = async () => {
    const { entry, legacy, removeStudyTime, operation } = deleting ?? {};
    const confirm = $('delete-note-confirm');
    if (!entry || confirm.disabled) return;
    confirm.disabled = true;
    busy++;
    $('delete-note-status').textContent = '';
    try {
      if (!legacy) await store.flush(entry);
      await api(legacy ? '/notebooks/legacy/delete' : '/notebooks/delete', {
        id: entry.id, revision: entry.revision, operation, removeStudyTime
      });
      if (entries.get(entry.id) !== entry) return;
      entries.delete(entry.id);
      if (removeStudyTime) {
        timeGeneration++;
        sessions = sessions.filter(record => record.id !== entry.id);
      }
      confirm.disabled = false;
      await navigation.close('delete-note-dialog', { after: () => {
        if (route.note) navigationState({ note: null }, true);
        else render();
        $('book-index')?.focus({ preventScroll: true });
      } });
    } catch (error) {
      $('delete-note-status').textContent = redact(error);
    } finally {
      confirm.disabled = false;
      busy--;
      document.dispatchEvent(new Event('troom:auto-update-ready'));
    }
  };

  function viewList() {
    const data = route.view === 'history'
      ? { title: '学習履歴', info: '累計 ' + durationLabel(total(sessions)), rows: sessions.map(record => [
        SUBJECTS[record.subject], record.date + ' · ' + record.scope,
        () => book(record.subject, entries.has(record.id) ? record.id : null), durationLabel(record.minutes)
      ]) }
      : route.view === 'reviews'
        ? { title: '復習', info: '未完了の復習チェック', rows: (search || []).map(item => [
          item.text, SUBJECTS[item.subject] + ' · ' + item.title, () => book(item.subject, item.id)
        ]) }
        : { title: 'ノートの検索結果', info: [route.scope ? SUBJECTS[route.scope] : 'すべての科目', route.query && '「' + route.query + '」',
          search ? search.length + '件' : '検索中…'].filter(Boolean).join(' · '), rows: (search || []).map(item => [
          item.title || (item.readonly ? '旧版の学習記録' : '無題の書き込み'), SUBJECTS[item.subject] + ' · ' + folderLabel(item.subject, item.folder) + ' · ' + item.date,
          () => book(item.subject, item.id)
        ]) };
    const panel = element('section', null, 'section-page');
    const rows = element('div', null, 'list-paper');
    for (const [name, meta, open, amount] of data.rows) {
      const item = element('div', null, 'list-row'), left = element('div');
      left.append(button(name, open, 'link-button'), element('span', meta, 'list-row-meta'));
      item.append(left);
      if (amount) item.append(element('span', amount, 'list-amount'));
      rows.append(item);
    }
    if (!rows.children.length) rows.append(element('p', searchPending ? '読み込んでいます…' : '該当する記録がありません。', 'empty-row'));
    panel.append(element('h1', data.title), element('p', data.info), rows);
    return panel;
  }

  function render() {
    if (!active || initial) return;
    bodies.disconnect();
    $('library-items').replaceChildren(...Object.entries(SUBJECTS).map(([id, name]) => {
      const item = button(name, () => {
        if ($('library-dialog').open) void navigation.close('library-dialog', { after: () => book(id) });
        else book(id);
      }, 'book-button');
      if (route.view === 'notes' && route.subject === id) item.setAttribute('aria-current', 'page');
      return item;
    }));
    for (const tab of document.querySelectorAll('[data-view]')) {
      if (tab.dataset.view === route.view) tab.setAttribute('aria-current', 'page');
      else tab.removeAttribute('aria-current');
    }
    main.replaceChildren(route.view === 'notes' ? notebookPage({
      route, all: list(), notes: [...entries.values()], sessions, message, failure, editor,
      actions: { book, openFolder, openIndex, addEntry, store, renderEntry: entryNode, openTime: controls.openTime, showMore }
    }) : viewList());
  }

  async function loadTime() {
    const generation = ++timeGeneration;
    const { records } = await api('/notebook-time', undefined, { foreground: false });
    if (!active || generation !== timeGeneration) return;
    sessions = records;
    render();
  }

  async function runSearch() {
    const generation = ++searchGeneration;
    searchPending = true;
    try {
      if (route.view === 'reviews') {
        const value = await api('/notebooks/review', undefined, { foreground: false });
        if (generation !== searchGeneration) return;
        search = value.reviews;
      }
      else {
        const params = new URLSearchParams({ q: route.query, subject: route.scope });
        const value = await api('/notebooks?' + params, undefined, { foreground: false });
        if (generation !== searchGeneration) return;
        search = value.entries;
        for (const item of search) if (!entries.has(item.id)) entries.set(item.id, item);
      }
    } catch (error) {
      if (generation === searchGeneration) report(redact(error), true);
    } finally {
      if (generation === searchGeneration) { searchPending = false; render(); }
    }
  }

  function find(scope = route.scope) {
    const query = $('search').value.trim();
    $('search-clear').hidden = !$('search').value;
    const searchView = query || scope;
    if (!searchView && route.view !== 'search' && scope === route.scope) return;
    navigationState({ view: searchView ? 'search' : 'notes', query, scope }, route.view === 'search');
  }

  const controls = createNotebookControls(navigation, api, loadTime, {
    options: [{ id: '', name: 'すべての科目' }, ...Object.entries(SUBJECTS).map(([id, name]) => ({ id, name }))],
    current: () => route.scope, select: find
  });
  for (const id of ['library-dialog', 'index-dialog']) navigation.register(id);
  const canMoveClose = () => !$('move-confirm').disabled;
  const canDeleteClose = () => !$('delete-note-confirm').disabled;
  navigation.register('move-dialog', { guard: canMoveClose, blocked: () => !canMoveClose(), onClose: () => { moving = undefined; } });
  navigation.register('delete-note-dialog', { guard: canDeleteClose, blocked: () => !canDeleteClose(), onClose: () => { deleting = undefined; } });
  for (const item of document.querySelectorAll('[data-close]')) item.onclick = () => navigation.close(item.dataset.close);
  $('mobile-library').onclick = () => navigation.open('library-dialog');
  const placeLibrary = () => (mobile.matches ? $('drawer-slot') : $('library-slot')).append($('library'));
  mobile.addEventListener('change', placeLibrary);
  placeLibrary();

  for (const tab of document.querySelectorAll('[data-view]')) tab.onclick = () => navigationState({ view: tab.dataset.view, folder: null, note: null, query: '', limit: 5 });
  const delayedFind = () => {
    $('search-clear').hidden = !$('search').value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => find(), 150);
  };
  $('search').oninput = event => { if (!event.isComposing) delayedFind(); };
  $('search').oncompositionend = delayedFind;
  $('search-form').onsubmit = event => { event.preventDefault(); clearTimeout(searchTimer); find(); };
  $('search-clear').onclick = () => { clearTimeout(searchTimer); $('search').value = ''; find(); $('search').focus(); };
  addEventListener('popstate', event => {
    const next = event.state?.notebook;
    if (!active || next?.run !== run || next.key === route.key || history.state?.notebook?.key !== next.key) return;
    savePosition();
    activate(next, true);
  });

  async function open() {
    active = true;
    initial = true;
    const token = ++run;
    main.replaceChildren(element('p', 'ノートを読み込んでいます…', 'note-loading'));
    try {
      const [notebooks, times] = await Promise.all([api('/notebooks'), api('/notebook-time')]);
      if (run !== token) return;
      entries = new Map(notebooks.entries.map(item => [item.id, item]));
      sessions = times.records;
      initial = false;
      navigationState({ ...defaults }, true);
    } catch (error) {
      if (run === token) main.replaceChildren(element('p', redact(error), 'note-loading'), button('再読み込み', () => void open(), 'outline'));
    }
  }

  function reset() {
    active = false;
    run++;
    searchGeneration++;
    timeGeneration++;
    clearTimeout(searchTimer);
    bodies.disconnect();
    store.reset();
    controls.reset();
    photoViewer.reset();
    entries.clear();
    requests.clear();
    locations.clear();
    for (const request of pictures.values()) void request.then(url => { if (url) URL.revokeObjectURL(url); });
    pictures.clear();
    sessions = [];
    main.replaceChildren();
    $('index-body').replaceChildren();
    $('search').value = '';
    $('search-clear').hidden = true;
    route = { ...defaults };
    report('');
  }

  return { open, reset, pending: () => initial && active || busy > 0 || controls.pending() || store.pending() };
}
