import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { engines, preparePage, startUIFixture } from "./ui-fixture.mjs";

const MiB = 1024 ** 2;
const benchmark = process.env.TROOM_PACKED_BENCHMARK === "1";
const maxBytes = Number(process.env.TROOM_PACKED_TEST_BYTES) || 65 * MiB + 31;
const uploads = new Map();
let nextId = 0, negotiate = true;
const injectFailures = !benchmark;
let cancellationProbe = null;
const fixture = await startUIFixture(undefined, { async handleRequest(request, response) {
  const url = new URL(request.url, "http://fixture");
  if (!url.pathname.startsWith("/cloud/api/")) return false;
  const path = url.pathname.replace("/cloud/api", "");
  const json = (data, status = 200) => {
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify(data));
  };
  const readJson = async () => {
    const buffers = [];
    for await (const data of request) buffers.push(data);
    return JSON.parse(Buffer.concat(buffers));
  };
  if (path === "/uploads" && request.method === "POST") {
    const body = await readJson();
    const id = ++nextId;
    const config = { id, body, frames: negotiate && body.packedMultipart?.frames, failedPart: false,
      active: 0, peak: 0, written: new Map(), attempts: new Map(), completions: 0, cancellation: cancellationProbe,
      overlap: Promise.withResolvers() };
    uploads.set(id, config);
    json({ id, chunkSize: body.chunkSizeBytes, multipartFrames: config.frames || undefined }, 201);
    return true;
  }
  const abort = path.match(/^\/uploads\/(\d+)$/);
  if (abort && request.method === "DELETE") {
    const config = uploads.get(Number(abort[1]));
    assert.equal(request.headers["x-tcloud-multipart"], config.body.packedMultipart.operation);
    config.cancelled = true;
    json({ ok: true });
    return true;
  }
  const match = path.match(/^\/uploads\/(\d+)\/(parts\/(\d+)|complete)$/);
  if (!match) { json({ ok: true }); return true; }
  const config = uploads.get(Number(match[1]));
  const operation = request.headers["x-tcloud-multipart"];
  assert.equal(operation, config.frames ? config.body.packedMultipart.operation : undefined);
  if (match[2] === "complete") {
    config.completions++;
    const { parts } = await readJson();
    assert.deepEqual(parts.map(p => p.partNumber), Array.from({ length: config.written.size }, (_, i) => i + 1));
    assert.ok(parts.every(p => config.written.get(p.partNumber).etag === p.etag));
    if (injectFailures && config.frames && config.completions === 1) {
      response.destroy(); // Commit succeeded but browser did not receive the reply.
      return true;
    }
    json({ verified: true, id: config.id, storedBytes: config.body.encryptedSizeBytes });
    return true;
  }
  const part = Number(match[3]);
  config.active++;
  config.peak = Math.max(config.peak, config.active);
  if (config.peak >= 2) config.overlap.resolve();
  config.cancellation?.();
  try {
    if (config.cancellation) {
      await delay(500);
      response.destroy();
      return true;
    }
    const hash = createHash("sha256");
    const first = [];
    let size = 0;
    for await (const data of request) {
      hash.update(data);
      if (first.length < 4) first.push(...data.subarray(0, 4 - first.length));
      size += data.length;
    }
    assert.deepEqual(first, [0x54, 0x52, 0x43, 0x31], "the first bytes are an existing encrypted frame");
    const frames = config.frames || 1;
    const start = (part - 1) * frames * config.body.chunkSizeBytes;
    const plain = Math.min(config.body.sizeBytes - start, frames * config.body.chunkSizeBytes);
    assert.equal(size, plain + Math.ceil(plain / config.body.chunkSizeBytes) * 32);
    assert.equal(Number(request.headers["content-length"]), size);
    const etag = hash.digest("hex");
    const previous = config.attempts.get(part);
    if (previous) assert.equal(previous.etag, etag, "a retry sends identical ciphertext");
    config.attempts.set(part, { etag, count: (previous?.count || 0) + 1 });
    if (!benchmark && config.frames && config.peak < 2) {
      // Keep the first response open until a second request starts. Relative
      // WebCrypto and network speed varies under Chromium trace capture.
      await Promise.race([
        config.overlap.promise,
        delay(10000, undefined, { ref: false }).then(() => { throw new Error("parallel part did not start"); }),
      ]);
    }
    // Fixed simulated per-request cost provides a comparable local benchmark.
    await delay(benchmark ? 75 : 40);
    if (injectFailures && config.frames && part === 1 && !config.failedPart) {
      config.failedPart = true;
      json({ error: "fixture retry" }, 503);
      return true;
    }
    config.written.set(part, { etag, size });
    json({ partNumber: part, etag });
    return true;
  } finally { config.active--; }
} });

try {
  for (const [name, engine, launch] of engines) {
    const browser = await engine.launch({ headless: true, ...launch });
    try {
      const page = await browser.newPage({ viewport: { width: 1360, height: 800 } });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.route("**/cloud/cloud.js?*", async route => {
        const response = await route.fetch();
        await route.fulfill({ response, body: await response.text() + [
          "globalThis.__largeTransfer = async size => {",
          "  state.session.webTransferV2 = true;",
          "  const expected = {};",
          "  Object.assign(TCloudSession, { check: () => expected, headers: () => new Headers(), track: () => () => {}, renew() {} });",
          "  Object.defineProperty(navigator, 'connection', { configurable: true, value: { effectiveType: '4g' } });",
          "  const tile = new Blob([new Uint8Array(1024 ** 2).fill(105)]);",
          "  const file = new File([...Array(Math.floor(size / tile.size)).fill(tile), tile.slice(0, size % tile.size)], 'large.bin');",
          "  const limiter = createUploadLimiter(4);",
          "  limiter.multipart = createPackedUploadProfile(4);",
          "  let accounted = 0;",
          "  const tracker = { start() {}, phase() {}, retry() {}, partProgress(_file, _part, attempt, _read, bytes, ack) { if (ack) accounted += bytes; } };",
          "  const controller = new AbortController();",
          "  globalThis.__stopLargeTransfer = () => controller.abort();",
          "  await uploadOne(file, 1, 1, 8, __thumb.key, controller.signal, limiter, tracker, true);",
          "  return accounted;",
          "};"
        ].join("\n") });
      });
      await preparePage(page, fixture.origin, 0);
      negotiate = true;
      const packedStart = performance.now();
      assert.equal(await page.evaluate(bytes => __largeTransfer(bytes), maxBytes), maxBytes);
      const packedMs = performance.now() - packedStart;
      const packed = uploads.get(nextId);
      const frames = Math.min(8, Math.ceil(Math.ceil(maxBytes / (8 * MiB)) / 4));
      assert.equal(packed.frames, frames);
      assert.equal(packed.written.size, Math.ceil(maxBytes / (frames * 8 * MiB)));
      assert.equal(packed.completions, injectFailures ? 2 : 1);
      assert.equal(packed.attempts.get(1).count, injectFailures ? 2 : 1);
      assert.equal([...packed.attempts.values()].filter(part => part.count > 1).length, injectFailures ? 1 : 0);
      assert.ok(packed.peak >= 2 && packed.peak <= 4, "expected 2–4 simultaneous requests, observed " + packed.peak);
      assert.equal([...packed.written.values()].reduce((sum, part) => sum + part.size, 0), packed.body.encryptedSizeBytes);

      negotiate = false;
      const legacyBytes = benchmark ? maxBytes : 40 * MiB;
      const legacyStart = performance.now();
      assert.equal(await page.evaluate(bytes => __largeTransfer(bytes), legacyBytes), legacyBytes);
      const legacyMs = performance.now() - legacyStart;
      const legacy = uploads.get(nextId);
      assert.equal(legacy.written.size, Math.ceil(legacyBytes / (8 * MiB)));
      assert.equal(legacy.completions, 1);
      assert.equal(legacy.frames, false);
      if (!benchmark) {
        negotiate = true;
        const started = new Promise(resolve => { cancellationProbe = resolve; });
        const aborted = assert.rejects(page.evaluate(bytes => __largeTransfer(bytes), 40 * MiB), /AbortError|停止|中止/);
        await Promise.race([started, delay(15000, undefined, { ref: false }).then(() => { throw new Error("the test upload did not start"); })]);
        await page.evaluate(() => __stopLargeTransfer());
        await aborted;
        cancellationProbe = null;
        const cancelled = uploads.get(nextId);
        assert.equal(cancelled.completions, 0);
        assert.equal(cancelled.cancelled, true, "stop cancels the original grouped upload");
      }
      assert.deepEqual(errors, []);
      console.log("PASS large encrypted transfer", name, {
        packedBytes: maxBytes, packedParts: packed.written.size, packedMs: Math.round(packedMs),
        legacyBytes, legacyParts: legacy.written.size, legacyMs: Math.round(legacyMs), packedParallel: packed.peak,
        injectedPartAndCompletionFailure: injectFailures, oldServerFallback: true, cancelled: !benchmark,
      });
    } finally { await browser.close(); }
  }
} finally { await fixture.close(); }
