import type { Page } from '@playwright/test';

/** Phones start with a short bottom sheet; open it before touching tabs or unit lists. */
export async function openSheetDetails(page: Page) {
  await page.getByTestId('board-svg').waitFor();
  const handle = page.getByTestId('sheet-expand-btn');
  if ((await handle.isVisible()) && (await handle.getAttribute('aria-expanded')) === 'false') {
    await handle.click();
  }
}

/** The open sheet covers most of the map, so close it before tapping a hex. */
export async function closeSheetDetails(page: Page) {
  const handle = page.getByTestId('sheet-expand-btn');
  if ((await handle.isVisible()) && (await handle.getAttribute('aria-expanded')) === 'true') {
    await handle.click();
  }
}

/** Opens the app with developer tools on, past the first-visit New Game screen. */
export async function openGame(page: Page) {
  await page.goto('/?dev');
  await dismissNewGame(page);
}

export async function dismissNewGame(page: Page) {
  await page.getByTestId('board-svg').waitFor();
  const cancel = page.getByRole('dialog').getByRole('button', { name: 'Cancel' });
  if (await cancel.isVisible()) await cancel.click();
}
