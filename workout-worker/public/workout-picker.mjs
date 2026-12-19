import { limits } from './domain.mjs';
import { $ } from './workout-dom.mjs';
import { createSelectionPicker } from './selection-wheel.mjs';

export const numberLabels = Object.freeze({ weight: '重量', reps: '回数', sets: 'セット数' });

const firstYear = 1900;
const lastYear = 9999;
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

export function createWorkoutPicker(navigation, blocked) {
  const optionsByControl = new WeakMap();
  const { open, reset, wheel } = createSelectionPicker(navigation, blocked);

  function openNumber(field, initialValue, onSelect) {
    const weight = field === 'weight', label = numberLabels[field];
    const column = wheel({
      key: field, label,
      minimum: 1, maximum: weight ? limits.kg : limits[field],
      initial: weight ? Math.round((initialValue ?? 100) / 100) : initialValue ?? 1,
      text: weight ? value => value + ' kg' : String
    });
    open(label, [column], ([value]) => onSelect(value !== null && weight ? value * 100 : value), weight ? [null] : undefined);
  }

  function openChoice(label, choices, selectedId, onSelect) {
    if (!choices.length) return;
    const column = wheel({
      key: 'choice', label, minimum: 0, maximum: choices.length - 1,
      initial: Math.max(0, choices.findIndex(item => item.id === selectedId)),
      text: index => choices[index].label
    });
    open(label, [column], ([index]) => onSelect(choices[index]));
  }

  function setOptions(control, items, empty) {
    const label = control.dataset.pickerLabel;
    const choices = (empty === undefined ? items : [['', empty], ...items]).map(([id, label]) => ({ id, label }));
    optionsByControl.set(control, choices);
    const update = item => {
      control.value = item?.id ?? '';
      control.textContent = item?.label ?? label + 'を選ぶ';
    };
    update(choices.find(item => item.id === control.value) ?? choices[0]);
    control.disabled = !choices.length;
    control.onclick = () => openChoice(label, optionsByControl.get(control), control.value, item => {
      const current = optionsByControl.get(control).find(choice => choice.id === item.id);
      if (!current || current.id === control.value) return;
      update(current);
      control.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  function openDate(input) {
    const mode = input.dataset.dateWheelMode;
    const picker = globalThis.TRoomDatePicker;
    const draft = picker.parseValue(input.value, mode);
    if (!draft) return;
    let day;
    const resizeDay = () => day?.resize(daysInMonth(draft.year, draft.month));
    const year = wheel({
      key: 'year', label: '年', minimum: firstYear, maximum: lastYear, initial: draft.year,
      text: value => value + '年',
      onChange: value => { draft.year = value; resizeDay(); }
    });
    const month = wheel({
      key: 'month', label: '月', minimum: 1, maximum: 12, initial: draft.month,
      text: value => value + '月',
      onChange: value => { draft.month = value; resizeDay(); }
    });
    const columns = [year, month];
    if (mode === 'date') {
      day = wheel({
        key: 'day', label: '日', minimum: 1, maximum: daysInMonth(draft.year, draft.month), initial: draft.day,
        text: value => value + '日'
      });
      columns.push(day);
    }
    open(mode === 'month' ? '対象月' : '日付', columns, ([year, month, day = 1]) => {
      const value = picker.formatValue({ year, month, day: Math.min(day, daysInMonth(year, month)) }, mode);
      if (input.value === value) return;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  for (const input of document.querySelectorAll('[data-date-wheel-mode]')) {
    input.addEventListener('click', () => openDate(input));
    input.addEventListener('keydown', event => {
      if (event.key === 'Tab') return;
      event.preventDefault();
      if (['Enter', ' '].includes(event.key)) openDate(input);
    });
  }
  return { openNumber, openChoice, setOptions, reset };
}
