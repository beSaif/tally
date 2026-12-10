/**
 * One toast at a time (spec §3.9). A sticky toast (e.g. "Update ready") that a newer toast covers
 * comes back once that one goes, so none is ever lost.
 */
import { signal } from '@preact/signals';

export interface Toast {
  id: number;
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  sticky: boolean;
  /** Shown at the top of the screen instead of above the composer, clear of the newest rows. */
  top: boolean;
  /** When it was shown (performance.now(): a monotonic clock, unlike the wall clock). */
  shownAt: number;
}

export interface ToastInput {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
  /** Milliseconds; ignored for sticky toasts. */
  duration?: number;
  sticky?: boolean;
  /** At the top of the screen: for an offer that should not cover what was just added. */
  top?: boolean;
}

export const toast = signal<Toast | null>(null);

let nextId = 1;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Sticky toasts covered by a newer toast, the most recently covered last. */
let parked: Toast[] = [];

export function showToast(input: ToastInput): number {
  clearTimeout(timer);
  const current = toast.value;
  // A transient toast is simply replaced; a sticky one waits underneath.
  if (current?.sticky) parked.push(current);
  const item: Toast = {
    id: nextId++,
    text: input.text,
    sticky: input.sticky ?? false,
    top: input.top ?? false,
    shownAt: performance.now(),
    ...(input.actionLabel ? { actionLabel: input.actionLabel } : {}),
    ...(input.onAction ? { onAction: input.onAction } : {}),
  };
  toast.value = item;
  if (!item.sticky) timer = setTimeout(() => dismissToast(item.id), input.duration ?? 4500);
  return item.id;
}

/** Hides the toast with this id (or whatever is shown); the sticky toast it covered returns. */
export function dismissToast(id?: number): void {
  const current = toast.value;
  if (!current || (id !== undefined && current.id !== id)) {
    // Not on screen: if it is waiting underneath, it should not come back.
    if (id !== undefined) parked = parked.filter((p) => p.id !== id);
    return;
  }
  clearTimeout(timer);
  toast.value = parked.pop() ?? null;
}

/**
 * A toast shown this recently is about the move being made (e.g. "Bill stopped" as its page
 * closes), so a route change keeps it; an older one belongs to the screen being left.
 */
export const NAVIGATION_GRACE_MS = 1000;

/**
 * On a route change: hides a transient toast that was shown on the screen being left, so it
 * does not cover the next one. Sticky toasts ("Update ready") stay.
 */
export function dismissOnNavigate(now = performance.now()): void {
  const current = toast.value;
  if (!current || current.sticky || now - current.shownAt < NAVIGATION_GRACE_MS) return;
  dismissToast(current.id);
}
