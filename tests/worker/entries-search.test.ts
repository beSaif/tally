import { describe, expect, it } from 'vitest';
import type { ApiErrorBody, Bill, BillDetail, Category, EntriesBulkResult, Entry, EntrySearchResult, NewEntry } from '@shared/api';
import { api, signup, type Session } from './helpers';

const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;

const entry = (description: string, amount: number, occurred_at: string, category: string | null = null, note: string | null = null): NewEntry => ({
  amount_cents: Math.round(amount * 100),
  description,
  occurred_at,
  category,
  note,
  source: 'text',
});

/** Four months of entries, so a search has more than the current month to find. */
const SEED: NewEntry[] = [
  entry('Coop weekly shop', 96.4, '2026-10-03T11:20', 'Groceries'),
  entry('Coffee', 4.5, '2026-10-05T09:12', 'Dining'),
  entry('Dinner, Bains des Pâquis', 84, '2026-10-03T21:10', 'Dining', 'Split with Léa'),
  entry('Coop weekly shop', 120, '2026-09-27T11:00', 'Groceries'),
  entry('Coop big shop', 124, '2026-07-18T17:30', 'Groceries'),
  entry('Taxi', 38.6, '2026-08-01T13:10', 'Transport'),
  entry('Mystery 100% off', 12.5, '2026-08-02T10:00', null),
];

async function seeded(): Promise<{ s: Session; created: Entry[]; cats: Record<string, string> }> {
  const s = await signup();
  const res = await api('/api/entries', { body: { entries: SEED }, cookie: s.cookie });
  expect(res.status).toBe(201);
  const created = (await json<{ entries: Entry[] }>(res)).entries;
  const { categories } = await json<{ categories: Category[] }>(await api('/api/categories', { cookie: s.cookie }));
  return { s, created, cats: Object.fromEntries(categories.map((c) => [c.name, c.id])) };
}

async function search(s: Session, query: Record<string, string>): Promise<EntrySearchResult> {
  const res = await api(`/api/entries/search?${new URLSearchParams(query)}`, { cookie: s.cookie });
  expect(res.status, await res.clone().text()).toBe(200);
  return json(res);
}

const names = (r: EntrySearchResult) => r.entries.map((e) => `${e.description} ${e.occurred_at.slice(0, 10)}`);

async function bulk(s: Session, body: unknown): Promise<Response> {
  return api('/api/entries/bulk', { body, cookie: s.cookie });
}

describe('entries search', () => {
  it('requires a session', async () => {
    expect((await api('/api/entries/search?q=coop')).status).toBe(401);
    expect((await api('/api/entries/bulk', { body: { action: 'delete', ids: [crypto.randomUUID()] } })).status).toBe(401);
  });

  it('finds words across every month, newest first, with the count and total of all matches', async () => {
    const { s } = await seeded();
    const r = await search(s, { q: 'coop' });
    expect(names(r)).toEqual(['Coop weekly shop 2026-10-03', 'Coop weekly shop 2026-09-27', 'Coop big shop 2026-07-18']);
    expect(r.count).toBe(3);
    expect(r.total_cents).toBe(9640 + 12000 + 12400);
    // Every word must match, in the description, the note or the category, whatever the case.
    expect(names(await search(s, { q: 'COOP big' }))).toEqual(['Coop big shop 2026-07-18']);
    expect(names(await search(s, { q: 'léa' }))).toEqual(['Dinner, Bains des Pâquis 2026-10-03']);
    expect(names(await search(s, { q: 'transport' }))).toEqual(['Taxi 2026-08-01']);
    // LIKE wildcards are plain characters.
    expect(names(await search(s, { q: '100%' }))).toEqual(['Mystery 100% off 2026-08-02']);
    expect((await search(s, { q: '%' })).count).toBe(1);
  });

  it('matches amounts: exact, bounds and ranges', async () => {
    const { s } = await seeded();
    expect(names(await search(s, { q: '96.40' }))).toEqual(['Coop weekly shop 2026-10-03']);
    expect(names(await search(s, { q: '96,4' }))).toEqual(['Coop weekly shop 2026-10-03']);
    expect(names(await search(s, { q: '>100' }))).toEqual(['Coop weekly shop 2026-09-27', 'Coop big shop 2026-07-18']);
    expect(names(await search(s, { q: 'coop <= 100' }))).toEqual(['Coop weekly shop 2026-10-03']);
    expect(names(await search(s, { q: '80-100' }))).toEqual(['Dinner, Bains des Pâquis 2026-10-03', 'Coop weekly shop 2026-10-03']);
    // Explicit bounds narrow further.
    expect(names(await search(s, { min: '90', max: '100' }))).toEqual(['Coop weekly shop 2026-10-03']);
  });

  it('filters by categories (and uncategorised) and by days', async () => {
    const { s, cats } = await seeded();
    const r = await search(s, { c: `${cats.Dining},${cats.Transport}` });
    expect(names(r)).toEqual(['Coffee 2026-10-05', 'Dinner, Bains des Pâquis 2026-10-03', 'Taxi 2026-08-01']);
    expect(names(await search(s, { c: 'none' }))).toEqual(['Mystery 100% off 2026-08-02']);
    expect(names(await search(s, { from: '2026-08-01', to: '2026-09-30' }))).toEqual(['Coop weekly shop 2026-09-27', 'Mystery 100% off 2026-08-02', 'Taxi 2026-08-01']);
    expect(names(await search(s, { q: 'coop', to: '2026-09-01' }))).toEqual(['Coop big shop 2026-07-18']);
  });

  it("never shows another account's entries, and rejects bad input", async () => {
    const { s } = await seeded();
    const other = await signup();
    expect((await search(other, { q: 'coop' })).count).toBe(0);
    for (const q of ['c=nope', 'from=2026-13-01', 'min=abc', 'from=2026-10-02&to=2026-10-01']) {
      const res = await api(`/api/entries/search?${q}`, { cookie: s.cookie });
      expect(res.status, q).toBe(400);
      expect((await json<ApiErrorBody>(res)).error.code).toBe('validation');
    }
  });
});

describe('entries bulk', () => {
  it('sets the category and the fixed mark on many entries, and can put each back', async () => {
    const { s, created, cats } = await seeded();
    const coop = created.filter((e) => e.description.startsWith('Coop'));
    const ids = coop.map((e) => e.id);
    const res = await bulk(s, { action: 'update', changes: [{ ids, patch: { category_id: cats.Bills, fixed: true } }] });
    expect(res.status, await res.clone().text()).toBe(200);
    const { entries } = await json<EntriesBulkResult>(res);
    expect(entries).toHaveLength(3);
    for (const e of entries) {
      expect(e).toMatchObject({ category_id: cats.Bills, category_name: 'Bills', fixed: true });
      expect(e.updated_at).toBeGreaterThan(coop.find((c) => c.id === e.id)!.updated_at);
    }
    // Undo: one change per earlier value.
    const back = await bulk(s, { action: 'update', changes: [{ ids, patch: { category_id: cats.Groceries, fixed: false } }] });
    expect((await json<EntriesBulkResult>(back)).entries.every((e) => e.category_name === 'Groceries' && !e.fixed)).toBe(true);
    // Clearing the category.
    const cleared = await json<EntriesBulkResult>(await bulk(s, { action: 'update', changes: [{ ids: [ids[0]], patch: { category_id: null } }] }));
    expect(cleared.entries[0]).toMatchObject({ category_id: null, category_name: null });
  });

  it("leaves another account's entries and categories alone", async () => {
    const { s, created } = await seeded();
    const other = await seeded();
    const res = await bulk(other.s, { action: 'update', changes: [{ ids: [created[0]!.id], patch: { fixed: true } }] });
    expect((await json<EntriesBulkResult>(res)).entries).toEqual([]);
    // Someone else's category id comes out as none.
    const mine = await json<EntriesBulkResult>(await bulk(s, { action: 'update', changes: [{ ids: [created[0]!.id], patch: { category_id: other.cats.Dining } }] }));
    expect(mine.entries[0]).toMatchObject({ category_id: null });
    const del = await json<EntriesBulkResult>(await bulk(other.s, { action: 'delete', ids: [created[1]!.id] }));
    expect(del.deleted).toBe(0);
    expect((await search(s, {})).count).toBe(SEED.length);
  });

  it('deletes many entries', async () => {
    const { s, created } = await seeded();
    const ids = created.slice(0, 4).map((e) => e.id);
    const res = await bulk(s, { action: 'delete', ids });
    expect(res.status).toBe(200);
    expect((await json<EntriesBulkResult>(res)).deleted).toBe(4);
    expect((await search(s, {})).count).toBe(SEED.length - 4);
  });

  it("deleting a bill's payments together steps the bill back to the earliest one", async () => {
    const s = await signup();
    const made = await api('/api/bills', { body: { amount_cents: 4_500, description: 'Swisscom', cadence: 'monthly', first_due: '2026-11-12', mode: 'ask' }, cookie: s.cookie });
    const { bill } = await json<{ bill: Bill }>(made);
    const pay = async (due: string) => (await json<{ entry: Entry }>(await api(`/api/bills/${bill.id}/pay`, { body: { due, occurred_at: '2026-10-13T17:56' }, cookie: s.cookie }))).entry;
    const nov = await pay('2026-11-12');
    const dec = await pay('2026-12-12');
    // In the order picked, oldest first: the walk still goes newest first.
    const res = await bulk(s, { action: 'delete', ids: [nov.id, dec.id] });
    expect((await json<EntriesBulkResult>(res)).deleted).toBe(2);
    const detail = await json<BillDetail>(await api(`/api/bills/${bill.id}`, { cookie: s.cookie }));
    expect(detail.bill.next_due).toBe('2026-11-12');
  });

  it('rejects empty or oversized requests', async () => {
    const s = await signup();
    const id = crypto.randomUUID();
    for (const body of [
      { action: 'delete', ids: [] },
      { action: 'update', changes: [{ ids: [id], patch: {} }] },
      { action: 'update', changes: [{ ids: ['x'], patch: { fixed: true } }] },
      { action: 'delete', ids: Array.from({ length: 1001 }, () => crypto.randomUUID()) },
      { action: 'rename', ids: [id] },
    ]) {
      const res = await bulk(s, body);
      expect(res.status).toBe(400);
    }
  });
});

describe('filtered export', () => {
  it('exports exactly what the search finds, oldest first', async () => {
    const { s, cats } = await seeded();
    const res = await api(`/api/export.csv?q=coop&c=${cats.Groceries}`, { cookie: s.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toContain('tally-filtered');
    const lines = (await res.text()).trim().split('\r\n');
    expect(lines).toHaveLength(4);
    expect(lines.slice(1).map((l) => l.split(',').slice(0, 5).join(','))).toEqual([
      '2026-07-18,17:30,124.00,CHF,Coop big shop',
      '2026-09-27,11:00,120.00,CHF,Coop weekly shop',
      '2026-10-03,11:20,96.40,CHF,Coop weekly shop',
    ]);
    // An empty q makes a range open at one end a filter too.
    const since = await api('/api/export.csv?q=&from=2026-10-01', { cookie: s.cookie });
    expect(since.status).toBe(200);
    expect((await since.text()).trim().split('\r\n')).toHaveLength(4);
  });
});
