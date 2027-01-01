/**
 * What a receipt lists, under an entry being confirmed or edited: the lines, whether they add up to
 * the total, and a small editor. On an entry without any, a way to scan its receipt or type them.
 */
import { useId, useRef, useState } from 'preact/hooks';
import type { Habit, ItemUnit } from '@shared/api';
import { checkItems, formatQuantity, ITEM_UNITS, productKey } from '@shared/items';
import { formatAmount, parseAmount } from '@shared/money';
import { t } from '../i18n';
import { AiError } from '../lib/ai/types';
import { readReceiptItems } from '../lib/capture';
import { emptyItem, itemsOf, parseQuantity, products, quantityLabel, type ItemDraft } from '../lib/items';
import { hasAiKey } from '../lib/store';
import type { EntryDraft } from './EntryFields';
import { IconCam, IconClose, IconPlus } from './Icons';

/** More lines than this start folded, so Save stays in reach. */
const FOLD_ABOVE = 8;

interface Props {
  draft: Pick<EntryDraft, 'amount' | 'currency' | 'split'>;
  items: ItemDraft[];
  onChange: (items: ItemDraft[]) => void;
  /** Offer reading a receipt photo (an entry that is already logged). */
  scan?: boolean;
}

export default function ItemsBlock({ draft, items, onChange, scan }: Props) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(items.length <= FOLD_ABOVE);
  const stored = itemsOf(items);
  return (
    <section class="items-block" aria-label={t('items.title')}>
      <div class="items-head">
        <span class="lbl">{stored.length ? t('items.count', { count: stored.length }) : t('items.title')}</span>
        {items.length ? (
          <span class="items-acts">
            {!editing && items.length > FOLD_ABOVE ? (
              <button type="button" class="link" aria-expanded={open} onClick={() => setOpen(!open)}>
                {t(open ? 'items.hide' : 'items.show')}
              </button>
            ) : null}
            <button type="button" class="link" onClick={() => setEditing(!editing)}>
              {t(editing ? 'items.done' : 'items.edit')}
            </button>
          </span>
        ) : null}
      </div>
      {editing ? (
        <ItemsEditor items={items} onChange={onChange} />
      ) : open && stored.length ? (
        <ul class="items-list">
          {stored.map((i, n) => (
            <li key={n}>
              <span class="items-what">
                <span class="n">{i.product}</span>
                <span class="c">{[i.unit === 'pcs' && i.quantity !== 1 ? `× ${formatQuantity(i.quantity)}` : quantityLabel(i.quantity, i.unit), productKey(i.name) === productKey(i.product) ? '' : i.name].filter(Boolean).join(' · ')}</span>
              </span>
              <span class="mono">{i.amount_cents === null ? '–' : formatAmount(i.amount_cents)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {stored.length ? <Check draft={draft} items={stored} /> : null}
      {scan && !items.length ? (
        <div class="items-empty">
          {hasAiKey.value ? <ScanButton onItems={onChange} /> : null}
          <button
            type="button"
            class="pill"
            onClick={() => {
              onChange([emptyItem()]);
              setEditing(true);
            }}
          >
            {t('items.add')}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function Check({ draft, items }: { draft: Props['draft']; items: ReturnType<typeof itemsOf> }) {
  const amount = parseAmount(draft.amount);
  if (amount === null) return null;
  const owed = draft.split?.on ? (parseAmount(draft.split.owed) ?? 0) : 0;
  const c = checkItems(items, amount, owed);
  const text =
    c.state === 'unpriced'
      ? t('items.unpriced', { count: c.unpriced })
      : c.state === 'match'
        ? t('items.match')
        : t(c.gapCents > 0 ? 'items.less' : 'items.more', { sum: formatAmount(c.sumCents), gap: formatAmount(Math.abs(c.gapCents)) });
  return <p class={`items-check ${c.state}`}>{text}</p>;
}

function ScanButton({ onItems }: { onItems: (items: ItemDraft[]) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const read = async (photo: File) => {
    setBusy(true);
    setError(null);
    try {
      const items = await readReceiptItems(photo);
      if (items.length) onItems(items);
      else setError(t('items.noneFound'));
    } catch (err) {
      const code = err instanceof AiError ? err.code : 'unknown';
      setError(t(code === 'network' ? 'gemini.network' : code === 'quota' ? 'gemini.quota' : code === 'invalid_key' ? 'gemini.invalid_key' : 'gemini.unknown'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" class="pill items-scan" disabled={busy} onClick={() => file.current?.click()}>
        <IconCam />
        {t(busy ? 'items.reading' : 'items.scan')}
      </button>
      <input
        ref={file}
        type="file"
        accept="image/*"
        class="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const photo = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (photo) void read(photo);
        }}
      />
      {error ? (
        <p class="err line" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function UnitSelect({ value, onChange, label }: { value: ItemUnit; onChange: (u: ItemUnit) => void; label: string }) {
  return (
    <span class="sel">
      <select aria-label={label} value={value} onChange={(e) => onChange(e.currentTarget.value as ItemUnit)}>
        {ITEM_UNITS.map((u) => (
          <option key={u} value={u}>
            {t(`items.${u}`)}
          </option>
        ))}
      </select>
      <span class="mono caret" aria-hidden="true">
        ▾
      </span>
    </span>
  );
}

const HABITS: readonly Habit[] = ['monthly', 'sometimes', 'never'];

/** How often a product belongs on the grocery list. */
export function HabitSelect({ value, onChange }: { value: Habit | null; onChange: (h: Habit | null) => void }) {
  return (
    <span class="sel">
      <select aria-label={t('habit.label')} value={value ?? ''} onChange={(e) => onChange((e.currentTarget.value || null) as Habit | null)}>
        <option value="">{t('habit.auto')}</option>
        {HABITS.map((h) => (
          <option key={h} value={h}>
            {t(`habit.${h}`)}
          </option>
        ))}
      </select>
      <span class="mono caret" aria-hidden="true">
        ▾
      </span>
    </span>
  );
}

/** Products bought before, as suggestions for a text field. */
export function ProductOptions({ id }: { id: string }) {
  return (
    <datalist id={id}>
      {products.value.map((p) => (
        <option key={p.product} value={p.product} />
      ))}
    </datalist>
  );
}

export function ItemsEditor({ items, onChange }: { items: ItemDraft[]; onChange: (items: ItemDraft[]) => void }) {
  const list = useId();
  const set = (key: string, patch: Partial<ItemDraft>) => onChange(items.map((i) => (i.key === key ? { ...i, ...patch } : i)));
  return (
    <>
      <ProductOptions id={list} />
      <ul class="items-edit">
        {items.map((i) => (
          <li key={i.key}>
            <div class="ie-top">
              <input type="text" autocomplete="off" maxLength={60} list={list} aria-label={t('items.product')} placeholder={t('items.product')} value={i.product} onInput={(e) => set(i.key, { product: e.currentTarget.value })} />
              <button type="button" class="ibtn ghost xs" aria-label={t('items.removeNamed', { name: i.product || t('items.product') })} onClick={() => onChange(items.filter((x) => x.key !== i.key))}>
                <IconClose />
              </button>
            </div>
            <div class="ie-row">
              <input class={`mono${parseQuantity(i.quantity) === null ? ' bad' : ''}`} inputMode="decimal" autocomplete="off" aria-label={t('items.quantity')} value={i.quantity} onInput={(e) => set(i.key, { quantity: e.currentTarget.value })} />
              <UnitSelect label={t('items.unit')} value={i.unit} onChange={(unit) => set(i.key, { unit })} />
              {/* A discount is negative: the decimal keypad has no minus on iPhones. */}
              <input class="mono ie-price" inputMode={i.price.startsWith('-') ? 'text' : 'decimal'} autocomplete="off" aria-label={t('items.price')} placeholder="0.00" value={i.price} onInput={(e) => set(i.key, { price: e.currentTarget.value })} />
            </div>
            {i.name && productKey(i.name) !== productKey(i.product) ? <span class="c">{t('items.printed', { name: i.name })}</span> : null}
          </li>
        ))}
      </ul>
      <button type="button" class="link items-add" onClick={() => onChange([...items, emptyItem()])}>
        <IconPlus />
        {t('items.add')}
      </button>
    </>
  );
}
