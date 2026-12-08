/**
 * Pure helpers behind the summary-first Home and the Dashboard: what the weekly allowance is fed
 * from the loaded ledger, the month's categories from its entries, and the latest few entries. No
 * signals here, so they are unit-tested on their own (lib/allowance.ts wires them to the state).
 */
import type { Bill, Category, Entry, SummaryCategory } from '@shared/api';
import type { Allowance, AllowanceInput, AllowanceWeek } from '@shared/allowance';
import { daysBetween, parseDay, type DayRange } from '@shared/dates';
import { spentCents } from '@shared/money';
import { monthKeyOf, sortEntries } from './format';

export interface AllowanceSources {
  today: string;
  /** The newest loaded month (ledger `months.value[0]`). */
  block: { key: string; loaded: boolean; entries: readonly Entry[] } | undefined;
  budgetCents: number | null;
  categories: readonly Category[];
  bills: readonly Bill[];
  /** The bills have synced at least once: before that, bills still to pay are unknown. */
  billsLoaded: boolean;
  /** The person's currency, to convert a bill in another one. */
  currency: string;
}

/**
 * The allowance's input, or null when there is nothing to work it out from yet: no budget, the
 * loaded month is not today's (the app stayed open into a new month), the month has not loaded from
 * the server (it may hold only an entry saved here), or the bills have not synced (offline): a
 * figure without them would hand out money already promised.
 */
export function allowanceInput(s: AllowanceSources): AllowanceInput | null {
  if (s.budgetCents === null || s.budgetCents <= 0) return null;
  const b = s.block;
  if (!b || b.key !== monthKeyOf(s.today)) return null;
  if (!b.loaded || !s.billsLoaded) return null;
  const fixedCategories = new Map<string, number | null>();
  for (const c of s.categories) if (c.fixed) fixedCategories.set(c.id, c.budget_cents);
  return { today: s.today, budgetCents: s.budgetCents, entries: b.entries, fixedCategories, bills: s.bills, currency: s.currency };
}

/** The newest `n` entries, in the list's order. */
export function latestEntries(entries: readonly Entry[], n: number): Entry[] {
  return sortEntries(entries).slice(0, Math.max(0, n));
}

/**
 * How this week's figure comes out of the month: what was left for day-to-day spending when the
 * week began (spending dated after it is held back too), over the month's days from then, of which
 * the week has `weekDays`. allowance = pool × weekDays / monthDays, rounded down.
 */
export function weekShare(a: Allowance): { poolCents: number; monthDays: number; weekDays: number; from: string } {
  return {
    poolCents: a.dailyBudgetCents - a.dailySpentCents + a.weekSpentCents,
    monthDays: daysBetween(a.week.from, a.month.to),
    weekDays: daysBetween(a.week.from, a.week.to),
    from: a.week.from,
  };
}

/** The month's budget is spent (or promised to fixed costs): there is nothing to share out by weeks. */
export function monthUsedUp(a: Allowance): boolean {
  return a.monthLeftCents <= 0;
}

/** Whole units, rounded down so a per-day figure never promises more than is left: 24.12 → 24. */
export function wholeDown(cents: number): number {
  return Math.floor(Math.max(0, cents) / 100) * 100;
}

export interface Bottle {
  range: DayRange;
  state: AllowanceWeek['state'];
  /** "5–11": the week's days, inside a month that is already named. */
  days: string;
  /** How many days the week has: its column is as wide as that, so a short week looks short, not cut. */
  dayCount: number;
  /** The week's share, as of its first day (for a week ahead, if every week before it spends its own). */
  shareCents: number;
  /** Day-to-day spending in the week; nothing yet for a week ahead. */
  spentCents: number;
  /** What it spent beyond its share (0 when under). */
  overCents: number;
  /** The share's height, 0–1, against the month's largest share, so a smaller share looks smaller. */
  shareLevel: number;
  /** How much of the share is spent, 0–1. */
  spentFill: number;
  /** The overspend on the same scale; it rises above the share and is not capped here. */
  overLevel: number;
  /** The week has spent more than its share. */
  over: boolean;
}

/**
 * One column per week of the month: its share as an outline, what it spent filling it, and any
 * overspend rising above it. They share a scale, the largest share of the month, so when a week
 * overspends, the shares of the weeks after it visibly shrink next to the ones before.
 */
export function bottles(a: Allowance): Bottle[] {
  const share = (w: AllowanceWeek) => Math.max(0, w.allowanceCents);
  // With nothing to share out, the spending alone sets the scale.
  const scale = Math.max(0, ...a.weeks.map(share)) || Math.max(1, ...a.weeks.map((w) => w.spentCents));
  return a.weeks.map((w) => {
    const shareCents = share(w);
    const spent = w.state === 'ahead' ? 0 : Math.max(0, w.spentCents);
    const overCents = Math.max(0, spent - shareCents);
    return {
      range: w.range,
      state: w.state,
      days: dayNumbers(w.range),
      dayCount: daysBetween(w.range.from, w.range.to),
      shareCents,
      spentCents: spent,
      overCents,
      shareLevel: Math.min(1, shareCents / scale),
      spentFill: shareCents > 0 ? Math.min(1, spent / shareCents) : 0,
      overLevel: overCents / scale,
      over: overCents > 0,
    };
  });
}

function dayNumbers(range: DayRange): string {
  const from = parseDay(range.from).d;
  const to = parseDay(range.to).d;
  return from === to ? String(from) : `${from}–${to}`;
}
