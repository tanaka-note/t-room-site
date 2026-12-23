(function (root) {
  "use strict";

  function isIPhone(device = navigator) {
    return /iPhone/i.test(device.userAgent || "");
  }

  function supportsSharing(device = navigator) {
    return isIPhone(device) && typeof device.share === "function" && typeof device.canShare === "function";
  }

  // Limit simultaneous originals on mobile. An oversized original can be tried on its own.
  function batch(items, sizeOf) {
    const result = [];
    let bytes = 0;
    for (const item of items) {
      const size = Number(sizeOf(item)) || 0;
      if (result.length && (result.length === 10 || bytes + size > 64 * 1024 * 1024)) break;
      result.push(item);
      bytes += size;
    }
    return result;
  }

  function create({ read, report, onShared }) {
    let current = null;

    function reset() {
      current?.controller.abort();
      current = null;
      report("");
    }

    function matches(items) {
      return current.ids.length === items.length && items.every((item, i) => String(item.id) === current.ids[i]);
    }

    function resetUnless(items) {
      if (current && !matches(items)) reset();
    }

    async function run(session, label) {
      session.busy = true;
      try {
        if (!session.files) {
          report("元画像を準備しています…");
          session.batch = batch(session.items.slice(session.done), item => item.sizeBytes ?? item.originalSize);
          const files = [];
          for (const item of session.batch) {
            files.push(await read(item, session.controller.signal));
            session.controller.signal.throwIfAborted();
          }
          if (!navigator.canShare({ files })) {
            session.fallback = true;
            report(`共有できない画像があります。もう一度「${label}」を押すと未完了分をファイルとして保存します。`);
            return;
          }
          session.files = files;
          report(`${files.length}枚を準備しました。もう一度「${label}」を押し、共有画面で「画像を保存」を選んでください。`);
          return;
        }
        const share = navigator.share({ files: session.files });
        await share;
        if (current !== session) return;
        onShared?.(session.batch);
        if (session.bulk && session.done + session.batch.length < session.items.length) {
          session.confirm = true;
          report(`${session.files.length}枚を共有画面へ渡しました。写真アプリに保存できたことを確認し、「${label}」を押してください。`);
        } else {
          const count = session.files.length;
          reset();
          if (session.bulk) report(`${count}枚を共有画面へ渡しました。写真アプリで保存結果をご確認ください。`);
        }
      } catch (error) {
        if (current !== session) return;
        if (error.name === "AbortError" && session.files) {
          report(`共有画面を閉じました。「${label}」で開き直せます。`);
        } else if (session.files) {
          session.files = null;
          session.fallback = true;
          report(`共有画面を開けませんでした。もう一度「${label}」を押すと未完了分をファイルとして保存します。`);
        } else {
          report(`元画像を準備できませんでした。「${label}」で再試行できます。`);
        }
      } finally {
        session.busy = false;
      }
    }

    function handle(items, { label, bulk = false, fallback } = {}) {
      if (!items.length || !supportsSharing()) return false;
      resetUnless(items);
      current ||= { items, ids: items.map(item => String(item.id)), done: 0, bulk, controller: new AbortController() };
      if (current.fallback) {
        const remaining = current.items.slice(current.done);
        reset();
        if (!fallback) return false;
        void fallback(remaining);
        return true;
      }
      if (current.busy) return true;
      if (current.confirm) {
        current.done += current.batch.length;
        current.files = null;
        current.confirm = false;
      }
      void run(current, label);
      return true;
    }

    root.addEventListener("pagehide", reset);
    return { handle, reset, resetUnless, get active() { return current !== null; } };
  }

  root.TlainIPhonePhotoShare = Object.freeze({ isIPhone, supportsSharing, batch, create });
})(globalThis);
