import { expect, test } from '@playwright/test';

test.describe('DR3 Phase 1 Tabletop Shell & Turn Loop', () => {
  test('renders calibrated Minaria map, faithful setup, hex inspector, and full player-to-CPU handoff', async ({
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

    // Map image and all 1,070 hex cells render cleanly
    const svg = page.getByTestId('board-svg');
    await expect(svg).toBeVisible();
    const hexCount = await svg.locator('polygon.hex-cell').count();
    expect(hexCount).toBe(1070);

    // Only player kingdoms (Hothior + Mivior) have stacks on the map (4 Hothior + 4 Mivior = 8 hexes)
    const stackCount = await svg.locator('g.counter-stack').count();
    expect(stackCount).toBe(8);

    // Clicking Port Lork (9,17) updates the Hex Inspector with castle & individual counters
    await svg.locator('polygon[data-hex="9,17"]').click();
    const inspector = page.getByTestId('hex-inspector');
    await expect(inspector).toContainText('Port Lork');
    await expect(inspector).toContainText('Royal Castle');
    await expect(inspector).toContainText('Hothior Monarch');
    await expect(inspector).toContainText('Port Lork Unit #1');
    await expect(inspector).toContainText('Port Lork Unit #2');

    // Wait if CPU went first in Round 1, then complete Human's turn and verify Round 2 starts
    await expect(page.getByTestId('advance-stage-btn')).toBeVisible({ timeout: 5000 });

    // Save before advancing
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByTestId('status-banner')).toContainText('Saved game');

    // Advance through A -> B -> C -> D -> E -> F and End Player Turn
    for (let i = 0; i < 5; i += 1) {
      await page.getByTestId('advance-stage-btn').click();
    }
    await page.getByTestId('end-turn-btn').click();

    // CPU automatically plays its turn and Round advances to 2
    await expect(page.getByTestId('round-indicator')).toContainText('Round 2 / 20', {
      timeout: 6000,
    });

    // Loading restores Round 1 cleanly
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

    // Click one highlighted Zorn hex manually, then Auto-Deploy remaining 7
    const firstHighlighted = page.locator('polygon.hex-cell[data-highlighted="true"]').first();
    await firstHighlighted.click();
    await expect(page.getByTestId('zorn-deployment-panel')).toContainText('Placed 1 / 8');

    await page.getByTestId('auto-deploy-zorn-btn').click();
    await expect(page.getByTestId('zorn-deployment-panel')).toBeHidden();
    await expect(page.getByTestId('round-indicator')).toContainText('Round 1 / 20');
  });
});
