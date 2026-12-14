/**
 * Shared costs, the rows of /owed: each open item ticks off on its own ("paid back"), a whole
 * person clears at once, both with undo; what was paid back can be taken back. Bills shows the
 * total as one card (OwedSummary) into that page.
 */
import { useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount } from '@shared/money';
import { owedHomeCents } from '@shared/split';
import { lang, t } from '../i18n';
import { dayShortMonth, todayLocal } from '../lib/format';
import { reopen, settle, settleEntries } from '../lib/shared-costs';
import { showToast } from '../lib/toast';

/** "Undo" for what was just marked paid back. */
function offerUndo(text: string, ids: string[]): void {
  showToast({
    text,
    actionLabel: t('entry.undo'),
    duration: 5000,
    onAction: () => void reopen(ids).catch(() => showToast({ text: t('shared.reopenFailed') })),
  });
}

/** Marks one entry paid back, with undo. */
export async function payOne(e: Entry, home: string): Promise<void> {
  try {
    const ids = await settleEntries([e.id], home);
    offerUndo(t('shared.paidOne', { name: e.description }), ids);
  } catch {
    showToast({ text: t('shared.settleFailed') });
  }
}

/** Clears everything one person owes, with undo. Throws when it could not. */
export async function payAll(name: string, home: string): Promise<void> {
  const ids = await settle(name, home);
  offerUndo(t('shared.settled', { name }), ids);
}

/** One open shared entry: what for, when, of what total, what is owed, and a box to tick it off. */
export function OwedRow({ entry: e, home, disabled }: { entry: Entry; home: string; disabled?: boolean }) {
  return (
    <li class="owed-row">
      <button type="button" class="owed-tick" role="checkbox" aria-checked={false} aria-label={t('shared.markPaid', { name: e.description })} disabled={disabled} onClick={() => void payOne(e, home)}>
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
        </svg>
      </button>
      <span class="row-text">
        <span class="n">{e.description}</span>
        <span class="c">
          {dayShortMonth(e.occurred_at.slice(0, 10), lang.value)} · {t('shared.of', { total: formatAmount(e.amount_cents + (e.owed_cents ?? 0)) })}
          {e.currency !== home ? ` ${e.currency}` : ''}
        </span>
      </span>
      <span class="owed-amt">{formatAmount(owedHomeCents(e, home))}</span>
    </li>
  );
}

/** One entry paid back: ticked, struck through, with "Still owed" to take it back. */
export function PaidRow({ entry: e, home }: { entry: Entry; home: string }) {
  const [busy, setBusy] = useState(false);
  const when = e.settled_at != null ? dayShortMonth(todayLocal(new Date(e.settled_at)), lang.value) : '';
  const undo = async () => {
    setBusy(true);
    try {
      await reopen([e.id]);
    } catch {
      setBusy(false);
      showToast({ text: t('shared.reopenFailed') });
    }
  };
  return (
    <li class="owed-row paid">
      <span class="owed-tick on" aria-hidden="true">
        <svg viewBox="0 0 16 16">
          <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
        </svg>
      </span>
      <span class="row-text">
        <span class="n">{e.description}</span>
        <span class="c">
          {e.split_with} · {t('shared.paidOn', { date: when })}
        </span>
      </span>
      <span class="owed-paid-end">
        <span class="owed-amt">{formatAmount(owedHomeCents(e, home))}</span>
        <button type="button" class="link" onClick={() => void undo()} disabled={busy}>
          {t('shared.stillOwed')}
        </button>
      </span>
    </li>
  );
}
