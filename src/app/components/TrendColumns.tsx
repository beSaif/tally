/**
 * A period's spending as thin columns (Analytics and the chat's summary card): one per day, or per
 * month for a year. Ink columns, today's in the accent, slots still to come as faint stubs; a dashed
 * line at the average day when there is one. Tap or hover a column for its day and amount; the
 * same numbers are in each column's label for screen readers.
 */
import { useState } from 'preact/hooks';
import { formatAmount } from '@shared/money';
import type { TrendBucket } from '../lib/analytics';

interface Props {
  buckets: readonly TrendBucket[];
  /** A column's name in the tooltip ("Mon 5 Oct", "October"). */
  label: (b: TrendBucket) => string;
  /** The short tick under a column, or null for none. */
  tick: (b: TrendBucket, i: number) => string | null;
  /** The average per slot, drawn as a dashed line. */
  averageCents?: number | null;
  compact?: boolean;
}

export default function TrendColumns({ buckets, label, tick, averageCents, compact }: Props) {
  const [hot, setHot] = useState<number | null>(null);
  const top = Math.max(1, ...buckets.map((b) => b.cents), averageCents ?? 0);
  const shown = hot !== null ? buckets[hot] : undefined;
  const avg = averageCents && averageCents > 0 ? (averageCents / top) * 100 : null;
  return (
    <div class={`trend${compact ? ' compact' : ''}`} onPointerLeave={() => setHot(null)}>
      <div class="trend-tip" aria-hidden="true">
        {shown ? (
          <>
            <span>{label(shown)}</span>
            <b class="mono">{formatAmount(shown.cents)}</b>
          </>
        ) : null}
      </div>
      <div class="trend-plot">
        {avg !== null ? <span class="trend-avg" style={{ bottom: `${avg}%` }} aria-hidden="true" /> : null}
        {buckets.map((b, i) => (
          <button
            key={b.day}
            type="button"
            class={`trend-col${b.ahead ? ' ahead' : ''}${b.today ? ' today' : ''}${hot === i ? ' hot' : ''}`}
            aria-label={`${label(b)}: ${formatAmount(b.cents)}`}
            onPointerEnter={() => setHot(i)}
            onFocus={() => setHot(i)}
            onClick={() => setHot(hot === i ? null : i)}
          >
            <i style={{ height: b.ahead ? undefined : `${b.cents > 0 ? Math.max(3, (b.cents / top) * 100) : 0}%` }} />
          </button>
        ))}
      </div>
      <div class="trend-ticks" aria-hidden="true">
        {buckets.map((b, i) => (
          <span key={b.day}>{tick(b, i) ?? ''}</span>
        ))}
      </div>
    </div>
  );
}
