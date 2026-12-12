/**
 * Owed to you (/owed): everything people owe, person by person, each row ticked off on its own as
 * it is paid back or a whole person at once ("All paid back"), both with undo; under it, what was
 * paid back lately, each with "Still owed" to take it back. Nothing here touches the person's
 * spending: only their own share of a cost is ever counted.
 */
import { useEffect, useState } from 'preact/hooks';
import type { SharedBalance } from '@shared/api';
import { formatAmount, splitAmount } from '@shared/money';
import { t } from '../i18n';
import { balances, balancesFailed, loadBalances, settledEntries } from '../lib/shared-costs';
import { currency } from '../lib/store';
import { showToast } from '../lib/toast';
import { onAppVisible } from '../lib/visible';
import { back } from '../router';
import { OwedRow, PaidRow, payAll } from '../components/SharedBalances';

export default function Owed() {
  useEffect(() => {
    void loadBalances();
    return onAppVisible(() => void loadBalances());
  }, []);
  const home = currency.value;
  const list = balances.value;
  const paid = settledEntries.value ?? [];
  const total = (list ?? []).reduce((n, b) => n + b.owed_cents, 0);
  const { int, frac } = splitAmount(total);

  return (
    <main class="screen screen--list owed">
      <header class="topline">
        <button type="button" onClick={() => back('/')}>
          {t('common.back')}
        </button>
        <h1 class="topline-title">{t('shared.page')}</h1>
      </header>

      {list === null ? (
        balancesFailed.value ? (
          <div class="empty">
            <p>
              {t('shared.loadFailed')}{' '}
              <button type="button" class="link" onClick={() => void loadBalances()}>
                {t('common.tryAgain')}
              </button>
            </p>
          </div>
        ) : (
          <div class="skeleton" aria-busy="true">
            <i />
            <i />
            <i />
          </div>
        )
      ) : (
        <>
          <section class="owed-head">
            <div class="owed-total">
              <span class="big">
                {int}
                <span class="frac">{frac}</span>
              </span>
              <span class="cur">{home}</span>
            </div>
            {list.length > 0 ? <p class="note owed-count">{t('shared.people', { count: list.length })}</p> : null}
          </section>

          {list.length === 0 ? (
            <div class="empty owed-empty">
              <p>{t('shared.none')}</p>
              <p class="note">{t('shared.howto')}</p>
            </div>
          ) : (
            list.map((b) => <Person key={b.name} balance={b} home={home} />)
          )}

          {paid.length > 0 ? (
            <section class="home-sec owed-person">
              <div class="sec-head">
                <h2 class="lbl">{t('shared.paidBack')}</h2>
              </div>
              <ul class="rows owed-rows">
                {paid.map((e) => (
                  <PaidRow key={e.id} entry={e} home={home} />
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}

function Person({ balance, home }: { balance: SharedBalance; home: string }) {
  const [busy, setBusy] = useState(false);
  const all = async () => {
    setBusy(true);
    try {
      await payAll(balance.name, home);
    } catch {
      setBusy(false);
      showToast({ text: t('shared.settleFailed') });
    }
  };
  return (
    <section class="home-sec owed-person" aria-label={t('shared.title', { name: balance.name })}>
      <div class="sec-head">
        <h2 class="lbl">{balance.name}</h2>
        <span class="owed-sum">{formatAmount(balance.owed_cents)}</span>
      </div>
      <ul class="rows owed-rows">
        {balance.entries.map((e) => (
          <OwedRow key={e.id} entry={e} home={home} disabled={busy} />
        ))}
      </ul>
      <div class="owed-actions">
        <button type="button" class="btn sm" onClick={() => void all()} disabled={busy}>
          {busy ? '…' : t('shared.paidAll')}
        </button>
      </div>
    </section>
  );
}
