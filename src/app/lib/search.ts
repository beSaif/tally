/**
 * Transactions as a review tool: the server-side search behind a filter (every month, not just the
 * loaded ones), and changes to many entries at once, each with a single Undo.
 */
import { signal } from '@preact/signals';
import type { BulkPatch, Entry } from '@shared/api';
import type { EntrySearchParams } from '@shared/search';
import { t } from '../i18n';
import { api, isAbortError } from './api';
import { bills, recreate, restorePayments, syncBills } from './bills';
import { addEntries, removeEntries, replaceEntries } from './ledger';
import { showToast } from './toast';

export interface SearchState {
  key: string;
  status: 'loading' | 'ready' | 'error';
  entries: Entry[];
  /** Every match, even past the ones returned. */
  count: number;
  totalCents: number;
}

export const search = signal<SearchState | null>(null);

let controller: AbortController | null = null;
let last: EntrySearchParams | null = null;

export const searchKey = (p: EntrySearchParams): string => JSON.stringify(p);

/** Runs a search; while it loads the previous matches stay on screen. */
export async function runSearch(params: EntrySearchParams): Promise<void> {
  const key = searchKey(params);
  last = params;
  controller?.abort();
  const ctrl = new AbortController();
  controller = ctrl;
  const prev = search.value;
  search.value = { key, status: 'loading', entries: prev?.entries ?? [], count: prev?.count ?? 0, totalCents: prev?.totalCents ?? 0 };
  try {
    const r = await api.searchEntries(params, { signal: ctrl.signal });
    if (controller !== ctrl) return;
    search.value = { key, status: 'ready', entries: r.entries, count: r.count, totalCents: r.total_cents };
  } catch (err) {
    if (isAbortError(err) || controller !== ctrl) return;
    search.value = { ...search.value!, status: 'error' };
  }
}

/** The last search again (after a change), if one is shown. */
export function refreshSearch(): Promise<void> {
  return last && search.value ? runSearch(last) : Promise.resolve();
}

export function clearSearch(): void {
  controller?.abort();
  controller = null;
  last = null;
  search.value = null;
}

const UNDO_MS = 6000;
const failed = () => showToast({ text: t('entry.saveFailed') });

/** Sets the category or the fixed mark on these entries; Undo puts back what each had. */
export async function bulkUpdate(entries: readonly Entry[], patch: BulkPatch): Promise<void> {
  const res = await api.bulkEntries({ action: 'update', changes: [{ ids: entries.map((e) => e.id), patch }] });
  replaceEntries(res.entries);
  void refreshSearch();
  const groups = new Map<string, { ids: string[]; patch: BulkPatch }>();
  for (const e of entries) {
    const was: BulkPatch = {};
    if (patch.category_id !== undefined) was.category_id = e.category_id;
    if (patch.fixed !== undefined) was.fixed = e.fixed;
    const key = JSON.stringify(was);
    const g = groups.get(key) ?? { ids: [], patch: was };
    g.ids.push(e.id);
    groups.set(key, g);
  }
  const count = entries.length;
  const text =
    patch.category_id !== undefined ? t('tx.bulkMoved', { count }) : patch.fixed ? t('tx.bulkFixed', { count }) : t('tx.bulkUnfixed', { count });
  showToast({
    text,
    actionLabel: t('entry.undo'),
    duration: UNDO_MS,
    onAction: () =>
      void api
        .bulkEntries({ action: 'update', changes: [...groups.values()] })
        .then((r) => {
          replaceEntries(r.entries);
          void refreshSearch();
        })
        .catch(failed),
  });
}

/** Deletes these entries; Undo brings them back (bill payments pay their occurrence again). */
export async function bulkDelete(entries: readonly Entry[]): Promise<void> {
  const payments = entries.filter((e) => e.bill_id);
  const dueBefore = new Map<string, string>();
  for (const p of payments) {
    const bill = bills.value.find((b) => b.id === p.bill_id);
    if (bill) dueBefore.set(bill.id, bill.next_due);
  }
  await api.bulkEntries({ action: 'delete', ids: entries.map((e) => e.id) });
  removeEntries(entries.map((e) => e.id));
  void refreshSearch();
  if (payments.length) void syncBills();
  const plain = entries.filter((e) => !e.bill_id);
  const undo = async () => {
    for (let i = 0; i < plain.length; i += 50) {
      addEntries((await api.createEntries(plain.slice(i, i + 50).map(recreate))).entries, { fresh: true });
    }
    if (payments.length) await restorePayments(payments, dueBefore);
    void refreshSearch();
  };
  showToast({ text: t('tx.bulkDeleted', { count: entries.length }), actionLabel: t('entry.undo'), duration: UNDO_MS, onAction: () => void undo().catch(failed) });
}
