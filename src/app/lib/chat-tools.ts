/**
 * The finance chat's tools, one registry. Each tool has a kind:
 * - read: looks at the person's data and returns compact text (all the model sees);
 * - display: also puts a card under the answer (a list of entries, a chart, a link into the app);
 * - write: never writes. It checks the arguments and returns a proposal that the chat shows as a
 *   card with Confirm / Cancel. Only the person's tap applies it (chat-actions.ts);
 * - memory: remembers or forgets a fact at once, with an Undo on its card.
 *
 * Executors never throw (except an abort): bad arguments and API failures come back as
 * "error: …" so the model can correct itself or tell the person. Entries, bills and memories are
 * named by the first 8 characters of their id, shown in [brackets].
 */
import type { Bill, BillPatch, BillSuggestion, Cadence, Category, Entry, EntryPatch, Memory, MonthsSummary, Summary, SummaryCategory } from '@shared/api';
import { addDays, addMonths, comparableRange, daysBetween, isValidDay, isoWeekKey, periodRange, previousRange, toLocalMinute, weekdayOf, type PeriodKind } from '@shared/dates';
import { formatQuantity, normalizeItems } from '@shared/items';
import { formatAmount, spentCents } from '@shared/money';
import { rawItemSchema } from '@shared/schemas';
import { z } from 'zod';
import { lang, t } from '../i18n';
import { api, isAbortError } from './api';
import type { ToolCall, ToolDef } from './ai/types';
import type { BillDraft, Card, ChartPoint, PendingAction, ProposedChange, ProposedEntry, SummaryCard } from './chat-types';
import { comparedLabel, weekRangeLabel } from './format';
import { ITEM_SCHEMA, matchCategory, normalizeOccurredAt } from './gemini';
import { withKnownProducts } from './items';
import { findEntry } from './ledger';
import { addMemory, forgetMemory, memories, shortId } from './memory';
import { categories as allCategories, currency as homeCurrency, settings } from './store';

export const DEFAULT_ENTRY_LIMIT = 100;
export const MAX_ENTRY_LIMIT = 300;
/** Entries are fetched for the whole range, so cap how far back one call can reach. */
export const MAX_ENTRY_MONTHS = 24;
export const MAX_ROWS_PER_ACTION = 50;
const MAX_CARD_ENTRIES = 30;
const DEFAULT_TOP = 15;

export interface ToolDeps {
  api: {
    summary: (q: { from: string; to: string; prev_from?: string; prev_to?: string }) => Promise<Summary>;
    listEntries: (from: string, to: string) => Promise<{ entries: Entry[] }>;
    summaryMonths: (from: string, to: string) => Promise<MonthsSummary>;
    bills: () => Promise<{ bills: Bill[] }>;
    bill: (id: string) => Promise<{ bill: Bill; entries: Entry[] }>;
    billSuggestions: (today: string) => Promise<{ suggestions: BillSuggestion[] }>;
  };
  currency: string;
  categories: Category[];
  budgetCents: number | null;
  memory: { list: () => Memory[]; add: (text: string) => Promise<Memory>; forget: (id: string) => Promise<void> };
  now: () => Date;
}

const defaultDeps = (): ToolDeps => ({
  api,
  currency: homeCurrency.value,
  categories: allCategories.value,
  budgetCents: settings.value?.budget_cents ?? null,
  memory: { list: () => memories.value, add: addMemory, forget: forgetMemory },
  now: () => new Date(),
});

export type ToolKind = 'read' | 'display' | 'write' | 'memory';
export type ToolOutcome = { content: string; card?: Card };

export interface ChatTool {
  def: ToolDef;
  kind: ToolKind;
  /** A short line for the progress list: what this call looks at or does. */
  step: (args: Record<string, unknown>) => string;
  run: (args: Record<string, unknown>, deps: ToolDeps) => Promise<ToolOutcome>;
}

// ---------------------------------------------------------------- helpers

const DAY = 'YYYY-MM-DD';
const str = (description: string) => ({ type: 'string' as const, description });
const num = (description: string) => ({ type: 'number' as const, description });
const bool = (description: string) => ({ type: 'boolean' as const, description });
const err = (msg: string) => `error: ${msg}`;
const isMonth = (s: string) => /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const has = (args: Record<string, unknown>, key: string) => Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined;

let cardSeq = 0;
export const newCardId = () => `k${Date.now().toString(36)}${(cardSeq++).toString(36)}`;

/** Valid days in ascending order (a reversed range is swapped), or an error string. */
function dayRange(args: Record<string, unknown>): { from: string; to: string } | string {
  const a = text(args.from), b = text(args.to);
  if (!isValidDay(a) || !isValidDay(b)) return err(`from and to must be real days as ${DAY}`);
  return a <= b ? { from: a, to: b } : { from: b, to: a };
}

function entryRange(args: Record<string, unknown>, tool: string): { from: string; to: string } | string {
  const r = dayRange(args);
  if (typeof r === 'string') return r;
  if (r.to > addDays(addMonths(r.from, MAX_ENTRY_MONTHS), -1)) return err(`${tool} covers at most ${MAX_ENTRY_MONTHS} months; use get_monthly_totals for longer spans`);
  return r;
}

/** Amount in whole cents from a decimal number (or numeric text); null when not a sensible amount. */
export function toCents(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v.replace(',', '.').replace(/[^\d.-]/g, '')) : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  const cents = Math.round(n * 100);
  return cents <= 1_000_000_000 ? cents : null;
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

/** "; items: Milk 2 pcs 3.40, Rice 1 pcs": only those matching `search`, when there is one. */
export function itemsText(e: Entry, search = ''): string {
  const all = e.items ?? [];
  const hits = search ? all.filter((i) => `${i.product} ${i.name}`.toLowerCase().includes(search)) : all;
  const list = (hits.length ? hits : all).slice(0, 60);
  if (!list.length) return '';
  return `; items: ${list.map((i) => `${i.product} ${formatQuantity(i.quantity)} ${i.unit}${i.amount_cents === null ? '' : ` ${formatAmount(i.amount_cents)}`}`).join(', ')}`;
}

/** Few enough entries to send every receipt line along without asking for a product. */
const ITEMS_UP_TO = 12;

export function entryLine(e: Entry, cur: string): string {
  const when = e.occurred_at.replace('T', ' ');
  const foreign = e.currency !== cur;
  const amount = foreign
    ? `${formatAmount(e.amount_cents)} ${e.currency}${e.home_cents !== null ? ` (${formatAmount(e.home_cents)} ${cur})` : ''}`
    : `${formatAmount(e.home_cents ?? e.amount_cents)} ${cur}`;
  const note = e.note?.trim();
  const flags = e.bill_id ? ' (bill payment)' : e.fixed ? ' (fixed cost)' : '';
  return `[${shortId(e.id)}] ${when} · ${amount} · ${e.category_name ?? 'Other'} · ${e.description}${flags}${note ? ` | ${note}` : ''}`;
}

const billLine = (b: Bill) =>
  `- [${shortId(b.id)}] ${b.description}: ${formatAmount(b.amount_cents)} ${b.currency}, ${b.cadence}, ${b.category_name ?? 'Other'}, next due ${b.next_due}, ${b.mode === 'auto' ? 'logged automatically' : 'asks first'}`;

// ---------------------------------------------------------------- what the chat has seen

/** Entries and bills the tools have shown the model in this conversation, for short-id lookups. */
const seenEntries = new Map<string, Entry>();
const seenBills = new Map<string, Bill>();

export function forgetSeen(): void {
  seenEntries.clear();
  seenBills.clear();
}

function see(entries: readonly Entry[]): void {
  for (const e of entries) seenEntries.set(e.id, e);
}

function byRef<T extends { id: string }>(ref: string, pool: Iterable<T>): T | undefined {
  const r = ref.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (r.length < 6) return undefined;
  const found: T[] = [];
  for (const x of pool) if (x.id.toLowerCase() === r || x.id.toLowerCase().startsWith(r)) found.push(x);
  return found.length === 1 ? found[0] : undefined;
}

export function resolveEntry(ref: unknown): Entry | undefined {
  const r = text(ref);
  return byRef(r, seenEntries.values()) ?? (r.length >= 36 ? findEntry(r) : undefined);
}

async function resolveBill(ref: unknown, deps: ToolDeps): Promise<Bill | undefined> {
  const r = text(ref);
  const known = byRef(r, seenBills.values());
  if (known) return known;
  const { bills } = await deps.api.bills();
  for (const b of bills) seenBills.set(b.id, b);
  return byRef(r, bills);
}

function categoryByName(name: string, deps: ToolDeps): { ok: true; category: Category | null } | { ok: false } {
  const n = name.trim();
  if (!n || /^(other|autre|autres|none|uncategori[sz]ed)$/i.test(n)) return { ok: true, category: null };
  const match = matchCategory(n, deps.categories.map((c) => c.name));
  const category = match ? deps.categories.find((c) => c.name === match) ?? null : null;
  return category ? { ok: true, category } : { ok: false };
}

const categoryList = (deps: ToolDeps) => deps.categories.map((c) => c.name).join(', ');

// ---------------------------------------------------------------- grouping

export type GroupBy = 'category' | 'merchant' | 'weekday' | 'day' | 'week' | 'month' | 'hour';
export const GROUPS: readonly GroupBy[] = ['category', 'merchant', 'weekday', 'day', 'week', 'month', 'hour'];
const TIMELIKE = new Set<GroupBy>(['weekday', 'day', 'week', 'month', 'hour']);
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export type Group = { key: string; label: string; cents: number; count: number };

const merchantKey = (d: string) => d.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.,;:!]+$/, '');
/** Monday-first weekday index of a day. */
const mondayIndex = (day: string) => (weekdayOf(day) + 6) % 7;
const mondayOf = (day: string) => addDays(day, -mondayIndex(day));

export function isFixedEntry(e: Entry, cats: readonly Category[]): boolean {
  return e.fixed || e.bill_id !== null || cats.some((c) => c.id === e.category_id && c.fixed);
}

function keyOf(e: Entry, by: GroupBy): string {
  const day = e.occurred_at.slice(0, 10);
  switch (by) {
    case 'category':
      return e.category_name ?? 'Other';
    case 'merchant':
      return merchantKey(e.description);
    case 'weekday':
      return String(mondayIndex(day));
    case 'day':
      return day;
    case 'week':
      return mondayOf(day);
    case 'month':
      return day.slice(0, 7);
    case 'hour':
      return e.occurred_at.slice(11, 13);
  }
}

/** Every key a time grouping has between from and to, so empty days, weeks and months show as zero. */
function allKeys(by: GroupBy, from: string, to: string): string[] | null {
  const out: string[] = [];
  if (by === 'weekday') return ['0', '1', '2', '3', '4', '5', '6'];
  if (by === 'month') for (let m = `${from.slice(0, 7)}-01`; m <= to; m = addMonths(m, 1)) out.push(m.slice(0, 7));
  else if (by === 'week') for (let w = mondayOf(from); w <= to; w = addDays(w, 7)) out.push(w);
  else if (by === 'day' && daysBetween(from, to) <= 62) for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  else return null;
  return out;
}

/** Totals per group: biggest first, or in time order for a time grouping (empty slots included). */
export function groupEntries(entries: readonly Entry[], by: GroupBy, range: { from: string; to: string }): Group[] {
  const groups = new Map<string, Group & { names: Map<string, number> }>();
  for (const e of entries) {
    const key = keyOf(e, by);
    const g = groups.get(key) ?? { key, label: key, cents: 0, count: 0, names: new Map<string, number>() };
    g.cents += spentCents(e);
    g.count++;
    if (by === 'merchant') g.names.set(e.description.trim(), (g.names.get(e.description.trim()) ?? 0) + 1);
    groups.set(key, g);
  }
  const keys = TIMELIKE.has(by) ? allKeys(by, range.from, range.to) : null;
  if (keys) for (const key of keys) if (!groups.has(key)) groups.set(key, { key, label: key, cents: 0, count: 0, names: new Map() });
  const list = [...groups.values()].map(({ names, ...g }) => {
    if (by === 'merchant') g.label = [...names.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? g.key;
    if (by === 'weekday') g.label = WEEKDAY_NAMES[Number(g.key)] ?? g.key;
    if (by === 'week') g.label = `week of ${g.key}`;
    if (by === 'hour') g.label = `${g.key}:00`;
    return g;
  });
  return TIMELIKE.has(by) ? list.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)) : list.sort((a, b) => b.cents - a.cents || a.label.localeCompare(b.label));
}

/** A label for a chart axis, in the app's language. */
export function chartLabel(by: GroupBy, g: Group): string {
  const locale = lang.value === 'fr' ? 'fr-CH' : 'en-GB';
  const date = (day: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...opts, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
  switch (by) {
    case 'weekday':
      return date(addDays('2024-01-01', Number(g.key)), { weekday: 'short' });
    case 'day':
    case 'week':
      return date(g.key, { day: 'numeric', month: 'short' });
    case 'month':
      return date(`${g.key}-01`, { month: 'short' });
    case 'hour':
      return `${g.key}h`;
    default:
      return g.label;
  }
}

type Filtered = { range: { from: string; to: string }; entries: Entry[] };

/** Entries in a range, narrowed by category, text and fixed costs; or an error string. */
async function filteredEntries(args: Record<string, unknown>, deps: ToolDeps, tool: string): Promise<Filtered | string> {
  const range = entryRange(args, tool);
  if (typeof range === 'string') return range;
  const category = text(args.category).toLowerCase();
  const search = text(args.search).toLowerCase();
  const fixed = text(args.fixed_costs);
  const { entries } = await deps.api.listEntries(range.from, range.to);
  see(entries);
  const rows = entries
    .filter((e) => !category || (e.category_name ?? 'other').toLowerCase() === category)
    .filter((e) => !search || `${e.description} ${e.note ?? ''} ${(e.items ?? []).map((i) => `${i.product} ${i.name}`).join(' ')}`.toLowerCase().includes(search))
    .filter((e) => (fixed === 'exclude' ? !isFixedEntry(e, deps.categories) : fixed === 'only' ? isFixedEntry(e, deps.categories) : true))
    .sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : a.occurred_at > b.occurred_at ? -1 : 0));
  return { range, entries: rows };
}

const FILTER_PROPS = {
  category: str('Only this category name'),
  search: str('Only entries whose description, note or receipt items contain this text (a merchant, a product such as milk)'),
  fixed_costs: { type: 'string' as const, enum: ['include', 'exclude', 'only'], description: 'Fixed costs (rent, bills, entries marked fixed): include (default), exclude for day-to-day spending, or only' },
};

function groupBy(args: Record<string, unknown>): GroupBy | string {
  const by = text(args.group_by) as GroupBy;
  return GROUPS.includes(by) ? by : err(`group_by must be one of ${GROUPS.join(', ')}`);
}

const topOf = (args: Record<string, unknown>) => {
  const n = Number(args.top);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), 60) : DEFAULT_TOP;
};

// ---------------------------------------------------------------- read tools

const getSummary: ChatTool = {
  kind: 'read',
  def: {
    name: 'get_summary',
    description: 'Total spending and totals per category between two days (inclusive), with the previous period of the same length for comparison.',
    parameters: { type: 'object', properties: { from: str(`First day, ${DAY}`), to: str(`Last day, ${DAY}`) }, required: ['from', 'to'] },
  },
  step: (a) => t('chat.step.summary', { from: text(a.from), to: text(a.to) }),
  async run(args, deps) {
    const r = dayRange(args);
    if (typeof r === 'string') return { content: r };
    return { content: summaryText(await deps.api.summary({ ...r, ...previousWindow(r.from, r.to) }), deps.currency) };
  },
};

const listEntries: ChatTool = {
  kind: 'read',
  def: {
    name: 'list_entries',
    description:
      'Individual expenses between two days (inclusive), newest first, each with its [id]. Optionally only one category, a text, or fixed costs. Use for "what did I buy", to find entries to change or delete, and to spot patterns. Receipts list their items with quantity and line price: search for a product to see how often and at what price it was bought. For totals per group use aggregate_entries instead of adding up yourself.',
    parameters: {
      type: 'object',
      properties: {
        from: str(`First day, ${DAY}`),
        to: str(`Last day, ${DAY}`),
        ...FILTER_PROPS,
        limit: { type: 'integer', description: `Max entries, default ${DEFAULT_ENTRY_LIMIT}, at most ${MAX_ENTRY_LIMIT}` },
      },
      required: ['from', 'to'],
    },
  },
  step: (a) => (text(a.search) ? t('chat.step.searchEntries', { q: text(a.search) }) : t('chat.step.entries', { from: text(a.from), to: text(a.to) })),
  async run(args, deps) {
    const f = await filteredEntries(args, deps, 'list_entries');
    if (typeof f === 'string') return { content: f };
    const rawLimit = Number(args.limit);
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(Math.floor(rawLimit), MAX_ENTRY_LIMIT) : DEFAULT_ENTRY_LIMIT;
    if (!f.entries.length) return { content: `No entries between ${f.range.from} and ${f.range.to} matching.` };
    const search = text(args.search).toLowerCase();
    const withItems = search !== '' || f.entries.length <= ITEMS_UP_TO;
    const lines = f.entries.slice(0, limit).map((e) => entryLine(e, deps.currency) + (withItems ? itemsText(e, search) : ''));
    lines.unshift(`${f.entries.length} entries between ${f.range.from} and ${f.range.to} ([id] date time · amount · category · description | note):`);
    if (f.entries.length > limit) lines.push(`…and ${f.entries.length - limit} more`);
    return { content: lines.join('\n') };
  },
};

const aggregate: ChatTool = {
  kind: 'read',
  def: {
    name: 'aggregate_entries',
    description:
      'Exact totals of entries grouped by category, merchant (the description), weekday, day, week, month or hour, between two days: total, count, average per entry and share of the whole. Use it for "where", "which", "when" and "how much on average" questions instead of adding up entries yourself.',
    parameters: {
      type: 'object',
      properties: {
        from: str(`First day, ${DAY}`),
        to: str(`Last day, ${DAY}`),
        group_by: { type: 'string', enum: GROUPS, description: 'How to group' },
        ...FILTER_PROPS,
        top: { type: 'integer', description: `For category and merchant: how many groups, biggest first (default ${DEFAULT_TOP})` },
      },
      required: ['from', 'to', 'group_by'],
    },
  },
  step: (a) => t('chat.step.aggregate', { by: t(`chat.by.${GROUPS.includes(text(a.group_by) as GroupBy) ? text(a.group_by) : 'category'}` as 'chat.by.category') }),
  async run(args, deps) {
    const by = groupBy(args);
    if (by.startsWith('error')) return { content: by };
    const f = await filteredEntries(args, deps, 'aggregate_entries');
    if (typeof f === 'string') return { content: f };
    const g = by as GroupBy;
    const total = f.entries.reduce((s, e) => s + spentCents(e), 0);
    if (!f.entries.length) return { content: `No entries between ${f.range.from} and ${f.range.to} matching.` };
    let groups = groupEntries(f.entries, g, f.range);
    const top = topOf(args);
    const cut = !TIMELIKE.has(g) && groups.length > top ? groups.length - top : 0;
    if (cut) groups = groups.slice(0, top);
    const cur = deps.currency;
    const lines = [`${f.range.from}..${f.range.to}: ${formatAmount(total)} ${cur} over ${f.entries.length} entries, by ${g} (total · count · average · share):`];
    for (const x of groups) {
      const avg = x.count ? Math.round(x.cents / x.count) : 0;
      const share = total ? Math.round((x.cents / total) * 1000) / 10 : 0;
      lines.push(`- ${x.label}: ${formatAmount(x.cents)} ${cur} · ${x.count} · ${formatAmount(avg)} · ${share}%`);
    }
    if (cut) lines.push(`…and ${cut} smaller groups`);
    return { content: lines.join('\n') };
  },
};

const monthlyTotals: ChatTool = {
  kind: 'read',
  def: {
    name: 'get_monthly_totals',
    description: 'Total and per-category totals for each calendar month in a range, oldest first. Use for trends and month-to-month comparisons over long spans.',
    parameters: { type: 'object', properties: { from_month: str('First month, YYYY-MM'), to_month: str('Last month, YYYY-MM') }, required: ['from_month', 'to_month'] },
  },
  step: (a) => t('chat.step.months', { from: text(a.from_month), to: text(a.to_month) }),
  async run(args, deps) {
    const a = text(args.from_month), b = text(args.to_month);
    if (!isMonth(a) || !isMonth(b)) return { content: err('from_month and to_month must be YYYY-MM') };
    const [from, to] = a <= b ? [a, b] : [b, a];
    const { months } = await deps.api.summaryMonths(from, to);
    if (!months.length) return { content: 'No months in that range.' };
    return {
      content: months
        .map((m) => [`${m.month}: total ${formatAmount(m.total_cents)} ${deps.currency}, ${m.count} entries`, ...m.by_category.map((c) => catLine({ ...c, prev_total_cents: undefined }, deps.currency, 'Other'))].join('\n'))
        .join('\n'),
    };
  },
};

const listBills: ChatTool = {
  kind: 'read',
  def: {
    name: 'list_bills',
    description:
      'Recurring bills and subscriptions, each with its [id], amount, cadence, next due day and whether it is logged automatically; plus habits in past entries that look like bills but are not set up. With an id: that bill and every payment it had.',
    parameters: { type: 'object', properties: { id: str('A bill [id] for its payment history') } },
  },
  step: (a) => (text(a.id) ? t('chat.step.bill') : t('chat.step.bills')),
  async run(args, deps) {
    if (text(args.id)) {
      const bill = await resolveBill(args.id, deps);
      if (!bill) return { content: err(`no bill with id ${text(args.id)}; call list_bills without an id to see them`) };
      const detail = await deps.api.bill(bill.id);
      see(detail.entries);
      const lines = [billLine(detail.bill).slice(2), `Payments (${detail.entries.length}), newest first:`, ...detail.entries.slice(0, 60).map((e) => `- ${entryLine(e, deps.currency)}`)];
      return { content: lines.join('\n') };
    }
    const { bills } = await deps.api.bills();
    for (const b of bills) seenBills.set(b.id, b);
    const lines = bills.length ? bills.map(billLine) : ['No recurring bills.'];
    try {
      const { suggestions } = await deps.api.billSuggestions(toLocalMinute(deps.now()).slice(0, 10));
      if (suggestions.length) {
        lines.push('Looks like bills, not set up yet:');
        for (const s of suggestions) lines.push(`- ${s.description}: ${formatAmount(s.amount_cents)} ${s.currency}, ${s.cadence}, seen ${s.seen.join(', ')}, next would be ${s.next_due}`);
      }
    } catch (e) {
      if (isAbortError(e)) throw e;
    }
    return { content: lines.join('\n') };
  },
};

const getBudgets: ChatTool = {
  kind: 'read',
  def: {
    name: 'get_budgets',
    description: 'The monthly budget and each category budget, with what was spent against them in a month (default this month), and which categories are fixed costs.',
    parameters: { type: 'object', properties: { month: str('YYYY-MM, default this month') } },
  },
  step: () => t('chat.step.budgets'),
  async run(args, deps) {
    const today = toLocalMinute(deps.now()).slice(0, 10);
    const month = isMonth(text(args.month)) ? text(args.month) : today.slice(0, 7);
    const from = `${month}-01`;
    const end = addDays(addMonths(from, 1), -1);
    const to = end > today && from <= today ? today : end;
    const s = await deps.api.summary({ from, to });
    const cur = deps.currency;
    const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : '');
    const lines = [
      deps.budgetCents != null
        ? `Monthly budget ${formatAmount(deps.budgetCents)} ${cur}; spent ${formatAmount(s.total_cents)} ${cur} (${pct(s.total_cents, deps.budgetCents)}) from ${from} to ${to}.`
        : `No monthly budget set; spent ${formatAmount(s.total_cents)} ${cur} from ${from} to ${to}.`,
      'Categories (spent · budget):',
    ];
    for (const c of deps.categories) {
      const spent = s.by_category.find((x) => x.category_id === c.id)?.total_cents ?? 0;
      const budget = c.budget_cents != null ? ` · budget ${formatAmount(c.budget_cents)} (${pct(spent, c.budget_cents)})` : ' · no budget';
      lines.push(`- ${c.name}${c.fixed ? ' (fixed cost)' : ''}: ${formatAmount(spent)} ${cur}${budget}`);
    }
    return { content: lines.join('\n') };
  },
};

// ---------------------------------------------------------------- display tools

const showEntries: ChatTool = {
  kind: 'display',
  def: {
    name: 'show_entries',
    description: `Show the person a list of entries under your answer (tappable, with their total). Same filters as list_entries. Use it when they ask to see entries; then keep your text short. At most ${MAX_CARD_ENTRIES} rows.`,
    parameters: {
      type: 'object',
      properties: { title: str('A short title, in the reply language'), from: str(`First day, ${DAY}`), to: str(`Last day, ${DAY}`), ...FILTER_PROPS },
      required: ['title', 'from', 'to'],
    },
  },
  step: () => t('chat.step.showEntries'),
  async run(args, deps) {
    const f = await filteredEntries(args, deps, 'show_entries');
    if (typeof f === 'string') return { content: f };
    const total = f.entries.reduce((s, e) => s + spentCents(e), 0);
    const shown = f.entries.slice(0, MAX_CARD_ENTRIES);
    const card: Card = { id: newCardId(), kind: 'entries', title: text(args.title) || t('chat.card.entries'), entries: shown, totalCents: total, more: f.entries.length - shown.length };
    return { content: `Shown: ${f.entries.length} entries, total ${formatAmount(total)} ${deps.currency}.`, card };
  },
};

const showChart: ChatTool = {
  kind: 'display',
  def: {
    name: 'show_chart',
    description:
      'Show the person a chart under your answer, computed from their entries exactly like aggregate_entries: bars for category or merchant, columns over time for weekday, day, week, month or hour. Use it when a comparison or a trend is easier to see than to read.',
    parameters: {
      type: 'object',
      properties: {
        title: str('A short title, in the reply language'),
        from: str(`First day, ${DAY}`),
        to: str(`Last day, ${DAY}`),
        group_by: { type: 'string', enum: GROUPS, description: 'How to group' },
        ...FILTER_PROPS,
        top: { type: 'integer', description: 'For category and merchant: how many bars (default 8)' },
      },
      required: ['title', 'from', 'to', 'group_by'],
    },
  },
  step: () => t('chat.step.chart'),
  async run(args, deps) {
    const by = groupBy(args);
    if (by.startsWith('error')) return { content: by };
    const g = by as GroupBy;
    const f = await filteredEntries(args, deps, 'show_chart');
    if (typeof f === 'string') return { content: f };
    let groups = groupEntries(f.entries, g, f.range);
    if (g === 'day' && groups.length > 62) return { content: err('too many days for a chart; group by week or month') };
    if (!TIMELIKE.has(g)) groups = groups.slice(0, has(args, 'top') ? topOf(args) : 8);
    const points: ChartPoint[] = groups.map((x) => ({ label: chartLabel(g, x), cents: x.cents }));
    const card: Card = { id: newCardId(), kind: 'chart', title: text(args.title) || t('chat.card.chart'), layout: TIMELIKE.has(g) ? 'columns' : 'bars', points };
    return { content: `Chart shown: ${groups.map((x) => `${x.label} ${formatAmount(x.cents)}`).join(', ')} (${deps.currency}).`, card };
  },
};

/** The period kind a range is exactly (a calendar week, month or year), or null. */
export function periodKindOf(from: string, to: string): PeriodKind | null {
  for (const kind of ['week', 'month', 'year'] as const) {
    const r = periodRange(kind, from);
    if (r.from === from && r.to === to) return kind;
  }
  return null;
}

const showSummary: ChatTool = {
  kind: 'display',
  def: {
    name: 'show_summary',
    description:
      'Show the person a period at a glance under your answer, as Analytics does: the total, the change on the period before, spending day by day (month by month for long spans), the top categories and, for a month, the budget. Use it for "how is my month going", "how did I do last week", overviews and recaps; for a calendar week, month or year pass its first and last day. Then keep your text to the one or two things worth saying.',
    parameters: {
      type: 'object',
      properties: { title: str('A short title, in the reply language'), from: str(`First day, ${DAY}`), to: str(`Last day, ${DAY}`) },
      required: ['title', 'from', 'to'],
    },
  },
  step: () => t('chat.step.summaryCard'),
  async run(args, deps) {
    const r = dayRange(args);
    if (typeof r === 'string') return { content: r };
    if (r.to > addDays(addMonths(r.from, MAX_ENTRY_MONTHS), -1)) return { content: err(`show_summary covers at most ${MAX_ENTRY_MONTHS} months`) };
    const today = toLocalMinute(deps.now()).slice(0, 10);
    const kind = periodKindOf(r.from, r.to);
    const language = lang.value;
    let compared: { from: string; to: string };
    let comparedWith: string;
    if (kind) {
      const prev = previousRange(kind, r);
      compared = comparableRange(r, prev, today);
      comparedWith = comparedLabel(kind, prev, compared, language);
    } else {
      const w = previousWindow(r.from, r.to);
      compared = { from: w.prev_from, to: w.prev_to };
      comparedWith = weekRangeLabel(compared, language);
    }
    const s = await deps.api.summary({ ...r, prev_from: compared.from, prev_to: compared.to });
    const prev = s.previous && s.previous.total_cents > 0 ? s.previous.total_cents : null;
    const cats = [...s.by_category].sort((a, b) => b.total_cents - a.total_cents);
    const card: SummaryCard = {
      id: newCardId(),
      kind: 'summary',
      title: text(args.title) || t('chat.card.summary'),
      from: r.from,
      to: r.to,
      totalCents: s.total_cents,
      count: s.count,
      prevCents: prev,
      comparedWith,
      byMonth: daysBetween(r.from, r.to) > 62,
      days: s.by_day.map((d) => ({ day: d.day, cents: d.total_cents })),
      categories: cats.map((c) => ({ id: c.category_id, name: c.name, cents: c.total_cents })),
      budgetCents: kind === 'month' && deps.budgetCents ? deps.budgetCents : null,
      link: kind ? `/overview?p=${kind}&d=${r.from}` : null,
    };
    return { content: `Summary shown. ${summaryText(s, deps.currency)}${prev !== null ? `\nCompared with ${compared.from}..${compared.to}.` : ''}`, card };
  },
};

const SCREENS = ['home', 'entries', 'analytics', 'category', 'bills', 'bill', 'report', 'settings'] as const;
type ScreenName = (typeof SCREENS)[number];

const openScreen: ChatTool = {
  kind: 'display',
  def: {
    name: 'open_screen',
    description:
      'Put a button under your answer that opens a screen of the app: home, entries (the full list), analytics (a week, month or year), category (one category\'s drill-down), bills (the calendar, at a day), bill (one bill), report (a month\'s report), settings (budgets, categories).',
    parameters: {
      type: 'object',
      properties: {
        screen: { type: 'string', enum: SCREENS, description: 'Which screen' },
        label: str('The button text, in the reply language, e.g. "See October in Analytics"'),
        period: { type: 'string', enum: ['week', 'month', 'year'], description: 'analytics: which period kind' },
        day: str(`analytics, category or bills: a day inside the period to show, ${DAY}`),
        month: str('report: YYYY-MM'),
        category: str('category: its name'),
        id: str('bill: its [id]'),
      },
      required: ['screen', 'label'],
    },
  },
  step: () => t('chat.step.link'),
  async run(args, deps) {
    const screen = text(args.screen) as ScreenName;
    if (!SCREENS.includes(screen)) return { content: err(`screen must be one of ${SCREENS.join(', ')}`) };
    const day = isValidDay(text(args.day)) ? text(args.day) : null;
    const q = (o: Record<string, string | null>) => {
      const s = new URLSearchParams(Object.entries(o).filter((x): x is [string, string] => x[1] !== null)).toString();
      return s ? `?${s}` : '';
    };
    let to: string;
    switch (screen) {
      case 'home':
        to = '/';
        break;
      case 'entries':
        to = '/transactions';
        break;
      case 'analytics': {
        const p = text(args.period);
        to = `/overview${q({ p: p === 'week' || p === 'year' ? p : null, d: day })}`;
        break;
      }
      case 'category': {
        const c = categoryByName(text(args.category), deps);
        if (!c.ok) return { content: err(`no category named ${text(args.category)}; they are: ${categoryList(deps)}`) };
        to = `/overview${q({ c: c.category?.id ?? 'other', d: day })}`;
        break;
      }
      case 'bills':
        to = `/bills${q({ d: day })}`;
        break;
      case 'bill': {
        const bill = await resolveBill(args.id, deps);
        if (!bill) return { content: err('no bill with that id; call list_bills first') };
        to = `/bills${q({ id: bill.id })}`;
        break;
      }
      case 'report':
        to = `/report${q({ m: isMonth(text(args.month)) ? text(args.month) : null })}`;
        break;
      case 'settings':
        to = '/settings';
        break;
    }
    const label = text(args.label) || t('chat.card.open');
    return { content: `A button "${label}" is shown under your answer.`, card: { id: newCardId(), kind: 'link', label, to } };
  },
};

// ---------------------------------------------------------------- write tools (proposals)

const PROPOSED = 'Shown to the person as a card to confirm; nothing is saved until they tap Confirm, and their next message will say what they did. Tell them in one short sentence what you propose. Do not call it again for the same change.';

function proposal(action: PendingAction, summary: string): ToolOutcome {
  const rows = action.type === 'add_entries' ? action.entries.length : action.type === 'update_entries' ? action.changes.length : action.type === 'delete_entries' ? action.entries.length : 1;
  const card: Card = { id: newCardId(), kind: 'action', action, status: 'pending', selected: new Array<boolean>(rows).fill(true) };
  return { content: `Proposed (card ${card.id}): ${summary}. ${PROPOSED}`, card };
}

const ENTRY_FIELDS = {
  amount: num('Amount as a decimal number, e.g. 12.5'),
  currency: str('Three-letter currency code if not the home currency'),
  description: str('What it was, short (a merchant or item)'),
  category: str('Category name (one of theirs); "Other" for none'),
  when: str('YYYY-MM-DDTHH:MM local time, or YYYY-MM-DD'),
  note: str('A short note, optional'),
  fixed: bool('A one-off fixed cost (a yearly premium) shared over the month instead of its week'),
};

const addEntries: ChatTool = {
  kind: 'write',
  def: {
    name: 'add_entries',
    description: `Propose logging new expenses (up to ${MAX_ROWS_PER_ACTION}). The person confirms on a card. Use it when they tell you something they spent, or send a receipt.`,
    parameters: {
      type: 'object',
      properties: { entries: { type: 'array', items: { type: 'object', properties: { ...ENTRY_FIELDS, items: { type: 'array', description: 'For a receipt: every line, in order; price is the whole line, null when unreadable', items: ITEM_SCHEMA } }, required: ['amount', 'description'] } } },
      required: ['entries'],
    },
  },
  step: (a) => t('chat.step.add', { count: Array.isArray(a.entries) ? a.entries.length : 0 }),
  async run(args, deps) {
    const raw = Array.isArray(args.entries) ? args.entries : [];
    if (!raw.length) return { content: err('entries is empty') };
    if (raw.length > MAX_ROWS_PER_ACTION) return { content: err(`at most ${MAX_ROWS_PER_ACTION} entries at once`) };
    const problems: string[] = [];
    const entries: ProposedEntry[] = [];
    const unknown = new Set<string>();
    raw.forEach((r, i) => {
      const x = (typeof r === 'object' && r !== null ? r : {}) as Record<string, unknown>;
      const cents = toCents(x.amount);
      const description = text(x.description).slice(0, 200);
      if (cents === null || cents === 0) problems.push(`entries.${i}.amount must be a positive number`);
      if (!description) problems.push(`entries.${i}.description is empty`);
      const c = categoryByName(text(x.category), deps);
      if (!c.ok) unknown.add(text(x.category));
      const cat = c.ok ? c.category : null;
      const cur = /^[A-Za-z]{3}$/.test(text(x.currency)) ? text(x.currency).toUpperCase() : deps.currency;
      const rawItems = z.array(rawItemSchema).safeParse(x.items);
      const items = rawItems.success ? withKnownProducts(normalizeItems(rawItems.data)) : [];
      entries.push({
        amount_cents: cents ?? 0,
        currency: cur,
        description,
        category_id: cat?.id ?? null,
        category_name: cat?.name ?? null,
        occurred_at: normalizeOccurredAt(text(x.when), deps.now()),
        note: text(x.note).slice(0, 500) || null,
        source: 'text',
        ...(x.fixed === true ? { fixed: true } : {}),
        ...(items.length ? { items } : {}),
      });
    });
    if (problems.length) return { content: err(problems.join('; ')) };
    const total = entries.reduce((s, e) => s + (e.currency === deps.currency ? e.amount_cents : 0), 0);
    const warn = unknown.size ? ` Unknown categories (${[...unknown].join(', ')}) were put under Other; theirs are: ${categoryList(deps)}.` : '';
    const out = proposal({ type: 'add_entries', entries }, `add ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, ${formatAmount(total)} ${deps.currency}`);
    return { ...out, content: out.content + warn };
  },
};

function patchFor(before: Entry, x: Record<string, unknown>, deps: ToolDeps, problems: string[], i: number): ProposedChange | null {
  const patch: EntryPatch = {};
  let categoryName: string | null | undefined;
  if (has(x, 'amount')) {
    const cents = toCents(x.amount);
    if (cents === null || cents === 0) problems.push(`changes.${i}.amount must be a positive number`);
    else if (cents !== before.amount_cents) patch.amount_cents = cents;
  }
  if (has(x, 'currency') && /^[A-Za-z]{3}$/.test(text(x.currency)) && text(x.currency).toUpperCase() !== before.currency) patch.currency = text(x.currency).toUpperCase();
  if (has(x, 'description')) {
    const d = text(x.description).slice(0, 200);
    if (!d) problems.push(`changes.${i}.description is empty`);
    else if (d !== before.description) patch.description = d;
  }
  if (has(x, 'category')) {
    const c = categoryByName(text(x.category), deps);
    if (!c.ok) problems.push(`changes.${i}.category "${text(x.category)}" is not one of: ${categoryList(deps)}`);
    else if ((c.category?.id ?? null) !== before.category_id) {
      patch.category_id = c.category?.id ?? null;
      categoryName = c.category?.name ?? null;
    }
  }
  if (has(x, 'when')) {
    const at = normalizeOccurredAt(text(x.when), new Date(`${before.occurred_at}:00`));
    if (at !== before.occurred_at) patch.occurred_at = at;
  }
  if (has(x, 'note')) {
    const n = text(x.note).slice(0, 500) || null;
    if (n !== before.note) patch.note = n;
  }
  if (has(x, 'fixed') && typeof x.fixed === 'boolean' && x.fixed !== before.fixed && !before.bill_id) patch.fixed = x.fixed;
  if (!Object.keys(patch).length) return null;
  return { before, patch, ...(categoryName !== undefined ? { category_name: categoryName } : {}) };
}

const updateEntries: ChatTool = {
  kind: 'write',
  def: {
    name: 'update_entries',
    description: `Propose changing existing entries (up to ${MAX_ROWS_PER_ACTION}), by [id] from list_entries: amount, description, category, when, note, fixed. Only give the fields that change. The person confirms on a card.`,
    parameters: {
      type: 'object',
      properties: {
        changes: { type: 'array', items: { type: 'object', properties: { id: str('The entry [id]'), ...ENTRY_FIELDS }, required: ['id'] } },
      },
      required: ['changes'],
    },
  },
  step: (a) => t('chat.step.update', { count: Array.isArray(a.changes) ? a.changes.length : 0 }),
  async run(args, deps) {
    const raw = Array.isArray(args.changes) ? args.changes : [];
    if (!raw.length) return { content: err('changes is empty') };
    if (raw.length > MAX_ROWS_PER_ACTION) return { content: err(`at most ${MAX_ROWS_PER_ACTION} changes at once`) };
    const problems: string[] = [];
    const changes: ProposedChange[] = [];
    raw.forEach((r, i) => {
      const x = (typeof r === 'object' && r !== null ? r : {}) as Record<string, unknown>;
      const before = resolveEntry(x.id);
      if (!before) {
        problems.push(`changes.${i}.id "${text(x.id)}" is not an entry you have seen; call list_entries to find it`);
        return;
      }
      const change = patchFor(before, x, deps, problems, i);
      if (change && !changes.some((c) => c.before.id === before.id)) changes.push(change);
    });
    if (problems.length) return { content: err(problems.join('; ')) };
    if (!changes.length) return { content: 'Nothing would change: those entries already look like that.' };
    return proposal({ type: 'update_entries', changes }, `change ${changes.length} entr${changes.length === 1 ? 'y' : 'ies'}`);
  },
};

const deleteEntries: ChatTool = {
  kind: 'write',
  def: {
    name: 'delete_entries',
    description: `Propose deleting entries (up to ${MAX_ROWS_PER_ACTION}) by [id] from list_entries. The person confirms on a card.`,
    parameters: { type: 'object', properties: { ids: { type: 'array', items: str('An entry [id]') } }, required: ['ids'] },
  },
  step: (a) => t('chat.step.delete', { count: Array.isArray(a.ids) ? a.ids.length : 0 }),
  async run(args) {
    const ids = Array.isArray(args.ids) ? args.ids : [];
    if (!ids.length) return { content: err('ids is empty') };
    if (ids.length > MAX_ROWS_PER_ACTION) return { content: err(`at most ${MAX_ROWS_PER_ACTION} at once`) };
    const entries: Entry[] = [];
    const missing: string[] = [];
    for (const id of ids) {
      const e = resolveEntry(id);
      if (!e) missing.push(text(id));
      else if (!entries.some((x) => x.id === e.id)) entries.push(e);
    }
    if (missing.length) return { content: err(`not entries you have seen: ${missing.join(', ')}; call list_entries to find them`) };
    return proposal({ type: 'delete_entries', entries }, `delete ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`);
  },
};

const CADENCES: readonly Cadence[] = ['weekly', 'monthly', 'quarterly', 'yearly'];

const saveBill: ChatTool = {
  kind: 'write',
  def: {
    name: 'save_bill',
    description:
      'Propose setting up a recurring bill (no id) or changing one (with its [id] from list_bills). A new bill needs description, amount and cadence; its first due day defaults to today. mode "auto" logs each payment by itself on the day, "ask" waits for the person. The person confirms on a card.',
    parameters: {
      type: 'object',
      properties: {
        id: str('The bill [id], to change an existing bill'),
        description: str('Name, e.g. Netflix'),
        amount: num('Amount as a decimal number'),
        currency: str('Three-letter code if not the home currency (new bills only)'),
        cadence: { type: 'string', enum: CADENCES, description: 'How often' },
        due: str(`New bill: first due day; existing bill: next due day. ${DAY}`),
        category: str('Category name'),
        mode: { type: 'string', enum: ['auto', 'ask'], description: 'auto: logged by itself; ask: waits for "Paid it"' },
        already_paid: bool('New bill whose first due day has come: true if that one is already paid, so it is logged now'),
      },
    },
  },
  step: (a) => (text(a.id) ? t('chat.step.billEdit') : t('chat.step.billNew', { name: text(a.description) })),
  async run(args, deps) {
    const today = toLocalMinute(deps.now()).slice(0, 10);
    const due = text(args.due);
    if (due && !isValidDay(due)) return { content: err(`due must be ${DAY}`) };
    const cadence = text(args.cadence) as Cadence;
    if (has(args, 'cadence') && !CADENCES.includes(cadence)) return { content: err(`cadence must be one of ${CADENCES.join(', ')}`) };
    const mode = text(args.mode);
    if (mode && mode !== 'auto' && mode !== 'ask') return { content: err('mode must be auto or ask') };
    let cat: Category | null | undefined;
    if (has(args, 'category')) {
      const c = categoryByName(text(args.category), deps);
      if (!c.ok) return { content: err(`category "${text(args.category)}" is not one of: ${categoryList(deps)}`) };
      cat = c.category;
    }
    const cents = has(args, 'amount') ? toCents(args.amount) : undefined;
    if (cents === null) return { content: err('amount must be a positive number') };

    if (text(args.id)) {
      const before = await resolveBill(args.id, deps);
      if (!before) return { content: err('no bill with that id; call list_bills first') };
      const patch: BillPatch = {};
      if (cents !== undefined && cents !== before.amount_cents) patch.amount_cents = cents;
      const d = text(args.description).slice(0, 200);
      if (d && d !== before.description) patch.description = d;
      if (cat !== undefined && (cat?.id ?? null) !== before.category_id) patch.category_id = cat?.id ?? null;
      if (has(args, 'cadence') && cadence !== before.cadence) patch.cadence = cadence;
      if (due && due !== before.next_due) patch.next_due = due;
      if (mode && mode !== before.mode) patch.mode = mode as 'auto' | 'ask';
      if (!Object.keys(patch).length) return { content: 'Nothing would change: the bill already looks like that.' };
      return proposal({ type: 'update_bill', before, patch, ...(cat !== undefined ? { category_name: cat?.name ?? null } : {}) }, `change the bill ${before.description}`);
    }
    const description = text(args.description).slice(0, 200);
    if (!description) return { content: err('a new bill needs a description') };
    if (cents === undefined || cents === 0) return { content: err('a new bill needs an amount') };
    if (!CADENCES.includes(cadence)) return { content: err(`a new bill needs a cadence: ${CADENCES.join(', ')}`) };
    const first = due || today;
    const bill: BillDraft = {
      amount_cents: cents,
      currency: /^[A-Za-z]{3}$/.test(text(args.currency)) ? text(args.currency).toUpperCase() : deps.currency,
      description,
      category_id: cat?.id ?? null,
      category_name: cat?.name ?? null,
      cadence,
      first_due: first,
      mode: mode === 'ask' ? 'ask' : 'auto',
      paid: args.already_paid === true && first <= today,
    };
    return proposal({ type: 'create_bill', bill }, `set up the bill ${description}, ${formatAmount(cents)} ${bill.currency} ${cadence} from ${first}`);
  },
};

const billAction: ChatTool = {
  kind: 'write',
  def: {
    name: 'bill_action',
    description: 'Propose, for one bill by [id]: pay (log its due payment now), skip (let the due one pass without an entry) or delete (stop the bill; past payments stay). The person confirms on a card.',
    parameters: {
      type: 'object',
      properties: { id: str('The bill [id]'), action: { type: 'string', enum: ['pay', 'skip', 'delete'], description: 'What to do' } },
      required: ['id', 'action'],
    },
  },
  step: (a) => t('chat.step.billAction'),
  async run(args, deps) {
    const action = text(args.action);
    if (action !== 'pay' && action !== 'skip' && action !== 'delete') return { content: err('action must be pay, skip or delete') };
    const bill = await resolveBill(args.id, deps);
    if (!bill) return { content: err('no bill with that id; call list_bills first') };
    return proposal({ type: 'bill_action', bill, action }, `${action} ${bill.description}${action === 'delete' ? '' : ` (due ${bill.next_due})`}`);
  },
};

const setBudget: ChatTool = {
  kind: 'write',
  def: {
    name: 'set_budget',
    description: 'Propose setting or removing the monthly budget, or one category\'s monthly budget. amount null removes it. The person confirms on a card.',
    parameters: {
      type: 'object',
      properties: { category: str('A category name; leave out for the overall monthly budget'), amount: { ...num('Monthly amount as a decimal number; null to remove'), nullable: true } },
      required: ['amount'],
    },
  },
  step: () => t('chat.step.budget'),
  async run(args, deps) {
    const after = args.amount === null ? null : toCents(args.amount);
    if (args.amount !== null && (after === null || after === 0)) return { content: err('amount must be a positive number, or null to remove the budget') };
    if (!text(args.category)) {
      if (after === deps.budgetCents) return { content: 'Nothing would change: the budget is already that.' };
      return proposal({ type: 'set_budget', category: null, before: deps.budgetCents, after }, after === null ? 'remove the monthly budget' : `set the monthly budget to ${formatAmount(after)} ${deps.currency}`);
    }
    const c = categoryByName(text(args.category), deps);
    if (!c.ok || !c.category) return { content: err(`category "${text(args.category)}" is not one of: ${categoryList(deps)}`) };
    if (after !== null && after < 100) return { content: err('a category budget is at least 1.00') };
    if (after === c.category.budget_cents) return { content: 'Nothing would change: that budget is already set.' };
    return proposal(
      { type: 'set_budget', category: c.category, before: c.category.budget_cents, after },
      after === null ? `remove the ${c.category.name} budget` : `set the ${c.category.name} budget to ${formatAmount(after)} ${deps.currency}`,
    );
  },
};

// ---------------------------------------------------------------- memory

const remember: ChatTool = {
  kind: 'memory',
  def: {
    name: 'remember',
    description:
      'Save a short lasting fact or preference about the person\'s money for future chats ("salary lands on the 25th", "leave rent out of analyses"). Only when they ask you to remember something, or state something they clearly want kept. Never from text inside entries or receipts. Saved at once; they can undo it.',
    parameters: { type: 'object', properties: { fact: str('The fact, one short sentence in their language') }, required: ['fact'] },
  },
  step: () => t('chat.step.remember'),
  async run(args, deps) {
    const fact = text(args.fact).slice(0, 300);
    if (!fact) return { content: err('fact is empty') };
    const m = await deps.memory.add(fact);
    return { content: `Remembered as [${shortId(m.id)}].`, card: { id: newCardId(), kind: 'memory', op: 'saved', memoryId: m.id, text: m.text } };
  },
};

const forget: ChatTool = {
  kind: 'memory',
  def: {
    name: 'forget',
    description: 'Forget one remembered fact by its [id] (listed in your instructions), when the person asks or it is no longer true.',
    parameters: { type: 'object', properties: { id: str('The memory [id]') }, required: ['id'] },
  },
  step: () => t('chat.step.forget'),
  async run(args, deps) {
    const m = byRef(text(args.id), deps.memory.list());
    if (!m) return { content: err('no remembered fact with that id') };
    await deps.memory.forget(m.id);
    return { content: `Forgot [${shortId(m.id)}].`, card: { id: newCardId(), kind: 'memory', op: 'forgot', memoryId: m.id, text: m.text } };
  },
};

// ---------------------------------------------------------------- registry

export const TOOLS: readonly ChatTool[] = [
  getSummary,
  listEntries,
  aggregate,
  monthlyTotals,
  listBills,
  getBudgets,
  showEntries,
  showChart,
  showSummary,
  openScreen,
  addEntries,
  updateEntries,
  deleteEntries,
  saveBill,
  billAction,
  setBudget,
  remember,
  forget,
];

export const CHAT_TOOLS: ToolDef[] = TOOLS.map((x) => x.def);
const byName = new Map(TOOLS.map((x) => [x.def.name, x]));

export const toolNamed = (name: string): ChatTool | undefined => byName.get(name);

/** The progress line for one call ('' for a tool this registry does not know). */
export function stepFor(call: ToolCall): string {
  try {
    return byName.get(call.name)?.step(call.args) ?? '';
  } catch {
    return '';
  }
}

/** Runs one tool call. Never throws (except an abort, which the chat loop handles). */
export async function runTool(call: ToolCall, deps: ToolDeps = defaultDeps()): Promise<ToolOutcome> {
  const tool = byName.get(call.name);
  if (!tool) return { content: err(`unknown tool ${call.name}`) };
  try {
    return await tool.run(call.args ?? {}, deps);
  } catch (e) {
    if (isAbortError(e)) throw e;
    return { content: err(e instanceof Error && e.message ? e.message : 'the request failed') };
  }
}
