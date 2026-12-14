/**
 * Shared costs: "dinner 92, half for Marc" logs 46 as the person's own expense and 46 owed by
 * Marc; Bills shows what is owed as one card into /owed, which lists what for and settles it. Also
 * the Split control by hand (½ or a custom amount, recent names as chips), French, and desktop. Real API; Gemini mocked (fixtures.split). Screenshots go to the feature's folder.
 * BEFORE=1 instead takes the "before" shots of the same screens (for the code before the feature).
 */
import { expect, test, type Page } from '@playwright/test';
import type { SharedBalance } from '../src/shared/api';
import { designAccount, designEntries, listEntries, prepare, seedEntries, signUp } from './support/fixtures';

const OUT = 'test-results/features/shared-costs';
const BEFORE = !!process.env.BEFORE;
const composer = (page: Page, fr = false) => page.getByLabel(fr ? 'Décrivez une dépense' : 'Describe an expense');
const sheetOf = (page: Page, fr = false) => page.getByRole('dialog', { name: fr ? 'Nouvelle dépense' : 'New expense' });

async function snap(page: Page, name: string, fullPage = false): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage, animations: 'disabled', caret: 'hide' });
}

async function balances(page: Page): Promise<SharedBalance[]> {
  return ((await (await page.request.get('/api/shared')).json()) as { balances: SharedBalance[] }).balances;
}

/** The design's month plus groceries for the flat on Sunday, 82.40 of it owed by Marc. */
/** What Marc owes, as the Worker counts it ("" when nothing). */
async function marcOwes(page: Page): Promise<string> {
  const b = (await balances(page)).find((x) => x.name === 'Marc');
  return b ? (b.owed_cents / 100).toFixed(2) : '';
}

async function sharedAccount(page: Page): Promise<void> {
  await designAccount(page);
  if (BEFORE) return;
  await seedEntries(page, [
    { amount_cents: 8240, description: 'Groceries for the flat', category: 'Groceries', occurred_at: '2026-10-04T18:30', source: 'text', split_with: 'Marc', owed_cents: 8240 },
  ]);
}

async function logText(page: Page, text: string, fr = false): Promise<void> {
  await composer(page, fr).fill(text);
  await composer(page, fr).press('Enter');
}

test('before: home and a split dinner on the confirm sheet', async ({ page }) => {
  test.skip(!BEFORE, 'BEFORE=1 only');
  await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero')).toContainText('1 284.60');
  await snap(page, 'before-01-home');
  await logText(page, 'dinner 92, half for Marc');
  await expect(sheetOf(page).getByText('Parsed by AI')).toBeVisible();
  await snap(page, 'before-02-confirm');
  await sheetOf(page).getByRole('button', { name: 'Edit', exact: true }).click();
  await snap(page, 'before-03-confirm-edit');
});

test('"dinner 92, half for Marc" logs 46, Marc owes 128.40, then Settled clears it', async ({ page }) => {
  test.skip(BEFORE, 'after only');
  const { gemini } = await prepare(page, { withKey: true });
  await sharedAccount(page);
  await page.goto('/');
  // Only the person's share counts: 1 284.60 + 82.40.
  await expect(page.locator('.hero')).toContainText('1 367');
  expect(await marcOwes(page)).toBe('82.40');

  await logText(page, 'dinner 92, half for Marc');
  const sheet = sheetOf(page);
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  expect(gemini.generateBodies.at(-1)?.systemInstruction?.parts?.[0]?.text).toContain('split_with and owed');
  await expect(sheet.locator('.kv .amount')).toHaveText('46.00 CHF');
  await expect(sheet.locator('.split-line')).toHaveText('You 46.00 · Marc owes 46.00');
  await expect(sheet.getByRole('switch', { name: 'Split' })).toHaveAttribute('aria-checked', 'true');
  await snap(page, 'after-02-confirm-split');

  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(sheet.getByLabel('Who owes you?')).toHaveValue('Marc');
  await expect(sheet.getByRole('radio', { name: /Half each/ })).toHaveAttribute('aria-checked', 'true');
  await snap(page, 'after-03-confirm-edit');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();

  const saved = (await listEntries(page, '2026-10-05', '2026-10-05')).find((e) => e.description === 'Dinner');
  expect(saved).toMatchObject({ amount_cents: 4600, split_with: 'Marc', owed_cents: 4600, settled_at: null, category_name: 'Dining' });
  await expect(page.locator('.hero')).toContainText('1 413');
  expect(await marcOwes(page)).toBe('128.40');
  await expect(page.locator('.entries li.fresh')).toContainText('Marc owes 46.00');
  await page.evaluate(() => window.scrollTo(0, 0));
  await snap(page, 'after-01-home');

  // What is owed lives on Bills: one card into /owed.
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Bills' }).click();
  await expect(page.locator('.owed-card')).toHaveText(/Owed to you\s*Marc\s*128\.40/);
  await snap(page, 'after-04-bills-owed');
  await page.locator('.owed-card').click();
  const marc = page.getByRole('region', { name: 'Marc owes you' });
  await expect(marc.locator('.owed-sum')).toHaveText('128.40');
  await expect(marc.locator('.owed-rows li')).toHaveCount(2);
  await expect(marc.locator('.owed-rows li').first()).toContainText('Dinner');
  await expect(marc.locator('.owed-rows li').first()).toContainText('of 92.00');

  await marc.getByRole('button', { name: 'All paid back' }).click();
  await expect(page.getByText('Settled with Marc')).toBeVisible();
  await expect(marc).toHaveCount(0);
  expect(await balances(page)).toEqual([]);
  const after = (await listEntries(page, '2026-10-04', '2026-10-05')).filter((e) => e.split_with === 'Marc');
  expect(after).toHaveLength(2);
  for (const e of after) expect(e.settled_at).toEqual(expect.any(Number));
  // Settling changes nothing in the person's own spending.
  await page.getByRole('button', { name: '← Back' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' }).click();
  await expect(page.locator('.hero')).toContainText('1 413');
  await snap(page, 'after-05-settled');
});

test('Split by hand: a recent name as a chip, and a custom amount owed', async ({ page }) => {
  test.skip(BEFORE, 'after only');
  await prepare(page, { withKey: true });
  await sharedAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero')).toContainText('1 367');

  await logText(page, 'taxi home 30');
  const sheet = sheetOf(page);
  await expect(sheet.locator('.kv .amount')).toHaveText('30.00 CHF');
  await expect(sheet.getByRole('switch', { name: 'Split' })).toHaveAttribute('aria-checked', 'false');
  await snap(page, 'after-06-confirm-split-off');

  // A bill is never split: choosing a repeat puts the whole cost back in the amount.
  await sheet.getByRole('switch', { name: 'Split' }).click();
  await expect(sheet.getByLabel('Amount')).toHaveValue('15.00');
  await sheet.getByRole('button', { name: 'Repeats…' }).click();
  await sheet.getByRole('radio', { name: 'Weekly' }).click();
  await expect(sheet.getByLabel('Amount')).toHaveValue('30.00');
  await expect(sheet.getByRole('switch', { name: 'Split' })).toBeHidden();
  await sheet.getByRole('radio', { name: 'Just once' }).click();
  await expect(sheet.getByRole('switch', { name: 'Split' })).toHaveAttribute('aria-checked', 'false');

  await sheet.getByRole('switch', { name: 'Split' }).click();
  // Half each to start with, and the fields open to say who.
  await expect(sheet.getByLabel('Amount')).toHaveValue('15.00');
  await expect(sheet.getByLabel('Who owes you?')).toHaveValue('');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Say who owes you.');
  await sheet.getByRole('button', { name: 'Marc', exact: true }).click();
  await expect(sheet.getByLabel('Who owes you?')).toHaveValue('Marc');
  await sheet.getByRole('radio', { name: 'Custom' }).click();
  await sheet.getByLabel('Marc owes').fill('10');
  await expect(sheet.getByLabel('Amount')).toHaveValue('20.00');
  await expect(sheet.locator('.split-line')).toHaveText('You 20.00 · Marc owes 10.00');
  await snap(page, 'after-07-split-custom');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  const saved = (await listEntries(page, '2026-10-05', '2026-10-05')).find((e) => e.description.startsWith('Taxi'));
  expect(saved).toMatchObject({ amount_cents: 2000, split_with: 'Marc', owed_cents: 1000 });
  await expect.poll(() => marcOwes(page)).toBe('92.40');

  // Off again: it is all the person's again.
  await page.locator('.entries li', { hasText: 'Taxi' }).first().click();
  const edit = page.getByRole('dialog', { name: 'Edit entry' });
  await expect(edit.locator('.split-line')).toHaveText('You 20.00 · Marc owes 10.00');
  await edit.getByRole('switch', { name: 'Split' }).click();
  await expect(edit.getByLabel('Amount')).toHaveValue('30.00');
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toBeHidden();
  await expect.poll(() => marcOwes(page)).toBe('82.40');
});

test('French: "dîner 92, moitié pour Marc"', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { language: 'fr', settings: { setup_complete: true, budget_cents: 200_000, language: 'fr' } });
  await seedEntries(page, designEntries());
  await page.goto('/');
  await logText(page, 'dîner 92, moitié pour Marc', true);
  const sheet = sheetOf(page, true);
  await expect(sheet.locator('.kv .amount')).toBeVisible();
  if (BEFORE) {
    await snap(page, 'before-08-fr-confirm');
    return;
  }
  await expect(sheet.locator('.split-line')).toHaveText('Vous 46.00 · Marc vous doit 46.00');
  await snap(page, 'after-08-fr-confirm');
  await sheet.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(sheet).toBeHidden();
  await page.goto('/bills');
  await expect(page.locator('.owed-card')).toHaveText(/On vous doit\s*Marc\s*46\.00/);
  await page.locator('.owed-card').click();
  const owed = page.getByRole('region', { name: 'Marc vous doit' });
  await expect(owed.locator('.owed-sum')).toHaveText('46.00');
  await snap(page, 'after-09-fr-owed');
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test('the sidebar opens what is owed; the dashboard stays about spending', async ({ page }) => {
    await prepare(page, { withKey: true });
    await sharedAccount(page);
    await page.goto('/');
    await expect(page.locator('.hero')).toContainText(BEFORE ? '1 284.60' : '1 367');
    if (BEFORE) {
      await snap(page, 'before-10-desktop-dashboard');
      return;
    }
    await expect(page.getByText(/owes you/)).toHaveCount(0);
    await snap(page, 'after-10-desktop-dashboard');
    await page.getByRole('link', { name: 'Owed to you' }).click();
    await expect(page.getByRole('region', { name: 'Marc owes you' })).toBeVisible();
    await snap(page, 'after-11-desktop-owed');
  });
});
