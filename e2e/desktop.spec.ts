/**
 * The desktop layout (≥1024px): sidebar shell, dashboard, side-panel sheets, keyboard shortcuts,
 * the transactions list and the desktop versions of the other screens. Screenshots:
 * e2e/__screenshots__/desktop-*.png (1440×900 unless noted).
 */
import { expect, test, type Page } from '@playwright/test';
import { designAccount, prepare, shot } from './support/fixtures';

test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

const composer = (page: Page) => page.getByLabel('Describe an expense');
const sidebar = (page: Page) => page.getByRole('complementary', { name: 'Main' });

async function dashboard(page: Page): Promise<void> {
  await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero .meta-row')).toContainText('1 284.60 of 2 000 spent this month');
}

test('dashboard: sidebar, hero, chart and cards', async ({ page }) => {
  await dashboard(page);
  const side = sidebar(page);
  await expect(side).toBeVisible();
  for (const name of ['Dashboard', 'Transactions', 'Analytics', 'Bills', 'Monthly report', 'Settings']) {
    await expect(side.getByRole('link', { name })).toBeVisible();
  }
  await expect(side.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('img', { name: /Running total for/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Where it went' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Latest', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Coming up' })).toBeVisible();
  await expect(page.locator('.entries li', { hasText: 'TPG ticket' }).first()).toBeVisible();
  // What is left this week leads the hero card; "This month" keeps only the latest entries.
  await expect(page.locator('.dash-week .hero .hero-num')).toHaveText('168.88');
  await expect(page.locator('.dash-week .bottle')).toHaveCount(5);
  await expect(page.locator('.dash-week .bottle.current .b-amt')).toHaveText('22');
  await expect(page.locator('.dash-week .bottle.current .b-of')).toHaveText('/191');
  await expect(page.locator('.dashboard .entries li')).toHaveCount(6);
  // A day cut short still shows its whole total.
  await expect(page.locator('.dashboard .daygrp').nth(1)).toHaveText(/Yesterday\s*68\.20/);
  await expect(page.getByRole('link', { name: 'All transactions →' })).toBeVisible();
  await shot(page, 'desktop-dashboard');
  await shot(page, 'desktop-dashboard-full', { fullPage: true });
});

test('entry opens as a right side panel; Escape closes', async ({ page }) => {
  await dashboard(page);
  await page.locator('.entries li', { hasText: 'Migros lunch' }).first().click();
  const panel = page.getByRole('dialog', { name: 'Edit entry' });
  await expect(panel).toBeVisible();
  await page.waitForTimeout(400);
  const box = await panel.boundingBox();
  const vp = page.viewportSize()!;
  expect(box!.x).toBeGreaterThan(vp.width / 2);
  expect(box!.x + box!.width).toBeGreaterThan(vp.width - 2);
  expect(box!.height).toBeGreaterThan(vp.height - 4);
  await shot(page, 'desktop-entry-panel');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
});

test('keyboard: n, g t, /, filter, ?', async ({ page }) => {
  await dashboard(page);
  await page.locator('body').click({ position: { x: 700, y: 5 } });
  await page.keyboard.press('n');
  await expect(composer(page)).toBeFocused();
  await composer(page).blur();
  await page.keyboard.press('g');
  await page.keyboard.press('t');
  await expect(page).toHaveURL(/\/transactions/);
  await expect(page.locator('#tx-filter')).toBeVisible();
  await page.keyboard.press('/');
  await expect(page.locator('#tx-filter')).toBeFocused();
  await page.locator('#tx-filter').fill('coop');
  await expect(page.locator('.entries li', { hasText: 'Coop weekly shop' }).first()).toBeVisible();
  await expect(page.locator('.entries li', { hasText: 'Taxi' })).toHaveCount(0);
  await expect(page.getByText(/\d+ entr(y|ies) · /).first()).toBeVisible();
  await shot(page, 'desktop-transactions');
  await page.locator('#tx-filter').fill('zzzz');
  await expect(page.getByText('No entries match “zzzz”.')).toBeVisible();
  await page.locator('#tx-filter').blur();
  await page.keyboard.press('Shift+?');
  const keys = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(keys).toBeVisible();
  await page.waitForTimeout(400);
  await shot(page, 'desktop-shortcuts');
  await page.keyboard.press('Escape');
  await expect(keys).toBeHidden();
});

test('sidebar navigation renders each screen in the shell', async ({ page }) => {
  await dashboard(page);
  const side = sidebar(page);
  const go: Array<[string, RegExp, string]> = [
    ['Analytics', /\/overview/, 'desktop-analytics'],
    ['Bills', /\/bills/, 'desktop-bills'],
    ['Monthly report', /\/report/, 'desktop-report'],
    ['Settings', /\/settings/, 'desktop-settings'],
  ];
  for (const [name, url, shotName] of go) {
    await side.getByRole('link', { name }).click();
    await expect(page).toHaveURL(url);
    await expect(side).toBeVisible();
    await expect(side.getByRole('link', { name })).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.shell-main > .screen, .shell-main > main').first()).toBeVisible();
    await page.waitForTimeout(600);
    await shot(page, shotName);
  }
});

test('sidebar is a rail at 1100px; collapse persists at 1440', async ({ page }) => {
  await page.setViewportSize({ width: 1100, height: 800 });
  await dashboard(page);
  const side = page.locator('aside.sidebar');
  const w = (await side.boundingBox())!.width;
  expect(w).toBeGreaterThan(64);
  expect(w).toBeLessThan(80);
  await expect(side.getByText('Transactions', { exact: true })).toBeHidden();
  await shot(page, 'desktop-rail-dashboard');

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(async () => (await side.boundingBox())!.width).toBeGreaterThan(200);
  await side.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect.poll(async () => (await side.boundingBox())!.width).toBeLessThan(80);
  await page.reload();
  await expect(page.locator('.hero .meta-row')).toContainText('1 284.60 of 2 000 spent this month');
  expect((await side.boundingBox())!.width).toBeLessThan(80);
  await expect(side.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
});

test('typed capture shows a centred dialog', async ({ page }) => {
  await dashboard(page);
  await composer(page).fill('coffee 4');
  await composer(page).press('Enter');
  const sheet = page.getByRole('dialog', { name: 'New expense' });
  // A simple line is read on the device at once (no-key mode); the dialog is the same.
  await expect(sheet.getByText('Read instantly')).toBeVisible();
  await page.waitForTimeout(400);
  const box = (await sheet.boundingBox())!;
  const vp = page.viewportSize()!;
  expect(Math.abs(box.x + box.width / 2 - vp.width / 2)).toBeLessThan(4);
  expect(box.y).toBeGreaterThan(40);
  expect(box.y + box.height).toBeLessThan(vp.height);
  await shot(page, 'desktop-capture');
});
