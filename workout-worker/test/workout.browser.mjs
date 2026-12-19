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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  page.setDefaultTimeout(7000);
  const errors = [];
  async function assertRightAligned(selector) {
    const rightOffset = await page.locator(selector).evaluate(button => {
      const content = button.closest('.dialog-content');
      return content.getBoundingClientRect().right - parseFloat(getComputedStyle(content).paddingInlineEnd)
        - button.getBoundingClientRect().right;
    });
    assert.ok(Math.abs(rightOffset) < 1, selector + ' should align with the right content edge');
  }
  const picker = page.locator('#picker-dialog');
  const wheelColumn = picker.locator('.picker-column');
  const homeRecords = page.locator('#home-day-records');
  const editHomeDay = page.locator('#edit-home-day');
  const calendarToday = page.locator('#home-calendar .today');
  const install = page.locator('[data-pwa-install]');
  const dumbbell = 'ダンベルプレス（肩・胸）';
  async function applyOnBackdrop() {
    await page.touchscreen.tap(5, 5);
    await picker.waitFor({ state: 'hidden' });
  }
  async function chooseOption(selector, label) {
    const control = page.locator(selector);
    await control.click();
    await wheelColumn.getByRole('option', { name: label, exact: true }).click();
    await applyOnBackdrop();
    assert.equal(await control.textContent(), label);
  }
  const chooseExercise = label => chooseOption('#day-exercise', label);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(url);
  await page.locator('#login').click();
  await page.waitForFunction(() => document.querySelector('#all-count').textContent === '0日', null, { timeout: 15000 });
  assert.equal(await page.locator('#display-name').textContent(), '田中宏知');
  await calendarToday.click();
  assert.equal(await calendarToday.getAttribute('aria-pressed'), 'true');
  assert.equal(await page.locator('#day-dialog').isVisible(), false);
  assert.match(await homeRecords.textContent(), /この日の記録はありません/);
  assert.equal(await editHomeDay.textContent(), 'この日を記録');
  assert.equal(await install.count(), 1);
  assert.equal(await install.isVisible(), false);
  await page.getByRole('button', { name: '設定', exact: true }).click();
  assert.equal(await page.locator('#settings [data-pwa-install]').isVisible(), true);
  await page.evaluate(() => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    event.prompt = async () => {};
    event.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(event);
  });
  await install.click();
  await page.getByText('追加をキャンセルしました。もう一度追加する場合は、ページを再読み込みしてからお試しください。').waitFor();
  await page.locator('#add-exercise').click();
  assert.deepEqual(errors, []);
  const partLabels = ['背中', '肩', '胸', '脚', '腹', 'その他'];
  assert.deepEqual(await page.locator('#exercise-parts label').allTextContents(), partLabels);
  await page.locator('#exercise-name').fill('ダンベルプレス');
  await page.getByRole('checkbox', { name: '胸', exact: true }).check();
  await page.getByRole('checkbox', { name: '肩', exact: true }).check();
  await page.locator('#exercise-form button[type=submit]').click();
  await page.locator('#exercise-dialog').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'ホーム', exact: true }).click();
  await page.locator('#record-today').click();
  await page.locator('#day-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#add-line').textContent(), '種目の追加');
  assert.equal(await page.locator('#day-dialog').getByRole('button', { name: '種目を登録', exact: true }).count(), 0);
  await assertRightAligned('#add-line');
  await assertRightAligned('#save-day');
  assert.equal(await page.locator('#app select, #day-dialog select').count(), 0);
  await page.locator('#day-part').click();
  assert.deepEqual(await wheelColumn.getByRole('option').allTextContents(), ['すべて', ...partLabels]);
  await page.locator('[data-close=picker-dialog]').click();
  await picker.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '実施日をカレンダーから選ぶ' }).click();
  await page.locator('#troom-calendar-dialog').waitFor({ state: 'visible' });
  await page.evaluate(() => window.history.back());
  await page.locator('#troom-calendar-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#day-dialog').isVisible(), true);
  await page.locator('#day-date').click();
  await page.locator('[data-wheel=year]').press('Home');
  await page.locator('[data-wheel=month]').press('Home');
  await page.locator('[data-wheel=day]').press('End');
  await page.locator('[data-wheel=month]').press('ArrowDown');
  await expectWheelOption('[data-wheel=day]', '28日');
  await applyOnBackdrop();
  await page.waitForFunction(() => document.querySelector('#day-date').value === '1900-02-28');
  await page.locator('[data-close=day-dialog]').click();
  await page.locator('#day-dialog').waitFor({ state: 'hidden' });
  await page.locator('#record-today').click();
  await page.locator('#day-dialog').waitFor({ state: 'visible' });
  await chooseExercise(dumbbell);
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
  await expectWheelOption('[data-wheel=day]', day + '日');
  await page.locator('[data-wheel=day]').hover();
  await page.mouse.wheel(0, day > 1 ? -480 : 480);
  await expectWheelOption('[data-wheel=day]', (day > 1 ? day - 1 : day + 1) + '日');
  await page.locator('[data-close=picker-dialog]').click();
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' });
  assert.equal(Number((await page.locator('#day-date').inputValue()).slice(-2)), day);

  for (const [field, before, after] of [
    ['weight', '1 kg', '2 kg'], ['reps', '12', '13'], ['sets', '1', '2']
  ]) {
    const selector = '#picker-columns .picker-column';
    await page.locator('[data-field=' + field + ']').click();
    assert.equal(await page.locator(selector).count(), 1);
    await expectWheelOption(selector, before);
    await page.locator(selector).hover();
    await page.mouse.wheel(0, 480);
    await expectWheelOption(selector, after);
    await page.mouse.wheel(0, -480);
    await expectWheelOption(selector, before);
    await page.locator('[data-close=picker-dialog]').click();
    await page.locator('#picker-dialog').waitFor({ state: 'hidden' });
  }

  async function wheel(field, keys, backdrop = false) {
    await page.locator('[data-field=' + field + ']').last().click();
    await assertRightAligned('#picker-done');
    const column = page.locator('.picker-column');
    await column.focus();
    for (const key of keys) await column.press(key);
    if (backdrop) await applyOnBackdrop();
    else {
      await page.locator('#picker-done').click();
      await picker.waitFor({ state: 'hidden' });
    }
  }
  await wheel('weight', ['PageDown','PageDown','ArrowDown'], true);
  assert.equal(await page.locator('[data-field=weight]').textContent(), '12 kg');
  await wheel('sets', ['ArrowDown'], true);
  assert.equal(await page.locator('[data-field=sets]').textContent(), '2セット');
  await page.getByRole('button', { name: '記録を追加', exact: true }).click();
  assert.equal(await page.locator('#day-lines .item').count(), 1);
  assert.equal(await page.locator('#day-lines .exercise-record').count(), 2);
  await wheel('weight', ['ArrowUp'], true);
  await wheel('reps', ['ArrowUp','ArrowUp'], true);
  assert.equal(await page.locator('[data-field=reps]').last().textContent(), '10回');
  await wheel('sets', []);
  await page.locator('#save-day').click();
  await page.locator('#day-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#all-count').textContent(), '1日');
  await calendarToday.click();
  await homeRecords.getByText('12 kg × 12回 × 2セット', { exact: true }).waitFor();
  assert.match(await homeRecords.textContent(), /11 kg × 10回 × 1セット/);
  assert.equal(await page.locator('#home-day-summary').textContent(), '1種目・3セット');
  assert.equal(await page.locator('#day-dialog').isVisible(), false);
  const pastDay = page.locator('#home-calendar button:not(.today)').last();
  if (await pastDay.count()) {
    await pastDay.click();
    assert.equal(await pastDay.getAttribute('aria-pressed'), 'true');
    assert.match(await homeRecords.textContent(), /この日の記録はありません/);
    await calendarToday.click();
    await homeRecords.getByText('11 kg × 10回 × 1セット', { exact: true }).waitFor();
  }

  await page.getByRole('button', { name: '履歴', exact: true }).click();
  const historyList = page.locator('#history-list');
  const historyLine = '12 kg × 12回 × 2セット ／ 11 kg × 10回 × 1セット';
  await historyList.getByText(historyLine, { exact: true }).waitFor();
  assert.equal(await historyList.locator('time').getAttribute('datetime'), await calendarToday.getAttribute('data-date'));
  assert.equal(await historyList.getByRole('button').count(), 0);
  assert.equal(await install.isVisible(), false);
  await page.locator('#history-exercise').click();
  await expectWheelOption('[data-wheel=choice]', 'すべて');
  await wheelColumn.hover();
  await page.mouse.wheel(0, 480);
  await expectWheelOption('[data-wheel=choice]', 'ダンベルプレス');
  await applyOnBackdrop();
  assert.equal(await page.locator('#history-exercise').textContent(), 'ダンベルプレス');
  await page.locator('#history-exercise').click();
  await wheelColumn.press('Home');
  await expectWheelOption('[data-wheel=choice]', 'すべて');
  await page.evaluate(() => history.back());
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#history-exercise').textContent(), 'ダンベルプレス');
  await chooseOption('#history-part', '背中');
  await historyList.getByText('該当する記録がありません。').waitFor();
  await chooseOption('#history-part', '胸');
  await historyList.getByText(historyLine, { exact: true }).waitFor();
  await page.getByRole('button', { name: '振り返り', exact: true }).click();
  assert.equal(await install.isVisible(), false);
  const month = await page.locator('#stat-month').inputValue();
  await page.locator('#stat-month').click();
  await page.locator('#picker-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('[data-wheel=month]').isVisible(), true);
  assert.equal(await page.locator('[data-wheel=day]').count(), 0);
  const yearColumn = page.locator('[data-wheel=year]');
  await yearColumn.press('End');
  await expectWheelOption('[data-wheel=year]', '9999年');
  await yearColumn.press('Home');
  await expectWheelOption('[data-wheel=year]', '1900年');
  assert.ok(await yearColumn.getByRole('option').count() <= 51);
  await page.keyboard.press('Escape');
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#stat-month').inputValue(), month);
  const originalMonth = Number(month.slice(-2));
  const adjacentMonth = originalMonth > 1 ? originalMonth - 1 : originalMonth + 1;
  const monthColumn = page.locator('[data-wheel=month]');
  await page.locator('#stat-month').click();
  await monthColumn.hover();
  await page.mouse.wheel(0, originalMonth > 1 ? -480 : 480);
  await expectWheelOption('[data-wheel=month]', adjacentMonth + '月');
  await applyOnBackdrop();
  assert.equal(Number((await page.locator('#stat-month').inputValue()).slice(-2)), adjacentMonth);
  await page.locator('#stat-month').click();
  await monthColumn.press(originalMonth > 1 ? 'ArrowDown' : 'ArrowUp');
  await monthColumn.press('Enter');
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#stat-month').inputValue(), month);

  await chooseOption('#period', '年');
  assert.equal(await page.locator('#stat-year').isVisible(), true);
  await chooseOption('#stat-year', month.slice(0, 4) + '年');
  assert.match(await page.locator('#stats-totals').textContent(), /合計回数34/);
  await chooseOption('#period', '月');
  assert.match(await page.locator('#stats-totals').textContent(), /合計回数34/);
  assert.match(await page.locator('#stat-breakdown').textContent(), /胸　1日/);
  assert.match(await page.locator('#stat-breakdown').textContent(), /肩　1日/);
  await chooseOption('#graph-exercise', 'ダンベルプレス');
  assert.match(await page.locator('#graphs').textContent(), /12 kg/);
  assert.match(await page.locator('#graphs').textContent(), /34回/);
  await page.getByRole('button', { name: 'ホーム', exact: true }).click();
  await editHomeDay.click();
  await page.locator('#day-dialog').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#day-date').inputValue(), await calendarToday.getAttribute('data-date'));
  assert.equal(await page.locator('#day-lines .item').count(), 1);
  assert.equal(await page.locator('#day-lines .exercise-record').count(), 2);
  await page.getByRole('button', { name: '記録を追加', exact: true }).click();
  assert.equal(await page.locator('[data-field=weight]').last().textContent(), '11 kg');
  await page.locator('[data-field=sets]').last().click();
  await page.keyboard.press('Escape');
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' });
  assert.match(await page.locator('[data-field=sets]').last().textContent(), /未入力/);
  assert.equal(await page.evaluate(() => document.dispatchEvent(new Event('troom:before-auto-update', { cancelable: true }))), false);
  const pendingLines = await page.locator('#day-lines .exercise-record').count();
  await page.locator('#day-lines .exercise-record').last().getByRole('button', { name: '削除', exact: true }).click();
  assert.equal(await page.locator('#confirm-message').textContent(), 'この記録を削除しますか？ 保存すると集計に反映されます。');
  assert.equal(await page.locator('#confirm-action').textContent(), '記録を削除');
  await page.locator('[data-close=confirm-dialog]').click();
  await page.locator('#confirm-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#day-lines .exercise-record').count(), pendingLines);
  await page.locator('[data-close=day-dialog]').click();
  await page.locator('#confirm-action').click();
  await page.locator('#day-dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'edit-home-day');
  await page.getByRole('button', { name: '設定', exact: true }).click();
  await page.locator('#add-exercise').click();
  await page.locator('#exercise-name').fill('保存しない種目');
  await page.locator('[data-close=exercise-dialog]').click();
  await page.locator('[data-close=confirm-dialog]').click();
  await page.locator('#confirm-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#exercise-name').inputValue(), '保存しない種目');
  await page.locator('[data-close=exercise-dialog]').click();
  await page.locator('#confirm-action').click();
  await page.locator('#exercise-dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const received = [];
  page.on('request', request => { if (request.url().includes('/api/')) received.push(request.url()); });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#all-count').textContent === '1日');
  assert.ok(received.some(value => value.includes('/records?since=2')));
  assert.ok(!received.some(value => value.includes('/passkey/keys')));
  await page.getByRole('button', { name: '設定', exact: true }).click();
  for (const [name, part] of [['Zショルダープレス', '肩'], ['ワンハンドロー', '背中'], ['Aサイドレイズ', '肩']]) {
    await page.locator('#add-exercise').click();
    await page.locator('#exercise-name').fill(name);
    await page.getByRole('checkbox', { name: part, exact: true }).check();
    await page.locator('#exercise-form button[type=submit]').click();
    await page.locator('#exercise-dialog').waitFor({ state: 'hidden' });
  }
  await page.getByRole('button', { name: /^Zショルダープレス/ }).click();
  await page.locator('#exercise-name').fill('Zショルダープレス改');
  await page.locator('#exercise-form button[type=submit]').click();
  await page.locator('#exercise-dialog').waitFor({ state: 'hidden' });
  await page.reload();
  await page.locator('#record-today').click();
  async function expectExercises(labels) {
    await page.locator('#day-exercise').click();
    assert.deepEqual(await wheelColumn.getByRole('option').allTextContents(), labels);
    await page.locator('[data-close=picker-dialog]').click();
    await picker.waitFor({ state: 'hidden' });
  }
  const row = 'ワンハンドロー（背中）', press = 'Zショルダープレス改（肩）', raise = 'Aサイドレイズ（肩）';
  await expectExercises([row, dumbbell, press, raise]);
  await chooseOption('#day-part', '肩');
  await expectExercises([dumbbell, press, raise]);
  await chooseOption('#day-part', '胸');
  await expectExercises([dumbbell]);
  await chooseOption('#day-part', 'すべて');
  await chooseExercise(row);
  await page.locator('#add-line').click();

  await page.locator('#day-exercise').click();
  await expectWheelOption('#picker-columns .picker-column', row);
  await wheelColumn.hover();
  await page.mouse.wheel(0, 480);
  await expectWheelOption('#picker-columns .picker-column', dumbbell);
  await page.evaluate(() => history.back());
  await picker.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#day-exercise').textContent(), row);

  await page.locator('#day-exercise').click();
  await expectWheelOption('#picker-columns .picker-column', row);
  await wheelColumn.hover();
  await page.mouse.wheel(0, 480);
  await expectWheelOption('#picker-columns .picker-column', dumbbell);
  await applyOnBackdrop();
  assert.equal(await page.locator('#day-exercise').textContent(), dumbbell);
  await page.locator('#add-line').click();
  assert.deepEqual(await page.locator('#day-lines h3').allTextContents(), ['ダンベルプレス', 'ワンハンドロー']);

  const dumbbellCard = page.locator('#day-lines .item').first();
  await dumbbellCard.getByRole('button', { name: '記録を追加', exact: true }).click();
  assert.equal(await dumbbellCard.locator('.exercise-record').count(), 3);
  assert.equal(await dumbbellCard.locator('[data-field=sets]').last().evaluate(el => el === document.activeElement), true);

  state.revoke();
  await page.reload();
  await page.locator('#login').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#app').isVisible(), false);
  assert.deepEqual(errors, []);
  console.log('Workout browser: 390px home read/edit, history, settings/PWA, scroll wheel, summaries, cache and revocation passed.');
} finally {
  await browser.close();
  await new Promise(resolve => server.close(resolve));
  state.close();
}
