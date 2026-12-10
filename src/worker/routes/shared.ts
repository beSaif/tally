/**
 * Shared costs: who owes the person what, from entries split with someone and not settled yet,
 * and "Settled", which clears one person's balance (each of their open entries gets settled_at,
 * the record of when it was paid back). The entries keep only the person's own share as their
 * amount, so totals and budgets never see what others owe.
 */
import { Hono } from 'hono';
import { DEFAULT_CURRENCY } from '@shared/constants';
import { settleSchema } from '@shared/schemas';
import { balancesOf, nameKey } from '@shared/split';
import type { AppEnv } from '../env';
import { notFound, readJson } from '../lib/http';
import { nowMs } from '../lib/db';
import { requireUser } from '../lib/auth';
import { ENTRY_SELECT, type EntryRow, entryFromRow } from '../lib/entries';

const OPEN = 'e.user_id = ? AND e.split_with IS NOT NULL AND e.settled_at IS NULL AND e.owed_cents > 0';

export const sharedRoutes = new Hono<AppEnv>();

sharedRoutes.get('/', requireUser, async (c) => {
  const userId = c.var.user.id;
  const [rows, settings] = await Promise.all([
    c.env.DB.prepare(`${ENTRY_SELECT} WHERE ${OPEN} ORDER BY e.occurred_at DESC, e.created_at DESC`).bind(userId).all<EntryRow>(),
    c.env.DB.prepare('SELECT currency FROM settings WHERE user_id = ?').bind(userId).first<{ currency: string }>(),
  ]);
  return c.json({ balances: balancesOf(rows.results.map(entryFromRow), settings?.currency ?? DEFAULT_CURRENCY) });
});

sharedRoutes.post('/settle', requireUser, async (c) => {
  const { name } = await readJson(c, settleSchema);
  const userId = c.var.user.id;
  const db = c.env.DB;
  // Names match as balances group them (case and accents aside), which SQL cannot do alone.
  const { results } = await db.prepare(`SELECT e.id, e.split_with FROM entries e WHERE ${OPEN}`).bind(userId).all<{ id: string; split_with: string }>();
  const ids = results.filter((r) => nameKey(r.split_with) === nameKey(name)).map((r) => r.id);
  if (ids.length === 0) throw notFound('Nothing owed by that name');
  const now = nowMs();
  await db.batch(ids.map((id) => db.prepare('UPDATE entries SET settled_at = ?, updated_at = MAX(?, updated_at + 1) WHERE id = ? AND user_id = ? AND settled_at IS NULL').bind(now, now, id, userId)));
  return c.json({ settled: ids.length, settled_at: now });
});
