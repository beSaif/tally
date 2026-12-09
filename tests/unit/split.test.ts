import { describe, expect, it, vi } from 'vitest';

// The app's store (imported through the ledger) sets the page language when it loads.
vi.hoisted(() => {
  (globalThis as { document?: unknown }).document ??= { documentElement: {} };
});
import type { Entry } from '@shared/api';
import { balancesOf, cleanName, halve, isOpenShare, nameKey, owedHomeCents } from '@shared/split';
import { halfSplit, NO_SPLIT, owedSplit, splitDraftOf, splitFields, splitOfEntry, splitProblem, toggleSplit } from '../../src/app/lib/shared-costs';

const entry = (over: Partial<Entry>): Entry => ({
  id: crypto.randomUUID(),
  amount_cents: 4600,
  currency: 'CHF',
  home_cents: 4600,
  description: 'Dinner',
  category_id: null,
  category_name: null,
  occurred_at: '2026-10-05T20:00',
  note: null,
  source: 'text',
  bill_id: null,
  fixed: false,
  split_with: 'Marc',
  owed_cents: 4600,
  settled_at: null,
  created_at: 0,
  updated_at: 0,
  ...over,
});

describe('shared split helpers', () => {
  it('compares names loosely and stores them tidy', () => {
    expect(nameKey('  Léa  Martin ')).toBe('lea martin');
    expect(nameKey('MARC')).toBe(nameKey('marc'));
    expect(cleanName('  Léa   Martin ')).toBe('Léa Martin');
    expect(cleanName('   ')).toBeNull();
    expect(cleanName(null)).toBeNull();
  });

  it('halves with the odd cent staying with the one who paid', () => {
    expect(halve(9200)).toEqual({ mine: 4600, owed: 4600 });
    expect(halve(9201)).toEqual({ mine: 4601, owed: 4600 });
    expect(halve(0)).toEqual({ mine: 0, owed: 0 });
  });

  it('converts what is owed at the entry’s own rate', () => {
    expect(owedHomeCents(entry({}), 'CHF')).toBe(4600);
    expect(owedHomeCents(entry({ currency: 'EUR', amount_cents: 1000, home_cents: 900, owed_cents: 1000 }), 'CHF')).toBe(900);
    // No rate yet: the amount as paid.
    expect(owedHomeCents(entry({ currency: 'EUR', home_cents: null, owed_cents: 500 }), 'CHF')).toBe(500);
  });

  it('only counts entries still owed', () => {
    expect(isOpenShare(entry({}))).toBe(true);
    expect(isOpenShare(entry({ settled_at: 1 }))).toBe(false);
    expect(isOpenShare(entry({ owed_cents: 0 }))).toBe(false);
    expect(isOpenShare(entry({ split_with: null }))).toBe(false);
    expect(isOpenShare(entry({ split_with: undefined, owed_cents: undefined }))).toBe(false);
  });

  it('groups balances per person, the biggest first', () => {
    const list = balancesOf(
      [entry({ split_with: 'marc', owed_cents: 1000 }), entry({ split_with: 'Léa', owed_cents: 300 }), entry({ split_with: 'Marc', owed_cents: 840 }), entry({ split_with: 'Lea', settled_at: 5 })],
      'CHF',
    );
    expect(list.map((b) => [b.name, b.owed_cents, b.entries.length])).toEqual([
      ['marc', 1840, 2],
      ['Léa', 300, 1],
    ]);
  });
});

describe('the Split control', () => {
  it('turning it on halves the amount; off gives it all back', () => {
    const on = toggleSplit('92.00', NO_SPLIT, true);
    expect(on).toEqual({ amount: '46.00', split: { on: true, name: '', owed: '46.00', mode: 'half' } });
    const off = toggleSplit(on.amount, { ...on.split, owed: '50.00' }, false);
    expect(off.amount).toBe('96.00');
    expect(off.split.on).toBe(false);
    expect(toggleSplit('92.00', NO_SPLIT, false)).toEqual({ amount: '92.00', split: NO_SPLIT });
  });

  it('a custom amount owed comes out of the person’s share, within the total', () => {
    const split = { on: true, name: 'Marc', owed: '15.00', mode: 'half' as const };
    expect(owedSplit('15.00', split, '10')).toEqual({ amount: '20.00', split: { ...split, owed: '10', mode: 'custom' } });
    // More than the total, or not a number: the share stays as it is until it makes sense.
    expect(owedSplit('15.00', split, '31').amount).toBe('15.00');
    expect(owedSplit('15.00', split, 'x').amount).toBe('15.00');
    expect(halfSplit('20.00', { ...split, owed: '10.00', mode: 'custom' })).toEqual({ amount: '15.00', split: { ...split, owed: '15.00', mode: 'half' } });
  });

  it('reads a saved or parsed split back, half or custom', () => {
    expect(splitDraftOf(4600, 'Marc', 4600)).toEqual({ on: true, name: 'Marc', owed: '46.00', mode: 'half' });
    expect(splitDraftOf(2000, 'Marc', 1000).mode).toBe('custom');
    expect(splitDraftOf(2000, null, 1000)).toBe(NO_SPLIT);
    expect(splitDraftOf(2000, 'Marc', 0)).toBe(NO_SPLIT);
  });

  it('needs a name and something owed before saving', () => {
    expect(splitProblem(undefined)).toBeNull();
    expect(splitProblem(NO_SPLIT)).toBeNull();
    expect(splitProblem({ on: true, name: ' ', owed: '10', mode: 'half' })).toBe('capture.splitName');
    expect(splitProblem({ on: true, name: 'Marc', owed: '0', mode: 'custom' })).toBe('capture.splitOwed');
    expect(splitProblem({ on: true, name: 'Marc', owed: '10', mode: 'custom' })).toBeNull();
    expect(splitFields({ on: true, name: ' Marc ', owed: '10.50', mode: 'custom' })).toEqual({ split_with: 'Marc', owed_cents: 1050 });
    expect(splitFields(NO_SPLIT)).toEqual({ split_with: null, owed_cents: 0 });
  });

  it('marks a share that was already settled, so the edit sheet does not say it is still owed', () => {
    expect(splitOfEntry(entry({ split_with: 'Marc', owed_cents: 4600, settled_at: null })).settled).toBeUndefined();
    expect(splitOfEntry(entry({ split_with: 'Marc', owed_cents: 4600, settled_at: 1 })).settled).toBe(true);
    expect(splitOfEntry(entry({ split_with: null, owed_cents: 0, settled_at: 1 }))).toBe(NO_SPLIT);
  });
});
