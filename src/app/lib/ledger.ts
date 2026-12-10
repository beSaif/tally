/**
 * The home list: the current month, plus earlier months loaded on demand ("SHOW SEPTEMBER →").
 * The loaded months are contiguous, newest first. Entries created in this session are flagged
 * `fresh` for the 1.5s highlight.
 *
 * Offline: the loaded months are kept in localStorage, so a month that cannot be fetched shows its
 * last copy (with `offlineSince`, when it was last fetched) instead of the error state. Entries
 * saved offline wait in the outbox (outbox.ts); until they sync they are shown as `pending` here.
 */
import { computed, effect, signal } from '@preact/signals';
import type { Entry } from '@shared/api';
import { addMonths, monthRange, toLocalDay } from '@shared/dates';
import { api, isApiError } from './api';
import { dayOf, monthKeyOf, sortEntries, todayLocal } from './format';
import { user } from './store';

export interface MonthBlock {
  key: string; // 'YYYY-MM'
  from: string;
  to: string;
  entries: Entry[];
  status: 'loading' | 'ready' | 'error';
  /** It has loaded from the server at least once: until then it may hold only entries saved here. */
  loaded: boolean;
}

export const months = signal<MonthBlock[]>([]);
export const freshIds = signal<ReadonlySet<string>>(new Set());
/** Entries saved on this device that have not reached the server yet (their id is the client id). */
export const pendingEntries = signal<readonly Entry[]>([]);
export const pendingIds = computed<ReadonlySet<string>>(() => new Set(pendingEntries.value.map((e) => e.id)));
/** When the months shown were last fetched, while the server cannot be reached; null when online. */
export const offlineSince = signal<number | null>(null);
/** When a month was last fetched in this session (0: not yet). */
let syncedAt = 0;
/**
 * The earliest day of an entry saved here into a month older than every loaded one. "SHOW …" keeps
 * going down to that month even where the account's age and empty months would stop it.
 */
const savedBefore = signal<string | null>(null);

/** Bumped on reset so a response for a previous account or month is dropped. */
let generation = 0;

function reset(): void {
  generation++;
  months.value = [];
  freshIds.value = new Set();
  savedBefore.value = null;
  offlineSince.value = null;
  syncedAt = 0;
}

let lastUserId: string | null | undefined;
effect(() => {
  const id = user.value?.id ?? null;
  if (id !== lastUserId) {
    // Signed out (or the account was deleted): its entries do not stay on the device.
    if (lastUserId && id === null) removeCache();
    lastUserId = id;
    reset();
  }
});

// ---------------------------------------------------------------- the offline copy

const CACHE_KEY = 'tally.ledger';
/** Months kept for offline use, newest first. */
export const CACHED_MONTHS = 6;

interface CachedMonth {
  key: string;
  from: string;
  to: string;
  entries: Entry[];
}
interface LedgerCache {
  user: string;
  syncedAt: number;
  months: CachedMonth[];
}

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function readCache(userId: string): LedgerCache | null {
  try {
    const parsed = JSON.parse(storage()?.getItem(CACHE_KEY) ?? 'null') as LedgerCache | null;
    return parsed && parsed.user === userId && Array.isArray(parsed.months) ? parsed : null;
  } catch {
    return null;
  }
}

function removeCache(): void {
  try {
    storage()?.removeItem(CACHE_KEY);
  } catch {
    /* blocked storage */
  }
}

/**
 * What the offline copy should hold: the months loaded from the server (pending entries left out:
 * the outbox keeps those), then older copies not loaded now, newest first and at most CACHED_MONTHS.
 */
export function cacheMonths(list: readonly MonthBlock[], previous: readonly CachedMonth[], pending: ReadonlySet<string>): CachedMonth[] {
  const loaded = list
    .filter((b) => b.loaded && b.status === 'ready')
    .map((b) => ({ key: b.key, from: b.from, to: b.to, entries: b.entries.filter((e) => !pending.has(e.id)) }));
  const keys = new Set(loaded.map((b) => b.key));
  return [...loaded, ...previous.filter((b) => !keys.has(b.key))].sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0)).slice(0, CACHED_MONTHS);
}

// Keep the copy in step with what is shown (saves, edits and deletes included), once something
// has been fetched in this session: a cold start offline does not rewrite it.
effect(() => {
  const list = months.value;
  const pending = pendingIds.value;
  const id = user.value?.id;
  if (!id || syncedAt === 0) return;
  const previous = readCache(id);
  const value: LedgerCache = { user: id, syncedAt: Math.max(syncedAt, previous?.syncedAt ?? 0), months: cacheMonths(list, previous?.months ?? [], pending) };
  try {
    storage()?.setItem(CACHE_KEY, JSON.stringify(value));
  } catch {
    /* quota or blocked storage: the list still works online */
  }
});

/** A month's entries with this device's pending ones that fall in it (not yet in the server's list). */
function withPending(entries: readonly Entry[], from: string, to: string): Entry[] {
  const have = new Set(entries.map((e) => e.id));
  const mine = pendingEntries.value.filter((e) => !have.has(e.id) && dayOf(e.occurred_at) >= from && dayOf(e.occurred_at) <= to);
  return sortEntries([...entries, ...mine]);
}

function patchBlock(key: string, fn: (b: MonthBlock) => MonthBlock): void {
  months.value = months.value.map((b) => (b.key === key ? fn(b) : b));
}

async function fill(key: string, from: string, to: string): Promise<void> {
  const gen = generation;
  try {
    const { entries } = await api.listEntries(from, to);
    if (gen !== generation) return;
    syncedAt = Date.now();
    offlineSince.value = null;
    patchBlock(key, (b) => ({ ...b, entries: withPending(entries, from, to), status: 'ready', loaded: true }));
  } catch (err) {
    if (gen !== generation) return;
    const offline = isApiError(err) && err.code === 'offline';
    const cache = offline && user.value ? readCache(user.value.id) : null;
    const copy = cache?.months.find((m) => m.key === key);
    if (offline) offlineSince.value = syncedAt || cache?.syncedAt || offlineSince.value;
    // Keep what we had on a failed refresh; offline, a first load shows the last copy; else the error state.
    patchBlock(key, (b) => {
      if (b.status === 'ready') return b;
      if (copy) return { ...b, entries: withPending(copy.entries, from, to), status: 'ready', loaded: true };
      return { ...b, status: 'error' };
    });
  }
}

/**
 * Loads (or refreshes) the current month. When the month has turned since the list was loaded (the
 * app stayed open into it), the new month goes on top and the months already loaded stay; a month
 * that does not directly follow them (a long pause, a changed clock) replaces the list.
 */
export async function loadCurrentMonth(): Promise<void> {
  const today = todayLocal();
  const { from, to } = monthRange(today);
  const key = monthKeyOf(today);
  const list = months.value;
  if (list[0]?.key !== key) {
    const follows = list[0]?.key === monthKeyOf(addMonths(from, -1));
    if (!follows) generation++;
    months.value = [{ key, from, to, entries: [], status: 'loading', loaded: false }, ...(follows ? list : [])];
  }
  await fill(key, from, to);
}

/** Appends the month before the last loaded one. */
export async function loadOlderMonth(): Promise<void> {
  const list = months.value;
  const last = list[list.length - 1];
  if (!last || last.status === 'loading') return;
  const { from, to } = monthRange(addMonths(last.from, -1));
  const key = monthKeyOf(from);
  months.value = [...list, { key, from, to, entries: [], status: 'loading', loaded: false }];
  await fill(key, from, to);
}

/** First day of the month that "SHOW … →" would load next, or null. */
export const nextOlderMonth = computed<string | null>(() => {
  const list = months.value;
  const last = list[list.length - 1];
  if (!last || last.status !== 'ready') return null;
  const candidate = monthRange(addMonths(last.from, -1)).from;
  const created = user.value ? monthRange(toLocalDay(new Date(user.value.created_at))).from : candidate;
  const saved = savedBefore.value;
  // Before the account existed only backdated entries can exist: keep going while months have data,
  // and down to the month of an entry saved here that no loaded month holds.
  if (candidate >= created || last.entries.length > 0 || (saved !== null && monthKeyOf(saved) <= monthKeyOf(candidate))) return candidate;
  return null;
});

const withoutId = (list: readonly MonthBlock[], id: string): MonthBlock[] =>
  list.map((b) => (b.entries.some((e) => e.id === id) ? { ...b, entries: b.entries.filter((e) => e.id !== id) } : b));

export interface Placement {
  list: MonthBlock[];
  /** Some entry falls after the newest loaded month (the month has turned, or a future month). */
  newer: boolean;
  /** The earliest day among entries older than every loaded month, else null. */
  oldest: string | null;
}

/**
 * Puts saved entries into the loaded month that holds their day, dropping any earlier copy (an edit
 * can move an entry to another day or month). The loaded months are contiguous, so an entry none of
 * them holds is newer or older than all of them: it is reported, not dropped.
 */
export function placeEntries(list: readonly MonthBlock[], saved: readonly Entry[]): Placement {
  let next = [...list];
  let newer = false;
  let oldest: string | null = null;
  for (const entry of saved) {
    next = withoutId(next, entry.id);
    const day = dayOf(entry.occurred_at);
    const at = next.findIndex((b) => day >= b.from && day <= b.to);
    if (at >= 0) next = next.map((b, i) => (i === at ? { ...b, entries: sortEntries([...b.entries, entry]) } : b));
    else if (!next[0] || day > next[0].to) newer = true;
    else if (oldest === null || day < oldest) oldest = day;
  }
  return { list: next, newer, oldest };
}

/** Shows saved entries where they belong, so the list and its totals match the server. */
function place(saved: readonly Entry[]): void {
  const { list, newer, oldest } = placeEntries(months.value, saved);
  months.value = list;
  // An older month is not loaded yet: make sure "SHOW …" leads there.
  if (oldest !== null && (savedBefore.value === null || oldest < savedBefore.value)) savedBefore.value = oldest;
  // A newer one means the month has turned since the list was loaded: the new month goes on top
  // (loadCurrentMonth adds it before its first await) and shows the entry at once; its load brings
  // the rest from the server. An entry in a future month waits for its month, like the list does.
  if (newer && months.value[0]?.key !== monthKeyOf(todayLocal())) {
    const loading = loadCurrentMonth();
    months.value = placeEntries(months.value, saved).list;
    void loading;
  }
}

let freshTimer: ReturnType<typeof setTimeout> | undefined;

export function addEntries(created: readonly Entry[], opts: { fresh?: boolean } = {}): void {
  place(created);
  if (opts.fresh ?? true) {
    freshIds.value = new Set([...freshIds.value, ...created.map((e) => e.id)]);
    clearTimeout(freshTimer);
    // Drop the flag after the CSS animation so a later re-render does not replay it.
    freshTimer = setTimeout(() => (freshIds.value = new Set()), 1700);
  }
}

/**
 * The entries waiting in the outbox, shown in the months that hold them. Those no longer waiting
 * (synced, or dropped) leave the list; the server's copy comes in through addEntries.
 */
export function setPendingEntries(list: readonly Entry[]): void {
  const keep = new Set(list.map((e) => e.id));
  let next = months.value;
  for (const e of pendingEntries.value) if (!keep.has(e.id)) next = withoutId(next, e.id);
  months.value = next;
  pendingEntries.value = list;
  if (list.length > 0) place(list);
}

export function replaceEntry(entry: Entry): void {
  place([entry]);
}

export function removeEntry(id: string): void {
  months.value = withoutId(months.value, id);
}

/** After a bulk change: each entry where it belongs now. */
export function replaceEntries(entries: readonly Entry[]): void {
  if (entries.length) place(entries);
}

export function removeEntries(ids: readonly string[]): void {
  const gone = new Set(ids);
  months.value = months.value.map((b) => (b.entries.some((e) => gone.has(e.id)) ? { ...b, entries: b.entries.filter((e) => !gone.has(e.id)) } : b));
}

export function findEntry(id: string): Entry | undefined {
  for (const b of months.value) {
    const e = b.entries.find((x) => x.id === id);
    if (e) return e;
  }
  return undefined;
}
