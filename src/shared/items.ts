/**
 * Receipt items and the monthly grocery plan: pure helpers used by the Worker and the app.
 * Items never change what an entry counts for; they say what it was made of.
 */
import type { EntryItem, Habit, ItemUnit, PlanSuggestion } from './api';
import { parseAmount } from './money';
import type { RawItem } from './schemas';
import { nameKey } from './split';

export const ITEM_UNITS: readonly ItemUnit[] = ['pcs', 'kg', 'l'];
export const MAX_ITEMS = 200;
export const MAX_LASTS_DAYS = 3650;
/** Cash totals are rounded to 5 rappen in Switzerland: a gap this small is not a misread. */
export const ROUNDING_CENTS = 2;

/** How products compare: "  Crème fraîche" and "creme fraiche" are one. */
export const productKey = nameKey;

export interface ItemsCheck {
  /** Priced lines added up, discounts taken off. */
  sumCents: number;
  /** Lines whose price is not known. */
  unpriced: number;
  /** What the receipt came to: the person's share and what others owe on it. */
  totalCents: number;
  /** totalCents - sumCents; only says something while every line has a price. */
  gapCents: number;
  state: 'match' | 'gap' | 'unpriced';
}

export function checkItems(items: ReadonlyArray<Pick<EntryItem, 'amount_cents'>>, amountCents: number, owedCents = 0): ItemsCheck {
  let sumCents = 0;
  let unpriced = 0;
  for (const i of items) {
    if (i.amount_cents === null) unpriced++;
    else sumCents += i.amount_cents;
  }
  const totalCents = amountCents + owedCents;
  const gapCents = totalCents - sumCents;
  return { sumCents, unpriced, totalCents, gapCents, state: unpriced ? 'unpriced' : Math.abs(gapCents) <= ROUNDING_CENTS ? 'match' : 'gap' };
}

const round = (n: number, digits: number): number => Number(n.toFixed(digits));

/** "1.234 kg", "500 g" → one of the three units; anything unknown counts pieces. */
export function normalizeQuantity(quantity: number | null | undefined, unit: string | null | undefined): { quantity: number; unit: ItemUnit } {
  const q = typeof quantity === 'number' && Number.isFinite(quantity) && quantity > 0 ? quantity : 1;
  const u = (unit ?? '').trim().toLowerCase();
  const to = (n: number, out: ItemUnit) => ({ quantity: Math.min(Math.max(round(n, 3), 0.001), 9999), unit: out });
  if (u === 'kg') return to(q, 'kg');
  if (u === 'g' || u === 'gr') return to(q / 1000, 'kg');
  if (u === 'l') return to(q, 'l');
  if (u === 'dl') return to(q / 10, 'l');
  if (u === 'cl') return to(q / 100, 'l');
  if (u === 'ml') return to(q / 1000, 'l');
  return to(q, 'pcs');
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** "-1.50" → -150: a discount line keeps its sign (parseAmount is for amounts paid). */
export function parseLinePrice(text: string): number | null {
  const s = text.trim().replace(/^[−–]/, '-');
  const cents = parseAmount(s.replace(/^-/, ''));
  return cents === null ? null : s.startsWith('-') ? -cents : cents;
}

/** 0 is the model's "not something that runs out", like anything else out of range: not known. */
function lastsOf(days: number | undefined): Pick<EntryItem, 'lasts_days'> {
  const n = Math.round(days ?? 0);
  return n >= 1 && n <= MAX_LASTS_DAYS ? { lasts_days: n } : {};
}

/** Raw model lines → items. A line without a name is dropped; a price it did not give stays unknown. */
export function normalizeItems(raw: readonly RawItem[] | null | undefined): EntryItem[] {
  const out: EntryItem[] = [];
  for (const r of raw ?? []) {
    const name = oneLine(r.name) || oneLine(r.product);
    if (!name) continue;
    const price = typeof r.price === 'number' ? (Number.isFinite(r.price) ? Math.round(r.price * 100) : null) : typeof r.price === 'string' ? parseLinePrice(r.price) : null;
    out.push({
      name: name.slice(0, 120),
      product: (oneLine(r.product) || name).slice(0, 60),
      ...normalizeQuantity(r.quantity, r.unit),
      amount_cents: price,
      fresh: r.fresh,
      ...lastsOf(r.lasts_days),
    });
    if (out.length === MAX_ITEMS) break;
  }
  return out;
}

/** "8", "1.2": a quantity without trailing zeros. */
export const formatQuantity = (q: number): string => String(round(q, 3));

/** One bought line, as the plan reads it. `price_cents` is the line in the person's currency. */
export interface Purchase {
  month: string;
  day: string;
  product: string;
  product_key: string;
  quantity: number;
  unit: ItemUnit;
  price_cents: number | null;
  fresh: boolean;
  lasts_days: number | null;
}

/** Whole packs; kilos and litres to a tenth. Never nothing. */
function roundUsual(q: number, unit: ItemUnit): number {
  return unit === 'pcs' ? Math.max(1, Math.round(q)) : Math.max(0.1, round(q, 1));
}

/** What lasts longer than this is not a monthly thing unless the person says so. */
const LONG_DAYS = 45;
const DAY_MS = 86_400_000;
const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / DAY_MS;

/** How long one purchase lasts: the usual time between trips once there are three, else the AI's estimate. */
function lastsDays(days: readonly string[], estimate: number | null): number | null {
  if (days.length < 3) return estimate;
  const gaps = days.slice(1).map((d, i) => dayNumber(d) - dayNumber(days[i]!)).sort((a, b) => a - b);
  return gaps[Math.floor(gaps.length / 2)]!;
}

/**
 * What to offer for `month`, from everything bought before it (`purchases`, oldest first) and what
 * the person chose per product (`habits`, by product key), which always wins. On its own:
 * - `usual`: bought on two trips or more in the `basis` months, at their average quantity;
 * - `sometimes`: lasts long, was bought more than once, and should run out before the month ends;
 * - bought on one trip only: not offered.
 */
export function suggestPlan(purchases: readonly Purchase[], basis: readonly string[], month: string, habits: ReadonlyMap<string, Habit> = new Map()): { usual: PlanSuggestion[]; sometimes: PlanSuggestion[] } {
  const groups = new Map<string, Purchase[]>();
  for (const p of purchases) {
    // A discount is not a product.
    if (p.price_cents !== null && p.price_cents < 0) continue;
    const lines = groups.get(p.product_key);
    if (lines) lines.push(p);
    else groups.set(p.product_key, [p]);
  }
  const monthEnd = dayNumber(`${addMonths(month, 1)}-01`);
  const usual: PlanSuggestion[] = [];
  const sometimes: Array<PlanSuggestion & { due: boolean }> = [];
  for (const [key, lines] of groups) {
    const habit = habits.get(key);
    if (habit === 'never') continue;
    const last = lines[lines.length - 1]!;
    // Sold by the piece in one shop and by weight in another: one product, in the unit bought last.
    const same = lines.filter((l) => l.unit === last.unit);
    const days = [...new Set(lines.map((l) => l.day))];
    const recent = lines.filter((l) => basis.includes(l.month));
    const trips = new Set(recent.map((l) => l.day)).size;
    const lasts = lastsDays(days, lines.reduce<number | null>((known, l) => l.lasts_days ?? known, null));
    const long = lasts !== null && lasts > LONG_DAYS;
    const due = lasts === null || dayNumber(last.day) + lasts < monthEnd;
    const asUsual = habit ? habit === 'monthly' : !long && trips > 1;
    if (!asUsual && habit !== 'sometimes' && !(long && due && days.length > 1)) continue;

    const recentSame = recent.filter((l) => l.unit === last.unit);
    // A month that only has it in the other unit says nothing about this one.
    const months = basis.filter((m) => recentSame.some((l) => l.month === m) || !recent.some((l) => l.month === m)).length;
    const sum = (of: readonly Purchase[]) => of.reduce((n, l) => n + l.quantity, 0);
    const priced = same.filter((l) => l.price_cents !== null).pop();
    const suggestion: PlanSuggestion = {
      product: last.product,
      quantity: roundUsual(asUsual && recentSame.length ? sum(recentSame) / months : sum(same.filter((l) => l.day === last.day)), last.unit),
      unit: last.unit,
      price_cents: priced ? Math.round(priced.price_cents! / priced.quantity) : null,
      fresh: last.fresh,
      times: asUsual && trips ? trips : days.length,
    };
    if (asUsual) usual.push(suggestion);
    else sometimes.push({ ...suggestion, due });
  }
  const often = (a: PlanSuggestion, b: PlanSuggestion) => b.times - a.times || a.product.localeCompare(b.product);
  return {
    usual: usual.sort(often),
    // Probably running out first.
    sometimes: sometimes.sort((a, b) => Number(b.due) - Number(a.due) || often(a, b)).map(({ due: _due, ...s }) => s),
  };
}

/** What a list is expected to cost; `unpriced` lines are not in it. */
export function planTotal(items: ReadonlyArray<{ quantity: number; price_cents: number | null }>): { cents: number; unpriced: number } {
  let cents = 0;
  let unpriced = 0;
  for (const i of items) {
    if (i.price_cents === null) unpriced++;
    else cents += Math.round(i.price_cents * i.quantity);
  }
  return { cents, unpriced };
}

/** Ticked by hand, or bought as much as planned. */
export const isPlanDone = (i: { checked: boolean | null; bought: number; quantity: number }): boolean => i.checked ?? i.bought + 1e-6 >= i.quantity;

export interface PlanSummary {
  left: number;
  /** What is still to buy should cost (less what is already bought of it); null when none of it has a price. */
  leftCents: number | null;
  /** Things still to buy without a price: not in the amount. */
  unpriced: number;
}

/** What is left on a list. An unknown cost is null, never zero. */
export function planSummary(items: ReadonlyArray<{ quantity: number; price_cents: number | null; checked: boolean | null; bought: number }>): PlanSummary {
  const todo = items.filter((i) => !isPlanDone(i)).map((i) => ({ ...i, quantity: Math.max(0, i.quantity - i.bought) }));
  const { cents, unpriced } = planTotal(todo);
  return { left: todo.length, leftCents: unpriced === todo.length ? null : cents, unpriced };
}

/** Shops, meals and words for the whole trip: an expense called so does not say what was bought. */
const NOT_PRODUCTS = new Set(
  'groceries grocery courses supermarket supermarche food nourriture shopping snacks snack breakfast lunch dinner petit-dejeuner dejeuner diner market marche butcher boucherie bakery boulangerie migros coop denner aldi lidl volg spar manor globus carrefour leclerc auchan intermarche monoprix franprix picard tesco sainsburys rewe edeka kaufland selecta'.split(' '),
);

/** Whether an expense without items is named after the one thing it bought ("Chicken"), not a shop, a trip or several things. */
export function namesProduct(description: string): boolean {
  const words = productKey(description).split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 3 && description.length <= 60 && !/[,;&+/\d]/.test(description) && !words.some((w) => NOT_PRODUCTS.has(w) || w === 'and' || w === 'et');
}

/** 'YYYY-MM' moved by whole months. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
