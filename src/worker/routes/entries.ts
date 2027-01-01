import { Hono } from 'hono';
import type { EntriesBulkResult, Entry, EntrySearchResult } from '@shared/api';
import { DEFAULT_CURRENCY } from '@shared/constants';
import { daysBetween } from '@shared/dates';
import { entriesBulkSchema, entriesCreateSchema, entryPatchSchema, entrySearchQuerySchema } from '@shared/schemas';
import type { AppEnv } from '../env';
import { notFound, readJson, readQuery } from '../lib/http';
import { searchEntries } from '../lib/search';
import { nowMs, uuid } from '../lib/db';
import { requireUser } from '../lib/auth';
import { loadCategoryRefs } from '../lib/categories';
import { deleteItems, ENTRY_SELECT, type EntryRow, entryFromRow, insertItems, listEntries, needsCategoryNames, OWN_CATEGORY_SQL, resolveCategoryId, splitOf } from '../lib/entries';
import { MAX_RANGE_DAYS, readRange } from '../lib/range';
import { queueAlertsFor, queueBudgetAlerts } from '../lib/alerts';
import { advanceBill, type PaymentRow, unpayTarget } from '../lib/bills';
import { ensureRates, fillHomeCents, foreignDays, settleHomeCents } from '../lib/fx';

const INSERT_ENTRY = `INSERT INTO entries
  (id, user_id, amount_cents, currency, description, category_id, occurred_at, note, source, raw_input, fixed, client_id, split_with, owed_cents, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ${OWN_CATEGORY_SQL}, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (user_id, client_id) DO NOTHING`;

export const entriesRoutes = new Hono<AppEnv>();

entriesRoutes.get('/', requireUser, async (c) => {
  const range = readRange(c);
  await fillHomeCents(c.env, c.var.user.id, range);
  return c.json({ entries: await listEntries(c.env, c.var.user.id, range, 'newest-first') });
});

entriesRoutes.post('/', requireUser, async (c) => {
  const { entries: input } = await readJson(c, entriesCreateSchema);
  const userId = c.var.user.id;
  const db = c.env.DB;
  const [categories, settings] = await Promise.all([
    input.some(needsCategoryNames) ? loadCategoryRefs(c.env, userId) : Promise.resolve([]),
    db.prepare('SELECT currency FROM settings WHERE user_id = ?').bind(userId).first<{ currency: string }>(),
  ]);
  const currency = settings?.currency ?? DEFAULT_CURRENCY;
  await ensureRates(c.env, foreignDays(currency, input.map((e) => ({ currency: e.currency ?? currency, day: e.occurred_at.slice(0, 10) }))));
  const now = nowMs();
  const ids = input.map(() => uuid());
  const inserts = input.map((e, i) => {
    // A new entry without a name is not shared, whatever owed_cents says.
    const split = splitOf({ split_with: e.split_with ?? null, owed_cents: e.owed_cents });
    return db
      .prepare(INSERT_ENTRY)
      .bind(
        ids[i],
        userId,
        e.amount_cents,
        e.currency ?? currency,
        e.description,
        resolveCategoryId(e, categories) ?? null,
        userId,
        e.occurred_at,
        e.note || null,
        e.source,
        e.raw_input ?? null,
        e.fixed ? 1 : 0,
        e.client_id ?? null,
        split.split_with ?? null,
        split.owed_cents ?? 0,
        now,
        now,
      );
  });
  // After every entry is in: a line needs its entry.
  input.forEach((e, i) => {
    if (e.items?.length) inserts.push(insertItems(db, userId, ids[i] as string, e.items));
  });
  const idList = ids.map(() => '?').join(', ');
  // An entry whose client_id is already stored (a retry) was not inserted again: it answers with
  // the one saved the first time, so the device can replace its pending copy either way.
  const clientIds = [...new Set(input.flatMap((e) => (e.client_id ? [e.client_id] : [])))];
  const clientList = clientIds.map(() => '?').join(', ');
  // Reading back in the same transaction returns exactly what was stored (category names included).
  const readBack = db
    .prepare(`${ENTRY_SELECT} WHERE e.user_id = ? AND (e.id IN (${idList})${clientIds.length ? ` OR e.client_id IN (${clientList})` : ''})`)
    .bind(userId, ...ids, ...clientIds);
  const known = clientIds.length ? [db.prepare(`SELECT id, client_id FROM entries WHERE user_id = ? AND client_id IN (${clientList})`).bind(userId, ...clientIds)] : [];
  const results = await db.batch([...inserts, settleHomeCents(db, userId, `id IN (${idList})`, ...ids), readBack, ...known]);
  const rows = (results[inserts.length + 1]?.results ?? []) as EntryRow[];
  const knownRows = (clientIds.length ? (results[inserts.length + 2]?.results ?? []) : []) as Array<{ id: string; client_id: string }>;
  const byClient = new Map(knownRows.map((r) => [r.client_id, r.id]));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const entries: Entry[] = input.flatMap((e, i) => {
    const row = byId.get((e.client_id && byClient.get(e.client_id)) || (ids[i] as string));
    return row ? [entryFromRow(row)] : [];
  });

  queueAlertsFor(c, input.map((e) => e.occurred_at));
  return c.json({ entries }, 201);
});

entriesRoutes.patch('/:id', requireUser, async (c) => {
  const id = c.req.param('id');
  const patch = await readJson(c, entryPatchSchema);
  const userId = c.var.user.id;
  const db = c.env.DB;

  const sets: string[] = [];
  const values: Array<string | number | null> = [];
  const set = (sql: string, ...v: Array<string | number | null>) => {
    sets.push(sql);
    values.push(...v);
  };
  if (patch.amount_cents !== undefined) set('amount_cents = ?', patch.amount_cents);
  if (patch.currency !== undefined) set('currency = ?', patch.currency);
  if (patch.description !== undefined) set('description = ?', patch.description);
  if (patch.occurred_at !== undefined) set('occurred_at = ?', patch.occurred_at);
  if (patch.note !== undefined) set('note = ?', patch.note || null);
  if (patch.source !== undefined) set('source = ?', patch.source);
  if (patch.raw_input !== undefined) set('raw_input = ?', patch.raw_input);
  if (patch.fixed !== undefined) set('fixed = ?', patch.fixed ? 1 : 0);
  const split = splitOf(patch);
  if (split.split_with !== undefined) set('split_with = ?', split.split_with);
  if (split.split_with !== undefined) set('owed_cents = ?', split.owed_cents ?? 0);
  // Owed alone only means something on an entry that is already shared.
  else if (split.owed_cents !== undefined) set('owed_cents = CASE WHEN split_with IS NULL THEN 0 ELSE ? END', split.owed_cents);
  // Not shared any more: nothing is left to settle either.
  if (split.split_with === null) set('settled_at = NULL');
  const categories = needsCategoryNames(patch) ? await loadCategoryRefs(c.env, userId) : [];
  const categoryId = resolveCategoryId(patch, categories);
  if (categoryId !== undefined) set(`category_id = ${OWN_CATEGORY_SQL}`, categoryId, userId);
  // Strictly increasing even within one millisecond, so clients can tell versions apart.
  set('updated_at = MAX(?, updated_at + 1)', nowMs());
  if (patch.amount_cents !== undefined || patch.currency !== undefined || patch.occurred_at !== undefined) {
    const before = await db
      .prepare('SELECT e.currency, e.occurred_at, s.currency AS home FROM entries e JOIN settings s ON s.user_id = e.user_id WHERE e.id = ? AND e.user_id = ?')
      .bind(id, userId)
      .first<{ currency: string; occurred_at: string; home: string }>();
    if (!before) throw notFound('Entry not found');
    const after = { currency: patch.currency ?? before.currency, day: (patch.occurred_at ?? before.occurred_at).slice(0, 10) };
    await ensureRates(c.env, foreignDays(before.home, [after]));
  }

  const itemWrites = patch.items === undefined ? [] : [deleteItems(db, userId, id), ...(patch.items.length ? [insertItems(db, userId, id, patch.items)] : [])];
  const results = await db.batch<EntryRow>([
    ...itemWrites,
    db.prepare(`UPDATE entries SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).bind(...values, id, userId),
    settleHomeCents(db, userId, 'id = ?', id),
    db.prepare(`${ENTRY_SELECT} WHERE e.id = ? AND e.user_id = ?`).bind(id, userId),
  ]);
  const row = results[results.length - 1]?.results[0];
  if (!row) throw notFound('Entry not found');

  queueBudgetAlerts(c, row.occurred_at);
  return c.json({ entry: entryFromRow(row) });
});

/** Deleting a bill's latest payment makes the occurrence it paid due again. */
entriesRoutes.delete('/:id', requireUser, async (c) => {
  const userId = c.var.user.id;
  const db = c.env.DB;
  const id = c.req.param('id');
  const payment = await db
    .prepare('SELECT id, bill_id, bill_due, occurred_at, created_at FROM entries WHERE id = ? AND user_id = ? AND bill_id IS NOT NULL')
    .bind(id, userId)
    .first<PaymentRow>();
  const back = payment ? await unpayTarget(db, userId, payment) : null;
  const [result] = await db.batch([
    db.prepare('DELETE FROM entries WHERE id = ? AND user_id = ?').bind(id, userId),
    ...(payment && back ? [advanceBill(db, userId, payment.bill_id, back.from, back.to, nowMs())] : []),
  ]);
  if (result?.meta.changes === 0) throw notFound('Entry not found');
  return c.body(null, 204);
});

/**
 * Search every entry of the account, not just a period: words, amounts, categories, days and amount
 * bounds (see lib/search). Newest first, at most SEARCH_LIMIT, with the count and total of all matches.
 */
entriesRoutes.get('/search', requireUser, async (c) => {
  const params = readQuery(c, entrySearchQuerySchema);
  const userId = c.var.user.id;
  // Fill in the day's rates for a bounded period; an open search shows what is known.
  if (params.from && params.to && params.from <= params.to && daysBetween(params.from, params.to) <= MAX_RANGE_DAYS) {
    await fillHomeCents(c.env, userId, { from: params.from, to: params.to });
  }
  const result: EntrySearchResult = await searchEntries(c.env, userId, params, 'newest-first');
  return c.json(result);
});

/**
 * Many entries at once (Transactions' selection): set the category or the fixed-cost mark, or
 * delete. Deleting a bill's payments walks them newest first, so each is the latest when it goes and
 * the bill steps back to the earliest occurrence they paid, as single deletes would.
 */
entriesRoutes.post('/bulk', requireUser, async (c) => {
  const input = await readJson(c, entriesBulkSchema);
  const userId = c.var.user.id;
  const db = c.env.DB;

  if (input.action === 'update') {
    const now = nowMs();
    const updates = input.changes.map(({ ids, patch }) => {
      const sets: string[] = [];
      const values: Array<string | number | null> = [];
      if (patch.category_id !== undefined) {
        sets.push(`category_id = ${OWN_CATEGORY_SQL}`);
        values.push(patch.category_id, userId);
      }
      if (patch.fixed !== undefined) {
        sets.push('fixed = ?');
        values.push(patch.fixed ? 1 : 0);
      }
      sets.push('updated_at = MAX(?, updated_at + 1)');
      values.push(now);
      return db
        .prepare(`UPDATE entries SET ${sets.join(', ')} WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`)
        .bind(...values, userId, JSON.stringify(ids));
    });
    const all = [...new Set(input.changes.flatMap((ch) => ch.ids))];
    const readBack = db
      .prepare(`${ENTRY_SELECT} WHERE e.user_id = ? AND e.id IN (SELECT value FROM json_each(?)) ORDER BY e.occurred_at DESC, e.created_at DESC`)
      .bind(userId, JSON.stringify(all));
    const results = await db.batch<EntryRow>([...updates, readBack]);
    const entries = (results[results.length - 1]?.results ?? []).map(entryFromRow);
    queueAlertsFor(c, entries.map((e) => e.occurred_at));
    const body: EntriesBulkResult = { entries, deleted: 0 };
    return c.json(body);
  }

  const ids = JSON.stringify([...new Set(input.ids)]);
  const { results: payments } = await db
    .prepare(
      `SELECT id, bill_id, bill_due, occurred_at, created_at FROM entries
        WHERE user_id = ? AND bill_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))
        ORDER BY bill_due DESC, occurred_at DESC, created_at DESC`,
    )
    .bind(userId, ids)
    .all<PaymentRow>();
  let deleted = 0;
  for (const payment of payments) {
    const back = await unpayTarget(db, userId, payment);
    const [result] = await db.batch([
      db.prepare('DELETE FROM entries WHERE id = ? AND user_id = ?').bind(payment.id, userId),
      ...(back ? [advanceBill(db, userId, payment.bill_id, back.from, back.to, nowMs())] : []),
    ]);
    deleted += result?.meta.changes ?? 0;
  }
  const rest = await db.prepare('DELETE FROM entries WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))').bind(userId, ids).run();
  deleted += rest.meta.changes ?? 0;
  const body: EntriesBulkResult = { entries: [], deleted };
  return c.json(body);
});
