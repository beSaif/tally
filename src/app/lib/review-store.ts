/**
 * Which weeks were reviewed ("Done · see you next Monday"), on this device, per account: the
 * Monday of each, the latest few kept. Home offers last week's review until it is in here.
 */
import { computed, signal } from '@preact/signals';
import { user } from './store';

const KEY = 'tally.reviewed';
/** Weeks remembered per account; older ones are never asked about again. */
const KEPT = 26;

type Stored = Record<string, string[]>;

function read(): Stored {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Stored) : {};
  } catch {
    return {};
  }
}

const stored = signal<Stored>(read());

/** The Mondays this account reviewed on this device. */
export const reviewedWeeks = computed<ReadonlySet<string>>(() => {
  const id = user.value?.id;
  const list = id ? stored.value[id] : undefined;
  return new Set(Array.isArray(list) ? list.filter((d) => typeof d === 'string') : []);
});

export function markReviewed(weekFrom: string): void {
  const id = user.value?.id;
  if (!id) return;
  const weeks = [...new Set([...(reviewedWeeks.value), weekFrom])].sort().slice(-KEPT);
  const next = { ...stored.value, [id]: weeks };
  stored.value = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* blocked storage: it still holds for this session */
  }
}
