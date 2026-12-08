import { describe, expect, it } from 'vitest';
import { billsDueCents, monthWeeks, weeklyAllowance, type AllowanceBill, type AllowanceEntry } from '@shared/allowance';

const entry = (day: string, cents: number, extra: Partial<AllowanceEntry> = {}): AllowanceEntry => ({
  amount_cents: cents,
  home_cents: null,
  category_id: null,
  bill_id: null,
  occurred_at: `${day}T12:00`,
  ...extra,
});
const none = new Map<string, number | null>();

describe('monthWeeks', () => {
  it('cuts Monday-to-Sunday weeks to the month', () => {
    // December 2026 starts on a Tuesday and ends on a Thursday.
    expect(monthWeeks({ from: '2026-12-01', to: '2026-12-31' })).toEqual([
      { from: '2026-12-01', to: '2026-12-06' },
      { from: '2026-12-07', to: '2026-12-13' },
      { from: '2026-12-14', to: '2026-12-20' },
      { from: '2026-12-21', to: '2026-12-27' },
      { from: '2026-12-28', to: '2026-12-31' },
    ]);
  });
});

describe('weeklyAllowance', () => {
  it('needs a budget', () => {
    expect(weeklyAllowance({ today: '2026-12-07', budgetCents: null, entries: [], fixedCategories: none, bills: [] })).toBeNull();
  });

  // The first week (1–6 Dec) spends exactly its share of 310 over 31 days: 60.
  const steady = entry('2026-12-02', 6_000);

  it('shares the month evenly by days', () => {
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 31_000, entries: [steady], fixedCategories: none, bills: [] })!;
    expect(a.week).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    // 250 left over the 25 days from the 7th, 7 of them this week.
    expect(a.allowanceCents).toBe(7_000);
    expect(a.weekLeftCents).toBe(7_000);
    expect(a.daysLeft).toBe(7);
    expect(a.perDayCents).toBe(1_000);
    expect(a.weeks.map((w) => w.state)).toEqual(['past', 'current', 'ahead', 'ahead', 'ahead']);
    expect(a.weeks[0]!.allowanceCents).toBe(6_000);
    expect(a.next).toEqual({ range: { from: '2026-12-14', to: '2026-12-20' }, allowanceCents: 7_000 });
  });

  it('rolls what a week leaves unspent into the weeks after it', () => {
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 31_000, entries: [], fixedCategories: none, bills: [] })!;
    expect(a.allowanceCents).toBe(Math.floor((31_000 * 7) / 25));
    const last = weeklyAllowance({ today: '2026-12-29', budgetCents: 31_000, entries: [], fixedCategories: none, bills: [] })!;
    expect(last.allowanceCents).toBe(31_000);
  });

  it('keeps the allowance still while the week runs; spending lowers what is left', () => {
    const entries = [steady, entry('2026-12-08', 2_500)];
    const a = weeklyAllowance({ today: '2026-12-09', budgetCents: 31_000, entries, fixedCategories: none, bills: [] })!;
    expect(a.allowanceCents).toBe(7_000);
    expect(a.weekSpentCents).toBe(2_500);
    expect(a.weekLeftCents).toBe(4_500);
    expect(a.daysLeft).toBe(5);
    expect(a.perDayCents).toBe(900);
  });

  it('carries an overspent week into the ones after it', () => {
    const entries = [entry('2026-12-02', 16_000)]; // week 1 spent half the month
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 31_000, entries, fixedCategories: none, bills: [] })!;
    // 150 left over 25 days.
    expect(a.allowanceCents).toBe(4_200);
    expect(a.weeks[0]!.spentCents).toBe(16_000);
    expect(a.weeks[0]!.allowanceCents).toBe(6_000);
  });

  it('shows the next week lower when this one is overspent', () => {
    const entries = [steady, entry('2026-12-08', 10_000)];
    const a = weeklyAllowance({ today: '2026-12-09', budgetCents: 31_000, entries, fixedCategories: none, bills: [] })!;
    expect(a.weekLeftCents).toBe(-3_000);
    expect(a.perDayCents).toBe(0);
    // 250 from the 7th, less the 100 this week spent: 150 over the 18 days after it, 7 of them.
    expect(a.next).toEqual({ range: { from: '2026-12-14', to: '2026-12-20' }, allowanceCents: 5_833 });
  });

  it('sets fixed costs aside: logged, bills due, and fixed category budgets', () => {
    const fixed = new Map<string, number | null>([['rent', 150_000], ['phone', null]]);
    const bills: AllowanceBill[] = [
      { amount_cents: 1_890, category_id: 'subs', cadence: 'monthly', anchor: '2026-01-15', next_due: '2026-12-15' },
      { amount_cents: 3_000, category_id: 'phone', cadence: 'monthly', anchor: '2026-01-02', next_due: '2027-01-02' },
    ];
    const entries = [entry('2026-12-02', 3_000, { category_id: 'phone', bill_id: 'b2' }), entry('2026-12-03', 5_000)];
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 250_000, entries, fixedCategories: fixed, bills })!;
    expect(a.fixed).toEqual({ loggedCents: 3_000, dueCents: 1_890, reservedCents: 150_000, totalCents: 154_890 });
    expect(a.dailyBudgetCents).toBe(95_110);
    expect(a.dailySpentCents).toBe(5_000);
    expect(a.monthLeftCents).toBe(250_000 - 8_000 - 1_890 - 150_000);
    // (951.10 − 50) over 25 days, 7 of them.
    expect(a.allowanceCents).toBe(Math.floor(((95_110 - 5_000) * 7) / 25));
  });

  it('sets an entry marked fixed aside, so the week it was paid in keeps its share', () => {
    // December, 310 to spend: a 120 insurance premium on the 2nd, in a day-to-day category.
    const premium = entry('2026-12-02', 12_000, { category_id: 'health' });
    const counted = weeklyAllowance({ today: '2026-12-02', budgetCents: 31_000, entries: [premium], fixedCategories: none, bills: [] })!;
    expect(counted.weekSpentCents).toBe(12_000);
    expect(counted.weekLeftCents).toBeLessThan(0);
    const marked = weeklyAllowance({ today: '2026-12-02', budgetCents: 31_000, entries: [{ ...premium, fixed: true }], fixedCategories: none, bills: [] })!;
    expect(marked.fixed.loggedCents).toBe(12_000);
    expect(marked.weekSpentCents).toBe(0);
    // 190 left for day-to-day, shared by every day of the month: 1–6 Dec gets 6 of 31.
    expect(marked.dailyBudgetCents).toBe(19_000);
    expect(marked.allowanceCents).toBe(Math.floor((19_000 * 6) / 31));
  });

  it('stops holding a fixed budget once rent is logged', () => {
    const fixed = new Map<string, number | null>([['rent', 150_000]]);
    const entries = [entry('2026-12-01', 155_000, { category_id: 'rent' })];
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 250_000, entries, fixedCategories: fixed, bills: [] })!;
    expect(a.fixed).toEqual({ loggedCents: 155_000, dueCents: 0, reservedCents: 0, totalCents: 155_000 });
  });

  it('gives nothing when fixed costs take the whole budget', () => {
    const entries = [entry('2026-12-01', 300_000, { bill_id: 'rent' })];
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 250_000, entries, fixedCategories: none, bills: [] })!;
    expect(a.allowanceCents).toBe(0);
    expect(a.perDayCents).toBe(0);
  });

  it('gives a short last week its days only', () => {
    const a = weeklyAllowance({ today: '2026-12-29', budgetCents: 31_000, entries: [entry('2026-12-20', 27_000)], fixedCategories: none, bills: [] })!;
    expect(a.week).toEqual({ from: '2026-12-28', to: '2026-12-31' });
    expect(a.allowanceCents).toBe(4_000);
    expect(a.next).toBeNull();
  });

  it('reserves entries dated later in the month', () => {
    const entries = [steady, entry('2026-12-24', 5_000)];
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 31_000, entries, fixedCategories: none, bills: [] })!;
    expect(a.allowanceCents).toBe(Math.floor((20_000 * 7) / 25));
  });

  it('counts other currencies at their converted amount, and ignores other months', () => {
    const entries = [entry('2026-12-08', 1_000, { home_cents: 1_100 }), entry('2026-11-30', 9_999)];
    const a = weeklyAllowance({ today: '2026-12-08', budgetCents: 31_000, entries, fixedCategories: none, bills: [] })!;
    expect(a.weekSpentCents).toBe(1_100);
    expect(a.spentCents).toBe(1_100);
  });
});

describe('weeklyAllowance, review cases', () => {
  const steady = entry('2026-12-02', 6_000);

  it('keeps an overdue bill set aside until it is paid, so the week does not jump', () => {
    const bill: AllowanceBill = { id: 'b', amount_cents: 10_000, category_id: null, cadence: 'monthly', anchor: '2026-01-08', next_due: '2026-12-08' };
    const before = weeklyAllowance({ today: '2026-12-07', budgetCents: 31_000, entries: [steady], fixedCategories: none, bills: [bill] })!;
    const overdue = weeklyAllowance({ today: '2026-12-09', budgetCents: 31_000, entries: [steady], fixedCategories: none, bills: [bill] })!;
    const paid = weeklyAllowance({
      today: '2026-12-09',
      budgetCents: 31_000,
      entries: [steady, entry('2026-12-09', 10_000, { bill_id: 'b' })],
      fixedCategories: none,
      bills: [{ ...bill, next_due: '2027-01-08' }],
    })!;
    expect(overdue.allowanceCents).toBe(before.allowanceCents);
    expect(paid.allowanceCents).toBe(before.allowanceCents);
  });

  it('counts a bill payment moved to another category against the bill’s own budget', () => {
    const fixed = new Map<string, number | null>([['rent', 15_000]]);
    const bill: AllowanceBill = { id: 'r', amount_cents: 15_000, category_id: 'rent', cadence: 'monthly', anchor: '2026-01-01', next_due: '2027-01-01' };
    const entries = [entry('2026-12-01', 15_000, { bill_id: 'r', category_id: 'housing' })];
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 31_000, entries, fixedCategories: fixed, bills: [bill] })!;
    expect(a.fixed.totalCents).toBe(15_000);
  });

  it('converts a bill in another currency at the month’s rate for it', () => {
    const bill: AllowanceBill = { amount_cents: 1_000, currency: 'EUR', category_id: null, cadence: 'monthly', anchor: '2026-01-20', next_due: '2026-12-20' };
    const entries = [entry('2026-12-03', 2_000, { currency: 'EUR', home_cents: 1_900 })];
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 31_000, entries, fixedCategories: none, bills: [bill], currency: 'CHF' })!;
    expect(a.fixed.dueCents).toBe(950);
  });

  it('gives a week ahead back its own promised spending', () => {
    const entries = [steady, entry('2026-12-24', 5_000)];
    const a = weeklyAllowance({ today: '2026-12-07', budgetCents: 31_000, entries, fixedCategories: none, bills: [] })!;
    const week = a.weeks.find((w) => w.range.from === '2026-12-21')!;
    // If every week before it spends its share, it still gets about what the others do.
    expect(week.allowanceCents).toBeGreaterThan(6_500);
    expect(week.spentCents).toBe(5_000);
  });

  it('joins a one- or two-day sliver at a month’s edge to its neighbour', () => {
    // August 2026 ends on a Monday; November 2026 starts on a Sunday.
    expect(monthWeeks({ from: '2026-08-01', to: '2026-08-31' }).at(-1)).toEqual({ from: '2026-08-24', to: '2026-08-31' });
    expect(monthWeeks({ from: '2026-11-01', to: '2026-11-30' })[0]).toEqual({ from: '2026-11-01', to: '2026-11-08' });
    const a = weeklyAllowance({ today: '2026-08-31', budgetCents: 31_000, entries: [entry('2026-08-10', 20_000)], fixedCategories: none, bills: [] })!;
    expect(a.week).toEqual({ from: '2026-08-24', to: '2026-08-31' });
    expect(a.daysLeft).toBe(1);
  });
});

describe('billsDueCents', () => {
  it('counts each occurrence still to pay, overdue ones included, back a month at most', () => {
    const weekly: AllowanceBill = { amount_cents: 1_000, category_id: null, cadence: 'weekly', anchor: '2026-11-02', next_due: '2026-12-07' };
    expect(billsDueCents([weekly], '2026-12-01', '2026-12-31')).toBe(4_000);
    const overdue: AllowanceBill = { amount_cents: 500, category_id: null, cadence: 'monthly', anchor: '2026-10-28', next_due: '2026-11-28' };
    expect(billsDueCents([overdue], '2026-12-01', '2026-12-31')).toBe(1_000);
    const forgotten: AllowanceBill = { amount_cents: 1_000, category_id: null, cadence: 'weekly', anchor: '2026-01-05', next_due: '2026-02-02' };
    // 2 Nov onwards only: nine Mondays to 28 Dec.
    expect(billsDueCents([forgotten], '2026-12-01', '2026-12-31')).toBe(9_000);
  });
});
