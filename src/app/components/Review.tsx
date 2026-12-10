/**
 * The review tools Transactions shares between desktop and phone: the search line and filters (kept
 * in the URL), the filter sheet, the matches grouped by month, picking entries and the bar that
 * acts on them. lib/review holds the search and the bulk changes.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { formatAmount, parseAmount } from '@shared/money';
import { DATE_PRESETS, type DatePreset, type EntryFilter, EMPTY_FILTER, filterFromQuery, filterToQuery, isFiltering, NO_CATEGORY, searchParams } from '@shared/search';
import { lang, t, type TKey } from '../i18n';
import { api } from '../lib/api';
import { amountInputValue, dayShortMonth, monthKeyOf, monthLongYear, sumCents, todayLocal } from '../lib/format';
import { months } from '../lib/ledger';
import { bulkDelete, bulkUpdate, clearSearch, refreshSearch, runSearch, search, searchKey } from '../lib/review';
import { categories } from '../lib/store';
import { showToast } from '../lib/toast';
import { route, setQuery } from '../router';
import type { Selection } from './EntryList';
import { IconClose, IconTrash } from './Icons';
import Sheet from './Sheet';

// ---------- filter state ----------

export function useFilter() {
  const qs = route.value.query.toString();
  const filter = useMemo(() => filterFromQuery(new URLSearchParams(qs)), [qs]);
  const filtering = isFiltering(filter);
  const params = searchParams(filter, todayLocal());
  const key = searchKey(params);

  useEffect(() => {
    if (!filtering) {
      clearSearch();
      return;
    }
    // Typing settles before the request goes; a tapped filter goes at once.
    const timer = setTimeout(() => void runSearch(params), filter.q.trim() ? 220 : 0);
    return () => clearTimeout(timer);
  }, [key, filtering]);

  // An entry edited, added or deleted elsewhere (the side panel, the composer): search again.
  const ledger = months.value;
  const seen = useRef(ledger);
  useEffect(() => {
    if (seen.current === ledger) return;
    seen.current = ledger;
    if (filtering && search.value?.status === 'ready') void refreshSearch();
  }, [ledger]);

  useEffect(() => () => clearSearch(), []);

  const setFilter = (next: EntryFilter) => setQuery(filterToQuery(next));
  return { filter, filtering, params, setFilter };
}

/** How many of the sheet's filters are on (the search line is not one). */
export function activeCount(f: EntryFilter): number {
  return (f.categories.length ? 1 : 0) + (f.date ? 1 : 0) + (f.min !== null || f.max !== null ? 1 : 0);
}

const PRESET_KEY: Record<DatePreset, TKey> = { month: 'tx.thisMonth', last: 'tx.lastMonth', '3m': 'tx.last3', year: 'tx.thisYear', custom: 'tx.custom' };

const categoryLabel = (id: string): string => (id === NO_CATEGORY ? t('common.other') : (categories.value.find((c) => c.id === id)?.name ?? t('common.other')));

export function dateLabel(f: EntryFilter): string {
  if (f.date !== 'custom') return f.date ? t(PRESET_KEY[f.date]) : '';
  const language = lang.value;
  if (f.from && f.to) return `${dayShortMonth(f.from, language)} – ${dayShortMonth(f.to, language)}`;
  if (f.from) return t('tx.since', { date: dayShortMonth(f.from, language) });
  if (f.to) return t('tx.until', { date: dayShortMonth(f.to, language) });
  return t('tx.custom');
}

function amountLabel(f: EntryFilter): string {
  const plain = (c: number) => formatAmount(c, { decimals: false });
  if (f.min !== null && f.max !== null) return `${plain(f.min)}–${plain(f.max)}`;
  if (f.min !== null) return t('tx.atLeast', { amount: plain(f.min) });
  if (f.max !== null) return t('tx.atMost', { amount: plain(f.max) });
  return '';
}

// ---------- search line, filter button, active filters ----------

export function SearchField({ filter, setFilter, id, inputRef }: { filter: EntryFilter; setFilter: (f: EntryFilter) => void; id?: string; inputRef?: { current: HTMLInputElement | null } }) {
  return (
    <input
      ref={inputRef}
      id={id}
      class="tx-filter"
      type="search"
      value={filter.q}
      placeholder={t('tx.search')}
      aria-label={t('tx.searchLabel')}
      autocomplete="off"
      enterkeyhint="search"
      onInput={(e) => setFilter({ ...filter, q: (e.currentTarget as HTMLInputElement).value })}
    />
  );
}

export function FilterButton({ filter, onClick }: { filter: EntryFilter; onClick: () => void }) {
  const n = activeCount(filter);
  return (
    <button type="button" class={`tx-filters-btn${n ? ' on' : ''}`} aria-label={n ? t('tx.filtersOn', { count: n }) : t('tx.filters')} onClick={onClick}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <path d="M2.5 4.5h11M4.5 8h7M6.5 11.5h3" />
      </svg>
      <span>{t('tx.filters')}</span>
      {n ? <span class="tx-badge">{n}</span> : null}
    </button>
  );
}

/** The filters that are on, each one tap from gone. */
export function ActiveFilters({ filter, setFilter, onOpen }: { filter: EntryFilter; setFilter: (f: EntryFilter) => void; onOpen: () => void }) {
  const pills: Array<{ key: string; label: string; clear: () => void }> = [];
  if (filter.categories.length) {
    const first = categoryLabel(filter.categories[0]!);
    pills.push({ key: 'c', label: filter.categories.length > 1 ? `${first} +${filter.categories.length - 1}` : first, clear: () => setFilter({ ...filter, categories: [] }) });
  }
  if (filter.date) pills.push({ key: 'd', label: dateLabel(filter), clear: () => setFilter({ ...filter, date: null, from: null, to: null }) });
  if (filter.min !== null || filter.max !== null) pills.push({ key: 'a', label: amountLabel(filter), clear: () => setFilter({ ...filter, min: null, max: null }) });
  if (!pills.length) return null;
  return (
    <div class="tx-active">
      {pills.map((p) => (
        <span key={p.key} class="tx-pill">
          <button type="button" class="tx-pill-label" onClick={onOpen}>
            {p.label}
          </button>
          <button type="button" class="tx-pill-x" aria-label={t('tx.remove', { name: p.label })} onClick={p.clear}>
            <IconClose />
          </button>
        </span>
      ))}
      <button type="button" class="link tx-clear" onClick={() => setFilter({ ...EMPTY_FILTER, q: filter.q })}>
        {t('tx.clearAll')}
      </button>
    </div>
  );
}

// ---------- filter sheet ----------

/** An amount field that keeps what is being typed and reports cents (or null) as it goes. */
function AmountInput({ id, cents, onChange, label }: { id: string; cents: number | null; onChange: (c: number | null) => void; label: string }) {
  const [text, setText] = useState(cents === null ? '' : amountInputValue(cents));
  useEffect(() => {
    if ((parseAmount(text) ?? null) !== cents) setText(cents === null ? '' : amountInputValue(cents));
  }, [cents]);
  return (
    <label class="tx-field" for={id}>
      <span class="lbl">{label}</span>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autocomplete="off"
        value={text}
        onInput={(e) => {
          const v = e.currentTarget.value;
          setText(v);
          onChange(v.trim() ? parseAmount(v) : null);
        }}
      />
    </label>
  );
}

export function FilterSheet({ filter, setFilter, onClose }: { filter: EntryFilter; setFilter: (f: EntryFilter) => void; onClose: () => void }) {
  const toggleCategory = (id: string) => {
    const on = filter.categories.includes(id);
    setFilter({ ...filter, categories: on ? filter.categories.filter((c) => c !== id) : [...filter.categories, id] });
  };
  const setDate = (date: DatePreset | null) => {
    const today = todayLocal();
    setFilter({ ...filter, date, from: date === 'custom' ? (filter.from ?? `${today.slice(0, 8)}01`) : null, to: date === 'custom' ? (filter.to ?? today) : null });
  };
  const s = search.value;
  return (
    <Sheet label={t('tx.filters')} onClose={onClose} class="tx-sheet">
      <div class="sheet-head">
        <span class="lbl">{t('tx.filters')}</span>
        <button type="button" class="ibtn ghost sm" aria-label={t('common.close')} onClick={onClose}>
          <IconClose />
        </button>
      </div>
      <div class="sheet-body tx-sheet-body">
        <section>
          <h3 class="lbl" id="txf-c">
            {t('tx.category')}
          </h3>
          <div class="chips" role="group" aria-labelledby="txf-c">
            {[...categories.value.map((c) => ({ id: c.id, name: c.name })), { id: NO_CATEGORY, name: t('common.other') }].map((c) => {
              const on = filter.categories.includes(c.id);
              return (
                <button key={c.id} type="button" role="checkbox" aria-checked={on} class={`pill${on ? ' on' : ''}`} onClick={() => toggleCategory(c.id)}>
                  {c.name}
                </button>
              );
            })}
          </div>
        </section>
        <section>
          <h3 class="lbl" id="txf-d">
            {t('tx.when')}
          </h3>
          <div class="chips" role="radiogroup" aria-labelledby="txf-d">
            {[null, ...DATE_PRESETS].map((p) => {
              const on = filter.date === p;
              return (
                <button key={p ?? 'any'} type="button" role="radio" aria-checked={on} class={`pill${on ? ' on' : ''}`} onClick={() => setDate(p)}>
                  {p ? t(PRESET_KEY[p]) : t('tx.anyTime')}
                </button>
              );
            })}
          </div>
          {filter.date === 'custom' ? (
            <div class="tx-pair">
              <label class="tx-field" for="txf-from">
                <span class="lbl">{t('tx.from')}</span>
                <input id="txf-from" type="date" value={filter.from ?? ''} onInput={(e) => setFilter({ ...filter, from: e.currentTarget.value || null })} />
              </label>
              <label class="tx-field" for="txf-to">
                <span class="lbl">{t('tx.to')}</span>
                <input id="txf-to" type="date" value={filter.to ?? ''} onInput={(e) => setFilter({ ...filter, to: e.currentTarget.value || null })} />
              </label>
            </div>
          ) : null}
        </section>
        <section>
          <h3 class="lbl">{t('tx.amount')}</h3>
          <div class="tx-pair">
            <AmountInput id="txf-min" label={t('tx.min')} cents={filter.min} onChange={(min) => setFilter({ ...filter, min })} />
            <AmountInput id="txf-max" label={t('tx.max')} cents={filter.max} onChange={(max) => setFilter({ ...filter, max })} />
          </div>
        </section>
      </div>
      <div class="btns">
        <button type="button" class="btn" onClick={() => setFilter({ ...EMPTY_FILTER, q: filter.q })}>
          {t('tx.clearAll')}
        </button>
        <button type="button" class="btn primary" onClick={onClose}>
          {s && s.status !== 'error' && isFiltering(filter) ? `${t('tx.done')} · ${t('tx.count', { count: s.count, amount: formatAmount(s.totalCents) })}` : t('tx.done')}
        </button>
      </div>
    </Sheet>
  );
}

// ---------- count line, matches ----------

/** "5 entries · 651.00" and, while filtering, "Export these". */
export function CountLine({ entries, filtering, params }: { entries: readonly Entry[]; filtering: boolean; params: ReturnType<typeof searchParams> }) {
  const s = search.value;
  const count = filtering ? (s?.count ?? 0) : entries.length;
  const total = filtering ? (s?.totalCents ?? 0) : sumCents(entries);
  return (
    <span class="tx-countline">
      <span class="tx-count mono" aria-live="polite">
        {t('tx.count', { count, amount: formatAmount(total) })}
      </span>
      {filtering && count > 0 ? (
        <a class="tx-export" href={api.exportFilteredUrl(params)} download>
          {t('tx.export')}
        </a>
      ) : null}
    </span>
  );
}

export interface MonthGroup {
  key: string;
  from: string;
  entries: Entry[];
}

/** Matches, newest first, split by month. */
export function byMonth(entries: readonly Entry[]): MonthGroup[] {
  const out: MonthGroup[] = [];
  for (const e of entries) {
    const key = monthKeyOf(e.occurred_at.slice(0, 10));
    let g = out[out.length - 1];
    if (!g || g.key !== key) {
      g = { key, from: `${key}-01`, entries: [] };
      out.push(g);
    }
    g.entries.push(e);
  }
  return out;
}

export function monthHeading(g: MonthGroup): string {
  return monthLongYear(g.from, lang.value);
}

// ---------- picking ----------

export function useSelection(visible: readonly Entry[]) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<string | null>(null);
  const entries = visible.filter((e) => picked.has(e.id));
  const selected = useMemo(() => new Set(entries.map((e) => e.id)), [entries.map((e) => e.id).join()]);

  const toggle = (entry: Entry, range: boolean) => {
    const ids = visible.map((e) => e.id);
    const from = anchor.current ? ids.indexOf(anchor.current) : -1;
    const to = ids.indexOf(entry.id);
    const next = new Set(selected);
    if (range && from >= 0 && to >= 0) {
      const [a, b] = from < to ? [from, to] : [to, from];
      for (const id of ids.slice(a, b + 1)) next.add(id);
    } else if (next.has(entry.id)) {
      next.delete(entry.id);
    } else {
      next.add(entry.id);
    }
    anchor.current = entry.id;
    setPicked(next);
  };
  const all = () => setPicked(new Set(visible.map((e) => e.id)));
  const clear = () => {
    anchor.current = null;
    setPicked(new Set());
  };
  return { selected, entries, toggle, all, clear };
}

export type Picking = ReturnType<typeof useSelection>;

export function selectionProps(p: Picking, opts: { phone: boolean; mode: boolean; onLongPress?: (e: Entry) => void }): Selection | undefined {
  if (opts.phone) {
    if (opts.mode) return { selected: p.selected, boxes: 'always', tap: 'toggle', onToggle: p.toggle };
    return opts.onLongPress ? { selected: p.selected, boxes: 'hover', tap: 'open', onToggle: p.toggle, onLongPress: opts.onLongPress } : undefined;
  }
  return { selected: p.selected, boxes: p.selected.size ? 'always' : 'hover', tap: 'open', onToggle: p.toggle };
}

/** The bar over picked entries: how many and how much, select all, and what to do with them. */
export function BulkBar({ picking, total, onDone }: { picking: Picking; total: number; onDone: () => void }) {
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const chosen = picking.entries;
  const n = chosen.length;
  const allFixed = n > 0 && chosen.every((e) => e.fixed);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      picking.clear();
      onDone();
    } catch {
      showToast({ text: t('entry.saveFailed') });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div class="bulkbar" role="toolbar" aria-label={t('tx.selected', { count: n })}>
        <div class="bulk-info">
          <button type="button" class="ibtn ghost xs bulk-x" aria-label={t('tx.clearSelection')} onClick={onDone}>
            <IconClose />
          </button>
          <span class="bulk-n">{t('tx.selected', { count: n })}</span>
          <span class="bulk-sum mono">{formatAmount(sumCents(chosen))}</span>
          {n < total ? (
            <button type="button" class="link bulk-all" onClick={picking.all}>
              {t('tx.selectAll', { count: total })}
            </button>
          ) : n > 0 ? (
            <button type="button" class="link bulk-all" onClick={picking.clear}>
              {t('tx.selectNone')}
            </button>
          ) : null}
        </div>
        <div class="bulk-actions">
          <BulkButton disabled={!n || busy} onClick={() => setMoving(true)}>
            {t('tx.setCategory')}
          </BulkButton>
          <BulkButton disabled={!n || busy} onClick={() => void run(() => bulkUpdate(chosen, { fixed: !allFixed }))}>
            {allFixed ? t('tx.unmarkFixed') : t('tx.markFixed')}
          </BulkButton>
          <BulkButton danger disabled={!n || busy} label={t('common.delete')} onClick={() => void run(() => bulkDelete(chosen))}>
            <IconTrash />
          </BulkButton>
        </div>
      </div>
      {moving ? (
        <MoveSheet
          count={n}
          onPick={(categoryId) => {
            setMoving(false);
            void run(() => bulkUpdate(chosen, { category_id: categoryId }));
          }}
          onClose={() => setMoving(false)}
        />
      ) : null}
    </>
  );
}

function BulkButton({ children, onClick, disabled, danger, label }: { children: ComponentChildren; onClick: () => void; disabled?: boolean; danger?: boolean; label?: string }) {
  return (
    <button type="button" class={`bulk-btn${danger ? ' danger' : ''}${label ? ' icon' : ''}`} aria-label={label} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

function MoveSheet({ count, onPick, onClose }: { count: number; onPick: (id: string | null) => void; onClose: () => void }) {
  const title = t('tx.moveTo', { count });
  return (
    <Sheet label={title} onClose={onClose}>
      <div class="sheet-head">
        <span class="lbl">{title}</span>
        <button type="button" class="ibtn ghost sm" aria-label={t('common.close')} onClick={onClose}>
          <IconClose />
        </button>
      </div>
      <div class="sheet-body">
        <div class="chips tx-move">
          {categories.value.map((c) => (
            <button key={c.id} type="button" class="pill" onClick={() => onPick(c.id)}>
              {c.name}
            </button>
          ))}
          <button type="button" class="pill" onClick={() => onPick(null)}>
            {t('common.other')}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
