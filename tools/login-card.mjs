import assert from "node:assert/strict";

export const loginTitles = Object.freeze({
  diary: "日記",
  billing: "請求書管理システム",
  cloud: "T-Cloud Storage",
  inventory: "在庫照会",
  payments: "支払明細",
  household: "家計簿",
  workout: "ワークアウト",
  "study-log": "学習記録",
  portfolio: "資産運用報告"
});

export const loginGuidance = "パスキーを使ってログインしてください。";
export const loginLabel = "パスキーでログイン";
export const loginHome = "https://tanaka-note.com/";
const keyIcon = '<svg class="passkey-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="8" cy="8" r="5"/><path d="m12 12 9 9m-4-4 3-3m-6 0 3-3"/></svg>';

function region(source, name, render) {
  const pattern = new RegExp(`(<!-- tlain-login:${name} -->)([\\s\\S]*?)(<!-- /tlain-login:${name} -->)`, "g");
  assert.equal([...source.matchAll(pattern)].length, 1, `Expected one login card ${name} region`);
  return source.replace(pattern, (_, start, current, end) => start + render(current) + end);
}

// Preserve the service's title/status hooks and button attributes in the static shell.
export function renderLoginCard(source, app) {
  const title = loginTitles[app.id];
  assert.ok(title, `${app.id}: register the official login title in tools/login-card.mjs`);
  const heading = region(source, "heading", current => {
    const titleTag = current.match(/<h1(?:\s[^>]*)?>/)?.[0];
    const guidanceTag = current.match(/<p\b[^>]*\btlain-login-guidance\b[^>]*>/)?.[0];
    assert.ok(titleTag && guidanceTag, `${app.id}: missing login title or guidance tag`);
    const guidance = guidanceTag.includes('id="boot-message"') ? "ログイン状態を確認しています…" : loginGuidance;
    return `<p class="tlain-login-brand">T-lain</p>${titleTag}${title}</h1>${guidanceTag}${guidance}</p>`;
  });
  const button = region(heading, "button", current => {
    const tag = current.match(/<button\b[^>]*\bpasskey-login-button\b[^>]*>/)?.[0];
    assert.ok(tag, `${app.id}: missing the service's passkey button hook`);
    return `${tag}${keyIcon}<span id="passkey-login-label" class="passkey-login-label">${loginLabel}</span></button>`;
  });
  return region(button, "home", () => `<a href="${loginHome}">T-lainへ戻る</a>`);
}

export function assertStandardLoginCard(source, app, { expected = false } = {}) {
  if (app.id === "security" || (!expected && !/passkey-login-button|パスキーでログイン/.test(source))) return;
  assert.equal(source, renderLoginCard(source, app), `${app.id}: regenerate the standard login card using web-apps sync`);
}
