/**
 * Transactions search across all of an account's entries (spec §6, GET /api/entries/search and the
 * filtered CSV export). The search line is parsed by @shared/search; lists of ids go in as one JSON
 * parameter (json_each), so a long category list stays far from D1's bound-parameter limit.
 */
import type { Entry } from '@shared/api';
import { parseAmount } from '@shared/money';
import { NO_CATEGORY, parseSearch, type EntrySearchParams } from '@shared/search';
import type { Env } from '../env';
import { ENTRY_SELECT, type EntryRow, entryFromRow } from './entries';
import { validation } from './http';

/** Most matches one search returns; `count` and `total_cents` still cover them all. */
export const SEARCH_LIMIT = 1000;

const like = (s: string): string => `%${s.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
const TEXT = `(e.description LIKE ? ESCAPE '\\' OR e.note LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\'
  OR EXISTS (SELECT 1 FROM entry_items i WHERE i.entry_id = e.id AND (i.name || ' ' || i.product) LIKE ? ESCAPE '\\'))`;
/** The amount as the person's own currency counts it (as the totals do). */
const SPENT = 'COALESCE(e.home_cents, e.amount_cents)';

/** The WHERE clause (over ENTRY_SELECT's `e` and `c`) and its values for a search. */
export function searchWhere(userId: string, p: EntrySearchParams): { sql: string; binds: Array<string | number> } {
  const parts = ['e.user_id = ?'];
  const binds: Array<string | number> = [userId];
  const parsed = parseSearch(p.q ?? '');
  for (const w of parsed.words) {
    parts.push(TEXT);
    binds.push(like(w), like(w), like(w), like(w));
  }
  for (const a of parsed.amounts) {
    parts.push(`(e.amount_cents = ? OR e.home_cents = ? OR ${TEXT})`);
    binds.push(a.cents, a.cents, like(a.text), like(a.text), like(a.text), like(a.text));
  }
  const bounds = [parsed.min, p.min ? parseAmount(p.min) : null].filter((v): v is number => v !== null);
  const caps = [parsed.max, p.max ? parseAmount(p.max) : null].filter((v): v is number => v !== null);
  if (bounds.length) {
    parts.push(`${SPENT} >= ?`);
    binds.push(Math.max(...bounds));
  }
  if (caps.length) {
    parts.push(`${SPENT} <= ?`);
    binds.push(Math.min(...caps));
  }
  if (p.c) {
    const ids = p.c.split(',').filter(Boolean);
    const own = ids.filter((id) => id !== NO_CATEGORY);
    const ors: string[] = [];
    if (own.length) {
      ors.push('e.category_id IN (SELECT value FROM json_each(?))');
      binds.push(JSON.stringify(own));
    }
    // A category deleted since counts as none (the join finds no name).
    if (ids.includes(NO_CATEGORY)) ors.push('c.id IS NULL');
    if (ors.length) parts.push(`(${ors.join(' OR ')})`);
  }
  if (p.from && p.to && p.from > p.to) throw validation('to: must not be before from');
  if (p.from) {
    parts.push('e.occurred_at >= ?');
    binds.push(`${p.from}T00:00`);
  }
  if (p.to) {
    parts.push('e.occurred_at <= ?');
    binds.push(`${p.to}T23:59`);
  }
  return { sql: parts.join(' AND '), binds };
}

export async function searchEntries(
  env: Env,
  userId: string,
  p: EntrySearchParams,
  order: 'newest-first' | 'oldest-first',
  limit = SEARCH_LIMIT,
): Promise<{ entries: Entry[]; count: number; total_cents: number }> {
  const { sql, binds } = searchWhere(userId, p);
  const dir = order === 'newest-first' ? 'DESC' : 'ASC';
  const [rows, totals] = await env.DB.batch<unknown>([
    env.DB.prepare(`${ENTRY_SELECT} WHERE ${sql} ORDER BY e.occurred_at ${dir}, e.created_at ${dir} LIMIT ?`).bind(...binds, limit),
    env.DB.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(${SPENT}), 0) AS total
         FROM entries e LEFT JOIN categories c ON c.id = e.category_id AND c.user_id = e.user_id WHERE ${sql}`,
    ).bind(...binds),
  ]);
  const entries = ((rows?.results ?? []) as EntryRow[]).map(entryFromRow);
  const t = (totals?.results[0] ?? { n: 0, total: 0 }) as { n: number; total: number };
  return { entries, count: t.n, total_cents: t.total };
}
