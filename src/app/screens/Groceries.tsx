/**
 * Groceries (/groceries?m=YYYY-MM): the list of things to buy in a month. It starts from what is
 * usually bought (receipts of the last months), is edited freely, and ticks itself off as that
 * month's receipts come in. It is a list: nothing on it counts as spending.
 * What is still to buy gets the room; what is bought folds away, and the rare things (another
 * month, merging products, old receipts) are behind the two buttons at the top.
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { GroceryPlan, Habit, NewPlanItem, PlanItem, PlanItemPatch, PlanSuggestion, Product } from '@shared/api';
import { addMonths, formatQuantity, isPlanDone, planSummary, productKey } from '@shared/items';
import { formatAmount, parseAmount } from '@shared/money';
import { lang, t, type TKey } from '../i18n';
import { api, isAbortError, isApiError } from '../lib/api';
import { monthLong, monthLongYear, monthShort } from '../lib/format';
import { isDesktop } from '../lib/desktop';
import { loadProducts, parseQuantity, products, quantityLabel } from '../lib/items';
import { loadCurrentMonth } from '../lib/ledger';
import { currency } from '../lib/store';
import { today as todaySignal } from '../lib/today';
import { showToast } from '../lib/toast';
import { onAppVisible } from '../lib/visible';
import { linkTo, route, setQuery } from '../router';
import { Toggle } from '../components/Controls';
import { IconChevronRight, IconClose, IconMore, IconPlus, IconTrash } from '../components/Icons';
import { HabitSelect, ProductOptions, UnitSelect } from '../components/ItemsBlock';
import Sheet from '../components/Sheet';

const WEEKS = 30.4 / 7;
/** How long a ticked row stays where it was after the last tick. */
const SETTLE_MS = 1200;
/** Suggestions shown before "N more". */
const USUAL_SHOWN = 10;
const failed = () => showToast({ text: t('plan.failed') });

export default function Groceries() {
  const today = todaySignal.value;
  const asked = route.value.query.get('m') ?? '';
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : today.slice(0, 7);
  const [plan, setPlan] = useState<GroceryPlan | null>(null);
  const [broken, setBroken] = useState(false);
  const [oldReceipts, setOldReceipts] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [tools, setTools] = useState(false);
  /** Rows ticked a moment ago, and whether they were bought before that. */
  const [held, setHeld] = useState<ReadonlyMap<string, boolean>>(new Map());
  const settle = useRef(0);
  const latest = useRef(month);
  latest.current = month;

  const load = async (signal?: AbortSignal) => {
    try {
      const next = await api.groceryPlan(month, today, { signal, quietOffline: true });
      // A slow answer for a month already left.
      if (latest.current !== month) return;
      setPlan(next);
      setBroken(false);
    } catch (err) {
      if (!isAbortError(err)) setBroken(true);
    }
  };
  useEffect(() => {
    const ctrl = new AbortController();
    setPlan(null);
    setHeld(new Map());
    void load(ctrl.signal);
    const off = onAppVisible(() => void load());
    return () => {
      ctrl.abort();
      off();
      clearTimeout(settle.current);
    };
  }, [month, today]);
  useEffect(() => {
    void loadProducts();
    void api
      .convertible({ quietOffline: true })
      .then((r) => setOldReceipts(r.count))
      .catch(() => undefined);
  }, []);

  const add = async (items: NewPlanItem[]) => {
    try {
      await api.addToPlan(month, items);
    } catch {
      failed();
    }
    await load();
  };
  /** Shown at once, then as the server has it. */
  const tick = async (item: PlanItem) => {
    const was = isPlanDone(item);
    const checked = !was;
    setHeld((h) => (h.has(item.id) ? h : new Map(h).set(item.id, was)));
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => {
      const row = document.activeElement?.closest('.gro-items li');
      const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>('.gro-check');
      setHeld(new Map());
      // The row that had the focus moved away: the keyboard goes on from the one after it.
      if (row)
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) next?.focus({ preventScroll: true });
        });
    }, SETTLE_MS);
    setPlan((p) => p && { ...p, items: p.items.map((i) => (i.id === item.id ? { ...i, checked } : i)) });
    try {
      await api.patchPlanItem(item.id, { checked });
    } catch {
      failed();
      await load();
    }
  };
  const remove = async (item: PlanItem) => {
    setOpenId(null);
    try {
      await api.deletePlanItem(item.id);
      const { id: _id, bought: _bought, habit: _habit, ...again } = item;
      showToast({ text: t('plan.removed', { name: item.product }), actionLabel: t('entry.undo'), onAction: () => void add([again]), duration: 5000 });
    } catch {
      failed();
    }
    await load();
  };

  const items = plan?.items ?? [];
  // A row just ticked (or unticked) keeps its place for a moment, so the rows under a finger do not move.
  const isDone = (i: PlanItem) => held.get(i.id) ?? isPlanDone(i);
  const todo = items.filter((i) => !isDone(i));
  const done = items.filter(isDone);
  const open = items.find((i) => i.id === openId) ?? null;
  const canMerge = products.value.length > 1;
  const desktop = isDesktop.value;
  const summary = items.length ? <Summary items={items} /> : null;
  const usual = plan ? (
    <>
      <Suggestions plan={plan} onAdd={add} />
      <Sometimes items={plan.sometimes} onAdd={(i) => void add([i])} />
    </>
  ) : null;

  return (
    <main class="screen screen--list groceries">
      <header class="gro-top">
        <h1>{t('nav.groceries')}</h1>
        <MonthPicker month={month} today={today} />
        {canMerge || oldReceipts > 0 ? (
          <button type="button" class="ibtn ghost gro-more" aria-label={t('plan.more')} aria-haspopup="dialog" onClick={() => setTools(true)}>
            <IconMore />
          </button>
        ) : null}
      </header>

      {plan === null ? (
        broken ? (
          <div class="empty">
            <p>
              {t('plan.loadFailed')}{' '}
              <button type="button" class="link" onClick={() => void load()}>
                {t('common.tryAgain')}
              </button>
            </p>
          </div>
        ) : (
          <div class="skeleton" aria-busy="true">
            <i />
            <i />
            <i />
          </div>
        )
      ) : (
        <div class="gro-cols">
          <div class="gro-list">
            {desktop ? null : summary}
            <AddBar plan={plan} onAdd={(i) => void add([i])} />
            {/* Fresh things first: they are what any trip to the shop is for. */}
            <Group title="plan.weekly" items={todo.filter((i) => i.fresh)} onTick={tick} onOpen={setOpenId} />
            <Group title="plan.month" items={todo.filter((i) => !i.fresh)} onTick={tick} onOpen={setOpenId} />
            {!items.length ? (
              <div class="gro-empty">
                <p class="gro-empty-title">{t('plan.empty')}</p>
                {plan.suggestions.length ? null : <p class="note">{t('plan.emptyHow')}</p>}
                {oldReceipts > 0 && !plan.suggestions.length ? (
                  <a class="btn" href="/settings/receipts" onClick={linkTo('/settings/receipts')}>
                    {t('convert.found', { count: oldReceipts })}
                  </a>
                ) : null}
              </div>
            ) : null}
            <Bought items={done} onTick={tick} onOpen={setOpenId} />
            {desktop ? null : usual}
          </div>
          {desktop ? (
            <aside class="gro-side">
              {summary}
              {usual}
            </aside>
          ) : null}
        </div>
      )}
      {tools ? (
        <Sheet label={t('plan.more')} onClose={() => setTools(false)} class="menu-sheet">
          <div class="menu-list">
            {canMerge ? (
              <button
                type="button"
                onClick={() => {
                  setTools(false);
                  setMerging(true);
                }}
              >
                <span>{t('products.link')}</span>
                <IconChevronRight />
              </button>
            ) : null}
            {oldReceipts > 0 ? (
              <a
                href="/settings/receipts"
                onClick={(e) => {
                  setTools(false);
                  linkTo('/settings/receipts')(e);
                }}
              >
                <span>{t('convert.found', { count: oldReceipts })}</span>
                <IconChevronRight />
              </a>
            ) : null}
          </div>
        </Sheet>
      ) : null}
      {open ? (
        <PlanSheet
          key={open.id}
          item={open}
          onClose={() => setOpenId(null)}
          onRemove={() => void remove(open)}
          onSaved={() => {
            setOpenId(null);
            void load();
            void loadProducts(true);
          }}
        />
      ) : null}
      {merging ? (
        <ProductsSheet
          onClose={() => setMerging(false)}
          onChanged={() => void load()}
          onRenamed={() => {
            void load();
            // Entries on screen elsewhere still hold the old name.
            void loadCurrentMonth();
          }}
        />
      ) : null}
    </main>
  );
}

const unitPrice = (i: Pick<PlanItem, 'price_cents' | 'unit'>): string =>
  i.price_cents === null ? '' : i.unit === 'pcs' ? t('plan.each', { price: formatAmount(i.price_cents) }) : t('plan.perUnit', { price: formatAmount(i.price_cents), unit: t(`items.${i.unit}`) });

/** "× 3", "1.2 kg"; nothing for a single piece. */
const amountOf = (i: Pick<PlanItem, 'quantity' | 'unit'>): string => (i.unit === 'pcs' ? (i.quantity === 1 ? '' : `× ${formatQuantity(i.quantity)}`) : quantityLabel(i.quantity, i.unit));

/** The month as a quiet native picker: changed rarely, one tap away. */
function MonthPicker({ month, today }: { month: string; today: string }) {
  const now = today.slice(0, 7);
  const list = Array.from({ length: 16 }, (_, n) => addMonths(now, n - 12));
  // A link may name a month further off.
  if (!list.includes(month)) list.push(month);
  return (
    <span class="sel gro-pick">
      <span aria-hidden="true">
        {(month.slice(0, 4) === now.slice(0, 4) ? monthLong : monthLongYear)(`${month}-01`, lang.value)}
        <IconChevronRight />
      </span>
      <select aria-label={t('plan.pickMonth')} value={month} onChange={(e) => setQuery({ m: e.currentTarget.value === now ? null : e.currentTarget.value })}>
        {list.sort().map((m) => (
          <option key={m} value={m}>
            {monthLongYear(`${m}-01`, lang.value)}
          </option>
        ))}
      </select>
    </span>
  );
}

/** How much is left and what it should cost. Without any price there is no amount, rather than 0.00. */
function Summary({ items }: { items: PlanItem[] }) {
  const s = planSummary(items);
  const cost = s.left ? s.leftCents : s.allCents;
  const notes = [
    // The whole list's cost, once it says something else than the amount above.
    s.done && s.left && s.allCents !== null ? t('plan.inAll', { amount: formatAmount(s.allCents) }) : '',
    s.unpriced === items.length ? t('plan.noPrices') : s.unpriced ? t('plan.noPrice', { count: s.unpriced }) : '',
  ].filter(Boolean);
  return (
    <section class="gro-sum">
      <div class="gro-sum-top">
        <p class="gro-left">{s.left ? t('plan.toBuy', { count: s.left }) : t('plan.allBought')}</p>
        {cost === null ? null : (
          <p class="gro-cost">
            {s.left ? `${t('plan.about')} ` : ''}
            <b>{formatAmount(cost)}</b> {currency.value}
          </p>
        )}
      </div>
      <div class="bar" aria-hidden="true">
        <i style={{ width: `${Math.round((s.done / items.length) * 100)}%` }} />
      </div>
      <div class="gro-sum-foot">
        <span>{t('plan.progress', { done: s.done, total: items.length })}</span>
        <span>{notes.join(' · ')}</span>
      </div>
    </section>
  );
}

interface RowsProps {
  items: PlanItem[];
  onTick: (i: PlanItem) => Promise<void>;
  onOpen: (id: string) => void;
}

/** The row ticks; its right end (the cost, a chevron) opens it to change. */
function Rows({ items, onTick, onOpen }: RowsProps) {
  return (
    <ul class="gro-items">
      {items.map((i) => {
        const done = isPlanDone(i);
        const perWeek = i.quantity / WEEKS;
        const amount = amountOf(i);
        const sub = [
          i.bought > 0 && !done ? t('plan.boughtOf', { bought: formatQuantity(i.bought), quantity: formatQuantity(i.quantity) }) : '',
          !done && i.fresh && perWeek >= 1 ? t('plan.week', { quantity: i.unit === 'pcs' ? String(Math.round(perWeek)) : `${perWeek.toFixed(1)} ${t(`items.${i.unit}`)}` }) : '',
          !done && amount ? unitPrice(i) : '',
        ].filter(Boolean);
        return (
          <li key={i.id} class={done ? 'done' : ''}>
            <button type="button" class="gro-check" role="checkbox" aria-checked={done} aria-label={t('plan.tick', { name: amount ? `${i.product} ${amount}` : i.product })} onClick={() => void onTick(i)}>
              <span class={`owed-tick${done ? ' on' : ''}`} aria-hidden="true">
                <svg viewBox="0 0 16 16">
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
              </span>
              <span class="row-text">
                <span class="n">
                  {i.product}
                  {amount ? <span class="gro-amt">{amount}</span> : null}
                </span>
                {sub.length ? <span class="c">{sub.join(' · ')}</span> : null}
              </span>
            </button>
            <button type="button" class="gro-edit" aria-label={t('plan.edit', { name: i.product })} onClick={() => onOpen(i.id)}>
              {i.price_cents === null ? null : <span class="mono">{formatAmount(Math.round(i.price_cents * i.quantity))}</span>}
              <IconChevronRight />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Group({ title, ...rows }: RowsProps & { title: TKey }) {
  if (!rows.items.length) return null;
  return (
    <section class="gro-sec">
      <h2 class="gro-head">
        {t(title)} <span>{rows.items.length}</span>
      </h2>
      <Rows {...rows} />
    </section>
  );
}

/** A secondary section: one line until it is opened. `action` shows beside the title while open. */
function Fold({ title, count, startOpen = false, action, class: cls, children }: { title: TKey; count: number; startOpen?: boolean; action?: ComponentChildren; class: string; children: ComponentChildren }) {
  const [open, setOpen] = useState(startOpen);
  const id = useId();
  return (
    <section class={`gro-sec gro-fold ${cls}`}>
      <div class="gro-fold-head">
        <h2>
          <button type="button" class="gro-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            {t(title)} <span>{count}</span>
            <IconChevronRight />
          </button>
        </h2>
        {open ? action : null}
      </div>
      <div id={id} hidden={!open}>
        {open ? children : null}
      </div>
    </section>
  );
}

/** Out of the way, one tap from being put back. */
function Bought(rows: RowsProps) {
  return rows.items.length ? (
    <Fold title="plan.bought" count={rows.items.length} class="gro-bought">
      <Rows {...rows} />
    </Fold>
  ) : null;
}

const fromUsual = ({ times: _times, ...i }: PlanSuggestion): NewPlanItem => i;

/**
 * Type a name and add it; something usually bought brings its quantity and price along. On phones
 * it is docked above the tabs, in reach of the thumb, and offers the usual things while it has focus.
 */
function AddBar({ plan, onAdd }: { plan: GroceryPlan; onAdd: (i: NewPlanItem) => void }) {
  const [name, setName] = useState('');
  const [focused, setFocused] = useState(false);
  const wrap = useRef<HTMLFormElement>(null);
  const list = useId();
  const typed = productKey(name);
  // On an empty list they are all on the page already; typing still narrows them down.
  const known = [...plan.suggestions, ...plan.sometimes];
  const offers = focused && !isDesktop.value && (plan.items.length || typed) ? known.filter((s) => productKey(s.product).includes(typed)).slice(0, 12) : [];
  const onBlur = (e: FocusEvent) => {
    if (!wrap.current?.contains(e.relatedTarget as Node | null)) setFocused(false);
  };
  const add = (e: Event) => {
    e.preventDefault();
    const product = name.trim();
    if (!product) return;
    setName('');
    // Typed again, it is not put back to one.
    if (plan.items.some((i) => productKey(i.product) === typed)) return showToast({ text: t('plan.duplicate') });
    const usual = known.find((s) => productKey(s.product) === typed);
    onAdd(usual ? fromUsual(usual) : { product, quantity: 1, unit: 'pcs' });
  };
  return (
    <form class="gro-dock" ref={wrap} onSubmit={add}>
      {offers.length ? (
        <div class="gro-offers" role="group" aria-label={t('plan.usual')}>
          {offers.map((s) => (
            <UsualChip
              key={`${s.product}|${s.unit}`}
              item={s}
              onBlur={onBlur}
              onAdd={() => {
                setName('');
                onAdd(fromUsual(s));
              }}
            />
          ))}
        </div>
      ) : null}
      <div class="gro-add">
        <ProductOptions id={list} />
        <input
          type="text"
          autocomplete="off"
          enterKeyHint="done"
          maxLength={60}
          list={list}
          aria-label={t('plan.addPlaceholder')}
          placeholder={t('plan.addPlaceholder')}
          value={name}
          onInput={(e) => setName(e.currentTarget.value)}
          onFocus={() => setFocused(true)}
          onBlur={onBlur}
        />
        <button type="submit" class="ibtn soft" aria-label={t('plan.addButton')} disabled={!name.trim()}>
          <IconPlus />
        </button>
      </div>
    </form>
  );
}

function UsualChip({ item, onAdd, onBlur, disabled }: { item: PlanSuggestion; onAdd: () => void; onBlur?: (e: FocusEvent) => void; disabled?: boolean }) {
  const amount = amountOf(item);
  return (
    <button
      type="button"
      class="gro-chip"
      disabled={disabled}
      aria-label={t('plan.addNamed', { name: amount ? `${item.product} ${amount}` : item.product })}
      // Pressing one while typing must not close the keyboard (and the chips with it).
      onPointerDown={onBlur ? (e) => e.preventDefault() : undefined}
      onBlur={onBlur}
      onClick={onAdd}
    >
      <IconPlus />
      <span>{item.product}</span>
      {amount ? <small>{amount}</small> : null}
    </button>
  );
}

function Suggestions({ plan, onAdd }: { plan: GroceryPlan; onAdd: (items: NewPlanItem[]) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [all, setAll] = useState(false);
  const list = plan.suggestions;
  if (!list.length) return null;
  const add = async (items: PlanSuggestion[]) => {
    setBusy(true);
    await onAdd(items.map(fromUsual));
    setBusy(false);
  };
  const shown = all ? list : list.slice(0, USUAL_SHOWN);
  return (
    <Fold
      title="plan.usual"
      count={list.length}
      class="gro-usual"
      // An empty list starts here. Later the list is the main thing; a desktop has room for both.
      startOpen={!plan.items.length || isDesktop.value}
      action={
        <button type="button" class={`pill${plan.items.length ? '' : ' on'}`} disabled={busy} onClick={() => void add(list)}>
          {t('plan.addAll', { count: list.length })}
        </button>
      }
    >
      <div class="gro-chips">
        {shown.map((s) => (
          <UsualChip key={`${s.product}|${s.unit}`} item={s} disabled={busy} onAdd={() => void add([s])} />
        ))}
        {shown.length < list.length ? (
          <button type="button" class="gro-chip gro-chip-more" onClick={() => setAll(true)}>
            {t('plan.usualMore', { count: list.length - shown.length })}
          </button>
        ) : null}
      </div>
      <p class="note">{t('plan.usualFrom', { months: plan.based_on.map((m) => monthShort(`${m}-01`, lang.value)).join(', ') })}</p>
    </Fold>
  );
}

/** Not for every month: kept to one line, each thing one tap away. */
function Sometimes({ items, onAdd }: { items: PlanSuggestion[]; onAdd: (i: NewPlanItem) => void }) {
  return items.length ? (
    <Fold title="habit.sometimes" count={items.length} class="gro-usual">
      <div class="gro-chips">
        {items.map((s) => (
          <UsualChip key={s.product} item={s} onAdd={() => onAdd(fromUsual(s))} />
        ))}
      </div>
      <p class="note">{t('plan.sometimesHint')}</p>
    </Fold>
  ) : null;
}

function PlanSheet({ item, onClose, onSaved, onRemove }: { item: PlanItem; onClose: () => void; onSaved: () => void; onRemove: () => void }) {
  const id = useId();
  const [product, setProduct] = useState(item.product);
  const [quantity, setQuantity] = useState(formatQuantity(item.quantity));
  const [unit, setUnit] = useState(item.unit);
  const [price, setPrice] = useState(item.price_cents === null ? '' : formatAmount(item.price_cents));
  const [fresh, setFresh] = useState(item.fresh);
  const [habit, setHabit] = useState<Habit | null>(item.habit);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TKey | null>(null);
  const save = async () => {
    const q = parseQuantity(quantity);
    const cents = price.trim() ? parseAmount(price) : null;
    if (!product.trim()) return setError('capture.invalidWhat');
    if (q === null) return setError('items.badQuantity');
    if (price.trim() && cents === null) return setError('items.badPrice');
    setBusy(true);
    const patch: PlanItemPatch = { product: product.trim(), quantity: q, unit, price_cents: cents, fresh };
    try {
      await api.patchPlanItem(item.id, patch);
      if (habit !== item.habit) await api.setHabit(product.trim(), habit);
      onSaved();
    } catch (err) {
      setBusy(false);
      setError(isApiError(err) && err.code === 'validation' ? 'plan.duplicate' : 'plan.failed');
    }
  };
  return (
    <Sheet label={t('plan.editTitle')} onClose={busy ? undefined : onClose}>
      <div class="sheet-head">
        <span class="lbl">{t('plan.editTitle')}</span>
        <button type="button" class="ibtn ghost sm" aria-label={t('plan.remove')} disabled={busy} onClick={onRemove}>
          <IconTrash />
        </button>
      </div>
      <div class="sheet-body">
        <div class="kv edit">
          <label for={`${id}-p`}>{t('items.product')}</label>
          <div>
            <input id={`${id}-p`} type="text" autocomplete="off" maxLength={60} value={product} onInput={(e) => setProduct(e.currentTarget.value)} />
          </div>
          <label for={`${id}-q`}>{t('items.quantity')}</label>
          <div class="row gro-qty">
            <input id={`${id}-q`} class="mono" inputMode="decimal" autocomplete="off" value={quantity} onInput={(e) => setQuantity(e.currentTarget.value)} />
            <UnitSelect label={t('items.unit')} value={unit} onChange={setUnit} />
          </div>
          <label for={`${id}-c`}>{t('plan.onePrice')}</label>
          <div class="row">
            <input id={`${id}-c`} class="mono" inputMode="decimal" autocomplete="off" placeholder={t('capture.optional')} value={price} onInput={(e) => setPrice(e.currentTarget.value)} />
            <span class="cur">{currency.value}</span>
          </div>
          <div>{t('plan.weekly')}</div>
          <div class="fixed-field">
            <Toggle checked={fresh} label={t('plan.weekly')} onChange={setFresh} />
            <span class="note">{t('plan.weeklyHint')}</span>
          </div>
          <div>{t('habit.label')}</div>
          <div>
            <HabitSelect value={habit} onChange={setHabit} />
          </div>
        </div>
      </div>
      {error ? (
        <p class="err line" role="alert">
          {t(error)}
        </p>
      ) : null}
      <div class="btns">
        <button type="button" class="btn" disabled={busy} onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="button" class="btn primary" disabled={busy} onClick={() => void save()}>
          {busy ? '…' : t('common.save')}
        </button>
      </div>
    </Sheet>
  );
}

/** Every product bought; a tap renames it everywhere, and a name that exists merges the two. */
function ProductsSheet({ onClose, onRenamed, onChanged }: { onClose: () => void; onRenamed: () => void; onChanged: () => void }) {
  const [open, setOpen] = useState<Product | null>(null);
  const [name, setName] = useState('');
  const [habit, setHabit] = useState<Habit | null>(null);
  const [busy, setBusy] = useState(false);
  const list = useId();
  const to = name.trim();
  const target = open && productKey(to) !== productKey(open.product) ? products.value.find((p) => productKey(p.product) === productKey(to)) : undefined;
  const save = async () => {
    if (!open || !to) return;
    setBusy(true);
    try {
      const renamed = to !== open.product;
      const final = target?.product ?? to;
      if (renamed) await api.renameProduct(open.product, final);
      if (habit !== (open.habit ?? null)) await api.setHabit(final, habit);
      await loadProducts(true);
      setOpen(null);
      showToast({ text: t('products.done') });
      (renamed ? onRenamed : onChanged)();
    } catch {
      failed();
    }
    setBusy(false);
  };
  return (
    <Sheet label={t('products.title')} onClose={busy ? undefined : onClose} focusKey={open ? 'one' : 'all'}>
      <div class="sheet-head">
        <span class="lbl ink">{open ? open.product : t('products.title')}</span>
        <button type="button" class="ibtn ghost sm" aria-label={t('common.close')} onClick={onClose}>
          <IconClose />
        </button>
      </div>
      {open ? (
        <>
          <ProductOptions id={list} />
          <div class="kv edit">
            <label for={`${list}-n`}>{t('products.rename')}</label>
            <div>
              <input id={`${list}-n`} type="text" autocomplete="off" maxLength={60} list={list} value={name} onInput={(e) => setName(e.currentTarget.value)} />
            </div>
            <div>{t('habit.label')}</div>
            <div>
              <HabitSelect value={habit} onChange={setHabit} />
            </div>
          </div>
          <p class="note gro-seen">{t('products.seen', { names: open.names.slice(0, 6).join(', ') })}</p>
          <div class="btns">
            <button type="button" class="btn" disabled={busy} onClick={() => setOpen(null)}>
              {t('common.cancel')}
            </button>
            <button type="button" class="btn primary" disabled={busy || !to || (to === open.product && habit === (open.habit ?? null))} onClick={() => void save()}>
              {target ? t('products.merge', { name: target.product }) : t('common.save')}
            </button>
          </div>
        </>
      ) : (
        <div class="sheet-body">
          <p class="note">{t('products.hint')}</p>
          <ul class="gro-rows">
            {products.value.map((p) => (
              <li key={p.product}>
                <button
                  type="button"
                  class="gro-main"
                  onClick={() => {
                    setOpen(p);
                    setName(p.product);
                    setHabit(p.habit ?? null);
                  }}
                >
                  <span class="row-text">
                    <span class="n">{p.product}</span>
                    {p.habit ? <span class="c">{t(`habit.${p.habit}`)}</span> : null}
                  </span>
                  <span class="chev" aria-hidden="true">
                    <IconChevronRight />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Sheet>
  );
}
