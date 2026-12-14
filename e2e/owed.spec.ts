/**
 * Owed to you (/owed): who owes what, person by person; one row ticked off as paid back (with
 * undo), a whole person at once, and "Still owed" to take a payment back. Real API. Screenshots go
 * to the feature's folder.
 */
import { expect, test, type Page } from '@playwright/test';
import type { SharedOverview } from '../src/shared/api';
import { designAccount, prepare, seedEntries } from './support/fixtures';

const OUT = 'test-results/features/owed';

async function snap(page: Page, name: string): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(350);
  await page.screenshot({ path: `${OUT}/${name}.png`, animations: 'disabled', caret: 'hide' });
}

async function overview(page: Page): Promise<SharedOverview> {
  return (await (await page.request.get('/api/shared')).json()) as SharedOverview;
}

async function owedAccount(page: Page): Promise<void> {
  await designAccount(page);
  await seedEntries(page, [
    { amount_cents: 8240, description: 'Groceries for the flat', category: 'Groceries', occurred_at: '2026-10-04T18:30', source: 'text', split_with: 'Marc', owed_cents: 8240 },
    { amount_cents: 4600, description: 'Dinner at Bottega', category: 'Dining', occurred_at: '2026-10-03T20:30', source: 'text', split_with: 'Marc', owed_cents: 4600 },
    { amount_cents: 0, description: 'Lent for concert tickets', occurred_at: '2026-10-02T12:00', source: 'text', split_with: 'Léa', owed_cents: 6000 },
  ]);
}

test('see who owes what, tick one off, undo, settle a person, take it back', async ({ page }) => {
  await prepare(page, { withKey: true });
  await owedAccount(page);
  // One card on Bills: the total and who.
  await page.goto('/bills');
  const card = page.locator('.owed-card');
  await expect(card).toHaveText(/Owed to you\s*Marc, Léa\s*188\.40/);
  await snap(page, '00-bills-card');
  await card.click();
  await expect(page).toHaveURL(/\/owed$/);

  const head = page.locator('.owed-head');
  await expect(head.locator('.owed-total')).toHaveText(/188\.40\s*CHF/);
  await expect(head.getByText('From 2 people')).toBeVisible();
  const marc = page.getByRole('region', { name: 'Marc owes you' });
  const lea = page.getByRole('region', { name: 'Léa owes you' });
  await expect(marc.locator('.owed-sum')).toHaveText('128.40');
  await expect(lea.locator('.owed-sum')).toHaveText('60.00');
  await snap(page, '01-owed');

  // One row ticked off: it moves to "Paid back"; undo brings it back.
  await marc.getByRole('checkbox', { name: 'Mark Dinner at Bottega paid back' }).click();
  await expect(marc.locator('.owed-sum')).toHaveText('82.40');
  await expect(page.locator('.owed-row.paid')).toContainText('Dinner at Bottega');
  await expect(page.getByText('Dinner at Bottega marked paid back')).toBeVisible();
  await snap(page, '02-one-paid');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(marc.locator('.owed-sum')).toHaveText('128.40');
  await expect(page.locator('.owed-row.paid')).toHaveCount(0);

  // A whole person at once.
  await lea.getByRole('button', { name: 'All paid back' }).click();
  await expect(lea).toHaveCount(0);
  await expect(head.locator('.owed-total')).toHaveText(/128\.40\s*CHF/);
  await expect(page.locator('.owed-row.paid')).toContainText('Lent for concert tickets');
  expect((await overview(page)).settled.map((e) => e.description)).toEqual(['Lent for concert tickets']);

  // Marked paid by mistake: still owed.
  await page.locator('.owed-row.paid').getByRole('button', { name: 'Still owed' }).click();
  await expect(lea.locator('.owed-sum')).toHaveText('60.00');
  expect((await overview(page)).settled).toEqual([]);

  // Everything paid back: the empty state, and the history.
  await marc.getByRole('button', { name: 'All paid back' }).click();
  await page.getByRole('region', { name: 'Léa owes you' }).getByRole('button', { name: 'All paid back' }).click();
  await expect(page.getByText('Nobody owes you anything.')).toBeVisible();
  await expect(page.locator('.owed-row.paid')).toHaveCount(3);
  await page.waitForTimeout(5500);
  await snap(page, '03-all-paid');
});

test('Home stays about logging: what is owed is on Bills and in the menu, and the card goes once nobody owes', async ({ page }) => {
  await prepare(page, { withKey: true });
  await owedAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero')).toBeVisible();
  await expect(page.getByText(/owes you/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'Owed to you' }).click();
  await expect(page).toHaveURL(/\/owed$/);
  await page.getByRole('region', { name: 'Marc owes you' }).getByRole('button', { name: 'All paid back' }).click();
  await page.getByRole('region', { name: 'Léa owes you' }).getByRole('button', { name: 'All paid back' }).click();
  await expect(page.getByText('Nobody owes you anything.')).toBeVisible();
  await page.goto('/bills');
  await expect(page.locator('.bill-sums')).toBeVisible();
  await expect(page.locator('.owed-card')).toHaveCount(0);
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test('Owed to you is in the sidebar', async ({ page }) => {
    await prepare(page, { withKey: true });
    await owedAccount(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Owed to you' }).click();
    await expect(page).toHaveURL(/\/owed$/);
    await expect(page.getByRole('region', { name: 'Marc owes you' })).toBeVisible();
    await snap(page, '05-desktop');
  });
});
