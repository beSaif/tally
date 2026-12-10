/**
 * Dashboard (desktop home): the month at a glance. The hero card has the month's total against its
 * budget and, with one, its weeks as what each spent against its share; then pace stats,
 * running spend vs last month, top categories, the latest entries and the bills coming up. It reads
 * the same ledger/bills state as the phone Home and renders inside the desktop shell, so it has no
 * topline; the composer lives in the page head.
 */
import { useEffect, useState } from 'preact/hooks';
import type { BillSuggestion, Entry, Summary } from '@shared/api';
import { comparableRange, daysBetween, monthRange, previousRange } from '@shared/dates';
import { formatAmount } from '@shared/money';
import { lang, t } from '../i18n';
import { allowance } from '../lib/allowance';
import { latestEntries } from '../lib/allowance-view';
import { api, isAbortError } from '../lib/api';
import { bills, billsStalled, loadSuggestions, nextLabel, syncBills } from '../lib/bills';
import { capture, composerFocusRequest } from '../lib/capture';
import { cumulative, projectMonth, upcomingBills } from '../lib/dashboard';
import { arrowPercent, comparedLabel, deltaPercent, elapsedDays, fixedCents, monthLongYear, sumCents } from '../lib/format';
import { freshIds, loadCurrentMonth, months } from '../lib/ledger';
import { categories, currency, hasAiKey, settings } from '../lib/store';
import { today as todaySignal } from '../lib/today';
import { onAppVisible } from '../lib/visible';
import { linkTo, navigate, route, setQuery } from '../router';
import AllowanceSheet from '../components/AllowanceSheet';
import { analyticsUrl } from '../components/AppTopline';
import BillSheet from '../components/BillSheet';
import CaptureSheet from '../components/CaptureSheet';
import SyncStatus, { useResumeOutbox } from '../components/SyncStatus';
import CategoryBars from '../components/CategoryBars';
import Composer from '../components/Composer';
import EntryList from '../components/EntryList';
import EntrySheet from '../components/EntrySheet';
import ExampleChips from '../components/ExampleChips';
import Hero, { LeftHero } from '../components/Hero';
import HomeBills from '../components/HomeBills';
import HomePayments, { usePaymentLink } from '../components/HomePayments';
import ReviewCard from '../components/ReviewCard';
import SharedBalances from '../components/SharedBalances';
import SpendChart from '../components/SpendChart';
import { BudgetPrompt, RecoveryCard, WeekBottles, WeekPending } from '../components/WeekHero';

const TOP_CATEGORIES = 6;
const UPCOMING = 5;
/** Entries in the "This month" card; Transactions has them all. */
const RECENT = 6;

export default function Dashboard() {
  const [open, setOpen] = useState<Entry | null>(null);
  const [keeping, setKeeping] = useState<BillSuggestion | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [prevSummary, setPrevSummary] = useState<Summary | null>(null);
  const [explaining, setExplaining] = useState(false);
  const today = todaySignal.value;
  const language = lang.value;
  const compose = route.value.query.get('compose');

  const range = monthRange(today);
  const prev = previousRange('month', range);
  const compared = comparableRange(range, prev, today);

  useEffect(() => {
    void loadCurrentMonth();
    void syncBills();
    void loadSuggestions();
    return onAppVisible(() => {
      void loadCurrentMonth();
      void syncBills();
    });
  }, [today]);

  usePaymentLink();
  useResumeOutbox();

  useEffect(() => {
    if (compose !== '1') return;
    composerFocusRequest.value++;
    setQuery({ compose: null });
  }, [compose]);

  const current = months.value[0];
  const entries = current?.entries ?? [];
  const total = sumCents(entries);
  // A cheap signature of the month's entries: when it changes, the summaries are stale.
  const signature = `${entries.length}:${total}`;

  useEffect(() => {
    const ctrl = new AbortController();
    api
      .summary({ from: range.from, to: range.to, prev_from: compared.from, prev_to: compared.to }, { signal: ctrl.signal })
      .then(setSummary)
      .catch((err: unknown) => {
        if (!isAbortError(err)) setSummary(null);
      });
    return () => ctrl.abort();
  }, [range.from, compared.to, signature]);

  useEffect(() => {
    const ctrl = new AbortController();
    api
      .summary({ from: prev.from, to: prev.to }, { signal: ctrl.signal })
      .then(setPrevSummary)
      .catch((err: unknown) => {
        if (!isAbortError(err)) setPrevSummary(null);
      });
    return () => ctrl.abort();
  }, [prev.from]);

  const sum = summary && summary.from === range.from ? summary : null;
  const budgetCents = settings.value?.budget_cents ?? null;
  const days = daysBetween(range.from, range.to);
  const comparedWith = comparedLabel('month', prev, compared, language);
  const delta = sum ? deltaPercent(sum.total_cents, sum.previous?.total_cents) : null;
  const elapsed = elapsedDays(range, today);
  const a = allowance.value;
  const fixedSpent = fixedCents(entries, categories.value);
  // Rent and bills come once a month: only day-to-day spending has a daily pace to extrapolate;
  // the month's fixed costs (with the bills still due, once known) are added flat.
  const projected = projectMonth(total, today, range, fixedSpent, a ? a.fixed.totalCents : fixedSpent);
  const rows = sum ? [...sum.by_category].sort((a, b) => b.total_cents - a.total_cents).slice(0, TOP_CATEGORIES) : [];
  const upcoming = upcomingBills(bills.value, today, UPCOMING);
  const isEmpty = current?.status === 'ready' && entries.length === 0;
  const reportsFor = analyticsUrl();
  const hasBudget = budgetCents !== null && budgetCents > 0;
  const stats = (
    <ul class="dash-stats">
      {delta !== null ? <li>{t('dash.vsLast', { delta: t('overview.delta', { delta: arrowPercent(delta) }), period: comparedWith })}</li> : null}
      {elapsed > 0 && entries.length > 0 ? <li>{t('dash.dailyAvg', { amount: formatAmount(Math.round((total - fixedSpent) / elapsed)) })}</li> : null}
      {projected !== null ? <li>{t('dash.projected', { amount: formatAmount(projected) })}</li> : null}
    </ul>
  );

  return (
    <main class={`screen screen--list dashboard${capture.value.kind !== 'idle' ? ' capturing' : ''}`}>
      <div class="page-head">
        <div>
          <span class="lbl">{t('nav.dashboard')}</span>
          <h1 class="page-title">{monthLongYear(today, language)}</h1>
          <SyncStatus class="in-head" />
        </div>
        <Composer />
      </div>

      <section class={`card dash-hero${hasBudget ? ' dash-week' : ''}`}>
        <div class="dash-hero-main">
          {hasBudget && !(current?.status === 'error' && entries.length === 0) && !(a === null && billsStalled.value) ? (
            <LeftHero a={a} totalCents={total} fixedCents={fixedSpent} budgetCents={budgetCents} currency={currency.value} today={today} />
          ) : (
            <Hero totalCents={total} fixedCents={fixedSpent} budgetCents={hasBudget ? budgetCents : null} currency={currency.value} today={today} />
          )}
          <SharedBalances />
          {hasBudget ? null : <BudgetPrompt />}
          {a ? <RecoveryCard a={a} onExplain={() => setExplaining(true)} /> : null}
        </div>
        {hasBudget ? (
          <div class="dash-week-side">
            {/* Not worked out yet (the month or the bills are loading, or cannot sync): no bottles rather than wrong ones. */}
            {a ? <WeekBottles a={a} onExplain={() => setExplaining(true)} /> : <WeekPending busy={!current?.loaded} />}
          </div>
        ) : null}
      </section>

      <ReviewCard today={today} />

      <div class="dash-grid">
        <div class="dash-col">
          <section class="card">
            <div class="card-head">
              <h2 class="lbl card-title">{t('dash.chartTitle')}</h2>
              {/* The month's pace sits with the chart it describes, away from the week's per-day figure. */}
              {stats}
            </div>
            {sum ? (
              <SpendChart
                current={cumulative(sum.by_day, range.from, range.to, today)}
                previous={prevSummary && prevSummary.from === prev.from ? cumulative(prevSummary.by_day, prev.from, prev.to).slice(0, days) : []}
                days={days}
                from={range.from}
                prevFrom={prev.from}
                budgetCents={budgetCents}
                fixedCents={fixedSpent}
                language={language}
              />
            ) : (
              <div class="chart-pending" aria-hidden="true" />
            )}
          </section>

          <section class="card">
            <div class="card-head">
              <h2 class="lbl card-title">{t('dash.recent')}</h2>
              <a class="card-link" href="/transactions" onClick={linkTo('/transactions')}>
                {t('dash.allTransactions')}
              </a>
            </div>
            {current?.status === 'error' && entries.length === 0 ? (
              <p class="dash-note">
                {t('home.loadFailed')}{' '}
                <button
                  type="button"
                  class="link"
                  onClick={() => {
                    // The bills too: offline they did not come in either, and the week needs them.
                    void loadCurrentMonth();
                    void syncBills();
                  }}
                >
                  {t('common.tryAgain')}
                </button>
              </p>
            ) : null}
            {isEmpty ? (
              <div class="dash-empty">
                <p class="dash-note">{t(hasAiKey.value ? 'home.empty' : 'home.emptyNoKey')}</p>
                <ExampleChips />
              </div>
            ) : null}
            {entries.length > 0 ? <EntryList entries={latestEntries(entries, RECENT)} totalsFrom={entries} today={today} currency={currency.value} fresh={freshIds.value} onOpen={setOpen} /> : null}
          </section>

        </div>
        <div class="dash-col">
          <section class="card">
            <div class="card-head">
              <h2 class="lbl card-title">{t('dash.categories')}</h2>
              <a class="card-link" href={reportsFor} onClick={linkTo(reportsFor)}>
                {t('dash.openAnalytics')}
              </a>
            </div>
            {rows.length > 0 && sum ? (
              <CategoryBars rows={rows} totalCents={sum.total_cents} comparedWith={comparedWith} comparing={(sum.previous?.total_cents ?? 0) > 0} onOpen={() => navigate(reportsFor)} />
            ) : (
              <p class="dash-note">{t('dash.noCategories')}</p>
            )}
          </section>

          <section class="card">
            <div class="card-head">
              <h2 class="lbl card-title">{t('dash.upcoming')}</h2>
              <a class="card-link" href="/bills" onClick={linkTo('/bills')}>
                {t('dash.calendar')}
              </a>
            </div>
            <HomePayments />
            <HomeBills onKeep={setKeeping} />
            {upcoming.length > 0 ? (
              <ul class="dash-bills">
                {upcoming.map((b) => (
                  <li key={b.id}>
                    <button type="button" onClick={() => navigate(`/bills?id=${encodeURIComponent(b.id)}`)}>
                      <span class="name">{b.description}</span>
                      <span class="when">{nextLabel(b.next_due)}</span>
                      <span class="amt">{formatAmount(b.amount_cents)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : bills.value.length === 0 ? (
              <p class="dash-note">{t('dash.noBills')}</p>
            ) : null}
          </section>
        </div>
      </div>

      <CaptureSheet />
      {explaining && a ? <AllowanceSheet a={a} currency={currency.value} onClose={() => setExplaining(false)} /> : null}
      {open ? <EntrySheet key={open.id} entry={open} onClose={() => setOpen(null)} /> : null}
      {keeping ? <BillSheet key={keeping.key} target={{ kind: 'keep', suggestion: keeping }} onClose={() => setKeeping(null)} /> : null}
    </main>
  );
}
