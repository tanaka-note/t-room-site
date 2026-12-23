const API = "/cloud/api";
const WEB_SINGLE_UPLOAD_MAX_BYTES = 32 * 1024 * 1024;
const WEB_SINGLE_UPLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const WEB_MOVE_BATCH_SIZE = 20;
const APP_BUILD_ID = "cloud-cf417eeb74bf";
const DOUBLE_TAP_SEEK_SECONDS = 10;
const DOUBLE_TAP_SEEK_CONTROLS_HOLD_MS = 900;
const FLOATING_TOOLBAR_DIRECTION_THRESHOLD = 12;
const LONG_PRESS_DRAG_THRESHOLD_PX = 28;
const INITIAL_ITEM_PAGE_SIZE = 32;
const BACKGROUND_ITEM_PAGE_SIZE = 64;
const RESTORE_ITEM_PAGE_SIZE = 500;
const SEARCH_ITEM_PAGE_SIZE = 250;
const FAVORITE_ITEM_PAGE_SIZE = 250;
let listingPageTimer = null;
let previewPhotoShare, selectedPhotoShare;
let searchInputController = null;
const searchMetadataCache = new Map();
let searchMetadataCacheScope = "";
const SEARCH_METADATA_CACHE_LIMIT = 4096;
const SEARCH_METADATA_CACHE_TTL = 10 * 60 * 1000;
const ITEM_RENDER_BATCH_SIZE = 192;
const ENCRYPTED_THUMBNAIL_CONCURRENCY = 4;
const THUMBNAIL_RETRY_DELAYS = [500, 2000];
const APP_UPDATE_EXPECTED_BUILD_KEY = "tcloud-app-update-expected-build";
const SORT_PREFERENCES_KEY = "tcloud-folder-sort-preferences-v1";
const SORT_PREFERENCE_LIMIT = 1000;
const PLAYBACK_CACHE_LIMIT_KEY = "tcloud-playback-cache-limit-v1";
const PLAYBACK_CACHE_LIMIT_OPTIONS = [536870912, 1073741824, 2147483648, 3221225472];
const VAULT_CACHE_DB = "tcloud-device-vault";
const VAULT_CACHE_STORE = "crypto-keys";
const FOLDER_CACHE_PREFIX = "folder-session:";
// History stores display metadata only. Keep positions reached before Back/Forward
// in memory too, since popstate already points at the destination entry.
const navigationPositions = new Map();
let activeNavigationEntry = null;
let folderNavigation = null;
let navigationGeneration = 0;
const photoHistoryFiles = new Map();
let photoHistorySequence = 0;
const state = {
  session: null,
  loginId: "",
  credentialSalt: "",
  folderId: null,
  kind: "",
  view: "all",
  sort: "name",
  sortDirection: "asc",
  sortUsesTypeDefaults: true,
  query: "",
  files: [],
  folders: [],
  breadcrumbs: [],
  folderSummary: null,
  canTrashCurrentFolderContents: false,
  itemLoadGeneration: 0,
  itemLoadController: null,
  itemRenderLimit: ITEM_RENDER_BATCH_SIZE,
  itemPageParams: "",
  itemNextFolderOffset: null,
  itemNextFileOffset: null,
  itemPageLoading: false,
  itemLoadedFolderIds: new Set(),
  itemLoadedFileIds: new Set(),
  progressiveItemsLoading: false,
  displayCacheWriteTimer: 0,
  thumbnailLoadGeneration: 0,
  thumbnailLoadObserver: null,
  thumbnailLoadQueue: [],
  thumbnailLoadQueuedIds: new Set(),
  thumbnailLoadActive: 0,
  thumbnailLoadControllers: new Set(),
  thumbnailLoadTasks: new Map(),
  thumbnailLoadTimer: 0,
  thumbnailLoadFrame: 0,
  thumbnailObjectUrls: new Map(),
  history: [],
  requests: [],
  shares: [],
  conflictGroups: [],
  conflictFileGroups: new Map(),
  conflictFolders: new Map(),
  conflictTopFolders: [],
  conflictScanRunning: false,
  conflictScanCompleted: false,
  conflictScanScheduled: false,
  selected: null,
  selectedFolder: null,
  shareTarget: null,
  listMode: false,
  selectionMode: false,
  selectionHistoryActive: false,
  selectionClearBackPending: false,
  selectionClearScrollPosition: null,
  selectionDeletion: null,
  moveDestinations: new Map(),
  movePicker: null,
  selecting: false,
  dragDepth: 0,
  uploading: false,
  uploadAbort: null,
  pendingSafetyUpload: null,
  downloadAbort: null,
  wakeLock: null,
  wakeLockRequest: null,
  downloadActive: false,
  offlineActive: false,
  offlineAbort: null,
  offlineStatus: "",
  offlineManagerEntries: [],
  batchRenamePlan: null,
  unlockedTopFolderNames: new Map(),
  previewUrl: "",
  previewMediaToken: "",
  previewPlayer: null,
  photoViewer: null,
  photoFullscreen: null,
  previewFileId: null,
  previewGeneration: 0,
  previewLoadController: null,
  manualThumbnail: null,
  previewOrientationGeneration: 0,
  previewVideoFullscreenActive: false,
  previewHistoryActive: false,
  previewClosePending: false,
  previewCloseOrigin: null,
  previewPictureInPictureActive: false,
  previewPictureInPictureVideo: null,
  previewKeepMediaOnClose: false,
  previewPlaybackMode: "off",
  previewOriginScrollX: 0,
  previewOriginScrollY: 0,
  previewTouchStart: null,
  previewTapCandidate: null,
  previewLastPointerType: "mouse",
  previewSuppressTapUntil: 0,
  previewDoubleTapSeekTimer: 0,
  previewDoubleTapSeekSequence: 0,
  folderUploadSelection: null,
  filePickerActive: false,
  folderUploadOperationSequence: 0,
  activeFolderUploadOperationId: null,
  installPrompt: null,
  thumbnailAttempts: new Set(),
  thumbnailMaintenance: null,
  thumbnailBackfillRunning: false,
  thumbnailBackfillScheduled: false,
  thumbnailBackfillObserver: null,
  thumbnailBackfillQueue: [],
  backgroundMediaTokens: new Set(),
  thumbnailBackfillControllers: new Set(),
  durationUpdates: new Set(),
  durationAttempts: new Map(),
  durationQueue: [],
  durationObserver: null,
  durationBackfillRunning: false,
  durationScanGeneration: 0,
  conflictScanGeneration: 0,
  usageLoadScheduled: false,
  handlingPopState: false,
  historyReady: false,
  folderNamesMigrated: false,
  crypto: { config: null, accountKey: null, adminPrivateKey: null, publicKey: null, folderKeys: new Map(), fileEncryptionReady: false }
};

const floatingToolbarState = {
  frame: 0,
  lastScrollY: 0,
  direction: "",
  travel: 0,
  forceVisibleUntil: 0
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const PASSWORD_VISIBILITY_ICONS = `
  <svg class="password-eye password-eye-open" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"></path><circle cx="12" cy="12" r="2.5"></circle></svg>
  <svg class="password-eye password-eye-closed" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"></path><path d="M4 4l16 16"></path></svg>`;

document.addEventListener("DOMContentLoaded", initialize);

async function initialize() {
  bindEvents();
  TCloudOffline?.cleanupExpired?.().catch(() => {});
  window.setInterval(() => TCloudOffline?.cleanupExpired?.().catch(() => {}), 15 * 60 * 1000);
  await restoreInstalledAppPortrait();
  updateInstallButtons();
  const previousSessionId = startupPasskeySessionId();
  try {
    await clearLegacyPasskeyAdminKeys();
    if (globalThis.TCloudSession?.isBlocked()) { showLoginView(); showLoginError("別のタブでログイン状態が変わりました。利用するアカウントを選び直してください。"); return; }
    const session = await api("/session");
    await cleanupPasskeyCaches(session.authenticated ? session : null, previousSessionId);
    if (session.authenticated && session.authMethod === "passkey") {
      globalThis.TCloudSession?.bind(session, false);
      state.session = session;
      if (session.authMethod === "passkey") {
        const config = await api("/crypto-config");
        const cached = await loadCachedPasskeyKeys(session, config);
        globalThis.TCloudSession?.check();
        if (cached) {
          const loaded = await enterApp(session, "", null, { cached, config, configSession: session });
          if (loaded?.ok !== false) reportCompletedAppUpdate();
          return;
        }
        const authentication = await TRoomPasskeys.authenticate("cloud", (links) => resumePasskeyLink(links, session));
        resumePasskeyLink([authentication.link], session);
        requirePasskeyPrf(authentication);
        const refreshed = await api("/passkey/handoff", { method: "POST", body: JSON.stringify({ handoffToken: authentication.handoff.handoffToken }) });
        const loaded = await enterApp(refreshed, "", null, { prfOutput: authentication.prfOutput, tcloudKey: authentication.handoff.tcloudKey });
        if (loaded?.ok !== false) reportCompletedAppUpdate();
        return;
      }
    } else {
      showLoginView();
    }
  } catch (error) {
    if ([401, 419].includes(error.status) || state.session?.authMethod === "passkey") await clearCachedPasskeyKeys(state.session?.sessionCacheId || previousSessionId);
    if (state.session?.authMethod === "passkey") await api("/logout", { method: "POST", body: "{}" }).catch(() => {});
    state.session = null;
    showLoginView();
    showLoginError(passkeyLoginErrorMessage(error));
  }
  reportCompletedAppUpdate();
}

function bindEvents() {
  bindPasswordVisibilityToggles();
  document.addEventListener("troom:before-auto-update", (event) => {
    const transferActive = state.uploading || state.activeFolderUploadOperationId || state.downloadActive
      || state.offlineActive || state.pendingSafetyUpload || state.filePickerActive;
    const interactiveViewOpen = Boolean(document.querySelector("dialog[open]")) || state.previewPlayer || state.previewPictureInPictureActive;
    if (transferActive || interactiveViewOpen || selectedPhotoShare?.active) event.preventDefault();
  });
  window.addEventListener("beforeinstallprompt", handleInstallPrompt);
  window.addEventListener("appinstalled", handleAppInstalled);
  $("#passkey-login").addEventListener("click", loginWithPasskey);
  $("#logout-button").addEventListener("click", logout);
  $("#vault-logout-button").addEventListener("click", logout);
  $("#install-app-button-top").addEventListener("click", installApp);
  $("#update-app-button-top").addEventListener("click", updateInstalledApp);
  $("#mobile-account-button").addEventListener("click", openAccountDialog);
  $("#account-dialog").addEventListener("close", syncAccountView);
  $("#open-batch-rename").addEventListener("click", openBatchRenameDialog);
  $("#batch-rename-preflight").addEventListener("click", preflightBatchRename);
  $("#batch-rename-execute").addEventListener("click", executeBatchRename);
  $("#usage-details-button").addEventListener("click", openUsageDetails);
  $("#mobile-usage-details-button").addEventListener("click", openUsageDetails);
  $("#upload-button").addEventListener("click", openAddAction);
  $("#mobile-add-button").addEventListener("click", openAddAction);
  for (const picker of [$("#file-input"), $("#folder-input")]) {
    picker.addEventListener("click", () => {
      state.filePickerActive = true;
      window.addEventListener("focus", () => window.setTimeout(finishFilePickerInteraction, 0), { once: true });
    });
    picker.addEventListener("cancel", finishFilePickerInteraction);
  }
  $("#file-input").addEventListener("change", (event) => {
    finishFilePickerInteraction();
    uploadFiles([...event.target.files]);
  });
  $("#folder-input").addEventListener("change", (event) => {
    finishFilePickerInteraction();
    handleFolderInput(event);
  });
  document.addEventListener("dragenter", handleFileDragEnter);
  document.addEventListener("dragover", handleFileDragOver);
  document.addEventListener("dragleave", handleFileDragLeave);
  document.addEventListener("drop", handleFileDrop);
  window.addEventListener("blur", resetDropOverlay);
  $("#new-folder-button").addEventListener("click", openFolderDialog);
  $("#download-folder-button").addEventListener("click", downloadCurrentFolder);
  $("#mobile-upload-action").addEventListener("click", () => {
    $("#add-dialog").close();
    $("#file-input").click();
  });
  $("#mobile-folder-action").addEventListener("click", () => {
    $("#add-dialog").close();
    openFolderDialog();
  });
  $("#desktop-folder-upload-action").addEventListener("click", () => {
    $("#add-dialog").close();
    $("#folder-input").click();
  });
  $("#folder-form").addEventListener("submit", createFolder);
  $("#folder-password-enabled").addEventListener("change", toggleNewFolderPasswordInput);
  $("#folder-upload-more").addEventListener("click", () => $("#folder-input").click());
  $("#folder-upload-form").addEventListener("submit", uploadSelectedFolder);
  $("#unlock-form").addEventListener("submit", unlockFolder);
  $("#folder-settings-form").addEventListener("submit", saveFolderSettings);
  $("#folder-password-action").addEventListener("change", toggleFolderPasswordInput);
  $("#delete-folder-button").addEventListener("click", deleteSelectedFolder);
  $("#edit-form").addEventListener("submit", saveFile);
  $("#edit-file-button").addEventListener("click", openEditDialog);
  $("#manual-thumbnail-button").addEventListener("click", startManualThumbnail);
  const revealPreviewMore = () => {
    if ($("#preview-more").open && matchMedia("(max-width: 900px)").matches) {
      $(".preview-more-menu").scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  };
  $("#preview-more").addEventListener("toggle", revealPreviewMore);
  window.addEventListener("resize", revealPreviewMore);
  $("#delete-file-button").addEventListener("click", deleteSelectedFile);
  $("#preview-pip").addEventListener("click", minimizePreviewToPictureInPicture);
  $("#conflict-groups-back").addEventListener("click", renderConflictGroupList);
  $("#share-file-button").addEventListener("click", () => openShareDialog("file", state.selected));
  $("#share-folder-button").addEventListener("click", () => openShareDialog("folder", state.selectedFolder));
  $("#share-form").addEventListener("submit", createShare);
  $("#generate-share-password").addEventListener("click", generateSharePassword);
  $("#copy-share-url").addEventListener("click", () => copyText($("#share-result-url").value, "共有URLをコピーしました。").catch((error) => setNotice(error.message, true)));
  $("#copy-share-password").addEventListener("click", () => copyText($("#share-result-password").value, "共有パスワードをコピーしました。").catch((error) => setNotice(error.message, true)));
  $("#copy-share-bundle").addEventListener("click", () => copyShareBundle().catch((error) => setNotice(error.message, true)));
  $("#close-share-result").addEventListener("click", () => $("#share-result-dialog").close());
  $("#share-dialog").addEventListener("close", clearShareFormSecrets);
  $("#share-result-dialog").addEventListener("close", clearShareResultSecrets);
  $("#restore-file-button").addEventListener("click", restoreSelectedFile);
  $("#permanent-delete-button").addEventListener("click", permanentlyDeleteSelectedFile);
  $("#empty-trash-button").addEventListener("click", emptyTrash);
  previewPhotoShare = globalThis.TlainIPhonePhotoShare?.create({
    read: readPhotoForSharing,
    report: message => reportPhotoShare("#preview-photo-save-status", message),
    onShared: reportSharedPhotoDownloads
  });
  selectedPhotoShare = globalThis.TlainIPhonePhotoShare?.create({
    read: readPhotoForSharing,
    report: message => {
      reportPhotoShare("#selection-photo-save-status", message);
      reportPhotoShare("#preview-selection-save-status", message);
    },
    onShared: reportSharedPhotoDownloads
  });
  $("#download-link").addEventListener("click", (event) => {
    const file = state.selected;
    if (file?.mediaKind === "image" && previewPhotoShare?.handle([file], { label: "ダウンロード" })) {
      event.preventDefault();
      return;
    }
    if (Number(state.selected?.cryptoVersion) !== 1) return;
    event.preventDefault();
    void downloadPreviewFile(state.selected);
  });
  $("#selection-mode-button").addEventListener("click", () => {
    if (state.selectionMode || getSelection().count("file") || getSelection().count("folder")) {
      clearSelectionWithoutRefresh();
    } else {
      beginSelectionHistory();
      state.selectionMode = true;
      syncSelectionBar();
    }
  });
  $("#preview-select").addEventListener("click", togglePreviewSelection);
  $("#preview-download-selected").addEventListener("click", () => startSelectedDownloads("選択分をダウンロード"));
  $("#photo-zoom-toggle").addEventListener("click", () => state.photoViewer?.toggle());
  state.photoFullscreen ||= TCloudPhotoFullscreen.create({
    dialog: $("#preview-dialog"), container: $("#preview-stage-wrap"), button: $("#photo-fullscreen-toggle"),
    isPhoto: () => $("#preview-dialog").open && state.selected?.mediaKind === "image",
    onError: () => {
      $("#preview-notice").textContent = "全画面表示を切り替えられませんでした。通常の写真表示でご覧ください。";
      $("#preview-notice").hidden = false;
    }
  });
  $("#preview-dialog").addEventListener("close", handlePreviewClosed);
  $("#preview-dialog").addEventListener("close", queueEncryptedThumbnailPump);
  document.addEventListener("visibilitychange", queueEncryptedThumbnailPump);
  $("#preview-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    if (state.photoFullscreen?.consumeCancel()) return;
    requestPreviewClose();
  });
  $("#preview-prev").addEventListener("click", () => navigatePreview(-1));
  $("#preview-next").addEventListener("click", () => navigatePreview(1));
  $("#preview-stage").addEventListener("pointerup", rememberPreviewPointerType);
  $("#preview-stage").addEventListener("click", handlePreviewVideoTap);
  $("#preview-stage").addEventListener("dblclick", suppressPreviewVideoDoubleClick);
  $("#preview-stage-wrap").addEventListener("touchstart", handlePreviewTouchStart, { passive: true });
  $("#preview-stage-wrap").addEventListener("touchend", handlePreviewTouchEnd, { passive: true });
  document.addEventListener("fullscreenchange", handlePreviewFullscreenOrientationChange);
  document.addEventListener("webkitfullscreenchange", handlePreviewFullscreenOrientationChange);
  window.addEventListener("pageshow", enforceFolderPortraitOrientation);
  window.addEventListener("orientationchange", enforceFolderPortraitOrientation);
  document.addEventListener("visibilitychange", enforceFolderPortraitOrientation);
  document.addEventListener("visibilitychange", handlePreviewBackgroundVisibility);
  window.addEventListener("pagehide", handlePreviewBackgroundVisibility);
  window.addEventListener("pagehide", () => { state.thumbnailMaintenance?.controller.abort(); resetBackgroundMediaWork(); });
  document.addEventListener("freeze", handlePreviewBackgroundVisibility);
  document.addEventListener("keydown", handlePreviewKeydown);
  window.addEventListener("popstate", handleHistoryNavigation);
  getSearchInputController();
  $$(".sort-controls [data-sort-key]").forEach((button) => button.addEventListener("click", () => changeSort(button.dataset.sortKey)));
  $("#floating-search-input").addEventListener("focus", showFloatingToolbar);
  $("#floating-location-button").addEventListener("click", toggleFloatingLocation);
  document.addEventListener("click", closeFloatingLocationOnOutsideClick);
  window.addEventListener("scroll", queueFloatingToolbarUpdate, { passive: true });
  $(".workspace").addEventListener("scroll", queueFloatingToolbarUpdate, { passive: true });
  window.addEventListener("resize", queueFloatingToolbarUpdate, { passive: true });
  window.addEventListener("scroll", queueEncryptedThumbnailPump, {passive: true});
  $(".workspace").addEventListener("scroll", queueEncryptedThumbnailPump, {passive: true});
  window.addEventListener("resize", queueEncryptedThumbnailPump, {passive: true});
  $("#display-toggle").addEventListener("click", () => { state.listMode = !state.listMode; renderItems(); });
  $("#selection-clear").addEventListener("click", clearSelectionWithoutRefresh);
  $("#selection-all").addEventListener("click", selectAllVisibleItems);
  $("#selection-rename").addEventListener("click", openSelectedRenameDialog);
  $("#selection-favorite").addEventListener("click", () => { void toggleSelectedFavorites(); });
  $("#selection-password").addEventListener("click", openSelectedFolderSettings);
  $("#selection-lock").addEventListener("click", lockSelectedFolder);
  $("#selection-download").addEventListener("click", () => startSelectedDownloads("ダウンロード"));
  $("#selection-offline").addEventListener("click", saveSelectedOffline);
  $("#selection-share").addEventListener("click", () => {
    const { files, folders } = selectedItems();
    if (files.length && folders.length) {
      setNotice("ファイルとフォルダは同時に共有できません。", true);
      return;
    }
    if (folders.length === 1 && !files.length) {
      openShareDialog("folder", folders[0]);
      return;
    }
    if (folders.length > 1) {
      openShareDialog("folder-selection", folders);
      return;
    }
    if (files.length === 1) openShareDialog("file", files[0]);
    else if (files.length > 1) openShareDialog("selection", files);
  });
  $("#selection-move")?.addEventListener("click", openMoveDialog);
  // 移動確定はフォームの既定動作に依存させない。
  // キャッシュ更新の前後で任意機能の要素が不足しても、この2つは先に登録する。
  $("#move-submit")?.addEventListener("click", moveSelectedItems);
  $("#move-form")?.addEventListener("submit", moveSelectedItems);
  $("#move-dialog")?.addEventListener("cancel", event => { if (state.movePicker?.moving) event.preventDefault(); });
  $("#move-picker-up")?.addEventListener("click", movePickerUp);
  $("#selection-delete").addEventListener("click", deleteSelectedItems);
  $("#open-thumbnail-maintenance").addEventListener("click", openThumbnailMaintenance);
  $("#desktop-thumbnail-maintenance").addEventListener("click", openThumbnailMaintenance);
  $("#thumbnail-maintenance-start").addEventListener("click", startThumbnailMaintenance);
  $("#thumbnail-maintenance-cancel").addEventListener("click", () => state.thumbnailMaintenance?.controller.abort());
  $("#thumbnail-maintenance-dialog").addEventListener("close", () => state.thumbnailMaintenance?.controller.abort());
  $("#clear-device-cache").addEventListener("click", clearCurrentDeviceCache);
  $("#device-cache-limit").addEventListener("change", changePlaybackCacheLimit);
  $("#open-offline-manager").addEventListener("click", openOfflineManager);
  $("#cancel-offline-save").addEventListener("click", cancelOfflineSave);
  $("#offline-cancel").addEventListener("click", cancelOfflineSave);
  $("#offline-dismiss").addEventListener("click", dismissOfflineProgress);
  $("#offline-select-all").addEventListener("click", selectAllOfflineEntries);
  $("#offline-delete-selected").addEventListener("click", deleteSelectedOfflineEntries);
  $("#offline-delete-all").addEventListener("click", deleteAllOfflineEntries);
  $("#offline-manager-list").addEventListener("change", syncOfflineManagerActions);
  $("#offline-manager-list").addEventListener("click", handleOfflineManagerClick);
  $("#folder-rename-form").addEventListener("submit", saveFolderName);
  $("#upload-cancel").addEventListener("click", cancelUploads);
  $("#upload-dismiss").addEventListener("click", dismissUploadMessage);
  $("#upload-safety-cancel").addEventListener("click", cancelPendingSafetyUpload);
  $("#upload-safety-continue").addEventListener("click", continuePendingSafetyUpload);
  $("#download-cancel").addEventListener("click", cancelDownloads);
  $("#download-close").addEventListener("click", closeDownloadDialog);
  $("#download-retry-wake").addEventListener("click", requestTransferWakeLock);
  $("#keep-screen-awake").addEventListener("change", async (event) => {
    await syncTransferWakeLock();
  });
  document.addEventListener("visibilitychange", handleTransferVisibility);
  $("#vault-form").addEventListener("submit", handleVaultForm);
  $("#copy-recovery-code").addEventListener("click", copyRecoveryCode);
  $("#recovery-saved").addEventListener("change", (event) => { $("#recovery-close").disabled = !event.target.checked; });
  $("#recovery-close").addEventListener("click", closeRecoveryDialog);
  $$("[data-view], [data-kind]").forEach((button) => button.addEventListener("click", () => selectSection(button)));
  $$(".dialog-close").forEach((button) => button.addEventListener("click", () => {
    const dialog = button.closest("dialog");
    if (dialog.id === "move-dialog" && state.movePicker?.moving) return;
    if (dialog.id === "preview-dialog") requestPreviewClose();
    else dialog.close();
  }));
  $$("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => {
    if (event.target !== dialog || ["vault-dialog", "recovery-dialog"].includes(dialog.id)) return;
    if (dialog.id === "move-dialog" && state.movePicker?.moving) return;
    if (dialog.id === "preview-dialog") requestPreviewClose();
    else dialog.close();
  }));
}

function finishFilePickerInteraction() {
  state.filePickerActive = false;
  document.dispatchEvent(new Event("troom:auto-update-ready"));
}

function handleInstallPrompt(event) {
  event.preventDefault();
  state.installPrompt = event;
  updateInstallButtons();
}

function handleAppInstalled() {
  state.installPrompt = null;
  updateInstallButtons();
  setNotice("T-Cloud Storageをホーム画面へ追加しました。");
}

function updateInstallButtons() {
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  $("#install-app-button-top").hidden = standalone;
  $("#update-app-button-top").hidden = !standalone;
}

function syncPasswordVisibilityToggle(button) {
  const input = document.getElementById(button?.dataset.passwordTarget || "");
  if (!button || !input) return;
  const visible = input.type === "text";
  const label = visible ? "パスワードを隠す" : "パスワードを表示";
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(visible));
  button.title = label;
}

function bindPasswordVisibilityToggles() {
  $$(".password-visibility-toggle[data-password-target]").forEach((button) => {
    button.innerHTML = PASSWORD_VISIBILITY_ICONS;
    syncPasswordVisibilityToggle(button);
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.passwordTarget);
      if (!input) return;
      input.type = input.type === "password" ? "text" : "password";
      syncPasswordVisibilityToggle(button);
    });
  });
}

async function updateInstalledApp() {
  const button = $("#update-app-button-top");
  if (!isInstalledAppMode()) return;
  if (state.uploading || state.activeFolderUploadOperationId || state.downloadActive || state.offlineActive || state.pendingSafetyUpload || state.filePickerActive) {
    setNotice("アップロード・ダウンロード完了後にアプリを更新してください。", true);
    return;
  }
  if (!navigator.onLine) {
    setNotice("インターネットへ接続してからアプリを更新してください。", true);
    return;
  }
  button.disabled = true;
  button.setAttribute("aria-label", "更新を確認中");
  button.title = "更新を確認中";
  setNotice("最新版を確認しています…");
  try {
    const versionResponse = await TCloudSession.fetch(`${API}/app-version?app-update=${Date.now()}`, {
      cache: "no-store",
      credentials: "same-origin"
    });
    if (!versionResponse.ok) throw new Error("公開版の確認に失敗しました");
    const publishedBuild = String((await versionResponse.json()).buildId || "").trim();
    if (!publishedBuild) throw new Error("公開版の識別番号を確認できませんでした");

    const registration = await ensurePwaWorkerRegistration();
    const updateResult = await refreshPwaWorker(registration);
    if (!updateResult.activated) throw new Error("更新用プログラムの切り替えが完了しませんでした");

    if (publishedBuild === APP_BUILD_ID) {
      resetUpdateAppButton(button);
      setNotice(`最新版です（${APP_BUILD_ID}）`);
      return;
    }

    sessionStorage.setItem(APP_UPDATE_EXPECTED_BUILD_KEY, publishedBuild);
    setNotice(`新版（${publishedBuild}）へ切り替えています…`);
    const target = new URL(location.href);
    target.searchParams.set("app-update", publishedBuild);
    window.setTimeout(() => location.replace(target.href), 100);
  } catch (error) {
    resetUpdateAppButton(button);
    setNotice(`アプリを更新できませんでした：${error.message}`, true);
  }
}

function resetUpdateAppButton(button = $("#update-app-button-top")) {
  button.disabled = false;
  button.setAttribute("aria-label", "アプリを更新");
  button.title = "アプリを更新";
}

async function ensurePwaWorkerRegistration() {
  if (!("serviceWorker" in navigator)) throw new Error("この端末はアプリ更新に対応していません");
  const commonRegistration = await window.TRoomPwaUpdater?.ensureServiceWorkerRegistration?.();
  if (commonRegistration) return commonRegistration;
  const existingRegistration = await navigator.serviceWorker.getRegistration("/cloud/");
  if (existingRegistration) return existingRegistration;
  throw new Error("更新用プログラムを準備できませんでした");
}

async function refreshPwaWorker(registration) {
  let detectedWorker = registration.installing || registration.waiting || null;
  const detectWorker = () => { detectedWorker = registration.installing || registration.waiting || detectedWorker; };
  registration.addEventListener("updatefound", detectWorker);
  try {
    await registration.update();
    const worker = registration.installing || registration.waiting || detectedWorker;
    if (!worker) return { changed: false, activated: true };
    if (worker.state === "installed") worker.postMessage({ type: "SKIP_WAITING" });
    const activated = await waitForPwaWorkerActivation(worker);
    return { changed: true, activated };
  } finally {
    registration.removeEventListener("updatefound", detectWorker);
  }
}

function waitForPwaWorkerActivation(worker, timeoutMs = 12000) {
  if (worker.state === "activated") return Promise.resolve(true);
  if (worker.state === "redundant") return Promise.resolve(false);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      worker.removeEventListener("statechange", onStateChange);
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      resolve(result);
    };
    const onStateChange = () => {
      if (worker.state === "installed") worker.postMessage({ type: "SKIP_WAITING" });
      if (worker.state === "activated") finish(true);
      if (worker.state === "redundant") finish(false);
    };
    const onControllerChange = () => finish(true);
    const timer = setTimeout(() => finish(worker.state === "activated"), timeoutMs);
    worker.addEventListener("statechange", onStateChange);
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    onStateChange();
  });
}

function reportCompletedAppUpdate() {
  const expectedBuild = sessionStorage.getItem(APP_UPDATE_EXPECTED_BUILD_KEY);
  if (!expectedBuild) return;
  sessionStorage.removeItem(APP_UPDATE_EXPECTED_BUILD_KEY);
  if (expectedBuild === APP_BUILD_ID) setNotice(`アプリを${APP_BUILD_ID}へ更新しました`);
  else setNotice(`アプリ更新を確認できませんでした（現在 ${APP_BUILD_ID}／公開 ${expectedBuild}）`, true);
}

async function installApp() {
  const prompt = state.installPrompt;
  if (prompt) {
    await prompt.prompt();
    await prompt.userChoice.catch(() => null);
    state.installPrompt = null;
    updateInstallButtons();
    return;
  }
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const android = /Android/i.test(navigator.userAgent);
  $("#install-guide-copy").textContent = ios
    ? "Safariの共有ボタンを押し、「ホーム画面に追加」→「追加」の順に選んでください。"
    : android
      ? "ブラウザ右上のメニューを開き、「ホーム画面に追加」または「アプリをインストール」を選んでください。"
      : "ブラウザのメニューまたはアドレスバーにある「アプリをインストール」「ホーム画面に追加」を選んでください。";
  $("#install-guide-dialog").showModal();
}

async function changeSort(key) {
  if (!["updated", "name", "size"].includes(key)) return;
  if (state.sort === key) state.sortDirection = state.sortDirection === "asc" ? "desc" : "asc";
  else {
    state.sort = key;
    state.sortDirection = key === "name" ? "asc" : "desc";
  }
  state.sortUsesTypeDefaults = false;
  rememberCurrentSort();
  syncSortControls();
  await loadItems();
  scrollToResultsStart();
}

function resetTypeDefaultSort() {
  const fileView = Boolean(state.folderId || state.kind);
  state.sort = fileView ? "updated" : "name";
  state.sortDirection = fileView ? "desc" : "asc";
  state.sortUsesTypeDefaults = true;
  syncSortControls();
}

function restoreFolderSortPreference(folderId = state.folderId) {
  const preferences = readSortPreferences();
  const saved = preferences[sortPreferenceLocationKey(folderId)];
  if (!saved || !["updated", "name", "size"].includes(saved.sort) || !["asc", "desc"].includes(saved.direction)) {
    resetTypeDefaultSort();
    return;
  }
  state.sort = saved.sort;
  state.sortDirection = saved.direction;
  state.sortUsesTypeDefaults = false;
  syncSortControls();
}

function rememberCurrentSort(folderId = state.folderId) {
  const preferences = readSortPreferences();
  preferences[sortPreferenceLocationKey(folderId)] = {
    sort: state.sort,
    direction: state.sortDirection,
    savedAt: Date.now()
  };
  const entries = Object.entries(preferences).sort((a, b) => Number(b[1]?.savedAt || 0) - Number(a[1]?.savedAt || 0));
  const limited = Object.fromEntries(entries.slice(0, SORT_PREFERENCE_LIMIT));
  try { localStorage.setItem(SORT_PREFERENCES_KEY, JSON.stringify(limited)); } catch {}
}

function readSortPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(SORT_PREFERENCES_KEY) || "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch {
    return {};
  }
}

function sortPreferenceLocationKey(folderId = state.folderId) {
  const role = state.session?.role === "admin" ? "admin" : "subadmin";
  const location = folderId ? `folder:${Number(folderId)}` : "root";
  return `${role}:${location}`;
}

function syncSortControls() {
  $$(".sort-controls [data-sort-key]").forEach((button) => {
    const active = button.dataset.sortKey === state.sort;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    const direction = active ? state.sortDirection : button.dataset.sortKey === "name" ? "asc" : "desc";
    button.querySelector("span").innerHTML = TCloudUI.icon(direction === "asc" ? "up" : "down");
  });
}

function openAddAction() {
  $("#add-dialog").showModal();
}

function isFileDrag(event) {
  const transfer = event.dataTransfer;
  if (!transfer) return false;
  return [...(transfer.types || [])].includes("Files")
    || [...(transfer.items || [])].some((item) => item.kind === "file")
    || Boolean(transfer.files?.length);
}

function canAcceptDroppedFiles() {
  return Boolean(state.session?.canUpload)
    && state.crypto.fileEncryptionReady
    && !state.uploading
    && !["trash", "history", "requests", "shares"].includes(state.view);
}

function handleFileDragEnter(event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  if (!canAcceptDroppedFiles()) return;
  state.dragDepth += 1;
  $("#drop-overlay").hidden = false;
}

function handleFileDragOver(event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = canAcceptDroppedFiles() ? "copy" : "none";
}

function handleFileDragLeave(event) {
  if (!state.dragDepth) return;
  state.dragDepth = Math.max(0, state.dragDepth - 1);
  if (!state.dragDepth) resetDropOverlay();
}

function resetDropOverlay() {
  state.dragDepth = 0;
  $("#drop-overlay").hidden = true;
}

async function handleFileDrop(event) {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  resetDropOverlay();
  if (!canAcceptDroppedFiles()) {
    const message = state.uploading
      ? "アップロードが完了してから、次のファイルを追加してください。"
      : "保存先のフォルダを開いてから、ファイルをドロップしてください。";
    setNotice(message, true);
    return;
  }
  try {
    const dropped = await collectDroppedContent(event.dataTransfer);
    if (dropped.folderSelection) {
      if (dropped.looseFiles.length && !state.folderId) {
        setNotice("フォルダとファイルをまとめて追加する場合は、ファイルの保存先フォルダを開いてからドロップしてください。", true);
        return;
      }
      dropped.folderSelection.looseFiles = dropped.looseFiles;
      openFolderUploadDialog(dropped.folderSelection, { append: $("#folder-upload-dialog").open });
      return;
    }
    if (!dropped.looseFiles.length) {
      setNotice("ドロップしたファイルまたはフォルダを読み取れませんでした。もう一度ドロップしてください。", true);
      return;
    }
    if (!state.folderId) {
      setNotice("ファイルを追加する場合は、保存先のフォルダを開いてからドロップしてください。", true);
      return;
    }
    uploadFiles(dropped.looseFiles);
    revealDroppedUploadProgress();
  } catch (error) {
    setNotice(`ドロップしたデータの読み取りに失敗しました：${error.message}`, true);
  }
}

function revealDroppedUploadProgress() {
  const panel = $("#upload-panel");
  if (!panel || panel.hidden) return;
  window.requestAnimationFrame(() => {
    if (!panel.hidden) panel.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}

function handleFolderInput(event) {
  const files = [...(event.target.files || [])];
  event.target.value = "";
  if (!files.length) return;
  try {
    const selection = normalizeFolderSelection(files.map((file) => ({ file, relativePath: file.webkitRelativePath || file.name })));
    openFolderUploadDialog(selection, { append: $("#folder-upload-dialog").open });
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function collectDroppedContent(dataTransfer) {
  const records = [];
  const directories = new Set();
  const candidates = [...(dataTransfer?.items || [])]
    .filter((item) => item.kind === "file")
    .map((item) => {
      let handlePromise = null;
      let entry = null;
      if (typeof item.getAsFileSystemHandle === "function") {
        try { handlePromise = Promise.resolve(item.getAsFileSystemHandle()); } catch {}
      }
      if (typeof item.webkitGetAsEntry === "function") {
        try { entry = item.webkitGetAsEntry(); } catch {}
      }
      return { handlePromise, entry };
    });
  for (const candidate of candidates) {
    let handle = null;
    if (candidate.handlePromise) try { handle = await candidate.handlePromise; } catch {}
    if (handle) {
      await collectDroppedHandle(handle, "", records, directories);
      continue;
    }
    const entry = candidate.entry;
    if (!entry) continue;
    await collectDroppedEntry(entry, "", records, directories);
  }
  for (const file of [...(dataTransfer?.files || [])]) {
    const relativePath = normalizeRelativePath(file.webkitRelativePath || file.name);
    if (relativePath) records.push({ file, relativePath });
  }
  const uniqueRecords = new Map();
  for (const record of records) {
    const relativePath = normalizeRelativePath(record.relativePath || record.file?.name);
    if (!record.file || !relativePath) continue;
    const identity = [relativePath, Number(record.file.size || 0), Number(record.file.lastModified || 0)].join("\u0000");
    if (!uniqueRecords.has(identity)) uniqueRecords.set(identity, { file: record.file, relativePath });
  }
  const folderRecords = [];
  const looseFiles = [];
  for (const record of uniqueRecords.values()) {
    if (record.relativePath.includes("/")) folderRecords.push(record);
    else looseFiles.push(record.file);
  }
  const folderSelection = directories.size || folderRecords.length
    ? normalizeFolderSelection(folderRecords, directories)
    : null;
  return { folderSelection, looseFiles };
}

async function collectDroppedHandle(handle, parentPath, records, directories) {
  const relativePath = [parentPath, handle.name].filter(Boolean).join("/");
  if (handle.kind === "file") {
    records.push({ file: await handle.getFile(), relativePath });
    return;
  }
  if (handle.kind !== "directory") return;
  directories.add(relativePath);
  if (typeof handle.values !== "function") throw new Error(`${relativePath} の中身を読み取れませんでした。`);
  for await (const child of handle.values()) await collectDroppedHandle(child, relativePath, records, directories);
}

async function collectDroppedEntry(entry, parentPath, records, directories) {
  const relativePath = [parentPath, entry.name].filter(Boolean).join("/");
  if (entry.isFile) {
    const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
    records.push({ file, relativePath });
    return;
  }
  if (!entry.isDirectory) return;
  directories.add(relativePath);
  const reader = entry.createReader();
  while (true) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    for (const child of batch) await collectDroppedEntry(child, relativePath, records, directories);
  }
}

function normalizeFolderSelection(records, explicitDirectories = new Set()) { return TCloudListing.normalizeFolderSelection(records, explicitDirectories); }

function normalizeRelativePath(value) { return TCloudListing.normalizeRelativePath(value); }

function mergeFolderSelections(current, incoming) { return TCloudListing.mergeFolderSelections(current, incoming); }

function openFolderUploadDialog(selection, { append = false } = {}) {
  if (!selection?.roots?.length) return;
  if (state.uploading || state.activeFolderUploadOperationId) {
    setNotice("現在のアップロードが完了してから、次のフォルダを追加してください。", true);
    return;
  }
  const dialog = $("#folder-upload-dialog");
  state.folderUploadSelection = append ? mergeFolderSelections(state.folderUploadSelection, selection) : selection;
  const queued = state.folderUploadSelection;
  const fileCount = queued.files.length + (queued.looseFiles?.length || 0);
  $("#folder-upload-summary").textContent = `${queued.roots.length.toLocaleString("ja-JP")}フォルダ・${fileCount.toLocaleString("ja-JP")}ファイルを、フォルダ構成を保ってまとめて保存します。（${queued.roots.join("、")}）`;
  const topLevelUpload = !state.folderId;
  $("#folder-upload-password-row").hidden = !topLevelUpload;
  $("#folder-upload-password-note").hidden = !topLevelUpload;
  $("#folder-upload-password").required = topLevelUpload;
  if (!topLevelUpload) $("#folder-upload-password").value = "";
  $("#folder-upload-error").textContent = "";
  if (!dialog.open) dialog.showModal();
}

function openFolderDialog() {
  const topLevelFolder = !state.folderId;
  $("#folder-password-enabled").checked = topLevelFolder;
  $("#folder-password-enabled").disabled = topLevelFolder;
  $("#folder-password").value = "";
  toggleNewFolderPasswordInput();
  $("#folder-dialog").showModal();
}

function toggleNewFolderPasswordInput() {
  const topLevelFolder = !state.folderId;
  if (topLevelFolder) $("#folder-password-enabled").checked = true;
  const enabled = topLevelFolder || $("#folder-password-enabled").checked;
  $("#folder-password-row").hidden = !enabled;
  $("#folder-password-note").hidden = !enabled;
  $("#folder-password").required = enabled;
  if (!enabled) $("#folder-password").value = "";
}

let cloudKeyPreparationSession = null;

async function loginWithPasskey() {
  globalThis.TCloudSession?.beginSelection();
  const button = $("#passkey-login");
  const label = button.querySelector(".passkey-login-label");
  showLoginError("");
  showCloudKeyPreparationStatus("");
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  label.textContent = "確認中…";
  try {
    if (!cloudKeyPreparationSession) {
      await clearLegacyPasskeyAdminKeys();
      const authentication = await TRoomPasskeys.authenticate("cloud", null, { prepareCloudKeys: true });
      requirePasskeyPrf(authentication, { allowUnprepared: true });
      try {
        cloudKeyPreparationSession = { credentialId: authentication.credentialId,
          crypto: await TRoomCrypto.cloudPasskeyPreparation(authentication.prfOutput), links: authentication.verified.links };
      } finally { authentication.prfOutput.fill(0); }
    }
    const preparation = cloudKeyPreparationSession;
    let links = preparation.links;
    try {
      links = (await prepareCloudKeys(preparation)).links;
      preparation.links = links;
    } catch (error) {
      if (!links.length || error.status === 401 || error.status === 403) throw error;
    }
    if (!links.length) {
      showCloudKeyPreparationStatus("ログイン済みです。鍵を解除できる管理者が次にT-Cloudへログインすると鍵が届きます。");
      return;
    }
    const link = await choosePasskeyLink(links);
    if (!link) {
      cloudKeyPreparationSession = null;
      return;
    }
    const handoff = await TRoomPasskeys.api("/auth/handoff", { service: "cloud", linkId: link.id, credentialId: preparation.credentialId });
    const session = await api("/passkey/handoff", { method: "POST", body: JSON.stringify({ handoffToken: handoff.handoffToken }) });
    cloudKeyPreparationSession = null;
    await enterApp(session, "", null, { preparation: preparation.crypto, tcloudKey: handoff.tcloudKey });
  } catch (error) {
    if (error.status === 401 || error.status === 403) cloudKeyPreparationSession = null;
    if (state.session?.authMethod === "passkey") await api("/logout", { method: "POST", body: "{}" }).catch(() => {});
    state.session = null;
    showLoginError(passkeyLoginErrorMessage(error));
  } finally {
    button.disabled = false;
    button.removeAttribute("aria-busy");
    label.textContent = cloudKeyPreparationSession ? "鍵の受け取りを確認" : "パスキーでログイン";
  }
}

function showCloudKeyPreparationStatus(message) {
  const status = $("#login-passkey-status");
  status.hidden = !message;
  status.textContent = message;
}

async function prepareCloudKeys(preparation) {
  const { credentialId, crypto: keys } = preparation;
  const request = (action, payload = {}) => TRoomPasskeys.api("/tcloud/key-preparation", { action, credentialId, ...payload });
  let current = await request("status");
  if ((current.hasMember && !current.memberVault) || (current.adminLinkId && !current.adminEnvelope && !current.receiver)) {
    if (current.hasMember && !current.memberVault) {
      const { publicKeyJwk, encryptedPayload, payloadIv } = await keys.createMemberVault();
      try {
        await request("member-vault", { vault: { publicKeyJwk, encryptedPayload, payloadIv } });
      } catch (error) {
        if (error.status !== 409 || !(await request("status")).memberVault) throw error;
      }
    }
    if (current.adminLinkId && !current.adminEnvelope && !current.receiver) {
      const { publicKeyJwk, encryptedPayload, payloadIv } = await keys.createReceiver();
      await request("admin-vault", { vault: { publicKeyJwk, encryptedPayload, payloadIv } });
    }
    current = await request("status");
  }
  if (current.receiver?.ciphertext) {
    const receiver = current.receiver;
    const binding = { sourceCredentialId: receiver.sourceCredentialId, targetCredentialId: credentialId,
      linkId: current.adminLinkId, recipientFingerprint: receiver.recipientFingerprint, adminFingerprint: current.adminFingerprint };
    const envelope = await keys.receiveAdminKey(receiver, current.adminPublicKey, binding);
    await request("admin-accept", { ...envelope, adminFingerprint: binding.adminFingerprint,
      recipientFingerprint: binding.recipientFingerprint, transferCiphertext: receiver.ciphertext });
    current = await request("status");
  }
  if (current.recipients.admin.length || current.recipients.folders.length) {
    for (const target of current.recipients.admin) {
      try {
        const binding = { sourceCredentialId: credentialId, targetCredentialId: target.credentialId,
          linkId: current.adminLinkId, recipientFingerprint: target.recipientFingerprint, adminFingerprint: current.adminFingerprint };
        const packet = await keys.sendAdminKey(current.adminEnvelope, JSON.parse(target.publicKey), binding);
        await request("admin-grant", { ...packet, targetCredentialId: binding.targetCredentialId,
          recipientFingerprint: binding.recipientFingerprint, adminFingerprint: binding.adminFingerprint });
      } catch (error) {
        if (error.status === 401) throw error;
      }
    }
    if (current.recipients.folders.length) {
      const privateKey = await keys.unlockAdminVault(current.adminEnvelope);
      for (const target of current.recipients.folders) {
        try {
          const folderKey = await TRoomCrypto.unlockFolderAsAdmin(target.folder, privateKey);
          const wrappedKey = await TRoomCrypto.wrapFolderKeyForIdentity(folderKey, JSON.parse(target.publicKey));
          await request("folder-grant", { targetCredentialId: target.credentialId, linkId: target.linkId,
            recipientFingerprint: target.recipientFingerprint, wrappedKey });
        } catch (error) {
          if (error.status === 401) throw error;
        }
      }
      current = await request("status");
    }
  }
  return current;
}

function requirePasskeyPrf(authentication, { allowUnprepared = false } = {}) {
  if (!authentication.prfOutput || (!allowUnprepared && !["admin", "folder-member"].includes(authentication.link?.accountId))) {
    throw new Error("この端末ではT-Cloudの安全なパスキー復号を利用できません。PRF対応のブラウザ・端末でパスキーを使用してください。");
  }
}

function passkeyLoginErrorMessage(error) {
  if (error.name === "PasskeyOptionsError") {
    return "パスキーの認証情報を読み取れませんでした。画面を再読み込みして、もう一度お試しください。";
  }
  if (error.message === "このブラウザは端末のロック解除ログインに対応していません。ID・パスワードでログインしてください。") {
    return "このブラウザはパスキーログインに対応していません。対応するブラウザ・端末でパスキーを使用してください。";
  }
  return error.message;
}

function ordinaryPasskeyLink(links) {
  const members = links.filter((link) => link.accountId === "folder-member").sort((a, b) => Number(a.rootFolderId) - Number(b.rootFolderId));
  if (!members.length) return null;
  return { ...members[0], id: "cloud-member", accountDisplayName: "通常利用", displayLabel: "通常利用",
    roleLabel: "承認されたフォルダを利用", scopeLabel: null,
    folderScopes: members.map((link) => ({ serviceLinkId: link.id, rootFolderId: Number(link.rootFolderId) })) };
}

async function choosePasskeyLink(links) {
  const ordinary = ordinaryPasskeyLink(links);
  const admins = links.filter((link) => link.accountId === "admin").map((link) => ({ ...link,
    accountDisplayName: "管理者として利用", displayLabel: "管理者として利用", roleLabel: "T-Cloud全体を管理", scopeLabel: null }));
  if (!admins.length && ordinary) return ordinary;
  const selection = TRoomPasskeys.chooseLinkDialog([...admins, ...(ordinary ? [ordinary] : [])], "cloud");
  const title = document.querySelector("#troom-passkey-account-title");
  if (title) title.textContent = "T-Cloudを開く方法を選択";
  const dialog = title?.closest("dialog");
  if (!dialog) return selection;
  const marker = crypto.randomUUID();
  history.pushState({ ...history.state, tcloudLoginMode: marker }, "", location.href);
  const cancel = () => dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
  const back = (event) => { event.stopImmediatePropagation(); cancel(); };
  const outside = (event) => {
    const rect = dialog.getBoundingClientRect();
    return event.target === dialog && (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom);
  };
  let pointer = null;
  dialog.addEventListener("pointerdown", (event) => { pointer = outside(event) ? event.pointerId : null; });
  dialog.addEventListener("pointercancel", () => { pointer = null; });
  dialog.addEventListener("pointerup", (event) => {
    const dismiss = pointer === event.pointerId && outside(event);
    pointer = null;
    if (dismiss) { event.preventDefault(); event.stopPropagation(); cancel(); }
  });
  window.addEventListener("popstate", back, true);
  try { return await selection; }
  finally {
    window.removeEventListener("popstate", back, true);
    if (history.state?.tcloudLoginMode === marker) {
      await new Promise((resolve) => {
        const finish = (event) => { event?.stopImmediatePropagation(); clearTimeout(timer); window.removeEventListener("popstate", finish, true); resolve(); };
        const timer = window.setTimeout(() => finish(), 1000);
        window.addEventListener("popstate", finish, true);
        history.back();
      });
    }
  }
}

function resumePasskeyLink(links, session) {
  if (session.folderScopes) {
    const ordinary = links.find((link) => link.id === "cloud-member") || ordinaryPasskeyLink(links);
    if (!ordinary || JSON.stringify(ordinary.folderScopes) !== JSON.stringify(session.folderScopes)) throw new Error("前回の利用範囲を再開できません。ログイン画面から選び直してください。");
    return ordinary;
  }
  const link = links.find((item) => item?.id === session.serviceLinkId
    && item.accountId === session.serviceAccountId
    && item.role === session.role
    && (item.rootFolderId ?? null) === (session.rootFolderId ?? null));
  if (!link) throw new Error("前回の利用範囲を再開できません。ログイン画面から選び直してください。");
  return link;
}

async function enterApp(session, password = "", accountKey = null, passkeyContext = null) {
  if (state.session && (state.session.sessionCacheId !== session.sessionCacheId
    || state.session.serviceAccountId !== session.serviceAccountId || state.session.role !== session.role)) releaseSessionState();
  globalThis.TCloudSession?.bind(session, false);
  state.crypto = { config: null, accountKey: null, adminPrivateKey: null, publicKey: null, folderKeys: new Map(), fileEncryptionReady: false };
  state.session = session;
  state.loginId = String(session.loginId || $("#login-id").value || "").trim().toLowerCase();
  state.credentialSalt = String(session.credentialSalt || "");
  applyPlaybackCacheLimit();
  $("#account-name").textContent = session.accountName;
  $("#desktop-thumbnail-maintenance").hidden = session.role !== "admin";
  syncAccountIdentity();
  $("#edit-file-button").hidden = !session.canEditFiles && !session.canRenameUnlockedItems;
  $("#delete-file-button").hidden = !session.canDelete && !session.canTrashUnlockedFiles;
  $$('[data-view="trash"]').forEach((button) => { button.hidden = !session.canDelete; });
  $$('[data-view="conflicts"]').forEach((button) => { button.hidden = false; });
  $$('[data-view="shares"]').forEach((button) => { button.hidden = session.role !== "admin"; });
  $("#share-file-button").hidden = true;
  $("#share-folder-button").hidden = true;
  syncAvailableActions();
  $("#storage-meter").hidden = session.role !== "admin";
  $("#mobile-storage-summary").hidden = session.role !== "admin";
  $("#mobile-usage-details-action").hidden = session.role !== "admin";
  const restoredNavigation = initializeNavigationHistory();
  setViewTitle(state.folderId ? "ファイル" : "フォルダ");
  await prepareCryptoSession(password, accountKey, passkeyContext);
  if (state.session !== session) return { ok: false, stale: true };
  globalThis.TCloudSession?.check();
  // Startup uses the same atomic list/position commit as history navigation.
  $("#boot-view").hidden = true;
  $("#login-view").hidden = true;
  $("#app-view").hidden = false;
  document.body.classList.add("cloud-app-open");
  let loaded = await navigateToFolder(restoredNavigation.folderId, restoredNavigation.folderName,
    { pushHistory: false, resetScroll: false, restoreEntry: restoredNavigation });
  if (loaded.stale || state.session !== session) return loaded;
  if (!loaded.ok && !loaded.restoreFailed && restoredNavigation.folderId && [403, 404, 423].includes(Number(loaded.error?.status))) {
    loaded = await navigateToFolder(null, "フォルダ", { pushHistory: false, resetScroll: true });
    if (loaded.stale || state.session !== session) return loaded;
    if (loaded.ok) {
      history.replaceState(navigationEntry(null, "フォルダ"), "", location.href);
      activeNavigationEntry = history.state;
      setNotice("前回開いていたフォルダの再確認が必要なため、フォルダ一覧を表示しました。", true);
    }
  }
  if (!loaded.ok) return loaded;
  if (session.role === "admin") scheduleUsageLoad();
  scheduleLegacyFolderMigration();
  return loaded;
}

async function logout() {
  globalThis.TCloudSession?.check();
  await api("/logout", { method: "POST", body: "{}" });
  await stopPictureInPicturePreview();
  state.crypto = { config: null, accountKey: null, adminPrivateKey: null, publicKey: null, folderKeys: new Map(), fileEncryptionReady: false };
  if (state.session?.authMethod === "passkey") {
    await clearCachedPasskeyKeys(state.session.sessionCacheId);
    await clearLegacyPasskeyAdminKeys();
  }
  else await clearCachedAdminKeys();
  releaseSessionState();
  globalThis.TCloudSession?.end();
  location.reload();
}

function initializeNavigationHistory() {
  history.scrollRestoration = "manual";
  if (state.historyReady) return navigationEntry(state.folderId, $("#view-title").textContent);
  const saved = history.state?.tcloud ? history.state : null;
  const folderId = Number.isInteger(Number(saved?.folderId)) && Number(saved.folderId) > 0 ? Number(saved.folderId) : null;
  const folderName = String(saved?.folderName || (folderId ? "ファイル" : "フォルダ"));
  state.folderId = folderId;
  state.kind = String(saved?.kind || "");
  state.view = String(saved?.view || "all");
  state.query = String(saved?.query || "");
  state.listMode = Boolean(saved?.listMode);
  restoreFolderSortPreference(folderId);
  syncSearchInputs();
  setViewTitle(folderId ? "ファイル" : "フォルダ");
  const entry = {
    ...navigationEntry(folderId, folderName),
    scrollX: Math.max(0, Number(saved?.scrollX) || 0),
    scrollY: Math.max(0, Number(saved?.scrollY) || 0),
    originType: ["folder", "file"].includes(saved?.originType) ? saved.originType : "",
    originId: Number.isInteger(Number(saved?.originId)) && Number(saved.originId) > 0 ? Number(saved.originId) : null,
    originOffsetY: Number.isFinite(saved?.originOffsetY) ? saved.originOffsetY : null,
    kind: state.kind,
    view: state.view,
    query: state.query,
    listMode: state.listMode,
    loadedFolderCount: Math.max(0, Number(saved?.loadedFolderCount) || 0),
    loadedFileCount: Math.max(0, Number(saved?.loadedFileCount) || 0),
    renderLimit: Math.max(ITEM_RENDER_BATCH_SIZE, Number(saved?.renderLimit) || 0)
  };
  history.replaceState(entry, "", location.href);
  activeNavigationEntry = entry;
  state.historyReady = true;
  return entry;
}

function navigationEntry(folderId, folderName) {
  return { tcloud: true, navigationId: crypto.randomUUID(), folderId: folderId ? Number(folderId) : null, folderName: folderName || (folderId ? "ファイル" : "フォルダ"), previewId: null };
}

function setViewTitle(value) {
  const title = String(value || "");
  $("#view-title").textContent = title;
  $("#view-title").title = title;
}

function rememberCurrentNavigationPosition(originType = "", originId = null) {
  if (!state.historyReady || folderNavigation) return;
  const current = history.state?.tcloud
    ? history.state
    : navigationEntry(state.folderId, $("#view-title").textContent);
  const entry = captureNavigationPosition(current, originType, originId);
  cacheNavigationPosition(entry);
  history.replaceState(entry, "", location.href);
  activeNavigationEntry = entry;
}

function captureNavigationPosition(current, originType = current?.originType || "", originId = current?.originId) {
  const selector = navigationOriginSelector({ originType, originId });
  const anchor = selector ? $(selector)?.getBoundingClientRect() : null;
  return {
    ...current,
    folderId: state.folderId ? Number(state.folderId) : null,
    folderName: $("#view-title").textContent,
    scrollX: Math.max(0, appScrollPosition().x || 0),
    scrollY: Math.max(0, appScrollPosition().y || 0),
    originType: ["folder", "file"].includes(originType) ? originType : "",
    originId: Number.isInteger(Number(originId)) && Number(originId) > 0 ? Number(originId) : null,
    originOffsetY: anchor ? anchor.top - (appScrollRoot()?.getBoundingClientRect().top || 0) : null,
    kind: state.kind,
    view: state.view,
    query: state.query,
    listMode: state.listMode,
    sort: state.sort,
    sortDirection: state.sortDirection,
    sortUsesTypeDefaults: state.sortUsesTypeDefaults,
    loadedFolderCount: state.folders.length,
    loadedFileCount: state.files.length,
    renderLimit: state.itemRenderLimit
  };
}

function cacheNavigationPosition(entry) {
  if (!entry?.navigationId) return;
  navigationPositions.delete(entry.navigationId);
  navigationPositions.set(entry.navigationId, entry);
  if (navigationPositions.size > 128) navigationPositions.delete(navigationPositions.keys().next().value);
}

function cancelFolderNavigation() {
  navigationGeneration++;
  folderNavigation = null;
  $(".workspace").inert = false;
  $(".workspace").removeAttribute("aria-busy");
  setHistoryNavigationLoading(false);
}

function setHistoryNavigationLoading(loading) {
  $(".workspace").classList.toggle("is-history-loading", loading);
  $("#folder-navigation-loading").hidden = !loading;
}

function navigateToAncestor(folderId, folderName) {
  if (Number(folderId || 0) === Number(state.folderId || 0) && state.view === "all") return Promise.resolve({ ok: true });
  const previous = [...navigationPositions.values()].reverse().find(entry =>
    Number(entry.folderId || 0) === Number(folderId || 0) && entry.view === "all");
  return navigateToFolder(folderId, folderName, previous ? { restoreEntry: previous, resetScroll: false } : {});
}

async function navigateToFolder(folderId, folderName, options = {}) {
  enforceFolderPortraitOrientation();
  const { pushHistory = true, load = true, resetScroll = pushHistory, originType = "", originId = null, restoreEntry = null } = options;
  // Preserve layout for scroll restoration, but do not expose the outgoing
  // folder after the browser's history preview. A newer navigation owns this state.
  const hideSource = load && ((!pushHistory && Boolean(restoreEntry))
    || $(".workspace").classList.contains("is-history-loading"));
  const replaceSelectionHistory = pushHistory && state.selectionHistoryActive;
  if (replaceSelectionHistory) {
    clearFileSelection(true, false);
    state.selectionHistoryActive = false;
  }
  if (pushHistory && state.historyReady) rememberCurrentNavigationPosition(originType, originId);
  cancelFolderNavigation();
  history.scrollRestoration = "manual";
  const navigation = { generation: navigationGeneration, loadGeneration: null };
  folderNavigation = navigation;
  $(".workspace").inert = true;
  $(".workspace").setAttribute("aria-busy", "true");
  setHistoryNavigationLoading(hideSource);
  state.folderId = folderId ? Number(folderId) : null;
  state.kind = restoreEntry ? String(restoreEntry.kind || "") : "";
  state.view = restoreEntry ? String(restoreEntry.view || "all") : "all";
  state.query = restoreEntry ? String(restoreEntry.query || "") : "";
  if (restoreEntry) state.listMode = Boolean(restoreEntry.listMode);
  restoreFolderSortPreference(state.folderId);
  if (restoreEntry && ["name", "updated", "size"].includes(restoreEntry.sort)) {
    state.sort = restoreEntry.sort;
    state.sortDirection = restoreEntry.sortDirection === "desc" ? "desc" : "asc";
    state.sortUsesTypeDefaults = Boolean(restoreEntry.sortUsesTypeDefaults);
  }
  const title = folderName || (state.folderId ? "ファイル" : "フォルダ");
  if (pushHistory && state.historyReady) {
    const entry = { ...restoreEntry, ...navigationEntry(state.folderId, title) };
    if (replaceSelectionHistory) history.replaceState(entry, "", location.href);
    else history.pushState(entry, "", location.href);
  }
  activeNavigationEntry = history.state;
  let result = { ok: true };
  try {
    if (load) result = await loadItems();
    if (folderNavigation !== navigation || result.stale) return { ok: false, stale: true };
    if (restoreEntry && result.ok) {
      const restored = await restoreNavigationPosition(restoreEntry, { prepareOnly: true });
      if (restored?.stale) return restored;
      if (restored?.ok === false) result = { ...restored, restoreFailed: true };
    }
    if (folderNavigation !== navigation) return { ok: false, stale: true };
    // Commit the complete list and its position in the same task, before paint.
    folderNavigation = null;
    if (!result.ok) {
      state.folders = []; state.files = []; state.folderSummary = null;
      navigation.breadcrumbs = [];
    }
    setViewTitle(result.ok ? title : state.folderId ? "ファイル" : "フォルダ");
    syncSearchInputs();
    syncSortControls();
    syncNavigationActiveState();
    syncAvailableActions();
    renderBreadcrumbs(navigation.breadcrumbs || state.breadcrumbs);
    renderItems();
    if (restoreEntry && result.ok) applyNavigationPosition(restoreEntry);
    else if (resetScroll) resetFolderScrollPosition();
    scheduleBackgroundListingPage(state.itemLoadGeneration);
    return result;
  } finally {
    if (navigation.generation === navigationGeneration) {
      folderNavigation = null;
      $(".workspace").inert = false;
      $(".workspace").removeAttribute("aria-busy");
      setHistoryNavigationLoading(false);
    }
  }
}

function showLoginView() {
  document.body.classList.remove("cloud-app-open");
  $("#boot-view").hidden = true;
  $("#login-view").hidden = false;
  $("#app-view").hidden = true;
}

// Mobile has one scroll container; desktop retains document scrolling.
function appScrollRoot() {
  return globalThis.matchMedia?.("(max-width: 900px)").matches ? $(".workspace") : null;
}
function appScrollPosition() {
  const root = appScrollRoot();
  return root ? { x: root.scrollLeft, y: root.scrollTop } : { x: window.scrollX, y: window.scrollY };
}
function scrollAppTo(options) { (appScrollRoot() || window).scrollTo(options); }
function resetFolderScrollPosition() {
  scrollAppTo({ top: 0, left: 0, behavior: "auto" });
  floatingToolbarState.lastScrollY = 0;
  floatingToolbarState.direction = "";
  floatingToolbarState.travel = 0;
  floatingToolbarState.forceVisibleUntil = 0;
  hideFloatingToolbar();
}

function selectionScrollPosition() {
  return { ...appScrollPosition(), folderId: state.folderId, generation: state.itemLoadGeneration };
}

function restoreSelectionScrollPosition(position) {
  const restore = () => {
    if (!position || position.folderId !== state.folderId || position.generation !== state.itemLoadGeneration
      || history.state?.selection || history.state?.previewId) return;
    scrollAppTo({ top: position.y, left: position.x, behavior: "auto" });
  };
  // Native history scroll restoration runs after popstate; restore in the following frames.
  requestAnimationFrame(() => { restore(); requestAnimationFrame(restore); });
}

async function handleHistoryNavigation(event) {
  let target = event.state;
  if (!target?.tcloud) return;
  if (target.previewId && photoHistoryFiles.has(target.photoHistoryId)) {
    target = { ...target, previewId: photoHistoryFiles.get(target.photoHistoryId) };
  }
  if (activeNavigationEntry?.tcloud && !folderNavigation) {
    cacheNavigationPosition(captureNavigationPosition(activeNavigationEntry));
  }
  target = { ...target, ...navigationPositions.get(target.navigationId), previewId: target.previewId };
  state.handlingPopState = true;
  try {
    const sameFolder = Number(target.folderId || 0) === Number(state.folderId || 0);
    if (state.selectionClearBackPending) {
      const position = state.selectionClearScrollPosition;
      state.selectionClearBackPending = false;
      state.selectionClearScrollPosition = null;
      if (sameFolder && !target.previewId) {
        restoreSelectionScrollPosition(position);
        return;
      }
    }
    const previewOriginId = ($("#preview-dialog").open || state.previewCloseOrigin) && sameFolder && !target.previewId
      ? Number(state.previewFileId || state.previewCloseOrigin?.id)
      : null;
    const origin = state.previewCloseOrigin || {x: state.previewOriginScrollX, y: state.previewOriginScrollY};
    if ((state.selectionMode || getSelection().count("file") || getSelection().count("folder"))
      && !(sameFolder && (target.selection || target.previewId))) {
      const position = selectionScrollPosition();
      state.selectionHistoryActive = false;
      clearFileSelection(true, false);
      if (sameFolder && !target.previewId && !previewOriginId) {
        restoreSelectionScrollPosition(position);
        return;
      }
    }
    state.previewHistoryActive = false;
    state.previewClosePending = false;
    state.previewCloseOrigin = null;
    if ($("#preview-dialog").open) $("#preview-dialog").close();
    if (previewOriginId) {
      restorePreviewOrigin(previewOriginId, origin.x, origin.y);
      return;
    }
    const loaded = await navigateToFolder(target.folderId, target.folderName, { pushHistory: false, restoreEntry: target });
    if (!loaded.ok) return;
    if (target.previewId) {
      const file = state.files.find((item) => Number(item.id) === Number(target.previewId));
      if (file) await openPreview(file, { pushHistory: false });
    }
  } finally {
    state.handlingPopState = false;
  }
}

function restorePreviewOrigin(fileId, scrollX = state.previewOriginScrollX, scrollY = state.previewOriginScrollY) {
  const generation = state.itemLoadGeneration, scope = displayCacheScope(), navigation = navigationGeneration;
  const left = Number.isFinite(Number(scrollX)) ? Math.max(0, Number(scrollX)) : 0;
  const top = Number.isFinite(Number(scrollY)) ? Math.max(0, Number(scrollY)) : null;
  const restore = () => {
    if (generation !== state.itemLoadGeneration || scope !== displayCacheScope() || navigation !== navigationGeneration) return;
    if (top !== null) {
      scrollAppTo({ top, left, behavior: "auto" });
      return;
    }
    const card = $(`.file-card[data-file-id="${Number(fileId)}"]`);
    card?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };
  restore();
  requestAnimationFrame(() => {
    restore();
    requestAnimationFrame(restore);
  });
  window.setTimeout(restore, 80);
}

function navigationOriginSelector(entry) {
  if (entry?.originType === "folder" && Number(entry.originId) > 0) {
    return `.folder-card[data-folder-id="${Number(entry.originId)}"]`;
  }
  if (entry?.originType === "file" && Number(entry.originId) > 0) {
    return `.file-card[data-file-id="${Number(entry.originId)}"]`;
  }
  return "";
}

async function ensureNavigationOriginRendered(entry) {
  const generation = state.itemLoadGeneration;
  const navigation = navigationGeneration;
  const signal = state.itemLoadController?.signal;
  let searchedOrigin = false;
  for (let attempt = 0; attempt < 256;) {
    if (generation !== state.itemLoadGeneration || navigation !== navigationGeneration || signal?.aborted) return { ok: false, stale: true };
    const folderIndex = entry.originType === "folder"
      ? state.folders.findIndex((folder) => Number(folder.id) === Number(entry.originId))
      : -1;
    const fileIndex = entry.originType === "file"
      ? state.files.findIndex((file) => Number(file.id) === Number(entry.originId))
      : -1;
    const found = folderIndex >= 0 || fileIndex >= 0;
    const enough = (state.itemNextFolderOffset == null || state.folders.length >= (Number(entry.loadedFolderCount) || 0))
      && (state.itemNextFileOffset == null || state.files.length >= (Number(entry.loadedFileCount) || 0));
    const originIndex = folderIndex >= 0 ? folderIndex : fileIndex >= 0 ? state.folders.length + fileIndex : -1;
    // Leave space below a displaced anchor so its saved viewport offset is reachable.
    state.itemRenderLimit = Math.max(state.itemRenderLimit, Number(entry.renderLimit) || 0,
      originIndex >= 0 ? originIndex + ITEM_RENDER_BATCH_SIZE : 0);
    if (enough && (found || !navigationOriginSelector(entry) || searchedOrigin)) break;
    if (!state.progressiveItemsLoading) break;
    if (state.itemPageLoading) await nextRenderOpportunity(true);
    else {
      attempt += 1;
      // A moved anchor may be just beyond the saved range; search at most one extra page.
      const searchOrigin = enough;
      const page = await loadNextItemPage({ restore: true, entry, searchOrigin });
      if (searchOrigin) searchedOrigin = true;
      if (page?.ok === false) return page;
      if (page?.exhausted) break;
    }
  }
  if (generation !== state.itemLoadGeneration || navigation !== navigationGeneration || signal?.aborted) return { ok: false, stale: true };
  if ((state.itemNextFolderOffset != null && state.folders.length < (Number(entry.loadedFolderCount) || 0))
    || (state.itemNextFileOffset != null && state.files.length < (Number(entry.loadedFileCount) || 0))) {
    const error = new Error("表示範囲を復元できませんでした。フォルダを開き直してください。");
    handleError(error);
    return { ok: false, error };
  }
  if (generation === state.itemLoadGeneration && navigation === navigationGeneration && !folderNavigation) renderItems();
}

async function restoreNavigationPosition(entry, { prepareOnly = false } = {}) {
  if (!entry || (!entry.tcloud && !prepareOnly)) return { ok: true };
  const generation = state.itemLoadGeneration, navigation = navigationGeneration;
  const result = await ensureNavigationOriginRendered(entry);
  if (generation !== state.itemLoadGeneration || navigation !== navigationGeneration || state.itemLoadController?.signal.aborted) return { ok: false, stale: true };
  if (result?.ok === false) return result;
  if (!prepareOnly) applyNavigationPosition(entry);
  return { ok: true };
}

function applyNavigationPosition(entry) {
  const left = Math.max(0, Number(entry.scrollX) || 0);
  let top = Math.max(0, Number(entry.scrollY) || 0);
  const selector = navigationOriginSelector(entry);
  const anchor = selector ? $(selector) : null;
  if (anchor && Number.isFinite(entry.originOffsetY)) {
    top = Math.max(0, anchor.getBoundingClientRect().top + appScrollPosition().y
      - (appScrollRoot()?.getBoundingClientRect().top || 0) - entry.originOffsetY);
  }
  scrollAppTo({ top, left, behavior: "auto" });
  if (appScrollPosition().y + 2 < top && selector) $(selector)?.scrollIntoView({ block: "center", inline: "nearest" });
}

async function prepareCryptoSession(password = "", accountKey = null, passkeyContext = null) {
  const selectedSession = state.session;
  const assertSelected = () => {
    globalThis.TCloudSession?.check();
    if (state.session !== selectedSession) throw Object.assign(new Error("ログイン状態が変わりました。"), {status:419});
  };
  try {
    // initialize already fetched and checked this config to validate the cached
    // key. Reuse it only within that same startup/session, never across logins.
    const reuseStartupConfig = passkeyContext?.cached && passkeyContext.config
      && passkeyContext.configSession === selectedSession;
    const config = reuseStartupConfig ? passkeyContext.config : await api("/crypto-config");
    assertSelected();
    state.crypto.config = config;
    if (!config.initialized) {
      setCryptoStatus("暗号化鍵：初期設定前", false);
      if (state.session.role === "admin") openVaultDialog("setup");
      else setNotice("管理者による暗号化の初期設定が必要です。", true);
      return;
    }
    const publicKey = await crypto.subtle.importKey(
      "jwk",
      config.publicKeyJwk,
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["encrypt"]
    );
    assertSelected();
    state.crypto.publicKey = publicKey;
    state.crypto.fileEncryptionReady = true;
    syncAvailableActions();
    if (state.session.authMethod === "passkey") {
      const keys = passkeyContext?.tcloudKey || {};
      const cached = passkeyContext?.cached;
      if (cached && cached.binding !== passkeyCacheBinding(state.session, config)) throw new Error("端末内の暗号鍵を再確認してください。");
      if (state.session.role === "admin") {
        if (!cached && !passkeyContext?.prfOutput && !passkeyContext?.preparation) throw new Error("この端末ではT-Cloudのパスキー復号を利用できません。PRF対応のブラウザ・端末でパスキーを使用してください。");
        if (!cached && !keys.admin_private_prf) throw new Error("このパスキーには管理者暗号鍵が登録されていません。管理者PWで復旧登録してください。");
        const privateKey = cached?.privateKey || (passkeyContext.preparation
          ? await passkeyContext.preparation.unlockAdminVault(keys.admin_private_prf)
          : await TRoomCrypto.unlockAdminPrivateKeyWithPasskey(passkeyContext.prfOutput, keys.admin_private_prf));
        assertSelected();
        state.crypto.adminPrivateKey = privateKey;
        await saveCachedPasskeyKeys(selectedSession, config, privateKey);
        assertSelected();
        setCryptoStatus("暗号化鍵：パスキーで解除済み", true);
        return;
      }
      if (state.session.role === "member") {
        if (!cached && !passkeyContext?.prfOutput && !passkeyContext?.preparation) throw new Error("この端末ではT-Cloudのパスキー復号を利用できません。PRF対応のブラウザ・端末でパスキーを使用してください。");
        const scopes = memberFolderScopes();
        const wrappedKeys = cached?.wrappedFolderKeys || keys.folder_keys_rsa || (keys.folder_key_rsa ? [{ ...scopes[0], wrappedKey: keys.folder_key_rsa.wrappedKey }] : []);
        if ((!cached && !keys.client_private_prf) || !scopes.length || scopes.length !== wrappedKeys.length) throw new Error("T-Cloudの安全な鍵委譲が完了していません。管理者の承認をご確認ください。");
        const privateKey = cached?.privateKey || (passkeyContext.preparation
          ? await passkeyContext.preparation.unlockMemberVault(keys.client_private_prf)
          : await TRoomCrypto.unlockPasskeyClientPrivateKey(passkeyContext.prfOutput, keys.client_private_prf));
        const unlocked = new Map();
        for (const scope of scopes) {
          const wrapped = wrappedKeys.find((item) => item.serviceLinkId === scope.serviceLinkId && Number(item.rootFolderId) === scope.rootFolderId);
          if (!wrapped?.wrappedKey) throw new Error("フォルダの鍵委譲を確認できません。");
          unlocked.set(scope.rootFolderId, await TRoomCrypto.unlockDelegatedFolderKey(privateKey, wrapped.wrappedKey));
        }
        assertSelected();
        for (const [id, key] of unlocked) state.crypto.folderKeys.set(id, key);
        await saveCachedPasskeyKeys(selectedSession, config, privateKey, wrappedKeys);
        assertSelected();
        setCryptoStatus("暗号化鍵：パスキーで解除済み", true);
        return;
      }
    }
    if (state.session.role !== "admin") {
      if (accountKey) state.crypto.accountKey = accountKey;
      else if (password) state.crypto.accountKey = await TRoomCrypto.deriveAccountKey(password, state.loginId, state.credentialSalt);
      await loadCachedFolderKeys();
      setCryptoStatus("暗号化鍵：フォルダ単位", true);
      return;
    }
    if (!password) {
      const cachedPrivateKey = await loadCachedAdminKey(config);
      assertSelected();
      if (cachedPrivateKey) {
        state.crypto.adminPrivateKey = cachedPrivateKey;
        setCryptoStatus("暗号化鍵：解除済み", true);
        return;
      }
      setCryptoStatus("暗号化鍵：ロック中", false);
      openVaultDialog("unlock");
      return;
    }
    const resolvedAccountKey = accountKey || await TRoomCrypto.deriveAccountKey(password, state.loginId, state.credentialSalt);
    const privateKey = await TRoomCrypto.unlockAdminPrivateKey(resolvedAccountKey, config);
    assertSelected();
    state.crypto.accountKey = resolvedAccountKey;
    state.crypto.adminPrivateKey = privateKey;
    await saveCachedAdminKey(config, privateKey);
    setCryptoStatus("暗号化鍵：解除済み", true);
  } catch (error) {
    if (error.status === 419 || state.session !== selectedSession) throw error;
    setCryptoStatus("暗号化鍵：要確認", false);
    setNotice(error.message, true);
    if (state.session?.authMethod === "passkey") throw error;
    if (state.session?.role === "admin") openVaultDialog(state.crypto.config?.initialized ? "unlock" : "setup");
  }
}

function openVaultDialog(mode) {
  const isSetup = mode === "setup";
  $("#vault-dialog").dataset.mode = mode;
  $("#vault-title").textContent = isSetup ? "暗号化を初期設定" : "暗号化鍵を解除";
  const localNotice = ["localhost", "127.0.0.1"].includes(location.hostname)
    ? " 現在はローカル確認環境です。ここで作る復旧鍵は本番環境へ引き継がれないため、画面確認だけにしてください。"
    : "";
  $("#vault-copy").textContent = isSetup
    ? `管理者用の暗号化鍵と緊急用復旧鍵をこの端末で生成します。処理には数秒かかることがあります。${localNotice}`
    : "ファイルを復号するため、管理者パスワードをもう一度入力してください。パスワードは暗号化鍵の生成にだけ使用します。";
  $("#vault-submit").textContent = isSetup ? "暗号化を設定する" : "暗号化鍵を解除";
  $("#vault-password").value = "";
  $("#vault-error").textContent = "";
  if (!$("#vault-dialog").open) $("#vault-dialog").showModal();
  setTimeout(() => $("#vault-password").focus(), 80);
}

async function handleVaultForm(event) {
  event.preventDefault();
  const mode = $("#vault-dialog").dataset.mode || "unlock";
  const submit = $("#vault-submit");
  submit.disabled = true;
  $("#vault-password").disabled = true;
  $("#vault-error").textContent = "";
  submit.textContent = mode === "setup" ? "安全な鍵を生成中…" : "暗号化鍵を確認中…";
  try {
    const accountKey = await TRoomCrypto.deriveAccountKey($("#vault-password").value, state.loginId, state.credentialSalt);
    if (mode === "setup") {
      const vault = await TRoomCrypto.createVault(accountKey);
      await api("/crypto-setup", { method: "POST", body: JSON.stringify(vault.payload) });
      state.crypto.config = await api("/crypto-config");
      state.crypto.accountKey = accountKey;
      state.crypto.adminPrivateKey = vault.privateKey;
      state.crypto.publicKey = await crypto.subtle.importKey("jwk", vault.publicKeyJwk, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
      state.crypto.fileEncryptionReady = true;
      await saveCachedAdminKey(state.crypto.config, vault.privateKey);
      syncAvailableActions();
      $("#vault-dialog").close();
      showRecoveryCode(vault.recoveryCode);
      setCryptoStatus("暗号化鍵：解除済み", true);
      setNotice("端末側暗号化の初期設定が完了しました。復旧鍵を安全に保管してください。");
      await loadItems();
      scheduleLegacyFolderMigration();
    } else {
      const privateKey = await TRoomCrypto.unlockAdminPrivateKey(accountKey, state.crypto.config);
      state.crypto.accountKey = accountKey;
      state.crypto.adminPrivateKey = privateKey;
      await saveCachedAdminKey(state.crypto.config, privateKey);
      $("#vault-dialog").close();
      setCryptoStatus("暗号化鍵：解除済み", true);
      setNotice("暗号化鍵を解除しました。");
      await loadItems();
      scheduleLegacyFolderMigration();
    }
  } catch (error) {
    $("#vault-error").textContent = error.message;
  } finally {
    $("#vault-password").value = "";
    $("#vault-password").disabled = false;
    submit.disabled = false;
    submit.textContent = mode === "setup" ? "暗号化を設定する" : "暗号化鍵を解除";
  }
}

function vaultCacheKey(config) {
  return `${state.loginId}:${String(config?.createdAt || "v1")}`;
}

function passkeyCacheBinding(session, config) {
  if (session?.authMethod !== "passkey" || !["admin", "member"].includes(session.role)
    || !session.sessionCacheId || !session.identityId || !session.credentialId || !session.serviceLinkId
    || !session.serviceAccountId || !session.sessionVersion || !session.passkeySessionEpoch
    || !config?.initialized) return "";
  if (session.role === "admin" && (session.rootFolderId != null || session.folderScopes?.length)) return "";
  if (session.role === "member" && !validWrappedFolderScopes(memberFolderScopes(session))) return "";
  return JSON.stringify([1, session.sessionCacheId, session.credentialId, session.identityId, "passkey",
    session.role, session.serviceAccountId, session.serviceLinkId, session.cloudScopeId,
    session.rootFolderId ?? null, session.role === "member" ? memberFolderScopes(session) : [], session.sessionVersion, session.passkeySessionEpoch,
    config.cryptoVersion, config.createdAt, config.publicKeyJwk]);
}

function validPasskeyPrivateKey(key) {
  return key instanceof CryptoKey && key.type === "private" && key.extractable === false
    && key.algorithm.name === "RSA-OAEP" && key.algorithm.hash.name === "SHA-256"
    && key.usages.length === 1 && key.usages[0] === "decrypt";
}

async function passkeyCacheOperation(mode, operation) {
  let database;
  try {
    database = await openVaultCache();
    if (!database) return null;
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(VAULT_CACHE_STORE, mode);
      const request = operation(transaction.objectStore(VAULT_CACHE_STORE));
      transaction.oncomplete = () => resolve(request.result || null);
      transaction.onerror = transaction.onabort = () => reject(transaction.error);
    });
  } catch { return null; }
  finally { database?.close(); }
}

async function loadCachedPasskeyKeys(session, config) {
  const binding = passkeyCacheBinding(session, config);
  if (!binding || !(session.expiresAt * 1000 > Date.now())) return null;
  const record = await passkeyCacheOperation("readonly", store => store.get(`passkey-session:${session.sessionCacheId}`));
  try {
    if (!record || record.cacheType !== "passkey-session" || record.binding !== binding
      || !Number.isSafeInteger(record.expiresAt) || !validPasskeyPrivateKey(record.privateKey)) throw new Error("CacheMismatch");
    // Verify the opaque key before app entry; corrupt records fall back to PRF.
    if (session.role === "admin") {
      const publicKey = await crypto.subtle.importKey("jwk", config.publicKeyJwk, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const encrypted = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, publicKey, challenge);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "RSA-OAEP" }, record.privateKey, encrypted));
      if (!plain.every((value, index) => value === challenge[index]) || plain.length !== challenge.length) throw new Error("CacheCorrupt");
    } else {
      const scopes = memberFolderScopes(session);
      if (!validWrappedFolderScopes(record.wrappedFolderKeys) || record.wrappedFolderKeys.length !== scopes.length) throw new Error("CacheMismatch");
      for (const scope of scopes) {
        const wrapped = record.wrappedFolderKeys.find(item => item.serviceLinkId === scope.serviceLinkId && item.rootFolderId === scope.rootFolderId);
        if (!wrapped?.wrappedKey) throw new Error("CacheMismatch");
        await TRoomCrypto.unlockDelegatedFolderKey(record.privateKey, wrapped.wrappedKey);
      }
    }
    await updateCachedPasskeyExpiry(session.sessionCacheId, session.expiresAt);
    return { ...record, expiresAt: session.expiresAt };
  } catch {
    await clearCachedPasskeyKeys(session.sessionCacheId);
    return null;
  }
}

function validWrappedFolderScopes(scopes) {
  return Array.isArray(scopes) && scopes.length > 0 && scopes.length <= 16
    && scopes.every(item => typeof item?.serviceLinkId === "string" && item.serviceLinkId
      && Number.isSafeInteger(item.rootFolderId) && item.rootFolderId > 0)
    && new Set(scopes.map(item => item.serviceLinkId)).size === scopes.length
    && new Set(scopes.map(item => item.rootFolderId)).size === scopes.length;
}

async function saveCachedPasskeyKeys(session, config, privateKey, wrappedFolderKeys = null) {
  const binding = passkeyCacheBinding(session, config);
  if (!binding || !validPasskeyPrivateKey(privateKey) || !(session.expiresAt * 1000 > Date.now())) return;
  const scopes = memberFolderScopes(session);
  if (session.role === "member" && (!validWrappedFolderScopes(wrappedFolderKeys) || wrappedFolderKeys.length !== scopes.length
    || !scopes.every(scope => wrappedFolderKeys.some(item => item.serviceLinkId === scope.serviceLinkId && item.rootFolderId === scope.rootFolderId && typeof item.wrappedKey === "string")))) return;
  globalThis.TCloudSession?.check();
  await passkeyCacheOperation("readwrite", store => {
    const key = "passkey-session:" + session.sessionCacheId, request = store.get(key);
    request.onsuccess = () => {
      globalThis.TCloudSession?.check();
      const existing = request.result;
      store.put({ cacheType: "passkey-session", binding, privateKey,
        wrappedFolderKeys: session.role === "member" ? scopes.map(scope => ({ ...scope, wrappedKey: wrappedFolderKeys.find(item => item.serviceLinkId === scope.serviceLinkId && item.rootFolderId === scope.rootFolderId).wrappedKey })) : null,
        sessionCacheId: session.sessionCacheId, expiresAt: Math.max(session.expiresAt, existing?.binding === binding ? existing.expiresAt || 0 : 0) }, key);
    };
    return request;
  });
}

async function updateCachedPasskeyExpiry(sessionCacheId, expiresAt) {
  if (!sessionCacheId || !Number.isSafeInteger(expiresAt) || expiresAt * 1000 <= Date.now()) return;
  await passkeyCacheOperation("readwrite", store => {
    const key = "passkey-session:" + sessionCacheId, request = store.get(key);
    request.onsuccess = () => {
      const record = request.result;
      if (record?.cacheType === "passkey-session" && record.sessionCacheId === sessionCacheId)
        store.put({ ...record, expiresAt: Math.max(record.expiresAt || 0, expiresAt) }, key);
    };
    return request;
  });
}

function startupPasskeySessionId() {
  try { return globalThis.TCloudSession?.context()?.sessionCacheId || localStorage.getItem("tcloud-current-session-v1"); }
  catch { return null; }
}

async function cleanupPasskeyCaches(session, previousSessionId) {
  if (!session?.authenticated && previousSessionId) await clearCachedPasskeyKeys(previousSessionId);
  await passkeyCacheOperation("readwrite", store => {
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      const record = cursor.value;
      if (record?.cacheType === "passkey-session" && record.sessionCacheId !== session?.sessionCacheId
        && (!Number.isSafeInteger(record.expiresAt) || record.expiresAt * 1000 <= Date.now())) cursor.delete();
      cursor.continue();
    };
    return request;
  });
}

async function clearCachedPasskeyKeys(sessionCacheId) {
  if (sessionCacheId) await passkeyCacheOperation("readwrite", store => store.delete(`passkey-session:${sessionCacheId}`));
}

function openVaultCache() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(VAULT_CACHE_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(VAULT_CACHE_STORE)) request.result.createObjectStore(VAULT_CACHE_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("端末内の暗号化鍵保存領域を開けませんでした。"));
  });
}

async function loadCachedAdminKey(config) {
  if (state.session?.authMethod === "passkey" || state.session?.role !== "admin") return null;
  let database = null;
  try {
    database = await openVaultCache();
    if (!database) return null;
    const record = await new Promise((resolve, reject) => {
      const request = database.transaction(VAULT_CACHE_STORE, "readonly").objectStore(VAULT_CACHE_STORE).get(vaultCacheKey(config));
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
    const key = record?.privateKey;
    return key instanceof CryptoKey && key.type === "private" && key.extractable === false ? key : null;
  } catch {
    return null;
  } finally {
    database?.close();
  }
}

async function saveCachedAdminKey(config, privateKey) {
  if (state.session?.authMethod === "passkey" || state.session?.role !== "admin") return;
  if (!(privateKey instanceof CryptoKey) || privateKey.type !== "private" || privateKey.extractable) return;
  let database = null;
  try {
    database = await openVaultCache();
    if (!database) return;
    await new Promise((resolve, reject) => {
      const request = database.transaction(VAULT_CACHE_STORE, "readwrite").objectStore(VAULT_CACHE_STORE)
        .put({ privateKey, storedAt: Date.now() }, vaultCacheKey(config));
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch {
    // 保存できないブラウザでは、従来どおり再入力で解除する。
  } finally {
    database?.close();
  }
}

async function clearCachedAdminKeys() {
  let database = null;
  try {
    database = await openVaultCache();
    if (!database) return;
    await new Promise((resolve, reject) => {
      const request = database.transaction(VAULT_CACHE_STORE, "readwrite").objectStore(VAULT_CACHE_STORE).clear();
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch {
    // ログアウト処理は、端末保存領域の削除失敗だけでは止めない。
  } finally {
    database?.close();
  }
}


// Legacy passkey cache keys were generated only from passkey:<identityId>.
// Folder-session keys and password-login keys are deliberately left intact.
async function clearLegacyPasskeyAdminKeys() {
  let database;
  try { database = await openVaultCache(); } catch { return; }
  if (!database) return;
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(VAULT_CACHE_STORE, "readwrite");
      const request = transaction.objectStore(VAULT_CACHE_STORE).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const record = cursor.value;
        if (/^passkey:[A-Za-z0-9_-]+:/.test(String(cursor.key)) && !record?.cacheType
          && record?.privateKey instanceof CryptoKey && record.privateKey.type === "private") cursor.delete();
        cursor.continue();
      };
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally { database.close(); }
}

function releaseSessionState() {
  selectedPhotoShare?.reset();
  uploadVideoDetailsQueue.length = 0;
  uploadVideoDetailsController?.abort();
  void state.photoFullscreen?.exit();
  photoHistoryFiles.clear();
  cancelFolderNavigation();
  navigationPositions.clear();
  activeNavigationEntry = null;
  listingView?.reset();
  if (state.session?.authMethod === "passkey") void clearCachedPasskeyKeys(state.session.sessionCacheId);
  clearTimeout(favoriteSelectionTimer);
  favoriteSelection = { key: "", ready: false, all: false, busy: false };
  state.thumbnailMaintenance?.controller.abort();
  $("#thumbnail-maintenance-failures")?.replaceChildren();
  clearTimeout(listingPageTimer);
  searchMetadataCache.clear(); searchMetadataCacheScope = "";
  searchPathFolders.clear();
  resetBackgroundMediaWork();
  for (const controller of [state.itemLoadController, state.uploadAbort, state.downloadAbort, state.offlineAbort, ...state.thumbnailLoadControllers]) controller?.abort();
  state.itemLoadGeneration++; state.previewGeneration++; state.thumbnailLoadGeneration++;
  clearTimeout(state.displayCacheWriteTimer);
  resetEncryptedThumbnailLoading();
  state.previewHistoryActive = state.previewClosePending = false;
  state.previewCloseOrigin = null;
  globalThis.TCloudMedia?.clearMedia?.();
  void stopPictureInPicturePreview().catch(() => {});
  clearPreviewUrl();
  for (const url of state.thumbnailObjectUrls.values()) URL.revokeObjectURL(url);
  state.thumbnailObjectUrls.clear();
  state.crypto = { config: null, accountKey: null, adminPrivateKey: null, publicKey: null, folderKeys: new Map(), fileEncryptionReady: false };
  state.session = null; state.loginId = "";
  state.backupMount = null;
  renderDiaryBackupMount();
  state.files = []; state.folders = []; clearSelectedRecords();
  state.movePicker = null;
  $("#content-grid").replaceChildren();
  document.querySelectorAll("video,audio").forEach(media => { media.pause(); media.removeAttribute("src"); media.load(); });
  document.querySelectorAll("dialog[open]").forEach(dialog => dialog.close());
  showLoginView();
}
globalThis.addEventListener?.("tcloud-session-invalid", releaseSessionState);
globalThis.addEventListener?.("tcloud-session-renewed", event => {
  if (state.session?.sessionCacheId === event.detail.sessionCacheId) {
    state.session.expiresAt = event.detail.expiresAt;
    if (state.session.authMethod === "passkey") void updateCachedPasskeyExpiry(event.detail.sessionCacheId, event.detail.expiresAt);
  }
});

function folderCacheKey(folderId) {
  return `${FOLDER_CACHE_PREFIX}${String(state.session?.sessionCacheId || "")}:${Number(folderId)}`;
}

async function loadCachedFolderKeys() {
  if (state.session?.role !== "subadmin" || !state.session?.sessionCacheId) return;
  let database = null;
  try {
    database = await openVaultCache();
    if (!database) return;
    const records = await new Promise((resolve, reject) => {
      const request = database.transaction(VAULT_CACHE_STORE, "readonly").objectStore(VAULT_CACHE_STORE).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
    const currentSession = String(state.session.sessionCacheId);
    for (const record of records) {
      if (record?.cacheType !== "folder" || String(record.sessionCacheId) !== currentSession) continue;
      if (record.folderKey instanceof CryptoKey && record.folderKey.type === "secret") {
        state.crypto.folderKeys.set(Number(record.folderId), record.folderKey);
      }
    }
    await removeStaleFolderKeyCache(currentSession);
  } catch {
    // 端末保存が使えない場合も、通常のフォルダPW解除は利用できる。
  } finally {
    database?.close();
  }
}

async function saveCachedFolderKey(folderId, folderKey) {
  if (state.session?.role !== "subadmin" || !state.session?.sessionCacheId || !(folderKey instanceof CryptoKey) || folderKey.type !== "secret") return;
  let database = null;
  try {
    database = await openVaultCache();
    if (!database) return;
    await new Promise((resolve, reject) => {
      const request = database.transaction(VAULT_CACHE_STORE, "readwrite").objectStore(VAULT_CACHE_STORE).put({
        cacheType: "folder",
        sessionCacheId: String(state.session.sessionCacheId),
        folderId: Number(folderId),
        folderKey,
        storedAt: Date.now()
      }, folderCacheKey(folderId));
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  } catch {
    // 保存できないブラウザでは、再読み込み後にフォルダPWを再入力する。
  } finally {
    database?.close();
  }
}

async function removeStaleFolderKeyCache(currentSession) {
  let database = null;
  try {
    database = await openVaultCache();
    if (!database) return;
    const records = await new Promise((resolve, reject) => {
      const request = database.transaction(VAULT_CACHE_STORE, "readonly").objectStore(VAULT_CACHE_STORE).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
    const stale = records.filter((record) => record?.cacheType === "folder" && String(record.sessionCacheId) !== String(currentSession));
    if (!stale.length) return;
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(VAULT_CACHE_STORE, "readwrite");
      const store = transaction.objectStore(VAULT_CACHE_STORE);
      for (const record of stale) store.delete(`${FOLDER_CACHE_PREFIX}${String(record.sessionCacheId)}:${Number(record.folderId)}`);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    database?.close();
  }
}

function isLegacyFolderName(name) {
  return !String(name || "").trim() || name === "[encrypted]";
}

async function migrateLegacyFolderNames() {
  if (state.folderNamesMigrated || state.session?.role !== "admin" || !state.crypto.adminPrivateKey) return;
  try {
    const data = await api("/legacy-folders");
    let changed = false;
    for (const folder of data.folders || []) {
      const key = await ensureAdminFolderKey(folder);
      const plaintextName = await TRoomCrypto.decryptFolderName(folder, key);
      await api(`/folders/${folder.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          cryptoVersion: 1,
          name: plaintextName,
          encryptedName: folder.encryptedName,
          nameIv: folder.nameIv,
          passwordAction: "keep"
        })
      });
      changed = true;
    }
    state.folderNamesMigrated = true;
    return changed;
  } catch (error) {
    console.warn("Folder name migration was deferred.", error);
    return false;
  }
}

function scheduleLegacyFolderMigration() {
  if (state.folderNamesMigrated || state.session?.role !== "admin" || !state.crypto.adminPrivateKey) return;
  const run = () => migrateLegacyFolderNames().then((changed) => {
    if (changed && state.view === "all") loadItems();
  });
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 3000 });
  else window.setTimeout(run, 250);
}

function showRecoveryCode(code) {
  $("#recovery-code").value = code;
  $("#recovery-saved").checked = false;
  $("#recovery-close").disabled = true;
  $("#copy-recovery-code").textContent = "復旧鍵をコピー";
  $("#recovery-dialog").showModal();
}

async function copyRecoveryCode() {
  try {
    await navigator.clipboard.writeText($("#recovery-code").value);
    $("#copy-recovery-code").textContent = "コピーしました";
  } catch {
    $("#recovery-code").select();
    $("#copy-recovery-code").textContent = "選択しました。端末のコピー操作を使用してください";
  }
}

function closeRecoveryDialog() {
  if (!$("#recovery-saved").checked) return;
  $("#recovery-code").value = "";
  $("#recovery-dialog").close();
}

function setCryptoStatus(text, ready) {
  const node = $("#crypto-status");
  node.textContent = text;
  node.classList.toggle("ready", Boolean(ready));
}

function selectSection(button) {
  cancelFolderNavigation();
  if (button.closest("#account-content")) $("#account-dialog").close();
  const managedNavigation = ["favorites", "account"].includes(button.dataset.view) || ["favorites", "account"].includes(state.view);
  if (managedNavigation && button.dataset.view === "all") { navigateToFolder(null, "フォルダ"); return; }
  const replaceSelection = managedNavigation && state.selectionHistoryActive;
  if (managedNavigation) {
    if (state.historyReady) rememberCurrentNavigationPosition();
    clearFileSelection(true, false);
    state.selectionHistoryActive = false;
  } else clearFileSelection();
  if (button.dataset.kind && !state.folderId) {
    setNotice("写真や動画は、PWを解除してフォルダを開いてから絞り込めます。", true);
    return;
  }
  if (button.dataset.view === "all") {
    navigateToFolder(null, "フォルダ");
    return;
  } else if (button.dataset.view === "account") {
    state.kind = "";
    clearSearch();
  } else if (["trash", "history", "conflicts", "requests", "shares", "favorites"].includes(button.dataset.view)) {
    state.folderId = null;
    state.kind = "";
    clearSearch();
  } else {
    state.kind = button.dataset.kind || "";
    restoreFolderSortPreference(state.folderId);
  }
  state.view = button.dataset.view || "all";
  const labels = { all: state.folderId ? "ファイル" : "フォルダ", trash: "ゴミ箱", history: "操作履歴", conflicts: "競合", requests: "削除申請", shares: "共有管理", favorites: "お気に入り", account: "アカウント", image: "写真", video: "動画", audio: "音声", document: "書類" };
  setViewTitle(labels[state.view] || labels[state.kind] || "ファイル");
  if (managedNavigation && state.historyReady) {
    history[replaceSelection ? "replaceState" : "pushState"]({ ...navigationEntry(state.folderId, $("#view-title").textContent), view: state.view, kind: state.kind, query: state.query, listMode: state.listMode }, "", location.href);
    activeNavigationEntry = history.state;
    resetFolderScrollPosition();
  }
  syncNavigationActiveState();
  syncAvailableActions();
  loadItems();
}

function syncNavigationActiveState() {
  $$("[data-view], [data-kind]").forEach((item) => {
    const active = item.dataset.kind
      ? state.view === "all" && state.kind === item.dataset.kind
      : state.view === item.dataset.view && !state.kind;
    item.classList.toggle("active", active);
    item.setAttribute("aria-current", active ? "page" : "false");
  });
}

function clearSearch() {
  getSearchInputController().clear();
}

function getSearchInputController() {
  return searchInputController ||= TCloudSearchInput.create({
    inputs: $$("#search-input, #floating-search-input"),
    clearButtons: $$("[data-search-clear]"),
    resultCount: $("#search-result-count"),
    getQuery: () => state.query,
    setQuery: query => { state.query = query; },
    invalidateSearch() {
      state.itemLoadController?.abort();
      state.itemLoadGeneration += 1;
      listingView?.reset();
      state.progressiveItemsLoading = false;
      resetEncryptedThumbnailLoading();
      resetBackgroundMediaWork();
      clearTimeout(listingPageTimer);
    },
    pauseForComposition() {
      clearTimeout(listingPageTimer);
      state.itemLoadController?.abort(); state.itemLoadGeneration++; listingView?.reset();
    },
    loadItems: () => loadItems(),
    onResults: () => scrollToResultsStart()
  });
}

async function removeCachedFolderKeys(folderIds) {
  const ids = [...new Set((folderIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  for (const id of ids) state.crypto.folderKeys.delete(id);
  if (state.session?.role !== "subadmin" || !state.session?.sessionCacheId || !ids.length) return;
  let database = null;
  try {
    database = await openVaultCache();
    if (!database) return;
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(VAULT_CACHE_STORE, "readwrite");
      const store = transaction.objectStore(VAULT_CACHE_STORE);
      for (const id of ids) store.delete(folderCacheKey(id));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } catch {
    // メモリ上の鍵は破棄済み。端末キャッシュ削除失敗は次回のサーバー認証で遮断する。
  } finally {
    database?.close();
  }
}

function syncSearchInputs(source = null) {
  getSearchInputController().sync(source);
}

function syncAvailableActions() {
  const inTrash = state.view === "trash";
  const inHistory = state.view === "history";
  const inConflicts = state.view === "conflicts";
  const inRequests = state.view === "requests";
  const inShares = ["shares", "favorites", "account"].includes(state.view);
  const insideFolder = Boolean(state.folderId);
  $("#selection-mode-button").hidden = inTrash;
  const showLogoutLabel = state.view === "all" && !insideFolder && !state.kind;
  $("#logout-button-label").hidden = !showLogoutLabel;
  $("#logout-button").classList.toggle("icon-only", !showLogoutLabel);
  $("#new-folder-button").hidden = inTrash || inHistory || inConflicts || inRequests || inShares;
  $("#new-folder-button").disabled = !state.crypto.publicKey;
  $("#upload-button").hidden = inTrash || inHistory || inConflicts || inRequests || inShares || !state.session?.canUpload;
  $("#upload-button").disabled = !state.crypto.fileEncryptionReady || state.uploading;
  $("#desktop-folder-upload-action").hidden = !state.session?.canUpload;
  $("#desktop-folder-upload-action").disabled = !state.crypto.fileEncryptionReady || state.uploading;
  $("#download-folder-button").hidden = !insideFolder || inTrash || inHistory || inConflicts || inRequests || inShares || !("showDirectoryPicker" in window);
  $("#download-folder-button").disabled = state.downloadActive;
  $("#mobile-add-button").hidden = inTrash || inHistory || inConflicts || inRequests || inShares;
  $("#mobile-upload-action").hidden = !insideFolder || !state.session?.canUpload;
  $("#mobile-upload-action").disabled = !state.crypto.fileEncryptionReady || state.uploading;
  $("#toolbar").hidden = inHistory || inConflicts || inRequests || inShares;
  $$("#search-input, #floating-search-input").forEach((input) => {
    input.placeholder = insideFolder ? "このフォルダ以下を検索" : "すべてのフォルダを検索";
  });
  if (inHistory || inConflicts || inRequests || inShares || state.uploading || state.downloadActive) hideFloatingToolbar();
  $$('[data-kind]').forEach((button) => { button.disabled = !insideFolder || inTrash || inHistory || inConflicts || inRequests || inShares; });
}

function canFallbackToDisplayListing(error) {
  const status = Number(error?.status) || 0;
  return error?.name !== "AbortError" && (status ? status >= 500 && status <= 599
    : globalThis.TCloudSession?.isNetworkError?.(error) === true);
}

async function loadItems() {
  syncAccountView();
  state.backupMount = null;
  renderDiaryBackupMount();
  clearTimeout(listingPageTimer);
  searchPathFolders.clear();
  const loadGeneration = ++state.itemLoadGeneration;
  if (folderNavigation) {
    if (folderNavigation.loadGeneration === null) folderNavigation.loadGeneration = loadGeneration;
    else cancelFolderNavigation();
  }
  state.itemLoadController?.abort();
  const itemLoadController = new AbortController();
  state.itemLoadController = itemLoadController;
  const itemLoadSignal = itemLoadController.signal;
  listingView?.reset();
  state.itemRenderLimit = ITEM_RENDER_BATCH_SIZE;
  state.itemPageParams = "";
  state.itemNextFolderOffset = null;
  state.itemNextFileOffset = null;
  state.itemPageLoading = false;
  state.itemLoadedFolderIds = new Set();
  state.itemLoadedFileIds = new Set();
  let renderedInitialItems = false;
  let renderedCachedItems = false;
  resetEncryptedThumbnailLoading();
  resetBackgroundMediaWork();
  invalidateStoredConflicts();
  clearFileSelection(false);
  setNotice("");
  state.folderSummary = null;
  state.canTrashCurrentFolderContents = false;
  state.progressiveItemsLoading = false;
  try {
    if (state.view === "account") {
      state.folders = []; state.files = []; state.history = []; state.requests = []; state.shares = [];
      state.breadcrumbs = [];
      if (state.folderId) {
        // Retain the folder's device-storage controls, including when returning
        // through History, after the normal API has rechecked its current access.
        const data = await api(`/items?folderId=${Number(state.folderId)}&pageSize=1`, { signal: itemLoadSignal });
        if (loadGeneration !== state.itemLoadGeneration) return { ok: false, stale: true };
        await hydrateSearchFolderKeyRecords(data.breadcrumbs || []);
        if (loadGeneration !== state.itemLoadGeneration || itemLoadSignal.aborted) return { ok: false, stale: true };
        state.breadcrumbs = (data.breadcrumbs || []).map(folder => searchPathFolders.get(Number(folder.id)) || folder);
      }
      renderBreadcrumbs([]);
      await refreshAccountContent();
    } else if (state.view === "trash") {
      const data = await api("/trash", { signal: itemLoadSignal });
      state.folders = (await hydrateFolderRecords(data.folders || [])).map((folder) => ({ ...folder, trashed: true }));
      state.files = (await hydrateFileRecords(data.files || [])).map((file) => ({ ...file, trashed: true }));
      state.history = [];
      state.requests = [];
      state.shares = [];
      renderBreadcrumbs([]);
    } else if (state.view === "conflicts") {
      state.folders = [];
      state.files = [];
      state.history = [];
      state.requests = [];
      state.shares = [];
      renderBreadcrumbs([]);
      state.conflictScanRunning = true;
      renderItems();
      await loadConflictOverview();
    } else if (state.view === "history") {
      const data = await api("/upload-history", { signal: itemLoadSignal });
      state.folders = [];
      state.files = [];
      state.history = await hydrateUploadHistoryRecords(data.history || []);
      state.requests = [];
      state.shares = [];
      renderBreadcrumbs([]);
    } else if (state.view === "requests") {
      const data = await api("/deletion-requests", { signal: itemLoadSignal });
      state.folders = [];
      state.files = [];
      state.history = [];
      state.requests = await hydrateDeletionRequestRecords(data.requests || []);
      state.shares = [];
      renderBreadcrumbs([]);
    } else if (state.view === "shares") {
      if (state.session?.role !== "admin") throw new Error("共有管理は管理者だけ利用できます。");
      const data = await api("/shares", { signal: itemLoadSignal });
      state.folders = [];
      state.files = [];
      state.history = [];
      state.requests = [];
      state.shares = await hydrateShareRecords(data.shares || []);
      renderBreadcrumbs([]);
    } else {
      const favorites = state.view === "favorites";
      const serverSort = state.sortUsesTypeDefaults || state.sort === "name" ? "updated-desc" : `${state.sort}-${state.sortDirection}`;
      const params = new URLSearchParams({ sort: serverSort });
      if (state.folderId) params.set("folderId", state.folderId);
      if (state.kind) params.set("kind", state.kind);
      if (state.query) {
        params.set("searchCandidates", "1");
      }
      params.set("pageSize", String(INITIAL_ITEM_PAGE_SIZE));
      params.set("offset", "0");
      const cacheKey = state.query || favorites ? "" : displayListingCacheKey(params);
      const dataPromise = favorites
        ? fetchFavoritesPage({ pageSize: INITIAL_ITEM_PAGE_SIZE }, itemLoadSignal)
        : api(`/items?${params}`, { signal: itemLoadSignal });
      const cacheAccess = displayListingCacheAccess();
      const cachePromise = cacheKey ? readDisplayListingCache(cacheKey, itemLoadSignal, cacheAccess) : Promise.resolve(null);
      // Never publish a cache before /items settles. Only a proven transport/5xx
      // failure may use it; success does not wait for IDB or hide hydration errors.
      const data = await dataPromise.catch(async error => {
        if (canFallbackToDisplayListing(error) && cacheAccess.check()) {
          const cached = await cachePromise;
          if (cached && loadGeneration === state.itemLoadGeneration && !itemLoadSignal.aborted && cacheAccess.check(cached)) {
            renderCachedDisplayListing(cached);
            renderedInitialItems = true;
            renderedCachedItems = true;
          }
        }
        throw error;
      });
      if (loadGeneration !== state.itemLoadGeneration) return { ok: false, stale: true, error: null };
      if (!data || !Array.isArray(data.folders) || !Array.isArray(data.files)) {
        throw new Error("一覧の応答を確認できませんでした。フォルダを開き直してください。");
      }
      state.canTrashCurrentFolderContents = Boolean(data.canTrashContents);
      state.folderSummary = state.folderId ? {
        fileCount: Number(data.folder?.fileCount || 0),
        folderCount: Number(data.folder?.folderCount || 0),
        totalFileCount: Number(data.folder?.totalFileCount || 0),
        totalSizeBytes: Number(data.folder?.totalSizeBytes || 0)
      } : null;
      await hydrateSearchFolderKeyRecords(data.searchFolders || []);
      await hydrateSearchFolderKeyRecords(data.breadcrumbs || []);
      const breadcrumbs = (data.breadcrumbs || []).map(folder => searchPathFolders.get(Number(folder.id)) || folder);
      const [initialFolders, initialFiles] = await Promise.all([
        hydrateFolderRecords(data.folders || [], { preserveOrder: true }),
        hydrateFileRecords(data.files || [], { preserveOrder: true })
      ]);
      if (loadGeneration !== state.itemLoadGeneration || itemLoadSignal.aborted) return { ok: false, stale: true, error: null };
      state.folders = finalizeHydratedFolders(initialFolders);
      state.backupMount = data.backupMount || null;
      state.files = finalizeHydratedFiles(initialFiles);
      state.history = [];
      state.requests = [];
      state.shares = [];
      renderBreadcrumbs(breadcrumbs);
      let nextFolderOffset = normalizeNextItemOffset(data.nextFolderOffset);
      let nextFileOffset = normalizeNextItemOffset(data.nextFileOffset);
      state.itemPageParams = params.toString();
      state.itemNextFolderOffset = nextFolderOffset;
      state.itemNextFileOffset = nextFileOffset;
      state.itemLoadedFolderIds = new Set(state.folders.map((folder) => Number(folder.id)));
      state.itemLoadedFileIds = new Set(state.files.map((file) => Number(file.id)));
      state.progressiveItemsLoading = nextFolderOffset != null || nextFileOffset != null;
      renderItems();
      syncUnlockedTopFolderNames();
      renderedInitialItems = true;
      scheduleDisplayListingCacheWrite(cacheKey);
      scheduleBackgroundListingPage(loadGeneration);
    }
    if (!renderedInitialItems) renderItems();
    syncUnlockedTopFolderNames();
    scheduleStoredConflictScan();
    return { ok: true, error: null };
  } catch (error) {
    if (error?.name === "AbortError" || itemLoadSignal.aborted) return { ok: false, stale: true, error: null };
    if (loadGeneration !== state.itemLoadGeneration) return { ok: false, stale: true, error: null };
    state.progressiveItemsLoading = false;
    if (clearDeniedListingResults(error)) { handleError(error); return { ok: false, error }; }
    if (!renderedCachedItems || !canFallbackToDisplayListing(error)) {
      state.folders = [];
      state.files = [];
      state.history = []; state.requests = []; state.shares = [];
      state.folderSummary = null;
      state.breadcrumbs = [];
      if (state.view === "all") setViewTitle(state.folderId ? "ファイル" : "フォルダ");
      renderBreadcrumbs([]);
      renderItems();
      handleError(error);
      return { ok: false, error };
    }
    if (renderedInitialItems) {
      scheduleEncryptedThumbnailLoading();
      scheduleMissingMediaDurations();
      scheduleMissingVideoThumbnails();
      setNotice("残りのファイルを読み込めませんでした。通信状態を確認して、もう一度開いてください。", true);
      return { ok: true, partial: true, error };
    }
    handleError(error);
    return { ok: false, error };
  }
}

function fetchFavoritesPage({ folderOffset = 0, fileOffset = 0, pageSize }, signal) {
  const params = new URLSearchParams({ pageSize: String(pageSize) });
  if (folderOffset === null) params.set("filesOnly", "1");
  else params.set("folderOffset", String(folderOffset));
  if (fileOffset === null) params.set("foldersOnly", "1");
  else params.set("fileOffset", String(fileOffset));
  return api(`/favorites?${params}`, { signal });
}

function nextRenderOpportunity(priority = false) {
  return new Promise((resolve) => {
    // Restoration is user-blocking; yield a task for input/cancellation, not an idle frame.
    if (priority) { window.setTimeout(resolve, 0); return; }
    const ready = () => requestAnimationFrame(() => resolve());
    if ("requestIdleCallback" in window) window.requestIdleCallback(ready, { timeout: 250 });
    else window.setTimeout(ready, 24);
  });
}

async function loadNextItemPage({ restore = false, entry = null, searchOrigin = false } = {}) {
  if (state.itemPageLoading || !state.progressiveItemsLoading || !state.itemPageParams) return;
  const generation = state.itemLoadGeneration;
  const signal = state.itemLoadController?.signal;
  if (!signal || signal.aborted) return;
  state.itemPageLoading = true;
  try {
    if (restore) await nextRenderOpportunity(true);
    else if (state.query) await new Promise(resolve => setTimeout(resolve, 0));
    else await nextRenderOpportunity();
    if (generation !== state.itemLoadGeneration || signal.aborted) return;
    const baseParams = new URLSearchParams(state.itemPageParams);
    if (state.query) { baseParams.delete("q"); baseParams.delete("recursive"); baseParams.set("searchCandidates", "1"); }
    const needsPage = (records, type, count) => !restore || !entry || records.length < (Number(count) || 0)
      || (searchOrigin && entry.originType === type && !records.some(record => Number(record.id) === Number(entry.originId)));
    const folderPageParams = state.itemNextFolderOffset == null || !needsPage(state.folders, "folder", entry?.loadedFolderCount)
      ? null : new URLSearchParams(baseParams);
    const filePageParams = state.itemNextFileOffset == null || !needsPage(state.files, "file", entry?.loadedFileCount)
      ? null : new URLSearchParams(baseParams);
    if (!folderPageParams && !filePageParams) return { ok: true, exhausted: true };
    // Keep search and the single displaced-anchor look-ahead at their existing
    // bound; only the saved ordinary-folder range uses larger requests.
    const favorites = state.view === "favorites";
    const restorePageSize = favorites ? FAVORITE_ITEM_PAGE_SIZE
      : state.query || searchOrigin ? SEARCH_ITEM_PAGE_SIZE : RESTORE_ITEM_PAGE_SIZE;
    const pageSize = (remaining) => restore
      ? Math.min(restorePageSize, remaining > 0 ? remaining : restorePageSize)
      : favorites ? FAVORITE_ITEM_PAGE_SIZE : state.query ? SEARCH_ITEM_PAGE_SIZE : BACKGROUND_ITEM_PAGE_SIZE;
    if (folderPageParams) {
      folderPageParams.set("pageSize", String(pageSize(Number(entry?.loadedFolderCount) - state.folders.length)));
      folderPageParams.set("offset", String(state.itemNextFolderOffset));
      folderPageParams.set("foldersOnly", "1");
      folderPageParams.set("continuation", "1");
    }
    if (filePageParams) {
      filePageParams.set("pageSize", String(pageSize(Number(entry?.loadedFileCount) - state.files.length)));
      filePageParams.set("offset", String(state.itemNextFileOffset));
      filePageParams.set("filesOnly", "1");
      filePageParams.set("continuation", "1");
    }
    let folderPage, filePage;
    if (favorites) {
      const page = await fetchFavoritesPage({
        folderOffset: folderPageParams ? state.itemNextFolderOffset : null,
        fileOffset: filePageParams ? state.itemNextFileOffset : null,
        pageSize: Math.max(Number(folderPageParams?.get("pageSize") || 0), Number(filePageParams?.get("pageSize") || 0))
      }, signal);
      folderPage = folderPageParams ? page : null;
      filePage = filePageParams ? page : null;
    } else {
      [folderPage, filePage] = await Promise.all([
        folderPageParams ? api(`/items?${folderPageParams}`, { signal }) : null,
        filePageParams ? api(`/items?${filePageParams}`, { signal }) : null
      ]);
    }
    if (generation !== state.itemLoadGeneration || signal.aborted) return;
    const nextOffset = (page, records, key, params) => {
      if (!params) return null;
      const next = normalizeNextItemOffset(page?.[key], Number(params.get("offset")));
      if (!page || !Array.isArray(page[records])) {
        throw new Error("一覧の続きの応答を確認できませんでした。フォルダを開き直してください。");
      }
      return next;
    };
    const nextFolderOffset = nextOffset(folderPage, "folders", "nextFolderOffset", folderPageParams);
    const nextFileOffset = nextOffset(filePage, "files", "nextFileOffset", filePageParams);
    await hydrateSearchFolderKeyRecords([
      ...(folderPage?.searchFolders || []),
      ...(filePage !== folderPage ? filePage?.searchFolders || [] : [])
    ]);
    const [pageFoldersRaw, pageFilesRaw] = await Promise.all([
      hydrateFolderRecords(folderPage?.folders || [], { preserveOrder: true }),
      hydrateFileRecords(filePage?.files || [], { preserveOrder: true })
    ]);
    if (generation !== state.itemLoadGeneration || signal.aborted) return;
    const pageFolders = pageFoldersRaw.filter((folder) => matchesActiveSearchFolder(folder)).filter((folder) => {
      const id = Number(folder.id);
      if (state.itemLoadedFolderIds.has(id)) return false;
      state.itemLoadedFolderIds.add(id);
      return true;
    });
    const pageFiles = pageFilesRaw.filter((file) => matchesActiveSearchFile(file)).filter((file) => {
      const id = Number(file.id);
      if (state.itemLoadedFileIds.has(id)) return false;
      state.itemLoadedFileIds.add(id);
      return true;
    });
    state.folders = finalizeHydratedFolders([...state.folders, ...pageFolders]);
    state.files = finalizeHydratedFiles([...state.files, ...pageFiles]);
    if (folderPageParams) state.itemNextFolderOffset = nextFolderOffset;
    if (filePageParams) state.itemNextFileOffset = nextFileOffset;
    state.progressiveItemsLoading = state.itemNextFolderOffset != null || state.itemNextFileOffset != null;
    state.itemPageLoading = false;
    if (!favorites && state.sortUsesTypeDefaults && !state.query) {
      $("#content-grid .item-render-sentinel")?.remove();
      appendProgressiveItems(pageFolders, pageFiles);
      scheduleEncryptedThumbnailLoading();
      scheduleMissingMediaDurations();
      scheduleMissingVideoThumbnails();
      installItemRenderSentinel();
    } else {
      renderItems();
    }
    syncUnlockedTopFolderNames();
    if (favorites && $("#preview-dialog").open && state.selected) syncPreviewNavigation(state.selected);
    if (!state.query && !favorites) scheduleDisplayListingCacheWrite(displayListingCacheKey(baseParams));
    return { ok: true };
  } catch (error) {
    if (error?.name !== "AbortError" && generation === state.itemLoadGeneration) {
      state.progressiveItemsLoading = false;
      $("#content-grid .item-render-sentinel")?.remove();
      if (folderNavigation) {
        handleError(error);
        return { ok: false, error };
      }
      if (clearDeniedListingResults(error)) handleError(error);
      else setNotice("残りのファイルを読み込めませんでした。通信状態を確認して、もう一度開いてください。", true);
    }
  } finally {
    if (generation === state.itemLoadGeneration) {
      state.itemPageLoading = false;
      scheduleBackgroundListingPage(generation);
    }
  }
}

function scheduleBackgroundListingPage(generation) {
  clearTimeout(listingPageTimer);
  if (folderNavigation || !(state.query || state.view === "favorites")
    || !state.progressiveItemsLoading || generation !== state.itemLoadGeneration) return;
  // Continue after the initial paint, even when the first page fills the viewport.
  listingPageTimer = setTimeout(() => {
    if (generation === state.itemLoadGeneration) void loadNextItemPage();
  }, 0);
}

function clearDeniedListingResults(error) {
  if (!(state.query || state.view === "favorites") || ![401, 403, 404, 419, 423].includes(Number(error?.status))) return false;
  state.itemLoadController?.abort();
  searchMetadataCache.clear();
  resetEncryptedThumbnailLoading(); resetBackgroundMediaWork();
  state.files = []; state.folders = []; state.progressiveItemsLoading = false;
  if (state.view === "favorites") clearFileSelection(true, false);
  renderItems();
  return true;
}

function memberFolderScopes(session = state.session) {
  if (session?.role !== "member") return [];
  return session.folderScopes || [{ serviceLinkId: session.serviceLinkId, rootFolderId: Number(session.rootFolderId) }];
}

function memberCacheScope() {
  const session = state.session;
  if (session?.role !== "member" || session.serviceAccountId !== "folder-member" || !session.sessionCacheId) return "";
  const scopes = memberFolderScopes();
  if (!scopes.length || scopes.some((scope) => !scope.serviceLinkId || !Number.isSafeInteger(scope.rootFolderId) || scope.rootFolderId <= 0)) return "";
  return session.folderScopes ? `member:${JSON.stringify(scopes)}:${session.sessionCacheId}`
    : `member:${session.serviceLinkId}:${session.rootFolderId}:${session.sessionCacheId}`;
}

function offlineAccountScope(rootFolderId = Number(state.breadcrumbs[0]?.id || state.session?.rootFolderId)) {
  if (state.session?.role === "member") {
    if (!memberCacheScope()) return "";
    const scope = memberFolderScopes().find((item) => item.rootFolderId === rootFolderId);
    return scope ? `member:${scope.serviceLinkId}:${scope.rootFolderId}` : "";
  }
  return state.session?.role === "admin" ? "admin" : "subadmin";
}

function displayCacheScope() {
  if (!legacyDisplayCacheScope()) return "";
  const session = state.session;
  return `${session.role}:account-v1:${JSON.stringify([session.serviceAccountId || session.role,
    session.folderScopes || session.serviceLinkId || "", session.folderScopes ? null : session.rootFolderId || null,
    state.credentialSalt || session.credentialSalt || ""])}`;
}

function legacyDisplayCacheScope() {
  if (!state.session || !globalThis.TCloudDisplayCache?.supported?.()) return "";
  const session = state.session;
  if (!session.sessionCacheId || !["admin", "subadmin", "member"].includes(session.role)) return "";
  if (session.role === "member" && !memberCacheScope()) return "";
  return `${session.role}:${JSON.stringify([session.serviceAccountId || session.role,
    session.folderScopes || session.serviceLinkId || "", session.folderScopes ? null : session.rootFolderId || null, session.sessionCacheId,
    state.credentialSalt || session.credentialSalt || ""])}`;
}

function displayListingCacheKey(params) {
  const normalized = new URLSearchParams(params);
  normalized.delete("pageSize");
  normalized.delete("offset");
  normalized.delete("foldersOnly");
  normalized.delete("filesOnly");
  normalized.delete("continuation");
  normalized.set("folderId", state.folderId ? String(state.folderId) : "root");
  normalized.set("sortDirection", state.sortDirection);
  normalized.set("sortUsesTypeDefaults", state.sortUsesTypeDefaults ? "1" : "0");
  return normalized.toString();
}

function displayListingCacheAccess() {
  const scope = displayCacheScope();
  const session = state.session, sessionId = session?.sessionCacheId, folderId = state.folderId;
  return { scope, check(cached) {
    if (!scope || session !== state.session || sessionId !== state.session?.sessionCacheId || folderId !== state.folderId
      || scope !== displayCacheScope() || state.view !== "all") return false;
    globalThis.TCloudSession?.check();
    if (state.folderId) return state.crypto.folderKeys.has(Number(state.folderId));
    if (state.session.role === "admin") return Boolean(state.crypto.adminPrivateKey);
    if (state.session.role === "subadmin") return cached
      ? (cached.folders || []).every(folder => state.crypto.folderKeys.has(Number(folder.id))) && !(cached.files || []).length
      : state.crypto.folderKeys.size > 0;
    return state.session.role === "member" && memberFolderScopes().every(item => state.crypto.folderKeys.has(Number(item.rootFolderId)));
  } };
}

async function readDisplayListingCache(cacheKey, signal, access = displayListingCacheAccess()) {
  let onAbort;
  try {
    if (signal?.aborted || !access.check()) return null;
    const aborted = signal && new Promise(resolve => {
      onAbort = () => resolve(null);
      signal.addEventListener("abort", onAbort, { once: true });
    });
    const lookup = TCloudDisplayCache.getListing(access.scope, cacheKey, legacyDisplayCacheScope());
    const cached = await (signal ? Promise.race([lookup, aborted]) : lookup);
    if (signal?.aborted) return null;
    return access.check(cached) ? cached : null;
  } catch {
    return null;
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

function renderCachedDisplayListing(cached) {
  if (!cached || state.view !== "all") return;
  state.folders = finalizeHydratedFolders((cached.folders || []).map((folder) => ({ ...folder, cachedDisplay: true,
    isUnlocked: state.crypto.folderKeys.has(Number(folder.id)) })));
  state.files = finalizeHydratedFiles((cached.files || []).map((file) => ({ ...file, cachedDisplay: true })));
  state.breadcrumbs = (cached.breadcrumbs || []).map((folder) => ({ ...folder, cachedDisplay: true }));
  state.folderSummary = cached.folderSummary || null;
  state.canTrashCurrentFolderContents = Boolean(cached.canTrashCurrentFolderContents);
  state.itemLoadedFolderIds = new Set(state.folders.map((folder) => Number(folder.id)));
  state.itemLoadedFileIds = new Set(state.files.map((file) => Number(file.id)));
  state.progressiveItemsLoading = false;
  renderBreadcrumbs(state.breadcrumbs);
  renderItems();
}

function scheduleDisplayListingCacheWrite(cacheKey) {
  const scope = displayCacheScope();
  if (!scope || !cacheKey || state.view !== "all") return;
  const generation = state.itemLoadGeneration;
  clearTimeout(state.displayCacheWriteTimer);
  state.displayCacheWriteTimer = window.setTimeout(() => {
    if (scope !== displayCacheScope() || generation !== state.itemLoadGeneration) return;
    const payload = {
      folders: cacheSafeRecords(state.folders),
      files: cacheSafeRecords(state.files),
      breadcrumbs: cacheSafeRecords(state.breadcrumbs),
      folderSummary: state.folderSummary,
      canTrashCurrentFolderContents: state.canTrashCurrentFolderContents,
      savedAt: Date.now()
    };
    TCloudDisplayCache.putListing(scope, cacheKey, payload).catch(() => {});
  }, 120);
}

function cacheSafeRecords(records) {
  return (records || []).map((record) => {
    const copy = { ...record };
    delete copy.fileKey;
    delete copy.cachedDisplay;
    delete copy.offlineOnly;
    delete copy.offlineStorageId;
    delete copy.manualThumbnailSelecting;
    delete copy.thumbnailWriteTask;
    delete copy.thumbnailRevision;
    return copy;
  });
}

let listingView = null;
const listingRecordRevisions = new WeakMap();
let nextListingRevision = 0;
function getListingView() {
  return listingView ||= TCloudListingView.create({ grid: $("#content-grid"), highlight: TCloudUI.highlightText });
}

function listingDisplayRecords(records) {
  return Object.freeze(records.map(record => {
    if (!listingRecordRevisions.has(record)) listingRecordRevisions.set(record, ++nextListingRevision);
    return Object.freeze({ id: record.id, name: record.name, revision: listingRecordRevisions.get(record) });
  }));
}

function listingCardFactory(folders, files) {
  const folderRecords = new Map(folders.map(record => [record.id, record]));
  const fileRecords = new Map(files.map(record => [record.id, record]));
  return (kind, id) => {
    if (kind === "file") return fileCard(fileRecords.get(id));
    const folder = folderRecords.get(id);
    return folder.trashed ? trashFolderCard(folder) : folderCard(folder);
  };
}

function appendProgressiveItems(folders, files) {
  if (folderNavigation) return;
  getListingView().append(Object.freeze({
    folders: listingDisplayRecords(folders), files: listingDisplayRecords(files), limit: state.itemRenderLimit
  }), { createCard: listingCardFactory(folders, files) });
  if (folders.length || files.length) $("#empty-state").hidden = true;
  queueFloatingToolbarUpdate();
}

function normalizeNextItemOffset(value, previous = 0) {
  if (value == null) return null;
  const offset = typeof value === "number" || (typeof value === "string" && value.trim()) ? Number(value) : NaN;
  if (!Number.isSafeInteger(offset) || offset <= previous) {
    throw new Error("一覧の続きの応答を確認できませんでした。フォルダを開き直してください。");
  }
  return offset;
}

function renderItems() {
  if (folderNavigation) return;
  syncAccountView();
  renderFolderSummary();
  if (state.view === "account") { listingView?.reset(); $("#empty-state").hidden = true; $("#empty-trash-button").hidden = true; return; }
  renderDiaryBackupMount();
  getListingView().render(Object.freeze({
    view: state.view, generation: state.itemLoadGeneration, listMode: state.listMode, query: state.query,
    limit: state.itemRenderLimit, folders: listingDisplayRecords(state.folders), files: listingDisplayRecords(state.files)
  }), {
    createCard: listingCardFactory(state.folders, state.files),
    renderOther: grid => {
      if (state.view === "conflicts") renderConflictOverview(grid);
      if (state.view === "history") for (const item of state.history) grid.append(historyCard(item));
      if (state.view === "requests") for (const item of state.requests) grid.append(deletionRequestCard(item));
      if (state.view === "shares") for (const item of state.shares) grid.append(shareCard(item));
    }
  });
  const count = $("#search-result-count");
  if (count) { count.hidden = !state.query; count.textContent = state.progressiveItemsLoading
    ? (state.folders.length + state.files.length) + "件表示中…"
    : (state.folders.length + state.files.length) + "件"; }

  const conflictItemCount = state.view === "favorites" ? 0 : state.conflictGroups.length + (state.conflictScanRunning ? 1 : 0);
  $("#empty-state").hidden = state.folders.length + state.files.length + state.history.length + state.requests.length + state.shares.length + conflictItemCount > 0;
  if (!$("#diary-backup-mount").hidden) $("#empty-state").hidden = true;
  $("#empty-title").textContent = state.view === "favorites" ? "お気に入りはありません" : state.view === "requests" ? "削除申請はありません" : state.view === "conflicts" ? "競合候補はありません" : state.view === "history" ? "履歴がありません" : state.view === "shares" ? "共有URLはありません" : state.view === "trash" ? "ゴミ箱は空です" : (state.folderId ? "ファイルがありません" : "フォルダがありません");
  $("#empty-copy").textContent = state.view === "favorites" ? "ファイルやフォルダを選択して、お気に入りに追加できます。PWが必要なフォルダは解除後に表示します。" : state.view === "requests"
    ? "副管理者から申請が届くと、ここに表示されます。"
    : state.view === "conflicts"
    ? (state.session?.role === "subadmin" ? "PWを解除したトップフォルダ内に、競合候補はありません。" : "トップフォルダごとに確認しましたが、競合候補はありません。")
    : state.view === "history"
    ? "ファイルのアップロードが完了すると、ここに記録されます。"
    : state.view === "shares"
    ? "ファイルまたはフォルダから、期限付きの共有URLを発行できます。"
    : state.view === "trash"
    ? "削除されたファイルはありません。"
    : state.folderId
      ? "このフォルダには、まだファイルがありません。"
      : "フォルダを作成すると、ここに表示されます。";
  if ((state.query || state.view === "favorites") && state.progressiveItemsLoading && !state.folders.length && !state.files.length) {
    $("#empty-title").textContent = state.view === "favorites" ? "お気に入りを読み込んでいます…" : "検索しています…";
    $("#empty-copy").textContent = "取得した情報から順に結果を表示します。";
  }
  $("#display-toggle").innerHTML = TCloudUI.icon(state.listMode ? "grid" : "list");
  $("#display-toggle").setAttribute("aria-label", state.listMode ? "1:1表示へ切り替え" : "横長表示へ切り替え");
  $("#display-toggle").title = state.listMode ? "1:1表示へ切り替え" : "横長表示へ切り替え";
  $("#empty-trash-button").hidden = state.view !== "trash" || !state.session?.canDelete || state.files.length + state.folders.length === 0;
  scheduleEncryptedThumbnailLoading();
  scheduleMissingMediaDurations();
  scheduleMissingVideoThumbnails();
  installItemRenderSentinel();
  queueFloatingToolbarUpdate();
}

function installItemRenderSentinel() {
  if (folderNavigation) return;
  const generation = state.itemLoadGeneration;
  getListingView().observe(Object.freeze({
    view: state.view, total: state.folders.length + state.files.length, progressive: state.progressiveItemsLoading
  }), {
    reveal: () => {
      if (generation !== state.itemLoadGeneration) return;
      state.itemRenderLimit += ITEM_RENDER_BATCH_SIZE;
      renderItems();
    },
    loadMore: () => { if (generation === state.itemLoadGeneration) void loadNextItemPage(); }
  });
}

function queueFloatingToolbarUpdate() {
  if (floatingToolbarState.frame) return;
  floatingToolbarState.frame = requestAnimationFrame(() => {
    floatingToolbarState.frame = 0;
    updateFloatingToolbarFromScroll();
  });
}

function updateFloatingToolbarFromScroll() {
  const scrollY = Math.max(0, appScrollPosition().y);
  const previousScrollY = floatingToolbarState.lastScrollY;
  const delta = scrollY - previousScrollY;
  floatingToolbarState.lastScrollY = scrollY;
  if (!floatingToolbarAvailable(scrollY)) {
    floatingToolbarState.direction = "";
    floatingToolbarState.travel = 0;
    hideFloatingToolbar();
    return;
  }
  if (floatingToolbarIsBeingUsed() || performance.now() < floatingToolbarState.forceVisibleUntil) {
    showFloatingToolbar();
    return;
  }
  const direction = delta > 0 ? "down" : delta < 0 ? "up" : "";
  if (!direction) return;
  if (floatingToolbarState.direction !== direction) {
    floatingToolbarState.direction = direction;
    floatingToolbarState.travel = 0;
  }
  floatingToolbarState.travel += Math.abs(delta);
  if (floatingToolbarState.travel < FLOATING_TOOLBAR_DIRECTION_THRESHOLD) return;
  floatingToolbarState.travel = 0;
  if (direction === "up") showFloatingToolbar();
  else hideFloatingToolbar();
}

function floatingToolbarIsBeingUsed() {
  const toolbar = $("#floating-toolbar");
  return toolbar.contains(document.activeElement) || !$("#floating-location-panel").hidden;
}

function floatingToolbarAvailable(scrollY = Math.max(0, appScrollPosition().y)) {
  const toolbar = $("#toolbar");
  if (!state.session || $("#app-view").hidden || toolbar.hidden) return false;
  if (!$("#selection-bar").hidden || state.uploading || state.downloadActive) return false;
  if (document.querySelector("dialog[open]")) return false;
  return scrollY > floatingToolbarTrigger();
}

function floatingToolbarTrigger() {
  const toolbar = $("#toolbar");
  return toolbar.offsetTop + toolbar.offsetHeight + 12;
}

function showFloatingToolbar() {
  if (!floatingToolbarAvailable()) return;
  const toolbar = $("#floating-toolbar");
  toolbar.classList.add("is-visible");
  toolbar.setAttribute("aria-hidden", "false");
}

function hideFloatingToolbar() {
  const toolbar = $("#floating-toolbar");
  toolbar.classList.remove("is-visible");
  toolbar.setAttribute("aria-hidden", "true");
  closeFloatingLocation();
}

function scrollToResultsStart() {
  const grid = $("#content-grid");
  if (!grid || !floatingToolbarAvailable()) return;
  const floatingHeight = $("#floating-toolbar").offsetHeight;
  const resultsTarget = grid.getBoundingClientRect().top - (appScrollRoot()?.getBoundingClientRect().top || 0) + appScrollPosition().y - floatingHeight - 16;
  const target = Math.max(floatingToolbarTrigger() + 1, resultsTarget);
  floatingToolbarState.forceVisibleUntil = performance.now() + 700;
  scrollAppTo({ top: target, behavior: "smooth" });
  showFloatingToolbar();
}

function toggleFloatingLocation() {
  const panel = $("#floating-location-panel");
  const willOpen = panel.hidden;
  panel.hidden = !willOpen;
  $("#floating-location-button").setAttribute("aria-expanded", String(willOpen));
}

function closeFloatingLocation() {
  $("#floating-location-panel").hidden = true;
  $("#floating-location-button").setAttribute("aria-expanded", "false");
}

function closeFloatingLocationOnOutsideClick(event) {
  if (!event.target.closest(".floating-toolbar-location")) closeFloatingLocation();
}

function renderFloatingLocation(items) {
  state.breadcrumbs = items;
  const currentName = items.at(-1)?.name || (state.folderId ? $("#view-title").textContent : "すべてのファイル");
  const pathNames = ["Cloud Storage", ...items.map((item) => item.name)];
  $("#floating-folder-name").textContent = currentName;
  $("#floating-location-button").title = pathNames.join(" / ");
  const nav = $("#floating-breadcrumbs");
  nav.innerHTML = "";
  const appendLocation = (name, folderId = null) => {
    if (nav.childElementCount) {
      const divider = document.createElement("span");
      divider.textContent = "/";
      divider.setAttribute("aria-hidden", "true");
      nav.append(divider);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.addEventListener("click", () => {
      closeFloatingLocation();
      navigateToAncestor(folderId, folderId ? name : "フォルダ");
    });
    nav.append(button);
  };
  appendLocation("Cloud Storage");
  for (const item of items) appendLocation(item.name, item.id);
}

function renderFolderSummary() {
  const summary = $("#view-summary");
  const visible = state.view === "all" && Boolean(state.folderId) && Boolean(state.folderSummary);
  summary.hidden = !visible;
  if (!visible) {
    summary.textContent = "";
    return;
  }
  const showUnlockedTotals = state.session?.role === "subadmin" && state.crypto.folderKeys.has(Number(state.folderId));
  summary.textContent = showUnlockedTotals
    ? `総ファイル数：${state.folderSummary.totalFileCount.toLocaleString("ja-JP")}ファイル・総容量：${formatBytes(state.folderSummary.totalSizeBytes)}`
    : formatFolderCount(state.folderSummary);
}

function formatFolderCount(folder) {
  return `${Number(folder.fileCount || 0)}ファイル・${Number(folder.folderCount || 0)}フォルダ`;
}

function canRenameFolder(folder) {
  if (state.session?.canEditFolders) return true;
  return Boolean(state.session?.canRenameUnlockedItems && folder?.isUnlocked && state.crypto.folderKeys.has(Number(folder.id)));
}

function canShareFile(file) {
  if (!file || file.trashed || file.offlineOnly || Number(file.cryptoVersion) !== 1 || !file.fileKey) return false;
  if (state.session?.role === "admin") return true;
  return Boolean(state.session?.role === "subadmin"
    && state.canTrashCurrentFolderContents
    && Number(file.folderId) === Number(state.folderId)
    && state.crypto.folderKeys.has(Number(file.folderId)));
}

function canShareFolder(folder) {
  if (!folder || folder.trashed || Number(folder.cryptoVersion) !== 1) return false;
  if (state.session?.role === "admin") return true;
  return Boolean(state.session?.role === "subadmin"
    && folder.isUnlocked
    && state.crypto.folderKeys.has(Number(folder.id)));
}

function canShareTarget(type, target) {
  if (type === "folder") return canShareFolder(target);
  if (type === "folder-selection") return Array.isArray(target) && target.length > 1 && target.every(canShareFolder);
  if (type === "selection") return Array.isArray(target) && target.length > 1 && target.every(canShareFile);
  return canShareFile(target);
}

function syncAccountIdentity() {
  const subadmin = state.session?.role === "subadmin";
  const permissionText = state.session?.role === "admin" ? "すべての操作が可能" : "";
  const unlockedNames = [...state.unlockedTopFolderNames.values()];
  const accountText = state.session?.role === "admin"
    ? state.session.accountName
    : state.session?.role === "member"
      ? state.session.accountName
      : (unlockedNames.length ? unlockedNames.join("\n") : "未ログイン");
  $("#account-name").textContent = accountText;
  $("#mobile-account-name").textContent = accountText;
  $("#account-permission").textContent = permissionText;
  $("#mobile-account-permission").textContent = permissionText;
  $("#account-permission").hidden = subadmin;
  $("#mobile-account-permission").hidden = subadmin;
}

function syncUnlockedTopFolderNames() {
  if (state.session?.role !== "subadmin") {
    syncAccountIdentity();
    return;
  }
  if (state.view === "all" && !state.folderId) {
    const next = new Map();
    for (const folder of state.folders) {
      const id = Number(folder.id);
      if (state.crypto.folderKeys.has(id) && folder.isUnlocked) next.set(id, folder.name);
    }
    state.unlockedTopFolderNames = next;
  } else if (state.view === "all" && state.breadcrumbs.length) {
    const root = state.breadcrumbs[0];
    const id = Number(root.id);
    if (state.crypto.folderKeys.has(id)) state.unlockedTopFolderNames.set(id, root.name);
  }
  syncAccountIdentity();
}

function canOpenFolderSettings(folder) {
  return Boolean(state.session?.role === "admin" || canChangeFolderPassword(folder) || canTrashFolder(folder) || canShareFolder(folder));
}

function canChangeFolderPassword(folder) {
  if (!folder || !state.crypto.folderKeys.has(Number(folder.id))) return false;
  if (folder.isProtected && !folder.isUnlocked && state.session?.role !== "admin") return false;
  if (state.session?.canEditFolders) return true;
  return Boolean(state.session?.canRenameUnlockedItems
    && (folder.isProtected || folder.parentId));
}

function canRelockFolder(folder) {
  return Boolean(state.session?.role === "subadmin"
    && folder
    && folder.isProtected
    && folder.isUnlocked
    && state.crypto.folderKeys.has(Number(folder.id)));
}

function canRenameFile(file) {
  if (state.session?.canEditFiles) return true;
  return Boolean(state.session?.canRenameUnlockedItems && !file?.trashed && file?.fileKey && state.crypto.folderKeys.has(Number(file.folderId)));
}

function canTrashFile(file) {
  if (state.session?.canDelete) return true;
  return Boolean(state.session?.canTrashUnlockedFiles
    && state.canTrashCurrentFolderContents
    && !file?.trashed
    && Number(file?.folderId) === Number(state.folderId));
}

function canTrashFolder(folder) {
  if (state.session?.canDelete) return true;
  return Boolean(state.session?.canTrashUnlockedFiles
    && state.canTrashCurrentFolderContents
    && folder?.parentId
    && Number(folder.parentId) === Number(state.folderId)
    && (!folder.isProtected || folder.isUnlocked));
}

function unlockedMoveScopeRoot() {
  if (state.session?.role === "member") {
    const roots = new Set(memberFolderScopes().map((scope) => scope.rootFolderId));
    return state.breadcrumbs.find((folder) => roots.has(Number(folder.id)) && state.crypto.folderKeys.has(Number(folder.id))) || null;
  }
  return state.breadcrumbs.find((folder) => folder.isProtected && state.crypto.folderKeys.has(Number(folder.id))) || null;
}

function canMoveFile(file) {
  if (state.session?.canEditFiles) return !file?.trashed;
  return Boolean(state.session?.canRenameUnlockedItems
    && state.canTrashCurrentFolderContents
    && unlockedMoveScopeRoot()
    && !file?.trashed
    && file?.fileKey
    && Number(file.folderId) === Number(state.folderId));
}

function canMoveFolder(folder) {
  if (state.session?.role === "member" && memberFolderScopes().some((scope) => scope.rootFolderId === Number(folder?.id))) return false;
  if (state.session?.canEditFolders) return !folder?.trashed;
  return Boolean(state.session?.canRenameUnlockedItems
    && state.canTrashCurrentFolderContents
    && unlockedMoveScopeRoot()
    && !folder?.trashed
    && Number(folder.parentId) === Number(state.folderId)
    && state.crypto.folderKeys.has(Number(folder.id)));
}

function trashRetentionLabel(item) {
  if (item.purgeStarted) return "完全削除が確定しています（復元不可）";
  if (!item.autoDeleteEligibleAt) return "旧データ：自動削除の対象外";
  const date = new Date(item.autoDeleteEligibleAt).toLocaleString("ja-JP");
  const mode = item.retentionMode === "enabled" ? "次回定期処理から削除対象" : item.retentionMode === "dry-run" ? "試行中・自動削除なし" : "自動削除は無効";
  return `30日経過：${date}（${mode}）`;
}

function trashFolderCard(folder) {
  const card = document.createElement("article");
  card.className = "folder-card trash-folder-card";
  const button = document.createElement("button");
  button.className = "folder-open-button";
  button.type = "button";
  button.title = folder.name;
  button.setAttribute("aria-label", `フォルダ「${folder.name}」の操作を開く`);
  button.innerHTML = `<span class="folder-icon">${TCloudUI.icon("folder")}</span><span><strong>${escapeHtml(folder.name)}</strong><small class="folder-count">${formatFolderCount(folder)}・${formatBytes(folder.sizeBytes)}</small><small class="folder-lock">${escapeHtml(trashRetentionLabel(folder))}</small></span>`;
  button.addEventListener("click", () => showTrashFolderActions(folder));
  card.append(button);
  return card;
}

function folderCard(folder) {
  const card = document.createElement("article");
  card.className = "folder-card";
  card.dataset.folderId = String(folder.id);
  const button = document.createElement("button");
  button.className = "folder-open-button";
  button.type = "button";
  button.title = folder.name;
  button.setAttribute("aria-label", `フォルダ「${folder.name}」を開く`);
  const inheritsProtection = Boolean(folder.parentId && !folder.isProtected);
  const lock = folder.adminAccess ? " · 管理者アクセス" : inheritsProtection ? " · ロック解除済み" : folder.isProtected ? (folder.isUnlocked ? " · 解除済み" : " · ロック") : "";
  const searchPath = state.query && folder.searchPath
    ? `<small class="search-result-path">${escapeHtml(folder.searchPath)}</small>`
    : "";
  button.innerHTML = `<span class="folder-icon">${TCloudUI.icon(folder.isProtected || inheritsProtection ? "locked" : "folder")}</span><span><strong>${escapeHtml(folder.name)}</strong>${searchPath}<small class="folder-count">${formatFolderCount(folder)}</small>${lock ? `<small class="folder-lock">${escapeHtml(lock.slice(3))}</small>` : ""}</span>`;
  button.addEventListener("click", () => {
    if (card.dataset.longPressed === "true") {
      card.dataset.longPressed = "false";
      return;
    }
    if (state.selectionMode || getSelection().count("file") || getSelection().count("folder")) {
      toggleFolderSelection(folder, card);
      return;
    }
    openFolder(folder);
  });
  button.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    selectFolder(folder, card);
  });
  installFolderLongPressSelection(card, folder);
  card.append(button);
  const selectButton = document.createElement("button");
  selectButton.className = "folder-select-button";
  selectButton.type = "button";
  selectButton.setAttribute("aria-label", `${folder.name}を選択`);
  selectButton.setAttribute("aria-pressed", getSelection().has("folder", folder.id) ? "true" : "false");
  selectButton.addEventListener("pointerdown", (event) => event.stopPropagation());
  selectButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleFolderSelection(folder, card);
  });
  card.append(selectButton);
  if (getSelection().has("folder", folder.id)) card.classList.add("selected", "selection-pass");
  addSearchPathNavigation(card, folder, folder.parentId);
  return card;
}

async function mapWithConcurrency(records, limit, mapper) {
  const items = Array.from(records || []);
  const results = new Array(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

async function hydrateFolderRecords(records, options = {}) {
  const hydrated = await mapWithConcurrency(records, 8, async (original) => {
    const folder = { ...original };
    if (Number(folder.cryptoVersion) === 1) {
      let key = state.crypto.folderKeys.get(folder.id);
      if (state.session?.role === "subadmin" && folder.isProtected && !folder.isUnlocked) {
        key = null;
        state.crypto.folderKeys.delete(Number(folder.id));
        await removeCachedFolderKeys([folder.id]);
      }
      if (!key && (!folder.isProtected || folder.isUnlocked) && folder.parentId && folder.parentWrappedKey) {
        const parentKey = state.crypto.folderKeys.get(Number(folder.parentId));
        if (parentKey) {
          try {
            key = await TRoomCrypto.unlockFolderFromParent(folder, parentKey);
            state.crypto.folderKeys.set(Number(folder.id), key);
            await saveCachedFolderKey(folder.id, key);
          } catch {}
        }
      }
      if (!key && state.session?.role === "admin" && state.crypto.adminPrivateKey) {
        try { key = await ensureAdminFolderKey(folder); } catch {}
      }
      if (key && isLegacyFolderName(folder.name)) {
        try { folder.name = await TRoomCrypto.decryptFolderName(folder, key); }
        catch { folder.name = "名称を移行できないフォルダ"; }
      }
      folder.isUnlocked = Boolean(key);
    }
    return folder;
  });
  if (options.preserveOrder) return hydrated;
  return finalizeHydratedFolders(hydrated);
}

async function hydrateSearchFolderKeyRecords(records) {
  const generation = state.itemLoadGeneration;
  const unique = new Map();
  for (const record of records || []) unique.set(Number(record.id), record);
  for (const folder of unique.values()) {
    const [hydrated] = await hydrateFolderRecords([folder], { preserveOrder: true });
    if (generation !== state.itemLoadGeneration) return;
    searchPathFolders.set(Number(hydrated.id), hydrated);
  }
}

function finalizeHydratedFolders(hydrated) { return finalizeListingRecords(hydrated, TCloudListing.finalizeFolders); }

async function ensureAdminFolderKey(folder) {
  let key = state.crypto.folderKeys.get(folder.id);
  if (key) return key;
  if (!state.crypto.adminPrivateKey) throw new Error("管理者の暗号化鍵を解除してください。");
  key = await TRoomCrypto.unlockFolderAsAdmin(folder, state.crypto.adminPrivateKey);
  state.crypto.folderKeys.set(folder.id, key);
  return key;
}

function findFolderRecord(id) {
  return state.folders.find((folder) => Number(folder.id) === Number(id)) || searchPathFolders.get(Number(id));
}

const searchPathFolders = new Map();
function addSearchPathNavigation(card, record, folderId) {
  if (!state.query || !record.searchPath || !searchPathFolders.has(Number(folderId))) return;
  card.querySelector(".search-result-path")?.remove();
  const button = document.createElement("button");
  button.type = "button"; button.className = "search-path-button";
  button.textContent = record.searchPath; button.title = "格納フォルダを開く";
  button.addEventListener("click", event => {
    event.stopPropagation();
    const folder = findFolderRecord(folderId);
    if (folder) void openFolder(folder);
  });
  card.append(button);
}

function historyCard(item) {
  const card = document.createElement("article");
  card.className = "history-card";
  const failed = item.eventType === "download_failed";
  card.innerHTML = `<span class="history-kind">${kindSymbol(item.mediaKind)}</span><span class="history-main"><strong>${escapeHtml(item.name)}</strong><small>${item.actorLabel} · ${escapeHtml(item.eventLabel || "操作完了")}${item.deleted ? " · 削除済み" : ""}</small></span><span class="history-meta"><strong${failed ? ' class="history-error"' : ""}>${failed ? "エラー" : formatBytes(item.sizeBytes)}</strong><small>${formatDate(item.uploadedAt)}</small></span>`;
  return card;
}

async function hydrateShareRecords(records) {
  const hydrated = [];
  for (const original of records) {
    const share = { ...original, targetName: "利用できない対象", shareUrl: "", targetKey: null };
    try {
      if (["folder", "folder-selection"].includes(share.targetType) && share.folder) {
        const [folder] = await hydrateFolderRecords([share.folder]);
        share.folder = folder;
        share.targetName = share.targetType === "folder-selection" ? `${Number(share.folderCount || 0)}件のフォルダ` : folder.name;
        share.targetKey = state.crypto.folderKeys.get(Number(folder.id)) || await ensureAdminFolderKey(folder);
      } else if (["file", "selection"].includes(share.targetType) && share.file) {
        const [file] = await hydrateFileRecords([share.file]);
        share.file = file;
        share.targetName = share.targetType === "selection" ? `${Number(share.fileCount || 0)}件のファイル` : file.name;
        share.targetKey = file.fileKey || null;
      }
      if (share.targetKey) {
        const token = await TRoomCrypto.decryptShareToken(share, share.targetKey);
        share.shareUrl = `${location.origin}/cloud/share/${token}`;
      }
    } catch {
      share.targetName = "復号できない共有対象";
    }
    hydrated.push(share);
  }
  return hydrated;
}

function shareCard(share) {
  const card = document.createElement("article");
  card.className = "share-card";
  const status = ({ active: "有効", expired: "期限終了", stopped: "停止済み", unavailable: "対象なし" })[share.status] || "確認中";
  const type = share.targetType === "folder-selection" ? "共有フォルダ" : share.targetType === "folder" ? "フォルダ" : share.targetType === "selection" ? "選択したファイル" : "ファイル";
  card.innerHTML = `
    <span class="share-kind">${["folder", "folder-selection"].includes(share.targetType) ? TCloudUI.icon("folder") : share.targetType === "selection" ? TCloudUI.icon("grid") : kindSymbol(share.file?.mediaKind)}</span>
    <span class="share-main"><strong>${escapeHtml(share.targetName)}</strong><small>${type} · ${formatDateTime(share.createdAt)}に発行</small></span>
    <span class="share-meta"><strong class="share-status ${share.status}">${status}</strong><small>期限 ${formatEpoch(share.expiresAt)}</small><small>DL ${share.downloadCount}件 / エラー ${share.errorCount}件</small></span>`;
  const actions = document.createElement("div");
  actions.className = "share-card-actions";
  const copy = actionButton("URLをコピー", "secondary-button", () => copyText(share.shareUrl, "共有URLをコピーしました。").catch((error) => setNotice(error.message, true)));
  copy.disabled = !share.shareUrl;
  const history = actionButton("履歴", "secondary-button", () => openShareEvents(share));
  actions.append(copy, history);
  if (share.status === "active") actions.append(actionButton("共有を停止", "danger-button", () => stopShare(share)));
  card.append(actions);
  return card;
}

function actionButton(label, className, handler) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

async function openShareDialog(type, target) {
  if (!target || !canShareTarget(type, target)) {
    setNotice("PWで解除したフォルダ内のデータだけ共有できます。", true);
    return;
  }
  try {
    let targetKey = null;
    let folders = null;
    if (type === "folder") {
      targetKey = state.crypto.folderKeys.get(Number(target.id));
      if (!targetKey && state.session?.role === "admin") targetKey = await ensureAdminFolderKey(target);
    }
    else if (type === "folder-selection") {
      folders = target;
      for (const folder of folders) {
        let key = state.crypto.folderKeys.get(Number(folder.id));
        if (!key && state.session?.role === "admin") key = await ensureAdminFolderKey(folder);
        if (!key) throw new Error("共有するフォルダの暗号化鍵を解除できません。");
      }
      targetKey = state.crypto.folderKeys.get(Number(folders[0].id));
    }
    else if (type === "selection") targetKey = target[0]?.fileKey;
    else targetKey = target.fileKey;
    if (!targetKey) throw new Error("共有対象の暗号化鍵を解除できません。");
    const files = type === "selection" ? target : null;
    const id = type === "selection" ? Number(files[0].id) : type === "folder-selection" ? Number(folders[0].id) : Number(target.id);
    const name = type === "selection" ? `${files.length}件のファイル` : type === "folder-selection" ? `${folders.length}件のフォルダ` : target.name;
    state.shareTarget = { type, id, name, targetKey, files, folders };
    const typeLabel = type === "folder-selection" ? "共有フォルダ" : type === "folder" ? "フォルダ" : type === "selection" ? "選択したファイル" : "ファイル";
    $("#share-target").textContent = `共有対象：${name}（${typeLabel}）`;
    $("#share-expires").value = localDateTimeValue(Date.now() + 7 * 24 * 60 * 60 * 1000);
    $("#share-password").value = "";
    $("#share-password").type = "password";
    syncPasswordVisibilityToggle($("#toggle-share-password"));
    $("#generated-share-password").hidden = true;
    $("#generated-share-password").textContent = "";
    $("#share-error").textContent = "";
    $("#preview-dialog").open && $("#preview-dialog").close();
    $("#folder-settings-dialog").open && $("#folder-settings-dialog").close();
    $("#share-dialog").showModal();
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function generateSharePassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!#$%+-_";
  const random = crypto.getRandomValues(new Uint8Array(28));
  const password = [...random].map((value) => alphabet[value % alphabet.length]).join("");
  random.fill(0);
  $("#share-password").value = password;
  $("#generated-share-password").textContent = password;
  $("#generated-share-password").hidden = false;
  try { await copyText(password, "強固な共有パスワードを生成し、コピーしました。"); }
  catch { setNotice("共有パスワードを生成しました。端末のコピー権限がないため、表示された文字列をコピーしてください。", true); }
}

async function createShare(event) {
  event.preventDefault();
  const target = state.shareTarget;
  if (!target || !["admin", "subadmin"].includes(state.session?.role)) return;
  const submit = event.submitter || $("#share-form button[type='submit']");
  submit.disabled = true;
  $("#share-error").textContent = "";
  try {
    const expiresMs = new Date($("#share-expires").value).getTime();
    if (!Number.isFinite(expiresMs) || expiresMs < Date.now() + 5 * 60 * 1000) throw new Error("有効期限は5分以上先に設定してください。");
    const password = $("#share-password").value;
    const token = TRoomCrypto.toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const passwordPackage = await TRoomCrypto.createSharePackage(target.targetKey, password);
    const tokenPackage = await TRoomCrypto.encryptShareToken(token, target.targetKey);
    const selectedFiles = target.type === "selection"
      ? await Promise.all(target.files.map(async (file, index) => ({
          id: Number(file.id),
          position: index,
          ...(index === 0 ? {} : await TRoomCrypto.wrapFileForShare(file.fileKey, target.targetKey))
        })))
      : undefined;
    const selectedFolders = target.type === "folder-selection"
      ? await Promise.all(target.folders.map(async (folder, index) => ({
          id: Number(folder.id),
          position: index,
          ...(index === 0 ? {} : await TRoomCrypto.wrapFolderForShare(
            state.crypto.folderKeys.get(Number(folder.id)),
            target.targetKey
          ))
        })))
      : undefined;
    const result = await api("/shares", {
      method: "POST",
      body: JSON.stringify({
        token,
        targetType: target.type,
        targetId: target.id,
        selectedFiles,
        selectedFolders,
        expiresAt: Math.floor(expiresMs / 1000),
        ...passwordPackage,
        ...tokenPackage
      })
    });
    const url = `${location.origin}${result.sharePath}`;
    $("#share-dialog").close();
    $("#share-result-url").value = url;
    $("#share-result-password").value = password;
    $("#share-result-dialog").showModal();
    try { await copyShareBundle("共有URLを発行し、URLとPWをまとめてコピーしました。"); }
    catch { setNotice("共有URLを発行しました。自動コピーできないため、発行結果からコピーしてください。", true); }
    if (state.view === "shares") await loadItems();
  } catch (error) {
    $("#share-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

function clearShareFormSecrets() {
  $("#share-password").value = "";
  $("#share-password").type = "password";
  syncPasswordVisibilityToggle($("#toggle-share-password"));
  $("#generated-share-password").textContent = "";
  $("#generated-share-password").hidden = true;
  state.shareTarget = null;
}

function clearShareResultSecrets() {
  $("#share-result-url").value = "";
  $("#share-result-password").value = "";
}

function formatShareBundle(url, password) {
  return `【T-Cloud Storage 共有】\n\nURL\n${String(url || "")}\n\nパスワード\n${String(password || "")}`;
}

async function copyShareBundle(successMessage = "共有URLとパスワードをまとめてコピーしました。") {
  const url = $("#share-result-url").value;
  const password = $("#share-result-password").value;
  if (!url || !password) throw new Error("コピーする共有情報がありません。");
  await copyText(formatShareBundle(url, password), successMessage);
}

async function stopShare(share) {
  if (!confirm(`「${share.targetName}」の共有URLを直ちに停止しますか？`)) return;
  try {
    await api(`/shares/${share.id}/stop`, { method: "POST", body: "{}" });
    setNotice("共有URLを停止しました。");
    await loadItems();
  } catch (error) { setNotice(error.message, true); }
}

async function openShareEvents(share) {
  try {
    const data = await api(`/shares/${share.id}/events`);
    const events = [];
    for (const original of data.events || []) {
      const item = { ...original, name: "—" };
      if (item.fileId && Number(item.cryptoVersion) === 1) {
        const [file] = await hydrateFileRecords([{ ...item, id: item.fileId, createdAt: item.occurredAt }]);
        item.name = file?.name || "復号できないファイル";
      }
      events.push(item);
    }
    $("#share-events-title").textContent = `${share.targetName} の共有履歴`;
    const list = $("#share-events-list");
    list.innerHTML = "";
    if (!events.length) list.innerHTML = '<p class="share-events-empty">共有先での操作履歴はまだありません。</p>';
    for (const item of events) {
      const row = document.createElement("article");
      const label = ({ unlock_success: "PW認証成功", unlock_failed: "PW認証失敗", download_started: "ダウンロード開始", download_completed: "ダウンロード完了", download_failed: "ダウンロード失敗" })[item.eventType] || item.eventType;
      row.innerHTML = `<strong>${escapeHtml(label)}</strong><span>${escapeHtml(item.name)}</span><small>${formatDateTime(item.occurredAt)}${item.errorCode ? ` · ${escapeHtml(item.errorCode)}` : ""}</small>`;
      list.append(row);
    }
    $("#share-events-dialog").showModal();
  } catch (error) { setNotice(error.message, true); }
}

function deletionRequestCard(item) {
  const card = document.createElement("article");
  card.className = "request-card";
  card.innerHTML = `<span class="history-kind">${kindSymbol(item.mediaKind)}</span><span class="history-main"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.folderName)} · ${item.requestedBy}</small></span><span class="history-meta"><strong>${formatBytes(item.sizeBytes)}</strong><small>${formatDate(item.requestedAt)}</small></span>`;
  const approve = document.createElement("button");
  approve.className = "danger-button request-approve-button";
  approve.type = "button";
  approve.textContent = item.unavailable ? "処理済み" : "削除を承認";
  approve.disabled = item.unavailable;
  approve.addEventListener("click", () => approveDeletionRequest(item));
  card.append(approve);
  return card;
}

function openFolderSettings(folder) {
  if (!canOpenFolderSettings(folder)) {
    setNotice("このフォルダの設定は変更できません。", true);
    return;
  }
  if (folder.isProtected && !folder.isUnlocked) {
    setNotice("先にフォルダのロックを解除してください。", true);
    openFolder(folder);
    return;
  }
  state.selectedFolder = folder;
  $("#folder-settings-id").value = folder.id;
  $("#folder-settings-name").value = folder.name;
  $("#folder-password-action").value = "keep";
  $("#folder-new-password").value = "";
  $("#folder-settings-error").textContent = "";
  $("#delete-folder-button").hidden = !canTrashFolder(folder);
  $("#share-folder-button").hidden = !canShareFolder(folder);
  const canEditPassword = canChangeFolderPassword(folder);
  $("#folder-password-settings-row").hidden = !canEditPassword;
  $("#folder-password-action").disabled = !canEditPassword;
  $("#folder-new-password").disabled = !canEditPassword;
  $("#folder-password-replace-option").textContent = folder.isProtected
    ? "新しいパスワードに変更"
    : "個別パスワードを設定";
  $("#folder-inherited-settings-note").hidden = !canEditPassword || folder.isProtected;
  toggleFolderPasswordInput();
  $("#folder-settings-dialog").showModal();
}

function toggleFolderPasswordInput() {
  const replace = $("#folder-password-action").value === "replace";
  $("#folder-new-password-row").hidden = !replace;
  $("#folder-new-password").required = replace;
}

async function saveFolderSettings(event) {
  event.preventDefault();
  const id = Number($("#folder-settings-id").value);
  const passwordAction = !canChangeFolderPassword(state.selectedFolder)
    ? "keep"
    : $("#folder-password-action").value;
  $("#folder-settings-error").textContent = "";
  try {
    const folder = state.selectedFolder;
    const name = cleanEditableName($("#folder-settings-name").value);
    let passwordPackage = {};
    if (passwordAction === "replace") {
      const folderKey = state.crypto.folderKeys.get(id) || (state.session.role === "admin" ? await ensureAdminFolderKey(folder) : null);
      if (!folderKey) throw new Error("フォルダの暗号化鍵を解除してください。");
      passwordPackage = await TRoomCrypto.rewrapFolderPassword(folderKey, $("#folder-new-password").value);
    }
    await api(`/folders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name, passwordAction, ...passwordPackage })
    });
    folder.name = name;
    if (passwordAction === "replace") {
      Object.assign(folder, passwordPackage, { isProtected: true, isUnlocked: true });
    }
    $("#folder-settings-dialog").close();
    setNotice("フォルダ設定を更新しました。");
    invalidateStoredConflicts();
    await loadItems();
  } catch (error) { $("#folder-settings-error").textContent = error.message; }
}

async function deleteSelectedFolder() {
  const folder = state.selectedFolder;
  if (!folder || !canTrashFolder(folder)) return;
  const message = state.session?.canDelete ? `「${folder.name}」を中身ごとゴミ箱へ移動しますか？` : "本当に削除しますか？";
  const confirmed = state.session?.canDelete ? confirm(message) : await confirmSubadminDeletion(message);
  if (!confirmed) return;
  const button = $("#delete-folder-button");
  button.disabled = true;
  button.textContent = state.session?.canDelete ? "ゴミ箱へ移動中…" : "削除中…";
  try {
    const result = await api(`/folders/${folder.id}`, { method: "DELETE", body: "{}" });
    await removeDeviceCopiesForFolders([folder]);
    $("#folder-settings-dialog").close();
    setNotice(state.session?.canDelete
      ? `フォルダを中身ごとゴミ箱へ移動しました（合計${Number(result.deleted || 1).toLocaleString("ja-JP")}件）。`
      : "削除しました。");
    invalidateStoredConflicts();
    preserveListingAfterDeletion({ folders: [folder] });
    if (state.session?.role === "admin") await loadUsage();
  } catch (error) {
    $("#folder-settings-error").textContent = error.message;
  } finally {
    button.disabled = false;
    button.textContent = "削除";
  }
}

async function openFolder(folder) {
  if (Number(folder.cryptoVersion) === 1 && state.session.role === "admin" && !state.crypto.folderKeys.has(folder.id)) {
    try {
      const key = await ensureAdminFolderKey(folder);
      folder.isUnlocked = true;
    } catch (error) {
      setNotice(error.message, true);
      return;
    }
  }
  if (folder.isProtected && !folder.isUnlocked) {
    $("#unlock-folder-id").value = folder.id;
    $("#unlock-folder-name").textContent = folder.name;
    $("#unlock-password").value = "";
    $("#unlock-error").textContent = "";
    $("#unlock-dialog").showModal();
    setTimeout(() => $("#unlock-password").focus(), 50);
    return;
  }
  await navigateToFolder(folder.id, folder.name, { originType: "folder", originId: folder.id });
}

function fileThumbnailFallback(file) {
  return `<span class="media-symbol media-symbol-${escapeHtml(file.mediaKind || "other")}" aria-label="${escapeHtml(kindLabel(file.mediaKind))}">${kindSymbol(file.mediaKind)}</span>`;
}

function fileCard(file) {
  const card = document.createElement("article");
  card.className = file.trashed ? "file-card trash-file-card" : "file-card";
  card.classList.add(usesSquareFileCard(file) ? "media-file-card" : "non-media-file-card");
  card.dataset.fileId = String(file.id);
  const button = document.createElement("button");
  button.type = "button";
  button.title = file.name;
  button.setAttribute("aria-label", `ファイル「${file.name}」を開く`);
  const cachedThumbnail = state.thumbnailObjectUrls.get(Number(file.id));
  const fallbackThumbnail = fileThumbnailFallback(file);
  const thumbnail = fallbackThumbnail;
  button.innerHTML = `
    <div class="thumb">${thumbnail}</div>
    <div class="file-copy"><strong>${escapeHtml(file.name)}</strong>${state.query && file.searchPath ? `<small class="search-result-path">${escapeHtml(file.searchPath)}</small>` : ""}<span class="file-meta"><span class="file-size">${formatMediaDetails(file)}</span><span>${file.trashed ? escapeHtml(trashRetentionLabel(file)) : formatDate(file.createdAt || file.deletedAt)}</span></span></div>`;
  const cachedImage = cachedThumbnail ? new Image() : null;
  if (cachedImage) {
    const generation = state.thumbnailLoadGeneration, scope = displayCacheScope();
    const inspect = () => {
      if (generation !== state.thumbnailLoadGeneration || scope !== displayCacheScope() || !card.isConnected || !cachedImage.naturalWidth
          || state.thumbnailObjectUrls.get(Number(file.id)) !== cachedThumbnail) return;
      const stage = button.querySelector(".thumb");
      if (updateThumbnailQuality(file, stage, cachedImage)) stage.replaceChildren(cachedImage);
    };
    cachedImage.alt = "";
    cachedImage.addEventListener("load", inspect, {once:true});
    cachedImage.src = cachedThumbnail;
    if (cachedImage.complete) queueMicrotask(inspect);
  }
  button.addEventListener("click", (event) => {
    if (card.dataset.longPressed === "true") {
      card.dataset.longPressed = "false";
      return;
    }
    if (state.selectionMode || getSelection().count("file") || getSelection().count("folder") || event.ctrlKey || event.metaKey || event.shiftKey) {
      toggleFileSelection(file, card);
      return;
    }
    file.trashed ? showTrashActions(file) : openPreview(file);
  });
  button.addEventListener("contextmenu", (event) => {
    if (file.trashed) return;
    event.preventDefault();
    selectFile(file, card);
  });
  installLongPressSelection(card, file);
  card.append(button);
  const conflictGroupId = state.conflictFileGroups.get(Number(file.id));
  if (!state.listMode && conflictGroupId && !file.trashed) {
    card.append(createConflictBadge(file, conflictGroupId));
  }
  if (!file.trashed) {
    const selectButton = document.createElement("button");
    selectButton.className = "file-select-button";
    selectButton.type = "button";
    selectButton.setAttribute("aria-label", `${file.name}を選択`);
    selectButton.setAttribute("aria-pressed", getSelection().has("file", file.id) ? "true" : "false");
    selectButton.addEventListener("pointerdown", (event) => event.stopPropagation());
    selectButton.addEventListener("click", (event) => {
      event.stopPropagation();
      toggleFileSelection(file, card);
    });
    card.append(selectButton);
  }
  if (getSelection().has("file", file.id)) card.classList.add("selected", "selection-pass");
  addSearchPathNavigation(card, file, file.folderId);
  return card;
}

function openFolderRenameDialog(folder) {
  if (!canRenameFolder(folder)) {
    setNotice("PWで解除したフォルダ内の名前だけ変更できます。", true);
    return;
  }
  if (folder.isProtected && !folder.isUnlocked) {
    setNotice("先にフォルダのロックを解除してください。", true);
    openFolder(folder);
    return;
  }
  state.selectedFolder = folder;
  $("#folder-rename-id").value = folder.id;
  $("#folder-rename-name").value = folder.name;
  $("#folder-rename-error").textContent = "";
  $("#folder-rename-dialog").showModal();
  setTimeout(() => $("#folder-rename-name").select(), 50);
}

async function saveFolderName(event) {
  event.preventDefault();
  const folder = state.selectedFolder;
  const id = Number($("#folder-rename-id").value);
  $("#folder-rename-error").textContent = "";
  try {
    if (!folder || Number(folder.id) !== id || !canRenameFolder(folder)) {
      throw new Error("名前を変更するフォルダを確認できません。");
    }
    const name = cleanEditableName($("#folder-rename-name").value);
    await api(`/folders/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name, passwordAction: "keep" })
    });
    folder.name = name;
    $("#folder-rename-dialog").close();
    clearFileSelection();
    setNotice("フォルダ名を変更しました。");
    invalidateStoredConflicts();
    await loadItems();
  } catch (error) {
    $("#folder-rename-error").textContent = error.message;
  }
}

function createConflictBadge(file, groupId) {
  const badge = document.createElement("button");
  badge.className = "conflict-badge";
  badge.type = "button";
  badge.textContent = "競合";
  badge.setAttribute("aria-label", `${file.name}の競合候補を確認`);
  badge.addEventListener("pointerdown", (event) => event.stopPropagation());
  badge.addEventListener("click", (event) => {
    event.stopPropagation();
    openConflictGroup(groupId);
  });
  return badge;
}

function syncVisibleConflictBadges() {
  $$(".file-card .conflict-badge").forEach((badge) => badge.remove());
  if (state.listMode || state.view !== "all") return;
  for (const file of state.files) {
    const groupId = state.conflictFileGroups.get(Number(file.id));
    const card = $(`.file-card[data-file-id="${Number(file.id)}"]`);
    if (groupId && card && !file.trashed) card.append(createConflictBadge(file, groupId));
  }
}

async function hydrateFileRecords(records, options = {}) {
  const scope = displayCacheScope(), generation = state.itemLoadGeneration;
  if (scope !== searchMetadataCacheScope) { searchMetadataCache.clear(); searchMetadataCacheScope = scope; }
  const hydrated = await mapWithConcurrency(records, 8, async (original) => {
    const file = { ...original };
    if (Number(file.cryptoVersion) === 1) {
      let folderKey = state.crypto.folderKeys.get(Number(file.folderId));
      if (!folderKey && state.session?.role === "admin" && state.crypto.adminPrivateKey && file.folderAdminWrappedKey) {
        const folderRecord = {
          id: file.folderId,
          cryptoVersion: file.folderCryptoVersion,
          encryptedName: file.folderEncryptedName,
          nameIv: file.folderNameIv,
          passwordSalt: file.folderPasswordSalt,
          passwordWrappedKey: file.folderPasswordWrappedKey,
          passwordWrapIv: file.folderPasswordWrapIv,
          adminWrappedKey: file.folderAdminWrappedKey
        };
        try { folderKey = await ensureAdminFolderKey(folderRecord); } catch {}
      }
      if (!folderKey) {
        file.name = "暗号化ファイル";
        file.mimeType = "application/octet-stream";
        file.mediaKind = "other";
      } else {
        try {
          file.fileKey = await TRoomCrypto.unlockFileKey(file, folderKey);
          // Cache only display metadata. Each fresh server record still needs a
          // valid folder key and authenticated file-key envelope before reuse.
          const signature = JSON.stringify([file.folderId, file.encryptedMetadata, file.metadataIv, file.wrappedFileKey, file.fileKeyIv]);
          const cached = scope ? searchMetadataCache.get(Number(file.id)) : null;
          const metadata = cached?.signature === signature && Date.now() - cached.savedAt < SEARCH_METADATA_CACHE_TTL
            ? cached.metadata : await TRoomCrypto.decryptFileMetadata(file, file.fileKey);
          if (scope && scope === displayCacheScope() && generation === state.itemLoadGeneration) {
            searchMetadataCache.delete(Number(file.id));
            searchMetadataCache.set(Number(file.id), {signature, savedAt: Date.now(), metadata: {
              name: metadata.name, mimeType: metadata.mimeType, mediaKind: metadata.mediaKind,
              lastModified: metadata.lastModified, durationSeconds: metadata.durationSeconds,
              containerType: metadata.containerType
            }});
            while (searchMetadataCache.size > SEARCH_METADATA_CACHE_LIMIT) searchMetadataCache.delete(searchMetadataCache.keys().next().value);
          }
          file.name = metadata.name;
          file.mimeType = metadata.mimeType;
          file.mediaKind = metadata.mediaKind;
          file.containerType = TCloudMediaFormat.normalizeContainer(metadata.containerType);
          file.lastModified = Number(metadata.lastModified || 0);
          file.durationSeconds = normalizeDurationSeconds(metadata.durationSeconds);
        } catch {
          file.name = "復号できないファイル";
          file.mimeType = "application/octet-stream";
          file.mediaKind = "other";
        }
      }
    }
    return file;
  });
  if (options.preserveOrder) return hydrated;
  return finalizeHydratedFiles(hydrated);
}

function listingPreferences() {
  return Object.freeze({ query: state.query, kind: state.kind, sort: state.sort,
    sortDirection: state.sortDirection, sortUsesTypeDefaults: state.sortUsesTypeDefaults });
}

function listingMetadata(record) {
  // Sorting needs display metadata only; keep device keys and authority in the host.
  return Object.freeze({ name: record.name, mediaKind: record.mediaKind, searchDepth: record.searchDepth,
    sizeBytes: record.sizeBytes, createdAt: record.createdAt });
}

function finalizeListingRecords(hydrated, finalize) {
  const displayRecords = Object.freeze(hydrated.map((record, sourceIndex) => Object.freeze({ ...listingMetadata(record), sourceIndex })));
  return finalize(displayRecords, listingPreferences()).map(record => hydrated[record.sourceIndex]);
}

function finalizeHydratedFiles(hydrated) { return finalizeListingRecords(hydrated, TCloudListing.finalizeFiles); }

function compareSearchResults(left, right) { return TCloudListing.compareSearchResults(listingMetadata(left), listingMetadata(right), state.query); }

function matchesActiveSearchFolder(folder) { return TCloudListing.matchesSearchFolder(listingMetadata(folder), state.query); }

function matchesActiveSearchFile(file) { return TCloudListing.matchesSearchFile(listingMetadata(file), state.query, state.kind); }

async function hydrateDeletionRequestRecords(records) {
  const hydrated = [];
  for (const original of records) {
    const item = { ...original };
    if (item.fileId && Number(item.cryptoVersion) === 1) {
      const [file] = await hydrateFileRecords([{ ...item, id: item.fileId, createdAt: item.requestedAt }]);
      item.name = file?.name || "復号できないファイル";
      item.mediaKind = file?.mediaKind || "other";
      item.folderName = item.folderName || "フォルダ";
    }
    hydrated.push(item);
  }
  return hydrated;
}

async function hydrateUploadHistoryRecords(records) {
  const hydrated = [];
  for (const original of records) {
    const item = { ...original };
    if (!item.deleted && item.fileId && Number(item.cryptoVersion) === 1) {
      const [file] = await hydrateFileRecords([{ ...item, id: item.fileId, createdAt: item.uploadedAt }]);
      item.name = file?.name || "復号できないファイル";
      item.mediaKind = file?.mediaKind || item.mediaKind || "other";
    }
    hydrated.push(item);
  }
  return hydrated;
}

async function loadEncryptedThumbnail(file, stage, signal, generation, stoppedSources = new Set()) {
  const scope = displayCacheScope();
  const revision = file.thumbnailRevision;
  const current = () => revision === file.thumbnailRevision && Boolean(state.session) && !signal.aborted && generation === state.thumbnailLoadGeneration && stage.isConnected && scope === displayCacheScope();
  try {
    globalThis.TCloudSession?.check();
    const version = String(file.updatedAt || file.createdAt || "1");
    const cached = scope ? await TCloudUI.measureThumbnailStep("cache-read", () => TCloudDisplayCache?.getThumbnail?.(scope, Number(file.id), version, legacyDisplayCacheScope()).catch(() => null)) : null;
    if (!current()) return "stop";
    if (cached) {
      if (await installThumbnailBlob(file, stage, cached, signal, generation)) return "done";
      if (!current()) return "stop";
      // Remove only this damaged display thumbnail, never offline encrypted data.
      await TCloudDisplayCache?.removeThumbnail?.(scope, Number(file.id), version).catch(() => {});
    }
    const sources = [];
    if (file.hasThumbnail && (Number(file.cryptoVersion) !== 1 || file.fileKey)) sources.push("thumbnail");
    let retry = false;
    for (const source of sources) {
      if (stoppedSources.has(source)) continue;
      if (!current()) return "stop";
      let fetched;
      try {
        fetched = await TCloudUI.measureThumbnailStep("fetch", async () => {
          const response = await TCloudSession.fetch(API + "/files/" + file.id + "/" + source, {credentials: "same-origin", cache: "no-store", signal});
          return {response, bytes: response.ok ? await response.arrayBuffer() : null};
        });
      } catch (error) {
        if (!current() || error.name === "AbortError" || [401, 403, 419].includes(error.status)) return "stop";
        retry = true;
        continue;
      }
      const {response, bytes} = fetched;
      if (!current() || [401, 403, 419].includes(response.status)) return "stop";
      if (!response.ok) {
        const transient = response.status === 408 || response.status === 429 || response.status >= 500;
        retry ||= transient;
        if (!transient) stoppedSources.add(source);
        if (source === "thumbnail" && response.status === 404) queueVideoThumbnailRepair(file);
        continue;
      }
      // Keep crypto errors outside the transient-network catch: a wrong key is never retried.
      const blob = source === "thumbnail" && Number(file.cryptoVersion) === 1
        ? new Blob([await TCloudUI.measureThumbnailStep("decrypt", () => TRoomCrypto.decryptThumbnail(bytes, file.fileKey))], {type: "image/webp"})
        : new Blob([bytes], {type: response.headers.get("Content-Type") || ""});
      if (!current()) return "stop";
      try {
        if (!await installThumbnailBlob(file, stage, blob, signal, generation, true)) return "stop";
      } catch (error) {
        if (!current() || error.name === "AbortError") return "stop";
        if (error.thumbnailTransient) retry = true;
        else { stoppedSources.add(source); if (source === "thumbnail") queueVideoThumbnailRepair(file); }
        continue;
      }
      if (scope && current()) await TCloudDisplayCache?.putThumbnail?.(scope, Number(file.id), version, blob).catch(() => {});
      return "done";
    }
    return retry ? "retry" : "stop";
  } catch {
    // Permission, key and format failures keep the existing, accessible file icon.
    return "stop";
  }
}

async function installThumbnailBlob(file, stage, blob, signal, generation = state.thumbnailLoadGeneration, strict = false) {
  let decoded;
  const revision = file.thumbnailRevision;
  const scope = displayCacheScope();
  try {
    decoded = await TCloudUI.measureThumbnailStep("decode", () => TCloudUI.decodeThumbnail(blob, signal));
    globalThis.TCloudSession?.check();
    if (revision !== file.thumbnailRevision || signal?.aborted || generation !== state.thumbnailLoadGeneration || scope !== displayCacheScope() || !stage.isConnected) throw new DOMException("Aborted", "AbortError");
    if (!updateThumbnailQuality(file, stage, decoded.image)) {
      URL.revokeObjectURL(decoded.url);
      return false;
    }
    const previousUrl = state.thumbnailObjectUrls.get(Number(file.id));
    void TCloudUI.measureThumbnailStep("dom", () => stage.replaceChildren(decoded.image));
    state.thumbnailObjectUrls.set(Number(file.id), decoded.url);
    if (previousUrl && previousUrl !== decoded.url) URL.revokeObjectURL(previousUrl);
    return true;
  } catch (error) {
    if (decoded) URL.revokeObjectURL(decoded.url);
    if (strict) throw error;
    return false;
  }
}

function updateThumbnailQuality(file, stage, image) {
  if (file.mediaKind === "video" && TCloudUI.isBlankVideoFrame(image)) {
    stage.dataset.thumbnailQuality = "dark-frame";
    stage.innerHTML = fileThumbnailFallback(file);
    const rejectedUrl = state.thumbnailObjectUrls.get(Number(file.id));
    state.thumbnailObjectUrls.delete(Number(file.id));
    if (rejectedUrl) URL.revokeObjectURL(rejectedUrl);
    queueVideoThumbnailRepair(file);
    return false;
  } else {
    stage.dataset.thumbnailQuality = "ready";
    file.thumbnailNeedsRepair = false;
    return true;
  }
}

function installLongPressSelection(card, file) {
  let timer = null;
  let started = false;
  let dragSelectionActive = false;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  const stopTimer = () => { if (timer) clearTimeout(timer); timer = null; };
  card.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pointerId = event.pointerId;
    started = false;
    dragSelectionActive = false;
    startX = event.clientX;
    startY = event.clientY;
    timer = setTimeout(() => {
      started = true;
      state.selecting = false;
      card.dataset.longPressed = "true";
      try { card.setPointerCapture(pointerId); } catch {}
      selectFile(file, card);
      if (navigator.vibrate) navigator.vibrate(18);
    }, 380);
  });
  card.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    const distance = Math.hypot(event.clientX - startX, event.clientY - startY);
    if (!started && distance > 8) {
      stopTimer();
      return;
    }
    if (!started) return;
    if (!dragSelectionActive && distance < LONG_PRESS_DRAG_THRESHOLD_PX) return;
    if (!dragSelectionActive) {
      dragSelectionActive = true;
      state.selecting = true;
    }
    event.preventDefault();
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(".file-card");
    if (target) {
      const passedFile = state.files.find((item) => String(item.id) === target.dataset.fileId);
      if (passedFile && !passedFile.trashed) selectFile(passedFile, target);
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
    dragSelectionActive = false;
    try { if (card.hasPointerCapture(pointerId)) card.releasePointerCapture(pointerId); } catch {}
    pointerId = null;
  };
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
}

function installFolderLongPressSelection(card, folder) {
  let timer = null;
  let started = false;
  let pointerId = null;
  let startX = 0;
  let startY = 0;
  const stop = () => { if (timer) clearTimeout(timer); timer = null; };
  card.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    pointerId = event.pointerId;
    started = false;
    startX = event.clientX;
    startY = event.clientY;
    timer = setTimeout(() => {
      started = true;
      card.dataset.longPressed = "true";
      try { card.setPointerCapture(pointerId); } catch {}
      selectFolder(folder, card);
      if (navigator.vibrate) navigator.vibrate(18);
    }, 380);
  });
  card.addEventListener("pointermove", (event) => {
    if (event.pointerId !== pointerId) return;
    if (Math.abs(event.clientX - startX) > 8 || Math.abs(event.clientY - startY) > 8) stop();
  });
  const end = (event) => {
    if (event.pointerId !== pointerId) return;
    stop();
    if (started) {
      event.preventDefault();
      setTimeout(() => { card.dataset.longPressed = "false"; }, 0);
    }
    try { if (card.hasPointerCapture(pointerId)) card.releasePointerCapture(pointerId); } catch {}
    pointerId = null;
  };
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
}

function resetEncryptedThumbnailLoading() {
  state.thumbnailLoadGeneration += 1;
  state.thumbnailLoadObserver?.disconnect();
  state.thumbnailLoadObserver = null;
  state.thumbnailLoadQueue = [];
  state.thumbnailLoadQueuedIds = new Set();
  state.thumbnailLoadTasks.clear();
  clearTimeout(state.thumbnailLoadTimer);
  cancelAnimationFrame(state.thumbnailLoadFrame);
  state.thumbnailLoadTimer = state.thumbnailLoadFrame = 0;
  state.thumbnailLoadActive = 0;
  for (const controller of state.thumbnailLoadControllers) controller.abort();
  state.thumbnailLoadControllers.clear();
  for (const url of state.thumbnailObjectUrls.values()) URL.revokeObjectURL(url);
  state.thumbnailObjectUrls.clear();
}

function scheduleEncryptedThumbnailLoading() {
  const generation = state.thumbnailLoadGeneration;
  state.thumbnailLoadObserver?.disconnect();
  for (const file of state.files) {
    if (!file.hasThumbnail) continue;
    const stage = $(`.file-card[data-file-id="${Number(file.id)}"] .thumb`);
    if (!stage || stage.querySelector("img")) continue;
    const id = Number(file.id), previous = state.thumbnailLoadTasks.get(id);
    if (previous?.stage === stage && previous.key === file.fileKey) continue;
    const task = {file, stage, generation, key: file.fileKey, attempts: 0, readyAt: 0, status: "pending", stoppedSources: new Set()};
    state.thumbnailLoadTasks.set(id, task);
  }
  if (globalThis.IntersectionObserver) {
    const observer = new IntersectionObserver(queueEncryptedThumbnailPump, {root: appScrollRoot(), rootMargin: "720px 0px"});
    state.thumbnailLoadObserver = observer;
    for (const task of state.thumbnailLoadTasks.values()) if (task.stage.isConnected) observer.observe(task.stage);
  }
  queueEncryptedThumbnailPump();
}

function queueEncryptedThumbnailPump() {
  if (state.thumbnailLoadFrame) return;
  state.thumbnailLoadFrame = requestAnimationFrame(() => {
    state.thumbnailLoadFrame = 0;
    processEncryptedThumbnailQueue();
  });
}

function processEncryptedThumbnailQueue() {
  clearTimeout(state.thumbnailLoadTimer);
  state.thumbnailLoadTimer = 0;
  // Leave decoding capacity to active playback, and resume on close/visibilitychange.
  if (document.hidden || $("#preview-dialog").open) return;
  const bounds = appScrollRoot()?.getBoundingClientRect() || {top: 0, bottom: innerHeight};
  const now = performance.now();
  let nextRetry = Infinity;
  const candidates = [];
  for (const [id, task] of state.thumbnailLoadTasks) {
    if (task.generation !== state.thumbnailLoadGeneration || !task.stage.isConnected) {
      state.thumbnailLoadTasks.delete(id);
      continue;
    }
    if (task.status !== "pending") continue;
    if (task.readyAt > now) { nextRetry = Math.min(nextRetry, task.readyAt); continue; }
    const rect = task.stage.getBoundingClientRect();
    const distance = Math.max(bounds.top - rect.bottom, rect.top - bounds.bottom, 0);
    task.priority = distance === 0 ? 0 : distance <= 720 ? 1 : 2;
    task.distance = distance;
    candidates.push(task);
  }
  // Re-evaluate geometry after scrolling; a queued background card never keeps FIFO priority.
  state.thumbnailLoadQueue = candidates.sort((a, b) => a.priority - b.priority || a.distance - b.distance);
  state.thumbnailLoadQueuedIds = new Set([...state.thumbnailLoadTasks.values()]
    .filter(task => task.status === "active").map(task => Number(task.file.id)));
  for (const task of candidates) state.thumbnailLoadQueuedIds.add(Number(task.file.id));
  if (Number.isFinite(nextRetry)) state.thumbnailLoadTimer = setTimeout(queueEncryptedThumbnailPump, Math.max(1, nextRetry - now));
  while (state.thumbnailLoadActive < ENCRYPTED_THUMBNAIL_CONCURRENCY && state.thumbnailLoadQueue.length) {
    const task = state.thumbnailLoadQueue.shift();
    const controller = new AbortController();
    task.status = "active";
    task.attempts++;
    state.thumbnailLoadControllers.add(controller);
    state.thumbnailLoadActive += 1;
    task.stage.classList.add("thumbnail-loading");
    loadEncryptedThumbnail(task.file, task.stage, controller.signal, task.generation, task.stoppedSources).then(result => {
      if (result === "retry" && task.attempts <= THUMBNAIL_RETRY_DELAYS.length) {
        task.readyAt = performance.now() + THUMBNAIL_RETRY_DELAYS[task.attempts - 1];
        task.status = "pending";
      } else task.status = result === "done" ? "done" : "stopped";
    }).catch(() => { task.status = "stopped"; }).finally(() => {
      task.stage.classList.remove("thumbnail-loading");
      state.thumbnailLoadControllers.delete(controller);
      if (task.generation !== state.thumbnailLoadGeneration) return;
      state.thumbnailLoadQueuedIds.delete(Number(task.file.id));
      state.thumbnailLoadActive = Math.max(0, state.thumbnailLoadActive - 1);
      queueEncryptedThumbnailPump();
    });
  }
}

let selectionState = null;
const selectedRecordStore = { file: new Map(), folder: new Map() };
function getSelection() { return selectionState ||= TCloudSelection.create(); }

function rememberSelectedRecord(kind, record) {
  getSelection().add(kind, record.id);
  selectedRecordStore[kind].set(record.id, record);
}

function removeSelectedRecord(kind, id) {
  getSelection().remove(kind, id);
  selectedRecordStore[kind].delete(id);
}

function replaceSelectedFiles(files) {
  getSelection().replace("file", files.map(file => file.id));
  selectedRecordStore.file.clear();
  for (const file of files) selectedRecordStore.file.set(file.id, file);
}

function clearSelectedRecords() {
  getSelection().clear();
  selectedRecordStore.file.clear(); selectedRecordStore.folder.clear();
}

function selectedItems() {
  const ids = getSelection().snapshot();
  // Capture both kinds together; asynchronous actions keep their starting targets.
  return Object.freeze({
    files: Object.freeze(ids.fileIds.map(id => selectedRecordStore.file.get(id))),
    folders: Object.freeze(ids.folderIds.map(id => selectedRecordStore.folder.get(id)))
  });
}

function selectFile(file, card) {
  if (file.trashed || getSelection().has("file", file.id)) return;
  beginSelectionHistory();
  rememberSelectedRecord("file", file);
  card.classList.add("selected", "selection-pass");
  card.querySelector(".file-select-button")?.setAttribute("aria-pressed", "true");
  syncSelectionBar();
}

function toggleFileSelection(file, card) {
  if (file.trashed) return;
  if (getSelection().has("file", file.id)) {
    removeSelectedRecord("file", file.id);
    card.classList.remove("selected", "selection-pass");
    card.querySelector(".file-select-button")?.setAttribute("aria-pressed", "false");
  } else {
    selectFile(file, card);
  }
  syncSelectionBar();
  if (!state.selectionMode && !getSelection().count("file") && !getSelection().count("folder") && state.selectionHistoryActive) {
    state.selectionHistoryActive = false;
    history.back();
  }
}

function selectFolder(folder, card) {
  if (getSelection().has("folder", folder.id)) return;
  beginSelectionHistory();
  rememberSelectedRecord("folder", folder);
  card.classList.add("selected", "selection-pass");
  card.querySelector(".folder-select-button")?.setAttribute("aria-pressed", "true");
  syncSelectionBar();
}

function toggleFolderSelection(folder, card) {
  if (getSelection().has("folder", folder.id)) {
    removeSelectedRecord("folder", folder.id);
    card.classList.remove("selected", "selection-pass");
    card.querySelector(".folder-select-button")?.setAttribute("aria-pressed", "false");
  } else {
    selectFolder(folder, card);
  }
  syncSelectionBar();
  if (!state.selectionMode && !getSelection().count("file") && !getSelection().count("folder") && state.selectionHistoryActive) {
    state.selectionHistoryActive = false;
    history.back();
  }
}

function beginSelectionHistory() {
  if (!state.historyReady || state.selectionHistoryActive || getSelection().count("file") || getSelection().count("folder")) return;
  history.pushState({
    tcloud: true,
    folderId: state.folderId,
    folderName: $("#view-title").textContent,
    previewId: null,
    selection: true
  }, "", location.href);
  state.selectionHistoryActive = true;
}

function selectAllVisibleItems() {
  beginSelectionHistory();
  for (const card of $$("#content-grid .file-card[data-file-id]")) {
    const file = state.files.find((item) => String(item.id) === card.dataset.fileId);
    if (file && !file.trashed) {
      rememberSelectedRecord("file", file);
      card.classList.add("selected", "selection-pass");
      card.querySelector(".file-select-button")?.setAttribute("aria-pressed", "true");
    }
  }
  for (const card of $$("#content-grid .folder-card[data-folder-id]")) {
    const folder = state.folders.find((item) => String(item.id) === card.dataset.folderId);
    if (folder) {
      rememberSelectedRecord("folder", folder);
      card.classList.add("selected", "selection-pass");
      card.querySelector(".folder-select-button")?.setAttribute("aria-pressed", "true");
    }
  }
  syncSelectionBar();
}

function clearFileSelection(update = true, rewindHistory = update) {
  const hadSelection = Boolean(state.selectionMode || getSelection().count("file") || getSelection().count("folder"));
  state.selectionMode = false;
  clearSelectedRecords();
  state.selecting = false;
  $$(".file-card.selected, .file-card.selection-pass, .folder-card.selected, .folder-card.selection-pass").forEach((card) => {
    card.classList.remove("selected", "selection-pass");
    card.querySelector(".file-select-button, .folder-select-button")?.setAttribute("aria-pressed", "false");
  });
  if (update) syncSelectionBar();
  else $("#selection-bar").hidden = true;
  if (rewindHistory && hadSelection && state.selectionHistoryActive && !state.handlingPopState) {
    state.selectionHistoryActive = false;
    history.back();
  }
}

let favoriteSelection = { key: "", ready: false, all: false, busy: false };
let favoriteSelectionTimer;

function favoriteSelectionKey(files, folders) {
  return JSON.stringify([displayCacheScope(), files.map(f => f.id).sort((a,b)=>a-b), folders.map(f => f.id).sort((a,b)=>a-b)]);
}

function favoriteBatches(files, folders) {
  const targets = [...files.map(f => ["fileIds", Number(f.id)]), ...folders.map(f => ["folderIds", Number(f.id)])], batches = [];
  for (let i = 0; i < targets.length; i += 100) {
    const batch = { fileIds: [], folderIds: [] };
    for (const [kind, id] of targets.slice(i, i + 100)) batch[kind].push(id);
    batches.push(batch);
  }
  return batches;
}

function syncFavoriteSelection(files, folders) {
  const button = $("#selection-favorite"), targets = [...files, ...folders];
  button.hidden = !targets.length || targets.some(item => item.trashed);
  const key = favoriteSelectionKey(files, folders);
  if (favoriteSelection.key !== key) {
    clearTimeout(favoriteSelectionTimer);
    const selection = favoriteSelection = { key, ready: false, all: false, busy: false };
    if (!button.hidden) favoriteSelectionTimer = setTimeout(async () => {
      try {
        let count = 0;
        for (const batch of favoriteBatches(files, folders)) {
          if (favoriteSelection !== selection || key !== favoriteSelectionKey(selectedItems().files, selectedItems().folders)) return;
          const data = await api("/favorites/status", { method: "POST", body: JSON.stringify(batch) });
          count += (data.fileIds || []).length + (data.folderIds || []).length;
        }
        if (favoriteSelection !== selection || key !== favoriteSelectionKey(selectedItems().files, selectedItems().folders)) return;
        selection.all = count === targets.length; selection.ready = true;
        syncSelectionBar();
      } catch (error) { if (favoriteSelection === selection) handleError(error); }
    }, 120);
  }
  button.disabled = !favoriteSelection.ready || favoriteSelection.busy;
  button.textContent = !favoriteSelection.ready ? "お気に入りを確認中…" : favoriteSelection.all ? "★ お気に入りから削除" : "☆ お気に入りに追加";
}

async function toggleSelectedFavorites() {
  const selection = favoriteSelection;
  if (!selection.ready || selection.busy) return;
  const { files, folders } = selectedItems();
  if (selection.key !== favoriteSelectionKey(files, folders)) return;
  selection.busy = true; syncSelectionBar();
  try {
    for (const batch of favoriteBatches(files, folders)) {
      if (favoriteSelection !== selection) return;
      await api("/favorites", { method: selection.all ? "DELETE" : "POST", body: JSON.stringify(batch) });
    }
    if (favoriteSelection !== selection) return;
    selection.all = !selection.all;
    setNotice(selection.all ? "お気に入りに追加しました。" : "お気に入りから削除しました。");
    if (state.view === "favorites") await loadItems();
  } catch (error) { handleError(error); }
  finally { selection.busy = false; syncSelectionBar(); }
}

function syncSelectionBar() {
  const { files, folders } = selectedItems();
  selectedPhotoShare?.resetUnless(folders.length ? [] : files);
  const fileCount = files.length;
  const folderCount = folders.length;
  const count = fileCount + folderCount;
  syncFavoriteSelection(files, folders);
  $("#selection-count").textContent = `${count.toLocaleString("ja-JP")}件を選択中`;
  $("#selection-bar").hidden = count === 0 && !state.selectionMode;
  $("#selection-mode-button").setAttribute("aria-pressed", String(state.selectionMode || count > 0));
  $("#selection-mode-button").textContent = state.selectionMode || count ? "選択を終了" : "選択";
  if (!count) $("#selection-more").open = false;
  syncPreviewSelection();
  const canRenameSelection = (fileCount === 1 && folderCount === 0 && canRenameFile(files[0]))
    || (folderCount === 1 && fileCount === 0 && canRenameFolder(folders[0]));
  $("#selection-rename").hidden = !canRenameSelection;
  $("#selection-rename").disabled = !canRenameSelection;
  const canChangeSelectedPassword = folderCount === 1
    && fileCount === 0
    && canChangeFolderPassword(folders[0]);
  $("#selection-password").hidden = !canChangeSelectedPassword;
  $("#selection-password").disabled = !canChangeSelectedPassword;
  const canLockSelection = folderCount === 1 && fileCount === 0 && canRelockFolder(folders[0]);
  $("#selection-lock").hidden = !canLockSelection;
  $("#selection-lock").disabled = !canLockSelection || state.offlineActive;
  const canDownloadSelection = fileCount > 0 && folderCount === 0;
  $("#selection-download").hidden = !canDownloadSelection;
  $("#selection-download").disabled = !canDownloadSelection;
  const canSaveOffline = Boolean(fileCount > 0
    && folderCount === 0
    && files.every((file) => !file.trashed && Number(file.cryptoVersion) === 1 && file.fileKey)
    && offlineSelectionContext(files)
    && globalThis.TCloudOffline?.supported());
  $("#selection-offline").hidden = !canSaveOffline;
  $("#selection-offline").disabled = !canSaveOffline || state.offlineActive;
  $("#selection-offline").textContent = state.offlineActive ? "オフライン保存中…" : "オフライン";
  const canShareSelection = (fileCount >= 1 && folderCount === 0 && files.every(canShareFile))
    || (folderCount >= 1 && fileCount === 0 && folders.every(canShareFolder))
    || (fileCount >= 1 && folderCount >= 1 && files.every(canShareFile) && folders.every(canShareFolder));
  $("#selection-share").hidden = !canShareSelection;
  const canMoveSelection = Boolean(count && files.every(canMoveFile) && folders.every(canMoveFolder));
  $("#selection-move").hidden = !canMoveSelection;
  $("#selection-move").disabled = !canMoveSelection;
  const canDeleteSelection = Boolean(count
    && files.every(canTrashFile)
    && folders.every(canTrashFolder));
  const deletion = state.selectionDeletion;
  $("#selection-delete").hidden = !canDeleteSelection;
  $("#selection-delete").disabled = Boolean(deletion) || count === 0;
  $("#selection-delete").textContent = deletion?.started
    ? `削除中 ${deletion.processed} / ${deletion.total}` : "削除";
  if (count) hideFloatingToolbar();
}

function openSelectedRenameDialog() {
  const { files, folders } = selectedItems();
  if (files.length === 1 && folders.length === 0 && canRenameFile(files[0])) {
    state.selected = files[0];
    openEditDialog();
    return;
  }
  if (folders.length === 1 && files.length === 0 && canRenameFolder(folders[0])) {
    openFolderRenameDialog(folders[0]);
  }
}

function openSelectedFolderSettings() {
  const folders = selectedItems().folders;
  if (folders.length !== 1
    || getSelection().count("file")
    || !canChangeFolderPassword(folders[0])) return;
  openFolderSettings(folders[0]);
}

async function lockSelectedFolder() {
  const folders = selectedItems().folders;
  const folder = folders.length === 1 && !getSelection().count("file") ? folders[0] : null;
  if (!canRelockFolder(folder)) return;
  if (state.offlineActive) {
    setNotice("オフライン保存の完了または停止後にロックしてください。", true);
    return;
  }
  if (!confirm(`「${folder.name}」をロックしますか？\n端末保存したデータは削除されません。`)) return;
  const button = $("#selection-lock");
  button.disabled = true;
  button.textContent = "ロック中…";
  try {
    const result = await api(`/folders/${folder.id}/unlock`, { method: "DELETE", body: "{}" });
    await removeCachedFolderKeys(result.folderIds || [folder.id]);
    state.unlockedTopFolderNames.delete(Number(folder.id));
    syncAccountIdentity();
    clearFileSelection(true, false);
    await loadItems();
    setNotice(`「${folder.name}」をロックしました。`);
  } catch (error) {
    setNotice(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "ロック";
  }
}

function clearSelectionWithoutRefresh() {
  const shouldRewind = Boolean((state.selectionMode || getSelection().count("file") || getSelection().count("folder"))
    && state.selectionHistoryActive
    && !state.handlingPopState);
  const position = selectionScrollPosition();
  clearFileSelection(true, false);
  if (!shouldRewind) return;
  state.selectionHistoryActive = false;
  state.selectionClearBackPending = true;
  state.selectionClearScrollPosition = position;
  history.back();
}

function preserveListingAfterDeletion({ files = [], folders = [] } = {}) {
  const deletedFileIds = new Set(files.map((file) => Number(file?.id)).filter(Number.isFinite));
  const deletedFolderIds = new Set(folders.map((folder) => Number(folder?.id)).filter(Number.isFinite));
  if (!deletedFileIds.size && !deletedFolderIds.size) return;

  const scrollX = appScrollPosition().x;
  const scrollY = appScrollPosition().y;
  const removedFiles = state.files.filter((file) => deletedFileIds.has(Number(file.id)));
  const removedFolders = state.folders.filter((folder) => deletedFolderIds.has(Number(folder.id)));
  state.files = state.files.filter((file) => !deletedFileIds.has(Number(file.id)));
  state.folders = state.folders.filter((folder) => !deletedFolderIds.has(Number(folder.id)));
  for (const id of deletedFileIds) state.itemLoadedFileIds.delete(id);
  for (const id of deletedFolderIds) state.itemLoadedFolderIds.delete(id);

  if (state.itemNextFileOffset != null) {
    state.itemNextFileOffset = Math.max(0, state.itemNextFileOffset - removedFiles.length);
  }
  if (state.itemNextFolderOffset != null) {
    state.itemNextFolderOffset = Math.max(0, state.itemNextFolderOffset - removedFolders.length);
  }
  if (state.folderSummary) {
    const removedFileBytes = removedFiles.reduce((sum, file) => sum + Number(file.sizeBytes || 0), 0);
    state.folderSummary = {
      ...state.folderSummary,
      fileCount: Math.max(0, Number(state.folderSummary.fileCount || 0) - removedFiles.length),
      folderCount: Math.max(0, Number(state.folderSummary.folderCount || 0) - removedFolders.length),
      totalFileCount: Math.max(0, Number(state.folderSummary.totalFileCount || 0) - removedFiles.length),
      totalSizeBytes: Math.max(0, Number(state.folderSummary.totalSizeBytes || 0) - removedFileBytes)
    };
  }

  if (getSelection().count("file") || getSelection().count("folder")) clearSelectionWithoutRefresh();
  else clearFileSelection(true, false);
  if (state.selected && deletedFileIds.has(Number(state.selected.id))) state.selected = null;
  if (state.selectedFolder && deletedFolderIds.has(Number(state.selectedFolder.id))) state.selectedFolder = null;

  renderItems();
  syncSearchInputs();
  if (state.itemPageParams) {
    scheduleDisplayListingCacheWrite(displayListingCacheKey(new URLSearchParams(state.itemPageParams)));
  }
  requestAnimationFrame(() => scrollAppTo({ top: scrollY, left: scrollX, behavior: "auto" }));
}

async function startSelectedDownloads(label) {
  const { files, folders } = selectedItems();
  if (!files.length || state.downloadActive) return;
  if (!folders.length && files.every(file => file.mediaKind === "image")
      && selectedPhotoShare?.handle(files, { label, bulk: true, fallback: downloadSelectedFiles })) return;
  await downloadSelectedFiles(files);
}

async function downloadSelectedFiles(files) {
  let targets;
  try {
    targets = await chooseDownloadTargets(files);
  } catch (error) {
    if (error.name !== "AbortError") setNotice(error.message, true);
    return;
  }
  await executeDownloads(files, targets);
}

function reportPhotoShare(selector, message) {
  const status = $(selector);
  status.textContent = message;
  status.hidden = !message;
}

async function readPhotoForSharing(file, signal) {
  await recordDownloadEvent(file.id, "download_started");
  signal.throwIfAborted();
  const path = `${API}/files/${file.id}`;
  let blob;
  if (state.previewFileId === Number(file.id) && state.previewUrl.startsWith("blob:")) {
    blob = await fetch(state.previewUrl, { signal }).then(response => response.blob());
  } else if (Number(file.cryptoVersion) === 1) {
    if (!file.fileKey) throw new Error("ファイルの暗号化鍵を解除できません。");
    blob = await TCloudMedia.decryptToBlob(file, file.fileKey, TCloudSession.scopedUrl(`${path}/view`), { signal });
  } else {
    const response = await TCloudSession.fetch(`${path}/download`, { credentials: "same-origin", cache: "no-store", signal });
    if (!response.ok) throw new Error("元画像を取得できませんでした。");
    blob = await response.blob();
  }
  return new File([blob], file.name, { type: file.mimeType || blob.type });
}

function reportSharedPhotoDownloads(files) {
  for (const file of files) void recordDownloadEvent(file.id, "download_completed");
}

async function downloadPreviewFile(file) {
  if (!file || state.downloadActive) return;
  try {
    const targets = await chooseDownloadTargets([file]);
    await executeDownloads([file], targets, { keepSelection: true });
  } catch (error) {
    if (error.name !== "AbortError") setNotice(error.message, true);
  }
}

function currentOfflineContext() {
  if (!state.folderId || !state.breadcrumbs.length || !state.session) return null;
  const rootFolder = state.breadcrumbs[0];
  const rootFolderId = Number(rootFolder?.id || 0);
  const rootFolderKey = state.crypto.folderKeys.get(rootFolderId);
  if (!rootFolderId || !(rootFolderKey instanceof CryptoKey) || !rootFolder.isUnlocked) return null;
  const accountScope = offlineAccountScope(rootFolderId);
  if (!accountScope) return null;
  return {
    accountScope,
    rootFolder,
    rootFolderId,
    rootFolderKey
  };
}

function offlineSelectionContext(files = []) {
  const context = currentOfflineContext();
  if (!context || !state.folderId || !files.length) return null;
  const currentFolderId = Number(state.folderId);
  const currentFolderKey = state.crypto.folderKeys.get(currentFolderId);
  if (!(currentFolderKey instanceof CryptoKey)) return null;
  const protectedPathUnlocked = state.breadcrumbs.every((folder) => !folder.isProtected
    || (folder.isUnlocked && state.crypto.folderKeys.get(Number(folder.id)) instanceof CryptoKey));
  if (!protectedPathUnlocked) return null;
  if (files.some((file) => file.trashed || Number(file.folderId) !== currentFolderId || !(file.fileKey instanceof CryptoKey))) return null;
  return context;
}

function attachOfflineStorageIdentity(file, context = currentOfflineContext()) {
  if (!file || !context || !globalThis.TCloudOffline?.supported()) return file;
  const version = String(file.contentVersion || file.updatedAt || file.createdAt || "1");
  file.offlineAccountScope = context.accountScope;
  file.offlineRootFolderId = context.rootFolderId;
  file.offlineStorageId = TCloudOffline.createStorageId(context.accountScope, context.rootFolderId, file.id, version);
  return file;
}

async function offlineStorageRecord(file, context) {
  attachOfflineStorageIdentity(file, context);
  if (!(file.fileKey instanceof CryptoKey)) throw new Error(`「${file.name}」の暗号化鍵を確認できません。`);
  const wrapped = await TRoomCrypto.rewrapFileForFolder(file.fileKey, context.rootFolderKey);
  return {
    id: file.offlineStorageId,
    accountScope: context.accountScope,
    rootFolderId: context.rootFolderId,
    folderId: Number(file.folderId),
    fileId: Number(file.id),
    version: String(file.contentVersion || file.updatedAt || file.createdAt || "1"),
    contentVersion: file.contentVersion || null,
    sourceUpdatedAt: String(file.updatedAt || file.createdAt || "1"),
    cryptoVersion: Number(file.cryptoVersion || 1),
    encryptedMetadata: file.encryptedMetadata,
    metadataIv: file.metadataIv,
    rootWrappedFileKey: wrapped.wrappedFileKey,
    rootFileKeyIv: wrapped.fileKeyIv,
    sizeBytes: Number(file.sizeBytes || 0),
    encryptedSizeBytes: Number(file.encryptedSizeBytes || file.sizeBytes || 0),
    chunkSizeBytes: Number(file.chunkSizeBytes || 8 * 1024 * 1024),
    chunkCount: Number(file.chunkCount || Math.ceil(Number(file.sizeBytes || 0) / Number(file.chunkSizeBytes || 8 * 1024 * 1024))),
    offline: true,
    complete: false
  };
}

async function saveSelectedOffline() {
  const files = selectedItems().files;
  const context = offlineSelectionContext(files);
  if (!files.length || getSelection().count("folder") || state.offlineActive) return;
  if (!context) {
    setNotice("オフライン保存するには、対象ファイルがあるフォルダのPWを解除してください。", true);
    syncSelectionBar();
    return;
  }
  if (!globalThis.TCloudOffline?.supported()) {
    setNotice("このブラウザはオフライン保存に対応していません。", true);
    return;
  }
  state.offlineActive = true;
  state.offlineAbort = new AbortController();
  state.offlineStatus = `保存中：0 / ${files.length.toLocaleString("ja-JP")}件`;
  const progress = createOfflineProgress(files);
  syncSelectionBar();
  await showOfflineProgressInCurrentFolder();
  let completed = 0;
  const failures = [];
  let progressFinished = false;
  try {
    await syncTransferWakeLock();
    await refreshDeviceStorageSummary();
    const persistence = await TCloudOffline.requestPersistence();
    if (persistence.supported && !persistence.persistent && localStorage.getItem("tcloud-offline-persistence-warning") !== "1") {
      localStorage.setItem("tcloud-offline-persistence-warning", "1");
      setNotice("端末容量が少ない場合、オフラインデータが30日より前に整理される可能性があります。", true);
    }
    for (let index = 0; index < files.length; index += 1) {
      if (state.offlineAbort.signal.aborted) break;
      const file = files[index];
      progress.start(file, index);
      try {
        const record = await offlineStorageRecord(file, context);
        await TCloudMedia.saveOfflineFile(file, record, `${API}/files/${file.id}/view`, {
          signal: state.offlineAbort.signal,
          onProgress: (bytes, total) => {
            const percent = total ? Math.min(100, Math.round(bytes / total * 100)) : 100;
            state.offlineStatus = `保存中：${index + 1} / ${files.length}件・${percent}%`;
            progress.update(bytes, total);
            syncOfflineStatusDisplay();
          }
        });
        completed += 1;
        progress.finishFile(true);
      } catch (error) {
        if (error.name === "AbortError") break;
        failures.push({ name: file.name, message: error.message });
        progress.finishFile(false);
      }
      await refreshDeviceStorageSummary();
    }
    const interrupted = state.offlineAbort.signal.aborted;
    state.offlineStatus = interrupted
      ? `中断：${completed} / ${files.length}件を保存`
      : failures.length
        ? `完了：${completed}件保存・${failures.length}件失敗`
        : `完了：${completed}件をオフライン保存`;
    progress.finish({ completed, failures, interrupted });
    progressFinished = true;
    setNotice(state.offlineStatus, Boolean(failures.length));
  } catch (error) {
    const interrupted = error.name === "AbortError" || state.offlineAbort?.signal.aborted;
    state.offlineStatus = interrupted ? `中断：${completed} / ${files.length}件を保存` : `オフライン保存エラー：${error.message}`;
    if (!progressFinished) progress.finish({ completed, failures: interrupted ? failures : [...failures, { name: "保存処理", message: error.message }], interrupted });
    setNotice(state.offlineStatus, !interrupted);
  } finally {
    state.offlineActive = false;
    state.offlineAbort = null;
    syncSelectionBar();
    await syncTransferWakeLock();
    await refreshDeviceStorageSummary();
  }
}

async function showOfflineProgressInCurrentFolder() {
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  $("#offline-panel").scrollIntoView({ behavior: "smooth", block: "center" });
}

function cancelOfflineSave() {
  if (!state.offlineAbort || state.offlineAbort.signal.aborted) return;
  $("#offline-cancel").disabled = true;
  $("#offline-activity").textContent = "停止処理中…";
  state.offlineAbort?.abort();
}

function dismissOfflineProgress() {
  if (state.offlineActive) return;
  $("#offline-panel").hidden = true;
}

function createOfflineProgress(files) {
  const panel = $("#offline-panel");
  const totalBytes = files.reduce((sum, file) => sum + Number(file.encryptedSizeBytes || file.sizeBytes || 0), 0);
  const startedAt = performance.now();
  const samples = [];
  let settledBytes = 0;
  let currentBytes = 0;
  let currentTotal = 0;
  let currentInitialized = false;
  let transferredBytes = 0;
  let lastActivityAt = startedAt;
  let timer = null;

  panel.hidden = false;
  panel.classList.remove("upload-complete", "upload-error");
  $("#offline-heading").textContent = "オフライン保存中";
  $("#offline-count").textContent = `0 / ${files.length}件`;
  $("#offline-progress").style.width = "0%";
  $("#offline-file-name").textContent = "保存準備中";
  $("#offline-speed").textContent = "速度計測中";
  $("#offline-percent").textContent = "0%";
  $("#offline-bytes").textContent = `0 B / ${formatBytes(totalBytes)}`;
  $("#offline-eta").textContent = "残り時間：計算中";
  $("#offline-activity").textContent = "保存準備中";
  $("#offline-activity").classList.remove("waiting");
  $("#offline-cancel").hidden = false;
  $("#offline-cancel").disabled = false;
  $("#offline-dismiss").hidden = true;
  $("#offline-failure-summary").hidden = true;
  $("#offline-failed-list").replaceChildren();

  const refresh = () => {
    const now = performance.now();
    const savedBytes = Math.min(totalBytes, settledBytes + currentBytes);
    const percent = totalBytes ? Math.min(100, savedBytes / totalBytes * 100) : 100;
    while (samples.length > 2 && samples[0].time < now - 8000) samples.shift();
    const first = samples[0];
    const last = samples.at(-1);
    const seconds = first && last ? Math.max(.25, (last.time - first.time) / 1000) : 0;
    const bytesPerSecond = seconds > 0 ? Math.max(0, (last.bytes - first.bytes) / seconds) : 0;
    const remainingSeconds = bytesPerSecond > 0 ? Math.max(0, totalBytes - savedBytes) / bytesPerSecond : 0;
    $("#offline-progress").style.width = `${percent}%`;
    $("#offline-percent").textContent = `${percent.toFixed(percent >= 10 ? 1 : 2)}%`;
    $("#offline-speed").textContent = bytesPerSecond > 0 ? formatTransferRate(bytesPerSecond) : "速度計測中";
    $("#offline-bytes").textContent = `${formatBytes(savedBytes)} / ${formatBytes(totalBytes)}`;
    $("#offline-eta").textContent = bytesPerSecond > 0 && savedBytes < totalBytes
      ? `残り約${formatTransferDuration(remainingSeconds)}`
      : (savedBytes >= totalBytes ? "保存完了" : "残り時間：計算中");
    const idleSeconds = Math.max(0, Math.floor((now - lastActivityAt) / 1000));
    const waiting = currentInitialized && idleSeconds >= 15;
    $("#offline-activity").textContent = waiting ? `通信応答待ち・最終通信${idleSeconds}秒前` : "端末へ保存中";
    $("#offline-activity").classList.toggle("waiting", waiting);
  };
  timer = setInterval(refresh, 1000);

  return {
    start(file, index) {
      currentBytes = 0;
      currentTotal = Number(file.encryptedSizeBytes || file.sizeBytes || 0);
      currentInitialized = false;
      lastActivityAt = performance.now();
      $("#offline-count").textContent = `${index + 1} / ${files.length}件`;
      $("#offline-file-name").textContent = file.name;
      $("#offline-activity").textContent = "保存準備中";
      refresh();
    },
    update(bytes, total) {
      const nextBytes = Math.max(0, Number(bytes || 0));
      currentTotal = Math.max(0, Number(total || currentTotal));
      if (currentInitialized) transferredBytes += Math.max(0, nextBytes - currentBytes);
      else currentInitialized = true;
      currentBytes = nextBytes;
      lastActivityAt = performance.now();
      samples.push({ time: lastActivityAt, bytes: transferredBytes });
      refresh();
    },
    finishFile(completed) {
      settledBytes += completed ? currentTotal : currentBytes;
      currentBytes = 0;
      currentTotal = 0;
      currentInitialized = false;
      refresh();
    },
    finish({ completed, failures, interrupted }) {
      clearInterval(timer);
      timer = null;
      $("#offline-heading").textContent = interrupted ? "オフライン保存を停止しました" : failures.length ? "一部のオフライン保存に失敗しました" : "オフライン保存が完了しました";
      $("#offline-count").textContent = `${completed} / ${files.length}件保存`;
      $("#offline-activity").textContent = interrupted ? "保存済み部分は次回の再開に利用します" : failures.length ? `${failures.length}件を保存できませんでした` : "完了";
      $("#offline-cancel").hidden = true;
      $("#offline-dismiss").hidden = false;
      panel.classList.toggle("upload-complete", !interrupted && !failures.length);
      panel.classList.toggle("upload-error", Boolean(failures.length));
      if (failures.length) {
        const list = $("#offline-failed-list");
        list.replaceChildren(...failures.map((failure) => {
          const item = document.createElement("li");
          item.textContent = `${failure.name} — ${failure.message}`;
          return item;
        }));
        $("#offline-failure-summary").hidden = false;
      }
    }
  };
}

function syncOfflineStatusDisplay() {
  const status = $("#device-storage-status");
  status.hidden = !state.offlineStatus;
  status.textContent = state.offlineStatus;
  $("#cancel-offline-save").hidden = !state.offlineActive;
}

async function deleteSelectedItems() {
  if (state.selectionDeletion) return;
  const { files, folders } = selectedItems();
  const count = files.length + folders.length;
  if (!count) return;
  if (!files.every(canTrashFile) || !folders.every(canTrashFolder)) {
    setNotice("PWで解除した最初のフォルダ配下だけ削除できます。", true);
    return;
  }
  const folderNote = folders.length ? "\nフォルダは中身ごとゴミ箱へ移動します。" : "";
  const message = state.session?.canDelete
    ? `${count}件を削除しますか？ファイルはゴミ箱へ移動します。${folderNote}`
    : "本当に削除しますか？";
  const button = $("#selection-delete");
  const deletion = state.selectionDeletion = { processed: 0, total: count, started: false };
  const failureNames = [];
  try {
    button.disabled = true;
    const confirmed = state.session?.canDelete ? confirm(message) : await confirmSubadminDeletion(message);
    if (!confirmed) return;
    deletion.started = true;
    button.textContent = `削除中 0 / ${count}`;
    const records = {
      file: new Map(files.map(file => [file.id, file])),
      folder: new Map(folders.map(folder => [folder.id, folder]))
    };
    const result = await TCloudBulkDelete.run(Object.freeze({
      fileIds: Object.freeze(files.map(file => file.id)), folderIds: Object.freeze(folders.map(folder => folder.id))
    }), {
      remove: task => api(`/${task.type === "folder" ? "folders" : "files"}/${records[task.type].get(task.id).id}`, { method: "DELETE", body: "{}" }),
      onFailure: task => failureNames.push(records[task.type].get(task.id).name),
      onProgress: ({ processed, total }) => {
        deletion.processed = processed;
        deletion.total = total;
        button.textContent = `削除中 ${processed} / ${total}`;
      }
    });
    const { completed, movedEntries } = result;
    const deletedFiles = result.deletedFileIds.map(id => records.file.get(id));
    const deletedFolders = result.deletedFolderIds.map(id => records.folder.get(id));
    const failedCount = result.failures.length;
    const failedNames = failureNames.slice(0, 3).join("、");
    const successMessage = state.session?.canDelete
      ? `${completed}件の選択から、合計${movedEntries.toLocaleString("ja-JP")}件をゴミ箱へ移動しました。`
      : `${completed}件を削除しました。`;
    setNotice(failedCount
      ? `${completed}件を処理しました。削除できなかった${failedCount}件：${failedNames}${failedCount > 3 ? " ほか" : ""}`
      : successMessage, Boolean(failedCount));
    if (completed) invalidateStoredConflicts();
    if (deletedFiles.length) await removeDeviceCopiesForFiles(deletedFiles);
    if (deletedFolders.length) await removeDeviceCopiesForFolders(deletedFolders);
    preserveListingAfterDeletion({ files: deletedFiles, folders: deletedFolders });
    if (state.session?.role === "admin") await loadUsage();
  } finally {
    state.selectionDeletion = null;
    button.disabled = false;
    syncSelectionBar();
  }
}

async function openMoveDialog() {
  const { files, folders } = selectedItems();
  if (!files.length && !folders.length) return;
  if (!files.every(canMoveFile) || !folders.every(canMoveFolder)) {
    setNotice("PWで解除した最上位フォルダの配下だけ移動できます。", true);
    return;
  }
  const submit = $("#move-submit");
  state.movePicker = null;
  $("#move-error").textContent = "";
  $("#move-copy").textContent = `${files.length + folders.length}件の移動先を選択してください。`;
  $("#move-destination").value = "";
  $("#move-current-location").textContent = "読み込み中…";
  $("#move-breadcrumbs").innerHTML = "";
  $("#move-folder-list").innerHTML = '<p class="move-picker-loading">フォルダを読み込んでいます…</p>';
  $("#move-folder-empty").hidden = true;
  $("#move-picker-up").disabled = true;
  submit.disabled = false;
  submit.textContent = "移動先を読み込み中…";
  $("#move-dialog").showModal();
  try {
    const member = state.session?.role === "member";
    let scopeRoot = member || state.session?.role === "admin" ? null : unlockedMoveScopeRoot();
    if (!member && state.session?.role !== "admin" && !scopeRoot) {
      throw new Error("移動元のPW解除済みフォルダを確認できません。");
    }
    const params = new URLSearchParams();
    if (scopeRoot) params.set("scopeRootId", String(scopeRoot.id));
    const query = params.toString();
    const data = await api(`/move-destinations${query ? `?${query}` : ""}`);
    if (member && memberFolderScopes().length === 1) {
      scopeRoot = (data.folders || []).find(folder => Number(folder.id) === memberFolderScopes()[0].rootFolderId);
      if (!scopeRoot) throw new Error("移動可能なフォルダを確認できませんでした。");
    }
    const selectedFolderIds = new Set(folders.map((folder) => Number(folder.id)));
    state.movePicker = buildMovePicker(data.folders || [], scopeRoot, selectedFolderIds, files, folders);
    renderMovePicker();
  } catch (error) {
    state.movePicker = null;
    $("#move-folder-list").innerHTML = "";
    $("#move-folder-empty").textContent = "移動先を読み込めませんでした。";
    $("#move-folder-empty").hidden = false;
    $("#move-current-location").textContent = "読み込みに失敗しました";
    $("#move-error").textContent = error.message;
  }
}

function buildMovePicker(records, scopeRoot, selectedFolderIds, files, selectedFolders) {
  const folders = records.map((folder) => ({
    ...folder,
    id: Number(folder.id),
    parentId: folder.parentId == null ? null : Number(folder.parentId)
  }));
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const isExcluded = (folder) => {
    let current = folder;
    let guard = 0;
    while (current && guard++ < 100) {
      if (selectedFolderIds.has(Number(current.id))) return true;
      current = current.parentId == null ? null : byId.get(Number(current.parentId));
    }
    return false;
  };
  const allowed = folders.filter((folder) => !isExcluded(folder));
  const allowedIds = new Set(allowed.map((folder) => folder.id));
  const children = new Map();
  for (const folder of allowed) {
    const parentId = folder.parentId == null || !allowedIds.has(folder.parentId) ? null : folder.parentId;
    if (!children.has(parentId)) children.set(parentId, []);
    children.get(parentId).push(folder);
  }
  for (const entries of children.values()) {
    entries.sort((a, b) => String(a.name).localeCompare(String(b.name), "ja", { numeric: true, sensitivity: "base" }));
  }
  const scopeRootId = scopeRoot ? Number(scopeRoot.id) : null;
  if (scopeRootId && !allowedIds.has(scopeRootId)) throw new Error("移動可能なフォルダを確認できませんでした。");
  state.moveDestinations.clear();
  for (const folder of allowed) state.moveDestinations.set(folder.id, folder);
  const picker = {
    byId: state.moveDestinations,
    children,
    currentId: scopeRootId,
    scopeRootId,
    files,
    folders: selectedFolders
  };
  picker.currentId = movePickerInitialFolder(picker);
  return picker;
}

function movePickerInitialFolder(picker) {
  const parents = [
    ...picker.files.map(file => file.folderId),
    ...picker.folders.map(folder => folder.parentId)
  ];
  const paths = parents.map(id => {
    const path = [];
    let current = id == null ? null : picker.byId.get(Number(id));
    while (current && path.length < 100) {
      path.push(current.id);
      if (current.id === picker.scopeRootId) break;
      current = current.parentId == null ? null : picker.byId.get(Number(current.parentId));
    }
    return path;
  });
  return paths[0]?.find(id => paths.every(path => path.includes(id))) ?? picker.scopeRootId;
}

function movePickerPath(picker) {
  if (!picker?.currentId) return [];
  const path = [];
  let current = picker.byId.get(Number(picker.currentId));
  let guard = 0;
  while (current && guard++ < 100) {
    path.unshift(current);
    if (Number(current.id) === Number(picker.scopeRootId)) break;
    current = current.parentId == null ? null : picker.byId.get(Number(current.parentId));
  }
  return path;
}

function movePickerCurrentIsSource(picker) {
  const destinationId = picker.currentId == null ? null : Number(picker.currentId);
  const sourceParents = [
    ...picker.files.map((file) => Number(file.folderId)),
    ...picker.folders.map((folder) => folder.parentId == null ? null : Number(folder.parentId))
  ];
  return sourceParents.length > 0 && sourceParents.every((parentId) => parentId === destinationId);
}

function renderMovePicker() {
  const picker = state.movePicker;
  if (!picker) return;
  const current = picker.currentId == null ? null : picker.byId.get(Number(picker.currentId));
  const member = state.session?.role === "member";
  const currentName = current?.name || (member ? "利用できるフォルダ" : "Cloud Storage（最上位）");
  $("#move-current-location").textContent = currentName;
  $("#move-destination").value = current ? String(current.id) : "root";

  const breadcrumbs = $("#move-breadcrumbs");
  breadcrumbs.innerHTML = "";
  const rootButton = document.createElement("button");
  rootButton.type = "button";
  rootButton.textContent = picker.scopeRootId ? picker.byId.get(picker.scopeRootId)?.name || "移動可能なフォルダ" : member ? "利用できるフォルダ" : "Cloud Storage";
  rootButton.dataset.folderId = picker.scopeRootId == null ? "root" : String(picker.scopeRootId);
  rootButton.setAttribute("aria-current", Number(picker.currentId) === Number(picker.scopeRootId) ? "location" : "false");
  rootButton.addEventListener("click", () => openMovePickerFolder(picker.scopeRootId));
  breadcrumbs.append(rootButton);
  const path = movePickerPath(picker);
  const visiblePath = picker.scopeRootId ? path.slice(1) : path;
  for (const folder of visiblePath) {
    breadcrumbs.append(Object.assign(document.createElement("span"), { textContent: "/" }));
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = folder.name;
    button.dataset.folderId = String(folder.id);
    button.setAttribute("aria-current", Number(folder.id) === Number(picker.currentId) ? "location" : "false");
    button.addEventListener("click", () => openMovePickerFolder(folder.id));
    breadcrumbs.append(button);
  }
  requestAnimationFrame(() => { breadcrumbs.scrollLeft = breadcrumbs.scrollWidth; });

  const list = $("#move-folder-list");
  list.innerHTML = "";
  const childFolders = picker.children.get(picker.currentId == null ? null : Number(picker.currentId)) || [];
  for (const folder of childFolders) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "move-folder-button";
    button.dataset.folderId = String(folder.id);
    button.innerHTML = `<span class="folder-icon" aria-hidden="true">${TCloudUI.icon("folder")}</span><span>${escapeHtml(folder.name)}</span><span aria-hidden="true">${TCloudUI.icon("right")}</span>`;
    button.addEventListener("click", () => openMovePickerFolder(folder.id));
    list.append(button);
  }
  $("#move-folder-empty").textContent = "この中にフォルダはありません。";
  $("#move-folder-empty").hidden = childFolders.length > 0;

  const atScopeRoot = picker.scopeRootId != null && Number(picker.currentId) === Number(picker.scopeRootId);
  $("#move-picker-up").disabled = picker.currentId == null || atScopeRoot;
  const filesCannotUseRoot = (member || picker.files.length > 0) && picker.currentId == null;
  const unprotectedFolderCannotUseRoot = picker.currentId == null && picker.folders.some((folder) => !folder.isProtected);
  const sameLocation = movePickerCurrentIsSource(picker);
  const submit = $("#move-submit");
  // Firefoxを含め、無効なボタンが「反応しない」ように見えないようにする。
  // 同じ場所の場合も押せる状態を保ち、押した時に理由を明示する。
  submit.disabled = false;
  submit.textContent = picker.batch ? "残りを確認して再試行" : sameLocation ? "移動先を変更" : "ここへ移動";
  $("#move-dialog .move-picker").inert = Boolean(picker.batch || picker.moving);
  $("#move-error").textContent = filesCannotUseRoot
    ? member ? "移動先フォルダを選択してください。" : "ファイルはフォルダ内へ移動してください。"
    : unprotectedFolderCannotUseRoot
      ? "PWを持たないフォルダは最上位へ移動できません。"
      : sameLocation ? "移動元と同じ場所です。" : "";
}

function openMovePickerFolder(folderId) {
  if (!state.movePicker || state.movePicker.batch || state.movePicker.moving) return;
  const normalizedId = folderId == null ? null : Number(folderId);
  if (normalizedId != null && !state.movePicker.byId.has(normalizedId)) return;
  state.movePicker.currentId = normalizedId;
  renderMovePicker();
}

function movePickerUp() {
  const picker = state.movePicker;
  if (!picker || picker.currentId == null) return;
  const current = picker.byId.get(Number(picker.currentId));
  const parentId = current?.parentId == null ? null : Number(current.parentId);
  if (picker.scopeRootId != null && Number(picker.currentId) === Number(picker.scopeRootId)) return;
  openMovePickerFolder(parentId);
}

async function loadMoveDestination(folderId) {
  // foldersOnly=1 は一覧の高速化用で、breadcrumbs を返さない。
  // 移動時は暗号鍵の再包装に階層情報が必要なため、最小ページの通常取得を使う。
  const data = await api(`/items?folderId=${Number(folderId)}&pageSize=1`);
  // Each descendant needs its parent's key. These records cannot be hydrated
  // concurrently when the destination path has not been visited yet.
  const breadcrumbs = [];
  for (const record of data.breadcrumbs || []) {
    breadcrumbs.push(...await hydrateFolderRecords([record], { preserveOrder: true }));
  }
  const destination = breadcrumbs.find((folder) => Number(folder.id) === Number(folderId));
  if (!destination) throw new Error("移動先フォルダを確認できませんでした。");
  state.moveDestinations.set(Number(destination.id), destination);
  return destination;
}

async function moveSelectedItems(event) {
  event.preventDefault();
  const picker = state.movePicker;
  if (picker?.moving) return;
  if (!picker) {
    $("#move-error").textContent = "移動先をもう一度選択してください。";
    return;
  }
  const { files, folders } = picker;
  if (!picker.batch && movePickerCurrentIsSource(picker)) {
    $("#move-error").textContent = "現在と同じ場所です。別のフォルダを選択してください。";
    return;
  }
  const destinationId = picker.currentId == null ? null : Number(picker.currentId);
  if ((state.session?.role === "member" || files.length) && !destinationId) {
    $("#move-error").textContent = "移動先フォルダを選択してください。";
    return;
  }
  if (!destinationId && folders.some(folder => !folder.isProtected)) {
    $("#move-error").textContent = "PWを持たないフォルダは最上位へ移動できません。";
    return;
  }
  const session = state.session;
  const isCurrent = () => state.session === session && state.movePicker === picker;
  const submit = $("#move-submit");
  picker.moving = true;
  submit.disabled = true;
  submit.textContent = "移動中…";
  $("#move-dialog .move-picker").inert = true;
  let fatalError = null;
  try {
    const destination = destinationId ? await loadMoveDestination(destinationId) : null;
    if (!isCurrent()) return;
    const destinationKey = destination
      ? (state.crypto.folderKeys.get(Number(destination.id)) || (session?.role === "admin" ? await ensureAdminFolderKey(destination) : null))
      : null;
    if (destination && !destinationKey) throw new Error("移動先フォルダのPWを解除してください。");
    const retrying = Boolean(picker.batch);
    const batch = picker.batch ||= {
      destinationId,
      tasks: [
        ...files.map(record => ({ kind: "file", record, sourceId: record.folderId == null ? null : Number(record.folderId) })),
        ...folders.map(record => ({ kind: "folder", record, sourceId: record.parentId == null ? null : Number(record.parentId) }))
      ].map(task => ({ ...task, status: task.sourceId === destinationId ? "done" : "ready", skipped: task.sourceId === destinationId, payload: null, message: "" }))
    };
    const batchable = batch.tasks.filter(task => task.kind === "file" && task.sourceId && task.status !== "done");
    const handled = session?.webTransferV2 && batchable.length > 1
      ? await moveFilesInBatches(batchable, destinationId, destinationKey, retrying, isCurrent)
      : new Set();
    for (const task of batch.tasks) {
      if (!isCurrent()) return;
      if (task.status === "done" || handled.has(task)) continue;
      // Never resend an uncertain operation before checking the server. Keep
      // the same destination and wrapped package for retries; late duplicate
      // requests are also guarded by the API's expected-source condition.
      if (retrying && task.payload) await reconcileMoveTask(task, destinationId);
      if (!isCurrent()) return;
      if (task.status === "done" || task.status === "unknown" || task.status === "conflict") continue;
      try {
        if (!task.payload) {
          if (task.kind === "file") {
            task.payload = await fileMovePayload(task, destinationId, destinationKey);
          } else {
            const key = state.crypto.folderKeys.get(Number(task.record.id)) || (session?.role === "admin" ? await ensureAdminFolderKey(task.record) : null);
            if (!key) throw new Error("移動するフォルダのPWを解除してください。");
            const wrapped = destinationKey ? await TRoomCrypto.rewrapFolderForParent(key, destinationKey) : {};
            task.payload = { name: task.record.name, passwordAction: "keep", parentId: destinationId, expectedParentId: task.sourceId, ...wrapped };
          }
        }
        if (!isCurrent()) return;
        await moveRequest(`/${task.kind === "file" ? "files" : "folders"}/${task.record.id}`, { method: "PATCH", body: JSON.stringify(task.payload) });
        task.status = "done";
        task.message = "";
      } catch (error) {
        if (!isCurrent()) return;
        task.status = "ready";
        task.message = error.message || "移動できませんでした。";
        if (task.payload) await reconcileMoveTask(task, destinationId);
      }
    }
    if (!isCurrent()) return;
    const remaining = batch.tasks.filter(task => task.status !== "done");
    const completed = batch.tasks.filter(task => task.status === "done" && !task.skipped).length;
    if (completed) invalidateStoredConflicts();
    if (!remaining.length) {
      $("#move-dialog").close();
      clearFileSelection();
    }
    // Refresh the source after partial success too, then restore only unfinished
    // records because loadItems clears the page selection as part of loading.
    try { await loadItems(); } catch { /* Results and retry records remain available. */ }
    if (!isCurrent()) return;
    if (remaining.length) {
      clearSelectedRecords();
      for (const task of remaining) rememberSelectedRecord(task.kind, task.record);
      syncSelectionBar();
    }
    const unknown = remaining.filter(task => task.status === "unknown").length;
    const summary = `${completed}件を移動しました。` + (remaining.length
      ? `残り${remaining.length}件${unknown ? `（結果未確認${unknown}件）` : ""}は、現在の場所を確認して再試行できます。`
      : "");
    setNotice(summary, Boolean(remaining.length));
    if (remaining.length) {
      picker.resultMessage = summary + " " + remaining.slice(0, 3).map(task => `${task.record.name}：${task.message || "移動元に残っています。"}`).join(" ／ ");
      $("#move-copy").textContent = summary;
    }
  } catch (error) {
    fatalError = error;
  } finally {
    picker.moving = false;
    if (isCurrent()) {
      submit.disabled = false;
      if ($("#move-dialog").open) {
        renderMovePicker();
        $("#move-error").textContent = fatalError?.message || picker.resultMessage || "";
      }
    }
  }
}

async function fileMovePayload(task, destinationId, destinationKey) {
  if (!task.record.fileKey || !destinationKey) throw new Error("ファイル鍵を確認できません。");
  const wrapped = await TRoomCrypto.rewrapFileForFolder(task.record.fileKey, destinationKey);
  return { folderId: destinationId, expectedFolderId: task.sourceId, ...wrapped };
}

async function moveFilesInBatches(tasks, destinationId, destinationKey, retrying, isCurrent) {
  const handled = new Set();
  for (let start = 0; start < tasks.length && isCurrent(); start += WEB_MOVE_BATCH_SIZE) {
    const group = tasks.slice(start, start + WEB_MOVE_BATCH_SIZE);
    const ready = [];
    for (const task of group) {
      if (!isCurrent()) return handled;
      if (retrying && task.payload) await reconcileMoveTask(task, destinationId);
      if (task.status !== "ready") continue;
      try {
        task.payload ||= await fileMovePayload(task, destinationId, destinationKey);
        ready.push(task);
      } catch (error) { task.message = error.message; }
    }
    if (!isCurrent()) return handled;
    if (!ready.length) { group.forEach(task => handled.add(task)); continue; }
    let results;
    try {
      const response = await moveRequest("/files/batch-move", { method: "POST", body: JSON.stringify({
        folderId: destinationId, items: ready.map(task => ({ id: task.record.id, ...task.payload }))
      }) });
      results = new Map((response?.results || []).map(result => [result.id, result]));
    } catch (error) {
      if (!isCurrent()) return handled;
      if (error.status === 501) { state.session.webTransferV2 = false; return handled; }
    }
    group.forEach(task => handled.add(task));
    for (const task of ready) {
      if (!isCurrent()) return handled;
      const result = results?.get(Number(task.record.id));
      if (result?.ok) { task.status = "done"; task.message = ""; continue; }
      task.message = result?.message || "移動結果を確認できませんでした。";
      await reconcileMoveTask(task, destinationId);
    }
  }
  return handled;
}

async function reconcileMoveTask(task, destinationId) {
  try {
    const data = task.kind === "file"
      ? await moveRequest(`/files/${task.record.id}`)
      : await moveRequest(`/items?folderId=${task.record.id}&pageSize=1`);
    const record = task.kind === "file" ? data.file : data.breadcrumbs?.find(folder => Number(folder.id) === Number(task.record.id));
    if (!record || Number(record.id) !== Number(task.record.id) || (task.kind === "file" && record.deletedAt)) throw new Error("移動結果を確認できません。");
    const parent = task.kind === "file" ? record.folderId : record.parentId;
    if (parent === undefined) throw new Error("移動結果を確認できません。");
    const currentId = parent == null ? null : Number(parent);
    const wrappedMatches = task.kind === "file"
      ? record.wrappedFileKey === task.payload.wrappedFileKey && record.fileKeyIv === task.payload.fileKeyIv
      : (record.parentWrappedKey || null) === (task.payload.parentWrappedKey || null) && (record.parentWrapIv || null) === (task.payload.parentWrapIv || null);
    if (currentId === destinationId && wrappedMatches) {
      task.status = "done";
      task.message = "";
    } else if (currentId === task.sourceId) {
      task.status = "ready";
    } else {
      task.status = "conflict";
      task.message = "別の操作で場所または暗号化情報が変わっています。一覧で確認して選び直してください。";
    }
  } catch {
    task.status = "unknown";
    task.message = "移動結果を確認できません。通信・ログイン状態を確認して再試行してください。";
  }
}

async function moveRequest(path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try { return await api(path, { ...options, signal: controller.signal }); }
  finally { clearTimeout(timer); }
}

async function downloadCurrentFolder() {
  if (!state.folderId || state.downloadActive || !("showDirectoryPicker" in window)) return;
  let destination;
  try {
    destination = await TCloudMedia.chooseDownloadDirectory();
  } catch (error) {
    if (error.name !== "AbortError") setNotice(error.message, true);
    return;
  }
  try {
    const folderKey = state.crypto.folderKeys.get(Number(state.folderId));
    if (!folderKey) throw new Error("フォルダの暗号化鍵を解除してください。");
    setNotice("フォルダ内のデータを確認しています。");
    const files = await collectFolderDownloads(Number(state.folderId), folderKey);
    if (!files.length) {
      setNotice("このフォルダにダウンロードできるファイルはありません。");
      return;
    }
    const rootHandle = await createUniqueDirectoryHandle(destination, $("#view-title").textContent);
    const targets = new Map();
    for (const file of files) {
      let directory = rootHandle;
      for (const name of file.downloadDirectories || []) {
        directory = await directory.getDirectoryHandle(TCloudMedia.safeFilename(name), { create: true });
      }
      targets.set(file.id, await directory.getFileHandle(TCloudMedia.safeFilename(file.name), { create: true }));
    }
    setNotice("");
    await executeDownloads(files, targets);
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function collectFolderDownloads(folderId, folderKey, downloadDirectories = [], output = []) {
  state.crypto.folderKeys.set(Number(folderId), folderKey);
  const params = new URLSearchParams({ folderId: String(folderId), sort: "oldest" });
  const data = await api(`/items?${params}`);
  const folders = await hydrateFolderRecords(data.folders || []);
  const files = await hydrateFileRecords(data.files || []);
  for (const file of files) {
    output.push({ ...file, downloadDirectories, downloadDisplayName: [...downloadDirectories, file.name].join("/") });
  }
  for (const folder of folders) {
    const childKey = state.crypto.folderKeys.get(Number(folder.id));
    if (!childKey) throw new Error(`「${folder.name}」のロックを解除してから、もう一度お試しください。`);
    await collectFolderDownloads(Number(folder.id), childKey, [...downloadDirectories, folder.name], output);
  }
  return output;
}

async function createUniqueDirectoryHandle(parentHandle, requestedName) {
  const safeName = TCloudMedia.safeFilename(requestedName || "T-Cloud Download");
  for (let suffix = 0; suffix < 1000; suffix++) {
    const name = suffix ? `${safeName} (${suffix})` : safeName;
    try {
      await parentHandle.getDirectoryHandle(name);
    } catch (error) {
      if (error.name === "NotFoundError") return parentHandle.getDirectoryHandle(name, { create: true });
      if (error.name === "TypeMismatchError") continue;
      throw error;
    }
  }
  throw new Error("保存先フォルダを作成できませんでした。");
}

async function executeDownloads(files, targets, { keepSelection = false } = {}) {
  state.downloadActive = true;
  state.downloadAbort = new AbortController();
  syncAvailableActions();
  renderDownloadQueue(files);
  $("#download-dialog").showModal();
  $("#download-cancel").hidden = false;
  $("#download-close").disabled = true;
  await syncTransferWakeLock();
  let completed = 0;
  const completedIds = new Set();
  let deferred = [];
  let activeFile = null;
  let closeOnSuccess = false;
  try {
    for (const file of files) {
      if (state.downloadAbort.signal.aborted) throw new DOMException("中止しました", "AbortError");
      activeFile = file;
      $("#download-current").textContent = file.downloadDisplayName || file.name;
      updateDownloadQueueItem(file.id, "処理中", "");
      await recordDownloadEvent(file.id, "download_started");
      try {
        await downloadFile(file, state.downloadAbort.signal, targets.get(file.id) || null);
        await recordDownloadEvent(file.id, "download_completed");
        completed++;
        completedIds.add(file.id);
        activeFile = null;
        updateDownloadQueueItem(file.id, "完了", "done");
        updateDownloadProgress(completed, files.length);
      } catch (error) {
        if (error.name === "AbortError") throw error;
        deferred.push({ file, error });
        activeFile = null;
        updateDownloadQueueItem(file.id, "後で再試行", "failed");
      }
    }
    if (deferred.length) {
      $("#download-summary").textContent = "エラー分を再試行しています";
      const retryFailures = [];
      for (const item of deferred) {
        if (state.downloadAbort.signal.aborted) throw new DOMException("中止しました", "AbortError");
        const { file } = item;
        activeFile = file;
        $("#download-current").textContent = `${file.downloadDisplayName || file.name}を再試行中`;
        updateDownloadQueueItem(file.id, "再試行中", "");
        try {
          await downloadFile(file, state.downloadAbort.signal, targets.get(file.id) || null);
          await recordDownloadEvent(file.id, "download_completed");
          completed++;
          completedIds.add(file.id);
          activeFile = null;
          updateDownloadQueueItem(file.id, "完了", "done");
          updateDownloadProgress(completed, files.length);
        } catch (error) {
          if (error.name === "AbortError") throw error;
          retryFailures.push({ file, error });
          activeFile = null;
          updateDownloadQueueItem(file.id, "エラー", "failed");
          await recordDownloadEvent(file.id, "download_failed", error.message);
        }
      }
      deferred = retryFailures;
    }
    if (deferred.length) {
      $("#download-summary").textContent = `${completed}件完了、${deferred.length}件エラー`;
      $("#download-current").textContent = "保存できなかったデータを下にまとめました。";
      renderTransferFailures("#download-failure-summary", "#download-failed-list", deferred);
    } else {
      const savedDirectly = files.every(file => targets.has(file.id));
      $("#download-summary").textContent = savedDirectly
        ? `${completed}件の保存が完了しました` : `${completed}件をブラウザへ渡しました`;
      $("#download-current").textContent = savedDirectly
        ? "選択した保存先をご確認ください。" : "端末のダウンロード一覧で保存結果をご確認ください。";
      closeOnSuccess = savedDirectly;
    }
  } catch (error) {
    if (error.name === "AbortError") {
      if (activeFile) await recordDownloadEvent(activeFile.id, "download_failed", "cancelled");
      $("#download-summary").textContent = "ダウンロードを中止しました";
      $("#download-current").textContent = "未処理のファイルは保存されません。";
    }
  } finally {
    state.downloadActive = false;
    state.downloadAbort = null;
    syncAvailableActions();
    await syncTransferWakeLock();
    $("#download-cancel").hidden = true;
    $("#download-close").disabled = false;
    if (!keepSelection) {
      for (const file of files) {
        if (!completedIds.has(file.id)) continue;
        removeSelectedRecord("file", file.id);
        const card = document.querySelector(`.file-card[data-file-id="${Number(file.id)}"]`);
        card?.classList.remove("selected", "selection-pass");
        card?.querySelector(".file-select-button")?.setAttribute("aria-pressed", "false");
      }
      if (!getSelection().count("file") && !getSelection().count("folder") && !$("#preview-dialog").open) clearSelectionWithoutRefresh();
      else syncSelectionBar();
    }
    if (closeOnSuccess && $("#download-dialog").open) $("#download-dialog").close();
  }
}

async function recordDownloadEvent(fileId, eventType, errorCode = "") {
  try {
    await api("/download-events", {
      method: "POST",
      body: JSON.stringify({ fileId, eventType, errorCode: String(errorCode || "").slice(0, 80) })
    });
  } catch {
    // 履歴保存の失敗で、ファイル本体のダウンロードは止めない。
  }
}

async function chooseDownloadTargets(files) {
  const result = new Map();
  const encrypted = files.filter((file) => Number(file.cryptoVersion) === 1);
  if (!encrypted.length) return result;
  if (encrypted.length > 1 && "showDirectoryPicker" in window) {
    const directory = await TCloudMedia.chooseDownloadDirectory();
    for (const file of encrypted) {
      result.set(file.id, await directory.getFileHandle(TCloudMedia.safeFilename(file.name), { create: true }));
    }
    return result;
  }
  if (encrypted.length === 1 && "showSaveFilePicker" in window) {
    result.set(encrypted[0].id, await TCloudMedia.chooseDownloadTarget(encrypted[0]));
    return result;
  }
  if (encrypted.some((file) => Number(file.sizeBytes) > 512 * 1024 * 1024)) {
    throw new Error("このブラウザでは大容量ファイルの直接保存に対応していません。最新版のChromeまたはEdgeをご利用ください。");
  }
  return result;
}

async function downloadFile(file, signal, targetHandle) {
  if (Number(file.cryptoVersion) === 1) {
    if (!file.fileKey) throw new Error("ファイルの暗号化鍵を解除できません。");
    const endpoint = TCloudSession.scopedUrl(`${API}/files/${file.id}/view`);
    if (targetHandle) {
      await TCloudMedia.streamDownload(file, file.fileKey, endpoint, targetHandle, {
        signal,
        onProgress: (done, total) => {
          const percent = total ? Math.round(done / total * 100) : 100;
          updateDownloadQueueItem(file.id, `${percent}%`, "");
          $("#download-current").textContent = `${file.name} — ${formatBytes(done)} / ${formatBytes(total)}`;
        }
      });
      return;
    }
    const blob = await TCloudMedia.decryptToBlob(file, file.fileKey, endpoint, { signal });
    saveBlob(blob, file.name);
    return;
  }
  // Large files are handed to the browser's native download manager so the
  // page does not have to retain gigabytes of data in memory.
  if (Number(file.sizeBytes || 0) > 64 * 1024 * 1024) {
    const link = document.createElement("a");
    link.href = TCloudSession.scopedUrl(`${API}/files/${file.id}/download`);
    link.download = file.name;
    link.style.display = "none";
    document.body.append(link);
    link.click();
    link.remove();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 700);
      signal.addEventListener("abort", () => { clearTimeout(timer); reject(new DOMException("中止しました", "AbortError")); }, { once: true });
    });
    return;
  }
  const response = await TCloudSession.fetch(`${API}/files/${file.id}/download`, { credentials: "same-origin", cache: "no-store", signal });
  if (!response.ok) {
    let message = `通信に失敗しました（${response.status}）`;
    try { message = (await response.json()).error || message; } catch {}
    throw new Error(message);
  }
  const blob = await response.blob();
  if (signal.aborted) throw new DOMException("中止しました", "AbortError");
  saveBlob(blob, file.name);
}

function saveBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function renderDownloadQueue(files) {
  $("#download-queue").innerHTML = files.map((file) => `<li data-download-id="${file.id}"><span>${escapeHtml(file.downloadDisplayName || file.name)}</span><span>待機中</span></li>`).join("");
  $("#download-summary").textContent = `${files.length}件を準備しています`;
  $("#download-current").textContent = "";
  renderTransferFailures("#download-failure-summary", "#download-failed-list", []);
  updateDownloadProgress(0, files.length);
}

function renderTransferFailures(summarySelector, listSelector, failures) {
  const summary = $(summarySelector);
  const list = $(listSelector);
  if (!summary || !list) return;
  summary.hidden = !failures.length;
  list.innerHTML = failures.map(({ file, error, displayName }) => `<li><strong>${escapeHtml(displayName || file.downloadDisplayName || file.name)}</strong>${error?.message ? ` — ${escapeHtml(error.message)}` : ""}</li>`).join("");
}

let uploadView = null;

function getUploadView() {
  return uploadView ||= TCloudUploadView.create({ panel: $("#upload-panel"), formatBytes, escapeHtml });
}

function prepareUploadView() {
  try {
    const view = getUploadView();
    view.assertReady();
    return view;
  } catch {
    setNotice("アップロード画面を準備できませんでした。ページを再読み込みしてください。", true);
    return null;
  }
}

function uploadConflictDisplayRecords(conflicts) {
  return conflicts.map(item => ({
    name: item.displayName || item.file?.name || "名称なし",
    reason: item.reason || "競合候補です。",
    details: item.kind === "selection" ? [`${Number(item.duplicateCount || 2)}件すべてを保留しました。`]
      : (item.existingLocations || []).map(location => `保存済み：${location}`)
  }));
}

function renderUploadConflicts(conflicts) {
  getUploadView().renderConflicts(uploadConflictDisplayRecords(conflicts));
}

function renderUploadFailures(failures) {
  getUploadView().renderFailures(failures.map(({ file, error, displayName }) => ({
    name: displayName || file.downloadDisplayName || file.name, message: error?.message || ""
  })));
}

function updateDownloadQueueItem(id, label, className) {
  const node = $(`[data-download-id="${id}"] span:last-child`);
  if (!node) return;
  node.textContent = label;
  node.className = className;
}

function updateDownloadProgress(done, total) {
  const percent = total ? Math.round(done / total * 100) : 0;
  $("#download-progress").style.width = `${percent}%`;
  $("#download-percent").textContent = `${percent}%`;
}

function cancelDownloads() {
  state.downloadAbort?.abort();
}

function closeDownloadDialog() {
  if (state.downloadActive) return;
  $("#download-dialog").close();
}

function uploadKeepsScreenAwake() {
  return Boolean(state.uploading || state.activeFolderUploadOperationId || state.offlineActive);
}

function downloadKeepsScreenAwake() {
  return Boolean(state.downloadActive && $("#keep-screen-awake")?.checked);
}

function shouldKeepScreenAwake() {
  return uploadKeepsScreenAwake() || downloadKeepsScreenAwake();
}

function setTransferWakeLockStatus(message, status = "idle") {
  const uploadStatus = $("#upload-wake-lock-status");
  if (uploadStatus) {
    uploadStatus.textContent = message;
    uploadStatus.dataset.status = status;
  }
  const downloadStatus = $("#wake-lock-status");
  if (downloadStatus) downloadStatus.textContent = message;
  const offlineStatus = $("#offline-wake-lock-status");
  if (offlineStatus) {
    offlineStatus.textContent = message;
    offlineStatus.dataset.status = status;
  }
}

async function requestTransferWakeLock() {
  $("#download-retry-wake").hidden = true;
  if (!shouldKeepScreenAwake()) return false;
  if (!("wakeLock" in navigator)) {
    setTransferWakeLockStatus("消灯防止を開始できませんでした。端末の画面設定をご確認ください。", "error");
    return false;
  }
  if (document.visibilityState !== "visible") {
    setTransferWakeLockStatus("画面へ戻ると消灯防止を再開します。", "waiting");
    return false;
  }
  if (state.wakeLock && !state.wakeLock.released) {
    setTransferWakeLockStatus("消灯防止中", "active");
    return true;
  }
  if (state.wakeLockRequest) return state.wakeLockRequest;

  state.wakeLockRequest = (async () => {
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (!shouldKeepScreenAwake() || document.visibilityState !== "visible") {
        try { await lock.release(); } catch {}
        return false;
      }
      state.wakeLock = lock;
      lock.addEventListener("release", () => {
        if (state.wakeLock === lock) state.wakeLock = null;
        if (!shouldKeepScreenAwake()) {
          setTransferWakeLockStatus("消灯防止を終了しました。", "idle");
        } else if (document.visibilityState !== "visible") {
          setTransferWakeLockStatus("画面へ戻ると消灯防止を再開します。", "waiting");
        } else {
          setTransferWakeLockStatus("消灯防止が解除されました。画面へ戻ると再開します。", "waiting");
          $("#download-retry-wake").hidden = !state.downloadActive;
        }
      }, { once: true });
      setTransferWakeLockStatus("消灯防止中", "active");
      return true;
    } catch {
      setTransferWakeLockStatus("消灯防止を開始できませんでした。省電力設定などをご確認ください。", "error");
      $("#download-retry-wake").hidden = !state.downloadActive;
      return false;
    }
  })();
  try {
    return await state.wakeLockRequest;
  } finally {
    state.wakeLockRequest = null;
  }
}

async function releaseTransferWakeLock() {
  if (state.wakeLockRequest) {
    try { await state.wakeLockRequest; } catch {}
  }
  if (state.wakeLock) {
    const lock = state.wakeLock;
    state.wakeLock = null;
    try { await lock.release(); } catch {}
  }
  setTransferWakeLockStatus("消灯防止を終了しました。", "idle");
  $("#download-retry-wake").hidden = true;
}

async function syncTransferWakeLock() {
  if (shouldKeepScreenAwake()) return requestTransferWakeLock();
  await releaseTransferWakeLock();
  return false;
}

async function handleTransferVisibility() {
  if (document.visibilityState === "visible" && shouldKeepScreenAwake()) {
    await requestTransferWakeLock();
  } else if (shouldKeepScreenAwake()) {
    setTransferWakeLockStatus("画面へ戻ると消灯防止を再開します。", "waiting");
  }
}

function renderBreadcrumbs(items) {
  if (folderNavigation) {
    folderNavigation.breadcrumbs = items;
    state.breadcrumbs = items;
    return;
  }
  if (["favorites", "account"].includes(state.view)) {
    if (state.view === "favorites") state.breadcrumbs = [];
    $("#breadcrumbs").textContent = state.view === "favorites" ? "現在アクセスできるお気に入りのファイルとフォルダです。" : "アカウント情報・端末保存・管理機能";
    renderFloatingLocation(state.breadcrumbs); return;
  }
  const nav = $("#breadcrumbs");
  if (state.view === "trash") { state.breadcrumbs = []; nav.textContent = "ゴミ箱への移動から30日後に自動削除の対象となります。現在の状態と対象日は各項目に表示されます。"; renderFloatingLocation([]); return; }
  if (state.view === "conflicts") { state.breadcrumbs = []; nav.textContent = state.session?.role === "subadmin" ? "PWを解除したトップフォルダごとに、配下の競合候補を確認します。" : "トップフォルダの境界を越えず、各フォルダ配下の競合候補を確認します。"; renderFloatingLocation([]); return; }
  if (state.view === "history") { state.breadcrumbs = []; nav.textContent = state.session?.role === "admin" ? "管理者・副管理者のアップロード／ダウンロード履歴です。" : "副管理者本人のアップロード／ダウンロード履歴です。"; renderFloatingLocation([]); return; }
  if (state.view === "requests") { state.breadcrumbs = []; nav.textContent = "承認するまでファイルは削除されず、通常どおり利用できます。"; renderFloatingLocation([]); return; }
  if (state.view === "shares") { state.breadcrumbs = []; nav.textContent = "共有URLの発行状況・期限・停止・利用履歴を管理できます。"; renderFloatingLocation([]); return; }
  renderFloatingLocation(items);
  nav.innerHTML = "";
  const home = document.createElement("button");
  home.type = "button";
  home.textContent = "Cloud Storage";
  home.addEventListener("click", () => navigateToAncestor(null, "フォルダ"));
  nav.append(home);
  for (const item of items) {
    const span = document.createElement("span");
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = item.name;
    button.addEventListener("click", () => navigateToAncestor(item.id, item.name));
    span.append(button);
    nav.append(span);
  }
}

async function uploadSelectedFolder(event) {
  event.preventDefault();
  const submitButton = event.currentTarget.querySelector('button[type="submit"]');
  const selection = state.folderUploadSelection;
  if (!selection) {
    $("#folder-upload-error").textContent = "アップロードするフォルダを選択してください。";
    return;
  }
  if (state.uploading || state.activeFolderUploadOperationId) {
    const message = "現在のアップロードが完了してから、もう一度お試しください。";
    $("#folder-upload-error").textContent = message;
    setNotice(message, true);
    return;
  }
  const view = prepareUploadView();
  if (!view) return;
  const operationId = ++state.folderUploadOperationSequence;
  const topLevelPassword = state.folderId ? "" : $("#folder-upload-password").value;
  state.activeFolderUploadOperationId = operationId;
  state.uploading = true;
  try {
    submitButton.disabled = true;
    submitButton.textContent = "準備中…";
    state.folderUploadSelection = null;
    $("#folder-upload-dialog").close();
    $("#folder-upload-password").value = "";
    $("#folder-upload-error").textContent = "";
    state.pendingSafetyUpload = null;
    syncAvailableActions();
    uploadMessageSignal = null;
    view.beginFolder(selection.directories.length, selection.roots.join("、"));
    await syncTransferWakeLock();
    await waitForInterfacePaint();
    if (state.activeFolderUploadOperationId !== operationId) return;
    if (!state.crypto.publicKey || !state.crypto.fileEncryptionReady) throw new Error("暗号化の初期設定を完了してください。");
    const baseParentId = state.folderId ? Number(state.folderId) : null;
    const baseParentKey = baseParentId ? state.crypto.folderKeys.get(baseParentId) : null;
    if (baseParentId && !baseParentKey) throw new Error("保存先フォルダの暗号化鍵を解除してください。");

    const plan = await planFolderUpload(selection, baseParentId, baseParentKey, operationId);
    if (state.activeFolderUploadOperationId !== operationId) return;
    const zeroByteCount = plan.pendingFiles.filter((file) => Number(file.size) === 0).length;
    const actualFileCount = plan.pendingFiles.length - zeroByteCount;
    view.folderChecked(plan.newFolderCount, actualFileCount, plan.reusedFolderCount, plan.duplicateSkipped.length, zeroByteCount);
    showUploadPlanSummary(plan.newFolderCount, actualFileCount, plan.reusedFolderCount, plan.duplicateSkipped.length, zeroByteCount);
    renderUploadConflicts(plan.duplicateSkipped);
    await waitForInterfacePaint();

    const foldersByPath = new Map();
    let createdFolderCount = 0;
    for (let index = 0; index < selection.directories.length; index++) {
      if (state.activeFolderUploadOperationId !== operationId) return;
      const path = selection.directories[index];
      const folderPlan = plan.foldersByPath.get(path);
      if (folderPlan.existing) {
        foldersByPath.set(path, { id: folderPlan.id, key: folderPlan.key, reused: true });
        continue;
      }
      const parentPath = folderPlan.parentPath;
      const inheritedParent = parentPath ? foldersByPath.get(parentPath) : { id: baseParentId, key: baseParentKey };
      if (!inheritedParent) throw new Error(`${path} の親フォルダを作成できませんでした。`);
      view.creatingFolders();
      const folderPassword = !baseParentId && !folderPlan.parentPath ? topLevelPassword : "";
      const created = await createEncryptedFolder(folderPlan.name, inheritedParent.id, inheritedParent.key, folderPassword);
      foldersByPath.set(path, created);
      createdFolderCount++;
      view.folderCreated(createdFolderCount, plan.newFolderCount);
    }

    const destinations = new Map();
    for (const record of selection.files) {
      const folderPath = record.relativePath.split("/").slice(0, -1).join("/");
      const destination = foldersByPath.get(folderPath);
      if (!destination) throw new Error(`${record.relativePath} の保存先を作成できませんでした。`);
      destinations.set(record.file, { folderId: destination.id, folderKey: destination.key, displayName: record.relativePath });
    }
    for (const file of selection.looseFiles || []) {
      if (!baseParentId || !baseParentKey) throw new Error("単独ファイルの保存先フォルダを開いてから、もう一度ドロップしてください。");
      destinations.set(file, { folderId: baseParentId, folderKey: baseParentKey, displayName: file.name });
    }
    const pendingSet = new Set(plan.pendingFiles);
    const uploadTargets = [
      ...selection.files.map((record) => record.file),
      ...(selection.looseFiles || [])
    ].filter((file) => pendingSet.has(file));

    if (uploadTargets.length || plan.duplicateSkipped.length) {
      state.activeFolderUploadOperationId = null;
      state.uploading = false;
      submitButton.disabled = false;
      submitButton.textContent = "まとめて保存する";
      $("#folder-upload-password").value = "";
      syncAvailableActions();
      await uploadFiles(uploadTargets, destinations, {
        skipExisting: false,
        precheckedSkipped: plan.duplicateSkipped,
        newFolderCount: plan.newFolderCount,
        reusedFolderCount: plan.reusedFolderCount
      });
    } else {
      view.folderComplete();
      await Promise.all([loadItems(), loadUsage()]);
    }
  } catch (error) {
    if (state.activeFolderUploadOperationId === operationId) {
      view.folderFailure();
      setNotice(`フォルダの保存に失敗しました：${error.message}`, true);
    }
  } finally {
    if (state.activeFolderUploadOperationId === operationId) {
      state.activeFolderUploadOperationId = null;
      state.uploading = false;
      syncUploadMessageActions();
      submitButton.disabled = false;
      submitButton.textContent = "まとめて保存する";
      syncAvailableActions();
      await syncTransferWakeLock();
    }
  }
}

function waitForInterfacePaint() {
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(fallback);
      resolve();
    };
    const fallback = setTimeout(finish, 120);
    requestAnimationFrame(() => requestAnimationFrame(finish));
  });
}

async function createEncryptedFolder(name, parentId, parentKey, password = "") {
  const encrypted = await TRoomCrypto.createFolderPackage(name, password, state.crypto.publicKey, parentKey);
  const result = await api("/folders", {
    method: "POST",
    body: JSON.stringify({ ...encrypted.payload, name: encrypted.name, parentId })
  });
  const created = { id: Number(result.id), key: encrypted.folderKey };
  state.crypto.folderKeys.set(created.id, created.key);
  await saveCachedFolderKey(created.id, created.key);
  return created;
}

async function loadUploadFolderChildren(parentId, operationCache) {
  const cacheKey = `children:${parentId || "root"}`;
  let children = operationCache.get(cacheKey);
  if (!children) {
    const params = new URLSearchParams({ sort: "name-asc", foldersOnly: "1" });
    if (parentId) params.set("folderId", parentId);
    const data = await api(`/items?${params}`);
    children = data.folders || [];
    operationCache.set(cacheKey, children);
  }
  return children;
}

async function resolveExistingUploadFolder(existing, parentKey) {
  const id = Number(existing.id);
  let key = state.crypto.folderKeys.get(id);
  if (!key && parentKey && existing.parentWrappedKey && existing.parentWrapIv) {
    try { key = await TRoomCrypto.unlockFolderFromParent(existing, parentKey); } catch {}
  }
  if (!key && state.session?.role === "admin" && state.crypto.adminPrivateKey) {
    try { key = await ensureAdminFolderKey(existing); } catch {}
  }
  if (!key) {
    throw new Error(`保存済みの「${existing.name}」フォルダはロックされています。先にフォルダを開いてPWを解除してから、もう一度アップロードしてください。`);
  }
  state.crypto.folderKeys.set(id, key);
  await saveCachedFolderKey(id, key);
  return { id, key, reused: true };
}

async function planFolderUpload(selection, baseParentId, baseParentKey, operationId) {
  const foldersByPath = new Map();
  const folderListingCache = new Map();
  let reusedFolderCount = 0;
  let newFolderCount = 0;

  for (let index = 0; index < selection.directories.length; index++) {
    if (state.activeFolderUploadOperationId !== operationId) throw new DOMException("中止しました", "AbortError");
    const path = selection.directories[index];
    const parts = path.split("/");
    const name = parts.at(-1);
    const parentPath = parts.slice(0, -1).join("/");
    const parentPlan = parentPath ? foldersByPath.get(parentPath) : { existing: true, id: baseParentId, key: baseParentKey };
    if (!parentPlan) throw new Error(`${path} の親フォルダを確認できませんでした。`);

    let folderPlan = { path, parentPath, name, existing: false, id: null, key: null };
    if (parentPlan.existing) {
      const children = await loadUploadFolderChildren(parentPlan.id, folderListingCache);
      const existing = children.find((folder) => normalizeUploadName(folder.name) === normalizeUploadName(name));
      if (existing) {
        const resolved = await resolveExistingUploadFolder(existing, parentPlan.key);
        folderPlan = { ...folderPlan, existing: true, id: resolved.id, key: resolved.key };
        reusedFolderCount++;
      } else {
        newFolderCount++;
      }
    } else {
      newFolderCount++;
    }
    foldersByPath.set(path, folderPlan);
    const completed = index + 1;
    getUploadView().folderInspection(completed, selection.directories.length);
  }

  const filesToCheck = [];
  const precheckDestinations = new Map();
  const pendingFiles = [];
  for (const record of selection.files) {
    if (Number(record.file.size) === 0) {
      pendingFiles.push(record.file);
      continue;
    }
    const folderPath = record.relativePath.split("/").slice(0, -1).join("/");
    const destination = foldersByPath.get(folderPath);
    if (!destination) throw new Error(`${record.relativePath} の保存先を確認できませんでした。`);
    filesToCheck.push(record.file);
    precheckDestinations.set(record.file, {
      folderId: destination.existing ? Number(destination.id) : null,
      displayName: record.relativePath
    });
  }
  for (const file of selection.looseFiles || []) {
    if (!baseParentId || !baseParentKey) throw new Error("単独ファイルの保存先フォルダを開いてから、もう一度ドロップしてください。");
    if (Number(file.size) === 0) {
      pendingFiles.push(file);
      continue;
    }
    filesToCheck.push(file);
    precheckDestinations.set(file, { folderId: Number(baseParentId), displayName: file.name });
  }

  const differential = filesToCheck.length
    ? await excludeExistingUploadFiles(filesToCheck, precheckDestinations)
    : { files: [], skipped: [] };
  pendingFiles.push(...differential.files);
  return {
    foldersByPath,
    reusedFolderCount,
    newFolderCount,
    pendingFiles,
    duplicateSkipped: differential.skipped
  };
}

function normalizeUploadName(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("ja");
}

function uploadFileIdentity(name, size) {
  return [normalizeUploadName(name), Number(size || 0)].join("\u0000");
}

async function loadUploadConflictCandidates(sizes, folderId) {
  const candidates = [];
  const folders = new Map();
  const exactFolderId = Number(folderId);
  if (!Number.isSafeInteger(exactFolderId) || exactFolderId <= 0) return { candidates, folders };
  const uniqueSizes = [...new Set(sizes.map(Number).filter((size) => Number.isSafeInteger(size) && size > 0))];
  for (let start = 0; start < uniqueSizes.length; start += 50) {
    const batch = uniqueSizes.slice(start, start + 50);
    let offset = 0;
    do {
      const data = await api("/upload-conflict-candidates", {
        method: "POST",
        body: JSON.stringify({ sizes: batch, offset, folderId: exactFolderId })
      });
      for (const folder of data.folders || []) folders.set(Number(folder.id), { ...folder, id: Number(folder.id), parentId: Number(folder.parentId) || null });
      candidates.push(...(data.candidates || []));
      offset = Number.isInteger(data.nextOffset) ? data.nextOffset : -1;
    } while (offset >= 0);
  }
  return { candidates, folders };
}

async function unlockConflictFolderKeys(folders) {
  if (state.session?.role === "admin") {
    for (const folder of folders.values()) {
      try { await ensureAdminFolderKey(folder); } catch {}
    }
    return;
  }
  let changed = true;
  let guard = 0;
  while (changed && guard++ < folders.size + 1) {
    changed = false;
    for (const folder of folders.values()) {
      if (state.crypto.folderKeys.has(Number(folder.id))) continue;
      const parentKey = folder.parentId ? state.crypto.folderKeys.get(Number(folder.parentId)) : null;
      if (!parentKey || !folder.parentWrappedKey || !folder.parentWrapIv) continue;
      try {
        const key = await TRoomCrypto.unlockFolderFromParent(folder, parentKey);
        state.crypto.folderKeys.set(Number(folder.id), key);
        await saveCachedFolderKey(folder.id, key);
        changed = true;
      } catch {}
    }
  }
}

function conflictFolderPath(folderId, folders) {
  const names = [];
  let current = folders.get(Number(folderId));
  let guard = 0;
  while (current && guard++ < 100) {
    names.unshift(current.name || "名称なし");
    current = current.parentId ? folders.get(Number(current.parentId)) : null;
  }
  return ["T-Cloud Storage", ...names].join(" / ");
}

async function decryptExistingUploadConflicts(candidates, folders) {
  await unlockConflictFolderKeys(folders);
  const conflicts = new Map();
  for (const original of candidates) {
    try {
      let name = original.name;
      if (Number(original.cryptoVersion) === 1) {
        const folderKey = state.crypto.folderKeys.get(Number(original.folderId));
        if (!folderKey) continue;
        const fileKey = await TRoomCrypto.unlockFileKey(original, folderKey);
        const metadata = await TRoomCrypto.decryptFileMetadata(original, fileKey);
        name = metadata.name;
      }
      const identity = uploadFileIdentity(name, original.sizeBytes);
      const location = `${conflictFolderPath(original.folderId, folders)} / ${name}`;
      if (!conflicts.has(identity)) conflicts.set(identity, new Set());
      conflicts.get(identity).add(location);
    } catch {
      // 復号できない既存データは誤って保留せず、通常のアップロード対象に残す。
    }
  }
  return conflicts;
}

function incomingUploadRelativeFolder(file, destinations) {
  const displayName = normalizeRelativePath(destinations?.get(file)?.displayName || file.name);
  const segments = displayName.split("/");
  segments.pop();
  return segments.map(normalizeUploadName).join("/");
}

function incomingUploadIdentity(file, destinations) {
  return [incomingUploadRelativeFolder(file, destinations), uploadFileIdentity(file.name, file.size)].join("\u0000");
}

function findIncomingUploadConflictGroups(files, destinations = null) {
  const groups = new Map();
  for (const file of files) {
    const identity = incomingUploadIdentity(file, destinations);
    if (!groups.has(identity)) groups.set(identity, []);
    groups.get(identity).push(file);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}

function invalidateStoredConflicts() {
  state.conflictScanGeneration += 1;
  state.conflictScanRunning = false;
  state.conflictScanCompleted = false;
  state.conflictScanScheduled = false;
  state.conflictGroups = [];
  state.conflictFileGroups = new Map();
  state.conflictFolders = new Map();
  state.conflictTopFolders = [];
  syncVisibleConflictBadges();
}

function scheduleStoredConflictScan(force = false) {
  if (force) invalidateStoredConflicts();
  if (!state.session || state.view !== "all" || state.conflictScanRunning || state.conflictScanCompleted || state.conflictScanScheduled) return;
  if (!state.files.some((file) => Number(file.sizeBytes || 0) > 0)) return;
  if (state.session.role === "admin" && !state.crypto.adminPrivateKey) return;
  if (state.session.role === "subadmin" && state.crypto.folderKeys.size === 0) return;
  state.conflictScanScheduled = true;
  const run = () => {
    state.conflictScanScheduled = false;
    scanStoredConflicts().catch((error) => console.warn("Stored conflict scan was deferred.", error));
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 2500 });
  else window.setTimeout(run, 350);
}

async function loadStoredConflictCandidates() {
  return loadUploadConflictCandidates(state.files.map((file) => Number(file.sizeBytes || 0)));
}

async function loadConflictOverviewCandidates() {
  const candidates = [];
  const folders = new Map();
  let offset = 0;
  do {
    const data = await api(`/conflicts?offset=${offset}`);
    candidates.push(...(data.candidates || []));
    for (const folder of data.folders || []) {
      folders.set(Number(folder.id), { ...folder, id: Number(folder.id), parentId: Number(folder.parentId) || null });
    }
    offset = Number.isInteger(data.nextOffset) ? data.nextOffset : -1;
  } while (offset >= 0);
  return { candidates, folders };
}

function conflictTimestampIdentity(file) {
  const originalTimestamp = Number(file.lastModified || 0);
  if (Number.isFinite(originalTimestamp) && originalTimestamp > 0) return `original:${Math.round(originalTimestamp)}`;
  const storedTimestamp = Date.parse(String(file.updatedAt || file.createdAt || "").replace(" ", "T") + "Z");
  return Number.isFinite(storedTimestamp) ? `stored:${Math.floor(storedTimestamp / 1000)}` : "";
}

function conflictSizesAreNear(left, right) {
  const a = Number(left || 0);
  const b = Number(right || 0);
  if (!a || !b) return false;
  const tolerance = Math.min(2 * 1024 * 1024, Math.max(64 * 1024, Math.ceil(Math.max(a, b) * 0.005)));
  return Math.abs(a - b) <= tolerance;
}

function conflictPairReasons(left, right) {
  const sameName = normalizeUploadName(left.name) === normalizeUploadName(right.name);
  const exactSize = Number(left.sizeBytes || 0) === Number(right.sizeBytes || 0) && Number(left.sizeBytes || 0) > 0;
  const nearSize = conflictSizesAreNear(left.sizeBytes, right.sizeBytes);
  const leftTimestamp = conflictTimestampIdentity(left);
  const sameTimestamp = Boolean(leftTimestamp && leftTimestamp === conflictTimestampIdentity(right));
  if (!(nearSize && (sameName || sameTimestamp))) return [];
  const reasons = [];
  if (sameName) reasons.push("同じ名前");
  if (exactSize) reasons.push("同じ容量");
  else if (nearSize) reasons.push("容量が近い");
  if (sameTimestamp) reasons.push("更新日時が同じ");
  return reasons;
}

function buildConflictGroups(files, folders, options = {}) {
  const visibleIdentities = options.visibleIdentities || null;
  const groups = [];
  const byTopFolder = new Map();
  for (const file of files) {
    const topFolderId = Number(file.topFolderId || 0);
    if (!topFolderId) continue;
    if (!byTopFolder.has(topFolderId)) byTopFolder.set(topFolderId, []);
    byTopFolder.get(topFolderId).push(file);
  }

  for (const [topFolderId, scopedFiles] of byTopFolder) {
    const parent = new Map(scopedFiles.map((file) => [Number(file.id), Number(file.id)]));
    const rank = new Map(scopedFiles.map((file) => [Number(file.id), 0]));
    const pairReasons = new Map();
    const find = (id) => {
      let root = parent.get(id);
      while (root !== parent.get(root)) root = parent.get(root);
      let current = id;
      while (current !== root) {
        const next = parent.get(current);
        parent.set(current, root);
        current = next;
      }
      return root;
    };
    const union = (leftId, rightId) => {
      let leftRoot = find(leftId);
      let rightRoot = find(rightId);
      if (leftRoot === rightRoot) return;
      if ((rank.get(leftRoot) || 0) < (rank.get(rightRoot) || 0)) [leftRoot, rightRoot] = [rightRoot, leftRoot];
      parent.set(rightRoot, leftRoot);
      if ((rank.get(leftRoot) || 0) === (rank.get(rightRoot) || 0)) rank.set(leftRoot, (rank.get(leftRoot) || 0) + 1);
    };
    const inspectNameIndex = (values) => {
      for (const originalFiles of values.values()) {
        const indexedFiles = [...originalFiles].sort((left, right) => Number(left.sizeBytes || 0) - Number(right.sizeBytes || 0));
        for (let leftIndex = 0; leftIndex < indexedFiles.length; leftIndex += 1) {
          for (let rightIndex = leftIndex + 1; rightIndex < indexedFiles.length; rightIndex += 1) {
            const left = indexedFiles[leftIndex];
            const right = indexedFiles[rightIndex];
            if (Number(right.sizeBytes || 0) - Number(left.sizeBytes || 0) > 2 * 1024 * 1024) break;
            const pairKey = [Math.min(left.id, right.id), Math.max(left.id, right.id)].join(":");
            if (pairReasons.has(pairKey)) continue;
            const reasons = conflictPairReasons(left, right);
            if (!reasons.length) continue;
            pairReasons.set(pairKey, reasons);
            union(Number(left.id), Number(right.id));
          }
        }
      }
    };
    const inspectExactSizeTimestampIndex = (values) => {
      for (const indexedFiles of values.values()) {
        if (indexedFiles.length < 2) continue;
        const left = indexedFiles[0];
        for (let index = 1; index < indexedFiles.length; index += 1) {
          const right = indexedFiles[index];
          const pairKey = [Math.min(left.id, right.id), Math.max(left.id, right.id)].join(":");
          const reasons = conflictPairReasons(left, right);
          if (!reasons.length) continue;
          pairReasons.set(pairKey, reasons);
          union(Number(left.id), Number(right.id));
        }
      }
    };
    const nameIndex = new Map();
    const sizeTimestampIndex = new Map();
    for (const file of scopedFiles) {
      const timestampIdentity = conflictTimestampIdentity(file);
      const indexValues = [
        [nameIndex, normalizeUploadName(file.name)],
        [sizeTimestampIndex, timestampIdentity ? `${Number(file.sizeBytes || 0)}\u0000${timestampIdentity}` : ""]
      ];
      for (const [index, key] of indexValues) {
        if (!key || key === "0") continue;
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(file);
      }
    }
    inspectNameIndex(nameIndex);
    inspectExactSizeTimestampIndex(sizeTimestampIndex);

    const components = new Map();
    for (const file of scopedFiles) {
      const root = find(Number(file.id));
      if (!components.has(root)) components.set(root, []);
      components.get(root).push(file);
    }
    const componentReasons = new Map();
    for (const [pairKey, values] of pairReasons) {
      const [leftId] = pairKey.split(":").map(Number);
      const root = find(leftId);
      if (!componentReasons.has(root)) componentReasons.set(root, new Set());
      values.forEach((reason) => componentReasons.get(root).add(reason));
    }
    const topFolderName = folders.get(topFolderId)?.name || "フォルダ";
    for (const [root, component] of components) {
      if (component.length < 2) continue;
      if (visibleIdentities && !component.some((file) => visibleIdentities.has(uploadFileIdentity(file.name, file.sizeBytes)))) continue;
      const reasons = componentReasons.get(root) || new Set();
      const normalizedNames = new Set(component.map((file) => normalizeUploadName(file.name)));
      const displayName = normalizedNames.size === 1 ? component[0].name : "更新日時・容量が一致する候補";
      groups.push({
        id: `conflict-${topFolderId}-${component.map((file) => Number(file.id)).sort((a, b) => a - b).join("-")}`,
        name: displayName,
        topFolderId,
        topFolderName,
        sizeBytes: Number(component[0].sizeBytes || 0),
        reasons: [...reasons],
        files: component.sort((left, right) => left.name.localeCompare(right.name, "ja", { numeric: true, sensitivity: "base" }))
      });
    }
  }
  return groups.sort((left, right) => left.topFolderName.localeCompare(right.topFolderName, "ja", { numeric: true, sensitivity: "base" }) || left.name.localeCompare(right.name, "ja", { numeric: true, sensitivity: "base" }));
}

async function loadConflictOverview() {
  const generation = state.conflictScanGeneration;
  try {
    const { candidates, folders } = await loadConflictOverviewCandidates();
    if (generation !== state.conflictScanGeneration || state.view !== "conflicts") return;
    await unlockConflictFolderKeys(folders);
    const hydrated = await hydrateFileRecords(candidates, { preserveOrder: true });
    if (generation !== state.conflictScanGeneration || state.view !== "conflicts") return;
    for (const file of hydrated) {
      file.folderPath = conflictFolderPath(file.folderId, folders);
      file.folderName = folders.get(Number(file.folderId))?.name || "フォルダ";
    }
    state.conflictFolders = folders;
    state.conflictGroups = buildConflictGroups(hydrated.filter((file) => Number(file.cryptoVersion) !== 1 || file.fileKey), folders);
    state.conflictFileGroups = new Map(state.conflictGroups.flatMap((group) => group.files.map((file) => [Number(file.id), group.id])));
    state.conflictTopFolders = [...new Map(state.conflictGroups.map((group) => [group.topFolderId, { id: group.topFolderId, name: group.topFolderName }])).values()];
    state.conflictScanCompleted = true;
  } finally {
    if (generation === state.conflictScanGeneration) state.conflictScanRunning = false;
  }
}

function conflictReasonText(group) {
  return group.reasons?.length ? group.reasons.join("・") : "競合の疑いあり";
}

function conflictGroupButton(group) {
  const button = document.createElement("button");
  button.className = "conflict-group-button";
  button.type = "button";
  button.innerHTML = `<span><strong>${escapeHtml(group.name)}</strong><small>判定：${escapeHtml(conflictReasonText(group))}</small></span><span class="conflict-group-count">${group.files.length.toLocaleString("ja-JP")}件</span>`;
  button.addEventListener("click", () => openConflictGroup(group.id));
  return button;
}

const CONFLICT_CATEGORY_ORDER = ["audio", "video", "other"];

function conflictFileCategory(file) {
  const kind = detectClientKind(String(file?.mimeType || ""), String(file?.name || ""));
  if (kind === "audio") return "audio";
  if (kind === "video") return "video";
  return "other";
}

function conflictGroupCategory(group) {
  const categories = new Set((group?.files || []).map(conflictFileCategory));
  return categories.size === 1 ? [...categories][0] : "other";
}

function conflictCategoryDetails(category) {
  return ({
    audio: { label: "音楽", symbol: kindSymbol("audio") },
    video: { label: "動画", symbol: kindSymbol("video") },
    other: { label: "その他", symbol: kindSymbol("other") }
  })[category] || { label: "その他", symbol: kindSymbol("other") };
}

function conflictCategoryEntries(groups) {
  return CONFLICT_CATEGORY_ORDER.map((category) => ({
    category,
    details: conflictCategoryDetails(category),
    groups: groups.filter((group) => conflictGroupCategory(group) === category)
  })).filter((entry) => entry.groups.length);
}

function appendConflictCategoryList(container, groups, headingTag = "h3") {
  for (const entry of conflictCategoryEntries(groups)) {
    const heading = document.createElement(headingTag);
    heading.className = "conflict-category-heading";
    heading.innerHTML = `<span aria-hidden="true">${entry.details.symbol}</span><strong>${entry.details.label}</strong><small>${entry.groups.length.toLocaleString("ja-JP")}組</small>`;
    container.append(heading);
    entry.groups.forEach((group) => container.append(conflictGroupButton(group)));
  }
}

function renderConflictOverview(grid) {
  const guidance = document.createElement("p");
  guidance.className = "conflict-overview-guidance";
  guidance.innerHTML = '<svg class="ui-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m12 3 10 18H2zM12 9v5M12 17h.01"/></svg><span>競合ではないファイルが表示された場合は、T-Cloud管理者へお知らせください。</span>';
  grid.append(guidance);
  if (state.conflictScanRunning) {
    const loading = document.createElement("section");
    loading.className = "conflict-overview-loading";
    loading.innerHTML = "<strong>競合候補を確認しています</strong><span>トップフォルダごとに、配下のファイルを確認しています。</span>";
    grid.append(loading);
    return;
  }
  for (const topFolder of state.conflictTopFolders) {
    const groups = state.conflictGroups.filter((group) => Number(group.topFolderId) === Number(topFolder.id));
    const section = document.createElement("section");
    section.className = "conflict-overview-section";
    const heading = document.createElement("div");
    heading.className = "conflict-overview-heading";
    heading.innerHTML = `<svg class="ui-icon" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m12 3 10 18H2zM12 9v5M12 17h.01"/></svg><div><h2>${escapeHtml(topFolder.name)}</h2><p>競合データ ${groups.length.toLocaleString("ja-JP")}組</p></div>`;
    const list = document.createElement("div");
    list.className = "conflict-overview-list";
    appendConflictCategoryList(list, groups);
    section.append(heading, list);
    grid.append(section);
  }
}

async function scanStoredConflicts() {
  if (state.conflictScanRunning || state.conflictScanCompleted) return;
  const generation = state.conflictScanGeneration;
  const visibleIdentities = new Set(state.files.map((file) => uploadFileIdentity(file.name, file.sizeBytes)));
  state.conflictScanRunning = true;
  try {
    const { candidates, folders } = await loadStoredConflictCandidates();
    if (generation !== state.conflictScanGeneration) return;
    await unlockConflictFolderKeys(folders);
    const hydrated = await hydrateFileRecords(candidates, { preserveOrder: true });
    if (generation !== state.conflictScanGeneration) return;
    const grouped = new Map();
    for (const file of hydrated) {
      if (Number(file.cryptoVersion) === 1 && !file.fileKey) continue;
      file.folderPath = conflictFolderPath(file.folderId, folders);
      file.folderName = folders.get(Number(file.folderId))?.name || "フォルダ";
      const identity = uploadFileIdentity(file.name, file.sizeBytes);
      if (!grouped.has(identity)) grouped.set(identity, []);
      grouped.get(identity).push(file);
    }
    const groups = [...grouped.values()]
      .filter((files) => files.length > 1 && visibleIdentities.has(uploadFileIdentity(files[0].name, files[0].sizeBytes)))
      .sort((left, right) => left[0].name.localeCompare(right[0].name, "ja", { numeric: true, sensitivity: "base" }))
      .map((files, index) => ({
        id: `conflict-${index + 1}`,
        name: files[0].name,
        sizeBytes: Number(files[0].sizeBytes || 0),
        files
      }));
    state.conflictGroups = groups;
    state.conflictFileGroups = new Map(groups.flatMap((group) => group.files.map((file) => [Number(file.id), group.id])));
    state.conflictFolders = folders;
    state.conflictScanCompleted = true;
    syncVisibleConflictBadges();
  } finally {
    if (generation === state.conflictScanGeneration) state.conflictScanRunning = false;
  }
}

function openConflictGroupList() {
  if (state.conflictScanRunning) return;
  if (!state.conflictGroups.length) {
    setNotice("競合候補は見つかりませんでした。");
    return;
  }
  renderConflictGroupList();
  const dialog = $("#conflict-dialog");
  if (!dialog.open) dialog.showModal();
}

function renderConflictGroupList() {
  $("#conflict-dialog-title").textContent = "競合グループ";
  $("#conflict-dialog-summary").textContent = "トップフォルダの境界を越えず、グループ単位で比較します。";
  $("#conflict-groups-back").hidden = true;
  $("#conflict-file-list").hidden = true;
  const list = $("#conflict-group-list");
  list.hidden = false;
  list.innerHTML = "";
  const topFolderIds = [...new Set(state.conflictGroups.map((group) => Number(group.topFolderId || 0)))];
  for (const topFolderId of topFolderIds) {
    const groups = state.conflictGroups.filter((group) => Number(group.topFolderId || 0) === topFolderId);
    if (groups[0]?.topFolderName) {
      const heading = document.createElement("h3");
      heading.className = "conflict-dialog-folder-heading";
      heading.textContent = groups[0].topFolderName;
      list.append(heading);
    }
    appendConflictCategoryList(list, groups, "h4");
  }
}

function openConflictGroup(groupId) {
  const group = state.conflictGroups.find((item) => item.id === groupId);
  if (!group) {
    setNotice("競合グループを再確認しています。", true);
    scheduleStoredConflictScan(true);
    return;
  }
  $("#conflict-dialog-title").textContent = group.name;
  $("#conflict-dialog-summary").textContent = `${group.topFolderName ? `${group.topFolderName}・` : ""}${conflictReasonText(group)}・${group.files.length.toLocaleString("ja-JP")}件の候補です。`;
  $("#conflict-groups-back").hidden = false;
  $("#conflict-group-list").hidden = true;
  const list = $("#conflict-file-list");
  list.hidden = false;
  list.innerHTML = "";
  for (const file of group.files) list.append(conflictFileRow(file));
  const dialog = $("#conflict-dialog");
  if (!dialog.open) dialog.showModal();
}

function canTrashConflictFile(file) {
  if (state.session?.canDelete) return true;
  return Boolean(state.session?.canTrashUnlockedFiles
    && file?.fileKey
    && state.crypto.folderKeys.has(Number(file.folderId)));
}

function conflictFileRow(file) {
  const row = document.createElement("article");
  row.className = "conflict-file-row";
  const copy = document.createElement("div");
  copy.className = "conflict-file-copy";
  copy.innerHTML = `<strong>${escapeHtml(file.name)}</strong><span>${escapeHtml(file.folderPath)}</span><small>${formatBytes(file.sizeBytes)}・更新 ${formatDate(file.updatedAt || file.createdAt)}</small>`;
  const actions = document.createElement("div");
  actions.className = "conflict-file-actions";
  const openButton = document.createElement("button");
  openButton.className = "secondary-button";
  openButton.type = "button";
  openButton.textContent = "場所を開く";
  openButton.addEventListener("click", () => openConflictFileLocation(file));
  actions.append(openButton);
  if (canRenameFile(file)) {
    const renameButton = document.createElement("button");
    renameButton.className = "secondary-button";
    renameButton.type = "button";
    renameButton.textContent = "名前変更";
    renameButton.addEventListener("click", () => editConflictFile(file));
    actions.append(renameButton);
  }
  if (canTrashConflictFile(file)) {
    const deleteButton = document.createElement("button");
    deleteButton.className = "danger-button";
    deleteButton.type = "button";
    deleteButton.textContent = "削除";
    deleteButton.addEventListener("click", () => deleteConflictFile(file));
    actions.append(deleteButton);
  }
  row.append(copy, actions);
  return row;
}

async function openConflictFileLocation(file) {
  $("#conflict-dialog").close();
  await navigateToFolder(Number(file.folderId), file.folderName || "ファイル");
  requestAnimationFrame(() => {
    const card = $(`.file-card[data-file-id="${Number(file.id)}"]`);
    card?.scrollIntoView({ behavior: "smooth", block: "center" });
    card?.classList.add("conflict-focus");
    window.setTimeout(() => card?.classList.remove("conflict-focus"), 1800);
  });
}

function editConflictFile(file) {
  $("#conflict-dialog").close();
  state.selected = file;
  openEditDialog();
}

async function deleteConflictFile(file) {
  if (!canTrashConflictFile(file)) return;
  const message = state.session?.canDelete ? `「${file.name}」をゴミ箱へ移動しますか？` : "本当に削除しますか？";
  const confirmed = state.session?.canDelete ? confirm(message) : await confirmSubadminDeletion(message);
  if (!confirmed) return;
  try {
    await api(`/files/${file.id}`, { method: "DELETE", body: "{}" });
    $("#conflict-dialog").close();
    invalidateStoredConflicts();
    setNotice(state.session?.canDelete ? "ゴミ箱へ移動しました。競合を再確認します。" : "削除しました。競合を再確認します。");
    const reloads = [loadItems()];
    if (state.session?.role === "admin") reloads.push(loadUsage());
    await Promise.all(reloads);
  } catch (error) { setNotice(error.message, true); }
}

async function excludeExistingUploadFiles(files, destinations) {
  const skipped = [];
  const skippedSet = new Set();
  for (const group of findIncomingUploadConflictGroups(files, destinations)) {
    for (const file of group) {
      skippedSet.add(file);
      skipped.push({
        file,
        displayName: destinations?.get(file)?.displayName || file.name,
        reason: "今回選択したデータ内に同名・同容量のファイルがあります。",
        duplicateCount: group.length,
        kind: "selection"
      });
    }
  }

  const remaining = files.filter((file) => !skippedSet.has(file));
  if (remaining.length) {
    getUploadView().checkingStoredFiles();
    const filesByDestination = new Map();
    for (const file of remaining) {
      const folderId = Number(destinations?.get(file)?.folderId ?? state.folderId);
      if (!Number.isSafeInteger(folderId) || folderId <= 0) continue;
      if (!filesByDestination.has(folderId)) filesByDestination.set(folderId, []);
      filesByDestination.get(folderId).push(file);
    }
    for (const [folderId, destinationFiles] of filesByDestination) {
      const { candidates, folders } = await loadUploadConflictCandidates(destinationFiles.map((file) => file.size), folderId);
      const existingConflicts = await decryptExistingUploadConflicts(candidates, folders);
      for (const file of destinationFiles) {
        const locations = [...(existingConflicts.get(uploadFileIdentity(file.name, file.size)) || [])];
        if (!locations.length) continue;
        skippedSet.add(file);
        skipped.push({
          file,
          displayName: destinations?.get(file)?.displayName || file.name,
          reason: "同じ保存先に、同名・同容量の保存済みデータがあります。",
          existingLocations: locations,
          kind: "existing"
        });
      }
    }
  }
  return { files: files.filter((file) => !skippedSet.has(file)), skipped };
}

function showUploadPlanSummary(newFolderCount, uploadFileCount, reusedFolderCount, skippedFileCount, zeroByteCount = 0) {
  getUploadView().planSummary(newFolderCount, uploadFileCount, reusedFolderCount, skippedFileCount, zeroByteCount);
}

async function uploadFiles(files, destinations = null, options = {}) {
  const precheckedSkipped = Array.isArray(options.precheckedSkipped) ? options.precheckedSkipped : [];
  if ((!files.length && !precheckedSkipped.length) || !state.session.canUpload) return;
  if (state.uploading) {
    setNotice("アップロードが完了してから、次のファイルを追加してください。", true);
    return;
  }
  if (!state.crypto.fileEncryptionReady) {
    setNotice("暗号化の初期設定を完了してください。", true);
    return;
  }
  const view = prepareUploadView();
  if (!view) return;
  if (state.session?.webTransferV2) {
    uploadVideoDetailsController?.abort();
    for (const controller of state.thumbnailBackfillControllers) controller.abort();
  }
  const requestedTotal = files.length;
  const safetyConfirmed = options.safetyConfirmed === true;
  const skippedFiles = files
    .filter((file) => Number(file.size) === 0)
    .map((file) => ({
      file,
      displayName: destinations?.get(file)?.displayName || file.name,
      error: new Error("空ファイル（0バイト）のため、アップロード対象外です。")
    }));
  files = files.filter((file) => Number(file.size) > 0);
  $("#file-input").value = "";
  state.uploading = true;
  state.uploadAbort = new AbortController();
  uploadMessageSignal = state.uploadAbort.signal;
  const fixedFolderId = state.folderId ? Number(state.folderId) : null;
  const fixedFolderKey = fixedFolderId ? state.crypto.folderKeys.get(fixedFolderId) : null;
  let duplicateSkipped = [...precheckedSkipped];
  let tracker = { stop() {} };
  let completed = 0;
  let cancelled = false;
  try {
    state.pendingSafetyUpload = null;
    syncAvailableActions();
    view.beginFiles(files.length, files.reduce((sum, file) => sum + file.size, 0), options.skipExisting !== false, uploadConflictDisplayRecords(precheckedSkipped));
    await syncTransferWakeLock();
    if (options.skipExisting !== false && files.length) {
      view.checkingConflicts();
      const differential = await excludeExistingUploadFiles(files, destinations);
      files = differential.files;
      duplicateSkipped = [...precheckedSkipped, ...differential.skipped];
      renderUploadConflicts(duplicateSkipped);
    }
    const total = files.length;
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    const connectionLimit = getUploadConnectionLimit();
    const fileLimit = Math.min(getUploadFileLimit(), total);
    const partLimiter = createUploadLimiter(connectionLimit);
    if (state.session?.webTransferV2) partLimiter.multipart = createPackedUploadProfile(connectionLimit);
    tracker = createUploadTracker(files, totalBytes);
    view.preparedFiles(total, totalBytes);
    showUploadPlanSummary(options.newFolderCount, total, options.reusedFolderCount, duplicateSkipped.length, skippedFiles.length);
    let nextFileIndex = 0;
    const deferred = [];
    const thumbnailWarnings = [];
    const fileWorker = async () => {
      while (true) {
        if (state.uploadAbort.signal.aborted) {
          return;
        }
        const index = nextFileIndex++;
        if (index >= files.length) return;
        const file = files[index];
        const destination = destinations?.get(file);
        const destinationFolderId = destination?.folderId ?? fixedFolderId;
        const destinationFolderKey = destination?.folderKey ?? fixedFolderKey;
        try {
          const uploaded = await uploadOne(file, index + 1, total, destinationFolderId, destinationFolderKey, state.uploadAbort.signal, partLimiter, tracker, safetyConfirmed);
          if (uploaded?.thumbnailPending) thumbnailWarnings.push(file.name);
          completed++;
          tracker.finish(file, completed);
        } catch (error) {
          if (error.name === "AbortError") return;
          tracker.defer(file);
          deferred.push({
            error,
            file,
            index,
            destinationFolderId,
            destinationFolderKey,
            displayName: destination?.displayName || file.name
          });
        }
      }
    };
    await Promise.allSettled(Array.from({ length: fileLimit }, fileWorker));
    if (state.uploadAbort.signal.aborted) {
      cancelled = true;
      view.stopped(completed, total);
      setNotice(`アップロードを停止しました。完了済みの${completed}件は保存されています。`);
    }
    let finalFailures = [];
    if (!cancelled && deferred.length) {
      view.retrying();
      for (const item of deferred.sort((a, b) => a.index - b.index)) {
        if (state.uploadAbort.signal.aborted) {
          cancelled = true;
          break;
        }
        const { file, index, destinationFolderId, destinationFolderKey } = item;
        if (isSafetyConfirmationError(item.error) || item.error.transferDoNotRetry) {
          finalFailures.push({ file, error: item.error, destinationFolderId, destinationFolderKey, displayName: item.displayName });
          continue;
        }
        try {
          const uploaded = await uploadOne(file, index + 1, total, destinationFolderId, destinationFolderKey, state.uploadAbort.signal, partLimiter, tracker, safetyConfirmed);
          if (uploaded?.thumbnailPending) thumbnailWarnings.push(file.name);
          completed++;
          tracker.finish(file, completed);
        } catch (error) {
          if (error.name === "AbortError") {
            cancelled = true;
            break;
          }
          tracker.defer(file);
          finalFailures.push({ file, error, destinationFolderId, destinationFolderKey, displayName: item.displayName });
        }
      }
    }
    if (cancelled) {
      view.stopped(completed, total);
      setNotice(`アップロードを停止しました。完了済みの${completed}件は保存されています。`);
    } else if (finalFailures.length) {
      const unavailable = [...finalFailures, ...skippedFiles];
      const safetyFailures = finalFailures.filter((item) => isSafetyConfirmationError(item.error));
      if (safetyFailures.length) {
        const retryDestinations = new Map();
        for (const item of safetyFailures) retryDestinations.set(item.file, {
          folderId: item.destinationFolderId,
          folderKey: item.destinationFolderKey,
          displayName: item.displayName
        });
        state.pendingSafetyUpload = { files: safetyFailures.map((item) => item.file), destinations: retryDestinations };
        view.showSafety(true);
      }
      view.filesFailed(completed, requestedTotal, duplicateSkipped.length, unavailable.length, Boolean(safetyFailures.length));
      renderUploadFailures(unavailable);
      setNotice(`${completed}件を保存しました。保存できなかったデータを一覧に表示しています。`, true);
    } else if (skippedFiles.length) {
      view.filesExcluded(completed, requestedTotal, duplicateSkipped.length, skippedFiles.length);
      renderUploadFailures(skippedFiles);
      setNotice(completed
        ? `${completed}件を保存しました。空ファイルは理由とともに一覧へ表示しています。`
        : "空ファイルは保存せず、理由を一覧へ表示しています。", true);
    } else if (duplicateSkipped.length) {
      view.conflictsComplete(completed, duplicateSkipped.length);
      setNotice(completed
        ? `${completed}件を追加し、競合候補の${duplicateSkipped.length}件は保留しました。`
        : `競合候補の${duplicateSkipped.length}件は保存せず保留しました。`);
    } else {
      view.filesComplete();
      await new Promise((resolve) => setTimeout(resolve, 900));
      view.hide();
    }
    if (!cancelled && thumbnailWarnings.length) {
      view.thumbnailWarnings(thumbnailWarnings.length, !finalFailures.length && !skippedFiles.length);
    }
  } catch (error) {
    view.startFailure(error.message, options.skipExisting !== false);
    setNotice(error.message, true);
  } finally {
    tracker.stop();
    state.uploading = false;
    state.uploadAbort = null;
    view.finishFiles();
    syncUploadMessageActions();
    syncAvailableActions();
    await syncTransferWakeLock();
  }
  if (completed) invalidateStoredConflicts();
  try { await Promise.all([loadItems(), loadUsage()]); }
  finally { void drainUploadVideoDetails(); }
}

async function uploadOne(file, index, total, destinationFolderId, destinationFolderKey, signal, partLimiter, tracker, safetyConfirmed = false) {
  throwIfUploadCancelled(signal);
  tracker.start(file, index, total);
  tracker.phase(file, "安全性確認中…");
  if (!safetyConfirmed && isBlockedClientFile(file)) throw safetyConfirmationError("安全上、このファイル形式は保存できません。");
  if (!globalThis.TCloudSafety) throw new Error("安全性確認機能を読み込めません。ページを再読み込みしてください。");
  const inspection = safetyConfirmed ? null : await TCloudSafety.inspect(file);
  throwIfUploadCancelled(signal);
  const folderId = Number(destinationFolderId);
  const folderKey = destinationFolderKey || state.crypto.folderKeys.get(folderId);
  if (!folderKey) throw new Error("フォルダの暗号化鍵を解除してください。");
  const mediaKind = detectClientKind(file.type || "application/octet-stream", file.name);
  const detectedFormat = mediaKind === "video" ? await TCloudMediaFormat.detectBlob(file) : null;
  const containerType = TCloudMediaFormat.normalizeContainer(detectedFormat?.container);
  const fastDisplay = createFastDisplayMetadata(file, mediaKind, inspection);
  let thumbnailDuration = null;
  let deferVideo = mediaKind === "video" && state.session?.webTransferV2;
  let thumbnailPromise = deferVideo ? null : makeThumbnail(file, signal, value => { thumbnailDuration = value; }, containerType);
  let durationPromise = deferVideo ? null : (mediaKind === "video" ? thumbnailPromise.then(() => thumbnailDuration) : readLocalMediaDuration(file, mediaKind, containerType));
  tracker.phase(file, "暗号化準備中…");
  const encrypted = await TRoomCrypto.createFilePackage(file, folderKey, mediaKind);
  if (containerType) {
    Object.assign(encrypted.payload, await TRoomCrypto.encryptFileMetadata(
      fileMetadataForStorage(file, mediaKind, null, file.name, containerType),
      encrypted.fileKey
    ));
  }
  throwIfUploadCancelled(signal);
  const session = state.session;
  let init = null;
  let uploadCompleted = false;
  let packedCommitStarted = false;
  let packedHeaders = null;
  try {
    let confirmation = canUploadSingleWebObject(file, session)
      ? await uploadSingleWebObject(file, encrypted, folderId, fastDisplay, signal, partLimiter, tracker)
      : null;
    if (!confirmation) {
      if (deferVideo && !session.webTransferV2) {
        deferVideo = false;
        thumbnailPromise = makeThumbnail(file, signal, value => { thumbnailDuration = value; }, containerType);
        durationPromise = thumbnailPromise.then(() => thumbnailDuration);
      }
      tracker.phase(file, "Cloudflareへ送信準備中…");
      const profile = session?.webTransferV2 ? partLimiter.multipart : null;
      const packedMultipart = profile ? {
        operation: crypto.randomUUID(),
        frames: TCloudTransfer.multipartFrames(encrypted.payload, profile.targetBytes, connectionLimitForFile(partLimiter.limit, total))
      } : undefined;
      init = await api("/uploads", {
        method: "POST",
        body: JSON.stringify({ ...encrypted.payload, folderId, fastDisplay, packedMultipart }),
        signal
      });
      if (init.multipartFrames) {
        packedHeaders = { "X-TCloud-Multipart": packedMultipart?.operation };
        if (init.multipartFrames !== packedMultipart?.frames || init.chunkSize !== encrypted.payload.chunkSizeBytes) {
          throw new Error("アップロードの分割設定が一致しません。");
        }
        const parts = await uploadPackedMultipart(file, encrypted, init, signal, partLimiter, total, tracker, packedHeaders);
        throwIfUploadCancelled(signal);
        tracker.phase(file, "Cloudflareで保存を確定中…");
        packedCommitStarted = true;
        confirmation = await confirmPackedMultipart(init.id, parts, encrypted.payload, packedHeaders, signal);
      } else {
        const chunkCount = Math.ceil(file.size / init.chunkSize);
        const parts = new Array(chunkCount);
        let nextPartNumber = 1;
        const uploadWorker = async () => {
          while (true) {
            throwIfUploadCancelled(signal);
            const partNumber = nextPartNumber++;
            if (partNumber > chunkCount) return;
            const offset = (partNumber - 1) * init.chunkSize;
            const end = Math.min(offset + init.chunkSize, file.size);
            parts[partNumber - 1] = await partLimiter(async () => {
              throwIfUploadCancelled(signal);
              const chunk = new Uint8Array(await file.slice(offset, end).arrayBuffer());
              const encryptedChunk = await TRoomCrypto.encryptFileChunk(encrypted.fileKey, chunk, partNumber - 1);
              chunk.fill(0);
              throwIfUploadCancelled(signal);
              const plainBytes = end - offset;
              return uploadPartWithRetry(`/uploads/${init.id}/parts/${partNumber}`, encryptedChunk, signal, {
                onProgress: (loaded, transmittedTotal, attempt) => {
                  const ratio = transmittedTotal > 0 ? Math.min(1, loaded / transmittedTotal) : 0;
                  tracker.partProgress(file, partNumber, attempt, Math.round(plainBytes * ratio), plainBytes);
                },
                onRetry: (nextAttempt, maxAttempts) => tracker.retry(file, partNumber, nextAttempt, maxAttempts)
              });
            });
            tracker.partProgress(file, partNumber, 0, end - offset, end - offset, true);
          }
        };
        await Promise.all(Array.from({ length: Math.min(connectionLimitForFile(partLimiter.limit, total), chunkCount) }, uploadWorker));
        throwIfUploadCancelled(signal);
        tracker.phase(file, "Cloudflareで保存を確定中…");
        confirmation = await api(`/uploads/${init.id}/complete`, { method: "POST", body: JSON.stringify({ parts }), signal });
      }
    }
    if (!confirmation?.verified) throw new Error("Cloudflare上の保存確認を完了できませんでした。");
    uploadCompleted = true;
    tracker.phase(file, "Cloudflareへの保存確認済み");
    if (signal?.aborted) return;
    const id = init?.id ?? confirmation.id;
    if (deferVideo) {
      uploadVideoDetailsQueue.push({ session, file, id, encrypted, fastDisplay, containerType, uploadSignal: signal });
      tracker.phase(file, "完了");
      return;
    }
    const thumbnailSaved = await saveUploadMediaDetails(id, file, mediaKind, containerType, encrypted, fastDisplay, durationPromise, thumbnailPromise, signal,
      () => tracker.phase(file, "サムネイル処理中…"));
    tracker.phase(file, "完了");
    return {thumbnailPending:mediaKind === "video" && !thumbnailSaved};
  } catch (error) {
    if (error.name === "AbortError" && uploadCompleted) return;
    if (init?.id && !uploadCompleted && !packedCommitStarted) {
      try { await api(`/uploads/${init.id}`, { method: "DELETE", body: "{}", headers: packedHeaders || undefined }); } catch {}
    }
    throw error;
  }
}

function createPackedUploadProfile(connectionLimit) {
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const restricted = connection?.saveData || ["slow-2g", "2g", "3g"].includes(connection?.effectiveType);
  const mobile = getUploadFileLimit() === 1;
  const targetMiB = restricted ? 8 : mobile ? (Number(navigator.deviceMemory) >= 4 && connectionLimit >= 3 ? 32 : 16) : (connectionLimit >= 4 ? 64 : 32);
  return { targetBytes: targetMiB * 1024 * 1024, buffers: createUploadLimiter(connectionLimit + 1) };
}

async function uploadPackedMultipart(file, encrypted, init, signal, partLimiter, total, tracker, headers) {
  const { chunkSizeBytes, chunkCount } = encrypted.payload;
  const framesPerPart = init.multipartFrames;
  const parts = new Array(Math.ceil(chunkCount / framesPerPart));
  const perFileLimit = connectionLimitForFile(partLimiter.limit, total);
  const fileRequests = createUploadLimiter(perFileLimit);
  const fail = new AbortController();
  const transferSignal = AbortSignal.any([signal, fail.signal]);
  let nextPart = 0, failure;
  async function sendPart(index) {
    throwIfUploadCancelled(transferSignal);
    const firstFrame = index * framesPerPart;
    const lastFrame = Math.min(firstFrame + framesPerPart, chunkCount);
    const chunks = [];
    for (let frame = firstFrame; frame < lastFrame; frame++) {
      throwIfUploadCancelled(transferSignal);
      const offset = frame * chunkSizeBytes;
      const plain = new Uint8Array(await file.slice(offset, offset + chunkSizeBytes).arrayBuffer());
      try { chunks.push(await TRoomCrypto.encryptFileChunk(encrypted.fileKey, plain, frame)); }
      finally { plain.fill(0); }
    }
    const body = new Blob(chunks, { type: "application/octet-stream" });
    chunks.length = 0;
    const plainBytes = Math.min(lastFrame * chunkSizeBytes, file.size) - firstFrame * chunkSizeBytes;
    const partNumber = index + 1;
    parts[index] = await fileRequests(() => partLimiter(() => {
      throwIfUploadCancelled(transferSignal);
      return uploadPartWithRetry(`/uploads/${init.id}/parts/${partNumber}`, body, transferSignal, {
        headers,
        attempts: 7,
        onProgress: (loaded, bytes, attempt) => {
          const ratio = Math.min(1, loaded / (bytes || body.size));
          tracker.partProgress(file, partNumber, attempt, Math.round(plainBytes * ratio), plainBytes);
        },
        onRetry: (attempt, maxAttempts) => tracker.retry(file, partNumber, attempt, maxAttempts)
      });
    }));
    tracker.partProgress(file, partNumber, 0, plainBytes, plainBytes, true);
  }
  const worker = async () => {
    try {
      while (nextPart < parts.length) {
        throwIfUploadCancelled(transferSignal);
        const index = nextPart++;
        await partLimiter.multipart.buffers(() => sendPart(index));
      }
    } catch (error) {
      failure ||= error;
      fail.abort();
    }
  };
  // One additional encrypted part can be prepared while sockets are occupied.
  await Promise.all(Array.from({ length: Math.min(perFileLimit + 1, parts.length) }, worker));
  if (failure) throw failure;
  return parts;
}

async function confirmPackedMultipart(id, parts, payload, headers, signal) {
  const path = `/uploads/${id}/complete`;
  for (let attempt = 0; attempt < 3; attempt++) {
    throwIfUploadCancelled(signal);
    try {
      const result = await api(path, { method: "POST", body: JSON.stringify({ parts }), headers,
        signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]) });
      if (result?.verified && result.storedBytes === payload.encryptedSizeBytes) return result;
    } catch (error) {
      throwIfUploadCancelled(signal);
      if (error.status === 404) {
        // During a full version rollback, the old Worker can already have
        // completed the upload without supporting the idempotent reply.
        const data = await api(`/files/${id}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }).catch(() => null);
        const record = data?.file;
        if (record?.encryptedSizeBytes === payload.encryptedSizeBytes && record.metadataIv === payload.metadataIv
          && record.encryptedMetadata === payload.encryptedMetadata) return { verified: true, id, storedBytes: record.encryptedSizeBytes };
      }
      if (error.status && ![404, 408, 429].includes(error.status) && error.status < 500) {
        error.transferDoNotRetry = true;
        throw error;
      }
    }
    if (attempt < 2) await uploadRetryDelay((attempt + 1) * 500, signal);
  }
  const unknown = new Error("保存結果を確認できませんでした。再送信する前に保存先の一覧を確認してください。");
  unknown.transferDoNotRetry = true;
  throw unknown;
}

async function saveUploadMediaDetails(id, file, mediaKind, containerType, encrypted, fastDisplay, durationPromise, thumbnailPromise, signal, onThumbnail) {
  try {
    const durationSeconds = normalizeDurationSeconds(await durationPromise);
    if (durationSeconds) {
      const expectedMetadata = fileMetadataPrecondition(encrypted.payload);
      const metadata = await TRoomCrypto.encryptFileMetadata(fileMetadataForStorage(file, mediaKind, durationSeconds, file.name, containerType), encrypted.fileKey);
      await api(`/files/${id}`, { method: "PATCH", body: JSON.stringify({ ...expectedMetadata, ...metadata, fastDisplay: fastDisplay ? { ...fastDisplay, durationSeconds } : null }), signal });
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    console.warn("Media duration metadata could not be saved", error);
  }
  onThumbnail?.();
  try {
    const thumbnail = await thumbnailPromise;
    if (thumbnail && !signal?.aborted) {
      const encryptedThumbnail = await TRoomCrypto.encryptThumbnail(thumbnail, encrypted.fileKey);
      if (!signal?.aborted) {
        await saveEncryptedUploadThumbnail(id, encryptedThumbnail, signal);
        return true;
      }
    }
  } catch (error) {
    if (error.name === "AbortError") return;
    console.warn("Thumbnail upload failed after the file was saved", error);
  }
  return false;
}

const uploadVideoDetailsQueue = [];
let uploadVideoDetailsController = null;
let uploadMessageSignal = null;

async function drainUploadVideoDetails() {
  if (uploadVideoDetailsController || state.uploading) return;
  while (uploadVideoDetailsQueue.length && !state.uploading) {
    const job = uploadVideoDetailsQueue.shift();
    if (job.session !== state.session) continue;
    const controller = uploadVideoDetailsController = new AbortController();
    const { signal } = controller;
    let duration = null;
    const thumbnail = makeThumbnail(job.file, signal, value => { duration = value; }, job.containerType);
    try {
      const saved = await saveUploadMediaDetails(job.id, job.file, "video", job.containerType, job.encrypted, job.fastDisplay,
        thumbnail.then(() => duration), thumbnail, signal);
      if (job.session === state.session && signal.aborted) uploadVideoDetailsQueue.unshift(job);
      else if (job.session === state.session && !saved && job.uploadSignal === uploadMessageSignal) {
        getUploadView().thumbnailWarnings(1, false);
        syncUploadMessageActions();
      }
    } finally {
      uploadVideoDetailsController = null;
    }
  }
}

function canUploadSingleWebObject(file, session) {
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  return session?.webTransferV2 && file.size <= WEB_SINGLE_UPLOAD_MAX_BYTES
    && !connection?.saveData && !["slow-2g", "2g", "3g"].includes(connection?.effectiveType);
}

async function uploadSingleWebObject(file, encrypted, folderId, fastDisplay, signal, partLimiter, tracker) {
  return partLimiter(async () => {
    const session = state.session;
    const start = performance.now();
    const chunks = [];
    const { chunkSizeBytes, chunkCount, encryptedSizeBytes } = encrypted.payload;
    for (let index = 0; index < chunkCount; index++) {
      throwIfUploadCancelled(signal);
      const offset = index * chunkSizeBytes;
      const plain = new Uint8Array(await file.slice(offset, offset + chunkSizeBytes).arrayBuffer());
      try { chunks.push(await TRoomCrypto.encryptFileChunk(encrypted.fileKey, plain, index)); }
      finally { plain.fill(0); }
    }
    performance.measure("tcloud-upload-encryption", { start, end: performance.now() });
    const body = new Blob(chunks, { type: "application/octet-stream" });
    if (body.size !== encryptedSizeBytes) throw new Error("暗号化ファイルの送信サイズが一致しません。");
    const payload = TRoomCrypto.toBase64Url(new TextEncoder().encode(JSON.stringify({ ...encrypted.payload, folderId, fastDisplay })));
    const path = "/uploads/web/" + crypto.randomUUID();
    for (let attempt = 1; attempt <= 2; attempt++) {
      throwIfUploadCancelled(signal);
      try {
        const saved = await uploadPartRequest(path, body, signal, (loaded, size) => {
          const sent = Math.round(file.size * Math.min(1, loaded / (size || body.size)));
          tracker.partProgress(file, 1, attempt, sent, file.size);
          if (loaded >= body.size) tracker.phase(file, "Cloudflareで保存を確定中…");
        }, { "X-TCloud-Upload": payload });
        if (saved?.verified && saved.storedBytes === encryptedSizeBytes) {
          tracker.partProgress(file, 1, 0, file.size, file.size, true);
          return saved;
        }
        throw new Error("保存を確認できませんでした。");
      } catch (error) {
        if (error.name === "AbortError" || signal?.aborted) throw error;
        if (error.status === 501 && attempt === 1) { session.webTransferV2 = false; return null; }
        if (attempt === 1 && [400, 401, 403, 404, 409, 413, 419, 423].includes(error.status)) {
          error.transferDoNotRetry = true;
          throw error;
        }
        const result = await api(path, { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) }).catch(() => null);
        if (result?.verified && result.storedBytes === encryptedSizeBytes) {
          tracker.partProgress(file, 1, 0, file.size, file.size, true);
          return result;
        }
        throwIfUploadCancelled(signal);
        if (attempt === 2 || error.status === 501) {
          const unknown = new Error("保存結果を確認できませんでした。再送信する前に保存先の一覧を確認してください。");
          unknown.transferDoNotRetry = true;
          throw unknown;
        }
        tracker.retry(file, 1, 2, 2);
        await uploadRetryDelay(500, signal);
      }
    }
  });
}

async function saveEncryptedUploadThumbnail(id, encryptedThumbnail, signal) {
  for (let attempt=0;;attempt++) {
    throwIfUploadCancelled(signal);
    try { return await api(`/files/${id}/thumbnail`, {method:"PUT",body:encryptedThumbnail,rawBody:true,signal}); }
    catch(error) {
      const transient=error instanceof TypeError || [408,429].includes(error.status) || error.status>=500;
      if (!transient || attempt>=2) throw error;
      await uploadRetryDelay([500,2000][attempt],signal);
    }
  }
}

function getUploadConnectionLimit() {
  const connection = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
  const mobile = matchMedia("(max-width: 760px)").matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  if (connection?.saveData || ["slow-2g", "2g"].includes(connection?.effectiveType)) return 1;
  if (connection?.effectiveType === "3g") return 2;
  const cpu = Number(navigator.hardwareConcurrency) || 4;
  const memory = Number(navigator.deviceMemory) || 4;
  if (mobile) return cpu >= 6 && memory >= 4 ? 3 : 2;
  if (cpu >= 8 && memory >= 8) return 6;
  if (cpu >= 4 && memory >= 4) return 4;
  return 2;
}

function getUploadFileLimit() {
  const mobile = matchMedia("(max-width: 760px)").matches || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  return mobile ? 1 : 2;
}

function connectionLimitForFile(limit, totalFiles) { return TCloudTransfer.connectionLimitForFile(limit, totalFiles); }

function createUploadLimiter(limit) { return TCloudTransfer.createLimiter(limit); }

function createUploadTracker(files, totalBytes) {
  const view = getUploadView();
  return TCloudTransfer.createTracker(files, totalBytes, {
    formatBytes, render: view.progress, completed: view.completed
  });
}

async function uploadPartWithRetry(path, body, signal, callbacks = {}) {
  const maxAttempts = 4;
  const attempts = callbacks.attempts || maxAttempts;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await uploadPartRequest(path, body, signal, (loaded, total) => callbacks.onProgress?.(loaded, total, attempt), callbacks.headers);
    } catch (error) {
      if (signal?.aborted || error.name === "AbortError") throw error;
      const retryable = !error.status || error.status === 408 || error.status === 429 || error.status >= 500;
      if (!retryable || attempt === attempts) throw error;
      callbacks.onRetry?.(attempt + 1, attempts);
      await uploadRetryDelay(Math.min(12000, 400 * (2 ** (attempt - 1))) + Math.random() * 250, signal);
    }
  }
}

function uploadPartRequest(path, body, signal, onProgress, headers = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("中止しました", "AbortError"));
      return;
    }
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    const expected = TCloudSession.check();
    const release = TCloudSession.track({ abort });
    const cleanup = () => { release(); signal?.removeEventListener("abort", abort); };
    request.open("PUT", `${API}${path}`, true);
    for (const [name, value] of TCloudSession.headers()) request.setRequestHeader(name, value);
    request.withCredentials = true;
    request.responseType = "json";
    request.setRequestHeader("Content-Type", "application/octet-stream");
    if (headers) {
      for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
      if (headers["X-TCloud-Upload"]) request.timeout = WEB_SINGLE_UPLOAD_TIMEOUT_MS;
    }
    request.upload.onprogress = (event) => onProgress?.(Number(event.loaded || 0), Number(event.total || body.byteLength || body.size || 0));
    request.onload = () => {
      cleanup();
      try {
        if (TCloudSession.check() !== expected || [401, 419].includes(request.status)) { TCloudSession.invalidate(); throw new Error("ログイン状態が変わりました。"); }
        if (request.status >= 200 && request.status < 300) TCloudSession.renew(request.getResponseHeader("X-TCloud-Session"), Number(request.getResponseHeader("X-TCloud-Session-Expires")));
      } catch (error) { reject(error); return; }
      const data = request.response && typeof request.response === "object" ? request.response : null;
      if (request.status >= 200 && request.status < 300) {
        resolve(data);
        return;
      }

      const error = new Error(data?.error || `通信に失敗しました（${request.status}）`);
      error.status = request.status;
      reject(error);
    };
    request.onerror = () => { cleanup(); reject(new Error("通信が切断されました。")); };
    request.ontimeout = () => { cleanup(); reject(new Error("転送の応答がありませんでした。")); };
    request.onabort = () => { cleanup(); reject(new DOMException("中止しました", "AbortError")); };
    signal?.addEventListener("abort", abort, { once: true });
    request.send(body);
  });
}

function formatTransferRate(bytesPerSecond) { return TCloudTransfer.formatRate(bytesPerSecond, formatBytes); }

function formatTransferDuration(seconds) { return TCloudTransfer.formatDuration(seconds); }

function uploadRetryDelay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("アップロードを停止しました", "AbortError"));
    }, { once: true });
  });
}

function cancelUploads() {
  if (!state.uploadAbort || state.uploadAbort.signal.aborted) return;
  getUploadView().stopping();
  state.uploadAbort.abort();
}

function createFastDisplayMetadata(file, mediaKind, inspection, durationSeconds = null) {
  const signature = String(inspection?.signature || "").toLowerCase();
  const allowed = {
    image: new Set(["jpeg", "png", "gif", "webp"]),
    audio: new Set(["wav", "ogg", "flac", "mpeg-audio"]),
    document: new Set(["pdf", "zip"])
  };
  if (mediaKind === "video" || !allowed[mediaKind]?.has(signature)) return null;
  const metadata = {
    name: file.name,
    mimeType: file.type || file.mimeType || "application/octet-stream",
    mediaKind,
    lastModified: Number(file.lastModified || 0),
    signature
  };
  const normalized = normalizeDurationSeconds(durationSeconds);
  if (normalized) metadata.durationSeconds = normalized;
  return metadata;
}

function syncUploadMessageActions() {
  getUploadView().syncActions(state.uploading || Boolean(state.activeFolderUploadOperationId));
}

function dismissUploadMessage() {
  if (state.uploading) return;
  uploadMessageSignal = null;
  state.pendingSafetyUpload = null;
  getUploadView().dismiss();
  setNotice("");
}

function cancelPendingSafetyUpload() {
  if (state.uploading) return;
  const count = state.pendingSafetyUpload?.files?.length || 0;
  state.pendingSafetyUpload = null;
  getUploadView().safetyCancelled(count);
  setNotice("確認対象のデータは保存していません。");
}

async function continuePendingSafetyUpload() {
  if (state.uploading || !state.pendingSafetyUpload?.files?.length) return;
  const pending = state.pendingSafetyUpload;
  state.pendingSafetyUpload = null;
  getUploadView().showSafety(false);
  await uploadFiles(pending.files, pending.destinations, { safetyConfirmed: true, skipExisting: false });
}

function safetyConfirmationError(message) {
  const error = new Error(message);
  error.code = "SAFETY_CONFIRM_REQUIRED";
  error.requiresConfirmation = true;
  return error;
}

function isSafetyConfirmationError(error) {
  return error?.code === "SAFETY_CONFIRM_REQUIRED" || error?.requiresConfirmation === true;
}

function throwIfUploadCancelled(signal) {
  if (signal?.aborted) throw new DOMException("アップロードを停止しました", "AbortError");
}

async function makeThumbnail(file, signal, onDuration, containerType = "") {
  const kind = detectClientKind(file.type || "application/octet-stream", file.name);
  if (kind === "video") return makeVideoThumbnail(file, signal, onDuration, containerType);
  if (kind !== "image") return null;
  try {
    const image = await createImageBitmap(file);
    const max = 640;
    const scale = Math.min(1, max / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    canvas.getContext("2d", { alpha: false }).drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    return await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", .78));
  } catch { return null; }
}

async function readLocalMediaDuration(file, mediaKind, containerType = "") {
  if (!["video", "audio"].includes(mediaKind)) return null;
  const url = URL.createObjectURL(file);
  const media = document.createElement(mediaKind === "audio" ? "audio" : "video");
  media.preload = "metadata";
  media.muted = true;
  const mpegType = mediaKind === "video" ? mpegContainerType({ name: file.name, containerType }) : "";
  let player = null;
  try {
    if (mpegType && globalThis.mpegts?.isSupported()) {
      player = mpegts.createPlayer({ type: mpegType, isLive: false, url, filesize: Number(file.size || 0) || undefined }, { enableWorker: false, lazyLoad: true, lazyLoadMaxDuration: 30, seekType: "range" });
      player.attachMediaElement(media);
      player.load();
    } else {
      media.src = url;
      media.load();
    }
    await waitForVideoEvent(media, "loadedmetadata", 20000);
    return normalizeDurationSeconds(media.duration);
  } catch {
    return null;
  } finally {
    try { player?.unload(); } catch {}
    try { player?.detachMediaElement(); } catch {}
    try { player?.destroy(); } catch {}
    media.removeAttribute("src");
    try { media.load(); } catch {}
    URL.revokeObjectURL(url);
  }
}

async function makeVideoThumbnail(file, signal, onDuration, containerType = "") {
  const url = URL.createObjectURL(file);
  try {
    return await captureVideoThumbnail(url, file, signal, onDuration, containerType);
  } finally {
    URL.revokeObjectURL(url);
  }
}

let videoThumbnailTail = Promise.resolve();
async function captureVideoThumbnail(url, file = {}, signal, onDuration, containerType = file.containerType) {
  // Share one background decoder across uploads and old-poster repair.
  const previous = videoThumbnailTail;
  let release;
  videoThumbnailTail = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    if (signal?.aborted) return null;
    let effectiveContainer = TCloudMediaFormat.normalizeContainer(containerType);
    const mpegType = mpegContainerType({ name: file.name, containerType: effectiveContainer });
    let thumbnail = mpegType && globalThis.mpegts?.isSupported()
      ? await captureMpegVideoThumbnail(url, file, mpegType, signal, onDuration)
      : await captureNativeVideoThumbnail(url, signal, onDuration);
    if (thumbnail || signal?.aborted) return thumbnail;
    if (!effectiveContainer) {
      try {
        const detected = file instanceof Blob
          ? await TCloudMediaFormat.detectBlob(file)
          : await TCloudMediaFormat.detectFromUrl(url, file);
        effectiveContainer = TCloudMediaFormat.normalizeContainer(detected.container);
      } catch {}
    }
    const fallbackMpegType = mpegContainerType({ name: file.name, containerType: effectiveContainer });
    if (fallbackMpegType && fallbackMpegType !== mpegType && globalThis.mpegts?.isSupported()) {
      thumbnail = await captureMpegVideoThumbnail(url, file, fallbackMpegType, signal, onDuration);
      if (thumbnail || signal?.aborted) return thumbnail;
    }
    return await globalThis.TCloudThumbnailCodec?.recover(url,file,signal,onDuration,effectiveContainer) || null;
  } finally { release(); }
}

async function captureNativeVideoThumbnail(url, signal, onDuration) {
  try {
    return await TCloudUI.recoverVideoThumbnail(url, signal, onDuration);
  } catch {
    return null;
  }
}

async function captureMpegVideoThumbnail(url, file, type, signal, onDuration) {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  const player = mpegts.createPlayer({ type, isLive: false, url, filesize: Number(file.size || file.sizeBytes || 0) || undefined }, {
    enableWorker: false,
    lazyLoad: true,
    lazyLoadMaxDuration: 30,
    seekType: "range"
  });
  try {
    player.attachMediaElement(video);
    await waitForVideoEvent(video, "loadeddata", 20000, signal, () => player.load());
    onDuration?.(video.duration);
    return await chooseVideoThumbnailFrame(video, signal);
  } catch {
    return null;
  } finally {
    try { player.unload(); } catch {}
    try { player.detachMediaElement(); } catch {}
    try { player.destroy(); } catch {}
    video.removeAttribute("src");
    video.load();
  }
}

function waitForVideoEvent(video, eventName, timeout = 12000, signal, action) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(eventName, done);
      video.removeEventListener("error", failed);
      signal?.removeEventListener("abort", aborted);
    };
    const done = () => { cleanup(); resolve(); };
    const failed = () => { cleanup(); reject(new Error("動画を読み込めませんでした。")); };
    const aborted = () => { cleanup(); reject(new DOMException("Aborted", "AbortError")); };
    const timer = setTimeout(() => { cleanup(); reject(new Error("動画の読み込みがタイムアウトしました。")); }, timeout);
    video.addEventListener(eventName, done, { once: true });
    video.addEventListener("error", failed, { once: true });
    signal?.addEventListener("abort", aborted, { once: true });
    if (signal?.aborted) { aborted(); return; }
    try { action?.(); } catch (error) { cleanup(); reject(error); }
  });
}

async function chooseVideoThumbnailFrame(video, signal) {
  return TCloudUI.selectVideoThumbnailFrame(video, {signal});
}

function mpegContainerType(file) {
  return TCloudMediaFormat.mpegContainerType(typeof file === "string" ? { name: file } : file);
}

function resetBackgroundMediaWork() {
  for (const controller of state.thumbnailBackfillControllers) controller.abort();
  state.thumbnailBackfillControllers.clear();
  // A cancelled folder visit must not permanently suppress its repair attempts.
  state.thumbnailAttempts.clear();
  state.durationScanGeneration += 1;
  state.durationObserver?.disconnect();
  state.durationObserver = null;
  state.durationQueue = [];
  state.thumbnailBackfillObserver?.disconnect();
  state.thumbnailBackfillObserver = null;
  state.thumbnailBackfillQueue = [];
  state.thumbnailBackfillScheduled = false;
  for (const token of state.backgroundMediaTokens) {
    try { TCloudMedia.releaseMedia(token); } catch {}
  }
  state.backgroundMediaTokens.clear();
}

function scheduleMissingMediaDurations() {
  state.durationScanGeneration += 1;
  const generation = state.durationScanGeneration;
  state.durationObserver?.disconnect();
  state.durationObserver = null;
  state.durationQueue = state.durationQueue.filter((entry) => entry.generation === generation);
  if (state.thumbnailMaintenance?.running || state.view !== "all" || state.uploading || state.downloadActive || (state.query && state.progressiveItemsLoading)) return;
  const eligible = state.files.filter((file) => {
    if (!["video", "audio"].includes(file.mediaKind) || file.durationSeconds || !file.fileKey || !canRenameFile(file)) return false;
    if (state.session?.role === "admin" && file.mediaKind === "video" && !file.hasThumbnail && !state.thumbnailAttempts.has(Number(file.id))) return false;
    return (state.durationAttempts.get(Number(file.id)) || 0) < 2;
  });
  if (!eligible.length) return;
  const enqueueCard = (card) => {
    const file = eligible.find((item) => Number(item.id) === Number(card.dataset.fileId));
    if (file) enqueueDurationBackfill(file, generation);
  };
  if (!globalThis.IntersectionObserver) {
    eligible.slice(0, 8).forEach((file) => enqueueDurationBackfill(file, generation));
    return;
  }
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      enqueueCard(entry.target);
    }
  }, { rootMargin: "240px 0px" });
  state.durationObserver = observer;
  for (const file of eligible) {
    const card = $(`.file-card[data-file-id="${Number(file.id)}"]`);
    if (card) observer.observe(card);
  }
}

function enqueueDurationBackfill(file, generation, retryDelay = 0) {
  if (generation !== state.durationScanGeneration || file.durationSeconds) return;
  const queued = state.durationQueue.some((entry) => Number(entry.file.id) === Number(file.id) && entry.generation === generation);
  if (queued || state.durationUpdates.has(Number(file.id))) return;
  const enqueue = () => {
    if (generation !== state.durationScanGeneration || file.durationSeconds) return;
    file.durationPending = true;
    updateDurationDisplay(file);
    state.durationQueue.push({ file, generation });
    void processDurationBackfillQueue();
  };
  if (retryDelay) window.setTimeout(enqueue, retryDelay);
  else enqueue();
}

async function processDurationBackfillQueue() {
  if (state.durationBackfillRunning) return;
  state.durationBackfillRunning = true;
  try {
    while (state.durationQueue.length) {
      const { file, generation } = state.durationQueue.shift();
      if (generation !== state.durationScanGeneration || file.durationSeconds) continue;
      const fileId = Number(file.id);
      const attempts = (state.durationAttempts.get(fileId) || 0) + 1;
      state.durationAttempts.set(fileId, attempts);
      const duration = await readStoredMediaDuration(file);
      if (generation !== state.durationScanGeneration) continue;
      file.durationPending = false;
      if (duration) {
        file.durationUnavailable = false;
        await persistMediaDuration(file, duration);
      } else if (attempts < 2) {
        enqueueDurationBackfill(file, generation, 1200);
      } else {
        file.durationUnavailable = true;
        updateDurationDisplay(file);
      }
    }
  } finally {
    state.durationBackfillRunning = false;
    if (state.durationQueue.length) void processDurationBackfillQueue();
  }
}

async function registerMediaWithDeviceCache(file, endpoint) {
  if (!file.offlineOnly) attachOfflineStorageIdentity(file);
  return TCloudMedia.registerMedia(file, file.fileKey, endpoint);
}

async function prepareDeviceCacheEntry(file) {
  if (file?.offlineOnly) return;
  const context = currentOfflineContext();
  attachOfflineStorageIdentity(file, context);
  if (!file?.offlineStorageId || !context || !globalThis.TCloudOffline?.supported()) return;
  await TCloudOffline.beginEntry({
    id: file.offlineStorageId,
    accountScope: context.accountScope,
    rootFolderId: context.rootFolderId,
    fileId: Number(file.id),
    version: String(file.contentVersion || file.updatedAt || file.createdAt || "1"),
    contentVersion: file.contentVersion || null,
    sourceUpdatedAt: String(file.updatedAt || file.createdAt || "1"),
    chunkCount: Number(file.chunkCount || Math.ceil(Number(file.sizeBytes || 0) / Number(file.chunkSizeBytes || 8 * 1024 * 1024))),
    chunkSizeBytes: Number(file.chunkSizeBytes || 8 * 1024 * 1024),
    encryptedSizeBytes: Number(file.encryptedSizeBytes || file.sizeBytes || 0),
    offline: false,
    complete: false
  }).catch(() => {});
}

async function readStoredMediaDuration(file) {
  let mediaToken = "";
  try {
    const media = await TCloudMedia.registerMedia(file, file.fileKey, `${API}/files/${file.id}/view`);
    mediaToken = media.token;
    state.backgroundMediaTokens.add(mediaToken);
    return await readMediaDurationFromUrl(media.url, file);
  } catch {
    return null;
  } finally {
    if (mediaToken) {
      state.backgroundMediaTokens.delete(mediaToken);
      TCloudMedia.releaseMedia(mediaToken);
    }
  }
}

async function readMediaDurationFromUrl(url, file) {
  const media = document.createElement(file.mediaKind === "audio" ? "audio" : "video");
  media.preload = "metadata";
  media.muted = true;
  const mpegType = file.mediaKind === "video" ? mpegContainerType(file) : "";
  let player = null;
  try {
    if (mpegType && globalThis.mpegts?.isSupported()) {
      player = mpegts.createPlayer({ type: mpegType, isLive: false, url, filesize: Number(file.sizeBytes || 0) || undefined }, { enableWorker: false, lazyLoad: true, lazyLoadMaxDuration: 30, seekType: "range" });
      player.attachMediaElement(media);
      player.load();
    } else {
      media.src = url;
      media.load();
    }
    await waitForVideoEvent(media, "loadedmetadata", 20000);
    return normalizeDurationSeconds(media.duration);
  } catch {
    return null;
  } finally {
    try { player?.unload(); } catch {}
    try { player?.detachMediaElement(); } catch {}
    try { player?.destroy(); } catch {}
    media.removeAttribute("src");
    try { media.load(); } catch {}
  }
}

function queueVideoThumbnailRepair(file) {
  if (!state.session || file.mediaKind !== "video" || !file.fileKey || state.thumbnailAttempts.has(Number(file.id))) return;
  file.thumbnailNeedsRepair = true;
  scheduleMissingVideoThumbnails();
}

function scheduleMissingVideoThumbnails() {
  state.thumbnailBackfillObserver?.disconnect();
  state.thumbnailBackfillObserver = null;
  state.thumbnailBackfillQueue = [];
  if (state.thumbnailMaintenance?.running || !state.session || state.view !== "all" || (state.query && state.progressiveItemsLoading)) return;
  const generation = state.itemLoadGeneration;
  const eligible = state.files.filter((file) => file.mediaKind === "video"
    && !uploadVideoDetailsQueue.some(job => job.session === state.session && job.id === Number(file.id))
    && (!file.hasThumbnail || file.thumbnailNeedsRepair)
    && file.fileKey
    && !state.thumbnailObjectUrls.has(Number(file.id))
    && !state.thumbnailAttempts.has(Number(file.id)));
  if (!eligible.length) return;
  const enqueue = (file) => {
    if (generation !== state.itemLoadGeneration || state.thumbnailAttempts.has(Number(file.id))) return;
    const queued = state.thumbnailBackfillQueue.some((item) => Number(item.id) === Number(file.id));
    if (!queued) state.thumbnailBackfillQueue.push(file);
    scheduleVideoThumbnailBackfill(generation);
  };
  if (!globalThis.IntersectionObserver) {
    eligible.slice(0, 2).forEach(enqueue);
    return;
  }
  const filesByCard = new Map();
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      const file = filesByCard.get(entry.target);
      if (file) enqueue(file);
    }
  }, { rootMargin: "360px 0px" });
  state.thumbnailBackfillObserver = observer;
  for (const file of eligible) {
    const card = $(`.file-card[data-file-id="${Number(file.id)}"]`);
    if (!card) continue;
    filesByCard.set(card, file);
    observer.observe(card);
  }
}

function scheduleVideoThumbnailBackfill(generation) {
  if (state.thumbnailBackfillRunning || state.thumbnailBackfillScheduled) return;
  state.thumbnailBackfillScheduled = true;
  const run = () => {
    state.thumbnailBackfillScheduled = false;
    if (generation !== state.itemLoadGeneration || state.view !== "all" || (state.uploading && state.session?.webTransferV2)) return;
    void backfillMissingVideoThumbnails(generation);
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 5000 });
  else window.setTimeout(run, 900);
}

async function backfillMissingVideoThumbnails(generation) {
  if (state.thumbnailBackfillRunning) return;
  state.thumbnailBackfillRunning = true;
  try {
    while (state.thumbnailBackfillQueue.length) {
      if (generation !== state.itemLoadGeneration || state.view !== "all" || (state.uploading && state.session?.webTransferV2)) return;
      const file = state.thumbnailBackfillQueue.shift();
      if (!file || (file.hasThumbnail && !file.thumbnailNeedsRepair) || !file.fileKey || state.thumbnailAttempts.has(Number(file.id))) continue;
      state.thumbnailAttempts.add(Number(file.id));
      await backfillVideoThumbnail(file, generation);
    }
  } finally {
    state.thumbnailBackfillRunning = false;
    if (state.session && state.thumbnailBackfillQueue.length && !(state.uploading && state.session?.webTransferV2)) scheduleVideoThumbnailBackfill(state.itemLoadGeneration);
  }
}

async function backfillVideoThumbnail(file, generation) {
  let mediaToken = "";
  const controller = new AbortController(), scope = displayCacheScope();
  const current = () => !controller.signal.aborted && generation === state.itemLoadGeneration
    && scope === displayCacheScope() && Boolean(state.session) && ["all", "favorites"].includes(state.view);
  state.thumbnailBackfillControllers.add(controller);
  const mark = status => { if (current()) document.querySelector(`.file-card[data-file-id="${Number(file.id)}"] .thumb`)?.setAttribute("data-thumbnail-repair", status); };
  try {
    globalThis.TCloudSession?.check();
    // Missing server posters may already have a local repair for this exact session.
    const cached = scope ? await TCloudDisplayCache?.getThumbnail?.(scope, Number(file.id), String(file.updatedAt || file.createdAt || "1"), legacyDisplayCacheScope()).catch(() => null) : null;
    if (!current()) return;
    if (cached && await showGeneratedThumbnail(file, cached)) { mark("cached"); return; }
    mark("decoding");
    const media = await TCloudMedia.registerMedia(file, file.fileKey, `${API}/files/${file.id}/view`);
    mediaToken = media.token;
    state.backgroundMediaTokens.add(mediaToken);
    if (!current()) return;
    // One decoder only: do not also load the video in a duration-probe element.
    let duration = null;
    const thumbnail = await captureVideoThumbnail(media.url, file, controller.signal, value => { duration = normalizeDurationSeconds(value); });
    if (!current()) return;
    if (thumbnail) {
      await saveRepairedVideoThumbnail(file, thumbnail, current, controller.signal);
      mark("ready");
    } else mark("no-frame");
    if (current() && duration && !file.durationSeconds && state.session?.role === "admin") await persistMediaDuration(file, duration);
  } catch {
    mark("failed");
    // Unsupported media keeps its icon; playback can supply a frame later.
  } finally {
    state.thumbnailBackfillControllers.delete(controller);
    if (mediaToken) {
      state.backgroundMediaTokens.delete(mediaToken);
      TCloudMedia.releaseMedia(mediaToken);
    }
  }
}

async function saveRepairedVideoThumbnail(file, thumbnail, current, signal) {
  if (!current() || file.manualThumbnailSelecting || (file.hasThumbnail && !file.thumbnailNeedsRepair)) return;
  const revision = file.thumbnailRevision;
  // Display a valid local frame even if the optional encrypted persistence fails.
  if (!await showGeneratedThumbnail(file, thumbnail) || !current()) return;
  if (state.session?.role !== "admin") return;
  const encryptedThumbnail = await TRoomCrypto.encryptThumbnail(thumbnail, file.fileKey);
  if (!current() || file.manualThumbnailSelecting || revision !== file.thumbnailRevision) return;
  file.thumbnailWriteTask = api(`/files/${file.id}/thumbnail`, { method: "PUT", body: encryptedThumbnail, rawBody: true, signal });
  try { await file.thumbnailWriteTask; } finally { file.thumbnailWriteTask = null; }
  if (current()) file.hasThumbnail = true;
}

function canManuallySetThumbnail(file) {
  return state.session?.role === "admin" && file?.mediaKind === "video" && state.view !== "trash"
    && !file.deletedAt && !file.offlineOnly && Number.isSafeInteger(Number(file.id)) && Number(file.id) > 0
    && Number(file.cryptoVersion) === 1 && file.fileKey instanceof CryptoKey;
}

function stopManualThumbnail() {
  const mode = state.manualThumbnail;
  if (!mode) return;
  state.manualThumbnail = null;
  mode.controller.abort();
  mode.file.manualThumbnailSelecting = false;
  mode.video.removeEventListener("timeupdate", mode.update);
  mode.video.removeEventListener("seeked", mode.update);
  mode.video.removeEventListener("enterpictureinpicture", stopManualThumbnail);
  mode.video.removeEventListener("webkitpresentationmodechanged", mode.presentation);
  window.removeEventListener("resize", mode.ensureVisible);
  mode.panel.remove();
  if (mode.dialog.open && Number(state.previewFileId) === Number(mode.file.id)) {
    mode.dialog.scrollTop = mode.originScrollTop;
    $("#preview-more summary").focus({preventScroll:true});
  }
}

function startManualThumbnail() {
  const file = state.selected;
  const video = $("#preview-stage video");
  if (!canManuallySetThumbnail(file) || !video || !$("#preview-dialog").open || Number(file.id) !== state.previewFileId) return;
  stopManualThumbnail();
  $("#preview-notice").hidden = true;
  $("#preview-more").open = false;
  video.pause();
  const panel = document.createElement("section");
  panel.className = "manual-thumbnail-panel";
  panel.tabIndex = -1;
  panel.setAttribute("aria-label", "サムネイル位置の選択");
  panel.innerHTML = '<p>再生バーでサムネイルにしたい位置を選んでください</p><p>現在位置：<output></output></p><p class="manual-thumbnail-message" role="status"></p><div><button type="button" class="secondary-button" data-action="cancel">キャンセル</button><button type="button" class="primary-button" data-action="save">この位置をサムネイルに設定</button></div>';
  const mode = {file, video, panel, controller:new AbortController(), generation:state.previewGeneration, scope:displayCacheScope(), saving:false};
  mode.dialog = $("#preview-dialog");
  mode.originScrollTop = mode.dialog.scrollTop;
  mode.ensureVisible = () => {
    if (state.manualThumbnail !== mode || !panel.isConnected) return;
    const bounds = mode.dialog.getBoundingClientRect(), rect = panel.getBoundingClientRect();
    const actions = mode.dialog.querySelector(".preview-actions");
    const top = Math.max(0, bounds.top) + 8;
    let bottom = Math.min(innerHeight, bounds.bottom) - 8;
    if (getComputedStyle(actions).position === "sticky") bottom = Math.min(bottom, actions.getBoundingClientRect().top - 8);
    // Scroll only the dialog, by the smallest amount that reveals the controls.
    const delta = rect.bottom > bottom ? rect.bottom - bottom : rect.top < top ? rect.top - top : 0;
    mode.dialog.scrollTop += delta;
  };
  mode.update = () => { panel.querySelector("output").textContent = formatPreviewPlaybackTime(video.currentTime); };
  mode.presentation = () => { if (video.webkitPresentationMode === "picture-in-picture") stopManualThumbnail(); };
  state.manualThumbnail = mode;
  file.manualThumbnailSelecting = true;
  file.thumbnailRevision = Number(file.thumbnailRevision || 0) + 1;
  mode.update();
  video.addEventListener("timeupdate", mode.update);
  video.addEventListener("seeked", mode.update);
  video.addEventListener("enterpictureinpicture", stopManualThumbnail);
  video.addEventListener("webkitpresentationmodechanged", mode.presentation);
  panel.querySelector('[data-action="cancel"]').addEventListener("click", stopManualThumbnail);
  panel.querySelector('[data-action="save"]').addEventListener("click", () => { void saveManualThumbnail(mode); });
  $("#preview-stage").after(panel);
  window.addEventListener("resize", mode.ensureVisible);
  panel.focus({preventScroll:true});
  mode.ensureVisible();
}

async function saveManualThumbnail(mode) {
  const {file, video, panel, controller} = mode;
  const current = () => state.manualThumbnail === mode && !controller.signal.aborted && canManuallySetThumbnail(file)
    && previewRequestActive(mode.generation, file.id) && mode.scope === displayCacheScope();
  if (mode.saving || !current()) return;
  mode.saving = true;
  const button = panel.querySelector('[data-action="save"]'), message = panel.querySelector('[role="status"]');
  const cancelButton = panel.querySelector('[data-action="cancel"]');
  button.disabled = true; cancelButton.disabled = true; message.textContent = "保存しています…";
  video.pause();
  try {
    TCloudSession.check();
    const thumbnail = await TCloudUI.captureCurrentVideoFrame(video, {signal:controller.signal});
    if (!current()) return;
    if (!thumbnail) throw new Error("この位置はサムネイルに適していません。少し位置をずらしてもう一度お試しください。");
    const encrypted = await TRoomCrypto.encryptThumbnail(thumbnail, file.fileKey);
    await Promise.resolve(file.thumbnailWriteTask).catch(() => {});
    if (!current()) return;
    const result = await api(`/files/${file.id}/thumbnail/manual`, {method:"PUT",body:encrypted,rawBody:true,signal:controller.signal});
    if (!current()) return;
    file.thumbnailRevision = Number(file.thumbnailRevision || 0) + 1;
    file.hasThumbnail = true; file.thumbnailNeedsRepair = false;
    if (result.updatedAt) file.updatedAt = result.updatedAt;
    state.thumbnailAttempts.delete(Number(file.id));
    state.thumbnailBackfillQueue = state.thumbnailBackfillQueue.filter(candidate => Number(candidate.id) !== Number(file.id));
    if (mode.scope) await TCloudDisplayCache?.putThumbnail?.(mode.scope, Number(file.id), String(file.updatedAt || file.createdAt || "1"), thumbnail).catch(() => {});
    if (!current()) return;
    const stage = document.querySelector(`.file-card[data-file-id="${Number(file.id)}"] .thumb`);
    if (stage) await installThumbnailBlob(file, stage, thumbnail, controller.signal);
    if (!current()) return;
    scheduleDisplayListingCacheWrite(displayListingCacheKey(new URLSearchParams(state.itemPageParams)));
    stopManualThumbnail();
    setNotice("サムネイルを変更しました。");
    const notice = $("#preview-notice");
    notice.textContent = "サムネイルを変更しました。";
    notice.hidden = false;
    // Keep confirmation inside the modal and visible even on a scrolled dialog.
    const bounds = mode.dialog.getBoundingClientRect(), rect = notice.getBoundingClientRect();
    const top = Math.max(0, bounds.top) + 8, bottom = Math.min(innerHeight, bounds.bottom) - 8;
    mode.dialog.scrollTop += rect.bottom > bottom ? rect.bottom - bottom : rect.top < top ? rect.top - top : 0;
  } catch (error) {
    if (current() && error.name !== "AbortError") message.textContent = error.message || "保存できませんでした。もう一度お試しください。";
  } finally {
    if (current()) { mode.saving = false; button.disabled = false; cancelButton.disabled = false; }
  }
}

function observePlaybackThumbnail(video, file) {
  const scope = displayCacheScope(), generation = state.itemLoadGeneration;
  let pending = false, done = false, lastAttempt = -Infinity, samples = 0;
  const current = () => video.isConnected && Boolean(state.session) && scope === displayCacheScope()
    && generation === state.itemLoadGeneration && Number(state.previewFileId) === Number(file.id);
  const capture = async () => {
    if (done || pending || samples >= 12 || !current() || file.manualThumbnailSelecting || !file.fileKey || file.offlineOnly
        || video.readyState < 2 || (file.hasThumbnail && !file.thumbnailNeedsRepair)
        || performance.now() - lastAttempt < 2000) return;
    pending = true; lastAttempt = performance.now(); samples++;
    try {
      // Reuse the already decoded frame; never seek or start another media request.
      const thumbnail = await TCloudUI.selectVideoThumbnailFrame(video, {seek:false});
      if (!thumbnail || !current()) return;
      done = true;
      await saveRepairedVideoThumbnail(file, thumbnail, current);
    } catch {} finally { pending = false; }
  };
  for (const event of ["loadeddata", "seeked", "timeupdate"]) video.addEventListener(event, capture);
}

async function showGeneratedThumbnail(file, thumbnail) {
  const scope = displayCacheScope();
  const generation = state.thumbnailLoadGeneration;
  const stage = document.querySelector(`.file-card[data-file-id="${Number(file.id)}"] .thumb`);
  if (!stage || !await installThumbnailBlob(file, stage, thumbnail, undefined, generation)
      || scope !== displayCacheScope() || generation !== state.thumbnailLoadGeneration) return false;
  if (scope) await TCloudDisplayCache?.putThumbnail?.(scope, Number(file.id), String(file.updatedAt || file.createdAt || "1"), thumbnail).catch(() => {});
  return true;
}

async function createFolder(event) {
  event.preventDefault();
  try {
    if (!state.crypto.publicKey) throw new Error("暗号化の初期設定を完了してください。");
    const parentKey = state.folderId ? state.crypto.folderKeys.get(Number(state.folderId)) : null;
    if (state.folderId && !parentKey) throw new Error("親フォルダの暗号化鍵を解除してください。");
    const password = $("#folder-password-enabled").checked ? $("#folder-password").value : "";
    const encrypted = await TRoomCrypto.createFolderPackage($("#folder-name").value, password, state.crypto.publicKey, parentKey);
    const result = await api("/folders", { method: "POST", body: JSON.stringify({ ...encrypted.payload, name: encrypted.name, parentId: state.folderId }) });
    state.crypto.folderKeys.set(result.id, encrypted.folderKey);
    await saveCachedFolderKey(result.id, encrypted.folderKey);
    $("#folder-name").value = "";
    $("#folder-password-enabled").checked = false;
    $("#folder-password").value = "";
    toggleNewFolderPasswordInput();
    $("#folder-dialog").close();
    await loadItems();
  } catch (error) { setNotice(error.message, true); }
}

async function unlockFolder(event) {
  event.preventDefault();
  const id = Number($("#unlock-folder-id").value);
  $("#unlock-error").textContent = "";
  try {
    const folder = findFolderRecord(id);
    if (!folder) throw new Error("フォルダ情報を読み込めませんでした。");
    const unlocked = await TRoomCrypto.unlockFolderWithPassword(folder, $("#unlock-password").value);
    await api(`/folders/${id}/unlock`, { method: "POST", body: JSON.stringify({ authProof: unlocked.authProof }) });
    state.crypto.folderKeys.set(id, unlocked.folderKey);
    await saveCachedFolderKey(id, unlocked.folderKey);
    folder.isUnlocked = true;
    $("#unlock-dialog").close();
    invalidateStoredConflicts();
    await navigateToFolder(id, folder.name, { originType: "folder", originId: id });
  } catch (error) {
    $("#unlock-error").textContent = error.message;
  }
}

async function openPreview(file, options = {}) {
  const { pushHistory = true } = options;
  if (state.previewClosePending) return;
  if (pushHistory && !$("#preview-dialog").open) rememberCurrentNavigationPosition("file", file.id);
  if (Number(file?.cryptoVersion) === 1 && !file.fileKey && !file.offlineOnly) {
    try {
      const data = await api(`/files/${Number(file.id)}`);
      const [current] = await hydrateFileRecords([data.file], { preserveOrder: true });
      if (current?.fileKey) {
        const position = state.files.findIndex((item) => Number(item.id) === Number(current.id));
        if (position >= 0) state.files[position] = current;
        file = current;
      }
    } catch (error) {
      setNotice(error.message, true);
      return;
    }
  }
  if (state.previewPictureInPictureActive) await stopPictureInPicturePreview();
  const dialog = $("#preview-dialog");
  if (!dialog.open) {
    state.previewOriginScrollX = Math.max(0, appScrollPosition().x || 0);
    state.previewOriginScrollY = Math.max(0, appScrollPosition().y || 0);
  }
  if (!dialog.open) state.previewPlaybackMode = "off";
  const generation = ++state.previewGeneration;
  if (pushHistory && !dialog.open && state.historyReady) {
    history.pushState({
      tcloud: true,
      folderId: state.folderId,
      folderName: $("#view-title").textContent,
      previewId: file.id,
      ...(file.mediaKind === "image" ? { photoHistoryId: ++photoHistorySequence } : {})
    }, "", location.href);
    state.previewHistoryActive = true;
  } else if (!pushHistory && state.previewHistoryActive && state.historyReady) {
    // A photo entry retains its current file in memory. Replacing browser
    // history for every swipe can exceed WebKit's history mutation limit.
    if (!(file.mediaKind === "image" && history.state?.photoHistoryId)) history.replaceState({
      tcloud: true,
      folderId: state.folderId,
      folderName: $("#view-title").textContent,
      previewId: file.id
    }, "", location.href);
  }
  if (file.mediaKind === "image" && history.state?.photoHistoryId) {
    photoHistoryFiles.set(history.state.photoHistoryId, Number(file.id));
    while (photoHistoryFiles.size > 64) photoHistoryFiles.delete(photoHistoryFiles.keys().next().value);
  }
  if (!pushHistory && state.historyReady && history.state?.previewId) state.previewHistoryActive = true;
  clearPreviewUrl();
  state.previewFileId = Number(file.id);
  state.selected = file;
  const isPhoto = file.mediaKind === "image";
  state.previewLoadController = isPhoto ? new AbortController() : null;
  const previewSignal = state.previewLoadController?.signal;
  dialog.classList.toggle("photo-dialog", isPhoto);
  if (!isPhoto) void state.photoFullscreen?.exit();
  state.photoFullscreen?.sync();
  $("#photo-zoom-toggle").hidden = !isPhoto;
  $("#photo-zoom-toggle").disabled = true;
  $("#photo-selection-actions").hidden = !isPhoto;
  const details = $("#photo-details"), fileDetails = $("#preview-file-details");
  details.open = false;
  details.hidden = !isPhoto;
  if (isPhoto) details.append(fileDetails);
  else dialog.insertBefore(fileDetails, dialog.querySelector(".preview-actions"));
  if (isPhoto) $("#preview-more .preview-more-menu").prepend($("#delete-file-button"));
  else dialog.querySelector(".preview-actions").insertBefore($("#delete-file-button"), $("#preview-pip"));
  syncPreviewSelection();
  $("#preview-more").open = false;
  $("#preview-title").textContent = file.name;
  $("#preview-kind").textContent = kindLabel(file.mediaKind);
  $("#preview-size").textContent = formatMediaDetails(file);
  const previewDate = previewDateDetails(file);
  $("#preview-date-label").textContent = previewDate.label;
  $("#preview-date").textContent = formatDate(previewDate.value);
  $("#download-link").href = Number(file.cryptoVersion) === 1 ? "#" : TCloudSession.scopedUrl(`${API}/files/${file.id}/download`);
  $("#edit-file-button").hidden = Boolean(file.offlineOnly) || !canRenameFile(file);
  $("#delete-file-button").hidden = Boolean(file.offlineOnly) || !canTrashFile(file);
  $("#delete-file-button").textContent = state.session.canDelete ? "ゴミ箱へ" : "削除";
  $("#share-file-button").hidden = !canShareFile(file);
  $("#manual-thumbnail-button").hidden = !canManuallySetThumbnail(file);
  $("#preview-pip").hidden = file.mediaKind !== "video";
  $("#preview-pip").disabled = file.mediaKind === "video";
  const stage = $("#preview-stage");
  stage.classList.remove("has-custom-video-controls", "is-media-ready");
  stage.innerHTML = "";
  if (isPhoto) stage.dataset.photoOriginalState = "loading";
  syncPreviewNavigation(file);
  let url = TCloudSession.scopedUrl(`${API}/files/${file.id}/view`);
  let preparedVideo = null;
  if (Number(file.cryptoVersion) === 1) {
    if (!file.fileKey) {
      stage.innerHTML = `<div class="preview-fallback"><p>暗号化鍵を解除できないため表示できません。</p></div>`;
      if (!dialog.open) dialog.showModal();
      return;
    }
    if (file.mediaKind === "video") {
      preparedVideo = prepareVideoPlayer(stage, file);
      preparedVideo.buffering.textContent = "暗号を復号して再生準備をしています…";
    } else {
      stage.innerHTML = `<div class="preview-loading"><p>${isPhoto ? "写真を読み込んでいます…" : "暗号を復号して再生準備をしています…"}</p></div>`;
    }
    if (!dialog.open) dialog.showModal();
    const thumbnailUrl = isPhoto ? state.thumbnailObjectUrls.get(Number(file.id)) : null;
    if (thumbnailUrl) {
      renderPreviewImage(stage, file, thumbnailUrl, generation, { thumbnail: true });
      $("#preview-notice").textContent = "高画質で読み込み中…";
      $("#preview-notice").hidden = false;
    }
    try {
      const streaming = file.mediaKind === "video" || file.mediaKind === "audio" || Number(file.sizeBytes) > 128 * 1024 * 1024;
      if (streaming) {
        const media = await registerMediaWithDeviceCache(file, `${API}/files/${file.id}/view`);
        if (!previewRequestActive(generation, file.id) || previewSignal?.aborted) {
          TCloudMedia.releaseMedia(media.token);
          return;
        }
        state.previewMediaToken = media.token;
        url = media.url;
      } else {
        const cacheReady = isPhoto ? prepareDeviceCacheEntry(file).catch(() => {}) : prepareDeviceCacheEntry(file);
        if (!isPhoto) await cacheReady;
        if (!previewRequestActive(generation, file.id) || previewSignal?.aborted) return;
        const blob = await TCloudMedia.decryptToBlob(file, file.fileKey, `${API}/files/${file.id}/view`, {
          signal: previewSignal, cacheReady: isPhoto ? cacheReady : undefined
        });
        const objectUrl = URL.createObjectURL(blob);
        if (!previewRequestActive(generation, file.id) || previewSignal?.aborted) {
          URL.revokeObjectURL(objectUrl);
          return;
        }
        state.previewUrl = objectUrl;
        url = state.previewUrl;
      }
    } catch (error) {
      if (!previewRequestActive(generation, file.id) || previewSignal?.aborted) return;
      if (isPhoto) stage.dataset.photoOriginalState = "error";
      if (preparedVideo) showVideoPlayerError(stage, preparedVideo.buffering, error.message);
      else if (isPhoto && stage.querySelector('img[data-photo-quality="thumbnail"]')) {
        $("#preview-notice").textContent = "元の写真を読み込めませんでした。写真を開き直すか、ダウンロードしてご確認ください。";
        $("#preview-notice").hidden = false;
      }
      else stage.innerHTML = `<div class="preview-fallback"><p>${escapeHtml(error.message)}</p></div>`;
      return;
    }
  }
  if (!previewRequestActive(generation, file.id) || previewSignal?.aborted) return;
  if (file.mediaKind === "image") {
    renderPreviewImage(stage, file, url, generation);
  } else if (file.mediaKind === "video") {
    loadVideoPlayerSource(preparedVideo || prepareVideoPlayer(stage, file), file, url, generation);
  } else if (file.mediaKind === "audio") {
    renderAudioPlayer(stage, file, url);
  } else if (file.mimeType === "application/pdf") {
    const frame = document.createElement("iframe"); frame.title = file.name; frame.src = url; stage.replaceChildren(frame);
  } else {
    stage.innerHTML = `<div class="preview-fallback"><p>ダウンロードして確認してください。</p></div>`;
  }
  if (!dialog.open) dialog.showModal();
}

function renderPreviewImage(stage, file, url, generation, { thumbnail = false } = {}) {
  const image = new Image();
  const signal = state.previewLoadController?.signal;
  image.alt = file.name;
  image.dataset.photoQuality = thumbnail ? "thumbnail" : "original";
  image.addEventListener("load", () => {
    if (previewRequestActive(generation, file.id) && !signal?.aborted && $("#preview-dialog").open) {
      if (thumbnail && stage.dataset.photoOriginalState === "ready") return;
      stage.replaceChildren(image);
      if (state.photoViewer) state.photoViewer.replaceImage(image);
      else state.photoViewer = TCloudPhotoViewer.attach(stage, image, {
        onNavigate: direction => { void navigatePreview(direction); },
        onChange: scale => {
          $("#preview-dialog").classList.toggle("is-photo-zoomed", scale > 1);
          const button = $("#photo-zoom-toggle");
          button.disabled = false;
          button.setAttribute("aria-pressed", String(scale > 1));
          button.setAttribute("aria-label", scale > 1 ? "写真を通常表示に戻す" : "写真を拡大");
        }
      });
      if (!thumbnail) {
        stage.dataset.photoOriginalState = "ready";
        $("#preview-notice").hidden = true;
      } else if (stage.dataset.photoOriginalState === "error") {
        $("#preview-notice").textContent = "元の写真を表示できませんでした。ダウンロードしてご確認ください。";
        $("#preview-notice").hidden = false;
      }
      state.photoFullscreen?.sync();
    }
  }, { once: true, signal });
  image.addEventListener("error", () => {
    if (thumbnail || signal?.aborted) return;
    if (previewRequestActive(generation, file.id) && $("#preview-dialog").open) {
      stage.dataset.photoOriginalState = "error";
      if (stage.querySelector('img[data-photo-quality="thumbnail"]')) {
        $("#preview-notice").textContent = "元の写真を表示できませんでした。ダウンロードしてご確認ください。";
        $("#preview-notice").hidden = false;
      } else {
        stage.innerHTML = '<div class="preview-fallback"><p>写真を表示できませんでした。</p><p>ダウンロードしてご確認ください。</p></div>';
      }
    }
  }, { once: true, signal });
  signal?.addEventListener("abort", () => { image.src = ""; }, { once: true });
  image.src = url;
}

function previewImages() {
  return state.files.filter((file) => !file.trashed && file.mediaKind === "image");
}

function syncPreviewSelection() {
  const file = state.selected;
  const selected = Boolean(file && getSelection().has("file", file.id));
  $("#preview-select").setAttribute("aria-pressed", String(selected));
  $("#preview-select").textContent = selected ? "選択済み ✓" : "この写真を選択";
  const count = getSelection().count("file");
  $("#preview-download-selected").hidden = count === 0 || getSelection().count("folder") > 0;
  $("#preview-download-selected").textContent = `${count}件をダウンロード`;
}

function togglePreviewSelection() {
  const file = state.selected;
  if (!file || file.mediaKind !== "image" || file.trashed) return;
  // Insert a selection screen below this preview, so Back closes one layer
  // and keeps the chosen photos ready for downloading.
  if (!state.selectionHistoryActive && state.previewHistoryActive && history.state?.previewId) {
    const previewEntry = { ...history.state, previewId: state.previewFileId };
    history.replaceState({ ...previewEntry, previewId: null, selection: true }, "", location.href);
    history.pushState(previewEntry, "", location.href);
    state.selectionHistoryActive = true;
  }
  state.selectionMode = true;
  const selected = getSelection().has("file", file.id);
  if (selected) removeSelectedRecord("file", file.id);
  else rememberSelectedRecord("file", file);
  const card = $$(`.file-card[data-file-id="${Number(file.id)}"]`)[0];
  card?.classList.toggle("selected", !selected);
  card?.classList.toggle("selection-pass", !selected);
  card?.querySelector(".file-select-button")?.setAttribute("aria-pressed", String(!selected));
  syncSelectionBar();
}

function syncPreviewNavigation(file) {
  const images = previewImages();
  const index = images.findIndex((item) => Number(item.id) === Number(file.id));
  const show = file.mediaKind === "image" && index >= 0 && images.length > 1;
  $("#preview-prev").hidden = !show;
  $("#preview-next").hidden = !show;
  $("#preview-counter").hidden = file.mediaKind !== "image" || index < 0;
  $("#preview-counter").textContent = index >= 0 ? `${index + 1} / ${images.length}` : "";
  $("#preview-prev").disabled = index <= 0;
  $("#preview-next").disabled = index < 0 || index >= images.length - 1;
}

async function navigatePreview(direction) {
  if (!$("#preview-dialog").open) return;
  let images = previewImages();
  let index = images.findIndex((file) => Number(file.id) === Number(state.previewFileId));
  let next = images[index + direction];
  if (!next && direction > 0 && state.progressiveItemsLoading) {
    await loadNextItemPage();
    images = previewImages();
    index = images.findIndex((file) => Number(file.id) === Number(state.previewFileId));
    next = images[index + direction];
  }
  if (!next) return;
  await openPreview(next, { pushHistory: false });
}

function previewAudioFiles() {
  return state.files.filter((file) => !file.trashed && file.mediaKind === "audio");
}

async function navigatePreviewAudio(direction = 1) {
  if (!$("#preview-dialog").open) return false;
  let audioFiles = previewAudioFiles();
  let index = audioFiles.findIndex((file) => Number(file.id) === Number(state.previewFileId));
  let next = audioFiles[index + direction];
  if (!next && direction > 0 && state.progressiveItemsLoading) {
    await loadNextItemPage();
    audioFiles = previewAudioFiles();
    index = audioFiles.findIndex((file) => Number(file.id) === Number(state.previewFileId));
    next = audioFiles[index + direction];
  }
  if (!next) return false;
  await openPreview(next, { pushHistory: false });
  const media = $("#preview-stage audio");
  if (media) await media.play().catch(() => {});
  return true;
}

function nextPreviewPlaybackMode(mediaKind) {
  if (mediaKind === "audio") {
    if (state.previewPlaybackMode === "off") return "repeat-one";
    if (state.previewPlaybackMode === "repeat-one") return "continuous-audio";
    return "off";
  }
  return state.previewPlaybackMode === "repeat-one" ? "off" : "repeat-one";
}

function previewPlaybackModeLabel(mediaKind) {
  if (state.previewPlaybackMode === "repeat-one") return mediaKind === "audio" ? "1曲リピート" : "動画リピート";
  if (state.previewPlaybackMode === "continuous-audio") return "連続再生";
  return "リピート：オフ";
}

function syncPreviewPlaybackModeButton(button, media, mediaKind) {
  if (!button || !media) return;
  if (mediaKind !== "audio" && state.previewPlaybackMode === "continuous-audio") state.previewPlaybackMode = "off";
  const active = state.previewPlaybackMode !== "off";
  const label = previewPlaybackModeLabel(mediaKind);
  media.loop = state.previewPlaybackMode === "repeat-one";
  button.innerHTML = state.previewPlaybackMode === "continuous-audio" ? "連続" : TCloudUI.icon("repeat");
  button.title = label;
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-pressed", String(active));
  button.classList.toggle("is-active", active);
}

function bindPreviewPlaybackMode(button, media, file) {
  syncPreviewPlaybackModeButton(button, media, file.mediaKind);
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    state.previewPlaybackMode = nextPreviewPlaybackMode(file.mediaKind);
    syncPreviewPlaybackModeButton(button, media, file.mediaKind);
  });
  if (file.mediaKind === "audio") {
    media.addEventListener("ended", () => {
      if (state.previewPlaybackMode === "continuous-audio") void navigatePreviewAudio(1);
    });
  }
}

function renderAudioPlayer(stage, file, url) {
  const wrapper = document.createElement("div");
  wrapper.className = "preview-audio-player";
  const audio = document.createElement("audio");
  audio.controls = true;
  audio.preload = "metadata";
  observeAndPersistMediaDuration(audio, file);
  const modeButton = document.createElement("button");
  modeButton.type = "button";
  modeButton.className = "preview-playback-mode preview-audio-playback-mode";
  bindPreviewPlaybackMode(modeButton, audio, file);
  audio.src = url;
  wrapper.append(audio, modeButton);
  stage.replaceChildren(wrapper);
}

function handlePreviewKeydown(event) {
  if (!$("#preview-dialog").open) return;
  if ($("#preview-dialog").classList.contains("photo-dialog")
    && (event.key === "ArrowLeft" || event.key === "ArrowRight")
    && !event.target.closest?.("input, textarea, select, [contenteditable='true']")) {
    event.preventDefault();
    void navigatePreview(event.key === "ArrowLeft" ? -1 : 1);
    return;
  }
  if (event.target.closest?.("input, textarea, select, button, a")) return;
  const video = $("#preview-stage video");
  if (video && event.code === "Space") {
    event.preventDefault();
    video.paused ? video.play().catch(() => {}) : video.pause();
  } else if (video && event.key === "ArrowLeft") {
    event.preventDefault();
    video.currentTime = Math.max(0, video.currentTime - 10);
  } else if (video && event.key === "ArrowRight") {
    event.preventDefault();
    video.currentTime = Math.min(Number.isFinite(video.duration) ? video.duration : video.currentTime + 10, video.currentTime + 10);
  } else if (event.key === "ArrowLeft") {
    event.preventDefault();
    navigatePreview(-1);
  } else if (event.key === "ArrowRight") {
    event.preventDefault();
    navigatePreview(1);
  }
}

function isInstalledAppMode() {
  return window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
}

function previewVideoIsFullscreen(sourceVideo = null) {
  const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
  const container = $("#preview-stage-wrap");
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
  console.warn(`T-Cloud orientation lock failed (${mode}/${reason})`, error);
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
    if (requestGeneration !== state.previewOrientationGeneration || state.previewVideoFullscreenActive || previewVideoIsFullscreen()) return false;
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
  if (!isInstalledAppMode() || !screen.orientation?.lock || !previewVideoIsFullscreen(sourceVideo)) return;
  state.previewVideoFullscreenActive = true;
  try {
    await screen.orientation.lock("any");
    if (requestGeneration !== state.previewOrientationGeneration || !state.previewVideoFullscreenActive || !previewVideoIsFullscreen(sourceVideo)) {
      await restoreInstalledAppPortrait();
    }
  } catch (error) {
    recordOrientationLockFailure("any", error, "video-fullscreen");
  }
}

function enforceFolderPortraitOrientation() {
  if (document.visibilityState === "hidden" || state.previewVideoFullscreenActive || previewVideoIsFullscreen()) return;
  restoreInstalledAppPortrait();
}

function handlePreviewFullscreenOrientationChange() {
  if (state.selected?.mediaKind === "image") return;
  const fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement;
  syncPreviewSeekbarFullscreenControl(fullscreenElement);
  const fullscreenVideo = fullscreenElement?.matches?.("video")
    ? fullscreenElement
    : fullscreenElement?.querySelector?.("video");
  state.previewVideoFullscreenActive = Boolean(fullscreenVideo && previewVideoIsFullscreen(fullscreenVideo));
  if (state.previewVideoFullscreenActive) prepareInstalledVideoFullscreen(fullscreenVideo);
  else restoreInstalledAppPortrait({ settle: true, reason: "fullscreen-exit" });
}

async function togglePreviewPlayerFullscreen(event) {
  event.preventDefault();
  event.stopPropagation();
  const container = $("#preview-stage-wrap");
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

function syncPreviewSeekbarFullscreenControl(fullscreenElement = document.fullscreenElement || document.webkitFullscreenElement) {
  const button = $("#preview-stage .preview-player-fullscreen");
  if (!button) return;
  const active = Boolean(fullscreenElement && $("#preview-stage-wrap").contains(fullscreenElement))
    || fullscreenElement === $("#preview-stage-wrap");
  button.innerHTML = previewControlIcon(active ? "fullscreen-exit" : "fullscreen");
  button.setAttribute("aria-label", active ? "全画面表示を終了" : "全画面で表示");
  button.title = active ? "全画面表示を終了" : "全画面で表示";
  button.setAttribute("aria-pressed", String(active));
}

function previewControlIcon(name) { return TCloudPreviewControls.previewControlIcon(name); }

function formatPreviewPlaybackTime(value) { return TCloudPreviewControls.formatPreviewPlaybackTime(value); }

function addPreviewPlayerControls(stage, video, file) {
  return TCloudPreviewControls.attach(stage, video, file, {
    getPlayer: () => state.previewPlayer,
    bindPreviewPlaybackMode,
    togglePreviewPlayerFullscreen,
    syncPreviewSeekbarFullscreenControl
  });
}

function previewVideoTapAction(pointerType, isDoubleTap) {
  if (!isDoubleTap) return "toggle";
  return pointerType === "touch" || pointerType === "pen" ? "seek" : "none";
}

function rememberPreviewPointerType(event) {
  state.previewLastPointerType = event.pointerType || "mouse";
}

function togglePreviewVideoPlayback(video) {
  if (video.paused) video.play().catch(() => {});
  else video.pause();
}

function seekPreviewVideoBy(video, seconds) {
  const nextTime = Math.max(0, video.currentTime + seconds);
  video.currentTime = Number.isFinite(video.duration) ? Math.min(video.duration, nextTime) : nextTime;
  video.dispatchEvent(new Event("tcloud:seek-feedback"));
}

function holdPreviewControlsForDoubleTapSeek(stage) {
  if (state.previewDoubleTapSeekTimer) clearTimeout(state.previewDoubleTapSeekTimer);
  const releaseToken = ++state.previewDoubleTapSeekSequence;
  stage.classList.add("is-double-tap-seeking");
  state.previewDoubleTapSeekTimer = setTimeout(() => {
    if (releaseToken !== state.previewDoubleTapSeekSequence) return;
    state.previewDoubleTapSeekTimer = 0;
    stage.classList.remove("is-double-tap-seeking");
  }, DOUBLE_TAP_SEEK_CONTROLS_HOLD_MS);
}

function handlePreviewVideoTap(event) {
  const stage = $("#preview-stage");
  const video = stage.querySelector("video");
  if (!video || event.button !== 0) return;
  if (performance.now() < state.previewSuppressTapUntil) return;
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
      holdPreviewControlsForDoubleTapSeek(stage);
      seekPreviewVideoBy(video, side * DOUBLE_TAP_SEEK_SECONDS);
    }
    return;
  }
  const token = Symbol("preview-tap");
  const timer = setTimeout(() => {
    if (state.previewTapCandidate?.token !== token) return;
    state.previewTapCandidate = null;
    if (stage.querySelector("video") === video) togglePreviewVideoPlayback(video);
  }, 280);
  state.previewTapCandidate = { token, timer, at: now, x: event.clientX, y: event.clientY, side, pointerType };
}

function suppressPreviewVideoDoubleClick(event) {
  if (!$("#preview-stage video")) return;
  event.preventDefault();
}

function clearPreviewTapGesture() {
  if (state.previewTapCandidate?.timer) clearTimeout(state.previewTapCandidate.timer);
  if (state.previewDoubleTapSeekTimer) clearTimeout(state.previewDoubleTapSeekTimer);
  state.previewDoubleTapSeekSequence += 1;
  state.previewTapCandidate = null;
  state.previewLastPointerType = "mouse";
  state.previewDoubleTapSeekTimer = 0;
  $("#preview-stage")?.classList.remove("is-double-tap-seeking");
}

function handlePreviewTouchStart(event) {
  if ($("#preview-dialog").classList.contains("photo-dialog") || event.touches?.length > 1) {
    state.previewTouchStart = null;
    return;
  }
  const touch = event.changedTouches?.[0];
  state.previewTouchStart = touch ? { x: touch.clientX, y: touch.clientY } : null;
}

function handlePreviewTouchEnd(event) {
  if ($("#preview-dialog").classList.contains("photo-dialog")) return;
  const start = state.previewTouchStart;
  const touch = event.changedTouches?.[0];
  state.previewTouchStart = null;
  if (!start || !touch) return;
  const dx = touch.clientX - start.x;
  const dy = touch.clientY - start.y;
  if (Math.abs(dx) < 45 || Math.abs(dx) <= Math.abs(dy) * 1.25) return;
  state.previewSuppressTapUntil = performance.now() + 700;
  navigatePreview(dx < 0 ? 1 : -1);
}

function requestPreviewClose() {
  if (!$("#preview-dialog").open || state.previewClosePending) return;
  previewPhotoShare?.reset();
  state.previewLoadController?.abort();
  if (state.previewHistoryActive && history.state?.previewId && !state.handlingPopState) {
    state.previewClosePending = true;
    history.back();
    return;
  }
  state.previewCloseOrigin = {id: state.previewFileId, x: state.previewOriginScrollX, y: state.previewOriginScrollY};
  $("#preview-dialog").close();
}

function handlePreviewClosed() {
  // A queued close event must never destroy a newly opened preview.
  if ($("#preview-dialog").open) return;
  void state.photoFullscreen?.exit();
  if (state.previewKeepMediaOnClose && state.previewPictureInPictureActive) {
    state.previewKeepMediaOnClose = false;
    state.previewTouchStart = null;
    restoreInstalledAppPortrait({ settle: true, reason: "preview-pip" });
    return;
  }
  const origin = {id: state.previewFileId, x: state.previewOriginScrollX, y: state.previewOriginScrollY};
  state.previewGeneration += 1;
  state.previewPlaybackMode = "off";
  clearPreviewUrl();
  restoreInstalledAppPortrait({ settle: true, reason: "preview-close" });
  state.previewFileId = null;
  state.previewTouchStart = null;
  if (state.previewHistoryActive && !state.handlingPopState) {
    state.previewHistoryActive = false;
    state.previewCloseOrigin = origin;
    if (state.previewClosePending) return;
    state.previewClosePending = true;
    history.back();
  } else if (state.previewCloseOrigin && origin.id && !state.handlingPopState) {
    state.previewCloseOrigin = null;
    restorePreviewOrigin(origin.id, origin.x, origin.y);
  }
}

function clearPreviewUrl() {
  previewPhotoShare?.reset();
  state.previewLoadController?.abort();
  state.previewLoadController = null;
  state.photoViewer?.destroy();
  state.photoViewer = null;
  $("#preview-dialog").classList.remove("is-photo-zoomed");
  stopManualThumbnail();
  $("#preview-notice").hidden = true;
  $("#preview-notice").textContent = "";
  $("#manual-thumbnail-button").hidden = true;
  const stage = $("#preview-stage");
  clearPreviewTapGesture();
  if (stage) delete stage.dataset.photoOriginalState;
  state.previewPictureInPictureActive = false;
  state.previewPictureInPictureVideo = null;
  state.previewKeepMediaOnClose = false;
  stopPreviewMediaElements(stage);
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

function stopPreviewMediaElements(stage) {
  if (!stage) return;
  for (const media of stage.querySelectorAll("video, audio")) {
    try { media.pause(); } catch {}
    try { media.srcObject = null; } catch {}
    media.removeAttribute("src");
    try { media.load(); } catch {}
  }
  for (const frame of stage.querySelectorAll("iframe")) frame.src = "about:blank";
}

function shouldPausePreviewVideo(pageHidden, pictureInPictureActive) {
  return Boolean(pageHidden && !pictureInPictureActive);
}

function previewVideoIsInPictureInPicture(video) {
  if (!video) return false;
  return document.pictureInPictureElement === video
    || video.webkitPresentationMode === "picture-in-picture"
    || (state.previewPictureInPictureActive && state.previewPictureInPictureVideo === video);
}

function handlePreviewBackgroundVisibility(event) {
  const pageHidden = document.hidden || event?.type === "pagehide" || event?.type === "freeze";
  const video = state.previewPictureInPictureVideo || $("#preview-stage video");
  if (!video || !shouldPausePreviewVideo(pageHidden, previewVideoIsInPictureInPicture(video))) return;
  try { video.pause(); } catch {}
}

function previewRequestActive(generation, fileId) {
  return generation === state.previewGeneration && Number(state.previewFileId) === Number(fileId);
}

function prepareVideoPlayer(stage, file) {
  const video = document.createElement("video");
  video.controls = false;
  video.playsInline = true;
  video.preload = "auto";
  video.addEventListener("playing", () => {
    if (Number(state.previewFileId) === Number(file.id)) TCloudMedia.markPlaying(state.previewMediaToken);
  });
  video.disableRemotePlayback = true;
  video.setAttribute("disableRemotePlayback", "");
  video.setAttribute("controlsList", "noremoteplayback");
  video.setAttribute("x-webkit-airplay", "deny");
  video.addEventListener("webkitbeginfullscreen", () => prepareInstalledVideoFullscreen(video));
  video.addEventListener("webkitendfullscreen", () => restoreInstalledAppPortrait({ settle: true, reason: "webkit-fullscreen-exit" }));
  const buffering = document.createElement("div");
  buffering.className = "player-buffering";
  buffering.textContent = "再生準備中…";
  stage.replaceChildren(video, buffering);
  addPreviewPlayerControls(stage, video, file);
  observeAndPersistMediaDuration(video, file);
  observePlaybackThumbnail(video, file);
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
  const enablePictureInPicture = () => {
    if (Number(state.previewFileId) === Number(file.id)) $("#preview-pip").disabled = false;
  };
  video.addEventListener("loadedmetadata", enablePictureInPicture, { once: true });
  video.addEventListener("canplay", enablePictureInPicture, { once: true });
  return { stage, video, buffering };
}

async function minimizePreviewToPictureInPicture() {
  stopManualThumbnail();
  const dialog = $("#preview-dialog");
  const button = $("#preview-pip");
  const video = $("#preview-stage video");
  if (!dialog.open || !video) {
    setNotice("動画の再生準備が完了してから縮小してください。", true);
    return;
  }
  const originFileId = Number(state.previewFileId);
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "準備中…";
  try {
    if (document.fullscreenElement || document.webkitFullscreenElement) {
      if (document.exitFullscreen) await document.exitFullscreen();
      else if (document.webkitExitFullscreen) document.webkitExitFullscreen();
    }
    let mode = "";
    if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
      await video.requestPictureInPicture();
      mode = "standard";
    } else if (typeof video.webkitSupportsPresentationMode === "function"
      && video.webkitSupportsPresentationMode("picture-in-picture")
      && typeof video.webkitSetPresentationMode === "function") {
      video.webkitSetPresentationMode("picture-in-picture");
      mode = "webkit";
    } else {
      throw new Error("この端末またはブラウザはピクチャインピクチャに対応していません。");
    }
    state.previewPictureInPictureActive = true;
    state.previewPictureInPictureVideo = video;
    if (mode === "standard") {
      video.addEventListener("leavepictureinpicture", () => finishPictureInPicturePreview(video), { once: true });
    } else {
      video.addEventListener("webkitpresentationmodechanged", () => {
        if (video.webkitPresentationMode !== "picture-in-picture") finishPictureInPicturePreview(video);
      });
    }
    state.previewKeepMediaOnClose = true;
    state.previewHistoryActive = false;
    if (state.historyReady) {
      history.replaceState({
        tcloud: true,
        folderId: state.folderId,
        folderName: $("#view-title").textContent,
        previewId: null
      }, "", location.href);
    }
    dialog.close();
    restorePreviewOrigin(originFileId);
  } catch (error) {
    const message = String(error?.message || "");
    setNotice(message.startsWith("この端末またはブラウザ")
      ? message
      : "この端末またはブラウザでは、現在ピクチャインピクチャを開始できません。", true);
  } finally {
    button.textContent = originalText;
    if (!state.previewPictureInPictureActive) button.disabled = false;
  }
}

function finishPictureInPicturePreview(video) {
  if (state.previewPictureInPictureVideo !== video) return;
  if (document.hidden) {
    try { video.pause(); } catch {}
  }
  state.previewPictureInPictureActive = false;
  state.previewPictureInPictureVideo = null;
  state.previewGeneration += 1;
  clearPreviewUrl();
  restoreInstalledAppPortrait({ settle: true, reason: "preview-pip-exit" });
  state.previewFileId = null;
  state.previewTouchStart = null;
}

async function stopPictureInPicturePreview() {
  const video = state.previewPictureInPictureVideo;
  if (!video) return;
  try {
    if (document.pictureInPictureElement === video && document.exitPictureInPicture) {
      await document.exitPictureInPicture();
    } else if (video.webkitPresentationMode === "picture-in-picture" && typeof video.webkitSetPresentationMode === "function") {
      video.webkitSetPresentationMode("inline");
    }
  } catch {}
  finishPictureInPicturePreview(video);
}

function showVideoPlayerError(stage, buffering, text) {
  stage.classList.remove("is-media-ready");
  buffering.classList.remove("is-hidden");
  buffering.textContent = text;
  buffering.classList.add("player-error");
}

function loadVideoPlayerSource(prepared, file, url, generation) {
  const { stage, video, buffering } = prepared;
  let fallbackAttempted = false;
  let activeMpegPlayer = null;
  const active = () => previewRequestActive(generation, file.id) && $("#preview-dialog").open;
  const finalError = (text) => {
    if (active() && !stage.querySelector(".player-error")) showVideoPlayerError(stage, buffering, text);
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
    const offlinePlayback = Boolean(file.offlineOnly);
    const factory = globalThis.TCloudRemux || mpegts;
    const player = factory.createPlayer({ type: mpegType, isLive: false, url, filesize: Number(file.sizeBytes) }, {
      enableWorker: false,
      lazyLoad: true,
      lazyLoadMaxDuration: offlinePlayback ? 600 : 180,
      lazyLoadRecoverDuration: offlinePlayback ? 120 : 30,
      enableStashBuffer: true,
      stashInitialSize: offlinePlayback ? 2 * 1024 * 1024 : 1024 * 1024,
      accurateSeek: true,
      seekType: "range"
    });
    player.on(mpegts.Events.ERROR, () => {
      if (!active()) return;
      if (finalAttempt) { stopMpeg(); finalError("このFLV・MPEG-TS動画の映像または音声方式には対応していません。元の画質のままダウンロードしてご確認ください。"); }
      else void retryFromDetectedFormat();
    });
    player.attachMediaElement(video);
    activeMpegPlayer = player;
    state.previewPlayer = player;
    player.load();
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
    const mpegType = mpegContainerType(file);
    if (mpegType && globalThis.mpegts?.isSupported()) startMpeg(mpegType, finalAttempt);
    else startNative(finalAttempt);
  }
  startPlayback(false);
}

function renderVideoPlayer(stage, file, url, generation) {
  loadVideoPlayerSource(prepareVideoPlayer(stage, file), file, url, generation);
}

function observeAndPersistMediaDuration(media, file) {
  const update = () => {
    const durationSeconds = normalizeDurationSeconds(media.duration);
    if (durationSeconds) void persistMediaDuration(file, durationSeconds);
  };
  media.addEventListener("loadedmetadata", update, { once: true });
  media.addEventListener("durationchange", update);
}

async function persistMediaDuration(file, durationSeconds) {
  const normalized = normalizeDurationSeconds(durationSeconds);
  if (!normalized || normalized === normalizeDurationSeconds(file.durationSeconds)) return;
  file.durationSeconds = normalized;
  file.durationPending = false;
  file.durationUnavailable = false;
  updateDurationDisplay(file);
  if (Number(file.cryptoVersion) !== 1 || !file.fileKey || !canRenameFile(file) || state.durationUpdates.has(Number(file.id))) return;
  state.durationUpdates.add(Number(file.id));
  try {
    const expectedMetadata = fileMetadataPrecondition(file);
    const encryptedMetadata = await TRoomCrypto.encryptFileMetadata(fileMetadataForStorage(file, file.mediaKind, normalized), file.fileKey);
    await api(`/files/${file.id}`, { method: "PATCH", body: JSON.stringify({ ...expectedMetadata, ...encryptedMetadata, fastDisplay: fastDisplayForExistingFile(file, file.name, normalized) }) });
    file.encryptedMetadata = encryptedMetadata.encryptedMetadata;
    file.metadataIv = encryptedMetadata.metadataIv;
  } catch (error) {
    console.warn("Media duration metadata could not be updated", error);
  } finally {
    state.durationUpdates.delete(Number(file.id));
  }
}

function updateDurationDisplay(file) {
  const card = $(`.file-card[data-file-id="${Number(file.id)}"]`);
  const size = card?.querySelector(".file-size");
  if (size) size.textContent = formatMediaDetails(file);
  if (Number(state.previewFileId) === Number(file.id)) $("#preview-size").textContent = formatMediaDetails(file);
}

function fileMetadataPrecondition(file) {
  return { expectedEncryptedMetadata: file.encryptedMetadata, expectedMetadataIv: file.metadataIv };
}

function fileMetadataForStorage(file, mediaKind, durationSeconds = null, name = file.name, containerType = file.containerType) {
  const metadata = {
    name,
    mimeType: file.type || file.mimeType || "application/octet-stream",
    mediaKind,
    lastModified: Number(file.lastModified || 0)
  };
  const normalized = normalizeDurationSeconds(durationSeconds);
  if (normalized) metadata.durationSeconds = normalized;
  const normalizedContainer = TCloudMediaFormat.normalizeContainer(containerType);
  if (normalizedContainer) metadata.containerType = normalizedContainer;
  return metadata;
}

function fastDisplayForExistingFile(file, name = file.name, durationSeconds = file.durationSeconds) {
  if (Number(file?.displayMetadataVersion || 0) !== 1 || file?.mediaKind === "video") return undefined;
  const metadata = {
    name,
    mimeType: file.mimeType || "application/octet-stream",
    mediaKind: file.mediaKind,
    lastModified: Number(file.lastModified || file.displayLastModified || 0)
  };
  const duration = normalizeDurationSeconds(durationSeconds);
  if (duration) metadata.durationSeconds = duration;
  return metadata;
}

function openEditDialog() {
  const file = state.selected;
  if (!file) return;
  if (!canRenameFile(file)) {
    setNotice("PWで解除したフォルダ内のファイル名だけ変更できます。", true);
    return;
  }
  $("#edit-file-id").value = file.id;
  $("#edit-name").value = file.name;
  $("#edit-error").textContent = "";
  closePreviewForAction();
  $("#edit-dialog").showModal();
}

function closePreviewForAction() {
  state.previewHistoryActive = false;
  if (state.historyReady) {
    history.replaceState({
      tcloud: true,
      folderId: state.folderId,
      folderName: $("#view-title").textContent,
      previewId: null
    }, "", location.href);
  }
  if ($("#preview-dialog").open) $("#preview-dialog").close();
}

async function saveFile(event) {
  event.preventDefault();
  const id = Number($("#edit-file-id").value);
  $("#edit-error").textContent = "";
  try {
    const file = state.selected;
    if (!file || Number(file.id) !== id) throw new Error("変更するファイルをもう一度開いてください。");
    if (!canRenameFile(file)) throw new Error("PWで解除したフォルダ内のファイル名だけ変更できます。");
    const name = cleanEditableName($("#edit-name").value);
    if (Number(file.cryptoVersion) === 1) {
      if (!file.fileKey) throw new Error("ファイルの暗号化鍵を解除してください。");
      const expectedMetadata = fileMetadataPrecondition(file);
      const metadata = fileMetadataForStorage(file, file.mediaKind, file.durationSeconds, name);
      const encryptedMetadata = await TRoomCrypto.encryptFileMetadata(metadata, file.fileKey);
      await api(`/files/${id}`, { method: "PATCH", body: JSON.stringify({ ...expectedMetadata, ...encryptedMetadata, fastDisplay: fastDisplayForExistingFile(file, name) }) });
      file.name = metadata.name;
      file.encryptedMetadata = encryptedMetadata.encryptedMetadata;
      file.metadataIv = encryptedMetadata.metadataIv;
    } else {
      await api(`/files/${id}`, { method: "PATCH", body: JSON.stringify({ name }) });
    }
    $("#edit-dialog").close();
    setNotice("ファイル情報を更新しました。");
    invalidateStoredConflicts();
    await loadItems();
  } catch (error) { $("#edit-error").textContent = error.message; }
}

async function deleteSelectedFile() {
  const file = state.selected;
  if (!file || !canTrashFile(file)) return;
  const message = state.session?.canDelete ? `「${file.name}」をゴミ箱へ移動しますか？` : "本当に削除しますか？";
  const confirmed = state.session?.canDelete ? confirm(message) : await confirmSubadminDeletion(message);
  if (!confirmed) return;
  try {
    await api(`/files/${file.id}`, { method: "DELETE", body: "{}" });
    await removeDeviceCopiesForFiles([file]);
    closePreviewForAction();
    setNotice(state.session?.canDelete ? "ゴミ箱へ移動しました。" : "削除しました。");
    invalidateStoredConflicts();
    preserveListingAfterDeletion({ files: [file] });
    if (state.session?.role === "admin") await loadUsage();
  } catch (error) { setNotice(error.message, true); }
}

function confirmSubadminDeletion(message = "本当に削除しますか？") {
  const dialog = $("#delete-confirm-dialog");
  $("#delete-confirm-copy").textContent = message;
  dialog.returnValue = "no";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true });
    dialog.showModal();
  });
}

async function approveDeletionRequest(item) {
  if (!state.session.canReviewDeletion || item.unavailable) return;
  if (!confirm(`「${item.name}」の削除を承認し、ゴミ箱へ移動しますか？`)) return;
  try {
    await api(`/deletion-requests/${item.id}/approve`, { method: "POST", body: "{}" });
    setNotice("削除を承認し、ファイルをゴミ箱へ移動しました。");
    await Promise.all([loadItems(), loadUsage(), loadDeletionRequestCount()]);
  } catch (error) { setNotice(error.message, true); }
}

async function showTrashActions(file) {
  state.selected = { ...file, trashTargetType: "file" };
  $("#trash-file-name").textContent = file.name;
  $("#restore-file-button").disabled = Boolean(file.purgeStarted);
  $("#trash-action-note").textContent = file.purgeStarted ? "完全削除が確定しているため復元できません。処理に失敗した場合は管理者が再試行できます。" : "元に戻すか、完全に削除する操作を選んでください。";
  $("#permanent-delete-button").hidden = !state.session.canDelete;
  $("#trash-dialog").showModal();
}

async function showTrashFolderActions(folder) {
  state.selected = { ...folder, trashTargetType: "folder" };
  $("#trash-file-name").textContent = folder.name;
  $("#restore-file-button").disabled = Boolean(folder.purgeStarted);
  $("#trash-action-note").textContent = folder.purgeStarted ? "配下の完全削除が確定しているため復元できません。残りの処理は次回の実行で続行します。" : "フォルダと、その中にあったデータをまとめて元に戻せます。";
  $("#permanent-delete-button").hidden = true;
  $("#trash-dialog").showModal();
}

async function restoreSelectedFile() {
  const item = state.selected;
  if (!item) return;
  try {
    const isFolder = item.trashTargetType === "folder";
    const result = await api(`/${isFolder ? "folders" : "files"}/${item.id}/restore`, { method: "POST", body: "{}" });
    $("#trash-dialog").close();
    setNotice(isFolder
      ? `フォルダを中身ごと元に戻しました（合計${Number(result.restored || 1).toLocaleString("ja-JP")}件）。`
      : "ファイルを元に戻しました。");
    await Promise.all([loadItems(), loadUsage()]);
  } catch (error) { setNotice(error.message, true); }
}

async function permanentlyDeleteSelectedFile() {
  const file = state.selected;
  if (!file || file.trashTargetType === "folder" || !state.session.canDelete || !confirm("完全に削除すると元に戻せません。削除しますか？")) return;
  try {
    await api(`/files/${file.id}/permanent`, { method: "DELETE", body: "{}" });
    await removeDeviceCopiesForFiles([file]);
    $("#trash-dialog").close();
    setNotice("完全に削除しました。");
    await Promise.all([loadItems(), loadUsage()]);
  } catch (error) { setNotice(error.message, true); }
}

async function emptyTrash() {
  const count = state.files.length + state.folders.length;
  if (!count || !state.session?.canDelete) return;
  if (!confirm(`ゴミ箱内の${count}件をすべて完全に削除します。元に戻せません。続けますか？`)) return;
  const button = $("#empty-trash-button");
  button.disabled = true;
  button.textContent = "削除中 0件";
  try {
    let totalDeleted = 0;
    let expected = 0;
    let failed = 0;
    let remaining = 1;
    while (remaining > 0 && failed === 0) {
      const result = await api("/trash", { method: "DELETE", body: "{}" });
      if (!expected) expected = Number(result.totalFiles || 0) + Number(result.totalFolders || 0);
      totalDeleted += Number(result.deleted || 0) + Number(result.deletedFolders || 0);
      failed += Number(result.failed || 0);
      remaining = Number(result.remaining || 0);
      button.textContent = expected
        ? `削除中 ${Math.min(totalDeleted, expected).toLocaleString("ja-JP")} / ${expected.toLocaleString("ja-JP")}件`
        : `削除中 ${totalDeleted.toLocaleString("ja-JP")}件`;
      if (Number(result.deleted || 0) === 0 && Number(result.deletedFolders || 0) === 0 && remaining > 0) break;
    }
    setNotice(failed || remaining
      ? `${totalDeleted}件を完全に削除しました。削除できなかったデータがあるため、ゴミ箱に残しています。`
      : `${totalDeleted}件を完全に削除しました。` , Boolean(failed || remaining));
    await Promise.all([loadItems(), loadUsage()]);
  } catch (error) {
    setNotice(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "一括削除";
  }
}

function openThumbnailMaintenance() {
  if (state.session?.role !== "admin") return;
  $("#thumbnail-maintenance-scope").textContent = state.folderId
    ? `対象：${$("#view-title").textContent} と、その子フォルダ`
    : "対象：管理者として閲覧できる全フォルダ";
  $("#thumbnail-maintenance-start").textContent = state.folderId ? "このフォルダ以下を点検" : "全フォルダを点検";
  $("#account-dialog").close();
  $("#thumbnail-maintenance-dialog").showModal();
}

function thumbnailMaintenanceCurrent(job) {
  if (job.controller.signal.aborted || state.thumbnailMaintenance !== job
      || state.session?.role !== "admin" || job.scope !== displayCacheScope()
      || job.generation !== state.itemLoadGeneration) throw new DOMException("中止しました", "AbortError");
  TCloudSession.check();
}

function renderThumbnailMaintenance(job, phase = "点検中") {
  $("#thumbnail-maintenance-status").textContent = `${phase}：${job.scanned}ファイル確認／動画${job.videos}件・正常${job.healthy}件・修復${job.repaired}件・未完了${job.failed}件`;
  $("#thumbnail-maintenance-status").dataset.running = String(job.running);
}

async function thumbnailMaintenanceRequest(job, request) {
  for (let attempt = 0; ; attempt++) {
    thumbnailMaintenanceCurrent(job);
    try {
      const result = await request();
      thumbnailMaintenanceCurrent(job);
      if (result instanceof Response && ([408,429].includes(result.status) || result.status >= 500)) {
        const error = new Error(`HTTP ${result.status}`); error.status = result.status; throw error;
      }
      return result;
    } catch (error) {
      thumbnailMaintenanceCurrent(job);
      const transient = error instanceof TypeError || [408,429].includes(error.status) || error.status >= 500;
      if (!transient || attempt >= 2) throw error;
      await new Promise((resolve, reject) => {
        const signal = job.controller.signal;
        const aborted = () => { clearTimeout(timer); reject(new DOMException("中止しました", "AbortError")); };
        const timer = setTimeout(() => { signal.removeEventListener("abort", aborted); resolve(); }, [500,2000][attempt]);
        signal.addEventListener("abort", aborted, {once:true});
        if (signal.aborted) aborted();
      });
    }
  }
}

function recordThumbnailMaintenanceFailure(job, file, reason) {
  thumbnailMaintenanceCurrent(job);
  job.failed++;
  // Display only on this device; never put names or decrypted data in diagnostics.
  if (job.failed <= 100) {
    const item = document.createElement("li");
    item.dataset.fileId = String(file.id);
    item.dataset.codec = file.thumbnailCodec || "";
    // Numeric/stage diagnostics stay in this local report, without media or keys.
    if (file.thumbnailTrace) item.dataset.decodeTrace = JSON.stringify(file.thumbnailTrace);
    item.textContent = `${file.name || `ファイル ${file.id}`}：${reason}`;
    $("#thumbnail-maintenance-failures").append(item);
  }
}

async function inspectMaintenanceThumbnail(job, file) {
  if (!file.hasThumbnail) return false;
  const response = await thumbnailMaintenanceRequest(job, () => TCloudSession.fetch(`${API}/files/${file.id}/thumbnail`, {
    credentials:"same-origin", cache:"no-store", signal:job.controller.signal
  }));
  if (response.status === 404) return false;
  if (!response.ok) { const error = new Error(`HTTP ${response.status}`); error.status=response.status; throw error; }
  const encrypted = await response.arrayBuffer();
  thumbnailMaintenanceCurrent(job);
  const bytes = await TRoomCrypto.decryptThumbnail(encrypted, file.fileKey);
  thumbnailMaintenanceCurrent(job);
  let decoded;
  try {
    decoded = await TCloudUI.decodeThumbnail(new Blob([bytes], {type:"image/webp"}), job.controller.signal);
    thumbnailMaintenanceCurrent(job);
    return !TCloudUI.isBlankVideoFrame(decoded.image);
  } catch (error) {
    if (error.name === "AbortError") throw error;
    return false;
  } finally { if (decoded) URL.revokeObjectURL(decoded.url); }
}

async function repairMaintenanceThumbnail(job, file) {
  let media;
  try {
    thumbnailMaintenanceCurrent(job);
    media = await TCloudMedia.registerMedia(file, file.fileKey, `${API}/files/${file.id}/view`);
    thumbnailMaintenanceCurrent(job);
    const thumbnail = await captureVideoThumbnail(media.url, file, job.controller.signal);
    thumbnailMaintenanceCurrent(job);
    if (!thumbnail) { recordThumbnailMaintenanceFailure(job,file,"動画から有効な画像を取得できません。再生できる端末での再点検が必要です。"); return; }
    const encryptedThumbnail = await TRoomCrypto.encryptThumbnail(thumbnail, file.fileKey);
    thumbnailMaintenanceCurrent(job);
    await thumbnailMaintenanceRequest(job, () => api(`/files/${file.id}/thumbnail`, {
      method:"PUT",body:encryptedThumbnail,rawBody:true,signal:job.controller.signal
    }));
    thumbnailMaintenanceCurrent(job);
    job.repaired++;
    if (job.scope) await TCloudDisplayCache?.putThumbnail?.(job.scope,Number(file.id),String(file.updatedAt||file.createdAt||"1"),thumbnail).catch(()=>{});
    thumbnailMaintenanceCurrent(job);
    await showGeneratedThumbnail(file,thumbnail);
  } finally { if (media) TCloudMedia.releaseMedia(media.token); }
}

async function startThumbnailMaintenance() {
  if (state.thumbnailMaintenance?.running || state.session?.role !== "admin") return;
  if (state.uploading || state.downloadActive || state.offlineActive) {
    $("#thumbnail-maintenance-status").textContent="転送が終わってから点検してください。"; return;
  }
  const job = {controller:new AbortController(),scope:displayCacheScope(),generation:state.itemLoadGeneration,
    folderId:Number(state.folderId)||null,
    running:true,scanned:0,videos:0,healthy:0,repaired:0,failed:0};
  state.thumbnailMaintenance=job;
  resetBackgroundMediaWork();
  $("#thumbnail-maintenance-failures").replaceChildren();
  $("#thumbnail-maintenance-start").disabled=true;
  $("#thumbnail-maintenance-cancel").disabled=false;
  renderThumbnailMaintenance(job);
  let phase="完了";
  try {
    let offset=0;
    const seen=new Set();
    do {
      const params=new URLSearchParams({searchCandidates:"1",kind:"video",filesOnly:"1",pageSize:"250",offset:String(offset),sort:"updated-desc"});
      if (job.folderId) params.set("folderId",String(job.folderId));
      const page=await thumbnailMaintenanceRequest(job,()=>api(`/items?${params}`,{signal:job.controller.signal}));
      thumbnailMaintenanceCurrent(job);
      await hydrateSearchFolderKeyRecords(page.searchFolders||[]);
      thumbnailMaintenanceCurrent(job);
      const files=await hydrateFileRecords(page.files||[],{preserveOrder:true});
      thumbnailMaintenanceCurrent(job);
      const repair=[];
      await mapWithConcurrency(files,4,async file=>{
        thumbnailMaintenanceCurrent(job);
        if (seen.has(Number(file.id))) return;
        seen.add(Number(file.id));job.scanned++;
        if (Number(file.cryptoVersion)===1 && !file.fileKey) recordThumbnailMaintenanceFailure(job,file,"鍵を解除できないため未確認です。");
        else if (file.mediaKind==="video") {
          job.videos++;
          if (Number(file.cryptoVersion)!==1 || !file.fileKey) recordThumbnailMaintenanceFailure(job,file,"この保存形式は自動修復の対象外です。");
          else try {
            if (await inspectMaintenanceThumbnail(job,file)) job.healthy++;
            else repair.push(file);
          } catch (error) {
            if (error.name==="AbortError" || [401,403,419].includes(error.status)) throw error;
            recordThumbnailMaintenanceFailure(job,file,"サムネイルを確認できませんでした。");
          }
        }
        renderThumbnailMaintenance(job);
      });
      for (const file of repair) {
        thumbnailMaintenanceCurrent(job);
        try { await repairMaintenanceThumbnail(job,file); }
        catch(error) {
          if (error.name==="AbortError" || [401,403,419].includes(error.status)) throw error;
          recordThumbnailMaintenanceFailure(job,file,"修復画像を保存できませんでした。");
        }
        renderThumbnailMaintenance(job);
      }
      const next=normalizeNextItemOffset(page.nextFileOffset);
      if (next!==null && next<=offset) throw new Error("一覧の読み込み位置が進みません。");
      offset=next;
    } while(offset!==null);
    if (job.failed) phase="点検終了（未完了あり）";
  } catch(error) {
    job.controller.abort();
    phase=error.name==="AbortError"?"中止":"点検を停止しました";
  } finally {
    job.running=false;
    renderThumbnailMaintenance(job,phase);
    $("#thumbnail-maintenance-start").disabled=false;
    $("#thumbnail-maintenance-cancel").disabled=true;
  }
}

async function openAccountDialog() {
  const dialog = $("#account-dialog");
  dialog.append($("#account-content"));
  if (!dialog.open) dialog.showModal();
  await refreshAccountContent();
}

function syncAccountView() {
  if (folderNavigation) return;
  const active = state.view === "account";
  $("#account-view").hidden = !active;
  $("#content-grid").hidden = active;
  if (!$("#account-dialog").open) (active ? $("#account-view") : $("#account-dialog")).append($("#account-content"));
}

async function refreshAccountContent() {
  $$('[data-view="shares"]').forEach(button => { button.hidden = state.session?.role !== "admin"; });
  $("#batch-rename-action").hidden = state.session?.role !== "admin";
  $("#thumbnail-maintenance-action").hidden = state.session?.role !== "admin";
  const context = currentOfflineContext();
  if (context && navigator.onLine && globalThis.TCloudOffline?.supported()) {
    const entries = await TCloudOffline.listEntries(context.accountScope, context.rootFolderId, { offlineOnly: true }).catch(() => []);
    await syncOfflineSourceRecords(entries, context).catch(() => entries);
  }
  await refreshDeviceStorageSummary();
}

function openBatchRenameDialog() {
  if (state.session?.role !== "admin") return;
  state.batchRenamePlan = null;
  $("#batch-rename-status").textContent = "事前確認を行ってください。";
  $("#batch-rename-preview").hidden = true;
  $("#batch-rename-preview").textContent = "";
  $("#batch-rename-execute").disabled = true;
  $("#account-dialog").close();
  $("#batch-rename-dialog").showModal();
}

const batchRenameVariantRules = [
  [/女子(?:高|校)生/g, "学園風女性"],
  [/女子(?:小|中)学生/g, "学園風女性"],
  [/(?<![A-Za-z0-9])J[SKC](?![A-Za-z0-9])/gi, "学園風女性"],
  [/(?:小|中|高)学生/g, "学園風"],
  [/(?:小|中|高)[●○〇◯・＊*]+生/g, "学園風"],
  [/[●○〇◯・＊*]+学生/g, "学園風女性"],
  [/女[●○〇◯・＊*]+高生/g, "学園風女性"],
  [/(?<![A-Za-z0-9])J[●○〇◯・＊*]+(?![A-Za-z0-9])/gi, "学園風女性"]
];

function applyBatchRenameVariantRules(name) {
  return batchRenameVariantRules.reduce((value, [pattern, replacement]) => value.replace(pattern, replacement), name);
}

async function resolveBatchFolderPath(path, childCache) {
  let parentId = null;
  for (const segment of path) {
    const cacheKey = parentId === null ? "root" : String(parentId);
    let folders = childCache.get(cacheKey);
    if (!folders) {
      const params = new URLSearchParams({ foldersOnly: "1", sort: "name-asc" });
      if (parentId !== null) params.set("folderId", String(parentId));
      const data = await api(`/items?${params}`);
      folders = await hydrateFolderRecords(data.folders || [], { preserveOrder: true });
      childCache.set(cacheKey, folders);
    }
    const matches = folders.filter((folder) => folder.name === segment);
    if (matches.length !== 1) throw new Error(`フォルダを一意に確認できません：${path.join(" / ")}`);
    parentId = Number(matches[0].id);
  }
  return parentId;
}

async function loadBatchFolderFiles(folderId, fileCache) {
  if (!fileCache.has(folderId)) {
    const data = await api(`/items?folderId=${Number(folderId)}&sort=name-asc`);
    fileCache.set(folderId, await hydrateFileRecords(data.files || [], { preserveOrder: true }));
  }
  return fileCache.get(folderId);
}

function normalizeBatchPath(value) {
  if (!Array.isArray(value) || !value.length || value.length > 20) throw new Error("フォルダ場所を確認してください。");
  return value.map((part) => cleanEditableName(part));
}

async function preflightBatchRename() {
  const status = $("#batch-rename-status");
  const execute = $("#batch-rename-execute");
  const preview = $("#batch-rename-preview");
  execute.disabled = true;
  state.batchRenamePlan = null;
  preview.hidden = true;
  preview.textContent = "";
  if (state.session?.role !== "admin" || !state.crypto.adminPrivateKey) {
    status.textContent = "管理者の暗号化鍵を解除してから実行してください。";
    return;
  }
  let definition;
  try { definition = JSON.parse($("#batch-rename-input").value); }
  catch { status.textContent = "処理定義のJSONを確認してください。"; return; }
  const mappings = Array.isArray(definition?.mappings) ? definition.mappings : [];
  const scanPaths = Array.isArray(definition?.scanPaths) ? definition.scanPaths : [];
  if (!mappings.length && !scanPaths.length) { status.textContent = "変更候補がありません。"; return; }
  if (mappings.length > 1000 || scanPaths.length > 100) { status.textContent = "一度に確認できる件数を超えています。"; return; }

  status.textContent = "フォルダと暗号化名称を照合しています…";
  try {
    const childCache = new Map();
    const fileCache = new Map();
    const operations = new Map();
    const already = [];
    const missing = [];
    const collisions = [];
    const normalizedMappings = mappings.map((item) => ({
      path: normalizeBatchPath(item.path),
      before: cleanEditableName(item.before),
      after: cleanEditableName(applyBatchRenameVariantRules(item.after))
    }));
    const grouped = new Map();
    for (const item of normalizedMappings) {
      const key = JSON.stringify(item.path);
      if (!grouped.has(key)) grouped.set(key, { path: item.path, items: [] });
      grouped.get(key).items.push(item);
    }

    for (const group of grouped.values()) {
      const folderId = await resolveBatchFolderPath(group.path, childCache);
      const files = await loadBatchFolderFiles(folderId, fileCache);
      for (const item of group.items) {
        const sources = files.filter((file) => file.name === item.before);
        if (!sources.length) {
          if (files.some((file) => file.name === item.after)) already.push({ ...item, folderId });
          else missing.push({ ...item, folderId });
          continue;
        }
        const occupied = files.some((file) => file.name === item.after && !sources.some((source) => Number(source.id) === Number(file.id)));
        if (occupied) { collisions.push({ ...item, folderId }); continue; }
        for (const file of sources) operations.set(Number(file.id), { file, folderId, path: group.path, before: file.name, after: item.after, reason: "approved" });
      }
    }

    for (const rawPath of scanPaths) {
      const path = normalizeBatchPath(rawPath);
      const folderId = await resolveBatchFolderPath(path, childCache);
      const files = await loadBatchFolderFiles(folderId, fileCache);
      for (const file of files) {
        if (operations.has(Number(file.id))) continue;
        const after = cleanEditableName(applyBatchRenameVariantRules(file.name));
        if (after === file.name) continue;
        if (files.some((other) => Number(other.id) !== Number(file.id) && other.name === after)) {
          collisions.push({ path, before: file.name, after, folderId });
          continue;
        }
        operations.set(Number(file.id), { file, folderId, path, before: file.name, after, reason: "variant" });
      }
    }

    if (missing.length || collisions.length) {
      preview.textContent = [...missing.map((item) => `未検出｜${item.path.join(" / ")}｜${item.before}`), ...collisions.map((item) => `名称衝突｜${item.path.join(" / ")}｜${item.before} → ${item.after}`)].join("\n");
      preview.hidden = false;
      status.textContent = `事前確認で停止しました。未検出 ${missing.length}件・名称衝突 ${collisions.length}件。変更は行っていません。`;
      return;
    }
    const plan = [...operations.values()];
    const variants = plan.filter((item) => item.reason === "variant");
    preview.textContent = variants.map((item) => `${item.path.join(" / ")}｜${item.before} → ${item.after}`).join("\n");
    preview.hidden = variants.length === 0;
    state.batchRenamePlan = { operations: plan, already };
    status.textContent = `事前確認完了：変更 ${plan.length}件（追加検出 ${variants.length}件）・変更済み ${already.length}件・未検出 0件・名称衝突 0件。`;
    execute.disabled = plan.length === 0;
  } catch (error) {
    status.textContent = `事前確認を中止しました：${error.message}`;
  }
}

async function executeBatchRename() {
  const status = $("#batch-rename-status");
  const preflight = $("#batch-rename-preflight");
  const execute = $("#batch-rename-execute");
  const plan = state.batchRenamePlan?.operations || [];
  if (!plan.length || state.session?.role !== "admin") return;
  preflight.disabled = true;
  execute.disabled = true;
  const operationId = `rename_${Date.now()}_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const prepared = [];
  try {
    for (let index = 0; index < plan.length; index++) {
      const operation = plan[index];
      if (!operation.file.fileKey) throw new Error(`暗号化鍵を確認できません：${operation.before}`);
      const expectedMetadata = fileMetadataPrecondition(operation.file);
      const metadata = fileMetadataForStorage(operation.file, operation.file.mediaKind, operation.file.durationSeconds, operation.after);
      const encrypted = await TRoomCrypto.encryptFileMetadata(metadata, operation.file.fileKey);
      prepared.push({ id: Number(operation.file.id), ...expectedMetadata, ...encrypted, fastDisplay: fastDisplayForExistingFile(operation.file, operation.after) });
      if ((index + 1) % 10 === 0 || index + 1 === plan.length) status.textContent = `暗号化中 ${index + 1} / ${plan.length}件`;
    }
    let completed = 0;
    for (let offset = 0; offset < prepared.length; offset += 50) {
      const entries = prepared.slice(offset, offset + 50);
      await api("/files/batch-metadata", { method: "POST", body: JSON.stringify({ operationId, entries }) });
      completed += entries.length;
      status.textContent = `更新中 ${completed} / ${prepared.length}件`;
    }
    status.textContent = `完了：${prepared.length}件を変更しました。変更済みとして照合した${state.batchRenamePlan.already.length}件は再処理していません。処理ID：${operationId}`;
    state.batchRenamePlan = null;
    invalidateStoredConflicts();
    await loadItems();
  } catch (error) {
    status.textContent = `一括変更を停止しました：${error.message}。同じ定義で再度事前確認すると、完了済みは自動で除外されます。`;
  } finally {
    preflight.disabled = false;
    execute.disabled = true;
  }
}

async function refreshDeviceStorageSummary() {
  const context = currentOfflineContext();
  const values = $("#device-storage-values");
  const scope = $("#device-storage-scope");
  const clearCacheButton = $("#clear-device-cache");
  const managerButton = $("#open-offline-manager");
  const permission = $("#device-storage-permission");
  syncOfflineStatusDisplay();
  if (!globalThis.TCloudOffline?.supported()) {
    scope.textContent = "このブラウザは端末保存に対応していません";
    values.hidden = true;
    clearCacheButton.hidden = true;
    managerButton.hidden = true;
    permission.hidden = true;
    return;
  }
  if (!context) {
    scope.textContent = "最上位フォルダを開き、PWを解除すると表示します";
    values.hidden = true;
    clearCacheButton.hidden = true;
    managerButton.hidden = true;
    permission.hidden = true;
    return;
  }
  scope.textContent = `${context.rootFolder.name}・この端末のみ`;
  values.hidden = false;
  try {
    const [summary, estimate, persistent] = await Promise.all([
      TCloudOffline.summary(context.accountScope, context.rootFolderId),
      TCloudOffline.storageEstimate(),
      navigator.storage?.persisted?.().catch(() => false) || false
    ]);
    const cacheLimit = applyPlaybackCacheLimit();
    $("#device-cache-usage").textContent = `${formatBytes(summary.cacheBytes)} / 最大${formatBytes(cacheLimit)}`;
    const expiry = summary.nextExpiry ? `・次回削除 ${formatOfflineExpiry(summary.nextExpiry)}` : "";
    $("#device-offline-usage").textContent = `${summary.offlineCount.toLocaleString("ja-JP")}件・${formatBytes(summary.offlineBytes)}${expiry}`;
    $("#device-storage-available").textContent = estimate.quota ? formatBytes(estimate.available) : "確認できません";
    permission.hidden = false;
    permission.textContent = persistent ? "端末保存の保護：許可済み" : "端末保存の保護：ブラウザ管理";
    clearCacheButton.hidden = summary.cacheBytes <= 0;
    managerButton.hidden = summary.offlineCount <= 0;
  } catch (error) {
    values.hidden = true;
    scope.textContent = error.message;
    clearCacheButton.hidden = true;
    managerButton.hidden = true;
    permission.hidden = true;
  }
}

function playbackCacheLimitStorageKey() {
  const accountScope = offlineAccountScope();
  return `${PLAYBACK_CACHE_LIMIT_KEY}:${accountScope}`;
}

function selectedPlaybackCacheLimit() {
  const stored = Number(localStorage.getItem(playbackCacheLimitStorageKey()));
  return PLAYBACK_CACHE_LIMIT_OPTIONS.includes(stored) ? stored : 1024 * 1024 * 1024;
}

function applyPlaybackCacheLimit() {
  const selected = selectedPlaybackCacheLimit();
  const applied = globalThis.TCloudOffline?.setCacheLimitBytes?.(selected) || selected;
  globalThis.TCloudMedia?.setCacheLimitBytes?.(applied)?.catch?.(() => {});
  if ($("#device-cache-limit")) $("#device-cache-limit").value = String(applied);
  return applied;
}

async function changePlaybackCacheLimit(event) {
  const requested = Number(event.currentTarget.value);
  if (!PLAYBACK_CACHE_LIMIT_OPTIONS.includes(requested)) return;
  localStorage.setItem(playbackCacheLimitStorageKey(), String(requested));
  const applied = applyPlaybackCacheLimit();
  const context = currentOfflineContext();
  if (context) await TCloudOffline.enforceCacheLimit("", -1, context.accountScope);
  await refreshDeviceStorageSummary();
  setNotice(`この端末の再生キャッシュ上限を${formatBytes(applied)}に変更しました。`);
}

async function clearCurrentDeviceCache() {
  const context = currentOfflineContext();
  if (!context || !globalThis.TCloudOffline?.supported()) return;
  if (!confirm("このフォルダの再生キャッシュを端末から削除しますか？\nオフライン保存したファイルは残ります。")) return;
  try {
    const count = await TCloudOffline.clearCache(context.accountScope, context.rootFolderId);
    setNotice(`${count.toLocaleString("ja-JP")}件分の再生キャッシュを端末から削除しました。`);
    await refreshDeviceStorageSummary();
  } catch (error) {
    setNotice(error.message, true);
  }
}

async function openOfflineManager() {
  const context = currentOfflineContext();
  if (!context) {
    setNotice("最上位フォルダを開き、PWを解除してから操作してください。", true);
    return;
  }
  if ($("#account-dialog").open) $("#account-dialog").close();
  $("#offline-manager-scope").textContent = `${context.rootFolder.name}・この端末に保存したファイル`;
  $("#offline-manager-list").innerHTML = '<p class="offline-manager-empty">確認しています…</p>';
  $("#offline-manager-dialog").showModal();
  await loadOfflineManager(context);
}

async function loadOfflineManager(context = currentOfflineContext()) {
  const list = $("#offline-manager-list");
  if (!context) {
    list.innerHTML = '<p class="offline-manager-empty">最上位フォルダのPW解除が必要です。</p>';
    state.offlineManagerEntries = [];
    syncOfflineManagerActions();
    return;
  }
  try {
    let entries = await TCloudOffline.listEntries(context.accountScope, context.rootFolderId, { offlineOnly: true });
    entries = entries.filter((entry) => entry.complete);
    const visible = [];
    for (const entry of entries) {
      try {
        visible.push(await hydrateOfflineEntry(entry, context));
      } catch {
        // 現在解除している最上位フォルダの鍵で復号できない端末データは表示しない。
      }
    }
    visible.sort((a, b) => Number(a.entry.expiresAt || 0) - Number(b.entry.expiresAt || 0));
    state.offlineManagerEntries = visible;
    list.innerHTML = "";
    if (!visible.length) {
      list.innerHTML = '<p class="offline-manager-empty">オフライン保存したファイルはありません。</p>';
    } else {
      for (const item of visible) list.append(createOfflineManagerItem(item));
    }
    syncOfflineManagerActions();
    await refreshDeviceStorageSummary();
  } catch (error) {
    state.offlineManagerEntries = [];
    list.innerHTML = `<p class="offline-manager-empty">${escapeHtml(error.message)}</p>`;
    syncOfflineManagerActions();
  }
}

async function syncOfflineSourceRecords(entries, context) {
  if (!navigator.onLine) return entries;
  const remaining = [];
  for (const entry of entries) {
    try {
      const data = await api(`/files/${Number(entry.fileId)}`);
      const source = data.file;
      const sourceVersion = String(entry.contentVersion ? source?.contentVersion || "" : source?.updatedAt || source?.createdAt || "1");
      const metadataChanged=entry.contentVersion&&String(source?.updatedAt||source?.createdAt||"1")!==String(entry.sourceUpdatedAt);
      if (!source || source.deletedAt || sourceVersion !== String(entry.version) || metadataChanged) {
        await TCloudOffline.removeEntry(entry.id);
      } else {
        remaining.push(entry);
      }
    } catch (error) {
      if ([403, 404].includes(Number(error.status))) await TCloudOffline.removeEntry(entry.id);
      else remaining.push(entry);
    }
  }
  return remaining;
}

async function hydrateOfflineEntry(entry, context) {
  const fileKey = await TRoomCrypto.unlockFileKey({
    wrappedFileKey: entry.rootWrappedFileKey,
    fileKeyIv: entry.rootFileKeyIv
  }, context.rootFolderKey);
  const metadata = await TRoomCrypto.decryptFileMetadata(entry, fileKey);
  return {
    entry,
    file: {
      id: Number(entry.fileId),
      folderId: Number(entry.folderId),
      name: metadata.name,
      mimeType: metadata.mimeType || "application/octet-stream",
      mediaKind: metadata.mediaKind || detectClientKind(metadata.mimeType || "", metadata.name),
      containerType: TCloudMediaFormat.normalizeContainer(metadata.containerType),
      lastModified: Number(metadata.lastModified || 0),
      durationSeconds: normalizeDurationSeconds(metadata.durationSeconds),
      sizeBytes: Number(entry.sizeBytes || 0),
      encryptedSizeBytes: Number(entry.encryptedSizeBytes || 0),
      chunkSizeBytes: Number(entry.chunkSizeBytes || 8 * 1024 * 1024),
      chunkCount: Number(entry.chunkCount || 0),
      cryptoVersion: 1,
      encryptedMetadata: entry.encryptedMetadata,
      metadataIv: entry.metadataIv,
      fileKey,
      updatedAt: entry.sourceUpdatedAt || entry.version,
      contentVersion: entry.contentVersion || null,
      createdAt: entry.completedAt,
      offlineOnly: true,
      offlineAccountScope: entry.accountScope,
      offlineRootFolderId: Number(entry.rootFolderId),
      offlineStorageId: entry.id
    }
  };
}

function createOfflineManagerItem(item) {
  const row = document.createElement("article");
  row.className = "offline-manager-item";
  row.dataset.storageId = item.entry.id;
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.className = "offline-manager-checkbox";
  checkbox.setAttribute("aria-label", `${item.file.name}を選択`);
  const copy = document.createElement("div");
  copy.className = "offline-manager-copy";
  copy.innerHTML = `<strong>${escapeHtml(item.file.name)}</strong><small>${formatBytes(item.file.sizeBytes)}・30日間保存</small>`;
  const actions = document.createElement("div");
  actions.className = "offline-manager-item-actions";
  const openLabel = ["video", "audio"].includes(item.file.mediaKind) ? "オフライン再生" : "開く";
  actions.innerHTML = `<span class="offline-manager-expiry">${escapeHtml(formatOfflineExpiry(item.entry.expiresAt))}まで</span><button class="secondary-button offline-open-button" type="button" data-storage-id="${escapeHtml(item.entry.id)}">${openLabel}</button>`;
  row.append(checkbox, copy, actions);
  return row;
}

async function handleOfflineManagerClick(event) {
  const button = event.target.closest(".offline-open-button");
  const row = event.target.closest(".offline-manager-item");
  if (!row || (!button && event.target.closest("input, button"))) return;
  const storageId = button?.dataset.storageId || row.dataset.storageId;
  const item = state.offlineManagerEntries.find((candidate) => candidate.entry.id === storageId);
  if (!item) return;
  $("#offline-manager-dialog").close();
  await openPreview(item.file);
}

function selectAllOfflineEntries() {
  const boxes = $$("#offline-manager-list .offline-manager-checkbox");
  const shouldSelect = boxes.some((box) => !box.checked);
  boxes.forEach((box) => { box.checked = shouldSelect; });
  syncOfflineManagerActions();
}

function syncOfflineManagerActions() {
  const boxes = $$("#offline-manager-list .offline-manager-checkbox");
  const selected = boxes.filter((box) => box.checked).length;
  $("#offline-select-all").disabled = boxes.length === 0;
  $("#offline-select-all").textContent = boxes.length && selected === boxes.length ? "選択解除" : "すべて選択";
  $("#offline-delete-selected").disabled = selected === 0;
  $("#offline-delete-all").disabled = boxes.length === 0;
}

async function deleteSelectedOfflineEntries() {
  const ids = $$("#offline-manager-list .offline-manager-item").filter((row) => row.querySelector("input")?.checked).map((row) => row.dataset.storageId);
  if (!ids.length || !confirm(`${ids.length.toLocaleString("ja-JP")}件をこの端末のオフライン保存から削除しますか？`)) return;
  await TCloudOffline.removeEntries(ids);
  setNotice(`${ids.length.toLocaleString("ja-JP")}件を端末から削除しました。`);
  await loadOfflineManager();
}

async function deleteAllOfflineEntries() {
  const ids = state.offlineManagerEntries.map((item) => item.entry.id);
  if (!ids.length || !confirm("このフォルダのオフライン保存をすべて端末から削除しますか？")) return;
  await TCloudOffline.removeEntries(ids);
  setNotice(`${ids.length.toLocaleString("ja-JP")}件を端末から削除しました。`);
  await loadOfflineManager();
}

async function removeDeviceCopiesForFiles(files) {
  if (!globalThis.TCloudOffline?.supported() || !state.session) return;
  const accountScope = offlineAccountScope();
  if (!accountScope) return;
  const scopes = state.session.role === "member" ? memberFolderScopes().map((scope) => offlineAccountScope(scope.rootFolderId)) : [accountScope];
  await Promise.all(scopes.flatMap((scope) => (files || []).map((file) => TCloudOffline.removeFile(scope, Number(file.id)).catch(() => 0))));
}

async function removeDeviceCopiesForFolders(folders) {
  if (!globalThis.TCloudOffline?.supported() || !state.session) return;
  const accountScope = offlineAccountScope();
  if (!accountScope) return;
  const topFolders = (folders || []).filter((folder) => folder.parentId == null);
  await Promise.all(topFolders.map((folder) => TCloudOffline.removeRoot(accountScope, Number(folder.id)).catch(() => 0)));
  if (topFolders.length === (folders || []).length) return;
  const context = currentOfflineContext();
  if (!context) return;
  const entries = await TCloudOffline.listEntries(context.accountScope, context.rootFolderId, { offlineOnly: true });
  await syncOfflineSourceRecords(entries, context);
}

function formatOfflineExpiry(value) {
  const date = new Date(Number(value));
  return new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
}

function scheduleUsageLoad() {
  if (state.session?.role !== "admin" || state.usageLoadScheduled) return;
  state.usageLoadScheduled = true;
  const run = () => {
    state.usageLoadScheduled = false;
    if (state.session?.role === "admin") void loadUsage();
  };
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout: 3000 });
  else window.setTimeout(run, 500);
}

function backupJapanTime(value) {
  return value ? new Date(value).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "未確認";
}

function renderBackupHealth(output, data) {
  const labels = { ok: '正常', started: '実行開始', running: '実行中', failed: '失敗', partial: '一部未完了', overdue: '未実行・遅延', prune_failed: '保存済み・世代整理に失敗', unavailable: '状態取得不可', unknown: '状態不明' };
  const services = [{ id: 'diary', label: '日記 D1', ...data.status, available: data.diaryAvailable !== false }, ...(data.services || [])];
  if (!data.serviceBackupsAvailable) services.push({ id: 'services', label: '他サービスのバックアップ', state: 'unavailable', available: false });
  for (const service of services) {
    const section = document.createElement('details');
    section.dataset.backupGroup = service.id;
    const state = service.available === false && !['failed', 'partial', 'prune_failed'].includes(service.state) ? 'unavailable' : service.state || 'unknown';
    section.open = !['ok', 'running'].includes(state);
    section.innerHTML = '<summary>' + escapeHtml(service.label) + '：' + escapeHtml(labels[state] || labels.unknown) + '</summary>';
    const stages = { capture: 'データ取得', daily_save: '日次保存', monthly_save: '月次保存', retention: '世代整理', photos: '写真保存', photo_verification: '写真の再検証', photo_catchup: '写真の追いつき処理', save_or_retention: '保存・世代整理', archive: '監査の長期保管', catchup: '過去分の保管' };
    const reasons = { object_too_large: '単体写真のI/O上限を超えています（通常枠では約42.7MiB超）。個別の保管対応が必要です', snapshot_too_large: '安全な取得上限を超えました。取得方式の見直しが必要です', unsafe_integer: '数値を損失なく保存できないため停止しました', legacy_unverified: '旧形式のため検証できません', schema_review_required: 'データ構造の変更に対応が必要です', source_unavailable: '対象のデータに接続できません', verification_failed: '保存内容の照合に失敗しました', concurrent_write: '同時実行のため次回確認が必要です', operation_failed: '処理に失敗しました', retention_failed: '古い世代の整理に失敗しました', media_incomplete: '写真の保存が未完了です', archive_failed: '長期保管に失敗しました', backlog: '未保管の過去分が残っています' };
    const info = document.createElement('p');
    info.textContent = '最終成功 ' + backupJapanTime(service.lastSuccessAt) + ' ／ 最新実行 ' + backupJapanTime(service.lastAttemptAt)
      + (service.stage ? ' ／ ' + (stages[service.stage] || '処理確認') : '') + (service.reason ? ' ／ ' + (reasons[service.reason] || '詳細を確認してください') : '')
      + (service.pendingCount != null ? ' ／ 未保管 ' + service.pendingCount + (service.pendingCapped ? '件以上' : '件') : '')
      + (service.oldestPendingAt ? ' ／ 最古の未保管 ' + backupJapanTime(service.oldestPendingAt) : '')
      + (service.attempt ? ' ／ 試行 ' + service.attempt + '回' : '')
      + (service.retention === 'indefinite' ? ' ／ 180日超の履歴を期限なしで保管' : '');
    section.append(info);
    for (const [kind, label] of [['daily', '日次'], ['monthly', '月次']]) {
      if (!Array.isArray(service[kind])) continue;
      const group = document.createElement('details');
      group.innerHTML = '<summary>' + label + ' ' + service[kind].length + '世代</summary>';
      for (const object of service[kind]) {
        const row = document.createElement('p');
        row.textContent = object.name + ' ／ ' + formatBytes(object.sizeBytes) + ' ／ ' + backupJapanTime(object.updatedAt);
        group.append(row);
      }
      section.append(group);
    }
    if (service.retention === 'indefinite' && service.available && !service.periods?.length) {
      const empty = document.createElement('p'); empty.textContent = '長期保管分はまだありません。'; section.append(empty);
    }
    if (service.legacy?.length) {
      const row=document.createElement('p'); row.textContent='旧形式 '+service.legacy.length+'世代（未検証・保持中）'; section.append(row);
    }
    for (const period of service.periods || []) {
      const row = document.createElement('p');
      row.textContent = period.month + '保管分 ／ ' + formatBytes(period.bytes) + ' ／ 延べ' + period.rowCount + '件 ／ 対象 ' + backupJapanTime(period.firstAt) + ' 〜 ' + backupJapanTime(period.lastAt);
      section.append(row);
    }
    for (const entry of service.history || []) {
      const row = document.createElement('p');
      row.textContent = backupJapanTime(entry.at) + ' ／ ' + (labels[entry.state === 'succeeded' ? 'ok' : entry.state] || entry.state)
        + (entry.stage ? ' ／ ' + (stages[entry.stage] || '処理確認') : '') + (entry.reason ? ' ／ ' + (reasons[entry.reason] || '詳細を確認してください') : '');
      section.append(row);
    }
    output.append(section);
  }
}

function renderDiaryBackupMount() {
  const panel = $("#diary-backup-mount");
  const visible = Boolean(state.session) && state.view === "all" && !state.query
    && state.backupMount?.type === "diary-backup" && Number(state.folderId) === state.backupMount.folderId;
  panel.hidden = !visible;
  if (!visible) { panel.replaceChildren(); return; }
  if (panel.childElementCount) return;
  // Separate from folder/file cards: never selectable, draggable, shared or
  // submitted to any ordinary cloud mutation API.
  panel.innerHTML = '<details open><summary>バックアップ管理 <small>読み取り専用</small></summary><div class="backup-browser-body"><button type="button" class="secondary-button backup-refresh">最新情報に更新</button><div class="backup-snapshot" aria-live="polite">バックアップ情報を取得しています…</div></div></details>';
  const button = panel.querySelector(".backup-refresh");
  const output = panel.querySelector(".backup-snapshot");
  const session = state.session, mount = state.backupMount;
  const isCurrent = () => output.isConnected && state.session === session && state.backupMount === mount
    && state.view === "all" && !state.query && Number(state.folderId) === mount.folderId;
  const load = async (refresh = false) => {
    if (!isCurrent()) return;
    button.disabled = true;
    const expanded = new Set([...output.querySelectorAll("details[open]")].map(node => node.dataset.backupGroup));
    // Discard previously displayed details before checking current authorization.
    output.textContent = "バックアップ情報を取得しています…";
    try {
      const data = await api(`/diary-backups${refresh ? "?refresh=1" : ""}`);
      if (!isCurrent()) return;
      output.innerHTML = `<dl class="backup-summary"><div><dt>日記 D1の最終保存（日本時間）</dt><dd>${escapeHtml(backupJapanTime(data.lastBackupAt))}</dd></div><div><dt>保管容量（取得済み分）</dt><dd>${formatBytes(data.backupBytes)}</dd></div><div><dt>日記 D1の日次 / 月次</dt><dd>${data.daily.available === false ? "取得不可" : data.daily.objectCount + "世代"} / ${data.monthly.available === false ? "取得不可" : data.monthly.objectCount + "世代"}</dd></div><div><dt>日記の旧世代（保持中）</dt><dd>${(data.legacyDaily?.objectCount || 0) + (data.legacyMonthly?.objectCount || 0) + (data.legacyV7Daily?.objectCount || 0) + (data.legacyV7Monthly?.objectCount || 0)}世代</dd></div><div><dt>日記 D1の保存容量</dt><dd>${data.d1Available === false ? "取得不可" : formatBytes(data.d1Bytes || 0)}</dd></div><div><dt>復元範囲</dt><dd>日記DBのみ。写真本体は日記の保存領域にあり、バックアップ対象外です。</dd></div></dl><p class="backup-observed">集計：${escapeHtml(backupJapanTime(data.observedAt))}（日本時間）・通常は6時間キャッシュ／手動更新は最短1分間隔</p>`;
      if (data.storagePartial) {
        const notice = document.createElement('p');
        notice.textContent = '一部の容量・件数を取得できません。取得できた状態だけを表示しています。';
        output.append(notice);
      }
      renderBackupHealth(output, data);
      for (const [kind, label] of [["daily", "日記の日次バックアップ"], ["monthly", "日記の月次バックアップ"]]) {
        if (data.diaryAvailable === false) break;
        const group = data[kind];
        const section = document.createElement("details");
        section.dataset.backupGroup = kind;
        section.open = expanded.has(kind);
        section.innerHTML = `<summary>${label} <small>${group.available === false ? "容量・件数取得不可" : formatBytes(group.bytes) + "・" + group.objectCount.toLocaleString("ja-JP") + "件"}</small></summary>`;
        const content = document.createElement("div");
        if (group.available === false) {
          content.textContent = 'この区分の容量・件数を取得できません。ほかの区分は引き続き確認できます。';
        } else {
          content.className = "backup-object-list";
          if (!group.objects.length) content.textContent = "バックアップがありません。";
          for (const object of group.objects) {
            const row = document.createElement("article");
            row.className = "backup-object";
            row.innerHTML = `<strong>${escapeHtml(object.name)}</strong><span>${formatBytes(object.sizeBytes)}</span><small>更新 ${escapeHtml(backupJapanTime(object.updatedAt))}（日本時間）・${escapeHtml(object.format || "形式の記録なし")}・DBのみ・写真は対象外</small>`;
            content.append(row);
          }
        }
        section.append(content);
        output.append(section);
      }
      if (refresh) void loadUsage();
    } catch (error) {
      if (!isCurrent()) return;
      if ([401, 403, 419, 423].includes(error.status)) {
        state.backupMount = null;
        renderDiaryBackupMount();
        return;
      }
      output.textContent = "バックアップ情報を取得できませんでした。通常ファイルは引き続き利用できます。";
    } finally { button.disabled = false; }
  };
  button.addEventListener("click", () => { void load(true); });
  void load();
}

async function loadUsage() {
  if (state.session?.role !== "admin") return;
  const scope = displayCacheScope(), session = state.session;
  try {
    const cached = scope ? await TCloudDisplayCache?.getListing?.(scope, "system:usage", legacyDisplayCacheScope()).catch(() => null) : null;
    if (session !== state.session || scope !== displayCacheScope()) return;
    if (cached) renderUsage(cached);
    const usage = await api("/usage");
    if (session !== state.session || scope !== displayCacheScope()) return;
    renderUsage(usage);
    if (scope) TCloudDisplayCache?.putListing?.(scope, "system:usage", usage).catch(() => {});
  } catch {}
}

function renderUsage(usage) {
  $("#usage-text").textContent = formatBytes(usage.activeBytes);
  $("#file-count").textContent = `${Number(usage.activeFileCount || 0).toLocaleString("ja-JP")}ファイル`;
  $("#trash-usage-text").textContent = formatBytes(usage.trashBytes);
  $("#trash-file-count").textContent = `${Number(usage.trashFileCount || 0).toLocaleString("ja-JP")}ファイル`;
  $("#mobile-active-usage").textContent = `${Number(usage.activeFileCount || 0).toLocaleString("ja-JP")}ファイル・${formatBytes(usage.activeBytes)}`;
  $("#mobile-trash-usage").textContent = `${Number(usage.trashFileCount || 0).toLocaleString("ja-JP")}ファイル・${formatBytes(usage.trashBytes)}`;
  const breakdown = `通常ファイル ${formatBytes(usage.cloudBytes ?? usage.activeBytes)} / Backup-data ${usage.backupAvailable ? formatBytes(usage.backupBytes) : "取得できません（合計に未算入）"}`;
  $("#usage-breakdown").textContent = breakdown;
  $("#mobile-usage-breakdown").textContent = breakdown;
}

async function openUsageDetails() {
  if (state.session?.role !== "admin") return;
  if ($("#account-dialog").open) $("#account-dialog").close();
  const dialog = $("#usage-details-dialog");
  const list = $("#usage-details-list");
  list.innerHTML = '<p class="usage-details-empty">集計しています…</p>';
  if (!dialog.open) dialog.showModal();
  try {
    const { backup, folders } = await api("/usage-details");
    list.innerHTML = "";
    if (!folders?.length) {
      list.innerHTML = '<p class="usage-details-empty">最上位フォルダがありません。</p>';
      return;
    }
    for (const folder of folders) {
      const row = document.createElement("article");
      row.className = "usage-details-row";
      row.innerHTML = `<strong>${escapeHtml(folder.name || "名称なし")}</strong><span>${formatBytes(folder.sizeBytes)}</span><small>${Number(folder.fileCount || 0).toLocaleString("ja-JP")}ファイル</small>`;
      if (Number(folder.id) === backup?.folderId) {
        const detail = document.createElement("small");
        if (backup.available) {
          const diaryDetails = backup.diaryAvailable === false
            ? "日記のバックアップ情報を取得できませんでした"
            : `日記の日次 ${formatBytes(backup.daily.bytes)} / 月次 ${formatBytes(backup.monthly.bytes)}`;
          detail.textContent = `バックアップ保管 ${formatBytes(backup.backupBytes)}（${diaryDetails}）・集計 ${backupJapanTime(backup.observedAt)}`;
        } else {
          detail.textContent = "バックアップ情報を取得できませんでした（通常ファイル容量のみ表示）";
        }
        row.append(detail);
      }
      list.append(row);
    }
  } catch (error) {
    list.innerHTML = `<p class="usage-details-empty">${escapeHtml(error.message)}</p>`;
  }
}

async function loadDeletionRequestCount() {
  try {
    const data = await api("/deletion-requests");
    const count = Number(data.count || 0);
    for (const id of ["#desktop-request-count", "#mobile-request-count"]) {
      const badge = $(id);
      badge.textContent = count > 99 ? "99+" : String(count);
      badge.hidden = count === 0;
    }
    if (count > 0 && state.view !== "requests") setNotice(`削除申請が${count}件あります。`);
  } catch {}
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers);
  if (!options.rawBody) headers.set("Content-Type", "application/json");
  const response = await TCloudSession.fetch(`${API}${path}`, { ...options, headers, credentials: "same-origin" });
  const type = response.headers.get("Content-Type") || "";
  const data = type.includes("application/json") ? await response.json().catch(error => {
    TCloudSession.isNetworkError?.(error, response);
    throw error;
  }) : null;
  if (!response.ok) {

    const error = new Error(data?.error || `通信に失敗しました（${response.status}）`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function handleError(error) { setNotice(error.message, true); }
function showLoginError(message) { $("#login-error").textContent = message; }
function setNotice(message, error = false) { const node = $("#notice"); node.textContent = message; node.style.color = error ? "#b63f46" : ""; }
function kindSymbol(kind) { return TCloudUI.icon(kind); }
function kindLabel(kind) { return ({ image: "写真", video: "動画", audio: "音声", document: "書類", other: "ファイル" })[kind] || "ファイル"; }
function usesSquareFileCard(file) { return file?.mediaKind === "image" || file?.mediaKind === "video"; }
function previewDateDetails(file) {
  const editableDocument = /\.(?:doc|docx|docm|dot|dotx|xls|xlsx|xlsm|xlsb|ods|odt|ppt|pptx|pptm|odp|rtf|txt|csv|tsv)$/i.test(String(file?.name || ""))
    || /(?:msword|wordprocessingml|excel|spreadsheetml|powerpoint|presentationml|opendocument\.(?:text|spreadsheet|presentation)|text\/(?:plain|csv|tab-separated-values))/i.test(String(file?.mimeType || ""));
  return editableDocument
    ? { label: "更新日", value: file?.updatedAt || file?.createdAt }
    : { label: "保存日", value: file?.createdAt };
}
function detectClientKind(mime, name) {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/") || /\.(mp4|m4v|flv|mkv|mov|avi|webm|mpg|mpeg|mxf|gxf|lxf|3gp|ts|m2ts|mts)$/i.test(name)) return "video";
  if (mime.startsWith("audio/") || /\.(m4a|mp3|wav|aac|flac|ogg)$/i.test(name)) return "audio";
  if (/\.(pdf|docx?|xlsx?|pptx?|txt|csv)$/i.test(name)) return "document";
  return "other";
}
function isBlockedClientFile(file) {
  return /\.(exe|msi|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|wsh|reg|apk|app|dmg|pkg)$/i.test(file.name)
    || ["application/x-msdownload", "application/x-sh", "application/x-executable"].includes(file.type);
}
function cleanEditableName(value) {
  const name = String(value || "").trim().replace(/[\u0000-\u001f\u007f]/g, "");
  if (!name || name.length > 240 || name === "." || name === "..") throw new Error("名前を確認してください。");
  return name;
}
function formatBytes(bytes) { const value = Number(bytes || 0); if (value < 1024) return `${value} B`; const units = ["KB", "MB", "GB", "TB"]; let size = value / 1024; let i = 0; while (size >= 1024 && i < units.length - 1) { size /= 1024; i++; } return `${size >= 100 ? size.toFixed(0) : size >= 10 ? size.toFixed(1) : size.toFixed(2)} ${units[i]}`; }
function normalizeDurationSeconds(value) { const seconds = Number(value); return Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.round(seconds)) : null; }
function formatMediaDuration(value) { const total = normalizeDurationSeconds(value); if (!total) return ""; const hours = Math.floor(total / 3600); const minutes = Math.floor((total % 3600) / 60); const seconds = total % 60; return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}` : `${minutes}:${String(seconds).padStart(2, "0")}`; }
function formatMediaDetails(file) { const media = ["video", "audio"].includes(file?.mediaKind); const duration = media ? formatMediaDuration(file.durationSeconds) : ""; if (duration) return `${formatBytes(file.sizeBytes)}・${duration}`; if (media && file?.durationPending) return `${formatBytes(file.sizeBytes)}・確認中`; if (media && file?.durationUnavailable) return `${formatBytes(file.sizeBytes)}・時間不明`; return formatBytes(file?.sizeBytes); }
function formatDate(value) { if (!value) return "—"; const date = new Date(String(value).replace(" ", "T") + (String(value).includes("Z") ? "" : "Z")); return new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "short", day: "numeric" }).format(date); }
function formatDateTime(value) { if (!value) return "—"; const date = new Date(String(value).replace(" ", "T") + (String(value).includes("Z") ? "" : "Z")); return new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date); }
function formatEpoch(value) { const date = new Date(Number(value) * 1000); return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(date) : "—"; }
function localDateTimeValue(value) { const date = new Date(value); const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000); return local.toISOString().slice(0, 16); }
async function copyText(value, successMessage = "コピーしました。") {
  if (!value) throw new Error("コピーする内容がありません。");
  await navigator.clipboard.writeText(value);
  setNotice(successMessage);
}
function escapeHtml(value) { return String(value).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]); }
function debounce(fn, delay) { let timer; return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), delay); }; }
