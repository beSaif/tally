import type { Entry, EntryItem, EntrySource } from '@shared/api';
import { productKey } from '@shared/items';
import type { DayRange } from '@shared/dates';
import type { Env } from '../env';
import { type CategoryRef, findCategoryByName } from './categories';
import { occurredBounds } from './range';
import { cleanName } from '@shared/split';

export interface EntryRow {
  id: string;
  amount_cents: number;
  currency: string;
  home_cents: number | null;
  description: string;
  category_id: string | null;
  category_name: string | null;
  occurred_at: string;
  note: string | null;
  source: EntrySource;
  bill_id: string | null;
  fixed: number;
  split_with: string | null;
  owed_cents: number;
  settled_at: number | null;
  /** JSON array of the receipt's lines, in order ('[]' without any). */
  items: string;
  created_at: number;
  updated_at: number;
}

/**
 * The columns of an `Entry` (raw_input stays server-side). LEFT JOIN so uncategorised entries
 * survive; the user_id condition means a category name can only ever come from the owner's list.
 */
export const ENTRY_SELECT = `SELECT e.id, e.amount_cents, e.currency, e.home_cents, e.description, e.category_id, c.name AS category_name,
       e.occurred_at, e.note, e.source, e.bill_id, e.fixed, e.split_with, e.owed_cents, e.settled_at,
       (SELECT json_group_array(json_object('name', i.name, 'product', i.product, 'quantity', i.quantity, 'unit', i.unit, 'amount_cents', i.amount_cents, 'fresh', i.fresh, 'lasts_days', i.lasts_days) ORDER BY i.position)
          FROM entry_items i WHERE i.entry_id = e.id) AS items, e.created_at, e.updated_at
  FROM entries e LEFT JOIN categories c ON c.id = e.category_id AND c.user_id = e.user_id`;

/**
 * SQL value for entries.category_id, bound as (candidate id, user id). It yields NULL for another
 * user's id, and for a category deleted since we resolved the name, instead of an FK failure.
 */
export const OWN_CATEGORY_SQL = '(SELECT id FROM categories WHERE id = ? AND user_id = ?)';

export function entryFromRow(r: EntryRow): Entry {
  return {
    id: r.id,
    amount_cents: r.amount_cents,
    currency: r.currency,
    home_cents: r.home_cents,
    description: r.description,
    category_id: r.category_id,
    category_name: r.category_name,
    occurred_at: r.occurred_at,
    note: r.note,
    source: r.source,
    bill_id: r.bill_id,
    fixed: r.fixed === 1,
    split_with: r.split_with,
    owed_cents: r.owed_cents,
    settled_at: r.settled_at,
    items: (JSON.parse(r.items) as Array<Omit<EntryItem, 'fresh' | 'lasts_days'> & { fresh: number; lasts_days: number | null }>).map(({ lasts_days, ...i }) => ({
      ...i,
      fresh: i.fresh === 1,
      ...(lasts_days === null ? {} : { lasts_days }),
    })),
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

/**
 * Stores a receipt's lines under an entry of this user. Reading the entry in the same statement is
 * what enforces ownership, and stores nothing when the entry was not inserted (a retry). One JSON
 * parameter, so a long receipt stays far from D1's bound-parameter limit.
 */
export function insertItems(db: D1Database, userId: string, entryId: string, items: readonly EntryItem[], onlyIfNone = false): D1PreparedStatement {
  const rows = items.map((i) => ({ ...i, fresh: i.fresh ? 1 : 0, key: productKey(i.product) }));
  return db
    .prepare(
      `INSERT INTO entry_items (id, entry_id, position, name, product, product_key, quantity, unit, amount_cents, fresh, lasts_days)
       SELECT lower(hex(randomblob(16))), e.id, j.key, j.value ->> '$.name', j.value ->> '$.product', j.value ->> '$.key',
              j.value ->> '$.quantity', j.value ->> '$.unit', j.value ->> '$.amount_cents', j.value ->> '$.fresh', j.value ->> '$.lasts_days'
         FROM entries e, json_each(?) j
        WHERE e.id = ? AND e.user_id = ?${onlyIfNone ? ' AND NOT EXISTS (SELECT 1 FROM entry_items x WHERE x.entry_id = e.id)' : ''}`,
    )
    .bind(JSON.stringify(rows), entryId, userId);
}

export const deleteItems = (db: D1Database, userId: string, entryId: string): D1PreparedStatement =>
  db.prepare('DELETE FROM entry_items WHERE entry_id = (SELECT id FROM entries WHERE id = ? AND user_id = ?)').bind(entryId, userId);

export async function listEntries(env: Env, userId: string, range: DayRange, order: 'newest-first' | 'oldest-first'): Promise<Entry[]> {
  const dir = order === 'newest-first' ? 'DESC' : 'ASC';
  const [start, end] = occurredBounds(range);
  const { results } = await env.DB.prepare(
    `${ENTRY_SELECT}
      WHERE e.user_id = ? AND e.occurred_at >= ? AND e.occurred_at <= ?
      ORDER BY e.occurred_at ${dir}, e.created_at ${dir}`,
  )
    .bind(userId, start, end)
    .all<EntryRow>();
  return results.map(entryFromRow);
}

/**
 * The stored split of an entry write: a name (trimmed; empty is none) and what that person owes,
 * which is 0 without a name. `undefined` fields: the input says nothing about them (patch: keep).
 */
export function splitOf(input: { split_with?: string | null; owed_cents?: number }): { split_with?: string | null; owed_cents?: number } {
  if (input.split_with === undefined) return input.owed_cents === undefined ? {} : { owed_cents: input.owed_cents };
  const name = cleanName(input.split_with);
  return { split_with: name, owed_cents: name ? (input.owed_cents ?? 0) : 0 };
}

interface CategoryChoice {
  category_id?: string | null;
  category?: string | null;
}

/** True when resolving this input needs the user's category names. */
export const needsCategoryNames = (input: CategoryChoice): boolean => input.category_id === undefined && !!input.category;

/**
 * Which category an entry write asks for. An explicit `category_id` key (even null) wins over the
 * `category` name; names match case-insensitively, unknown names give null. `undefined` means the
 * input says nothing about the category (create: none; patch: keep). The id still goes through
 * OWN_CATEGORY_SQL, which is what enforces ownership.
 */
export function resolveCategoryId(input: CategoryChoice, categories: readonly CategoryRef[]): string | null | undefined {
  if (input.category_id !== undefined) return input.category_id;
  if (input.category === undefined) return undefined;
  if (!input.category) return null;
  return findCategoryByName(categories, input.category)?.id ?? null;
}
