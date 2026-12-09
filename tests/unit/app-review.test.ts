/** The weekly review's pure helpers (src/app/lib/review.ts). */
import { describe, expect, it } from 'vitest';
import type { Bill, Entry } from '@shared/api';
import { weeklyAllowance } from '@shared/allowance';
import {
  billsDueIn,
  categoryChanges,
  entriesToSort,
  lastCompleteWeek,
  reviewLoadRange,
  reviewWeek,
  weekAllowanceCents,
  weekSummary,
  weekTotals,
} from '@app/lib/review';

let seq = 0;
function entry(occurred_at: string, cents: number, extra: Partial<Entry> = {}): Entry {
  seq++;
  return { id: `e${seq}`, amount_cents: cents, currency: 'CHF', home_cents: null, description: `e${seq}`, category_id: null, category_name: null, occurred_at, note: null, source: 'text', bill_id: null, fixed: false, created_at: seq, updated_at: seq, ...extra };
}
const inCat = (id: string) => ({ category_id: id, category_name: id[0]!.toUpperCase() + id.slice(1) });
const NO_FIXED = new Map<string, number | null>();

describe('which week', () => {
  it('is last Monday to Sunday by default, any day of this week', () => {
    expect(lastCompleteWeek('2026-10-05')).toEqual({ from: '2026-09-28', to: '2026-10-04' });
    expect(lastCompleteWeek('2026-10-11')).toEqual({ from: '2026-09-28', to: '2026-10-04' });
    expect(reviewWeek(null, '2026-10-07')).toEqual({ from: '2026-09-28', to: '2026-10-04' });
  });

  it('steps back with ?w= (any day of the week), never into a week not over yet', () => {
    expect(reviewWeek('2026-09-23', '2026-10-07')).toEqual({ from: '2026-09-21', to: '2026-09-27' });
    expect(reviewWeek('2026-10-06', '2026-10-07')).toEqual({ from: '2026-09-28', to: '2026-10-04' });
    expect(reviewWeek('2026-13-40', '2026-10-07')).toEqual({ from: '2026-09-28', to: '2026-10-04' });
  });

  it('loads the four weeks before and the whole of its months', () => {
    expect(reviewLoadRange({ from: '2026-09-28', to: '2026-10-04' })).toEqual({ from: '2026-08-31', to: '2026-10-31' });
    expect(reviewLoadRange({ from: '2026-10-19', to: '2026-10-25' })).toEqual({ from: '2026-09-21', to: '2026-10-31' });
  });
});

describe('totals and allowance', () => {
  const week = { from: '2026-10-12', to: '2026-10-18' };

  it('splits the week into fixed and day-to-day as the allowance does', () => {
    const fixed = new Map<string, number | null>([['rent', null]]);
    const list = [entry('2026-10-12T09:00', 1_000), entry('2026-10-13T09:00', 50_000, inCat('rent')), entry('2026-10-14T09:00', 2_000, { bill_id: 'b' }), entry('2026-10-19T09:00', 9_999)];
    expect(weekTotals(list, week, fixed)).toEqual({ totalCents: 53_000, fixedCents: 52_000, dailyCents: 1_000, count: 3 });
  });

  it('is null without a budget', () => {
    expect(weekAllowanceCents({ week, budgetCents: null, entries: [], fixedCategories: NO_FIXED, bills: [] })).toBeNull();
  });

  it('matches the week Home showed, inside one month', () => {
    const entries = [entry('2026-10-02T09:00', 30_000), entry('2026-10-13T09:00', 5_000)];
    const home = weeklyAllowance({ today: '2026-10-18', budgetCents: 310_000, entries, fixedCategories: NO_FIXED, bills: [] })!;
    const shown = home.weeks.find((w) => w.range.from === week.from)!;
    expect(weekAllowanceCents({ week, budgetCents: 310_000, entries, fixedCategories: NO_FIXED, bills: [] })).toBe(shown.allowanceCents);
  });

  it('takes each month’s share across a month end', () => {
    // 28 Sep – 4 Oct: September's last week (28–30) and October's first (1–4).
    const allowance = weekAllowanceCents({ week: { from: '2026-09-28', to: '2026-10-04' }, budgetCents: 310_000, entries: [], fixedCategories: NO_FIXED, bills: [] });
    const sep = weeklyAllowance({ today: '2026-09-30', budgetCents: 310_000, entries: [], fixedCategories: NO_FIXED, bills: [] })!;
    const oct = weeklyAllowance({ today: '2026-10-04', budgetCents: 310_000, entries: [], fixedCategories: NO_FIXED, bills: [] })!;
    expect(allowance).toBe(sep.weeks.at(-1)!.allowanceCents + oct.weeks[0]!.allowanceCents);
    expect(oct.weeks[0]!.allowanceCents).toBe(40_000); // 3 100 over 31 days: 100 a day, 4 days
  });
});

describe('categoryChanges', () => {
  const week = { from: '2026-10-12', to: '2026-10-18' };
  const list = [
    entry('2026-10-13T09:00', 12_000, inCat('dining')),
    entry('2026-10-14T09:00', 5_000, inCat('food')),
    entry('2026-10-14T10:00', 2_000),
    // The four weeks before: two of them have entries.
    entry('2026-09-22T09:00', 4_000, inCat('dining')),
    entry('2026-10-06T09:00', 10_000, inCat('food')),
    entry('2026-10-07T09:00', 2_000, inCat('fun')),
    // Too early to count.
    entry('2026-09-10T09:00', 99_000, inCat('dining')),
  ];

  it('averages over the earlier weeks that had entries, and ranks the largest moves either way', () => {
    const c = categoryChanges(list, week);
    expect(c.weeks).toBe(2);
    expect(c.top.map((x) => [x.name, x.cents, x.averageCents, x.diffCents])).toEqual([
      ['Dining', 12_000, 2_000, 10_000],
      [null, 2_000, 0, 2_000],
      ['Fun', 0, 1_000, -1_000],
    ]);
  });

  it('has nothing to compare when the weeks before are empty', () => {
    const c = categoryChanges(list.slice(0, 3), week);
    expect(c.weeks).toBe(0);
    expect(c.top).toEqual([]);
    expect(c.all.map((x) => x.cents)).toEqual([12_000, 5_000, 2_000]);
  });

  it('becomes the written summary’s data, the average week as the one before', () => {
    const s = weekSummary(list, week, categoryChanges(list, week));
    expect(s.total_cents).toBe(19_000);
    expect(s.count).toBe(3);
    expect(s.previous?.total_cents).toBe(2_000 + 5_000 + 1_000);
    expect(s.by_category.find((r) => r.name === 'Food')).toMatchObject({ total_cents: 5_000, count: 1, prev_total_cents: 5_000 });
    expect(s.by_day.map((d) => d.day)).toEqual(['2026-10-13', '2026-10-14']);
  });
});

describe('entriesToSort', () => {
  const week = { from: '2026-10-12', to: '2026-10-18' };
  const coop = (at: string, cat: string | null, cents = 4_000) => entry(at, cents, { description: 'Coop ', ...(cat ? inCat(cat) : {}) });

  it('lists "Other" with the usual category, and what is usually filed elsewhere; largest first', () => {
    const list = [
      coop('2026-10-13T09:00', 'dining', 4_100),
      entry('2026-10-14T09:00', 9_000, { description: 'Pharmacy' }),
      entry('2026-10-15T09:00', 1_000, { description: 'COOP' }),
      coop('2026-09-20T09:00', 'groceries'),
      coop('2026-10-01T09:00', 'groceries'),
      coop('2026-10-08T09:00', 'groceries'),
    ];
    const out = entriesToSort(list, week);
    expect(out.map((s) => [s.entry.description, s.reason, s.suggested])).toEqual([
      ['Pharmacy', 'other', null],
      ['Coop ', 'elsewhere', 'groceries'],
      ['COOP', 'other', 'groceries'],
    ]);
  });

  it('needs a clear habit: twice, and most of the others', () => {
    const list = [coop('2026-10-13T09:00', 'dining'), coop('2026-10-01T09:00', 'groceries'), coop('2026-10-02T09:00', 'fun'), coop('2026-10-03T09:00', 'dining')];
    expect(entriesToSort(list, week)).toEqual([]);
  });

  it('leaves bill payments alone', () => {
    const list = [entry('2026-10-13T09:00', 4_000, { description: 'Rent', bill_id: 'b', ...inCat('fun') }), entry('2026-09-13T09:00', 4_000, { description: 'Rent', ...inCat('home') }), entry('2026-08-13T09:00', 4_000, { description: 'Rent', ...inCat('home') })];
    expect(entriesToSort(list, week)).toEqual([]);
  });
});

describe('billsDueIn', () => {
  const bill = (extra: Partial<Bill>): Bill => ({ id: 'b', amount_cents: 1_000, currency: 'CHF', description: 'Gym', category_id: null, category_name: null, cadence: 'weekly', anchor: '2026-09-02', next_due: '2026-10-07', mode: 'ask', created_at: 1, updated_at: 1, ...extra });

  it('lists each occurrence still to pay in the week, soonest first', () => {
    const range = { from: '2026-10-05', to: '2026-10-11' };
    const out = billsDueIn([bill({ id: 'm', description: 'Phone', cadence: 'monthly', anchor: '2026-01-06', next_due: '2026-10-06' }), bill({}), bill({ id: 'paid', next_due: '2026-10-14' })], range);
    expect(out.map((d) => [d.bill.id, d.day])).toEqual([
      ['m', '2026-10-06'],
      ['b', '2026-10-07'],
    ]);
  });
});
