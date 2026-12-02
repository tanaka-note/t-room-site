import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { Miniflare, convertV4MiniflareOptions } = createRequire(require.resolve("wrangler/package.json"))("miniflare");
globalThis.window = globalThis;
await import("../public/crypto-vault.js");

const source = readFileSync(new URL("../src/index.js", import.meta.url), "utf8")
  .replace(/^import .*;\r?\n/gm, "")
  .replace("export default {", "const applicationWorker = {");

const script = [
  'import { WorkerEntrypoint } from "cloudflare:workers";',
  source,
  'const requireSessionSecret = () => {};',
  'const reads = new WeakMap();',
  'readSession = async request => {',
  '  const sessionId = request.headers.get("X-TCloud-Session");',
  '  if (!sessionId) return null;',
  '  const count = (reads.get(request) || 0) + 1;',
  '  reads.set(request, count);',
  '  if (count > 1 && request.headers.has("X-Fixture-Revoke")) return null;',
  '  return { role: "admin", canUpload: sessionId !== "no-upload", canEditFiles: sessionId !== "no-edit", sessionId };',
  '};',
  'const abortStaleWindowsUploads = async () => {};',
  'export default { async fetch(request, env) {',
  '  const url = new URL(request.url);',
  '  if (url.pathname === "/test/cleanup") { await abortStaleUploads(env); return Response.json({ ok: true }); }',
  '  try { return await handleApi(request, { ...env, WEB_TRANSFER_V2: url.searchParams.has("legacy") ? "false" : "true" }, url, url.pathname); }',
  '  catch (error) { return Response.json({ error: error.message }, { status: error.status || 500 }); }',
  '} };',
].join("\n");

function migrationStatements(sql) {
  const statements = [];
  let buffer = "";
  for (const line of sql.replace(/--[^\n]*/g, "").split("\n")) {
    buffer += line + "\n";
    const trimmed = buffer.trim();
    if (trimmed.endsWith(";") && (!/^CREATE TRIGGER/i.test(trimmed) || /END;$/i.test(trimmed))) {
      statements.push(trimmed);
      buffer = "";
    }
  }
  assert.equal(buffer.trim(), "");
  return statements;
}

async function fixture() {
  const runtime = new Miniflare((convertV4MiniflareOptions || (options => options))({ workers: [{
    modules: true, script, compatibilityDate: "2026-08-01", d1Databases: ["DB"], r2Buckets: ["FILES"],
  }] }));
  const db = await runtime.getD1Database("DB");
  const bucket = await runtime.getR2Bucket("FILES");
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(migrations).filter(name => name.endsWith(".sql")).sort()) {
    const statements = migrationStatements(readFileSync(new URL(name, migrations), "utf8"));
    if (statements.length) await db.batch(statements.map(sql => db.prepare(sql)));
  }
  await db.exec("INSERT INTO cloud_folders (id, name, created_by) VALUES (1, 'A', 'admin'), (2, 'B', 'admin'), (3, 'C', 'admin')");
  const api = (path, options = {}, sessionId = "uploader") => runtime.dispatchFetch("http://localhost" + path, {
    ...options, headers: { "X-TCloud-Session": sessionId, ...options.headers },
  });
  return { runtime, db, bucket, api };
}

async function encryptFixture(size, folderKey) {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i += 4096) data[i] = i / 4096 % 256;
  const packaged = await TRoomCrypto.createFilePackage(new File([data], "fixture.mp4", { type: "video/mp4" }), folderKey, "video");
  const chunks = [];
  for (let i = 0; i < packaged.payload.chunkCount; i++) {
    const offset = i * packaged.payload.chunkSizeBytes;
    chunks.push(await TRoomCrypto.encryptFileChunk(packaged.fileKey, data.subarray(offset, offset + packaged.payload.chunkSizeBytes), i));
  }
  return { packaged, data, chunks, body: Buffer.concat(chunks) };
}

function webPut(file, extra = {}) {
  return { method: "PUT", headers: {
    "X-TCloud-Upload": Buffer.from(JSON.stringify({ folderId: 1, ...file.packaged.payload })).toString("base64url"),
    "Content-Type": "application/octet-stream", "Content-Length": String(file.body.length), ...extra,
  }, body: file.body };
}

test("32.1 MB uses one conditional write, preserves crypto ranges and can be read with the feature off", async () => {
  const { runtime, db, bucket, api } = await fixture();
  try {
    const folderKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const file = await encryptFixture(32_100_000, folderKey);
    const endpoint = "/api/uploads/web/" + crypto.randomUUID();
    const small = await encryptFixture(128, folderKey);
    assert.equal((await api(endpoint + "?legacy", webPut(small))).status, 501);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM cloud_files").first()).n, 0);
    const response = await api(endpoint, webPut(file));
    assert.equal(response.status, 200, await response.clone().text());
    assert.match(response.headers.get("Server-Timing"), /prepare.*r2.*commit/);
    const result = await response.json();
    assert.deepEqual(await (await api(endpoint + "?legacy")).json(), result);
    assert.equal((await api(endpoint, {}, "different-session")).status, 404);
    const row = await db.prepare("SELECT * FROM cloud_files WHERE id = ?").bind(result.id).first();
    assert.equal(row.status, "ready");
    assert.equal(row.multipart_upload_id, null);
    const unlocked = await TRoomCrypto.unlockFileKey(file.packaged.payload, folderKey);
    let offset = 0;
    for (const [index, chunk] of file.chunks.entries()) {
      const object = await bucket.get(row.object_key, { range: { offset, length: chunk.length } });
      const plain = await TRoomCrypto.decryptFileChunk(unlocked, await object.arrayBuffer(), index);
      assert.deepEqual(plain, file.data.subarray(index * file.packaged.payload.chunkSizeBytes, index * file.packaged.payload.chunkSizeBytes + plain.length));
      offset += chunk.length;
    }
    const audit = await db.prepare("SELECT event_type FROM cloud_audit_logs ORDER BY id").all();
    assert.deepEqual(audit.results.map(entry => entry.event_type), ["upload_started", "upload_completed"]);
  } finally { await runtime.dispose(); }
});

test("denied, invalid, interrupted and concurrent operations do not publish the wrong object", async () => {
  const { runtime, db, bucket, api } = await fixture();
  try {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const file = await encryptFixture(128, key);
    const endpoint = "/api/uploads/web/" + crypto.randomUUID();
    assert.equal((await api(endpoint, webPut(file), "no-upload")).status, 403);
    assert.equal((await api(endpoint, webPut(file, { Origin: "http://wrong.invalid" }))).status, 403);
    assert.equal((await api(endpoint, webPut(file, { "X-TCloud-Upload": "invalid" }))).status, 400);
    assert.equal((await api(endpoint, webPut(file, { "Content-Type": "text/plain" }))).status, 400);
    const stopped = await api(endpoint, webPut(file, { "X-Fixture-Revoke": "yes" }));
    assert.equal(stopped.status, 401, await stopped.clone().text());
    const pending = await db.prepare("SELECT * FROM cloud_files").first();
    assert.equal(pending.status, "uploading");
    assert.equal((await api("/api/uploads/" + pending.id, { method: "DELETE" })).status, 404);
    assert.equal((await (await api(endpoint)).json()).verified, false);
    const responses = await Promise.all([api(endpoint, webPut(file)), api(endpoint, webPut(file))]);
    assert.deepEqual(responses.map(result => result.status), [200, 200]);
    assert.deepEqual(await responses[0].json(), await responses[1].json());
    assert.deepEqual(Buffer.from(await (await bucket.get(pending.object_key)).arrayBuffer()), file.body);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM cloud_audit_logs WHERE event_type = 'upload_completed'").first()).n, 1);
    const stale = "/api/uploads/web/" + crypto.randomUUID();
    assert.equal((await api(stale, webPut(file, { "X-Fixture-Revoke": "yes" }))).status, 401);
    const staleRow = await db.prepare("SELECT * FROM cloud_files WHERE status = 'uploading'").first();
    await db.prepare("UPDATE cloud_files SET created_at = datetime('now', '-2 days') WHERE id = ?").bind(staleRow.id).run();
    assert.equal((await api(stale, webPut(file))).status, 409);
    await api("/test/cleanup");
    assert.equal(await bucket.head(staleRow.object_key), null);
    assert.ok(await bucket.head(pending.object_key));
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM cloud_files").first()).n, 1);
  } finally { await runtime.dispose(); }
});

test("batch move preserves partial outcomes and the switch restores the individual API", async () => {
  const { runtime, db, api } = await fixture();
  try {
    await db.exec("INSERT INTO cloud_files (id, folder_id, object_key, original_name, mime_type, media_kind, size_bytes, status, created_by) VALUES (1, 1, 'a','A','text/plain','other',1,'ready','admin'), (2, 1, 'b','B','text/plain','other',1,'ready','admin')");
    const body = JSON.stringify({ folderId: 2, items: [{ id: 1, expectedFolderId: 1 }, { id: 2, expectedFolderId: 3 }] });
    const batch = { method: "POST", headers: { "Content-Type": "application/json" }, body };
    assert.equal((await api("/api/files/batch-move?legacy", batch)).status, 501);
    assert.equal((await api("/api/files/batch-move", batch, "no-edit")).status, 403);
    const response = await api("/api/files/batch-move", batch);
    assert.equal(response.status, 200, await response.clone().text());
    const { results } = await response.json();
    assert.deepEqual(results.map(({ id, ok, status }) => [id, ok, status]), [[1, true, undefined], [2, false, 409]], JSON.stringify({ results, rows: (await db.prepare("SELECT id, folder_id FROM cloud_files ORDER BY id").all()).results }));
    assert.deepEqual((await db.prepare("SELECT folder_id, object_key FROM cloud_files ORDER BY id").all()).results,
      [{ folder_id: 2, object_key: "a" }, { folder_id: 1, object_key: "b" }]);
    assert.equal((await api("/api/files/2?legacy", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ folderId: 2, expectedFolderId: 1 }) })).status, 200);
  } finally { await runtime.dispose(); }
});

test("packed multipart stores ordinary crypto frames and recovers after R2 completion without republishing", async () => {
  const { runtime, db, bucket, api } = await fixture();
  try {
    const folderKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const file = await encryptFixture(17 * 1024 * 1024 + 29, folderKey);
    const operation = crypto.randomUUID();
    const begin = { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      ...file.packaged.payload, folderId: 1, packedMultipart: { operation, frames: 2 },
    }) };
    const legacy = await api("/api/uploads?legacy", begin);
    assert.equal(legacy.status, 201);
    assert.equal((await legacy.json()).multipartFrames, undefined);
    const response = await api("/api/uploads", begin);
    assert.equal(response.status, 201, await response.clone().text());
    const init = await response.json();
    assert.equal(init.multipartFrames, 2);
    const operationHeaders = { "X-TCloud-Multipart": operation };
    const putPart = (number, bytes, headers = operationHeaders, session) => api("/api/uploads/" + init.id + "/parts/" + number, {
      method: "PUT", body: bytes, headers: {
        "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length), ...headers,
      },
    }, session);
    const bodies = [Buffer.concat(file.chunks.slice(0, 2)), Buffer.from(file.chunks[2])];
    assert.equal((await putPart(1, Buffer.alloc(64), {})).status, 403);
    assert.equal((await putPart(1, Buffer.alloc(64))).status, 400);
    assert.equal((await putPart(1, Buffer.alloc(64), operationHeaders, "other-session")).status, 403);
    assert.equal((await putPart(3, Buffer.alloc(64))).status, 400);
    const parts = [];
    for (const [index, body] of bodies.entries()) {
      const part = await putPart(index + 1, body);
      assert.equal(part.status, 200, await part.clone().text());
      parts.push(await part.json());
    }
    const repeat = await putPart(1, bodies[0]);
    assert.equal(repeat.status, 200);
    // R2 part ETags are opaque. Only the most recent successful reply is used.
    parts[0] = await repeat.json();
    assert.equal(parts[0].partNumber, 1);
    const complete = (chunks, headers = {}) => ({
      method: "POST", body: JSON.stringify({ parts: chunks }),
      headers: { ...operationHeaders, "Content-Type": "application/json", ...headers },
    });
    const path = "/api/uploads/" + init.id + "/complete";
    assert.equal((await api(path, complete(parts.slice().reverse()))).status, 400);
    assert.equal((await api(path, complete(parts, { "X-Fixture-Revoke": "yes" }))).status, 401, "a successful R2 write cannot bypass reauthorization");
    let row = await db.prepare("SELECT * FROM cloud_files WHERE id = ?").bind(init.id).first();
    assert.equal(row.status, "uploading");
    assert.equal((await bucket.head(row.object_key)).size, file.packaged.payload.encryptedSizeBytes);
    const confirmed = await api(path + "?legacy", complete(parts));
    assert.equal(confirmed.status, 200, await confirmed.clone().text());
    const result = await confirmed.json();
    assert.equal(result.storedBytes, file.body.length);
    assert.deepEqual(await (await api(path, complete(parts))).json(), result);
    assert.equal((await api(path, complete(parts), "other-session")).status, 403);
    assert.equal((await db.prepare("SELECT COUNT(*) AS n FROM cloud_audit_logs WHERE target_id = ? AND event_type = 'upload_completed'").bind(init.id).first()).n, 1);
    row = await db.prepare("SELECT * FROM cloud_files WHERE id = ?").bind(init.id).first();
    assert.equal(row.status, "ready");
    assert.equal(row.multipart_upload_id, null);
    const unlocked = await TRoomCrypto.unlockFileKey(file.packaged.payload, folderKey);
    const offset = file.chunks[0].length + file.chunks[1].length;
    const last = await bucket.get(row.object_key, { range: { offset, length: file.chunks[2].length } });
    const lastPlain = await TRoomCrypto.decryptFileChunk(unlocked, await last.arrayBuffer(), 2);
    assert.deepEqual(lastPlain, file.data.subarray(2 * file.packaged.payload.chunkSizeBytes));
    assert.equal((await api("/api/uploads/" + init.id, { method: "DELETE", headers: operationHeaders })).status, 404);
    assert.ok(await bucket.head(row.object_key));

    const abandonedOperation = crypto.randomUUID();
    const abandoned = await (await api("/api/uploads", { ...begin, body: JSON.stringify({
      ...file.packaged.payload, folderId: 1, packedMultipart: { operation: abandonedOperation, frames: 2 },
    }) })).json();
    const abandonedPath = "/api/uploads/" + abandoned.id;
    assert.equal((await api(abandonedPath, { method: "DELETE", headers: operationHeaders })).status, 403);
    assert.equal((await api(abandonedPath, { method: "DELETE", headers: { "X-TCloud-Multipart": abandonedOperation } })).status, 200);
    assert.equal(await db.prepare("SELECT id FROM cloud_files WHERE id = ?").bind(abandoned.id).first(), null);

    const pendingFile = await encryptFixture(256, folderKey);
    const pendingOperation = crypto.randomUUID();
    const pending = await (await api("/api/uploads", { ...begin, body: JSON.stringify({
      ...pendingFile.packaged.payload, folderId: 1, packedMultipart: { operation: pendingOperation, frames: 1 },
    }) })).json();
    const pendingPath = "/api/uploads/" + pending.id;
    const pendingPart = await api(pendingPath + "/parts/1", { method: "PUT", body: pendingFile.body, headers: {
      "Content-Type": "application/octet-stream", "Content-Length": String(pendingFile.body.length),
      "X-TCloud-Multipart": pendingOperation,
    } });
    assert.equal(pendingPart.status, 200);
    const partInfo = await pendingPart.json();
    assert.equal((await api(pendingPath + "/complete", complete([partInfo], {
      "X-TCloud-Multipart": pendingOperation, "X-Fixture-Revoke": "yes",
    }))).status, 401);
    const pendingRow = await db.prepare("SELECT * FROM cloud_files WHERE id = ?").bind(pending.id).first();
    assert.ok(await bucket.head(pendingRow.object_key));
    await db.prepare("UPDATE cloud_files SET created_at = datetime('now', '-2 days') WHERE id = ?").bind(pending.id).run();
    await api("/test/cleanup");
    assert.ok(await bucket.head(pendingRow.object_key), "cleanup keeps a recently active transfer");
    await db.prepare("UPDATE cloud_files SET updated_at = datetime('now', '-2 days') WHERE id = ?").bind(pending.id).run();
    await api("/test/cleanup");
    assert.equal(await bucket.head(pendingRow.object_key), null);
    assert.ok(await bucket.head(row.object_key), "cleanup never changes a published file");
  } finally { await runtime.dispose(); }
});
