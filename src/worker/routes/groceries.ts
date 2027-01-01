/**
 * Groceries: what receipts list, as products, and the list of things to buy in a month. Nothing
 * here touches spending: the plan is a list, and items belong to entries already counted.
 */
import { Hono } from 'hono';
import type { ConvertibleEntries, GroceryPlan, ItemUnit, PlanItem, Product } from '@shared/api';
import { DEFAULT_CATEGORIES } from '@shared/constants';
import { addMonths, productKey, suggestPlan, type Purchase } from '@shared/items';
import { convertSchema, idsSchema, planAddSchema, planPatchSchema, planQuerySchema, renameProductSchema } from '@shared/schemas';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { nowMs, uuid } from '../lib/db';
import { ENTRY_SELECT, type EntryRow, entryFromRow, insertItems } from '../lib/entries';
import { notFound, readJson, readQuery, validation } from '../lib/http';

export const groceriesRoutes = new Hono<AppEnv>();

/** How many months before the planned one say what is usual. */
const LOOK_BACK = 3;
/** Old receipts offered for converting in one go. */
const CONVERT_LIMIT = 200;
const MAX_PLAN_ITEMS = 300;

interface PlanRow {
  id: string;
  product: string;
  product_key: string;
  quantity: number;
  unit: ItemUnit;
  price_cents: number | null;
  fresh: number;
  checked: number | null;
}

/** Lines bought from one month to another (inclusive), oldest first, priced in the person's currency. */
async function purchases(db: D1Database, userId: string, from: string, to: string): Promise<Purchase[]> {
  const { results } = await db
    .prepare(
      `SELECT substr(e.occurred_at, 1, 7) AS month, substr(e.occurred_at, 1, 10) AS day, i.product, i.product_key, i.quantity, i.unit, i.fresh,
              CASE WHEN e.home_cents IS NOT NULL AND e.amount_cents > 0 THEN CAST(ROUND(1.0 * i.amount_cents * e.home_cents / e.amount_cents) AS INTEGER)
                   ELSE i.amount_cents END AS price_cents
         FROM entries e JOIN entry_items i ON i.entry_id = e.id
        WHERE e.user_id = ? AND e.occurred_at >= ? AND e.occurred_at < ?
        ORDER BY e.occurred_at, e.created_at, i.position`,
    )
    .bind(userId, `${from}-01T00:00`, `${addMonths(to, 1)}-01T00:00`)
    .all<Omit<Purchase, 'fresh'> & { fresh: number }>();
  return results.map((r) => ({ ...r, fresh: r.fresh === 1 }));
}

groceriesRoutes.get('/plan', requireUser, async (c) => {
  const { month, today } = readQuery(c, planQuerySchema);
  const db = c.env.DB;
  const userId = c.var.user.id;
  const [all, { results: rows }] = await Promise.all([
    purchases(db, userId, addMonths(month, -LOOK_BACK), month),
    db.prepare('SELECT * FROM plan_items WHERE user_id = ? AND month = ? ORDER BY created_at, product_key').bind(userId, month).all<PlanRow>(),
  ]);
  const before = all.filter((p) => p.month < month);
  // A month still running would make everything look rarer than it is: only used when it is all there is.
  const finished = before.filter((p) => p.month < today.slice(0, 7));
  const basis = finished.length ? finished : before;
  const bought = new Map<string, number>();
  for (const p of all) {
    if (p.month !== month || (p.price_cents ?? 0) < 0) continue;
    const key = `${p.product_key}|${p.unit}`;
    bought.set(key, (bought.get(key) ?? 0) + p.quantity);
  }
  const items: PlanItem[] = rows.map((r) => ({
    id: r.id,
    product: r.product,
    quantity: r.quantity,
    unit: r.unit,
    price_cents: r.price_cents,
    fresh: r.fresh === 1,
    checked: r.checked === null ? null : r.checked === 1,
    bought: Number((bought.get(`${r.product_key}|${r.unit}`) ?? 0).toFixed(3)),
  }));
  const listed = new Set(rows.map((r) => r.product_key));
  const body: GroceryPlan = {
    month,
    items,
    suggestions: suggestPlan(basis).filter((s) => !listed.has(productKey(s.product))),
    based_on: [...new Set(basis.map((p) => p.month))],
  };
  return c.json(body);
});

/** Adds to a month's list. A product already on it (in the same unit) takes the new values. */
groceriesRoutes.post('/plan', requireUser, async (c) => {
  const { month, items } = await readJson(c, planAddSchema);
  const userId = c.var.user.id;
  const db = c.env.DB;
  const count = await db.prepare('SELECT COUNT(*) AS n FROM plan_items WHERE user_id = ? AND month = ?').bind(userId, month).first<{ n: number }>();
  if ((count?.n ?? 0) + items.length > MAX_PLAN_ITEMS) throw validation(`At most ${MAX_PLAN_ITEMS} things on one list`);
  const now = nowMs();
  await db.batch(
    items.map((i, n) =>
      db
        .prepare(
          `INSERT INTO plan_items (id, user_id, month, product, product_key, quantity, unit, price_cents, fresh, checked, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (user_id, month, product_key, unit) DO UPDATE SET
             product = excluded.product, quantity = excluded.quantity, price_cents = excluded.price_cents, fresh = excluded.fresh, checked = excluded.checked`,
        )
        // Listed in the order given.
        .bind(uuid(), userId, month, i.product, productKey(i.product), i.quantity, i.unit, i.price_cents ?? null, i.fresh ? 1 : 0, i.checked == null ? null : i.checked ? 1 : 0, now + n),
    ),
  );
  return c.json({ added: items.length }, 201);
});

groceriesRoutes.patch('/plan/:id', requireUser, async (c) => {
  const patch = await readJson(c, planPatchSchema);
  const userId = c.var.user.id;
  const id = c.req.param('id');
  const db = c.env.DB;
  const before = await db.prepare('SELECT * FROM plan_items WHERE id = ? AND user_id = ?').bind(id, userId).first<PlanRow & { month: string }>();
  if (!before) throw notFound('Not on the list');
  const product = patch.product ?? before.product;
  const unit = patch.unit ?? before.unit;
  const key = productKey(product);
  const clash = await db
    .prepare('SELECT 1 FROM plan_items WHERE user_id = ? AND month = ? AND product_key = ? AND unit = ? AND id <> ?')
    .bind(userId, before.month, key, unit, id)
    .first();
  if (clash) throw validation('product: already on the list');
  await db
    .prepare('UPDATE plan_items SET product = ?, product_key = ?, quantity = ?, unit = ?, price_cents = ?, fresh = ?, checked = ? WHERE id = ? AND user_id = ?')
    .bind(
      product,
      key,
      patch.quantity ?? before.quantity,
      unit,
      patch.price_cents === undefined ? before.price_cents : patch.price_cents,
      patch.fresh === undefined ? before.fresh : patch.fresh ? 1 : 0,
      patch.checked === undefined ? before.checked : patch.checked === null ? null : patch.checked ? 1 : 0,
      id,
      userId,
    )
    .run();
  return c.body(null, 204);
});

groceriesRoutes.delete('/plan/:id', requireUser, async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM plan_items WHERE id = ? AND user_id = ?').bind(c.req.param('id'), c.var.user.id).run();
  if (!res.meta.changes) throw notFound('Not on the list');
  return c.body(null, 204);
});

groceriesRoutes.get('/products', requireUser, async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT i.product, i.product_key, i.name, MAX(e.occurred_at) AS at FROM entries e JOIN entry_items i ON i.entry_id = e.id
      WHERE e.user_id = ? AND COALESCE(i.amount_cents, 0) >= 0 GROUP BY i.product_key, i.name ORDER BY at DESC LIMIT 2000`,
  )
    .bind(c.var.user.id)
    .all<{ product: string; product_key: string; name: string }>();
  const byKey = new Map<string, Product>();
  for (const r of results) {
    const p = byKey.get(r.product_key) ?? { product: r.product, names: [] };
    p.names.push(r.name);
    byKey.set(r.product_key, p);
  }
  return c.json({ products: [...byKey.values()].sort((a, b) => a.product.localeCompare(b.product)) });
});

/** One name for a product everywhere: on past receipts and on the lists. Two products given one name become one. */
groceriesRoutes.post('/products/rename', requireUser, async (c) => {
  const { from, to } = await readJson(c, renameProductSchema);
  const userId = c.var.user.id;
  const db = c.env.DB;
  const a = productKey(from);
  const b = productKey(to);
  const writes = [
    db.prepare('UPDATE entry_items SET product = ?, product_key = ? WHERE product_key = ? AND entry_id IN (SELECT id FROM entries WHERE user_id = ?)').bind(to, b, a, userId),
  ];
  if (a !== b) {
    writes.push(
      // Lists that hold both: the quantities add up on the one that stays.
      db
        .prepare(
          `UPDATE plan_items SET quantity = quantity + (SELECT o.quantity FROM plan_items o WHERE o.user_id = plan_items.user_id AND o.month = plan_items.month AND o.unit = plan_items.unit AND o.product_key = ?1)
            WHERE user_id = ?2 AND product_key = ?3
              AND EXISTS (SELECT 1 FROM plan_items o WHERE o.user_id = plan_items.user_id AND o.month = plan_items.month AND o.unit = plan_items.unit AND o.product_key = ?1)`,
        )
        .bind(a, userId, b),
      db
        .prepare(
          `DELETE FROM plan_items WHERE user_id = ?1 AND product_key = ?2
              AND EXISTS (SELECT 1 FROM plan_items o WHERE o.user_id = plan_items.user_id AND o.month = plan_items.month AND o.unit = plan_items.unit AND o.product_key = ?3)`,
        )
        .bind(userId, a, b),
    );
  }
  writes.push(db.prepare('UPDATE plan_items SET product = ?, product_key = ? WHERE user_id = ? AND product_key IN (?, ?)').bind(to, b, userId, a, b));
  const [items] = await db.batch(writes);
  return c.json({ renamed: items?.meta.changes ?? 0 });
});

const GROCERY_NAMES = [DEFAULT_CATEGORIES.en[0], DEFAULT_CATEGORIES.fr[0]];
/** A receipt photo, or groceries with a list in the note, whose items were never stored. */
const CONVERTIBLE = `e.user_id = ? AND e.items_skipped = 0 AND e.note IS NOT NULL AND trim(e.note) <> ''
  AND (e.source = 'photo' OR (c.name COLLATE NOCASE IN (?, ?) AND e.note LIKE '%,%'))
  AND NOT EXISTS (SELECT 1 FROM entry_items i WHERE i.entry_id = e.id)`;

groceriesRoutes.get('/convertible', requireUser, async (c) => {
  const binds = [c.var.user.id, ...GROCERY_NAMES];
  const [rows, total] = await c.env.DB.batch<unknown>([
    c.env.DB.prepare(`${ENTRY_SELECT} WHERE ${CONVERTIBLE} ORDER BY e.occurred_at DESC LIMIT ?`).bind(...binds, CONVERT_LIMIT),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM entries e LEFT JOIN categories c ON c.id = e.category_id AND c.user_id = e.user_id WHERE ${CONVERTIBLE}`).bind(...binds),
  ]);
  const body: ConvertibleEntries = { entries: ((rows?.results ?? []) as EntryRow[]).map(entryFromRow), count: ((total?.results[0] ?? { n: 0 }) as { n: number }).n };
  return c.json(body);
});

/** Stores items read from old notes. The note stays as it is; an entry that has items by now keeps them. */
groceriesRoutes.post('/convert', requireUser, async (c) => {
  const { changes } = await readJson(c, convertSchema);
  const userId = c.var.user.id;
  const db = c.env.DB;
  const ids = JSON.stringify(changes.map((x) => x.id));
  const results = await db.batch<EntryRow>([
    ...changes.map((x) => insertItems(db, userId, x.id, x.items, true)),
    db.prepare('UPDATE entries SET updated_at = MAX(?, updated_at + 1) WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))').bind(nowMs(), userId, ids),
    db.prepare(`${ENTRY_SELECT} WHERE e.user_id = ? AND e.id IN (SELECT value FROM json_each(?))`).bind(userId, ids),
  ]);
  return c.json({ entries: (results[results.length - 1]?.results ?? []).map(entryFromRow) });
});

groceriesRoutes.post('/convertible/skip', requireUser, async (c) => {
  const { ids } = await readJson(c, idsSchema);
  const res = await c.env.DB.prepare('UPDATE entries SET items_skipped = 1 WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))')
    .bind(c.var.user.id, JSON.stringify(ids))
    .run();
  return c.json({ skipped: res.meta.changes ?? 0 });
});
