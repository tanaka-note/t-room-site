import { japanToday, validDate } from './domain.mjs';
import { createSelectionPicker } from './selection-wheel.mjs';

const $ = id => document.getElementById(id);
export function createNotebookControls(navigation, api, timeSaved, search) {
  let subject, pending = false;
  const picker = createSelectionPicker(navigation, () => pending);
  const fields = [['activity-hours', '時間', 24], ['activity-minutes', '分', 59]];
  function set(id, value, unit) {
    $(id).value = value;
    $(id).textContent = value + unit;
  }

  for (const [id, unit, maximum] of fields) {
    $(id).onclick = () => picker.open(unit, [picker.wheel({
      key: id, label: unit, minimum: 0, maximum, initial: Number($(id).value), text: value => value + unit
    })], ([value]) => set(id, value, unit));
  }

  $('search-subject').onclick = () => {
    const options = search.options;
    picker.open('検索する科目', [picker.wheel({
      key: 'search-subject', label: '科目', minimum: 0, maximum: options.length - 1,
      initial: options.findIndex(item => item.id === search.current()), text: index => options[index].name
    })], ([index]) => search.select(options[index].id));
  };

  let baseline;
  const snapshot = () => [$('activity-date').value, $('activity-hours').value, $('activity-minutes').value, $('activity-scope').value].join('\n');
  const notify = () => document.dispatchEvent(new Event('troom:auto-update-ready'));
  navigation.register('activity-discard-dialog', { onClose: notify });
  navigation.register('activity-dialog', {
    blocked: () => pending,
    guard() {
      if (pending) return false;
      if (snapshot() === baseline) return true;
      navigation.open('activity-discard-dialog');
      return false;
    },
    onClose: notify
  });
  $('activity-discard').onclick = async () => {
    if (await navigation.close('activity-discard-dialog')) await navigation.close('activity-dialog', { force: true });
  };
  globalThis.TRoomDatePicker.setNavigation(navigation);
  globalThis.TRoomDateWheel.initialize(navigation, () => pending);
  const form = $('activity-form');
  const save = form.querySelector('[type=submit]');
  let previous;
  form.onsubmit = async event => {
    event.preventDefault();
    if (pending) return;
    const issue = $('activity-error');
    const date = $('activity-date').value;
    const minutes = Number($('activity-hours').value) * 60 + Number($('activity-minutes').value);
    if (!validDate(date) || date > japanToday() || minutes < 1 || minutes > 1440) {
      issue.textContent = '今日以前の日付と、1分から24時間の学習時間を選んでください。';
      return;
    }
    const values = { subject, date, minutes, scope: $('activity-scope').value.trim(), points: '' };
    const key = JSON.stringify(values);
    if (previous?.key !== key) previous = { key, data: { ...values, id: crypto.randomUUID(), operation: crypto.randomUUID(), revision: 0 } };
    pending = save.disabled = true;
    issue.textContent = '';
    try {
      await api('/notebook-time', previous.data);
      baseline = snapshot();
      pending = save.disabled = false;
      await navigation.close('activity-dialog');
      await timeSaved();
    } catch (error) {
      if (error.name !== 'AbortError') issue.textContent = error.message;
    } finally {
      pending = save.disabled = false;
      document.dispatchEvent(new Event('troom:auto-update-ready'));
    }
  };

  return {
    pending: () => pending,
    reset: () => picker.reset(),
    openTime(id, name) {
      subject = id;
      previous = undefined;
      form.reset();
      $('activity-note').textContent = name;
      $('activity-date').value = japanToday();
      for (const [field, unit] of fields) set(field, 0, unit);
      $('activity-error').textContent = '';
      baseline = snapshot();
      navigation.open('activity-dialog');
    }
  };
}