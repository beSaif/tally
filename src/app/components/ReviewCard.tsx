/**
 * "Your week · 28 Sep – 4 Oct": Home's (and the Dashboard's) way into the weekly review, while last
 * week has entries and has not been reviewed (or skipped) on this device.
 */
import { useEffect, useState } from 'preact/hooks';
import { formatAmount } from '@shared/money';
import { lang, t } from '../i18n';
import { api, isAbortError } from '../lib/api';
import { weekRangeLabel } from '../lib/format';
import { lastCompleteWeek } from '../lib/review';
import { markReviewed, reviewedWeeks } from '../lib/review-store';
import { navigate } from '../router';
import { IconCheckWeek, IconClose } from './Icons';

export default function ReviewCard({ today }: { today: string }) {
  const week = lastCompleteWeek(today);
  const done = reviewedWeeks.value.has(week.from);
  const [spent, setSpent] = useState<{ from: string; cents: number; count: number } | null>(null);

  useEffect(() => {
    if (done) return;
    const ctrl = new AbortController();
    api
      .summary({ from: week.from, to: week.to }, { signal: ctrl.signal })
      .then((s) => setSpent({ from: week.from, cents: s.total_cents, count: s.count }))
      .catch((err: unknown) => {
        if (!isAbortError(err)) setSpent(null);
      });
    return () => ctrl.abort();
  }, [week.from, done]);

  if (done || !spent || spent.from !== week.from || spent.count === 0) return null;
  return (
    <div class="review-card">
      <button type="button" class="bill-strip review-strip" onClick={() => navigate('/review')}>
        <span class="review-mark" aria-hidden="true">
          <IconCheckWeek />
        </span>
        <span class="bill-strip-text">
          <span class="bill-name">
            {t('review.title')} · {weekRangeLabel(week, lang.value)}
          </span>
          <span class="bill-sub">{t('review.cardSub', { amount: formatAmount(spent.cents) })}</span>
        </span>
      </button>
      <button type="button" class="review-skip" aria-label={t('review.cardSkip')} title={t('review.cardSkip')} onClick={() => markReviewed(week.from)}>
        <IconClose />
      </button>
    </div>
  );
}
