import { describe, expect, it } from 'vitest';
import type { Bill } from '@shared/api';
import { cumulative, dayAt, niceTicks, projectMonth, spreadLabels, upcomingBills } from '@app/lib/dashboard';

const oct = { from: '2026-10-01', to: '2026-10-31' };

describe('cumulative', () => {
  const byDay = [
    { day: '2026-10-01', total_cents: 1000 },
    { day: '2026-10-03', total_cents: 500 },
    { day: '2026-10-03', total_cents: 250 },
    { day: '2026-11-01', total_cents: 9999 },
  ];
  it('gives one running total per day, carrying quiet days forward', () => {
    const all = cumulative(byDay, oct.from, oct.to);
    expect(all).toHaveLength(31);
    expect(all.slice(0, 4)).toEqual([1000, 1000, 1750, 1750]);
    expect(all[30]).toBe(1750);
  });
  it('stops at untilDay', () => {
    expect(cumulative(byDay, oct.from, oct.to, '2026-10-03')).toEqual([1000, 1000, 1750]);
    expect(cumulative(byDay, oct.from, oct.to, '2026-12-01')).toHaveLength(31);
  });
  it('is empty with no days and zeros with no spending', () => {
    expect(cumulative([], oct.from, oct.to, '2026-10-02')).toEqual([0, 0]);
    expect(cumulative([], oct.from, oct.to, '2026-09-30')).toEqual([]);
  });
});

describe('projectMonth', () => {
  it('extrapolates the pace to month end', () => {
    expect(projectMonth(10_000, '2026-10-10', oct)).toBe(31_000);
  });
  it('waits for three days, and only works inside the month', () => {
    expect(projectMonth(10_000, '2026-10-02', oct)).toBeNull();
    expect(projectMonth(10_000, '2026-10-03', oct)).toBe(103_333);
    expect(projectMonth(10_000, '2026-11-02', oct)).toBeNull();
    expect(projectMonth(10_000, '2026-09-30', oct)).toBeNull();
  });
  it('adds fixed costs flat instead of extrapolating them', () => {
    // 563 by the 5th, 475 of it rent and a phone bill: 88 a 5 days is 545.60 for the month, plus the 475.
    expect(projectMonth(56_300, '2026-10-05', oct, 47_500)).toBe(54_560 + 47_500);
    // A bill still due this month counts too.
    expect(projectMonth(56_300, '2026-10-05', oct, 47_500, 50_500)).toBe(54_560 + 50_500);
  });
});

describe('niceTicks', () => {
  it('rounds to a friendly step that covers the max', () => {
    expect(niceTicks(95_000)).toEqual([50_000, 100_000, 150_000]);
    expect(niceTicks(30_000)).toEqual([10_000, 20_000, 30_000]);
    expect(niceTicks(120_000, 4)).toEqual([50_000, 100_000, 150_000, 200_000]);
  });
  it('never goes below one unit and handles zero', () => {
    expect(niceTicks(0)).toEqual([100, 200, 300]);
    expect(niceTicks(150)).toEqual([100, 200, 300]);
  });
  it('always reaches the max', () => {
    for (const max of [1, 999, 12_345, 777_777, 5_000_000]) {
      const ticks = niceTicks(max);
      expect(ticks[ticks.length - 1]).toBeGreaterThanOrEqual(max);
    }
  });
});

describe('upcomingBills', () => {
  const bill = (id: string, next_due: string): Bill => ({
    id,
    amount_cents: 100,
    currency: 'CHF',
    description: id,
    category_id: null,
    category_name: null,
    cadence: 'monthly',
    anchor: next_due,
    next_due,
    mode: 'ask',
    created_at: 0,
    updated_at: 0,
  });
  it('lists bills after today, soonest first, capped', () => {
    const bills = [bill('c', '2026-10-20'), bill('a', '2026-10-05'), bill('today', '2026-10-10'), bill('b', '2026-10-12')];
    expect(upcomingBills(bills, '2026-10-10', 5).map((b) => b.id)).toEqual(['b', 'c']);
    expect(upcomingBills(bills, '2026-10-01', 2).map((b) => b.id)).toEqual(['a', 'today']);
    expect(upcomingBills(bills, '2026-10-01', 0)).toEqual([]);
  });
});

describe('dayAt', () => {
  it('offsets a day', () => {
    expect(dayAt('2026-10-30', 2)).toBe('2026-11-01');
  });
});

describe('spreadLabels', () => {
  it('leaves labels far enough apart where they are', () => {
    expect(spreadLabels([20, 60, 120], 13, 0, 240)).toEqual([20, 60, 120]);
  });
  it('pushes the lower of two colliding labels down, keeping their order', () => {
    // "Budget pace" at 100 and "September" at 103: no more "Sedgembpace".
    expect(spreadLabels([103, 100], 13, 0, 240)).toEqual([113, 100]);
    expect(spreadLabels([100, 100, 100], 13, 0, 240)).toEqual([100, 113, 126]);
  });
  it('stays inside the plot, moving the stack up from the floor', () => {
    expect(spreadLabels([235, 238], 13, 0, 240)).toEqual([227, 240]);
    expect(spreadLabels([-5, 2], 13, 8, 240)).toEqual([8, 21]);
  });
});
