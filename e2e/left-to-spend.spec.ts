/**
 * Left to spend (Marc, a student on 900 a month): Home leads with what is left, the confirm sheet
 * says what is left after this, an overspent week gets a recovery plan, rent gets a nudge to count
 * as fixed, and the desktop forecast stops extrapolating fixed costs. Monday 5 October 2026, a
 * budget of 900 EUR. Screenshots go to the feature's review folder (LTS_PHASE names them
 * before/after) and, for the repo, e2e/__screenshots__/left-*.png.
 */
import { expect, test, type Page } from '@playwright/test';
import type { NewEntry } from '../src/shared/api';
import { listEntries, prepare, seedEntries, shot, signUp } from './support/fixtures';
import type { MockGemini } from './support/mock-gemini';

const OUT = '/private/tmp/claude-502/-Users-saif-Work-tally/8410dcca-dadd-4398-a700-7c44d7d5a404/scratchpad/features/left-to-spend';
const PHASE = process.env.LTS_PHASE ?? 'after';

async function snap(page: Page, name: string, fullPage = false): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(350);
  try {
    await page.screenshot({ path: `${OUT}/${PHASE}-${name}.png`, fullPage, animations: 'disabled', caret: 'hide' });
  } catch {
    /* the review folder is optional (another machine) */
  }
  await shot(page, `left-${name}`, { fullPage });
}

const e = (occurred_at: string, amount: number, description: string, category: string | null, fixed = false): NewEntry => ({
  amount_cents: Math.round(amount * 100),
  description,
  category,
  occurred_at,
  source: 'text',
  ...(fixed ? { fixed: true } : {}),
});

/** Marc's October so far: rent marked fixed, a phone bill, a few days of small spending. */
const OCTOBER: NewEntry[] = [
  e('2026-10-01T08:00', 450, 'Rent', 'Home', true),
  e('2026-10-01T08:05', 25, 'Phone', 'Bills'),
  e('2026-10-01T12:30', 9.8, 'Lunch', 'Dining'),
  e('2026-10-02T18:10', 32.4, 'Groceries', 'Groceries'),
  e('2026-10-03T21:00', 18, 'Pizza', 'Dining'),
  e('2026-10-04T16:00', 6.5, 'Bus pass top-up', 'Transport'),
  e('2026-10-05T12:40', 8.9, 'Sandwich', 'Dining'),
  e('2026-10-05T17:20', 12.4, 'Groceries', 'Groceries'),
];

const NIGHT_OUT: NewEntry[] = [e('2026-10-05T19:00', 35, 'Concert ticket', 'Fun'), e('2026-10-05T23:30', 68, 'Birthday dinner + drinks', 'Dining')];

async function marc(page: Page, extra: NewEntry[] = [], entries: NewEntry[] = OCTOBER): Promise<MockGemini> {
  const { gemini } = await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true, budget_cents: 90_000, currency: 'EUR' } });
  await seedEntries(page, [...entries, ...extra]);
  return gemini;
}

const composer = (page: Page) => page.getByLabel('Describe an expense');
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'New expense' });

/**
 * Types a line; the model reads it as one euro expense, now. "tonight" makes it more than "thing +
 * amount", so it goes to the (mocked) AI instead of being read on the device (lib/quickparse.ts).
 */
async function logText(page: Page, gemini: MockGemini, text: string, parsed: { amount: number; description: string; category: string }): Promise<void> {
  gemini.answerNext(
    JSON.stringify({
      transcript: text,
      entries: [{ ...parsed, currency: 'EUR', occurred_at: '2026-10-05T20:14', note: null, confidence: 0.9 }],
      reply: null,
    }),
  );
  await composer(page).fill(`${text} tonight`);
  await composer(page).press('Enter');
  await expect(sheetOf(page).getByText('Parsed by AI')).toBeVisible();
}

const hero = (page: Page) => page.locator('.hero');

test('home on track: what is left this week leads, the month is the line under it, with a pace marker', async ({ page }) => {
  await marc(page);
  await page.goto('/');
  await expect(page.locator('.bottle')).toHaveCount(5);
  // 900 − 475 fixed = 425 for day-to-day; 1–4 Oct spent 66.70, so 358.30 is left for the 27 days
  // from today: this week's 7 days get 92.89, and 21.30 is spent today. 71.59 / 7 ≈ 10 a day.
  await expect(hero(page).locator('h1')).toHaveText('Left this week');
  await expect(hero(page).locator('.hero-num')).toHaveText('71.59');
  await expect(hero(page).locator('.hero-sub')).toHaveText('≈ 10 a day · 7 days to go');
  await expect(hero(page).locator('.meta-row')).toHaveText(/563 of 900 spent this month\s*26 days left/);
  // By tonight: the 475 of fixed costs plus 5 days of 425/31 = 543.55, under the bar's 563.
  await expect(hero(page).locator('.pace-mark')).toHaveAttribute('title', 'Where spending should be by tonight: 543.55');
  await expect(hero(page).locator('.pace-mark')).toHaveAttribute('style', /left: 60\.39/);
  await expect(hero(page).locator('.track-key')).toHaveText(/Fixed 475\.00\s*Day-to-day 88\.00\s*Pace today/);
  // On track: no recovery card, and the bottles no longer repeat the hero's figure.
  await expect(page.locator('.plan-card')).toHaveCount(0);
  await expect(page.locator('.bottles-head')).toHaveText('This month, week by week');
  await snap(page, '01-home-on-track');
});

test('confirm sheet: what is left after this one, in the accent when it goes over', async ({ page }) => {
  const gemini = await marc(page);
  await page.goto('/');
  await expect(page.locator('.bottle')).toHaveCount(5);
  await logText(page, gemini, 'Coffee 4.50', { amount: 4.5, description: 'Coffee', category: 'Dining' });
  const after = sheetOf(page).locator('.after-row');
  await expect(after).toHaveText(/After this\s*67 left this week/);
  await expect(after).not.toHaveClass(/over/);
  // A coffee is no fixed cost: nothing asked.
  await expect(sheetOf(page).locator('.fixed-nudge')).toHaveCount(0);
  await snap(page, '02-confirm-after-this');
  // Editing the amount moves the line with it.
  await sheetOf(page).getByRole('button', { name: 'Edit', exact: true }).click();
  await sheetOf(page).getByLabel('Amount').fill('70');
  await expect(after).toHaveText(/After this\s*1 left this week/);
  await page.keyboard.press('Escape');
  await expect(sheetOf(page)).toBeHidden();

  await logText(page, gemini, 'Concert 120', { amount: 120, description: 'Concert', category: 'Fun' });
  // 71.59 − 120: 48.41 over, rounded up.
  await expect(after).toHaveText(/After this\s*49 over this week/);
  await expect(after).toHaveClass(/over/);
  await snap(page, '03-confirm-pushes-over');
});

test('week over: a recovery plan on Home and in the sheet, with no double negative', async ({ page }) => {
  await marc(page, NIGHT_OUT);
  await page.goto('/');
  await expect(page.locator('.bottle')).toHaveCount(5);
  await expect(hero(page).locator('h1')).toHaveText('Over this week');
  await expect(hero(page).locator('h1')).toHaveClass(/acc/);
  await expect(hero(page).locator('.hero-num')).toHaveText('31.41');
  // 358.30 − 124.30 = 234 for the 20 days from the 12th: 81.90 a full week; 92.89 without the 31.41.
  const card = page.locator('.plan-card');
  await expect(card).toHaveText('Over by 32 this week. Next weeks: 81 a week (not 92) to finish the month on budget.');
  await snap(page, '04-home-week-over');

  await card.click();
  const sheet = page.getByRole('dialog', { name: 'This week' });
  await expect(sheet.locator('.calc li').last()).toHaveText(/Over this week\s*31\.41/);
  await expect(sheet.locator('.calc-plan')).toHaveText(/Over by 32 this week\. Next weeks: 81 a week \(not 92\) to finish the month on budget\.\s*About 11 a day\./);
  await expect(sheet.getByText('Spend less this week and next week gets more.', { exact: false })).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: 'Change the budget →' })).toBeVisible();
  await snap(page, '05-sheet-week-over');
});

test('rent: asked once to count it as fixed; one tap does, and the week stays fair', async ({ page }) => {
  const gemini = await marc(page, [], OCTOBER.filter((x) => x.description !== 'Rent'));
  await page.goto('/');
  await expect(page.locator('.bottle')).toHaveCount(5);
  await logText(page, gemini, 'Rent 450', { amount: 450, description: 'Rent', category: 'Home' });
  const sheet = sheetOf(page);
  const nudge = sheet.locator('.fixed-nudge');
  await expect(nudge).toContainText('Is this rent or another fixed cost? Count it as fixed so your weeks stay fair.');
  // Counted as day-to-day, the rent would sink this week.
  await expect(sheet.locator('.after-row')).toHaveText(/After this\s*262 over this week/);
  await snap(page, '06-confirm-rent');

  await nudge.getByRole('button', { name: 'Count as fixed' }).click();
  await expect(nudge).toHaveText(/Counted as a fixed cost, shared by every week\.\s*Undo/);
  // As a fixed cost it comes off the month first: this week's share shrinks by its part only.
  await expect(sheet.locator('.after-row')).toHaveText(/After this\s*71 left this week/);
  await expect(sheet.locator('.after-row')).not.toHaveClass(/over/);
  await snap(page, '07-confirm-rent-fixed');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  const saved = (await listEntries(page, '2026-10-01', '2026-10-31')).find((x) => x.description === 'Rent');
  expect(saved?.fixed).toBe(true);
  await expect(hero(page).locator('.hero-num')).toHaveText('71.59');

  // Asked once: a laptop repair at 30% of the budget is not asked about again.
  await logText(page, gemini, 'Laptop repair 280', { amount: 280, description: 'Laptop repair', category: 'Shopping' });
  await expect(sheet.locator('.after-row')).toBeVisible();
  await expect(sheet.locator('.fixed-nudge')).toHaveCount(0);
});

test('a first big entry is asked about too, and "Not fixed" puts it away', async ({ page }) => {
  const gemini = await marc(page);
  await page.goto('/');
  await expect(page.locator('.bottle')).toHaveCount(5);
  await logText(page, gemini, 'Laptop repair 280', { amount: 280, description: 'Laptop repair', category: 'Shopping' });
  const nudge = sheetOf(page).locator('.fixed-nudge');
  await expect(nudge).toBeVisible();
  await nudge.getByRole('button', { name: 'Not fixed' }).click();
  await expect(nudge).toHaveCount(0);
  await expect(sheetOf(page).locator('.after-row')).toHaveText(/After this\s*209 over this week/);
});

test('French: what is left leads, and the plan reads in French', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { language: 'fr', settings: { setup_complete: true, budget_cents: 90_000, currency: 'EUR', language: 'fr' } });
  // The same month, in the French account's categories.
  const fr: Record<string, string> = { Home: 'Maison', Bills: 'Factures', Dining: 'Restaurants', Groceries: 'Courses', Fun: 'Loisirs' };
  await seedEntries(page, [...OCTOBER, ...NIGHT_OUT].map((x) => ({ ...x, category: x.category ? (fr[x.category] ?? x.category) : null })));
  await page.goto('/');
  await expect(page.locator('.bottle')).toHaveCount(5);
  await expect(hero(page).locator('h1')).toHaveText('Dépassé cette semaine');
  await expect(hero(page).locator('.meta-row')).toHaveText(/666 dépensés sur 900 ce mois-ci\s*26 jours restants/);
  await expect(page.locator('.plan-card')).toHaveText('32 de trop cette semaine. Semaines suivantes : 81 par semaine (au lieu de 92) pour finir le mois dans le budget.');
  await snap(page, '08-home-week-over-fr');
});

test('bills cannot sync (offline): the month total leads rather than an empty figure', async ({ page }) => {
  await marc(page);
  await page.route('**/api/bills/sync', (route) => route.abort());
  await page.goto('/');
  await expect(hero(page).locator('h1')).toHaveText('Spent this month');
  await expect(hero(page).locator('.hero-wait')).toHaveCount(0);
  await expect(page.locator('.bottle')).toHaveCount(0);
});

test('counted as fixed, then edited so it no longer says rent: the answer and its Undo stay', async ({ page }) => {
  const gemini = await marc(page, [], OCTOBER.filter((x) => x.description !== 'Rent'));
  await page.goto('/');
  await expect(page.locator('.bottle')).toHaveCount(5);
  await logText(page, gemini, 'Rent 450', { amount: 450, description: 'Rent', category: 'Home' });
  const sheet = sheetOf(page);
  await sheet.locator('.fixed-nudge').getByRole('button', { name: 'Count as fixed' }).click();
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await sheet.getByLabel('Amount').fill('45');
  await sheet.getByLabel('What').fill('Flat share');
  await expect(sheet.locator('.fixed-nudge')).toHaveText(/Counted as a fixed cost, shared by every week\.\s*Undo/);
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });
  test('dashboard: the forecast adds rent once instead of extrapolating it', async ({ page }) => {
    await marc(page);
    await page.goto('/');
    await expect(page.locator('.dash-week .bottle')).toHaveCount(5);
    await expect(page.getByRole('img', { name: /Running total for/ })).toBeVisible();
    await expect(page.locator('.dash-hero .hero h1')).toHaveText('Left this week');
    // 88 of day-to-day spending in 5 days: 17.60 a day, 545.60 by the 31st, plus the 475 of fixed
    // costs once (before: 563 / 5 × 31 = 3 490.60).
    const stats = page.locator('.card-head .dash-stats');
    await expect(stats).toContainText('17.60 a day');
    await expect(stats).toContainText(/On course for 1\s020\.60/);
    await snap(page, '09-desktop-dashboard');
  });

  test('dashboard: an overspent week shows the plan under the hero', async ({ page }) => {
    await marc(page, NIGHT_OUT);
    await page.goto('/');
    await expect(page.locator('.dash-week .bottle')).toHaveCount(5);
    await expect(page.locator('.dash-hero .plan-card')).toHaveText(/Over by 32 this week\./);
    await snap(page, '10-desktop-week-over');
  });
});
