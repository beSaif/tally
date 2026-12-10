/**
 * Pure date/label helpers for the UI. Inputs are the app's local wall-clock strings
 * (day 'YYYY-MM-DD', minute 'YYYY-MM-DDTHH:MM'); labels are built from Intl parts so the order is
 * the same in every engine ("Sun 04", "dim. 04"). Uppercasing is left to CSS.
 */
import type { Cadence, Entry, ResolvedLanguage } from '@shared/api';
import { addDays, daysBetween, parseDay, type DayRange, type PeriodKind, isoWeek, toLocalDay } from '@shared/dates';
import { spentCents } from '@shared/money';
import { localeOf, translate } from '../i18n';

const pad = (n: number) => String(n).padStart(2, '0');

/** Noon local time on a calendar day: safe from DST edges when only the date is formatted. */
export function dayToDate(day: string): Date {
  const { y, m, d } = parseDay(day);
  return new Date(y, m - 1, d, 12, 0, 0);
}

function parts(date: Date, language: ResolvedLanguage, options: Intl.DateTimeFormatOptions): Partial<Record<Intl.DateTimeFormatPartTypes, string>> {
  const out: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const p of new Intl.DateTimeFormat(localeOf(language), options).formatToParts(date)) out[p.type] = p.value;
  return out;
}

/** "Sun 04" / "dim. 04". */
export function weekdayAndDay(day: string, language: ResolvedLanguage): string {
  const p = parts(dayToDate(day), language, { weekday: 'short', day: '2-digit' });
  return `${p.weekday ?? ''} ${p.day ?? ''}`.trim();
}

/** "Oct 2026" / "oct. 2026". */
export function monthShortYear(day: string, language: ResolvedLanguage): string {
  const p = parts(dayToDate(day), language, { month: 'short', year: 'numeric' });
  return `${p.month ?? ''} ${p.year ?? ''}`.trim();
}

/** "October 2026" / "octobre 2026". */
export function monthLongYear(day: string, language: ResolvedLanguage): string {
  const p = parts(dayToDate(day), language, { month: 'long', year: 'numeric' });
  return `${p.month ?? ''} ${p.year ?? ''}`.trim();
}

/** "Oct" / "oct.". */
export function monthShort(day: string, language: ResolvedLanguage): string {
  return parts(dayToDate(day), language, { month: 'short' }).month ?? '';
}

/** "September" / "septembre". */
export function monthLong(day: string, language: ResolvedLanguage): string {
  return parts(dayToDate(day), language, { month: 'long' }).month ?? '';
}

/** "5 Oct" / "5 oct." (numeric day, short month). */
export function dayShortMonth(day: string, language: ResolvedLanguage): string {
  const p = parts(dayToDate(day), language, { day: 'numeric', month: 'short' });
  return `${p.day ?? ''} ${p.month ?? ''}`.trim();
}

/** 'YYYY-MM-DDTHH:MM' → 'HH:MM'. */
export function timeOf(minute: string): string {
  return minute.slice(11, 16);
}

export function dayOf(minute: string): string {
  return minute.slice(0, 10);
}

/** Day-group label: "Today" / "Yesterday" / "Sun 04". */
export function dayLabel(day: string, today: string, language: ResolvedLanguage): string {
  if (day === today) return translate(language, 'home.today');
  if (day === addDays(today, -1)) return translate(language, 'home.yesterday');
  return weekdayAndDay(day, language);
}

/**
 * Confirm-sheet "When": "Today, 20:14" / "Yesterday, 12:40" / "Sat 03, 11:20" in this month; another
 * month is named ("Sun 20 Sept, 12:00"), and another year too.
 */
export function whenLabel(minute: string, today: string, language: ResolvedLanguage): string {
  const day = dayOf(minute);
  const time = timeOf(minute);
  if (day === today) return translate(language, 'when.today', { time });
  if (day === addDays(today, -1)) return translate(language, 'when.yesterday', { time });
  const label = monthKeyOf(day) === monthKeyOf(today) ? weekdayAndDay(day, language) : weekdayDayMonthYear(day, today, language);
  return translate(language, 'when.day', { day: label, time });
}

/** "Thu 15 Oct", with the year when it is not `today`'s ("Fri 15 Oct 2027"). */
export function weekdayDayMonthYear(day: string, today: string, language: ResolvedLanguage): string {
  const label = weekdayDayMonth(day, language);
  return day.slice(0, 4) === today.slice(0, 4) ? label : `${label} ${day.slice(0, 4)}`;
}

/** "15 Oct", with the year when it is not `today`'s ("15 Oct 2027"). */
export function dayShortMonthYear(day: string, today: string, language: ResolvedLanguage): string {
  const label = dayShortMonth(day, language);
  return day.slice(0, 4) === today.slice(0, 4) ? label : `${label} ${day.slice(0, 4)}`;
}

/** "5–11 Oct" within a month, "28 Sep – 4 Oct" across months. */
export function weekRangeLabel(range: DayRange, language: ResolvedLanguage): string {
  const a = parseDay(range.from);
  const b = parseDay(range.to);
  if (a.m === b.m && a.y === b.y) {
    const month = parts(dayToDate(range.to), language, { month: 'short' }).month ?? '';
    return `${a.d}–${b.d} ${month}`;
  }
  return `${dayShortMonth(range.from, language)} – ${dayShortMonth(range.to, language)}`;
}

/** Overview period label: "October 2026", "Week 41 · 5–11 Oct", "2026". */
export function periodLabel(kind: PeriodKind, range: DayRange, language: ResolvedLanguage): string {
  if (kind === 'month') return monthLongYear(range.from, language);
  if (kind === 'year') return range.from.slice(0, 4);
  return translate(language, 'overview.weekLabel', { week: isoWeek(range.from).week, range: weekRangeLabel(range, language) });
}

/** "0:06" from milliseconds. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${pad(total % 60)}`;
}

export function monthKeyOf(day: string): string {
  return day.slice(0, 7);
}

export function todayLocal(now: Date = new Date()): string {
  return toLocalDay(now);
}

export interface DayGroup {
  day: string;
  totalCents: number;
  entries: Entry[];
}

/** Sort newest first: occurred_at desc, then created_at desc (same order as the API). */
export function sortEntries(entries: readonly Entry[]): Entry[] {
  return [...entries].sort((x, y) => (x.occurred_at === y.occurred_at ? y.created_at - x.created_at : x.occurred_at < y.occurred_at ? 1 : -1));
}

/** Groups already-sorted entries by local day, newest day first. */
export function groupByDay(entries: readonly Entry[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const e of sortEntries(entries)) {
    const day = dayOf(e.occurred_at);
    let g = groups[groups.length - 1];
    if (!g || g.day !== day) {
      g = { day, totalCents: 0, entries: [] };
      groups.push(g);
    }
    g.entries.push(e);
    g.totalCents += spentCents(e);
  }
  return groups;
}

export function sumCents(entries: ReadonlyArray<{ amount_cents: number; home_cents: number | null }>): number {
  return entries.reduce((s, e) => s + spentCents(e), 0);
}

/**
 * What of these entries is a fixed cost, as the weekly allowance and Analytics count it: marked
 * fixed, a bill's payment, or in a category flagged fixed.
 */
export function fixedCents(
  entries: ReadonlyArray<{ amount_cents: number; home_cents: number | null; fixed?: boolean; bill_id: string | null; category_id: string | null }>,
  categories: ReadonlyArray<{ id: string; fixed?: boolean }>,
): number {
  const fixedIds = new Set(categories.filter((c) => c.fixed === true).map((c) => c.id));
  return entries.reduce((s, e) => (e.fixed || e.bill_id !== null || (e.category_id !== null && fixedIds.has(e.category_id)) ? s + spentCents(e) : s), 0);
}

/** Totals per category name, largest first, like the summary's by_category (null: uncategorised). */
export function totalsByCategory(
  entries: ReadonlyArray<{ category_name: string | null; amount_cents: number; home_cents: number | null }>,
): Array<{ name: string | null; totalCents: number }> {
  const totals = new Map<string | null, number>();
  for (const e of entries) totals.set(e.category_name, (totals.get(e.category_name) ?? 0) + spentCents(e));
  return [...totals].map(([name, totalCents]) => ({ name, totalCents })).sort((a, b) => b.totalCents - a.totalCents);
}

/** Days of the period that have started (the current period counts up to today). */
export function elapsedDays(range: DayRange, today: string): number {
  if (today < range.from) return 0;
  const end = today < range.to ? today : range.to;
  return daysBetween(range.from, end);
}

/** Months of a year period that have started. */
export function elapsedMonths(range: DayRange, today: string): number {
  if (today < range.from) return 0;
  if (today > range.to) return 12;
  return parseDay(today).m;
}

/** Signed whole percentage change, or null when there is nothing to compare with. */
export function deltaPercent(current: number, previous: number | undefined): number | null {
  if (previous === undefined || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

/** "↑18" / "↓5" / "0": a change, told apart from a share at a glance. */
export function arrowPercent(n: number): string {
  if (n > 0) return `↑${n}`;
  if (n < 0) return `↓${Math.abs(n)}`;
  return '0';
}

/**
 * A category's change against the compared period, for the bars: a percentage when it spent there
 * before, "new" when it did not (while the period had spending to compare with), nothing otherwise.
 */
export type CategoryChange = { kind: 'up' | 'down' | 'same'; percent: number } | { kind: 'new' } | null;

export function categoryChange(current: number, previous: number | undefined, comparing: boolean): CategoryChange {
  if (!comparing) return null;
  const percent = deltaPercent(current, previous);
  if (percent === null) return current > 0 ? { kind: 'new' } : null;
  return { kind: percent > 0 ? 'up' : percent < 0 ? 'down' : 'same', percent };
}

/** What a period is compared with: "September" for a whole period, "1–5 Sept" for a matching stretch of one. */
export function comparedLabel(kind: PeriodKind, prev: DayRange, compared: DayRange, language: ResolvedLanguage): string {
  if (compared.to === prev.to) return kind === 'month' ? monthLong(prev.from, language) : periodLabel(kind, prev, language);
  const label = weekRangeLabel(compared, language);
  return kind === 'year' ? `${label} ${compared.from.slice(0, 4)}` : label;
}

/** Plain decimal for an amount input ("21.00"), never grouped so it round-trips through parseAmount. */
export function amountInputValue(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** A name short enough for a one-line toast: "Dinner, Bains des P…" (whitespace before the cut dropped). */
export function clipName(name: string, max = 20): string {
  const chars = [...name.trim()];
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

/** "Thu 15 Oct" / "jeu. 15 oct.". */
export function weekdayDayMonth(day: string, language: ResolvedLanguage): string {
  const p = parts(dayToDate(day), language, { weekday: 'short', day: 'numeric', month: 'short' });
  return `${p.weekday ?? ''} ${p.day ?? ''} ${p.month ?? ''}`.trim();
}

/** "15th" / "15" ("1er" in French): a day of the month in a sentence. */
export function ordinalDay(d: number, language: ResolvedLanguage): string {
  if (language === 'fr') return d === 1 ? '1er' : String(d);
  const tens = d % 100;
  const suffix = tens >= 11 && tens <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][d % 10] ?? 'th');
  return `${d}${suffix}`;
}

/** "Monthly, on the 15th", "Weekly, on Wednesday", "Yearly, on 2 Feb", from the bill's anchor day. */
export function cadenceLabel(cadence: Cadence, anchor: string, language: ResolvedLanguage): string {
  const { d } = parseDay(anchor);
  if (cadence === 'weekly') {
    const weekday = parts(dayToDate(anchor), language, { weekday: 'long' }).weekday ?? '';
    return translate(language, 'bills.on.weekly', { weekday });
  }
  if (cadence === 'yearly') return translate(language, 'bills.on.yearly', { date: dayShortMonth(anchor, language) });
  return translate(language, cadence === 'monthly' ? 'bills.on.monthly' : 'bills.on.quarterly', { nth: ordinalDay(d, language) });
}

/** "Mon 7 – Sun 13 Dec" / "lun. 7 – dim. 13 déc."; one day alone is "Tue 1 Dec". */
export function weekSpanLabel(range: DayRange, language: ResolvedLanguage): string {
  if (range.from === range.to) return weekdayDayMonth(range.from, language);
  const a = parseDay(range.from);
  const b = parseDay(range.to);
  if (a.m !== b.m || a.y !== b.y) return `${weekdayDayMonth(range.from, language)} – ${weekdayDayMonth(range.to, language)}`;
  const p = parts(dayToDate(range.from), language, { weekday: 'short', day: 'numeric' });
  return `${`${p.weekday ?? ''} ${p.day ?? ''}`.trim()} – ${weekdayDayMonth(range.to, language)}`;
}

/** Milliseconds from `now` to the next local midnight (a DST day is 23 or 25 hours long). */
export function msToNextDay(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
  return Math.max(0, next.getTime() - now.getTime());
}
