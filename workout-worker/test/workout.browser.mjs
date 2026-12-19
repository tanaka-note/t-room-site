import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fixture } from './fixture.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || '../../diary-worker/node_modules/playwright');
const state = await fixture();
const publicRoot = new URL('../public/', import.meta.url);
const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css',
  webmanifest: 'application/manifest+json', png: 'image/png' };
state.env.ASSETS = { async fetch(request) {
  const path = new URL(request.url).pathname;
  try {
    if (path === '/passkey-client.js') {
      const script = 'globalThis.TRoomPasskeys = { authenticate: async service => { if(service !== "workout") throw new Error("service"); return { prfOutput: Uint8Array.from('
        + JSON.stringify([...state.recovery.prf]) + '), handoff:{handoffToken:"test-handoff-for-workout-only"} }; } };';
      return new Response(script, { headers: { 'Content-Type': 'text/javascript' } });
    }
    const name = path === '/' ? 'index.html' : path.slice(1);
    return new Response(readFileSync(new URL(name, publicRoot)), { headers: { 'Content-Type': types[name.split('.').at(-1)] } });
  } catch { return new Response('Not found', { status: 404 }); }
} };
const server = createServer(async (request, response) => {
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    if (request.url.startsWith('/assets/pwa-auto-update.js')) {
      response.writeHead(200, { 'Content-Type': 'text/javascript' });
      response.end(readFileSync(new URL('../../assets/pwa-auto-update.js', import.meta.url)));
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? Buffer.concat(chunks) : undefined;
    const result = await state.worker.fetch(new Request(origin + request.url, { method: request.method, headers: request.headers, body }));
    response.writeHead(result.status, Object.fromEntries(result.headers));
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    response.writeHead(500); response.end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const url = 'http://127.0.0.1:' + server.address().port + '/workout/';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(7000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('#login').click();
  await page.waitForFunction(() => document.querySelector('#all-count').textContent === '0日', null, { timeout: 15000 });
  assert.equal(await page.locator('#display-name').textContent(), '田中宏知');
  await page.getByRole('button', { name: '種目', exact: true }).click();
  await page.locator('#add-exercise').click();
  assert.deepEqual(errors, []);
  await page.locator('#exercise-name').fill('ダンベルプレス');
  await page.getByRole('checkbox', { name: '胸', exact: true }).check();
  await page.getByRole('checkbox', { name: '肩', exact: true }).check();
  await page.locator('#exercise-form button[type=submit]').click();
  await page.locator('#exercise-dialog').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'ホーム', exact: true }).click();
  await page.locator('#record-today').click();
  await page.getByRole('button', { name: '実施日をカレンダーから選ぶ' }).click();
  await page.locator('#troom-calendar-dialog').waitFor({ state: 'visible' });
  await page.evaluate(() => window.history.back());
  await page.locator('#troom-calendar-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#day-dialog').isVisible(), true);
  await page.locator('#day-exercise').selectOption({ index: 1 });
  await page.locator('#add-line').click();
  assert.match(await page.locator('[data-field=reps]').textContent(), /12回/);
  assert.match(await page.locator('[data-field=sets]').textContent(), /未入力/);
  async function expectWheelOption(selector, text) {
    await page.waitForFunction(({ selector, text }) =>
      document.querySelector(selector)?.querySelector('[aria-selected="true"]')?.textContent === text,
    { selector, text });
  }

  await page.locator('#day-date').click();
  const day = Number((await page.locator('#day-date').inputValue()).slice(-2));
  await expectWheelOption('#date-wheel-day', day + '日');
  await page.locator('#date-wheel-day').hover();
  await page.mouse.wheel(0, day > 1 ? -480 : 480);
  await expectWheelOption('#date-wheel-day', (day > 1 ? day - 1 : day + 1) + '日');
  await page.locator('#date-wheel-cancel').click();
  await page.locator('#date-wheel-dialog').waitFor({ state: 'hidden' });

  for (const [field, index, before, after] of [
    ['weight', 1, '1 kg', '2 kg'], ['weight', 2, '.00', '.01'],
    ['reps', 1, '12', '13'], ['sets', 1, '1', '2']
  ]) {
    const selector = '#number-columns .number-wheel:nth-child(' + index + ')';
    await page.locator('[data-field=' + field + ']').click();
    await expectWheelOption(selector, before);
    await page.locator(selector).hover();
    await page.mouse.wheel(0, 480);
    await expectWheelOption(selector, after);
    await page.mouse.wheel(0, -480);
    await expectWheelOption(selector, before);
    await page.locator('[data-close=number-dialog]').click();
    await page.locator('#number-dialog').waitFor({ state: 'hidden' });
  }

  async function wheel(field, index, keys) {
    await page.locator('[data-field=' + field + ']').last().click();
    const column = page.locator('.number-wheel').nth(index);
    await column.focus();
    for (const key of keys) await column.press(key);
    await page.locator('#number-done').click();
    await page.locator('#number-dialog').waitFor({ state: 'hidden' });
  }
  await wheel('weight', 0, ['PageDown','PageDown','ArrowDown']);
  await wheel('sets', 0, ['ArrowDown']);
  await page.locator('#add-line').click();
  await wheel('weight', 0, ['PageDown','PageDown','ArrowDown']);
  await wheel('reps', 0, ['ArrowUp','ArrowUp']);
  await wheel('sets', 0, []);
  await page.locator('#save-day').click();
  await page.locator('#day-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#all-count').textContent(), '1日');
  await page.getByRole('button', { name: '振り返り', exact: true }).click();
  const month = await page.locator('#stat-month').inputValue();
  await page.locator('#stat-month').click();
  await page.locator('#date-wheel-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#date-wheel-month').isVisible(), true);
  assert.equal(await page.locator('#date-wheel-day').isVisible(), false);
  await page.keyboard.press('Escape');
  await page.locator('#date-wheel-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#stat-month').inputValue(), month);
  assert.match(await page.locator('#stats-totals').textContent(), /合計回数34/);
  assert.match(await page.locator('#stat-breakdown').textContent(), /胸　1日/);
  assert.match(await page.locator('#stat-breakdown').textContent(), /肩　1日/);
  await page.locator('#graph-exercise').selectOption({ index: 1 });
  assert.match(await page.locator('#graphs').textContent(), /12 kg/);
  assert.match(await page.locator('#graphs').textContent(), /34回/);
  await page.getByRole('button', { name: 'ホーム', exact: true }).click();
  await page.locator('#record-today').click();
  await page.locator('#day-exercise').selectOption({ index: 1 });
  await page.locator('#add-line').click();
  assert.match(await page.locator('[data-field=weight]').last().textContent(), /12 kg.*過去最高/);
  await page.locator('[data-field=sets]').last().click();
  await page.keyboard.press('Escape');
  await page.locator('#number-dialog').waitFor({ state: 'hidden' });
  assert.match(await page.locator('[data-field=sets]').last().textContent(), /未入力/);
  assert.equal(await page.evaluate(() => document.dispatchEvent(new Event('troom:before-auto-update', { cancelable: true }))), false);
  const pendingLines = await page.locator('#day-lines .item').count();
  await page.locator('#day-lines .item').last().getByRole('button', { name: '削除', exact: true }).click();
  assert.equal(await page.locator('#confirm-message').textContent(), 'この記録を削除しますか？ 保存すると集計に反映されます。');
  assert.equal(await page.locator('#confirm-action').textContent(), '記録を削除');
  await page.locator('[data-close=confirm-dialog]').click();
  await page.locator('#confirm-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#day-lines .item').count(), pendingLines);
  await page.locator('#add-inline-exercise').click();
  await page.locator('#exercise-name').fill('保存しない種目');
  await page.locator('[data-close=exercise-dialog]').click();
  await page.locator('[data-close=confirm-dialog]').click();
  await page.locator('#confirm-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#exercise-name').inputValue(), '保存しない種目');
  await page.locator('[data-close=exercise-dialog]').click();
  await page.locator('#confirm-action').click();
  await page.locator('#exercise-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#day-dialog').isVisible(), true);
  assert.equal(await page.locator('#day-lines .item').count(), pendingLines);
  assert.match(await page.locator('[data-field=sets]').last().textContent(), /未入力/);
  await page.locator('[data-close=day-dialog]').click();
  await page.locator('#confirm-action').click();
  await page.locator('#day-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const received = [];
  page.on('request', request => { if (request.url().includes('/api/')) received.push(request.url()); });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#all-count').textContent === '1日');
  assert.ok(received.some(value => value.includes('/records?since=2')));
  assert.ok(!received.some(value => value.includes('/passkey/keys')));
  state.revoke();
  await page.reload();
  await page.locator('#login').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#app').isVisible(), false);
  assert.deepEqual(errors, []);
  console.log('Workout browser: 390px login/record/history summaries/scroll wheel/PWA guard/cache/revocation passed.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  state.close();
}
