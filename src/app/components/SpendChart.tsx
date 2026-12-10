/**
 * Running spend through the month (desktop dashboard): this month's cumulative line in ink, last
 * month's faint behind it, a dashed budget pace when a budget is set (from the fixed costs paid,
 * then day-to-day spending at an even rate), an accent dot at today.
 * Plain inline SVG that scales with its card; names sit at the line ends instead of a legend, and
 * a hairline + tooltip follows the pointer. Colour carries nothing alone: the lines differ in
 * weight and dash, and the same numbers are in the tooltip and the aria-label.
 */
import { useState } from 'preact/hooks';
import type { ResolvedLanguage } from '@shared/api';
import { formatAmount } from '@shared/money';
import { t } from '../i18n';
import { dayShortMonth, monthLong } from '../lib/format';
import { dayAt, niceTicks, spreadLabels } from '../lib/dashboard';

interface Props {
  /** Running totals from day 1 to today (cents); shorter than `days` while the month runs. */
  current: readonly number[];
  /** Last month's running totals for its whole length. */
  previous: readonly number[];
  /** Days in the month being drawn. */
  days: number;
  /** First day of the month being drawn and of the one before it. */
  from: string;
  prevFrom: string;
  budgetCents: number | null;
  /** Of the budget, the fixed costs paid so far: the pace starts from them instead of from nothing (rent comes on day one). */
  fixedCents?: number;
  language: ResolvedLanguage;
}

const W = 720;
const H = 240;
const PAD = { l: 46, r: 78, t: 14, b: 26 };
const PW = W - PAD.l - PAD.r;
const PH = H - PAD.t - PAD.b;
/** The least space between two end labels in the gutter (their text is 10px). */
const LABEL_GAP = 14;

export default function SpendChart({ current, previous, days, from, prevFrom, budgetCents, fixedCents = 0, language }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const budget = budgetCents && budgetCents > 0 ? budgetCents : null;
  // Day one's pace: the fixed costs paid, plus one day of what the budget leaves for day-to-day.
  const fixed = budget ? Math.min(Math.max(0, fixedCents), budget) : 0;
  const paceStart = budget ? fixed + (budget - fixed) / days : 0;
  const top = Math.max(0, ...current, ...previous, budget ?? 0);
  const ticks = niceTicks(top);
  const yMax = ticks[ticks.length - 1] ?? 100;
  const x = (day: number) => PAD.l + (days > 1 ? ((day - 1) / (days - 1)) * PW : 0);
  const y = (cents: number) => PAD.t + PH - (cents / yMax) * PH;
  const line = (vals: readonly number[]) => vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i + 1).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');

  const now = current.length;
  const nowValue = now > 0 ? (current[now - 1] ?? 0) : null;
  const month = monthLong(from, language);
  const prevMonth = monthLong(prevFrom, language);
  const xDays = [...new Set([1, 8, 15, 22, days])].filter((d) => d <= days);
  const area = now > 0 ? `${line(current)} L${x(now).toFixed(1)} ${y(0).toFixed(1)} L${x(1).toFixed(1)} ${y(0).toFixed(1)} Z` : '';

  // End labels: this month's rides its dot (or the gutter near the right edge); last month's and
  // the budget pace sit in the gutter. Those sharing the gutter are spread so none overlap.
  const gutter = PAD.l + PW + 8;
  const prevEnd = previous.length > 0 ? previous[previous.length - 1] ?? 0 : null;
  const curLabelInGutter = now > 0 && x(now) > PAD.l + PW - 56;
  const inGutter: Array<{ key: 'cur' | 'prev' | 'pace'; y: number }> = [];
  if (nowValue !== null && curLabelInGutter) inGutter.push({ key: 'cur', y: y(nowValue) });
  if (prevEnd !== null) inGutter.push({ key: 'prev', y: y(prevEnd) });
  if (budget) inGutter.push({ key: 'pace', y: y(budget) });
  const spread = spreadLabels(
    inGutter.map((l) => l.y),
    LABEL_GAP,
    PAD.t + 4,
    PAD.t + PH,
  );
  const gutterY = (key: 'cur' | 'prev' | 'pace') => spread[inGutter.findIndex((l) => l.key === key)] ?? 0;
  const curY = nowValue !== null ? (curLabelInGutter ? gutterY('cur') : y(nowValue)) : 0;
  const prevY = gutterY('prev');
  const paceY = gutterY('pace');

  const label = t('dash.chartLabel', { month, prev: prevMonth });
  const point = (e: PointerEvent) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const vx = ((e.clientX - r.left) / r.width) * W;
    const day = Math.round(((vx - PAD.l) / PW) * (days - 1)) + 1;
    setHover(Math.min(days, Math.max(1, day)));
  };

  const hd = hover !== null ? hover - 1 : null;
  const hCur = hd !== null ? current[hd] : undefined;
  const hPrev = hd !== null ? previous[hd] : undefined;

  return (
    <div class="spend-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label} onPointerMove={point} onPointerLeave={() => setHover(null)}>
        <title>{label}</title>
        {ticks.map((v) => (
          <g key={v}>
            <line class="grid" x1={PAD.l} x2={PAD.l + PW} y1={y(v)} y2={y(v)} />
            <text class="axis" x={PAD.l - 8} y={y(v) + 3.5} text-anchor="end">
              {formatAmount(v, { decimals: false })}
            </text>
          </g>
        ))}
        <line class="base" x1={PAD.l} x2={PAD.l + PW} y1={y(0)} y2={y(0)} />
        {xDays.map((d) => (
          <text key={d} class="axis" x={x(d)} y={H - 6} text-anchor={d === 1 ? 'start' : d === days ? 'end' : 'middle'}>
            {d}
          </text>
        ))}

        {budget ? <line class="pace" x1={x(1)} y1={y(paceStart)} x2={x(days)} y2={y(budget)}><title>{t('dash.budgetPace')}</title></line> : null}
        {previous.length > 0 ? <path class="prev" d={line(previous)} /> : null}
        {area ? <path class="area" d={area} /> : null}
        {now > 0 ? <path class="cur" d={line(current)} /> : null}
        {nowValue !== null ? <circle class="dot" cx={x(now)} cy={y(nowValue)} r="4" /> : null}

        {prevEnd !== null ? (
          <text class="end prev-end" x={gutter} y={prevY + 3.5}>
            {prevMonth}
          </text>
        ) : null}
        {nowValue !== null ? (
          <text class="end cur-end" x={curLabelInGutter ? gutter : x(now) + 10} y={curY + 3.5}>
            {month}
          </text>
        ) : null}
        {budget ? (
          <text class="end pace-end" x={gutter} y={paceY + 3.5}>
            {t('dash.budgetPace')}
          </text>
        ) : null}

        {hover !== null ? <line class="cross" x1={x(hover)} x2={x(hover)} y1={PAD.t} y2={y(0)} /> : null}
      </svg>
      {hover !== null ? (
        <div class={`chart-tip${x(hover) > W * 0.65 ? ' flip' : ''}`} style={{ left: `${(x(hover) / W) * 100}%` }} role="presentation">
          <b>{dayShortMonth(dayAt(from, hover - 1), language)}</b>
          {hCur !== undefined ? (
            <span>
              {month} {formatAmount(hCur)}
            </span>
          ) : null}
          {hPrev !== undefined ? (
            <span class="dim">
              {prevMonth} {formatAmount(hPrev)}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
