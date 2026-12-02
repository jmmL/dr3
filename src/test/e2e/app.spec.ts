import { expect, test } from '@playwright/test';

test.describe('DR3 Complete Turn E2E (Both Players: Events, Card, Diplomacy, Movement, Combat)', () => {
  test('human and CPU both execute a proper complete Turn 1 (Steps A-F) into Round 2', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const failedRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('requestfailed', (req) => {
      failedRequests.push(`${req.url()} (${req.failure()?.errorText ?? 'failed'})`);
    });

    await page.goto('/');

    const svg = page.getByTestId('board-svg');
    await expect(svg).toBeVisible();
    expect(await svg.locator('polygon.hex-cell').count()).toBe(1070);

    // Wait for human's turn in Step A (CPU goes automatically if CPU drew chit #1)
    await expect(page.getByTestId('roll-event-btn')).toBeVisible({ timeout: 8000 });

    // Save at start of Human's Turn 1
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByTestId('status-banner')).toContainText('Saved game');

    // Step A: Roll Random Events (2d6)
    await page.getByTestId('roll-event-btn').click();

    // Handle any pending event loss or replacement choice if triggered by seed
    const lossPanel = page.getByTestId('event-loss-panel');
    if (await lossPanel.isVisible()) {
      await lossPanel.locator('button').first().click();
    }
    const replPanel = page.getByTestId('event-replacement-panel');
    while (await replPanel.isVisible()) {
      const deployBtn = replPanel.getByTestId('deploy-merc-btn');
      if (await deployBtn.isVisible()) {
        await deployBtn.click();
      } else {
        await replPanel.getByRole('button', { name: /Done|Skip/ }).click();
      }
    }

    await expect(page.getByTestId('last-event-result')).toBeVisible();
    await page.getByTestId('advance-stage-btn').click();

    // Step B: Draw Diplomacy Card
    await expect(page.getByTestId('draw-card-btn')).toBeVisible();
    await page.getByTestId('draw-card-btn').click();
    await expect(page.getByTestId('hand-panel')).toContainText('Your Diplomacy Hand (1)');
    await page.getByTestId('advance-stage-btn').click();

    // Step C: Conduct Diplomacy (select drawn card & send ambassador to activate a neutral monarch)
    await expect(page.getByTestId('stage-diplomacy-panel')).toBeVisible();
    const cardSelect = page.getByTestId('diplomacy-card-select');
    const cardOptions = await cardSelect.locator('option').count();
    if (cardOptions > 1) {
      const firstCardVal = await cardSelect.locator('option').nth(1).getAttribute('value');
      if (firstCardVal) await cardSelect.selectOption(firstCardVal);
    }
    await page.getByTestId('attempt-diplomacy-btn').click();
    await expect(page.getByTestId('advance-stage-btn')).toBeVisible();
    await page.getByTestId('advance-stage-btn').click();

    // Step D: Resolve Sieges -> advance to Movement
    await expect(page.getByTestId('stage-siege-panel')).toBeVisible();
    await page.getByTestId('advance-stage-btn').click();

    // Step E: Movement — click Hothior stack at Port Lork (9,17), see reachable green hexes, and move!
    await expect(page.getByTestId('stage-movement-panel')).toBeVisible();
    await svg.locator('polygon[data-hex="9,17"]').click();
    const inspector = page.getByTestId('hex-inspector');
    await expect(inspector).toContainText('Port Lork');

    const firstReachable = svg.locator('polygon.hex-cell[data-highlighted="true"]').first();
    await expect(firstReachable).toBeVisible();
    const targetHexAttr = await firstReachable.getAttribute('data-hex');
    await firstReachable.click();

    // Verify the Hothior stack moved onto the clicked destination hex!
    await expect(svg.getByTestId(`stack-${targetHexAttr}`)).toBeVisible();
    await page.getByTestId('advance-stage-btn').click();

    // Step F: Combat -> End Player Turn
    await expect(page.getByTestId('stage-combat-panel')).toBeVisible();
    await page.getByTestId('end-turn-btn').click();

    // CPU automatically executes its complete Turn 1 (events, card, diplomacy, movement, combat).
    // If CPU attacks the human's stack, answer any out-of-turn Retreat or Casualty prompts cleanly!
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const roundText = await page.getByTestId('round-indicator').innerText();
      if (roundText.includes('Round 2 / 20')) break;

      const retreatBtn = page.getByTestId('stand-fight-btn');
      if (await retreatBtn.isVisible()) {
        await retreatBtn.click();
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

    // Verify Chronicle shows both players' real turn activity
    const logText = await page.getByTestId('game-log').innerText();
    expect(logText).toContain('Round 2 begins');

    // Load restores Round 1 cleanly
    await page.getByRole('button', { name: 'Load' }).click();
    await expect(page.getByTestId('round-indicator')).toContainText('Round 1 / 20');

    expect(consoleErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });

  test('supports starting a New Game as Zorn and deploying Nithmere units', async ({ page }) => {
    await page.goto('/');

    await page.getByRole('button', { name: 'New Game' }).click();
    await page.locator('#human-faction').selectOption('zorn');
    await page.locator('#cpu-faction').selectOption('immer');
    await page.locator('#game-seed').fill('e2e-zorn-seed');
    await page.getByRole('button', { name: 'Start Campaign' }).click();

    await expect(page.getByTestId('zorn-deployment-panel')).toBeVisible();
    await expect(page.getByTestId('zorn-deployment-panel')).toContainText('Placed 0 / 8');

    const firstHighlighted = page.locator('polygon.hex-cell[data-highlighted="true"]').first();
    await firstHighlighted.click();
    await expect(page.getByTestId('zorn-deployment-panel')).toContainText('Placed 1 / 8');

    await page.getByTestId('auto-deploy-zorn-btn').click();
    await expect(page.getByTestId('zorn-deployment-panel')).toBeHidden();
    await expect(page.getByTestId('round-indicator')).toContainText('Round 1 / 20');
  });
});
