/**
 * The one-time install offer (src/app/lib/install.ts) waits for the toast on screen, such as the
 * "Coffee 4.00 logged · Undo" one, instead of taking its Undo away.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  vi.stubGlobal('document', { documentElement: {} });
});

const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

const { installPrompt, offerInstallOnce } = await import('@app/lib/install');
const { dismissToast, showToast, toast } = await import('@app/lib/toast');

const settle = () => new Promise((r) => setTimeout(r, 0));
const prompt = () => ({ prompt: async () => undefined, userChoice: Promise.resolve({ outcome: 'dismissed' as const }) }) as unknown as Event & { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };

beforeEach(() => {
  store.clear();
  // Something was already logged on this device: the offer comes with the second.
  store.set('tally.installFirstLog', '1');
  dismissToast();
  installPrompt.value = prompt();
});

describe('the install offer', () => {
  it('waits for the logged toast to go, then shows once', async () => {
    showToast({ text: 'Coffee 4.00 logged', actionLabel: 'Undo', onAction: () => undefined, duration: 60_000 });
    offerInstallOnce();
    await settle();
    expect(toast.value?.text).toBe('Coffee 4.00 logged');
    dismissToast();
    await settle();
    expect(toast.value?.text).toBe('Add Tally to your Home Screen');
    dismissToast();
    offerInstallOnce();
    await settle();
    expect(toast.value).toBeNull();
  });

  it('waits for a second thing logged on this device', async () => {
    store.clear();
    offerInstallOnce();
    await settle();
    expect(toast.value).toBeNull();
    offerInstallOnce();
    await settle();
    expect(toast.value?.actionLabel).toBe('Install');
    expect(toast.value?.top).toBe(true);
  });

  it('shows at once when nothing else is on screen', async () => {
    offerInstallOnce();
    await settle();
    expect(toast.value?.actionLabel).toBe('Install');
  });
});
