/**
 * Every screen with the design page's numbers (October 2026: 1 284.60 of a 2 000 budget), against
 * the real API: home (A.1), earlier months, overview (A.3) with ask (C.3), settings, setup (00.1,
 * 00.2) and the sign-in screens. Screenshots: e2e/__screenshots__/screen-*.png.
 */
import { expect, test } from '@playwright/test';
import { designAccount, prepare, seedEntries, shot, signUp, TEST_KEY, uniqueEmail, uniqueSub } from './support/fixtures';

test('home: the month against its budget, its weeks as spent against their share, the latest entries; tap the bottles for how it adds up', async ({ page }) => {
  await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  // What is left this week leads (the weeks below say how); the month is the line under it.
  await expect(page.locator('.hero h1')).toHaveText('Left this week');
  await expect(page.locator('.hero .hero-num')).toHaveText('168.88');
  await expect(page.locator('.hero .hero-sub')).toHaveText('≈ 24 a day · 7 days to go');
  await expect(page.locator('.hero .meta-row')).toHaveText(/1\s284\.60 of 2\s000 spent this month\s*26 days left/);
  // The bar: the bills (fixed, grey) first, then day-to-day spending, with a key under it.
  await expect(page.locator('.hero .track-key')).toHaveText(/Fixed 240\.00\s*Day-to-day 1\s044\.60\s*Pace today/);
  await expect(page.locator('.hero .fill.fixed')).toHaveAttribute('style', /width: 12%/);
  await expect(page.locator('.hero .fill:not(.fixed)')).toHaveAttribute('style', /width: 52\.23%/);
  // Monday 5 October: 2 000 less the 1 262.20 spent before today is 737.80 over 27 days, 7 of them
  // this week (191.28, 22.40 spent); the weeks ahead hold their share. 1–4 Oct spent 1 022 of its
  // 227, so every share after it is under half of an even week's (1 760 × 7/31 = 397.42).
  // Past and current weeks read spent / share; weeks ahead, their share.
  await expect(page.locator('.bottles-head')).toHaveText('This month, week by week');
  await expect(page.locator('.bottle .b-days')).toHaveText(['1–4', '5–11', '12–18', '19–25', '26–31']);
  await expect(page.locator('.bottle .b-amt')).toHaveText(['1 022', '22', '191', '191', '163']);
  await expect(page.locator('.bottle .b-of')).toHaveText(['/227', '/191']);
  await expect(page.locator('.bottle.current .water')).toHaveAttribute('style', /height: 12%/);
  // The first week's overspend rises above its share, in the accent.
  await expect(page.locator('.bottle.past.over .spill')).toHaveCount(1);
  await expect(page.locator('.bottle.current .spill')).toHaveCount(0);
  // Monday: 22.40 of the 27 one day allows, so this week is green; the first week went over, red.
  await expect(page.locator('.bottle.current')).toHaveClass(/\bok\b/);
  await expect(page.locator('.bottle.past')).toHaveClass(/\bover\b/);
  // Only the latest three entries.
  await expect(page.locator('.entries li')).toHaveCount(3);
  await expect(page.locator('.entries li').first()).toHaveText(/18:05\s*TPG ticket\s*Transport\s*3\.00/);
  await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page');
  await shot(page, 'screen-home');
  await shot(page, 'screen-home-full', { fullPage: true });

  // The bottles explain themselves.
  await page.getByRole('button', { name: /^This month, week by week/ }).click();
  const sheet = page.getByRole('dialog', { name: 'This week' });
  // Four lines down to the tapped number.
  await expect(sheet.locator('.calc li')).toHaveText([
    /Left this month when the week began\s*737\.80/,
    /This week’s share\s*191\.28/,
    /Spent this week\s*−22\.40/,
    /Left this week\s*168\.88/,
  ]);
  await shot(page, 'screen-home-allowance');
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toBeHidden();

  // The whole list is one tap away, with earlier months under a month header, one at a time.
  await page.getByRole('link', { name: 'All entries →' }).click();
  await expect(page).toHaveURL(/\/transactions$/);
  await expect(page.getByRole('heading', { name: 'October 2026 · 1 284.60' })).toBeVisible();
  await expect(page.locator('.daygrp:not(.month-head)').nth(0)).toHaveText(/Today\s*22\.40/);
  await expect(page.locator('.daygrp:not(.month-head)').nth(1)).toHaveText(/Yesterday\s*68\.20/);
  await expect(page.locator('.daygrp:not(.month-head)').nth(2)).toHaveText(/Sat 03\s*349\.40/);
  await expect(page.getByLabel('Describe an expense')).toBeVisible();
  await shot(page, 'screen-ledger');
  await page.getByRole('button', { name: 'Show September →' }).click();
  await expect(page.getByRole('heading', { name: 'September 2026 · 1 102.30' })).toBeVisible();
  await page.getByRole('heading', { name: 'September 2026 · 1 102.30' }).scrollIntoViewIfNeeded();
  await shot(page, 'screen-home-september');
  await page.getByRole('button', { name: 'Show August →' }).click();
  await expect(page.getByRole('heading', { name: /August 2026/ })).toBeVisible();
  await expect(page.getByText('Nothing logged.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Show / })).toHaveCount(0);

  // Another device logs something: it shows up when this tab comes back to the front.
  await seedEntries(page, [{ amount_cents: 1250, description: 'Pharmacy', category: 'Health', occurred_at: '2026-10-05T19:00', source: 'text' }]);
  await page.waitForTimeout(2100);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('.entries li', { hasText: 'Pharmacy' })).toContainText('12.50');
  await expect(page.getByRole('heading', { name: 'October 2026 · 1 297.10' })).toBeVisible();

  // Back to Home, where this week has spent 12.50 more.
  await page.getByRole('button', { name: '← Back' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('.bottle.current .b-amt')).toHaveText('35');
  await expect(page.locator('.hero .hero-num')).toHaveText('156.38');
});

test('home: empty month without a budget, and the way to set one; ?compose=1 focuses the composer', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true } });
  await page.goto('/?compose=1');
  await expect(page.getByLabel('Describe an expense')).toBeFocused();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByText('Nothing logged yet. Type a line or tap the mic.')).toBeVisible();
  await expect(page.locator('.hero .meta-row')).toHaveText('26 days left');
  await expect(page.locator('.hero .track')).toHaveCount(0);
  await expect(page.locator('.bottles')).toHaveCount(0);
  await page.getByLabel('Describe an expense').blur();
  await shot(page, 'screen-home-empty');
  await page.getByRole('link', { name: 'Set a monthly budget to see what you can spend each week →' }).click();
  await expect(page).toHaveURL(/\/settings\/general$/);
  await expect(page.getByLabel('Budget')).toBeFocused();
  await page.getByLabel('Budget').fill('3100');
  await page.getByLabel('Budget').press('Enter');
  await expect(page.getByLabel('Budget')).toHaveValue('3 100.00');
  await page.getByRole('button', { name: '← Back' }).click();
  // 3 100 over the 27 days left, 7 of them this week.
  await expect(page.locator('.hero .hero-num')).toHaveText('803.70');
});

test('home: a week overspent shows the overspend inside its column and lowers the ones ahead; a one-off marked fixed leaves its week; a month over budget says so', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true, budget_cents: 100_000 } });
  await seedEntries(page, [
    { amount_cents: 70_000, description: 'Rent share', category: 'Home', occurred_at: '2026-10-01T09:00', source: 'manual' },
    { amount_cents: 20_000, description: 'New phone', category: 'Shopping', occurred_at: '2026-10-05T10:00', source: 'manual' },
  ]);
  await page.goto('/');
  // 300 left over 27 days: 77.77 for this week, and 200 spent; 100 left for the 20 days after it.
  await expect(page.locator('.hero h1')).toHaveText('Over this week');
  await expect(page.locator('.hero .hero-num')).toHaveText('122.23');
  await expect(page.locator('.plan-card')).toContainText('Over by 123 this week.');
  await expect(page.locator('.bottle.current')).toHaveClass(/over/);
  await expect(page.locator('.bottle .b-amt')).toHaveText(['700', '200', '35', '35', '30']);
  await expect(page.locator('.bottle .b-of')).toHaveText(['/129', '/77']);
  // The overspend sits inside the top of the column, with its amount.
  await expect(page.locator('.bottle.current .spill')).toHaveText('+123+157%');
  await shot(page, 'screen-home-over');
  // The rent landed on the first week: as a fixed cost it comes off the month up front instead.
  await page.locator('.entries li', { hasText: 'Rent share' }).click();
  const sheet = page.getByRole('dialog', { name: 'Edit entry' });
  await expect(sheet.getByText('Taken off the month’s budget up front')).toBeVisible();
  await shot(page, 'screen-entry-fixed');
  await sheet.getByRole('switch', { name: 'Fixed cost' }).click();
  await expect(sheet.getByRole('switch', { name: 'Fixed cost' })).toHaveAttribute('aria-checked', 'true');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();
  // 1–4 Oct spent nothing of its 38 (300 × 4/31) and is no longer over; this week still is.
  await expect(page.locator('.bottle.past')).not.toHaveClass(/over/);
  await expect(page.locator('.bottle .b-amt').first()).toHaveText('0');
  await expect(page.locator('.bottle .b-of').first()).toHaveText('/38');
  await expect(page.locator('.bottle.current .spill')).toHaveText('+123+157%');
  await shot(page, 'screen-home-fixed');
  await seedEntries(page, [{ amount_cents: 28_460, description: 'Dentist', category: 'Health', occurred_at: '2026-10-02T09:00', source: 'manual' }]);
  await page.reload();
  // Nothing left of the month: no share ahead, and it says until when.
  await expect(page.locator('.hero .fill:not(.fixed)')).toHaveClass(/acc/);
  await expect(page.locator('.hero .fill.fixed')).not.toHaveClass(/acc/);
  await expect(page.locator('.bottle.ahead .b-amt')).toHaveText(['0', '0', '0']);
  await expect(page.locator('.bottles-note')).toHaveText('Nothing left to spend until 1 Nov');
  await shot(page, 'screen-home-month-over');
});

test('ledger: an entry saved into last month leaves this month alone and shows under "Show September →"', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true } });
  await page.goto('/transactions');
  const empty = page.getByText('Nothing logged yet. Type a line or tap the mic.');
  await expect(empty).toBeVisible();
  // A new account with an empty month: nothing further back to show yet.
  await expect(page.getByRole('button', { name: /^Show / })).toHaveCount(0);

  const composer = page.getByLabel('Describe an expense');
  await composer.fill('Coffee 4.50');
  await composer.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'New expense' });
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await sheet.getByLabel('When').fill('2026-09-30T08:15');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();

  // October stays empty; the way to September appears and leads to the entry.
  await expect(empty).toBeVisible();
  await page.getByRole('button', { name: 'Show September →' }).click();
  await expect(page.getByRole('heading', { name: 'September 2026 · 4.50' })).toBeVisible();
  await expect(page.locator('section.month .entries li')).toHaveText(/08:15\s*Coffee\s*Dining\s*4\.50/);

  // Home's total is unchanged.
  await page.goto('/');
  await expect(page.locator('.hero .hero-num')).toHaveText('0.00');
  await expect(empty).toBeVisible();
});

test('overview (A.3 + C.3): month, week, year, previous periods, deltas, ask', async ({ page }) => {
  const { gemini } = await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/overview');
  await expect(page.getByRole('heading', { name: 'October 2026' })).toBeVisible();
  await expect(page.locator('.ov-num')).toHaveText('1 284.60');
  await expect(page.locator('.stats')).toHaveText('32 entries · avg 256.92 / day');
  const bars = page.locator('.bars li');
  await expect(bars).toHaveCount(6);
  // A running month compares with the same days of the month before: 1–5 September had only bills.
  await expect(page.locator('.bars-cap')).toHaveText('Beside each name: change vs 1–5 Sept');
  await expect(bars.nth(0)).toHaveText(/^Groceries\s*new\s*32%\s*412\.30/);
  await expect(bars.nth(1)).toHaveText(/^Dining\s*new\s*22%\s*286\.10/);
  await expect(bars.nth(2)).toHaveText(/^Bills\s*same\s*19%\s*240\.00/);
  await expect(bars.nth(1).locator('.fill')).toHaveAttribute('style', /width: 69%/);
  await expect(page.getByRole('link', { name: 'Export CSV →' })).toHaveAttribute('href', '/api/export.csv?from=2026-10-01&to=2026-10-31');
  await shot(page, 'screen-overview-month');

  // September: no previous totals in August, so no deltas.
  await page.getByRole('button', { name: 'Previous period' }).click();
  await expect(page.getByRole('heading', { name: 'September 2026' })).toBeVisible();
  await expect(page.locator('.ov-num')).toHaveText('1 102.30');
  await expect(page.locator('.bars .delta')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Next period' })).toBeEnabled();
  await page.getByRole('button', { name: 'Next period' }).click();
  await expect(page.locator('.ov-num')).toHaveText('1 284.60');

  await page.getByRole('tab', { name: 'Week' }).click();
  await expect(page).toHaveURL(/p=week/);
  await expect(page.getByRole('heading', { name: 'Week 41 · 5–11 Oct' })).toBeVisible();
  await expect(page.locator('.ov-num')).toHaveText('22.40');
  await shot(page, 'screen-overview-week');
  await page.getByRole('button', { name: 'Previous period' }).click();
  await expect(page.getByRole('heading', { name: 'Week 40 · 28 Sept – 4 Oct' })).toBeVisible();
  await expect(page.locator('.ov-num')).toHaveText('1 358.70');
  // The anchor day follows the tabs: back to this week before looking at the year and the month.
  await page.getByRole('button', { name: 'Next period' }).click();
  await expect(page.getByRole('button', { name: 'Next period' })).toBeDisabled();

  await page.getByRole('tab', { name: 'Year' }).click();
  await expect(page.getByRole('heading', { name: '2026' })).toBeVisible();
  await expect(page.locator('.stats')).toHaveText('Avg 238.69 / month');
  await shot(page, 'screen-overview-year');

  await page.getByRole('tab', { name: 'Month' }).click();
  gemini.hold();
  await page.getByLabel('Ask your data').fill('Where did most of my money go this month?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Thinking' })).toBeVisible();
  await shot(page, 'screen-overview-ask-thinking', { fullPage: true });
  gemini.release();
  await expect(page.locator('.answer')).toHaveText('You spent 1 284.60 CHF. Groceries led at 32%.');
  await expect(page.locator('.answer .acc')).toHaveText('Groceries');
  await page.locator('.answer').scrollIntoViewIfNeeded();
  await shot(page, 'screen-overview-ask');
  await shot(page, 'screen-overview-ask-full', { fullPage: true });
});

test('overview: a question asked before the totals load still sends the totals per category', async ({ page }) => {
  const { gemini } = await prepare(page, { withKey: true });
  await designAccount(page);
  // A slow connection: the period's summary has not arrived when the question is asked.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/api\/summary\?/, async (route) => {
    await held;
    await route.continue().catch(() => undefined);
  });
  await page.goto('/overview');
  await page.getByLabel('Ask your data').fill('Where did most of my money go this month?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.locator('.answer')).toHaveText(/Groceries led at 32%\.$/);
  await expect(page.locator('.ov-total')).toHaveClass(/pending/);
  const system = (gemini.generateBodies.at(-1)?.systemInstruction?.parts ?? []).map((p) => p.text ?? '').join('\n');
  expect(system).toContain('By category:\n- Groceries 412.30 CHF\n- Dining 286.10 CHF\n- Bills 240.00 CHF\n- Transport 148.80 CHF\n- Fun 119.40 CHF\n- Shopping 78.00 CHF\n');
  release();
  await expect(page.locator('.ov-total')).not.toHaveClass(/pending/);
});

test('settings: a list of pages, each one a tap away', async ({ page }) => {
  await prepare(page, { withKey: true });
  const account = await designAccount(page);
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  // Each row says what its page is set to now.
  const row = (name: string) => page.locator('.set-row', { has: page.locator('.n', { hasText: new RegExp(`^${name}$`) }) });
  await expect(row('AI')).toContainText('Gemini 2.5 Flash');
  await expect(row('General')).toContainText(/CHF · 2.000 a month · Auto language/);
  await expect(row('Categories')).toContainText('8 categories');
  await expect(row('Notifications')).toContainText('Off on this device');
  await expect(row('Apple Pay')).toContainText('Off');
  await expect(row('Account')).toContainText(account.email);
  await shot(page, 'screen-settings');

  // General: the budget, and back to the list.
  await row('General').click();
  await expect(page).toHaveURL(/\/settings\/general$/);
  await expect(page.getByRole('heading', { name: 'General' })).toBeVisible();
  await expect(page.getByLabel('Budget')).toHaveValue('2 000.00');
  await shot(page, 'screen-settings-general');
  await page.getByRole('button', { name: '← Settings' }).click();
  await expect(page).toHaveURL(/\/settings$/);

  // AI: each provider's key: Gemini's set (only its last four shown), the others to add.
  await row('AI').click();
  const geminiRow = page.locator('.ai-keys li', { hasText: 'Google Gemini' });
  await expect(geminiRow).toContainText('•••• gQx4');
  await expect(page.locator('.ai-keys li').filter({ has: page.getByText('OpenAI', { exact: true }) })).toContainText('Not set');
  await shot(page, 'screen-settings-ai', { fullPage: true });
  // Change the key: the same live check as setup.
  await geminiRow.getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByLabel('Google Gemini API key').fill('AIza-wrong-key-123456789');
  await expect(page.getByRole('status').filter({ hasText: 'Key rejected by the provider' })).toBeVisible();
  await shot(page, 'screen-settings-key-change');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  // Categories: tap → the category (budget, fixed); removing it is behind that; the list's count follows.
  await page.goto('/settings/categories');
  await page.getByRole('button', { name: 'Fun', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Fun' }).getByText('Monthly budget')).toBeVisible();
  await page.getByRole('button', { name: 'Remove this category' }).click();
  await expect(page.getByText('Remove Fun? Entries keep their history as Other.')).toBeVisible();
  await shot(page, 'screen-settings-category-remove');
  await page.locator('.confirm').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Fun', exact: true })).toHaveCount(0);
  // Opened directly (not from the list): its back button says Back, and still lands on the list.
  await page.getByRole('button', { name: '← Back' }).click();
  await expect(row('Categories')).toContainText('7 categories');

  // Account: the Google address, no password to change.
  await row('Account').click();
  await expect(page.getByText('With Google')).toBeVisible();

  // Delete account: confirmed by typing the email.
  await page.getByRole('button', { name: 'Delete account' }).click();
  const forever = page.getByRole('button', { name: 'Delete forever' });
  await expect(forever).toBeDisabled();
  await page.getByLabel('Email', { exact: true }).fill(account.email.toUpperCase());
  await expect(forever).toBeEnabled();
  await shot(page, 'screen-settings-delete');
  await forever.click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await page.request.get('/api/auth/me')).status()).toBe(401);
});

test('settings: a saved key is not checked again; a new one is checked once typing pauses, never per keystroke', async ({ page }) => {
  const { gemini } = await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true } });
  await page.goto('/settings/ai');
  // A key check asks for one model; the model pickers' list (GET …/models) is not a check.
  const checked = () =>
    gemini.requests
      .filter((r) => r.method === 'GET')
      .map((r) => decodeURIComponent(new URL(r.url).pathname.split('/models/')[1] ?? ''))
      .filter(Boolean);
  const status = (text: string) => page.getByRole('status').filter({ hasText: text });
  await expect(page.locator('.ai-keys li', { hasText: 'Google Gemini' })).toContainText('•••• gQx4');
  expect(checked()).toEqual([]);

  // Changing the key: typed one character at a time, it is checked once, after the pause.
  await page.locator('.ai-keys li', { hasText: 'Google Gemini' }).getByRole('button', { name: 'Change', exact: true }).click();
  await page.getByLabel('Google Gemini API key').pressSequentially(TEST_KEY, { delay: 20 });
  await expect(status('Key works · gemini-2.5-flash')).toBeVisible();
  expect(checked()).toEqual(['gemini-2.5-flash']);
  await page.getByRole('button', { name: 'Save key' }).click();
  await expect(page.locator('.ai-keys li', { hasText: 'Google Gemini' })).toContainText('•••• gQx4');
});

test('setup (00.1, 00.2), sign-in and privacy screens', async ({ page }) => {
  const { google } = await prepare(page);
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();
  await shot(page, 'screen-login');

  // Back from Google without a session: the screen says why.
  await page.goto('/login?error=failed');
  await expect(page.getByRole('alert')).toHaveText('Google could not sign you in. Try again.');
  await shot(page, 'screen-login-error');
  google.cancelNext = true;
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page).toHaveURL(/\/login\?error=cancelled$/);
  await expect(page.getByRole('alert')).toHaveText('Sign-in was cancelled. Try again whenever you like.');
  expect((await page.request.get('/api/auth/me')).status()).toBe(401);

  // The privacy policy is readable before signing in.
  await page.getByRole('link', { name: 'Privacy policy' }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole('heading', { name: 'Privacy' })).toBeVisible();
  await expect(page.getByText('Your Google password never touches Tally.')).toBeVisible();
  await shot(page, 'screen-privacy', { fullPage: true });
  await page.getByRole('button', { name: '← Back' }).click();
  await expect(page).toHaveURL(/\/login/);

  // A Google account Tally has never seen lands in setup.
  google.nextUser = { sub: uniqueSub(), email: uniqueEmail('setup') };
  await page.getByRole('link', { name: 'Continue with Google' }).click();
  await expect(page.getByText('Step 01 / 02')).toBeVisible();
  await shot(page, 'screen-setup-key-empty');
  await page.getByLabel('Google Gemini API key').fill(TEST_KEY);
  await page.getByLabel('Google Gemini API key').blur();
  await expect(page.getByRole('button', { name: 'Google Gemini API key' })).toHaveText('AIza••••••••••••••Qx4');
  await shot(page, 'screen-setup-key-ok');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Budget').fill('2000');
  await page.getByLabel('Budget').blur();
  await shot(page, 'screen-setup-defaults');
});

test('install: Settings uses the captured prompt; the second log offers it once', async ({ page }) => {
  await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero .meta-row')).toContainText('1 284.60 of 2 000 spent this month');
  // What Chromium fires when the app is installable (it does not, headless).
  await page.evaluate(() => {
    const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => {
        (window as unknown as { __prompted: number }).__prompted = ((window as unknown as { __prompted?: number }).__prompted ?? 0) + 1;
      },
      userChoice: Promise.resolve({ outcome: 'dismissed' as const }),
    });
    window.dispatchEvent(event);
  });

  const toast = page.locator('.toast');
  // The first thing logged here is not interrupted; with the second, the offer waits for its
  // saved toast and Undo to go, then shows at the top.
  for (const text of ['Coffee 4.50', 'Bakery 6.10']) {
    await page.getByLabel('Describe an expense').fill(text);
    await page.getByLabel('Describe an expense').press('Enter');
    await page.getByRole('dialog', { name: 'New expense' }).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(toast).toContainText(`${text} logged`);
  }
  await expect(toast).toContainText('Add Tally to your Home Screen', { timeout: 9000 });
  await shot(page, 'screen-home-install-toast');
  await toast.getByRole('button', { name: 'Install' }).click();
  expect(await page.evaluate(() => (window as unknown as { __prompted?: number }).__prompted)).toBe(1);

  // A prompt can be used once; a new one (the browser fires it again) shows in Settings.
  await page.evaluate(() => {
    window.dispatchEvent(
      Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: async () => {
          (window as unknown as { __prompted: number }).__prompted++;
        },
        userChoice: Promise.resolve({ outcome: 'accepted' as const }),
      }),
    );
  });
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByRole('dialog').getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Install Tally' }).click();
  expect(await page.evaluate(() => (window as unknown as { __prompted?: number }).__prompted)).toBe(2);
  await expect(page.getByRole('button', { name: 'Install Tally' })).toHaveCount(0);

  // Offered once per device only.
  await page.goto('/');
  await page.getByLabel('Describe an expense').fill('Coffee 3.80');
  await page.getByLabel('Describe an expense').press('Enter');
  await page.getByRole('dialog', { name: 'New expense' }).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('.entries li.fresh')).toContainText('3.80');
  await page.waitForTimeout(3000);
  await expect(toast).toHaveCount(0);
});

test.describe('notifications where push is not available', () => {
  test('a browser without Web Push says so', async ({ page }) => {
    await page.addInitScript(() => {
      delete (window as unknown as { PushManager?: unknown }).PushManager;
    });
    await prepare(page, { withKey: true });
    await designAccount(page);
    await page.goto('/settings/notifications');
    await expect(page.getByText('This browser cannot receive notifications.')).toBeVisible();
    await expect(page.getByRole('switch', { name: 'Notifications on this device' })).toHaveCount(0);
  });

  test.describe('on an iPhone, in Safari', () => {
    test.use({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });

    test('asks to add Tally to the Home Screen first', async ({ page }) => {
      await prepare(page, { withKey: true });
      await designAccount(page);
      await page.goto('/settings');
      // Installing is on the list itself; the notifications page says why it needs it.
      await expect(page.getByText('In Safari, tap Share, then “Add to Home Screen”.')).toBeVisible();
      await page.goto('/settings/notifications');
      await expect(page.getByText('On iPhone, add Tally to your Home Screen first, then enable notifications.')).toBeVisible();
      await expect(page.getByText('In Safari, tap Share, then “Add to Home Screen”, and open Tally from your Home Screen.')).toBeVisible();
      await shot(page, 'screen-settings-ios');
    });
  });
});
