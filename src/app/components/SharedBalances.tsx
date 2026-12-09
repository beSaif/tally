/**
 * Shared costs on Home and the dashboard: a quiet line per person, "Marc owes you 128.40 ›", that
 * opens a sheet with what they owe for and a "Settled" button that clears it. Nothing shows while
 * nobody owes anything.
 */
import { useEffect, useState } from 'preact/hooks';
import type { SharedBalance } from '@shared/api';
import { formatAmount, splitAmount } from '@shared/money';
import { owedHomeCents } from '@shared/split';
import { lang, t } from '../i18n';
import { dayShortMonth } from '../lib/format';
import { balances, loadBalances, settle } from '../lib/shared-costs';
import { currency } from '../lib/store';
import { showToast } from '../lib/toast';
import { onAppVisible } from '../lib/visible';
import { IconClose } from './Icons';
import Sheet from './Sheet';

export default function SharedBalances() {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    void loadBalances();
    return onAppVisible(() => void loadBalances());
  }, []);
  const list = balances.value ?? [];
  const shown = open ? list.find((b) => b.name === open) : undefined;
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
      </ul>
      {shown ? <OwedSheet balance={shown} onClose={() => setOpen(null)} /> : null}
    </>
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
      await settle(balance.name);
      onClose();
      showToast({ text: t('shared.settled', { name: balance.name }) });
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
          <li key={e.id}>
            <span class="row-text">
              <span class="n">{e.description}</span>
              <span class="c">
                {dayShortMonth(e.occurred_at.slice(0, 10), lang.value)} · {t('shared.of', { total: formatAmount(e.amount_cents + (e.owed_cents ?? 0)) })}
                {e.currency !== home ? ` ${e.currency}` : ''}
              </span>
            </span>
            <span class="owed-amt">{formatAmount(owedHomeCents(e, home))}</span>
          </li>
        ))}
      </ul>
      <p class="note owed-hint">{t('shared.settleHint', { name: balance.name })}</p>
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
