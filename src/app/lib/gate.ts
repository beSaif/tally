/** The auth gate (spec §3): which screen a path shows, and where to redirect. Pure for testing. */
export type Screen = 'login' | 'privacy' | 'setup' | 'home' | 'transactions' | 'overview' | 'report' | 'review' | 'settings' | 'bills' | 'chat' | 'owed' | 'groceries';

/** Screens that live inside the desktop sidebar shell (everything but login, setup and privacy). */
export function isAppScreen(screen: Screen): boolean {
  return screen !== 'login' && screen !== 'privacy' && screen !== 'setup';
}

export interface GateInput {
  path: string;
  authed: boolean;
  setupComplete: boolean;
}

export interface GateResult {
  screen: Screen;
  /** Set when the URL should be replaced to match the screen. */
  redirect?: string;
}

/** Settings' pages (screens/Settings.tsx SETTINGS_PAGES), kept here so the gate stays free of UI code. */
export const SETTINGS_PAGE_IDS: readonly string[] = ['ai', 'general', 'categories', 'notifications', 'applepay', 'receipts', 'account'];

const APP_SCREENS: Record<string, Screen> = { '/': 'home', '/transactions': 'transactions', '/overview': 'overview', '/report': 'report', '/review': 'review', '/settings': 'settings', '/bills': 'bills', '/chat': 'chat', '/owed': 'owed', '/groceries': 'groceries' };

export function gate({ path, authed, setupComplete }: GateInput): GateResult {
  const p = path.length > 1 ? path.replace(/\/+$/, '') : path;
  // The privacy policy is public: Google's consent screen links to it.
  if (p === '/privacy') return { screen: 'privacy' };
  // One sign-in screen; the old /signup and anything else unknown lead there.
  if (!authed) return p === '/login' ? { screen: 'login' } : { screen: 'login', redirect: '/login' };
  // Setup is for a new account only: a key is optional (no-key mode), so a returning person on a
  // new device goes straight to their entries and adds a key in Settings when they want one.
  if (!setupComplete) {
    return p === '/setup' ? { screen: 'setup' } : { screen: 'setup', redirect: '/setup' };
  }
  // Settings' own pages: /settings/ai, /settings/general, …; an unknown one goes to the list.
  const sub = /^\/settings\/([a-z]+)$/.exec(p)?.[1];
  if (sub !== undefined) return SETTINGS_PAGE_IDS.includes(sub) ? { screen: 'settings' } : { screen: 'settings', redirect: '/settings' };
  const screen = APP_SCREENS[p];
  return screen ? { screen } : { screen: 'home', redirect: '/' };
}
