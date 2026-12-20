import { SUBJECTS, durationLabel } from './domain.mjs';
import { LEGACY_FOLDER } from './notebook-folders.mjs';
import { button, children, element, folderList, folderPath } from './notebook-library.mjs';

const $ = id => document.getElementById(id);
const total = records => records.reduce((sum, item) => sum + item.minutes, 0);

export function pageCount(count, shown) {
  return count ? '古い順 · ' + shown + ' / ' + count + '件を表示' : '書き込みはまだありません';
}

export function notebookPage({ route, all, notes, sessions, message, failure, editor, actions: callbacks }) {
  const { book, openFolder, openIndex, addEntry, store, renderEntry, openTime, showMore } = callbacks;
  const shell = element('section', null, 'book-shell');
  const header = element('header', null, 'book-header');
  const title = element('div');
  const trail = element('nav', null, 'book-path book-back');
  if (route.folder) {
    trail.append(button(SUBJECTS[route.subject], () => book(route.subject), 'link-button'));
    for (const folder of folderPath(route.subject, route.folder)) {
      trail.append(element('span', '/'), button(folder.name, () => openFolder(folder.id), 'link-button'));
    }
  } else trail.append(element('span', '社会保険労務士 / 科目別ノート'));
  const isRoot = !route.folder && !route.note;
  const shown = isRoot ? all.slice(0, route.limit) : all;
  const caption = element('p', isRoot ? pageCount(all.length, shown.length) : all.length + '件の書き込み · 古い順');
  caption.id = 'book-page-count';
  title.append(trail, element('h1', !route.note && route.folder ? folderPath(route.subject, route.folder).at(-1)?.name : SUBJECTS[route.subject]), caption);
  const actions = element('div', null, 'book-actions');
  const index = button('ノートの目次', openIndex, 'outline');
  index.id = 'book-index';
  actions.append(index);
  if (!route.note && route.folder !== LEGACY_FOLDER) actions.append(button(isRoot ? 'フォルダを選んで追記' : '＋ このフォルダに追記', isRoot ? openIndex : addEntry, 'primary'));
  header.append(title, actions);

  const column = element('div', null, 'note-column'), layout = element('div', null, 'book-workspace');
  if (!route.note && route.folder && children(route.subject, route.folder).length) {
    const sub = element('section', null, 'sheet subfolder-panel');
    sub.append(element('h2', 'サブフォルダ'), folderList(route.subject, route.folder, notes, null, openFolder));
    column.append(sub);
  }
  const sheet = element('article', null, 'sheet'), body = element('div', null, 'entries');
  body.id = 'entries';
  const bar = element('div', null, 'sheet-tools');
  const tools = element('div', null, 'tools-set');
  const upload = element('input');
  upload.type = 'file';
  upload.accept = 'image/png,image/jpeg,image/webp,image/gif,image/avif,image/heic,image/heif,.heic,.heif';
  upload.multiple = true;
  upload.hidden = true;
  let target;
  const toolbarAction = (kind, name) => {
    const control = button(name, () => {
      target = editor.getPosition(body);
      if (!target.host && route.folder && !route.note && route.folder !== LEGACY_FOLDER) {
        addEntry();
        target = editor.getPosition($('entries'));
      }
      if (!target.host) return;
      if (kind === 'image') upload.click();
      else editor.insert(target.host, target.range, [{ type: kind, text: '' }]);
    }, 'sheet-tool');
    control.title = 'カーソル位置に' + name + 'を挿入';
    control.onmousedown = event => event.preventDefault();
    return control;
  };
  if (route.folder !== LEGACY_FOLDER) tools.append(toolbarAction('text', '本文'), toolbarAction('heading', '見出し'), toolbarAction('image', '画像'));
  upload.onchange = () => { if (target?.host) void editor.insertImages(target.host, target.range, upload.files); upload.value = ''; };
  const status = element('span', message || '変更を自動保存', 'save-state');
  status.id = 'save-state';
  status.toggleAttribute('data-error', failure);
  const retry = button('保存を再試行', () => void store.retry(), 'sheet-tool');
  retry.id = 'save-retry';
  retry.hidden = !failure;
  bar.append(tools, upload, retry, status);
  for (const entry of shown) body.append(renderEntry(entry));
  if (!shown.length) body.append(element('p', isRoot ? '目次から学習したフォルダを開いて、ノートを追加できます。' : 'このフォルダには、まだ書き込みがありません。', 'empty-book'));
  if (isRoot) {
    const more = element('footer', null, 'end-of-sheet book-window-end');
    more.id = 'notebook-pagination';
    more.hidden = shown.length >= all.length;
    more.append(button('さらにひらく', () => showMore(route.limit + 20), 'outline'), button('全て開く', () => showMore(all.length), 'outline'));
    body.append(more);
  }
  sheet.append(bar, body);
  column.append(sheet);
  const rail = element('aside', null, 'book-rail');
  const indexPanel = element('section', null, 'side-panel folder-index-card');
  indexPanel.append(element('h2', 'ノートの目次'), folderList(route.subject, null, notes, route.folder, openFolder));
  const time = element('section', null, 'side-panel');
  const own = sessions.filter(item => item.subject === route.subject);
  time.append(element('h2', 'この科目の学習時間'), element('p', durationLabel(total(own)), 'duration-summary'),
    element('p', own.length + '件の学習記録', 'duration-caption'),
    button('＋ 学習を記録', () => openTime(route.subject, SUBJECTS[route.subject]), 'outline'));
  const recent = element('ul', null, 'note-sessions');
  for (const item of own.slice(0, 3)) {
    const li = element('li');
    li.append(element('time', item.date.replaceAll('-', '/')), element('strong', durationLabel(item.minutes)), element('span', item.scope));
    recent.append(li);
  }
  time.append(recent);
  rail.append(indexPanel, time);
  layout.append(column, rail);
  shell.append(header, layout);
  return shell;
}
