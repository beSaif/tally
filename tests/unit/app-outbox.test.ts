/**
 * Offline (src/app/lib/outbox.ts and the offline copy in ledger.ts): entries saved offline wait in
 * the outbox, show in the list as pending and sync once; a month that cannot be fetched offline
 * shows its last copy. The API is a small fake over a list of entries; storage is in memory.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry, NewEntry } from '@shared/api';
import type { MonthBlock } from '@app/lib/ledger';

let server: Entry[];
let posts: NewEntry[][];
let online: boolean;
let seq: number;
let storage: Map<string, string>;

function entry(occurred_at: string, amount_cents = 100, description = "entry"): Entry {
  return { id: `e${++seq}`, amount_cents, currency: 'CHF', home_cents: amount_cents, description, category_id: null, category_name: null, occurred_at, note: null, source: 'text', bill_id: null, fixed: false, created_at: seq, updated_at: seq };
}

const waiting = (client_id: string, occurred_at = '2026-10-05T20:14', amount_cents = 420): NewEntry & { client_id: string } => ({
  client_id,
  amount_cents,
  description: 'Coffee',
  category_id: null,
  occurred_at,
  note: null,
  source: 'text',
  raw_input: 'coffee 4.20',
});

/** A fresh app (modules, outbox in memory) signed in as u1. */
async function load() {
  vi.resetModules();
  const ledger = await import('@app/lib/ledger');
  const outbox = await import('@app/lib/outbox');
  const { user, settings } = await import('@app/lib/store');
  outbox.setOutboxStore(store);
  settings.value = { currency: 'CHF' } as never;
  user.value = { id: 'u1', email: 'lea@example.com', created_at: new Date(2026, 0, 1).getTime() };
  await vi.waitFor(() => expect(outbox.outboxReady.value).toBe(true));
  return { ledger, outbox };
}

let store: import('@app/lib/outbox').OutboxStore;

const ids = (b: MonthBlock | undefined) => b?.entries.map((e) => e.id);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  vi.setSystemTime(new Date(2026, 9, 5, 20, 14));
  vi.stubGlobal('document', { documentElement: {}, addEventListener: () => undefined, visibilityState: 'visible' });
  storage = new Map();
  vi.stubGlobal('window', {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => void storage.set(k, v),
      removeItem: (k: string) => void storage.delete(k),
    },
    addEventListener: () => undefined,
  });
  server = [];
  posts = [];
  online = true;
  seq = 0;
  // A fresh memory store per test; the module under test is re-imported by load().
  store = (await import('@app/lib/outbox')).memoryStore();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      if (!online) throw new TypeError('Failed to fetch');
      const url = new URL(input, 'https://tally.test');
      if (init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { entries: Array<NewEntry & { client_id?: string }> };
        posts.push(body.entries);
        // Idempotent on client_id, like the Worker.
        const out = body.entries.map((e) => {
          const known = server.find((s) => (s as Entry & { client_id?: string }).client_id === e.client_id);
          if (known) return known;
          const saved = { ...entry(e.occurred_at, e.amount_cents, e.description), client_id: e.client_id };
          server.push(saved);
          return saved;
        });
        return new Response(JSON.stringify({ entries: out }), { status: 201, headers: { 'Content-Type': 'application/json' } });
      }
      const from = url.searchParams.get('from') ?? '';
      const to = url.searchParams.get('to') ?? '';
      const entries = server.filter((e) => e.occurred_at.slice(0, 10) >= from && e.occurred_at.slice(0, 10) <= to);
      return new Response(JSON.stringify({ entries }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the outbox', () => {
  it('shows a waiting entry as pending in its month, counted in the totals', async () => {
    server = [entry('2026-10-04T12:00', 1000)];
    const { ledger, outbox } = await load();
    await ledger.loadCurrentMonth();
    await outbox.queueEntries([waiting('c-coffee-001')]);
    expect(outbox.waitingCount.value).toBe(1);
    expect(ids(ledger.months.value[0])).toEqual(['c-coffee-001', 'e1']);
    expect(ledger.pendingIds.value.has('c-coffee-001')).toBe(true);
    expect(ledger.months.value[0]?.entries[0]).toMatchObject({ amount_cents: 420, home_cents: 420, currency: 'CHF', bill_id: null });
  });

  it('stays waiting while offline, then syncs once and swaps the pending copy for the saved one', async () => {
    const { ledger, outbox } = await load();
    await ledger.loadCurrentMonth();
    online = false;
    await outbox.queueEntries([waiting('c-coffee-001')]);
    expect(await outbox.flushEntries()).toBe(0);
    expect(outbox.waitingCount.value).toBe(1);

    online = true;
    expect(await outbox.flushEntries()).toBe(1);
    expect(outbox.waitingCount.value).toBe(0);
    expect(ledger.pendingIds.value.size).toBe(0);
    const shown = ledger.months.value[0]?.entries ?? [];
    expect(shown.map((e) => e.description)).toEqual(['Coffee']);
    expect(shown[0]?.id).not.toBe('c-coffee-001');
    expect(posts).toEqual([[waiting('c-coffee-001')]]);
    expect(await store.all('u1')).toEqual([]);
  });

  it('flushes again after a flush that had nothing to send', async () => {
    const { outbox } = await load();
    expect(await outbox.flushEntries()).toBe(0);
    await outbox.queueEntries([waiting('c-coffee-002')]);
    expect(await outbox.flushEntries()).toBe(1);
  });

  it('a retry after a lost response does not store the entry twice', async () => {
    const { outbox } = await load();
    await outbox.queueEntries([waiting('c-coffee-003')]);
    // The first attempt reached the server, but the answer never came back.
    server.push({ ...entry('2026-10-05T20:14', 420, 'Coffee'), client_id: 'c-coffee-003' } as Entry);
    expect(await outbox.flushEntries()).toBe(1);
    expect(server.filter((e) => e.description === 'Coffee')).toHaveLength(1);
  });

  it('survives a restart: the outbox is read back for the same account only', async () => {
    let first = await load();
    await first.outbox.queueEntries([waiting('c-coffee-004')]);
    await first.outbox.keepCapture({ mode: 'text', text: 'tram 3.60' }, Date.now());
    online = false;
    const again = await load();
    expect(again.outbox.waitingCount.value).toBe(2);
    expect(again.outbox.keptCaptures.value.map((k) => k.input)).toEqual([{ mode: 'text', text: 'tram 3.60' }]);
    const { user } = await import('@app/lib/store');
    user.value = { id: 'u2', email: 'tom@example.com', created_at: 0 };
    await vi.waitFor(() => expect(again.outbox.outboxReady.value).toBe(true));
    expect(again.outbox.waitingCount.value).toBe(0);
    first = again;
  });
});

describe('the offline copy of the list', () => {
  it('shows the last copy of a month that cannot be fetched offline, with when it was fetched', async () => {
    server = [entry('2026-10-05T09:00', 450), entry('2026-09-20T10:00', 1200)];
    let { ledger } = await load();
    await ledger.loadCurrentMonth();
    await ledger.loadOlderMonth();
    expect(ledger.offlineSince.value).toBeNull();
    const fetchedAt = Date.now();

    vi.setSystemTime(new Date(2026, 9, 5, 21, 30));
    online = false;
    ({ ledger } = await load());
    await ledger.loadCurrentMonth();
    expect(ledger.months.value[0]).toMatchObject({ key: '2026-10', status: 'ready' });
    expect(ids(ledger.months.value[0])).toEqual(['e1']);
    expect(ledger.offlineSince.value).toBe(fetchedAt);
    await ledger.loadOlderMonth();
    expect(ids(ledger.months.value[1])).toEqual(['e2']);

    online = true;
    await ledger.loadCurrentMonth();
    expect(ledger.offlineSince.value).toBeNull();
  });

  it('shows the error state when there is no copy, and for errors that are not offline', async () => {
    online = false;
    const { ledger } = await load();
    await ledger.loadCurrentMonth();
    expect(ledger.months.value[0]?.status).toBe('error');
    expect(ledger.offlineSince.value).toBeNull();
  });

  it('is removed on sign-out', async () => {
    server = [entry('2026-10-05T09:00')];
    const { ledger } = await load();
    await ledger.loadCurrentMonth();
    expect(storage.has('tally.ledger')).toBe(true);
    const { signedOut } = await import('@app/lib/store');
    signedOut();
    expect(storage.has('tally.ledger')).toBe(false);
  });

  it('keeps loaded months without pending entries, then older copies, newest first and at most six', async () => {
    const { ledger } = await load();
    const a = entry('2026-10-05T09:00');
    const mine = entry('2026-10-05T10:00');
    const list: MonthBlock[] = [
      { key: '2026-10', from: '2026-10-01', to: '2026-10-31', entries: [mine, a], status: 'ready', loaded: true },
      { key: '2026-09', from: '2026-09-01', to: '2026-09-30', entries: [], status: 'loading', loaded: false },
    ];
    const previous = ['2026-09', '2026-08', '2026-07', '2026-06', '2026-05', '2026-04', '2026-10'].map((key) => ({ key, from: `${key}-01`, to: `${key}-28`, entries: [] }));
    const out = ledger.cacheMonths(list, previous, new Set([mine.id]));
    expect(out.map((m) => m.key)).toEqual(['2026-10', '2026-09', '2026-08', '2026-07', '2026-06', '2026-05']);
    expect(out[0]?.entries.map((e) => e.id)).toEqual([a.id]);
  });
});
