/**
 * Why this week's figure is what it is, in four lines: what the month had left for day-to-day
 * spending when the week began, the week's share of it, what the week has spent, and what is left.
 * One sentence on fixed costs and carrying over (when the week is over, the recovery plan instead:
 * what the weeks ahead can spend to end the month on budget), and where to change the budget.
 */
import type { Allowance } from '@shared/allowance';
import { formatAmount } from '@shared/money';
import { lang, t } from '../i18n';
import { weekShare } from '../lib/allowance-view';
import { weekSpanLabel } from '../lib/format';
import { navigate } from '../router';
import { IconClose } from './Icons';
import Sheet from './Sheet';
import { BUDGET_URL, planLines } from './WeekHero';

/** "−240.00" for what comes off, a plain amount otherwise (negative ones keep their sign). */
const signed = (cents: number, minus = false) => (minus ? `−${formatAmount(cents)}` : cents < 0 ? `−${formatAmount(-cents)}` : formatAmount(cents));

function Row({ label, cents, minus, strong, acc }: { label: string; cents: number; minus?: boolean; strong?: boolean; acc?: boolean }) {
  return (
    <li class={`${strong ? 'sum' : ''}${acc ? ' acc' : ''}`.trim()}>
      <span>{label}</span>
      <span class="mono">{signed(cents, minus)}</span>
    </li>
  );
}

export default function AllowanceSheet({ a, currency, onClose }: { a: Allowance; currency: string; onClose: () => void }) {
  const language = lang.value;
  const go = (url: string) => {
    onClose();
    navigate(url);
  };
  const share = weekShare(a);
  const over = a.weekLeftCents < 0;
  const plan = planLines(a);
  return (
    <Sheet label={t('week.title')} onClose={onClose} class="allowance-sheet">
      <div class="sheet-head">
        <span class="lbl ink">
          {t('week.title')} · {weekSpanLabel(a.week, language)}
        </span>
        <button type="button" class="ibtn ghost sm" aria-label={t('common.close')} onClick={onClose}>
          <IconClose />
        </button>
      </div>
      <ul class="calc" aria-label={`${t('week.title')}, ${currency}`}>
        <Row label={t('week.monthLeft')} cents={share.poolCents} />
        <Row label={t('week.share')} cents={a.allowanceCents} />
        <Row label={t('week.spentThisWeek')} cents={a.weekSpentCents} minus />
        {/* Over: the label says so, the amount stays positive (no "Over −31.92"). */}
        <Row label={over ? t('week.over') : t('week.left')} cents={Math.abs(a.weekLeftCents)} strong acc={over} />
      </ul>
      {plan ? (
        <div class="calc-plan">
          <p>
            <span class="plan-over">{plan.over}</span> {plan.next}
          </p>
          {plan.perDay ? <p class="note">{plan.perDay}</p> : null}
        </div>
      ) : (
        <p class="note calc-how">{t('week.how')}</p>
      )}
      <div class="calc-links">
        <button type="button" class="link" onClick={() => go(BUDGET_URL)}>
          {t('week.changeBudget')}
        </button>
      </div>
    </Sheet>
  );
}
