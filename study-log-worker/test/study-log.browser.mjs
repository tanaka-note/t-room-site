import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fixture } from './fixture.mjs';
const require = createRequire(new URL('../../diary-worker/package.json', import.meta.url));
const { chromium } = require('playwright');
const client = fixture();
const mime = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css' };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname.startsWith('/study-log/api/')) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const response = await client.worker.fetch(new Request(url, { method: req.method,
        headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
      return;
    }
    const name = url.pathname.slice('/study-log/'.length) || 'index.html';
    const path = url.pathname.startsWith('/assets/') ? new URL('../..' + url.pathname, import.meta.url) : new URL('../public/' + name, import.meta.url);
    const file = await readFile(path);
    res.writeHead(200, { 'Content-Type': mime[path.pathname.split('.').at(-1)] || 'application/octet-stream' });
    res.end(file);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block', isMobile: true, hasTouch: true });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.route('**/passkey-client.js?*', route => route.fulfill({ contentType: 'text/javascript',
    body: "globalThis.TRoomPasskeys = { authenticate: async () => ({ handoff: { handoffToken: 'handoff-study-log-fixture' } }) };" }));
  await page.goto(`http://127.0.0.1:${server.address().port}/study-log/`);
  await page.getByRole('button', { name: 'パスキーでログイン' }).click();
  await page.getByRole('button', { name: '記録する' }).click();
  const editor = page.locator('#editor-dialog');
  await editor.getByRole('button', { name: '学習日をカレンダーから選ぶ' }).click();
  await page.keyboard.press('Escape');
  await editor.locator('#record-date').click();
  await page.locator('#date-wheel-dialog[open]').waitFor();
  await page.getByRole('button', { name: '完了', exact: true }).click();
  const picker = page.locator('#picker-dialog');
  const hours = editor.locator('#record-hours'), minutes = editor.locator('#record-minutes');
  await hours.click();
  const hourWheel = picker.getByRole('listbox', { name: '時間' });
  assert.equal(await hourWheel.getByRole('option', { selected: true }).innerText(), '0時間');
  await hourWheel.dispatchEvent('wheel', { deltaY: 600, cancelable: true });
  assert.equal(await hourWheel.getByRole('option', { selected: true }).innerText(), '1時間');
  await picker.getByRole('button', { name: '決定' }).click();
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await hours.innerText(), '1時間');
  assert.equal(await hours.evaluate(el => el === document.activeElement), true);

  await minutes.click();
  const minuteWheel = picker.getByRole('listbox', { name: '分' });
  for (let i = 0; i < 4; i++) await minuteWheel.press('PageDown');
  assert.equal(await minuteWheel.getByRole('option', { selected: true }).innerText(), '20分');
  await page.touchscreen.tap(5, 5);
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await minutes.innerText(), '20分');
  assert.equal(await editor.isVisible(), true);

  await minutes.click();
  assert.equal(await minuteWheel.getByRole('option', { selected: true }).innerText(), '20分');
  await minuteWheel.press('End');
  await page.goBack();
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await minutes.innerText(), '20分');
  await hours.click();
  await hourWheel.press('End');
  await page.keyboard.press('Escape');
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await hours.innerText(), '1時間');
  await editor.getByLabel('科目').selectOption('contributions');
  await editor.getByLabel('学習範囲').fill('延納');
  await editor.getByLabel('学んだポイント', { exact: true }).fill('納期限を復習');
  const updateDeferred = await page.evaluate(() => !document.dispatchEvent(new Event('troom:before-auto-update', { cancelable: true })));
  assert.equal(updateDeferred, true);
  await editor.getByRole('button', { name: '保存する' }).click();
  await page.getByText('当日合計 1時間20分').waitFor();
  assert.equal(await page.locator('#week-total').innerText(), '1時間20分');
  await page.locator('#search').fill('納期限');
  await page.waitForResponse(response => response.url().includes('q=%E7%B4%8D%E6%9C%9F%E9%99%90'));
  await page.getByText('延納', { exact: true }).waitFor();
  await page.getByRole('button', { name: '検索キーワードをクリア' }).click();
  assert.equal(await page.locator('#search').inputValue(), '');
  assert.equal(await page.locator('#search').evaluate(el => el === document.activeElement), true);
  await page.getByRole('button', { name: /記録を編集/ }).click();
  await minutes.click();
  assert.equal(await minuteWheel.getByRole('option', { selected: true }).innerText(), '20分');
  await minuteWheel.press('ArrowDown');
  await minuteWheel.press('Enter');
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await minutes.innerText(), '21分');
  await editor.getByLabel('学習範囲').fill('入力を破棄する検証');
  await page.goBack();
  const discard = page.locator('#discard-dialog[open]');
  await discard.getByRole('button', { name: '入力を続ける' }).click();
  assert.equal(await editor.getByLabel('学習範囲').inputValue(), '入力を破棄する検証');
  await editor.getByLabel('学習範囲').fill('確定保険料');
  await editor.getByRole('button', { name: '保存する' }).click();
  await page.getByText('当日合計 1時間21分').waitFor();
  await page.getByText('確定保険料', { exact: true }).waitFor();
  await page.reload();
  await page.getByText('確定保険料', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log('Study Log mobile browser: login, date and duration wheels, save, search clear, Back, edit and reload verified.');
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
  client.close();
}
