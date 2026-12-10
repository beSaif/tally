import { describe, expect, it } from 'vitest';
import type { Entry } from '@shared/api';
import {
  fixedCents,
  amountInputValue,
  dayLabel,
  deltaPercent,
  elapsedDays,
  elapsedMonths,
  formatDuration,
  groupByDay,
  monthLong,
  monthShortYear,
  periodLabel,
  arrowPercent,
  categoryChange,
  comparedLabel,
  sumCents,
  totalsByCategory,
  weekRangeLabel,
  whenLabel,
  weekdayDayMonthYear,
  dayShortMonthYear,
} from '@app/lib/format';

const TODAY = '2026-10-05'; // a Monday

const entry = (id: string, occurred_at: string, amount_cents: number, created_at = 0): Entry => ({
  id,
  amount_cents,
  currency: 'CHF',
  home_cents: amount_cents,
  description: id,
  category_id: null,
  category_name: null,
  occurred_at,
  note: null,
  source: 'text',
  bill_id: null,
  fixed: false,
  created_at,
  updated_at: created_at,
});

describe('day and time labels', () => {
  it('names day groups Today / Yesterday / weekday + day', () => {
    expect(dayLabel(TODAY, TODAY, 'en')).toBe('Today');
    expect(dayLabel('2026-10-04', TODAY, 'en')).toBe('Yesterday');
    expect(dayLabel('2026-10-03', TODAY, 'en')).toBe('Sat 03');
    expect(dayLabel('2026-10-04', TODAY, 'fr')).toBe('Hier');
    expect(dayLabel('2026-10-03', TODAY, 'fr')).toBe('sam. 03');
  });

  it('writes the confirm sheet "When"', () => {
    expect(whenLabel('2026-10-05T20:14', TODAY, 'en')).toBe('Today, 20:14');
    expect(whenLabel('2026-10-04T12:40', TODAY, 'en')).toBe('Yesterday, 12:40');
    expect(whenLabel('2026-10-03T11:20', TODAY, 'en')).toBe('Sat 03, 11:20');
    expect(whenLabel('2026-10-05T20:14', TODAY, 'fr')).toBe('Aujourd’hui, 20:14');
    // Another month is named, another year too: a backdated entry can be checked.
    expect(whenLabel('2026-09-20T12:00', TODAY, 'en')).toBe('Sun 20 Sept, 12:00');
    expect(whenLabel('2026-09-20T12:00', TODAY, 'fr')).toBe('dim. 20 sept., 12:00');
    expect(whenLabel('2025-12-24T19:00', TODAY, 'en')).toBe('Wed 24 Dec 2025, 19:00');
    expect(whenLabel('2026-09-30T12:00', '2026-10-01', 'en')).toBe('Yesterday, 12:00');
  });

  it('adds the year to a date in another year only', () => {
    expect(weekdayDayMonthYear('2026-10-15', TODAY, 'fr')).toBe('jeu. 15 oct.');
    expect(weekdayDayMonthYear('2027-10-15', TODAY, 'fr')).toBe('ven. 15 oct. 2027');
    expect(dayShortMonthYear('2026-10-15', TODAY, 'en')).toBe('15 Oct');
    expect(dayShortMonthYear('2028-01-15', TODAY, 'en')).toBe('15 Jan 2028');
  });

  it('labels months and periods', () => {
    expect(monthShortYear(TODAY, 'en')).toBe('Oct 2026');
    expect(monthLong('2026-09-01', 'en')).toBe('September');
    expect(monthLong('2026-09-01', 'fr')).toBe('septembre');
    expect(periodLabel('month', { from: '2026-10-01', to: '2026-10-31' }, 'en')).toBe('October 2026');
    expect(periodLabel('year', { from: '2026-01-01', to: '2026-12-31' }, 'en')).toBe('2026');
    expect(periodLabel('week', { from: '2026-10-05', to: '2026-10-11' }, 'en')).toBe('Week 41 · 5–11 Oct');
    expect(periodLabel('week', { from: '2026-10-05', to: '2026-10-11' }, 'fr')).toBe('Semaine 41 · 5–11 oct.');
    expect(weekRangeLabel({ from: '2026-09-28', to: '2026-10-04' }, 'en')).toBe('28 Sept – 4 Oct');
  });

  it('formats the recording timer', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(6_400)).toBe('0:06');
    expect(formatDuration(60_000)).toBe('1:00');
  });
});

describe('grouping', () => {
  it('groups newest day first, newest entry first, with day totals', () => {
    const groups = groupByDay([
      entry('a', '2026-10-04T09:00', 100),
      entry('b', '2026-10-05T12:00', 250, 1),
      entry('c', '2026-10-05T12:00', 50, 2),
      entry('d', '2026-10-05T08:00', 1000),
    ]);
    expect(groups.map((g) => [g.day, g.totalCents, g.entries.map((e) => e.id)])).toEqual([
      ['2026-10-05', 1300, ['c', 'b', 'd']],
      ['2026-10-04', 100, ['a']],
    ]);
    expect(sumCents(groups.flatMap((g) => g.entries))).toBe(1400);
  });

  it('counts an entry in another currency at what it converted to, or as it is while no rate is known', () => {
    const eur = { ...entry('eur', '2026-10-05T12:00', 1760), currency: 'EUR', home_cents: 1584 };
    const pending = { ...entry('usd', '2026-10-05T13:00', 1000), currency: 'USD', home_cents: null };
    const groups = groupByDay([entry('chf', '2026-10-05T08:00', 1865), eur, pending]);
    expect(groups.map((g) => g.totalCents)).toEqual([1865 + 1584 + 1000]);
    expect(sumCents([eur, pending])).toBe(2584);
    expect(totalsByCategory([eur])).toEqual([{ name: null, totalCents: 1584 }]);
  });
});

describe('overview maths', () => {
  it('totals entries per category, largest first, keeping uncategorised apart from a category called Other', () => {
    const e = (category_name: string | null, amount_cents: number) => ({ category_name, amount_cents, home_cents: amount_cents });
    expect(totalsByCategory([e('Dining', 450), e(null, 1200), e('Groceries', 2340), e('Dining', 2100), e('Other', 100)])).toEqual([
      { name: 'Dining', totalCents: 2550 },
      { name: 'Groceries', totalCents: 2340 },
      { name: null, totalCents: 1200 },
      { name: 'Other', totalCents: 100 },
    ]);
    expect(totalsByCategory([])).toEqual([]);
  });

  it('counts as fixed what is marked, paid a bill or sits in a fixed category, at its home amount', () => {
    const e = (over: Partial<Entry>) => ({ amount_cents: 1000, home_cents: 1000, fixed: false, bill_id: null, category_id: 'food', ...over });
    const cats = [{ id: 'rent', fixed: true }, { id: 'food', fixed: false }];
    const entries = [e({}), e({ fixed: true, amount_cents: 38_000, home_cents: 38_000 }), e({ bill_id: 'b' }), e({ category_id: 'rent', amount_cents: 500, home_cents: 450 }), e({ category_id: null })];
    expect(fixedCents(entries, cats)).toBe(38_000 + 1000 + 450);
    expect(fixedCents([e({})], cats)).toBe(0);
  });

  it('counts the days and months of a period that have started', () => {
    expect(elapsedDays({ from: '2026-10-01', to: '2026-10-31' }, TODAY)).toBe(5);
    expect(elapsedDays({ from: '2026-09-01', to: '2026-09-30' }, TODAY)).toBe(30);
    expect(elapsedDays({ from: '2026-11-01', to: '2026-11-30' }, TODAY)).toBe(0);
    expect(elapsedMonths({ from: '2026-01-01', to: '2026-12-31' }, TODAY)).toBe(10);
    expect(elapsedMonths({ from: '2025-01-01', to: '2025-12-31' }, TODAY)).toBe(12);
  });

  it('shows a delta only against a previous total', () => {
    expect(deltaPercent(28610, 24250)).toBe(18);
    expect(deltaPercent(100, 0)).toBeNull();
    expect(deltaPercent(100, undefined)).toBeNull();
    expect(arrowPercent(18)).toBe('↑18');
    expect(arrowPercent(-5)).toBe('↓5');
    expect(arrowPercent(0)).toBe('0');
  });

  it("tells a category's change apart: up, down, the same, new, or nothing to compare", () => {
    expect(categoryChange(28610, 24250, true)).toEqual({ kind: 'up', percent: 18 });
    expect(categoryChange(9500, 10000, true)).toEqual({ kind: 'down', percent: -5 });
    expect(categoryChange(24000, 24000, true)).toEqual({ kind: 'same', percent: 0 });
    // Nothing there before, but the period had spending: new this period.
    expect(categoryChange(41230, undefined, true)).toEqual({ kind: 'new' });
    expect(categoryChange(41230, 0, true)).toEqual({ kind: 'new' });
    // The compared period had nothing at all: no change to show.
    expect(categoryChange(41230, 24000, false)).toBeNull();
    expect(categoryChange(0, undefined, true)).toBeNull();
  });

  it('names what a period is compared with', () => {
    const sep = { from: '2026-09-01', to: '2026-09-30' };
    expect(comparedLabel('month', sep, sep, 'en')).toBe('September');
    expect(comparedLabel('month', sep, { from: '2026-09-01', to: '2026-09-05' }, 'en')).toBe('1–5 Sept');
    expect(comparedLabel('year', { from: '2025-01-01', to: '2025-12-31' }, { from: '2025-01-01', to: '2025-10-05' }, 'en')).toBe('1 Jan – 5 Oct 2025');
  });
});

describe('inputs', () => {
  it('writes amounts for inputs without grouping', () => {
    expect(amountInputValue(2100)).toBe('21.00');
    expect(amountInputValue(128460)).toBe('1284.60');
  });
});
