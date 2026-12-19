import { SUBJECTS, durationLabel } from './domain.mjs';

const $ = id => document.getElementById(id);
const dateLabel = new Intl.DateTimeFormat('ja-JP', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' });

function node(tag, text, className) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function createTimeline(api, edit) {
  const root = $('timeline'), form = $('filters'), search = $('search'), date = $('filter-date');
  const clearSearch = $('search-clear'), clearDate = $('date-clear'), status = $('list-status');
  const more = $('more'), retry = $('retry');
  let requested, next, records = [], timer, composing = false;
  const expanded = new Set();

  function buttons() {
    clearSearch.hidden = !search.value;
    clearDate.hidden = !date.value;
  }

  function card(record) {
    const item = node('article', '', 'record');
    item.dataset.recordId = record.id;
    const header = node('div', '', 'record-header');
    const trigger = node('button', '編集', 'quiet');
    trigger.type = 'button';
    trigger.setAttribute('aria-label', `${SUBJECTS[record.subject]} ${record.scope || ''}の記録を編集`);
    trigger.onclick = () => edit(record);
    header.append(node('h4', SUBJECTS[record.subject]), node('span', durationLabel(record.minutes), 'record-length'), trigger);
    item.append(header);
    if (record.scope) item.append(node('p', record.scope));
    if (record.imageCount) item.append(node('p', '画像 ' + record.imageCount + '枚', 'image-count'));
    if (record.points) {
      const detail = node('details');
      detail.open = expanded.has(record.id);
      detail.ontoggle = () => detail.open ? expanded.add(record.id) : expanded.delete(record.id);
      detail.append(node('summary', '学んだポイント'), node('p', record.points));
      item.append(detail);
    }
    return item;
  }

  function append(items) {
    for (const record of items) {
      let group = root.lastElementChild;
      if (group?.dataset.date !== record.date) {
        group = node('section', '', 'day-group');
        group.dataset.date = record.date;
        const header = node('header', '', 'day-header');
        header.append(node('h3', dateLabel.format(new Date(record.date + 'T00:00:00Z'))),
          node('span', '当日合計 ' + durationLabel(record.dayTotal)));
        group.append(header);
        root.append(group);
      }
      group.append(card(record));
    }
  }

  async function load({ cursor, keep = false } = {}) {
    clearTimeout(timer);
    requested?.abort();
    const controller = new AbortController();
    requested = controller;
    retry.hidden = true;
    more.disabled = true;
    root.setAttribute('aria-busy', 'true');
    const query = new URLSearchParams(new FormData(form));
    const activeFilter = [...query.values()].some(value => value.trim());
    const focused = document.activeElement?.closest('[data-record-id]')?.dataset.recordId;
    const anchor = keep && Array.from(root.querySelectorAll('[data-record-id]')).find(item => item.getBoundingClientRect().bottom > 0);
    const top = anchor ? anchor.getBoundingClientRect().top : 0;
    if (!cursor && !keep) {
      root.replaceChildren();
      records = [];
      more.hidden = true;
    }
    status.textContent = '記録を読み込んでいます…';
    try {
      const received = [];
      const wanted = keep ? Math.max(1, records.length) : 1;
      const existing = new Set(cursor ? records.map(record => record.id) : []);
      let marker = cursor, result;
      do {
        if (marker) query.set('cursor', marker);
        result = await api('/records?' + query, undefined, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result.summary) {
          $('all-total').textContent = durationLabel(result.summary.total);
          $('week-total').textContent = durationLabel(result.summary.week);
          $('month-total').textContent = durationLabel(result.summary.month);
        }
        for (const record of result.records) {
          if (!existing.has(record.id)) received.push(record);
          existing.add(record.id);
        }
        marker = result.next;
      } while (keep && received.length < wanted && marker);
      if (!cursor) {
        root.replaceChildren();
        records = [];
      }
      append(received);
      records.push(...received);
      next = marker;
      more.hidden = !next;
      status.textContent = records.length ? '' : activeFilter ? '条件に一致する記録はありません。' : '記録はまだありません。';
      if (anchor) {
        const element = root.querySelector(`[data-record-id="${anchor.dataset.recordId}"]`);
        if (element) window.scrollBy(0, element.getBoundingClientRect().top - top);
      }
      if (focused) (root.querySelector(`[data-record-id="${focused}"] button`) || $('new-record')).focus({ preventScroll: true });
    } catch (error) {
      if (!controller.signal.aborted) {
        status.textContent = error.message;
        retry.hidden = false;
        retry.onclick = () => load({ cursor, keep });
      }
    } finally {
      if (!controller.signal.aborted) {
        root.removeAttribute('aria-busy');
        more.disabled = false;
        requested = null;
        document.dispatchEvent(new Event('troom:auto-update-ready'));
      }
    }
  }

  function changed() {
    clearTimeout(timer);
    requested?.abort();
    buttons();
    timer = setTimeout(() => load(), 220);
  }
  search.oncompositionstart = () => { composing = true; };
  search.oncompositionend = () => { composing = false; changed(); };
  search.oninput = () => { if (!composing) changed(); };
  $('filter-subject').onchange = date.onchange = changed;
  form.onsubmit = event => { event.preventDefault(); if (!composing) load(); };
  clearSearch.onclick = () => { search.value = ''; search.focus(); buttons(); load(); };
  clearDate.onclick = () => { date.value = ''; date.focus(); buttons(); load(); };
  more.onclick = () => { if (next) load({ cursor: next }); };
  for (const [value, label] of Object.entries(SUBJECTS)) {
    for (const select of [$('filter-subject'), $('record-subject')]) select.add(new Option(label, value));
  }

  function reset() {
    clearTimeout(timer);
    requested?.abort();
    requested = null;
    records = [];
    next = null;
    expanded.clear();
    form.reset();
    date.value = '';
    root.replaceChildren();
    root.removeAttribute('aria-busy');
    more.hidden = retry.hidden = true;
    status.textContent = '';
    $('all-total').textContent = $('week-total').textContent = $('month-total').textContent = '—';
    buttons();
  }
  return { load, reset, pending: () => Boolean(requested) };
}
