import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

test("認証確認中はログイン画面を見せず、初期データ後に本体を表示する", async () => {
  const [html, script] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/billing.js", import.meta.url), "utf8")
  ]);

  assert.match(html, /id="boot-view"[^>]*aria-busy="true"/);
  assert.match(html, /id="login-view"[^>]*hidden/);
  assert.match(html, /id="app-view"[^>]*hidden/);
  const resume = script.slice(script.indexOf("async function resumeSession()"),script.indexOf("function updateSessionExpiry("));
  assert.equal(resume.includes("if (!session.authenticated)"),true);
  assert.ok(resume.indexOf("loadBillingDeviceKeys(session, startup)") > 0 && resume.indexOf("loadBillingDeviceKeys(session, startup)") < resume.indexOf("await enterApp(session)"));
  const enterApp = script.match(/async function enterApp\(session\) \{[\s\S]*?\n  \}/)?.[0] || "";
  assert.ok(enterApp.indexOf("await loadSummary()") < enterApp.indexOf('el["app-view"].hidden = false'), "月次データ取得前に空の本体を表示しません");
  assert.match(script, /function showLogin\(\) \{\s*el\["boot-view"\]\.hidden = true;/);
});
