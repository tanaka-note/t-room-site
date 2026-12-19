import { PARTS, today, dateValid, kg, partNames, previous, exerciseName, sortedExercises } from './domain.mjs';
import { $, node, button, selectOptions } from './workout-dom.mjs';
import { createNumberPicker, numberLabels } from './workout-number-picker.mjs';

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

export function createWorkoutEditor({ navigation, getStore, isBusy, runEdit, refresh, tell }) {
  const numbers = createNumberPicker(navigation);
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
    $('day-exercise').replaceChildren();
    resetExercise();
    numbers.reset();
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
    for (const input of $('exercise-parts').querySelectorAll('input')) input.checked = existing?.parts.includes(input.value) ?? false;
    $('exercise-error').textContent = '';
    navigation.open('exercise-dialog');
  }

  $('add-exercise').onclick = () => openExercise();
  $('add-inline-exercise').onclick = () => openExercise();
  $('exercise-form').oninput = () => { exerciseDirty = true; };
  $('exercise-form').onsubmit = event => {
    event.preventDefault();
    if (!exerciseDraft) return;
    return runEdit(async (store, check) => {
      const draftWasCurrent = draft?.revision === store.revision;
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
      if (draft && draftWasCurrent) draft.revision = store.revision;
      refresh();
      if (draft) {
        dayOptions(store);
        $('day-exercise').value = item.id;
      }
      await navigation.close('exercise-dialog', { force: true });
    }, message => { $('exercise-error').textContent = message; });
  };

  function dayOptions(store) {
    if (!draft || !store) return;
    const part = $('day-part').value;
    selectOptions($('day-exercise'), sortedExercises(store.exercises).filter(item => !item.archived && (!part || item.parts.includes(part)))
      .map(item => {
        const last = previous(store.days, item.id, draft.day.id).last;
        return [item.id, item.name + '（' + partNames(item.parts) + (last ? '・最終 ' + last : '') + '）'];
      }), '種目を選ぶ');
  }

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
    const item = store.exercises.get($('day-exercise').value);
    if (!item || item.archived) {
      dayError('追加する種目を選んでください。');
      $('day-exercise').focus();
      return;
    }
    if (draft.day.lines.length >= 100) {
      dayError('1日の記録に追加できる明細は100件までです。');
      return;
    }
    const { highest } = previous(store.days, item.id, draft.day.id);
    const line = { exerciseId: item.id, parts: [...item.parts], weight: highest, reps: 12, sets: null };
    if (highest !== null) draft.hints.add(line);
    draft.day.lines.push(line);
    dirty = true;
    dayError('');
    renderDayLines(store);
    $('day-lines').lastElementChild?.querySelector('button[data-field="sets"]')?.focus({ preventScroll: true });
  };

  function editNumber(line, field, control) {
    if (isBusy() || !draft) return;
    const editing = draft;
    numbers.open(field, line[field], value => {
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
    for (const [id, label] of parts) {
      const holder = node('label', null, 'check'), input = node('input');
      input.type = 'checkbox';
      input.checked = line.parts.includes(id);
      input.onchange = () => {
        if (isBusy() || (!input.checked && line.parts.length === 1)) {
          input.checked = line.parts.includes(id);
          return;
        }
        line.parts = input.checked ? [...line.parts, id] : line.parts.filter(part => part !== id);
        title.textContent = partNames(line.parts);
        dirty = true;
      };
      holder.append(input, document.createTextNode(label));
      chips.append(holder);
    }
    panel.append(title, chips);
    return panel;
  }

  function renderDayLines(store) {
    $('day-lines').replaceChildren(...draft.day.lines.map(line => {
      const card = node('article', null, 'item'), header = node('div', null, 'heading'), fields = node('div', null, 'fields');
      header.append(node('h3', exerciseName(store.exercises, line.exerciseId)), button('削除', () => {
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
      }
      card.append(header, editParts(line), fields);
      return card;
    }));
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
      refresh();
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
