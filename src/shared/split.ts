/**
 * Shared costs: "dinner 92, half for Marc" is 46 of the person's own (the entry's amount) and 46
 * owed by Marc. Pure helpers used by the Worker (balances) and the app (the Split control).
 */
import type { Entry, SharedBalance } from './api';

/** A name as balances compare it: trimmed, spaces collapsed, case and accents ignored. */
export function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** A name as it is stored: trimmed and spaces collapsed; empty means "not shared". */
export function cleanName(name: string | null | undefined): string | null {
  const clean = (name ?? '').trim().replace(/\s+/g, ' ');
  return clean ? clean : null;
}

/** Half each: the other person owes the lower half, so an odd cent stays with the one who paid. */
export function halve(totalCents: number): { mine: number; owed: number } {
  const owed = Math.floor(totalCents / 2);
  return { mine: totalCents - owed, owed };
}

/**
 * What an entry's owed part counts for in the person's currency: the same rate as its own share
 * (home_cents / amount_cents) when it was paid in another currency and a rate is known.
 */
export function owedHomeCents(e: Pick<Entry, 'currency' | 'amount_cents' | 'home_cents' | 'owed_cents'>, home: string): number {
  const owed = e.owed_cents ?? 0;
  if (e.currency === home || e.home_cents == null || e.amount_cents <= 0) return owed;
  return Math.round((owed * e.home_cents) / e.amount_cents);
}

/** True while an entry still has something owed on it. */
export const isOpenShare = (e: Pick<Entry, 'split_with' | 'owed_cents' | 'settled_at'>): boolean =>
  !!cleanName(e.split_with) && (e.owed_cents ?? 0) > 0 && e.settled_at == null;

/**
 * Open shared entries (newest first) → one balance per person, the biggest first. A person keeps
 * the spelling of their newest entry.
 */
export function balancesOf(entries: readonly Entry[], home: string): SharedBalance[] {
  const byKey = new Map<string, SharedBalance>();
  for (const e of entries) {
    if (!isOpenShare(e)) continue;
    const name = cleanName(e.split_with) as string;
    const key = nameKey(name);
    const b = byKey.get(key) ?? { name, owed_cents: 0, entries: [] };
    b.owed_cents += owedHomeCents(e, home);
    b.entries.push(e);
    byKey.set(key, b);
  }
  return [...byKey.values()].sort((a, b) => b.owed_cents - a.owed_cents || a.name.localeCompare(b.name));
}
