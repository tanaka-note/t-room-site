(() => {
  const scriptUrl = new URL(document.currentScript.src);
  if(/^\/diary\/photo-encryption-migration\/?$/.test(location.pathname)) {
    import(new URL(`diary-existing-photo-migration.js${scriptUrl.search}`,scriptUrl).href).then(module=>module.mountPhotoMigration()).catch(()=>{
      document.querySelector('#boot-view').hidden=true;
      document.querySelector('#login-view').hidden=false;
      document.querySelector('#passkey-login').disabled=true;
      document.querySelector('#login-message').textContent='写真移行画面を開けませんでした。ページを開き直してください。';
    });
    return;
  }
  const navigationType = window.performance.getEntriesByType("navigation")[0]?.type;
  // Establish a fresh page's origin before any authentication/data wait or input.
  // Reload and history navigation keep their existing restoration semantics.
  if (navigationType !== "back_forward" && navigationType !== "reload") {
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  } else if (window.history.state?.troomDiaryReturnView?.routePath === window.location.pathname
    && "scrollRestoration" in window.history) {
    // The runtime verifies account/household before using this snapshot.
    window.history.scrollRestoration = "manual";
  }
  const button = document.querySelector("#passkey-login");
  const bootView = document.querySelector("#boot-view");
  const loginView = document.querySelector("#login-view");
  const message = document.querySelector("#login-message");
  const installDialog = document.querySelector("#install-app-dialog");
  const installButtons = [...document.querySelectorAll(".install-app-button")];
  const closeButtons = [...installDialog.querySelectorAll("[data-close-dialog]")];
  const events = new AbortController();
  const initialScrollIntent = { interrupted: false };
  for (const type of ["wheel", "touchmove", "pointerdown"]) {
    window.addEventListener(type, () => { initialScrollIntent.interrupted = true; },
      { passive: true, capture: true, signal: events.signal });
  }
  window.addEventListener("keydown", event => {
    if (!event.ctrlKey && !event.metaKey && !event.altKey
      && !event.target.closest?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])")
      && ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key)) {
      initialScrollIntent.interrupted = true;
    }
  }, { signal: events.signal });
  let deferredInstallPrompt = null;
  let runtimePromise;
  const scripts = new Map();

  function showLogin(text = "") {
    if ("scrollRestoration" in window.history) window.history.scrollRestoration = "auto";
    document.querySelector("#app-view").hidden = true;
    bootView.hidden = true;
    loginView.hidden = false;
    message.textContent = text;
    button.focus();
  }

  async function api(path, body, headers={}, signal) {
    const response = await fetch(`/diary/api${path}`, {
      method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", signal,
      headers: { ...headers,...(body ? { "Content-Type": "application/json", "X-Diary-Request": "1" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || "日記を読み込めませんでした。"),{status:response.status});
    return result;
  }

  function loadScript(name) {
    if (scripts.has(name)) return scripts.get(name);
    const pending = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = new URL(`${name}${scriptUrl.search}`, scriptUrl).href;
      script.onload = resolve;
      script.onerror = () => { scripts.delete(name); script.remove(); reject(new Error("日記を読み込めませんでした。もう一度お試しください。")); };
      document.head.append(script);
    });
    scripts.set(name, pending);
    return pending;
  }

  async function prepareLogin(session,authentication) {
    let preparationMessage,startupProfile;
    if(authentication&&session.encryption) {
      try {
        const preparation=await import(new URL(`diary-key-preparation.js${scriptUrl.search}`,scriptUrl).href);
        ({startupProfile}=await preparation.prepareDiaryKeys((path,options={})=>api(path,options.body,options.headers,options.signal),session,authentication,()=>{},progress=>{message.textContent=preparation.diaryMigrationMessage(progress);},{reusePreparedProfile:true}));
      }catch(error){if(session.encryption.enabled||error.migrationPending||error.sessionChanged||[401,403].includes(error.status))throw error;preparationMessage='日記は利用できますが、暗号化の利用準備を完了できませんでした。対応するパスキーで次回ログイン時に再試行します。';}
    }
    return {preparationMessage,startupProfile};
  }

  function loadRuntime() {
    // Only enterDiary calls this, after a successful session/handoff response.
    // Importing modules does not start protected reads or show the app.
    if (!runtimePromise) {
      runtimePromise = Promise.all([
        loadScript("dialog-navigation.js"), loadScript("troom-date-picker.js"),
        import(new URL(`diary.js${scriptUrl.search}`, scriptUrl).href)
      ]).catch(error => { runtimePromise = null; throw error; });
    }
    return runtimePromise;
  }

  async function enterDiary(session,authentication=null) {
    if(!authentication&&session.isGlobalOwner&&session.encryption?.phase==='migrating') {
      showLogin('日記の暗号化を再開します。パスキーでログインしてください。');return;
    }
    // Start independent asset loads while preparing keys. Settle every branch
    // before clearing PRF or accepting a retry, including when an asset fails.
    const ready=await Promise.allSettled([
      prepareLogin(session,authentication),loadRuntime(),
      session.encryption?.enabled?import(new URL(`diary-encryption.js${scriptUrl.search}`,scriptUrl).href):Promise.resolve(null)
    ]);
    const failure=ready.find(result=>result.status==='rejected');if(failure)throw failure.reason;
    const {preparationMessage,startupProfile}=ready[0].value,[, , runtime]=ready[1].value;
    let encryptionRuntime=null;
    if(session.encryption?.enabled){const encryption=ready[2].value||await import(new URL(`diary-encryption.js${scriptUrl.search}`,scriptUrl).href);encryptionRuntime=await encryption.startEncryptedDiary(session,authentication,startupProfile);}
    if (installDialog.open) installDialog.close();
    await runtime.startDiary(session, deferredInstallPrompt, () => {
      button.disabled = false;
      button.removeAttribute("aria-busy");
      button.querySelector(".passkey-login-label").textContent = "パスキーでログイン";
      events.abort();
      return deferredInstallPrompt;
    },initialScrollIntent,encryptionRuntime,preparationMessage);
  }

  button.addEventListener("click", async () => {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    button.querySelector(".passkey-login-label").textContent = "確認中…";
    message.textContent = "";
    let authentication;
    try {
      authentication = await TRoomPasskeys.authenticate("diary", links => TRoomPasskeys.chooseLinkDialog(links, "diary"));
      const session = await api("/passkey/handoff", { handoffToken: authentication.handoff.handoffToken });
      await enterDiary(session,authentication);
    } catch (error) {
      if (events.signal.aborted) return;
      showLogin(/ID・パスワード/.test(error.message)
        ? "パスキーを利用できるブラウザで開いてください。復旧が必要な場合は管理者へご相談ください。"
        : error.message);
    } finally {
      authentication?.prfOutput?.fill(0);
      if(authentication){authentication.diaryPrivateKeys=null;authentication.diaryPreparedKeys=null;}
      if (!events.signal.aborted) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
        button.querySelector(".passkey-login-label").textContent = "パスキーでログイン";
      }
    }
  }, { signal: events.signal });

  function updateInstallButtons() {
    const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    installButtons.forEach(button => { button.hidden = standalone; });
  }
  window.addEventListener("beforeinstallprompt", event => {
    event.preventDefault(); deferredInstallPrompt = event;
  }, { signal: events.signal });
  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null; updateInstallButtons();
  }, { signal: events.signal });
  installButtons.forEach(button => button.addEventListener("click", async () => {
    if (deferredInstallPrompt) {
      const prompt = deferredInstallPrompt; deferredInstallPrompt = null;
      await prompt.prompt(); await prompt.userChoice.catch(() => null);
    } else installDialog.showModal();
  }, { signal: events.signal }));
  closeButtons.forEach(button => button.addEventListener("click", () => installDialog.close(), { signal: events.signal }));
  document.addEventListener("troom:before-auto-update", event => {
    if (button.disabled || document.querySelector("dialog[open]")) event.preventDefault();
  }, { signal: events.signal });
  updateInstallButtons();
  (async () => {
    if (/^#hdd-photo-sync=[A-Za-z0-9_-]{1,2400}$/.test(location.hash)) {
      showLogin("HDDの日記写真同期を登録するため、全体オーナーのパスキーを使ってログインしてください。");
      return;
    }
    try {
      const session = await api("/session");
      if (session.authenticated) await enterDiary(session);
      else showLogin();
    } catch (error) { showLogin(error.message); }
  })();
})();
