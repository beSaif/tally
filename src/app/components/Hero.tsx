import { paceCents, type Allowance } from '@shared/allowance';
import { daysLeftInMonth } from '@shared/dates';
import { formatAmount, formatBudget, percentOf, splitAmount } from '@shared/money';
import { t } from '../i18n';
import { monthUsedUp, wholeDown } from '../lib/allowance-view';

/**
 * Home hero with a budget: what is left to spend this week leads (the week's allowance, or by how
 * much it is over), with about how much a day; the month's spending against its budget is the line
 * under it, on a bar that marks where spending should be by tonight. `a` is null while the allowance
 * is still being worked out (the month or the bills are loading): the figure waits, the month shows.
 */
export function LeftHero({
  a,
  totalCents,
  fixedCents = 0,
  budgetCents,
  currency,
  today,
}: {
  a: Allowance | null;
  totalCents: number;
  fixedCents?: number;
  budgetCents: number;
  currency: string;
  today: string;
}) {
  const over = a !== null && a.weekLeftCents < 0;
  const shown = a ? Math.abs(a.weekLeftCents) : 0;
  const { int, frac } = splitAmount(shown);
  const left = daysLeftInMonth(today);
  const fixed = Math.min(Math.max(0, fixedCents), totalCents);
  const scale = Math.max(budgetCents, totalCents);
  const fixedW = (fixed / scale) * 100;
  const dailyW = ((totalCents - fixed) / scale) * 100;
  const monthOver = totalCents >= budgetCents;
  const pace = a ? Math.min(paceCents(a, today), budgetCents) : null;
  const paceW = pace !== null ? (pace / scale) * 100 : null;
  // Exact, with decimals only when there are any: "563 of 900", "1 284.60 of 2 000".
  const monthLine = t('home.monthSpent', { spent: formatAmount(totalCents, { decimals: false }), budget: formatBudget(budgetCents) });
  let sub = '';
  if (a && monthUsedUp(a)) sub = t('home.monthGone');
  else if (a && !over) sub = a.daysLeft > 1 ? t('home.perDay', { amount: formatBudget(wholeDown(a.perDayCents)), days: a.daysLeft }) : t('home.weekLastDay');
  return (
    <section class={`hero hero-left${over ? ' over' : ''}`} aria-busy={a === null}>
      <h1 class={`lbl${over ? ' acc' : ''}`}>{over ? t('home.overWeek') : t('home.leftWeek')}</h1>
      <div class="amount-row">
        {a ? (
          <>
            <span class="big hero-num">
              {int}
              <span class="frac">{frac}</span>
            </span>
            <span class="cur">{currency}</span>
          </>
        ) : (
          // Same size as a figure, so nothing moves when it comes in.
          <span class="big hero-num hero-wait" aria-hidden="true">
            00<span class="frac">.00</span>
          </span>
        )}
      </div>
      {/* While the figure waits, the line is held so the page does not move. */}
      {sub || a === null ? <p class="hero-sub">{sub || '\u00a0'}</p> : null}
      <div class="meta-row">
        <span>{monthLine}</span>
        <span>{left === 0 ? t('home.lastDay') : t('home.daysLeft', { count: left })}</span>
      </div>
      <div class="track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, percentOf(totalCents, budgetCents))} aria-label={monthLine}>
        {fixed > 0 ? <div class="fill fixed" style={{ width: `${fixedW}%` }} /> : null}
        <div class={`fill${monthOver ? ' acc' : ''}`} style={{ width: `${dailyW}%` }} />
        {paceW !== null && pace !== null ? <span class="pace-mark" style={{ left: `${paceW}%` }} title={t('home.paceAt', { amount: formatAmount(pace) })} /> : null}
      </div>
      <div class="track-key">
        {fixed > 0 ? <span class="k fixed">{t('home.keyFixed', { amount: formatAmount(fixed) })}</span> : null}
        <span class={`k daily${monthOver ? ' acc' : ''}`}>{t('home.keyDaily', { amount: formatAmount(totalCents - fixed) })}</span>
        {pace !== null ? (
          <span class="k pace" aria-label={t('home.paceAt', { amount: formatAmount(pace) })}>
            {t('home.keyPace')}
          </span>
        ) : null}
      </div>
    </section>
  );
}

/**
 * Home hero (design A.1): month total with faint decimals, budget line and bar, days left. The bar
 * shows fixed costs first (grey) and day-to-day spending after them (ink, the accent once the
 * month is over budget), with a key under it when there are fixed costs.
 */
export default function Hero({
  totalCents,
  fixedCents = 0,
  budgetCents,
  currency,
  today,
}: {
  totalCents: number;
  /** Of totalCents, the fixed costs. */
  fixedCents?: number;
  budgetCents: number | null;
  currency: string;
  today: string;
}) {
  const { int, frac } = splitAmount(totalCents);
  const budget = budgetCents && budgetCents > 0 ? budgetCents : null;
  const pct = budget ? percentOf(totalCents, budget) : null;
  const left = daysLeftInMonth(today);
  const fixed = Math.min(Math.max(0, fixedCents), totalCents);
  // Widths on the budget's scale; past it the bar is full and keeps the two parts' proportions.
  const scale = budget ? Math.max(budget, totalCents) : 1;
  const fixedW = (fixed / scale) * 100;
  const dailyW = ((totalCents - fixed) / scale) * 100;
  return (
    <section class="hero">
      <h1 class="lbl">{t('home.spent')}</h1>
      <div class="amount-row">
        <span class="big hero-num">
          {int}
          <span class="frac">{frac}</span>
        </span>
        <span class="cur">{currency}</span>
      </div>
      <div class="meta-row">
        <span>{pct !== null && budget ? t('home.ofBudget', { pct, budget: formatBudget(budget) }) : ''}</span>
        <span>{left === 0 ? t('home.lastDay') : t('home.daysLeft', { count: left })}</span>
      </div>
      {pct !== null ? (
        <div class="track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, pct)} aria-label={t('home.ofBudget', { pct, budget: formatBudget(budget ?? 0) })}>
          {fixed > 0 ? <div class="fill fixed" style={{ width: `${fixedW}%` }} /> : null}
          <div class={`fill${pct >= 100 ? ' acc' : ''}`} style={{ width: `${dailyW}%` }} />
        </div>
      ) : null}
      {pct !== null && fixed > 0 ? (
        <div class="track-key">
          <span class="k fixed">{t('home.keyFixed', { amount: formatAmount(fixed) })}</span>
          <span class={`k daily${pct >= 100 ? ' acc' : ''}`}>{t('home.keyDaily', { amount: formatAmount(totalCents - fixed) })}</span>
        </div>
      ) : null}
    </section>
  );
}
