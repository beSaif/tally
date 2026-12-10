import { describe, expect, it } from 'vitest';
import { allowanceWith, paceCents, recoveryPlan, weeklyAllowance, type AllowanceEntry, type AllowanceInput } from '@shared/allowance';

const entry = (day: string, cents: number, extra: Partial<AllowanceEntry> = {}): AllowanceEntry => ({
  amount_cents: cents,
  home_cents: null,
  category_id: null,
  bill_id: null,
  occurred_at: `${day}T12:00`,
  ...extra,
});
const none = new Map<string, number | null>();
// December 2026: weeks 1–6, 7–13, 14–20, 21–27, 28–31. A budget of 310 is 10 a day.
const input = (today: string, entries: AllowanceEntry[], budgetCents = 31_000): AllowanceInput => ({ today, budgetCents, entries, fixedCategories: none, bills: [] });

describe('paceCents', () => {
  it('is the day-to-day share of the days gone, today included, on top of fixed costs logged', () => {
    const a = weeklyAllowance(input('2026-12-07', [entry('2026-12-01', 6_200, { fixed: true })]))!;
    // 310 − 62 fixed = 248 for 31 days, 7 days gone: 56; plus the 62 logged.
    expect(paceCents(a, '2026-12-07')).toBe(6_200 + 5_600);
  });
  it('is the whole budget on the last day, and stays inside the month', () => {
    const a = weeklyAllowance(input('2026-12-31', []))!;
    expect(paceCents(a, '2026-12-31')).toBe(31_000);
    expect(paceCents(a, '2027-01-02')).toBe(31_000);
    expect(paceCents(a, '2026-11-30')).toBe(0);
  });
});

describe('recoveryPlan', () => {
  it('is null while the week is within its share', () => {
    const a = weeklyAllowance(input('2026-12-08', [entry('2026-12-02', 6_000), entry('2026-12-08', 2_000)]))!;
    expect(recoveryPlan(a)).toBeNull();
  });

  it('shares what is left over the weeks ahead, per full week, and says what they would have had', () => {
    // First week spends its 60; this week gets 70 and spends 100: 30 over.
    const a = weeklyAllowance(input('2026-12-08', [entry('2026-12-02', 6_000), entry('2026-12-08', 10_000)]))!;
    expect(a.weekLeftCents).toBe(-3_000);
    // 310 − 160 = 150 left for the 18 days from the 14th: 58.33 a week, 8.33 a day; 180 without the overspend: 70.
    expect(recoveryPlan(a)).toEqual({ kind: 'weeks', overCents: 3_000, weeks: 3, perWeekCents: 5_833, perDayCents: 833, usualPerWeekCents: 7_000 });
  });

  it('leaves spending already dated in a week ahead to that week', () => {
    const a = weeklyAllowance(input('2026-12-08', [entry('2026-12-02', 6_000), entry('2026-12-08', 10_000), entry('2026-12-15', 1_800)]))!;
    const plan = recoveryPlan(a)!;
    expect(plan.kind).toBe('weeks');
    // The pool stays 150 for those 18 days: the 18 dated on the 15th is that week's to spend.
    if (plan.kind === 'weeks') expect(plan.perWeekCents).toBe(5_833);
  });

  it('gives the one week left its own figure, short as it is', () => {
    // 180 spent by the 20th leaves 130 for the 11 days from the 21st: this week's share is 82.72.
    const a = weeklyAllowance(input('2026-12-22', [entry('2026-12-10', 18_000), entry('2026-12-22', 6_000)]))!;
    expect(recoveryPlan(a)).toBeNull();
    const b = weeklyAllowance(input('2026-12-22', [entry('2026-12-10', 18_000), entry('2026-12-22', 10_000)]))!;
    // 130 − 100 = 30 for the last 4 days, all of it that week's; 47.28 without the overspend.
    expect(recoveryPlan(b)).toMatchObject({ kind: 'weeks', weeks: 1, perWeekCents: 3_000, usualPerWeekCents: 3_000 + (10_000 - b.allowanceCents) });
  });

  it('says when nothing is left for the weeks ahead', () => {
    const a = weeklyAllowance(input('2026-12-08', [entry('2026-12-08', 40_000)]))!;
    expect(recoveryPlan(a)).toEqual({ kind: 'spent', overCents: 40_000 - a.allowanceCents });
  });

  it('says when it is the month’s last week', () => {
    const a = weeklyAllowance(input('2026-12-29', [entry('2026-12-29', 40_000)]))!;
    expect(recoveryPlan(a)).toEqual({ kind: 'last', overCents: 9_000 });
  });
});

describe('allowanceWith', () => {
  it('lowers what is left this week by a day-to-day entry, and a fixed one by its share', () => {
    const base = input('2026-12-07', [entry('2026-12-02', 6_000)]);
    expect(weeklyAllowance(base)!.weekLeftCents).toBe(7_000);
    expect(allowanceWith(base, [entry('2026-12-07', 2_500)])!.weekLeftCents).toBe(4_500);
    // A fixed cost comes off the month first: the week's share shrinks by its part, 7/25 of 100.
    expect(allowanceWith(base, [entry('2026-12-07', 10_000, { fixed: true })])!.weekLeftCents).toBe(4_200);
  });
});
