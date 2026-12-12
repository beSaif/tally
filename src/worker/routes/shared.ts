/**
 * Shared costs: who owes the person what, from entries split with someone and not settled yet;
 * "Settled", which clears one person's balance or only some of their entries (each gets
 * settled_at, the record of when it was paid back); and "reopen", which makes them owed again.
 * The entries keep only the person's own share as their amount, so totals and budgets never see
 * what others owe.
 */
import { Hono } from 'hono';
import type { SettleResult, SharedOverview } from '@shared/api';
import { DEFAULT_CURRENCY, SETTLED_LIMIT } from '@shared/constants';
import { reopenSchema, settleSchema } from '@shared/schemas';
import { balancesOf, nameKey } from '@shared/split';
import type { AppEnv } from '../env';
import { notFound, readJson } from '../lib/http';
import { nowMs } from '../lib/db';
import { requireUser } from '../lib/auth';
import { ENTRY_SELECT, type EntryRow, entryFromRow } from '../lib/entries';

const SHARED = 'e.user_id = ? AND e.split_with IS NOT NULL AND e.owed_cents > 0';
const OPEN = `${SHARED} AND e.settled_at IS NULL`;

export const sharedRoutes = new Hono<AppEnv>();

sharedRoutes.get('/', requireUser, async (c) => {
  const userId = c.var.user.id;
  const db = c.env.DB;
  const [open, settled, settings] = await db.batch<unknown>([
    db.prepare(`${ENTRY_SELECT} WHERE ${OPEN} ORDER BY e.occurred_at DESC, e.created_at DESC`).bind(userId),
    db.prepare(`${ENTRY_SELECT} WHERE ${SHARED} AND e.settled_at IS NOT NULL ORDER BY e.settled_at DESC, e.occurred_at DESC LIMIT ?`).bind(userId, SETTLED_LIMIT),
    db.prepare('SELECT currency FROM settings WHERE user_id = ?').bind(userId),
  ]);
  const home = (settings!.results[0] as { currency: string } | undefined)?.currency ?? DEFAULT_CURRENCY;
  const body: SharedOverview = {
    balances: balancesOf((open!.results as EntryRow[]).map(entryFromRow), home),
    settled: (settled!.results as EntryRow[]).map(entryFromRow),
  };
  return c.json(body);
});

sharedRoutes.post('/settle', requireUser, async (c) => {
  const input = await readJson(c, settleSchema);
  const userId = c.var.user.id;
  const db = c.env.DB;
  let ids: string[];
  if ('name' in input) {
    // Names match as balances group them (case and accents aside), which SQL cannot do alone.
    const { results } = await db.prepare(`SELECT e.id, e.split_with FROM entries e WHERE ${OPEN}`).bind(userId).all<{ id: string; split_with: string }>();
    ids = results.filter((r) => nameKey(r.split_with) === nameKey(input.name)).map((r) => r.id);
  } else {
    const { results } = await db
      .prepare(`SELECT e.id FROM entries e WHERE ${OPEN} AND e.id IN (SELECT value FROM json_each(?))`)
      .bind(userId, JSON.stringify(input.ids))
      .all<{ id: string }>();
    ids = results.map((r) => r.id);
  }
  if (ids.length === 0) throw notFound('Nothing owed there');
  const now = nowMs();
  await db
    .prepare(`UPDATE entries SET settled_at = ?, updated_at = MAX(?, updated_at + 1) WHERE user_id = ? AND settled_at IS NULL AND id IN (SELECT value FROM json_each(?))`)
    .bind(now, now, userId, JSON.stringify(ids))
    .run();
  const body: SettleResult = { settled: ids.length, settled_at: now, ids };
  return c.json(body);
});

sharedRoutes.post('/reopen', requireUser, async (c) => {
  const { ids } = await readJson(c, reopenSchema);
  const userId = c.var.user.id;
  const now = nowMs();
  const res = await c.env.DB.prepare(
    `UPDATE entries SET settled_at = NULL, updated_at = MAX(?, updated_at + 1)
     WHERE user_id = ? AND settled_at IS NOT NULL AND split_with IS NOT NULL AND owed_cents > 0 AND id IN (SELECT value FROM json_each(?))`,
  )
    .bind(now, userId, JSON.stringify(ids))
    .run();
  const reopened = res.meta.changes ?? 0;
  if (reopened === 0) throw notFound('Nothing to reopen');
  return c.json({ reopened });
});
