/**
 * Recurring bills on this device: the list (synced when Home or the calendar opens, which also logs
 * the automatic bills that came due), habits that look like bills, and what is due now.
 */
import { computed, effect, signal } from '@preact/signals';
import type { Bill, BillPatch, BillSuggestion, Entry, NewBill, NewEntry } from '@shared/api';
import { foldDescription, type Rates } from '@shared/bills';
import { CURRENCIES } from '@shared/constants';
import { lang, t } from '../i18n';
import { api, isApiError } from './api';
import { todayLocal, weekdayDayMonthYear } from './format';
import { addEntries, months, removeEntry } from './ledger';
import { currency, user } from './store';
import { showToast } from './toast';

const SNOOZE_KEY = 'tally.bills.snoozed';
/** The last synced list, so Home can work out the week offline (spec: offline copy, ledger.ts). */
const CACHE_KEY = 'tally.bills.cache';

function readCachedBills(userId: string): Bill[] | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(CACHE_KEY) ?? 'null') as { user?: string; bills?: Bill[] } | null;
    return parsed?.user === userId && Array.isArray(parsed.bills) ? parsed.bills : null;
  } catch {
    return null;
  }
}

function writeCachedBills(userId: string, list: readonly Bill[]): void {
  try {
    window.localStorage.setItem(CACHE_KEY, JSON.stringify({ user: userId, bills: list }));
  } catch {
    /* quota or blocked storage */
  }
}

export const bills = signal<Bill[]>([]);
export const billsLoaded = signal(false);
/** The last sync failed before any list came in (offline): the allowance cannot be worked out for now. */
export const billsStalled = signal(false);
export const suggestions = signal<BillSuggestion[]>([]);
/**
 * The latest reference rates for the bills' other currencies, from the last sync, and the currency
 * they are in: after the person changes theirs, they no longer apply until the next sync.
 */
const syncedRates = signal<{ home: string; rates: Rates } | null>(null);
/** "Not yet": bill id → the local day it was put off. The card is back the next day. */
export const snoozed = signal<Readonly<Record<string, string>>>(readSnoozed());

function readSnoozed(): Record<string, string> {
  try {
    const raw = window.localStorage.getItem(SNOOZE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

/** Bumped when the account changes so a late response for the previous one is dropped. */
let generation = 0;
let lastUserId: string | null | undefined;
effect(() => {
  const id = user.value?.id ?? null;
  if (id === lastUserId) return;
  // Signed out: the account's bills do not stay on the device.
  if (lastUserId && id === null) {
    try {
      window.localStorage.removeItem(CACHE_KEY);
    } catch {
      /* blocked storage */
    }
  }
  lastUserId = id;
  generation++;
  bills.value = [];
  suggestions.value = [];
  billsLoaded.value = false;
  syncedRates.value = null;
  billsStalled.value = false;
});

/**
 * What one unit of each other currency is worth in the person's: the latest rates from the sync,
 * else what the loaded entries paid in it were converted at (offline, or before the first sync).
 */
export const rates = computed<Rates>(() => {
  const sums = new Map<string, { amount: number; home: number }>();
  for (const block of months.value) {
    for (const e of block.entries) {
      if (e.currency === currency.value || e.home_cents === null || e.amount_cents <= 0) continue;
      const s = sums.get(e.currency) ?? { amount: 0, home: 0 };
      s.amount += e.amount_cents;
      s.home += e.home_cents;
      sums.set(e.currency, s);
    }
  }
  const fromEntries = Object.fromEntries([...sums].map(([c, s]) => [c, s.home / s.amount]));
  const synced = syncedRates.value;
  return synced && synced.home === currency.value ? { ...fromEntries, ...synced.rates } : fromEntries;
});

/**
 * Currencies to offer first in a currency picker: the person's, `current`, then the ones their
 * bills and loaded entries use, most used first. The rest of CURRENCIES follows apart.
 */
export function currencyChoices(current: string): { top: string[]; more: string[] } {
  const counts = new Map<string, number>();
  const count = (c: string) => counts.set(c, (counts.get(c) ?? 0) + 1);
  for (const b of bills.value) count(b.currency);
  for (const block of months.value) for (const e of block.entries) count(e.currency);
  const used = [...counts].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  const top = [...new Set([currency.value, current, ...used])];
  return { top, more: CURRENCIES.map((c) => c.code).filter((c) => !top.includes(c)) };
}

const byDue = (list: readonly Bill[]): Bill[] =>
  [...list].sort((a, b) => (a.next_due === b.next_due ? a.description.localeCompare(b.description) : a.next_due < b.next_due ? -1 : 1));

function putBill(bill: Bill): void {
  bills.value = byDue([...bills.value.filter((b) => b.id !== bill.id), bill]);
}

/** Every bill, after the server logged the automatic ones that came due by today. */
export async function syncBills(): Promise<void> {
  const gen = generation;
  try {
    const res = await api.syncBills(todayLocal());
    if (gen !== generation) return;
    bills.value = byDue(res.bills);
    billsLoaded.value = true;
    if (res.rates && res.home) syncedRates.value = { home: res.home, rates: res.rates };
    billsStalled.value = false;
    const id = user.value?.id;
    if (id) writeCachedBills(id, res.bills);
    if (res.logged.length > 0) addEntries(res.logged, { fresh: false });
  } catch (err) {
    // Offline or a hiccup: keep what is shown, the next sync catches up. Offline before the first
    // sync, the last synced list stands in; with none, the allowance waits (billsStalled).
    if (gen !== generation || billsLoaded.value) return;
    const cached = isApiError(err) && err.code === 'offline' && user.value ? readCachedBills(user.value.id) : null;
    if (!cached) {
      billsStalled.value = true;
      return;
    }
    bills.value = byDue(cached);
    billsLoaded.value = true;
  }
}

export async function loadSuggestions(): Promise<void> {
  const gen = generation;
  try {
    const res = await api.billSuggestions(todayLocal());
    if (gen === generation) suggestions.value = res.suggestions;
  } catch {
    /* suggestions are a nicety */
  }
}

function dropSuggestionsFor(description: string): void {
  const folded = foldDescription(description);
  suggestions.value = suggestions.value.filter((s) => foldDescription(s.description) !== folded);
}

/** "Not a bill": stop suggesting it, here and on the server. */
export async function dismissSuggestion(s: BillSuggestion): Promise<void> {
  suggestions.value = suggestions.value.filter((x) => x.key !== s.key);
  try {
    await api.dismissSuggestion(s.key);
  } catch {
    /* it may come back next time; nothing is lost */
  }
}

export async function createBill(input: NewBill): Promise<{ bill: Bill; entry: Entry | null }> {
  const res = await api.createBill(input);
  putBill(res.bill);
  dropSuggestionsFor(res.bill.description);
  if (res.entry) addEntries([res.entry], { fresh: true });
  return res;
}

/**
 * "Keep" in one tap: the habit becomes a bill as it was seen (its amount, currency, beat and next
 * day, asking first), with a toast that opens it to adjust.
 */
export async function keepSuggestion(s: BillSuggestion, onOpen: (bill: Bill) => void): Promise<Bill> {
  const { bill } = await createBill({
    amount_cents: s.amount_cents,
    currency: s.currency,
    description: s.description,
    category_id: s.category_id,
    cadence: s.cadence,
    first_due: s.next_due,
    mode: 'ask',
  });
  showToast({ text: t('bills.kept', { name: bill.description }), actionLabel: t('common.edit'), onAction: () => onOpen(bill), duration: 6000 });
  return bill;
}

export async function updateBill(id: string, patch: BillPatch): Promise<Bill> {
  const { bill } = await api.patchBill(id, patch);
  putBill(bill);
  return bill;
}

export async function deleteBill(id: string): Promise<void> {
  await api.deleteBill(id);
  bills.value = bills.value.filter((b) => b.id !== id);
}

/** A 409: another device or tap already moved the bill on. Show what the server has. */
async function afterConflict(err: unknown): Promise<never> {
  if (isApiError(err) && err.status === 409) await syncBills();
  throw err;
}

/** "Paid it": logs the due occurrence, moves the bill on, and offers to undo. */
export async function payBill(bill: Bill, occurredAt: string): Promise<{ bill: Bill; entry: Entry }> {
  const due = bill.next_due;
  const res = await api.payBill(bill.id, { due, occurred_at: occurredAt }).catch(afterConflict);
  putBill(res.bill);
  addEntries([res.entry], { fresh: true });
  showToast({
    text: t('bills.logged', { date: nextLabel(res.bill.next_due) }),
    actionLabel: t('entry.undo'),
    onAction: () => void undoPay(res.bill.id, due, res.entry.id),
    duration: 6000,
  });
  return res;
}

async function undoPay(billId: string, due: string, entryId: string): Promise<void> {
  try {
    await api.deleteEntry(entryId);
    removeEntry(entryId);
    putBill((await api.patchBill(billId, { next_due: due })).bill);
  } catch {
    showToast({ text: t('toast.error') });
  }
}

/**
 * Deletes a bill's payment from the ledger: the server moves the bill back to the occurrence it
 * paid, if it was the latest. Undo pays that occurrence again; otherwise it re-creates the entry.
 */
export async function deletePayment(entry: Entry): Promise<() => Promise<void>> {
  const before = bills.value.find((b) => b.id === entry.bill_id)?.next_due;
  await api.deleteEntry(entry.id);
  removeEntry(entry.id);
  const synced = syncBills();
  return async () => {
    await synced;
    const bill = bills.value.find((b) => b.id === entry.bill_id);
    if (bill && before && bill.next_due < before) {
      const res = await api.payBill(bill.id, { due: bill.next_due, occurred_at: entry.occurred_at }).catch(afterConflict);
      putBill(res.bill);
      addEntries([res.entry], { fresh: true });
    } else {
      const res = await api.createEntries([recreate(entry)]);
      addEntries(res.entries, { fresh: true });
    }
  };
}

/**
 * Undo for bill payments deleted together (Transactions' selection), with each bill's next_due from
 * before the delete: oldest first, a payment whose bill stepped back pays that occurrence again; any
 * other comes back as a plain entry, as deletePayment's undo does.
 */
export async function restorePayments(payments: readonly Entry[], dueBefore: ReadonlyMap<string, string>): Promise<void> {
  await syncBills();
  const oldestFirst = [...payments].sort((a, b) => (a.occurred_at < b.occurred_at ? -1 : a.occurred_at > b.occurred_at ? 1 : a.created_at - b.created_at));
  for (const entry of oldestFirst) {
    const bill = bills.value.find((b) => b.id === entry.bill_id);
    const before = entry.bill_id ? dueBefore.get(entry.bill_id) : undefined;
    if (bill && before && bill.next_due < before) {
      const res = await api.payBill(bill.id, { due: bill.next_due, occurred_at: entry.occurred_at }).catch(afterConflict);
      putBill(res.bill);
      addEntries([res.entry], { fresh: true });
    } else {
      addEntries((await api.createEntries([recreate(entry)])).entries, { fresh: true });
    }
  }
}

/** The same entry, as new (the bill link stays with the bill). */
export function recreate(e: Entry): NewEntry {
  return { amount_cents: e.amount_cents, currency: e.currency, description: e.description, category_id: e.category_id, occurred_at: e.occurred_at, note: e.note, source: e.source, fixed: e.fixed, split_with: e.split_with ?? null, owed_cents: e.owed_cents ?? 0 };
}

/** "Skip this one": the due occurrence passes without an entry. */
export async function skipBill(bill: Bill): Promise<Bill> {
  const { bill: next } = await api.skipBill(bill.id, { due: bill.next_due }).catch(afterConflict);
  putBill(next);
  return next;
}

/** "Not yet": hide the due card until tomorrow. */
export function snooze(bill: Bill): void {
  const today = todayLocal();
  // Old days are of no use any more: keep only today's.
  const next: Record<string, string> = { [bill.id]: today };
  for (const [id, day] of Object.entries(snoozed.value)) if (day === today) next[id] = day;
  snoozed.value = next;
  try {
    window.localStorage.setItem(SNOOZE_KEY, JSON.stringify(next));
  } catch {
    /* blocked storage: it still holds for this session */
  }
}

/** Bills that wait for "Paid it" and whose day has come (overdue first), unless put off today. */
export const dueNow = computed<Bill[]>(() => {
  const today = todayLocal();
  return bills.value.filter((b) => b.mode === 'ask' && b.next_due <= today && snoozed.value[b.id] !== today);
});

/** "Thu 15 Oct" for a due day; "Fri 15 Oct 2027" in another year. */
export function nextLabel(day: string): string {
  return weekdayDayMonthYear(day, todayLocal(), lang.value);
}
