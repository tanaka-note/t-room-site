import assert from 'node:assert/strict';

// Move the scroll position while the background press is held, as momentum can do.
export async function applyMovingWheelOnBackdrop(page, column, { before, next, direction = 1 }) {
  const active = column.locator('[aria-selected="true"]');
  assert.equal(await active.textContent(), before);
  await column.hover();
  await page.mouse.wheel(0, 480 * direction);
  await column.getByRole('option', { name: next, exact: true, selected: true }).waitFor();
  assert.equal(await active.textContent(), next);

  await page.mouse.move(5, 5);
  await page.mouse.down();
  const moved = await column.evaluate((element, direction) => {
    const start = element.scrollTop;
    const rowHeight = element.querySelector('[role="option"]').offsetHeight;
    element.scrollTo({ top: start + direction * rowHeight, behavior: 'instant' });
    return element.scrollTop !== start;
  }, direction);
  assert.ok(moved, `${next}: the wheel must move after pointerdown for this test to distinguish the values`);
  await page.mouse.up();
  await page.locator('#picker-dialog').waitFor({ state: 'hidden' });
}
