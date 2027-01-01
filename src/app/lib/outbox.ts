/**
 * The offline outbox: what was captured or saved while the server or the AI could not be reached.
 * It lives in IndexedDB (blobs included), per account, until it has gone through.
 *
 * - A waiting entry: a parsed entry whose save failed offline. It carries a client id, so a retry
 *   never stores it twice (POST /api/entries is idempotent on `client_id`). Until it syncs it shows
 *   in the list as pending (ledger.ts).
 * - A kept capture: the raw text, voice note or photo whose parse failed offline, with the time it
 *   was captured. Back online, Home reads it again and opens the confirm sheet (capture.ts).
 *
 * Waiting entries flush on 'online', when the app comes back to the front, and once the outbox is
 * loaded; nothing is said when that fails offline.
 */
import { batch, computed, effect, signal, untracked } from '@preact/signals';
import type { Entry, NewEntry } from '@shared/api';
import { api, isApiError } from './api';
import { addEntries, loadCurrentMonth, offlineSince, setPendingEntries } from './ledger';
import type { PaymentCapture } from './payments';
import { categories, currency, user } from './store';
import { onAppVisible } from './visible';

export type KeptInput =
  | { mode: 'text'; text: string; payment?: PaymentCapture }
  | { mode: 'voice'; blob: Blob; durationMs: number; wave: number[] | null }
  | { mode: 'photo'; blob: Blob };

export interface KeptCapture {
  kind: 'capture';
  id: string;
  userId: string;
  /** When it was captured (ms): the parse reads it as "now", so it is when the expense happened. */
  at: number;
  input: KeptInput;
}

export type WaitingNewEntry = NewEntry & { client_id: string };

export interface WaitingEntry {
  kind: 'entry';
  id: string;
  userId: string;
  at: number;
  entry: WaitingNewEntry;
}

export type OutboxItem = KeptCapture | WaitingEntry;

/** Where items are kept; IndexedDB in the app, a Map in tests and where IndexedDB is unavailable. */
export interface OutboxStore {
  all(userId: string): Promise<OutboxItem[]>;
  put(items: readonly OutboxItem[]): Promise<void>;
  remove(ids: readonly string[]): Promise<void>;
}

export function memoryStore(): OutboxStore {
  const items = new Map<string, OutboxItem>();
  return {
    all: async (userId) => [...items.values()].filter((i) => i.userId === userId),
    put: async (list) => {
      for (const i of list) items.set(i.id, i);
    },
    remove: async (ids) => {
      for (const id of ids) items.delete(id);
    },
  };
}

const DB_NAME = 'tally-outbox';
const STORE = 'items';

function idbStore(): OutboxStore {
  let opened: Promise<IDBDatabase> | null = null;
  const db = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const run = async (mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<unknown> => {
    const tx = (await db()).transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve(req ? req.result : undefined);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  };
  return {
    all: async (userId) => ((await run('readonly', (s) => s.getAll())) as OutboxItem[]).filter((i) => i.userId === userId),
    put: async (list) => {
      await run('readwrite', (s) => {
        for (const i of list) s.put(i);
      });
    },
    remove: async (ids) => {
      await run('readwrite', (s) => {
        for (const id of ids) s.delete(id);
      });
    },
  };
}

/** IndexedDB when it works; else this session's memory (better than nothing). */
function defaultStore(): OutboxStore {
  const fallback = memoryStore();
  const idb = typeof indexedDB === 'undefined' ? null : idbStore();
  let broken = !idb;
  const pick = async <T>(fn: (s: OutboxStore) => Promise<T>): Promise<T> => {
    if (!broken && idb) {
      try {
        return await fn(idb);
      } catch {
        broken = true;
      }
    }
    return fn(fallback);
  };
  return { all: (u) => pick((s) => s.all(u)), put: (l) => pick((s) => s.put(l)), remove: (ids) => pick((s) => s.remove(ids)) };
}

let store: OutboxStore = defaultStore();

/** Tests swap the storage. */
export function setOutboxStore(s: OutboxStore): void {
  store = s;
}

/** This account's outbox, oldest first. */
export const outbox = signal<readonly OutboxItem[]>([]);
/** It has been read from storage for the signed-in account. */
export const outboxReady = signal(false);
export const keptCaptures = computed(() => outbox.value.filter((i): i is KeptCapture => i.kind === 'capture'));
export const waitingEntries = computed(() => outbox.value.filter((i): i is WaitingEntry => i.kind === 'entry'));
/** What "Waiting · N" counts: entries to sync and captures to read. */
export const waitingCount = computed(() => outbox.value.length);

const byTime = (a: OutboxItem, b: OutboxItem) => a.at - b.at;

let loadGen = 0;
effect(() => {
  const id = user.value?.id ?? null;
  const gen = ++loadGen;
  outbox.value = [];
  outboxReady.value = false;
  if (!id) return;
  void store
    .all(id)
    .catch(() => [] as OutboxItem[])
    .then((items) => {
      if (gen !== loadGen) return;
      outbox.value = [...items].sort(byTime);
      outboxReady.value = true;
      void flushEntries();
    });
});

/** A waiting entry as the list shows it until the server has it: its id is the client id. */
export function pendingEntryOf(item: WaitingEntry, home: string, names: ReadonlyMap<string, string>): Entry {
  const e = item.entry;
  const cur = e.currency ?? home;
  const categoryId = e.category_id ?? null;
  return {
    id: item.id,
    amount_cents: e.amount_cents,
    currency: cur,
    home_cents: cur === home ? e.amount_cents : null,
    description: e.description,
    category_id: categoryId,
    category_name: (categoryId && names.get(categoryId)) || null,
    occurred_at: e.occurred_at,
    note: e.note ?? null,
    source: e.source,
    bill_id: null,
    fixed: e.fixed ?? false,
    ...(e.items ? { items: e.items } : {}),
    created_at: item.at,
    updated_at: item.at,
  };
}

effect(() => {
  const names = new Map(categories.value.map((c) => [c.id, c.name]));
  const home = currency.value;
  const list = waitingEntries.value.map((i) => pendingEntryOf(i, home, names));
  // Placing them reads and writes the months: that must not make this effect run again.
  untracked(() => setPendingEntries(list));
});

export function newClientId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
  }
}

async function add(items: OutboxItem[]): Promise<void> {
  if (items.length === 0) return;
  outbox.value = [...outbox.value, ...items].sort(byTime);
  await store.put(items).catch(() => undefined);
}

/** Entries whose save failed offline: they wait, shown as pending, and sync when the connection is back. */
export async function queueEntries(entries: readonly WaitingNewEntry[]): Promise<void> {
  const u = user.value;
  if (!u) return;
  const at = Date.now();
  await add(entries.map((entry, i) => ({ kind: 'entry', id: entry.client_id, userId: u.id, at: at + i, entry })));
}

/** A capture the AI could not read offline; returns its id. */
export async function keepCapture(input: KeptInput, at: number): Promise<string | null> {
  const u = user.value;
  if (!u) return null;
  const id = newClientId();
  await add([{ kind: 'capture', id, userId: u.id, at, input }]);
  return id;
}

export async function dropFromOutbox(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const gone = new Set(ids);
  outbox.value = outbox.value.filter((i) => !gone.has(i.id));
  await store.remove(ids).catch(() => undefined);
}

const online = () => typeof navigator === 'undefined' || navigator.onLine !== false;

let flushing: Promise<number> | null = null;

async function sendEntries(): Promise<number> {
  let sent = 0;
  while (online()) {
    const chunk = waitingEntries.value.slice(0, 50);
    if (chunk.length === 0) break;
    let saved: Entry[];
    try {
      ({ entries: saved } = await api.createEntries(
        chunk.map((i) => i.entry),
        { quietOffline: true },
      ));
    } catch (err) {
      // Offline or a server hiccup: they stay and go next time. The session gone: the API logs out.
      if (!isApiError(err) || err.code !== 'validation') break;
      // The server will never take these as they are (it should not happen: they were checked
      // before saving). Keeping them would block the rest forever.
      await dropFromOutbox(chunk.map((i) => i.id));
      continue;
    }
    const ids = new Set(chunk.map((i) => i.id));
    // In one step, so the totals never count an entry twice (pending copy + server copy).
    batch(() => {
      addEntries(saved, { fresh: false });
      outbox.value = outbox.value.filter((i) => !ids.has(i.id));
    });
    await store.remove([...ids]).catch(() => undefined);
    sent += chunk.length;
  }
  return sent;
}

/** Sends the waiting entries (50 at a time); returns how many went through. Quiet when offline. */
export function flushEntries(): Promise<number> {
  // `finally` runs after the assignment even when nothing was waiting (no await at all).
  flushing ??= sendEntries().finally(() => {
    flushing = null;
  });
  return flushing;
}

let started = false;

/** Flush on 'online' and whenever the app comes back to the front (main.tsx calls this once). */
export function initOutbox(): void {
  if (started) return;
  started = true;
  window.addEventListener('online', () => {
    void flushEntries();
    // Any screen showing the offline copy (All entries, Transactions): fetch it again, so
    // "Offline · last updated" does not stay after the connection is back.
    if (offlineSince.value !== null) void loadCurrentMonth();
  });
  onAppVisible(() => void flushEntries());
}
