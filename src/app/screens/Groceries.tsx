/**
 * Groceries (/groceries?m=YYYY-MM): the list of things to buy in a month. It starts from what is
 * usually bought (receipts of the last months), is edited freely, and ticks itself off as that
 * month's receipts come in. It is a list: nothing on it counts as spending.
 */
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { GroceryPlan, NewPlanItem, PlanItem, PlanItemPatch, Product } from '@shared/api';
import { addMonths, formatQuantity, isPlanDone, planTotal, productKey } from '@shared/items';
import { formatAmount, parseAmount, splitAmount } from '@shared/money';
import { lang, t, type TKey } from '../i18n';
import { api, isAbortError, isApiError } from '../lib/api';
import { monthLongYear, monthShort } from '../lib/format';
import { loadProducts, parseQuantity, products, quantityLabel } from '../lib/items';
import { loadCurrentMonth } from '../lib/ledger';
import { currency } from '../lib/store';
import { today as todaySignal } from '../lib/today';
import { showToast } from '../lib/toast';
import { onAppVisible } from '../lib/visible';
import { back, linkTo, route, setQuery } from '../router';
import { Toggle } from '../components/Controls';
import { IconChevronRight, IconClose, IconPlus, IconTrash } from '../components/Icons';
import { ProductOptions, UnitSelect } from '../components/ItemsBlock';
import Sheet from '../components/Sheet';

const WEEKS = 30.4 / 7;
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
    void load(ctrl.signal);
    const off = onAppVisible(() => void load());
    return () => {
      ctrl.abort();
      off();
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
    const checked = !isPlanDone(item);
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
      const { id: _id, bought: _bought, ...again } = item;
      showToast({ text: t('plan.removed', { name: item.product }), actionLabel: t('entry.undo'), onAction: () => void add([again]), duration: 5000 });
    } catch {
      failed();
    }
    await load();
  };

  const go = (n: number) => setQuery({ m: addMonths(month, n) });
  const items = plan?.items ?? [];
  const todo = items.filter((i) => !isPlanDone(i));
  const done = items.filter(isPlanDone);
  const total = planTotal(items);
  const { int, frac } = splitAmount(total.cents);
  const open = items.find((i) => i.id === openId) ?? null;

  return (
    <main class="screen screen--list groceries">
      <header class="topline">
        <button type="button" onClick={() => back('/')}>
          {t('common.back')}
        </button>
        <h1 class="topline-title">{t('nav.groceries')}</h1>
      </header>
      <div class="gro-month">
        <button type="button" class="ibtn ghost sm gro-prev" aria-label={t('plan.prev')} onClick={() => go(-1)}>
          <IconChevronRight />
        </button>
        <h2>{monthLongYear(`${month}-01`, lang.value)}</h2>
        <button type="button" class="ibtn ghost sm" aria-label={t('plan.next')} onClick={() => go(1)}>
          <IconChevronRight />
        </button>
      </div>

      {oldReceipts > 0 ? (
        <a class="gro-card" href="/settings/receipts" onClick={linkTo('/settings/receipts')}>
          <span>{t('convert.card', { count: oldReceipts })}</span>
          <b>{t('convert.open')}</b>
        </a>
      ) : null}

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
        <>
          {items.length ? (
            <section class="gro-total">
              <div class="lbl">{t('plan.estimated')}</div>
              <div class="owed-total">
                <span class="big">
                  {int}
                  <span class="frac">{frac}</span>
                </span>
                <span class="cur">{currency.value}</span>
              </div>
              <div class="bar" aria-hidden="true">
                <i style={{ width: `${Math.round((done.length / items.length) * 100)}%` }} />
              </div>
              <p class="note">{t('plan.progress', { done: done.length, total: items.length, left: formatAmount(planTotal(todo.map((i) => ({ ...i, quantity: Math.max(0, i.quantity - i.bought) }))).cents) })}</p>
              {total.unpriced ? <p class="note">{t('plan.unpriced', { count: total.unpriced })}</p> : null}
            </section>
          ) : null}
          <AddRow plan={plan} onAdd={(i) => void add([i])} />
          <Group title="plan.month" items={todo.filter((i) => !i.fresh)} onTick={tick} onOpen={setOpenId} />
          <Group title="plan.weekly" items={todo.filter((i) => i.fresh)} onTick={tick} onOpen={setOpenId} />
          <Group title="plan.bought" items={done} onTick={tick} onOpen={setOpenId} />
          {!items.length ? (
            <div class="gro-empty">
              <p>{t('plan.empty')}</p>
              {plan.suggestions.length ? null : <p class="note">{t('plan.emptyHow')}</p>}
            </div>
          ) : null}
          <Suggestions plan={plan} onAdd={add} />
          {products.value.length > 1 ? (
            <button type="button" class="link gro-merge" onClick={() => setMerging(true)}>
              {t('products.link')}
            </button>
          ) : null}
        </>
      )}
      {open ? (
        <PlanSheet
          key={open.id}
          item={open}
          onClose={() => setOpenId(null)}
          onRemove={() => void remove(open)}
          onSaved={() => {
            setOpenId(null);
            void load();
          }}
        />
      ) : null}
      {merging ? (
        <ProductsSheet
          onClose={() => setMerging(false)}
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

const lineCost = (i: { quantity: number; price_cents: number | null }): string => (i.price_cents === null ? '–' : formatAmount(Math.round(i.price_cents * i.quantity)));

function Group({ title, items, onTick, onOpen }: { title: TKey; items: PlanItem[]; onTick: (i: PlanItem) => Promise<void>; onOpen: (id: string) => void }) {
  if (!items.length) return null;
  return (
    <section class="gro-sec">
      <div class="sec-head">
        <h2 class="lbl">{t(title)}</h2>
      </div>
      <ul class="gro-rows">
        {items.map((i) => {
          const done = isPlanDone(i);
          const perWeek = i.quantity / WEEKS;
          const sub = [
            i.bought > 0 ? t('plan.boughtOf', { bought: formatQuantity(i.bought), quantity: formatQuantity(i.quantity) }) : '',
            !done && i.fresh && perWeek >= 1 ? t('plan.week', { quantity: i.unit === 'pcs' ? String(Math.round(perWeek)) : `${perWeek.toFixed(1)} ${t(`items.${i.unit}`)}` }) : '',
            unitPrice(i),
          ].filter(Boolean);
          return (
            <li key={i.id} class={done ? 'done' : ''}>
              <button type="button" class={`owed-tick${done ? ' on' : ''}`} role="checkbox" aria-checked={done} aria-label={t('plan.tick', { name: i.product })} onClick={() => void onTick(i)}>
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
                </svg>
              </button>
              <button type="button" class="gro-main" onClick={() => onOpen(i.id)}>
                <span class="row-text">
                  <span class="n">
                    {quantityLabel(i.quantity, i.unit)} {i.product}
                  </span>
                  {sub.length ? <span class="c">{sub.join(' · ')}</span> : null}
                </span>
                <span class="mono">{lineCost(i)}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Type a name and add it; something usually bought brings its quantity and price along. */
function AddRow({ plan, onAdd }: { plan: GroceryPlan; onAdd: (i: NewPlanItem) => void }) {
  const [name, setName] = useState('');
  const list = useId();
  const add = (e: Event) => {
    e.preventDefault();
    const product = name.trim();
    if (!product) return;
    setName('');
    const key = productKey(product);
    // Typed again, it is not put back to one.
    if (plan.items.some((i) => productKey(i.product) === key)) return showToast({ text: t('plan.duplicate') });
    const usual = plan.suggestions.find((s) => productKey(s.product) === key);
    onAdd(usual ? { product: usual.product, quantity: usual.quantity, unit: usual.unit, price_cents: usual.price_cents, fresh: usual.fresh } : { product, quantity: 1, unit: 'pcs' });
  };
  return (
    <form class="gro-add" onSubmit={add}>
      <ProductOptions id={list} />
      <input type="text" autocomplete="off" enterKeyHint="done" maxLength={60} list={list} aria-label={t('plan.addPlaceholder')} placeholder={t('plan.addPlaceholder')} value={name} onInput={(e) => setName(e.currentTarget.value)} />
      <button type="submit" class="pill" disabled={!name.trim()}>
        {t('plan.addButton')}
      </button>
    </form>
  );
}

function Suggestions({ plan, onAdd }: { plan: GroceryPlan; onAdd: (items: NewPlanItem[]) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const list = plan.suggestions;
  if (!list.length) return null;
  const add = async (items: GroceryPlan['suggestions']) => {
    setBusy(true);
    await onAdd(items.map(({ times: _times, ...i }) => i));
    setBusy(false);
  };
  return (
    <section class="gro-sec gro-usual">
      <div class="sec-head">
        <h2 class="lbl">{t('plan.usual')}</h2>
        <button type="button" class="pill on" disabled={busy} onClick={() => void add(list)}>
          {t('plan.addAll', { count: list.length })}
        </button>
      </div>
      <p class="note">{t('plan.usualFrom', { months: plan.based_on.map((m) => monthShort(`${m}-01`, lang.value)).join(', ') })}</p>
      <ul class="gro-rows">
        {list.map((s) => (
          <li key={`${s.product}|${s.unit}`}>
            <button type="button" class="gro-main" disabled={busy} aria-label={t('plan.addNamed', { name: s.product })} onClick={() => void add([s])}>
              <span class="gro-plus" aria-hidden="true">
                <IconPlus />
              </span>
              <span class="row-text">
                <span class="n">
                  {quantityLabel(s.quantity, s.unit)} {s.product}
                </span>
                {s.price_cents === null ? null : <span class="c">{unitPrice(s)}</span>}
              </span>
              <span class="mono">{lineCost(s)}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PlanSheet({ item, onClose, onSaved, onRemove }: { item: PlanItem; onClose: () => void; onSaved: () => void; onRemove: () => void }) {
  const id = useId();
  const [product, setProduct] = useState(item.product);
  const [quantity, setQuantity] = useState(formatQuantity(item.quantity));
  const [unit, setUnit] = useState(item.unit);
  const [price, setPrice] = useState(item.price_cents === null ? '' : formatAmount(item.price_cents));
  const [fresh, setFresh] = useState(item.fresh);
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
function ProductsSheet({ onClose, onRenamed }: { onClose: () => void; onRenamed: () => void }) {
  const [open, setOpen] = useState<Product | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const list = useId();
  const to = name.trim();
  const target = open && productKey(to) !== productKey(open.product) ? products.value.find((p) => productKey(p.product) === productKey(to)) : undefined;
  const save = async () => {
    if (!open || !to) return;
    setBusy(true);
    try {
      await api.renameProduct(open.product, target?.product ?? to);
      await loadProducts(true);
      setOpen(null);
      showToast({ text: t('products.done') });
      onRenamed();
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
          </div>
          <p class="note gro-seen">{t('products.seen', { names: open.names.slice(0, 6).join(', ') })}</p>
          <div class="btns">
            <button type="button" class="btn" disabled={busy} onClick={() => setOpen(null)}>
              {t('common.cancel')}
            </button>
            <button type="button" class="btn primary" disabled={busy || !to || to === open.product} onClick={() => void save()}>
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
                  }}
                >
                  <span class="row-text">
                    <span class="n">{p.product}</span>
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
