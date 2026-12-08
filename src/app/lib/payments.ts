/**
 * Apple Pay payments from an iOS Shortcuts "Transaction" automation, in the two ways Settings can
 * turn on: Tally opened with the payment ready to confirm (`/?pay=1&merchant=…`, the page the
 * Worker tells the shortcut to open), and payments queued in the background, waiting on Home. Either way the payment goes
 * through the usual capture flow (AI picks the category, the person confirms).
 */
import { effect, signal } from '@preact/signals';
import type { Payment } from '@shared/api';
import { isValidMinute, toLocalMinute } from '@shared/dates';
import { api } from './api';
import { settings, user } from './store';

/** What the capture flow needs to know about a payment. */
export interface PaymentCapture {
  /** A queued payment's id, to clear it once logged; null for one that came in a link. */
  id: string | null;
  merchant: string;
  amount: string;
  card: string | null;
  /** 'YYYY-MM-DDTHH:MM' local: when it was paid. */
  at: string;
}

export const pendingPayments = signal<Payment[]>([]);

let generation = 0;
let lastUserId: string | null | undefined;
effect(() => {
  const id = user.value?.id ?? null;
  if (id === lastUserId) return;
  lastUserId = id;
  generation++;
  pendingPayments.value = [];
});

export const inboxOn = (): boolean => Boolean(settings.value?.apple_pay?.inbox);
export const openLinksOn = (): boolean => Boolean(settings.value?.apple_pay?.open);

/** Refetches the queue (Home, and whenever the app comes back to the front). */
export async function loadPayments(): Promise<void> {
  if (!inboxOn()) {
    pendingPayments.value = [];
    return;
  }
  const gen = generation;
  try {
    const { payments } = await api.payments();
    if (gen === generation) pendingPayments.value = payments;
  } catch {
    // Offline or gone: keep what is shown.
  }
}

/** Out of the queue, whether it was logged or dismissed. Optimistic; put back if the server says no. */
export async function clearPayment(id: string): Promise<void> {
  const before = pendingPayments.value;
  pendingPayments.value = before.filter((p) => p.id !== id);
  try {
    await api.deletePayment(id);
  } catch (err) {
    if ((err as { code?: string }).code === 'not_found') return;
    pendingPayments.value = before;
    throw err;
  }
}

export function captureOfPayment(p: Payment): PaymentCapture {
  return {
    id: p.id,
    merchant: p.merchant,
    amount: p.amount,
    card: p.card,
    at: p.occurred_at && isValidMinute(p.occurred_at) ? p.occurred_at : toLocalMinute(new Date(p.created_at)),
  };
}

/** The wall-clock minute of an ISO-like time ('2026-12-08T14:32:00+01:00' → '2026-12-08T14:32'). */
export function wallClockMinute(at: string | null | undefined): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(at?.trim() ?? '');
  if (!m) return null;
  const minute = `${m[1]}T${m[2]}`;
  return isValidMinute(minute) ? minute : null;
}

/**
 * The payment in a `?pay=1&merchant=Coop&amount=CHF%2023.40&card=…&at=…` link, or null when the
 * link has none. The amount may be missing: the merchant is then the whole payment as text.
 */
export function paymentFromQuery(q: URLSearchParams, now = new Date()): PaymentCapture | null {
  if (q.get('pay') !== '1') return null;
  const merchant = (q.get('merchant') ?? '').trim().slice(0, 300);
  const amount = (q.get('amount') ?? '').trim().slice(0, 40);
  if (!merchant) return null;
  const card = (q.get('card') ?? '').trim().slice(0, 80) || null;
  // Also queued on Home (both ways on): logging it here takes it off the queue.
  const pid = q.get('pid');
  const id = pid && /^[0-9a-f-]{36}$/i.test(pid) ? pid : null;
  return { id, merchant, amount, card, at: wallClockMinute(q.get('at')) ?? toLocalMinute(now) };
}

/** What the AI reads: the merchant and the amount, as a person would type them. */
export function paymentText(p: Pick<PaymentCapture, 'merchant' | 'amount'>): string {
  return `${p.merchant} ${p.amount}`.trim();
}

/** The query keys a payment link uses, to take them out of the address once handled. */
export const PAY_QUERY_KEYS = ['pay', 'merchant', 'amount', 'card', 'at', 'pid'] as const;
