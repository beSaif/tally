/**
 * Ledger (phone, /transactions): every entry of the loaded months by day, the current month first
 * and earlier ones on request ("Show September →"), with the composer. Home shows only the latest
 * few; this is the whole list. The search line and the filter sheet search every month on the
 * server, as on the desktop's Transactions. "Select" (or holding a row) picks entries; the bar that
 * replaces the composer then sets their category, marks fixed costs or deletes.
 */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount } from '@shared/money';
import { lang, t } from '../i18n';
import { capture, composerFocusRequest } from '../lib/capture';
import { syncBills } from '../lib/bills';
import { monthLong, monthLongYear, sumCents, todayLocal } from '../lib/format';
import { freshIds, loadCurrentMonth, loadOlderMonth, months, nextOlderMonth, type MonthBlock } from '../lib/ledger';
import { refreshSearch, search } from '../lib/search';
import { currency } from '../lib/store';
import { onAppVisible } from '../lib/visible';
import { back, route, setQuery } from '../router';
import CaptureSheet from '../components/CaptureSheet';
import SyncStatus from '../components/SyncStatus';
import Composer from '../components/Composer';
import EntryList, { type Selection } from '../components/EntryList';
import EntrySheet from '../components/EntrySheet';
import { ActiveFilters, BulkBar, byMonth, CountLine, FilterButton, FilterSheet, monthHeading, SearchField, selectionProps, useFilter, useSelection } from '../components/TransactionsReview';

export default function Ledger() {
  const [open, setOpen] = useState<Entry | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const today = todayLocal();
  const language = lang.value;
  const compose = route.value.query.get('compose');
  const { filter, filtering, params, setFilter } = useFilter();

  useEffect(() => {
    void loadCurrentMonth();
    void syncBills();
    return onAppVisible(() => {
      void loadCurrentMonth();
      void syncBills();
    });
  }, []);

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
  const stopSelecting = () => {
    picking.clear();
    setSelecting(false);
  };
  const selection = selectionProps(picking, {
    phone: true,
    mode: selecting,
    onLongPress: (e) => {
      setSelecting(true);
      picking.toggle(e, false);
    },
  });

  const current = blocks[0];
  const nextMonth = nextOlderMonth.value;
  const isEmpty = !filtering && current?.status === 'ready' && current.entries.length === 0;
  const failed = filtering ? s?.status === 'error' : current?.status === 'error' && current.entries.length === 0;
  const nothing = filtering && s?.status === 'ready' && s.entries.length === 0;

  return (
    <main class={`screen screen--list home ledger${capture.value.kind !== 'idle' ? ' capturing' : ''}${selecting ? ' picking' : ''}`}>
      <header class="topline">
        <button type="button" onClick={() => back('/')}>
          {t('common.back')}
        </button>
        <h1 class="topline-title">{t('ledger.title')}</h1>
        <button type="button" class="topline-action" aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
          {selecting ? t('tx.done') : t('tx.select')}
        </button>
      </header>
      <SyncStatus />

      <div class="tx-search ledger-search">
        <SearchField filter={filter} setFilter={setFilter} />
        <FilterButton filter={filter} onClick={() => setFiltersOpen(true)} />
      </div>
      <ActiveFilters filter={filter} setFilter={setFilter} onOpen={() => setFiltersOpen(true)} />
      {filtering ? (
        <div class="ledger-count">
          <CountLine entries={visible} filtering params={params} />
        </div>
      ) : null}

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
      {isEmpty ? (
        <div class="empty">
          <p>{t('home.empty')}</p>
        </div>
      ) : null}
      {nothing ? <p class="month-note">{filter.q.trim() ? t('tx.noMatch', { q: filter.q.trim() }) : t('tx.noFilterMatch')}</p> : null}

      {matches ? (
        <>
          {byMonth(matches).map((g) => (
            <section key={g.key} class="month">
              <h2 class="daygrp month-head">
                <span>
                  {monthHeading(g)} · {formatAmount(sumCents(g.entries))}
                </span>
              </h2>
              <EntryList entries={g.entries} today={today} currency={currency.value} fresh={freshIds.value} onOpen={setOpen} selection={selection} />
            </section>
          ))}
          {s && s.count > s.entries.length ? <p class="month-note">{t('tx.more', { shown: s.entries.length, count: s.count })}</p> : null}
        </>
      ) : (
        <>
          {blocks.map((b, i) => (i === 0 && (isEmpty || failed) ? null : <MonthSection key={b.key} block={b} today={today} onOpen={setOpen} selection={selection} />))}
          {nextMonth ? (
            <button type="button" class="more" onClick={() => void loadOlderMonth()}>
              {t('home.showMonth', { month: monthLong(nextMonth, language) })}
            </button>
          ) : null}
        </>
      )}

      {selecting ? <BulkBar picking={picking} total={visible.length} onDone={stopSelecting} /> : <Composer />}
      <CaptureSheet />
      {filtersOpen ? <FilterSheet filter={filter} setFilter={setFilter} onClose={() => setFiltersOpen(false)} /> : null}
      {open ? <EntrySheet key={open.id} entry={open} onClose={() => setOpen(null)} /> : null}
    </main>
  );
}

function MonthSection({ block, today, onOpen, selection }: { block: MonthBlock; today: string; onOpen: (e: Entry) => void; selection?: Selection }) {
  const language = lang.value;
  return (
    <section class="month">
      <h2 class="daygrp month-head">
        <span>
          {monthLongYear(block.from, language)}
          {block.status === 'ready' ? ` · ${formatAmount(sumCents(block.entries))}` : ''}
        </span>
      </h2>
      {block.status === 'loading' ? <p class="month-note">{t('common.loading')}</p> : null}
      {block.status === 'error' && block.entries.length === 0 ? <p class="month-note">{t('home.loadFailed')}</p> : null}
      {block.status === 'ready' && block.entries.length === 0 ? <p class="month-note">{t('home.monthEmpty')}</p> : null}
      {block.entries.length > 0 ? <EntryList entries={block.entries} today={today} currency={currency.value} fresh={freshIds.value} onOpen={onOpen} selection={selection} /> : null}
    </section>
  );
}
