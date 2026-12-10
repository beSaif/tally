/**
 * Offline, quietly: "Offline · last updated 18:05" when the list is the copy kept on this device,
 * and "Waiting · N" for what the outbox holds (entries to sync, captures to read). Tapping the pill
 * sends what can go now. Nothing shows when online with nothing waiting.
 */
import { useEffect } from 'preact/hooks';
import { toLocalMinute } from '@shared/dates';
import { lang, t } from '../i18n';
import { resumeKept } from '../lib/capture';
import { dayShortMonth, timeOf, todayLocal } from '../lib/format';
import { loadCurrentMonth, offlineSince } from '../lib/ledger';
import { flushEntries, outboxReady, waitingCount } from '../lib/outbox';
import { showToast } from '../lib/toast';
import { onAppVisible } from '../lib/visible';

export function offlineLabel(since: number, today: string): string {
  const minute = toLocalMinute(new Date(since));
  const day = minute.slice(0, 10);
  const time = timeOf(minute);
  return day === today ? t('offline.since', { time }) : t('offline.sinceDay', { day: dayShortMonth(day, lang.value), time });
}

/** Sends waiting entries, then opens the oldest kept capture in the confirm sheet. */
async function sendWaiting(manual: boolean, online = false): Promise<void> {
  // Showing the offline copy: fetch the month again now that the connection may be back.
  // (On 'online' the outbox does that already, on every screen.)
  if (!online && offlineSince.value !== null) void loadCurrentMonth();
  await flushEntries();
  resumeKept({ manual, online });
}

/**
 * On a screen with the capture sheet: back online (or back to the front), waiting entries go and
 * kept captures are read again.
 */
export function useResumeOutbox(): void {
  const ready = outboxReady.value;
  useEffect(() => {
    if (!ready) return;
    void sendWaiting(false);
    const online = () => void sendWaiting(false, true);
    window.addEventListener('online', online);
    const off = onAppVisible(() => void sendWaiting(false));
    return () => {
      window.removeEventListener('online', online);
      off();
    };
  }, [ready]);
}

export default function SyncStatus({ class: cls }: { class?: string }) {
  const since = offlineSince.value;
  const count = waitingCount.value;
  if (since === null && count === 0) return null;
  const tap = () => {
    if (navigator.onLine === false) {
      showToast({ text: t('outbox.stillOffline') });
      return;
    }
    void sendWaiting(true);
  };
  return (
    <div class={`sync-status${since === null ? ' only-pill' : ''}${cls ? ` ${cls}` : ''}`}>
      {since !== null ? (
        <span class="sync-offline" role="status">
          <span class="sync-ring" aria-hidden="true" />
          {offlineLabel(since, todayLocal())}
        </span>
      ) : (
        <span />
      )}
      {count > 0 ? (
        <button type="button" class="pill sync-pill" aria-label={t('outbox.waitingLabel', { count })} onClick={tap}>
          {t('outbox.waiting', { count })}
        </button>
      ) : null}
    </div>
  );
}
