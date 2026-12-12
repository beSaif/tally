/**
 * Shared costs on Home and the dashboard: a quiet line per person, "Marc owes you 128.40 ›", that
 * opens a sheet with what they owe for. Each row ticks off on its own ("paid back"), "Settled"
 * clears the lot, both with undo; the sheet links to the whole picture (/owed). Nothing shows
 * while nobody owes anything.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Entry, SharedBalance } from '@shared/api';
import { formatAmount, splitAmount } from '@shared/money';
import { nameKey, owedHomeCents } from '@shared/split';
import { lang, t } from '../i18n';
import { dayShortMonth, todayLocal } from '../lib/format';
import { balances, loadBalances, reopen, settle, settleEntries } from '../lib/shared-costs';
import { currency } from '../lib/store';
import { showToast } from '../lib/toast';
import { onAppVisible } from '../lib/visible';
import { linkTo } from '../router';
import { IconClose } from './Icons';
import Sheet from './Sheet';

export default function SharedBalances() {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    void loadBalances();
    return onAppVisible(() => void loadBalances());
  }, []);
  const list = balances.value ?? [];
  const shown = open ? list.find((b) => nameKey(b.name) === nameKey(open)) : undefined;
  if (list.length === 0) return null;
  return (
    <>
      <ul class="owed-lines" aria-label={t('shared.sheet')}>
        {list.map((b) => (
          <li key={b.name}>
            <button type="button" class="owed-line" onClick={() => setOpen(b.name)}>
              <span>{t('shared.owesYou', { name: b.name, amount: formatAmount(b.owed_cents) })}</span>
              <span class="chev" aria-hidden="true">
                ›
              </span>
            </button>
          </li>
        ))}
        <li>
          <a class="owed-see-all" href="/owed" onClick={linkTo('/owed')}>
            {t('shared.seeAll')}
          </a>
        </li>
      </ul>
      {shown ? <OwedSheet balance={shown} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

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

function OwedSheet({ balance, onClose }: { balance: SharedBalance; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const home = currency.value;
  const { int, frac } = splitAmount(balance.owed_cents);
  const done = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await payAll(balance.name, home);
      onClose();
    } catch {
      setBusy(false);
      setFailed(true);
    }
  };
  return (
    <Sheet label={t('shared.title', { name: balance.name })} onClose={busy ? undefined : onClose} class="owed-sheet">
      <div class="sheet-head">
        <span class="lbl ink">{t('shared.title', { name: balance.name })}</span>
        <button type="button" class="ibtn ghost sm" aria-label={t('common.close')} onClick={onClose} disabled={busy}>
          <IconClose />
        </button>
      </div>
      <div class="owed-total">
        <span class="big">
          {int}
          <span class="frac">{frac}</span>
        </span>
        <span class="cur">{home}</span>
      </div>
      <p class="note owed-count">{t('shared.items', { count: balance.entries.length })}</p>
      <ul class="rows owed-rows">
        {balance.entries.map((e) => (
          <OwedRow key={e.id} entry={e} home={home} disabled={busy} />
        ))}
      </ul>
      <p class="note owed-hint">{t('shared.settleHint', { name: balance.name })}</p>
      <a class="sec-link owed-all" href="/owed" onClick={linkTo('/owed')}>
        {t('shared.seeAll')}
      </a>
      {failed ? (
        <p class="err line" role="alert">
          {t('shared.settleFailed')}
        </p>
      ) : null}
      <div class="btns">
        <button type="button" class="btn" onClick={onClose} disabled={busy}>
          {t('common.close')}
        </button>
        <button type="button" class="btn primary" onClick={() => void done()} disabled={busy}>
          {busy ? '…' : t('shared.settle')}
        </button>
      </div>
    </Sheet>
  );
}
