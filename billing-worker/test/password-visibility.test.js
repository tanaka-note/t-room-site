import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("billing login separates home navigation and passkey recovery", async () => {
  const [html, client, css] = await Promise.all([
    readFile(new URL("../public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../public/billing.js", import.meta.url), "utf8"),
    readFile(new URL("../public/billing.css", import.meta.url), "utf8")
  ]);
  assert.match(html, /パスキーを使ってログインしてください。/);
  assert.match(html, /id="passkey-login" class="button primary full(?: [^"]*)?"/);
  assert.match(html, /class="passkey-icon"[\s\S]*aria-hidden="true"/);
  const login = html.match(/<section id="login-view"[^>]*>[\s\S]*?<\/section>/)?.[0];
  assert.ok(login, "regular billing login section is present");
  const home = '<a href="https://tanaka-note.com/">T-lainへ戻る</a>';
  const recovery = '<nav aria-label="パスキーの登録・復旧"><a href="/security/">パスキーの登録・復旧</a></nav>';
  assert.ok(login.indexOf(home) > login.indexOf('id="passkey-login"'), 'the home link follows the passkey button');
  assert.ok(login.indexOf(recovery) > login.indexOf(home), 'the recovery link follows the separate home link');
  assert.doesNotMatch(html, /id="login-(?:form|id|password|submit)"|password-toggle|remember-login|auth-divider|password-login-audit\.js/);
  assert.doesNotMatch(client, /login-password|login-id|login-form|PasswordCredential|saveLoginPreference|restoreLoginPreference|togglePassword|TRoomPasswordLoginAudit/);
  assert.doesNotMatch(css, /password-field|password-eye|password-toggle|remember-login|auth-divider|icon-button|form-stack/);
});
