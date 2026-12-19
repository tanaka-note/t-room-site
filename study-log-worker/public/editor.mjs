import { japanToday, validDate } from './domain.mjs';
import { createSelectionPicker } from './selection-wheel.mjs';
import { createStudyImages } from './study-images.mjs';

const $ = id => document.getElementById(id);

export function createEditor(navigation, api, onChanged) {
  const dialog = $('editor-dialog'), form = $('editor-form'), save = $('save');
  const date = $('record-date'), hours = $('record-hours'), minutes = $('record-minutes');
  const subject = $('record-subject'), scope = $('record-scope'), points = $('record-points');
  let entry, initial, attempt, saving = false, generation = 0;
  const values = () => [date.value, hours.value, minutes.value, subject.value, scope.value, points.value];
  const images = createStudyImages(navigation, api, () => saving);
  const dirty = () => Boolean(entry && (JSON.stringify(values()) !== initial || images.pending()));
  const active = () => saving || dirty();
  const deleteDialog = $('delete-dialog'), remove = $('delete-record'), confirmDelete = $('delete-confirm');
  const notifyReady = () => document.dispatchEvent(new Event('troom:auto-update-ready'));
  const picker = createSelectionPicker(navigation, () => saving);
  const setHours = bindDuration(hours, '時間', 24);
  const setMinutes = bindDuration(minutes, '分', 59);

  function bindDuration(control, unit, maximum) {
    const text = value => value + unit;
    function update(value) {
      control.value = String(value);
      control.textContent = text(value);
    }
    control.onclick = () => {
      const column = picker.wheel({
        key: control.id, label: unit, minimum: 0, maximum, initial: Number(control.value), text
      });
      picker.open(unit, [column], ([value]) => update(value));
    };
    return update;
  }

  function lock(value) {
    saving = value;
    images.setBusy(value);
    for (const el of form.elements) el.disabled = value;
  }

  function reset() {
    generation++;
    entry = initial = attempt = null;
    form.reset();
    picker.reset();
    images.reset();
    setHours(0);
    setMinutes(0);
    date.value = '';
    $('save-status').textContent = '';
    remove.hidden = true;
    lock(false);
  }

  navigation.register('discard-dialog', { onClose: notifyReady });
  navigation.register('delete-dialog', { blocked: () => saving, guard: () => !saving, onClose: notifyReady });
  remove.onclick = () => {
    $('delete-status').textContent = '';
    navigation.open('delete-dialog');
  };
  confirmDelete.onclick = async () => {
    if (!entry?.revision || saving) return;
    const current = generation;
    const error = $('delete-status');
    const lockDelete = value => {
      lock(value);
      for (const button of deleteDialog.querySelectorAll('button')) button.disabled = value;
    };
    error.textContent = '削除しています…';
    lockDelete(true);
    try {
      await api('/records/delete', { ...entry });
      if (current !== generation) return;
      lockDelete(false);
      await navigation.close('delete-dialog');
      if (current !== generation) return;
      await navigation.close('editor-dialog', { force: true });
      onChanged('学習記録を削除しました。');
    } catch (failure) {
      if (current === generation) {
        lockDelete(false);
        error.textContent = failure.message;
        confirmDelete.focus();
      }
    } finally {
      for (const button of deleteDialog.querySelectorAll('button')) button.disabled = false;
    }
  };
  navigation.register('editor-dialog', {
    blocked: () => saving,
    guard() {
      if (!dirty()) return true;
      navigation.open('discard-dialog');
      return false;
    },
    onClose() {
      reset();
      notifyReady();
    }
  });
  $('discard').onclick = async () => {
    if (await navigation.close('discard-dialog')) await navigation.close('editor-dialog', { force: true });
  };
  for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => navigation.close(button.dataset.close);
  globalThis.TRoomDatePicker.setNavigation(navigation);
  globalThis.TRoomDateWheel.initialize(navigation, () => saving);

  function open(record) {
    if (dialog.open) return;
    reset();
    entry = { id: record?.id || crypto.randomUUID(), revision: record?.revision || 0 };
    remove.hidden = !record;
    $('editor-title').textContent = record ? '学習記録を編集' : '学習を記録';
    date.value = record?.date ?? japanToday();
    if (record) {
      setHours(Math.floor(record.minutes / 60));
      setMinutes(record.minutes % 60);
    }
    subject.value = record?.subject ?? '';
    scope.value = record?.scope ?? '';
    points.value = record?.points ?? '';
    initial = JSON.stringify(values());
    if (navigation.open('editor-dialog')) images.open(record);
  }

  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || !entry) return;
    const error = $('save-status');
    const total = Number(hours.value) * 60 + Number(minutes.value);
    if (!validDate(date.value) || date.value > japanToday()) {
      error.textContent = '今日以前の学習日を選んでください。';
      date.focus();
      return;
    }
    if (total < 1 || total > 1440) {
      error.textContent = '学習時間を1分から24時間で選んでください。';
      minutes.focus();
      return;
    }
    const content = { ...entry, date: date.value, minutes: total, subject: subject.value, scope: scope.value, points: points.value };
    const serialized = JSON.stringify(content);
    if (attempt?.serialized !== serialized) attempt = { serialized, operation: crypto.randomUUID() };
    const current = generation;
    error.textContent = '保存しています…';
    let recordSaved = false;
    lock(true);
    try {
      const { record } = await api('/records', { ...content, operation: attempt.operation });
      if (current !== generation) return;
      entry.revision = record.revision;
      recordSaved = true;
      initial = JSON.stringify(values());
      if (images.pending()) await images.save(record);
      if (current !== generation) return;
      lock(false);
      await navigation.close('editor-dialog', { force: true });
      onChanged('学習記録を保存しました。');
    } catch (failure) {
      if (current === generation) {
        error.textContent = recordSaved ? '記録は保存されました。画像の変更を再試行してください。' : failure.message;
        if (recordSaved) {
          $('image-status').textContent = failure.message;
          images.render();
          remove.hidden = false;
          onChanged('学習記録を保存しました。');
        }
        lock(false);
        save.focus();
      }
    }
  };
  return { open, reset, active };
}
