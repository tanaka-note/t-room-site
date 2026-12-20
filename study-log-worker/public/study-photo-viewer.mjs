import { createPhotoViewer } from './diary-photo-viewer.js';

const $ = id => document.getElementById(id);
const photoPath = (record, image) => '/records/' + record + '/images/' + image;
const fileSize = bytes => bytes >= 1024 * 1024
  ? (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  : Math.max(1, Math.round(bytes / 1024)) + ' KB';

export function createStudyPhotoViewer(navigation, api, path = (entry, image) => photoPath(entry.id, image)) {
  const nodes = {
    dialog: $('study-photo-dialog'), shell: $('study-photo-shell'), stage: $('study-photo-stage'),
    image: $('photo-viewer-image'), status: $('study-photo-status'), date: $('study-photo-date'),
    title: $('study-photo-title'), file: $('study-photo-file'), zoomReset: $('study-photo-zoom'),
    downloadOriginal: $('study-photo-download')
  };
  const selection = { photos: [], index: 0 };
  const loads = new WeakMap();
  let scope;

  function releaseImage(element) {
    const item = loads.get(element);
    if (!item) return;
    item.controller.abort();
    if (item.url) URL.revokeObjectURL(item.url);
    loads.delete(element);
  }

  const viewer = createPhotoViewer({
    nodes, selection, formatDate: value => value || '', formatBytes: fileSize, releaseImage,
    loadImage(element, photo) {
      const item = { controller: new AbortController() };
      loads.set(element, item);
      void api(path(photo.entry, photo.id), undefined, { signal: item.controller.signal, blob: true })
        .then(blob => {
          if (loads.get(element) !== item) return;
          item.url = URL.createObjectURL(blob);
          element.src = item.url;
        }).catch(() => { if (loads.get(element) === item) element.onerror?.(); });
    },
    async downloadPhoto(photo) {
      const blob = await api(path(photo.entry, photo.id), undefined, { signal: scope.signal, blob: true });
      if (!nodes.dialog.open) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = photo.fileName;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  });
  viewer.bind();

  function reset() {
    scope?.abort();
    scope = null;
    viewer.cancelLoad();
    nodes.image.removeAttribute('src');
    nodes.image.hidden = true;
    selection.photos = [];
  }

  navigation.register(nodes.dialog.id, { onClose: reset });
  return {
    reset,
    open(record, images, id) {
      if (nodes.dialog.open || !navigation.open(nodes.dialog.id)) return;
      scope = new AbortController();
      selection.photos = images.map(image => ({
        ...image, entry: record, entryDate: record.date, entryTitle: '学習画像', originalSize: image.bytes
      }));
      selection.index = selection.photos.findIndex(photo => photo.id === id);
      viewer.render();
    }
  };
}
