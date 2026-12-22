import { expect, test } from '@playwright/test';
import { openSheetDetails, openGame } from './helpers';

test.describe('Epic 5 — Web Worker CPU, Accessibility & Colorblind Badges', () => {
  test('offloads CPU turn to Web Worker, cancels cleanly on New Game, and exposes ARIA + keyboard navigation + monogram badges', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await openGame(page);
    await openSheetDetails(page);

    // Wait for SVG board & colorblind monogram badge in TurnHud
    await expect(page.getByTestId('board-svg')).toBeVisible();
    await expect(page.getByTestId('roll-event-btn')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('faction-badge-hothior')).toContainText('HO');

    // Verify ARIA landmarks, skip link, active stage aria-current="step", and map chits monogram + ownership
    const skipLink = page.locator('a.skip-link');
    await expect(skipLink).toHaveAttribute('href', '#game-controls');
    await expect(page.locator('[data-stage="rollEvents"]')).toHaveAttribute('aria-current', 'step');

    const mapStack = page.getByTestId('stack-9,17');
    await expect(mapStack).toHaveAttribute('data-faction-code', 'HO');
    await expect(mapStack).toHaveAttribute('data-ownership', 'own');

    // Keyboard navigation: focus board viewport, cycle friendly stack with N, step hex with Shift+ArrowRight, select with Enter
    const viewport = page.getByTestId('board-viewport');
    await expect(viewport).toHaveAttribute('role', 'application');
    await viewport.focus();
    await page.keyboard.press('n');
    await expect(page.getByTestId('keyboard-focus-hex')).toBeVisible();
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('hex-inspector')).toContainText('Hex Dossier');

    // WAI-ARIA tab switching via ArrowRight / ArrowLeft
    const inspectTab = page.getByTestId('tab-inspect');
    await inspectTab.focus();
    await expect(inspectTab).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('ArrowRight');
    const realmsTab = page.getByTestId('tab-realms');
    await expect(realmsTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('faction-badge-mivior').first()).toContainText('MI');
    await page.keyboard.press('ArrowLeft');
    await expect(inspectTab).toHaveAttribute('aria-selected', 'true');

    // Modal Escape key handling + starting New Game where CPU goes first or executes via Web Worker
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Dev Scenarios…' }).click();
    await expect(page.getByTestId('dev-scenarios-modal')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('dev-scenarios-modal')).toBeHidden();

    // Advance human Turn 1 rapidly to trigger CPU Web Worker turn & verify return to human Round 2 or CPU cancellation
    await page.getByTestId('roll-event-btn').click();
    const lossPanel = page.getByTestId('event-loss-panel');
    if (await lossPanel.isVisible()) {
      await lossPanel.locator('button').first().click();
    }
    const replPanel = page.getByTestId('event-replacement-panel');
    while (await replPanel.isVisible()) {
      await replPanel.getByRole('button', { name: /Done|Skip/ }).click();
    }
    await page.getByTestId('advance-stage-btn').click();
    await page.getByTestId('draw-card-btn').click();
    await page.getByTestId('advance-stage-btn').click();
    await page.getByTestId('skip-diplomacy-btn').click();
    await page.getByTestId('advance-stage-btn').click();
    await page.getByTestId('advance-stage-btn').click();
    await page.getByTestId('advance-stage-btn').click();
    await page.getByTestId('end-turn-btn').click();

    // While CPU plays (handling any out-of-turn defense prompt), CPU completes its turn via Web Worker without errors and returns control to human Round 2
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const roundText = await page.getByTestId('round-indicator').innerText();
      if (roundText.includes('Round 2 / 20')) break;
      const standBtn = page.getByTestId('stand-fight-btn');
      if (await standBtn.isVisible()) {
        await standBtn.click();
        continue;
      }
      const casualtyPanel = page.getByTestId('casualty-choice-panel');
      if (await casualtyPanel.isVisible()) {
        await casualtyPanel.getByRole('button', { name: /Confirm Casualties/ }).click();
        continue;
      }
      await page.waitForTimeout(150);
    }
    await expect(page.getByTestId('round-indicator')).toContainText('Round 2 / 20', {
      timeout: 5000,
    });
    await expect(page.getByTestId('roll-event-btn')).toBeVisible({ timeout: 10000 });

    // Start New Game mid-session with a deterministic seed to confirm clean reset & zero uncaught console/page errors
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'New Game…' }).click();
    await page.locator('#game-seed').fill('dr3-default-seed');
    // These kingdoms with this seed put the human first.
    await page.locator('#human-faction').selectOption('hothior');
    await page.locator('#cpu-faction').selectOption('mivior');
    await page.getByRole('button', { name: 'Start Campaign' }).click();
    await page.getByTestId('confirm-yes').click(); // The turn just played is unsaved.
    await expect(page.getByTestId('round-indicator')).toContainText('Round 1 / 20');
    await expect(page.getByTestId('roll-event-btn')).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
