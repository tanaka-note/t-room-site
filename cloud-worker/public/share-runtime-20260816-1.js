const token = location.pathname.match(/\/cloud\/share\/([A-Za-z0-9_-]{43})\/?$/)?.[1] || "";
const API = `/cloud/api/public/shares/${token}`;
const DOUBLE_TAP_SEEK_SECONDS = 10;
const DOUBLE_TAP_SEEK_CONTROLS_HOLD_MS = 900;
const state = { info: null, targetKey: null, targetType: "", rootId: null, folderId: null, folderSelectionCount: 0, folderKeys: new Map(), path: [], folders: [], files: [], sort: "updated", sortDirection: "desc", sortUsesTypeDefaults: true, listMode: false, selected: null, selectedFiles: new Map(), selectionAnchorId: null, selectionCursorId: null, selecting: false, selectionHistoryActive: false, selectionClearBackPending: false, previewUrl: "", previewMediaToken: "", previewPlayer: null, previewPlaybackMode: "off", previewGeneration: 0, previewOrientationGeneration: 0, previewVideoFullscreenActive: false, previewHistoryActive: false, previewTapCandidate: null, previewLastPointerType: "mouse", previewDoubleTapSeekTimer: 0, previewDoubleTapSeekSequence: 0, handlingPopState: false, historyReady: false, downloadActive: false, downloadAbort: null, wakeLock: null };
let previewPhotoShare, selectionPhotoShare;
Object.assign(state, {query:"", kind:"", cards:new Map(), thumbnailTasks:new Map(), thumbnailActive:0,
  thumbnailGeneration:0, thumbnailFrame:0, thumbnailTimer:0, thumbnailRepairActive:0, expiryTimer:0, loadGeneration:0,
  previewClosePending:false, previewOrigin:null});
const $ = (selector) => document.querySelector(selector);
const PASSWORD_VISIBILITY_ICONS = `
  <svg class="password-eye password-eye-open" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"></path><circle cx="12" cy="12" r="2.5"></circle></svg>
  <svg class="password-eye password-eye-closed" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"></path><path d="M4 4l16 16"></path></svg>`;

document.addEventListener("DOMContentLoaded", initialize);

async function initialize() {
  bindEvents();
  await restoreInstalledAppPortrait();
  if (!token) return failUnlock("共有URLを確認してください。");
  try {
    state.info = await api("");
    state.targetType = state.info.targetType;
    $("#share-expiry").textContent = `有効期限：${formatEpoch(state.info.expiresAt)}`;
  } catch (error) {
    $("#unlock-copy").textContent = "この共有URLは利用できません。";
    failUnlock(error.message);
    $("#share-password").disabled = true;
    $("#unlock-form button[type=submit]").disabled = true;
  }
}

function bindEvents() {
  bindPasswordVisibilityToggles();
  const photoShare = globalThis.TlainIPhonePhotoShare;
  previewPhotoShare = photoShare?.create({
    read: readSharedPhoto,
    report: message => {
      const status = $("#shared-photo-save-status");
      status.textContent = message;
      status.hidden = !message;
    },
    onShared: reportSharedPhotos
  });
  selectionPhotoShare = photoShare?.create({
    read: readSharedPhoto,
    report: message => {
      const status = $("#shared-selection-save-status");
      status.textContent = message;
      status.hidden = !message;
    },
    onShared: reportSharedPhotos
  });
  document.addEventListener("troom:before-auto-update", (event) => {
    if (state.downloadActive || selectionPhotoShare?.active || document.querySelector("dialog[open]")) event.preventDefault();
  });
  $("#unlock-form").addEventListener("submit", unlockShare);
  $("#download-button").addEventListener("click", downloadSelected);
  $("#share-selection-clear").addEventListener("click", clearSelectionWithoutRefresh);
  $("#share-selection-all").addEventListener("click", selectAllSharedFiles);
  $("#share-selection-download").addEventListener("click", downloadFileSelection);
  $("#share-selection-cancel").addEventListener("click", cancelSharedDownloads);
  document.querySelectorAll("#share-sort-controls [data-sort-key]").forEach((button) => button.addEventListener("click", () => changeSharedSort(button.dataset.sortKey)));
  $("#share-display-toggle").addEventListener("click", () => {
    state.listMode = !state.listMode;
    renderSortedItems();
  });
  $("#preview-stage").addEventListener("pointerup", rememberSharedPreviewPointerType);
  $("#preview-stage").addEventListener("click", handleSharedPreviewVideoTap);
  $("#preview-stage").addEventListener("dblclick", suppressSharedPreviewVideoDoubleClick);
  $("#share-download-retry-wake").addEventListener("click", requestDownloadWakeLock);
  $("#share-keep-screen-awake").addEventListener("change", async (event) => {
    if (event.target.checked && state.downloadActive) await requestDownloadWakeLock();
    else await releaseDownloadWakeLock();
  });
  document.addEventListener("visibilitychange", handleDownloadVisibility);
  document.addEventListener("keydown", handleSelectionKeydown);
  document.addEventListener("keydown", handleSharedPreviewKeydown);
  document.addEventListener("fullscreenchange", handleSharedPreviewFullscreenOrientationChange);
  document.addEventListener("webkitfullscreenchange", handleSharedPreviewFullscreenOrientationChange);
  window.addEventListener("pageshow", enforceSharedFolderPortraitOrientation);
  window.addEventListener("orientationchange", enforceSharedFolderPortraitOrientation);
  document.addEventListener("visibilitychange", enforceSharedFolderPortraitOrientation);
  window.addEventListener("popstate", handleShareHistoryNavigation);
  $("#history-button").addEventListener("click", openHistory);
  document.querySelectorAll(".close").forEach((button) => button.addEventListener("click", () => button.closest("dialog").id === "preview-dialog" ? requestPreviewClose() : button.closest("dialog").close()));
  $("#preview-dialog").addEventListener("close", handlePreviewClosed);
  $("#preview-dialog").addEventListener("cancel", event => { event.preventDefault(); requestPreviewClose(); });
  $("#preview-dialog").addEventListener("click", event => {
    if (event.target !== event.currentTarget) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) requestPreviewClose();
  });
  $("#share-search").addEventListener("input", event => { state.query = event.target.value.trim(); filterSharedItems(); });
  $("#share-search-clear").addEventListener("click", () => { state.query = ""; $("#share-search").value = ""; filterSharedItems(); $("#share-search").focus({ preventScroll: true }); });
  $("#share-kind").addEventListener("change", event => { state.kind = event.target.value; filterSharedItems(); });
  window.addEventListener("scroll", queueShareThumbnails, {passive:true});
  window.addEventListener("resize", queueShareThumbnails, {passive:true});
  document.addEventListener("visibilitychange", queueShareThumbnails);
  window.addEventListener("pagehide", () => invalidateShare());
}

function bindPasswordVisibilityToggles() {
  document.querySelectorAll(".password-visibility-toggle[data-password-target]").forEach((button) => {
    const input = document.getElementById(button.dataset.passwordTarget);
    if (!input) return;
    button.innerHTML = PASSWORD_VISIBILITY_ICONS;
    const sync = () => {
      const visible = input.type === "text";
      const label = visible ? "パスワードを隠す" : "パスワードを表示";
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", String(visible));
      button.title = label;
    };
    sync();
    button.addEventListener("click", () => {
      input.type = input.type === "password" ? "text" : "password";
      sync();
    });
  });
}

async function unlockShare(event) {
  event.preventDefault();
  const generation = state.loadGeneration;
  const button = event.submitter || $("#unlock-form button[type='submit']");
  button.disabled = true;
  failUnlock("");
  try {
    const password = $("#share-password").value;
    const authProof = await TRoomCrypto.deriveShareAuthProof(state.info, password);
    await api("/unlock", { method: "POST", body: JSON.stringify({ authProof }) });
    const unlocked = await TRoomCrypto.unlockShareKey(state.info, password);
    if (generation !== state.loadGeneration) return;
    state.targetKey = unlocked.targetKey;
    $("#share-password").value = "";
    $("#unlock-view").hidden = true;
    $("#browser-view").hidden = false;
    await loadItems(null, null, { historyMode: "replace" });
  } catch (error) {
    failUnlock(error.message.includes("復号") || error.message.includes("暗号化") ? "共有パスワードが違います。" : error.message);
  } finally { button.disabled = false; }
}

async function loadItems(folderId = null, pathIndex = null, options = {}) {
  enforceSharedFolderPortraitOrientation();
  const loadGeneration = ++state.loadGeneration;
  state.loadController?.abort(); state.loadController = new AbortController();
  const current = () => { if (loadGeneration !== state.loadGeneration) throw new DOMException("Aborted", "AbortError"); };
  resetShareThumbnails();
  state.query = ""; $("#share-search").value = ""; state.kind = ""; $("#share-kind").value = "";
  setNotice("");
  const replaceSelectionHistory = options.historyMode !== "none" && state.selectionHistoryActive;
  clearFileSelection(true, false);
  if (replaceSelectionHistory) state.selectionHistoryActive = false;
  let directFile = null;
  try {
    const query = folderId ? `?folderId=${folderId}` : "";
    const data = await api(`/items${query}`, {signal:state.loadController.signal}); current();
    if (data.targetType === "file") {
      const file = await hydrateSharedFile(data.file, state.targetKey); current();
      state.files = [file];
      state.folders = [];
      state.rootId = null;
      state.path = [];
      $("#target-title").textContent = file.name;
      renderBreadcrumbs();
      renderItems([], [file]);
      $("#share-toolbar").hidden = true;
      directFile = file;
    } else if (data.targetType === "selection") {
      const files = [];
      for (const record of data.files || []) {
        const fileKey = Number(record.id) === Number(data.rootFileId)
          ? state.targetKey
          : await TRoomCrypto.unlockFileFromShare(record, state.targetKey);
        const metadata = await TRoomCrypto.decryptFileMetadata(record, fileKey); current();
        files.push({ ...record, ...metadata, fileKey });
      }
      state.rootId = null;
      state.folderId = null;
      state.path = [];
      state.folders = [];
      state.files = files;
      $("#target-title").textContent = `共有ファイル（${files.length}件）`;
      renderBreadcrumbs();
      renderSortedItems();
      $("#share-toolbar").hidden = false;
    } else if (data.targetType === "folder-selection" && !folderId) {
      const folders = [];
      for (const record of data.folders || []) {
        const folderKey = Number(record.id) === Number(data.rootFolderId)
          ? state.targetKey
          : await TRoomCrypto.unlockFolderFromShare(record, state.targetKey); current();
        state.folderKeys.set(Number(record.id), folderKey);
        folders.push({ ...record, name: record.name });
      }
      state.rootId = null;
      state.folderId = null;
      state.folderSelectionCount = folders.length;
      state.path = [];
      state.folders = folders;
      state.files = [];
      $("#target-title").textContent = `共有フォルダ（${folders.length}件）`;
      renderBreadcrumbs();
      renderSortedItems();
      $("#share-toolbar").hidden = false;
    } else {
      state.rootId = Number(data.rootFolderId);
      const folder = data.folder;
      let folderKey = state.folderKeys.get(Number(folder.id));
      if (!folderKey && Number(folder.id) === state.rootId && state.targetType === "folder") {
        folderKey = state.targetKey;
        state.folderKeys.set(Number(folder.id), folderKey);
      }
      if (!folderKey) {
        if (Number(folder.id) === state.rootId) throw new Error("共有フォルダの暗号化鍵を確認できません。");
        const parentKey = state.folderKeys.get(Number(folder.parentId));
        if (!parentKey) throw new Error("共有フォルダの移動情報を確認できません。");
        folderKey = await TRoomCrypto.unlockFolderFromParent(folder, parentKey); current();
        state.folderKeys.set(Number(folder.id), folderKey);
      }
      const folderName = folder.name;
      if (Array.isArray(options.historyPath)) state.path = options.historyPath.map((item) => ({ id: Number(item.id), name: String(item.name) }));
      else if (pathIndex !== null) state.path = state.path.slice(0, pathIndex + 1);
      if (!state.path.some((item) => Number(item.id) === Number(folder.id))) state.path.push({ id: Number(folder.id), name: folderName });
      state.folderId = Number(folder.id);
      const folders = [];
      for (const child of data.folders || []) {
        const childKey = await TRoomCrypto.unlockFolderFromParent(child, folderKey); current();
        state.folderKeys.set(Number(child.id), childKey);
        folders.push({ ...child, name: child.name });
      }
      const files = [];
      for (const record of data.files || []) files.push(await hydrateSharedFile(record, folderKey)); current();
      state.files = files;
      state.folders = folders;
      $("#target-title").textContent = folderName;
      renderBreadcrumbs();
      renderSortedItems();
      $("#share-toolbar").hidden = false;
    }
    current(); armShareExpiry();
    $("#share-search-controls").hidden = data.targetType === "file";
    $("#browser-expiry").textContent = `有効期限：${formatEpoch(data.expiresAt)}`;
    if (options.historyMode !== "none") updateShareHistory(replaceSelectionHistory || options.historyMode === "replace", null);
    if (directFile) await openPreview(directFile, { pushHistory: false });
  } catch (error) { if (loadGeneration === state.loadGeneration) setNotice(error.message, true); }
}

async function hydrateSharedFile(file, folderKey, directFile = state.targetType === "file") {
  const generation = state.loadGeneration;
  const current = () => { if (generation !== state.loadGeneration) throw new DOMException("Aborted", "AbortError"); };
  const key = directFile ? folderKey : await TRoomCrypto.unlockFileKey(file, folderKey);
  const metadata = await TRoomCrypto.decryptFileMetadata(file, key); current();
  return { ...file, ...metadata, fileKey: key };
}

function renderItems(folders, files) {
  const root = $("#items");
  root.classList.toggle("list-mode", state.listMode);
  const desired = [];
  const remember = (key, record, create) => {
    let entry = state.cards.get(key);
    if (!entry || entry.record !== record) {
      entry = {record, card:create()}; state.cards.set(key, entry);
    }
    TCloudUI.highlightText(entry.card.querySelector("strong"), record.name, state.query);
    desired.push(entry.card);
  };
  for (const folder of folders) {
    remember("folder:" + folder.id, folder, () => {
    const article = document.createElement("article"); article.className = "folder";
    const button = document.createElement("button"); button.type = "button";
    button.innerHTML = `<i>${TCloudUI.icon("folder")}</i><span><strong>${escapeHtml(folder.name)}</strong><small>フォルダ</small></span>`;
    button.addEventListener("click", () => loadItems(folder.id));
    article.append(button); return article; });
  }
  for (const file of files) remember("file:" + file.id, file, () => fileCard(file));
  const keep = new Set(desired);
  for (const node of [...root.children]) if (!keep.has(node)) node.remove();
  let cursor = root.firstChild;
  for (const card of desired) { if (card !== cursor) root.insertBefore(card, cursor); cursor = card.nextSibling; }
  $("#share-search-clear").hidden = !state.query;
  $("#share-result-count").textContent = (folders.length + files.length) + "件";
  queueShareThumbnails();
  $("#empty").hidden = folders.length + files.length > 0;
  const displayToggle = $("#share-display-toggle");
  displayToggle.innerHTML = TCloudUI.icon(state.listMode ? "grid" : "list");
  displayToggle.setAttribute("aria-label", state.listMode ? "1:1表示へ切り替え" : "横長表示へ切り替え");
  displayToggle.title = state.listMode ? "1:1表示へ切り替え" : "横長表示へ切り替え";
}

function renderSortedItems() {
  const matches = item => String(item.name || "").toLocaleLowerCase().includes(state.query.toLocaleLowerCase());
  const folders = state.folders.filter(folder => !state.kind && matches(folder));
  const files = state.files.filter(file => matches(file) && (!state.kind || file.mediaKind === state.kind));
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ja", { numeric: true, sensitivity: "base" });
  const direction = state.sortDirection === "asc" ? 1 : -1;
  const byUpdated = (a, b) => direction * String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
  if (state.sortUsesTypeDefaults) {
    folders.sort(byName);
    files.sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  } else if (state.sort === "name") {
    folders.sort((a, b) => direction * byName(a, b));
    files.sort((a, b) => direction * byName(a, b));
  } else if (state.sort === "size") {
    folders.sort(byName);
    files.sort((a, b) => direction * (Number(a.sizeBytes || 0) - Number(b.sizeBytes || 0)) || byName(a, b));
  } else {
    folders.sort(byUpdated);
    files.sort(byUpdated);
  }
  renderItems(folders, files);
}

function changeSharedSort(key) {
  if (!["updated", "name", "size"].includes(key)) return;
  if (state.sort === key) state.sortDirection = state.sortDirection === "asc" ? "desc" : "asc";
  else {
    state.sort = key;
    state.sortDirection = key === "name" ? "asc" : "desc";
  }
  state.sortUsesTypeDefaults = false;
  document.querySelectorAll("#share-sort-controls [data-sort-key]").forEach((button) => {
    const active = button.dataset.sortKey === state.sort;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    const direction = active ? state.sortDirection : button.dataset.sortKey === "name" ? "asc" : "desc";
    button.querySelector("span").innerHTML = TCloudUI.icon(direction === "asc" ? "up" : "down");
  });
  clearFileSelection();
  renderSortedItems();
}

function fileCard(file) {
  const article = document.createElement("article"); article.className = "file";
  article.dataset.fileId = String(file.id);
  const button = document.createElement("button"); button.type = "button";
  button.innerHTML = `<div class="thumb"><span class="symbol">${kindSymbol(file.mediaKind)}</span></div><div class="file-copy"><strong>${escapeHtml(file.name)}</strong><small class="file-size">${formatMediaDetails(file)}</small></div>`;
  button.addEventListener("click", (event) => {
    if (article.dataset.longPressed === "true") {
      article.dataset.longPressed = "false";
      return;
    }
    if (["folder", "folder-selection", "selection"].includes(state.targetType) && (state.selectedFiles.size || event.ctrlKey || event.metaKey || event.shiftKey)) {
      if (event.shiftKey && state.selectionAnchorId) selectSharedRange(file.id);
      else toggleFileSelection(file, article);
      return;
    }
    openPreview(file);
  });
  article.append(button);
  if (["folder", "folder-selection", "selection"].includes(state.targetType)) {
    button.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      selectSharedFile(file, article, true);
    });
    installSharedLongPressSelection(article, file);
    const selectButton = document.createElement("button");
    selectButton.type = "button";
    selectButton.className = "file-select-button";
    selectButton.setAttribute("aria-label", `${file.name}を選択`);
    selectButton.setAttribute("aria-pressed", "false");
    selectButton.addEventListener("pointerdown", (event) => event.stopPropagation());
    selectButton.addEventListener("click", (event) => {
      event.stopPropagation();
      if (event.shiftKey && state.selectionAnchorId) selectSharedRange(file.id);
      else toggleFileSelection(file, article);
    });
    article.append(selectButton);
  }
  if (file.hasThumbnail) {
    state.thumbnailTasks.set(Number(file.id), {file, stage:article.querySelector(".thumb"), status:"pending", attempts:0,
      generation:state.thumbnailGeneration, stopped:new Set(), readyAt:0, controller:null, url:""});
  }
  return article;
}

function toggleFileSelection(file, article) {
  const selected = state.selectedFiles.has(Number(file.id));
  if (selected) state.selectedFiles.delete(Number(file.id));
  else {
    beginSelectionHistory();
    state.selectedFiles.set(Number(file.id), file);
    state.selectionAnchorId = Number(file.id);
    state.selectionCursorId = Number(file.id);
  }
  article.classList.toggle("selected", !selected);
  article.querySelector(".file-select-button")?.setAttribute("aria-pressed", String(!selected));
  if (!state.selectedFiles.size) {
    state.selectionAnchorId = null;
    state.selectionCursorId = null;
  }
  syncFileSelection();
  if (!state.selectedFiles.size && state.selectionHistoryActive) {
    state.selectionHistoryActive = false;
    history.back();
  }
}

function selectSharedFile(file, article, setAnchor = false) {
  const id = Number(file.id);
  if (!state.selectedFiles.has(id)) beginSelectionHistory();
  if (!state.selectedFiles.has(id)) state.selectedFiles.set(id, file);
  article.classList.add("selected");
  article.querySelector(".file-select-button")?.setAttribute("aria-pressed", "true");
  if (setAnchor || !state.selectionAnchorId) state.selectionAnchorId = id;
  state.selectionCursorId = id;
  syncFileSelection();
}

function sharedFileCards() {
  return [...document.querySelectorAll("#items .file[data-file-id]")];
}

function selectSharedRange(targetId) {
  const cards = sharedFileCards();
  const anchorIndex = cards.findIndex((card) => Number(card.dataset.fileId) === Number(state.selectionAnchorId));
  const targetIndex = cards.findIndex((card) => Number(card.dataset.fileId) === Number(targetId));
  if (anchorIndex < 0 || targetIndex < 0) return;
  state.selectedFiles.clear();
  const first = Math.min(anchorIndex, targetIndex);
  const last = Math.max(anchorIndex, targetIndex);
  for (let index = first; index <= last; index++) {
    const card = cards[index];
    const file = state.files.find((item) => Number(item.id) === Number(card.dataset.fileId));
    if (file) state.selectedFiles.set(Number(file.id), file);
  }
  state.selectionCursorId = Number(targetId);
  syncSharedCardSelection();
  syncFileSelection();
}

function syncSharedCardSelection() {
  for (const card of sharedFileCards()) {
    const selected = state.selectedFiles.has(Number(card.dataset.fileId));
    card.classList.toggle("selected", selected);
    card.querySelector(".file-select-button")?.setAttribute("aria-pressed", String(selected));
  }
}

function handleSelectionKeydown(event) {
  if (!event.shiftKey || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
  if ($("#browser-view").hidden || $("#preview-dialog").open || $("#history-dialog").open || !state.selectedFiles.size) return;
  if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
  const cards = sharedFileCards();
  if (!cards.length) return;
  const currentId = state.selectionCursorId || state.selectionAnchorId;
  const currentIndex = Math.max(0, cards.findIndex((card) => Number(card.dataset.fileId) === Number(currentId)));
  const columns = Math.max(1, getComputedStyle($("#items")).gridTemplateColumns.split(" ").filter(Boolean).length);
  const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : event.key === "ArrowUp" ? -columns : columns;
  const nextIndex = Math.max(0, Math.min(cards.length - 1, currentIndex + delta));
  if (nextIndex === currentIndex) return;
  event.preventDefault();
  selectSharedRange(Number(cards[nextIndex].dataset.fileId));
  cards[nextIndex].scrollIntoView({ block: "nearest", inline: "nearest" });
}

function installSharedLongPressSelection(card, file) {
  let timer = null;
  let started = false;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  const stopTimer = () => { if (timer) clearTimeout(timer); timer = null; };
  card.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".file-select-button")) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pointerId = event.pointerId;
    startX = event.clientX;
    startY = event.clientY;
    started = false;
    timer = setTimeout(() => {
      started = true;
      state.selecting = true;
      card.dataset.longPressed = "true";
      selectSharedFile(file, card, true);
      if (navigator.vibrate) navigator.vibrate(18);
    }, 380);
  });
  card.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    if (!started && (Math.abs(event.clientX - startX) > 8 || Math.abs(event.clientY - startY) > 8)) stopTimer();
    if (!state.selecting) return;
    event.preventDefault();
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(".file[data-file-id]");
    if (target) {
      const passedFile = state.files.find((item) => Number(item.id) === Number(target.dataset.fileId));
      if (passedFile) selectSharedFile(passedFile, target);
    }
    const edge = 72;
    if (event.clientY > innerHeight - edge) scrollBy({ top: 18, behavior: "auto" });
    else if (event.clientY < edge) scrollBy({ top: -18, behavior: "auto" });
  }, { passive: false });
  const end = (event) => {
    if (event.pointerId !== pointerId) return;
    stopTimer();
    if (started) {
      event.preventDefault();
      setTimeout(() => { card.dataset.longPressed = "false"; }, 0);
    }
    state.selecting = false;
    pointerId = null;
  };
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
}

function beginSelectionHistory() {
  if (!state.historyReady || state.selectionHistoryActive || state.selectedFiles.size) return;
  updateShareHistory(false, null);
  state.selectionHistoryActive = true;
}

function selectAllSharedFiles() {
  beginSelectionHistory();
  for (const card of sharedFileCards()) {
    const file = state.files.find((item) => Number(item.id) === Number(card.dataset.fileId));
    if (file) state.selectedFiles.set(Number(file.id), file);
  }
  if (!state.selectionAnchorId && state.selectedFiles.size) state.selectionAnchorId = state.selectedFiles.keys().next().value;
  state.selectionCursorId = [...state.selectedFiles.keys()].at(-1) || null;
  syncSharedCardSelection();
  syncFileSelection();
}

function clearFileSelection(update = true, rewindHistory = update) {
  selectionPhotoShare?.reset();
  const hadSelection = Boolean(state.selectedFiles.size);
  state.selectedFiles.clear();
  state.selectionAnchorId = null;
  state.selectionCursorId = null;
  state.selecting = false;
  document.querySelectorAll(".file.selected").forEach((node) => node.classList.remove("selected"));
  document.querySelectorAll(".file-select-button").forEach((button) => button.setAttribute("aria-pressed", "false"));
  if (update) syncFileSelection();
  else $("#share-selection-bar").hidden = true;
  if (rewindHistory && hadSelection && state.selectionHistoryActive && !state.handlingPopState) {
    state.selectionHistoryActive = false;
    history.back();
  }
}

function clearSelectionWithoutRefresh() {
  const shouldRewind = Boolean(state.selectedFiles.size && state.selectionHistoryActive && !state.handlingPopState);
  clearFileSelection(true, false);
  if (!shouldRewind) return;
  state.selectionHistoryActive = false;
  state.selectionClearBackPending = true;
  history.back();
}

function syncFileSelection() {
  if (selectionPhotoShare?.active) selectionPhotoShare.resetUnless([...state.selectedFiles.values()]);
  const count = state.selectedFiles.size;
  $("#share-selection-bar").hidden = count === 0;
  $("#share-selection-count").textContent = `${count}件を選択中`;
}

function filterSharedItems() {
  clearSelectionWithoutRefresh();
  renderSortedItems();
}

function resetShareThumbnails() {
  state.thumbnailGeneration += 1;
  clearTimeout(state.thumbnailTimer);
  for (const task of state.thumbnailTasks.values()) {
    task.controller?.abort();
    task.repairController?.abort();
    if (task.mediaToken) TCloudMedia.releaseMedia(task.mediaToken);
    if (task.url) URL.revokeObjectURL(task.url);
  }
  state.thumbnailTasks.clear(); state.cards.clear();
  $("#items").replaceChildren();
}

function invalidateShare() {
  selectionPhotoShare?.reset();
  state.loadGeneration += 1;
  state.loadController?.abort();
  clearTimeout(state.expiryTimer);
  resetShareThumbnails();
  state.previewGeneration += 1;
  state.previewHistoryActive = false;
  state.previewOrigin = null;
  $("#preview-dialog").close(); clearPreview();
  state.downloadAbort?.abort();
  state.targetKey = null; state.folderKeys.clear(); state.files = []; state.folders = [];
  state.path = []; state.selected = null; state.selectedFiles.clear();
  $("#browser-view").hidden = true; $("#unlock-view").hidden = false;
  $("#share-password").value = "";
  failUnlock("共有パスワードを入力して、利用できる共有か再確認してください。");
}

function armShareExpiry() {
  clearTimeout(state.expiryTimer);
  const remaining = Number(state.info?.expiresAt) * 1000 - Date.now();
  if (remaining <= 0) { invalidateShare(); return; }
  if (Number.isFinite(remaining)) state.expiryTimer = setTimeout(armShareExpiry, Math.min(remaining, 2147483647));
}

function queueShareThumbnails() {
  if (state.thumbnailFrame) return;
  state.thumbnailFrame = requestAnimationFrame(() => { state.thumbnailFrame = 0; processShareThumbnails(); });
}

function processShareThumbnails() {
  clearTimeout(state.thumbnailTimer);
  if (document.hidden || $("#preview-dialog").open || $("#browser-view").hidden) return;
  if (Number(state.info?.expiresAt) * 1000 <= Date.now()) { invalidateShare(); return; }
  const now = Date.now(), candidates = [];
  let next = Infinity;
  for (const task of state.thumbnailTasks.values()) {
    if (!task.stage.isConnected || task.status !== "pending") continue;
    if (task.readyAt > now) { next = Math.min(next, task.readyAt); continue; }
    const rect = task.stage.getBoundingClientRect();
    task.priority = rect.bottom > 0 && rect.top < innerHeight ? 0 : rect.bottom > -720 && rect.top < innerHeight + 720 ? 1 : 2;
    task.distance = Math.max(0, -rect.bottom, rect.top - innerHeight);
    candidates.push(task);
  }
  candidates.sort((a,b) => a.priority - b.priority || a.distance - b.distance);
  for (const task of candidates) {
    if (state.thumbnailActive >= 4) break;
    task.status = "active"; task.controller = new AbortController(); state.thumbnailActive += 1;
    task.stage.classList.add("thumbnail-loading");
    void loadThumbnail(task).then(result => {
      if (task.generation !== state.thumbnailGeneration) return;
      if (result === "retry" && task.attempts < 2) {
        task.readyAt = Date.now() + [500,2000][task.attempts++]; task.status = "pending";
      } else task.status = "done";
    }).finally(() => {
      state.thumbnailActive -= 1; task.controller = null;
      task.stage.classList.remove("thumbnail-loading"); queueShareThumbnails();
    });
  }
  if (Number.isFinite(next)) state.thumbnailTimer = setTimeout(queueShareThumbnails, Math.max(1,next-now));
  processShareVideoRepairs();
}

function processShareVideoRepairs() {
  if (state.thumbnailRepairActive) return;
  const task = [...state.thumbnailTasks.values()].filter(task => {
    if (task.repair !== "pending" || !task.stage.isConnected) return false;
    const rect = task.stage.getBoundingClientRect();
    task.repairPriority = rect.bottom > 0 && rect.top < innerHeight ? 0 : 1;
    task.repairDistance = Math.max(0,-rect.bottom,rect.top-innerHeight);
    return rect.bottom > -360 && rect.top < innerHeight + 360;
  }).sort((a,b) => a.repairPriority - b.repairPriority || a.repairDistance - b.repairDistance)[0];
  if (!task) return;
  task.repair = "active"; task.repairController = new AbortController(); state.thumbnailRepairActive += 1;
  void recoverShareVideoThumbnail(task).catch(() => {
    // Keep the inline video icon for unsupported media or unavailable frames.
  }).finally(() => {
    task.repair = "done"; task.repairController = null; state.thumbnailRepairActive -= 1;
    queueShareThumbnails();
  });
}

async function recoverShareVideoThumbnail(task) {
  const signal = task.repairController.signal;
  const current = () => !signal.aborted && task.generation === state.thumbnailGeneration
    && Number(state.info?.expiresAt)*1000 > Date.now();
  let mediaToken = "", decoded;
  try {
    const media = await TCloudMedia.registerMedia(task.file,task.file.fileKey,`${API}/files/${task.file.id}/view`);
    mediaToken = media.token; task.mediaToken = mediaToken;
    if (!current()) return;
    const blob = await TCloudUI.recoverVideoThumbnail(media.url,signal);
    if (!blob || !current()) return;
    decoded = await TCloudUI.decodeThumbnail(blob,signal);
    if (!current()) { URL.revokeObjectURL(decoded.url); decoded = null; return; }
    if (TCloudUI.isBlankVideoFrame(decoded.image)) { URL.revokeObjectURL(decoded.url); decoded = null; return; }
    task.url = decoded.url;
    task.stage.replaceChildren(decoded.image);
    task.stage.dataset.thumbnailQuality = "recovered";
  } finally {
    if (mediaToken) TCloudMedia.releaseMedia(mediaToken);
    task.mediaToken = "";
  }
}

async function loadThumbnail(task) {
  const {file,stage,controller} = task;
  const current = () => !controller.signal.aborted && task.generation === state.thumbnailGeneration
    && Number(state.info?.expiresAt) * 1000 > Date.now();
  const sources = ["thumbnail"];
  let retry = false;
  for (const source of sources) {
    if (!current()) return;
    if (task.stopped.has(source)) continue;
    if (source === "thumbnail" && !file.fileKey) { task.stopped.add(source); continue; }
    try {
      let response;
      try {
        response = await TCloudUI.measureThumbnailStep("share-fetch", () => fetch(`${API}/files/${file.id}/${source}`, {
          credentials:"same-origin",cache:"no-store",signal:controller.signal
        }));
      } catch (error) {
        if (error.name === "AbortError") return;
        retry = true; continue;
      }
      if (!current()) return;
      if ([401,410,419].includes(response.status)) { invalidateShare(); return; }
      if (response.status === 403) return;
      if (!response.ok) {
        if ([408,429].includes(response.status) || response.status >= 500) retry = true;
        else task.stopped.add(source);
        continue;
      }
      let blob;
      try {
        const bytes = await response.arrayBuffer();
        if (!current()) return;
        blob = new Blob([await TCloudUI.measureThumbnailStep("share-decrypt", () => TRoomCrypto.decryptThumbnail(bytes,file.fileKey))], {type:"image/webp"});
      } catch (error) {
        // Failed crypto/format is terminal; only interrupted network reads retry.
        if (error instanceof TypeError) retry = true;
        else task.stopped.add(source);
        continue;
      }
      const decoded = await TCloudUI.measureThumbnailStep("share-decode", () => TCloudUI.decodeThumbnail(blob, controller.signal));
      if (!current()) { URL.revokeObjectURL(decoded.url); return; }
      if (file.mediaKind === "video" && TCloudUI.isBlankVideoFrame(decoded.image)) {
        URL.revokeObjectURL(decoded.url);
        stage.dataset.thumbnailQuality = "dark-frame";
        // Shared viewers never upload repairs or persist decoded images. Retain the SVG
        // until a meaningful local frame is available, using existing share permissions.
        if (file.fileKey) task.repair = "pending";
        return;
      }
      task.url = decoded.url;
      stage.dataset.thumbnailQuality = "ready";
      // A filtered card may be detached. Keep its decoded image in page memory only.
      await TCloudUI.measureThumbnailStep("share-dom", () => stage.replaceChildren(decoded.image));
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
      if (error.thumbnailTransient) retry = true;
      else task.stopped.add(source);
    }
  }
  return retry ? "retry" : "stop";
}


function renderBreadcrumbs() {
  const nav = $("#breadcrumbs"); nav.innerHTML = "";
  if (state.targetType === "folder-selection") {
    const root = document.createElement("button");
    root.type = "button";
    root.textContent = `共有フォルダ（${state.folderSelectionCount}件）`;
    root.disabled = state.folderId == null;
    root.addEventListener("click", () => loadItems(null));
    nav.append(root);
  }
  for (const [index, item] of state.path.entries()) {
    const button = document.createElement("button"); button.type = "button"; button.textContent = item.name;
    button.addEventListener("click", () => loadItems(item.id, index));
    nav.append(button);
  }
}

async function openPreview(file, options = {}) {
  if (!$("#preview-dialog").open) {
    state.previewPlaybackMode = "off";
    state.previewOrigin = {x:window.scrollX, y:window.scrollY};
    if (state.historyReady) history.replaceState({...history.state, scroll:state.previewOrigin}, "", location.href);
  }
  const generation = ++state.previewGeneration;
  clearPreview();
  state.selected = file;
  $("#preview-title").textContent = file.name;
  $("#preview-kind").textContent = kindLabel(file.mediaKind);
  $("#share-preview-size").textContent = formatMediaDetails(file);
  const previewDate = previewDateDetails(file);
  $("#share-preview-date-label").textContent = previewDate.label;
  $("#share-preview-date").textContent = formatDateTime(previewDate.value);
  const stage = $("#preview-stage");
  stage.classList.remove("has-custom-video-controls", "is-media-ready");
  let preparedVideo = null;
  if (file.mediaKind === "video") {
    preparedVideo = prepareSharedVideoPlayer(stage, file);
    preparedVideo.buffering.textContent = "暗号を復号して再生準備をしています…";
  } else {
    stage.innerHTML = '<div class="preview-loading"><p>暗号を復号して再生準備をしています…</p></div>';
  }
  if (!$("#preview-dialog").open) $("#preview-dialog").showModal();
  if (options.pushHistory !== false) {
    updateShareHistory(false, Number(file.id));
    state.previewHistoryActive = true;
  }
  try {
    const streaming = file.mediaKind === "video" || file.mediaKind === "audio" || Number(file.sizeBytes) > 128 * 1024 * 1024;
    let url;
    if (streaming) {
      const media = await TCloudMedia.registerMedia(file, file.fileKey, `${API}/files/${file.id}/view`);
      if (!sharedPreviewRequestActive(generation, file.id)) {
        TCloudMedia.releaseMedia(media.token);
        return;
      }
      state.previewMediaToken = media.token;
      url = media.url;
    } else {
      const blob = await TCloudMedia.decryptToBlob(file, file.fileKey, `${API}/files/${file.id}/view`);
      const objectUrl = URL.createObjectURL(blob);
      if (!sharedPreviewRequestActive(generation, file.id)) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      state.previewUrl = objectUrl;
      url = state.previewUrl;
    }
    if (!sharedPreviewRequestActive(generation, file.id)) return;
    if (file.mediaKind === "image") { renderSharedPreviewImage(stage, file, url, generation); }
    else if (file.mediaKind === "video") { loadSharedVideoPlayerSource(preparedVideo || prepareSharedVideoPlayer(stage, file), file, url, generation); }
    else if (file.mediaKind === "audio") { renderSharedAudioPlayer(stage, file, url); }
    else if (file.mimeType === "application/pdf") { const frame = document.createElement("iframe"); frame.title = file.name; frame.src = url; stage.replaceChildren(frame); }
    else stage.innerHTML = "<p>ダウンロードして確認してください。</p>";
  } catch (error) {
    if (sharedPreviewRequestActive(generation, file.id)) {
      if (preparedVideo) showSharedVideoPlayerError(stage, preparedVideo.buffering, error.message);
      else stage.innerHTML = `<p>${escapeHtml(error.message)}</p>`;
    }
  }
}

function nextSharedPlaybackMode(mediaKind) {
  if (mediaKind === "audio") {
    if (state.previewPlaybackMode === "off") return "repeat-one";
    if (state.previewPlaybackMode === "repeat-one") return "continuous-audio";
    return "off";
  }
  return state.previewPlaybackMode === "repeat-one" ? "off" : "repeat-one";
}

function syncSharedPlaybackModeButton(button, media, mediaKind) {
  if (mediaKind !== "audio" && state.previewPlaybackMode === "continuous-audio") state.previewPlaybackMode = "off";
  const label = state.previewPlaybackMode === "repeat-one"
    ? (mediaKind === "audio" ? "1曲リピート" : "動画リピート")
    : state.previewPlaybackMode === "continuous-audio" ? "連続再生" : "リピート：オフ";
  media.loop = state.previewPlaybackMode === "repeat-one";
  button.innerHTML = state.previewPlaybackMode === "continuous-audio" ? "連続" : TCloudUI.icon("repeat");
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(state.previewPlaybackMode !== "off"));
  button.classList.toggle("is-active", state.previewPlaybackMode !== "off");
}

function bindSharedPlaybackMode(button, media, file) {
  syncSharedPlaybackModeButton(button, media, file.mediaKind);
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    state.previewPlaybackMode = nextSharedPlaybackMode(file.mediaKind);
    syncSharedPlaybackModeButton(button, media, file.mediaKind);
  });
  if (file.mediaKind === "audio") {
    media.addEventListener("ended", async () => {
      if (state.previewPlaybackMode !== "continuous-audio") return;
      const audioFiles = state.files.filter((item) => item.mediaKind === "audio");
      const index = audioFiles.findIndex((item) => Number(item.id) === Number(file.id));
      const next = audioFiles[index + 1];
      if (!next) return;
      await openPreview(next, { pushHistory: false });
      await $("#preview-stage audio")?.play().catch(() => {});
    });
  }
}

function renderSharedAudioPlayer(stage, file, url) {
  const wrapper = document.createElement("div");
  wrapper.className = "preview-audio-player";
  const audio = document.createElement("audio");
  audio.controls = true;
  observeSharedMediaDuration(audio, file);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "preview-playback-mode preview-audio-playback-mode";
  bindSharedPlaybackMode(button, audio, file);
  audio.src = url;
  wrapper.append(audio, button);
  stage.replaceChildren(wrapper);
}

function renderSharedPreviewImage(stage, file, url, generation) {
  const image = new Image();
  image.alt = file.name;
  image.addEventListener("load", () => {
    if (sharedPreviewRequestActive(generation, file.id) && $("#preview-dialog").open) stage.replaceChildren(image);
  }, { once: true });
  image.addEventListener("error", () => {
    if (sharedPreviewRequestActive(generation, file.id) && $("#preview-dialog").open) {
      stage.innerHTML = "<p>写真を表示できませんでした。ダウンロードしてご確認ください。</p>";
    }
  }, { once: true });
  image.src = url;
}

function handleSharedPreviewKeydown(event) {
  if (!$("#preview-dialog").open || event.target.closest?.("input, textarea, select, button")) return;
  const video = $("#preview-stage video");
  if (!video) return;
  if (event.code === "Space") {
    event.preventDefault();
    video.paused ? video.play().catch(() => {}) : video.pause();
  } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    video.currentTime = Math.max(0, video.currentTime + (event.key === "ArrowRight" ? 10 : -10));
  }
}

function isInstalledAppMode() {
  return window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
}

function sharedPreviewVideoIsFullscreen(sourceVideo = null) {
  const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
  const container = $("#share-preview-stage-wrap");
  const fullscreenVideo = fullscreenElement?.matches?.("video")
    ? fullscreenElement
    : fullscreenElement?.querySelector?.("video");
  return Boolean($("#preview-dialog").open && (
    (fullscreenVideo && container?.contains(fullscreenVideo))
    || (sourceVideo && sourceVideo.webkitDisplayingFullscreen)
  ));
}

function recordOrientationLockFailure(mode, error, reason) {
  state.previewOrientationLastError = {
    mode,
    reason,
    name: String(error?.name || "Error"),
    message: String(error?.message || error || "画面方向を固定できませんでした"),
    occurredAt: new Date().toISOString()
  };
  console.warn(`T-Cloud shared orientation lock failed (${mode}/${reason})`, error);
}

function waitForOrientationFrame() {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => resolve());
    else setTimeout(resolve, 16);
  });
}

async function waitForOrientationSettle() {
  await waitForOrientationFrame();
  await waitForOrientationFrame();
  await new Promise((resolve) => setTimeout(resolve, 80));
}

async function restoreInstalledAppPortrait({ settle = false, reason = "folder" } = {}) {
  state.previewVideoFullscreenActive = false;
  const requestGeneration = ++state.previewOrientationGeneration;
  if (!isInstalledAppMode() || !screen.orientation?.lock) return false;
  if (settle) await waitForOrientationSettle();
  const retryDelays = [0, 120, 360];
  for (const delay of retryDelays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (requestGeneration !== state.previewOrientationGeneration || state.previewVideoFullscreenActive || sharedPreviewVideoIsFullscreen()) return false;
    try {
      await screen.orientation.lock("portrait-primary");
      state.previewOrientationLastError = null;
      return true;
    } catch (error) {
      recordOrientationLockFailure("portrait-primary", error, reason);
    }
  }
  return false;
}

async function prepareInstalledVideoFullscreen(sourceVideo = null) {
  const requestGeneration = ++state.previewOrientationGeneration;
  if (!isInstalledAppMode() || !screen.orientation?.lock || !sharedPreviewVideoIsFullscreen(sourceVideo)) return;
  state.previewVideoFullscreenActive = true;
  try {
    await screen.orientation.lock("any");
    if (requestGeneration !== state.previewOrientationGeneration || !state.previewVideoFullscreenActive || !sharedPreviewVideoIsFullscreen(sourceVideo)) {
      await restoreInstalledAppPortrait();
    }
  } catch (error) {
    recordOrientationLockFailure("any", error, "video-fullscreen");
  }
}

function enforceSharedFolderPortraitOrientation() {
  if (document.visibilityState === "hidden" || state.previewVideoFullscreenActive || sharedPreviewVideoIsFullscreen()) return;
  restoreInstalledAppPortrait();
}

function handleSharedPreviewFullscreenOrientationChange() {
  const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
  syncSharedPreviewSeekbarFullscreenControl(fullscreenElement);
  const fullscreenVideo = fullscreenElement?.matches?.("video")
    ? fullscreenElement
    : fullscreenElement?.querySelector?.("video");
  state.previewVideoFullscreenActive = Boolean(fullscreenVideo && sharedPreviewVideoIsFullscreen(fullscreenVideo));
  if (state.previewVideoFullscreenActive) prepareInstalledVideoFullscreen(fullscreenVideo);
  else restoreInstalledAppPortrait({ settle: true, reason: "fullscreen-exit" });
}

async function toggleSharedPreviewPlayerFullscreen(event) {
  event.preventDefault();
  event.stopPropagation();
  const container = $("#share-preview-stage-wrap");
  const video = container.querySelector("video");
  const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
  try {
    if (fullscreenElement) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    } else if (container.requestFullscreen) {
      await container.requestFullscreen();
    } else if (container.webkitRequestFullscreen) {
      container.webkitRequestFullscreen();
    } else if (video?.webkitEnterFullscreen) {
      video.webkitEnterFullscreen();
    }
  } catch (error) {
    setNotice(`全画面表示を切り替えられませんでした：${error.message}`, true);
  }
}

function syncSharedPreviewSeekbarFullscreenControl(fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement) {
  const button = $("#preview-stage .preview-player-fullscreen");
  if (!button) return;
  const container = $("#share-preview-stage-wrap");
  const active = Boolean(fullscreenElement && container.contains(fullscreenElement)) || fullscreenElement === container;
  button.innerHTML = previewControlIcon(active ? "fullscreen-exit" : "fullscreen");
  button.setAttribute("aria-label", active ? "全画面表示を終了" : "全画面で表示");
  button.title = active ? "全画面表示を終了" : "全画面で表示";
  button.setAttribute("aria-pressed", String(active));
}

function previewControlIcon(name) {
  const paths = {
    play: '<path d="M8 5v14l11-7z"/>',
    pause: '<path d="M6.5 5h4v14h-4zm7 0h4v14h-4z"/>',
    volume: '<path d="M4 9v6h4l5 4V5L8 9zm11.5-.8v7.6a5 5 0 0 0 0-7.6zm0-3.2v2.1a7 7 0 0 1 0 9.8V19a9 9 0 0 0 0-14z"/>',
    muted: '<path d="M4 9v6h4l5 4V5L8 9zm12.2 1.6 2.1-2.1 1.4 1.4-2.1 2.1 2.1 2.1-1.4 1.4-2.1-2.1-2.1 2.1-1.4-1.4 2.1-2.1-2.1-2.1 1.4-1.4z"/>',
    fullscreen: '<path d="M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z"/>',
    "fullscreen-exit": '<path d="M8 4h2v6H4V8h4zm6 0h2v4h4v2h-6zM4 14h6v6H8v-4H4zm10 0h6v2h-4v4h-2z"/>'
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">${paths[name] || ""}</svg>`;
}

function formatPreviewPlaybackTime(value) {
  const total = Number.isFinite(Number(value)) && Number(value) > 0 ? Math.floor(Number(value)) : 0;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function relativeSeekTime(startSeconds, pointerStartX, pointerCurrentX, trackWidth, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const width = Math.max(1, Number(trackWidth) || 1);
  const deltaSeconds = (Number(pointerCurrentX) - Number(pointerStartX)) / width * duration;
  return Math.max(0, Math.min(duration, Number(startSeconds || 0) + deltaSeconds));
}

function absoluteSeekTime(pointerX, trackLeft, trackWidth, duration) {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const width = Math.max(1, Number(trackWidth) || 1);
  const ratio = (Number(pointerX) - Number(trackLeft)) / width;
  return Math.max(0, Math.min(duration, ratio * duration));
}

function addSharedPreviewPlayerControls(stage, video, file) {
  stage.classList.add("has-custom-video-controls");
  const controls = document.createElement("div");
  controls.className = "preview-player-controls";
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "動画の再生操作");
  controls.innerHTML = `
    <button class="preview-player-button preview-player-play" type="button" aria-label="再生">${previewControlIcon("play")}</button>
    <span class="preview-player-time">0:00 / 0:00</span>
    <div class="preview-player-seek" role="slider" tabindex="-1" aria-label="再生位置" aria-valuemin="0" aria-valuemax="1000" aria-valuenow="0" aria-disabled="true"></div>
    <button class="preview-player-button preview-playback-mode preview-player-mode" type="button" aria-label="リピート：オフ" aria-pressed="false"><svg class="ui-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M20 7v5h-5M20 12a8 8 0 1 0-2 6"/></svg></button>
    <button class="preview-player-button preview-player-mute" type="button" aria-label="消音">${previewControlIcon("volume")}</button>
    <button class="preview-player-button preview-player-fullscreen" type="button" aria-label="全画面で表示" aria-pressed="false">${previewControlIcon("fullscreen")}</button>`;
  const playButton = controls.querySelector(".preview-player-play");
  const timeLabel = controls.querySelector(".preview-player-time");
  const seek = controls.querySelector(".preview-player-seek");
  const modeButton = controls.querySelector(".preview-player-mode");
  const muteButton = controls.querySelector(".preview-player-mute");
  const fullscreenButton = controls.querySelector(".preview-player-fullscreen");
  let playbackFrame = 0;
  let lastPaused = null;
  let lastTimeText = "";
  let lastSeekValue = "";
  let seekPreviewActive = false;
  let pendingSeekSeconds = 0;
  let seekPointerId = null;
  let seekPointerStartX = 0;
  let seekPointerStartSeconds = 0;
  let seekPointerUsesAbsolutePosition = false;
  const syncPlayback = () => {
    playbackFrame = 0;
    if (!controls.isConnected && stage.isConnected) return;
    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const current = seekPreviewActive
      ? pendingSeekSeconds
      : (Number.isFinite(video.currentTime) ? video.currentTime : 0);
    if (lastPaused !== video.paused) {
      lastPaused = video.paused;
      playButton.innerHTML = previewControlIcon(video.paused ? "play" : "pause");
      playButton.setAttribute("aria-label", video.paused ? "再生" : "一時停止");
    }
    const timeText = `${formatPreviewPlaybackTime(current)} / ${formatPreviewPlaybackTime(duration)}`;
    if (lastTimeText !== timeText) {
      lastTimeText = timeText;
      timeLabel.textContent = timeText;
      seek.setAttribute("aria-valuetext", timeText);
    }
    seek.setAttribute("aria-disabled", String(!duration));
    seek.tabIndex = duration ? 0 : -1;
    const seekValue = duration ? String(Math.min(1000, Math.round(current / duration * 1000))) : "0";
    if (!seekPreviewActive && lastSeekValue !== seekValue) {
      lastSeekValue = seekValue;
      seek.setAttribute("aria-valuenow", seekValue);
    }
    const playedPercent = duration ? Math.min(100, current / duration * 100) : 0;
    let bufferedPercent = playedPercent;
    if (duration) for (let index = 0; index < video.buffered.length; index += 1) {
      bufferedPercent = Math.max(bufferedPercent, Math.min(100, video.buffered.end(index) / duration * 100));
    }
    seek.style.setProperty("--played-percent", `${playedPercent.toFixed(2)}%`);
    seek.style.setProperty("--buffered-percent", `${bufferedPercent.toFixed(2)}%`);
  };
  const queuePlaybackSync = () => {
    if (!playbackFrame) playbackFrame = requestAnimationFrame(syncPlayback);
  };
  const syncVolume = () => {
    muteButton.innerHTML = previewControlIcon(video.muted || video.volume === 0 ? "muted" : "volume");
    muteButton.setAttribute("aria-label", video.muted || video.volume === 0 ? "音声を出す" : "消音");
  };
  playButton.addEventListener("click", () => {
    if (video.paused) video.play().catch(() => {});
    else video.pause();
  });
  const previewSeek = (targetSeconds) => {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return;
    seekPreviewActive = true;
    pendingSeekSeconds = Math.max(0, Math.min(video.duration, Number(targetSeconds) || 0));
    lastSeekValue = String(Math.min(1000, Math.round(pendingSeekSeconds / video.duration * 1000)));
    seek.setAttribute("aria-valuenow", lastSeekValue);
    syncPlayback();
  };
  const commitSeek = () => {
    if (!seekPreviewActive || !Number.isFinite(video.duration) || video.duration <= 0) return;
    video.currentTime = Math.max(0, Math.min(video.duration, pendingSeekSeconds));
    seekPreviewActive = false;
    queuePlaybackSync();
  };
  seek.addEventListener("pointerdown", (event) => {
    if (seek.getAttribute("aria-disabled") === "true") return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    seekPointerId = event.pointerId;
    seekPointerStartX = event.clientX;
    seekPointerStartSeconds = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    seekPointerUsesAbsolutePosition = event.pointerType === "mouse";
    const bounds = seek.getBoundingClientRect();
    previewSeek(seekPointerUsesAbsolutePosition
      ? absoluteSeekTime(event.clientX, bounds.left, bounds.width, video.duration)
      : seekPointerStartSeconds);
    seek.classList.add("is-scrubbing");
    seek.focus({ preventScroll: true });
    try { seek.setPointerCapture(event.pointerId); } catch {}
  });
  seek.addEventListener("pointermove", (event) => {
    if (seekPointerId === null || event.pointerId !== seekPointerId) return;
    event.preventDefault();
    const bounds = seek.getBoundingClientRect();
    previewSeek(seekPointerUsesAbsolutePosition
      ? absoluteSeekTime(event.clientX, bounds.left, bounds.width, video.duration)
      : relativeSeekTime(seekPointerStartSeconds, seekPointerStartX, event.clientX, bounds.width, video.duration));
  });
  const finishRelativeSeek = (event) => {
    if (seekPointerId === null || event.pointerId !== seekPointerId) return;
    event.preventDefault();
    if (event.type === "pointerup") {
      const bounds = seek.getBoundingClientRect();
      previewSeek(seekPointerUsesAbsolutePosition
        ? absoluteSeekTime(event.clientX, bounds.left, bounds.width, video.duration)
        : relativeSeekTime(seekPointerStartSeconds, seekPointerStartX, event.clientX, bounds.width, video.duration));
    }
    try { seek.releasePointerCapture(seekPointerId); } catch {}
    seekPointerId = null;
    seekPointerUsesAbsolutePosition = false;
    seek.classList.remove("is-scrubbing");
    commitSeek();
  };
  seek.addEventListener("pointerup", finishRelativeSeek);
  seek.addEventListener("pointercancel", finishRelativeSeek);
  seek.addEventListener("keydown", (event) => {
    if (seek.getAttribute("aria-disabled") === "true") return;
    const step = event.shiftKey ? 30 : 5;
    let target = Number.isFinite(video.currentTime) ? video.currentTime : 0;
    if (event.key === "ArrowLeft" || event.key === "ArrowDown") target -= step;
    else if (event.key === "ArrowRight" || event.key === "ArrowUp") target += step;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = video.duration;
    else return;
    event.preventDefault();
    previewSeek(target);
    commitSeek();
  });
  muteButton.addEventListener("click", () => { video.muted = !video.muted; });
  bindSharedPlaybackMode(modeButton, video, file);
  fullscreenButton.addEventListener("click", toggleSharedPreviewPlayerFullscreen);
  for (const eventName of ["click", "dblclick", "pointerdown", "pointerup", "touchstart", "touchend"]) {
    controls.addEventListener(eventName, (event) => event.stopPropagation());
  }
  for (const eventName of ["loadedmetadata", "durationchange", "timeupdate", "progress", "tcloud:seek-feedback"]) video.addEventListener(eventName, queuePlaybackSync);
  for (const eventName of ["play", "pause", "ended"]) video.addEventListener(eventName, syncPlayback);
  video.addEventListener("volumechange", syncVolume);
  stage.append(controls);
  syncPlayback();
  syncVolume();
  syncSharedPreviewSeekbarFullscreenControl();
}

function previewVideoTapAction(pointerType, isDoubleTap) {
  if (!isDoubleTap) return "toggle";
  return pointerType === "touch" || pointerType === "pen" ? "seek" : "none";
}

function rememberSharedPreviewPointerType(event) {
  state.previewLastPointerType = event.pointerType || "mouse";
}

function toggleSharedPreviewVideoPlayback(video) {
  if (video.paused) video.play().catch(() => {});
  else video.pause();
}

function seekSharedPreviewVideoBy(video, seconds) {
  const nextTime = Math.max(0, video.currentTime + seconds);
  video.currentTime = Number.isFinite(video.duration) ? Math.min(video.duration, nextTime) : nextTime;
  video.dispatchEvent(new Event("tcloud:seek-feedback"));
}

function holdSharedPreviewControlsForDoubleTapSeek(stage) {
  if (state.previewDoubleTapSeekTimer) clearTimeout(state.previewDoubleTapSeekTimer);
  const releaseToken = ++state.previewDoubleTapSeekSequence;
  stage.classList.add("is-double-tap-seeking");
  state.previewDoubleTapSeekTimer = setTimeout(() => {
    if (releaseToken !== state.previewDoubleTapSeekSequence) return;
    state.previewDoubleTapSeekTimer = 0;
    stage.classList.remove("is-double-tap-seeking");
  }, DOUBLE_TAP_SEEK_CONTROLS_HOLD_MS);
}

function handleSharedPreviewVideoTap(event) {
  const stage = $("#preview-stage");
  const video = stage.querySelector("video");
  if (!video || event.button !== 0) return;
  const bounds = stage.getBoundingClientRect();
  const pointerType = state.previewLastPointerType || (event.sourceCapabilities?.firesTouchEvents ? "touch" : "mouse");
  const now = performance.now();
  const side = event.clientX < bounds.left + bounds.width / 2 ? -1 : 1;
  const previous = state.previewTapCandidate;
  const isDoubleTap = Boolean(previous
    && now - previous.at <= 360
    && previous.side === side
    && Math.abs(previous.x - event.clientX) <= 96
    && Math.abs(previous.y - event.clientY) <= 96);
  if (previous) clearTimeout(previous.timer);
  const action = previewVideoTapAction(pointerType, isDoubleTap);
  if (isDoubleTap) {
    state.previewTapCandidate = null;
    if (action === "seek") {
      holdSharedPreviewControlsForDoubleTapSeek(stage);
      seekSharedPreviewVideoBy(video, side * DOUBLE_TAP_SEEK_SECONDS);
    }
    return;
  }
  const token = Symbol("share-preview-tap");
  const timer = setTimeout(() => {
    if (state.previewTapCandidate?.token !== token) return;
    state.previewTapCandidate = null;
    if (stage.querySelector("video") === video) toggleSharedPreviewVideoPlayback(video);
  }, 280);
  state.previewTapCandidate = { token, timer, at: now, x: event.clientX, y: event.clientY, side, pointerType };
}

function suppressSharedPreviewVideoDoubleClick(event) {
  if (!$("#preview-stage video")) return;
  event.preventDefault();
}

function clearSharedPreviewTapGesture() {
  if (state.previewTapCandidate?.timer) clearTimeout(state.previewTapCandidate.timer);
  if (state.previewDoubleTapSeekTimer) clearTimeout(state.previewDoubleTapSeekTimer);
  state.previewDoubleTapSeekSequence += 1;
  state.previewTapCandidate = null;
  state.previewLastPointerType = "mouse";
  state.previewDoubleTapSeekTimer = 0;
  $("#preview-stage")?.classList.remove("is-double-tap-seeking");
}

async function downloadSelected() {
  const file = state.selected;
  if (!file || state.downloadActive) return;
  if (file.mediaKind === "image" && previewPhotoShare?.handle([file], { label: "ダウンロード" })) return;
  await downloadFiles([file], $("#download-button"), false);
}

async function downloadFileSelection() {
  const files = [...state.selectedFiles.values()];
  if (!files.length || state.downloadActive) return;
  if (files.every(file => file.mediaKind === "image") && selectionPhotoShare?.handle(files, {
    label: "まとめて保存", bulk: true,
    fallback: remaining => downloadFiles(remaining, $("#share-selection-download"), true)
  })) return;
  await downloadFiles(files, $("#share-selection-download"), true);
}

async function readSharedPhoto(file, signal) {
  const blob = await TCloudMedia.decryptToBlob(file, file.fileKey, `${API}/files/${file.id}/download`, { signal });
  return new File([blob], TCloudMedia.safeFilename(file.name), { type: file.mimeType || blob.type });
}

function reportSharedPhotos(files) {
  for (const file of files) void recordEvent(file.id, "download_completed");
}

async function downloadFiles(files, button, bulk) {
  const targets = new Map();
  try {
    if (files.length > 1 && "showDirectoryPicker" in window) {
      const directory = await TCloudMedia.chooseDownloadDirectory();
      const usedNames = new Set();
      for (const file of files) {
        const name = uniqueDownloadName(file.name, usedNames);
        targets.set(Number(file.id), await directory.getFileHandle(name, { create: true }));
      }
    } else if (files.length === 1 && "showSaveFilePicker" in window) {
      targets.set(Number(files[0].id), await TCloudMedia.chooseDownloadTarget(files[0]));
    } else if (files.some((file) => Number(file.sizeBytes) > 512 * 1024 * 1024)) {
      throw new Error("このブラウザでは大容量ファイルの直接保存に対応していません。最新版のChromeまたはEdgeをご利用ください。");
    }
  } catch (error) {
    if (error.name !== "AbortError") setNotice(error.message, true);
    return;
  }
  const originalLabel = button.textContent;
  renderSharedDownloadFailures([]);
  button.disabled = true;
  state.downloadAbort = new AbortController();
  state.downloadActive = true;
  $("#share-selection-cancel").hidden = !bulk;
  if ($("#share-keep-screen-awake").checked) await requestDownloadWakeLock();
  let completed = 0;
  let deferred = [];
  let activeFile = null;
  try {
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      if (state.downloadAbort.signal.aborted) throw new DOMException("ダウンロードを停止しました", "AbortError");
      activeFile = file;
      const prefix = files.length > 1 ? `${index + 1} / ${files.length}件目 ` : "";
      const targetHandle = targets.get(Number(file.id)) || null;
      try {
        await downloadSharedFile(file, targetHandle, button, prefix, state.downloadAbort.signal);
        completed++;
        activeFile = null;
        await recordEvent(file.id, "download_completed");
      } catch (error) {
        if (error.name === "AbortError") throw error;
        deferred.push({ file, error });
        activeFile = null;
      }
    }
    if (deferred.length) {
      setNotice("エラーになったデータを最後に再試行しています。");
      const retryFailures = [];
      for (let index = 0; index < deferred.length; index++) {
        if (state.downloadAbort.signal.aborted) throw new DOMException("ダウンロードを停止しました", "AbortError");
        const { file } = deferred[index];
        activeFile = file;
        const prefix = `再試行 ${index + 1} / ${deferred.length}件 `;
        try {
          await downloadSharedFile(file, targets.get(Number(file.id)) || null, button, prefix, state.downloadAbort.signal);
          completed++;
          activeFile = null;
          await recordEvent(file.id, "download_completed");
        } catch (error) {
          if (error.name === "AbortError") throw error;
          retryFailures.push({ file, error });
          activeFile = null;
          await recordEvent(file.id, "download_failed", String(error.message).slice(0, 80));
        }
      }
      deferred = retryFailures;
    }
    if (deferred.length) {
      setNotice(`${completed}件を保存し、${deferred.length}件は保存できませんでした。`, true);
      renderSharedDownloadFailures(deferred);
    } else if (bulk) {
      setNotice(`${completed}件をZIP化せず、個別ファイルとして保存しました。`);
      clearFileSelection();
    }
  } catch (error) {
    if (error.name === "AbortError" && activeFile) await recordEvent(activeFile.id, "download_failed", "cancelled");
    setNotice(error.name === "AbortError" ? `ダウンロードを停止しました。完了済みは${completed}件です。` : error.message, error.name !== "AbortError");
  } finally {
    state.downloadActive = false;
    state.downloadAbort = null;
    await releaseDownloadWakeLock();
    button.disabled = false;
    button.textContent = originalLabel;
    $("#share-selection-cancel").hidden = true;
  }
}

async function downloadSharedFile(file, targetHandle, button, prefix, signal) {
  if (targetHandle) {
    await TCloudMedia.streamDownload(file, file.fileKey, `${API}/files/${file.id}/download`, targetHandle, {
      signal,
      onProgress: (done, total) => { button.textContent = `${prefix}保存中 ${total ? Math.round(done / total * 100) : 100}%`; }
    });
    return;
  }
  const blob = await TCloudMedia.decryptToBlob(file, file.fileKey, `${API}/files/${file.id}/download`, {
    signal,
    onProgress: (done, total) => { button.textContent = `${prefix}準備中 ${total ? Math.round(done / total * 100) : 100}%`; }
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = TCloudMedia.safeFilename(file.name);
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function renderSharedDownloadFailures(failures) {
  const summary = $("#share-download-failure-summary");
  const list = $("#share-download-failed-list");
  if (!summary || !list) return;
  summary.hidden = !failures.length;
  list.innerHTML = failures.map(({ file, error }) => `<li><strong>${escapeHtml(file.name)}</strong>${error?.message ? ` — ${escapeHtml(error.message)}` : ""}</li>`).join("");
}

function cancelSharedDownloads() {
  state.downloadAbort?.abort();
  $("#share-selection-cancel").disabled = true;
  setTimeout(() => { $("#share-selection-cancel").disabled = false; }, 500);
}

function uniqueDownloadName(value, usedNames) {
  const safe = TCloudMedia.safeFilename(value);
  const dot = safe.lastIndexOf(".");
  const stem = dot > 0 ? safe.slice(0, dot) : safe;
  const extension = dot > 0 ? safe.slice(dot) : "";
  let name = safe;
  let suffix = 2;
  while (usedNames.has(name.toLowerCase())) name = `${stem} (${suffix++})${extension}`;
  usedNames.add(name.toLowerCase());
  return name;
}

async function requestDownloadWakeLock() {
  $("#share-download-retry-wake").hidden = true;
  if (!("wakeLock" in navigator)) {
    $("#share-wake-lock-status").textContent = "このブラウザは消灯防止に対応していません。端末の画面設定をご確認ください。";
    return;
  }
  if (document.visibilityState !== "visible") {
    $("#share-wake-lock-status").textContent = "画面へ戻ると消灯防止を再開します。";
    return;
  }
  try {
    if (!state.wakeLock) {
      state.wakeLock = await navigator.wakeLock.request("screen");
      state.wakeLock.addEventListener("release", () => {
        state.wakeLock = null;
        if (state.downloadActive && $("#share-keep-screen-awake").checked && document.visibilityState === "visible") {
          $("#share-wake-lock-status").textContent = "消灯防止が解除されました。再試行できます。";
          $("#share-download-retry-wake").hidden = false;
        }
      }, { once: true });
    }
    $("#share-wake-lock-status").textContent = "ダウンロード中の消灯を防止しています。";
  } catch {
    $("#share-wake-lock-status").textContent = "省電力設定などにより消灯防止を開始できませんでした。";
    $("#share-download-retry-wake").hidden = false;
  }
}

async function releaseDownloadWakeLock() {
  if (state.wakeLock) {
    const lock = state.wakeLock;
    state.wakeLock = null;
    try { await lock.release(); } catch {}
  }
  if (!state.downloadActive) $("#share-wake-lock-status").textContent = "端末が対応している場合に有効になります。";
}

async function handleDownloadVisibility() {
  if (document.visibilityState === "visible" && state.downloadActive && $("#share-keep-screen-awake").checked) {
    await requestDownloadWakeLock();
  }
}

async function recordEvent(fileId, eventType, errorCode = "") {
  try { await api("/events", { method: "POST", body: JSON.stringify({ fileId, eventType, errorCode }) }); } catch {}
}

async function openHistory() {
  try {
    const data = await api("/events"); const list = $("#history-list"); list.innerHTML = "";
    if (!(data.events || []).length) list.innerHTML = "<p>利用履歴はまだありません。</p>";
    for (const item of data.events || []) {
      let name = "—";
      const known = state.files.find((file) => Number(file.id) === Number(item.fileId));
      if (known) name = known.name;
      const label = ({ unlock_success:"PW認証成功",unlock_failed:"PW認証失敗",download_started:"ダウンロード開始",download_completed:"ダウンロード完了",download_failed:"ダウンロード失敗" })[item.eventType] || item.eventType;
      const row = document.createElement("article"); row.innerHTML = `<strong>${escapeHtml(label)}</strong><span>${escapeHtml(name)}</span><small>${formatDateTime(item.occurredAt)}</small>`; list.append(row);
    }
    $("#history-dialog").showModal();
  } catch (error) { setNotice(error.message, true); }
}

function clearPreview() {
  previewPhotoShare?.reset();
  const stage = $("#preview-stage");
  clearSharedPreviewTapGesture();
  stopSharedPreviewMediaElements(stage);
  if (state.previewPlayer) {
    try { state.previewPlayer.unload(); } catch {}
    try { state.previewPlayer.detachMediaElement(); } catch {}
    try { state.previewPlayer.destroy(); } catch {}
    state.previewPlayer = null;
  }
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = "";
  if (state.previewMediaToken) TCloudMedia.releaseMedia(state.previewMediaToken);
  state.previewMediaToken = "";
  stage?.classList.remove("has-custom-video-controls", "is-media-ready");
  stage?.replaceChildren();
}

function requestPreviewClose() {
  if (!$("#preview-dialog").open || state.previewClosePending) return;
  if (state.previewHistoryActive && !state.handlingPopState) {
    state.previewClosePending = true;
    history.back();
  } else $("#preview-dialog").close();
}

function handlePreviewClosed() {
  state.previewClosePending = false;
  state.previewGeneration += 1;
  state.previewPlaybackMode = "off";
  clearPreview();
  restoreInstalledAppPortrait();
  state.selected = null;
  const origin = state.previewOrigin;
  if (origin) { window.scrollTo(origin.x, origin.y); requestAnimationFrame(() => { if (!$("#preview-dialog").open) window.scrollTo(origin.x, origin.y); }); }
  queueShareThumbnails();
  if (state.previewHistoryActive && !state.handlingPopState) {
    state.previewHistoryActive = false;
    history.back();
  }
}

function updateShareHistory(replace, previewId) {
  const entry = {
    tcloudShare: true,
    folderId: ["folder", "folder-selection"].includes(state.targetType) ? state.folderId : null,
    path: state.path.map((item) => ({ id: Number(item.id), name: String(item.name) })),
    previewId: previewId ? Number(previewId) : null
  };
  if (replace || !state.historyReady) {
    history.replaceState(entry, "", location.href);
    state.historyReady = true;
  } else {
    history.pushState(entry, "", location.href);
  }
}

async function handleShareHistoryNavigation(event) {
  const entry = event.state;
  if (!entry?.tcloudShare || $("#browser-view").hidden) return;
  state.handlingPopState = true;
  try {
    const sameFolder = Number(entry.folderId || 0) === Number(state.folderId || 0);
    if (state.selectionClearBackPending) {
      state.selectionClearBackPending = false;
      if (sameFolder && !entry.previewId) return;
    }
    if (state.selectedFiles.size && !$("#preview-dialog").open) {
      state.selectionHistoryActive = false;
      clearFileSelection(true, false);
      if (sameFolder && !entry.previewId) return;
    }
    if ($("#preview-dialog").open) {
      state.previewHistoryActive = false;
      $("#preview-dialog").close();
    }
    const folderChanged = ["folder", "folder-selection"].includes(state.targetType) && Number(entry.folderId || 0) !== Number(state.folderId || 0);
    if (folderChanged) {
      await loadItems(entry.folderId, null, { historyMode: "none", historyPath: entry.path || [] });
    }
    if (entry.previewId) {
      const file = state.files.find((item) => Number(item.id) === Number(entry.previewId));
      if (file) {
        state.previewHistoryActive = true;
        await openPreview(file, { pushHistory: false });
      }
    }
  } finally {
    state.handlingPopState = false;
  }
}

function stopSharedPreviewMediaElements(stage) {
  if (!stage) return;
  for (const media of stage.querySelectorAll("video, audio")) {
    try { media.pause(); } catch {}
    try { media.srcObject = null; } catch {}
    media.removeAttribute("src");
    try { media.load(); } catch {}
  }
  for (const frame of stage.querySelectorAll("iframe")) frame.src = "about:blank";
}

function sharedPreviewRequestActive(generation, fileId) {
  return generation === state.previewGeneration && Number(state.selected?.id) === Number(fileId);
}

function prepareSharedVideoPlayer(stage, file) {
  const video = document.createElement("video"); video.controls = false; video.playsInline = true; video.preload = "auto";
  video.addEventListener("playing", () => {
    if (Number(state.selected?.id) === Number(file.id)) TCloudMedia.markPlaying(state.previewMediaToken);
  });
  video.disableRemotePlayback = true;
  video.setAttribute("disableRemotePlayback", "");
  video.setAttribute("controlsList", "noremoteplayback");
  video.setAttribute("x-webkit-airplay", "deny");
  video.addEventListener("webkitbeginfullscreen", () => prepareInstalledVideoFullscreen(video));
  video.addEventListener("webkitendfullscreen", () => restoreInstalledAppPortrait({ settle: true, reason: "webkit-fullscreen-exit" }));
  const buffering = document.createElement("div"); buffering.className = "player-buffering"; buffering.textContent = "再生準備中…";
  stage.replaceChildren(video, buffering);
  addSharedPreviewPlayerControls(stage, video, file);
  observeSharedMediaDuration(video, file);
  let revealed = false;
  const reveal = () => {
    if (revealed) return;
    revealed = true;
    stage.classList.add("is-media-ready");
    buffering.classList.add("is-hidden");
    setTimeout(() => buffering.remove(), 180);
  };
  video.addEventListener("loadeddata", reveal, { once: true });
  video.addEventListener("canplay", reveal, { once: true });
  return { stage, video, buffering };
}

function showSharedVideoPlayerError(stage, buffering, text) {
  stage.classList.remove("is-media-ready");
  buffering.classList.remove("is-hidden");
  buffering.textContent = text;
  buffering.classList.add("player-error");
}

function loadSharedVideoPlayerSource(prepared, file, url, generation) {
  const { stage, video, buffering } = prepared;
  let fallbackAttempted = false;
  let activeMpegPlayer = null;
  const active = () => sharedPreviewRequestActive(generation, file.id) && $("#preview-dialog").open;
  const finalError = (text) => {
    if (active() && !stage.querySelector(".player-error")) showSharedVideoPlayerError(stage, buffering, text);
  };
  const stopMpeg = () => {
    if (!activeMpegPlayer) return;
    try { activeMpegPlayer.unload(); } catch {}
    try { activeMpegPlayer.detachMediaElement(); } catch {}
    try { activeMpegPlayer.destroy(); } catch {}
    if (state.previewPlayer === activeMpegPlayer) state.previewPlayer = null;
    activeMpegPlayer = null;
  };
  const retryFromDetectedFormat = async () => {
    if (fallbackAttempted) {
      return;
    }
    fallbackAttempted = true;
    if (TCloudMediaFormat.normalizeContainer(file.containerType)) {
      stopMpeg();
      finalError("この動画の映像・音声方式はブラウザで再生できません。元の画質のままダウンロードしてご確認ください。");
      return;
    }
    try {
      const detected = await TCloudMediaFormat.detectFromUrl(url, file);
      if (!active()) return;
      const expected = TCloudMediaFormat.legacyContainerType(file);
      if (detected.container === "unknown" || detected.container === expected) {
        stopMpeg();
        finalError(detected.container === "unknown"
          ? "動画の実形式を安全に判定できませんでした。元の画質のままダウンロードしてご確認ください。"
          : "この動画の映像・音声方式はブラウザで再生できません。元の画質のままダウンロードしてご確認ください。");
        return;
      }
      if (!await TCloudMedia.updateMediaFormat(state.previewMediaToken, detected)) throw new Error("動画形式の切り替え準備を完了できませんでした。");
      if (!active()) return;
      file.containerType = detected.container;
      stopMpeg();
      video.removeAttribute("src");
      try { video.load(); } catch {}
      startPlayback(true);
    } catch (error) {
      stopMpeg();
      finalError(error.message || "動画の実形式を確認できませんでした。元の画質のままダウンロードしてご確認ください。");
    }
  };
  const startMpeg = (mpegType, finalAttempt) => {
    const factory = globalThis.TCloudRemux || mpegts;
    const player = factory.createPlayer({ type: mpegType, isLive: false, url, filesize: Number(file.sizeBytes) }, { enableWorker: false, lazyLoad: true, lazyLoadMaxDuration: 180, accurateSeek: true, seekType: "range" });
    player.on(mpegts.Events.ERROR, () => {
      if (!active()) return;
      if (finalAttempt) { stopMpeg(); finalError("このFLV・MPEG-TS動画の映像または音声方式には対応していません。元の画質のままダウンロードしてご確認ください。"); }
      else void retryFromDetectedFormat();
    });
    player.attachMediaElement(video); activeMpegPlayer = player; state.previewPlayer = player; player.load();
  };
  const startNative = (finalAttempt) => {
    video.addEventListener("error", () => {
      if (!active() || !video.error) return;
      if (finalAttempt) finalError("この動画の映像・音声方式はブラウザで再生できません。元の画質のままダウンロードしてご確認ください。");
      else void retryFromDetectedFormat();
    }, { once: true });
    video.src = url;
  };
  function startPlayback(finalAttempt) {
    const mpegType = TCloudMediaFormat.mpegContainerType(file);
    if (mpegType && globalThis.mpegts?.isSupported()) startMpeg(mpegType, finalAttempt);
    else startNative(finalAttempt);
  }
  startPlayback(false);
}

function renderVideoPlayer(stage, file, url, generation) {
  loadSharedVideoPlayerSource(prepareSharedVideoPlayer(stage, file), file, url, generation);
}

function observeSharedMediaDuration(media, file) {
  const update = () => {
    const durationSeconds = normalizeDurationSeconds(media.duration);
    if (!durationSeconds) return;
    file.durationSeconds = durationSeconds;
    const size = document.querySelector(`.file[data-file-id="${Number(file.id)}"] .file-size`);
    if (size) size.textContent = formatMediaDetails(file);
    if (Number(state.selected?.id) === Number(file.id)) $("#share-preview-size").textContent = formatMediaDetails(file);
  };
  media.addEventListener("loadedmetadata", update, { once: true });
  media.addEventListener("durationchange", update);
}
async function api(path, options = {}) { const headers = new Headers(options.headers); if (!options.rawBody) headers.set("Content-Type", "application/json"); const response = await fetch(`${API}${path}`, { ...options, headers, credentials: "same-origin" }); if (!response.ok) { if ([401,410,419].includes(response.status)) invalidateShare(); throw await responseError(response); } return response.json(); }
async function responseError(response) { let message = `通信に失敗しました（${response.status}）`; try { message = (await response.json()).error || message; } catch {} return new Error(message); }
function failUnlock(message) { $("#unlock-error").textContent = message; }
function setNotice(message, error = false) { const node = $("#notice"); node.textContent = message; node.style.color = error ? "#b44149" : ""; }
function kindSymbol(kind) { return TCloudUI.icon(kind); }
function kindLabel(kind) { return ({ image:"写真",video:"動画",audio:"音声",document:"書類",other:"ファイル" })[kind] || "ファイル"; }
function previewDateDetails(file) {
  const editableDocument = /\.(?:doc|docx|docm|dot|dotx|xls|xlsx|xlsm|xlsb|ods|odt|ppt|pptx|pptm|odp|rtf|txt|csv|tsv)$/i.test(String(file?.name || ""))
    || /(?:msword|wordprocessingml|excel|spreadsheetml|powerpoint|presentationml|opendocument\.(?:text|spreadsheet|presentation)|text\/(?:plain|csv|tab-separated-values))/i.test(String(file?.mimeType || ""));
  return editableDocument
    ? { label: "更新日", value: file?.updatedAt || file?.createdAt }
    : { label: "保存日", value: file?.createdAt };
}
function formatBytes(bytes) { const value=Number(bytes||0); if(value<1024)return `${value} B`; const units=["KB","MB","GB","TB"]; let size=value/1024,i=0; while(size>=1024&&i<units.length-1){size/=1024;i++;} return `${size>=100?size.toFixed(0):size>=10?size.toFixed(1):size.toFixed(2)} ${units[i]}`; }
function normalizeDurationSeconds(value) { const seconds=Number(value); return Number.isFinite(seconds)&&seconds>0?Math.max(1,Math.round(seconds)):null; }
function formatMediaDuration(value) { const total=normalizeDurationSeconds(value); if(!total)return ""; const hours=Math.floor(total/3600),minutes=Math.floor((total%3600)/60),seconds=total%60; return hours?`${hours}:${String(minutes).padStart(2,"0")}:${String(seconds).padStart(2,"0")}`:`${minutes}:${String(seconds).padStart(2,"0")}`; }
function formatMediaDetails(file) { const duration=["video","audio"].includes(file?.mediaKind)?formatMediaDuration(file.durationSeconds):""; return duration?`${formatBytes(file.sizeBytes)}・${duration}`:formatBytes(file?.sizeBytes); }
function formatEpoch(value) { return new Intl.DateTimeFormat("ja-JP",{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}).format(new Date(Number(value)*1000)); }
function formatDateTime(value) { const date=new Date(String(value).replace(" ","T")+(String(value).includes("Z")?"":"Z")); return new Intl.DateTimeFormat("ja-JP",{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"}).format(date); }
function escapeHtml(value) { return String(value).replace(/[&<>"]/g,(char)=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[char]); }
