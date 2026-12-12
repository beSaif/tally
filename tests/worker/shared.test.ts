import { describe, expect, it } from 'vitest';
import type { Entry, NewEntry, SettleResult, SharedBalance, SharedOverview, Summary } from '@shared/api';
import { api, signup, type Session } from './helpers';

const entry = (over: Partial<NewEntry> = {}): NewEntry => ({
  amount_cents: 4600,
  description: 'Dinner',
  occurred_at: '2026-10-05T20:15',
  source: 'text',
  ...over,
});

async function create(s: Session, entries: NewEntry[]): Promise<Entry[]> {
  const res = await api('/api/entries', { body: { entries }, cookie: s.cookie });
  expect(res.status).toBe(201);
  return ((await res.json()) as { entries: Entry[] }).entries;
}

async function balances(s: Session): Promise<SharedBalance[]> {
  const res = await api('/api/shared', { cookie: s.cookie });
  expect(res.status).toBe(200);
  return ((await res.json()) as { balances: SharedBalance[] }).balances;
}

describe('shared costs', () => {
  it('requires a session', async () => {
    expect((await api('/api/shared')).status).toBe(401);
    expect((await api('/api/shared/settle', { body: { name: 'Marc' } })).status).toBe(401);
    expect((await api('/api/shared/reopen', { body: { ids: [] } })).status).toBe(401);
  });

  it('keeps who owes what on the entry, and only the person’s share as its amount', async () => {
    const s = await signup();
    const [e] = await create(s, [entry({ split_with: '  Marc ', owed_cents: 4600 })]);
    expect(e).toMatchObject({ amount_cents: 4600, split_with: 'Marc', owed_cents: 4600, settled_at: null });
    const [plain] = await create(s, [entry({ owed_cents: 500 })]);
    expect(plain).toMatchObject({ split_with: null, owed_cents: 0 });
    const [blank] = await create(s, [entry({ split_with: '  ', owed_cents: 500 })]);
    expect(blank).toMatchObject({ split_with: null, owed_cents: 0 });

    // Totals count only the person's share.
    const res = await api('/api/summary?from=2026-10-01&to=2026-10-31', { cookie: s.cookie });
    expect(((await res.json()) as Summary).total_cents).toBe(4600 * 3);
  });

  it('adds up a balance per person, names matched loosely, the biggest first', async () => {
    const s = await signup();
    await create(s, [
      entry({ split_with: 'Marc', owed_cents: 4600, occurred_at: '2026-10-01T20:00' }),
      entry({ split_with: 'marc', owed_cents: 8240, occurred_at: '2026-10-04T12:00' }),
      entry({ split_with: 'Léa', owed_cents: 1000 }),
      entry({ split_with: 'Lea', owed_cents: 500, occurred_at: '2026-10-05T21:00' }),
      entry({ split_with: 'Zoé', owed_cents: 0 }),
      entry({ description: 'Coffee', amount_cents: 450 }),
    ]);
    const list = await balances(s);
    expect(list.map((b) => [b.name, b.owed_cents, b.entries.length])).toEqual([
      ['marc', 12840, 2],
      ['Lea', 1500, 2],
    ]);
    // Newest first, and the newest spelling names the person.
    expect(list[0]!.entries.map((e) => e.occurred_at)).toEqual(['2026-10-04T12:00', '2026-10-01T20:00']);
  });

  it('counts what is owed in another currency at the entry’s own rate', async () => {
    const s = await signup();
    const [e] = await create(s, [entry({ amount_cents: 1000, currency: 'EUR', split_with: 'Marc', owed_cents: 1000 })]);
    expect(e!.home_cents).not.toBeNull();
    expect((await balances(s))[0]!.owed_cents).toBe(e!.home_cents);
  });

  it('settles one person: their balance clears and each entry records when', async () => {
    const s = await signup();
    const [a, b] = await create(s, [entry({ split_with: 'Marc', owed_cents: 4600 }), entry({ split_with: 'MARC', owed_cents: 1200 }), entry({ split_with: 'Léa', owed_cents: 300 })]);
    const res = await api('/api/shared/settle', { body: { name: 'marc' }, cookie: s.cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { settled: number; settled_at: number };
    expect(body.settled).toBe(2);
    expect((await balances(s)).map((x) => x.name)).toEqual(['Léa']);
    const listed = ((await (await api('/api/entries?from=2026-10-05&to=2026-10-05', { cookie: s.cookie })).json()) as { entries: Entry[] }).entries;
    for (const id of [a!.id, b!.id]) expect(listed.find((e) => e.id === id)?.settled_at).toBe(body.settled_at);
    // Nothing left to settle.
    expect((await api('/api/shared/settle', { body: { name: 'Marc' }, cookie: s.cookie })).status).toBe(404);
    expect((await api('/api/shared/settle', { body: { name: '' }, cookie: s.cookie })).status).toBe(400);
  });

  it('settles only the entries ticked off, and lists them as paid back, the latest first', async () => {
    const s = await signup();
    const [a, b, c] = await create(s, [
      entry({ split_with: 'Marc', owed_cents: 4600 }),
      entry({ split_with: 'Marc', owed_cents: 1200 }),
      entry({ split_with: 'Léa', owed_cents: 300 }),
    ]);
    const res = await api('/api/shared/settle', { body: { ids: [a!.id] }, cookie: s.cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as SettleResult;
    expect(body).toMatchObject({ settled: 1, ids: [a!.id] });
    const overview = (await (await api('/api/shared', { cookie: s.cookie })).json()) as SharedOverview;
    expect(overview.balances.map((x) => [x.name, x.owed_cents])).toEqual([
      ['Marc', 1200],
      ['Léa', 300],
    ]);
    expect(overview.settled.map((e) => [e.id, e.settled_at])).toEqual([[a!.id, body.settled_at]]);

    // Already paid back, not shared, or someone else's: nothing to settle.
    expect((await api('/api/shared/settle', { body: { ids: [a!.id] }, cookie: s.cookie })).status).toBe(404);
    const [plain] = await create(s, [entry()]);
    expect((await api('/api/shared/settle', { body: { ids: [plain!.id] }, cookie: s.cookie })).status).toBe(404);
    const other = await signup();
    expect((await api('/api/shared/settle', { body: { ids: [b!.id, c!.id] }, cookie: other.cookie })).status).toBe(404);
    expect((await api('/api/shared/settle', { body: { ids: [] }, cookie: s.cookie })).status).toBe(400);
    expect((await api('/api/shared/settle', { body: { ids: ['nope'] }, cookie: s.cookie })).status).toBe(400);
  });

  it('reopens what was marked paid back by mistake', async () => {
    const s = await signup();
    const [a, b] = await create(s, [entry({ split_with: 'Marc', owed_cents: 4600 }), entry({ split_with: 'Marc', owed_cents: 1200 })]);
    await api('/api/shared/settle', { body: { name: 'Marc' }, cookie: s.cookie });
    expect(await balances(s)).toEqual([]);
    const res = await api('/api/shared/reopen', { body: { ids: [a!.id, b!.id] }, cookie: s.cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reopened: 2 });
    const overview = (await (await api('/api/shared', { cookie: s.cookie })).json()) as SharedOverview;
    expect(overview.balances[0]!.owed_cents).toBe(5800);
    expect(overview.settled).toEqual([]);
    // Nothing settled any more; someone else cannot reopen.
    expect((await api('/api/shared/reopen', { body: { ids: [a!.id] }, cookie: s.cookie })).status).toBe(404);
    await api('/api/shared/settle', { body: { ids: [a!.id] }, cookie: s.cookie });
    const other = await signup();
    expect((await api('/api/shared/reopen', { body: { ids: [a!.id] }, cookie: other.cookie })).status).toBe(404);
    expect((await api('/api/shared/reopen', { cookie: s.cookie, body: {} })).status).toBe(400);
  });

  it('a patch can share an entry, change what is owed, or stop sharing it', async () => {
    const s = await signup();
    const [e] = await create(s, [entry({ amount_cents: 9200 })]);
    const patch = async (body: unknown) => {
      const res = await api(`/api/entries/${e!.id}`, { method: 'PATCH', body, cookie: s.cookie });
      expect(res.status).toBe(200);
      return ((await res.json()) as { entry: Entry }).entry;
    };
    // Owed without anyone to owe it: nothing.
    expect(await patch({ owed_cents: 100 })).toMatchObject({ split_with: null, owed_cents: 0 });
    expect(await patch({ amount_cents: 4600, split_with: 'Marc', owed_cents: 4600 })).toMatchObject({ amount_cents: 4600, split_with: 'Marc', owed_cents: 4600 });
    expect(await patch({ owed_cents: 3000 })).toMatchObject({ split_with: 'Marc', owed_cents: 3000 });
    expect((await balances(s))[0]!.owed_cents).toBe(3000);
    expect(await patch({ split_with: null, amount_cents: 9200 })).toMatchObject({ split_with: null, owed_cents: 0, settled_at: null });
    expect(await balances(s)).toEqual([]);
  });

  it('never shows or settles another person’s balances', async () => {
    const a = await signup();
    const b = await signup();
    await create(a, [entry({ split_with: 'Marc', owed_cents: 4600 })]);
    expect(await balances(b)).toEqual([]);
    expect((await api('/api/shared/settle', { body: { name: 'Marc' }, cookie: b.cookie })).status).toBe(404);
    expect((await balances(a))[0]!.owed_cents).toBe(4600);
  });
});
