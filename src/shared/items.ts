/**
 * Receipt items and the monthly grocery plan: pure helpers used by the Worker and the app.
 * Items never change what an entry counts for; they say what it was made of.
 */
import type { EntryItem, ItemUnit, PlanSuggestion } from './api';
import { parseAmount } from './money';
import type { RawItem } from './schemas';
import { nameKey } from './split';

export const ITEM_UNITS: readonly ItemUnit[] = ['pcs', 'kg', 'l'];
export const MAX_ITEMS = 200;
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
}

/** Whole packs; kilos and litres to a tenth. Never nothing. */
function roundUsual(q: number, unit: ItemUnit): number {
  return unit === 'pcs' ? Math.max(1, Math.round(q)) : Math.max(0.1, round(q, 1));
}

/**
 * What the person usually buys in a month: each product's quantity averaged over the months that
 * have receipts at all, at the last price paid. With two months or more, something bought in only
 * one of them and only once is a one-off and left out. `purchases` are oldest first.
 */
export function suggestPlan(purchases: readonly Purchase[]): PlanSuggestion[] {
  const months = new Set(purchases.map((p) => p.month)).size;
  if (!months) return [];
  const groups = new Map<string, { last: Purchase; quantity: number; days: Set<string>; price: number | null; fresh: boolean }>();
  for (const p of purchases) {
    // A discount is not a product.
    if (p.price_cents !== null && p.price_cents < 0) continue;
    const key = `${p.product_key}|${p.unit}`;
    const g = groups.get(key) ?? { last: p, quantity: 0, days: new Set<string>(), price: null, fresh: false };
    g.last = p;
    g.quantity += p.quantity;
    g.days.add(p.day);
    g.fresh = p.fresh;
    if (p.price_cents !== null) g.price = Math.round(p.price_cents / p.quantity);
    groups.set(key, g);
  }
  return [...groups.values()]
    .filter((g) => months < 2 || g.days.size > 1)
    .map((g) => ({
      product: g.last.product,
      quantity: roundUsual(g.quantity / months, g.last.unit),
      unit: g.last.unit,
      price_cents: g.price,
      fresh: g.fresh,
      times: g.days.size,
    }))
    .sort((a, b) => b.times - a.times || a.product.localeCompare(b.product));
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
  done: number;
  left: number;
  /** What is still to buy should cost (less what is already bought of it); null when none of it has a price. */
  leftCents: number | null;
  /** The whole list, bought or not; null when nothing on it has a price. */
  allCents: number | null;
  /** Things on the whole list without a price: in neither amount. */
  unpriced: number;
}

/** A list at a glance. An unknown cost is null, never zero. */
export function planSummary(items: ReadonlyArray<{ quantity: number; price_cents: number | null; checked: boolean | null; bought: number }>): PlanSummary {
  const todo = items.filter((i) => !isPlanDone(i)).map((i) => ({ ...i, quantity: Math.max(0, i.quantity - i.bought) }));
  const left = planTotal(todo);
  const all = planTotal(items);
  return {
    done: items.length - todo.length,
    left: todo.length,
    leftCents: left.unpriced === todo.length ? null : left.cents,
    allCents: all.unpriced === items.length ? null : all.cents,
    unpriced: all.unpriced,
  };
}

/** 'YYYY-MM' moved by whole months. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
