/**
 * The weekly review (/review): Home's card into it, last week against its allowance, the biggest
 * changes against the four weeks before, sorting entries in one tap, a habit that looks like a
 * bill, this week's allowance and bills, the AI summary, "Done", stepping back, the desktop
 * sidebar and French. The clock is Monday 5 October 2026, 20:14: last week is Mon 28 Sep – Sun 4 Oct.
 * Screenshots: the walkthrough set in e2e/__screenshots__/weekly-review (or $REVIEW_SHOTS), and e2e/__screenshots__/review-*.png.
 */
import { expect, test, type Page } from '@playwright/test';
import type { NewEntry } from '../src/shared/api';
import { designAccount, listEntries, prepare, seedEntries, shot } from './support/fixtures';
import { MockGemini } from './support/mock-gemini';

/** Where the feature's walkthrough screenshots go: git-ignored by default, or REVIEW_SHOTS. */
const OUT = process.env.REVIEW_SHOTS ?? 'e2e/__screenshots__/weekly-review';
const DESKTOP = { width: 1440, height: 900 };

async function snap(page: Page, name: string, fullPage = false): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage, animations: 'disabled', caret: 'hide' });
}

const e = (occurred_at: string, amount: number, description: string, category: string | null): NewEntry => ({
  amount_cents: Math.round(amount * 100),
  description,
  category,
  occurred_at,
  note: null,
  source: 'text',
});

/** The design's account, plus last week's loose ends: an uncategorised entry, a shop filed in the wrong place, a new monthly habit, a bill due this week. */
async function reviewAccount(page: Page): Promise<void> {
  await designAccount(page);
  await seedEntries(page, [
    e('2026-10-02T17:50', 23.4, 'Pharmacy', null),
    e('2026-09-30T18:30', 41.2, 'Coop weekly shop', 'Dining'),
    e('2026-07-30T08:00', 12.95, 'Spotify', 'Fun'),
    e('2026-08-30T08:00', 12.95, 'Spotify', 'Fun'),
    e('2026-09-30T08:00', 12.95, 'Spotify', 'Fun'),
  ]);
  const res = await page.request.post('/api/bills', {
    data: { amount_cents: 4_500, description: 'Swisscom mobile', cadence: 'monthly', first_due: '2026-10-08', mode: 'ask' },
  });
  expect(res.status()).toBe(201);
}

test('Home offers last week; the review sorts entries in a tap, and Done puts the card away', async ({ page }) => {
  await prepare(page, { withKey: true });
  await reviewAccount(page);
  await page.goto('/');
  const card = page.locator('.review-card');
  await expect(card).toContainText('Your week · 28 Sept – 4 Oct');
  await expect(card).toContainText('1 436.25 spent · a 2-minute look back');
  await snap(page, 'after-01-home-card');
  await card.getByRole('button', { name: /Your week/ }).click();

  await expect(page).toHaveURL(/\/review$/);
  await expect(page.locator('.rp-title')).toHaveText('28 Sept – 4 Oct');
  await expect(page.getByRole('button', { name: 'Next week' })).toBeDisabled();
  // The whole week, across the end of September; day-to-day against what the two months gave it.
  await expect(page.locator('.rp-total .ov-num')).toHaveText('1 436.25');
  await expect(page.locator('.rp-total')).toContainText('Day-to-day 1 196.25 of the 1 212.60 allowance');
  await expect(page.locator('.rp-total')).toContainText('16.35 left unspent');
  // Biggest changes against the four weeks before (only weeks with entries count).
  const changes = page.locator('.rv-changes li');
  await expect(changes).toHaveCount(3);
  await expect(changes.first()).toContainText('Dining');
  await expect(changes.first()).toContainText('+382.80');
  await expect(changes.first()).toContainText('419.30 this week · avg 36.50');
  await expect(page.locator('.rp-biggest li')).toHaveCount(3);
  await expect(page.locator('.rp-biggest li').first()).toContainText('Coop big shop');
  // To sort: the uncategorised entry, and a shop usually filed under Groceries.
  const coop = page.locator('.rv-sort-row', { hasText: 'Coop weekly shop' });
  const pharmacy = page.locator('.rv-sort-row', { hasText: 'Pharmacy' });
  await expect(page.locator('.rv-sort-row')).toHaveCount(2);
  await expect(coop).toContainText('Dining · Usually Groceries');
  await expect(coop.locator('.pill').first()).toHaveText('Groceries');
  await expect(pharmacy).toContainText('Filed under Other');
  // A habit paid last week that looks like a bill; this week's allowance and bill.
  await expect(page.locator('.rv-habits')).toContainText('Spotify');
  await expect(page.locator('.rv-week')).toContainText(/Left to spend\s*151\.14/);
  await expect(page.locator('.rv-week')).toContainText(/Swisscom mobile\s*Thu 8 Oct\s*45\.00/);
  await snap(page, 'after-02-review');
  await snap(page, 'after-03-review-full', true);
  await shot(page, 'review', { fullPage: true });

  await coop.getByRole('button', { name: 'Groceries' }).click();
  await expect(coop).toContainText('Filed under Groceries');
  await pharmacy.getByRole('button', { name: 'Health' }).click();
  await expect(pharmacy).toContainText('Filed under Health');
  const week = await listEntries(page, '2026-09-28', '2026-10-04');
  expect(week.find((x) => x.description === 'Pharmacy')?.category_name).toBe('Health');
  expect(week.find((x) => x.description === 'Coop weekly shop' && x.occurred_at.startsWith('2026-09-30'))?.category_name).toBe('Groceries');
  // The changes follow: Groceries gained the shop and now moved most.
  await expect(changes.first()).toContainText(/Groceries\s*438\.60 this week · avg 95\.00/);
  await page.locator('.rv-sort').scrollIntoViewIfNeeded();
  await snap(page, 'after-04-sorted');

  await page.getByRole('button', { name: 'Done · see you next Monday' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('.hero .hero-num')).toBeVisible();
  await expect(page.locator('.review-card')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.hero .hero-num')).toBeVisible();
  await expect(page.locator('.review-card')).toHaveCount(0);

  // Stepping back: an earlier week, without "This week".
  await page.goto('/review');
  await expect(page.locator('.rp-kicker')).toContainText('Reviewed');
  await page.getByRole('button', { name: 'Previous week' }).click();
  await expect(page).toHaveURL(/\/review\?w=2026-09-21$/);
  await expect(page.locator('.rp-title')).toHaveText('21–27 Sept');
  await expect(page.locator('.rp-total .ov-num')).toHaveText('322.00');
  await expect(page.locator('.rv-week')).toHaveCount(0);
  await snap(page, 'after-05-previous-week', true);
});

test('the card can be skipped for the week', async ({ page }) => {
  await prepare(page, { withKey: true });
  await reviewAccount(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Skip this week’s review' }).click();
  await expect(page.locator('.review-card')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.hero .hero-num')).toBeVisible();
  await expect(page.locator('.review-card')).toHaveCount(0);
});

test('with a key, the week is summed up against the 4-week average', async ({ page }) => {
  const gemini = new MockGemini();
  gemini.answer = 'Dining led the week at 419.30 CHF, far above its 36.50 average. Groceries rose too.';
  await prepare(page, { withKey: true, gemini });
  await reviewAccount(page);
  await page.goto('/review');
  await page.getByRole('button', { name: /Summarize with Gemini/ }).click();
  await expect(page.locator('.rp-summary-text')).toHaveText(gemini.answer);
  const question = gemini.generateBodies.at(-1)?.contents?.[0]?.parts?.[0]?.text ?? '';
  expect(question).toContain('Sum up the week of 28 Sept – 4 Oct');
  expect(question).toContain('compared with the 4-week average');
  await snap(page, 'after-09-ai-summary');
});

test('desktop: the sidebar and the dashboard card lead to it', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await prepare(page, { withKey: true });
  await reviewAccount(page);
  await page.goto('/');
  await expect(page.locator('.review-card')).toBeVisible();
  await expect(page.getByRole('img', { name: /Running total for/ })).toBeVisible();
  await snap(page, 'after-06-desktop-dashboard');
  const link = page.getByRole('complementary', { name: 'Main' }).getByRole('link', { name: 'Weekly review' });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.rp-title')).toHaveText('28 Sept – 4 Oct');
  await expect(page.locator('.rv-changes li')).toHaveCount(3);
  await snap(page, 'after-07-desktop-review');
  await snap(page, 'after-08-desktop-review-full', true);
  await shot(page, 'desktop-review', { fullPage: true });
});

test('French', async ({ page }) => {
  await prepare(page, { withKey: true });
  await reviewAccount(page);
  expect((await page.request.put('/api/settings', { data: { language: 'fr' } })).ok()).toBe(true);
  await page.goto('/');
  await expect(page.locator('.review-card')).toContainText('Votre semaine · 28 sept. – 4 oct.');
  await page.goto('/review');
  await expect(page.locator('.rp-kicker')).toHaveText('Bilan de la semaine');
  await expect(page.getByRole('button', { name: 'Terminé · à lundi prochain' })).toBeVisible();
  await expect(page.locator('.rv-sort-row', { hasText: 'Pharmacy' })).toContainText('Classée dans Autre');
  await snap(page, 'after-10-review-fr', true);
});
