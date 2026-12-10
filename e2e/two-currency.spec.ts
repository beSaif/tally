/**
 * Living in two currencies (Sofia: French UI, home CHF, pays in EUR too): bills totals converted
 * to CHF and labelled, every bill by monthly cost, found bills with their currency kept in one tap,
 * the currency editable on entry and bill sheets, and dates that name their month and year.
 * Exchange rates are the real ones (Frankfurter), so converted figures are matched loosely.
 * Screenshots go to the scratchpad (SHOT_PHASE=before|after) and e2e/__screenshots__/fx-*.png.
 */
import { expect, test, type Page } from '@playwright/test';
import type { Bill, Entry, NewBill, NewEntry } from '../src/shared/api';
import { listEntries, prepare, seedEntries, shot, signUp } from './support/fixtures';

const DIR = '/private/tmp/claude-502/-Users-saif-Work-tally/8410dcca-dadd-4398-a700-7c44d7d5a404/scratchpad/features/two-currency';
const PHASE = process.env.SHOT_PHASE ?? 'after';

async function snap(page: Page, name: string, fullPage = false): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.screenshot({ path: `${DIR}/${PHASE}-${name}.png`, fullPage, animations: 'disabled', caret: 'hide' });
}

async function newBill(page: Page, input: Partial<NewBill>): Promise<Bill> {
  const res = await page.request.post('/api/bills', {
    data: { amount_cents: 4_500, description: 'Bill', cadence: 'monthly', first_due: '2026-10-14', mode: 'ask', ...input },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { bill: Bill }).bill;
}

async function billsOf(page: Page): Promise<Bill[]> {
  return ((await (await page.request.get('/api/bills')).json()) as { bills: Bill[] }).bills;
}

const e = (occurred_at: string, amount: number, description: string, category: string, currency = 'CHF'): NewEntry => ({
  amount_cents: Math.round(amount * 100),
  currency,
  description,
  category,
  occurred_at,
  source: 'text',
});

/** Sofia's month: bills in CHF and EUR, a Spotify habit in EUR, a few EUR entries. */
async function sofia(page: Page): Promise<Record<string, Bill>> {
  await signUp(page, { language: 'fr', settings: { setup_complete: true, budget_cents: 400_000, language: 'fr' } });
  await seedEntries(page, [
    ...['2026-07-26', '2026-08-26', '2026-09-26'].map((d) => e(`${d}T08:00`, 10.99, 'Spotify', 'Loisirs', 'EUR')),
    e('2026-10-03T11:00', 38.5, 'Marché de la Croix-Rousse', 'Courses', 'EUR'),
    e('2026-10-04T18:30', 18.4, 'Pharmacie', 'Santé'),
  ]);
  return {
    loyer: await newBill(page, { description: 'Loyer Genève', amount_cents: 145_000, first_due: '2026-10-01', paid_at: '2026-10-01T09:00' }),
    swisscom: await newBill(page, { description: 'Swisscom', amount_cents: 6_500, first_due: '2026-10-05' }),
    edf: await newBill(page, { description: 'EDF', amount_cents: 4_200, currency: 'EUR', first_due: '2026-10-08' }),
    adobe: await newBill(page, { description: 'Adobe', amount_cents: 5_999, currency: 'EUR', first_due: '2026-10-12', mode: 'auto' }),
    taxe: await newBill(page, { description: 'Taxe foncière', amount_cents: 89_000, currency: 'EUR', cadence: 'yearly', first_due: '2026-10-15' }),
    yoga: await newBill(page, { description: 'Yoga', amount_cents: 2_500, cadence: 'weekly', first_due: '2026-10-07' }),
  };
}

const num = (s: string): number => Number(s.replace(/[^\d.]/g, ''));

test('bills in EUR and CHF: totals in CHF, every bill by monthly cost, found kept in one tap', async ({ page }) => {
  await prepare(page, { withKey: true });
  await sofia(page);
  await page.goto('/bills?d=2026-10-15');
  await expect(page.locator('.month-title')).toHaveText('octobre 2026');

  // Totals are in CHF, with the rate used, never EUR and CHF added raw (that was 1 156.99).
  const note = page.locator('.bill-sums + .sum-note');
  await expect(note).toHaveText(/^Totaux en CHF · 1 EUR = 0\.\d+ CHF$/);
  const rate = num((await note.textContent())!.split('=')[1]!);
  const toPay = num((await page.locator('.bill-sums > div').nth(1).locator('.sum').textContent())!);
  // 65 + 100 (yoga) in CHF, 991.99 in EUR.
  expect(toPay).toBeCloseTo(165 + 991.99 * rate, 0);
  expect(toPay).not.toBe(1156.99);
  await expect(page.locator('.bill-sums > div').first().locator('.sum')).toHaveText('1 450.00');
  // Day tags and the day's total show the conversion; the row keeps the amount as paid.
  await expect(page.getByRole('button', { name: /^jeu\. 15 oct\.\s*: ≈ [\d  ]+\.\d\d CHF$/ })).toContainText('≈');
  await expect(page.getByRole('button', { name: /^lun\. 5 oct\.\s*: 65\.00$/ })).toContainText('65');
  await expect(page.locator('.bills-day > .daygrp')).toHaveText(/jeu\. 15 oct\.\s*≈ [\d  ]+\.\d\d CHF/);
  const row = page.locator('.bill-rows li', { hasText: 'Taxe foncière' }).first();
  await expect(row.locator('.a')).toHaveText(/^890\.00 EUR≈ [\d  ]+\.\d\d$/);
  await snap(page, '01-bills-calendar');
  await shot(page, 'fx-bills-calendar');

  // Every bill by what it costs a month in CHF: rent first, the yearly tax over 12, yoga ×52/12.
  const all = page.locator('.all-bills');
  await expect(all.getByRole('heading', { name: /Toutes les factures/ })).toBeVisible();
  const names = all.locator('.all-list li .n');
  await expect(names).toHaveCount(6);
  await expect(names.first()).toHaveText('Loyer Genève');
  await expect(all.locator('.all-list li', { hasText: 'Yoga' }).locator('.a')).toHaveText('108.33');
  await expect(all.locator('.all-list li', { hasText: 'Yoga' }).locator('.c')).toHaveText('Chaque semaine · 25.00');
  await expect(all.locator('.all-list li', { hasText: 'Taxe foncière' }).locator('.c')).toHaveText('Chaque année · 890.00 EUR');
  await expect(all.locator('.all-list li', { hasText: 'Taxe foncière' }).locator('.a')).toHaveText(/^≈ \d+\.\d\d$/);
  const perMonth = num((await all.locator('.all-sums > div').first().locator('.sum').textContent())!);
  const perYear = num((await all.locator('.all-sums > div').nth(1).locator('.sum').textContent())!);
  expect(perMonth).toBeCloseTo(1450 + 65 + 108.33 + (42 + 59.99 + 890 / 12) * rate, 0);
  expect(perYear).toBeCloseTo((1450 + 65) * 12 + 25 * 52 + ((42 + 59.99) * 12 + 890) * rate, 0);
  await expect(all.locator('.all-sums')).toContainText('Par mois');
  await expect(all.locator('.all-sums')).toContainText('Par an');
  // Its rows are in order of cost.
  const monthly = (await all.locator('.all-list li .a').allTextContents()).map(num);
  expect([...monthly].sort((a, b) => b - a)).toEqual(monthly);
  await snap(page, '02-bills-calendar-full', true);
  await all.scrollIntoViewIfNeeded();
  await snap(page, '10-all-bills');

  // Found: the habit is in EUR and says so; Keep makes it a bill in one tap.
  await page.locator('.found-chip').click();
  const found = page.getByRole('dialog', { name: 'On dirait des factures' });
  await expect(found.locator('.found li')).toHaveCount(1);
  await expect(found.locator('.found-top')).toHaveText(/Spotify\s*10\.99 EUR/);
  await snap(page, '03-found');
  await found.getByRole('button', { name: 'Garder' }).click();
  await expect(found).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Spotify ajouté aux factures');
  await expect(page.locator('.found-chip')).toHaveCount(0);
  await expect(page.locator('.all-list li', { hasText: 'Spotify' })).toBeVisible();
  await snap(page, '11-found-kept');
  const spotify = (await billsOf(page)).find((b) => b.description === 'Spotify');
  expect(spotify).toMatchObject({ amount_cents: 1_099, currency: 'EUR', cadence: 'monthly', next_due: '2026-10-26', mode: 'ask', category_name: 'Loisirs' });
  // The toast opens it, to adjust.
  await page.getByRole('status').getByRole('button', { name: 'Modifier', exact: true }).click();
  await expect(page.locator('.bill-title')).toHaveText('Spotify');
});

test('the currency can be changed on a bill and on an entry; dates name their month and year', async ({ page }) => {
  const { gemini } = await prepare(page, { withKey: true });
  const bills = await sofia(page);

  // A yearly bill's next dates read 2026, 2027, 2028 instead of three alike "15 oct.".
  await page.goto(`/bills?id=${bills.taxe!.id}`);
  await expect(page.locator('.bill-title')).toHaveText('Taxe foncière');
  await expect(page.locator('.next-dates .lbl')).toHaveText(['2026', '2027', '2028']);
  await expect(page.locator('.next-dates .mono')).toHaveText(['15 oct.', '15 oct.', '15 oct.']);
  await expect(page.locator('.bill-page .amount-row + .note')).toHaveText(/^Environ \d+\.\d\d CHF par mois$/);
  await snap(page, '04-bill-yearly');

  // A bill saved in CHF that is paid in EUR: the chip next to the amount fixes it.
  await page.getByRole('button', { name: 'Modifier', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Modifier la facture' });
  const chip = sheet.getByLabel('Devise');
  await expect(chip).toHaveValue('EUR');
  // The person's currency and the ones they use come first, then every other one.
  expect((await chip.locator(':scope > option').allTextContents()).slice(0, 2)).toEqual(['CHF', 'EUR']);
  await expect(chip.locator('optgroup')).toHaveAttribute('label', 'Toutes les devises');
  await snap(page, '05-bill-edit');
  await page.keyboard.press('Escape');

  await page.goto(`/bills?id=${bills.swisscom!.id}`);
  await page.getByRole('button', { name: 'Modifier', exact: true }).click();
  await sheet.getByLabel('Devise').selectOption('EUR');
  await sheet.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.bill-page .amount-row .cur')).toContainText('EUR ·');
  expect((await billsOf(page)).find((b) => b.id === bills.swisscom!.id)?.currency).toBe('EUR');

  // An entry the AI read as CHF but paid in EUR: same chip on the edit sheet.
  await page.goto('/transactions');
  await page.locator('.entries li', { hasText: 'Pharmacie' }).first().click();
  const edit = page.getByRole('dialog', { name: 'Modifier la dépense' });
  await expect(edit.getByLabel('Devise')).toHaveValue('CHF');
  await snap(page, '06-entry-edit');
  await edit.getByLabel('Devise').selectOption('EUR');
  await snap(page, '12-entry-edit-eur');
  await edit.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(edit).toBeHidden();
  await expect(page.locator('.entries li', { hasText: 'Pharmacie' }).locator('.a')).toHaveText(/^18\.40 EUR≈ \d+\.\d\d$/);
  const pharmacie = (await listEntries(page, '2026-10-01', '2026-10-31')).find((x: Entry) => x.description === 'Pharmacie');
  expect(pharmacie?.currency).toBe('EUR');
  expect(pharmacie?.home_cents).not.toBe(1_840);

  // A backdated entry: the confirm sheet names the month.
  await page.goto('/');
  gemini.answerNext(
    JSON.stringify({
      transcript: 'oublié : taxi Lyon 32 € le 20 septembre',
      entries: [{ amount: 32, currency: 'CHF', description: 'Taxi Lyon', category: 'Transport', occurred_at: '2026-09-20T12:00', note: null, confidence: 0.9 }],
      reply: null,
    }),
  );
  await page.getByLabel('Décrivez une dépense').fill('oublié : taxi Lyon 32 € le 20 septembre');
  await page.getByLabel('Décrivez une dépense').press('Enter');
  const capture = page.getByRole('dialog', { name: 'Nouvelle dépense' });
  await expect(capture.locator('.kv')).toContainText(/Quand\s*dim\. 20 sept\., 12:00/);
  await snap(page, '07-backdated-confirm');
  // The AI guessed CHF: Modifier, then the chip.
  await capture.getByRole('button', { name: 'Modifier', exact: true }).click();
  await capture.getByLabel('Devise').selectOption('EUR');
  await snap(page, '13-capture-edit-currency');
  await shot(page, 'fx-capture-currency');
  await capture.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(capture).toBeHidden();
  const taxi = (await listEntries(page, '2026-09-01', '2026-09-30')).find((x: Entry) => x.description === 'Taxi Lyon');
  expect(taxi).toMatchObject({ currency: 'EUR', amount_cents: 3_200, occurred_at: '2026-09-20T12:00' });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  test('bills calendar on desktop: totals in CHF beside the calendar, every bill below the day', async ({ page }) => {
    await prepare(page, { withKey: true });
    await sofia(page);
    await page.goto('/bills?d=2026-10-15');
    await expect(page.locator('.month-title')).toHaveText('octobre 2026');
    await expect(page.locator('.bill-sums + .sum-note')).toContainText('Totaux en CHF');
    await expect(page.locator('.bills-day .all-bills .all-list li')).toHaveCount(6);
    await snap(page, '08-desktop-bills');
    await snap(page, '09-desktop-bills-full', true);
    await shot(page, 'fx-desktop-bills', { fullPage: true });
  });
});
