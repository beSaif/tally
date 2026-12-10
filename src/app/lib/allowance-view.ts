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

/** Of the monthly budget, the share from which one entry looks like a fixed cost (rent, a deposit). */
export const FIXED_SHARE = 0.3;
/** Rent, in the languages people write it in (German compounds too: Kaltmiete, Warmmiete). */
const RENT = /\b(rent|loyer)\b|miete\b/i;

/**
 * An entry worth asking about: is it rent or another fixed cost? It is at least 30% of the monthly
 * budget, or its description or note says rent.
 */
export function looksLikeFixedCost(d: { amountCents: number; description: string; note?: string }, budgetCents: number | null): boolean {
  if (d.amountCents <= 0) return false;
  if (RENT.test(d.description) || RENT.test(d.note ?? '')) return true;
  return budgetCents !== null && budgetCents > 0 && d.amountCents >= budgetCents * FIXED_SHARE;
}

/** A capture draft, as the allowance would count it once logged. */
export interface DraftForAllowance {
  amountCents: number;
  currency: string;
  categoryId: string | null;
  occurredAt: string;
  /** A recurring bill: its payment is a fixed cost. */
  repeat: boolean;
  fixed: boolean;
}

/**
 * The drafts as allowance entries, or null when one cannot be counted honestly: it is in another
 * currency (it is converted only once saved). Drafts dated in another month are left out (the
 * allowance only counts today's month).
 */
export function draftEntries(drafts: readonly DraftForAllowance[], currency: string): AllowanceInput['entries'] | null {
  if (drafts.some((d) => d.currency !== currency)) return null;
  return drafts.map((d) => ({
    amount_cents: d.amountCents,
    home_cents: null,
    currency: d.currency,
    category_id: d.categoryId,
    bill_id: null,
    fixed: d.fixed || d.repeat,
    occurred_at: d.occurredAt,
  }));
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
  /** The week's share, as of its first day (for a week ahead, if every week before it spends its own). */
  shareCents: number;
  /** Day-to-day spending in the week; nothing yet for a week ahead. */
  spentCents: number;
  /** What it spent beyond its share (0 when under). */
  overCents: number;
  /** How much of the column is filled, 0–1: the part of the share spent; a full column when over. */
  fill: number;
  /** The overspend as a percentage of the share, rounded; null when not over or there was no share. */
  overPercent: number | null;
  /** The week has spent more than its share. */
  over: boolean;
  /**
   * Its colour: `ok` within its share (this week: no faster than its days so far allow), `pace`
   * this week within its share but spending ahead of its days, `over` past its share, `plan` a week
   * still ahead.
   */
  status: 'ok' | 'pace' | 'over' | 'plan';
}

/**
 * One column per week of the month, all the same height: a full column is the week's whole share.
 * Spending fills it; an overspent week is filled whole. Its status picks the colour: on pace, ahead of pace, over. The figures
 * underneath say how large each share is.
 */
export function bottles(a: Allowance): Bottle[] {
  return a.weeks.map((w) => {
    const shareCents = Math.max(0, w.allowanceCents);
    const weekDays = daysBetween(w.range.from, w.range.to);
    const spent = w.state === 'ahead' ? 0 : Math.max(0, w.spentCents);
    const overCents = Math.max(0, spent - shareCents);
    return {
      range: w.range,
      state: w.state,
      days: dayNumbers(w.range),
      shareCents,
      spentCents: spent,
      overCents,
      fill: overCents > 0 ? 1 : shareCents > 0 ? spent / shareCents : 0,
      overPercent: overCents > 0 && shareCents > 0 ? Math.round((overCents / shareCents) * 100) : null,
      over: overCents > 0,
      status: w.state === 'ahead' ? 'plan' : overCents > 0 ? 'over' : w.state === 'current' && spent > paced(shareCents, weekDays, a.daysLeft) ? 'pace' : 'ok',
    };
  });
}

/** What this week may have spent by the end of today: its share over the days gone, today included. */
function paced(shareCents: number, weekDays: number, daysLeft: number): number {
  const gone = Math.min(weekDays, Math.max(1, weekDays - daysLeft + 1));
  return (shareCents * gone) / weekDays;
}

function dayNumbers(range: DayRange): string {
  const from = parseDay(range.from).d;
  const to = parseDay(range.to).d;
  return from === to ? String(from) : `${from}–${to}`;
}
