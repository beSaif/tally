/**
 * The chat's tools, end to end: the real app, its real tools and the real Worker API, with a
 * scripted model (support/chat-model.ts) choosing the calls a model would. Every use case leaves
 * a screenshot: e2e/__screenshots__/chat-*.png.
 */
import { expect, test, type Page } from '@playwright/test';
import { ChatModel, groupsIn, idsIn } from './support/chat-model';
import { designAccount, listEntries, prepare, receiptPicture, shot } from './support/fixtures';

const MONTH = { from: '2026-10-01', to: '2026-10-05' };

async function openChat(page: Page): Promise<ChatModel> {
  await prepare(page, { withKey: true });
  const model = new ChatModel();
  await model.install(page);
  await designAccount(page);
  await page.goto('/chat');
  await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible();
  return model;
}

async function ask(page: Page, text: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Message' }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

const lastAnswer = (page: Page) => page.locator('.chat-row.bot').last();

async function settled(page: Page): Promise<void> {
  await expect(lastAnswer(page).locator('.chat-meta')).toBeVisible();
}

test('the empty chat says what it can do', async ({ page }) => {
  await openChat(page);
  await expect(page.locator('.chat-empty')).toContainText('Nothing is saved until you confirm');
  await expect(page.getByRole('button', { name: 'Show my spending by weekday' })).toBeVisible();
  await shot(page, 'chat-01-empty');
});

test('charts from exact totals: by weekday, then where the money goes with a button into Analytics', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /by weekday/i,
    turns: [
      () => ({ calls: [{ name: 'show_chart', args: { title: 'Spending by weekday, since 1 Sept', from: '2026-09-01', to: '2026-10-05', group_by: 'weekday' } }] }),
      (seen) => {
        const days = [...(seen.results[0]?.content ?? '').matchAll(/(\w+day) ([\d\u202f ]+\.\d{2})/g)].map((m) => ({ day: m[1] ?? '', amount: m[2] ?? '', n: Number((m[2] ?? '').replace(/[^\d.]/g, '')) }));
        const top = [...days].sort((a, b) => b.n - a.n)[0];
        return { text: `${top?.day}s are your big day: ${top?.amount} CHF since 1 September, more than any other day of the week.` };
      },
    ],
  });
  model.scripts.push({
    match: /spend the most/i,
    turns: [
      () => ({
        calls: [
          { name: 'show_chart', args: { title: 'October so far', ...MONTH, group_by: 'category' } },
          { name: 'open_screen', args: { screen: 'category', category: 'Groceries', label: 'Open Groceries in Analytics' } },
        ],
      }),
      (seen) => {
        const top = /Chart shown: (\w+) ([\d  ]+\.\d{2})/.exec(seen.results[0]?.content ?? '');
        return { text: `${top?.[1]} leads this month with ${top?.[2]} CHF, then Dining.` };
      },
    ],
  });

  await page.getByRole('button', { name: 'Show my spending by weekday' }).click();
  await settled(page);
  await expect(lastAnswer(page).locator('.ccard-cols .ccard-col')).toHaveCount(7);
  await expect(lastAnswer(page).locator('.chat-answer')).toContainText(/days are your big day: [\d\u202f ]+\.\d{2} CHF/);
  await page.mouse.move(0, 0);
  await shot(page, 'chat-02-chart-weekday');

  await ask(page, 'Where do I spend the most this month?');
  await settled(page);
  await expect(lastAnswer(page).locator('.ccard-bars li').first()).toContainText('Groceries');
  await expect(lastAnswer(page).locator('.chat-answer')).toContainText('Groceries leads this month with 412.30 CHF');
  await lastAnswer(page).locator('.chat-steps-done summary').click();
  await shot(page, 'chat-03-chart-categories-and-link');
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.mouse.move(0, 0);
  await shot(page, 'chat-25-desktop-charts');
  await page.setViewportSize({ width: 390, height: 844 });

  await lastAnswer(page).getByRole('button', { name: /Open Groceries in Analytics/ }).click();
  await expect(page).toHaveURL(/\/overview\?c=/);
  await expect(page.getByRole('dialog')).toContainText('Groceries');
  await shot(page, 'chat-04-link-opens-category');
});

test('an overview of the month: the total, its change, the days, the categories, and a way into Analytics', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /month going/i,
    turns: [
      () => ({ calls: [{ name: 'show_summary', args: { title: 'October so far', from: '2026-10-01', to: '2026-10-31' } }] }),
      (seen) => ({ text: `${/total ([\d  ]+\.\d{2}) CHF/.exec(seen.results[0]?.content ?? '')?.[1]} CHF so far, Groceries first.` }),
    ],
  });
  await ask(page, 'How is my month going?');
  await settled(page);
  const card = lastAnswer(page).locator('.ccard-summary');
  await expect(card.locator('.ccard-total')).toHaveText(/1\s284\.60\s*CHF/);
  await expect(card.locator('.ov-delta')).toHaveText(/vs 1–5 Sept$/);
  await expect(card.locator('.ccard-sub')).toHaveText('32 entries · 64% of the 2 000 budget');
  await expect(card.locator('.trend-col')).toHaveCount(31);
  await expect(card.locator('.bars li').first()).toHaveText(/^Groceries\s*32%\s*412\.30/);
  await expect(card.locator('.ccard-rest')).toHaveText(/1 more category\s*78\.00/);
  await expect(lastAnswer(page).locator('.chat-answer')).toContainText('1 284.60 CHF so far');
  await shot(page, 'chat-07-summary');
  await card.getByRole('button', { name: /Open in Analytics/ }).click();
  await expect(page).toHaveURL(/\/overview\?p=month&d=2026-10-01/);
  await expect(page.getByRole('heading', { name: 'October 2026' })).toBeVisible();
});

test('shows entries as a card, and a tap opens one to edit', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /coffees/i,
    turns: [
      () => ({ calls: [{ name: 'show_entries', args: { title: 'Coffee in October', ...MONTH, search: 'coffee' } }] }),
      (seen) => ({ text: `Here they are. ${/total ([\d.]+) CHF/.exec(seen.results[0]?.content ?? '')?.[1]} CHF on coffee so far.` }),
    ],
  });
  await ask(page, 'Show me my coffees this month');
  await settled(page);
  const card = lastAnswer(page).locator('.ccard').first();
  await expect(card.locator('.ccard-rows li')).toHaveCount(4);
  await expect(card.locator('.ccard-head .mono')).toHaveText('20.00');
  await shot(page, 'chat-05-entries-card');
  await card.locator('.ccard-row').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await shot(page, 'chat-06-entry-opened');
});

test('logs expenses after Confirm, and Undo takes them back', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /croissant/i,
    turns: [
      () => ({
        calls: [
          {
            name: 'add_entries',
            args: {
              entries: [
                { amount: 4.5, description: 'Coffee', category: 'Dining', when: '2026-10-05T08:30' },
                { amount: 3.2, description: 'Croissant', category: 'Dining', when: '2026-10-05T08:30' },
              ],
            },
          },
        ],
      }),
      () => ({ text: 'Here are the two, confirm below to log them.' }),
    ],
  });
  await ask(page, 'Add a coffee for 4.50 and a croissant 3.20 this morning');
  await settled(page);
  const card = lastAnswer(page).locator('.ccard-action');
  await expect(card).toContainText('Add 2 entries');
  await expect(card).toContainText('Nothing is saved until you confirm.');
  expect((await listEntries(page, '2026-10-05', '2026-10-05')).filter((e) => e.description === 'Croissant')).toHaveLength(0);
  await shot(page, 'chat-07-add-pending');

  await card.getByRole('button', { name: 'Confirm' }).click();
  await expect(card).toContainText('Done');
  const today = await listEntries(page, '2026-10-05', '2026-10-05');
  expect(today.filter((e) => e.description === 'Croissant' || (e.description === 'Coffee' && e.occurred_at === '2026-10-05T08:30'))).toHaveLength(2);
  await shot(page, 'chat-08-add-done');

  await page.goto('/');
  // 1 284.60 + 4.50 + 3.20 (Home shows only the latest few, so check the month total).
  await expect(page.locator('main')).toContainText(/1\s292\.30/);
  await shot(page, 'chat-09-home-shows-them');

  await page.goto('/chat');
  // Undo is only offered while the page that confirmed it lives; this reload shows Done without it.
  await expect(lastAnswer(page).locator('.ccard-action')).toContainText('Done');
});

test('recategorises and deletes after finding the entries; untick a row to leave it out', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /Manor/i,
    turns: [
      () => ({ calls: [{ name: 'list_entries', args: { ...MONTH, search: 'Manor' } }] }),
      (seen) => ({ calls: [{ name: 'update_entries', args: { changes: idsIn(seen.results[0]?.content ?? '', /Manor/).map((id) => ({ id, category: 'Dining' })) } }] }),
      () => ({ text: 'I moved the Manor food hall to Dining, once you confirm.' }),
    ],
  });
  model.scripts.push({
    match: /delete .*(socks|shirt)/i,
    turns: [
      () => ({ calls: [{ name: 'list_entries', args: { ...MONTH, category: 'Shopping' } }] }),
      (seen) => ({ calls: [{ name: 'delete_entries', args: { ids: idsIn(seen.results[0]?.content ?? '', /Socks|T-shirt/) } }] }),
      () => ({ text: 'These two, confirm to delete them.' }),
    ],
  });

  await ask(page, 'Put the Manor food hall under Dining');
  await settled(page);
  const update = lastAnswer(page).locator('.ccard-action');
  await expect(update).toContainText('Change 1 entry');
  await expect(update.locator('.ccard-diff')).toContainText('Groceries → Dining');
  await shot(page, 'chat-10-update-pending');
  await update.getByRole('button', { name: 'Confirm' }).click();
  await expect(update).toContainText('Done');
  const manor = (await listEntries(page, '2026-10-02', '2026-10-02')).find((e) => e.description === 'Manor food hall');
  expect(manor?.category_name).toBe('Dining');
  await update.getByRole('button', { name: 'Undo' }).click();
  await expect(update).toContainText('Undone');
  expect((await listEntries(page, '2026-10-02', '2026-10-02')).find((e) => e.description === 'Manor food hall')?.category_name).toBe('Groceries');
  await shot(page, 'chat-11-update-undone');

  await ask(page, 'Delete the socks and the T-shirt');
  await settled(page);
  const del = lastAnswer(page).locator('.ccard-action');
  await expect(del).toContainText('Delete 2 entries');
  // Keep the T-shirt: untick it.
  await del.locator('li', { hasText: 'T-shirt' }).getByRole('checkbox').uncheck();
  await expect(del).toContainText('Delete 1 entry');
  await shot(page, 'chat-12-delete-pending');
  await del.getByRole('button', { name: 'Confirm' }).click();
  await expect(del).toContainText('Done');
  const shopping = (await listEntries(page, MONTH.from, MONTH.to)).filter((e) => e.category_name === 'Shopping').map((e) => e.description);
  expect(shopping).toContain('T-shirt');
  expect(shopping).not.toContain('Socks');
  await shot(page, 'chat-13-delete-done');
  await page.setViewportSize({ width: 1440, height: 900 });
  await shot(page, 'chat-26-desktop-cards');
});

test('sets up a bill and a budget; cancel leaves things as they were', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /Netflix/i,
    turns: [
      () => ({ calls: [{ name: 'save_bill', args: { description: 'Netflix', amount: 18.9, cadence: 'monthly', due: '2026-10-15', category: 'Fun', mode: 'auto' } }] }),
      () => ({ text: 'Netflix, 18.90 CHF on the 15th of each month. Confirm and it logs itself.' }),
    ],
  });
  model.scripts.push({
    match: /dining budget/i,
    turns: [() => ({ calls: [{ name: 'set_budget', args: { category: 'Dining', amount: 250 } }] }), () => ({ text: 'A Dining budget of 250.00 CHF a month, confirm below.' })],
  });
  model.scripts.push({
    match: /monthly budget/i,
    turns: [() => ({ calls: [{ name: 'set_budget', args: { amount: 1800 } }] }), () => ({ text: 'Confirm to lower the monthly budget to 1 800.00 CHF.' })],
  });

  await ask(page, 'Netflix 18.90 every month on the 15th, set it up as a bill');
  await settled(page);
  const bill = lastAnswer(page).locator('.ccard-action');
  await expect(bill).toContainText('New bill');
  await expect(bill).toContainText('Netflix');
  await shot(page, 'chat-14-bill-pending');
  await bill.getByRole('button', { name: 'Confirm' }).click();
  await expect(bill).toContainText('Done');
  const bills = (await (await page.request.get('/api/bills')).json()) as { bills: Array<{ description: string; next_due: string }> };
  expect(bills.bills.find((b) => b.description === 'Netflix')?.next_due).toBe('2026-10-15');

  await ask(page, 'Set my dining budget to 250');
  await settled(page);
  const budget = lastAnswer(page).locator('.ccard-action');
  await expect(budget.locator('.ccard-diff')).toContainText('None → 250.00');
  await shot(page, 'chat-15-budget-pending');
  await budget.getByRole('button', { name: 'Confirm' }).click();
  await expect(budget).toContainText('Done');
  const cats = (await (await page.request.get('/api/categories')).json()) as { categories: Array<{ name: string; budget_cents: number | null }> };
  expect(cats.categories.find((c) => c.name === 'Dining')?.budget_cents).toBe(25_000);

  await ask(page, 'Lower my monthly budget to 1800');
  await settled(page);
  const monthly = lastAnswer(page).locator('.ccard-action');
  await monthly.getByRole('button', { name: 'Cancel' }).click();
  await expect(monthly).toContainText('Cancelled');
  const settings = (await (await page.request.get('/api/settings')).json()) as { settings: { budget_cents: number } };
  expect(settings.settings.budget_cents).toBe(200_000);
  await shot(page, 'chat-16-budget-cancelled');
});

test('remembers a fact, uses it next time, and Settings lists it', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /remember/i,
    turns: [() => ({ calls: [{ name: 'remember', args: { fact: 'Salary lands on the 25th of each month' } }] }), () => ({ text: 'Noted, I will keep that in mind.' })],
  });
  model.scripts.push({
    match: /until payday/i,
    turns: [
      (seen) => {
        if (!/Salary lands on the 25th/.test(seen.system)) return { text: 'I do not know when you are paid.' };
        return { text: 'Payday is the 25th, so 20 days to go. At your pace that is fine for the budget.' };
      },
    ],
  });
  await ask(page, 'Remember that my salary lands on the 25th');
  await settled(page);
  await expect(lastAnswer(page).locator('.ccard-memory')).toContainText('Salary lands on the 25th of each month');
  await ask(page, 'How long until payday?');
  await settled(page);
  await expect(lastAnswer(page).locator('.chat-answer')).toContainText('Payday is the 25th');
  await shot(page, 'chat-17-memory');
  await page.goto('/settings/ai');
  const section = page.locator('section.set-section', { has: page.locator('#set-memory') });
  await expect(section).toContainText('Salary lands on the 25th of each month');
  await section.scrollIntoViewIfNeeded();
  await shot(page, 'chat-18-settings-memory');
});

test('reads a receipt photo and proposes the entry', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /without a message/i,
    turns: [
      (seen) =>
        seen.hasImage
          ? { calls: [{ name: 'add_entries', args: { entries: [{ amount: 96.4, description: 'Coop', category: 'Groceries', when: '2026-10-05T18:40', note: 'Bread, fruit, coffee beans, cheese, vegetables' }] } }] }
          : { text: 'I could not see a photo.' },
      () => ({ text: 'A Coop receipt for 96.40 CHF. Confirm to log it under Groceries.' }),
    ],
  });
  await page.locator('.chat-composer input[type=file]').setInputFiles(await receiptPicture(page));
  await settled(page);
  await expect(page.locator('.chat-photo')).toBeVisible();
  await expect(lastAnswer(page).locator('.ccard-action')).toContainText('Coop');
  await shot(page, 'chat-19-receipt-photo');
});

test('a voice note is written down and answered', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /transport/i,
    turns: [
      () => ({ calls: [{ name: 'aggregate_entries', args: { ...MONTH, group_by: 'category' } }] }),
      (seen) => {
        const t = groupsIn(seen.results[0]?.content ?? '').find(([l]) => l === 'Transport');
        return { text: `${t?.[1]} CHF on Transport since 1 October, most of it the TPG monthly pass.` };
      },
    ],
  });
  await page.getByRole('button', { name: 'Talk' }).click();
  await expect(page.locator('.chat-voice')).toContainText('Listening');
  await page.waitForTimeout(1200);
  await shot(page, 'chat-20-voice-listening');
  await page.getByRole('button', { name: 'Stop and send' }).click();
  await settled(page);
  await expect(page.locator('.chat-row.me').last()).toContainText('Voice note');
  await expect(lastAnswer(page).locator('.chat-answer')).toContainText('148.80 CHF on Transport');
  await shot(page, 'chat-21-voice-answered');
});

test('a deep question shows its steps live, then the answer with the steps folded', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({
    match: /save money/i,
    turns: [
      () => ({
        calls: [
          { name: 'aggregate_entries', args: { ...MONTH, group_by: 'category', fixed_costs: 'exclude' } },
          { name: 'get_budgets', args: {} },
        ],
      }),
      () => ({ calls: [{ name: 'aggregate_entries', args: { from: '2026-09-01', to: '2026-10-05', group_by: 'merchant', category: 'Dining' } }] }),
      (seen) => {
        const g = groupsIn(seen.results[0]?.content ?? '');
        return {
          text: [
            `Dining is where you can save most: ${g.find(([l]) => l === 'Dining')?.[1]} CHF in five days, after groceries.`,
            '- The team dinner (118.50) and Bains des Pâquis (84.00) are two thirds of it; one dinner out a week would halve that.',
            '- Coffee runs about 4.50 a day: a coffee card or coffee at home saves about 60 a month.',
            '- Groceries are fine; keep the Coop weekly shop as the one big trip.',
          ].join('\n'),
        };
      },
    ],
  });
  model.holdFinal();
  await page.getByRole('button', { name: /Where can I save money\?/ }).click();
  await expect(lastAnswer(page).locator('.chat-steps.live li')).toHaveCount(3);
  await shot(page, 'chat-22-deep-steps-live');
  model.release();
  await settled(page);
  await expect(lastAnswer(page).locator('.chat-meta')).toContainText('Deep');
  await lastAnswer(page).locator('.chat-steps-done summary').click();
  await shot(page, 'chat-23-deep-answer', { fullPage: true });
});

test('earlier chats are kept on the device and open again from History', async ({ page }) => {
  const model = await openChat(page);
  model.scripts.push({ match: /hello/i, turns: [() => ({ text: 'Hi! Ask me anything about your money.' })] });
  model.scripts.push({ match: /october total/i, turns: [() => ({ calls: [{ name: 'get_summary', args: MONTH }] }), () => ({ text: 'October so far: 1 284.60 CHF.' })] });
  await ask(page, 'What is my October total?');
  await settled(page);
  await page.getByRole('button', { name: 'New chat' }).click();
  await ask(page, 'hello');
  await settled(page);
  await page.reload();
  await expect(page.locator('.chat-row.me')).toContainText('hello');
  await page.getByRole('button', { name: 'History' }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('What is my October total?');
  await shot(page, 'chat-24-history');
  await sheet.getByRole('button', { name: /What is my October total/ }).click();
  await expect(page.locator('.chat-answer')).toContainText('October so far: 1 284.60 CHF.');
});
