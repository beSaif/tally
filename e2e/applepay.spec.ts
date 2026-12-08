/**
 * Apple Pay through a Shortcuts automation, end to end: set it up in Settings, then payments the
 * shortcut sends (posted here as it would) wait on Home or open the confirm sheet.
 * Screenshots: e2e/__screenshots__/applepay-*.png. The clock is Monday 5 October 2026, 20:14.
 */
import { expect, test, type Page } from '@playwright/test';
import type { PaymentIncoming, PaymentLink } from '../src/shared/api';
import { listEntries, prepare, shot, signUp } from './support/fixtures';

/** What the shortcut does: POST the payment to the person's link, without a session. */
async function shortcutSends(page: Page, url: string, payment: Record<string, unknown>): Promise<PaymentIncoming> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payment) });
  expect(res.ok, await res.clone().text()).toBe(true);
  return (await res.json()) as PaymentIncoming;
}

async function linkOf(page: Page): Promise<string> {
  const link = (await (await page.request.get('/api/payments/link')).json()) as PaymentLink;
  expect(link.url).toBeTruthy();
  return link.url ?? '';
}

test('set up in Settings, then queued payments are logged from Home', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true } });
  await page.goto('/settings');

  const section = page.locator('section[aria-labelledby="set-applepay"]');
  await section.scrollIntoViewIfNeeded();
  await expect(section.locator('.pay-setup')).toHaveCount(0);
  await section.getByRole('switch', { name: 'Review on Home' }).click();
  await expect(section.getByText('Set up on iPhone, once')).toBeVisible();
  await expect(section.getByRole('button', { name: 'Copy your Tally link' })).toBeEnabled();
  await section.getByRole('button', { name: 'Copy your Tally link' }).click();
  await expect(section.getByRole('button', { name: 'Copied ✓' })).toBeVisible();
  const url = await linkOf(page);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);
  await shot(page, 'applepay-settings', { fullPage: true });

  expect(await shortcutSends(page, url, { merchant: 'Coop Pronto', amount: 'CHF 23.40', card: 'Visa', at: '2026-10-05T18:02:00+02:00' })).toEqual({ saved: true, open_url: null });
  await shortcutSends(page, url, { merchant: 'Café du Lac', amount: '4.50' });

  // The setup shows it works.
  await page.reload();
  await expect(page.locator('.pay-working')).toContainText('Working');

  await page.goto('/');
  const card = page.locator('.pay-card');
  await expect(card).toContainText('2 Apple Pay payments to review');
  await expect(card).toContainText('Coop Pronto');
  await expect(card).toContainText('18:02 · Visa');
  await shot(page, 'applepay-home');

  await card.getByRole('button', { name: /^Coop Pronto/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('Apple Pay');
  await expect(sheet).toContainText('23.40');
  await expect(sheet).not.toContainText('Coffee');
  await shot(page, 'applepay-confirm');
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(card).toContainText('1 Apple Pay payment to review');
  const entries = await listEntries(page, '2026-10-01', '2026-10-31');
  expect(entries.map((e) => [e.amount_cents, e.occurred_at])).toEqual([[2_340, '2026-10-05T18:02']]);

  await card.getByRole('button', { name: 'Dismiss Café du Lac' }).click();
  await expect(card).toHaveCount(0);
  expect(await listEntries(page, '2026-10-01', '2026-10-31')).toHaveLength(1);
});

test('"Open Tally to confirm": the page the shortcut opens goes straight to the sheet', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true, apple_pay: { open: true } } });
  const { url } = (await (await page.request.post('/api/payments/link')).json()) as PaymentLink;
  const res = await shortcutSends(page, url ?? '', { merchant: 'SBB', amount: 'CHF 22.80' });
  expect(res.saved).toBe(false);
  const open = new URL(res.open_url ?? '');
  await page.goto(open.pathname + open.search);
  const sheet = page.getByRole('dialog');
  await expect(sheet).toContainText('22.80');
  await expect(page).toHaveURL(/\/$/);
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.entries')).toContainText('22.80');
});

test('a payment link while opening is off only says so', async ({ page }) => {
  await prepare(page, { withKey: true });
  await signUp(page, { settings: { setup_complete: true } });
  await page.goto('/?pay=1&merchant=SBB&amount=22.80');
  await expect(page.getByRole('status')).toContainText('Opening payments is off');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});
