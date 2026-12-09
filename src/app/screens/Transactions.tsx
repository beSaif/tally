/**
 * Transactions (desktop only): every entry of the loaded months in one searchable list. Same data as
 * Home (lib/ledger: the current month, earlier ones on request), each month in a card, filtered
 * client-side by description, category or note. Rendered inside the shell, whose composer sits in the
 * page head.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount } from '@shared/money';
import { lang, t } from '../i18n';
import { capture, composerFocusRequest } from '../lib/capture';
import { loadSuggestions, syncBills } from '../lib/bills';
import { monthLong, monthLongYear, sumCents, todayLocal } from '../lib/format';
import { freshIds, loadCurrentMonth, loadOlderMonth, months, nextOlderMonth, type MonthBlock } from '../lib/ledger';
import { currency } from '../lib/store';
import { onAppVisible } from '../lib/visible';
import { route, setQuery } from '../router';
import CaptureSheet from '../components/CaptureSheet';
import SyncStatus from '../components/SyncStatus';
import Composer from '../components/Composer';
import EntryList from '../components/EntryList';
import EntrySheet from '../components/EntrySheet';

function matches(e: Entry, q: string): boolean {
  return [e.description, e.category_name, e.note].some((s) => s?.toLowerCase().includes(q));
}

export default function Transactions() {
  const [open, setOpen] = useState<Entry | null>(null);
  const [filter, setFilter] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const today = todayLocal();
  const language = lang.value;
  const focus = route.value.query.get('focus');
  const compose = route.value.query.get('compose');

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
  const q = filter.trim().toLowerCase();
  const shown = useMemo(
    () => blocks.map((b) => ({ block: b, entries: q ? b.entries.filter((e) => matches(e, q)) : b.entries })),
    [blocks, q],
  );
  const all = shown.flatMap((s) => s.entries);
  const nextMonth = nextOlderMonth.value;
  const loading = blocks.length === 0 || blocks.some((b) => b.status === 'loading');
  const oldest = blocks[blocks.length - 1];
  const newest = blocks[0];
  const span = !newest ? '' : oldest && oldest.key !== newest.key ? `${monthLong(oldest.from, language)} – ${monthLongYear(newest.from, language)}` : monthLongYear(newest.from, language);
  const failed = newest?.status === 'error' && newest.entries.length === 0;
  const nothing = q && !loading && all.length === 0;

  return (
    <main class={`screen screen--list transactions${capture.value.kind !== 'idle' ? ' capturing' : ''}`}>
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
          <input
            ref={input}
            id="tx-filter"
            class="tx-filter"
            type="search"
            value={filter}
            placeholder={t('tx.filter')}
            aria-label={t('tx.filter')}
            autocomplete="off"
            onInput={(e) => setFilter((e.currentTarget as HTMLInputElement).value)}
          />
          <span class="tx-count mono" aria-live="polite">
            {t('tx.count', { count: all.length, amount: formatAmount(sumCents(all)) })}
          </span>
        </div>

        {failed ? (
          <div class="empty">
            <p>
              {t('home.loadFailed')}{' '}
              <button type="button" class="link" onClick={() => void loadCurrentMonth()}>
                {t('common.tryAgain')}
              </button>
            </p>
          </div>
        ) : null}
        {nothing ? <p class="month-note tx-none">{t('tx.noMatch', { q: filter.trim() })}</p> : null}

        {shown.map(({ block, entries }) => (
          <MonthCard key={block.key} block={block} entries={entries} filtering={q !== ''} today={today} onOpen={setOpen} />
        ))}

        {nextMonth ? (
          <button type="button" class="more" onClick={() => void loadOlderMonth()}>
            {t('home.showMonth', { month: monthLong(nextMonth, language) })}
          </button>
        ) : null}
      </div>

      <CaptureSheet />
      {open ? <EntrySheet key={open.id} entry={open} onClose={() => setOpen(null)} /> : null}
    </main>
  );
}

function MonthCard({ block, entries, filtering, today, onOpen }: { block: MonthBlock; entries: Entry[]; filtering: boolean; today: string; onOpen: (e: Entry) => void }) {
  const language = lang.value;
  const ready = block.status === 'ready';
  // While filtering, months without a match step aside instead of repeating "nothing here".
  if (filtering && ready && entries.length === 0) return null;
  return (
    <section class="card tx-month">
      <h2 class="lbl card-title tx-month-head">
        <span>{monthLongYear(block.from, language)}</span>
        {ready ? <span class="tx-month-total">{formatAmount(sumCents(entries))}</span> : null}
      </h2>
      {block.status === 'loading' ? <p class="month-note">{t('common.loading')}</p> : null}
      {block.status === 'error' && entries.length === 0 ? <p class="month-note">{t('home.loadFailed')}</p> : null}
      {ready && entries.length === 0 ? <p class="month-note">{t('home.monthEmpty')}</p> : null}
      {entries.length > 0 ? <EntryList entries={entries} today={today} currency={currency.value} fresh={freshIds.value} onOpen={onOpen} /> : null}
    </section>
  );
}
