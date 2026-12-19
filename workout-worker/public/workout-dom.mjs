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
