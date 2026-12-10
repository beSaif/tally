/**
 * Desktop keyboard shortcuts as a pure function: what a key press means given the situation.
 * `n` new expense, `/` filter, `?` help, `g` then a letter to go somewhere. The Shell turns the
 * returned action into navigation or a focus; keeping the decision here makes it testable.
 */
export type GoTarget = 'dashboard' | 'transactions' | 'analytics' | 'bills' | 'chat' | 'report' | 'settings';

export type ShortcutAction =
  | { type: 'add' }
  | { type: 'filter' }
  | { type: 'help' }
  | { type: 'arm' }
  | { type: 'go'; target: GoTarget }
  | null;

export interface ShortcutState {
  /** Focus is in a text field, select or contenteditable. */
  typing: boolean;
  /** Ctrl, Meta or Alt is held (Shift alone is fine: `?` needs it). */
  modifier: boolean;
  /** A sheet or dialog is open. */
  sheetOpen: boolean;
  /** `g` was pressed less than a second ago. */
  armed: boolean;
}

export const GO_KEYS: Record<string, GoTarget> = {
  d: 'dashboard',
  t: 'transactions',
  a: 'analytics',
  b: 'bills',
  c: 'chat',
  r: 'report',
  s: 'settings',
};

export const GO_WINDOW_MS = 1000;

export function matchShortcut(state: ShortcutState, key: string): ShortcutAction {
  if (state.typing || state.modifier || state.sheetOpen) return null;
  const k = key.length === 1 ? key.toLowerCase() : key;
  if (state.armed) {
    const target = GO_KEYS[k];
    return target ? { type: 'go', target } : null;
  }
  switch (k) {
    case 'n':
      return { type: 'add' };
    case '/':
      return { type: 'filter' };
    case '?':
      return { type: 'help' };
    case 'g':
      return { type: 'arm' };
    default:
      return null;
  }
}

/** Is this element somewhere the person types? */
export function isTypingTarget(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}
