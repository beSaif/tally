/**
 * Today's local date as a signal, so what depends on it (the weekly allowance, the month line)
 * moves on at midnight while the app stays open, and when it comes back to the front on a new day.
 */
import { signal } from '@preact/signals';
import { msToNextDay, todayLocal } from './format';
import { onAppVisible } from './visible';

export const today = signal(todayLocal());

function refresh(): void {
  const now = todayLocal();
  if (now !== today.value) today.value = now;
}

function tick(): void {
  refresh();
  // A second past midnight, so the clock has surely turned; then again at the next one.
  setTimeout(tick, msToNextDay(new Date()) + 1000);
}

if (typeof window !== 'undefined') {
  setTimeout(tick, msToNextDay(new Date()) + 1000);
  onAppVisible(refresh, 0);
}
