/**
 * Apple Pay on Home: payments a shortcut queued in the background, each a tap from the confirm
 * sheet (or dismissed); and the `?pay=1&…` link a shortcut opens, which goes straight to it.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Payment } from '@shared/api';
import { lang, t } from '../i18n';
import { capture, submitPayment } from '../lib/capture';
import { dayShortMonth, timeOf, todayLocal } from '../lib/format';
import { captureOfPayment, clearPayment, loadPayments, openLinksOn, PAY_QUERY_KEYS, paymentFromQuery, pendingPayments } from '../lib/payments';
import { settings } from '../lib/store';
import { showToast } from '../lib/toast';
import { onAppVisible } from '../lib/visible';
import { route, setQuery } from '../router';
import { IconClose } from './Icons';

/** Shown before "Show all". */
const FIRST = 3;

/** Handles a payment link (once settings are in), then takes it out of the address. */
export function usePaymentLink(): void {
  const q = route.value.query;
  const pay = q.get('pay');
  const ready = Boolean(settings.value);
  useEffect(() => {
    if (pay === null || !ready) return;
    const payment = paymentFromQuery(q);
    setQuery(Object.fromEntries(PAY_QUERY_KEYS.map((k) => [k, null])));
    if (!payment) return;
    if (!openLinksOn()) {
      showToast({ text: t('pay.linkOff') });
      return;
    }
    submitPayment(payment);
  }, [pay, ready]);
}

function when(minute: string, today: string): string {
  const day = minute.slice(0, 10);
  return day === today ? timeOf(minute) : `${dayShortMonth(day, lang.value)} · ${timeOf(minute)}`;
}

function Row({ p, today }: { p: Payment; today: string }) {
  const [busy, setBusy] = useState(false);
  const idle = capture.value.kind === 'idle';
  const dismiss = async () => {
    setBusy(true);
    try {
      await clearPayment(p.id);
    } catch {
      setBusy(false);
      showToast({ text: t('toast.error') });
    }
  };
  const at = captureOfPayment(p).at;
  return (
    <li>
      <button type="button" class="pay-open" disabled={busy || !idle} onClick={() => submitPayment(captureOfPayment(p))}>
        <span class="row-text">
          <span class="n">{p.merchant}</span>
          <span class="c">
            {when(at, today)}
            {p.card ? ` · ${p.card}` : ''}
          </span>
        </span>
        <span class="mono bill-amt">{p.amount}</span>
      </button>
      <button type="button" class="ibtn ghost sm" aria-label={t('pay.dismiss', { name: p.merchant })} disabled={busy} onClick={() => void dismiss()}>
        <IconClose />
      </button>
    </li>
  );
}

export default function HomePayments() {
  const [all, setAll] = useState(false);
  const on = Boolean(settings.value?.apple_pay?.inbox);
  useEffect(() => {
    void loadPayments();
    if (!on) return;
    return onAppVisible(() => void loadPayments());
  }, [on]);

  const list = pendingPayments.value;
  if (!on || list.length === 0) return null;
  const today = todayLocal();
  const shown = all ? list : list.slice(0, FIRST);
  return (
    <section class="bill-card pay-card" aria-label={t('pay.toReview', { count: list.length })}>
      <div class="lbl ink state">
        <span class="dot" />
        {t('pay.toReview', { count: list.length })}
      </div>
      <ul class="rows pay-rows">
        {shown.map((p) => (
          <Row key={p.id} p={p} today={today} />
        ))}
      </ul>
      {list.length > FIRST && !all ? (
        <button type="button" class="link pay-more" onClick={() => setAll(true)}>
          {t('pay.showAll', { count: list.length })}
        </button>
      ) : null}
    </section>
  );
}
