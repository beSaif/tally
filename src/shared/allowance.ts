/**
 * The weekly allowance: what is left to spend this week, given the month's budget. Pure, shared by
 * the app (Home, Dashboard, chat) and the Worker (Monday notification).
 *
 * The budget is for the whole month, fixed costs included. Fixed costs come off the top: what was
 * logged in a fixed category, paid a bill or was marked a fixed cost on its own this month, plus the bills not paid yet that fall due
 * by the month's end (overdue ones included); a fixed category with its own budget sets aside at
 * least that budget, so rent that is not logged yet is not handed out as spending money. What
 * remains is for day-to-day spending, spread evenly over the days of the month that are left, and
 * a week gets its days' share.
 *
 * A week is Monday to Sunday cut to the month (the budget is monthly); a sliver of one or two days
 * at either end of the month joins the week next to it, so no day gets a week's leftovers alone.
 * A week's allowance is worked out as of its first day, so day-to-day spending inside the week
 * only lowers what is left of it. It moves only when the month's fixed costs change or an entry
 * from before the week is added or changed. What a week leaves unspent raises the weeks after it,
 * and what it overspends lowers them, because each week starts from what the month has left.
 * Past weeks are worked out with the fixed costs as known today.
 */
import type { Cadence } from './api';
import { occurrencesBetween } from './bills';
import { addDays, addMonths, daysBetween, monthRange, weekRange, type DayRange } from './dates';
import { spentCents } from './money';

export interface AllowanceEntry {
  amount_cents: number;
  home_cents: number | null;
  /** The currency it was paid in; with home_cents it tells what a bill in that currency costs at home. */
  currency?: string;
  category_id: string | null;
  bill_id: string | null;
  /** Marked a fixed cost on its own (see `Entry.fixed`). */
  fixed?: boolean | number;
  /** 'YYYY-MM-DDTHH:MM' local */
  occurred_at: string;
}

export interface AllowanceBill {
  /** Lets a payment that was moved to another category still count against the bill's own. */
  id?: string;
  amount_cents: number;
  /** The bill's currency; when it is not the person's, it is converted at the rate of an entry paid in it this month, if any. */
  currency?: string;
  category_id: string | null;
  cadence: Cadence;
  anchor: string;
  next_due: string;
}

export interface AllowanceInput {
  /** 'YYYY-MM-DD' local */
  today: string;
  /** The monthly budget; nothing to share out without one. */
  budgetCents: number | null;
  /** Entries of today's month (others are ignored). */
  entries: readonly AllowanceEntry[];
  /** Categories flagged as fixed costs, with their monthly budget (null: none). */
  fixedCategories: ReadonlyMap<string, number | null>;
  /** Every recurring bill: those still to pay this month are set aside. */
  bills: readonly AllowanceBill[];
  /** The person's currency (settings), to convert bills in another one. */
  currency?: string;
}

export interface AllowanceWeek {
  range: DayRange;
  /** What the week could spend, as of its first day; for a week still ahead, if every week before it spends its own. */
  allowanceCents: number;
  /** Day-to-day spending in the week. */
  spentCents: number;
  state: 'past' | 'current' | 'ahead';
}

export interface Allowance {
  month: DayRange;
  budgetCents: number;
  /**
   * Fixed costs this month: logged so far, bills still due before it ends, and what fixed
   * categories' budgets hold back beyond both.
   */
  fixed: { loggedCents: number; dueCents: number; reservedCents: number; totalCents: number };
  /** What the budget leaves for day-to-day spending this month, once fixed costs are set aside. */
  dailyBudgetCents: number;
  /** Day-to-day spending this month. */
  dailySpentCents: number;
  /** Everything spent this month, fixed included. */
  spentCents: number;
  /** The month's budget minus what was spent and the fixed costs still to come; negative when over. */
  monthLeftCents: number;
  /** This week, cut to the month. */
  week: DayRange;
  allowanceCents: number;
  weekSpentCents: number;
  /** Negative when the week is overspent. */
  weekLeftCents: number;
  /** Days of the week from today on, today included. */
  daysLeft: number;
  /** What is left of the week per remaining day (never negative). */
  perDayCents: number;
  /** The month's weeks, oldest first, the current one among them. */
  weeks: AllowanceWeek[];
  /** The week after this one, inside the month, at what it gets if this one spends its allowance (or what it already spent, when more). Null in the month's last week. */
  next: { range: DayRange; allowanceCents: number } | null;
}

const isFixed = (e: AllowanceEntry, fixed: ReadonlyMap<string, number | null>): boolean =>
  !!e.fixed || e.bill_id !== null || (e.category_id !== null && fixed.has(e.category_id));

/** Weeks shorter than this at either end of a month join the week next to them. */
export const MIN_EDGE_DAYS = 3;

/** Monday-to-Sunday weeks covering the month, each cut to it; a one- or two-day sliver at either end joins its neighbour. */
export function monthWeeks(month: DayRange): DayRange[] {
  const out: DayRange[] = [];
  let from = month.from;
  while (from <= month.to) {
    const end = weekRange(from).to;
    const to = end < month.to ? end : month.to;
    out.push({ from, to });
    from = addDays(to, 1);
  }
  if (out.length > 1 && daysBetween(out[0]!.from, out[0]!.to) < MIN_EDGE_DAYS) {
    const [first, second] = out.splice(0, 2) as [DayRange, DayRange];
    out.unshift({ from: first.from, to: second.to });
  }
  const last = out[out.length - 1]!;
  if (out.length > 1 && daysBetween(last.from, last.to) < MIN_EDGE_DAYS) {
    const before = out[out.length - 2]!;
    out.splice(-2, 2, { from: before.from, to: last.to });
  }
  return out;
}

/**
 * What the bills not paid yet cost from their next due day to `to`, in cents. An overdue
 * occurrence counts (it is still to pay), back to a month before `from` at most, so a bill left
 * unpaid for a long time does not swallow the month.
 */
export function billsDueCents(bills: readonly AllowanceBill[], from: string, to: string): number {
  return bills.reduce((n, b) => n + billDueCents(b, from, to, b.amount_cents), 0);
}

function billDueCents(b: AllowanceBill, from: string, to: string, amount: number): number {
  const floor = addMonths(from, -1);
  const start = b.next_due > floor ? b.next_due : floor;
  if (start > to) return 0;
  return occurrencesBetween(b.anchor, b.cadence, start, to).length * amount;
}

/** Home-currency cents per unit of each other currency, from entries that carry a converted amount. */
function ratesFrom(entries: readonly AllowanceEntry[]): Map<string, number> {
  const sums = new Map<string, { amount: number; home: number }>();
  for (const e of entries) {
    if (!e.currency || e.home_cents === null || e.amount_cents <= 0) continue;
    const s = sums.get(e.currency) ?? { amount: 0, home: 0 };
    s.amount += e.amount_cents;
    s.home += e.home_cents;
    sums.set(e.currency, s);
  }
  return new Map([...sums].map(([c, s]) => [c, s.home / s.amount]));
}

/** A share of `pool` for `days` out of `daysLeft`, rounded down so the shares never add up to more than the pool. */
function share(pool: number, days: number, daysLeft: number): number {
  if (pool <= 0 || daysLeft <= 0) return 0;
  return Math.floor((pool * days) / daysLeft);
}

/** The weekly allowance for today's week, or null without a budget. */
export function weeklyAllowance(input: AllowanceInput): Allowance | null {
  const budget = input.budgetCents;
  if (budget === null || budget <= 0) return null;
  const { today, fixedCategories } = input;
  const month = monthRange(today);
  const billCategory = new Map<string, string | null>();
  for (const b of input.bills) if (b.id) billCategory.set(b.id, b.category_id);

  let fixedLogged = 0;
  let spent = 0;
  const daily: Array<{ day: string; cents: number }> = [];
  // Per budgeted fixed category: logged and due so far, to compare with its budget.
  const held = new Map<string, number>();
  const hold = (id: string | null, cents: number) => {
    if (id !== null && (fixedCategories.get(id) ?? null) !== null) held.set(id, (held.get(id) ?? 0) + cents);
  };
  for (const e of input.entries) {
    const day = e.occurred_at.slice(0, 10);
    if (day < month.from || day > month.to) continue;
    const cents = spentCents(e);
    spent += cents;
    if (isFixed(e, fixedCategories)) {
      fixedLogged += cents;
      // A bill's payment counts against the bill's category, even if it was moved to another.
      hold(e.bill_id !== null && billCategory.has(e.bill_id) ? (billCategory.get(e.bill_id) ?? null) : e.category_id, cents);
    } else daily.push({ day, cents });
  }
  const rates = ratesFrom(input.entries);
  let due = 0;
  for (const b of input.bills) {
    const foreign = b.currency !== undefined && input.currency !== undefined && b.currency !== input.currency;
    const rate = foreign ? (rates.get(b.currency!) ?? 1) : 1;
    const cents = billDueCents(b, month.from, month.to, Math.round(b.amount_cents * rate));
    due += cents;
    hold(b.category_id, cents);
  }
  let reserved = 0;
  for (const [id, budgetCents] of fixedCategories) {
    if (budgetCents !== null && budgetCents > 0) reserved += Math.max(0, budgetCents - (held.get(id) ?? 0));
  }
  const fixedTotal = fixedLogged + due + reserved;
  const dailyBudget = budget - fixedTotal;
  const dailySpent = daily.reduce((n, d) => n + d.cents, 0);
  const spentIn = (r: DayRange) => daily.reduce((n, d) => (d.day >= r.from && d.day <= r.to ? n + d.cents : n), 0);
  const spentBefore = (day: string) => daily.reduce((n, d) => (d.day < day ? n + d.cents : n), 0);

  const weeks: AllowanceWeek[] = [];
  let ahead = 0; // the pool the next week ahead starts from
  for (const range of monthWeeks(month)) {
    const daysLeft = daysBetween(range.from, month.to);
    const days = daysBetween(range.from, range.to);
    const spentInWeek = spentIn(range);
    if (range.to < today) {
      weeks.push({ range, allowanceCents: share(dailyBudget - spentBefore(range.from), days, daysLeft), spentCents: spentInWeek, state: 'past' });
    } else if (range.from <= today) {
      // Spending dated after this week is already promised: it is held back from the weeks before it.
      const laterAfter = daily.reduce((n, d) => (d.day > range.to ? n + d.cents : n), 0);
      const pool = dailyBudget - spentBefore(range.from) - laterAfter;
      const allowance = share(pool, days, daysLeft);
      weeks.push({ range, allowanceCents: allowance, spentCents: spentInWeek, state: 'current' });
      // The weeks ahead: this one takes its allowance, or what it spent when that is more.
      ahead = pool - Math.max(allowance, spentInWeek);
    } else {
      // Its own promised spending was held back until now: it comes back into the pool for this week.
      const pool = ahead + spentInWeek;
      const allowance = share(pool, days, daysLeft);
      weeks.push({ range, allowanceCents: allowance, spentCents: spentInWeek, state: 'ahead' });
      ahead = pool - Math.max(allowance, spentInWeek);
    }
  }

  const currentIndex = weeks.findIndex((w) => w.state === 'current');
  const current = weeks[currentIndex]!;
  const nextWeek = weeks[currentIndex + 1];
  const weekLeft = current.allowanceCents - current.spentCents;
  const daysLeft = daysBetween(today, current.range.to);
  return {
    month,
    budgetCents: budget,
    fixed: { loggedCents: fixedLogged, dueCents: due, reservedCents: reserved, totalCents: fixedTotal },
    dailyBudgetCents: dailyBudget,
    dailySpentCents: dailySpent,
    spentCents: spent,
    monthLeftCents: budget - spent - due - reserved,
    week: current.range,
    allowanceCents: current.allowanceCents,
    weekSpentCents: current.spentCents,
    weekLeftCents: weekLeft,
    daysLeft,
    perDayCents: weekLeft > 0 ? Math.floor(weekLeft / daysLeft) : 0,
    weeks,
    next: nextWeek ? { range: nextWeek.range, allowanceCents: nextWeek.allowanceCents } : null,
  };
}

/**
 * Where the month's spending should be by the end of `today` to land on budget: the fixed costs
 * logged so far, plus the day-to-day budget's share of the days gone (today included). The pace
 * marker on Home's month bar.
 */
export function paceCents(a: Allowance, today: string): number {
  const days = daysBetween(a.month.from, a.month.to);
  const gone = today < a.month.from ? 0 : today > a.month.to ? days : daysBetween(a.month.from, today);
  return a.fixed.loggedCents + Math.round((Math.max(0, a.dailyBudgetCents) * gone) / days);
}

/** How the month still ends on budget after this week went over (see `recoveryPlan`). */
export type RecoveryPlan =
  /** The weeks ahead share what is left: `perWeekCents` a full week (the one week left, when only one is), instead of `usualPerWeekCents` without the overspend. */
  | { kind: 'weeks'; overCents: number; weeks: number; perWeekCents: number; perDayCents: number; usualPerWeekCents: number }
  /** This is the month's last week: the overspend is the month's. */
  | { kind: 'last'; overCents: number }
  /** Nothing is left for the weeks ahead: the month's day-to-day budget is spent. */
  | { kind: 'spent'; overCents: number };

/**
 * When this week is over its share: what the weeks still ahead in the month can spend so the month
 * ends on budget, as one figure for a full 7-day week (a shorter last week gets its days' part).
 * Null while the week is within its share.
 */
export function recoveryPlan(a: Allowance): RecoveryPlan | null {
  if (a.weekLeftCents >= 0) return null;
  const overCents = -a.weekLeftCents;
  const ahead = a.weeks.filter((w) => w.state === 'ahead');
  if (ahead.length === 0) return { kind: 'last', overCents };
  const days = ahead.reduce((n, w) => n + daysBetween(w.range.from, w.range.to), 0);
  // What the month has left for day-to-day spending once this week's (and earlier) is counted;
  // what is already dated in the weeks ahead is theirs to spend from it.
  const spentAhead = ahead.reduce((n, w) => n + w.spentCents, 0);
  const pool = a.dailyBudgetCents - a.dailySpentCents + spentAhead;
  if (pool <= 0) return { kind: 'spent', overCents };
  // One week left: its own figure, whatever its length.
  const per = ahead.length === 1 ? days : 7;
  return {
    kind: 'weeks',
    overCents,
    weeks: ahead.length,
    perWeekCents: share(pool, per, days),
    perDayCents: share(pool, 1, days),
    usualPerWeekCents: share(pool + overCents, per, days),
  };
}

/** The allowance as it would be with `extra` entries logged too: what the confirm sheet's "After this" reads. */
export function allowanceWith(input: AllowanceInput, extra: readonly AllowanceEntry[]): Allowance | null {
  return weeklyAllowance({ ...input, entries: [...input.entries, ...extra] });
}
