/**
 * Analytics (design A.3, spec §3.6): week / month / year totals with the change on the period
 * before, the period day by day (month by month for a year), fixed vs day-to-day, category bars
 * with a drill-down per category, the month's report and export. Questions go to the Chat tab.
 * The period lives in the URL (`?p=month&d=2026-09-14`), so going back or switching views returns
 * to it.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Entry, ResolvedLanguage, Summary, SummaryCategory } from '@shared/api';
import { comparableRange, periodRange, previousRange, shiftAnchor, type PeriodKind } from '@shared/dates';
import { formatAmount } from '@shared/money';
import { lang, localeOf, t } from '../i18n';
import { anchorDay, horizonDay, splitFixed, trendBuckets, type TrendBucket } from '../lib/analytics';
import { api, isAbortError } from '../lib/api';
import { arrowPercent, comparedLabel, deltaPercent, elapsedDays, elapsedMonths, monthLong, periodLabel, todayLocal, weekdayDayMonth } from '../lib/format';
import { categories, currency } from '../lib/store';
import { linkTo, route, setQuery } from '../router';
import AppTopline, { rememberAnalytics } from '../components/AppTopline';
import CategoryBars from '../components/CategoryBars';
import CategorySheet from '../components/CategorySheet';
import EntrySheet from '../components/EntrySheet';
import TrendColumns from '../components/TrendColumns';

const KINDS: readonly PeriodKind[] = ['week', 'month', 'year'];

/** A column's tick: weekday letters for a week, every seventh day for a month, month letters for a year. */
function tickFor(kind: PeriodKind, language: ResolvedLanguage) {
  const locale = localeOf(language);
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' });
  const month = new Intl.DateTimeFormat(locale, { month: 'narrow', timeZone: 'UTC' });
  const at = (day: string) => new Date(`${day}T12:00:00Z`);
  return (b: TrendBucket, i: number): string | null => {
    if (kind === 'week') return weekday.format(at(b.day));
    if (kind === 'year') return month.format(at(b.day));
    return i % 7 === 0 ? String(Number(b.day.slice(8))) : null;
  };
}

function kindOf(p: string | null): PeriodKind {
  return p === 'week' || p === 'year' ? p : 'month';
}

type Load = { status: 'loading' } | { status: 'ready'; summary: Summary } | { status: 'error' };

/** The drill-down that is open: a category id, or null for "Other". */
type Open = { id: string | null };

export default function Overview() {
  const query = route.value.query;
  const kind = kindOf(query.get('p'));
  const today = todayLocal();
  const anchor = anchorDay(query.get('d'), today);
  // The period holding today needs no ?d=; one before or after it keeps its day in the URL.
  const setAnchor = (day: string) => {
    const r = periodRange(kind, day);
    setQuery({ d: r.from <= today && today <= r.to ? null : day });
  };
  const range = periodRange(kind, anchor);
  const prev = previousRange(kind, range);
  const compared = comparableRange(range, prev, today);
  const nextRange = periodRange(kind, shiftAnchor(kind, anchor, 1));
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  // The newest entry's day, from the last summary: next goes as far as entries dated ahead.
  const [lastDay, setLastDay] = useState<string | null>(null);
  const canGoNext = nextRange.from <= horizonDay(today, lastDay);
  const ahead = range.from > today;
  const [attempt, setAttempt] = useState(0);
  // ?c=<category id> (or "other") opens that category's drill-down, as the chat's buttons do.
  const [open, setOpen] = useState<Open | null>(() => {
    const c = query.get('c');
    return c ? { id: c === 'other' ? null : c } : null;
  });
  useEffect(() => {
    if (!open && query.get('c')) setQuery({ c: null });
  }, [open]);
  const [editing, setEditing] = useState<{ entry: Entry; from: Open } | null>(null);
  const language = lang.value;

  // The Ledger | Analytics switch comes back to this period.
  useEffect(() => rememberAnalytics(location.pathname + location.search), [route.value]);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoad((l) => (l.status === 'ready' ? l : { status: 'loading' }));
    api
      .summary({ from: range.from, to: range.to, prev_from: compared.from, prev_to: compared.to }, { signal: ctrl.signal })
      .then((summary) => {
        setLoad({ status: 'ready', summary });
        setLastDay(summary.last_day);
      })
      .catch((err: unknown) => {
        if (!isAbortError(err)) setLoad({ status: 'error' });
      });
    return () => ctrl.abort();
  }, [kind, range.from, range.to, compared.to, attempt]);

  const summary = load.status === 'ready' && load.summary.from === range.from && load.summary.to === range.to ? load.summary : null;
  const total = summary?.total_cents ?? 0;
  const count = summary?.count ?? 0;
  const label = periodLabel(kind, range, language);
  const comparedWith = comparedLabel(kind, prev, compared, language);
  let stats: string;
  if (ahead) {
    // A period still to come has no days behind it to average over.
    stats = t('overview.statsAhead', { count });
  } else if (kind === 'year') {
    const m = elapsedMonths(range, today);
    stats = t('overview.statsYear', { avg: formatAmount(m > 0 ? Math.round(total / m) : 0) });
  } else {
    const d = elapsedDays(range, today);
    stats = t('overview.stats', { count, avg: formatAmount(d > 0 ? Math.round(total / d) : 0) });
  }

  const reportUrl = `/report?m=${range.from.slice(0, 7)}`;
  const change = summary && !ahead ? deltaPercent(total, summary.previous?.total_cents) : null;
  const buckets = trendBuckets(range, summary?.by_day ?? [], today, kind === 'year');
  const begun = buckets.filter((b) => !b.ahead).length;
  const average = begun > 1 && total > 0 ? Math.round(total / begun) : null;
  const columnLabel = (b: TrendBucket) => (kind === 'year' ? monthLong(b.day, language) : weekdayDayMonth(b.day, language));
  const rows = summary?.by_category ?? [];
  const uncategorised = rows.find((r) => r.category_id === null)?.count ?? 0;
  const split = splitFixed(rows, categories.value);
  const budgets = kind === 'month' ? new Map(categories.value.filter((c) => (c.budget_cents ?? 0) > 0).map((c) => [c.id, c.budget_cents ?? 0])) : undefined;
  // The open drill-down's row; a category emptied by an edit stays open at zero.
  const openRow: SummaryCategory | null = open
    ? (rows.find((r) => r.category_id === open.id) ?? {
        category_id: open.id,
        name: categories.value.find((c) => c.id === open.id)?.name ?? null,
        total_cents: 0,
        count: 0,
      })
    : null;

  return (
    <main class="screen overview">
      <AppTopline />

      <div class="ov-cols">
        <div class="ov-main">
          <div class="tabs" role="tablist" aria-label={t('overview.periods')}>
            {KINDS.map((k) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={k === kind}
                class={k === kind ? 'on' : ''}
                onClick={() => {
                  if (k !== kind) setQuery({ p: k });
                }}
              >
                {t(`overview.${k}`)}
              </button>
            ))}
          </div>

          <div class="period">
            <button type="button" aria-label={t('overview.prev')} onClick={() => setAnchor(shiftAnchor(kind, anchor, -1))}>
              ‹
            </button>
            <h1 class="lbl" aria-live="polite">
              {label}
            </h1>
            <button type="button" aria-label={t('overview.next')} disabled={!canGoNext} onClick={() => setAnchor(shiftAnchor(kind, anchor, 1))}>
              ›
            </button>
          </div>

          <section class={`ov-card ov-total${summary ? '' : ' pending'}`}>
            <div class="ov-card-head">
              <span class="ov-card-t">{t('overview.spent')}</span>
              {change !== null ? (
                <span class={`ov-delta${change > 0 ? ' up' : change < 0 ? ' down' : ''}`} title={t('overview.deltaLabel', { delta: arrowPercent(change), period: comparedWith })}>
                  {t('overview.deltaLabel', { delta: arrowPercent(change), period: comparedWith })}
                </span>
              ) : null}
            </div>
            <div class="amount-row">
              <span class="big ov-num">{formatAmount(total)}</span>
              <span class="cur">{currency.value}</span>
            </div>
            <div class="meta-row stats">
              <span>{stats}</span>
            </div>
            {count > 0 && !ahead ? (
              <>
                <TrendColumns buckets={buckets} label={columnLabel} tick={tickFor(kind, language)} averageCents={average} />
                {average !== null ? <p class="trend-key">{t(kind === 'year' ? 'overview.avgMonthKey' : 'overview.avgDayKey')}</p> : null}
              </>
            ) : null}
          </section>

          {load.status === 'error' ? (
            <p class="ov-note">
              {t('overview.loadFailed')}{' '}
              <button type="button" class="link" onClick={() => setAttempt(attempt + 1)}>
                {t('common.tryAgain')}
              </button>
            </p>
          ) : null}

          {split && total > 0 ? (
            <section class="ov-card ov-split">
              <div class="ov-card-head">
                <span class="ov-card-t">{t('overview.splitTitle')}</span>
                <span class="ov-card-aside">{t('overview.share', { share: Math.round((split.fixed / total) * 100) })} {t('overview.fixedShort')}</span>
              </div>
              <div class="split-bar" aria-hidden="true">
                <span class="split-fixed" style={{ flexGrow: split.fixed }} />
                <span class="split-daily" style={{ flexGrow: Math.max(0, split.daily) }} />
              </div>
              <div class="split-key">
                <span class="k fixed">
                  {t('overview.fixedShort')} <b>{formatAmount(split.fixed)}</b>
                </span>
                <span class="k daily">
                  {t('overview.dailyShort')} <b>{formatAmount(split.daily)}</b>
                </span>
              </div>
            </section>
          ) : null}

          {summary && summary.by_category.length > 0 ? (
            <section class="ov-card ov-cats">
              <div class="ov-card-head">
                <span class="ov-card-t">{t('overview.where')}</span>
              </div>
              <CategoryBars rows={summary.by_category} totalCents={total} comparedWith={comparedWith} comparing={(summary.previous?.total_cents ?? 0) > 0} budgets={budgets} onOpen={(c) => setOpen({ id: c.category_id })} />
              {uncategorised > 0 ? (
                <button type="button" class="link nudge" onClick={() => setOpen({ id: null })}>
                  {t('overview.uncategorised', { count: uncategorised })}
                </button>
              ) : null}
            </section>
          ) : null}
          {summary && summary.by_category.length === 0 ? <p class="ov-note ov-empty">{t('overview.empty')}</p> : null}

          <div class="ov-links">
            {kind === 'month' && !ahead ? (
              <a class="ov-pill" href={reportUrl} onClick={linkTo(reportUrl)}>
                {t('overview.report', { month: monthLong(range.from, language) })}
              </a>
            ) : null}
            <a class="ov-pill" href={api.exportUrl(range.from, range.to)} download>
              {t('overview.export')}
            </a>
          </div>
        </div>
      </div>

      {open && openRow ? (
        <CategorySheet
          key={`${open.id ?? 'other'}:${range.from}:${attempt}`}
          category={openRow}
          kind={kind}
          range={range}
          periodLabel={label}
          periodTotalCents={total}
          onOpenEntry={(e) => {
            setEditing({ entry: e, from: open });
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      ) : null}
      {editing ? (
        <EntrySheet
          key={editing.entry.id}
          entry={editing.entry}
          onClose={() => {
            // The entry may have moved category, amount or month: recount the period, then go
            // back to the category it was opened from.
            setAttempt((a) => a + 1);
            setOpen(editing.from);
            setEditing(null);
          }}
        />
      ) : null}
    </main>
  );
}
