import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fixture, seedLegacyRecord } from './fixture.mjs';
import { imageFixture } from './image-fixture.mjs';
const require = createRequire(new URL('../../diary-worker/package.json', import.meta.url));
const { chromium } = require('playwright');
const media = await imageFixture();
const client = fixture(undefined, media.bindings);

const noteRows = client.db.prepare('INSERT INTO study_notebook_entries VALUES(?,?,?,?,?,?,?,?,1,?,NULL)');
for (let day = 1; day <= 26; day++) {
  const date = '2025-09-' + String(day).padStart(2, '0');
  noteRows.run(crypto.randomUUID(), 'labor_standards', 'labor_standards/principles', date, date,
    JSON.stringify([{ type:'title', text:'学習例' + day }]), '学習例' + day, '学習例' + day, crypto.randomUUID());
}
noteRows.run(crypto.randomUUID(), 'employment', 'employment/basic', '2025-09-02', '2025-09-02',
  JSON.stringify([{ type:'title', text:'基本手当の復習' }]), '基本手当の復習', '基本手当の復習', crypto.randomUUID());
seedLegacyRecord(client.db, { date: '2025-09-30' });
seedLegacyRecord(client.db, { date: '2025-09-30', scope: '削除する旧記録', minutes: 20 });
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
  const main = page.locator('#content');
  await main.getByRole('heading', { name: '労働基準法', exact: true }).waitFor();
  assert.equal(await page.getByText('田中宏知', { exact: true }).count(), 0);
  assert.equal(await main.locator('.entry').count(), 5);
  await main.getByRole('button', { name: 'さらにひらく' }).click();
  assert.equal(await main.locator('.entry').count(), 25);
  await main.getByRole('button', { name: '全て開く' }).click();
  assert.equal(await main.locator('.entry').count(), 28);
  await main.getByRole('button', { name: 'ノートの目次', exact: true }).click();
  await page.locator('#index-dialog').getByRole('button', { name: /^賃金 / }).click();
  await main.getByRole('heading', { name: '賃金', exact: true }).waitFor();
  await main.getByRole('button', { name: '＋ このフォルダに追記' }).click();
  await page.keyboard.insertText('割増賃金の復習');
  const editable = main.locator('.entry-copy[contenteditable=true]').last();
  await editable.getByText('割増賃金の復習').waitFor();
  await main.getByText('保存済み', { exact: true }).waitFor();
  const fixturePage = await browser.newPage({ viewport: { width: 180, height: 100 } });
  await fixturePage.setContent('<p>学習記録 fixture</p>');
  const png = await fixturePage.screenshot();
  await fixturePage.close();
  const file = page.waitForEvent('filechooser');
  await main.getByRole('button', { name: '画像', exact: true }).click();
  await (await file).setFiles({ name: '資料.png', mimeType: 'image/png', buffer: png });
  await main.getByRole('button', { name: '資料.pngを拡大' }).click();
  const photo = page.locator('#study-photo-dialog');
  await photo.locator('#photo-viewer-image:visible').waitFor();
  const stage = photo.locator('#study-photo-stage');
  const bounds = await stage.boundingBox();
  await stage.dispatchEvent('wheel', { deltaY: -360, cancelable: true, clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 });
  assert.notEqual(await photo.locator('#study-photo-zoom').innerText(), '100%');
  await photo.getByRole('button', { name: '画像を閉じる' }).click();
  await main.getByText('保存済み', { exact: true }).waitFor();

  await main.getByRole('button', { name: '学習を記録' }).click();
  const activity = page.locator('#activity-dialog');
  await activity.locator('#activity-date').click();
  await page.locator('#date-wheel-dialog[open]').waitFor();
  await page.getByRole('button', { name: '完了', exact: true }).click();
  await activity.locator('#activity-hours').click();
  await page.getByRole('listbox', { name: '時間' }).press('ArrowDown');
  await page.getByRole('button', { name: '決定', exact: true }).click();
  assert.equal(await activity.locator('#activity-hours').innerText(), '1時間');
  await activity.getByRole('button', { name: '学習時間を保存' }).click();
  await page.getByRole('button', { name: '学習履歴', exact: true }).click();
  await main.getByText('累計 1時間50分', { exact: true }).waitFor();
  await main.locator('.list-row').filter({ hasText: '旧版の記録' }).getByRole('button').click();
  await main.getByRole('button', { name: 'ノートに引き継ぐ', exact: true }).click();
  const move = page.locator('#move-dialog');
  await move.locator('#move-folder').selectOption('labor_standards/principles');
  await move.getByRole('button', { name: '引き継ぐ', exact: true }).click();
  await main.locator('.entry-copy[contenteditable=true]').getByText('旧本文').waitFor();
  await main.getByRole('button', { name: '分類を変更', exact: true }).waitFor();
  await page.getByRole('button', { name: '学習履歴', exact: true }).click();
  await main.getByText('累計 1時間50分', { exact: true }).waitFor();
  await main.locator('.list-row').filter({ hasText: '削除する旧記録' }).getByRole('button').click();
  await main.getByRole('button', { name: '削除', exact: true }).click();
  const deletion = page.locator('#delete-note-dialog');
  await deletion.getByText('2025-09-30の学習時間（20分）も学習履歴と累計から外れます。', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await deletion.waitFor({ state: 'hidden' });
  await main.getByRole('button', { name: '削除', exact: true }).click();
  await deletion.getByRole('button', { name: '削除する', exact: true }).click();
  await deletion.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '学習履歴', exact: true }).click();
  await main.getByText('累計 1時間30分', { exact: true }).waitFor();
  assert.equal(await main.getByText(/削除する旧記録/).count(), 0);

  await page.reload();
  await main.getByRole('heading', { name: '労働基準法', exact: true }).waitFor();
  const search = page.locator('#search');
  await search.fill('基本手当');
  const other = main.getByRole('button', { name: '基本手当の復習' });
  await other.waitFor();
  await page.locator('#search-subject').click();
  await page.getByRole('option', { name: '労働基準法', exact: true }).click();
  await page.getByRole('button', { name: '決定', exact: true }).click();
  await main.getByText('該当する記録がありません。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '検索キーワードをクリア' }).click();
  assert.equal(await search.inputValue(), '');
  await search.fill('割増賃金の復習');
  await main.getByText('労働基準法 · 「割増賃金の復習」 · 1件', { exact: true }).waitFor();
  await main.getByRole('button', { name: '割増賃金の復習', exact: true }).click();
  await main.getByRole('button', { name: '資料.pngを拡大' }).waitFor();
  await main.getByRole('button', { name: '削除', exact: true }).click();
  await page.getByRole('button', { name: '削除する', exact: true }).click();
  await main.getByText('このフォルダには、まだ書き込みがありません。', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  console.log('Study notebook mobile browser: passkey, oldest-first, filtering, autosave, images, wheels, legacy import and confirmed deletion verified.');
} finally {
  await browser.close();
  await new Promise(done => server.close(done));
  client.close();
  await media.close();
}
