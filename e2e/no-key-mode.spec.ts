/**
 * No-key mode (round 02 audit, Tom and Léa): Tally works without an AI key, and the key is easy
 * to get. Setup's three-step guide, "Skip for now", key-check errors that never lock Continue, a
 * returning person on a new device going straight to Home, simple lines read instantly on the
 * device (no AI call), the manual form, voice/photo asking for a key instead of failing, quick
 * repeats and the empty Home's example lines. Real API; Gemini mocked. Screenshots go to
 * e2e/__screenshots__/nokey-*.png.
 */
import { expect, test, type Page } from '@playwright/test';
import { DEFAULT_MODEL } from '../src/shared/constants';
import { designAccount, listEntries, prepare, shot, signUp, tapMic, TEST_KEY } from './support/fixtures';

/** A screenshot among the repo's (e2e/__screenshots__/nokey-<name>.png). */
async function snap(page: Page, name: string, opts: { fullPage?: boolean } = {}): Promise<void> {
  await shot(page, `nokey-${name}`, opts);
}

const composer = (page: Page) => page.getByLabel('Describe an expense');
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'New expense' });
const KEY_CHECK = 'https://generativelanguage.googleapis.com/v1beta/models/**';

/** Key checks answer 429 (Google busy) until `unroute`; generate requests go on to the mock. */
async function busyKeyCheck(page: Page, how: 'quota' | 'network'): Promise<void> {
  await page.route(KEY_CHECK, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    if (how === 'network') return route.abort('internetdisconnected');
    return route.fulfill({ status: 429, contentType: 'application/json', body: JSON.stringify({ error: { code: 429, message: 'Resource has been exhausted (e.g. check quota).', status: 'RESOURCE_EXHAUSTED' } }) });
  });
}

test('setup: a three-step guide, and a busy Google never locks Continue', async ({ page }) => {
  await prepare(page);
  await signUp(page);
  await page.goto('/setup');
  await expect(page.getByText('Step 01 / 02')).toBeVisible();
  const guide = page.getByRole('region', { name: 'How to get a free key' });
  await expect(guide.getByRole('listitem')).toHaveCount(3);
  await expect(guide.getByRole('link', { name: 'Open Google AI Studio ↗' })).toHaveAttribute('href', 'https://aistudio.google.com/apikey');
  await expect(guide).toContainText('Create API key');
  await expect(guide).toContainText('come back here and tap Paste');
  await expect(page.getByRole('link', { name: 'Get a key →' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Skip for now — type entries yourself' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
  await snap(page, '01-setup-key');
  await snap(page, '01b-setup-key-full', { fullPage: true });

  // Google busy: the key is real (it got past auth), so Continue anyway is offered.
  await busyKeyCheck(page, 'quota');
  await page.getByLabel('Google Gemini API key').fill(TEST_KEY);
  await expect(page.getByText('Google is busy right now, but the key looks right. You can continue.')).toBeVisible();
  const anyway = page.getByRole('button', { name: 'Continue anyway' });
  await expect(anyway).toBeEnabled();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await snap(page, '02-setup-key-quota');

  // Retry once Google answers again: the key works and Continue is back to normal.
  await page.unroute(KEY_CHECK);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText(`Key works · ${DEFAULT_MODEL}`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();

  // No network: Retry and Continue anyway, which keeps the key.
  await busyKeyCheck(page, 'network');
  await page.getByRole('button', { name: 'Google Gemini API key' }).click();
  await page.getByLabel('Google Gemini API key').fill(`${TEST_KEY}x`);
  await expect(page.getByText('Can’t reach the provider. Check your connection, or continue anyway.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await snap(page, '03-setup-key-network');
  await anyway.click();
  await expect(page.getByText('Step 02 / 02')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('tally.gemini.key'))).toBe(`${TEST_KEY}x`);
});

test('skip the key: type entries yourself, from example lines to the manual form', async ({ page }) => {
  const { gemini } = await prepare(page);
  await signUp(page);
  await page.goto('/setup');
  await page.getByRole('button', { name: 'Skip for now — type entries yourself' }).click();
  await expect(page.getByText('Step 02 / 02')).toBeVisible();
  await page.getByLabel('Budget').fill('2000');
  await page.getByRole('button', { name: 'Start logging' }).click();

  // Home without a key: examples to tap, and a hint that does not promise voice.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Nothing logged yet. Type a line, or try one:')).toBeVisible();
  const examples = page.getByRole('group', { name: 'Examples to try' });
  await expect(examples.getByRole('button')).toHaveText(['Coffee 4.50', 'Groceries 23.40 at Coop', 'Tram 3.60']);
  await expect(composer(page)).toHaveAttribute('placeholder', 'Coffee 4.50 — just type it');
  expect(await page.evaluate(() => localStorage.getItem('tally.gemini.key'))).toBeNull();
  await snap(page, '04-home-empty-nokey');

  // A tapped example fills the composer; sent, it is read at once on the device.
  await examples.getByRole('button', { name: 'Groceries 23.40 at Coop' }).click();
  await expect(composer(page)).toHaveValue('Groceries 23.40 at Coop');
  await expect(composer(page)).toBeFocused();
  await composer(page).press('Enter');
  const sheet = sheetOf(page);
  await expect(sheet.getByText('Read instantly')).toBeVisible();
  await expect(sheet.getByText('Parsed by AI')).toHaveCount(0);
  await expect(sheet.locator('.kv .amount')).toHaveText('23.40 CHF');
  await expect(sheet.getByText('Groceries, Coop')).toBeVisible();
  await expect(sheet.locator('.kv')).toContainText('Groceries');
  await snap(page, '05-quick-sheet');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.entries li.fresh')).toContainText('Groceries, Coop');

  // Voice and photos ask for a key instead of failing.
  await tapMic(page);
  await expect(sheet.getByRole('heading', { name: 'Add a free key to talk or snap receipts.' })).toBeVisible();
  await snap(page, '06-nokey-voice');
  await sheet.getByRole('button', { name: 'Type it', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(composer(page)).toBeFocused();
  await page.getByRole('button', { name: 'Snap or pick a receipt' }).click();
  await expect(sheet.getByRole('heading', { name: 'Add a free key to talk or snap receipts.' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();

  // A line too rich to read here: the form, with "What" filled in and the amount to add.
  await composer(page).fill('lunch with the grandkids');
  await composer(page).press('Enter');
  await expect(sheet.getByText('Fill in the rest')).toBeVisible();
  await expect(sheet.getByLabel('What')).toHaveValue('Lunch with the grandkids');
  await expect(sheet.getByLabel('Amount')).toBeFocused();
  // "lunch" names a category in the keyword map: it is picked already.
  await expect(sheet.getByRole('radio', { name: 'Dining' })).toHaveAttribute('aria-checked', 'true');
  await sheet.getByLabel('Amount').fill('34.50');
  await snap(page, '07-manual-form');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  const today = await listEntries(page, '2026-10-05', '2026-10-05');
  expect(today.find((e) => e.description === 'Lunch with the grandkids')).toMatchObject({ amount_cents: 3450, category_name: 'Dining', source: 'text' });
  expect(today.find((e) => e.description === 'Groceries, Coop')).toMatchObject({ amount_cents: 2340, category_name: 'Groceries' });
  // A question needs the AI: the chat says how to add a key, and the line waits in the composer.
  await composer(page).fill('how much on coffee this month?');
  await composer(page).press('Enter');
  await expect(page).toHaveURL(/\/chat$/);
  await expect(page.locator('.chat-nokey')).toBeVisible();
  await page.goBack();
  await expect(composer(page)).toHaveValue('how much on coffee this month?');
  await composer(page).fill('');
  // Nothing of this went to an AI.
  expect(gemini.requests).toHaveLength(0);

  // Settings → AI: the same guide to add a key later.
  await page.goto('/settings/ai');
  await page.getByRole('button', { name: /Add|Change/ }).first().click().catch(() => undefined);
  await expect(page.getByRole('region', { name: 'How to get a free key' }).first()).toBeVisible();
  await snap(page, '08-settings-ai-guide', { fullPage: true });
});

test('a returning person on a new device sees their entries; quick repeats log in two taps', async ({ page }) => {
  const { gemini } = await prepare(page);
  await designAccount(page);
  await page.goto('/');
  // No key on this device: no setup wall.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('.hero .hero-num')).toHaveText('1 284.60');
  await snap(page, '09-new-device-home');

  await composer(page).focus();
  const chips = page.getByRole('group', { name: 'Log again' });
  await expect(chips.getByRole('button')).toHaveText([/TPG ticket\s*3\.00/, /Coffee\s*4\.50/, /Migros lunch\s*14\.90/]);
  await snap(page, '10-repeat-chips');
  await chips.getByRole('button', { name: /TPG ticket/ }).click();
  const sheet = sheetOf(page);
  await expect(sheet.getByText('Same as before')).toBeVisible();
  await expect(sheet.locator('.kv .amount')).toHaveText('3.00 CHF');
  await expect(sheet.getByText('Transport', { exact: true })).toBeVisible();
  await expect(sheet.getByText('Today, 20:14')).toBeVisible();
  await snap(page, '11-repeat-sheet');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.hero .hero-num')).toHaveText('1 287.60');
  const tickets = (await listEntries(page, '2026-10-05', '2026-10-05')).filter((e) => e.description === 'TPG ticket');
  expect(tickets).toHaveLength(2);

  // Typing hides the chips; leaving the box hides them too.
  await composer(page).focus();
  await expect(chips).toBeVisible();
  await composer(page).fill('c');
  await expect(chips).toBeHidden();
  await composer(page).fill('');
  await expect(chips).toBeVisible();
  await page.locator('.hero').click();
  await expect(chips).toBeHidden();
  expect(gemini.requests).toHaveLength(0);
});

test('with a key, simple lines skip the AI (also offline); anything richer still uses it', async ({ page, context }) => {
  const { gemini } = await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero .hero-num')).toHaveText('1 284.60');
  const sheet = sheetOf(page);

  await composer(page).fill('coffee 4');
  await composer(page).press('Enter');
  await expect(sheet.getByText('Read instantly')).toBeVisible();
  // "Coffee" was last logged in Dining: the category comes from history.
  await expect(sheet.getByText('Dining', { exact: true })).toBeVisible();
  await expect(sheet.locator('.kv .amount')).toHaveText('4.00 CHF');
  await snap(page, '12-coffee-instant');
  expect(gemini.generateCalls).toBe(0);
  await page.keyboard.press('Escape');
  await expect(composer(page)).toHaveValue('coffee 4');

  // Offline in the tram: still instant.
  await context.setOffline(true);
  await composer(page).fill('tram 3.60');
  await composer(page).press('Enter');
  await expect(sheet.getByText('Read instantly')).toBeVisible();
  await expect(sheet.getByText('Transport', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await context.setOffline(false);
  expect(gemini.generateCalls).toBe(0);

  // A simple line whose category nothing knows ("Manor 45") still goes to the AI, which knows more names.
  await composer(page).fill('Manor 45');
  await composer(page).press('Enter');
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  expect(gemini.generateCalls).toBe(1);
  await page.keyboard.press('Escape');

  // A line with more to it goes to the AI as before.
  await composer(page).fill('Dinner at Bains des Pâquis with Léa, 42 francs, we split it');
  await composer(page).press('Enter');
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  expect(gemini.generateCalls).toBe(2);
});

test('French: examples and an instant line read in French', async ({ page }) => {
  await prepare(page);
  await signUp(page, { language: 'fr', settings: { setup_complete: true, language: 'fr', currency: 'CHF', budget_cents: 200_000 } });
  await page.goto('/');
  await expect(page.getByText('Rien de noté. Tapez une ligne, ou essayez :')).toBeVisible();
  const examples = page.getByRole('group', { name: 'Exemples à essayer' });
  await expect(examples.getByRole('button')).toHaveText(['Café 4.50', 'Courses 23,40 chez Coop', 'Tram 3.60']);
  await snap(page, '13-fr-home-empty');
  await examples.getByRole('button', { name: 'Courses 23,40 chez Coop' }).click();
  await page.getByLabel('Décrivez une dépense').press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Nouvelle dépense' });
  await expect(sheet.getByText('Lu tout de suite')).toBeVisible();
  await expect(sheet.locator('.kv .amount')).toHaveText('23.40 CHF');
  await expect(sheet.getByText('Courses, Coop')).toBeVisible();
  await snap(page, '14-fr-quick-sheet');
});

test.describe('desktop', () => {
  test.use({ viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 });

  test('setup guide, empty dashboard without a key, and quick repeats under the head composer', async ({ page }) => {
    await prepare(page);
    await signUp(page);
    await page.goto('/setup');
    await expect(page.getByRole('region', { name: 'How to get a free key' })).toBeVisible();
    await snap(page, '15-desktop-setup-key');
    await page.getByRole('button', { name: 'Skip for now — type entries yourself' }).click();
    await page.getByLabel('Budget').fill('2000');
    await page.getByRole('button', { name: 'Start logging' }).click();
    await expect(page.getByText('Nothing logged yet. Type a line, or try one:')).toBeVisible();
    await expect(page.getByRole('group', { name: 'Examples to try' }).getByRole('button')).toHaveCount(3);
    await page.waitForTimeout(500);
    await snap(page, '16-desktop-home-empty');
  });

  test('quick repeats drop below the dashboard composer', async ({ page }) => {
    await prepare(page);
    await designAccount(page);
    await page.goto('/');
    await expect(page.locator('.hero .hero-num').first()).toHaveText('1 284.60');
    await composer(page).focus();
    const chips = page.getByRole('group', { name: 'Log again' });
    await expect(chips.getByRole('button')).toHaveCount(3);
    const box = (await chips.boundingBox())!;
    const input = (await page.locator('.page-head .cbox').boundingBox())!;
    expect(box.y).toBeGreaterThan(input.y + input.height);
    await page.waitForTimeout(300);
    await snap(page, '17-desktop-repeat-chips');
    await chips.getByRole('button', { name: /Coffee/ }).click();
    await expect(sheetOf(page).getByText('Same as before')).toBeVisible();
    await page.waitForTimeout(400);
    await snap(page, '18-desktop-repeat-sheet');
  });
});
