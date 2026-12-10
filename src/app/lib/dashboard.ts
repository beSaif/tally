/**
 * Pure helpers for the desktop dashboard: the running total the chart draws, the month-end
 * projection, round y-axis ticks and the bills still to come. No UI, no signals, so they are
 * unit-tested on their own.
 */
import type { Bill } from '@shared/api';
import { addDays, daysBetween, type DayRange } from '@shared/dates';

/** Days of a month that count before a projection is worth showing. */
export const MIN_PROJECTION_DAYS = 3;

/**
 * Running total per day of the range, in cents: index 0 is the first day. `untilDay` stops the
 * series there (the current month ends at today, so the line does not run flat into the future);
 * days past the range are ignored. Days with no spending carry the total forward.
 */
export function cumulative(byDay: ReadonlyArray<{ day: string; total_cents: number }>, from: string, to: string, untilDay?: string): number[] {
  const days = daysBetween(from, to);
  const last = untilDay && untilDay < to ? Math.min(days, daysBetween(from, untilDay)) : days;
  const perDay = new Array<number>(days).fill(0);
  for (const d of byDay) {
    if (d.day < from || d.day > to) continue;
    const i = daysBetween(from, d.day) - 1;
    perDay[i] = (perDay[i] ?? 0) + d.total_cents;
  }
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < Math.max(0, last); i++) {
    sum += perDay[i] ?? 0;
    out.push(sum);
  }
  return out;
}

/**
 * Where the month ends at the current pace; null outside the month or before it has a pace. Only
 * day-to-day spending is extrapolated: fixed costs (rent, bills) come once a month, so of
 * `totalCents` the `fixedSpentCents` are counted as they are, and the month's whole fixed costs
 * (`fixedMonthCents`: those logged plus bills still due) are added flat.
 */
export function projectMonth(totalCents: number, today: string, range: DayRange, fixedSpentCents = 0, fixedMonthCents = fixedSpentCents): number | null {
  if (today < range.from || today > range.to) return null;
  const elapsed = daysBetween(range.from, today);
  if (elapsed < MIN_PROJECTION_DAYS) return null;
  const fixedSpent = Math.min(Math.max(0, fixedSpentCents), totalCents);
  const daily = totalCents - fixedSpent;
  return Math.round((daily / elapsed) * daysBetween(range.from, range.to)) + Math.max(fixedSpent, fixedMonthCents);
}

/**
 * `count` round gridline values (cents), evenly spaced from the first step up to at least `maxCents`:
 * the step is 1, 2, 2.5 or 5 times a power of ten, and never under one whole unit of currency.
 */
export function niceTicks(maxCents: number, count = 3): number[] {
  const n = Math.max(1, Math.floor(count));
  const raw = Math.max(100, maxCents) / n;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const unit = raw / pow;
  const mult = unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10;
  const step = Math.max(100, Math.round(mult * pow));
  return Array.from({ length: n }, (_, i) => step * (i + 1));
}

/** The next `n` bills due after today, soonest first (what is due now has its own card). */
export function upcomingBills(bills: readonly Bill[], today: string, n: number): Bill[] {
  return bills
    .filter((b) => b.next_due > today)
    .sort((a, b) => (a.next_due === b.next_due ? a.description.localeCompare(b.description) : a.next_due < b.next_due ? -1 : 1))
    .slice(0, Math.max(0, n));
}

/** The day `index` (0-based) of a range. */
export function dayAt(from: string, index: number): string {
  return addDays(from, index);
}

/**
 * Spreads labels stacked in one column (the chart's end labels) so none sit closer than `gap`:
 * each keeps its order and moves as little as it can, staying within [min, max]. Returns the new
 * positions in the order given.
 */
export function spreadLabels(ys: readonly number[], gap: number, min: number, max: number): number[] {
  const order = ys.map((y, i) => ({ y: Math.min(max, Math.max(min, y)), i })).sort((a, b) => a.y - b.y || a.i - b.i);
  // Push down whatever is too close to the one above it, then pull everything back above the floor.
  for (let k = 1; k < order.length; k++) order[k]!.y = Math.max(order[k]!.y, order[k - 1]!.y + gap);
  for (let k = order.length - 1; k >= 0; k--) {
    const limit = k === order.length - 1 ? max : order[k + 1]!.y - gap;
    order[k]!.y = Math.max(min, Math.min(order[k]!.y, limit));
  }
  const out = new Array<number>(ys.length);
  for (const o of order) out[o.i] = o.y;
  return out;
}
