/**
 * Shared costs in the app: what people owe (Home's "Marc owes you 128.40 ›" line and its sheet),
 * and the Split control's arithmetic. A draft's amount is always the person's own share; turning
 * Split on halves it, and changing what the other person owes moves money between the two shares
 * while their total stays the same.
 */
import { signal } from '@preact/signals';
import type { Entry, SharedBalance } from '@shared/api';
import { parseAmount } from '@shared/money';
import { cleanName, halve, nameKey } from '@shared/split';
import { api } from './api';
import { amountInputValue } from './format';
import { months } from './ledger';

/** The Split control of a draft (confirm and edit sheets). */
export interface SplitDraft {
  on: boolean;
  /** Who owes the person; required once on. */
  name: string;
  /** What they owe, as typed. */
  owed: string;
  /** Half each, or an amount the person typed. */
  mode: 'half' | 'custom';
  /** A saved share that "Settled" already cleared (edit sheet). */
  settled?: boolean;
}

export const NO_SPLIT: SplitDraft = { on: false, name: '', owed: '', mode: 'half' };

/** Open balances, the biggest first; null until loaded. */
export const balances = signal<SharedBalance[] | null>(null);

let loading: Promise<void> | null = null;

export function loadBalances(): Promise<void> {
  loading ??= api
    .shared()
    .then((res) => {
      balances.value = res.balances;
    })
    .catch(() => undefined)
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** "Settled": clears what this person owes. */
export async function settle(name: string): Promise<void> {
  await api.settleShared({ name });
  balances.value = (balances.value ?? []).filter((b) => nameKey(b.name) !== nameKey(name));
}

/** People the person shared with lately, for the name chips: open balances first, then the ledger's. */
export function recentNames(limit = 4): string[] {
  const seen = new Map<string, string>();
  const add = (name: string | null | undefined) => {
    const clean = cleanName(name);
    if (clean && !seen.has(nameKey(clean))) seen.set(nameKey(clean), clean);
  };
  for (const b of balances.value ?? []) add(b.name);
  for (const block of months.value) for (const e of block.entries) add(e.split_with);
  return [...seen.values()].slice(0, limit);
}

/** A parsed or saved split as the control holds it. */
export function splitDraftOf(mineCents: number, name: string | null | undefined, owedCents: number | undefined): SplitDraft {
  const clean = cleanName(name);
  const owed = owedCents ?? 0;
  if (!clean || owed <= 0) return NO_SPLIT;
  return { on: true, name: clean, owed: amountInputValue(owed), mode: halve(mineCents + owed).owed === owed ? 'half' : 'custom' };
}

export function splitOfEntry(e: Entry): SplitDraft {
  const split = splitDraftOf(e.amount_cents, e.split_with, e.owed_cents);
  return split.on && e.settled_at != null ? { ...split, settled: true } : split;
}

const cents = (text: string): number => parseAmount(text) ?? 0;

/** What the two shares add up to. */
export const splitTotal = (amount: string, split: SplitDraft): number => cents(amount) + (split.on ? cents(split.owed) : 0);

/** Split on: half each of what was the person's amount. Off: it all comes back to them. */
export function toggleSplit(amount: string, split: SplitDraft, on: boolean): { amount: string; split: SplitDraft } {
  if (on === split.on) return { amount, split };
  if (!on) return { amount: amountInputValue(splitTotal(amount, split)), split: { ...split, on: false } };
  const { mine, owed } = halve(cents(amount));
  return { amount: amountInputValue(mine), split: { ...split, on: true, owed: amountInputValue(owed), mode: 'half' } };
}

/** "½": the total shared evenly again. */
export function halfSplit(amount: string, split: SplitDraft): { amount: string; split: SplitDraft } {
  const { mine, owed } = halve(splitTotal(amount, split));
  return { amount: amountInputValue(mine), split: { ...split, owed: amountInputValue(owed), mode: 'half' } };
}

/** A typed amount owed: it comes out of the person's share, as long as it fits in the total. */
export function owedSplit(amount: string, split: SplitDraft, owedText: string): { amount: string; split: SplitDraft } {
  const total = splitTotal(amount, split);
  const owed = parseAmount(owedText);
  const next = { ...split, owed: owedText, mode: 'custom' as const };
  if (owed === null || owed > total) return { amount, split: next };
  return { amount: amountInputValue(total - owed), split: next };
}

/** What is wrong with a split before saving, if anything. */
export function splitProblem(split: SplitDraft | undefined): 'capture.splitName' | 'capture.splitOwed' | null {
  if (!split?.on) return null;
  if (!cleanName(split.name)) return 'capture.splitName';
  const owed = parseAmount(split.owed);
  if (owed === null || owed <= 0 || owed > 1_000_000_000) return 'capture.splitOwed';
  return null;
}

/** The API fields of a split (none when off). */
export function splitFields(split: SplitDraft | undefined): { split_with: string | null; owed_cents: number } {
  return split?.on ? { split_with: cleanName(split.name), owed_cents: parseAmount(split.owed) ?? 0 } : { split_with: null, owed_cents: 0 };
}
