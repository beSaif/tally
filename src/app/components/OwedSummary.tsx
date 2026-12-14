/**
 * What people owe you, in one quiet card on Bills: the total and who ("Marc, Léa"), opening
 * /owed where each item ticks off. Nothing shows while nobody owes anything.
 */
import { useEffect } from 'preact/hooks';
import { formatAmount } from '@shared/money';
import { t } from '../i18n';
import { balances, loadBalances } from '../lib/shared-costs';
import { currency } from '../lib/store';
import { onAppVisible } from '../lib/visible';
import { linkTo } from '../router';
import { IconChevronRight, IconOwed } from './Icons';

/** At most this many names before "+ n". */
const NAMES = 2;

export default function OwedSummary() {
  useEffect(() => {
    void loadBalances();
    return onAppVisible(() => void loadBalances());
  }, []);
  const list = balances.value ?? [];
  if (list.length === 0) return null;
  const total = list.reduce((n, b) => n + b.owed_cents, 0);
  const names = list.slice(0, NAMES).map((b) => b.name);
  const more = list.length - names.length;
  const who = more > 0 ? t('owedCard.whoMore', { names: names.join(', '), count: more }) : names.join(', ');
  return (
    <a class="owed-card" href="/owed" onClick={linkTo('/owed')} aria-label={t('owedCard.label', { amount: `${formatAmount(total)} ${currency.value}`, who })}>
      <span class="owed-card-ic" aria-hidden="true">
        <IconOwed />
      </span>
      <span class="owed-card-txt">
        <span class="owed-card-t">{t('shared.page')}</span>
        <span class="owed-card-who">{who}</span>
      </span>
      <span class="owed-card-amt mono">{formatAmount(total)}</span>
      <span class="owed-card-chev" aria-hidden="true">
        <IconChevronRight />
      </span>
    </a>
  );
}
