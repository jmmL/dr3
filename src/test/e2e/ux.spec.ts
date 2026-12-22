import { expect, test, type Page } from '@playwright/test';
import { closeSheetDetails, dismissNewGame, openGame } from './helpers';

async function loadScenario(page: Page, id: string) {
  await page.getByTestId('game-menu-btn').click();
  await page.getByRole('menuitem', { name: 'Dev Scenarios…' }).click();
  await page.getByTestId(`scenario-btn-${id}`).click();
}

async function endFirstTurn(page: Page) {
  await page.getByTestId('roll-event-btn').click();
  await page.getByTestId('advance-stage-btn').click();
  await page.getByTestId('draw-card-btn').click();
  await page.getByTestId('advance-stage-btn').click();
  await page.getByTestId('skip-diplomacy-btn').click();
  for (let i = 0; i < 3; i += 1) await page.getByTestId('advance-stage-btn').click();
  await page.getByTestId('end-turn-btn').click();
}

test.describe('Quality of life', () => {
  test('a first visit opens New Game with developer tools hidden', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('dialog')).toContainText('New Basic Game');
    await expect(page.locator('#game-seed')).toHaveCount(0);
    await dismissNewGame(page);
    await expect(page.getByTestId('toggle-audit-btn')).toHaveCount(0);
    await page.getByTestId('score-btn').click();
    await expect(page.getByTestId('how-to-win-modal')).toContainText('70 VP');
  });

  test('replacing a game with progress asks first', async ({ page }) => {
    await openGame(page);
    await page.getByTestId('roll-event-btn').click();
    await loadScenario(page, 'castle_siege');
    await expect(page.getByTestId('confirm-modal')).toContainText('overwrites the autosave');
    await page.getByTestId('confirm-no').click();
    await expect(page.getByTestId('siege-glassbox')).toHaveCount(0);
  });

  test('ending a turn with an attack available asks first', async ({ page }) => {
    await openGame(page);
    await loadScenario(page, 'mountain_pass_ambush');
    await closeSheetDetails(page);
    await expect(page.getByTestId('attack-marker')).toHaveCount(1);
    await page.getByTestId('end-turn-btn').click();
    await expect(page.getByTestId('confirm-modal')).toContainText('still attack');
  });

  test('the opponent’s turn is summed up afterwards', async ({ page }) => {
    await openGame(page);
    await endFirstTurn(page);
    // The CPU may attack, which the human has to answer before the turn can finish.
    const recap = page.getByTestId('turn-recap');
    await expect(async () => {
      for (const name of [/Stand & Fight/, /Confirm Casualties/]) {
        const button = page.getByRole('button', { name });
        if (await button.isVisible()) await button.click({ timeout: 500 }).catch(() => {});
      }
      await expect(recap).toContainText('CPU', { timeout: 500 });
    }).toPass({ timeout: 20000 });
    await page.getByTestId('dismiss-recap-btn').click();
    await expect(page.getByTestId('turn-recap')).toBeHidden();
  });
});

test('the map key opens from the toolbar with the artist credit', async ({ page }) => {
  await openGame(page);
  await page.getByTestId('map-key-btn').click();
  const key = page.getByTestId('map-key-modal');
  await expect(key.getByRole('img')).toBeVisible();
  await expect(key).toContainText('Copyright Registration #1135321 2024 Barry Beadman');
  expect(await key.getByRole('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(480);
  await page.keyboard.press('Escape');
  await expect(key).toBeHidden();
});
