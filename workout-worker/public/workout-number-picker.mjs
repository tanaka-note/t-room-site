import { limits } from './domain.mjs';
import { $, node, button } from './workout-dom.mjs';

export const numberLabels = Object.freeze({ weight: '重量', reps: '回数', sets: 'セット数' });

function numericColumn({ label, minimum, maximum, initial, display }) {
  const column = node('div', null, 'number-wheel');
  column.tabIndex = 0;
  column.setAttribute('role', 'listbox');
  column.setAttribute('aria-label', label);
  const value = () => Math.min(maximum, Math.max(minimum, minimum + Math.round(column.scrollTop / 44)));
  const select = () => {
    const active = column.children[value() - minimum];
    column.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    active?.setAttribute('aria-selected', 'true');
    if (active) column.setAttribute('aria-activedescendant', active.id);
  };
  const scroll = number => { column.scrollTop = (number - minimum) * 44; select(); };
  const fragment = document.createDocumentFragment();
  for (let number = minimum; number <= maximum; number++) {
    const item = button(display(number), () => scroll(number));
    item.tabIndex = -1;
    item.id = 'wheel-' + label + '-' + number;
    item.setAttribute('role', 'option');
    item.setAttribute('aria-selected', 'false');
    fragment.append(item);
  }
  column.append(fragment);
  column.onscroll = select;
  column.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); $('number-done').click(); return; }
    const steps = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 };
    if (!Object.hasOwn(steps, event.key) && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? minimum : event.key === 'End' ? maximum : value() + steps[event.key];
    scroll(Math.min(maximum, Math.max(minimum, next)));
  };
  return { column, value, initialize: () => scroll(initial) };
}

export function createNumberPicker(navigation) {
  let active;

  function reset() {
    active = null;
    $('number-columns').replaceChildren();
  }

  function open(field, initialValue, onSelect) {
    if (active) return;
    const weight = field === 'weight';
    const columns = weight ? [
      numericColumn({ label: 'kg', minimum: 0, maximum: limits.kg, initial: Math.floor((initialValue ?? 100) / 100), display: value => value + ' kg' }),
      numericColumn({ label: '小数', minimum: 0, maximum: 99, initial: (initialValue ?? 0) % 100, display: value => '.' + String(value).padStart(2, '0') })
    ] : [numericColumn({ label: numberLabels[field], minimum: 1, maximum: limits[field], initial: initialValue ?? 1, display: String })];
    const selection = { field, columns, onSelect };
    active = selection;
    $('number-title').textContent = numberLabels[field] + 'を選ぶ';
    $('no-weight').hidden = !weight;
    $('number-columns').replaceChildren(...columns.map(item => item.column));
    if (!navigation.open('number-dialog')) {
      reset();
      return;
    }
    requestAnimationFrame(() => {
      if (active !== selection) return;
      columns.forEach(item => item.initialize());
      columns[0].column.focus({ preventScroll: true });
    });
  }

  async function select(withoutWeight = false) {
    if (!active) return;
    const { field, columns, onSelect } = active;
    const [whole, fraction] = columns;
    const value = withoutWeight ? null : field === 'weight' ? whole.value() * 100 + fraction.value() : whole.value();
    if (field === 'weight' && value === 0) {
      $('number-title').textContent = '0より大きい重量か「重量なし」を選んでください';
      return;
    }
    if (await navigation.close('number-dialog')) onSelect(value);
  }

  navigation.register('number-dialog', { onClose: reset });
  $('number-done').onclick = () => select();
  $('no-weight').onclick = () => select(true);
  return { open, reset };
}
