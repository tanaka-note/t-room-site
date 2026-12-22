const firstYear = 1900;
const lastYear = 9999;
const daysInMonth = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

const dialogId = 'picker-dialog';
const rowHeight = 44;
const radius = 25;
const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

function wheel({ key, label, minimum, maximum, initial, text, onChange }, apply) {
  const column = document.createElement('div');
  column.className = 'picker-column';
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
      const element = document.createElement('div');
      element.style.height = count * rowHeight + 'px';
      element.setAttribute('aria-hidden', 'true');
      fragment.append(element);
    }
    if (virtual) spacer(startIndex - minimum);
    for (let candidate = startIndex; candidate <= end; candidate++) {
      const option = document.createElement('button');
      option.type = 'button';
      option.textContent = text(candidate);
      option.onclick = () => {
        move(candidate);
        column.focus({ preventScroll: true });
      };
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

export function createSelectionPicker(navigation, blocked) {
  const title = document.getElementById('picker-title');
  const container = document.getElementById('picker-columns');
  const alternateButton = document.querySelector('#picker-dialog [data-picker-alternate]');
  let active;

  function reset() {
    active?.columns.forEach(column => column.dispose());
    active = null;
    container.replaceChildren();
  }

  function open(label, columns, commit, alternate) {
    if (active || blocked()) return;
    active = { columns, commit, alternate };
    title.textContent = label + 'を選ぶ';
    if (alternateButton) alternateButton.hidden = !alternate;
    container.replaceChildren(...columns.map(({ column }) => column));
    if (!navigation.open(dialogId)) {
      reset();
      return;
    }
    columns.forEach(column => column.initialize());
    columns[0].column.focus({ preventScroll: true });
  }

  function finish(values) {
    const { commit } = active;
    void navigation.close(dialogId, { after: () => commit(values) });
  }

  function apply() {
    if (!active || blocked()) return;
    finish(selectedValues());
  }

  const selectedValues = () => active?.columns.map(column => column.value());
  navigation.register(dialogId, {
    blocked,
    captureBackdrop: () => ({ selection: active, values: selectedValues() }),
    backdrop(pressed) {
      if (active && pressed?.selection === active && !blocked()) finish(pressed.values);
    },
    onClose: reset
  });
  document.getElementById('picker-done').onclick = apply;
  if (alternateButton) alternateButton.onclick = () => {
    if (active?.alternate && !blocked()) finish(active.alternate);
  };
  const makeWheel = options => wheel(options, apply);

  function openDate(input, label) {
    const mode = input.dataset.dateWheelMode;
    const picker = globalThis.TRoomDatePicker;
    const draft = picker.parseValue(input.value, mode);
    if (!draft) return;
    let day;
    const resizeDay = () => day?.resize(daysInMonth(draft.year, draft.month));
    const year = makeWheel({
      key: 'year', label: '年', minimum: firstYear, maximum: lastYear, initial: draft.year,
      text: value => value + '年',
      onChange: value => { draft.year = value; resizeDay(); }
    });
    const month = makeWheel({
      key: 'month', label: '月', minimum: 1, maximum: 12, initial: draft.month,
      text: value => value + '月',
      onChange: value => { draft.month = value; resizeDay(); }
    });
    const columns = [year, month];
    if (mode === 'date') {
      day = makeWheel({
        key: 'day', label: '日', minimum: 1, maximum: daysInMonth(draft.year, draft.month), initial: draft.day,
        text: value => value + '日'
      });
      columns.push(day);
    }
    open(label || (mode === 'month' ? '対象月' : '日付'), columns, ([year, month, day = 1]) => {
      const value = picker.formatValue({ year, month, day: Math.min(day, daysInMonth(year, month)) }, mode);
      if (input.value === value) return;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  function bindDate(input, label) {
    input.addEventListener('click', () => openDate(input, label));
    input.addEventListener('keydown', event => {
      if (event.key === 'Tab') return;
      event.preventDefault();
      if (['Enter', ' '].includes(event.key)) openDate(input, label);
    });
  }
  return { open, reset, bindDate, wheel: makeWheel };
}
