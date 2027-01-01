/**
 * Cards under a chat answer: entries (tap one to edit it), a chart, a period at a glance (as
 * Analytics shows it), a button into the app, a remembered fact, and a proposed change with
 * Confirm / Cancel. Text stays in the app's inks;
 * the one accent is the largest bar, as in Analytics.
 */
import { useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount, percentOf } from '@shared/money';
import { lang, t } from '../i18n';
import { canUndo, cancelCard, confirmCard, toggleCardRow, undoCard, undoMemoryCard } from '../lib/chat';
import { trendBuckets, type TrendBucket } from '../lib/analytics';
import type { Card, PendingAction, SummaryCard as SummaryCardData } from '../lib/chat-types';
import { arrowPercent, cadenceLabel, deltaPercent, monthLong, monthShort, todayLocal, weekdayDayMonth, whenLabel } from '../lib/format';
import { currency } from '../lib/store';
import { navigate } from '../router';
import TrendColumns from './TrendColumns';

type ActionCard = Extract<Card, { kind: 'action' }>;

export default function ChatCards({ cards, onOpenEntry }: { cards: readonly Card[]; onOpenEntry: (e: Entry) => void }) {
  return (
    <div class="ccards">
      {cards.map((c) => {
        switch (c.kind) {
          case 'entries':
            return <EntriesCard key={c.id} card={c} onOpenEntry={onOpenEntry} />;
          case 'chart':
            return <ChartCard key={c.id} card={c} />;
          case 'summary':
            return <SummaryCard key={c.id} card={c} />;
          case 'link':
            return (
              <button key={c.id} type="button" class="ccard-link" onClick={() => navigate(c.to)}>
                {c.label} <span aria-hidden="true">→</span>
              </button>
            );
          case 'memory':
            return (
              <div key={c.id} class={`ccard ccard-memory${c.undone ? ' undone' : ''}`}>
                <span class="ccard-lbl">{c.undone ? t('chat.memory.undone') : c.op === 'saved' ? t('chat.memory.saved') : t('chat.memory.forgot')}</span>
                <p>{c.text}</p>
                {!c.undone ? (
                  <button type="button" class="link" onClick={() => void undoMemoryCard(c.id)}>
                    {t('chat.action.undo')}
                  </button>
                ) : null}
              </div>
            );
          case 'action':
            return <ActionCardView key={c.id} card={c} />;
        }
      })}
    </div>
  );
}

const amount = (cents: number) => formatAmount(cents);

function EntriesCard({ card, onOpenEntry }: { card: Extract<Card, { kind: 'entries' }>; onOpenEntry: (e: Entry) => void }) {
  const today = todayLocal();
  return (
    <div class="ccard">
      <div class="ccard-head">
        <span class="ccard-lbl">{card.title}</span>
        <span class="mono">{amount(card.totalCents)}</span>
      </div>
      {card.entries.length ? (
        <ul class="ccard-rows">
          {card.entries.map((e) => (
            <li key={e.id}>
              <button type="button" class="ccard-row" onClick={() => onOpenEntry(e)}>
                <span class="ccard-what">
                  <b>{e.description}</b>
                  <small>
                    {e.category_name ?? t('common.other')} · {whenLabel(e.occurred_at, today, lang.value)}
                  </small>
                </span>
                <span class="mono">{amount(e.home_cents ?? e.amount_cents)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="ccard-none">{t('chat.card.none')}</p>
      )}
      {card.more > 0 ? <p class="ccard-more">{t('chat.card.more', { count: card.more })}</p> : null}
    </div>
  );
}

function ChartCard({ card }: { card: Extract<Card, { kind: 'chart' }> }) {
  const [picked, setPicked] = useState<number | null>(null);
  const max = Math.max(0, ...card.points.map((p) => p.cents));
  const top = card.points.findIndex((p) => p.cents === max && max > 0);
  if (card.layout === 'bars') {
    return (
      <div class="ccard">
        <div class="ccard-head">
          <span class="ccard-lbl">{card.title}</span>
        </div>
        <ul class="bars ccard-bars">
          {card.points.map((p, i) => (
            <li key={p.label}>
              <span class="top">
                <b>{p.label}</b>
                <span class="amt">{amount(p.cents)}</span>
              </span>
              <span class="track" aria-hidden="true">
                <span class={`fill${i === top ? ' acc' : ''}`} style={{ width: `${max > 0 ? Math.max(1, Math.round((p.cents / max) * 100)) : 0}%` }} />
              </span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const shown = picked ?? top;
  const many = card.points.length > 12;
  return (
    <div class="ccard">
      <div class="ccard-head">
        <span class="ccard-lbl">{card.title}</span>
        {shown >= 0 && card.points[shown] ? (
          <span class="ccard-val">
            {card.points[shown]?.label} · <span class="mono">{amount(card.points[shown]?.cents ?? 0)}</span>
          </span>
        ) : null}
      </div>
      <div class={`ccard-cols${many ? ' many' : ''}`} role="img" aria-label={card.points.map((p) => `${p.label} ${amount(p.cents)}`).join(', ')} onMouseLeave={() => setPicked(null)}>
        {card.points.map((p, i) => (
          <button
            key={p.label + i}
            type="button"
            class={`ccard-col${i === shown ? ' on' : ''}`}
            title={`${p.label} · ${amount(p.cents)}`}
            onMouseEnter={() => setPicked(i)}
            onClick={() => setPicked(i)}
          >
            <span class="ccard-colbar">
              <span class={`fill${i === top ? ' acc' : ''}`} style={{ height: `${max > 0 ? Math.max(p.cents > 0 ? 2 : 0, (p.cents / max) * 100) : 0}%` }} />
            </span>
            <span class="ccard-coll">{!many || i % Math.ceil(card.points.length / 8) === 0 ? p.label : ''}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Categories shown on a summary card; the rest fold into one line. */
const SUMMARY_CATS = 5;

function SummaryCard({ card }: { card: SummaryCardData }) {
  const language = lang.value;
  const today = todayLocal();
  const change = card.prevCents !== null ? deltaPercent(card.totalCents, card.prevCents) : null;
  const buckets = trendBuckets({ from: card.from, to: card.to }, card.days.map((d) => ({ day: d.day, total_cents: d.cents })), today, card.byMonth);
  const begun = buckets.filter((b) => !b.ahead).length;
  const average = begun > 1 && card.totalCents > 0 ? Math.round(card.totalCents / begun) : null;
  const label = (b: TrendBucket) => (card.byMonth ? monthLong(b.day, language) : weekdayDayMonth(b.day, language));
  const every = Math.max(1, Math.ceil(buckets.length / 6));
  const tick = (b: TrendBucket, i: number) => (i % every === 0 ? (card.byMonth ? monthShort(b.day, language) : String(Number(b.day.slice(8)))) : null);
  const shown = card.categories.slice(0, SUMMARY_CATS);
  const rest = card.categories.slice(SUMMARY_CATS).reduce((n, c) => n + c.cents, 0);
  const top = shown[0]?.cents ?? 0;
  const budgetShare = card.budgetCents ? Math.min(100, (card.totalCents / card.budgetCents) * 100) : null;
  return (
    <div class="ccard ccard-summary">
      <div class="ccard-head">
        <span class="ccard-lbl">{card.title}</span>
        {change !== null ? (
          <span class={`ov-delta${change > 0 ? ' up' : ''}`}>{t('overview.deltaLabel', { delta: arrowPercent(change), period: card.comparedWith })}</span>
        ) : null}
      </div>
      <div class="ccard-total">
        <span class="big">{formatAmount(card.totalCents)}</span>
        <span class="cur">{currency.value}</span>
      </div>
      <p class="ccard-sub">
        {t('chat.card.count', { count: card.count })}
        {card.budgetCents ? ` · ${t('chat.card.ofBudget', { share: percentOf(card.totalCents, card.budgetCents), budget: formatAmount(card.budgetCents, { decimals: false }) })}` : ''}
      </p>
      {budgetShare !== null ? (
        <span class="track ccard-budget" aria-hidden="true">
          <span class={`fill${card.totalCents >= (card.budgetCents ?? 0) ? ' acc' : ''}`} style={{ width: `${budgetShare}%` }} />
        </span>
      ) : null}
      {card.count > 0 ? <TrendColumns buckets={buckets} label={label} tick={tick} averageCents={average} compact /> : null}
      {shown.length ? (
        <ul class="bars ccard-bars">
          {shown.map((c) => (
            <li key={c.id ?? 'other'}>
              <span class="top">
                <b>{c.name ?? t('common.other')}</b>
                <span>
                  <span class="share">{t('overview.share', { share: percentOf(c.cents, card.totalCents) })}</span> <span class="amt">{amount(c.cents)}</span>
                </span>
              </span>
              <span class="track" aria-hidden="true">
                <span class="fill" style={{ width: `${top > 0 ? Math.max(1, Math.round((c.cents / top) * 100)) : 0}%` }} />
              </span>
            </li>
          ))}
          {rest > 0 ? (
            <li class="ccard-rest">
              <span class="top">
                <b>{t('chat.card.restCats', { count: card.categories.length - shown.length })}</b>
                <span class="amt">{amount(rest)}</span>
              </span>
            </li>
          ) : null}
        </ul>
      ) : null}
      {card.link ? (
        <button type="button" class="ccard-link ccard-open" onClick={() => navigate(card.link ?? '/overview')}>
          {t('chat.card.openAnalytics')} <span aria-hidden="true">→</span>
        </button>
      ) : null}
    </div>
  );
}

function titleOf(a: PendingAction, count: number): string {
  switch (a.type) {
    case 'add_entries':
      return t('chat.action.add', { count });
    case 'update_entries':
      return t('chat.action.update', { count });
    case 'delete_entries':
      return t('chat.action.delete', { count });
    case 'create_bill':
      return t('chat.action.createBill');
    case 'update_bill':
      return t('chat.action.updateBill');
    case 'bill_action':
      return t(a.action === 'pay' ? 'chat.action.pay' : a.action === 'skip' ? 'chat.action.skip' : 'chat.action.stop');
    case 'set_budget':
      return a.category ? t('chat.action.categoryBudget', { name: a.category.name }) : t('chat.action.budget');
  }
}

const Change = ({ label, from, to }: { label: string; from: string; to: string }) => (
  <span class="ccard-diff">
    {label}: <s>{from}</s> → <b>{to}</b>
  </span>
);

function ActionCardView({ card }: { card: ActionCard }) {
  const a = card.action;
  const language = lang.value;
  const today = todayLocal();
  const pending = card.status === 'pending';
  const count = card.selected.filter(Boolean).length;
  const tick = (i: number) =>
    a.type === 'add_entries' || a.type === 'update_entries' || a.type === 'delete_entries' ? (
      <input type="checkbox" checked={card.selected[i] !== false} disabled={!pending} onChange={() => toggleCardRow(card.id, i)} />
    ) : null;
  const when = (minute: string) => whenLabel(minute, today, language);
  const day = (d: string) => weekdayDayMonth(d, language);

  let body = null;
  switch (a.type) {
    case 'add_entries':
      body = (
        <ul class="ccard-rows">
          {a.entries.map((e, i) => (
            <li key={i} class={card.selected[i] === false ? 'off' : ''}>
              <label class="ccard-row">
                {tick(i)}
                <span class="ccard-what">
                  <b>{e.description}</b>
                  <small>
                    {e.category_name ?? t('common.other')} · {when(e.occurred_at)}
                    {e.items?.length ? ` · ${t('items.count', { count: e.items.length })}` : ''}
                    {e.note ? ` · ${e.note}` : ''}
                  </small>
                </span>
                <span class="mono">
                  {amount(e.amount_cents)}
                  {e.currency !== currency.value ? ` ${e.currency}` : ''}
                </span>
              </label>
            </li>
          ))}
        </ul>
      );
      break;
    case 'update_entries':
      body = (
        <ul class="ccard-rows">
          {a.changes.map((c, i) => (
            <li key={c.before.id} class={card.selected[i] === false ? 'off' : ''}>
              <label class="ccard-row">
                {tick(i)}
                <span class="ccard-what">
                  <b>{c.before.description}</b>
                  <small>
                    {when(c.before.occurred_at)} · {amount(c.before.amount_cents)}
                  </small>
                  {c.patch.category_id !== undefined ? <Change label={t('capture.category')} from={c.before.category_name ?? t('common.other')} to={c.category_name ?? t('common.other')} /> : null}
                  {c.patch.amount_cents !== undefined ? <Change label={t('capture.amount')} from={amount(c.before.amount_cents)} to={amount(c.patch.amount_cents)} /> : null}
                  {c.patch.description !== undefined ? <Change label={t('capture.what')} from={c.before.description} to={c.patch.description} /> : null}
                  {c.patch.occurred_at !== undefined ? <Change label={t('capture.when')} from={when(c.before.occurred_at)} to={when(c.patch.occurred_at)} /> : null}
                  {c.patch.note !== undefined ? <Change label={t('capture.note')} from={c.before.note ?? '—'} to={c.patch.note ?? '—'} /> : null}
                  {c.patch.fixed !== undefined ? <Change label={t('entry.fixed')} from={c.before.fixed ? '✓' : '—'} to={c.patch.fixed ? '✓' : '—'} /> : null}
                </span>
              </label>
            </li>
          ))}
        </ul>
      );
      break;
    case 'delete_entries':
      body = (
        <ul class="ccard-rows">
          {a.entries.map((e, i) => (
            <li key={e.id} class={card.selected[i] === false ? 'off' : 'strike'}>
              <label class="ccard-row">
                {tick(i)}
                <span class="ccard-what">
                  <b>{e.description}</b>
                  <small>
                    {e.category_name ?? t('common.other')} · {when(e.occurred_at)}
                  </small>
                </span>
                <span class="mono">{amount(e.home_cents ?? e.amount_cents)}</span>
              </label>
            </li>
          ))}
        </ul>
      );
      break;
    case 'create_bill': {
      const b = a.bill;
      body = (
        <div class="ccard-one">
          <span class="ccard-what">
            <b>↻ {b.description}</b>
            <small>
              {b.category_name ?? t('common.other')} · {cadenceLabel(b.cadence, b.first_due, language)} · {t(b.mode === 'auto' ? 'bills.mode.auto' : 'bills.mode.ask')}
            </small>
            <small>{b.paid ? t('chat.action.paidNow') : t('chat.action.firstDue', { date: day(b.first_due) })}</small>
          </span>
          <span class="mono">{amount(b.amount_cents)}</span>
        </div>
      );
      break;
    }
    case 'update_bill': {
      const b = a.before;
      const p = a.patch;
      body = (
        <div class="ccard-one">
          <span class="ccard-what">
            <b>↻ {b.description}</b>
            {p.amount_cents !== undefined ? <Change label={t('capture.amount')} from={amount(b.amount_cents)} to={amount(p.amount_cents)} /> : null}
            {p.description !== undefined ? <Change label={t('capture.what')} from={b.description} to={p.description} /> : null}
            {p.category_id !== undefined ? <Change label={t('capture.category')} from={b.category_name ?? t('common.other')} to={a.category_name ?? t('common.other')} /> : null}
            {p.cadence !== undefined ? <Change label="↻" from={cadenceLabel(b.cadence, b.anchor, language)} to={cadenceLabel(p.cadence, p.next_due ?? b.next_due, language)} /> : null}
            {p.next_due !== undefined ? <Change label={t('bills.nextDue')} from={day(b.next_due)} to={day(p.next_due)} /> : null}
            {p.mode !== undefined ? <Change label="" from={t(b.mode === 'auto' ? 'bills.mode.auto' : 'bills.mode.ask')} to={t(p.mode === 'auto' ? 'bills.mode.auto' : 'bills.mode.ask')} /> : null}
          </span>
        </div>
      );
      break;
    }
    case 'bill_action': {
      const b = a.bill;
      body = (
        <div class="ccard-one">
          <span class="ccard-what">
            <b>↻ {b.description}</b>
            <small>{t('chat.action.due', { date: day(b.next_due) })}</small>
            <small>
              {a.action === 'pay' ? t('chat.action.payHint', { amount: amount(b.amount_cents) }) : a.action === 'skip' ? t('chat.action.skipHint') : t('chat.action.stopHint')}
            </small>
          </span>
          <span class="mono">{amount(b.amount_cents)}</span>
        </div>
      );
      break;
    }
    case 'set_budget':
      body = (
        <div class="ccard-one">
          <span class="ccard-what">
            <Change
              label={a.category ? a.category.name : t('chat.action.budget')}
              from={a.before === null ? t('chat.action.noBudget') : amount(a.before)}
              to={a.after === null ? t('chat.action.noBudget') : amount(a.after)}
            />
          </span>
        </div>
      );
      break;
  }

  return (
    <div class={`ccard ccard-action ${card.status}`} data-status={card.status}>
      <div class="ccard-head">
        <span class="ccard-lbl">{titleOf(a, a.type === 'add_entries' || a.type === 'update_entries' || a.type === 'delete_entries' ? count : 1)}</span>
      </div>
      {body}
      <div class="ccard-foot">
        {pending ? (
          <>
            <span class="ccard-hint">{t('chat.action.needsTap')}</span>
            <button type="button" class="pill" onClick={() => cancelCard(card.id)}>
              {t('chat.action.cancel')}
            </button>
            <button type="button" class="pill on" disabled={count === 0} onClick={() => void confirmCard(card.id)}>
              {t('chat.action.confirm')}
            </button>
          </>
        ) : card.status === 'applying' ? (
          <span class="ccard-hint">{t('chat.action.applying')}</span>
        ) : card.status === 'done' ? (
          <>
            <span class="ccard-ok">✓ {t('chat.action.done')}</span>
            {canUndo(card.id) ? (
              <button type="button" class="link" onClick={() => void undoCard(card.id)}>
                {t('chat.action.undo')}
              </button>
            ) : null}
          </>
        ) : (
          <span class={card.status === 'failed' ? 'err' : 'ccard-hint'}>
            {t(card.status === 'failed' ? 'chat.action.failed' : card.status === 'undone' ? 'chat.action.undone' : 'chat.action.cancelled')}
          </span>
        )}
      </div>
    </div>
  );
}

