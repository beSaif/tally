/**
 * Ledger (phone, /transactions): every entry of the loaded months by day, the current month first
 * and earlier ones on request ("Show September →"), with the composer. Home shows only the latest
 * few; this is the whole list. The desktop has its own Transactions screen.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount } from '@shared/money';
import { lang, t } from '../i18n';
import { capture, composerFocusRequest } from '../lib/capture';
import { syncBills } from '../lib/bills';
import { monthLong, monthLongYear, sumCents, todayLocal } from '../lib/format';
import { freshIds, loadCurrentMonth, loadOlderMonth, months, nextOlderMonth, type MonthBlock } from '../lib/ledger';
import { currency } from '../lib/store';
import { onAppVisible } from '../lib/visible';
import { back, route, setQuery } from '../router';
import CaptureSheet from '../components/CaptureSheet';
import SyncStatus from '../components/SyncStatus';
import Composer from '../components/Composer';
import EntryList from '../components/EntryList';
import EntrySheet from '../components/EntrySheet';

export default function Ledger() {
  const [open, setOpen] = useState<Entry | null>(null);
  const today = todayLocal();
  const language = lang.value;
  const compose = route.value.query.get('compose');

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
  const current = blocks[0];
  const nextMonth = nextOlderMonth.value;
  const isEmpty = current?.status === 'ready' && current.entries.length === 0;
  const failed = current?.status === 'error' && current.entries.length === 0;

  return (
    <main class={`screen screen--list home ledger${capture.value.kind !== 'idle' ? ' capturing' : ''}`}>
      <header class="topline">
        <button type="button" onClick={() => back('/')}>
          {t('common.back')}
        </button>
        <h1 class="topline-title">{t('ledger.title')}</h1>
      </header>
      <SyncStatus />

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
      {isEmpty ? (
        <div class="empty">
          <p>{t('home.empty')}</p>
        </div>
      ) : null}

      {blocks.map((b, i) => (i === 0 && (isEmpty || failed) ? null : <MonthSection key={b.key} block={b} today={today} onOpen={setOpen} />))}

      {nextMonth ? (
        <button type="button" class="more" onClick={() => void loadOlderMonth()}>
          {t('home.showMonth', { month: monthLong(nextMonth, language) })}
        </button>
      ) : null}

      <Composer />
      <CaptureSheet />
      {open ? <EntrySheet key={open.id} entry={open} onClose={() => setOpen(null)} /> : null}
    </main>
  );
}

function MonthSection({ block, today, onOpen }: { block: MonthBlock; today: string; onOpen: (e: Entry) => void }) {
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
      {block.entries.length > 0 ? <EntryList entries={block.entries} today={today} currency={currency.value} fresh={freshIds.value} onOpen={onOpen} /> : null}
    </section>
  );
}
