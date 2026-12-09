/**
 * Transactions as a review tool: search across every month (words and amounts), filters kept in
 * the URL, picking entries with Shift-click or the phone's Select, bulk changes with one Undo,
 * "Export these", and a monthly report that prints without the desktop sidebar.
 * Screenshots go to the feature's scratchpad folder (after-NN-*.png) and e2e/__screenshots__.
 */
import { expect, test, type Page } from '@playwright/test';
import type { Entry, NewEntry } from '../src/shared/api';
import { designAccount, prepare, seedEntries, shot } from './support/fixtures';

const OUT = '/private/tmp/claude-502/-Users-saif-Work-tally/8410dcca-dadd-4398-a700-7c44d7d5a404/scratchpad/features/power-transactions';
const DESKTOP = { width: 1440, height: 900 };

async function snap(page: Page, name: string, fullPage = false): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage, animations: 'disabled', caret: 'hide' });
  await shot(page, `power-${name.replace(/^after-\d+-/, '')}`, { fullPage });
}

/** Two more months, so a search has more than the loaded month to find. */
const older: NewEntry[] = [
  { amount_cents: 8840, description: 'Coop weekly shop', category: 'Groceries', occurred_at: '2026-08-22T11:00', source: 'text' },
  { amount_cents: 12400, description: 'Coop big shop', category: 'Groceries', occurred_at: '2026-07-18T17:30', source: 'text' },
  { amount_cents: 450, description: 'Coffee', category: 'Dining', occurred_at: '2026-08-12T08:30', source: 'text' },
  { amount_cents: 5600, description: 'Dinner, Café de Paris', category: 'Dining', occurred_at: '2026-07-09T20:10', source: 'text' },
];

async function account(page: Page): Promise<void> {
  await prepare(page, { withKey: true });
  await designAccount(page);
  await seedEntries(page, older);
}

async function entriesNamed(page: Page, description: string): Promise<Entry[]> {
  const res = await page.request.get(`/api/entries/search?q=${encodeURIComponent(description)}`);
  return ((await res.json()) as { entries: Entry[] }).entries.filter((e) => e.description === description);
}

const rows = (page: Page) => page.locator('.tx-month .entries li');
const count = (page: Page) => page.locator('.tx-count');

test.describe('desktop', () => {
  test.use({ viewport: DESKTOP, isMobile: false, hasTouch: false, deviceScaleFactor: 2 });

  test('search covers every month, and matches amounts', async ({ page }) => {
    await account(page);
    await page.goto('/transactions');
    await expect(rows(page).first()).toBeVisible();
    // Before anything is picked a box shows only under the pointer.
    await rows(page).filter({ hasText: 'Migros lunch' }).hover();
    await snap(page, 'after-01-desktop-transactions');

    const field = page.getByLabel('Search all entries');
    await field.fill('coop');
    await expect(count(page)).toHaveText('5 entries · 570.90');
    await expect(page).toHaveURL(/\?q=coop$/);
    await expect(page.locator('.tx-month-head')).toHaveText([/October 2026\s*238\.50/, /September 2026\s*120\.00/, /August 2026\s*88\.40/, /July 2026\s*124\.00/]);
    await page.mouse.move(0, 0);
    await snap(page, 'after-02-desktop-search-all-months');

    await field.fill('96.40');
    await expect(count(page)).toHaveText('1 entry · 96.40');
    await expect(rows(page)).toHaveText([/Coop weekly shop.*96\.40/]);
    await snap(page, 'after-03-desktop-search-amount');

    await field.fill('>100');
    await expect(rows(page)).toHaveCount(7);
    await field.fill('zzzz');
    await expect(page.getByText('No entries match “zzzz”.')).toBeVisible();
  });

  test('filters live in the URL, and "Export these" is exactly the filtered set', async ({ page }) => {
    await account(page);
    await page.goto('/transactions');
    await expect(rows(page).first()).toBeVisible();
    await page.getByRole('button', { name: 'Filters' }).click();
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    await sheet.getByRole('checkbox', { name: 'Dining' }).click();
    await sheet.getByRole('radio', { name: 'Last 3 months' }).click();
    await sheet.getByLabel('Min').fill('50');
    await expect(count(page)).toHaveText('5 entries · 445.00');
    await expect(sheet.getByRole('button', { name: /Done · 5 entries · 445\.00/ })).toBeVisible();
    await page.waitForTimeout(400);
    await snap(page, 'after-04-desktop-filter-panel');
    await sheet.getByRole('button', { name: /^Done/ }).click();
    await expect(sheet).toBeHidden();

    await expect(page).toHaveURL(/c=[0-9a-f-]{36}&d=3m&min=50/);
    await expect(page.getByRole('button', { name: 'Filters, 3 on' })).toBeVisible();
    await expect(page.locator('.tx-pill')).toHaveText(['Dining', 'Last 3 months', '≥ 50']);
    await expect(rows(page)).toHaveText([/Dinner, Bains des Pâquis/, /Team dinner/, /Dinner, Le Bologne/, /Lunches/, /Coffee card/]);
    await snap(page, 'after-05-desktop-filtered');

    // The URL alone brings the same view back.
    await page.reload();
    await expect(count(page)).toHaveText('5 entries · 445.00');

    const href = await page.getByRole('link', { name: 'Export these' }).getAttribute('href');
    const csv = await (await page.request.get(href!)).text();
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(6);
    // Oldest first, like the full export.
    expect(lines.slice(1).map((l) => l.slice(0, 10))).toEqual(['2026-09-12', '2026-09-22', '2026-09-28', '2026-10-01', '2026-10-03']);
    expect(csv).not.toContain('Coop');

    // A pill drops its filter.
    await page.getByRole('button', { name: 'Remove filter: ≥ 50' }).click();
    await expect(page).not.toHaveURL(/min=/);
    await expect(page.locator('.tx-pill')).toHaveCount(2);
    await page.getByRole('button', { name: 'Clear all' }).click();
    await expect(page.locator('.tx-pill')).toHaveCount(0);
    await expect(page.locator('.tx-month-head').first()).toHaveText(/October 2026\s*1\s284\.60/);
  });

  test('pick with Shift-click, move to a category, undo; mark fixed; delete and undo', async ({ page }) => {
    await account(page);
    await page.goto(`/transactions?q=${encodeURIComponent('coffee <5')}`);
    await expect(count(page)).toHaveText('4 entries · 17.70');
    const coffee = rows(page);
    await coffee.nth(0).getByRole('checkbox').click();
    await coffee.nth(2).click({ modifiers: ['Shift'] });
    await expect(page.locator('.bulkbar')).toBeVisible();
    await expect(page.locator('.bulk-n')).toHaveText('3 selected');
    await expect(page.locator('.bulk-sum')).toHaveText('13.20');
    await expect(page.getByRole('button', { name: 'Select all 4' })).toBeVisible();
    // No side panel opened for the Shift-click.
    await expect(page.getByRole('dialog', { name: 'Edit entry' })).toBeHidden();
    await snap(page, 'after-06-desktop-multiselect');

    await page.getByRole('button', { name: 'Select all 4' }).click();
    await expect(page.locator('.bulk-n')).toHaveText('4 selected');
    await page.locator('.bulk-actions').getByRole('button', { name: 'Category' }).click();
    const move = page.getByRole('dialog', { name: 'Move 4 entries to' });
    await expect(move).toBeVisible();
    await page.waitForTimeout(400);
    await snap(page, 'after-07-desktop-move-to');
    await move.getByRole('button', { name: 'Groceries' }).click();
    await expect(page.locator('.toast')).toContainText('4 entries moved');
    await expect(page.locator('.bulkbar')).toBeHidden();
    await expect(page.locator('.tx-month .entries .c').first()).toHaveText('Groceries');
    await snap(page, 'after-08-desktop-undo-toast');
    expect((await entriesNamed(page, 'Coffee')).map((e) => e.category_name)).toEqual(['Groceries', 'Groceries', 'Groceries', 'Groceries']);

    await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
    await expect.poll(async () => (await entriesNamed(page, 'Coffee')).map((e) => e.category_name)).toEqual(['Dining', 'Dining', 'Dining', 'Dining']);
    await expect(page.locator('.tx-month .entries .c').first()).toHaveText('Dining');

    // Mark two as fixed costs; the bar then offers the way back.
    await coffee.nth(0).getByRole('checkbox').click();
    await coffee.nth(1).getByRole('checkbox').click();
    await page.getByRole('button', { name: 'Mark fixed' }).click();
    await expect(page.locator('.toast')).toContainText('2 entries marked fixed');
    await expect(coffee.nth(0).locator('.c')).toHaveText('Dining · Fixed cost');
    await coffee.nth(0).getByRole('checkbox').click();
    await expect(page.getByRole('button', { name: 'Not fixed' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.bulkbar')).toBeHidden();

    // Delete three, then bring them back.
    await coffee.nth(0).getByRole('checkbox').click();
    await coffee.nth(2).getByRole('checkbox').click({ modifiers: ['Shift'] });
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('.toast')).toContainText('3 entries deleted');
    await expect(count(page)).toHaveText('1 entry · 4.50');
    await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
    await expect(count(page)).toHaveText('4 entries · 17.70');
  });

  test('the monthly report prints without the sidebar', async ({ page }) => {
    await account(page);
    await page.goto('/report?m=2026-09');
    await expect(page.locator('.rp-kicker')).toBeVisible();
    // The whole report, not just its head, before the print view is shot.
    await expect(page.locator('.rp-biggest li').first()).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    // Paper is narrower than the desktop breakpoint: the layout must not swap to the phone shell
    // mid-print (that remounted the report, which then printed blank below its title).
    await page.setViewportSize({ width: 794, height: 1123 });
    await page.waitForTimeout(300);
    await expect(page.locator('.shell')).toHaveCount(1);
    await expect(page.locator('.rp-stats')).toBeVisible();
    await expect(page.locator('.rp-biggest li').first()).toBeVisible();
    await expect(page.locator('aside.sidebar')).toBeHidden();
    const box = await page.locator('.report').boundingBox();
    expect(box!.x).toBeLessThan(40);
    await snap(page, 'after-09-report-print', true);
  });
});

test.describe('phone', () => {
  test('search, filters in a sheet, Select and long-press, bulk delete with Undo', async ({ page }) => {
    await account(page);
    await page.goto('/transactions');
    await expect(page.locator('section.month .entries li').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select' })).toBeVisible();
    await snap(page, 'after-10-phone-ledger');

    await page.getByRole('button', { name: 'Filters' }).click();
    const sheet = page.getByRole('dialog', { name: 'Filters' });
    await sheet.getByRole('checkbox', { name: 'Groceries' }).click();
    await sheet.getByRole('radio', { name: 'This year' }).click();
    await expect(sheet.getByRole('button', { name: /Done · 12 entries/ })).toBeVisible();
    await page.waitForTimeout(400);
    await snap(page, 'after-11-phone-filter-sheet');
    await sheet.getByRole('button', { name: /^Done/ }).click();

    await page.getByLabel('Search all entries').fill('coop');
    await expect(page.locator('.tx-count')).toHaveText('5 entries · 570.90');
    await expect(page.locator('.month-head')).toHaveText([/October 2026 · 238\.50/, /September 2026 · 120\.00/, /August 2026 · 88\.40/, /July 2026 · 124\.00/]);
    await page.getByLabel('Search all entries').blur();
    await snap(page, 'after-12-phone-results');

    // Select mode: taps pick rows, the bar takes the composer's place.
    await page.getByRole('button', { name: 'Select' }).click();
    const list = page.locator('section.month .entries li');
    await list.nth(1).click();
    await list.nth(2).click();
    await expect(page.locator('.bulk-n')).toHaveText('2 selected');
    await expect(page.getByLabel('Describe an expense')).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Edit entry' })).toBeHidden();
    await snap(page, 'after-13-phone-select');

    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('.toast')).toContainText('2 entries deleted');
    await expect(page.locator('.tx-count')).toHaveText('3 entries · 308.80');
    await expect(page.getByRole('button', { name: 'Select' })).toBeVisible();
    await snap(page, 'after-14-phone-deleted-undo');
    await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.tx-count')).toHaveText('5 entries · 570.90');

    // Holding a row starts picking too.
    const row = list.first();
    const box = (await row.boundingBox())!;
    await row.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: box.x + 40, clientY: box.y + 20 });
    await page.waitForTimeout(650);
    await row.dispatchEvent('pointerup', { pointerType: 'touch' });
    await row.dispatchEvent('click');
    await expect(page.locator('.bulk-n')).toHaveText('1 selected');
    await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
  });
});
