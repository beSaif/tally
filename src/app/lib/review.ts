/**
 * Pure helpers behind the weekly review (`/review?w=YYYY-MM-DD`, screens/Review.tsx): which week it
 * shows, what that week could spend (the weekly allowance of its month or months), its biggest
 * category changes against the four weeks before it, the entries worth sorting, and the bills due
 * in a week. No signals and no AI here, so they are unit-tested on their own.
 */
import type { Bill, Entry, Summary, SummaryCategory } from '@shared/api';
import { weeklyAllowance, type AllowanceBill } from '@shared/allowance';
import { foldDescription, occurrencesBetween } from '@shared/bills';
import { addDays, daysBetween, isValidDay, monthRange, weekRange, type DayRange } from '@shared/dates';
import { spentCents } from '@shared/money';

/** Weeks before the reviewed one that its categories are compared with. */
export const AVERAGE_WEEKS = 4;
/** Changes smaller than this (one whole unit) are noise, not a change. */
const MIN_CHANGE_CENTS = 100;

/** The last week that is over: Monday to Sunday before the week holding `today`. */
export function lastCompleteWeek(today: string): DayRange {
  return weekRange(addDays(weekRange(today).from, -7));
}

/** The week a review shows: the week holding `?w=` when valid and over, else last week. */
export function reviewWeek(param: string | null, today: string): DayRange {
  const last = lastCompleteWeek(today);
  if (!param || !isValidDay(param)) return last;
  const w = weekRange(param);
  return w.from > last.from ? last : w;
}

/** What the review needs loaded: the four weeks before it, and the whole of its month(s) for the allowance. */
export function reviewLoadRange(week: DayRange): DayRange {
  const before = addDays(week.from, -7 * AVERAGE_WEEKS);
  const monthStart = monthRange(week.from).from;
  return { from: before < monthStart ? before : monthStart, to: monthRange(week.to).to };
}

const dayOf = (e: { occurred_at: string }) => e.occurred_at.slice(0, 10);
const inRange = (e: { occurred_at: string }, r: DayRange) => dayOf(e) >= r.from && dayOf(e) <= r.to;

/** A fixed cost, as the weekly allowance counts it: marked fixed, a bill's payment, or in a fixed category. */
export function isFixedEntry(e: Pick<Entry, 'fixed' | 'bill_id' | 'category_id'>, fixedCategories: ReadonlyMap<string, number | null>): boolean {
  return !!e.fixed || e.bill_id !== null || (e.category_id !== null && fixedCategories.has(e.category_id));
}

export interface WeekTotals {
  totalCents: number;
  fixedCents: number;
  dailyCents: number;
  count: number;
}

export function weekTotals(entries: readonly Entry[], week: DayRange, fixedCategories: ReadonlyMap<string, number | null>): WeekTotals {
  const out: WeekTotals = { totalCents: 0, fixedCents: 0, dailyCents: 0, count: 0 };
  for (const e of entries) {
    if (!inRange(e, week)) continue;
    const cents = spentCents(e);
    out.totalCents += cents;
    out.count++;
    if (isFixedEntry(e, fixedCategories)) out.fixedCents += cents;
    else out.dailyCents += cents;
  }
  return out;
}

export interface WeekAllowanceInput {
  week: DayRange;
  budgetCents: number | null;
  /** Every entry of the month(s) the week touches (others are ignored). */
  entries: readonly Entry[];
  fixedCategories: ReadonlyMap<string, number | null>;
  bills: readonly AllowanceBill[];
  currency?: string;
}

/**
 * What the week could spend day to day, as Home showed it: the allowance weeks are cut to the
 * month, so a Monday–Sunday that spans two months takes, from each allowance week it overlaps,
 * the share of its days. Each month is worked out as of the week's last day in it. Null without
 * a budget.
 */
export function weekAllowanceCents(input: WeekAllowanceInput): number | null {
  const { week, budgetCents } = input;
  if (budgetCents === null || budgetCents <= 0) return null;
  let total = 0;
  for (let from = week.from; from <= week.to; ) {
    const month = monthRange(from);
    const to = month.to < week.to ? month.to : week.to;
    const a = weeklyAllowance({
      today: to,
      budgetCents,
      entries: input.entries.filter((e) => inRange(e, month)),
      fixedCategories: input.fixedCategories,
      bills: input.bills,
      currency: input.currency,
    });
    for (const w of a?.weeks ?? []) {
      const start = w.range.from > from ? w.range.from : from;
      const end = w.range.to < to ? w.range.to : to;
      if (start > end) continue;
      total += Math.round((Math.max(0, w.allowanceCents) * daysBetween(start, end)) / daysBetween(w.range.from, w.range.to));
    }
    from = addDays(to, 1);
  }
  return total;
}

export interface CategoryChange {
  category_id: string | null;
  name: string | null;
  cents: number;
  averageCents: number;
  /** cents − averageCents */
  diffCents: number;
}

export interface Changes {
  /** Weeks before this one with anything logged: the average is over these. 0: nothing to compare with. */
  weeks: number;
  /** Per category: this week and its average, every category seen in either. */
  all: CategoryChange[];
  /** The `n` largest changes either way, largest first. */
  top: CategoryChange[];
}

/**
 * Each category's week against its average over the AVERAGE_WEEKS weeks before it. Only weeks in
 * which anything was logged count, so the weeks before someone started do not drag it down.
 */
export function categoryChanges(entries: readonly Entry[], week: DayRange, n = 3): Changes {
  const key = (id: string | null) => id ?? '';
  const now = new Map<string, { id: string | null; name: string | null; cents: number }>();
  const before = new Map<string, { id: string | null; name: string | null; cents: number }>();
  const activeWeeks = new Set<string>();
  const earliest = addDays(week.from, -7 * AVERAGE_WEEKS);
  for (const e of entries) {
    const day = dayOf(e);
    let into: typeof now;
    if (day >= week.from && day <= week.to) into = now;
    else if (day >= earliest && day < week.from) {
      into = before;
      activeWeeks.add(weekRange(day).from);
    } else continue;
    const k = key(e.category_id);
    const row = into.get(k) ?? { id: e.category_id, name: e.category_name, cents: 0 };
    row.cents += spentCents(e);
    into.set(k, row);
  }
  const weeks = activeWeeks.size;
  const all: CategoryChange[] = [];
  for (const k of new Set([...now.keys(), ...before.keys()])) {
    const a = now.get(k);
    const b = before.get(k);
    const averageCents = weeks > 0 ? Math.round((b?.cents ?? 0) / weeks) : 0;
    const cents = a?.cents ?? 0;
    all.push({ category_id: (a ?? b)!.id, name: a?.name ?? b?.name ?? null, cents, averageCents, diffCents: cents - averageCents });
  }
  all.sort((x, y) => y.cents - x.cents || (x.name ?? '').localeCompare(y.name ?? ''));
  const top =
    weeks === 0
      ? []
      : all
          .filter((c) => Math.abs(c.diffCents) >= MIN_CHANGE_CENTS)
          .sort((x, y) => Math.abs(y.diffCents) - Math.abs(x.diffCents) || (x.name ?? '').localeCompare(y.name ?? ''))
          .slice(0, n);
  return { weeks, all, top };
}

export interface ToSort {
  entry: Entry;
  /** 'other': no category; 'elsewhere': the same thing is usually filed under another one. */
  reason: 'other' | 'elsewhere';
  /** The category the same description is usually in, if any. */
  suggested: string | null;
}

/**
 * The week's entries worth a second look: those filed under "Other", and those whose description
 * (case-, accent- and space-insensitive) is mostly filed under one other category elsewhere in
 * `entries` (at least twice, more than half of the others). Largest first.
 */
export function entriesToSort(entries: readonly Entry[], week: DayRange, limit = 6): ToSort[] {
  const byDescription = new Map<string, Entry[]>();
  for (const e of entries) {
    const k = foldDescription(e.description);
    const list = byDescription.get(k);
    if (list) list.push(e);
    else byDescription.set(k, [e]);
  }
  const usual = (e: Entry): string | null => {
    const others = (byDescription.get(foldDescription(e.description)) ?? []).filter((o) => o.id !== e.id);
    const counts = new Map<string, number>();
    for (const o of others) if (o.category_id !== null) counts.set(o.category_id, (counts.get(o.category_id) ?? 0) + 1);
    let best: string | null = null;
    let bestCount = 0;
    for (const [id, c] of counts) if (c > bestCount) [best, bestCount] = [id, c];
    return best !== null && bestCount >= 2 && bestCount * 2 > others.length ? best : null;
  };
  const out: ToSort[] = [];
  for (const e of entries) {
    if (!inRange(e, week)) continue;
    if (e.category_id === null) {
      out.push({ entry: e, reason: 'other', suggested: usual(e) });
      continue;
    }
    if (e.bill_id !== null) continue;
    const u = usual(e);
    if (u !== null && u !== e.category_id) out.push({ entry: e, reason: 'elsewhere', suggested: u });
  }
  return out.sort((a, b) => spentCents(b.entry) - spentCents(a.entry)).slice(0, limit);
}

export interface BillDue {
  bill: Bill;
  day: string;
}

/** Each bill occurrence still to pay in `range`, soonest first. */
export function billsDueIn(bills: readonly Bill[], range: DayRange): BillDue[] {
  const out: BillDue[] = [];
  for (const bill of bills) {
    const start = bill.next_due > range.from ? bill.next_due : range.from;
    for (const day of occurrencesBetween(bill.anchor, bill.cadence, start, range.to)) out.push({ bill, day });
  }
  return out.sort((a, b) => (a.day === b.day ? a.bill.description.localeCompare(b.bill.description) : a.day < b.day ? -1 : 1));
}

/**
 * The week as a Summary, for the written summary (components/ReportSummary.tsx): its categories,
 * each compared with its four-week average, and the average week as "previous".
 */
export function weekSummary(entries: readonly Entry[], week: DayRange, changes: Changes): Summary {
  const inWeek = entries.filter((e) => inRange(e, week));
  const counts = new Map<string, number>();
  const byDay = new Map<string, { total_cents: number; count: number }>();
  for (const e of inWeek) {
    const k = e.category_id ?? '';
    counts.set(k, (counts.get(k) ?? 0) + 1);
    const d = byDay.get(dayOf(e)) ?? { total_cents: 0, count: 0 };
    d.total_cents += spentCents(e);
    d.count++;
    byDay.set(dayOf(e), d);
  }
  const rows: SummaryCategory[] = changes.all
    .filter((c) => c.cents > 0)
    .map((c) => ({ category_id: c.category_id, name: c.name, total_cents: c.cents, count: counts.get(c.category_id ?? '') ?? 0, prev_total_cents: c.averageCents }));
  return {
    from: week.from,
    to: week.to,
    total_cents: inWeek.reduce((n, e) => n + spentCents(e), 0),
    count: inWeek.length,
    by_category: rows,
    by_day: [...byDay].map(([day, d]) => ({ day, ...d })).sort((a, b) => (a.day < b.day ? -1 : 1)),
    previous: changes.weeks > 0 ? { total_cents: changes.all.reduce((n, c) => n + c.averageCents, 0), count: 0 } : undefined,
    last_day: null,
  };
}
