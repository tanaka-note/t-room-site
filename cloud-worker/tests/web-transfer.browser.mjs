import assert from "node:assert/strict";
import { engines, preparePage, startUIFixture } from "./ui-fixture.mjs";

const fixture = await startUIFixture();
try {
  for (const [name, engine, launch] of engines) {
    const browser = await engine.launch({ headless: true, ...launch });
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 740 }, hasTouch: true });
      const requests = [], errors = [];
      let mode = "saved";
      page.on("pageerror", error => errors.push(error.message));
      await page.route("**/cloud/api/**", async route => {
        const request = route.request();
        const path = new URL(request.url()).pathname.replace("/cloud/api", "");
        requests.push([request.method(), path]);
        if (path.startsWith("/uploads/web/")) {
          if (request.method() === "GET") return route.fulfill({ json: { id: 41, verified: true, storedBytes: 16_000_064 } });
          const payload = JSON.parse(Buffer.from(request.headers()["x-tcloud-upload"], "base64url").toString());
          assert.equal(payload.sizeBytes, 16_000_000);
          assert.equal(payload.encryptedSizeBytes, 16_000_064);
          assert.equal(payload.chunkCount, 2);
          assert.equal(request.headers()["content-type"], "application/octet-stream");
          if (mode === "fallback") return route.fulfill({ status: 501, json: { error: "disabled" } });
          if (mode === "lost") return route.abort("failed");
          assert.equal(await page.evaluate(() => __transfer.decoded), 0, "video decoding cannot delay the first write");
          return route.fulfill({ json: { id: 41, verified: true, storedBytes: payload.encryptedSizeBytes } });
        }
        if (path === "/uploads") return route.fulfill({ json: { id: 42, chunkSize: 8 * 1024 * 1024 } });
        if (path.startsWith("/uploads/42/parts/")) return route.fulfill({ json: { partNumber: Number(path.split("/").at(-1)), etag: "fixture" } });
        if (path === "/uploads/42/complete") return route.fulfill({ json: { verified: true } });
        if (path === "/files/batch-move") {
          const { items } = request.postDataJSON();
          assert.equal(items.length, 2);
          assert.ok(items.every(item => item.wrappedFileKey && item.fileKeyIv));
          return route.fulfill({ json: { results: [{ id: 1, ok: true }, { id: 2, ok: false, status: 409 }] } });
        }
        if (path === "/files/2") return route.fulfill({ json: { file: { id: 2, folderId: 8 } } });
        return route.fulfill({ json: { ok: true } });
      });
      await page.route("**/cloud/cloud.js?*", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: await response.text() + [
          "globalThis.__transfer = {",
          "  decoded: 0,",
          "  setup() {",
          "    state.session.webTransferV2 = true; this.decoded = 0;",
          "    const expected = {};",
          "    Object.assign(TCloudSession, { check: () => expected, headers: () => new Headers(), track: () => () => {}, renew() {} });",
          "    makeThumbnail = async (_file, _signal, onDuration) => { this.decoded++; onDuration?.(1); return __thumb.blob; };",
          "  },",
          "  async upload() {",
          "    const track = { start() {}, phase() {}, partProgress() {}, retry() {} };",
          "    const file = new File([new Uint8Array(16000000)], 'fixture.mp4', { type: 'video/mp4' });",
          "    await uploadOne(file, 1, 1, 8, __thumb.key, new AbortController().signal, createUploadLimiter(2), track, true);",
          "    return [this.decoded, uploadVideoDetailsQueue.length, state.session.webTransferV2];",
          "  },",
          "  async drain() { await drainUploadVideoDetails(); return this.decoded; },",
          "  async move() {",
          "    const tasks = [1, 2].map(id => ({ status: 'ready', sourceId: 8, record: { id, fileKey: __thumb.key }, kind: 'file' }));",
          "    const handled = await moveFilesInBatches(tasks, 9, __thumb.key, false, () => true);",
          "    return [handled.size, ...tasks.map(task => task.status)];",
          "  },",
          "};"
        ].join("\n") });
      });
      await preparePage(page, fixture.origin, 0);
      await page.evaluate(() => __transfer.setup());
      assert.deepEqual(await page.evaluate(() => __transfer.upload()), [0, 1, true]);
      assert.deepEqual(requests.map(([method]) => method), ["PUT"]);
      assert.equal(await page.evaluate(() => __transfer.drain()), 1);
      assert.ok(requests.some(([, path]) => path === "/files/41/thumbnail"));

      mode = "lost";
      requests.length = 0;
      await page.evaluate(() => __transfer.setup());
      assert.deepEqual(await page.evaluate(() => __transfer.upload()), [0, 1, true]);
      assert.deepEqual(requests.map(([method]) => method), ["PUT", "GET"]);
      assert.equal(requests[0][1], requests[1][1]);
      await page.evaluate(() => __transfer.drain());

      requests.length = 0;
      await page.evaluate(() => Object.defineProperty(navigator, "connection", { configurable: true, value: { effectiveType: "3g" } }));
      assert.deepEqual(await page.evaluate(() => __transfer.upload()), [1, 1, true]);
      assert.ok(requests.some(([, path]) => path === "/uploads/42/complete"));
      assert.ok(requests.every(([, path]) => !path.startsWith("/uploads/web/")));
      await page.evaluate(() => __transfer.drain());
      await page.evaluate(() => Reflect.deleteProperty(navigator, "connection"));

      mode = "fallback";
      requests.length = 0;
      assert.deepEqual(await page.evaluate(() => __transfer.upload()), [3, 0, false]);
      assert.ok(requests.some(([, path]) => path === "/uploads/42/complete"));
      await page.evaluate(() => __transfer.drain());

      requests.length = 0;
      assert.deepEqual(await page.evaluate(() => __transfer.move()), [2, "done", "ready"]);
      assert.deepEqual(requests, [["POST", "/files/batch-move"], ["GET", "/files/2"]]);
      assert.deepEqual(errors, []);
      console.log("PASS web transfer", name, { singlePut: true, deferredVideo: true, lostResponse: true, rollback: true, partialMove: true });
    } finally { await browser.close(); }
  }
} finally { await fixture.close(); }
