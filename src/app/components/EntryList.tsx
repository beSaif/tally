import { useRef } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount } from '@shared/money';
import { isOpenShare } from '@shared/split';
import { lang, t } from '../i18n';
import { dayLabel, groupByDay, timeOf } from '../lib/format';
import { pendingIds } from '../lib/ledger';
import { showToast } from '../lib/toast';
import { RepeatMark } from './BillBits';

/**
 * Picking entries (Transactions): a checkbox on each row. `boxes: 'hover'` shows them on hover or
 * focus only (desktop with nothing picked yet). `tap: 'toggle'` makes a tap on the row pick it
 * (phone select mode); otherwise the row opens and only the box or a Shift-click picks.
 * `onLongPress` starts picking from a held row (phone).
 */
export interface Selection {
  selected: ReadonlySet<string>;
  boxes: 'hover' | 'always';
  tap: 'open' | 'toggle';
  onToggle: (entry: Entry, range: boolean) => void;
  onLongPress?: (entry: Entry) => void;
}

const LONG_PRESS_MS = 500;

interface Props {
  entries: readonly Entry[];
  today: string;
  currency: string;
  fresh: ReadonlySet<string>;
  onOpen: (entry: Entry) => void;
  /** Off where every entry has the same category (Analytics drill-down). */
  showCategory?: boolean;
  /** The whole list when only some of it is shown (the latest few): each day's total counts all of that day. */
  totalsFrom?: readonly Entry[];
  selection?: Selection;
}

/** Day groups (TODAY / YESTERDAY / SUN 04) with their totals, newest first (design A.1). */
export default function EntryList({ entries, today, currency, fresh, onOpen, showCategory = true, totalsFrom, selection }: Props) {
  const language = lang.value;
  const totals = totalsFrom ? new Map(groupByDay(totalsFrom).map((g) => [g.day, g.totalCents])) : null;
  return (
    <>
      {groupByDay(entries).map((g) => (
        <section key={g.day} class="day">
          <h3 class="daygrp">
            <span>{dayLabel(g.day, today, language)}</span>
            <span>{formatAmount(totals?.get(g.day) ?? g.totalCents)}</span>
          </h3>
          <ul class="entries">
            {g.entries.map((e) => (
              <EntryRow key={e.id} entry={e} currency={currency} fresh={fresh.has(e.id)} onOpen={onOpen} showCategory={showCategory} selection={selection} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function EntryRow({ entry, currency, fresh, onOpen, showCategory, selection }: { entry: Entry; currency: string; fresh: boolean; onOpen: (e: Entry) => void; showCategory: boolean; selection?: Selection }) {
  const category = entry.category_name ?? t('common.other');
  // Saved on this device, not on the server yet: nothing to edit or pick there until it syncs.
  const pending = pendingIds.value.has(entry.id);
  if (pending) selection = undefined;
  const picked = selection?.selected.has(entry.id) ?? false;
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number; fired: number } | null>(null);
  const endPress = () => {
    if (press.current) clearTimeout(press.current.timer);
  };
  const activate = (shift: boolean) => {
    if (selection && (selection.tap === 'toggle' || (shift && selection.selected.size > 0))) selection.onToggle(entry, shift);
    else if (pending) showToast({ text: t('outbox.pendingRow') });
    else onOpen(entry);
  };
  const longPress = selection?.onLongPress;
  const cls = ['row-btn', fresh ? 'fresh' : '', pending ? 'pending' : '', selection ? `selectable boxes-${selection.boxes}` : '', picked ? 'picked' : ''].filter(Boolean).join(' ');
  return (
    <li
      class={cls}
      role="button"
      tabIndex={0}
      data-entry={entry.id}
      aria-pressed={selection?.tap === 'toggle' ? picked : undefined}
      onClick={(e) => {
        // The click that ends a long press is not a tap. Some browsers send none after a long
        // press, so only a click right after it counts, and the mark never outlives it.
        const held = press.current?.fired ?? 0;
        press.current = null;
        if (held && Date.now() - held < 1000) return;
        if (e.shiftKey) e.preventDefault();
        activate(e.shiftKey);
      }}
      onMouseDown={(e) => {
        // Shift-click picks a range: keep the browser from selecting text on the way.
        if (e.shiftKey && selection) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          activate(e.shiftKey);
        }
      }}
      onPointerDown={
        longPress
          ? (e) => {
              if (e.pointerType === 'mouse') return;
              endPress();
              const at = { x: e.clientX, y: e.clientY, fired: 0, timer: setTimeout(() => {
                at.fired = Date.now();
                navigator.vibrate?.(10);
                longPress(entry);
              }, LONG_PRESS_MS) };
              press.current = at;
            }
          : undefined
      }
      onPointerMove={
        longPress
          ? (e) => {
              const p = press.current;
              if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 10) endPress();
            }
          : undefined
      }
      onPointerUp={() => {
        endPress();
        // Counted from the release, however long the row was held.
        if (press.current?.fired) press.current.fired = Date.now();
      }}
      onPointerCancel={longPress ? endPress : undefined}
      onContextMenu={longPress ? (e) => e.preventDefault() : undefined}
    >
      {selection ? (
        <span
          class="pick"
          role="checkbox"
          aria-checked={picked}
          aria-label={t('tx.selectEntry', { name: entry.description })}
          tabIndex={selection.tap === 'toggle' ? -1 : 0}
          onClick={(e) => {
            e.stopPropagation();
            selection.onToggle(entry, e.shiftKey);
          }}
          onMouseDown={(e) => e.shiftKey && e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              selection.onToggle(entry, e.shiftKey);
            }
          }}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
          </svg>
        </span>
      ) : null}
      <span class="t">{timeOf(entry.occurred_at)}</span>
      <span>
        <span class="n">{entry.description}</span>
        {showCategory || entry.bill_id || pending || (selection && entry.fixed) ? (
          <span class="c">
            {pending ? (
              <span class="pending-mark">
                <span class="sync-ring" aria-hidden="true" />
                {t('outbox.pending')}
                {showCategory ? ' · ' : ''}
              </span>
            ) : null}
            {entry.bill_id ? <RepeatMark /> : null}
            {showCategory ? category : entry.bill_id ? t('bills.fromBill') : ''}
            {entry.items?.length ? ` · ${t('items.count', { count: entry.items.length })}` : null}
            {selection && entry.fixed && !entry.bill_id ? ` · ${t('entry.fixed')}` : null}
            {isOpenShare(entry) ? ` · ${t('split.entryRow', { name: entry.split_with ?? '', amount: formatAmount(entry.owed_cents ?? 0) })}` : ''}
          </span>
        ) : null}
      </span>
      <EntryAmount entry={entry} currency={currency} />
    </li>
  );
}

/**
 * An entry's amount as paid, with its currency when that is not the person's own, and then what
 * it counts for in theirs ("≈ 15.84") once the day's rate is known.
 */
export function EntryAmount({ entry, currency }: { entry: Entry; currency: string }) {
  const foreign = entry.currency !== currency;
  return (
    <span class="a">
      {formatAmount(entry.amount_cents)}
      {foreign ? <span class="cur-inline"> {entry.currency}</span> : null}
      {foreign && entry.home_cents !== null ? <span class="home-amt">≈ {formatAmount(entry.home_cents)}</span> : null}
    </span>
  );
}
