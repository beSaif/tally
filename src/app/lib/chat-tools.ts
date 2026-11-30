/**
 * Tools the finance chat lets the model call to read the person's data. Every executor returns a
 * compact string (that is all the model sees) and never throws: bad arguments and API failures
 * come back as "error: …" so the model can correct itself or tell the person.
 */
import type { Bill, Entry, MonthsSummary, Summary, SummaryCategory } from '@shared/api';
import { addDays, addMonths, daysBetween, isValidDay } from '@shared/dates';
import { formatAmount } from '@shared/money';
import { api, isAbortError } from './api';
import type { ToolCall, ToolDef } from './ai/types';
import { currency as homeCurrency } from './store';

export const DEFAULT_ENTRY_LIMIT = 100;
export const MAX_ENTRY_LIMIT = 300;
/** Entries are fetched for the whole range, so cap how far back one call can reach. */
export const MAX_ENTRY_MONTHS = 24;

export interface ToolDeps {
  api: {
    summary: (q: { from: string; to: string; prev_from?: string; prev_to?: string }) => Promise<Summary>;
    listEntries: (from: string, to: string) => Promise<{ entries: Entry[] }>;
    summaryMonths: (from: string, to: string) => Promise<MonthsSummary>;
    bills: () => Promise<{ bills: Bill[] }>;
  };
  currency: string;
}

const defaultDeps = (): ToolDeps => ({ api, currency: homeCurrency.value });

const DAY = 'YYYY-MM-DD';
const str = (description: string) => ({ type: 'string' as const, description });

export const CHAT_TOOLS: ToolDef[] = [
  {
    name: 'get_summary',
    description: 'Total spending and totals per category between two days (inclusive), with the previous period of the same length for comparison.',
    parameters: { type: 'object', properties: { from: str(`First day, ${DAY}`), to: str(`Last day, ${DAY}`) }, required: ['from', 'to'] },
  },
  {
    name: 'list_entries',
    description: 'Individual expenses between two days (inclusive), newest first. Optionally only one category and/or a text in the description or note. Use for "what did I buy" questions and to find patterns.',
    parameters: {
      type: 'object',
      properties: {
        from: str(`First day, ${DAY}`),
        to: str(`Last day, ${DAY}`),
        category: str('Only this category name'),
        search: str('Only entries whose description or note contains this text'),
        limit: { type: 'integer', description: `Max entries, default ${DEFAULT_ENTRY_LIMIT}, at most ${MAX_ENTRY_LIMIT}` },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'get_monthly_totals',
    description: 'Total and per-category totals for each calendar month in a range, oldest first. Use for trends and month-to-month comparisons.',
    parameters: { type: 'object', properties: { from_month: str('First month, YYYY-MM'), to_month: str('Last month, YYYY-MM') }, required: ['from_month', 'to_month'] },
  },
  {
    name: 'list_bills',
    description: 'Recurring bills and subscriptions with amount, cadence and the next due day.',
    parameters: { type: 'object', properties: {} },
  },
];

const err = (msg: string) => `error: ${msg}`;
const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Valid days in ascending order (a reversed range is swapped), or an error string. */
function dayRange(args: Record<string, unknown>): { from: string; to: string } | string {
  const a = text(args.from), b = text(args.to);
  if (!isValidDay(a) || !isValidDay(b)) return err(`from and to must be real days as ${DAY}`);
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

const catLine = (c: SummaryCategory, cur: string, other: string) => {
  const prev = c.prev_total_cents !== undefined ? ` (before: ${formatAmount(c.prev_total_cents)})` : '';
  return `- ${c.name ?? other}: ${formatAmount(c.total_cents)} ${cur}, ${c.count} entries${prev}`;
};

/** Compact text of a summary; also used to preload the current month into the system prompt. */
export function summaryText(s: Summary, cur: string): string {
  const lines = [`${s.from}..${s.to}: total ${formatAmount(s.total_cents)} ${cur}, ${s.count} entries.`];
  if (s.previous) lines.push(`Previous period: total ${formatAmount(s.previous.total_cents)} ${cur}, ${s.previous.count} entries.`);
  lines.push('By category:');
  lines.push(...(s.by_category.length ? s.by_category.map((c) => catLine(c, cur, 'Other')) : ['- (nothing)']));
  return lines.join('\n');
}

/** The comparison window of the same length ending the day before `from`. */
export function previousWindow(from: string, to: string): { prev_from: string; prev_to: string } {
  const prev_to = addDays(from, -1);
  return { prev_from: addDays(prev_to, -(daysBetween(from, to) - 1)), prev_to };
}

export function entryLine(e: Entry, cur: string): string {
  const when = e.occurred_at.replace('T', ' ');
  const foreign = e.currency !== cur;
  const amount = foreign
    ? `${formatAmount(e.amount_cents)} ${e.currency}${e.home_cents !== null ? ` (${formatAmount(e.home_cents)} ${cur})` : ''}`
    : `${formatAmount(e.home_cents ?? e.amount_cents)} ${cur}`;
  const note = e.note?.trim();
  return `${when} · ${amount} · ${e.category_name ?? 'Other'} · ${e.description}${note ? ` | ${note}` : ''}`;
}

async function listEntries(args: Record<string, unknown>, deps: ToolDeps): Promise<string> {
  const r = dayRange(args);
  if (typeof r === 'string') return r;
  if (r.to > addDays(addMonths(r.from, MAX_ENTRY_MONTHS), -1)) return err(`list_entries covers at most ${MAX_ENTRY_MONTHS} months; use get_monthly_totals for longer spans`);
  const rawLimit = Number(args.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.floor(rawLimit), MAX_ENTRY_LIMIT) : DEFAULT_ENTRY_LIMIT;
  const category = text(args.category).toLowerCase();
  const search = text(args.search).toLowerCase();
  const { entries } = await deps.api.listEntries(r.from, r.to);
  const rows = entries
    .filter((e) => !category || (e.category_name ?? 'other').toLowerCase() === category)
    .filter((e) => !search || `${e.description} ${e.note ?? ''}`.toLowerCase().includes(search))
    .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : a.occurred_at > b.occurred_at ? -1 : 0));
  if (!rows.length) return `No entries between ${r.from} and ${r.to} matching.`;
  const lines = rows.slice(0, limit).map((e) => entryLine(e, deps.currency));
  lines.unshift(`${rows.length} entries between ${r.from} and ${r.to} (date time · amount · category · description | note):`);
  if (rows.length > limit) lines.push(`…and ${rows.length - limit} more`);
  return lines.join('\n');
}

async function run(call: ToolCall, deps: ToolDeps): Promise<string> {
  const { args } = call;
  switch (call.name) {
    case 'get_summary': {
      const r = dayRange(args);
      if (typeof r === 'string') return r;
      return summaryText(await deps.api.summary({ ...r, ...previousWindow(r.from, r.to) }), deps.currency);
    }
    case 'list_entries':
      return listEntries(args, deps);
    case 'get_monthly_totals': {
      const a = text(args.from_month), b = text(args.to_month);
      if (!isMonth(a) || !isMonth(b)) return err('from_month and to_month must be YYYY-MM');
      const [from, to] = a <= b ? [a, b] : [b, a];
      const { months } = await deps.api.summaryMonths(from, to);
      if (!months.length) return 'No months in that range.';
      return months
        .map((m) => [`${m.month}: total ${formatAmount(m.total_cents)} ${deps.currency}, ${m.count} entries`, ...m.by_category.map((c) => catLine({ ...c, prev_total_cents: undefined }, deps.currency, 'Other'))].join('\n'))
        .join('\n');
    }
    case 'list_bills': {
      const { bills } = await deps.api.bills();
      if (!bills.length) return 'No recurring bills.';
      return bills
        .map((b) => `- ${b.description}: ${formatAmount(b.amount_cents)} ${b.currency}, ${b.cadence}, ${b.category_name ?? 'Other'}, next due ${b.next_due}`)
        .join('\n');
    }
    default:
      return err(`unknown tool ${call.name}`);
  }
}

/** Runs one tool call. Never throws (except an abort, which the chat loop handles). */
export async function runTool(call: ToolCall, deps: ToolDeps = defaultDeps()): Promise<string> {
  try {
    return await run(call, deps);
  } catch (e) {
    if (isAbortError(e)) throw e;
    return err(e instanceof Error && e.message ? e.message : 'the request failed');
  }
}
