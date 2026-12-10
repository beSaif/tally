/**
 * Offline (Léa in the tram tunnel): a capture the AI cannot read is kept for later and read back
 * once online; a parsed entry saved offline waits in the outbox, shows as pending, and syncs once
 * (the client id makes the retry idempotent); and a reload offline shows the last copy of the
 * list. Screenshots: e2e/__screenshots__/offline-*.png and the feature folder in the scratchpad.
 */
import { mkdirSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { designAccount, listEntries, prepare, receiptPicture, shot, tapMic } from './support/fixtures';
import type { MockGemini } from './support/mock-gemini';

const OUT = '/private/tmp/claude-502/-Users-saif-Work-tally/8410dcca-dadd-4398-a700-7c44d7d5a404/scratchpad/features/offline-outbox';

/** A screenshot for the repo (offline-NN-name) and the same for the feature review (after-NN-name). */
async function snap(page: Page, name: string): Promise<void> {
  await shot(page, `offline-${name}`);
  mkdirSync(OUT, { recursive: true });
  await page.screenshot({ path: `${OUT}/after-${name}.png`, animations: 'disabled', caret: 'hide' });
}

const composer = (page: Page) => page.getByLabel('Describe an expense');
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'New expense' });
const pill = (page: Page) => page.locator('.sync-pill');
/** Waits out the toast, for a screenshot of what is under it. */
const quiet = (page: Page) => expect(page.locator('.toast')).toBeHidden({ timeout: 8000 });

/**
 * Offline for the app and for the AI provider: Playwright's routes still answer offline, so the
 * mocked Gemini is cut off here too.
 */
async function setOffline(page: Page, offline: boolean): Promise<void> {
  aiOffline.set(page, offline);
  await page.context().setOffline(offline);
}
const aiOffline = new WeakMap<Page, boolean>();

async function home(page: Page): Promise<{ gemini: MockGemini }> {
  const { gemini } = await prepare(page, { withKey: true });
  await page.route('https://generativelanguage.googleapis.com/**', (route) => (aiOffline.get(page) ? route.abort('internetdisconnected') : route.fallback()));
  await designAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero')).toContainText('1 284.60');
  return { gemini };
}

/** Waits until the service worker controls the page, so a reload offline still opens the app. */
async function controlled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
}

test('a voice note recorded offline is kept, then read back online with its own time', async ({ page }) => {
  const { gemini } = await home(page);
  const sheet = sheetOf(page);
  await setOffline(page, true);
  await tapMic(page);
  await page.waitForTimeout(1200);
  await page.locator('.composer .chat-voice').getByRole('button', { name: 'Stop & send' }).click();
  await expect(sheet.getByRole('alert')).toHaveText("You're offline. Tally can keep this and read it when you're back online.");
  await expect(sheet.getByRole('button', { name: 'Discard' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Keep for later' })).toBeVisible();
  await snap(page, '01-voice-offline-keep');

  await sheet.getByRole('button', { name: 'Keep for later' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.toast')).toHaveText("Kept. Tally reads it when you're back online.");
  await expect(pill(page)).toHaveText('Waiting · 1');
  await snap(page, '02-home-waiting');
  // Still offline: the pill says so instead of trying.
  await pill(page).click();
  await expect(page.locator('.toast')).toHaveText("Still offline. It goes as soon as you're back.");

  // It survives a reload (IndexedDB).
  await page.reload();
  await expect(pill(page)).toHaveText('Waiting · 1');

  // An hour later, out of the tunnel: it is read as of when it was recorded.
  await page.clock.setFixedTime(new Date('2026-10-05T21:30:00+02:00'));
  const before = gemini.generateCalls;
  await setOffline(page, false);
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  expect(gemini.generateCalls).toBe(before + 1);
  await expect(sheet.getByText('Voice note · 0:01')).toBeVisible();
  await expect(sheet.getByText('Today, 20:14')).toBeVisible();
  await snap(page, '03-kept-voice-confirm');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(pill(page)).toBeHidden();
  const saved = (await listEntries(page, '2026-10-05', '2026-10-05')).filter((e) => e.source === 'voice' && e.description.startsWith('Dinner'));
  expect(saved).toHaveLength(1);
  expect(saved[0]?.occurred_at).toBe('2026-10-05T20:14');
});

test('a receipt photo that cannot be read offline is discarded on purpose, and text goes back to the composer', async ({ page }) => {
  await home(page);
  const sheet = sheetOf(page);
  await setOffline(page, true);
  await page.locator('input[type=file]').first().setInputFiles(await receiptPicture(page));
  await expect(sheet.getByRole('alert')).toHaveText("You're offline. Tally can keep this and read it when you're back online.");
  await expect(sheet.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);
  await snap(page, '04-photo-offline');
  await sheet.getByRole('button', { name: 'Discard' }).click();
  await expect(sheet).toBeHidden();
  await expect(pill(page)).toBeHidden();

  // Typed text keeps "Close" (it stays in the composer) and can be kept too.
  await composer(page).fill('tram 3.60 tonight');
  await composer(page).press('Enter');
  await expect(sheet.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
  await sheet.getByRole('button', { name: 'Keep for later' }).click();
  await expect(composer(page)).toHaveValue('');
  await expect(pill(page)).toHaveText('Waiting · 1');
  await setOffline(page, false);
  await expect(sheet.locator('.quote')).toHaveText('tram 3.60 tonight');
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  // Closing the confirm sheet of a kept capture is a decision: it leaves the outbox.
  await page.keyboard.press('Escape');
  await expect(pill(page)).toBeHidden();
});

test('an entry saved offline waits as pending and syncs exactly once', async ({ page }) => {
  await home(page);
  const sheet = sheetOf(page);
  await composer(page).fill('coffee 4.20 tonight');
  await composer(page).press('Enter');
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  await setOffline(page, true);
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.toast')).toHaveText("Saved on this device. Syncs when you're back online.");
  const row = page.locator('.entries li.pending');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Coffee');
  await expect(row).toContainText('Pending · Dining');
  await expect(page.locator('.hero')).toContainText('1 288.80');
  await expect(pill(page)).toHaveText('Waiting · 1');
  await snap(page, '05-save-offline-toast');
  await quiet(page);
  await snap(page, '06-home-pending');
  await row.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByRole('link', { name: 'All entries' }).click();
  await expect(page.locator('.entries li.pending')).toContainText('Coffee');
  await quiet(page);
  await snap(page, '07-ledger-pending');
  await page.goBack();

  // Back online, but the first response is lost on the way back: the server stored it, the app
  // still thinks it is waiting. The retry carries the same client id, so it is not stored twice.
  let lost = 0;
  await page.route('**/api/entries', async (route) => {
    if (route.request().method() !== 'POST' || lost > 0) return route.fallback();
    lost++;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await setOffline(page, false);
  await expect.poll(() => lost).toBe(1);
  await expect(pill(page)).toHaveText('Waiting · 1');
  await page.unroute('**/api/entries');
  await pill(page).click();
  await expect(pill(page)).toBeHidden();
  await expect(page.locator('.entries li.pending')).toHaveCount(0);
  await expect(page.locator('.entries li', { hasText: 'Coffee' }).first()).toContainText('4.20');
  await expect(page.locator('.hero')).toContainText('1 288.80');
  const coffees = (await listEntries(page, '2026-10-05', '2026-10-05')).filter((e) => e.description === 'Coffee' && e.amount_cents === 420);
  expect(coffees).toHaveLength(1);
});

test('a reload offline shows the last copy of the list, not an error', async ({ page }) => {
  await home(page);
  await controlled(page);
  await page.getByRole('link', { name: 'All entries' }).click();
  await page.getByRole('button', { name: /Show September/ }).click();
  await expect(page.getByText('September 2026 · 1 102.30')).toBeVisible();
  await page.goBack();

  await setOffline(page, true);
  await page.reload();
  await expect(page.getByText('Offline · last updated 20:14')).toBeVisible();
  await expect(page.getByText('Could not load your entries.')).toHaveCount(0);
  await expect(page.locator('.hero')).toContainText('1 284.60');
  await expect(page.locator('.entries li', { hasText: 'TPG ticket' }).first()).toBeVisible();
  // The bills' last copy too, so the week still adds up.
  await expect(page.locator('.bottle')).toHaveCount(5);
  await quiet(page);
  await snap(page, '08-home-offline-reload');

  await page.getByRole('link', { name: 'All entries' }).click();
  await expect(page.getByText('Offline · last updated 20:14')).toBeVisible();
  await expect(page.getByText('October 2026 · 1 284.60')).toBeVisible();
  await page.getByRole('button', { name: /Show September/ }).click();
  await expect(page.getByText('September 2026 · 1 102.30')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 0));
  await quiet(page);
  await snap(page, '09-ledger-offline-reload');

  // Back online on All entries itself: the line goes without leaving the screen.
  await setOffline(page, false);
  await expect(page.getByText(/Offline · last updated/)).toBeHidden();
  await page.goBack();
  await expect(page.getByText(/Offline · last updated/)).toBeHidden();
});

test('dark theme: waiting and pending read quietly', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await home(page);
  const sheet = sheetOf(page);
  await composer(page).fill('tram 3.60 tonight');
  await composer(page).press('Enter');
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  await setOffline(page, true);
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.entries li.pending')).toContainText('Tram');
  await page.evaluate(() => window.scrollTo(0, 0));
  await quiet(page);
  await snap(page, '10-dark-pending');
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test('the dashboard and transactions show the last copy and pending entries offline', async ({ page }) => {
    await home(page);
    await controlled(page);
    await composer(page).fill('tram 3.60 tonight');
    await composer(page).press('Enter');
    const sheet = page.getByRole('dialog', { name: 'New expense' });
    await expect(sheet.getByText('Parsed by AI')).toBeVisible();
    await setOffline(page, true);
    await sheet.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(sheet).toBeHidden();
    await page.reload();
    await expect(page.getByText('Offline · last updated 20:14')).toBeVisible();
    await expect(page.locator('.hero').first()).toContainText('1 288.20');
    await expect(page.locator('.entries li.pending')).toContainText('Tram');
    await expect(pill(page)).toHaveText('Waiting · 1');
    await quiet(page);
    await snap(page, '11-desktop-dashboard-offline');
    await page.getByRole('link', { name: 'Transactions', exact: true }).click();
    await expect(page.locator('.entries li.pending')).toContainText('Tram');
    await quiet(page);
    await snap(page, '12-desktop-transactions-offline');
    await setOffline(page, false);
    await expect(pill(page)).toBeHidden();
    await expect(page.locator('.entries li.pending')).toHaveCount(0);
  });
});
