import { limits } from './domain.mjs';
import { createSelectionPicker } from './selection-wheel.mjs';

export const numberLabels = Object.freeze({ weight: '重量', reps: '回数', sets: 'セット数' });

export function createWorkoutPicker(navigation, blocked) {
  const optionsByControl = new WeakMap();
  const { open, reset, wheel, bindDate } = createSelectionPicker(navigation, blocked);

  function openNumber(field, initialValue, onSelect) {
    const label = numberLabels[field];
    if (field === 'weight') {
      const weights = Array.from({ length: limits.kg }, (_, index) => (index + 1) * 100);
      // Keep the exact saved value available when editing an older record.
      if (initialValue % 100) weights.splice(Math.floor(initialValue / 100), 0, initialValue);
      const column = wheel({
        key: field, label, minimum: 0, maximum: weights.length - 1,
        initial: Math.max(0, weights.indexOf(initialValue)),
        text: index => weights[index] / 100 + ' kg'
      });
      open(label, [column], ([index]) => onSelect(index === null ? null : weights[index]), [null]);
      return;
    }
    const column = wheel({
      key: field, label, minimum: 1, maximum: limits[field], initial: initialValue ?? 1, text: String
    });
    open(label, [column], ([value]) => onSelect(value));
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

  for (const input of document.querySelectorAll('[data-date-wheel-mode]')) bindDate(input);
  return { openNumber, openChoice, setOptions, reset };
}
