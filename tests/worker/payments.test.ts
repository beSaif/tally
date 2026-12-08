import { describe, expect, it } from 'vitest';
import { SELF } from 'cloudflare:test';
import type { Payment, PaymentIncoming, PaymentLink } from '@shared/api';
import { ORIGIN, api, signup, type Session } from './helpers';

async function link(s: Session): Promise<string> {
  const res = await api('/api/payments/link', { method: 'POST', cookie: s.cookie });
  expect(res.status).toBe(201);
  const { url } = (await res.json()) as PaymentLink;
  expect(url).toMatch(/^https:\/\/tally\.test\/api\/payments\/incoming\/tly_/);
  return url ?? '';
}

async function setPrefs(s: Session, apple_pay: { open?: boolean; inbox?: boolean }): Promise<void> {
  const res = await api('/api/settings', { method: 'PUT', body: { apple_pay }, cookie: s.cookie });
  expect(res.status).toBe(200);
}

/** As the shortcut sends it: no Origin, no cookie. */
function send(url: string, body: unknown): Promise<Response> {
  return SELF.fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

async function pending(s: Session): Promise<Payment[]> {
  const res = await api('/api/payments', { cookie: s.cookie });
  expect(res.status).toBe(200);
  return ((await res.json()) as { payments: Payment[] }).payments;
}

describe('Apple Pay payments', () => {
  it('needs a session for the app routes', async () => {
    expect((await api('/api/payments')).status).toBe(401);
    expect((await api('/api/payments/link')).status).toBe(401);
    expect((await api('/api/payments/link', { method: 'POST' })).status).toBe(401);
  });

  it('refuses unknown and malformed links', async () => {
    expect((await send(`${ORIGIN}/api/payments/incoming/nope`, { merchant: 'Coop', amount: '1' })).status).toBe(401);
    expect((await send(`${ORIGIN}/api/payments/incoming/tly_${'a'.repeat(43)}`, { merchant: 'Coop', amount: '1' })).status).toBe(401);
  });

  it('does nothing, quietly, while both switches are off', async () => {
    const s = await signup();
    const url = await link(s);
    const res = await send(url, { merchant: 'Coop', amount: 'CHF 23.40' });
    expect(res.status).toBe(200);
    expect((await res.json()) as PaymentIncoming).toEqual({ saved: false, open_url: null });
    expect(await pending(s)).toEqual([]);
    // But the link counts as used: Settings can say the setup works.
    const info = (await (await api('/api/payments/link', { cookie: s.cookie })).json()) as PaymentLink;
    expect(info.url).toBe(url);
    expect(info.last_used_at).toBeTypeOf('number');
  });

  it('queues payments for Home, newest first, and clears them', async () => {
    const s = await signup();
    const url = await link(s);
    await setPrefs(s, { inbox: true });
    const first = await send(url, { merchant: 'Coop', amount: 'CHF 23.40', card: 'Visa', at: '2026-12-08T14:32:00+01:00' });
    expect(first.status).toBe(201);
    expect((await first.json()) as PaymentIncoming).toMatchObject({ saved: true, open_url: null });
    await send(url, { merchant: 'SBB', amount: 22.8, at: 'yesterday at noon' });
    const list = await pending(s);
    expect(list.map((p) => [p.merchant, p.amount, p.card, p.occurred_at])).toEqual([
      ['SBB', '22.8', null, null],
      ['Coop', 'CHF 23.40', 'Visa', '2026-12-08T14:32'],
    ]);
    const del = await api(`/api/payments/${list[0]?.id}`, { method: 'DELETE', cookie: s.cookie });
    expect(del.status).toBe(204);
    expect((await api(`/api/payments/${list[0]?.id}`, { method: 'DELETE', cookie: s.cookie })).status).toBe(404);
    expect((await pending(s)).map((p) => p.merchant)).toEqual(['Coop']);
  });

  it('tells the shortcut what to open, with the queued id when both are on', async () => {
    const s = await signup();
    const url = await link(s);
    await setPrefs(s, { open: true });
    const only = (await (await send(url, { merchant: 'Café du Lac', amount: '4,50 CHF' })).json()) as PaymentIncoming;
    expect(only.saved).toBe(false);
    const q = new URL(only.open_url ?? '').searchParams;
    expect([q.get('pay'), q.get('merchant'), q.get('amount'), q.get('pid')]).toEqual(['1', 'Café du Lac', '4,50 CHF', null]);

    await setPrefs(s, { inbox: true });
    const both = (await (await send(url, { merchant: 'Migros', amount: '12' })).json()) as PaymentIncoming;
    const [queued] = await pending(s);
    expect(both.saved).toBe(true);
    expect(new URL(both.open_url ?? '').searchParams.get('pid')).toBe(queued?.id);
  });

  it('accepts the key as a bearer token too', async () => {
    const s = await signup();
    const key = (await link(s)).split('/').pop() ?? '';
    await setPrefs(s, { inbox: true });
    const res = await SELF.fetch(`${ORIGIN}/api/payments/incoming`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ merchant: 'Coop', amount: '5' }),
    });
    expect(res.status).toBe(201);
  });

  it('validates what the shortcut sends', async () => {
    const s = await signup();
    const url = await link(s);
    await setPrefs(s, { inbox: true });
    expect((await send(url, { merchant: '', amount: '5' })).status).toBe(400);
    expect((await send(url, { merchant: 'Coop' })).status).toBe(400);
    expect((await send(url, { text: '   ' })).status).toBe(400);
    expect(await pending(s)).toEqual([]);
  });

  it('takes the whole payment as one text when the shortcut cannot pick out merchant and amount', async () => {
    const s = await signup();
    const url = await link(s);
    await setPrefs(s, { inbox: true, open: true });
    const res = (await (await send(url, { text: 'Coop Pronto\nCHF 4.50\nVisa' })).json()) as PaymentIncoming;
    expect(res.saved).toBe(true);
    const list = await pending(s);
    expect(list.map((p) => [p.merchant, p.amount])).toEqual([['Coop Pronto CHF 4.50 Visa', '']]);
    const q = new URL(res.open_url ?? '').searchParams;
    expect([q.get('merchant'), q.has('amount')]).toEqual(['Coop Pronto CHF 4.50 Visa', false]);
  });

  it('a new link replaces the old one; removing it stops it', async () => {
    const s = await signup();
    const old = await link(s);
    const fresh = await link(s);
    expect(fresh).not.toBe(old);
    expect((await send(old, { merchant: 'Coop', amount: '1' })).status).toBe(401);
    expect((await send(fresh, { merchant: 'Coop', amount: '1' })).status).toBe(200);
    expect((await api('/api/payments/link', { method: 'DELETE', cookie: s.cookie })).status).toBe(204);
    expect((await send(fresh, { merchant: 'Coop', amount: '1' })).status).toBe(401);
  });

  it("keeps each person's payments to themselves", async () => {
    const a = await signup();
    const b = await signup();
    await setPrefs(a, { inbox: true });
    await send(await link(a), { merchant: 'Coop', amount: '1' });
    const [p] = await pending(a);
    expect(await pending(b)).toEqual([]);
    expect((await api(`/api/payments/${p?.id}`, { method: 'DELETE', cookie: b.cookie })).status).toBe(404);
  });
});
