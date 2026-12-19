export const $ = id => document.getElementById(id);

export function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content != null) element.textContent = content;
  if (className) element.className = className;
  return element;
}
export function button(label, action, className) {
  const element = node('button', label, className);
  element.type = 'button';
  element.onclick = action;
  return element;
}
export function selectOptions(select, items, empty) {
  const current = select.value;
  select.replaceChildren(...(empty === undefined ? [] : [new Option(empty, '')]), ...items.map(([value, label]) => new Option(label, value)));
  if ([...select.options].some(option => option.value === current)) select.value = current;
}
