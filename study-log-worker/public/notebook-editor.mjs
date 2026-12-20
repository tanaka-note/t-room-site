
export function createNotebookEditor({ element, button, change, openImage, resolveImage, saveImage, report }) {
  let lastHost, lastRange;
  const blockTag = { title: 'h2', heading: 'h3', text: 'p' };

  function bookmark(host) {
    const selection = getSelection();
    if (!selection.rangeCount || !host.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
    lastHost = host;
    lastRange = selection.getRangeAt(0).cloneRange();
  }

  function focus(host, target, toEnd = false) {
    if (!host.isConnected) return;
    host.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(target);
    range.collapse(!toEnd);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    bookmark(host);
  }

  function blockElement(block, host) {
    if (block.type === 'image') {
      const figure = element('figure');
      figure.contentEditable = 'false';
      figure.dataset.asset = block.asset;
      figure.dataset.name = block.name;
      const caption = element('figcaption', block.name);
      const image = element('img');
      image.alt = block.name;
      const open = button(null, () => openImage(host.dataset.entry, block), 'attachment-open');
      open.setAttribute('aria-label', block.name + 'を拡大');
      open.append(image);
      figure.append(open, caption);
      resolveImage(host.dataset.entry, block.asset).then(url => {
        if (url) image.src = url;
        else caption.textContent = block.name + '（画像を表示できません）';
      });
      return figure;
    }
    if (block.type === 'review') {
      const line = element('div', null, 'review-line');
      line.contentEditable = 'false';
      const label = element('label');
      const check = element('input');
      check.type = 'checkbox';
      check.checked = block.done;
      check.disabled = host.contentEditable === 'false';
      check.onchange = () => change(host);
      label.append(check, element('span', block.text));
      line.append(label);
      return line;
    }
    const node = element(blockTag[block.type] || 'p', block.text || '');
    node.dataset.placeholder = block.type === 'title' ? '見出し（任意）' :
      block.type === 'heading' ? '見出しを書く' : 'ここから書き始める';
    return node;
  }

  function serialize(host) {
    return [...host.childNodes].flatMap(node => {
      if (node.nodeType === Node.TEXT_NODE) return node.textContent ? [{ type: 'text', text: node.textContent }] : [];
      if (node.tagName === 'FIGURE' && node.dataset.asset) {
        return [{ type: 'image', asset: node.dataset.asset, name: node.dataset.name }];
      }
      if (node.classList?.contains('review-line')) {
        return [{ type: 'review', text: node.querySelector('span').textContent, done: node.querySelector('input').checked }];
      }
      const type = node.tagName === 'H2' ? 'title' : node.tagName === 'H3' ? 'heading' : 'text';
      return [{ type, text: (node.innerText || node.textContent || '').replace(/\n$/, '') }];
    });
  }

  function insert(host, position, entries) {
    const inserted = entries.map(block => blockElement(block, host));
    const caret = position?.cloneRange();
    if (caret) caret.collapse(false);
    let point, nextText;
    if (caret?.endContainer === host) point = host.childNodes[caret.endOffset] || null;
    else if (caret && host.contains(caret.endContainer)) {
      let current = caret.endContainer;
      while (current.parentNode !== host) current = current.parentNode;
      point = current.nextSibling;
      if (current.nodeName !== 'FIGURE' && !current.classList?.contains('review-line')) {
        const first = document.createRange(), last = document.createRange();
        first.selectNodeContents(current);
        first.setEnd(caret.endContainer, caret.endOffset);
        last.selectNodeContents(current);
        last.setStart(caret.endContainer, caret.endOffset);
        const left = first.toString();
        const right = last.toString();
        if (left || current.nodeName === 'H2') current.textContent = left;
        else current.remove();
        if (right) nextText = blockElement({ type: 'text', text: right }, host);
      }
    }
    for (const child of inserted) host.insertBefore(child, point || null);
    if (nextText) host.insertBefore(nextText, point || null);
    if (entries[0].type === 'image' && !nextText) {
      nextText = point?.tagName === 'P' ? point : blockElement({ type: 'text' }, host);
      if (nextText !== point) host.insertBefore(nextText, point || null);
    }
    change(host);
    focus(host, entries[0].type === 'image' ? nextText : inserted[0]);
  }

  function getPosition(container) {
    const host = lastHost && container.contains(lastHost) ? lastHost : [...container.querySelectorAll('.entry-copy[contenteditable=true]')].at(-1);
    const range = host === lastHost && lastRange && host.contains(lastRange.commonAncestorContainer) ? lastRange.cloneRange() : null;
    return { host, range };
  }

  async function insertImages(host, range, files) {
    const valid = [...files].filter(file => ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif', 'image/heic', 'image/heif'].includes(file.type) || /\.hei[cf]$/i.test(file.name));
    if (!valid.length) {
      report('対応する画像ファイルを選んでください。', true);
      return;
    }
    report('画像を読み込み中…');
    const images = [];
    for (const file of valid) {
      try { images.push(await saveImage(host.dataset.entry, file)); }
      catch { report('画像を保存できませんでした。', true); }
    }
    if (images.length) insert(host, range, images);
  }

  function render(entry) {
    const host = element('div', null, 'entry-copy');
    host.setAttribute('contenteditable', entry.readonly ? 'false' : 'true');
    if (!entry.readonly) host.setAttribute('role', 'textbox');
    host.setAttribute('aria-multiline', 'true');
    host.setAttribute('aria-label', entry.date + 'の書き込み');
    host.dataset.entry = entry.id;
    host.spellcheck = false;
    host.append(...entry.blocks.map(block => blockElement(block, host)));
    host.oninput = () => { bookmark(host); change(host); };
    host.oncompositionend = () => change(host);
    host.onfocus = () => bookmark(host);
    host.onpaste = event => {
      if (entry.readonly) return;
      event.preventDefault();
      bookmark(host);
      const images = [...event.clipboardData.files].filter(file => file.type.startsWith('image/'));
      if (images.length) void insertImages(host, lastRange?.cloneRange(), images);
      else document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
    };
    host.ondragover = event => event.preventDefault();
    host.ondrop = event => {
      event.preventDefault();
      const files = [...(event.dataTransfer?.files || [])];
      if (!entry.readonly && files.length) { bookmark(host); void insertImages(host, lastRange?.cloneRange(), files); }
    };
    return host;
  }

  document.addEventListener('selectionchange', () => {
    const origin = getSelection()?.anchorNode;
    const host = (origin?.nodeType === Node.TEXT_NODE ? origin.parentElement : origin)?.closest?.('.entry-copy[contenteditable=true]');
    if (host) bookmark(host);
  });

  return { render, serialize, focus, getPosition, insert, insertImages };
}
