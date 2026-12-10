/**
 * "Add to Home Screen": captures `beforeinstallprompt` early (it fires once, before the UI needs it)
 * and offers a one-time install toast. iOS has no prompt; Settings shows the Share-sheet how-to.
 */
import { signal } from '@preact/signals';
import { isStandalone } from './push';
import { showToast, toast } from './toast';
import { lang, translate } from '../i18n';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export const installPrompt = signal<BeforeInstallPromptEvent | null>(null);
export const installed = signal(false);

const OFFERED_KEY = 'tally.installOffered';

export function initInstall(): void {
  installed.value = isStandalone();
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt.value = e as BeforeInstallPromptEvent;
  });
  window.addEventListener('appinstalled', () => {
    installPrompt.value = null;
    installed.value = true;
  });
}

export async function promptInstall(): Promise<boolean> {
  const e = installPrompt.value;
  if (!e) return false;
  installPrompt.value = null; // a prompt event can only be used once
  await e.prompt();
  const choice = await e.userChoice.catch(() => ({ outcome: 'dismissed' as const }));
  return choice.outcome === 'accepted';
}

/** Set once something was logged on this device: the offer waits for the next one. */
const FIRST_LOG_KEY = 'tally.installFirstLog';

let waiting: (() => void) | null = null;

/**
 * Offers installation once per device, after the second thing logged here (by then Tally is in
 * use). It waits for the "logged · Undo" toast to go first, so it never takes that Undo away, and
 * sits at the top of the screen so it does not cover the row just added.
 */
export function offerInstallOnce(): void {
  if (installed.value || waiting) return;
  try {
    if (localStorage.getItem(OFFERED_KEY)) return;
    if (!localStorage.getItem(FIRST_LOG_KEY)) {
      localStorage.setItem(FIRST_LOG_KEY, '1');
      return;
    }
  } catch {
    return;
  }
  if (!installPrompt.value) return;
  waiting = toast.subscribe((shown) => {
    if (shown) return;
    // Called at once when nothing is shown: let the subscription be stored before letting go of it.
    queueMicrotask(() => {
      if (!waiting || toast.value) return;
      waiting();
      waiting = null;
      offerNow();
    });
  });
}

function offerNow(): void {
  if (!installPrompt.value || installed.value) return;
  try {
    if (localStorage.getItem(OFFERED_KEY)) return;
    localStorage.setItem(OFFERED_KEY, '1');
  } catch {
    return;
  }
  showToast({
    text: translate(lang.value, 'toast.install'),
    actionLabel: translate(lang.value, 'toast.installAction'),
    onAction: () => void promptInstall(),
    duration: 8000,
    // Above, not over the entry just saved (the newest rows sit right above the composer).
    top: true,
  });
}
