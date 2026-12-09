import { Hono } from 'hono';
import { DEFAULT_CURRENCY } from '@shared/constants';
import { daysBetween } from '@shared/dates';
import { entrySearchQuerySchema } from '@shared/schemas';
import type { AppEnv } from '../env';
import { requireUser } from '../lib/auth';
import { entriesCsv } from '../lib/csv';
import { loadSettingsRow } from '../lib/db';
import { fillHomeCents } from '../lib/fx';
import { listEntries } from '../lib/entries';
import { readQuery } from '../lib/http';
import { MAX_RANGE_DAYS, readRange } from '../lib/range';
import { searchEntries } from '../lib/search';

/** Most rows a filtered export writes. */
const EXPORT_LIMIT = 10_000;

// Mounted at /api, so requireUser stays on the route: a use('*') here would gate every /api path.
export const exportRoutes = new Hono<AppEnv>();

/**
 * A period (`?from=&to=`), or exactly what Transactions shows for a filter: with any of q, c, min or
 * max (`q=` may be empty, for a date range open at one end) the same search as GET /api/entries/search, without its limit.
 */
exportRoutes.get('/export.csv', requireUser, async (c) => {
  const userId = c.var.user.id;
  const query = c.req.query();
  const filtered = ['q', 'c', 'min', 'max'].some((k) => query[k] !== undefined);
  if (filtered) {
    const params = readQuery(c, entrySearchQuerySchema);
    if (params.from && params.to && params.from <= params.to && daysBetween(params.from, params.to) <= MAX_RANGE_DAYS) {
      await fillHomeCents(c.env, userId, { from: params.from, to: params.to });
    }
    const [{ entries }, settings] = await Promise.all([searchEntries(c.env, userId, params, 'oldest-first', EXPORT_LIMIT), loadSettingsRow(c.env, userId)]);
    return c.body(entriesCsv(entries, settings?.currency ?? DEFAULT_CURRENCY), 200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="tally-filtered${params.from ? `-${params.from}` : ''}${params.to ? `_${params.to}` : ''}.csv"`,
    });
  }
  const range = readRange(c);
  await fillHomeCents(c.env, userId, range);
  // Oldest first: a spreadsheet reads like a ledger, unlike the app's newest-first list.
  const [entries, settings] = await Promise.all([listEntries(c.env, userId, range, 'oldest-first'), loadSettingsRow(c.env, userId)]);
  return c.body(entriesCsv(entries, settings?.currency ?? DEFAULT_CURRENCY), 200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="tally-${range.from}_${range.to}.csv"`,
  });
});
