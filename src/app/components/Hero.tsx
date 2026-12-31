import { daysLeftInMonth } from '@shared/dates';
import { formatBudget, percentOf, splitAmount } from '@shared/money';
import { t } from '../i18n';

/**
 * Home hero: what the month has cost so far is the one big figure, with its share of the budget and
 * the days left on a plain bar under it (the accent once the month is over budget). The week lives on
 * the bottles below. `waiting` while the month is loading: the figure is held, never a false 0.00.
 */
export default function Hero({
  totalCents,
  budgetCents,
  currency,
  today,
  waiting = false,
}: {
  totalCents: number;
  budgetCents: number | null;
  currency: string;
  today: string;
  waiting?: boolean;
}) {
  const { int, frac } = splitAmount(totalCents);
  const budget = budgetCents && budgetCents > 0 ? budgetCents : null;
  const pct = budget ? percentOf(totalCents, budget) : null;
  const left = daysLeftInMonth(today);
  const ofBudget = pct !== null && budget ? t('home.ofBudget', { pct, budget: formatBudget(budget) }) : '';
  return (
    <section class="hero" aria-busy={waiting}>
      <h1 class="lbl">{t('home.spent')}</h1>
      <div class="amount-row">
        {waiting ? (
          // Same size as a figure, so nothing moves when it comes in.
          <span class="big hero-num hero-wait" aria-hidden="true">
            000<span class="frac">.00</span>
          </span>
        ) : (
          <>
            <span class="big hero-num">
              {int}
              <span class="frac">{frac}</span>
            </span>
            <span class="cur">{currency}</span>
          </>
        )}
      </div>
      <div class="meta-row">
        <span>{waiting ? '' : ofBudget}</span>
        <span>{left === 0 ? t('home.lastDay') : t('home.daysLeft', { count: left })}</span>
      </div>
      {pct !== null ? (
        <div class="track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, pct)} aria-label={ofBudget}>
          <div class={`fill${pct >= 100 ? ' acc' : ''}`} style={{ width: `${Math.min(100, pct)}%` }} />
        </div>
      ) : null}
    </section>
  );
}
