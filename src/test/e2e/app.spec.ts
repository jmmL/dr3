import { expect, test } from '@playwright/test';
import { closeSheetDetails, openGame, openSheetDetails } from './helpers';

test.describe('DR3 Complete Turn & Epic 1 Tabletop UX', () => {
  test('human and CPU execute Turn 1 with pan/zoom, hover path preview, tabbed drawer, and save/load', async ({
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

    await openGame(page);
    await openSheetDetails(page);

    const svg = page.getByTestId('board-svg');
    await expect(svg).toBeVisible();
    expect(await svg.locator('polygon.hex-cell').count()).toBe(1070);

    const mapCanvas = page.getByTestId('board-map-canvas');
    await expect(mapCanvas).toBeVisible();
    await expect(mapCanvas).toHaveAttribute('data-map-loaded', 'true');
    const boardMetrics = await page.evaluate(() => {
      const canvas = document.querySelector('[data-testid="board-map-canvas"]') as HTMLCanvasElement;
      const svgEl = document.querySelector('[data-testid="board-svg"]') as SVGSVGElement;
      const svgStyle = getComputedStyle(svgEl);
      return {
        hasCameraWrapper: Boolean(document.querySelector('.board-camera')),
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        expectedWidth: Math.round(canvas.clientWidth * window.devicePixelRatio),
        expectedHeight: Math.round(canvas.clientHeight * window.devicePixelRatio),
        svgWidth: svgEl.getAttribute('width'),
        svgClientWidth: svgEl.clientWidth,
        svgWillChange: svgStyle.willChange,
        svgTransform: svgStyle.transform,
        viewBoxWidth: Number((svgEl.getAttribute('viewBox') ?? '').split(' ')[2]),
      };
    });
    expect(boardMetrics.hasCameraWrapper).toBe(false);
    expect(boardMetrics.canvasWidth).toBe(boardMetrics.expectedWidth);
    expect(boardMetrics.canvasHeight).toBe(boardMetrics.expectedHeight);
    expect(boardMetrics.svgWillChange).toBe('auto');
    expect(boardMetrics.svgTransform).toBe('none');
    expect(Number(boardMetrics.svgWidth)).toBe(boardMetrics.svgClientWidth);

    // Map controls: fit, zoom in, and drawer collapse/expand
    await page.getByRole('button', { name: 'Fit' }).click();
    await expect(page.getByTestId('zoom-readout')).toContainText('100%');
    const fitViewBoxWidth = await svg.evaluate((el) =>
      Number((el.getAttribute('viewBox') ?? '').split(' ')[2]),
    );
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(page.getByTestId('zoom-readout')).not.toContainText('100%');
    const zoomedViewBoxWidth = await svg.evaluate((el) =>
      Number((el.getAttribute('viewBox') ?? '').split(' ')[2]),
    );
    expect(zoomedViewBoxWidth).toBeLessThan(fitViewBoxWidth);
    await page.getByRole('button', { name: 'Fit' }).click();
    await expect(page.getByTestId('zoom-readout')).toContainText('100%');

    await page.getByTestId('toggle-drawer-btn').click();
    await expect(page.getByTestId('side-drawer')).toBeHidden();
    await page.getByTestId('toggle-drawer-btn').click();
    await expect(page.getByTestId('side-drawer')).toBeVisible();
    await openSheetDetails(page);

    // Wait for human's turn in Step A
    await expect(page.getByTestId('roll-event-btn')).toBeVisible({ timeout: 8000 });

    // Save via top-bar Menu dropdown
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Save to Slot A' }).click();
    await expect(page.getByTestId('status-banner')).toContainText('Saved game');

    // Step A: Roll Random Events (2d6)
    await page.getByTestId('roll-event-btn').click();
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

    // Step C: Conduct Diplomacy
    await expect(page.getByTestId('stage-diplomacy-panel')).toBeVisible();
    const cardSelect = page.getByTestId('diplomacy-card-select');
    if ((await cardSelect.locator('option').count()) > 1) {
      const firstCardVal = await cardSelect.locator('option').nth(1).getAttribute('value');
      if (firstCardVal) await cardSelect.selectOption(firstCardVal);
    }
    await page.getByTestId('attempt-diplomacy-btn').click();
    await expect(page.getByTestId('advance-stage-btn')).toBeVisible();
    await page.getByTestId('advance-stage-btn').click();

    // Step D: Sieges -> Movement
    await expect(page.getByTestId('stage-siege-panel')).toBeVisible();
    await page.getByTestId('advance-stage-btn').click();

    // Step E: Movement — click Port Lork (9,17), hover a reachable hex to verify path preview, then move!
    await expect(page.getByTestId('stage-movement-panel')).toBeVisible();
    await closeSheetDetails(page);
    await svg.locator('polygon[data-hex="9,17"]').click();
    await expect(page.getByTestId('hex-inspector')).toContainText('Port Lork');
    await expect(page.getByTestId('movement-budget-info')).toContainText('7 MP');

    // Keep the monarch at home: losing it on Turn 1 would end the game before Round 2.
    await openSheetDetails(page);
    await page.getByTestId('hex-inspector').getByRole('checkbox', { name: /Hothior Monarch/ }).uncheck();
    await closeSheetDetails(page);
    const firstReachable = svg.locator('polygon.hex-cell[data-highlighted="true"]').first();
    await expect(firstReachable).toBeVisible();
    await firstReachable.hover();
    await expect(svg.getByTestId('movement-path-preview')).toBeVisible();

    const targetHexAttr = await firstReachable.getAttribute('data-hex');
    await firstReachable.click();
    await expect(svg.getByTestId(`stack-${targetHexAttr}`)).toBeVisible();
    await page.getByTestId('advance-stage-btn').click();

    // Step F: Combat -> End Turn
    await expect(page.getByTestId('stage-combat-panel')).toBeVisible();
    await page.getByTestId('end-turn-btn').click();

    // CPU executes its Turn 1 (handling any out-of-turn defense prompt)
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

    // Switch to Realms and Chronicle tabs cleanly
    await openSheetDetails(page);
    await page.getByTestId('tab-realms').click();
    await expect(page.getByTestId('player-row-p0')).toBeVisible();
    await page.getByTestId('tab-chronicle').click();
    await expect(page.getByTestId('game-log')).toContainText('Round 2 begins');

    // Load restores Round 1 via Menu dropdown
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Load Slot A' }).click();
    await page.getByTestId('confirm-yes').click(); // Turn 1 is unsaved progress.
    await expect(page.getByTestId('round-indicator')).toContainText('Round 1 / 20');

    expect(consoleErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });

  test('supports starting a New Game as Zorn and deploying Nithmere units', async ({ page }) => {
    await openGame(page);

    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'New Game…' }).click();
    await page.locator('#human-faction').selectOption('zorn');
    await page.locator('#cpu-faction').selectOption('immer');
    await page.locator('#game-seed').fill('e2e-zorn-seed');
    await page.getByRole('button', { name: 'Start Campaign' }).click();

    await expect(page.getByTestId('zorn-deployment-panel')).toBeVisible();
    await expect(page.getByTestId('zorn-deployment-panel')).toContainText('Placed 0 / 8');

    await page.getByRole('button', { name: 'Fit' }).click();
    const firstHighlighted = page.locator('polygon.hex-cell[data-highlighted="true"]').first();
    await firstHighlighted.click();
    await expect(page.getByTestId('zorn-deployment-panel')).toContainText('Placed 1 / 8');

    await page.getByTestId('auto-deploy-zorn-btn').click();
    await expect(page.getByTestId('zorn-deployment-panel')).toBeHidden();
    await expect(page.getByTestId('round-indicator')).toContainText('Round 1 / 20');
  });

  test('supports Epic 2 Dev Audit Overlay, Glass-Box Rules Math, and Dev Scenarios', async ({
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

    await openGame(page);
    await openSheetDetails(page);
    const svg = page.getByTestId('board-svg');
    await expect(svg).toBeVisible();
    await page.getByRole('button', { name: 'Fit' }).click();

    // 1. Toggle Map Edge & Terrain Audit Overlay
    await page.getByTestId('toggle-audit-btn').click();
    await expect(svg.getByTestId('map-audit-overlay')).toBeVisible();
    await expect(page.getByTestId('map-audit-legend')).toBeVisible();
    expect(await svg.locator('[data-audit-edge="blocked-water"]').count()).toBeGreaterThan(0);
    expect(await svg.locator('[data-audit-edge="major-river"]').count()).toBeGreaterThan(0);
    await page.getByTestId('toggle-audit-btn').click();
    await expect(svg.getByTestId('map-audit-overlay')).toBeHidden();

    // 2. Load Mountain Pass Ambush -> hover (7,14) to inspect Combat Glass-Box Math
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Dev Scenarios…' }).click();
    await expect(page.getByTestId('dev-scenarios-modal')).toBeVisible();
    await page.getByTestId('scenario-btn-mountain_pass_ambush').click();
    await closeSheetDetails(page);
    await expect(page.getByTestId('stage-combat-panel')).toBeVisible();
    await svg.locator('polygon[data-hex="7,14"]').hover();
    await expect(page.getByTestId('combat-glassbox')).toContainText('2× Mountain Pass');

    // 3. Load Castle Siege -> inspect Siege Glass-Box Math
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Dev Scenarios…' }).click();
    await page.getByTestId('scenario-btn-castle_siege').click();
    await expect(page.getByTestId('siege-glassbox')).toContainText('6 vs 2+1=3');

    // 4. Load Treacherous Diplomacy -> switch to Deactivate -> inspect Diplomacy Glass-Box Math
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Dev Scenarios…' }).click();
    await page.getByTestId('scenario-btn-treacherous_diplomacy').click();
    await expect(page.getByTestId('stage-diplomacy-panel')).toBeVisible();
    await page.getByLabel('Diplomatic function').selectOption('deactivate');
    await expect(page.getByTestId('diplomacy-glassbox')).toContainText('Treacherous');

    // 5. Load Amphibious Landing -> verify cargo list & debark
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Dev Scenarios…' }).click();
    await page.getByTestId('scenario-btn-amphibious_landing').click();
    await openSheetDetails(page);
    await expect(page.getByTestId('fleet-cargo-list')).toBeVisible();
    await page.getByTestId('debark-port_lork_unit#1').click();
    await expect(page.getByTestId('hex-inspector')).toContainText('Port Lork Unit #1');

    // 6. Load Zorn Setup -> verify interactive setup panel
    await page.getByTestId('game-menu-btn').click();
    await page.getByRole('menuitem', { name: 'Dev Scenarios…' }).click();
    await page.getByTestId('scenario-btn-zorn_setup').click();
    await page.getByTestId('confirm-yes').click(); // The debark above was unsaved progress.
    await expect(page.getByTestId('zorn-deployment-panel')).toBeVisible();

    expect(consoleErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });
});
