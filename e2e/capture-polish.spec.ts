/**
 * Capture that feels instant and forgiving (Léa, the commuter): every save says what was logged
 * with an Undo; a readout row is a tap away from fixing just that value (a category in two taps);
 * "Repeats" waits behind a small link; deleting an entry is one tap with a named Undo; the receipt
 * thumbnail opens full size. Screenshots go to the scratchpad (features/capture-polish/after-*.png).
 */
import { expect, test, type Page } from '@playwright/test';
import type { Bill } from '../src/shared/api';
import { designAccount, listEntries, prepare, receiptPicture, tapMic } from './support/fixtures';
import { BATCH_TEXT } from './support/mock-gemini';

const DIR = '/private/tmp/claude-502/-Users-saif-Work-tally/8410dcca-dadd-4398-a700-7c44d7d5a404/scratchpad/features/capture-polish';
const composer = (page: Page) => page.getByLabel('Describe an expense');
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'New expense' });
const toastOf = (page: Page) => page.locator('.toast');

async function snap(page: Page, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${DIR}/${name}.png`, animations: 'disabled', caret: 'hide' });
}

async function home(page: Page) {
  const { gemini } = await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero')).toContainText('1 284.60');
  return { gemini };
}

/**
 * Types a line for the (mocked) AI. A bare "thing + amount" is read on the device without the AI
 * (lib/quickparse.ts), so "tonight" makes it a line the AI reads.
 */
async function logText(page: Page, text: string) {
  await composer(page).fill(/\d$/.test(text) ? `${text} tonight` : text);
  await composer(page).press('Enter');
}

const today = (page: Page) => listEntries(page, '2026-10-05', '2026-10-05');

test('tap a readout row to fix just that value; a category is two taps', async ({ page }) => {
  await home(page);
  const sheet = sheetOf(page);
  await logText(page, 'pharmacie 12.50');
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  const category = sheet.getByRole('button', { name: 'Change the category: Other' });
  await expect(category).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Change the amount: 12.50 CHF' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Change what it was: Pharmacie' })).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^Change when: Today, 20:14/ })).toBeVisible();
  await snap(page, 'after-01-confirm-readout');

  // Tap 1: only the category opens, as chips; the other rows stay read.
  await category.click();
  await expect(sheet.getByRole('radio', { name: 'Health' })).toBeVisible();
  await expect(sheet.getByRole('textbox')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();
  await snap(page, 'after-02-fix-category-open');
  await page.emulateMedia({ colorScheme: 'dark' });
  await snap(page, 'after-02b-fix-category-open-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  // Tap 2: the chip is the fix, and the readout comes back.
  await sheet.getByRole('radio', { name: 'Health' }).click();
  await expect(sheet.getByRole('radio')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Change the category: Health' })).toBeVisible();
  await snap(page, 'after-03-category-fixed');

  // The amount: type, Enter. Escape on another field takes back only that value, and keeps the sheet open.
  await sheet.getByRole('button', { name: /Change the amount/ }).click();
  const amount = sheet.getByLabel('Amount');
  await expect(amount).toBeFocused();
  await amount.fill('13.80');
  await snap(page, 'after-04-fix-amount-open');
  await amount.press('Enter');
  await expect(sheet.getByRole('button', { name: 'Change the amount: 13.80 CHF' })).toBeFocused();
  await sheet.getByRole('button', { name: /Change what it was/ }).click();
  await sheet.getByLabel('What').fill('Oops');
  await sheet.getByLabel('What').press('Escape');
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Change what it was: Pharmacie' })).toBeVisible();

  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  const saved = (await today(page)).find((e) => e.description === 'Pharmacie');
  expect(saved).toMatchObject({ amount_cents: 1380, category_name: 'Health' });
  await expect(toastOf(page)).toContainText('Pharmacie 13.80 logged');
  await snap(page, 'after-05-saved-toast');

  // Undo takes it back off the ledger and the server.
  await toastOf(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.entries li', { hasText: 'Pharmacie' })).toHaveCount(0);
  await expect(page.locator('.hero')).toContainText('1 284.60');
  expect((await today(page)).some((e) => e.description === 'Pharmacie')).toBe(false);
});

test('edit mode: Repeats waits behind a small link for a one-off', async ({ page }) => {
  await home(page);
  const sheet = sheetOf(page);
  await logText(page, 'coffee 4');
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(sheet.getByLabel('Amount')).toHaveValue('4.00');
  await expect(sheet.getByText('Repeats', { exact: true })).toHaveCount(0);
  await expect(sheet.getByRole('radio', { name: 'Monthly' })).toHaveCount(0);
  await snap(page, 'after-06-edit-mode');
  await sheet.getByRole('button', { name: 'Repeats…' }).click();
  await expect(sheet.getByRole('radio', { name: 'Just once' })).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByRole('button', { name: 'Repeats…' })).toHaveCount(0);
  await snap(page, 'after-07-edit-repeats-opened');
  await page.keyboard.press('Escape');

  // A bill the AI heard keeps its Repeats row in edit mode, and its save can be undone too.
  await logText(page, 'Netflix 18.90 every month on the 15th');
  await expect(sheet.getByText('Monthly, on the 15th')).toBeVisible();
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(sheet.getByRole('radio', { name: 'Monthly' })).toHaveAttribute('aria-checked', 'true');
  await sheet.getByRole('button', { name: 'Save bill' }).click();
  await expect(sheet).toBeHidden();
  await expect(toastOf(page)).toContainText('Netflix saved · first on Thu 15 Oct');
  const bills = async () => ((await (await page.request.get('/api/bills')).json()) as { bills: Bill[] }).bills;
  expect((await bills()).map((b) => b.description)).toContain('Netflix');
  await toastOf(page).getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await bills()).map((b) => b.description)).not.toContain('Netflix');
});

test('every save says what was logged: batch, voice and photo', async ({ page }) => {
  await home(page);
  const sheet = sheetOf(page);

  await logText(page, BATCH_TEXT);
  await sheet.getByRole('button', { name: 'Log 3 entries' }).click();
  await expect(sheet).toBeHidden();
  await expect(toastOf(page)).toContainText('3 logged');
  await expect(toastOf(page).getByRole('button', { name: 'Undo' })).toBeVisible();
  await snap(page, 'after-08-batch-toast');
  await toastOf(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.hero')).toContainText('1 284.60');
  expect((await today(page)).some((e) => e.description === 'Train → Lausanne')).toBe(false);

  await tapMic(page);
  const strip = page.locator('.composer .chat-voice');
  await expect(strip.getByText(/Listening… 0:0[1-9]/)).toBeVisible();
  await strip.getByRole('button', { name: 'Stop & send' }).click();
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(toastOf(page)).toHaveText(/^Dinner, Bains des P… 21.00 logged\s*Undo$/);

  await page.locator('input[type=file]').setInputFiles(await receiptPicture(page));
  await expect(sheet.getByText('Coop weekly shop')).toBeVisible();
  await snap(page, 'after-09-photo-confirm');
  // The thumbnail opens the whole receipt; Escape closes only the picture.
  await sheet.getByRole('button', { name: 'View the receipt photo' }).click();
  const photo = page.getByRole('dialog', { name: 'Receipt photo' });
  await expect(photo.locator('img')).toBeVisible();
  const box = await photo.locator('img').boundingBox();
  expect(box?.height).toBeGreaterThan(400);
  await snap(page, 'after-10-photo-full');
  await page.keyboard.press('Escape');
  await expect(photo).toBeHidden();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'View the receipt photo' })).toBeFocused();
  // A tap anywhere closes it too.
  await sheet.getByRole('button', { name: 'View the receipt photo' }).click();
  await photo.click({ position: { x: 20, y: 300 } });
  await expect(photo).toBeHidden();
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(toastOf(page)).toContainText('Coop weekly shop 96.40 logged');
});

test('delete is one tap, and the Undo names the entry', async ({ page }) => {
  await home(page);
  const row = page.locator('.entries li', { hasText: 'Migros lunch' });
  await row.click();
  const sheet = page.getByRole('dialog', { name: 'Edit entry' });
  await expect(sheet.getByText('Repeats…')).toHaveCount(0); // not a capture draft: no bill beat to offer
  await sheet.getByRole('button', { name: 'Delete entry' }).click();
  await expect(sheet).toBeHidden();
  await expect(row).toHaveCount(0);
  await expect(toastOf(page)).toContainText('Migros lunch deleted');
  await snap(page, 'after-11-deleted-toast');
  expect((await today(page)).some((e) => e.description === 'Migros lunch')).toBe(false);
  await toastOf(page).getByRole('button', { name: 'Undo' }).click();
  await expect(row).toContainText('14.90');
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test('the same fixes in the desktop dialog', async ({ page }) => {
    await home(page);
    const sheet = sheetOf(page);
    await logText(page, 'pharmacie 12.50');
    await expect(sheet.getByText('Parsed by AI')).toBeVisible();
    await sheet.getByRole('button', { name: /Change the category/ }).hover();
    await snap(page, 'after-12-desktop-readout');
    await sheet.getByRole('button', { name: /Change the category/ }).click();
    await snap(page, 'after-13-desktop-fix-category');
    await sheet.getByRole('radio', { name: 'Health' }).click();
    await sheet.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toastOf(page)).toContainText('Pharmacie 12.50 logged');
    await snap(page, 'after-14-desktop-saved-toast');

    await page.locator('input[type=file]').setInputFiles(await receiptPicture(page));
    await sheet.getByRole('button', { name: 'View the receipt photo' }).click();
    await expect(page.getByRole('dialog', { name: 'Receipt photo' }).locator('img')).toBeVisible();
    await snap(page, 'after-15-desktop-photo-full');
  });
});
