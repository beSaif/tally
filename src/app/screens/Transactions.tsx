/**
 * Transactions (desktop): a review tool. Without a filter it is every entry of the loaded months
 * (lib/ledger: the current month, earlier ones on request), each month in a card. A search or a
 * filter (category, dates, amount; kept in the URL) asks the server, so it covers every month.
 * Rows carry a checkbox (Shift-click picks a range); a bar then sets the category, marks fixed
 * costs or deletes, each with one Undo. Rendered inside the shell, whose composer sits in the page
 * head.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount } from '@shared/money';
import { lang, t } from '../i18n';
import { capture, composerFocusRequest } from '../lib/capture';
import { loadSuggestions, syncBills } from '../lib/bills';
import { monthLong, monthLongYear, sumCents, todayLocal } from '../lib/format';
import { freshIds, loadCurrentMonth, loadOlderMonth, months, nextOlderMonth, type MonthBlock } from '../lib/ledger';
import { refreshSearch, search } from '../lib/search';
import { currency } from '../lib/store';
import { onAppVisible } from '../lib/visible';
import { route, setQuery } from '../router';
import CaptureSheet from '../components/CaptureSheet';
import SyncStatus from '../components/SyncStatus';
import Composer from '../components/Composer';
import EntryList, { type Selection } from '../components/EntryList';
import EntrySheet from '../components/EntrySheet';
import { ActiveFilters, BulkBar, byMonth, CountLine, dateLabel, FilterButton, FilterSheet, monthHeading, SearchField, selectionProps, useFilter, useSelection } from '../components/TransactionsReview';

export default function Transactions() {
  const [open, setOpen] = useState<Entry | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const today = todayLocal();
  const language = lang.value;
  const focus = route.value.query.get('focus');
  const compose = route.value.query.get('compose');
  const { filter, filtering, params, setFilter } = useFilter();

  useEffect(() => {
    void loadCurrentMonth();
    void syncBills();
    void loadSuggestions();
    return onAppVisible(() => {
      void loadCurrentMonth();
      void syncBills();
    });
  }, []);

  useEffect(() => {
    if (focus !== 'filter') return;
    input.current?.focus();
    setQuery({ focus: null });
  }, [focus]);

  useEffect(() => {
    if (compose !== '1') return;
    composerFocusRequest.value++;
    setQuery({ compose: null });
  }, [compose]);

  const blocks = months.value;
  const s = search.value;
  const matches = filtering ? (s?.entries ?? []) : null;
  const visible = useMemo(() => matches ?? blocks.flatMap((b) => b.entries), [matches, blocks]);
  const picking = useSelection(visible);
  const selection = selectionProps(picking, { phone: false, mode: false });

  // Escape lets go of the picked entries (a sheet takes it first). A layout effect, so it works from the first frame.
  useLayoutEffect(() => {
    if (!picking.selected.size) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !open && !filtersOpen) picking.clear();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking.selected.size, open, filtersOpen]);

  const nextMonth = nextOlderMonth.value;
  const oldest = blocks[blocks.length - 1];
  const newest = blocks[0];
  const span = filtering
    ? filter.date
      ? dateLabel(filter)
      : t('tx.allMonths')
    : !newest
      ? ''
      : oldest && oldest.key !== newest.key
        ? `${monthLong(oldest.from, language)} – ${monthLongYear(newest.from, language)}`
        : monthLongYear(newest.from, language);
  const failed = filtering ? s?.status === 'error' : newest?.status === 'error' && newest.entries.length === 0;
  const nothing = filtering && s?.status === 'ready' && s.entries.length === 0;

  return (
    <main class={`screen screen--list transactions${capture.value.kind !== 'idle' ? ' capturing' : ''}${picking.selected.size ? ' picking' : ''}`}>
      <div class="page-head">
        <div>
          <span class="lbl">{span}</span>
          <h1 class="page-title">{t('nav.transactions')}</h1>
          <SyncStatus class="in-head" />
        </div>
        <Composer />
      </div>

      <div class="tx-body">
        <div class="tx-toolbar">
          <div class="tx-search">
            <SearchField id="tx-filter" filter={filter} setFilter={setFilter} inputRef={input} />
            <FilterButton filter={filter} onClick={() => setFiltersOpen(true)} />
          </div>
          <CountLine entries={visible} filtering={filtering} params={params} />
        </div>
        <ActiveFilters filter={filter} setFilter={setFilter} onOpen={() => setFiltersOpen(true)} />

        {failed ? (
          <div class="empty">
            <p>
              {t('home.loadFailed')}{' '}
              <button type="button" class="link" onClick={() => void (filtering ? refreshSearch() : loadCurrentMonth())}>
                {t('common.tryAgain')}
              </button>
            </p>
          </div>
        ) : null}
        {nothing ? <p class="month-note tx-none">{filter.q.trim() ? t('tx.noMatch', { q: filter.q.trim() }) : t('tx.noFilterMatch')}</p> : null}

        {matches ? (
          <>
            {byMonth(matches).map((g) => (
              <section key={g.key} class="card tx-month">
                <h2 class="lbl card-title tx-month-head">
                  <span>{monthHeading(g)}</span>
                  <span class="tx-month-total">{formatAmount(sumCents(g.entries))}</span>
                </h2>
                <EntryList entries={g.entries} today={today} currency={currency.value} fresh={freshIds.value} onOpen={setOpen} selection={selection} />
              </section>
            ))}
            {s && s.count > s.entries.length ? <p class="month-note tx-none">{t('tx.more', { shown: s.entries.length, count: s.count })}</p> : null}
          </>
        ) : (
          <>
            {blocks.map((b) => (
              <MonthCard key={b.key} block={b} today={today} onOpen={setOpen} selection={selection} />
            ))}
            {nextMonth ? (
              <button type="button" class="more" onClick={() => void loadOlderMonth()}>
                {t('home.showMonth', { month: monthLong(nextMonth, language) })}
              </button>
            ) : null}
          </>
        )}

        {picking.selected.size ? <BulkBar picking={picking} total={visible.length} onDone={picking.clear} /> : null}
      </div>

      <CaptureSheet />
      {filtersOpen ? <FilterSheet filter={filter} setFilter={setFilter} onClose={() => setFiltersOpen(false)} /> : null}
      {open ? <EntrySheet key={open.id} entry={open} onClose={() => setOpen(null)} /> : null}
    </main>
  );
}

function MonthCard({ block, today, onOpen, selection }: { block: MonthBlock; today: string; onOpen: (e: Entry) => void; selection?: Selection }) {
  const language = lang.value;
  const ready = block.status === 'ready';
  const entries = block.entries;
  return (
    <section class="card tx-month">
      <h2 class="lbl card-title tx-month-head">
        <span>{monthLongYear(block.from, language)}</span>
        {ready ? <span class="tx-month-total">{formatAmount(sumCents(entries))}</span> : null}
      </h2>
      {block.status === 'loading' ? <p class="month-note">{t('common.loading')}</p> : null}
      {block.status === 'error' && entries.length === 0 ? <p class="month-note">{t('home.loadFailed')}</p> : null}
      {ready && entries.length === 0 ? <p class="month-note">{t('home.monthEmpty')}</p> : null}
      {entries.length > 0 ? <EntryList entries={entries} today={today} currency={currency.value} fresh={freshIds.value} onOpen={onOpen} selection={selection} /> : null}
    </section>
  );
}
