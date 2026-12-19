import { PARTS, today, kg, partNames, history, previous, statistics, exerciseName, sortedExercises } from './domain.mjs';
import { $, node, button, selectOptions } from './workout-dom.mjs';

const week = ['日', '月', '火', '水', '木', '金', '土'];
const parts = Object.entries(PARTS);
const fmt = new Intl.NumberFormat('ja-JP');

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

export function createWorkoutViews({ getStore, openDay, openExercise }) {
  let view = 'home';
  let pageSize = 30;
  const render = { home: renderHome, history: renderHistory, stats: renderStats, exercises: renderExercises };

  function show(target) {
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
    selectOptions($('history-exercise'), items, 'すべて');
    selectOptions($('graph-exercise'), items, '種目を選ぶ');
    const years = [...new Set([today().slice(0, 4), ...[...store.days.keys()].map(day => day.slice(0, 4))])].sort().reverse();
    selectOptions($('stat-year'), years.map(year => [year, year + '年']));
    render[view](store);
  }

  function reset() {
    for (const id of ['home-calendar', 'history-list', 'exercise-list', 'stats-totals', 'graphs', 'stat-breakdown', 'stat-intervals', 'history-exercise', 'graph-exercise']) {
      $(id).replaceChildren();
    }
    $('month-count').textContent = $('all-count').textContent = '—';
  }

  for (const tab of $('tabs').querySelectorAll('[data-view]')) tab.onclick = () => show(tab.dataset.view);

  function renderHome(store) {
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
      cell.setAttribute('aria-label', id + (entry ? ' ' + entry.exercises.map(item => exerciseName(store.exercises, item.id)).join('、') : ' 今日'));
      if (entry) cell.dataset.recorded = '';
      calendar.append(cell);
    }
  }
  function renderHistory(store) {
    if (!store) return;
    const days = history(store.days, $('history-exercise').value, $('history-part').value);
    const elements = days.slice(0, pageSize).map(day => {
      const item = button(day.id, () => openDay(day.id));
      item.append(node('span', day.exercises.map(entry => exerciseName(store.exercises, entry.id)).join('、'), 'minor'));
      return item;
    });
    $('history-list').replaceChildren(...(elements.length ? elements : [node('p', '該当する記録がありません。')]));
    $('more-history').hidden = days.length <= pageSize;
  }
  $('more-history').onclick = () => { pageSize += 30; renderHistory(getStore()); };
  for (const id of ['history-exercise', 'history-part']) $(id).onchange = () => { pageSize = 30; renderHistory(getStore()); };
  selectOptions($('history-part'), parts, 'すべて');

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

  return { show, refresh, reset };
}
