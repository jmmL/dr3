import { expect, test, type Page } from '@playwright/test';
import { openGame } from './helpers';

test.use({ viewport: { width: 390, height: 664 }, hasTouch: true });
// Firefox has no touch emulation for tap().
test.skip(({ browserName }) => browserName === 'firefox');

async function advanceToDiplomacy(page: Page) {
  await page.getByTestId('roll-event-btn').click();
  await expect(page.getByTestId('last-event-result')).toBeVisible();
  await page.getByTestId('advance-stage-btn').click();
  await page.getByTestId('draw-card-btn').click();
  await page.getByTestId('advance-stage-btn').click();
  await expect(page.getByTestId('stage-diplomacy-panel')).toBeVisible();
}

test.describe('Phone play', () => {
  for (const size of [
    { width: 320, height: 568 },
    { width: 390, height: 664 },
    { width: 430, height: 740 },
    { width: 844, height: 390 },
    { width: 667, height: 320 },
  ]) {
    test(`diplomacy buttons are on screen at ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      await openGame(page);
      await advanceToDiplomacy(page);
      for (const id of ['attempt-diplomacy-btn', 'skip-diplomacy-btn']) {
        await expect(page.getByTestId(id)).toBeInViewport({ ratio: 1 });
        await page.getByTestId(id).click({ trial: true });
      }
    });
  }

  test('a reload resumes the game', async ({ page }) => {
    await openGame(page);
    await advanceToDiplomacy(page);
    await page.reload();
    await expect(page.getByTestId('stage-diplomacy-panel')).toBeVisible();
    await expect(page.getByTestId('status-banner')).toContainText('Resumed your last game');
  });

  test('a tapped move shows its cost and waits for confirmation', async ({ page }) => {
    await openGame(page);
    await advanceToDiplomacy(page);
    await page.getByTestId('skip-diplomacy-btn').tap();
    await page.getByTestId('advance-stage-btn').tap();
    await page.getByTestId('advance-stage-btn').tap();
    await expect(page.getByTestId('stage-movement-panel')).toBeVisible();

    const origin = page.locator('polygon[data-hex="9,17"]');
    await origin.tap();
    const unitsAtOrigin = await page.getByTestId('stack-9,17').locator('title').textContent();

    // Pick a destination that no panel is covering.
    const target = await page.evaluate(() =>
      Array.from(document.querySelectorAll('polygon[data-highlighted="true"]'))
        .find((el) => {
          const box = el.getBoundingClientRect();
          return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === el;
        })
        ?.getAttribute('data-hex'),
    );
    const destination = page.locator(`polygon[data-hex="${target}"]`);

    await destination.tap();
    await expect(page.getByTestId('move-confirm')).toContainText('MP');
    await expect(page.getByTestId('movement-path-preview')).toBeVisible();
    await expect(page.getByTestId('stack-9,17').locator('title')).toHaveText(unitsAtOrigin!);

    await page.getByTestId('cancel-move-btn').tap();
    await expect(page.getByTestId('move-confirm')).toBeHidden();
    await expect(page.getByTestId('movement-path-preview')).toBeHidden();

    await destination.tap();
    await page.getByTestId('confirm-move-btn').tap();
    await expect(page.getByTestId('move-confirm')).toBeHidden();
    await expect(page.getByTestId(`stack-${target}`)).toBeVisible();
  });
});
