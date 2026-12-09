/**
 * Weekly review (`/review?w=YYYY-MM-DD`): a two-minute look back at last week (Monday to Sunday;
 * ‹ steps back). Its total against what the week could spend, the categories that moved most from
 * the four weeks before, its biggest expenses, the entries to sort (one tap files them), habits
 * that look like new bills, then this week's allowance and bills. An AI summary on request when
 * this device has a key. "Done" remembers the week (lib/review-store.ts) so Home stops offering it.
 * The Monday notification opens it.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { BillSuggestion, Entry } from '@shared/api';
import { addDays, weekRange, type DayRange } from '@shared/dates';
import { formatAmount, formatBudget, percentOf } from '@shared/money';
import { lang, t } from '../i18n';
import { allowance } from '../lib/allowance';
import { api, isAbortError } from '../lib/api';
import { biggestEntries } from '../lib/analytics';
import { bills, loadSuggestions, nextLabel, suggestions, syncBills } from '../lib/bills';
import { arrowPercent, dayShortMonth, weekRangeLabel } from '../lib/format';
import { loadCurrentMonth, replaceEntry } from '../lib/ledger';
import {
  billsDueIn,
  categoryChanges,
  entriesToSort,
  lastCompleteWeek,
  reviewLoadRange,
  reviewWeek,
  weekAllowanceCents,
  weekSummary,
  weekTotals,
  type CategoryChange,
  type ToSort,
} from '../lib/review';
import { markReviewed, reviewedWeeks } from '../lib/review-store';
import { categories, currency, settings } from '../lib/store';
import { showToast } from '../lib/toast';
import { today as todaySignal } from '../lib/today';
import { back, linkTo, route, setQuery } from '../router';
import BillSheet from '../components/BillSheet';
import { EntryAmount } from '../components/EntryList';
import { Suggestion } from '../components/HomeBills';
import ReportSummary from '../components/ReportSummary';
import { BUDGET_URL } from '../components/WeekHero';

const BIGGEST = 3;

type Load = { status: 'loading' } | { status: 'ready'; from: string; entries: Entry[]; sort: ToSort[] } | { status: 'error' };

export default function Review() {
  const today = todaySignal.value;
  const language = lang.value;
  const week = reviewWeek(route.value.query.get('w'), today);
  const last = lastCompleteWeek(today);
  const isLast = week.from === last.from;
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [keeping, setKeeping] = useState<BillSuggestion | null>(null);

  // This week's allowance and bills come from the shared state Home uses.
  useEffect(() => {
    void loadCurrentMonth();
    void syncBills();
    void loadSuggestions();
  }, [today]);

  useEffect(() => {
    const ctrl = new AbortController();
    const range = reviewLoadRange(week);
    setLoad((l) => (l.status === 'ready' ? l : { status: 'loading' }));
    api
      .listEntries(range.from, range.to, { signal: ctrl.signal })
      // What to sort is picked once, so a row stays (as filed) after its tap.
      .then(({ entries }) => setLoad({ status: 'ready', from: week.from, entries, sort: entriesToSort(entries, week) }))
      .catch((err: unknown) => {
        if (!isAbortError(err)) setLoad({ status: 'error' });
      });
    return () => ctrl.abort();
  }, [week.from, attempt]);

  const data = load.status === 'ready' && load.from === week.from ? load : null;
  const setEntries = (update: (entries: Entry[]) => Entry[]) => setLoad((l) => (l.status === 'ready' ? { ...l, entries: update(l.entries) } : l));
  const reviewed = reviewedWeeks.value.has(week.from);
  // Habits that look like bills, paid during the week.
  const habits = suggestions.value.filter((s) => s.seen.some((d) => d >= week.from && d <= week.to));
  const step = (n: number) => {
    const from = addDays(week.from, 7 * n);
    setQuery({ w: from >= last.from ? null : from });
  };
  const done = () => {
    markReviewed(week.from);
    back('/');
  };

  return (
    <main class="screen report review">
      <header class="topline">
        <button type="button" onClick={() => back('/')}>
          {t('common.back')}
        </button>
        <span>{t('review.title')}</span>
      </header>

      <p class="lbl rp-kicker">
        {t('review.label')}
        {reviewed ? <span class="rv-reviewed"> · ✓ {t('review.reviewed')}</span> : null}
      </p>
      <div class="period">
        <button type="button" aria-label={t('review.prev')} onClick={() => step(-1)}>
          ‹
        </button>
        <h1 class="rp-title" aria-live="polite">
          {weekRangeLabel(week, language)}
        </h1>
        <button type="button" aria-label={t('review.next')} disabled={isLast} onClick={() => step(1)}>
          ›
        </button>
      </div>

      {load.status === 'error' ? (
        <p class="ov-note">
          {t('review.loadFailed')}{' '}
          <button type="button" class="link" onClick={() => setAttempt(attempt + 1)}>
            {t('common.tryAgain')}
          </button>
        </p>
      ) : null}
      {data ? (
        <ReviewBody week={week} entries={data.entries} sort={data.sort} setEntries={setEntries} />
      ) : load.status !== 'error' ? (
        // Also while stepping to another week, so the old week's figures never sit under the new dates.
        <div class="rp-pending" aria-busy="true" />
      ) : null}

      {data ? (
        <div class="rp-cols">
          {habits.length > 0 ? (
            <div class="rp-col rv-habits">
              <h2 class="lbl sec">{t('review.habits')}</h2>
              {habits.map((s) => (
                <Suggestion key={s.key} s={s} onKeep={setKeeping} />
              ))}
            </div>
          ) : null}
          {isLast ? (
            <div class="rp-col">
              <ThisWeek today={today} />
            </div>
          ) : null}
        </div>
      ) : null}

      <div class="rv-done">
        <button type="button" class="btn primary" onClick={done}>
          {t('review.done')}
        </button>
      </div>

      {keeping ? <BillSheet key={keeping.key} target={{ kind: 'keep', suggestion: keeping }} onClose={() => setKeeping(null)} /> : null}
    </main>
  );
}

interface BodyProps {
  week: DayRange;
  entries: Entry[];
  sort: ToSort[];
  setEntries: (update: (entries: Entry[]) => Entry[]) => void;
}

function ReviewBody({ week, entries, sort, setEntries }: BodyProps) {
  const language = lang.value;
  const fixedCategories = useMemo(() => {
    const m = new Map<string, number | null>();
    for (const c of categories.value) if (c.fixed) m.set(c.id, c.budget_cents);
    return m;
  }, [categories.value]);
  const totals = weekTotals(entries, week, fixedCategories);
  const allowanceCents = weekAllowanceCents({
    week,
    budgetCents: settings.value?.budget_cents ?? null,
    entries,
    fixedCategories,
    bills: bills.value,
    currency: currency.value,
  });
  const changes = categoryChanges(entries, week);
  const range = weekRangeLabel(week, language);
  const byId = new Map(entries.map((e) => [e.id, e]));
  const inWeek = entries.filter((e) => e.occurred_at.slice(0, 10) >= week.from && e.occurred_at.slice(0, 10) <= week.to);

  if (totals.count === 0) return <p class="ov-note">{t('review.empty')}</p>;

  const pct = allowanceCents !== null && allowanceCents > 0 ? percentOf(totals.dailyCents, allowanceCents) : null;
  const left = allowanceCents !== null ? allowanceCents - totals.dailyCents : 0;

  return (
    <>
      <section class="rp-total">
        <div class="amount-row">
          <span class="big ov-num">{formatAmount(totals.totalCents)}</span>
          <span class="cur">{currency.value}</span>
        </div>
        {allowanceCents !== null ? (
          <>
            <div class="meta-row stats">
              <span>{t('review.ofAllowance', { spent: formatAmount(totals.dailyCents), allowance: formatBudget(allowanceCents) })}</span>
            </div>
            <div class="track" aria-hidden="true">
              <div class={`fill${left < 0 ? ' acc' : ''}`} style={{ width: `${Math.min(100, pct ?? 100)}%` }} />
            </div>
            <p class={`rp-vs${left < 0 ? ' acc' : ''}`}>{left < 0 ? t('review.over', { amount: formatAmount(-left) }) : t('review.under', { amount: formatAmount(left) })}</p>
          </>
        ) : (
          <a class="link nudge rv-nudge" href={BUDGET_URL} onClick={linkTo(BUDGET_URL)}>
            {t('review.noBudget')}
          </a>
        )}
        <p class="rp-vs">
          {t('review.entries', { count: totals.count })}
          {totals.fixedCents > 0 ? ` · ${t('overview.split', { fixed: formatAmount(totals.fixedCents), daily: formatAmount(totals.dailyCents) })}` : null}
        </p>
      </section>

      <ReportSummary
        key={week.from}
        scope="week:"
        title={t('review.summaryTitle', { range })}
        comparedWith={t('review.avgLabel')}
        summary={weekSummary(entries, week, changes)}
        entries={inWeek}
      />

      <div class="rp-cols">
        <div class="rp-col">
          <h2 class="lbl sec">
            {t('review.changes')}
            <span class="sec-aside"> · {t('review.changesAside')}</span>
          </h2>
          {changes.weeks === 0 ? (
            <p class="ov-note rv-note">{t('review.noHistory')}</p>
          ) : changes.top.length === 0 ? (
            <p class="ov-note rv-note">{t('review.noChanges')}</p>
          ) : (
            <ul class="entries rv-changes">
              {changes.top.map((c) => (
                <ChangeRow key={c.category_id ?? 'other'} c={c} />
              ))}
            </ul>
          )}
        </div>

        <div class="rp-col">
          <h2 class="lbl sec">{t('report.biggest')}</h2>
          <ul class="entries rp-biggest">
            {biggestEntries(inWeek, BIGGEST).map((e) => (
              <li key={e.id}>
                <span class="t">{dayShortMonth(e.occurred_at.slice(0, 10), language)}</span>
                <span>
                  <span class="n">{e.description}</span>
                  <span class="c">{e.category_name ?? t('common.other')}</span>
                </span>
                <EntryAmount entry={e} currency={currency.value} />
              </li>
            ))}
          </ul>
        </div>
      </div>

      {sort.length > 0 ? (
        <section>
          <h2 class="lbl sec">
            {t('review.toSort')}
            <span class="sec-aside"> · {t('review.toSortHint')}</span>
          </h2>
          <ul class="entries rv-sort">
            {sort.map((s) => {
              const current = byId.get(s.entry.id) ?? s.entry;
              return <SortRow key={s.entry.id} item={s} entry={current} onFiled={(e) => setEntries((list) => list.map((x) => (x.id === e.id ? e : x)))} />;
            })}
          </ul>
        </section>
      ) : null}

    </>
  );
}

function ChangeRow({ c }: { c: CategoryChange }) {
  const up = c.diffCents > 0;
  const pct = c.averageCents > 0 ? Math.round((c.diffCents / c.averageCents) * 100) : null;
  return (
    <li>
      <span>
        <span class="n">{c.name ?? t('common.other')}</span>
        <span class="c">{t('review.changeSub', { amount: formatAmount(c.cents), avg: formatAmount(c.averageCents) })}</span>
      </span>
      <span class="a mono rv-delta">
        {up ? '+' : '−'}
        {formatAmount(Math.abs(c.diffCents))}
        {pct !== null ? <span class="rv-pct">{arrowPercent(pct)}%</span> : null}
      </span>
    </li>
  );
}

function SortRow({ item, entry, onFiled }: { item: ToSort; entry: Entry; onFiled: (e: Entry) => void }) {
  const language = lang.value;
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(true);
  const moved = entry.category_id !== item.entry.category_id;
  const nameOf = (id: string | null) => (id === null ? t('common.other') : (categories.value.find((c) => c.id === id)?.name ?? t('common.other')));
  // The usual category first, then the rest; the entry's own is left out.
  const options = [
    ...(item.suggested ? [item.suggested] : []),
    ...categories.value.map((c) => c.id).filter((id) => id !== item.suggested),
  ].filter((id) => id !== entry.category_id);

  const file = async (id: string) => {
    setBusy(true);
    try {
      const res = await api.patchEntry(entry.id, { category_id: id });
      replaceEntry(res.entry);
      onFiled(res.entry);
      setEditing(false);
    } catch {
      showToast({ text: t('toast.error') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <li class={`rv-sort-row${moved && !editing ? ' done' : ''}`}>
      <span class="t">{dayShortMonth(entry.occurred_at.slice(0, 10), language)}</span>
      <span>
        <span class="n">{entry.description}</span>
        <span class="c">
          {moved && !editing ? (
            <>
              ✓ {t('review.filed', { category: nameOf(entry.category_id) })} ·{' '}
              <button type="button" class="link rv-change" onClick={() => setEditing(true)}>
                {t('common.change')}
              </button>
            </>
          ) : item.reason === 'other' ? (
            t('review.filedOther')
          ) : (
            `${entry.category_name ?? t('common.other')} · ${t('review.usually', { category: nameOf(item.suggested) })}`
          )}
        </span>
      </span>
      <EntryAmount entry={entry} currency={currency.value} />
      {editing ? (
        <div class="chips rv-chips" role="group" aria-label={entry.description}>
          {options.map((id) => (
            <button key={id} type="button" class={`pill${id === item.suggested ? ' on' : ''}`} disabled={busy} onClick={() => void file(id)}>
              {nameOf(id)}
            </button>
          ))}
        </div>
      ) : null}
    </li>
  );
}

/** This week: what it may spend (the live allowance, as on Home) and the bills due in it. */
function ThisWeek({ today }: { today: string }) {
  const language = lang.value;
  const a = allowance.value;
  const week = weekRange(today);
  const due = billsDueIn(bills.value, week);
  return (
    <section class="rv-next">
      <h2 class="lbl sec">
        {t('review.thisWeek')}
        <span class="sec-aside"> · {weekRangeLabel(week, language)}</span>
      </h2>
      <ul class="entries rv-week">
        {a ? (
          <li class="rv-spend">
            <span>
              <span class="n">{t('review.toSpend')}</span>
              {a.week.from !== week.from || a.week.to !== week.to ? <span class="c">{weekRangeLabel(a.week, language)}</span> : null}
            </span>
            <span class="a mono">
              {formatAmount(Math.max(0, a.weekLeftCents))} <span class="cur-inline">{currency.value}</span>
            </span>
          </li>
        ) : null}
        {due.map(({ bill, day }) => (
          <li key={`${bill.id}:${day}`}>
            <span>
              <span class="n">{bill.description}</span>
              <span class="c">{nextLabel(day)}</span>
            </span>
            <span class="a mono">
              {formatAmount(bill.amount_cents)}
              {bill.currency !== currency.value ? <span class="cur-inline"> {bill.currency}</span> : null}
            </span>
          </li>
        ))}
        {due.length === 0 ? (
          <li class="rv-none">
            <span class="c">{t('review.noBills')}</span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}
