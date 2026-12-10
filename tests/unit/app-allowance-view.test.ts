/**
 * The pure helpers behind the summary-first Home (src/app/lib/allowance-view.ts) and the week
 * labels in lib/format.ts.
 */
import { describe, expect, it } from 'vitest';
import type { Bill, Category, Entry } from '@shared/api';
import { weeklyAllowance } from '@shared/allowance';
import { allowanceInput, bottles, draftEntries, latestEntries, looksLikeFixedCost, monthUsedUp, weekShare, wholeDown } from '@app/lib/allowance-view';
import { msToNextDay, weekSpanLabel } from '@app/lib/format';

let seq = 0;
function entry(occurred_at: string, cents: number, extra: Partial<Entry> = {}): Entry {
  seq++;
  return { id: `e${seq}`, amount_cents: cents, currency: 'CHF', home_cents: null, description: `e${seq}`, category_id: null, category_name: null, occurred_at, note: null, source: 'text', bill_id: null, fixed: false, created_at: seq, updated_at: seq, ...extra };
}
const cat = (id: string, fixed: boolean, budget_cents: number | null = null): Category => ({ id, name: id, position: 0, budget_cents, fixed });
const bill: Bill = { id: 'b1', amount_cents: 1_890, currency: 'CHF', description: 'Netflix', category_id: 'subs', category_name: 'Subs', cadence: 'monthly', anchor: '2026-01-15', next_due: '2026-12-15', mode: 'ask', created_at: 1, updated_at: 1 };

describe('allowanceInput', () => {
  const block = { key: '2026-12', loaded: true, entries: [entry('2026-12-02T10:00', 500)] };
  const base = { today: '2026-12-07', block, budgetCents: 200_000, categories: [cat('rent', true, 150_000), cat('food', false)], bills: [bill], billsLoaded: true, currency: 'CHF' };

  it('feeds the month, the fixed categories with their budgets, the bills and the currency', () => {
    const input = allowanceInput(base)!;
    expect(input.today).toBe('2026-12-07');
    expect(input.entries).toBe(block.entries);
    expect([...input.fixedCategories]).toEqual([['rent', 150_000]]);
    expect(input.bills).toEqual([bill]);
    expect(input.currency).toBe('CHF');
  });

  it('needs a budget', () => {
    expect(allowanceInput({ ...base, budgetCents: null })).toBeNull();
    expect(allowanceInput({ ...base, budgetCents: 0 })).toBeNull();
  });

  it('only uses today’s month once it has loaded from the server, and the bills once synced', () => {
    expect(allowanceInput({ ...base, block: undefined })).toBeNull();
    expect(allowanceInput({ ...base, today: '2027-01-02' })).toBeNull();
    // The month turned while the app was open: the new month holds only an entry saved here.
    expect(allowanceInput({ ...base, block: { key: '2026-12', loaded: false, entries: [entry('2026-12-07T10:00', 400)] } })).toBeNull();
    // Offline: the bills never synced, so what is still to pay is unknown.
    expect(allowanceInput({ ...base, billsLoaded: false })).toBeNull();
  });
});

describe('latestEntries', () => {
  it('keeps the newest few, newest first', () => {
    const a = entry('2026-12-01T10:00', 1);
    const b = entry('2026-12-03T09:00', 1);
    const c = entry('2026-12-02T10:00', 1);
    const d = entry('2026-12-03T09:00', 1); // same minute as b, created later
    expect(latestEntries([a, b, c, d], 3).map((e) => e.id)).toEqual([d.id, b.id, c.id]);
    expect(latestEntries([a], 3)).toEqual([a]);
  });
});

describe('bottles', () => {
  // December 2026, 310 to spend: 1–6 Dec spent its 60, so each full week after it holds 70.
  const steady = entry('2026-12-02T12:00', 6_000);
  const make = (spent: number) =>
    bottles(weeklyAllowance({ today: '2026-12-09', budgetCents: 31_000, entries: [steady, entry('2026-12-08T12:00', spent)], fixedCategories: new Map(), bills: [] })!);

  it('keeps what past weeks spent, fills this one as it is spent, outlines the shares ahead', () => {
    const b = make(2_500);
    expect(b.map((x) => x.days)).toEqual(['1–6', '7–13', '14–20', '21–27', '28–31']);
    expect(b.map((x) => x.state)).toEqual(['past', 'current', 'ahead', 'ahead', 'ahead']);
    expect(b.map((x) => x.shareCents)).toEqual([6_000, 7_000, 7_000, 7_000, 4_000]);
    expect(b.map((x) => x.spentCents)).toEqual([6_000, 2_500, 0, 0, 0]);
    // Every column is a full share: the fill is the part spent.
    expect(b.map((x) => Math.round(x.fill * 100))).toEqual([100, 36, 0, 0, 0]);
    expect(b.map((x) => x.overPercent)).toEqual([null, null, null, null, null]);
    expect(b.some((x) => x.over)).toBe(false);
    // Wednesday: 3 of 7 days gone allow 30 of 70, and 25 is spent.
    expect(b.map((x) => x.status)).toEqual(['ok', 'ok', 'plan', 'plan', 'plan']);
  });

  it('turns this week amber when it spends ahead of its days, still within its share', () => {
    expect(make(4_000)[1]).toMatchObject({ status: 'pace', over: false });
    expect(make(3_000)[1]!.status).toBe('ok');
  });

  it('splits an overspent column between the share and the overspend, and lowers the weeks ahead', () => {
    const b = make(10_000);
    // 100 spent of 70: a full column, 30 (43%) over.
    expect(b[1]).toMatchObject({ shareCents: 7_000, spentCents: 10_000, overCents: 3_000, fill: 1, overPercent: 43, over: true });
    expect(b[1]!.status).toBe('over');
    // 150 left over the 18 days after this week.
    expect(b.slice(2).map((x) => x.shareCents)).toEqual([5_833, 5_833, 3_334]);
  });
});

describe('week labels', () => {
  it('names a week with its weekdays, the month once', () => {
    expect(weekSpanLabel({ from: '2026-12-07', to: '2026-12-13' }, 'en')).toBe('Mon 7 – Sun 13 Dec');
    expect(weekSpanLabel({ from: '2026-12-07', to: '2026-12-13' }, 'fr')).toBe('lun. 7 – dim. 13 déc.');
  });

  it('handles a short week, a joined nine-day one and a single day', () => {
    expect(weekSpanLabel({ from: '2026-12-28', to: '2026-12-31' }, 'en')).toBe('Mon 28 – Thu 31 Dec');
    expect(weekSpanLabel({ from: '2026-08-24', to: '2026-09-01' }, 'en')).toBe('Mon 24 Aug – Tue 1 Sept');
    expect(weekSpanLabel({ from: '2026-08-24', to: '2026-08-31' }, 'en')).toBe('Mon 24 – Mon 31 Aug');
    expect(weekSpanLabel({ from: '2026-11-01', to: '2026-11-01' }, 'en')).toBe('Sun 1 Nov');
  });
});

describe('weekShare', () => {
  it('gives back the week’s allowance from what was left when it began', () => {
    const entries = [entry('2026-12-02T12:00', 6_000), entry('2026-12-08T12:00', 2_500), entry('2026-12-24T12:00', 1_000)];
    const a = weeklyAllowance({ today: '2026-12-09', budgetCents: 31_000, entries, fixedCategories: new Map(), bills: [] })!;
    const s = weekShare(a);
    // 310 less 60 spent before the week and 10 dated later: 240 over the 25 days from the 7th.
    expect(s).toEqual({ poolCents: 24_000, monthDays: 25, weekDays: 7, from: '2026-12-07' });
    expect(Math.floor((s.poolCents * s.weekDays) / s.monthDays)).toBe(a.allowanceCents);
  });

  it('works for a joined week at the month’s end', () => {
    // August 2026 ends on a Monday: 24–31 Aug is one 8-day week.
    const a = weeklyAllowance({ today: '2026-08-27', budgetCents: 31_000, entries: [entry('2026-08-25T12:00', 700)], fixedCategories: new Map(), bills: [] })!;
    const s = weekShare(a);
    expect(s.weekDays).toBe(8);
    expect(s.monthDays).toBe(8);
    expect(Math.floor((s.poolCents * s.weekDays) / s.monthDays)).toBe(a.allowanceCents);
  });
});

describe('monthUsedUp and wholeDown', () => {
  it('tells when nothing is left to share out', () => {
    const over = weeklyAllowance({ today: '2026-12-07', budgetCents: 10_000, entries: [entry('2026-12-02T12:00', 12_000)], fixedCategories: new Map(), bills: [] })!;
    expect(monthUsedUp(over)).toBe(true);
    const fine = weeklyAllowance({ today: '2026-12-07', budgetCents: 10_000, entries: [entry('2026-12-02T12:00', 2_000)], fixedCategories: new Map(), bills: [] })!;
    expect(monthUsedUp(fine)).toBe(false);
  });

  it('rounds a per-day figure down to whole units', () => {
    expect(wholeDown(2_412)).toBe(2_400);
    expect(wholeDown(99)).toBe(0);
    expect(wholeDown(-50)).toBe(0);
  });
});

describe('msToNextDay', () => {
  it('counts to the next local midnight', () => {
    expect(msToNextDay(new Date(2026, 11, 7, 23, 59, 0))).toBe(60_000);
    expect(msToNextDay(new Date(2026, 11, 7, 0, 0, 0))).toBe(24 * 3_600_000);
  });
});

describe('looksLikeFixedCost', () => {
  it('asks from 30% of the monthly budget', () => {
    expect(looksLikeFixedCost({ amountCents: 27_000, description: 'Laptop repair' }, 90_000)).toBe(true);
    expect(looksLikeFixedCost({ amountCents: 26_999, description: 'Laptop repair' }, 90_000)).toBe(false);
    expect(looksLikeFixedCost({ amountCents: 27_000, description: 'Laptop repair' }, null)).toBe(false);
  });
  it('asks about rent whatever its size, in English, French and German', () => {
    for (const description of ['Rent', 'October rent', 'Loyer octobre', 'Miete', 'Kaltmiete Oktober']) expect(looksLikeFixedCost({ amountCents: 5_000, description }, 90_000), description).toBe(true);
    expect(looksLikeFixedCost({ amountCents: 5_000, description: 'Room', note: 'rent share' }, null)).toBe(true);
    expect(looksLikeFixedCost({ amountCents: 5_000, description: 'Parent gift' }, 90_000)).toBe(false);
    expect(looksLikeFixedCost({ amountCents: 5_000, description: 'Rental car' }, 90_000)).toBe(false);
    expect(looksLikeFixedCost({ amountCents: 5_000, description: 'Mietwagen' }, 90_000)).toBe(false);
    expect(looksLikeFixedCost({ amountCents: 0, description: 'Rent' }, 90_000)).toBe(false);
  });
});

describe('draftEntries', () => {
  const d = { amountCents: 450, currency: 'CHF', categoryId: 'food', occurredAt: '2026-12-07T09:00', repeat: false, fixed: false };
  it('counts drafts as entries; a bill or a draft marked fixed as a fixed cost', () => {
    expect(draftEntries([d, { ...d, repeat: true }, { ...d, fixed: true }], 'CHF')!.map((e) => e.fixed)).toEqual([false, true, true]);
    expect(draftEntries([d], 'CHF')![0]).toMatchObject({ amount_cents: 450, category_id: 'food', occurred_at: '2026-12-07T09:00', bill_id: null });
  });
  it('gives up on a draft in another currency (not converted before it is saved)', () => {
    expect(draftEntries([d, { ...d, currency: 'EUR' }], 'CHF')).toBeNull();
  });
});
