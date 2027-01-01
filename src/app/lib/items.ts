/**
 * Receipt items in the app: the editable rows of the confirm and
 * edit sheets, and the products this account already knows (so one product keeps one name).
 */
import { effect, signal } from '@preact/signals';
import type { EntryItem, ItemUnit, Product } from '@shared/api';
import { formatQuantity, parseLinePrice, productKey } from '@shared/items';
import { formatAmount } from '@shared/money';
import { t, type TKey } from '../i18n';
import { api } from './api';
import { user } from './store';

// ---------------------------------------------------------------- known products

export const products = signal<Product[]>([]);
let loading: Promise<void> | null = null;
let lastUser: string | null | undefined;
effect(() => {
  const id = user.value?.id ?? null;
  if (id === lastUser) return;
  lastUser = id;
  products.value = [];
  loading = null;
});

/** Loads once; `again` after something changed. Offline it stays as it was: names are a help, not a need. */
export function loadProducts(again = false): Promise<void> {
  if (again) loading = null;
  loading ??= api
    .products({ quietOffline: true })
    .then((r) => {
      products.value = r.products;
    })
    .catch(() => {
      loading = null;
    });
  return loading;
}

/** The same, but a slow connection never holds a capture up. */
export const productsSoon = (): Promise<void> => Promise.race([loadProducts(), new Promise<void>((r) => setTimeout(r, 1500))]);

/** A line printed like one seen before is that product, whatever the AI called it this time. */
export function withKnownProducts(items: readonly EntryItem[], known: readonly Product[] = products.value): EntryItem[] {
  const byName = new Map<string, string>();
  const byKey = new Map<string, string>();
  for (const p of known) {
    byKey.set(productKey(p.product), p.product);
    for (const n of p.names) byName.set(productKey(n), p.product);
  }
  return items.map((i) => ({ ...i, product: byName.get(productKey(i.name)) ?? byKey.get(productKey(i.product)) ?? i.product }));
}

// ---------------------------------------------------------------- editable rows

export interface ItemDraft {
  key: string;
  name: string;
  product: string;
  quantity: string;
  unit: ItemUnit;
  price: string;
  fresh: boolean;
  lasts_days?: number;
}

let seq = 0;
export const emptyItem = (): ItemDraft => ({ key: `i${++seq}`, name: '', product: '', quantity: '1', unit: 'pcs', price: '', fresh: false });

export const itemDrafts = (items: readonly EntryItem[] | undefined): ItemDraft[] =>
  (items ?? []).map((i) => ({
    key: `i${++seq}`,
    name: i.name,
    product: i.product,
    quantity: formatQuantity(i.quantity),
    unit: i.unit,
    price: i.amount_cents === null ? '' : formatAmount(i.amount_cents).replace(/\s/g, ''),
    fresh: i.fresh,
    lasts_days: i.lasts_days,
  }));

export function parseQuantity(text: string): number | null {
  const n = Number(text.trim().replace(',', '.'));
  return text.trim() && Number.isFinite(n) && n > 0 && n <= 9999 ? n : null;
}

/** Rows → items; rows nobody named are left out. */
export const itemsOf = (rows: readonly ItemDraft[]): EntryItem[] =>
  rows
    .filter((r) => r.product.trim())
    .map((r) => ({
      name: r.name.trim() || r.product.trim(),
      product: r.product.trim(),
      quantity: parseQuantity(r.quantity) ?? 1,
      unit: r.unit,
      amount_cents: parseLinePrice(r.price),
      fresh: r.fresh,
      lasts_days: r.lasts_days,
    }));

export function itemsProblem(rows: readonly ItemDraft[]): TKey | null {
  for (const r of rows) {
    if (!r.product.trim()) continue;
    if (parseQuantity(r.quantity) === null) return 'items.badQuantity';
    if (r.price.trim() && parseLinePrice(r.price) === null) return 'items.badPrice';
  }
  return null;
}

export const sameItems = (a: readonly EntryItem[], b: readonly EntryItem[]): boolean => JSON.stringify(a.map(flat)) === JSON.stringify(b.map(flat));
const flat = (i: EntryItem) => [i.name, i.product, i.quantity, i.unit, i.amount_cents, i.fresh];

/** "2 ×", "1.2 kg": how much of it; nothing for a single piece. */
export function quantityLabel(quantity: number, unit: ItemUnit): string {
  return unit === 'pcs' ? (quantity === 1 ? '' : `${formatQuantity(quantity)} ×`) : `${formatQuantity(quantity)} ${t(unit === 'kg' ? 'items.kg' : 'items.l')}`;
}
