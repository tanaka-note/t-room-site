import assert from 'node:assert/strict';
import { assertStandardLoginCard, loginGuidance, loginHome, loginLabel, loginTitles } from './login-card.mjs';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, extname, sep } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../diary-worker/package.json', import.meta.url));
const { chromium } = require('playwright');
const registry = JSON.parse(await readFile(resolve(root, 'web-apps.json')));
const apps = [];
for (const app of registry.apps) {
  for (const [index, entrypoint] of app.entrypoints.entries()) {
    const source = await readFile(resolve(root, entrypoint), 'utf8');
    assertStandardLoginCard(source, app, { expected: index === 0 && Object.hasOwn(loginTitles, app.id) });
    if (index === 0 && /passkey-login-button/.test(source)) apps.push(app);
  }
}
const mime = { '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.html': 'text/html', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  try {
    const path = new URL(req.url, 'http://fixture.test').pathname;
    const app = registry.apps.filter(a => a.deployCwd !== '.').find(a => path.startsWith(new URL(a.publicUrls[0]).pathname));
    const base = app ? new URL(app.publicUrls[0]).pathname : '/';
    const directory = app ? resolve(root, dirname(app.entrypoints[0])) : resolve(root, 'assets');
    if (!app && !path.startsWith('/assets/')) { res.writeHead(404); res.end('missing'); return; }
    let file = app ? resolve(directory, path.slice(base.length) || 'index.html') : resolve(root, '.' + path);
    if (!file.startsWith(directory + sep)) { res.writeHead(404); res.end('missing'); return; }
    if (file.endsWith('/cloud/cloud.js')) file = resolve(root, 'cloud-worker/public/cloud.js');
    const data = await readFile(file);
    res.writeHead(200, { 'Content-Type': mime[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }); res.end(data);
  } catch { res.writeHead(404); res.end('missing'); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless: true });
const results = [];
try {
  for (const width of [1440, 390, 320]) for (const app of apps) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
    try {
      const page = await context.newPage(), errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/api/**', route => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/security/api/setup/status') return route.fulfill({ json: {} });
        if (path === '/security/api/status') return route.fulfill({ json: { enabled: true, initialized: true, adminAuthenticated: false } });
        if (path === '/cloud/api/session') return route.fulfill({ json: { authenticated: false } });
        return route.fulfill({ status: 401, json: { error: 'パスキーでログインしてください。' } });
      });
      await page.goto(origin + new URL(app.publicUrls[0]).pathname);
      const button = page.locator('.passkey-login-button:visible').first();
      await button.waitFor({ state: 'visible' });
      const card = button.locator('xpath=ancestor::*[contains(concat(" ",normalize-space(@class)," ")," tlain-login-card ")]').first();
      await card.waitFor({ state: 'visible' });
      if (app.id !== 'security') {
        const links = card.getByRole('link');
        assert.equal(await links.count(), 1, `${app.id}: the home link is the only link in the regular login card`);
        const home = card.getByRole('link', { name: 'T-lainへ戻る', exact: true });
        assert.equal(await home.getAttribute('href'), loginHome, app.id);
        assert.equal(await card.locator('h1').innerText(), loginTitles[app.id], app.id);
        assert.equal(await button.innerText(), loginLabel, app.id);
        const homeFollowsButton = await home.evaluate(link => {
          const login = link.closest('.tlain-login-card').querySelector('.passkey-login-button');
          return Boolean(login.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        assert.ok(homeFollowsButton, `${app.id}: the home link must follow the login button`);
        const brand = card.getByText('T-lain', { exact: true });
        const brandPrecedesTitle = await brand.evaluate(label => {
          const title = label.closest('.tlain-login-card').querySelector('h1');
          return Boolean(label.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING);
        });
        assert.ok(brandPrecedesTitle, `${app.id}: T-lain must precede the service name`);
        assert.equal(await button.locator('.passkey-icon').count(), 1, `${app.id}: the passkey button must show the key icon`);
      }
      const guidance = card.locator('.tlain-login-guidance');
      assert.equal(await guidance.innerText(), loginGuidance, app.id);
      assert.equal(await card.evaluate(el => el.querySelector('h1').nextElementSibling === el.querySelector('.tlain-login-guidance')), true, `${app.id}: service name must precede guidance without an introduction`);
      assert.equal(await guidance.evaluate(el => Boolean(el.compareDocumentPosition(el.closest('.tlain-login-card').querySelector('.passkey-login-button')) & Node.DOCUMENT_POSITION_FOLLOWING)), true, `${app.id}: guidance must precede login button`);
      assert.deepEqual(await card.locator('p:not(.tlain-login-guidance):not(.eyebrow):not(.tlain-login-brand):not(.step-label):not([role="status"]):not([role="alert"])').allTextContents().then(texts => texts.map(text => text.trim()).filter(Boolean)), [], `${app.id}: no service introduction in login card`);
      const metrics = await card.evaluate(el => {
        const rect = el.getBoundingClientRect(), style = getComputedStyle(el);
        const b = el.querySelector('.passkey-login-button'), br = b.getBoundingClientRect(), bs = getComputedStyle(b);
        return { x: rect.x, width: rect.width, right: rect.right, background: style.backgroundColor, radius: style.borderRadius, buttonWidth: br.width, buttonHeight: br.height, buttonColor: bs.backgroundColor, padding: parseFloat(style.paddingLeft), border: parseFloat(style.borderLeftWidth), overflow: document.documentElement.scrollWidth > innerWidth };
      });
      assert.equal(Math.round(metrics.width), Math.min(440, width - (width <= 600 ? 32 : 48)), app.id);
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(244, 246, 243)', app.id);
      assert.equal(metrics.background, 'rgb(255, 255, 255)', app.id);
      assert.equal(metrics.radius, '18px', app.id);
      assert.equal(metrics.buttonColor, 'rgb(87, 114, 99)', app.id);
      assert.ok(metrics.buttonHeight >= 48, app.id);
      assert.ok(Math.abs(metrics.buttonWidth - (metrics.width - 2 * metrics.padding - 2 * metrics.border)) < 2, app.id);
      assert.ok(metrics.x >= 15 && metrics.right <= width - 15, app.id);
      assert.equal(metrics.overflow, false, app.id);
      if (process.env.TLAIN_LOGIN_SCREENSHOTS && width === 390) {
        await mkdir(process.env.TLAIN_LOGIN_SCREENSHOTS, { recursive: true });
        await page.screenshot({ path: resolve(process.env.TLAIN_LOGIN_SCREENSHOTS, app.id + '.png') });
      }
      // Existing handlers retain their IDs; visible login notices belong to the card.
      const statusId = await card.locator('xpath=parent::*').getAttribute('data-login-status');
      if (statusId) {
        await page.evaluate(id => { const node = document.getElementById(id); node.hidden = false; node.textContent = '表示確認'; }, statusId);
        await page.waitForFunction(id => document.getElementById(id).closest('.tlain-login-card'), statusId);
        await card.evaluate(el => { el.hidden = true; });
        await page.waitForFunction(id => !document.getElementById(id).closest('.tlain-login-card'), statusId);
        assert.equal(await page.locator('[data-login-app-header]:visible').count(), 1, app.id);
      }
      assert.deepEqual(errors, [], app.id);
      results.push({ app: app.id, width, card: Math.round(metrics.width), button: Math.round(metrics.buttonWidth) });

    } finally { await context.close(); }
  }
} finally { await browser.close(); await new Promise(done => server.close(done)); }
console.log('Shared login cards passed: ' + JSON.stringify(results));
