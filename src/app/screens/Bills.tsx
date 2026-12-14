/**
 * Bills (/bills): a month calendar of what comes due, paid and still to pay, and what people owe
 * you (one line into /owed). Tapping a day picks it; "Add a bill" puts a new one on that day (the
 * chat can set bills up too). `?id=` opens one bill: its next dates, what it paid, and how it is
 * logged.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Bill, BillDetail, BillSuggestion, Entry } from '@shared/api';
import { monthlyCents, nextAfter, occurrencesBetween, subscriptions, sumInHome, toHomeCents, type HomeSum } from '@shared/bills';
import { addDays, addMonths, daysBetween, isValidDay, monthRange, toLocalMinute, weekdayOf } from '@shared/dates';
import { formatAmount } from '@shared/money';
import { lang, localeOf, t } from '../i18n';
import { api } from '../lib/api';
import {
  bills,
  billsLoaded,
  deleteBill,
  dismissSuggestion,
  keepSuggestion,
  loadSuggestions,
  nextLabel,
  payBill,
  rates,
  skipBill,
  suggestions,
  syncBills,
  updateBill,
} from '../lib/bills';
import { cadenceLabel, dayOf, dayShortMonth, monthLongYear, timeOf, todayLocal, weekdayDayMonth } from '../lib/format';
import { currency } from '../lib/store';
import { showToast } from '../lib/toast';
import { onAppVisible } from '../lib/visible';
import { back, navigate, route, setQuery } from '../router';
import { cadenceName, ModeSwitch, RepeatMark } from '../components/BillBits';
import { EntryAmount } from '../components/EntryList';
import BillSheet, { type BillSheetFor } from '../components/BillSheet';
import OwedSummary from '../components/OwedSummary';
import EntrySheet from '../components/EntrySheet';
import { IconChevronLeft, IconChevronRight, IconPlus } from '../components/Icons';
import Sheet from '../components/Sheet';

export default function Bills() {
  const id = route.value.query.get('id');
  return id ? <BillPage key={id} id={id} /> : <BillsCalendar />;
}

// ---------------------------------------------------------------- calendar

interface Due {
  bill: Bill;
  day: string;
  paid: boolean;
}

/** Every occurrence in a month; one is paid (or skipped) once the bill's next_due is past it. */
function dueInMonth(list: readonly Bill[], from: string, to: string): Map<string, Due[]> {
  const byDay = new Map<string, Due[]>();
  for (const bill of list) {
    for (const day of occurrencesBetween(bill.anchor, bill.cadence, from, to, 31)) {
      const due: Due = { bill, day, paid: day < bill.next_due };
      byDay.set(day, [...(byDay.get(day) ?? []), due]);
    }
  }
  return byDay;
}

/** Bills due, added up in the person's currency (never two currencies raw). */
const sum = (list: readonly Due[]): HomeSum =>
  sumInHome(
    list.map((d) => ({ cents: d.bill.amount_cents, currency: d.bill.currency })),
    currency.value,
    rates.value,
  );

/** "≈ 837.20 CHF", "65.00" (nothing converted, no code), "+ 42.00 EUR" for what has no rate. */
function sumText(s: HomeSum, opts: { code?: boolean } = {}): string {
  const code = opts.code ?? (s.converted || s.rest.length > 0);
  const parts: string[] = [];
  if (s.cents > 0 || s.rest.length === 0) parts.push(`${s.converted ? '≈ ' : ''}${formatAmount(s.cents)}${code ? ` ${currency.value}` : ''}`);
  for (const r of s.rest) parts.push(`${parts.length > 0 ? '+ ' : ''}${formatAmount(r.cents)} ${r.currency}`);
  return parts.join(' ');
}

/** A day's tag in the grid: whole units once converted ("≈39"), so it fits its cell. */
function cellText(s: HomeSum): string {
  if (s.rest.length > 0 && s.cents === 0) return formatAmount(s.rest.reduce((n, r) => n + r.cents, 0), { decimals: false });
  const cents = s.converted ? Math.round(s.cents / 100) * 100 : s.cents;
  return `${s.converted ? '≈' : ''}${formatAmount(cents, { decimals: false })}${s.rest.length > 0 ? '+' : ''}`;
}

/** "1 EUR = 0.931 CHF" for each other currency among `codes`, when there is a rate. */
function rateLines(codes: Iterable<string>): string[] {
  const out: string[] = [];
  for (const c of new Set(codes)) {
    const r = rates.value[c];
    if (c !== currency.value && r !== undefined) out.push(`1 ${c} = ${Number(r.toPrecision(3))} ${currency.value}`);
  }
  return out;
}

/** "Totals in CHF · 1 EUR = 0.931 CHF": only when another currency is in play. */
function TotalsNote({ codes }: { codes: Iterable<string> }) {
  const list = [...codes];
  if (!list.some((c) => c !== currency.value)) return null;
  return <p class="note sum-note">{[t('bills.totalsIn', { currency: currency.value }), ...rateLines(list)].join(' · ')}</p>;
}

/** A total: the figure in the person's currency, and under it what had no rate yet. */
function Figure({ s, mute }: { s: HomeSum; mute?: boolean }) {
  return (
    <>
      <div class={`mono sum${mute ? ' mute' : ''}`}>{formatAmount(s.cents)}</div>
      {s.rest.map((r) => (
        <div key={r.currency} class="note sum-rest">
          {t('bills.noRate', { amount: `${formatAmount(r.cents)} ${r.currency}` })}
        </div>
      ))}
    </>
  );
}

/** Narrow weekday letters, Monday first ("M T W …" / "L M M …"). */
function weekdayLetters(): string[] {
  const fmt = new Intl.DateTimeFormat(localeOf(lang.value), { weekday: 'narrow' });
  // 2024-01-01 was a Monday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2024, 0, 1 + i, 12)));
}

function BillsCalendar() {
  const today = todayLocal();
  const q = route.value.query;
  const picked = q.get('d');
  const day = picked && isValidDay(picked) ? picked : today;
  const month = monthRange(day);
  const [found, setFound] = useState(false);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    void syncBills();
    void loadSuggestions();
    return onAppVisible(() => void syncBills());
  }, []);

  const byDay = dueInMonth(bills.value, month.from, month.to);
  const all = [...byDay.values()].flat();
  const paid = sum(all.filter((d) => d.paid));
  const toPay = sum(all.filter((d) => !d.paid));
  const picks = byDay.get(day) ?? [];
  const language = lang.value;

  const pick = (d: string) => setQuery({ d });
  const shift = (n: number) => setQuery({ d: monthRange(addMonths(month.from, n)).from });

  // Monday-first weeks covering the month.
  const start = addDays(month.from, -((weekdayOf(month.from) + 6) % 7));
  const cells = Math.ceil(daysBetween(start, month.to) / 7) * 7;
  const days = Array.from({ length: cells }, (_, i) => addDays(start, i));

  return (
    <main class="screen screen--list bills">
      <header class="topline">
        <button type="button" onClick={() => back('/')}>
          {t('common.back')}
        </button>
        <span class="right">
          <button type="button" class="ibtn ghost xs" aria-label={t('bills.prevMonth')} onClick={() => shift(-1)}>
            <IconChevronLeft />
          </button>
          <h1 class="topline-title month-title">{monthLongYear(month.from, language)}</h1>
          <button type="button" class="ibtn ghost xs" aria-label={t('bills.nextMonth')} onClick={() => shift(1)}>
            <IconChevronRight />
          </button>
        </span>
      </header>

      <div class="bill-sums">
        <div>
          <div class="lbl">{t('bills.paidSum')}</div>
          <Figure s={paid} mute />
        </div>
        <div>
          <div class="lbl">{t('bills.toPay')}</div>
          <Figure s={toPay} />
        </div>
        {suggestions.value.length > 0 ? (
          <button type="button" class="pill found-chip" onClick={() => setFound(true)}>
            <span class="dot" />
            {t('bills.found', { count: suggestions.value.length })}
          </button>
        ) : null}
      </div>
      <TotalsNote codes={all.map((d) => d.bill.currency)} />
      <OwedSummary />

      <div class="bills-cols">
      <div class="bills-cal">
      <div class="cal-head" aria-hidden="true">
        {weekdayLetters().map((l, i) => (
          <span key={i}>{l}</span>
        ))}
      </div>
      <div class="cal" role="group" aria-label={monthLongYear(month.from, language)}>
        {days.map((d) => {
          if (d < month.from || d > month.to) return <span key={d} class="cal-day out" aria-hidden="true" />;
          const list = byDay.get(d) ?? [];
          const total = sum(list);
          const allPaid = list.length > 0 && list.every((x) => x.paid);
          const label = list.length > 0 ? t('bills.day', { date: weekdayDayMonth(d, language), amount: sumText(total) }) : t('bills.dayEmpty', { date: weekdayDayMonth(d, language) });
          return (
            <button
              key={d}
              type="button"
              class={`cal-day${d === day ? ' sel' : ''}${d === today ? ' today' : ''}${allPaid ? ' paid' : ''}`}
              aria-pressed={d === day}
              aria-label={label}
              onClick={() => pick(d)}
            >
              <b>{Number(d.slice(8))}</b>
              {list.length > 0 ? <i>{cellText(total)}</i> : null}
            </button>
          );
        })}
      </div>
      </div>

      <div class="bills-day">
      <h2 class="daygrp">
        <span>{weekdayDayMonth(day, language)}</span>
        <span>{picks.length > 0 ? sumText(sum(picks)) : ''}</span>
      </h2>
      {picks.length > 0 ? (
        <ul class="entries bill-rows">
          {picks.map((p) => (
            <BillRow key={p.bill.id} due={p} />
          ))}
        </ul>
      ) : (
        <p class="month-note">{t('bills.nothingDue')}</p>
      )}
      <button type="button" class="bill-add" onClick={() => setAdding(true)}>
        <span class="bill-add-ic" aria-hidden="true">
          <IconPlus />
        </span>
        {t('bills.addOn', { date: dayShortMonth(day, language) })}
      </button>
      {billsLoaded.value && bills.value.length === 0 ? <p class="month-note">{t('bills.empty')}</p> : null}
      {bills.value.length > 0 ? <AllBills /> : null}
      </div>
      </div>

      {adding ? (
        <BillSheet
          target={{ kind: 'new', day: day < today ? today : day }}
          onClose={() => setAdding(false)}
          onSaved={(bill) => showToast({ text: t('bills.saved', { name: bill.description, date: dayShortMonth(bill.anchor, language) }) })}
        />
      ) : null}
      {found ? <FoundSheet onClose={() => setFound(false)} /> : null}
    </main>
  );
}

function BillRow({ due }: { due: Due }) {
  const { bill, paid } = due;
  const open = () => navigate(`/bills?id=${encodeURIComponent(bill.id)}`);
  return (
    <li
      class={`row-btn${paid ? ' done' : ''}`}
      role="button"
      tabIndex={0}
      aria-label={t('bills.open', { name: bill.description })}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      }}
    >
      <span class="t">
        <RepeatMark />
      </span>
      <span>
        <span class="n">{bill.description}</span>
        <span class="c">
          {paid ? `${t('bills.paid')} · ` : ''}
          {bill.category_name ?? t('common.other')} · {cadenceName(bill.cadence)} · {t(bill.mode === 'auto' ? 'bills.mode.auto' : 'bills.mode.ask')}
        </span>
      </span>
      <BillAmount cents={bill.amount_cents} cur={bill.currency} />
    </li>
  );
}

/** A bill's amount as it is paid, with its currency when not the person's and then what it is worth in theirs ("≈ 39.06"). */
function BillAmount({ cents, cur }: { cents: number; cur: string }) {
  const home = cur === currency.value ? null : toHomeCents(cents, cur, currency.value, rates.value);
  return (
    <span class="a">
      {formatAmount(cents)}
      {cur !== currency.value ? <span class="cur-inline"> {cur}</span> : null}
      {home !== null && cur !== currency.value ? <span class="home-amt">≈ {formatAmount(home)}</span> : null}
    </span>
  );
}

/**
 * Every bill by what it costs a month in the person's currency (a yearly one over 12, a weekly one
 * ×52/12), with the totals per month and per year.
 */
function AllBills() {
  const home = currency.value;
  const { items, perMonth, perYear } = subscriptions(bills.value, home, rates.value);
  return (
    <section class="all-bills" aria-labelledby="all-bills-h">
      <h2 class="daygrp" id="all-bills-h">
        <span>{t('bills.all')}</span>
        <span>{t('bills.byMonth')}</span>
      </h2>
      <div class="all-sums">
        <div>
          <div class="lbl">{t('bills.perMonthSum')}</div>
          <div class="mono sum">
            {formatAmount(perMonth.cents)}
            <span class="cur"> {home}</span>
          </div>
          {perMonth.rest.map((r) => (
            <div key={r.currency} class="note sum-rest">
              {t('bills.noRate', { amount: `${formatAmount(r.cents)} ${r.currency}` })}
            </div>
          ))}
        </div>
        <div>
          <div class="lbl">{t('bills.perYearSum')}</div>
          <div class="mono sum mute">
            {formatAmount(perYear.cents)}
            <span class="cur"> {home}</span>
          </div>
          {perYear.rest.map((r) => (
            <div key={r.currency} class="note sum-rest">
              {t('bills.noRate', { amount: `${formatAmount(r.cents)} ${r.currency}` })}
            </div>
          ))}
        </div>
      </div>
      <ul class="entries all-list">
        {items.map(({ bill, monthlyCents: monthly, monthlyHome }) => {
          const open = () => navigate(`/bills?id=${encodeURIComponent(bill.id)}`);
          const foreign = bill.currency !== home;
          return (
            <li
              key={bill.id}
              class="row-btn"
              role="button"
              tabIndex={0}
              aria-label={`${bill.description} · ${t('bills.perMonth', { amount: monthlyHome !== null ? `${formatAmount(monthlyHome)} ${home}` : `${formatAmount(monthly)} ${bill.currency}` })}`}
              onClick={open}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  open();
                }
              }}
            >
              <span class="t">
                <RepeatMark />
              </span>
              <span>
                <span class="n">{bill.description}</span>
                <span class="c">
                  {cadenceName(bill.cadence)} ·{' '}
                  {/* What it is paid as, when that is not the figure on the right. */}
                  {foreign || bill.cadence !== 'monthly' ? `${formatAmount(bill.amount_cents)}${foreign ? ` ${bill.currency}` : ''}` : (bill.category_name ?? t('common.other'))}
                </span>
              </span>
              <span class="a">
                {monthlyHome !== null ? `${foreign ? '≈ ' : ''}${formatAmount(monthlyHome)}` : formatAmount(monthly)}
                {monthlyHome === null ? <span class="cur-inline"> {bill.currency}</span> : null}
              </span>
            </li>
          );
        })}
      </ul>
      <TotalsNote codes={bills.value.map((b) => b.currency)} />
    </section>
  );
}

function FoundSheet({ onClose }: { onClose: () => void }) {
  const list = suggestions.value;
  const language = lang.value;
  const [busy, setBusy] = useState<string | null>(null);
  const keep = async (s: BillSuggestion) => {
    setBusy(s.key);
    try {
      await keepSuggestion(s, (bill) => navigate(`/bills?id=${encodeURIComponent(bill.id)}`));
      if (suggestions.value.length === 0) onClose();
    } catch {
      showToast({ text: t('bills.failed') });
    }
    setBusy(null);
  };
  return (
    <Sheet label={t('bills.foundTitle')} onClose={onClose}>
      <div class="sheet-head">
        <span class="lbl ink state">
          <span class="dot" />
          {t('bills.foundTitle')}
        </span>
      </div>
      <p class="note found-lead">{t('bills.foundLead')}</p>
      {list.length === 0 ? <p class="month-note">{t('bills.noneFound')}</p> : null}
      <ul class="found">
        {list.map((s) => (
          <li key={s.key}>
            <div class="found-top">
              <span class="n">{s.description}</span>
              <span class="mono">
                {formatAmount(s.amount_cents)}
                {s.currency !== currency.value ? <span class="cur-inline"> {s.currency}</span> : null}
              </span>
            </div>
            <div class="c">
              {cadenceName(s.cadence)} · {s.seen.map((d) => dayShortMonth(d, language)).join(' · ')}
            </div>
            <div class="btns even tight">
              <button type="button" class="btn" disabled={busy !== null} onClick={() => void dismissSuggestion(s)}>
                {t('bills.notABill')}
              </button>
              <button type="button" class="btn primary" disabled={busy !== null} onClick={() => void keep(s)}>
                {busy === s.key ? '…' : t('common.keep')}
              </button>
            </div>
          </li>
        ))}
      </ul>
      <div class="btns single">
        <button type="button" class="btn" onClick={onClose}>
          {t('common.close')}
        </button>
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------- one bill

/** "About 27.92 a month" for other beats; in another currency, what that is in the person's. */
function PerMonth({ bill }: { bill: Bill }) {
  const monthly = monthlyCents(bill.amount_cents, bill.cadence);
  const home = bill.currency === currency.value ? null : toHomeCents(monthly, bill.currency, currency.value, rates.value);
  if (bill.cadence === 'monthly' && home === null) return null;
  return <p class="note">{t('bills.perMonth', { amount: home !== null ? `${formatAmount(home)} ${currency.value}` : formatAmount(monthly) })}</p>;
}

type Load = { status: 'loading' } | { status: 'ready'; detail: BillDetail } | { status: 'gone' } | { status: 'error' };

function BillPage({ id }: { id: string }) {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [editing, setEditing] = useState<BillSheetFor | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [openEntry, setOpenEntry] = useState<Entry | null>(null);
  // Opened directly: the bills (and the rates its other currency is shown at) are not synced yet.
  useEffect(() => {
    if (!billsLoaded.value) void syncBills();
  }, []);
  const today = todayLocal();
  const language = lang.value;
  // Paying, or undoing a deleted payment, elsewhere moves the bill: show what the server has.
  const nextDue = bills.value.find((b) => b.id === id)?.next_due;

  const fetchDetail = async () => {
    try {
      setLoad({ status: 'ready', detail: await api.bill(id) });
    } catch (err) {
      setLoad({ status: (err as { code?: string }).code === 'not_found' ? 'gone' : 'error' });
    }
  };
  useEffect(() => {
    void fetchDetail();
  }, [id, nextDue]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await fetchDetail();
    } catch {
      showToast({ text: t('bills.failed') });
      await fetchDetail();
    }
    setBusy(false);
  };

  const header = (
    <header class="topline">
      <button type="button" onClick={() => back('/bills')}>
        {t('common.back')}
      </button>
      <h1 class="topline-title">{t('bills.billTitle')}</h1>
      {load.status === 'ready' ? (
        <button type="button" class="topline-action" onClick={() => setEditing({ kind: 'edit', bill: load.detail.bill })}>
          {t('common.edit')}
        </button>
      ) : (
        <span />
      )}
    </header>
  );

  if (load.status !== 'ready') {
    return (
      <main class="screen bill-page">
        {header}
        <p class="month-note">
          {load.status === 'loading' ? t('common.loading') : load.status === 'gone' ? t('bills.notFound') : t('bills.loadFailed')}
        </p>
      </main>
    );
  }

  const { bill, entries } = load.detail;
  const next = [bill.next_due];
  while (next.length < 3) next.push(nextAfter(bill.anchor, bill.cadence, next[next.length - 1] as string));
  const until = daysBetween(today, bill.next_due) - 1;
  const when =
    bill.next_due < today ? t('bills.overdue', { date: nextLabel(bill.next_due) }) : until === 0 ? t('bills.nextToday') : t('bills.inDays', { count: until });

  return (
    <main class="screen bill-page">
      {header}
      <div class="lbl bill-kicker">
        <RepeatMark />
        {bill.category_name ?? t('common.other')} · {cadenceName(bill.cadence)}
      </div>
      <h2 class="bill-title">{bill.description}</h2>
      <div class="amount-row">
        <span class="big bill-num">{formatAmount(bill.amount_cents)}</span>
        <span class="cur">
          {bill.currency} · {cadenceLabel(bill.cadence, bill.anchor, language)}
        </span>
      </div>
      <PerMonth bill={bill} />

      <h3 class="daygrp">
        <span>{t('bills.next3')}</span>
        <span>{when}</span>
      </h3>
      <ol class="next-dates">
        {next.map((d, i) => (
          <li key={d} class={i === 0 ? 'on' : ''}>
            {/* The year, not the weekday, when it is not this year's or the bill is yearly: three "15 Oct" read alike. */}
            <span class="lbl">{bill.cadence === 'yearly' || d.slice(0, 4) !== today.slice(0, 4) ? d.slice(0, 4) : weekdayDayMonth(d, language).split(' ')[0]}</span>
            <span class="mono">{dayShortMonth(d, language)}</span>
          </li>
        ))}
      </ol>

      <ModeSwitch value={bill.mode} onChange={(mode) => void act(() => updateBill(bill.id, { mode }))} />

      <h3 class="daygrp">
        <span>{t('bills.history')}</span>
        <span>{t('bills.since', { date: dayShortMonth(bill.anchor, language) })}</span>
      </h3>
      {entries.length > 0 ? (
        <ul class="entries">
          {entries.map((e) => (
            <li
              key={e.id}
              class="row-btn"
              role="button"
              tabIndex={0}
              onClick={() => setOpenEntry(e)}
              onKeyDown={(ev) => {
                if (ev.key === 'Enter' || ev.key === ' ') {
                  ev.preventDefault();
                  setOpenEntry(e);
                }
              }}
            >
              <span class="t">{timeOf(e.occurred_at)}</span>
              <span>
                <span class="n">{weekdayDayMonth(dayOf(e.occurred_at), language)}</span>
              </span>
              <EntryAmount entry={e} currency={currency.value} />
            </li>
          ))}
        </ul>
      ) : (
        <p class="month-note">{t('bills.noHistory')}</p>
      )}

      {confirmStop ? (
        <div class="confirm inline">
          <p class="confirm-q">{t('bills.confirmStop', { name: bill.description })}</p>
          <div class="btns even">
            <button type="button" class="btn" disabled={busy} onClick={() => setConfirmStop(false)}>
              {t('common.cancel')}
            </button>
            <button
              type="button"
              class="btn danger-fill"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await deleteBill(bill.id);
                  showToast({ text: t('bills.stopped') });
                  back('/bills');
                } catch {
                  setBusy(false);
                  showToast({ text: t('bills.failed') });
                }
              }}
            >
              {t('bills.stop')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <div class="btns even">
            <button type="button" class="btn" disabled={busy} onClick={() => void act(() => skipBill(bill))}>
              {t('bills.skip')}
            </button>
            <button type="button" class="btn primary" disabled={busy} onClick={() => void act(() => payBill(bill, toLocalMinute(new Date())))}>
              {busy ? '…' : t('bills.payNow')}
            </button>
          </div>
          <button type="button" class="link danger-link" onClick={() => setConfirmStop(true)}>
            {t('bills.stop')}
          </button>
        </>
      )}

      {editing ? <BillSheet target={editing} onClose={() => setEditing(null)} onSaved={() => void fetchDetail()} /> : null}
      {openEntry ? (
        <EntrySheet
          entry={openEntry}
          onClose={() => {
            setOpenEntry(null);
            void fetchDetail();
          }}
        />
      ) : null}
    </main>
  );
}

