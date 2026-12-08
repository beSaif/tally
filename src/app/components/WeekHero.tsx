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

/** The height of a share as large as the scale, in px, and the room above it for an overspend. */
const AREA = 88;
const HEADROOM = 26;

/**
 * One column per week of the month, under the month's total: each week's share as an outline, what
 * it spent filling it (ink, as in the month's bar), and an overspend rising above it in the accent.
 * Columns are as wide as their weeks are long. Past weeks keep what they spent; the weeks ahead
 * hold their share and shrink as soon as a week overspends. Tap them for how it is worked out.
 */
export function WeekBottles({ a, onExplain }: { a: Allowance; onExplain: () => void }) {
  const language = lang.value;
  const list = bottles(a);
  const usedUp = monthUsedUp(a);
  const current = list.find((b) => b.state === 'current');
  const spoken = list
    .map((b) => {
      const dates = weekSpanLabel(b.range, language);
      if (b.state === 'past') return t('week.bottlePast', { dates, spent: formatAmount(b.spentCents), share: formatAmount(b.shareCents) });
      if (b.state === 'current') return b.over ? t('week.bottleOver', { dates, amount: formatAmount(b.overCents) }) : t('week.bottleNow', { dates, amount: formatAmount(b.shareCents - b.spentCents) });
      return t('week.bottleAhead', { dates, amount: formatAmount(b.shareCents) });
    })
    .join('. ');
  return (
    <section class="bottles-sec">
      <button type="button" class="bottles-btn" aria-haspopup="dialog" aria-label={`${t('week.bottles')}: ${spoken}. ${t('week.explain')}`} onClick={onExplain}>
        <span class="bottles-head" aria-hidden="true">
          <span class="lbl">{t('week.bottles')}</span>
          {current && !usedUp ? (
            <span class={`lbl${current.over ? ' acc' : ' ink'}`}>
              {current.over ? t('week.overBy', { amount: formatBudget(wholeUp(current.overCents)) }) : t('week.leftNow', { amount: formatBudget(wholeDown(current.shareCents - current.spentCents)) })}
            </span>
          ) : null}
        </span>
        <span class="bottles" aria-hidden="true" style={{ gridTemplateColumns: list.map((b) => `minmax(0, ${b.dayCount}fr)`).join(' ') }}>
          {list.map((b) => {
            const glass = Math.round(b.shareLevel * AREA);
            const spill = b.over ? Math.max(3, Math.min(HEADROOM, Math.round(b.overLevel * AREA))) : 0;
            return (
              <span key={b.range.from} class={`bottle ${b.state}${b.over ? ' over' : ''}`}>
                <span class="col" style={{ height: `${AREA + HEADROOM}px` }}>
                  <span class={`glass${glass < 6 ? ' flat' : ''}`} style={{ height: `${glass}px` }}>
                    <span class="water" style={{ height: `${Math.round(b.spentFill * 100)}%` }} />
                  </span>
                  {spill ? <span class="spill" style={{ bottom: `${glass}px`, height: `${spill}px` }} /> : null}
                </span>
                <span class="b-days">{b.days}</span>
                <span class="b-amt">{formatBudget(b.state === 'ahead' ? wholeDown(b.shareCents) : wholeNear(b.spentCents))}</span>
                {b.state === 'ahead' ? null : <span class="b-of">/{formatBudget(wholeDown(b.shareCents))}</span>}
              </span>
            );
          })}
        </span>
        {usedUp ? <span class="bottles-note">{t('week.monthOverNote', { date: dayShortMonth(addDays(a.month.to, 1), language) })}</span> : null}
      </button>
    </section>
  );
}

/** Whole units, rounded to the nearest: what was spent, as it reads. */
const wholeNear = (cents: number) => Math.round(Math.max(0, cents) / 100) * 100;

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
