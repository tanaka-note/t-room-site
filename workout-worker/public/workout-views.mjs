import { PARTS, today, kg, partNames, visibleParts, history, previous, statistics, exerciseName, sortedExercises } from './domain.mjs';
import { $, node, button } from './workout-dom.mjs';

const week = ['日', '月', '火', '水', '木', '金', '土'];
const parts = Object.entries(PARTS);
const fmt = new Intl.NumberFormat('ja-JP');
const historyPageSize = 30;
const historyLoadLimit = 2;

function dayLabel(date, includeYear = false) {
  const [year, month, day] = date.split('-').map(Number);
  const weekday = week[new Date(date + 'T00:00:00Z').getUTCDay()];
  return (includeYear ? year + '年' : '') + month + '月' + day + '日（' + weekday + '）';
}

function recordSummary(records, setsKnown = true) {
  const count = fmt.format(records.length) + '種目';
  return setsKnown ? count + '・' + fmt.format(records.reduce((total, entry) => total + entry.sets, 0)) + 'セット' : count;
}

function groupRecords(lines) {
  const groups = new Map();
  for (const line of lines) {
    if (!groups.has(line.exerciseId)) groups.set(line.exerciseId, { id: line.exerciseId, parts: [], sets: 0, lines: [] });
    const entry = groups.get(line.exerciseId);
    entry.parts.push(...line.parts);
    entry.sets += line.sets;
    entry.lines.push(line);
  }
  return [...groups.values()];
}

function readRecordList(exercises, records, { compact = false, setsKnown = true } = {}) {
  const list = node('ul', null, 'read-records');
  for (const record of records) {
    const row = node('li'), name = node('div', null, 'read-record-name');
    name.append(node('strong', exerciseName(exercises, record.id)), node('span', partNames(record.parts), 'minor'));
    row.append(name);
    if (record.lines) {
      const values = record.lines.map(({ weight, reps, sets }) =>
        (weight === null ? '自重' : kg(weight) + ' kg') + ' × ' + fmt.format(reps) + '回 × ' + fmt.format(sets) + 'セット');
      for (const value of compact ? [values.join(' ／ ')] : values) row.append(node('p', value, 'read-record-value'));
    } else if (setsKnown) {
      row.append(node('p', fmt.format(record.sets) + 'セット・' + fmt.format(record.reps) + '回', 'read-record-value'));
    }
    list.append(row);
  }
  return list;
}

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

export function createWorkoutViews({ picker, getStore, openDay, openExercise, retryRecords }) {
  let view = 'home';
  let homeDate, homeRead = 0;
  let pageSize = historyPageSize, historyObserver, historyQueue = [], historyRunning = 0;
  const render = { home: renderHome, history: renderHistory, stats: renderStats, settings: renderExercises };

  function show(target) {
    if (target !== 'history') stopHistoryReads();
    view = target;
    for (const tab of $('tabs').querySelectorAll('[data-view]')) {
      const active = tab.dataset.view === view;
      $(tab.dataset.view).hidden = !active;
      if (active) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current');
    }
    refresh();
  }

  function refresh() {
    const store = getStore();
    if (!store) return;
    const items = sortedExercises(store.exercises).map(item => [item.id, item.name]);
    picker.setOptions($('history-exercise'), items, 'すべて');
    picker.setOptions($('graph-exercise'), items, '種目を選ぶ');
    const years = [...new Set([today().slice(0, 4), ...[...store.days.keys()].map(day => day.slice(0, 4))])].sort().reverse();
    picker.setOptions($('stat-year'), years.map(year => [year, year + '年']));
    render[view](store);
  }

  function reset() {
    homeDate = undefined;
    homeRead++;
    pageSize = historyPageSize;
    stopHistoryReads();
    for (const id of ['home-calendar', 'home-day-title', 'home-day-summary', 'home-day-records', 'history-list', 'exercise-list', 'stats-totals', 'graphs', 'stat-breakdown', 'stat-intervals']) {
      $(id).replaceChildren();
    }
    picker.setOptions($('history-exercise'), [], 'すべて');
    picker.setOptions($('graph-exercise'), [], '種目を選ぶ');
    picker.setOptions($('stat-year'), []);
    $('home-day').hidden = true;
    $('more-history').hidden = true;
    $('month-count').textContent = $('all-count').textContent = '—';
  }

  for (const tab of $('tabs').querySelectorAll('[data-view]')) tab.onclick = () => show(tab.dataset.view);

  function renderHome(store) {
    const date = today(), month = date.slice(0, 7), start = new Date(month + '-01T00:00:00Z');
    const days = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)).getUTCDate();
    homeDate ??= date;
    $('month-count').textContent = fmt.format(history(store.days, '', '', month).length) + '日';
    $('all-count').textContent = fmt.format(store.days.size) + '日';
    $('home-calendar-title').textContent = start.getUTCFullYear() + '年' + (start.getUTCMonth() + 1) + '月';
    const calendar = $('home-calendar');
    calendar.replaceChildren(...week.map(value => node('span', value, 'weekday')));
    for (let blank = 0; blank < start.getUTCDay(); blank++) calendar.append(node('span'));
    for (let day = 1; day <= days; day++) {
      const id = month + '-' + String(day).padStart(2, '0'), entry = store.days.get(id);
      if (id > date) { calendar.append(node('span', day)); continue; }
      const cell = button(String(day), () => {
        homeDate = id;
        selectCalendarDate();
        void renderHomeDay(store, true);
      }, id === date ? 'today' : '');
      cell.dataset.date = id;
      cell.setAttribute('aria-label', dayLabel(id, true) + (id === date ? ' 今日' : '') + (entry ? ' 記録あり' : ''));
      cell.setAttribute('aria-controls', 'home-day');
      if (entry) cell.dataset.recorded = '';
      calendar.append(cell);
    }
    selectCalendarDate();
    void renderHomeDay(store);
  }

  function selectCalendarDate() {
    for (const day of $('home-calendar').querySelectorAll('[data-date]')) {
      day.setAttribute('aria-pressed', String(day.dataset.date === homeDate));
    }
  }

  function readError(container) {
    const status = node('div', null, 'read-status');
    status.append(node('p', '記録を読み込めませんでした。', 'minor'), button('再読み込み', retryRecords));
    container.append(status);
  }

  async function renderHomeDay(store, foreground = false) {
    const date = homeDate, request = ++homeRead;
    const current = () => request === homeRead && view === 'home' && getStore() === store;
    const entry = store.days.get(date), records = $('home-day-records');
    $('home-day-title').textContent = dayLabel(date, date.slice(0, 4) !== today().slice(0, 4)) + 'の記録';
    $('home-day-summary').textContent = entry ? recordSummary(entry.exercises) : '';
    $('edit-home-day').textContent = entry ? 'この日を編集' : 'この日を記録';
    $('home-day').hidden = false;
    records.replaceChildren(node('p', entry ? '記録を読み込んでいます…' : 'この日の記録はありません。', 'read-status'));
    if (!entry) return;
    try {
      const day = await store.loadDay(date, foreground);
      if (current()) records.replaceChildren(readRecordList(store.exercises, groupRecords(day.lines)));
    } catch {
      if (!current()) return;
      records.replaceChildren();
      readError(records);
    }
  }

  $('edit-home-day').onclick = () => { if (homeDate) openDay(homeDate); };

  function showSavedDay(date) {
    homeDate = date;
    refresh();
  }

  function stopHistoryReads() {
    historyObserver?.disconnect();
    historyObserver = null;
    historyQueue = [];
  }

  function loadVisibleHistory() {
    while (historyRunning < historyLoadLimit && historyQueue.length) {
      historyRunning++;
      const load = historyQueue.shift();
      void load().finally(() => {
        historyRunning--;
        loadVisibleHistory();
      });
    }
  }

  function renderHistory(store, append = false) {
    if (!store) return;
    const exercise = $('history-exercise').value, part = $('history-part').value, list = $('history-list');
    const matches = (id, parts) => (!exercise || exercise === id) && (!part || visibleParts(parts).includes(part));
    const days = history(store.days, exercise, part);
    const continuing = append && historyObserver;
    if (!continuing) {
      stopHistoryReads();
      list.replaceChildren();
      if (days.length) {
        historyObserver = new IntersectionObserver((entries, observer) => {
          if (historyObserver !== observer) return;
          for (const { isIntersecting, target } of entries) {
            if (!isIntersecting) continue;
            observer.unobserve(target);
            historyQueue.push(async () => {
              const current = () => historyObserver === observer && getStore() === store;
              const records = target.querySelector('.history-records');
              try {
                const day = await store.loadDay(target.dataset.date, false);
                if (!current()) return;
                const results = groupRecords(day.lines.filter(line => matches(line.exerciseId, line.parts)));
                target.querySelector('.history-day-summary').textContent = recordSummary(results);
                records.replaceChildren(readRecordList(store.exercises, results, { compact: true }));
              } catch {
                if (current()) readError(records);
              }
            });
          }
          loadVisibleHistory();
        }, { rootMargin: '160px 0px' });
      }
    }
    if (!days.length) list.append(node('p', '該当する記録がありません。', 'read-status'));
    for (const day of days.slice(continuing ? list.childElementCount : 0, pageSize)) {
      const article = node('article', null, 'history-day'), header = node('div', null, 'heading');
      const title = node('h3'), date = node('time', dayLabel(day.id, true));
      const entries = day.exercises.filter(entry => matches(entry.id, entry.parts));
      const records = node('div', null, 'history-records');
      article.dataset.date = day.id;
      date.dateTime = day.id;
      title.append(date);
      header.append(title, node('span', recordSummary(entries, !part), 'minor history-day-summary'));
      records.append(readRecordList(store.exercises, entries, { setsKnown: !part }));
      article.append(header, records);
      list.append(article);
      historyObserver.observe(article);
    }
    $('more-history').hidden = days.length <= pageSize;
  }
  $('more-history').onclick = () => { pageSize += historyPageSize; renderHistory(getStore(), true); };
  for (const id of ['history-exercise', 'history-part']) $(id).onchange = () => { pageSize = historyPageSize; renderHistory(getStore()); };
  picker.setOptions($('history-part'), parts, 'すべて');

  function measure(label, value) {
    const total = node('div', null, 'total');
    total.append(node('span', label), node('strong', value));
    return total;
  }
  function renderStats(store) {
    if (!store) return;
    const period = $('period').value;
    $('month-field').hidden = period !== 'month';
    $('year-field').hidden = period !== 'year';
    const data = statistics(store.days, period === 'month' ? $('stat-month').value : period === 'year' ? $('stat-year').value : '');
    $('stats-totals').replaceChildren(measure('実施日数', fmt.format(data.count) + '日'), measure('セット数', fmt.format(data.sets)), measure('合計回数', fmt.format(data.reps)));
    $('stat-intervals').replaceChildren(...(period === 'month' ? [] : [...data.intervals].sort().map(([name, count]) => node('span', name + '　' + count + '日'))));
    const exercise = node('section'), byPart = node('section');
    exercise.append(node('h3', '種目別'), ...[...data.exercises].map(([id, total]) => node('p',
      exerciseName(store.exercises, id) + '　' + total.days + '日 · ' + total.sets + 'セット · ' + total.reps + '回')));
    byPart.append(node('h3', '部位別'), ...parts.filter(([part]) => data.parts.has(part)).map(([part, name]) => node('p', name + '　' + data.parts.get(part) + '日')));
    $('stat-breakdown').replaceChildren(exercise, byPart);
    const chosen = $('graph-exercise').value;
    $('graphs').hidden = !chosen;
    if (!chosen) { $('graphs').replaceChildren(); return; }
    const points = [...(data.exercises.get(chosen)?.points ?? [])].sort((a, b) => a.date.localeCompare(b.date));
    $('graphs').replaceChildren(chart('日別の最高重量', points.filter(point => point.weight !== null), 'weight'), chart('日別の合計回数', points, 'reps'));
  }
  picker.setOptions($('period'), [['month', '月'], ['year', '年'], ['all', '全期間']]);
  $('stat-month').value = today().slice(0, 7);
  for (const id of ['period', 'stat-month', 'stat-year', 'graph-exercise']) $(id).onchange = () => renderStats(getStore());

  function renderExercises(store) {
    const list = sortedExercises(store.exercises).map(exercise => {
      const item = button(exercise.name, () => openExercise(exercise));
      const last = previous(store.days, exercise.id, today()).last;
      item.append(node('span', partNames(exercise.parts) + (last ? '　最終 ' + last : '') + (exercise.archived ? '　アーカイブ済み' : ''), 'minor'));
      return item;
    });
    $('exercise-list').replaceChildren(...(list.length ? list : [node('p', '種目を登録してから、筋トレを記録できます。')]));
  }

  return { show, refresh, reset, showSavedDay };
}
