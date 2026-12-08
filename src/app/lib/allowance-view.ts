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
  /** What the week has: nothing once it is over, what is left of it now, its share for one ahead. */
  cents: number;
  /** How full its bottle is, 0–1, on one scale for the whole month so a smaller share looks smaller. */
  level: number;
  /** This week has spent more than its share. */
  over: boolean;
}

/**
 * One bottle per week of the month. They share a scale: a full seven-day week of the month's
 * day-to-day budget spread evenly (or the largest share, if one is bigger), so when a week
 * overspends, the weeks after it visibly hold less.
 */
export function bottles(a: Allowance): Bottle[] {
  const monthDays = daysBetween(a.month.from, a.month.to);
  const even = Math.max(0, Math.floor((a.dailyBudgetCents * 7) / monthDays));
  const has = (w: AllowanceWeek) => (w.state === 'past' ? 0 : w.state === 'current' ? Math.max(0, w.allowanceCents - w.spentCents) : w.allowanceCents);
  const scale = Math.max(even, ...a.weeks.map((w) => (w.state === 'past' ? 0 : w.allowanceCents)));
  return a.weeks.map((w) => {
    const cents = has(w);
    const from = parseDay(w.range.from).d;
    const to = parseDay(w.range.to).d;
    return {
      range: w.range,
      state: w.state,
      days: from === to ? String(from) : `${from}–${to}`,
      cents,
      level: scale > 0 ? Math.min(1, cents / scale) : 0,
      over: w.state === 'current' && w.spentCents > w.allowanceCents,
    };
  });
}
