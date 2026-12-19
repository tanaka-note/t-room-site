import { PARTS, today, dateValid, kg, partNames, visibleParts, previous, exerciseName, sortedExercises } from './domain.mjs';
import { $, node, button, selectOptions } from './workout-dom.mjs';
import { createWorkoutPicker, numberLabels } from './workout-number-picker.mjs';

const parts = Object.entries(PARTS);

async function readDay(store, date) {
  try {
    return await store.loadDay(date);
  } catch (error) {
    if (error.code !== 'revision_conflict') throw error;
    await store.sync(true);
    return store.loadDay(date);
  }
}

function shownNumber(line, field) {
  if (line[field] === null) {
    if (field === 'weight' && line.unweighted) return '重量なし';
    return '未入力';
  }
  if (field === 'weight') return kg(line.weight) + ' kg';
  return line[field] + (field === 'sets' ? 'セット' : '回');
}

function drawNumber(control, line, field, hint) {
  control.textContent = shownNumber(line, field);
  control.setAttribute('aria-label', numberLabels[field] + ' ' + control.textContent + (hint ? '（過去最高）' : ''));
  control.dataset.field = field;
  if (hint) control.append(node('span', '過去最高', 'minor'));
}

export function createWorkoutEditor({ navigation, getStore, isBusy, runEdit, refresh, onDaySaved, tell }) {
  const picker = createWorkoutPicker(navigation);
  let dayExercises = [], selectedExercise = null;
  let draft, exerciseDraft, confirmation, conflictDay;
  let dirty = false, exerciseDirty = false;

  function ask(message, action, label) {
    if ($('confirm-dialog').open) return;
    $('confirm-message').textContent = message;
    $('confirm-action').textContent = label;
    if (navigation.open('confirm-dialog')) confirmation = action;
  }

  function guard(id, changed) {
    if (isBusy()) return false;
    if (!changed) return true;
    ask('入力した内容を破棄しますか？', () => navigation.close(id, { force: true }), '破棄する');
    return false;
  }

  function clearConflict() {
    conflictDay = null;
    $('day-conflict').hidden = true;
    $('day-saved-lines').replaceChildren();
  }

  function resetDay() {
    draft = null;
    dirty = false;
    clearConflict();
    $('day-lines').replaceChildren();
    dayExercises = [];
    selectDayExercise(null);
    $('day-error').textContent = '';
  }

  function resetExercise() {
    exerciseDraft = null;
    exerciseDirty = false;
    $('exercise-form').reset();
    $('exercise-error').textContent = '';
  }

  function reset() {
    resetDay();
    resetExercise();
    picker.reset();
    confirmation = null;
  }

  navigation.register('confirm-dialog', { onClose: () => { confirmation = null; } });
  $('confirm-action').onclick = async () => {
    const action = confirmation;
    if (await navigation.close('confirm-dialog')) action?.();
  };
  navigation.register('day-dialog', { blocked: isBusy, guard: () => guard('day-dialog', dirty), onClose: resetDay });
  navigation.register('exercise-dialog', { blocked: isBusy, guard: () => guard('exercise-dialog', exerciseDirty), onClose: resetExercise });
  for (const item of document.querySelectorAll('[data-close]')) item.onclick = () => navigation.close(item.dataset.close);
  globalThis.TRoomDatePicker.setNavigation(navigation);
  globalThis.TRoomDateWheel.initialize(navigation, isBusy);

  for (const [id, label] of parts) {
    const element = node('label', null, 'check'), input = node('input');
    input.type = 'checkbox';
    input.value = id;
    element.append(input, document.createTextNode(label));
    $('exercise-parts').append(element);
  }

  function openExercise(existing) {
    const store = getStore();
    if (!store || isBusy()) return;
    exerciseDraft = { id: existing?.id ?? crypto.randomUUID(), revision: store.revision };
    exerciseDirty = false;
    $('exercise-title').textContent = existing ? '種目を編集' : '種目を登録';
    $('exercise-name').value = existing?.name ?? '';
    $('exercise-archived').checked = existing?.archived ?? false;
    $('exercise-archived').disabled = !existing;
    const selected = visibleParts(existing?.parts ?? []);
    for (const input of $('exercise-parts').querySelectorAll('input')) input.checked = selected.includes(input.value);
    $('exercise-error').textContent = '';
    navigation.open('exercise-dialog');
  }

  $('add-exercise').onclick = () => openExercise();
  $('exercise-form').oninput = () => { exerciseDirty = true; };
  $('exercise-form').onsubmit = event => {
    event.preventDefault();
    if (!exerciseDraft) return;
    return runEdit(async (store, check) => {
      const name = $('exercise-name').value.trim();
      const selected = [...$('exercise-parts').querySelectorAll('input:checked')].map(input => input.value);
      const item = { id: exerciseDraft.id, name, parts: selected, archived: $('exercise-archived').checked };
      $('exercise-error').textContent = '';
      try {
        await store.write(item, 'exercise', exerciseDraft.revision);
      } catch (error) {
        if (error.code !== 'revision_conflict') throw error;
        check();
        $('exercise-error').textContent = error.message;
        await store.sync();
        check();
        const saved = store.exercises.get(item.id);
        if (saved) {
          $('exercise-error').textContent += ' 保存済みの内容は「' + saved.name + '」（' + partNames(saved.parts) + '）です。入力を確認して保存してください。';
        }
        exerciseDraft.revision = store.revision;
        return;
      }
      check();
      refresh();
      await navigation.close('exercise-dialog', { force: true });
    }, message => { $('exercise-error').textContent = message; });
  };

  function selectDayExercise(item) {
    selectedExercise = item;
    const control = $('day-exercise');
    control.textContent = item?.label ?? '種目を選ぶ';
    control.disabled = !dayExercises.length;
  }

  function dayOptions(store) {
    if (!draft || !store) return;
    const part = $('day-part').value;
    dayExercises = sortedExercises(store.exercises, part).filter(item => !item.archived)
      .map(item => ({ id: item.id, label: item.name + '（' + partNames(item.parts) + '）' }));
    selectDayExercise(dayExercises.find(item => item.id === selectedExercise?.id) ?? null);
  }

  $('day-exercise').onclick = () => {
    if (!draft || isBusy()) return;
    const editing = draft;
    picker.openExercise(dayExercises, selectedExercise?.id, item => {
      if (draft === editing) selectDayExercise(item);
    });
  };
  $('day-part').onchange = () => dayOptions(getStore());
  selectOptions($('day-part'), parts, 'すべて');
  $('record-today').onclick = () => openDay(today());

  function openDay(date) {
    if (!dateValid(date) || date > today()) return;
    return runEdit(async (store, check) => {
      const day = await readDay(store, date);
      check();
      setDay(store, day);
      navigation.open('day-dialog');
    });
  }

  function setDay(store, day) {
    const lines = day.lines.map(line => ({ ...line, unweighted: line.weight === null }));
    draft = { day: { ...day, lines }, revision: store.revision, hints: new WeakSet() };
    dirty = false;
    clearConflict();
    $('day-date').value = day.id;
    $('day-error').textContent = '';
    dayOptions(store);
    renderDayLines(store);
  }

  function dayError(message) {
    $('day-error').textContent = message;
  }

  $('day-date').onchange = () => {
    if (!draft || isBusy()) return;
    const editing = draft, next = $('day-date').value;
    $('day-date').value = editing.day.id;
    if (next === editing.day.id) return;
    if (!dateValid(next) || next > today()) {
      dayError('今日までの実施日を選んでください。');
      return;
    }
    const change = () => runEdit(async (store, check) => {
      const day = await readDay(store, next);
      check();
      setDay(store, day);
    }, dayError);
    const afterPicker = () => {
      if (draft !== editing) return;
      if (dirty) ask('未保存の入力を破棄して、この日付に移動しますか？', change, '日付を変更する');
      else void change();
    };
    const picker = document.querySelector('#date-wheel-dialog[open], #troom-calendar-dialog[open]');
    if (picker) picker.addEventListener('close', afterPicker, { once: true });
    else queueMicrotask(afterPicker);
  };

  $('add-line').onclick = () => {
    const store = getStore();
    if (!draft || !store || isBusy()) return;
    const item = store.exercises.get(selectedExercise?.id);
    if (!item || item.archived) {
      dayError('追加する種目を選んでください。');
      $('day-exercise').focus();
      return;
    }
    const existing = $('day-exercise-' + item.id);
    if (existing) {
      dayError('');
      existing.querySelector('[data-add-record]').focus();
      return;
    }
    const { highest } = previous(store.days, item.id, draft.day.id);
    const line = { exerciseId: item.id, parts: [...item.parts], weight: highest, reps: 12, sets: null };
    if (highest !== null) draft.hints.add(line);
    addRecording(store, line);
  };

  function addRecording(store, line, after) {
    if (!draft || isBusy()) return;
    const lines = draft.day.lines;
    if (lines.length >= 100) {
      dayError('1日の記録は100件まで追加できます。');
      return;
    }
    lines.splice(after ? lines.indexOf(after) + 1 : lines.length, 0, line);
    dirty = true;
    dayError('');
    renderDayLines(store, line);
  }

  function editNumber(line, field, control) {
    if (isBusy() || !draft) return;
    const editing = draft;
    picker.openNumber(field, line[field], value => {
      if (draft !== editing) return;
      line[field] = value;
      if (field === 'weight') {
        line.unweighted = value === null;
        editing.hints.delete(line);
      }
      dirty = true;
      drawNumber(control, line, field, field === 'weight' && editing.hints.has(line));
    });
  }

  function editParts(line) {
    const panel = node('details'), chips = node('div', null, 'chips'), title = node('summary', partNames(line.parts));
    const selected = visibleParts(line.parts);
    for (const [id, label] of parts) {
      const holder = node('label', null, 'check'), input = node('input');
      input.type = 'checkbox';
      input.checked = selected.includes(id);
      input.onchange = () => {
        const current = visibleParts(line.parts);
        if (isBusy() || (!input.checked && current.length === 1)) {
          input.checked = current.includes(id);
          return;
        }
        line.parts = input.checked ? [...current, id] : current.filter(part => part !== id);
        title.textContent = partNames(line.parts);
        dirty = true;
      };
      holder.append(input, document.createTextNode(label));
      chips.append(holder);
    }
    panel.append(title, chips);
    return panel;
  }

  function renderDayLines(store, focusedLine) {
    const groups = new Map();
    for (const line of draft.day.lines) {
      if (!groups.has(line.exerciseId)) groups.set(line.exerciseId, []);
      groups.get(line.exerciseId).push(line);
    }
    let focusControl;
    const cards = [];
    for (const [id, lines] of groups) {
      const card = node('article', null, 'item');
      card.id = 'day-exercise-' + id;
      card.append(node('h3', exerciseName(store.exercises, id)));
      for (const line of lines) {
        const record = node('div', null, 'exercise-record');
        const header = node('div', null, 'heading'), fields = node('div', null, 'fields');
        header.append(editParts(line), button('削除', () => {
          if (isBusy()) return;
          const editing = draft;
          ask('この記録を削除しますか？ 保存すると集計に反映されます。', () => {
            if (draft !== editing) return;
            editing.day.lines = editing.day.lines.filter(item => item !== line);
            dirty = true;
            renderDayLines(store);
          }, '記録を削除');
        }));
        for (const [field, label] of Object.entries(numberLabels)) {
          const wrapper = node('div');
          const control = button('', () => editNumber(line, field, control));
          drawNumber(control, line, field, field === 'weight' && draft.hints.has(line));
          wrapper.append(node('span', label, 'minor'), control);
          fields.append(wrapper);
          if (line === focusedLine && field === 'sets') focusControl = control;
        }
        record.append(header, fields);
        card.append(record);
      }
      const add = button('記録を追加', () => {
        const last = lines.at(-1);
        addRecording(store, { ...last, parts: [...last.parts], sets: null }, last);
      });
      add.dataset.addRecord = '';
      card.append(add);
      cards.push(card);
    }
    $('day-lines').replaceChildren(...cards);
    focusControl?.focus({ preventScroll: true });
  }

  function showConflict(store, savedDay) {
    conflictDay = savedDay;
    $('day-conflict').hidden = false;
    const messages = savedDay.lines.map(line => node('p',
      exerciseName(store.exercises, line.exerciseId) + '　' + (line.weight === null ? '重量なし' : kg(line.weight) + ' kg')
      + ' × ' + line.reps + '回 × ' + line.sets + 'セット'));
    $('day-saved-lines').replaceChildren(...(messages.length ? messages : [node('p', '保存済みの明細はありません。')]));
  }

  $('save-day').onclick = () => {
    const store = getStore();
    if (!store || !draft || isBusy() || conflictDay) return;
    if (draft.day.lines.some(line => line.reps == null || line.sets == null || (line.weight === null && !line.unweighted))) {
      dayError('各明細の回数、セット数、重量を入力してください。自重の場合は「重量なし」を選んでください。');
      return;
    }
    const day = { id: draft.day.id, lines: draft.day.lines.map(({ exerciseId, parts, weight, reps, sets }) => ({ exerciseId, parts, weight, reps, sets })) };
    if (!day.lines.length && !store.days.has(day.id)) {
      dayError('種目を追加してから保存してください。');
      return;
    }
    return runEdit(async (activeStore, check) => {
      dayError('');
      try {
        await activeStore.write(day, 'day', draft.revision);
      } catch (error) {
        if (error.code !== 'revision_conflict') throw error;
        check();
        dayError(error.message);
        await activeStore.sync(true);
        const savedDay = await readDay(activeStore, day.id);
        check();
        showConflict(activeStore, savedDay);
        return;
      }
      check();
      await navigation.close('day-dialog', { force: true });
      check();
      onDaySaved(day.id);
      tell('記録を保存しました。');
    }, dayError);
  };

  $('accept-current').onclick = () => {
    const store = getStore();
    if (!draft || !store || isBusy() || !conflictDay) return;
    draft.revision = store.revision;
    clearConflict();
    dayError('');
  };

  $('accept-saved').onclick = () => {
    const store = getStore();
    if (!draft || !store || isBusy() || !conflictDay) return;
    setDay(store, conflictDay);
  };

  return { openDay, openExercise, reset, hasUnsavedChanges: () => dirty || exerciseDirty };
}
