/**
 * Receipt items end to end: a receipt's lines are read, checked against the total, fixed and
 * stored; an old entry gets them from a photo; old notes are converted; and the month's list is
 * made from them and ticks itself off.
 */
import { expect, test, type Page } from '@playwright/test';
import type { EntryItem, NewEntry } from '../src/shared/api';
import { designAccount, listEntries, prepare, receiptPicture, seedEntries, shot, signUp } from './support/fixtures';

const line = (name: string, product: string, quantity: number, price: number | null, fresh = false, unit = 'pcs') => ({ name, product, quantity, unit, price, fresh });
const RECEIPT = [line('M-Drink Milch 1L', 'Milk', 2, 3.4, true), line('Freiland Eier 10', 'Eggs', 1, 4.95, true), line('Basmati 1kg', 'Rice', 1, 2.8), line('Bananen', 'Bananas', 1.2, 3.1, true, 'kg'), line('Joghurt 4x', 'Yoghurt', 1, 2.1, true)];
const answer = (items: unknown[], amount = 16.85) =>
  JSON.stringify({ transcript: '', entries: [{ amount, currency: 'CHF', description: 'Migros', category: 'Groceries', occurred_at: '2026-10-05T18:30', note: null, confidence: 0.95, items }], reply: null });
const item = (product: string, quantity: number, amount_cents: number | null, fresh = false): EntryItem => ({ name: product, product, quantity, unit: 'pcs', amount_cents, fresh });
const past = (day: string, items: EntryItem[]): NewEntry => ({ amount_cents: items.reduce((n, i) => n + (i.amount_cents ?? 0), 0), description: 'Coop', category: 'Groceries', occurred_at: `${day}T11:00`, source: 'photo', items });
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

test('a receipt keeps its lines: checked, fixed, saved, edited and searched', async ({ page }) => {
  const { gemini } = await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  // One line misread (2.10 for 2.60): the sheet says the lines do not add up.
  gemini.answerNext(answer(RECEIPT));
  await page.locator('input[type=file]').first().setInputFiles(await receiptPicture(page));
  const sheet = page.getByRole('dialog', { name: 'New expense' });
  await expect(sheet.getByText('5 items')).toBeVisible();
  await expect(sheet.getByText('Items come to 16.35, 0.50 less than the total.')).toBeVisible();
  await expect(sheet.getByText('M-Drink Milch 1L')).toBeVisible();
  await shot(page, '40-receipt-gap');
  await sheet.getByRole('button', { name: 'Edit items' }).click();
  await shot(page, '41-receipt-edit');
  await sheet.getByLabel('Price', { exact: true }).nth(4).fill('2.60');
  await expect(sheet.getByText('Adds up to the total.')).toBeVisible();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await noSideScroll(page);
  await shot(page, '42-receipt-match');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.toast')).toContainText('Migros 16.85 logged');
  await expect(page.locator('.home-latest')).toContainText('5 items');

  const saved = (await listEntries(page, '2026-10-05', '2026-10-05')).find((e) => e.description === 'Migros')!;
  expect(saved.amount_cents).toBe(1685);
  expect(saved.items!.map((i) => [i.product, i.quantity, i.unit, i.amount_cents])).toEqual([['Milk', 2, 'pcs', 340], ['Eggs', 1, 'pcs', 495], ['Rice', 1, 'pcs', 280], ['Bananas', 1.2, 'kg', 310], ['Yoghurt', 1, 'pcs', 260]]);

  // Edit it again, then delete it and take that back: the lines come back too.
  const row = page.locator(`[data-entry="${saved.id}"]`);
  await row.click();
  const edit = page.getByRole('dialog', { name: 'Edit entry' });
  await edit.getByRole('button', { name: 'Edit items' }).click();
  await edit.getByRole('button', { name: 'Remove Rice' }).click();
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toBeHidden();
  await expect(row).toContainText('4 items');
  await row.click();
  await edit.getByRole('button', { name: 'Delete entry' }).click();
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect.poll(async () => (await listEntries(page, '2026-10-05', '2026-10-05')).find((e) => e.description === 'Migros')?.items?.length).toBe(4);

  // The next receipt is told the names already in use.
  gemini.answerNext(answer([line('M-DRINK MILCH 1L', 'Whole milk', 1, 1.7)], 1.7));
  await page.locator('input[type=file]').first().setInputFiles(await receiptPicture(page));
  await expect(sheet.locator('.items-list .n')).toHaveText('Milk');
  expect(JSON.stringify(gemini.generateBodies.at(-1))).toContain('use exactly that product name: Bananas, Eggs, Milk');
});

test('an entry already logged gets its lines from a photo; its amount stays', async ({ page }) => {
  const { gemini } = await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true } });
  const [e] = await seedEntries(page, [{ amount_cents: 1685, description: 'Migros', category: 'Groceries', occurred_at: '2026-10-05T12:00', source: 'text' }]);
  await page.goto('/');
  await page.locator(`[data-entry="${e!.id}"]`).click();
  const edit = page.getByRole('dialog', { name: 'Edit entry' });
  gemini.failNext(429);
  await edit.locator('input[type=file]').setInputFiles(await receiptPicture(page));
  await expect(edit.getByRole('alert')).toBeVisible();
  gemini.answerNext(answer(RECEIPT, 99));
  await edit.locator('input[type=file]').setInputFiles(await receiptPicture(page));
  await expect(edit.getByText('5 items')).toBeVisible();
  await edit.getByRole('button', { name: 'Save' }).click();
  await expect(edit).toBeHidden();
  const [now] = await listEntries(page, '2026-10-05', '2026-10-05');
  expect(now).toMatchObject({ amount_cents: 1685 });
  expect(now!.items).toHaveLength(5);
});

test('old notes become items, checked first; the note stays', async ({ page }) => {
  const { gemini } = await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true } });
  const old = (day: string, note: string): NewEntry => ({ amount_cents: 9640, description: `Coop ${day}`, category: 'Groceries', occurred_at: `2026-09-${day}T11:00`, note, source: 'photo' });
  await seedEntries(page, [old('20', 'Milk 2 x 1.70, bread, eggs'), old('12', 'Rice, pasta, oli…'), old('05', 'for the party')]);
  await page.goto('/groceries');
  await page.getByRole('link', { name: /3 old receipts/ }).click();
  await expect(page).toHaveURL(/settings\/receipts/);
  await expect(page.getByText('3 receipts to convert')).toBeVisible();
  // Newest first. The bread's price is not in the note: it must not survive.
  gemini.answerNext(
    JSON.stringify({ receipts: [{ id: '1', items: [line('Milk', 'Milk', 2, 3.4, true), line('bread', 'Bread', 1, 4.2, true), line('eggs', 'Eggs', 1, null, true)] }, { id: '2', items: [line('Rice', 'Rice', 1, null), line('pasta', 'Pasta', 1, null)] }, { id: '3', items: [] }] }),
  );
  await page.getByRole('button', { name: 'Read the notes' }).click();
  await expect(page.getByText('2 × Milk 3.40, Bread, Eggs')).toBeVisible();
  await expect(page.getByText('This note was cut off')).toHaveCount(1);
  await expect(page.getByText('1 note names no items.')).toBeVisible();
  expect((await listEntries(page, '2026-09-01', '2026-09-30')).every((e) => !e.items?.length)).toBe(true);
  await noSideScroll(page);
  await shot(page, '43-convert', { fullPage: true });
  await page.getByRole('button', { name: 'Save 2 receipts' }).click();
  await expect(page.locator('.toast')).toContainText('2 receipts converted');
  await expect(page.getByText('Nothing left to convert.')).toBeVisible();
  const after = await listEntries(page, '2026-09-01', '2026-09-30');
  expect(after.map((e) => [e.note, e.amount_cents, e.items!.length])).toEqual([['Milk 2 x 1.70, bread, eggs', 9640, 3], ['Rice, pasta, oli…', 9640, 2], ['for the party', 9640, 0]]);
});

test('the month is planned from what is usually bought and ticks itself off', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true } });
  await seedEntries(page, [
    past('2026-08-04', [item('Milk', 7, 1190, true), item('Rice', 2, 560), item('Vollmilch', 1, 170, true)]),
    past('2026-09-04', [item('Milk', 9, 1620, true), item('Rice', 2, 600), item('Lamp', 1, 4000)]),
  ]);
  await page.goto('/');
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('link', { name: 'Groceries' }).click();
  await expect(page.getByText('October 2026')).toBeVisible();
  await expect(page.getByText('Monthly average from Aug, Sept, at the last price you paid.').or(page.getByText('Monthly average from Aug, Sep, at the last price you paid.'))).toBeVisible();
  await shot(page, '44-plan-suggestions', { fullPage: true });
  await page.getByRole('button', { name: 'Add all 2' }).click();
  // 8 × 1.80 + 2 × 3.00
  await expect(page.locator('.gro-total .big')).toHaveText('20.40');
  await page.getByLabel('Add something to buy').fill('Olive oil');
  await page.getByLabel('Add something to buy').press('Enter');
  await expect(page.getByText('1 without a price, not counted.')).toBeVisible();
  await page.getByRole('button', { name: /Olive oil/ }).last().click();
  const sheet = page.getByRole('dialog', { name: 'On the list' });
  await sheet.getByLabel('Price of one').fill('9.60');
  await shot(page, '45-plan-edit');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.gro-total .big')).toHaveText('30.00');

  await seedEntries(page, [past('2026-10-05', [item('Milk', 3, 540, true), item('Rice', 2, 600)])]);
  await page.reload();
  await expect(page.getByRole('checkbox', { name: 'Bought: Rice' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText(/3 of 8 bought/)).toBeVisible();
  await page.getByRole('checkbox', { name: 'Bought: Olive oil' }).click();
  await expect(page.getByText('2 of 3 bought · 9.00 still to buy')).toBeVisible();
  await noSideScroll(page);
  await shot(page, '46-plan', { fullPage: true });
  await page.getByRole('checkbox', { name: 'Bought: Olive oil' }).click();
  await expect(page.getByText(/1 of 3 bought/)).toBeVisible();

  // Removed and taken back.
  await page.getByRole('button', { name: /Olive oil/ }).last().click();
  await sheet.getByRole('button', { name: 'Remove from the list' }).click();
  await expect(page.getByText(/1 of 2 bought/)).toBeVisible();
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.gro-total .big')).toHaveText('30.00');

  // Two names for milk become one.
  await page.getByRole('button', { name: 'Merge products' }).click();
  const products = page.getByRole('dialog', { name: 'Products' });
  await products.getByRole('button', { name: 'Vollmilch' }).click();
  await products.getByLabel('Name').fill('milk');
  await products.getByRole('button', { name: 'Merge into Milk' }).click();
  await expect(products.getByRole('button', { name: 'Vollmilch' })).toHaveCount(0);
  await products.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Next month' }).click();
  await expect(page.getByText('November 2026')).toBeVisible();
  await expect(page.getByText('Nothing on this list yet.')).toBeVisible();
});

test('the same screens in French, in the dark, and on a desktop', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { language: 'fr', settings: { setup_complete: true, language: 'fr' } });
  await seedEntries(page, [past('2026-09-04', [item('Lait', 8, 1360, true), item('Riz', 2, 560)])]);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/groceries');
  await page.getByRole('button', { name: 'Ajouter les 2' }).click();
  await expect(page.getByText('À acheter chaque semaine')).toBeVisible();
  await noSideScroll(page);
  await shot(page, '47-plan-fr-dark', { fullPage: true });
  await page.setViewportSize({ width: 1280, height: 860 });
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Courses' })).toBeVisible();
  await shot(page, '48-plan-desktop');
});
