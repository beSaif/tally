/** Apple Pay links (src/app/lib/payments.ts): what a `?pay=1&…` link holds, and the AI's text. */
import { describe, expect, it, vi } from 'vitest';
import { signal } from '@preact/signals';

vi.mock('@app/lib/store', () => ({ settings: signal(null), user: signal(null) }));
vi.mock('@app/lib/api', () => ({ api: {} }));
import { captureOfPayment, paymentFromQuery, paymentText, wallClockMinute } from '@app/lib/payments';

const now = new Date(2026, 11, 8, 18, 5);

describe('payment links', () => {
  it('reads merchant, amount, card, time and queued id', () => {
    const q = new URLSearchParams({ pay: '1', merchant: ' Coop ', amount: 'CHF 23.40', card: 'Visa', at: '2026-12-08T14:32', pid: '0b6e5a3c-1d2f-4c3b-9a8e-7f6d5c4b3a21' });
    expect(paymentFromQuery(q, now)).toEqual({ id: '0b6e5a3c-1d2f-4c3b-9a8e-7f6d5c4b3a21', merchant: 'Coop', amount: 'CHF 23.40', card: 'Visa', at: '2026-12-08T14:32' });
  });

  it('falls back to now without a usable time, and ignores a bad id', () => {
    const q = new URLSearchParams({ pay: '1', merchant: 'SBB', amount: '22.80', at: 'noon', pid: '../x' });
    expect(paymentFromQuery(q, now)).toEqual({ id: null, merchant: 'SBB', amount: '22.80', card: null, at: '2026-12-08T18:05' });
  });

  it('is no payment without pay=1, a merchant and an amount', () => {
    expect(paymentFromQuery(new URLSearchParams({ merchant: 'Coop', amount: '1' }), now)).toBeNull();
    expect(paymentFromQuery(new URLSearchParams({ pay: '1', amount: '1' }), now)).toBeNull();
    expect(paymentFromQuery(new URLSearchParams({ pay: '1', amount: '' }), now)).toBeNull();
    // The whole payment as text, no amount of its own: still a payment.
    expect(paymentFromQuery(new URLSearchParams({ pay: '1', merchant: 'Coop CHF 4.50' }), now)?.merchant).toBe('Coop CHF 4.50');
  });

  it('keeps the wall-clock minute of an ISO time', () => {
    expect(wallClockMinute('2026-12-08T14:32:00+01:00')).toBe('2026-12-08T14:32');
    expect(wallClockMinute('2026-12-08 07:05')).toBe('2026-12-08T07:05');
    expect(wallClockMinute('2026-13-08T07:05')).toBeNull();
    expect(wallClockMinute(null)).toBeNull();
  });

  it('a queued payment without a time counts from when it arrived', () => {
    const p = captureOfPayment({ id: 'x', merchant: 'Coop', amount: '5', card: null, occurred_at: null, created_at: now.getTime() });
    expect(p.at).toBe('2026-12-08T18:05');
    expect(paymentText(p)).toBe('Coop 5');
    expect(paymentText({ merchant: 'Coop CHF 5', amount: '' })).toBe('Coop CHF 5');
  });
});
