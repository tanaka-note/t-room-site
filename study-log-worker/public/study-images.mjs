import { createStudyPhotoViewer } from './study-photo-viewer.mjs';

const $ = id => document.getElementById(id);
const pathOf = id => '/records/' + id + '/images';
const hex = bytes => Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');

function button(label, action, attributes = {}) {
  const control = document.createElement('button');
  control.type = 'button';
  control.textContent = label;
  for (const [name, value] of Object.entries(attributes)) control.setAttribute(name, value);
  control.onclick = action;
  return control;
}

export function createStudyImages(navigation, api, blocked) {
  const field = $('record-image-files'), list = $('record-images'), message = $('image-status');
  const drop = $('record-image-drop');
  const more = $('image-more');
  const viewer = createStudyPhotoViewer(navigation, api);
  let state;
  const observed = new WeakMap();
  const thumbnails = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const thumb = entry.target;
      thumbnails.unobserve(thumb);
      const { image, current } = observed.get(thumb);
      const work = current.previewQueue.then(async () => {
        if (state !== current || !thumb.isConnected) return;
        let url = current.previews.get(image.id);
        if (!url) {
          const blob = image.file || await api(pathOf(current.record.id) + '/' + image.id, undefined, {
            signal: current.controller.signal, blob: true, foreground: false
          });
          if (state !== current || !thumb.isConnected) return;
          url = URL.createObjectURL(blob);
          current.previews.set(image.id, url);
        }
        thumb.src = url;
        thumb.hidden = false;
      });
      current.previewQueue = work.catch(() => {});
    }
  });

  function render() {
    if (!state) return;
    thumbnails.disconnect();
    const rows = [...state.images, ...state.pending].map(image => {
      const row = document.createElement('li');
      row.className = 'editor-photo-card';
      const removed = state.removed.has(image.id);
      const name = document.createElement('span');
      name.className = 'photo-card-name';
      name.textContent = image.fileName;
      const body = document.createElement('div');
      body.className = 'photo-card-body';
      const actions = document.createElement('div');
      actions.className = 'photo-card-actions';
      if (!removed) {
        const thumb = document.createElement('img');
        thumb.alt = '';
        thumb.decoding = 'async';
        observed.set(thumb, { image, current: state });
        thumbnails.observe(thumb);
        row.append(thumb);
      }
      body.append(name, actions);
      row.append(body);
      if (!image.file && !removed) {
        actions.append(button('見る', () => {
          if (!blocked()) viewer.open(state.record, state.images.filter(photo => !state.removed.has(photo.id)), image.id);
        }, { 'aria-label': image.fileName + 'を見る' }));
      }
      actions.append(button(removed ? '取り消す' : '外す', () => {
        if (blocked()) return;
        if (image.file) {
          state.pending = state.pending.filter(item => item !== image);
          const url = state.previews.get(image.id);
          if (url) URL.revokeObjectURL(url);
          state.previews.delete(image.id);
        }
        else if (removed) state.removed.delete(image.id);
        else state.removed.add(image.id);
        render();
      }, { 'aria-label': image.fileName + (removed ? 'の取り外しを取り消す' : 'を添付から外す') }));
      return row;
    });
    list.replaceChildren(...rows);
    more.hidden = !state.next;
  }

  async function load(current, after = '') {
    if (current.loading) return;
    current.loading = true;
    more.disabled = true;
    message.textContent = '画像を読み込んでいます…';
    try {
      const params = after ? '?' + new URLSearchParams({ after }) : '';
      const page = await api(pathOf(current.record.id) + params, undefined, { signal: current.controller.signal });
      if (current !== state) return;
      const known = new Set(current.images.map(image => image.id));
      current.images.push(...page.images.filter(image => !known.has(image.id)));
      current.next = page.next;
      message.textContent = '';
      more.textContent = '画像をもっと見る';
      more.onclick = loadMore;
      render();
    } catch (error) {
      if (current !== state) return;
      message.textContent = error.message;
      more.hidden = false;
      more.textContent = '読み込みを再試行';
      more.onclick = () => void load(current, after);
    } finally {
      if (current === state) {
        current.loading = false;
        more.disabled = false;
      }
    }
  }

  function addFiles(files) {
    if (!state || blocked() || !files.length) return;
    const added = files.filter(file => file.type.startsWith('image/') || /\.hei[cf]$/i.test(file.name));
    if (added.length !== files.length) message.textContent = '画像ファイルを選んでください。';
    for (const file of added) state.pending.push({ id: crypto.randomUUID(), file, fileName: file.name });
    render();
  }

  function openPicker() { if (!blocked()) field.click(); }
  $('record-image-add').onclick = drop.onclick = openPicker;
  drop.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    openPicker();
  };
  for (const type of ['dragenter', 'dragover', 'dragleave', 'drop']) {
    drop.addEventListener(type, event => {
      event.preventDefault();
      event.stopPropagation();
      const entering = type === 'dragenter' || type === 'dragover';
      if (entering && event.dataTransfer) event.dataTransfer.dropEffect = blocked() ? 'none' : 'copy';
      if (type !== 'dragleave' || !drop.contains(event.relatedTarget)) {
        drop.classList.toggle('is-dragging', entering && !blocked());
      }
      if (type === 'drop') addFiles(Array.from(event.dataTransfer?.files || []));
    });
  }
  field.onchange = () => {
    addFiles(Array.from(field.files));
    field.value = '';
  };

  function setBusy(value) {
    drop.classList.toggle('is-busy', value);
    drop.setAttribute('aria-disabled', String(value));
  }

  function reset() {
    state?.controller.abort();
    for (const url of state?.previews.values() || []) URL.revokeObjectURL(url);
    thumbnails.disconnect();
    drop.classList.remove('is-dragging');
    viewer.reset();
    state = null;
    field.value = '';
    list.replaceChildren();
    message.textContent = '';
    more.hidden = true;
  }

  function loadMore() {
    if (state?.next && !blocked()) void load(state, state.next);
  }

  function open(record) {
    reset();
    state = { record, controller: new AbortController(), images: [], pending: [], removed: new Set(), previews: new Map(), previewQueue: Promise.resolve(), next: null };
    more.textContent = '画像をもっと見る';
    more.onclick = loadMore;
    if (record) void load(state);
  }

  function pending() {
    return Boolean(state && (state.pending.length || state.removed.size));
  }

  async function save(record) {
    const current = state;
    current.record = record;
    const signal = current.controller.signal;
    const path = pathOf(record.id);
    while (current.pending.length) {
      const item = current.pending[0];
      message.textContent = item.fileName + 'を保存しています…';
      const sha256 = hex(await crypto.subtle.digest('SHA-256', await item.file.arrayBuffer()));
      const suffix = item.fileName.split('.').at(-1).toLowerCase();
      const original = !item.file.type && ['heic', 'heif'].includes(suffix)
        ? item.file.slice(0, item.file.size, 'image/' + suffix) : item.file;
      const { image } = await api(path + '/' + item.id, original, {
        signal, headers: { 'X-Study-Image-Name': encodeURIComponent(item.fileName), 'X-Study-Image-Sha256': sha256 }
      });
      current.pending.shift();
      if (!current.images.some(photo => photo.id === image.id)) current.images.push(image);
    }
    for (const id of current.removed) {
      await api(path + '/' + id, {}, { signal });
      current.removed.delete(id);
      current.images = current.images.filter(image => image.id !== id);
    }
    if (current === state) {
      message.textContent = '';
      render();
    }
  }

  return { open, reset, pending, save, render, setBusy };
}
