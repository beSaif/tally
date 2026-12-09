/**
 * Desktop layout (≥ 1024px): the sidebar shell, the dashboard home and side-panel sheets. Below the
 * breakpoint the app is the phone layout, unchanged. `html.desktop` mirrors the signal so CSS can
 * reach things rendered outside the shell (toasts). The sidebar is a 72px icon rail up to 1279px and
 * a 232px labelled sidebar from 1280px; the person can collapse it there too (remembered here).
 */
import { effect, signal } from '@preact/signals';

export const DESKTOP_QUERY = '(min-width: 1024px)';
export const WIDE_QUERY = '(min-width: 1280px)';
const COLLAPSED_KEY = 'tally.sidebarCollapsed';

function media(query: string): MediaQueryList | null {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null;
}

/**
 * True while the page is laid out for printing. The paper is narrower than the breakpoint, so the
 * width queries flip; following them would swap the shell and remount the screen mid-print (the
 * monthly report then reloads and prints blank). The layout stays as it was until printing ends.
 */
let printing = false;
const printMedia = media('print');
const isPrinting = (): boolean => printing || (printMedia?.matches ?? false);

function watch(query: string) {
  const mq = media(query);
  const s = signal(mq?.matches ?? false);
  mq?.addEventListener('change', (e) => {
    if (!isPrinting()) s.value = e.matches;
  });
  if (typeof window !== 'undefined') {
    const sync = () => {
      if (!isPrinting() && mq) s.value = mq.matches;
    };
    window.addEventListener('afterprint', () => setTimeout(sync, 0));
    printMedia?.addEventListener('change', sync);
  }
  return s;
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeprint', () => (printing = true));
  window.addEventListener('afterprint', () => (printing = false));
}

/** True at ≥ 1024px: the sidebar shell and the dashboard. */
export const isDesktop = watch(DESKTOP_QUERY);
/** True at ≥ 1280px: room for the labelled sidebar. */
export const isWide = watch(WIDE_QUERY);

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

/** The person's choice to keep the sidebar as a rail on a wide screen. */
export const sidebarCollapsed = signal(readCollapsed());

export function toggleSidebar(): void {
  sidebarCollapsed.value = !sidebarCollapsed.value;
  try {
    localStorage.setItem(COLLAPSED_KEY, sidebarCollapsed.value ? '1' : '0');
  } catch {
    // Private mode or blocked storage: the choice lasts for this visit only.
  }
}

/** Whether the sidebar shows labels: wide screen and not collapsed. */
export function sidebarOpen(): boolean {
  return isWide.value && !sidebarCollapsed.value;
}

if (typeof document !== 'undefined') {
  effect(() => {
    document.documentElement.classList.toggle('desktop', isDesktop.value);
  });
}
