/**
 * Capture made quick to fix and to take back (src/app/lib/capture.ts): a readout row opened by a
 * tap, the "Coffee 4.00 logged · Undo" toast after every save, and that Undo. The API, the ledger
 * and the toast are fakes.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft, ResultState } from '@app/lib/capture';

vi.hoisted(() => {
  // The store sets the page's language as it loads.
  vi.stubGlobal('document', { documentElement: {} });
});
const fake = vi.hoisted(() => ({
  createEntries: vi.fn(),
  deleteEntry: vi.fn(),
  createBill: vi.fn(),
  deleteBill: vi.fn(),
  addEntries: vi.fn(),
  removeEntry: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock('@app/lib/api', () => ({
  api: { createEntries: fake.createEntries, deleteEntry: fake.deleteEntry },
  isApiError: (e: unknown) => typeof e === 'object' && e !== null && 'status' in e,
}));
vi.mock('@app/lib/bills', () => ({ createBill: fake.createBill, deleteBill: fake.deleteBill, nextLabel: (day: string) => `day ${day}` }));
vi.mock('@app/lib/ledger', async () => ({ addEntries: fake.addEntries, removeEntry: fake.removeEntry, months: (await import('@preact/signals')).signal([]), setPendingEntries: vi.fn(), pendingIds: (await import('@preact/signals')).signal(new Set()) }));
vi.mock('@app/router', () => ({ navigate: vi.fn() }));
vi.mock('@app/lib/toast', () => ({ showToast: fake.showToast }));
vi.mock('@app/lib/chat', () => ({ openChat: vi.fn() }));

const { clipName } = await import('@app/lib/format');
const { cancelFixing, capture, doneFixing, editAll, fixField, loggedText, pickCategory, saveCapture, undoSave, updateDraft } = await import('@app/lib/capture');

function draft(over: Partial<Draft> = {}): Draft {
  return {
    key: 'd1',
    items: [],
    split: { on: false, name: '', owed: '', mode: 'half' },
    amount: '4.00',
    description: 'Coffee',
    categoryId: 'dining',
    occurredAt: '2026-10-05T08:10',
    note: '',
    currency: 'CHF',
    checked: true,
    repeat: null,
    mode: 'auto',
    ...over,
  };
}

function result(drafts: Draft[]): ResultState {
  return { kind: 'result', origin: 'ai', input: { mode: 'text', text: 'coffee 4' }, transcript: '', drafts, editing: [], before: null, fixing: null, saving: false, error: null };
}

const state = () => capture.value as ResultState;
const entry = (id: string, description: string, amount_cents: number, currency = 'CHF') => ({ id, description, amount_cents, currency });

beforeEach(() => {
  for (const fn of Object.values(fake)) fn.mockReset();
  vi.stubGlobal('window', { matchMedia: () => ({ matches: true }), scrollTo: () => undefined });
});

describe('tap to fix one row', () => {
  it('opens just that row; Enter (done) keeps what was typed', () => {
    capture.value = result([draft()]);
    fixField('amount');
    expect(state().fixing).toMatchObject({ field: 'amount', from: { amount: '4.00' } });
    updateDraft('d1', { amount: '4.50' });
    doneFixing();
    expect(state().fixing).toBeNull();
    expect(state().drafts[0]?.amount).toBe('4.50');
    expect(state().editing).toEqual([]);
  });

  it('Escape takes back only that value', () => {
    capture.value = result([draft()]);
    fixField('description');
    updateDraft('d1', { description: 'Cofee' });
    cancelFixing();
    expect(state().fixing).toBeNull();
    expect(state().drafts[0]?.description).toBe('Coffee');
  });

  it('a category chip is the fix: it is set and the row closes', () => {
    capture.value = result([draft({ categoryId: null })]);
    fixField('category');
    pickCategory('d1', 'health');
    expect(state().fixing).toBeNull();
    expect(state().drafts[0]?.categoryId).toBe('health');
  });

  it('another row takes over, and Edit closes it for full edit mode', () => {
    capture.value = result([draft()]);
    fixField('amount');
    fixField('when');
    expect(state().fixing?.field).toBe('when');
    editAll();
    expect(state().fixing).toBeNull();
    expect(state().editing).toEqual(['d1']);
    // Nothing opens a single row while every field is open already.
    fixField('amount');
    expect(state().fixing).toBeNull();
  });

  it('a batch has its own row editing: no single-row fixes there', () => {
    capture.value = result([draft(), draft({ key: 'd2' })]);
    fixField('category');
    expect(state().fixing).toBeNull();
  });
});

describe('the saved toast', () => {
  it('names one entry with its amount, its currency only when it is not the usual one', () => {
    expect(loggedText({ entries: [entry('e1', 'Coffee', 400)], bills: [] }, 'CHF')).toBe('Coffee 4.00 logged');
    expect(loggedText({ entries: [entry('e1', 'Croissant', 320, 'EUR')], bills: [] }, 'CHF')).toBe('Croissant 3.20 EUR logged');
  });

  it('keeps a long name to one line', () => {
    expect(loggedText({ entries: [entry('e1', 'Dinner, Bains des Pâquis', 2100)], bills: [] }, 'CHF')).toBe('Dinner, Bains des P… 21.00 logged');
    expect(clipName('Lunch at the station café ')).toBe('Lunch at the statio…');
    expect(clipName('Train → Lausanne')).toBe('Train → Lausanne');
    expect(clipName('Bains des Pâquis, dinner', 11)).toBe('Bains des…');
  });

  it('counts several, and keeps the bill wording for a bill', () => {
    expect(loggedText({ entries: [entry('e1', 'a', 1), entry('e2', 'b', 2), entry('e3', 'c', 3)], bills: [] }, 'CHF')).toBe('3 logged');
    expect(loggedText({ entries: [entry('e1', 'a', 1)], bills: [{ name: 'Netflix', next: '2026-10-15', paid: false }] }, 'CHF')).toBe('2 logged');
    expect(loggedText({ entries: [], bills: [{ name: 'Netflix', next: '2026-10-15', paid: false }] }, 'CHF')).toBe('Netflix saved · first on day 2026-10-15');
    expect(loggedText({ entries: [], bills: [{ name: 'Rent', next: '2026-11-05', paid: true }] }, 'CHF')).toBe('Rent logged · next on day 2026-11-05');
  });

  it('after a save offers Undo, which deletes exactly what that save created', async () => {
    capture.value = result([draft(), draft({ key: 'd2', description: 'Netflix', amount: '18.90', repeat: 'monthly', occurredAt: '2026-10-01T09:00' }), draft({ key: 'd3', description: 'Train', amount: '22.80' })]);
    fake.createEntries.mockResolvedValueOnce({ entries: [entry('e1', 'Coffee', 400), entry('e3', 'Train', 2280)] });
    fake.createBill.mockResolvedValueOnce({ bill: { id: 'b1', description: 'Netflix', next_due: '2026-11-01' }, entry: { id: 'e2' } });
    expect(await saveCapture()).toBe(true);
    expect(capture.value).toEqual({ kind: 'idle' });
    expect(fake.showToast).toHaveBeenCalledTimes(1);
    const toast = fake.showToast.mock.calls[0]?.[0] as { text: string; actionLabel: string; onAction: () => void };
    expect(toast).toMatchObject({ text: '3 logged', actionLabel: 'Undo' });

    fake.deleteEntry.mockResolvedValue(undefined);
    fake.deleteBill.mockResolvedValue(undefined);
    await undoSave(['e1', 'e3', 'e2'], ['b1']);
    expect(fake.deleteEntry.mock.calls.map((c) => c[0])).toEqual(['e1', 'e3', 'e2']);
    expect(fake.removeEntry.mock.calls.map((c) => c[0])).toEqual(['e1', 'e3', 'e2']);
    expect(fake.deleteBill).toHaveBeenCalledWith('b1');
  });

  it('the toast action is wired to the ids of that save', async () => {
    capture.value = result([draft()]);
    fake.createEntries.mockResolvedValueOnce({ entries: [entry('e9', 'Coffee', 400)] });
    await saveCapture();
    const toast = fake.showToast.mock.calls[0]?.[0] as { text: string; onAction: () => void };
    expect(toast.text).toBe('Coffee 4.00 logged');
    fake.deleteEntry.mockResolvedValue(undefined);
    toast.onAction();
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.deleteEntry).toHaveBeenCalledWith('e9');
    expect(fake.removeEntry).toHaveBeenCalledWith('e9');
    expect(fake.deleteBill).not.toHaveBeenCalled();
  });

  it('an Undo that fails part-way says so, and keeps on screen what is still saved', async () => {
    fake.deleteEntry.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('offline'));
    await undoSave(['e1', 'e2'], []);
    expect(fake.removeEntry.mock.calls.map((c) => c[0])).toEqual(['e1']);
    expect(fake.showToast).toHaveBeenCalledWith({ text: 'Something went wrong.' });
  });

  it('an entry already deleted by hand does not make the Undo fail', async () => {
    fake.deleteEntry.mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce(undefined);
    fake.deleteBill.mockRejectedValueOnce({ status: 404 });
    await undoSave(['e1', 'e2'], ['b1']);
    expect(fake.removeEntry.mock.calls.map((c) => c[0])).toEqual(['e1', 'e2']);
    expect(fake.showToast).not.toHaveBeenCalled();
  });

  it('no toast when the save fails', async () => {
    capture.value = result([draft()]);
    fake.createEntries.mockRejectedValueOnce(new Error('offline'));
    expect(await saveCapture()).toBe(false);
    expect(fake.showToast).not.toHaveBeenCalled();
    expect(state().error).toBe('capture.saveFailed');
  });
});
