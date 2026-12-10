/**
 * Fix sweep (UX audit papercuts), one journey per fix, phone 390×844 and desktop 1440×900:
 * category bars in ink unless over budget, a readable change column ("new", "same", arrows), a
 * key under the week bottles, Settings → Categories opening the category, toasts that stay one
 * line and do not follow to the next screen, "Edit text" after nothing was found, the install
 * offer after the second entry, tab labels, spread chart end labels, and `g c` for Chat.
 * Screenshots go to the scratchpad (before-/after-NN-name.png) for the owner's review.
 */
import { expect, test, type Page } from '@playwright/test';
import type { Category } from '../src/shared/api';
import { designAccount, prepare, seedEntries, shot, signUp } from './support/fixtures';

const PHASE = process.env.SHOT_PHASE ?? 'after';
const DIR = '/private/tmp/claude-502/-Users-saif-Work-tally/8410dcca-dadd-4398-a700-7c44d7d5a404/scratchpad/features/fix-sweep';

async function snap(page: Page, name: string, opts: { fullPage?: boolean } = {}): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.screenshot({ path: `${DIR}/${PHASE}-${name}.png`, fullPage: opts.fullPage ?? false, animations: 'disabled', caret: 'hide' });
}

const composer = (page: Page) => page.getByLabel('Describe an expense');
const tabs = (page: Page) => page.getByRole('navigation', { name: 'Main' });

async function designHome(page: Page): Promise<void> {
  await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero .hero-num')).toHaveText('1 284.60');
}

async function setCategoryBudget(page: Page, name: string, cents: number): Promise<void> {
  const res = await page.request.get('/api/categories');
  const { categories } = (await res.json()) as { categories: Category[] };
  const cat = categories.find((c) => c.name === name);
  if (!cat) throw new Error(`no category ${name}`);
  const patched = await page.request.patch(`/api/categories/${cat.id}`, { data: { budget_cents: cents } });
  expect(patched.ok()).toBe(true);
}

function fireInstallPrompt(page: Page): Promise<void> {
  return page.evaluate(() => {
    window.dispatchEvent(
      Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: async () => undefined,
        userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
      }),
    );
  });
}

test.describe('phone', () => {
  test('home: the week bottles say what their numbers are; the tabs carry names', async ({ page }) => {
    await designHome(page);
    await expect(page.locator('.bottles-key')).toHaveText(/Spent \/ the week’s share, in CHF\s*Details ›/);
    for (const name of ['Home', 'Chat', 'Analytics', 'Bills']) await expect(tabs(page).getByRole('link', { name })).toContainText(name);
    await expect(tabs(page).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
    await snap(page, '01-home-bottles');
  });

  test('analytics month: bars in ink, the accent only over budget; changes read new / same / arrows', async ({ page }) => {
    await prepare(page, { withKey: true });
    await designAccount(page);
    // Fun has spent 119.40 of a 100 budget: the only bar in the accent.
    await setCategoryBudget(page, 'Fun', 10_000);
    await page.goto('/overview?p=month');
    await expect(page.locator('.bars li').first()).toBeVisible();
    await expect(page.locator('.bars-cap')).toHaveText('Beside each name: change vs 1–5 Sept');
    // The largest (Groceries) is ink, not orange.
    await expect(page.locator('.bars li').first().locator('.fill')).not.toHaveClass(/\bacc\b/);
    await expect(page.locator('.bars .fill.acc')).toHaveCount(1);
    await expect(page.locator('.bars li', { hasText: 'Fun' }).locator('.fill')).toHaveClass(/\bacc\b/);
    // 1–5 Sept had only the 240.00 bills: Bills is the same, everything else is new.
    await expect(page.locator('.bars li', { hasText: 'Bills' }).locator('.delta')).toHaveText('same');
    await expect(page.locator('.bars li', { hasText: 'Groceries' }).locator('.delta')).toHaveText('new');
    await expect(page.locator('.bars .delta.new')).toHaveCount(5);
    await snap(page, '02-analytics-month', { fullPage: true });
    await shot(page, 'fix-analytics-bars', { fullPage: true });
  });

  test('settings → categories: a tap opens the category; removing it is behind that', async ({ page }) => {
    await designHome(page);
    await page.goto('/settings/categories');
    await expect(page.getByText('Tap one for its monthly budget')).toBeVisible();
    await page.locator('.chips.cats').getByRole('button', { name: 'Fun' }).click();
    const sheet = page.getByRole('dialog', { name: 'Fun' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('Monthly budget')).toBeVisible();
    await expect(sheet.getByText('Remove Fun?')).toHaveCount(0);
    await page.waitForTimeout(300);
    await snap(page, '03-settings-category-tap');

    await sheet.getByRole('button', { name: 'Set' }).click();
    await sheet.getByLabel('Monthly budget').fill('60');
    await sheet.getByRole('button', { name: 'Save' }).click();
    await expect(sheet.locator('.mono', { hasText: '60' })).toBeVisible();
    await sheet.getByRole('button', { name: 'Remove this category' }).click();
    await expect(sheet.getByText('Remove Fun? Entries keep their history as Other.')).toBeVisible();
    await page.waitForTimeout(200);
    await snap(page, '03b-settings-category-remove');
    await sheet.getByRole('button', { name: 'Keep' }).click();
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toBeHidden();
    // The chip now shows its budget.
    await expect(page.locator('.chips.cats').getByRole('button', { name: /Fun/ })).toHaveText(/Fun\s*60/);
    await snap(page, '03c-settings-categories');
  });

  test('toasts: one line above the composer, and gone after moving to another screen', async ({ page }) => {
    await designHome(page);
    await page.locator('.entries li', { hasText: 'Migros lunch' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Edit entry' });
    await sheet.getByRole('button', { name: 'Delete entry' }).click();
    await sheet.getByRole('button', { name: 'Delete', exact: true }).click();
    const toast = page.locator('.toast');
    await expect(toast).toContainText('Entry deleted');
    await snap(page, '04-toast-home');
    // One line, sitting above the composer.
    const tBox = (await toast.boundingBox())!;
    const cBox = (await page.locator('.composer').boundingBox())!;
    expect(tBox.height).toBeLessThan(56);
    expect(tBox.y + tBox.height).toBeLessThanOrEqual(cBox.y + 16);
    await page.waitForTimeout(1200);
    await tabs(page).getByRole('link', { name: 'Analytics' }).click();
    await expect(page).toHaveURL(/\/overview/);
    // Gone with the move, long before its 5 s are up.
    await expect(toast).toHaveCount(0, { timeout: 1000 });
    await page.waitForTimeout(300);
    await snap(page, '05-toast-after-navigation');
  });

  test('nothing found in typed text: Edit text hands it back instead of sending it again', async ({ page }) => {
    const { gemini } = await prepare(page, { withKey: true });
    await designAccount(page);
    await page.goto('/');
    await composer(page).fill('lunch with the grandkids');
    await composer(page).press('Enter');
    const sheet = page.getByRole('dialog', { name: 'New expense' });
    await expect(sheet.getByText('I could not find an amount in that.')).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Try again' })).toHaveCount(0);
    await snap(page, '06-nothing-parsed');
    const sent = gemini.generateBodies.length;
    await sheet.getByRole('button', { name: 'Edit text' }).click();
    await expect(sheet).toBeHidden();
    await expect(composer(page)).toHaveValue('lunch with the grandkids');
    await expect(composer(page)).toBeFocused();
    expect(gemini.generateBodies.length).toBe(sent);
    await composer(page).press('End');
    await composer(page).pressSequentially(' 38');
    await snap(page, '06b-edit-text');
  });

  test('install: offered after the second entry, once its saved toast has gone', async ({ page }) => {
    await prepare(page, { withKey: true });
    await signUp(page, { settings: { setup_complete: true, budget_cents: 200_000 } });
    await page.goto('/');
    await fireInstallPrompt(page);
    const toast = page.locator('.toast', { hasText: 'Add Tally to your Home Screen' });
    for (const [i, text] of ['Petrol 60', 'Coffee 4.50'].entries()) {
      await composer(page).fill(text);
      await composer(page).press('Enter');
      await page.getByRole('dialog', { name: 'New expense' }).getByRole('button', { name: 'Save', exact: true }).click();
      await expect(page.locator('.entries li.fresh').first()).toBeVisible();
      if (i === 0) {
        await page.waitForTimeout(3000);
        await expect(toast).toHaveCount(0);
      } else {
        // Not at once: the saved toast and its Undo go first.
        await expect(toast).toHaveCount(0);
        await expect(toast).toBeVisible({ timeout: 9000 });
        // At the top of the screen: the row just saved stays in view.
        await page.waitForTimeout(250);
        const t = await toast.boundingBox();
        const row = await page.locator('.entries li').first().boundingBox();
        expect(t && row && t.y + t.height <= row.y).toBe(true);
      }
      await snap(page, `07-install-after-${text.split(' ')[0]!.toLowerCase()}`);
    }
  });

  test('transactions: the tab bar names each tab', async ({ page }) => {
    await designHome(page);
    await page.goto('/transactions');
    await expect(page.locator('.entries li').first()).toBeVisible();
    await snap(page, '08-transactions');
  });
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test('dashboard: chart end labels never overlap; where it went is captioned', async ({ page }) => {
    await prepare(page, { withKey: true });
    await signUp(page, { settings: { setup_complete: true, budget_cents: 90_000 } });
    const e = (occurred_at: string, amount: number, description: string, category: string) => ({ amount_cents: Math.round(amount * 100), description, category, occurred_at, note: null, source: 'text' as const });
    // September ends exactly on the 900 budget: its end label and "Budget pace" want the same spot.
    await seedEntries(page, [
      e('2026-09-01T08:00', 450, 'Rent', 'Home'),
      e('2026-09-03T12:00', 40, 'Groceries', 'Groceries'),
      e('2026-09-08T12:00', 80, 'Groceries', 'Groceries'),
      e('2026-09-14T19:00', 60, 'Dinner', 'Dining'),
      e('2026-09-20T12:00', 90, 'Shoes', 'Shopping'),
      e('2026-09-26T12:00', 85, 'Groceries', 'Groceries'),
      e('2026-09-29T12:00', 25, 'Phone', 'Bills'),
      e('2026-09-30T12:00', 70, 'Dentist', 'Health'),
      e('2026-10-01T08:00', 450, 'Rent', 'Home'),
      e('2026-10-02T12:00', 38.6, 'Groceries', 'Groceries'),
      e('2026-10-03T20:00', 77, 'Concert', 'Fun'),
      e('2026-10-04T12:00', 25, 'Phone', 'Bills'),
      e('2026-10-05T12:00', 102.8, 'Dinner', 'Dining'),
    ]);
    await page.goto('/');
    await expect(page.getByRole('img', { name: /Running total for/ })).toBeVisible();
    await expect(page.locator('.spend-chart .prev-end')).toHaveText('September');
    await expect(page.locator('.spend-chart .pace-end')).toBeVisible();
    await page.locator('.spend-chart').screenshot({ path: `${DIR}/${PHASE}-10-desktop-chart.png` });
    const prev = (await page.locator('.spend-chart .prev-end').boundingBox())!;
    const pace = (await page.locator('.spend-chart .pace-end').boundingBox())!;
    const apart = prev.y + prev.height <= pace.y + 1 || pace.y + pace.height <= prev.y + 1;
    expect(apart).toBe(true);
    // Rent (largest) is ink; the card names what the changes compare with.
    await expect(page.locator('.dashboard .bars .fill.acc')).toHaveCount(0);
    await expect(page.locator('.dashboard .bars-cap')).toHaveText('Beside each name: change vs 1–5 Sept');
    await snap(page, '09-desktop-dashboard');
  });

  test('analytics, and g c opens Chat (listed under ?)', async ({ page }) => {
    await prepare(page, { withKey: true });
    await designAccount(page);
    await page.goto('/overview?p=month');
    await expect(page.locator('.bars li').first()).toBeVisible();
    await snap(page, '11-desktop-analytics');
    await page.locator('body').click({ position: { x: 700, y: 5 } });
    await page.keyboard.press('?');
    const keys = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await expect(keys).toBeVisible();
    await expect(keys.locator('li', { hasText: 'Go to Chat' })).toHaveText(/Go to Chat\s*G\s*then\s*C/);
    await page.waitForTimeout(400);
    await snap(page, '12-desktop-shortcuts');
    await page.keyboard.press('Escape');
    await expect(keys).toBeHidden();
    await page.keyboard.press('g');
    await page.keyboard.press('c');
    await expect(page).toHaveURL(/\/chat$/);
  });
});
