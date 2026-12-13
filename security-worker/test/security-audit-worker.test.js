import assert from "node:assert/strict";
import test from "node:test";
import { buildSecurityAuditEvent, recordSecurityAudit } from "../../assets/security-audit-worker.js";

test("session resume carries a hashed session identifier and never the raw cookie value", async () => {
  const request = new Request("https://tanaka-note.com/diary/api/session", {
    headers: { "CF-Connecting-IP": "192.0.2.10", "User-Agent": "Test Browser" }
  });
  const event = await buildSecurityAuditEvent(request, {
    service: "diary",
    eventType: "session_resume",
    outcome: "success",
    identityId: "identity-1",
    serviceLinkId: "link-1",
    serviceAccountId: "main-user",
    role: "user",
    authMethod: "password",
    sessionId: "raw-session-id",
    credentialId: "credential-1",
    expiresAt: 4102444800,
    sessionVersion: "3:1",
    passkeySessionEpoch: 7
  }, "audit-test-salt");
  assert.equal(event.eventType, "session_resume");
  assert.equal(event.serviceLinkId, "link-1");
  assert.notEqual(event.sessionIdHash, "raw-session-id");
  assert.ok(event.sessionIdHash);
  assert.equal(event.credentialId, "credential-1");
  assert.equal(event.expiresAt, 4102444800);
  assert.equal(event.sessionVersion, "3:1");
  assert.equal(event.passkeySessionEpoch, 7);
  assert.doesNotMatch(JSON.stringify(event), /raw-session-id|cookie|password_hash|private_key/);
});

test("an unauthenticated session probe is not an audit event", async () => {
  const source = await import("node:fs/promises").then(({ readFile }) => readFile(new URL("../../diary-worker/src/index.js", import.meta.url), "utf8"));
  assert.match(source, /if \(session\) await recordSecurityAudit[\s\S]*eventType: "session_resume"/);
});

test("successful synchronous audit delivery does not also enqueue", async () => {
  const stored = [];
  const queued = [];
  const result = await recordSecurityAudit({
    AUDIT_IP_SALT: "audit-test-salt",
    SECURITY: { recordAuditEvent: async (event) => stored.push(event) },
    SECURITY_AUDIT: { send: async (event) => queued.push(event) }
  }, new Request("https://tanaka-note.com/diary/api/login"), {
    service: "diary", eventType: "password_login_success", outcome: "success",
    serviceAccountId: "main-admin", role: "global_owner", authMethod: "password", sessionId: "session-one"
  });
  assert.equal(result.mode, "synchronous");
  assert.equal(stored.length, 1);
  assert.equal(queued.length, 0);
  assert.equal(stored[0].eventId, result.eventId);
});

test("synchronous failure enqueues the exact same idempotent event and never rejects login", async () => {
  const attempted = [];
  const queued = [];
  const result = await recordSecurityAudit({
    AUDIT_IP_SALT: "audit-test-salt",
    SECURITY: { recordAuditEvent: async (event) => { attempted.push(event); throw new Error("temporary RPC failure"); } },
    SECURITY_AUDIT: { send: async (event) => queued.push(event) }
  }, new Request("https://tanaka-note.com/diary/api/session"), {
    service: "diary", eventType: "session_resume", outcome: "success",
    identityId: "identity-1", serviceLinkId: "link-1", serviceAccountId: "main-user",
    role: "user", authMethod: "password", sessionId: "session-two"
  });
  assert.equal(result.mode, "queue");
  assert.equal(attempted.length, 1);
  assert.equal(queued.length, 1);
  assert.deepEqual(queued[0], attempted[0]);
  assert.equal(queued[0].eventId, result.eventId);
});

test("audit RPC and Queue failure both fail open without exposing secrets", async () => {
  const result = await recordSecurityAudit({
    SECURITY: { recordAuditEvent: async () => { throw new Error("RPC unavailable"); } },
    SECURITY_AUDIT: { send: async () => { throw new Error("Queue unavailable"); } }
  }, new Request("https://tanaka-note.com/billing/api/login"), {
    service: "billing", eventType: "password_login_success", outcome: "success",
    serviceAccountId: "owner", authMethod: "password", sessionId: "raw-session-id",
    details: { password: "never-store", authProof: "never-store", note: "safe" }
  });
  assert.equal(result.delivered, false);
  assert.equal(result.mode, "none");
  assert.ok(result.eventId);
});

test("all service login and resume success paths await synchronous Security delivery", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const relative of ["../../cloud-worker/src/index.js", "../../diary-worker/src/index.js", "../../billing-worker/src/index.js"]) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /eventType\s*:\s*["']password_login_success["']/);
    const events = ["password_login_failure", "session_resume"];
    // The Billing handoff is covered by the response-timing test below.
    if (!relative.includes("billing-worker")) events.push("passkey_login_success");
    for (const event of events) {
      const synchronousAudit = new RegExp(`await\\s+recordSecurityAudit\\s*\\(\\s*env\\s*,\\s*request\\s*,\\s*\\{[^{}]*\\beventType\\s*:\\s*["']${event}["']`);
      assert.match(source, synchronousAudit, `${relative}: ${event} must await Security delivery`);
    }
  }
});

test("Billing passkey handoff waits for Security audit delivery before responding", async () => {
  const { fixture } = await import("./password-login-audit-fixture.mjs");
  const billing = fixture("billing");
  const auditStarted = Promise.withResolvers();
  const finishAudit = Promise.withResolvers();
  billing.env.SECURITY.redeemHandoff = async () => ({
    identityId: "audit-fixture",
    credentialId: "fixture-credential",
    serviceLinkId: "fixture-link",
    serviceAccountId: billing.accountId,
    sessionEpoch: 1
  });
  billing.env.SECURITY.passkeyRollingSession = async ({ service, action }) => ({
    valid: service === "billing" && action === "register"
  });
  billing.env.SECURITY.recordAuditEvent = async (event) => {
    auditStarted.resolve(event);
    await finishAudit.promise;
  };

  let responded = false;
  const response = billing.request("passkey/handoff", { handoffToken: "audit-fixture" }).then((result) => {
    responded = true;
    return result;
  });
  try {
    const event = await Promise.race([auditStarted.promise, response.then(() => null)]);
    assert.equal(event?.eventType, "passkey_login_success");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(responded, false, "handoff response must wait for the audit RPC to finish");
    finishAudit.resolve();
    assert.equal((await response).status, 200);
    assert.equal(billing.queued.length, 0);
  } finally {
    finishAudit.resolve();
    await response.finally(() => billing.close());
  }
});
