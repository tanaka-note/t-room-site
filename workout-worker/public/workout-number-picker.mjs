import { limits } from './domain.mjs';
import { $, node, button } from './workout-dom.mjs';

export const numberLabels = Object.freeze({ weight: '重量', reps: '回数', sets: 'セット数' });

const optionHeight = 44;

function wheelColumn({ label, minimum, maximum, initial, display }) {
  const column = node('div', null, 'number-wheel');
  column.tabIndex = 0;
  column.setAttribute('role', 'listbox');
  column.setAttribute('aria-label', label);
  const clamp = number => Math.min(maximum, Math.max(minimum, number));
  const value = () => clamp(minimum + Math.round(column.scrollTop / optionHeight));
  const select = () => {
    const active = column.children[value() - minimum];
    const previous = column.querySelector('[aria-selected="true"]');
    if (previous === active) return;
    previous?.setAttribute('aria-selected', 'false');
    active?.setAttribute('aria-selected', 'true');
    if (active) column.setAttribute('aria-activedescendant', active.id);
  };
  const scroll = number => {
    column.scrollTo({ top: (clamp(number) - minimum) * optionHeight, behavior: 'instant' });
    select();
  };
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
  // Match the date wheel: one option per mouse wheel event, native snapping for touch.
  column.addEventListener('wheel', event => {
    if (!event.deltaY) return;
    event.preventDefault();
    scroll(value() + Math.sign(event.deltaY));
  }, { passive: false });
  let scrollTimer;
  column.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(select, 80);
  }, { passive: true });
  column.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); $('number-done').click(); return; }
    const steps = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 };
    if (!Object.hasOwn(steps, event.key) && !['Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? minimum : event.key === 'End' ? maximum : value() + steps[event.key];
    scroll(next);
  };
  return { column, value, initialize: () => scroll(initial) };
}

export function createWorkoutPicker(navigation) {
  let active;

  function reset() {
    active = null;
    $('number-columns').replaceChildren();
  }

  function open(label, options, onSelect, allowNoWeight = false) {
    if (active) return;
    const picker = wheelColumn({ label, ...options });
    active = { picker, onSelect };
    $('number-title').textContent = label + 'を選ぶ';
    $('no-weight').hidden = !allowNoWeight;
    $('number-columns').replaceChildren(picker.column);
    if (!navigation.open('number-dialog')) {
      reset();
      return;
    }
    picker.initialize();
    picker.column.focus({ preventScroll: true });
  }

  function openNumber(field, initialValue, onSelect) {
    const weight = field === 'weight';
    open(numberLabels[field], {
      minimum: 1,
      maximum: weight ? limits.kg : limits[field],
      initial: weight ? Math.round((initialValue ?? 100) / 100) : initialValue ?? 1,
      display: weight ? value => value + ' kg' : String
    }, value => onSelect(value !== null && weight ? value * 100 : value), weight);
  }

  function openExercise(choices, selectedId, onSelect) {
    if (!choices.length) return;
    open('種目', {
      minimum: 0,
      maximum: choices.length - 1,
      initial: Math.max(0, choices.findIndex(item => item.id === selectedId)),
      display: index => choices[index].label
    }, index => onSelect(choices[index]));
  }

  async function select(withoutWeight = false) {
    if (!active) return;
    const { picker, onSelect } = active;
    const value = withoutWeight ? null : picker.value();
    if (await navigation.close('number-dialog')) onSelect(value);
  }

  navigation.register('number-dialog', { backdrop: () => select(), onClose: reset });
  $('number-done').onclick = () => select();
  $('no-weight').onclick = () => select(true);
  return { openNumber, openExercise, reset };
}
