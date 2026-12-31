/**
 * The weekly allowance on Home and the Dashboard: the month's weeks as bottles of what each has to
 * spend (tap them for how it is worked out), the prompt to set a budget when there is none, and the
 * placeholder while it cannot be worked out.
 */
import { recoveryPlan, type Allowance } from '@shared/allowance';
import { addDays } from '@shared/dates';
import { formatAmount, formatBudget } from '@shared/money';
import { lang, t } from '../i18n';
import { bottles, monthUsedUp, wholeDown } from '../lib/allowance-view';
import { dayShortMonth, weekSpanLabel } from '../lib/format';
import { currency } from '../lib/store';
import { linkTo } from '../router';
import { IconChevronRight } from './Icons';

/** Settings, scrolled to the budget field with it focused. */
export const BUDGET_URL = '/settings/general?focus=budget';

/** Every column's height in px. */
const HEIGHT = 96;

/**
 * One column per week of the month, under the month's total, all the same height: a full column
 * is the week's share. What it spent fills it, green on pace, amber when this week spends ahead of
 * its days, red over its share: then it fills to the top and the overspend takes the top part,
 * saying by how much. Weeks ahead are a grey dashed outline. Every column is the same
 * width. Tap them for how it is worked out.
 */
export function WeekBottles({ a, onExplain }: { a: Allowance; onExplain: () => void }) {
  const language = lang.value;
  const list = bottles(a);
  const usedUp = monthUsedUp(a);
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
        {/* The hero is the month's total, so what is left this week reads here. Over: the plan card says it. */}
        {usedUp || a.weekLeftCents < 0 ? null : (
          <span class="bottles-head" aria-hidden="true">
            {t('week.leftNow', { amount: formatBudget(wholeDown(a.weekLeftCents)) })}
          </span>
        )}
        <span class="bottles" aria-hidden="true">
          {list.map((b) => {
            return (
              <span key={b.range.from} class={`bottle ${b.state} ${b.status}`}>
                <span class="glass" style={{ height: `${HEIGHT}px` }}>
                  <span class="water" style={{ height: `${Math.round(b.fill * 100)}%` }} />
                  {b.over ? (
                    <span class="spill">
                      <span>+{formatBudget(wholeUp(b.overCents))}</span>
                      {b.overPercent !== null ? <span class="pct">+{b.overPercent}%</span> : null}
                    </span>
                  ) : null}
                </span>
                <span class="b-days">{b.days}</span>
                <span class="b-amt">{formatBudget(b.state === 'ahead' ? wholeDown(b.shareCents) : wholeNear(b.spentCents))}</span>
                {b.state === 'ahead' ? null : <span class="b-of">/{formatBudget(wholeDown(b.shareCents))}</span>}
              </span>
            );
          })}
        </span>
        <span class="bottles-key" aria-hidden="true">
          <span>{t('week.key', { currency: currency.value })}</span>
          <span class="bottles-more">{t('week.details')}</span>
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

/**
 * The recovery plan, in two sentences: by how much this week is over, then what the weeks ahead
 * can spend for the month to end on budget (or why it no longer can). Null within the week's share.
 */
export function planLines(a: Allowance): { over: string; next: string; perDay: string | null } | null {
  const plan = recoveryPlan(a);
  if (!plan) return null;
  const over = t('plan.over', { amount: formatBudget(wholeUp(plan.overCents)) });
  if (plan.kind === 'last') return { over, next: t('plan.last'), perDay: null };
  if (plan.kind === 'spent') return { over, next: t('plan.spent'), perDay: null };
  const amount = wholeDown(plan.perWeekCents);
  const usual = wholeDown(plan.usualPerWeekCents);
  const vars = { amount: formatBudget(amount), usual: formatBudget(usual) };
  // A small overspend can round to the same whole figure: then no "(not 81)" beside 81.
  const same = amount === usual;
  return {
    over,
    next: plan.weeks === 1 ? t(same ? 'plan.nextWeekSame' : 'plan.nextWeek', vars) : t(same ? 'plan.nextWeeksSame' : 'plan.nextWeeks', vars),
    perDay: t('plan.perDay', { amount: formatBudget(wholeDown(plan.perDayCents)) }),
  };
}

/** Home, when this week is over its share: a short card with the plan; tap it for the whole sum. */
export function RecoveryCard({ a, onExplain }: { a: Allowance; onExplain: () => void }) {
  const lines = planLines(a);
  if (!lines) return null;
  return (
    <button type="button" class="plan-card" aria-haspopup="dialog" onClick={onExplain}>
      <span class="plan-text">
        <span class="plan-over">{lines.over}</span> <span class="plan-next">{lines.next}</span>
      </span>
      <span class="plan-chev" aria-hidden="true">
        <IconChevronRight />
      </span>
    </button>
  );
}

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
