
import { FOLDERS, LEGACY_FOLDER, folderFor } from './notebook-folders.mjs';

export const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
};

export function button(label, action, className) {
  const node = element('button', label, className);
  node.type = 'button';
  node.onclick = action;
  return node;
}

export function folderPath(subject, id) {
  if (id === LEGACY_FOLDER) return [{ id, name: '旧版の学習記録' }];
  const path = [];
  for (let folder = folderFor(id, subject); folder; folder = folderFor(folder.parent, subject)) path.unshift(folder);
  return path;
}

export const folderLabel = (subject, id) => folderPath(subject, id).map(folder => folder.name).join(' / ');
export const children = (subject, parent) => FOLDERS.filter(folder => folder.subject === subject && folder.parent === parent);

export function folderList(subject, parent, entries, current, open) {
  const list = element('nav', null, 'folder-list');
  list.setAttribute('aria-label', parent ? 'サブフォルダ' : 'ノートの目次');
  const counts = new Map();
  for (const entry of entries) {
    if (entry.subject !== subject) continue;
    for (const folder of folderPath(subject, entry.folder)) counts.set(folder.id, (counts.get(folder.id) || 0) + 1);
  }
  const folders = children(subject, parent);
  if (!parent && counts.has(LEGACY_FOLDER)) folders.push({ id: LEGACY_FOLDER, name: '旧版の学習記録' });
  for (const folder of folders) {
    const control = button(null, () => open(folder.id), 'folder-choice');
    const icon = element('span', null, 'folder-icon');
    icon.setAttribute('aria-hidden', 'true');
    if (current === folder.id) control.setAttribute('aria-current', 'location');
    control.append(icon, element('strong', folder.name), element('span', counts.get(folder.id) || 0, 'folder-count'));
    list.append(control);
  }
  return list;
}
