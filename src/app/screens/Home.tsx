/**
 * Home (phone): the month's total against its budget, then its weeks as what each spent against
 * its share (tap them for how it is worked out); then what bills need and the latest few
 * entries. The whole list is a tap away (/transactions, Ledger). Without a budget, where to set one.
 */
import { useEffect, useState } from 'preact/hooks';
import type { BillSuggestion, Entry } from '@shared/api';
import { t } from '../i18n';
import { allowance } from '../lib/allowance';
import { latestEntries } from '../lib/allowance-view';
import { capture, composerFocusRequest } from '../lib/capture';
import { billsStalled, loadSuggestions, syncBills } from '../lib/bills';
import { fixedCents, monthKeyOf, sumCents } from '../lib/format';
import { offerInstallOnce } from '../lib/install';
import { freshIds, loadCurrentMonth, months } from '../lib/ledger';
import { categories, currency, hasAiKey, settings } from '../lib/store';
import { today as todaySignal } from '../lib/today';
import { onAppVisible } from '../lib/visible';
import { linkTo, route, setQuery } from '../router';
import AllowanceSheet from '../components/AllowanceSheet';
import AppTopline from '../components/AppTopline';
import BillSheet from '../components/BillSheet';
import CaptureSheet from '../components/CaptureSheet';
import Composer from '../components/Composer';
import EntryList from '../components/EntryList';
import EntrySheet from '../components/EntrySheet';
import ExampleChips from '../components/ExampleChips';
import Hero, { LeftHero } from '../components/Hero';
import HomeBills from '../components/HomeBills';
import HomePayments, { usePaymentLink } from '../components/HomePayments';
import ReviewCard from '../components/ReviewCard';
import SharedBalances from '../components/SharedBalances';
import SyncStatus, { useResumeOutbox } from '../components/SyncStatus';
import { BudgetPrompt, RecoveryCard, WeekBottles, WeekPending } from '../components/WeekHero';

/** Entries shown on Home; the rest are on /transactions. */
const LATEST = 3;

export default function Home() {
  const [open, setOpen] = useState<Entry | null>(null);
  const [keeping, setKeeping] = useState<BillSuggestion | null>(null);
  const [explaining, setExplaining] = useState(false);
  const today = todaySignal.value;
  const compose = route.value.query.get('compose');

  useEffect(() => {
    void loadCurrentMonth();
    void syncBills();
    void loadSuggestions();
    // Another device may have logged something, or a bill came due: refetch when the app comes back.
    return onAppVisible(() => {
      void loadCurrentMonth();
      void syncBills();
    });
    // A new day (midnight, or back on a later day): the month may have turned and bills come due.
  }, [today]);

  usePaymentLink();
  useResumeOutbox();

  useEffect(() => {
    if (compose !== '1') return;
    composerFocusRequest.value++;
    setQuery({ compose: null });
  }, [compose]);

  // A good moment to suggest installing: once things are being logged here (lib/install.ts).
  useEffect(() => {
    if (freshIds.value.size > 0) offerInstallOnce();
  }, [freshIds.value]);

  const block = months.value[0];
  // Only this month's entries count here (the list may still hold last month's for a moment).
  const current = block && block.key === monthKeyOf(today) ? block : undefined;
  const entries = current?.entries ?? [];
  const total = sumCents(entries);
  const budget = settings.value?.budget_cents ?? null;
  const hasBudget = budget !== null && budget > 0;
  const a = allowance.value;
  const isEmpty = current?.status === 'ready' && entries.length === 0;
  const failed = block?.status === 'error' && block.entries.length === 0;
  const latest = latestEntries(entries, LATEST);

  return (
    <main class={`screen screen--list home${capture.value.kind !== 'idle' ? ' capturing' : ''}`}>
      <AppTopline />
      <SyncStatus />

      {hasBudget && !failed && !(a === null && billsStalled.value) ? (
        // With a budget, what is left this week leads; the month is the line under it. Offline
        // before the bills ever came in, it cannot be worked out: the month's total leads instead.
        <LeftHero a={a} totalCents={total} fixedCents={fixedCents(entries, categories.value)} budgetCents={budget} currency={currency.value} today={today} />
      ) : (
        <Hero totalCents={total} fixedCents={fixedCents(entries, categories.value)} budgetCents={hasBudget ? budget : null} currency={currency.value} today={today} />
      )}
      <SharedBalances />
      {hasBudget ? (
        a ? (
          <>
            <RecoveryCard a={a} onExplain={() => setExplaining(true)} />
            <WeekBottles a={a} onExplain={() => setExplaining(true)} />
          </>
        ) : failed ? null : (
          // The month or the bills are not in yet (offline, the bills cannot sync): no bottles rather than wrong ones.
          <WeekPending busy={!current?.loaded} />
        )
      ) : (
        <BudgetPrompt />
      )}

      <ReviewCard today={today} />
      <HomePayments />
      <HomeBills onKeep={setKeeping} />

      {failed ? (
        <div class="empty">
          <p>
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
        </div>
      ) : null}

      {current && !failed && (current.status === 'ready' || latest.length > 0) ? (
        <section class="home-sec home-latest">
          <div class="sec-head">
            <h2 class="lbl">{t('home.latest')}</h2>
            <a class="sec-link" href="/transactions" onClick={linkTo('/transactions')}>
              {t('home.allEntries')}
            </a>
          </div>
          {isEmpty ? (
            <div class="empty home-empty">
              <p>{t(hasAiKey.value ? 'home.empty' : 'home.emptyNoKey')}</p>
              <ExampleChips />
            </div>
          ) : (
            <EntryList entries={latest} totalsFrom={entries} today={today} currency={currency.value} fresh={freshIds.value} onOpen={setOpen} />
          )}
        </section>
      ) : null}

      <Composer />
      <CaptureSheet />
      {explaining && a ? <AllowanceSheet a={a} currency={currency.value} onClose={() => setExplaining(false)} /> : null}
      {open ? <EntrySheet key={open.id} entry={open} onClose={() => setOpen(null)} /> : null}
      {keeping ? <BillSheet key={keeping.key} target={{ kind: 'keep', suggestion: keeping }} onClose={() => setKeeping(null)} /> : null}
    </main>
  );
}
