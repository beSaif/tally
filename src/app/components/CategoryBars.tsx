import type { SummaryCategory } from '@shared/api';
import { formatAmount, formatBudget, percentOf } from '@shared/money';
import { t } from '../i18n';
import { arrowPercent, categoryChange, type CategoryChange } from '../lib/format';

interface Props {
  rows: readonly SummaryCategory[];
  /** The period's total, for each category's share. */
  totalCents: number;
  /** What the changes compare with ("September", "1–5 Sept"). */
  comparedWith: string;
  /** The compared period had spending: each row shows its change, under a caption naming that period. */
  comparing: boolean;
  /** Monthly budgets by category id, marked on the bars (month view only). */
  budgets?: ReadonlyMap<string, number>;
  /** Makes each row a button (Analytics' drill-down); the report leaves it out. */
  onOpen?: (row: SummaryCategory) => void;
}

function changeText(change: Exclude<CategoryChange, null>): string {
  if (change.kind === 'new') return t('overview.new');
  if (change.kind === 'same') return t('overview.same');
  return t('overview.delta', { delta: arrowPercent(change.percent) });
}

/**
 * Category bars (design A.3): sorted desc, widths relative to the top, share of the total. Bars are
 * ink; one turns to the accent only once its category is at or past its budget (the accent means
 * "over", never "largest").
 */
export default function CategoryBars({ rows, totalCents, comparedWith, comparing, budgets, onOpen }: Props) {
  const sorted = [...rows].sort((a, b) => b.total_cents - a.total_cents);
  const top = sorted[0]?.total_cents ?? 0;
  return (
    <>
      {comparing && sorted.length > 0 ? <p class="lbl bars-cap">{t('overview.compared', { period: comparedWith })}</p> : null}
      <ul class={`bars${onOpen ? ' open' : ''}`}>
        {sorted.map((c) => {
          const width = top > 0 ? Math.max(1, Math.round((c.total_cents / top) * 100)) : 0;
          const change = categoryChange(c.total_cents, c.prev_total_cents, comparing);
          const share = percentOf(c.total_cents, totalCents);
          const name = c.name ?? t('common.other');
          const budget = c.category_id !== null ? budgets?.get(c.category_id) : undefined;
          const over = budget !== undefined && c.total_cents >= budget;
          const body = (
            <>
              <span class="top">
                <b>
                  {name}
                  {change ? (
                    <span
                      class={`delta ${change.kind}`}
                      title={change.kind === 'new' ? t('overview.newLabel', { period: comparedWith }) : t('overview.deltaLabel', { delta: arrowPercent(change.percent), period: comparedWith })}
                    >
                      {changeText(change)}
                    </span>
                  ) : null}
                </b>
                <span>
                  <span class="share" title={t('overview.shareLabel', { share })}>
                    {t('overview.share', { share })}
                  </span>
                  <span class={over ? 'amt over' : 'amt'}>{formatAmount(c.total_cents)}</span>
                  {onOpen ? <span class="chev" aria-hidden="true">›</span> : null}
                </span>
              </span>
              <span class="track" aria-hidden="true">
                <span class={`fill${over ? ' acc' : ''}`} style={{ width: `${width}%` }} />
                {budget !== undefined && top > 0 ? (
                  <span class="mark" title={t('overview.budgetMark', { budget: formatBudget(budget) })} style={{ left: `${Math.min(100, (budget / top) * 100)}%` }} />
                ) : null}
              </span>
            </>
          );
          return (
            <li key={c.category_id ?? 'other'}>
              {onOpen ? (
                <button type="button" class="bar-btn" title={t('overview.openCategory', { name })} onClick={() => onOpen(c)}>
                  {body}
                </button>
              ) : (
                body
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}
