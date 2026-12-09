/**
 * Transactions search and filters, shared by the app (URL ↔ filter, what the chips say) and the
 * Worker (the SQL). A search line is words and amounts: every word must appear in the description,
 * the note or the category; "12.50" matches that amount (or the word "12.50"); ">50", "<=20" and
 * "20-50" bound the amount, as counted in the person's currency.
 */
import { parseAmount } from './money';

export interface ParsedSearch {
  /** Lower-cased words; each must match the description, note or category. */
  words: string[];
  /** Plain numbers ("12.50"), in cents: the amount paid is exactly this, or the text holds it. */
  amounts: Array<{ cents: number; text: string }>;
  /** Inclusive bounds in cents from ">50", "<=20", "20-50"; null when the line sets none. */
  min: number | null;
  max: number | null;
}

const NUMBER = /^\d{1,9}(?:[.,]\d{1,2})?$/;
const RANGE = /^(\d{1,9}(?:[.,]\d{1,2})?)(?:-|–|\.\.)(\d{1,9}(?:[.,]\d{1,2})?)$/;
const BOUND = /^(>=|<=|>|<|≥|≤)(\d{1,9}(?:[.,]\d{1,2})?)$/;
/** More words than this are ignored: a search line, not a document. */
export const MAX_WORDS = 8;

const cents = (s: string): number => parseAmount(s) ?? 0;

export function parseSearch(line: string): ParsedSearch {
  const out: ParsedSearch = { words: [], amounts: [], min: null, max: null };
  // "> 50" and "20 - 50" read as one token.
  const tokens = line
    .trim()
    .replace(/([<>]=?|[≥≤])\s+/g, '$1')
    .replace(/(\d)\s*(-|–|\.\.)\s*(\d)/g, '$1$2$3')
    .split(/\s+/)
    .filter(Boolean);
  const raise = (v: number) => (out.min = out.min === null ? v : Math.max(out.min, v));
  const lower = (v: number) => (out.max = out.max === null ? v : Math.min(out.max, v));
  for (const token of tokens) {
    const bound = BOUND.exec(token);
    const range = RANGE.exec(token);
    if (bound) {
      const v = cents(bound[2]!);
      const op = bound[1]!;
      if (op === '>') raise(v + 1);
      else if (op === '>=' || op === '≥') raise(v);
      else if (op === '<') lower(Math.max(0, v - 1));
      else lower(v);
    } else if (range) {
      const a = cents(range[1]!);
      const b = cents(range[2]!);
      raise(Math.min(a, b));
      lower(Math.max(a, b));
    } else if (NUMBER.test(token)) {
      if (out.amounts.length + out.words.length < MAX_WORDS) out.amounts.push({ cents: cents(token), text: token.toLowerCase() });
    } else if (out.amounts.length + out.words.length < MAX_WORDS) {
      out.words.push(token.toLowerCase());
    }
  }
  return out;
}

/** The date presets of the filter row; `custom` reads `from`/`to`. */
export const DATE_PRESETS = ['month', 'last', '3m', 'year', 'custom'] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

/** Uncategorised entries, among the category ids of a filter. */
export const NO_CATEGORY = 'none';

/** What Transactions filters by, as kept in its URL (`?q=&c=&d=&from=&to=&min=&max=`). */
export interface EntryFilter {
  q: string;
  /** Category ids (or NO_CATEGORY); empty means every category. */
  categories: string[];
  date: DatePreset | null;
  /** Custom range, inclusive days; either end may be open. */
  from: string | null;
  to: string | null;
  /** Amount bounds in cents (inclusive). */
  min: number | null;
  max: number | null;
}

export const EMPTY_FILTER: EntryFilter = { q: '', categories: [], date: null, from: null, to: null, min: null, max: null };

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Reads a filter from a query string; anything malformed is simply left out. */
export function filterFromQuery(query: URLSearchParams): EntryFilter {
  const date = query.get('d');
  const amount = (k: string) => {
    const v = query.get(k);
    return v ? parseAmount(v) : null;
  };
  const day = (k: string) => {
    const v = query.get(k);
    return v && DAY.test(v) ? v : null;
  };
  return {
    q: query.get('q') ?? '',
    categories: (query.get('c') ?? '').split(',').filter(Boolean),
    date: (DATE_PRESETS as readonly string[]).includes(date ?? '') ? (date as DatePreset) : null,
    from: date === 'custom' ? day('from') : null,
    to: date === 'custom' ? day('to') : null,
    min: amount('min'),
    max: amount('max'),
  };
}

const plain = (c: number): string => (c % 100 === 0 ? String(c / 100) : (c / 100).toFixed(2));

/** The query-string values of a filter (null removes a key), for setQuery. */
export function filterToQuery(f: EntryFilter): Record<string, string | null> {
  return {
    q: f.q.trim() ? f.q : null,
    c: f.categories.length ? f.categories.join(',') : null,
    d: f.date,
    from: f.date === 'custom' ? f.from : null,
    to: f.date === 'custom' ? f.to : null,
    min: f.min !== null ? plain(f.min) : null,
    max: f.max !== null ? plain(f.max) : null,
  };
}

/** True when the filter narrows anything (otherwise Transactions is the month-by-month list). */
export function isFiltering(f: EntryFilter): boolean {
  return f.q.trim() !== '' || f.categories.length > 0 || f.date !== null || f.min !== null || f.max !== null;
}

/** The query of the search and export endpoints, with the date preset already turned into days. */
export interface EntrySearchParams {
  q?: string;
  c?: string;
  from?: string;
  to?: string;
  min?: string;
  max?: string;
}

/** Turns a date preset into inclusive days, as of `today` (YYYY-MM-DD). */
export function presetRange(f: Pick<EntryFilter, 'date' | 'from' | 'to'>, today: string): { from: string | null; to: string | null } {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const first = (yy: number, mm: number) => {
    const d = new Date(Date.UTC(yy, mm - 1, 1));
    return d.toISOString().slice(0, 10);
  };
  const last = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).toISOString().slice(0, 10);
  switch (f.date) {
    case 'month':
      return { from: first(y, m), to: last(y, m) };
    case 'last':
      return { from: first(y, m - 1), to: last(y, m - 1) };
    case '3m':
      return { from: first(y, m - 2), to: last(y, m) };
    case 'year':
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'custom': {
      const from = f.from;
      const to = f.to;
      // A reversed range reads the way it was meant.
      if (from && to && from > to) return { from: to, to: from };
      return { from, to };
    }
    default:
      return { from: null, to: null };
  }
}

export function searchParams(f: EntryFilter, today: string): EntrySearchParams {
  const { from, to } = presetRange(f, today);
  const out: EntrySearchParams = {};
  if (f.q.trim()) out.q = f.q.trim();
  if (f.categories.length) out.c = f.categories.join(',');
  if (from) out.from = from;
  if (to) out.to = to;
  if (f.min !== null) out.min = plain(f.min);
  if (f.max !== null) out.max = plain(f.max);
  return out;
}
