import { limits } from './domain.mjs';
import { $, node, button } from './workout-dom.mjs';

export const numberLabels = Object.freeze({ weight: '重量', reps: '回数', sets: 'セット数' });

const dialogId = 'picker-dialog';
const rowHeight = 44;
const firstYear = 1900;
const lastYear = 9999;
const radius = 25;
const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

function wheel({ key, label, minimum, maximum, initial, text, onChange }, apply) {
  const column = node('div', null, 'picker-column');
  column.dataset.wheel = key;
  column.tabIndex = 0;
  column.setAttribute('role', 'listbox');
  column.setAttribute('aria-label', label);
  const virtual = maximum - minimum > 1000;
  column.classList.toggle('picker-virtual', virtual);
  let selected = clamp(initial, minimum, maximum), center, timer;
  let activeOption, startIndex, options = [];

  const value = () => clamp(minimum + Math.round(column.scrollTop / rowHeight), minimum, maximum);
  const optionId = number => 'picker-' + key + '-' + number;

  function render(number) {
    if (center !== undefined && (!virtual || Math.abs(center - number) < 12)) return;
    center = number;
    startIndex = virtual ? Math.max(minimum, number - radius) : minimum;
    const end = virtual ? Math.min(maximum, number + radius) : maximum;
    const fragment = document.createDocumentFragment();
    options = [];
    function spacer(count) {
      const element = node('div');
      element.style.height = count * rowHeight + 'px';
      element.setAttribute('aria-hidden', 'true');
      fragment.append(element);
    }
    if (virtual) spacer(startIndex - minimum);
    for (let candidate = startIndex; candidate <= end; candidate++) {
      const option = button(text(candidate), () => {
        move(candidate);
        column.focus({ preventScroll: true });
      });
      option.id = optionId(candidate);
      option.tabIndex = -1;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      if (virtual) {
        option.setAttribute('aria-posinset', String(candidate - minimum + 1));
        option.setAttribute('aria-setsize', String(maximum - minimum + 1));
      }
      options.push(option);
      fragment.append(option);
    }
    if (virtual) spacer(maximum - end);
    const top = column.scrollTop;
    column.replaceChildren(fragment);
    if (virtual) column.scrollTo({ top, behavior: 'instant' });
  }

  function select(number) {
    const option = options[number - startIndex];
    if (activeOption !== option) {
      activeOption?.setAttribute('aria-selected', 'false');
      option.setAttribute('aria-selected', 'true');
      column.setAttribute('aria-activedescendant', option.id);
      activeOption = option;
    }
    if (selected === number) return;
    selected = number;
    onChange?.(number);
  }

  function move(number) {
    clearTimeout(timer);
    number = clamp(number, minimum, maximum);
    render(number);
    column.scrollTo({ top: (number - minimum) * rowHeight, behavior: 'instant' });
    select(number);
  }

  column.addEventListener('wheel', event => {
    if (!event.deltaY) return;
    event.preventDefault();
    move(value() + Math.sign(event.deltaY));
  }, { passive: false });
  column.addEventListener('scroll', () => {
    if (!column.isConnected) return;
    if (virtual) render(value());
    clearTimeout(timer);
    timer = setTimeout(() => move(value()), 80);
  }, { passive: true });
  column.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      apply();
      return;
    }
    const steps = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 };
    if (!Object.hasOwn(steps, event.key) && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? minimum : event.key === 'End' ? maximum : value() + steps[event.key];
    move(next);
  });
  return {
    column, value,
    initialize: () => move(selected),
    resize(max) {
      if (max === maximum) return;
      const current = value();
      maximum = max;
      center = undefined;
      move(current);
    },
    dispose: () => clearTimeout(timer)
  };
}

export function createWorkoutPicker(navigation, blocked) {
  const optionsByControl = new WeakMap();
  let active;

  function reset() {
    active?.columns.forEach(column => column.dispose());
    active = null;
    $('picker-columns').replaceChildren();
  }

  function open(label, columns, commit, allowNoWeight = false) {
    if (active || blocked()) return;
    active = { columns, commit };
    $('picker-title').textContent = label + 'を選ぶ';
    $('no-weight').hidden = !allowNoWeight;
    $('picker-columns').replaceChildren(...columns.map(({ column }) => column));
    if (!navigation.open(dialogId)) {
      reset();
      return;
    }
    columns.forEach(column => column.initialize());
    columns[0].column.focus({ preventScroll: true });
  }

  function apply(withoutWeight = false) {
    if (!active || blocked()) return;
    const { columns, commit } = active;
    const values = withoutWeight ? [null] : columns.map(column => column.value());
    void navigation.close(dialogId, { after: () => commit(values) });
  }

  function openNumber(field, initialValue, onSelect) {
    const weight = field === 'weight', label = numberLabels[field];
    const column = wheel({
      key: field, label,
      minimum: 1, maximum: weight ? limits.kg : limits[field],
      initial: weight ? Math.round((initialValue ?? 100) / 100) : initialValue ?? 1,
      text: weight ? value => value + ' kg' : String
    }, apply);
    open(label, [column], ([value]) => onSelect(value !== null && weight ? value * 100 : value), weight);
  }

  function openChoice(label, choices, selectedId, onSelect) {
    if (!choices.length) return;
    const column = wheel({
      key: 'choice', label, minimum: 0, maximum: choices.length - 1,
      initial: Math.max(0, choices.findIndex(item => item.id === selectedId)),
      text: index => choices[index].label
    }, apply);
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
    }, apply);
    const month = wheel({
      key: 'month', label: '月', minimum: 1, maximum: 12, initial: draft.month,
      text: value => value + '月',
      onChange: value => { draft.month = value; resizeDay(); }
    }, apply);
    const columns = [year, month];
    if (mode === 'date') {
      day = wheel({
        key: 'day', label: '日', minimum: 1, maximum: daysInMonth(draft.year, draft.month), initial: draft.day,
        text: value => value + '日'
      }, apply);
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
  navigation.register(dialogId, { blocked, backdrop: () => apply(), onClose: reset });
  $('picker-done').onclick = () => apply();
  $('no-weight').onclick = () => apply(true);
  return { openNumber, openChoice, setOptions, reset };
}
