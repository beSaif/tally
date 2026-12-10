/**
 * The confirm sheet asks once whether a large entry or rent is a fixed cost (lib/allowance-view.ts
 * `looksLikeFixedCost`). Once answered, or saved while it was asked, it is not asked again on this
 * device. A per-device convenience: lost with the site's data, it is only asked once more.
 */
import { signal } from '@preact/signals';

const KEY = 'tally.fixedNudge';

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

/** The question was asked (answered, or the entry saved while it showed). */
export const fixedNudgeAsked = signal<boolean>(read());

export function markFixedNudgeAsked(): void {
  fixedNudgeAsked.value = true;
  try {
    window.localStorage.setItem(KEY, '1');
  } catch {
    /* private mode: asked again next time */
  }
}
