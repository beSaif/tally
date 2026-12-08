/**
 * The weekly allowance on Home and the Dashboard: the month's weeks as bottles of what each has to
 * spend (tap them for how it is worked out), the prompt to set a budget when there is none, and the
 * placeholder while it cannot be worked out.
 */
import type { Allowance } from '@shared/allowance';
import { addDays } from '@shared/dates';
import { formatAmount, formatBudget } from '@shared/money';
import { lang, t } from '../i18n';
import { bottles, monthUsedUp, wholeDown } from '../lib/allowance-view';
import { dayShortMonth, weekSpanLabel } from '../lib/format';
import { linkTo } from '../router';

/** Settings, scrolled to the budget field with it focused. */
export const BUDGET_URL = '/settings?focus=budget';

/**
 * One bottle per week of the month, under the month's total: the money each week has, on one
 * scale. Past weeks are drained, this one empties as it is spent, the weeks ahead hold their share
 * and shrink as soon as a week overspends. Tap them for how it is worked out.
 */
export function WeekBottles({ a, onExplain }: { a: Allowance; onExplain: () => void }) {
  const language = lang.value;
  const list = bottles(a);
  const usedUp = monthUsedUp(a);
  const current = list.find((b) => b.state === 'current');
  const spoken = list
    .map((b) => {
      const dates = weekSpanLabel(b.range, language);
      if (b.state === 'past') return t('week.bottlePast', { dates });
      if (b.state === 'current') return b.over ? t('week.bottleOver', { dates, amount: formatAmount(a.weekSpentCents - a.allowanceCents) }) : t('week.bottleNow', { dates, amount: formatAmount(b.cents) });
      return t('week.bottleAhead', { dates, amount: formatAmount(b.cents) });
    })
    .join('. ');
  return (
    <section class="bottles-sec">
      <button type="button" class="bottles-btn" aria-haspopup="dialog" aria-label={`${t('week.bottles')}: ${spoken}. ${t('week.explain')}`} onClick={onExplain}>
        <span class="bottles-head" aria-hidden="true">
          <span class="lbl">{t('week.bottles')}</span>
          {current && !usedUp ? (
            <span class={`lbl${current.over ? ' acc' : ' ink'}`}>
              {current.over ? t('week.overBy', { amount: formatBudget(wholeUp(a.weekSpentCents - a.allowanceCents)) }) : t('week.leftNow', { amount: formatBudget(wholeDown(current.cents)) })}
            </span>
          ) : null}
        </span>
        <span class="bottles" aria-hidden="true">
          {list.map((b) => (
            <span key={b.range.from} class={`bottle ${b.state}${b.over ? ' over' : ''}`}>
              <span class="glass">
                <span class="water" style={{ height: `${Math.round(b.level * 100)}%` }} />
              </span>
              <span class="b-days">{b.days}</span>
              <span class="b-amt">{b.state === 'past' ? '–' : formatBudget(wholeDown(b.cents))}</span>
            </span>
          ))}
        </span>
        {usedUp ? <span class="bottles-note">{t('week.monthOverNote', { date: dayShortMonth(addDays(a.month.to, 1), language) })}</span> : null}
      </button>
    </section>
  );
}

/** Whole units, rounded up so an overspend is never understated: 32.10 → 33. */
const wholeUp = (cents: number) => Math.ceil(Math.max(0, cents) / 100) * 100;

/** While the month or the bills are still loading (or the bills could not sync): the space the week will take. */
export function WeekPending({ busy }: { busy: boolean }) {
  return <div class="week-pending" aria-busy={busy} />;
}

/** Without a budget: where to set one. */
export function BudgetPrompt() {
  return (
    <a class="link nudge budget-nudge" href={BUDGET_URL} onClick={linkTo(BUDGET_URL)}>
      {t('home.setBudget')}
    </a>
  );
}
