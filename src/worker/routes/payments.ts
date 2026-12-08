/**
 * Apple Pay payments sent by an iOS Shortcuts "Transaction" automation (Settings → Apple Pay).
 * One shortcut serves both ways Settings can turn on: it sends every payment here, and Tally
 * queues it for Home (inbox), answers with a page for the shortcut to open (open), both, or
 * neither. The shortcut has no session: its link carries a per-person key made in Settings.
 * Nothing becomes an entry without the person confirming it in the app.
 */
import { Hono, type Context } from 'hono';
import type { Payment, PaymentIncoming, PaymentLink } from '@shared/api';
import { paymentInputSchema } from '@shared/schemas';
import type { AppEnv } from '../env';
import { ApiError, notFound, readJson } from '../lib/http';
import { nowMs, uuid } from '../lib/db';
import { randomToken, requireUser } from '../lib/auth';

/** More than this many waiting is a shortcut gone wrong, not a backlog: refuse until some are cleared. */
export const MAX_PENDING_PAYMENTS = 100;
const KEY_RE = /^tly_[A-Za-z0-9_-]{32,64}$/;

interface PaymentRow {
  id: string;
  user_id: string;
  merchant: string;
  amount: string;
  card: string | null;
  occurred_at: string | null;
  created_at: number;
}

const paymentFromRow = (r: PaymentRow): Payment => ({
  id: r.id,
  merchant: r.merchant,
  amount: r.amount,
  card: r.card,
  occurred_at: r.occurred_at,
  created_at: r.created_at,
});

/**
 * The wall-clock minute of an ISO-like time ('2026-12-08T14:32:00+01:00' → '2026-12-08T14:32'):
 * the phone's own local time, which is what entries keep. Anything else is dropped.
 */
export function wallClockMinute(at: string | null | undefined): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(at?.trim() ?? '');
  if (!m) return null;
  const minute = `${m[1]}T${m[2]}`;
  return Number.isNaN(Date.parse(`${minute}:00Z`)) ? null : minute;
}

const linkUrl = (c: Context<AppEnv>, key: string): string => `${new URL(c.req.url).origin}/api/payments/incoming/${key}`;

export const paymentsRoutes = new Hono<AppEnv>();

// ---- the shortcut ----

async function incoming(c: Context<AppEnv>, key: string): Promise<Response> {
  if (!KEY_RE.test(key)) throw new ApiError('unauthorized', 'This Tally link is not right: copy it again from Settings');
  const owner = await c.env.DB.prepare(
    `SELECT t.user_id, s.pay_open, s.pay_inbox FROM pay_tokens t JOIN settings s ON s.user_id = t.user_id WHERE t.token = ?`,
  )
    .bind(key)
    .first<{ user_id: string; pay_open: number; pay_inbox: number }>();
  if (!owner) throw new ApiError('unauthorized', 'This Tally link no longer works: copy the new one from Settings');
  const input = await readJson(c, paymentInputSchema);
  const now = nowMs();
  const touch = c.env.DB.prepare('UPDATE pay_tokens SET last_used_at = ? WHERE user_id = ?').bind(now, owner.user_id);

  // Merchant and amount when both came; otherwise the whole payment as text, in one line.
  const paired = input.merchant !== undefined && input.amount !== undefined;
  const merchant = paired ? input.merchant! : (input.text ?? '').replace(/\s+/g, ' ').slice(0, 300);
  const amount = !paired ? '' : typeof input.amount === 'number' ? String(input.amount) : input.amount!;
  const at = wallClockMinute(input.at);
  const card = input.card?.trim() || null;
  let saved: string | null = null;
  if (owner.pay_inbox === 1) {
    const pending = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM payments WHERE user_id = ?').bind(owner.user_id).first<{ n: number }>();
    if ((pending?.n ?? 0) >= MAX_PENDING_PAYMENTS) throw new ApiError('rate_limited', 'Too many payments waiting: review some in Tally first');
    saved = uuid();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO payments (id, user_id, merchant, amount, card, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        saved,
        owner.user_id,
        merchant,
        amount,
        card,
        at,
        now,
      ),
      touch,
    ]);
  } else {
    await touch.run();
  }

  let openUrl: string | null = null;
  if (owner.pay_open === 1) {
    const q = new URLSearchParams({ pay: '1', merchant });
    if (amount) q.set('amount', amount);
    if (card) q.set('card', card);
    if (at) q.set('at', at);
    // Queued as well: confirming it there clears it from Home; closing the sheet leaves it for later.
    if (saved) q.set('pid', saved);
    openUrl = `${new URL(c.req.url).origin}/?${q.toString()}`;
  }
  const body: PaymentIncoming = { saved: saved !== null, open_url: openUrl };
  return c.json(body, saved ? 201 : 200);
}

paymentsRoutes.post('/incoming/:key', (c) => incoming(c, c.req.param('key')));
paymentsRoutes.post('/incoming', (c) => incoming(c, /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? ''));

// ---- the app ----

paymentsRoutes.get('/', requireUser, async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM payments WHERE user_id = ? ORDER BY created_at DESC')
    .bind(c.var.user.id)
    .all<PaymentRow>();
  return c.json({ payments: results.map(paymentFromRow) });
});

paymentsRoutes.get('/link', requireUser, async (c) => {
  const row = await c.env.DB.prepare('SELECT token, created_at, last_used_at FROM pay_tokens WHERE user_id = ?')
    .bind(c.var.user.id)
    .first<{ token: string; created_at: number; last_used_at: number | null }>();
  const link: PaymentLink = { url: row ? linkUrl(c, row.token) : null, created_at: row?.created_at ?? null, last_used_at: row?.last_used_at ?? null };
  return c.json(link);
});

/** A new link, replacing any earlier one (which stops working). */
paymentsRoutes.post('/link', requireUser, async (c) => {
  const key = `tly_${randomToken()}`;
  const now = nowMs();
  await c.env.DB.prepare(
    `INSERT INTO pay_tokens (user_id, token, created_at, last_used_at) VALUES (?, ?, ?, NULL)
     ON CONFLICT (user_id) DO UPDATE SET token = excluded.token, created_at = excluded.created_at, last_used_at = NULL`,
  )
    .bind(c.var.user.id, key, now)
    .run();
  const link: PaymentLink = { url: linkUrl(c, key), created_at: now, last_used_at: null };
  return c.json(link, 201);
});

paymentsRoutes.delete('/link', requireUser, async (c) => {
  await c.env.DB.prepare('DELETE FROM pay_tokens WHERE user_id = ?').bind(c.var.user.id).run();
  return c.body(null, 204);
});

/** Logged or dismissed: either way it leaves the queue. */
paymentsRoutes.delete('/:id', requireUser, async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM payments WHERE id = ? AND user_id = ?').bind(c.req.param('id'), c.var.user.id).run();
  if (!res.meta.changes) throw notFound('No such payment');
  return c.body(null, 204);
});
