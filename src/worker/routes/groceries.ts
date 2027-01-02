/**
 * Groceries: what receipts list, as products, the list of things to buy in a month, and what
 * groceries cost. Nothing here adds to spending: the plan is a list, and items belong to entries
 * already counted.
 */
import { Hono } from 'hono';
import type { GroceryPlan, GrocerySpend, Habit, ItemUnit, PlanItem, PlanSuggestion, Product } from '@shared/api';
import { DEFAULT_CATEGORIES } from '@shared/constants';
import { addMonths, namesProduct, productKey, suggestPlan, type Purchase } from '@shared/items';
import { habitSchema, planAddSchema, planPatchSchema, planQuerySchema, renameProductSchema } from '@shared/schemas';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { nowMs, uuid } from '../lib/db';
import { notFound, readJson, readQuery, validation } from '../lib/http';

export const groceriesRoutes = new Hono<AppEnv>();

/** How many months before the planned one say what is usual. */
const LOOK_BACK = 3;
/** How far back things that last long are looked for. */
const HISTORY = 12;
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

/** Receipt lines from one month to another (inclusive), oldest first, priced in the person's currency. */
async function receiptLines(db: D1Database, userId: string, from: string, to: string): Promise<Purchase[]> {
  const { results } = await db
    .prepare(
      `SELECT substr(e.occurred_at, 1, 7) AS month, substr(e.occurred_at, 1, 10) AS day, i.product, i.product_key, i.quantity, i.unit, i.fresh, i.lasts_days,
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

/**
 * Grocery expenses without items that are named after what they bought ("Chicken" at the butcher's):
 * one of it each. A name that receipts with items carry too is a shop's or a trip's, not a product's.
 */
async function namedPurchases(db: D1Database, userId: string, categoryId: string, from: string, to: string): Promise<Purchase[]> {
  const { results } = await db
    .prepare(
      `SELECT substr(e.occurred_at, 1, 10) AS day, e.description, COALESCE(e.home_cents, e.amount_cents) AS price_cents
         FROM entries e
        WHERE e.user_id = ?1 AND e.category_id = ?2 AND e.occurred_at >= ?3 AND e.occurred_at < ?4
          AND NOT EXISTS (SELECT 1 FROM entry_items i WHERE i.entry_id = e.id)
          AND NOT EXISTS (SELECT 1 FROM entries o JOIN entry_items i ON i.entry_id = o.id WHERE o.user_id = ?1 AND lower(o.description) = lower(e.description))
        ORDER BY e.occurred_at, e.created_at`,
    )
    .bind(userId, categoryId, `${from}-01T00:00`, `${addMonths(to, 1)}-01T00:00`)
    .all<{ day: string; description: string; price_cents: number }>();
  return results
    .filter((r) => namesProduct(r.description))
    .map((r) => ({ month: r.day.slice(0, 7), day: r.day, product: r.description.trim(), product_key: productKey(r.description), quantity: 1, unit: 'pcs', fresh: false, lasts_days: null, price_cents: r.price_cents }));
}

/** Everything bought, from receipts and from expenses named after one thing, oldest first. */
async function purchases(db: D1Database, userId: string, categoryId: string | null, from: string, to: string): Promise<Purchase[]> {
  const [lines, named] = await Promise.all([receiptLines(db, userId, from, to), categoryId ? namedPurchases(db, userId, categoryId, from, to) : []]);
  return [...lines, ...named].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/**
 * The groceries category: the one named so when Tally made it; renamed, the one most receipts
 * with items are filed under.
 */
async function groceryCategory(db: D1Database, userId: string): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT id FROM (
         SELECT c.id, c.position, lower(c.name) IN (?2, ?3) AS named,
                (SELECT COUNT(*) FROM entries e WHERE e.user_id = ?1 AND e.category_id = c.id AND EXISTS (SELECT 1 FROM entry_items i WHERE i.entry_id = e.id)) AS receipts
           FROM categories c WHERE c.user_id = ?1)
        WHERE named OR receipts > 0 ORDER BY named DESC, receipts DESC, position LIMIT 1`,
    )
    .bind(userId, DEFAULT_CATEGORIES.en[0]!.toLowerCase(), DEFAULT_CATEGORIES.fr[0]!.toLowerCase())
    .first<{ id: string }>();
  return row?.id ?? null;
}

/** What groceries cost in a month, and usually. */
async function grocerySpend(db: D1Database, userId: string, categoryId: string, month: string, now: string): Promise<GrocerySpend> {
  const { results } = await db
    .prepare(
      `SELECT substr(occurred_at, 1, 7) AS month, SUM(COALESCE(home_cents, amount_cents)) AS cents FROM entries
        WHERE user_id = ? AND category_id = ? AND occurred_at >= ? AND occurred_at < ? GROUP BY 1`,
    )
    .bind(userId, categoryId, `${addMonths(month, -LOOK_BACK)}-01T00:00`, `${addMonths(month, 1)}-01T00:00`)
    .all<{ month: string; cents: number }>();
  // A month still running would make the usual one look cheaper than it is.
  const before = results.filter((r) => r.month < month && r.month < now && r.cents > 0);
  return {
    cents: results.find((r) => r.month === month)?.cents ?? 0,
    usual_cents: before.length ? Math.round(before.reduce((n, r) => n + r.cents, 0) / before.length) : null,
    last_cents: before.find((r) => r.month === addMonths(month, -1))?.cents ?? null,
  };
}

const planRows = (db: D1Database, userId: string, month: string) =>
  db.prepare('SELECT * FROM plan_items WHERE user_id = ? AND month = ? ORDER BY created_at, product_key').bind(userId, month);

/**
 * Puts the "every month" products on a month's list, each once: what is taken off by hand stays
 * off. As much as usual; for something without receipts, as on the last list that had it.
 */
async function seedMonthly(db: D1Database, userId: string, month: string, due: ReadonlyArray<{ product_key: string; product: string }>, usual: readonly PlanSuggestion[]): Promise<void> {
  const byKey = new Map(usual.map((u) => [productKey(u.product), u]));
  const now = nowMs();
  await db.batch(
    due.flatMap((h, n) => {
      const u = byKey.get(h.product_key);
      const absent = `NOT EXISTS (SELECT 1 FROM plan_seeded WHERE user_id = ?2 AND month = ?3 AND product_key = ?5)
          AND NOT EXISTS (SELECT 1 FROM plan_items WHERE user_id = ?2 AND month = ?3 AND product_key = ?5)`;
      const columns = 'INSERT INTO plan_items (id, user_id, month, product, product_key, quantity, unit, price_cents, fresh, checked, created_at)';
      return [
        u
          ? db.prepare(`${columns} SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, NULL, ?10 WHERE ${absent}`).bind(uuid(), userId, month, u.product, h.product_key, u.quantity, u.unit, u.price_cents, u.fresh ? 1 : 0, now + n)
          : db
              .prepare(
                `${columns} SELECT ?1, ?2, ?3, ?4, ?5, COALESCE(l.quantity, 1), COALESCE(l.unit, 'pcs'), l.price_cents, COALESCE(l.fresh, 0), NULL, ?6
                   FROM (SELECT 1) LEFT JOIN (SELECT * FROM plan_items WHERE user_id = ?2 AND product_key = ?5 ORDER BY month DESC LIMIT 1) l
                  WHERE ${absent}`,
              )
              .bind(uuid(), userId, month, h.product, h.product_key, now + n),
        db.prepare('INSERT OR IGNORE INTO plan_seeded (user_id, month, product_key) VALUES (?, ?, ?)').bind(userId, month, h.product_key),
      ];
    }),
  );
}

groceriesRoutes.get('/plan', requireUser, async (c) => {
  const { month, today } = readQuery(c, planQuerySchema);
  const db = c.env.DB;
  const userId = c.var.user.id;
  const now = today.slice(0, 7);
  const categoryId = await groceryCategory(db, userId);
  const [all, listRes, { results: chosen }, spend] = await Promise.all([
    purchases(db, userId, categoryId, addMonths(month, -HISTORY), month),
    planRows(db, userId, month).all<PlanRow>(),
    db
      .prepare('SELECT h.product_key, h.product, h.habit, EXISTS (SELECT 1 FROM plan_seeded s WHERE s.user_id = h.user_id AND s.month = ? AND s.product_key = h.product_key) AS seeded FROM product_habits h WHERE h.user_id = ? ORDER BY h.product_key')
      .bind(month, userId)
      .all<{ product_key: string; product: string; habit: Habit; seeded: number }>(),
    categoryId ? grocerySpend(db, userId, categoryId, month, now) : null,
  ]);
  let rows = listRes.results;
  const habits = new Map(chosen.map((h) => [h.product_key, h.habit]));
  const before = all.filter((p) => p.month < month);
  const near = [...new Set(before.map((p) => p.month))].filter((m) => m >= addMonths(month, -LOOK_BACK));
  // A month still running would make everything look rarer than it is: only used when it is all there is.
  const finished = near.filter((m) => m < now);
  const basis = finished.length ? finished : near;
  const { usual, sometimes } = suggestPlan(before, basis, month, habits);

  // This month and the next, which may be planned ahead; a past list is history.
  const due = month >= now && month <= addMonths(now, 1) ? chosen.filter((h) => h.habit === 'monthly' && !h.seeded) : [];
  if (due.length) {
    await seedMonthly(db, userId, month, due, usual);
    rows = (await planRows(db, userId, month).all<PlanRow>()).results;
  }

  const bought = new Map<string, number>();
  const got = new Set<string>();
  for (const p of all) {
    if (p.month !== month || (p.price_cents ?? 0) < 0) continue;
    const key = `${p.product_key}|${p.unit}`;
    bought.set(key, (bought.get(key) ?? 0) + p.quantity);
    got.add(p.product_key);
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
    habit: habits.get(r.product_key) ?? null,
  }));
  const listed = new Set(rows.map((r) => r.product_key));
  const unlisted = (s: PlanSuggestion) => !listed.has(productKey(s.product));
  const body: GroceryPlan = { month, items, suggestions: usual.filter(unlisted), sometimes: sometimes.filter((s) => unlisted(s) && !got.has(productKey(s.product))), based_on: basis, spend };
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
    `SELECT i.product, i.product_key, i.name, MAX(e.occurred_at) AS at, h.habit FROM entries e JOIN entry_items i ON i.entry_id = e.id
       LEFT JOIN product_habits h ON h.user_id = e.user_id AND h.product_key = i.product_key
      WHERE e.user_id = ? AND COALESCE(i.amount_cents, 0) >= 0 GROUP BY i.product_key, i.name ORDER BY at DESC LIMIT 2000`,
  )
    .bind(c.var.user.id)
    .all<{ product: string; product_key: string; name: string; habit: Habit | null }>();
  const byKey = new Map<string, Product>();
  for (const r of results) {
    const p = byKey.get(r.product_key) ?? { product: r.product, names: [], habit: r.habit };
    p.names.push(r.name);
    byKey.set(r.product_key, p);
  }
  return c.json({ products: [...byKey.values()].sort((a, b) => a.product.localeCompare(b.product)) });
});

/** How often a product belongs on the list; null leaves it to Tally again. */
groceriesRoutes.put('/products/habit', requireUser, async (c) => {
  const { product, habit } = await readJson(c, habitSchema);
  const db = c.env.DB;
  const userId = c.var.user.id;
  const key = productKey(product);
  await db.batch([
    habit === null
      ? db.prepare('DELETE FROM product_habits WHERE user_id = ? AND product_key = ?').bind(userId, key)
      : db.prepare('INSERT INTO product_habits (user_id, product_key, product, habit) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, product_key) DO UPDATE SET product = excluded.product, habit = excluded.habit').bind(userId, key, product, habit),
    // Chosen anew, "every month" starts with the list as it is now.
    db.prepare('DELETE FROM plan_seeded WHERE user_id = ? AND product_key = ?').bind(userId, key),
  ]);
  return c.body(null, 204);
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
  // What was chosen for the name that stays wins.
  if (a !== b) writes.push(db.prepare('DELETE FROM product_habits WHERE user_id = ?1 AND product_key = ?2 AND EXISTS (SELECT 1 FROM product_habits o WHERE o.user_id = ?1 AND o.product_key = ?3)').bind(userId, a, b));
  writes.push(
    db.prepare('UPDATE product_habits SET product = ?, product_key = ? WHERE user_id = ? AND product_key IN (?, ?)').bind(to, b, userId, a, b),
    db.prepare('UPDATE OR REPLACE plan_seeded SET product_key = ? WHERE user_id = ? AND product_key = ?').bind(b, userId, a),
  );
  const [items] = await db.batch(writes);
  return c.json({ renamed: items?.meta.changes ?? 0 });
});
