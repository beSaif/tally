/**
 * The capture sheet (spec §3.4–3.5, design A.2 + C.2) in every state, against the real API:
 * voice (tap, then Stop & send in the composer), text, batch, photo, edit mode, nothing parsed, errors, and the
 * entry sheet (§3.7). Screenshots of each state go to e2e/__screenshots__/capture-*.png.
 */
import { expect, test, type Page } from '@playwright/test';
import { designAccount, listEntries, prepare, receiptPicture, shot, tapMic } from './support/fixtures';
import { BATCH_TEXT, VOICE_TRANSCRIPT, type MockGemini } from './support/mock-gemini';

const composer = (page: Page) => page.getByLabel('Describe an expense');
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'New expense' });

async function logText(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press('Enter');
}

async function home(page: Page): Promise<{ gemini: MockGemini }> {
  const { gemini } = await prepare(page, { withKey: true });
  await designAccount(page);
  await page.goto('/');
  await expect(page.locator('.hero .hero-num')).toHaveText('1 284.60');
  return { gemini };
}

test('voice: tap the mic, Stop & send, then confirm (A.2)', async ({ page }) => {
  const { gemini } = await home(page);
  const sheet = sheetOf(page);
  const strip = page.locator('.composer .chat-voice');
  await tapMic(page);
  // Listening happens in the composer itself, as in chat: no sheet until there is a note.
  await expect(strip.getByText(/Listening… 0:0[1-9]/)).toBeVisible();
  await expect(sheet).toBeHidden();
  await shot(page, 'capture-01-recording');

  gemini.hold();
  await strip.getByRole('button', { name: 'Stop & send' }).click();
  await expect(strip.getByText('Writing down what you said…')).toBeVisible();
  await expect(sheet).toBeHidden();
  await shot(page, 'capture-04-thinking-voice');
  gemini.release();

  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  await expect(sheet.locator('.quote')).toHaveText(`“${VOICE_TRANSCRIPT}”`);
  await expect(sheet.locator('.kv .amount')).toHaveText('21.00 CHF');
  await expect(sheet.getByText('Dinner, Bains des Pâquis')).toBeVisible();
  await expect(sheet.getByText('Today, 20:14')).toBeVisible();
  await expect(sheet.getByText('Split with Léa · 42.00 total')).toBeVisible();
  await shot(page, 'capture-05-voice-result');
  const audio = gemini.generateBodies.at(-1)?.contents?.[0]?.parts?.[0]?.inlineData;
  expect(audio?.mimeType).toBe('audio/wav');
  expect(Buffer.from(audio?.data ?? '', 'base64').subarray(0, 4).toString()).toBe('RIFF');

  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(sheet.getByLabel('Amount')).toHaveValue('21.00');
  await shot(page, 'capture-06-voice-edit');
  await sheet.getByLabel('Amount').fill('21,50');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  const saved = (await listEntries(page, '2026-10-05', '2026-10-05')).find((e) => e.source === 'voice' && e.description.startsWith('Dinner'));
  expect(saved).toMatchObject({ amount_cents: 2150, category_name: 'Dining', note: 'Split with Léa · 42.00 total', occurred_at: '2026-10-05T20:14' });
  await expect(page.locator('.entries li.fresh')).toContainText('21.50');
});

test('voice: Cancel drops the note, and a press held down still waits for Stop & send', async ({ page }) => {
  const { gemini } = await home(page);
  const sheet = sheetOf(page);
  const strip = page.locator('.composer .chat-voice');
  await tapMic(page);
  await expect(strip.getByRole('button', { name: 'Stop & send' })).toBeVisible();
  await strip.getByRole('button', { name: 'Cancel' }).click();
  await expect(strip).toBeHidden();
  await expect(sheet).toBeHidden();
  expect(gemini.generateBodies).toHaveLength(0);

  // Holding the mic and letting go does not send: only Stop & send does.
  const mic = page.getByRole('button', { name: 'Record a voice note' });
  const box = await mic.boundingBox();
  if (!box) throw new Error('mic not visible');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(1200);
  await page.mouse.up();
  await page.waitForTimeout(600);
  await expect(strip.getByText(/Listening/)).toBeVisible();
  await strip.getByRole('button', { name: 'Stop & send' }).click();
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});

test('voice: × while the note is worked on cancels it, and nothing is logged', async ({ page }) => {
  const { gemini } = await home(page);
  const sheet = sheetOf(page);
  const strip = page.locator('.composer .chat-voice');
  await tapMic(page);
  await page.waitForTimeout(700);
  gemini.hold();
  await strip.getByRole('button', { name: 'Stop & send' }).click();
  await expect(strip.getByText('Writing down what you said…')).toBeVisible();
  await strip.getByRole('button', { name: 'Cancel' }).click();
  await expect(strip).toBeHidden();
  gemini.release();
  await page.waitForTimeout(300);
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('button', { name: 'Record a voice note' })).toBeVisible();
});

test('text: thinking, one entry, edit and cancel, save; Escape and the focus trap', async ({ page }) => {
  const { gemini } = await home(page);
  const sheet = sheetOf(page);
  gemini.hold();
  await logText(page, 'Dinner at Bains des Pâquis with Léa, 42 francs, we split it');
  const strip = page.locator('.composer .chat-voice');
  await expect(strip.getByText('Reading…')).toBeVisible();
  await expect(sheet).toBeHidden();
  await shot(page, 'capture-07-thinking-text');
  // × cancels the request; the typed text stays in the composer.
  await strip.getByRole('button', { name: 'Cancel' }).click();
  await expect(strip).toBeHidden();
  gemini.release();
  await expect(sheet).toBeHidden();
  await expect(composer(page)).toHaveValue('Dinner at Bains des Pâquis with Léa, 42 francs, we split it');

  await composer(page).press('Enter');
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  await expect(sheet.getByText('You wrote')).toBeVisible();
  await expect(composer(page)).toHaveValue('');
  await shot(page, 'capture-08-text-single');

  // Focus stays in the sheet.
  await expect(sheet).toBeFocused();
  for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
  expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Shift+Tab');
  expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true);

  // Edit, change things, Cancel: the parsed values come back.
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await sheet.getByLabel('Amount').fill('99');
  await sheet.getByRole('radio', { name: 'Fun' }).click();
  await shot(page, 'capture-09-text-edit');
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(sheet.locator('.kv .amount')).toHaveText('21.00 CHF');
  await expect(sheet.getByText('Dining', { exact: true })).toBeVisible();

  // Escape closes without saving and gives the text back.
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(composer(page)).toHaveValue('Dinner at Bains des Pâquis with Léa, 42 francs, we split it');
  await composer(page).press('Enter');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(composer(page)).toHaveValue('');
  await expect(page.locator('.hero .hero-num')).toHaveText('1 305.60');
});

test('batch: three entries, untick one, edit all, log two (C.2)', async ({ page }) => {
  await home(page);
  const sheet = sheetOf(page);
  await logText(page, BATCH_TEXT);
  await expect(sheet.getByText('3 entries found')).toBeVisible();
  await expect(sheet.getByRole('checkbox')).toHaveCount(3);
  await expect(sheet.locator('.total')).toHaveText('50.20 CHF');
  await shot(page, 'capture-10-batch');
  await sheet.getByRole('checkbox', { name: 'Include Coffee' }).click();
  await expect(sheet.locator('.total')).toHaveText('46.20 CHF');
  await expect(sheet.getByRole('button', { name: 'Log 2 entries' })).toBeVisible();
  await shot(page, 'capture-11-batch-unticked');

  // Tapping a row's text opens just that row for editing.
  await sheet.getByRole('button', { name: 'Edit Coop' }).click();
  await expect(sheet.locator('.feed-edit')).toHaveCount(1);
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(sheet.locator('.feed-edit')).toHaveCount(3);
  await sheet.locator('.feed-edit').first().getByLabel('What').fill('Coop Plainpalais');
  await sheet.locator('.feed-edit').first().getByLabel('Amount').fill('23.90');
  await expect(sheet.locator('.total')).toHaveText('46.70 CHF');
  await shot(page, 'capture-12-batch-edit');
  await sheet.getByRole('button', { name: 'Log 2 entries' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.entries li.fresh')).toHaveCount(2);
  const today = await listEntries(page, '2026-10-05', '2026-10-05');
  expect(today.find((e) => e.description === 'Coop Plainpalais')).toMatchObject({ amount_cents: 2390, category_name: 'Groceries' });
  expect(today.find((e) => e.description === 'Train → Lausanne')).toMatchObject({ amount_cents: 2280, note: '½ fare' });
  expect(today.some((e) => e.description === 'Coffee' && e.occurred_at === '2026-10-05T20:14')).toBe(false);
});

test('editing with the keyboard up: the sheet fits above it, scrolls, and the page stays put', async ({ page }) => {
  await home(page);
  const sheet = sheetOf(page);
  // Home is short now that the full list has its own page: make room to scroll, so the test can
  // tell whether the sheet lets the page move underneath it.
  await page.evaluate(() => {
    document.body.style.minHeight = '2000px';
    window.scrollTo(0, 200);
  });
  expect(await page.evaluate(() => window.scrollY)).toBe(200);
  await logText(page, BATCH_TEXT);
  await sheet.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(sheet.getByLabel('Amount').first()).toBeVisible();

  // What iOS reports with the keyboard open: only 360px of the screen are left above it.
  await page.evaluate(() => {
    document.documentElement.style.setProperty('--vvh', '360px');
    document.documentElement.style.setProperty('--kb', '484px');
  });
  const box = await sheet.boundingBox();
  expect(box?.y).toBeGreaterThanOrEqual(0);
  expect(box?.height).toBeLessThanOrEqual(360);
  // Taller than that, so it scrolls itself: the last field and the buttons can be reached.
  expect(await sheet.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await sheet.getByRole('button', { name: /Log \d entries/ }).scrollIntoViewIfNeeded();
  await expect(sheet.getByRole('button', { name: /Log \d entries/ })).toBeInViewport();

  // A vertical swipe on the dim, or past the end of the sheet, is not handed to the page.
  const swipe = (selector: string, from: number, to: number) =>
    page.evaluate(
      ([selector, from, to]) => {
        const el = document.querySelector(selector as string) as HTMLElement;
        const touch = (y: number) => new Touch({ identifier: 1, target: el, clientX: 100, clientY: y });
        el.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(from as number)], bubbles: true, cancelable: true }));
        const move = new TouchEvent('touchmove', { touches: [touch(to as number)], bubbles: true, cancelable: true });
        el.dispatchEvent(move);
        return move.defaultPrevented;
      },
      [selector, from, to],
    );
  expect(await swipe('.dim', 300, 400)).toBe(true);
  await sheet.evaluate((el) => (el.scrollTop = el.scrollHeight));
  expect(await swipe('.sheet .total-row', 500, 400)).toBe(true); // at the bottom already
  expect(await swipe('.sheet .total-row', 400, 500)).toBe(false); // back up: the sheet scrolls
  expect(await page.evaluate(() => window.scrollY)).toBe(200);
});

test('photo: a receipt picture, thumbnail while reading, then save', async ({ page }) => {
  const { gemini } = await home(page);
  const sheet = sheetOf(page);
  gemini.hold();
  await page.locator('input[type=file]').setInputFiles(await receiptPicture(page));
  const strip = page.locator('.composer .chat-voice');
  await expect(strip.getByText('Reading…')).toBeVisible();
  await expect(strip.locator('img.composer-thumb')).toBeVisible();
  await expect(sheet).toBeHidden();
  await shot(page, 'capture-13-thinking-photo');
  gemini.release();
  await expect(sheet.getByText('Coop weekly shop')).toBeVisible();
  await shot(page, 'capture-14-photo-result');
  const image = gemini.generateBodies.at(-1)?.contents?.[0]?.parts?.[0]?.inlineData;
  expect(image?.mimeType).toBe('image/jpeg');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  const saved = (await listEntries(page, '2026-10-05', '2026-10-05')).find((e) => e.source === 'photo');
  expect(saved).toMatchObject({ amount_cents: 9640, description: 'Coop weekly shop', note: 'Bread, fruit, coffee beans' });
});

test('nothing parsed: Type it puts the text back in the composer', async ({ page }) => {
  await home(page);
  const sheet = sheetOf(page);
  await logText(page, 'lunch with Léa');
  await expect(sheet.getByText('I could not find an amount in that.')).toBeVisible();
  await shot(page, 'capture-15-nothing-parsed');
  await sheet.getByRole('button', { name: 'Type it' }).click();
  await expect(sheet).toBeHidden();
  await expect(composer(page)).toHaveValue('lunch with Léa');
  await expect(composer(page)).toBeFocused();
});

test('errors: quota, rejected key, no connection, unreadable answer, offline save, microphone', async ({ page, context }) => {
  const { gemini } = await home(page);
  const sheet = sheetOf(page);

  gemini.failNext(429, 'Resource has been exhausted (e.g. check quota).');
  await logText(page, 'coffee 4');
  await expect(sheet.getByRole('alert')).toHaveText('The AI provider is out of requests for now. Try again in a minute.');
  await shot(page, 'capture-16-error-quota');
  await sheet.getByRole('button', { name: 'Try again' }).click();
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  await page.keyboard.press('Escape');

  gemini.dropNext();
  await composer(page).press('Enter');
  // No connection: it can be kept for later (e2e/offline.spec.ts); typed text keeps "Close".
  await expect(sheet.getByRole('alert')).toHaveText('No connection to the AI provider. Keep this and Tally reads it once it can.');
  await expect(sheet.getByRole('button', { name: 'Keep for later' })).toBeVisible();
  await shot(page, 'capture-17-error-network');
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(composer(page)).toHaveValue('coffee 4');

  gemini.answerNext('Sorry, I cannot help with that.');
  await composer(page).press('Enter');
  await expect(sheet.getByRole('alert')).toHaveText('The AI answered something I could not read.');
  await sheet.getByRole('button', { name: 'Close' }).click();

  // Saving while offline: it waits on this device as pending and syncs once back online.
  await composer(page).press('Enter');
  await expect(sheet.getByText('Parsed by AI')).toBeVisible();
  await context.setOffline(true);
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.locator('.toast')).toHaveText("Saved on this device. Syncs when you're back online.");
  await expect(page.locator('.entries li.pending')).toContainText('Coffee');
  await shot(page, 'capture-18-save-offline');
  await context.setOffline(false);
  await expect(page.locator('.entries li.pending')).toHaveCount(0);

  gemini.failNext(400, 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID');
  await logText(page, 'coffee 4');
  await expect(sheet.getByRole('alert')).toHaveText('The AI provider rejected your key. Check it in Settings.');
  await shot(page, 'capture-19-error-key');
  await sheet.getByRole('link', { name: 'Open Settings →' }).click();
  await expect(page).toHaveURL(/\/settings\/ai$/);
});

test.describe('without microphone permission', () => {
  test('explains how to allow it', async ({ page }) => {
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
    });
    await home(page);
    await tapMic(page);
    await expect(sheetOf(page).getByRole('alert')).toHaveText('Tally needs the microphone. Allow it in your browser settings.');
    await shot(page, 'capture-20-error-mic');
  });
});

test.describe('a microphone that cannot start', () => {
  test('says so, and Escape, Close and Try again still work', async ({ page }) => {
    // What a browser reports when the device is busy or fails to open (not a cancel of ours).
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Starting audio failed', 'AbortError'));
    });
    await home(page);
    const sheet = sheetOf(page);
    await tapMic(page);
    await expect(sheet.getByRole('alert')).toHaveText('The microphone could not start.');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    await tapMic(page);
    await sheet.getByRole('button', { name: 'Try again' }).click();
    await expect(sheet.getByRole('alert')).toHaveText('The microphone could not start.');
    await sheet.getByRole('button', { name: 'Close' }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('button', { name: 'Record a voice note' })).toBeVisible();
  });
});

test('entry sheet: edit, delete with confirm, undo (§3.7)', async ({ page }) => {
  await home(page);
  const row = page.locator('.entries li', { hasText: 'Migros lunch' });
  await row.click();
  const sheet = page.getByRole('dialog', { name: 'Edit entry' });
  await expect(sheet.getByLabel('Amount')).toHaveValue('14.90');
  await expect(sheet.getByRole('radio', { name: 'Groceries' })).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByLabel('When')).toHaveValue('2026-10-05T12:40');
  await shot(page, 'entry-01-edit');
  await sheet.getByLabel('Amount').fill('16.40');
  await sheet.getByLabel('What').fill('Migros lunch, two');
  await sheet.getByRole('radio', { name: 'Other' }).click();
  // Late yesterday, so it is still among the latest entries Home shows.
  await sheet.getByLabel('When').fill('2026-10-04T21:00');
  await sheet.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet).toBeHidden();
  const moved = page.locator('.entries li', { hasText: 'Migros lunch, two' });
  await expect(moved).toContainText('Other');
  await expect(moved).toContainText('16.40');
  // It moved to yesterday's group.
  await expect(page.locator('section.day').nth(1)).toContainText('Migros lunch, two');
  const [edited] = (await listEntries(page, '2026-10-04', '2026-10-04')).filter((e) => e.description === 'Migros lunch, two');
  expect(edited).toMatchObject({ amount_cents: 1640, category_id: null, occurred_at: '2026-10-04T21:00' });

  await moved.click();
  await sheet.getByRole('button', { name: 'Delete entry' }).click();
  await expect(sheet.getByText('Delete this entry?')).toBeVisible();
  await shot(page, 'entry-02-delete-confirm');
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(sheet.getByLabel('Amount')).toBeVisible();
  await sheet.getByRole('button', { name: 'Delete entry' }).click();
  await sheet.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(moved).toHaveCount(0);
  await expect(page.locator('.toast')).toContainText('Entry deleted');
  await shot(page, 'entry-03-undo-toast');
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(moved).toContainText('16.40');
});
