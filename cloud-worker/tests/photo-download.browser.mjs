import assert from "node:assert/strict";
import { engines, startUIFixture, preparePage } from "./ui-fixture.mjs";

function installShareFixture() {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "iPhone" });
  Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
  globalThis.__photoShares = [];
  Object.defineProperty(navigator, "share", { configurable: true, value: async ({ files }) => {
    __photoShares.push({ active: navigator.userActivation.isActive, names: files.map(file => file.name), types: files.map(file => file.type) });
    if (globalThis.__cancelShare) throw new DOMException("fixture cancelled", "AbortError");
  } });
}

const fixture = await startUIFixture();
try {
  for (const [name, engine, launch] of engines) {
    const browser = await engine.launch({ headless: true, ...launch });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 740 }, hasTouch: true });
      const errors = [], downloads = [], requests = [];
      let networkFailure = true;
      page.on("pageerror", e => errors.push(e.message));
      page.on("download", d => downloads.push(d.suggestedFilename()));
      await page.route("**/cloud/api/**", async route => {
        const url = new URL(route.request().url());
        if (url.pathname.endsWith("/files/3/download")) {
          requests.push(3);
          await route.fulfill(networkFailure ? { status: 503, json: { error: "fixture network failure" } } : { body: "fixture photo", contentType: "image/png" });
        } else await route.fulfill({ json: {} });
      });
      await preparePage(page, fixture.origin, 10);
      await page.evaluate(() => {
        __test.photoFixture();
        delete globalThis.showSaveFilePicker; delete globalThis.showDirectoryPicker;
        globalThis.TCloudMedia = { ...TCloudMedia, decryptToBlob: async (file, key, endpoint, {signal} = {}) => {
          if (file.id !== 3) return __thumb.blob;
          globalThis.__blockedPhoto = true;
          return new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("fixture cancelled", "AbortError")), {once:true}));
        }};
      });
      const choose = async ids => {
        for (const id of ids) await page.locator(`.file-card[data-file-id="${id}"] .file-select-button`).click();
      };
      const selected = () => page.evaluate(() => __test.selectedItems().files.map(f => f.id));
      const idle = () => page.waitForFunction(() => !__test.state.downloadActive && !__test.state.selectionClearBackPending);
      await choose([1,3,5]);
      const first = page.waitForEvent("download");
      await page.locator("#selection-download").click();
      await first; await page.waitForFunction(() => globalThis.__blockedPhoto);
      await page.locator("#download-cancel").click(); await idle();
      assert.deepEqual(await selected(), [3,5], "cancel keeps the active and unprocessed photos");
      assert.match(await page.locator("#download-summary").textContent(), /中止/);
      await page.locator("#download-close").click();
      await page.evaluate(() => __test.photoFixture());
      const retryDownloads = ["fixture 2", "fixture 4"].map(filename => page.waitForEvent("download", {predicate:d=>d.suggestedFilename().startsWith(filename)}));
      await page.locator("#selection-download").click(); await Promise.all(retryDownloads); await idle();
      assert.equal(downloads.length, 3, "the already completed photo is not downloaded again");
      assert.match(await page.locator("#download-summary").textContent(), /ブラウザへ/);
      await page.locator("#download-close").click();

      // A failed HTTP download is retried once and remains selected afterwards.
      await page.evaluate(() => { __test.state.files[2].cryptoVersion = 0; });
      await choose([1,3]);
      const beforeFailure = page.waitForEvent("download");
      await page.locator("#selection-download").click(); await beforeFailure; await idle();
      assert.equal(requests.length, 2);
      assert.deepEqual(await selected(), [3]);
      await page.locator("#download-close").click();
      networkFailure = false;
      const retried = page.waitForEvent("download");
      await page.locator("#selection-download").click(); await retried; await idle();
      assert.equal(requests.length, 3);
      assert.deepEqual(await selected(), []);
      await page.locator("#download-close").click();

      // Cancelling either OS picker must not open a transfer or lose selection.
      await page.evaluate(() => {
        __test.state.files[2].cryptoVersion = 1;
        globalThis.showDirectoryPicker = async () => { globalThis.__pickerCancelled = true; throw new DOMException("fixture cancelled", "AbortError"); };
      });
      await choose([1,3]);
      const beforePickers = downloads.length;
      await page.locator("#selection-download").click();
      await page.waitForFunction(() => globalThis.__pickerCancelled); await idle();
      assert.deepEqual(await selected(),[1,3]);
      assert.equal(await page.locator("#download-dialog").isVisible(),false);
      await page.locator('.file-card[data-file-id="3"] .file-select-button').click();
      await page.evaluate(() => {
        globalThis.__pickerCancelled = false;
        globalThis.showSaveFilePicker = globalThis.showDirectoryPicker;
      });
      await page.locator("#selection-download").click();
      await page.waitForFunction(() => globalThis.__pickerCancelled); await idle();
      assert.deepEqual(await selected(),[1]);
      assert.equal(downloads.length,beforePickers);

      // A local writable fixture exercises the UI's direct-save completion path.
      // Actual encrypted streaming is covered separately by Cloud media tests.
      await page.evaluate(() => {
        globalThis.__savedBytes = 0;
        globalThis.showSaveFilePicker = async () => ({ createWritable: async () => ({ write: async blob => { __savedBytes += blob.size; }, close: async () => {} }) });
        globalThis.TCloudMedia = { ...TCloudMedia, streamDownload: async (file,key,url,handle) => {
          const writer = await handle.createWritable(); await writer.write(__thumb.blob); await writer.close();
        }};
      });
      await page.locator("#selection-download").click();
      await page.waitForFunction(() => globalThis.__savedBytes > 0); await idle();
      assert.equal(await page.locator("#download-dialog").isVisible(),false);
      assert.match(await page.locator("#download-summary").textContent(),/保存が完了/);
      assert.equal(downloads.length,beforePickers);
      assert.deepEqual(await selected(),[]);
      assert.deepEqual(errors,[]);
      console.log("PASS photo cancellation, HTTP retry, picker cancellation and direct-save distinction",name);

      await page.evaluate(installShareFixture);
      await page.evaluate(async () => {
        __test.photoFixture();
        await __test.openPreview(__test.state.files[0]);
      });
      const original = page.locator("#download-link");
      assert.equal(await original.textContent(), "ダウンロード");
      await original.click();
      await page.waitForFunction(() => document.querySelector("#preview-photo-save-status").textContent.includes("1枚を準備"));
      await page.evaluate(() => { globalThis.__cancelShare = true; });
      await original.click();
      await page.waitForFunction(() => document.querySelector("#preview-photo-save-status").textContent.includes("閉じました"));
      assert.equal(downloads.length, beforePickers, "cancelling native sharing never downloads a file");
      await page.evaluate(() => { globalThis.__cancelShare = false; });
      await original.click();
      await page.locator("#preview-photo-save-status").waitFor({ state: "hidden" });
      assert.deepEqual(await page.evaluate(() => __photoShares[1]), { active: true, names: ["fixture 0"], types: ["image/png"] });
      await page.keyboard.press("Escape");
      await page.locator("#preview-dialog").waitFor({ state: "hidden" });
      await choose([1, 5]);
      const selectedButton = page.locator("#selection-download");
      assert.equal(await selectedButton.textContent(), "ダウンロード");
      await selectedButton.click();
      await page.waitForFunction(() => document.querySelector("#selection-photo-save-status").textContent.includes("2枚を準備"));
      assert.equal(await page.locator("#selection-photo-save-status").isVisible(), true);
      await selectedButton.click();
      assert.deepEqual(await page.evaluate(() => __photoShares[2]), { active: true, names: ["fixture 0", "fixture 4"], types: ["image/png", "image/png"] });

      const shared = await browser.newPage({ viewport: { width: 390, height: 740 }, hasTouch: true });
      await shared.goto(fixture.origin + "/cloud/share/" + "A".repeat(43));
      await shared.waitForFunction(() => globalThis.__share);
      await shared.route("**/cloud/api/**", route => route.fulfill({ json: {} }));
      await shared.evaluate(installShareFixture);
      await shared.evaluate(() => {
        __share.bindEvents();
        __share.prepare([1, 2].map(id => ({
          id, name: `share-${id}.png`, mediaKind: "image", mimeType: "image/png", sizeBytes: 4,
          createdAt: "2026-09-12 00:00:00"
        })));
        globalThis.TCloudMedia = { ...TCloudMedia,
          decryptToBlob: async () => new Blob([new Uint8Array(4)], { type: "image/png" }) };
        __share.renderSortedItems();
      });
      await shared.evaluate(() => __share.openPreview(__share.state.files[0]));
      await shared.click("#download-button");
      await shared.waitForFunction(() => document.querySelector("#shared-photo-save-status").textContent.includes("1枚を準備"));
      await shared.click("#download-button");
      assert.deepEqual(await shared.evaluate(() => __photoShares[0]), { active: true, names: ["share-1.png"], types: ["image/png"] });
      await shared.locator("#preview-dialog .close").click();
      await shared.locator("#preview-dialog").waitFor({ state: "hidden" });
      for (const id of [1, 2]) await shared.locator(`.file[data-file-id="${id}"] .file-select-button`).click();
      assert.equal(await shared.locator("#share-selection-download").textContent(), "まとめて保存");
      await shared.click("#share-selection-download");
      await shared.waitForFunction(() => document.querySelector("#shared-selection-save-status").textContent.includes("2枚を準備"));
      await shared.click("#share-selection-download");
      assert.deepEqual(await shared.evaluate(() => __photoShares[1]), { active: true, names: ["share-1.png", "share-2.png"], types: ["image/png", "image/png"] });
      console.log("PASS iPhone original and multi-photo sharing in T-Cloud and existing share URLs", name);
    } finally { await browser.close(); }
  }
} finally { await fixture.close(); }
