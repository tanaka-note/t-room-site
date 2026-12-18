(() => {
  const state = {
    session: null,
    deviceKeys: null,
    expiryTimer: null,
    accounts: [],
    summary: null,
    summaryGeneration: 0,
    summaryController: null,
    distributionController: null,
    uncertainOperationView: null,
    entryInitialSnapshot: null,
    dateDraft: null,
    dateWheelTarget: null,
    dateWheelMode: "date",
    dateWheelTimers: {}
  };
  const el = Object.fromEntries([...document.querySelectorAll("[id]")].map((node) => [node.id, node]));
  const integerFormat = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 });
  const documentLabels = { invoice: "請求書", payment_notice: "支払通知書" };
  const categoryLabels = { purchase: "買い物", discount: "値引き", income: "入金", offset: "相殺", other: "その他" };
  const categoryOptions = {
    invoice: ["purchase", "discount", "income", "offset", "other"],
    payment_notice: ["purchase", "offset", "income", "other"]
  };
  const legacyMode = new URLSearchParams(location.search).get("maintenance") === "legacy";
  const dialogs = TroomDialogNavigation.create({ key: "troomBillingDialogs" });
  const settlementDirectionLabels = { incoming: "入金", outgoing: "着金" };
  const settlementMethodLabels = {
    bank_transfer: "振込", cash: "現金", offset: "相殺", other: "その他", unspecified: "未設定"
  };
  const uncertainOperationMessage = "ログイン状態が終了しました。操作が保存されている可能性があります。再ログイン後に明細をご確認ください。確認前に同じ操作を繰り返さないでください。";
  const sessionEvents = typeof BroadcastChannel === "function" ? new BroadcastChannel("tlain-billing-session") : null;
  document.addEventListener("DOMContentLoaded", initialize);

  async function initialize() {
    bindEvents();
    el["month-input"].value = japanToday().slice(0, 7);
    el["print-date"].textContent = formatDateJp(japanToday());
    await resumeSession();
  }

  async function resumeSession() {
    el["boot-view"].setAttribute("aria-busy", "true");
    el["boot-message"].textContent = "安全なログイン状態を確認しています…";
    el["boot-retry"].hidden = true;
    try {
      const session = await api("/session");
      if (!session.authenticated) {
        showLogin();
        void importBillingModule("billing-device-keys.mjs")
          .then(deviceKeys => deviceKeys.clearBillingDeviceKeys()).catch(() => {});
        return;
      }
      if (legacyMode) return showLogin();
      if (session.encrypted) {
        if (!session.keySession) return showLogin();
        state.session = session;
        const [startup, deviceKeys, { encryptedBillingApp }] = await Promise.all([
          api("/encryption/startup"), importBillingModule("billing-device-keys.mjs"), importBillingModule("billing-encrypted-app.mjs")
        ]);
        if (state.session !== session) return;
        state.deviceKeys = deviceKeys;
        const keys = await deviceKeys.loadBillingDeviceKeys(session, startup);
        if (state.session !== session) return;
        if (!keys) return showLogin();
        state.encryptedApp = encryptedBillingApp(api, session, keys, startup);
      }
      await enterApp(session);
    } catch (error) {
      showLogin();
      if (error instanceof TypeError || error.status >= 500) {
        el["login-view"].hidden = true;
        el["boot-view"].hidden = false;
        el["boot-view"].setAttribute("aria-busy", "false");
        el["boot-message"].textContent = "ログイン状態を確認できませんでした。通信状態を確認して再試行してください。";
        el["boot-retry"].hidden = false;
        el["boot-retry"].focus();
      } else if (error.status !== 401) {
        el["login-error"].textContent = error.message;
      }
    }
  }

  function updateSessionExpiry(session, expiresAt) {
    if (!session?.keySession || state.session !== session || !Number.isSafeInteger(expiresAt) || expiresAt < session.expiresAt) return;
    const extended = expiresAt > session.expiresAt;
    session.expiresAt = expiresAt;
    if (extended) void state.deviceKeys?.renewBillingDeviceKeys({ ...session });
    clearTimeout(state.expiryTimer);
    state.expiryTimer = setTimeout(() => void checkDeviceSession(), Math.max(0, expiresAt * 1000 - Date.now()));
  }

  async function checkDeviceSession() {
    const session = state.session;
    if (!session?.keySession) return;
    try {
      const current = await api("/session");
      if (state.session !== session) return;
      if (current.keySession === session.keySession && current.expiresAt * 1000 > Date.now()) return updateSessionExpiry(session, current.expiresAt);
    } catch (error) {
      if (state.session !== session || (error.status !== 401 && session.expiresAt * 1000 > Date.now())) return;
    }
    void state.deviceKeys?.clearBillingDeviceKeys(session.keySession);
    showLogin();
  }

  function bindEvents() {
    el["boot-retry"].addEventListener("click", resumeSession);
    sessionEvents?.addEventListener("message", event => {
      if (state.session?.keySession && event.data === state.session.keySession) showLogin();
    });
    window.addEventListener("pageshow", event => { if (event.persisted) void checkDeviceSession(); });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) void checkDeviceSession(); });
    TRoomDatePicker.setNavigation(dialogs);
    dialogs.register("entry-dialog", { guard: canCloseEntry });
    dialogs.register("settlements-dialog", {
      capture: () => ({ account: state.summary?.account.id, month: state.summary?.month }),
      restore: saved => !!state.session && saved.account === state.summary?.account.id && saved.month === state.summary?.month
    });
    dialogs.register("logs-dialog", {
      restore: () => {
        if (!state.session) return false;
        void loadLogs();
        requestAnimationFrame(resetLogsPosition);
        return true;
      },
      onClose: () => {
        logsRequest++;
        el["logs-account-filter"].value = "";
        el["logs-body"].replaceChildren();
        resetLogsPosition();
      }
    });
    dialogs.register("date-wheel-dialog", { backdrop: applyDateWheel, onClose: () => { state.dateWheelTarget = null; state.dateWheelMode = "date"; } });
    document.addEventListener("troom:before-auto-update", (event) => {
      if (state.legacyBusy || document.querySelector("dialog[open]")) event.preventDefault();
    });
    el["passkey-login"].addEventListener("click", loginWithPasskey);
    el["logout-button"].addEventListener("click", logout);
    el["legacy-logout"].addEventListener("click", logout);
    el["legacy-verify"].addEventListener("click", verifyLegacyBackups);
    el["legacy-cleanup-form"].addEventListener("submit", cleanLegacyPlaintext);
    bindMonthInput(el["month-input"]);
    el["month-input"].addEventListener("change", loadSummary);
    el["account-select"].addEventListener("change", changeAccount);
    el["document-filter"].addEventListener("change", renderSummary);
    el["print-button"].addEventListener("click", () => window.print());
    el["new-entry-button"].addEventListener("click", () => openEntryDialog());
    el["logs-button"].addEventListener("click", openLogs);
    el["logs-account-filter"].addEventListener("change", loadLogs);
    el["entry-document-type"].addEventListener("change", () => updateCategoryOptions());
    el["entry-category"].addEventListener("change", updateEntryMode);
    el["entry-amount"].addEventListener("input", (event) => {
      if (!event.isComposing) formatYenInput(el["entry-amount"], false);
    });
    el["entry-amount"].addEventListener("compositionend", () => formatYenInput(el["entry-amount"], false));
    el["today-button"].addEventListener("click", setEntryDateToToday);
    bindDateInput(el["entry-date"]);
    el["date-wheel-cancel"].addEventListener("click", closeDateWheel);
    el["date-wheel-done"].addEventListener("click", applyDateWheel);

    bindDateWheel(el["date-wheel-year"], "year");
    bindDateWheel(el["date-wheel-month"], "month");
    bindDateWheel(el["date-wheel-day"], "day");
    el["entry-form"].addEventListener("submit", saveEntry);
    document.querySelectorAll("[data-close-dialog]").forEach((button) => button.addEventListener("click", () => {
      if (button.dataset.closeDialog === "entry-dialog") {
        closeEntryDialog();
        return;
      }
      dialogs.close(button.dataset.closeDialog);
    }));

    el["entries-body"].addEventListener("click", handleEntryAction);
    el["settlements-card"].addEventListener("click", openSettlements);
    el["settlements-body"].addEventListener("click", handleSettlementAction);
  }

  async function loginWithPasskey() {
    const button = el["passkey-login"];
    el["login-error"].textContent = "";
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    el["passkey-login-label"].textContent = "確認中…";
    const modules = importBillingModules();
    // Load the cryptography while the native passkey prompt is running.
    modules.catch(() => {});
    let authentication;
    try {
      authentication = await TRoomPasskeys.authenticate("billing", choosePasskeyLink);
      const session = await api("/passkey/handoff", { method: "POST", body: { handoffToken: authentication.handoff.handoffToken } });
      el["passkey-login-label"].textContent = "台帳を読み込み中…";
      const preparation = session.prepareEncryptionKey ? await prepareEncryptedSession(session,authentication,modules) : null;
      if (preparation?.maintenance) return;
      await enterApp(session);
      if (preparation?.distribute && state.session === session) {
        void distributeAfterLogin(preparation.distribute,authentication.prfOutput.slice());
      }
      if (preparation?.staged) setSummaryStatus("暗号化した台帳を保存しました。バックアップの復元確認後に切り替わります。");
    } catch (error) {
      el["login-error"].textContent = error.message;
    } finally {
      authentication?.prfOutput?.fill(0);
      button.disabled = false;
      button.removeAttribute("aria-busy");
      el["passkey-login-label"].textContent = "パスキーでログイン";
    }
  }

  async function choosePasskeyLink(links) {
    return TRoomPasskeys.chooseLinkDialog(links, "billing");
  }

  function importBillingModule(name) {
    const assetVersion = document.querySelector('meta[name="troom-app-build"]')?.content ?? "";
    return import(`${basePath()}/${name}?v=${encodeURIComponent(assetVersion)}`);
  }

  function importBillingModules() {
    const assetVersion = document.querySelector('meta[name="troom-app-build"]')?.content ?? "";
    return Promise.all([
      importBillingModule("billing-key-client.mjs"),
      importBillingModule("billing-encrypted-app.mjs"),
      import(`/cloud/crypto-vault.js?v=${encodeURIComponent(assetVersion)}`)
    ]);
  }

  async function prepareEncryptedSession(session, authentication, modules) {
    const startupQuery = legacyMode ? "?maintenance=legacy" : "";
    state.session = session;
    const [startup, [{ prepareBillingVault }, { encryptedBillingApp, refreshBillingGrants, prepareLegacyLedgerKeys }]] = await Promise.all([
      api(`/encryption/startup${startupQuery}`), modules
    ]);
    const { status, vaultContext } = startup;
    const keys = await prepareBillingVault(api,authentication,vaultContext);
    if (legacyMode) {
      if (!status.canMaintain) throw new Error("暗号化後の旧バックアップは第一管理者が操作できます。");
      const { prepareBillingLegacyMaintenance } = await importBillingModule("billing-checkpoint-restore.mjs");
      const client = await prepareBillingLegacyMaintenance(api, keys, authentication);
      renderLegacyStatus(await client.status());
      state.legacyMaintenance = client;
      el["login-view"].hidden = true;
      el["legacy-view"].hidden = false;
      el["legacy-verify"].focus();
      return { maintenance:true };
    }
    let staged = null;
    if (status.canStage) {
      const { stageBillingMigration } = await importBillingModule("billing-migration-client.mjs");
      const restore = status.checkpointEnabled ? (await importBillingModule("billing-checkpoint-restore.mjs")).restoreBillingCheckpoint : null;
      staged = await stageBillingMigration(api,keys,authentication,(count,total) => {
        el["passkey-login-label"].textContent = `暗号化を準備中（${count}/${total}）`;
      },{ restore,activate:status.canActivate });
    }
    if (status.mode === "encrypted" || staged?.activated) {
      const needsOwnGrant = keys.primaryOwner && startup.view
        && !startup.view.scope.grants.some(grant => grant.keySource === "billing" || keys.cloud);
      // A newly prepared administrator passkey needs its own grant before it
      // can open the first ledger. Established administrators can open it first.
      if (needsOwnGrant) {
        await refreshBillingGrants(api,authentication);
        startup.view = null;
      }
      state.encryptedApp?.close();
      if (session.keySession && startup.generation) {
        const deviceKeys = await importBillingModule("billing-device-keys.mjs");
        let legacyLedgerKeys = new Map();
        if (keys.cloud) {
          // The member can only access the ledger already in the startup response.
          let scopes = [startup.view?.scope].filter(Boolean);
          if (keys.primaryOwner) {
            try { scopes = (await api("/encryption/ledgers")).ledgers; }
            catch (error) { if (error.status === 401 || error.name === "AbortError") throw error; }
          }
          legacyLedgerKeys = await prepareLegacyLedgerKeys(scopes, keys.cloud);
        }
        if (state.session !== session) throw new Error("ログイン状態が変わりました。");
        state.deviceKeys = deviceKeys;
        await deviceKeys.saveBillingDeviceKeys(session,startup,keys,legacyLedgerKeys);
      }
      if (state.session !== session) throw new Error("ログイン状態が変わりました。");
      state.encryptedApp = encryptedBillingApp(api,session,keys,startup);
      return { distribute:keys.primaryOwner && !needsOwnGrant ? refreshBillingGrants : null };
    }
    return { staged:Boolean(staged) };
  }

  async function distributeAfterLogin(distribute, prfOutput) {
    const controller = new AbortController();
    state.distributionController?.abort();
    state.distributionController = controller;
    const notice = el["billing-key-status"];
    try {
      await distribute(api,{ prfOutput },controller.signal);
    } catch {
      if (!controller.signal.aborted && state.distributionController === controller) {
        notice.textContent = "暗号鍵を配布できませんでした。配布を再開するには、パスキーでログインし直してください。";
        notice.hidden = false;
      }
    } finally {
      prfOutput.fill(0);
      if (state.distributionController === controller) state.distributionController = null;
    }
  }

  function renderLegacyStatus({ entries, settlements, openingBalances, auditDetails, cleanedAt }) {
    const when = cleanedAt
      ? new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo" })
        .format(new Date(cleanedAt.replace(" ", "T") + "Z")) + "（日本時間）"
      : null;
    el["legacy-counts"].textContent = when
      ? `現行DBの平文原本を整理済み（${when}）。`
      : `現行DBに残る平文原本は明細${entries}件、入出金${settlements}件、開始残高${openingBalances}件、操作ログの詳細${auditDetails}件です。`;
    return !cleanedAt;
  }

  async function legacyAction(action) {
    const client = state.legacyMaintenance;
    if (!client || state.legacyBusy) return;
    el["legacy-error"].textContent = "";
    state.legacyBusy = true;
    for (const id of ["legacy-verify", "legacy-cleanup", "legacy-logout"]) el[id].disabled = true;
    try {
      await action(client);
    } catch (error) {
      if (state.legacyMaintenance === client) {
        el["legacy-error"].textContent = error.status ? error.message : "照合に失敗しました。保存済みの世代から再開できます。";
      }
    } finally {
      state.legacyBusy = false;
      for (const id of ["legacy-verify", "legacy-cleanup", "legacy-logout"]) el[id].disabled = false;
    }
  }

  function verifyLegacyBackups() {
    return legacyAction(async client => {
      el["legacy-cleanup-form"].hidden = true;
      el["legacy-confirmation"].value = "";
      el["legacy-progress"].textContent = "旧バックアップを確認中…";
      const { generations, unreferencedParts } = await client.verify((count, total) => {
        el["legacy-progress"].textContent = `バックアップを復元確認中（${count}/${total}世代）`;
      });
      const leftovers = unreferencedParts ? `世代から参照されていない分割ファイルが${unreferencedParts}件あります。` : "";
      el["legacy-progress"].textContent = `${generations}世代を暗号化し、復元を確認しました。${leftovers}`;
      el["legacy-cleanup-form"].hidden = !renderLegacyStatus(await client.status());
    });
  }

  function cleanLegacyPlaintext(event) {
    event.preventDefault();
    return legacyAction(async client => {
      const confirmation = el["legacy-confirmation"].value;
      if (confirmation !== "平文原本を整理") {
        el["legacy-error"].textContent = "「平文原本を整理」と入力してください。";
        return;
      }
      renderLegacyStatus(await client.cleanup(confirmation));
      el["legacy-confirmation"].value = "";
      el["legacy-cleanup-form"].hidden = true;
    });
  }

  async function logout() {
    state.distributionController?.abort();
    dialogs.reset();
    const context = state.session?.keySession;
    if (context) {
      await state.deviceKeys?.clearBillingDeviceKeys(context);
      sessionEvents?.postMessage(context);
    }
    try { await api("/logout", { method: "POST", body: {} }); } catch { /* local view still closes */ }
    state.session = null;
    state.uncertainOperationView = null;
    el["login-operation-note"].hidden = true;
    showLogin();
  }

  async function enterApp(session) {
    state.session = session;
    updateSessionExpiry(session, session.expiresAt);
    el["account-label"].textContent = session.accountDisplayName || `${session.accountName}${session.role === "owner" ? "（管理者）" : ""}`;
    document.body.classList.toggle("is-owner", session.role === "owner");
    document.querySelectorAll(".owner-only").forEach((node) => { node.hidden = session.role !== "owner"; });
    const month = el["month-input"].value || japanToday().slice(0, 7);
    const result = await api(`/accounts?includeSummary=1&month=${encodeURIComponent(month)}`);
    if (state.session !== session) return;
    state.accounts = result.accounts;
    fillAccountSelects();
    applyPreferredDocumentType();
    const previousView = state.uncertainOperationView;
    const restoreView = previousView && state.accounts.some(account => account.id === previousView.accountId);
    if (restoreView) {
      el["account-select"].value = previousView.accountId;
      el["month-input"].value = previousView.month;
      el["document-filter"].value = previousView.documentType;
    }
    // Accept the original accounts-only response during a rolling asset update.
    if (result.summary && (!restoreView || (result.summary.account.id === previousView.accountId && result.summary.month === previousView.month))) {
      state.summary = result.summary;
      el["account-select"].value = result.summary.account.id;
      renderSummary();
      setSummaryStatus("");
    } else if (!await loadSummary()) return;
    state.uncertainOperationView = null;
    el["login-operation-note"].hidden = true;
    el["boot-view"].hidden = true;
    el["login-view"].hidden = true;
    el["app-view"].hidden = false;
  }

  function showLogin() {
    el["boot-view"].hidden = true;
    el["login-error"].textContent = "";
    clearTimeout(state.expiryTimer);
    state.distributionController?.abort();
    el["billing-key-status"].hidden = true;
    el["billing-key-status"].textContent = "";
    state.session = null;
    state.encryptedApp?.close();
    state.encryptedApp = null;
    state.legacyMaintenance = null;
    el["legacy-view"].hidden = true;
    el["legacy-confirmation"].value = "";
    el["legacy-cleanup-form"].hidden = true;
    for (const id of ["legacy-progress", "legacy-error", "legacy-counts"]) el[id].textContent = "";
    state.summaryGeneration++;
    state.summaryController?.abort();
    state.summary = null;
    state.accounts = [];
    clearSummary();
    dialogs.reset();
    el["entry-form"].reset();
    state.entryInitialSnapshot = null;
    state.dateDraft = null;
    state.dateWheelTarget = null;
    for (const id of ["date-wheel-value", "date-wheel-year", "date-wheel-month", "date-wheel-day"]) el[id].replaceChildren();
    for (const id of ["account-label", "account-select", "entry-account", "logs-account-filter", "logs-body", "entry-error"]) el[id].replaceChildren();
    setSummaryStatus("");
    el["app-view"].hidden = true;
    el["login-view"].hidden = false;
    el["passkey-login"].focus();
  }

  function fillAccountSelects() {
    const options = state.accounts.map((account) => `<option value="${escapeHtml(account.id)}">${escapeHtml(account.displayName)}</option>`).join("");
    [el["account-select"], el["entry-account"]].forEach((select) => { select.innerHTML = options; });
    const ownerOption = state.session.role === "owner"
      ? `<option value="${escapeHtml(state.session.accountId)}">${escapeHtml(state.session.accountDisplayName || state.session.accountName)}</option>`
      : "";
    el["logs-account-filter"].innerHTML = `<option value="">全体</option>${ownerOption}${options}`;
    if (state.session.role === "owner") {
      el["account-select-label"].hidden = false;
    } else {
      el["account-select"].value = state.session.accountId;
      el["account-select-label"].hidden = true;
    }
  }

  async function changeAccount() {
    applyPreferredDocumentType();
    await loadSummary();
  }

  function applyPreferredDocumentType() {
    const accountId = state.session.role === "owner" ? el["account-select"].value : state.session.accountId;
    el["document-filter"].value = accountId === "masami" ? "payment_notice" : "invoice";
  }

  async function loadSummary() {
    if (!state.session) return false;
    const session = state.session;
    const accountId = state.session.role === "owner" ? el["account-select"].value : state.session.accountId;
    const month = el["month-input"].value || japanToday().slice(0, 7);
    const generation = ++state.summaryGeneration;
    state.summaryController?.abort();
    const controller = state.summaryController = new AbortController();
    const changingView = state.summary && (state.summary.account.id !== accountId || state.summary.month !== month);
    state.summary = null;
    clearSummary({ closeSettlements: Boolean(changingView) });
    setSummaryStatus("読み込み中…", true);
    try {
      const summary = await api(`/summary?accountId=${encodeURIComponent(accountId)}&month=${encodeURIComponent(month)}`, { signal: controller.signal });
      if (generation !== state.summaryGeneration || state.session !== session) return false;
      if (summary.account.id !== accountId || summary.month !== month) throw new Error("表示対象を確認できませんでした。もう一度選択してください。");
      state.summary = summary;
      renderSummary();
      setSummaryStatus("");
      return true;
    } catch (error) {
      if (generation !== state.summaryGeneration || controller.signal.aborted || state.session !== session) return false;
      if (error.status === 428) {
        state.uncertainOperationView = { accountId, month, documentType: el["document-filter"].value };
        showLogin();
        el["login-error"].textContent = error.message;
      } else setSummaryStatus(error.message);
      return false;
    }
  }

  function clearSummary({ closeSettlements = true } = {}) {
    renderSummary();
    for (const id of ["report-month", "report-account", "entries-body", "settlements-body", "settlements-dialog-context"]) el[id].replaceChildren();
    for (const id of ["document-total", "opening-balance", "closing-balance", "incoming-total", "outgoing-total"]) {
      el[id].textContent = "—";
      el[id].classList.remove("negative");
    }
    el["settlements-card"].setAttribute("aria-label", "当月入出金。履歴を見る");
    if (closeSettlements && el["settlements-dialog"].open) void dialogs.close("settlements-dialog", { force: true });
    if (!el["entry-dialog"].open) {
      if (state.entryInitialSnapshot !== null) {
        el["entry-form"].reset();
        state.entryInitialSnapshot = null;
      }
      if (!el["date-wheel-dialog"].open && state.dateDraft) {
        state.dateDraft = null;
        for (const id of ["date-wheel-value", "date-wheel-year", "date-wheel-month", "date-wheel-day"]) el[id].replaceChildren();
      }
    }
    el["empty-message"].hidden = true;
    for (const id of ["new-entry-button", "print-button", "settlements-card"]) el[id].disabled = true;
  }

  function setSummaryStatus(message, busy = false) {
    el["summary-status"].textContent = message;
    el["summary-status"].hidden = !message;
    el["report"].setAttribute("aria-busy", String(busy));
    for (const id of ["new-entry-button", "print-button", "settlements-card"]) el[id].disabled = !state.summary;
  }

  function renderSummary() {
    const summary = state.summary;
    const documentType = el["document-filter"].value;
    el["document-title"].textContent = documentLabels[documentType];
    el["print-button"].textContent = `${documentLabels[documentType]}をPDF保存`;
    el["document-total-label"].textContent = documentType === "invoice" ? "請求合計" : "支払合計";
    if (!summary) return;
    const visibleEntries = summary.entries.filter((entry) => entry.documentType === documentType);
    el["report-month"].textContent = formatMonthJp(summary.month);
    el["report-account"].textContent = `${summary.account.displayName} 様`;
    const documentTotal = visibleEntries.reduce((total, entry) => total + entry.amountYen, 0);
    renderYen(el["document-total"], documentTotal);
    renderYen(el["opening-balance"], summary.openingBalanceYen);
    renderYen(el["closing-balance"], summary.closingBalanceYen);
    el["incoming-total"].textContent = formatYen(summary.settlementTotals.incomingYen);
    el["outgoing-total"].textContent = formatYen(summary.settlementTotals.outgoingYen);
    el["settlements-card"].setAttribute(
      "aria-label",
      `当月入出金。入金${formatYen(summary.settlementTotals.incomingYen)}、着金${formatYen(summary.settlementTotals.outgoingYen)}。履歴を見る`
    );
    el["empty-message"].hidden = visibleEntries.length > 0;
    el["entries-body"].innerHTML = visibleEntries.map((entry) => {
      const signClass = entry.amountYen >= 0 ? "positive" : "negative";
      return `<tr>
        <td data-label="日付">${escapeHtml(formatDateShort(entry.entryDate))}</td>
        <td data-label="区分">${categoryLabels[entry.category] || "その他"}</td>
        <td data-label="内容"><strong>${escapeHtml(entry.description)}</strong></td>
        <td data-label="備考">${entry.note ? escapeHtml(entry.note) : "—"}</td>
        <td data-label="金額" class="amount ${signClass}">${formatYen(entry.amountYen)}</td>
        <td class="row-actions owner-only no-print" ${state.session.role !== "owner" ? "hidden" : ""}>
          <button type="button" data-action="edit" data-id="${entry.id}">編集</button>
          <button type="button" data-action="delete" data-id="${entry.id}">削除</button>
        </td>
      </tr>`;
    }).join("");
  }

  function openEntryDialog(entry = null, settlement = null) {
    if (!state.summary) return;
    el["entry-form"].reset();
    el["entry-error"].textContent = "";
    el["entry-id"].value = entry?.id || settlement?.id || "";
    el["entry-record-type"].value = settlement ? "settlement" : (entry ? "entry" : "");
    el["entry-dialog-title"].textContent = entry || settlement ? "明細を編集" : "明細を追加";
    el["entry-account"].value = state.summary.account.id;
    el["entry-document-type"].value = entry?.documentType || el["document-filter"].value;
    el["entry-date"].value = entry?.entryDate || settlement?.settlementDate || japanToday();
    el["entry-category"].disabled = false;
    updateCategoryOptions(settlement ? "income" : (entry?.category || "purchase"));
    if (settlement) {
      el["entry-category"].replaceChildren(new Option("入金", "income"));
      el["entry-category"].disabled = true;
    }
    el["entry-amount"].value = entry || settlement ? formatInteger(Math.abs((entry || settlement).amountYen)) : "";
    el["entry-description"].value = entry?.description || "";
    el["entry-note"].value = entry?.note || settlement?.note || "";
    el["other-direction"].value = entry?.category === "other" && entry.amountYen < 0 ? "minus" : "plus";
    el["settlement-direction"].value = settlement?.direction || "incoming";
    el["settlement-method"].value = settlement?.method === "unspecified" ? "other" : (settlement?.method || "bank_transfer");
    updateEntryMode();
    state.entryInitialSnapshot = entryFormSnapshot();
    dialogs.open("entry-dialog");
  }

  async function saveEntry(event) {
    event.preventDefault();
    if (state.entrySaving) return;
    state.entrySaving = true;
    const controls = [...el["entry-form"].querySelectorAll("input, select, textarea, button")].map(control => [control, control.disabled]);
    for (const [control] of controls) control.disabled = true;
    try {
      const id = el["entry-id"].value;
      const isSettlement = el["entry-category"].value === "income" || el["entry-record-type"].value === "settlement";
      const accountId = el["entry-account"].value;
      const entryDate = el["entry-date"].value;
      if (isSettlement) {
        const payload = {
          accountId,
          settlementDate: entryDate,
          direction: el["settlement-direction"].value,
          method: el["settlement-method"].value,
          amountYen: parseYenInput(el["entry-amount"].value),
          note: el["entry-note"].value
        };
        try {
          await api(id ? `/settlements/${id}` : "/settlements", { method: id ? "PUT" : "POST", body: payload });
          await dialogs.close("entry-dialog", { force: true });
          el["account-select"].value = payload.accountId;
          el["month-input"].value = payload.settlementDate.slice(0, 7);
          await loadSummary();
          if (el["settlements-dialog"].open) renderSettlements();
        } catch (error) {
          el["entry-error"].textContent = error.message;
        }
        return;
      }
      const payload = {
        accountId,
        documentType: el["entry-document-type"].value,
        entryDate,
        category: el["entry-category"].value,
        otherDirection: el["other-direction"].value,
        amountYen: parseYenInput(el["entry-amount"].value),
        description: el["entry-description"].value,
        note: el["entry-note"].value
      };
      try {
        await api(id ? `/entries/${id}` : "/entries", { method: id ? "PUT" : "POST", body: payload });
        await dialogs.close("entry-dialog", { force: true });
        el["account-select"].value = payload.accountId;
        el["document-filter"].value = payload.documentType;
        el["month-input"].value = payload.entryDate.slice(0, 7);
        await loadSummary();
      } catch (error) {
        el["entry-error"].textContent = error.message;
      }
    } finally {
      state.entrySaving = false;
      for (const [control, disabled] of controls) control.disabled = disabled;
    }
  }

  function handleEntryAction(event) {
    if (!state.summary) return;
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const entry = state.summary.entries.find((item) => item.id === Number(button.dataset.id));
    if (!entry) return;
    if (button.dataset.action === "edit") openEntryDialog(entry);
    if (button.dataset.action === "delete") deleteEntry(entry);
  }

  async function deleteEntry(entry) {
    if (!confirm(`「${entry.description}」を削除しますか？`)) return;
    try {
      await api(`/entries/${entry.id}`, { method: "DELETE", body: {} });
      await loadSummary();
    } catch (error) {
      alert(error.message);
    }
  }

  function openSettlements() {
    if (!state.summary) return;
    renderSettlements();
    dialogs.open("settlements-dialog");
  }

  function renderSettlements() {
    const summary = state.summary;
    if (!summary) return;
    el["settlements-dialog-context"].textContent = `${summary.account.displayName}・${formatMonthJp(summary.month)}`;
    el["settlements-body"].innerHTML = summary.settlements.map((settlement) => `<tr>
      <td data-label="日付">${escapeHtml(formatDateShort(settlement.settlementDate))}</td>
      <td data-label="種別"><strong>${escapeHtml(settlementDirectionLabels[settlement.direction] || "入出金")}</strong></td>
      <td data-label="支払い方法">${escapeHtml(settlementMethodLabels[settlement.method] || "その他")}</td>
      <td data-label="金額" class="amount">${formatYen(settlement.amountYen)}</td>
      <td data-label="備考">${settlement.note ? escapeHtml(settlement.note) : "—"}</td>
      <td class="row-actions owner-only" ${state.session.role !== "owner" ? "hidden" : ""}>
        <button type="button" data-settlement-action="edit" data-id="${settlement.id}">編集</button>
        <button type="button" data-settlement-action="delete" data-id="${settlement.id}">削除</button>
      </td>
    </tr>`).join("") || `<tr><td colspan="6">この月の入出金履歴はありません。</td></tr>`;
  }

  function handleSettlementAction(event) {
    if (!state.summary) return;
    const button = event.target.closest("button[data-settlement-action]");
    if (!button) return;
    const settlement = state.summary.settlements.find((item) => item.id === Number(button.dataset.id));
    if (!settlement) return;
    if (button.dataset.settlementAction === "edit") openEntryDialog(null, settlement);
    if (button.dataset.settlementAction === "delete") deleteSettlement(settlement);
  }

  async function deleteSettlement(settlement) {
    const label = settlementDirectionLabels[settlement.direction] || "入出金";
    if (!confirm(`${formatDateShort(settlement.settlementDate)}の${label}を削除しますか？`)) return;
    try {
      await api(`/settlements/${settlement.id}`, { method: "DELETE", body: {} });
      await loadSummary();
      renderSettlements();
    } catch (error) {
      alert(error.message);
    }
  }

  let logsRequest = 0;
  function resetLogsPosition() {
    el["logs-dialog"].scrollTop = 0;
    el["logs-dialog"].scrollLeft = 0;
    el["logs-dialog"].querySelector(".logs-wrap").scrollTop = 0;
    el["logs-dialog"].querySelector(".logs-wrap").scrollLeft = 0;
  }

  async function openLogs() {
    dialogs.open("logs-dialog");
    resetLogsPosition();
    await loadLogs();
  }

  async function loadLogs() {
    const session = state.session;
    const request = ++logsRequest;
    el["logs-body"].innerHTML = `<tr><td colspan="4">読み込み中…</td></tr>`;
    const accountId = el["logs-account-filter"].value;
    try {
      const query = new URLSearchParams({ limit: "100" });
      if (accountId) query.set("accountId", accountId);
      const result = await api(`/audit-logs?${query}`);
      if (state.session !== session || request !== logsRequest || !el["logs-dialog"].open) return;
      el["logs-body"].innerHTML = result.logs.map((log) => `<tr>
        <td>${escapeHtml(formatTimestampJp(log.occurredAt))}</td>
        <td>${escapeHtml(eventLabel(log.eventType))}</td>
        <td>${escapeHtml(log.actorName || log.attemptedLoginId || "不明")}</td>
        <td>${escapeHtml(auditTargetLabel(log))}</td>
      </tr>`).join("") || `<tr><td colspan="4">履歴はありません。</td></tr>`;
    } catch (error) {
      if (state.session !== session || request !== logsRequest || !el["logs-dialog"].open) return;
      el["logs-body"].innerHTML = `<tr><td colspan="4">${escapeHtml(error.message)}</td></tr>`;
    }
  }

  function auditTargetLabel(log) {
    if (log.targetName) return log.targetName;
    if (log.eventType === "logout" || log.eventType.startsWith("login_")) {
      return log.actorName || log.attemptedLoginId || "不明";
    }
    return "—";
  }

  function updateCategoryOptions(selected = "") {
    const documentType = el["entry-document-type"].value;
    const baseOptions = categoryOptions[documentType] || categoryOptions.invoice;
    const options = el["entry-record-type"].value === "entry"
      ? baseOptions.filter((value) => value !== "income")
      : baseOptions;
    el["entry-category"].replaceChildren(...options.map((value) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = categoryLabels[value];
      return option;
    }));
    el["entry-category"].value = options.includes(selected) ? selected : options[0];
    updateEntryMode();
  }

  function updateEntryMode() {
    const isSettlement = el["entry-category"].value === "income" || el["entry-record-type"].value === "settlement";
    el["entry-document-type-label"].hidden = isSettlement;
    el["entry-document-type"].required = !isSettlement;
    el["entry-description-label"].hidden = isSettlement;
    el["entry-description"].required = !isSettlement;
    el["settlement-direction-label"].hidden = !isSettlement;
    el["settlement-direction"].required = isSettlement;
    el["settlement-method-label"].hidden = !isSettlement;
    el["settlement-method"].required = isSettlement;
    el["other-direction-label"].hidden = isSettlement || el["entry-category"].value !== "other";
    const plusOption = el["other-direction"].querySelector('option[value="plus"]');
    plusOption.textContent = el["entry-document-type"].value === "invoice" ? "請求" : "支払";
  }

  function formatYenInput(input, allowNegative) {
    const normalized = normalizeNumericText(input.value);
    const negative = allowNegative && /^\s*-/.test(normalized);
    const digits = normalized.replace(/\D/g, "").replace(/^0+(?=\d)/, "").slice(0, 12);
    input.value = digits ? `${negative ? "-" : ""}${formatInteger(Number(digits))}` : (negative ? "-" : "");
  }

  function parseYenInput(value, allowNegative = false) {
    const normalized = normalizeNumericText(value).replace(/,/g, "").trim();
    if (!new RegExp(allowNegative ? "^-?\\d+$" : "^\\d+$").test(normalized)) return Number.NaN;
    const amount = Number(normalized);
    return Number.isSafeInteger(amount) ? amount : Number.NaN;
  }

  function normalizeNumericText(value) {
    return String(value)
      .replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0))
      .replace(/，/g, ",");
  }

  function formatInteger(value) {
    return integerFormat.format(value);
  }

  function formatYen(value) {
    const amount = Number(value);
    return amount < 0 ? `△ ${formatInteger(Math.abs(amount))}円` : `${formatInteger(amount)}円`;
  }

  function renderYen(element, value) {
    element.textContent = formatYen(value);
    element.classList.toggle("negative", Number(value) < 0);
  }

  function bindMonthInput(input) {
    input.addEventListener("click", handleMonthClick);
    input.addEventListener("keydown", handleMonthKeydown);
    input.addEventListener("beforeinput", preventMonthDirectInput);
    input.addEventListener("paste", preventMonthDirectInput);
    input.addEventListener("drop", preventMonthDirectInput);
    input.addEventListener("selectstart", preventMonthDirectInput);
  }

  function bindDateInput(input) {
    input.addEventListener("click", handleDateClick);
    input.addEventListener("keydown", handleDateKeydown);
    input.addEventListener("beforeinput", preventMonthDirectInput);
    input.addEventListener("paste", preventMonthDirectInput);
    input.addEventListener("drop", preventMonthDirectInput);
    input.addEventListener("selectstart", preventMonthDirectInput);
  }

  function preventMonthDirectInput(event) {
    event.preventDefault();
  }

  function handleMonthClick(event) {
    event.preventDefault();
    event.currentTarget.blur();
    openDateWheel(event.currentTarget, "month");
  }

  function handleMonthKeydown(event) {
    if (event.key === "Tab") return;
    event.preventDefault();
    if (["Enter", " "].includes(event.key)) {
      event.currentTarget.blur();
      openDateWheel(event.currentTarget, "month");
    }
  }

  function handleDateKeydown(event) {
    if (event.key === "Tab") return;
    event.preventDefault();
    if (["Enter", " "].includes(event.key)) {
      event.currentTarget.blur();
      openDateWheel(event.currentTarget, "date");
    }
  }

  function handleDateClick(event) {
    event.preventDefault();
    event.currentTarget.blur();
    openDateWheel(event.currentTarget, "date");
  }

  function setEntryDateToToday() {
    const today = japanToday();
    if (el["entry-date"].value !== today) {
      el["entry-date"].value = today;
      el["entry-date"].dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (el["date-wheel-dialog"].open) {
      setDateDraft(today);
      renderDateWheel();
    }
  }

  function openDateWheel(target = el["entry-date"], mode = "date") {
    if (el["date-wheel-dialog"].open) return;
    state.dateWheelTarget = target;
    state.dateWheelMode = mode;
    setDateDraft(target.value || (mode === "month" ? japanToday().slice(0, 7) : japanToday()));
    renderDateWheel();
    dialogs.open("date-wheel-dialog");
  }

  function closeDateWheel() {
    return dialogs.close("date-wheel-dialog");
  }

  function entryFormSnapshot() {
    return JSON.stringify([...el["entry-form"].querySelectorAll("input, select, textarea")].map((field) => [
      field.id,
      field.type === "checkbox" || field.type === "radio" ? field.checked : field.value
    ]));
  }

  function canCloseEntry() {
    if (state.entrySaving) return false;
    return entryFormSnapshot() === state.entryInitialSnapshot
      || confirm("入力内容が保存されていません。破棄して閉じますか？");
  }

  function closeEntryDialog() {
    return dialogs.close("entry-dialog");
  }

  function applyDateWheel() {
    if (!state.dateDraft) return closeDateWheel();
    const target = state.dateWheelTarget || el["entry-date"];
    const isMonth = state.dateWheelMode === "month";
    const nextValue = isMonth ? datePartsToMonth(state.dateDraft) : datePartsToString(state.dateDraft);
    if (target.value !== nextValue) {
      target.value = nextValue;
      target.dispatchEvent(new Event("input", { bubbles: true }));
      if (isMonth) target.dispatchEvent(new Event("change", { bubbles: true }));
    }
    closeDateWheel();
  }

  function setDateDraft(value) {
    const [year, month, day] = String(value).split("-").map(Number);
    state.dateDraft = {
      year: clamp(year || Number(japanToday().slice(0, 4)), 1900, 2100),
      month: clamp(month || 1, 1, 12),
      day: day || 1
    };
    state.dateDraft.day = clamp(state.dateDraft.day, 1, daysInMonth(state.dateDraft.year, state.dateDraft.month));
  }

  function renderDateWheel() {
    if (!state.dateDraft) return;
    const isMonth = state.dateWheelMode === "month";
    el["date-wheel-title"].textContent = isMonth ? "表示月を選択" : "日付を選択";
    el["date-wheel-window"].classList.toggle("is-month-only", isMonth);
    el["date-wheel-day-group"].hidden = isMonth;
    fillDateWheel(el["date-wheel-year"], range(1900, 2100), state.dateDraft.year, "年");
    fillDateWheel(el["date-wheel-month"], range(1, 12), state.dateDraft.month, "月");
    if (!isMonth) renderDayWheel();
    updateDateWheelValue();
  }

  function renderDayWheel() {
    const maximum = daysInMonth(state.dateDraft.year, state.dateDraft.month);
    state.dateDraft.day = clamp(state.dateDraft.day, 1, maximum);
    fillDateWheel(el["date-wheel-day"], range(1, maximum), state.dateDraft.day, "日");
  }

  function fillDateWheel(column, values, selected, suffix) {
    const scrollToken = String((Number(column.dataset.settingScrollToken) || 0) + 1);
    column.dataset.settingScroll = "true";
    column.dataset.settingScrollToken = scrollToken;
    column.replaceChildren(...values.map((value, index) => {
      const button = document.createElement("button");
      button.className = "date-wheel-option";
      button.type = "button";
      button.dataset.value = String(value);
      button.dataset.index = String(index);
      button.setAttribute("role", "option");
      button.setAttribute("aria-selected", String(value === selected));
      button.textContent = `${value}${suffix}`;
      return button;
    }));
    const selectedIndex = Math.max(0, values.indexOf(selected));
    window.requestAnimationFrame(() => {
      if (column.dataset.settingScrollToken !== scrollToken) return;
      column.scrollTop = selectedIndex * 44;
      window.setTimeout(() => {
        if (column.dataset.settingScrollToken !== scrollToken) return;
        delete column.dataset.settingScroll;
        delete column.dataset.settingScrollToken;
      }, 160);
    });
  }

  function bindDateWheel(column, key) {
    column.addEventListener("click", (event) => {
      const option = event.target.closest(".date-wheel-option");
      if (!option) return;
      const value = Number(option.dataset.value);
      if (state.dateDraft) {
        state.dateDraft[key] = value;
        if (state.dateWheelMode === "date" && (key === "year" || key === "month")) renderDayWheel();
        updateDateWheelValue();
      }
      column.querySelectorAll(".date-wheel-option").forEach((item) => {
        item.setAttribute("aria-selected", String(item === option));
      });
      column.scrollTo({ top: Number(option.dataset.index) * 44, behavior: "smooth" });
    });
    column.addEventListener("wheel", (event) => {
      if (!event.deltaY) return;
      event.preventDefault();
      const options = column.querySelectorAll(".date-wheel-option");
      if (!options.length) return;
      const visibleIndex = clamp(Math.round(column.scrollTop / 44), 0, options.length - 1);
      const direction = event.deltaY > 0 ? 1 : -1;
      column.scrollTop = clamp(visibleIndex + direction, 0, options.length - 1) * 44;
    }, { passive: false });
    column.addEventListener("scroll", () => {
      if (column.dataset.settingScroll === "true") return;
      window.clearTimeout(state.dateWheelTimers[key]);
      state.dateWheelTimers[key] = window.setTimeout(() => updateDateWheelFromScroll(column, key), 80);
    }, { passive: true });
  }

  function updateDateWheelFromScroll(column, key) {
    const options = [...column.querySelectorAll(".date-wheel-option")];
    const index = clamp(Math.round(column.scrollTop / 44), 0, options.length - 1);
    const option = options[index];
    if (!option || !state.dateDraft) return;
    const value = Number(option.dataset.value);
    if (state.dateDraft[key] === value) return;
    state.dateDraft[key] = value;
    options.forEach((item, itemIndex) => item.setAttribute("aria-selected", String(itemIndex === index)));
    if (state.dateWheelMode === "date" && (key === "year" || key === "month")) renderDayWheel();
    updateDateWheelValue();
  }

  function updateDateWheelValue() {
    const { year, month, day } = state.dateDraft;
    el["date-wheel-value"].textContent = state.dateWheelMode === "month"
      ? `${year}年${month}月`
      : `${year}年${month}月${day}日`;
  }

  function datePartsToMonth({ year, month }) {
    return `${year}-${String(month).padStart(2, "0")}`;
  }

  function datePartsToString({ year, month, day }) {
    return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function range(start, end) {
    return Array.from({ length: end - start + 1 }, (_, index) => start + index);
  }

  function clamp(value, minimum, maximum) {
    return Math.min(maximum, Math.max(minimum, value));
  }

  async function api(path, options = {}) {
    const financialMutation = /^(POST|PUT|DELETE)$/.test(options.method || "GET") && /^\/(entries|settlements)(\/|$)/.test(path);
    const operationView = financialMutation ? {
      accountId: options.body?.accountId || state.summary?.account.id,
      month: (options.body?.entryDate || options.body?.settlementDate || state.summary?.month || el["month-input"].value).slice(0, 7),
      documentType: options.body?.documentType || el["document-filter"].value
    } : null;
    if (state.encryptedApp && (financialMutation || path.startsWith("/summary?") || path.startsWith("/accounts?includeSummary=1"))) {
      try {
        return await state.encryptedApp.request(path, options, state.summary?.account.id || state.session?.accountId);
      } catch (error) {
        if (error.status === 401 && financialMutation) {
          state.uncertainOperationView = operationView;
          el["login-operation-note"].textContent = uncertainOperationMessage;
          el["login-operation-note"].hidden = false;
          throw Object.assign(new Error(uncertainOperationMessage), { status:401 });
        }
        throw error;
      }
    }
    const requestSession = state.session;
    const context = path !== "/session" && path !== "/passkey/handoff" ? requestSession?.keySession : null;
    const response = await fetch(`${basePath()}/api${path}`, {
      method: options.method || "GET",
      headers: { ...options.headers, ...(context ? { "X-Billing-Session": context } : {}), ...(options.body ? { "Content-Type": "application/json" } : {}) },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
      credentials: "same-origin"
    });
    if (context && state.session !== requestSession) throw new DOMException("Aborted", "AbortError");
    if (response.ok && context) updateSessionExpiry(requestSession, Number(response.headers.get("X-Troom-Session-Expires")));
    if (response.ok && options.raw) return response;
    const data = await response.json().catch(() => ({}));
    if (options.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    if (!response.ok) {
      if (response.status === 401 && path !== "/passkey/handoff" && state.session === requestSession) {
        if (requestSession?.keySession) void state.deviceKeys?.clearBillingDeviceKeys(requestSession.keySession);
        if (financialMutation) {
          state.uncertainOperationView = operationView;
          el["login-operation-note"].textContent = uncertainOperationMessage;
          el["login-operation-note"].hidden = false;
        }
        showLogin();
      }
      const error = new Error(response.status === 401 && financialMutation ? uncertainOperationMessage : data.error || "処理に失敗しました。");
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function basePath() {
    return location.pathname.startsWith("/billing") ? "/billing" : "";
  }

  function japanToday() {
    return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  }

  function formatMonthJp(month) {
    const [year, monthNumber] = month.split("-").map(Number);
    return `${year}年${monthNumber}月`;
  }

  function formatDateJp(date) {
    const [year, month, day] = date.split("-").map(Number);
    return `${year}年${month}月${day}日`;
  }

  function formatDateShort(date) {
    const [, month, day] = date.split("-").map(Number);
    return `${month}月${day}日`;
  }

  function formatTimestampJp(value) {
    const normalized = /Z$|[+-]\d{2}:?\d{2}$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
    return new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "short", timeStyle: "medium" }).format(new Date(normalized));
  }

  function eventLabel(type) {
    return {
      login_success: "ログイン成功", login_failure: "ログイン失敗", login_locked: "ログインを一時停止",
      login_blocked: "停止中のログイン試行", logout: "ログアウト",
      entry_created: "明細を追加", entry_updated: "明細を編集", entry_deleted: "明細を削除",
      settlement_created: "入出金を追加", settlement_updated: "入出金を編集", settlement_deleted: "入出金を削除", encrypted_legacy_source_cleaned: "現行DBの平文原本を整理"
    }[type] || type;
  }

  function escapeHtml(value) {
    const span = document.createElement("span");
    span.textContent = String(value ?? "");
    return span.innerHTML;
  }
})();
