/**
 * The entry fields of the confirm and edit sheets (design A.2 `.kv`): read-only (each row a tap
 * away from fixing just that value), full edit mode, and the compact edit row used inside the
 * batch list (C.2).
 */
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { BillMode, Cadence } from '@shared/api';
import { formatAmount, parseAmount } from '@shared/money';
import { nameKey } from '@shared/split';
import { lang, t } from '../i18n';
import type { FixField } from '../lib/capture';
import { cadenceLabel, dayOf, todayLocal, weekdayDayMonthYear, whenLabel } from '../lib/format';
import { halfSplit, owedSplit, recentNames, toggleSplit, type SplitDraft } from '../lib/shared-costs';
import type { ItemDraft } from '../lib/items';
import { categories } from '../lib/store';
import { CadenceChips, RepeatMark } from './BillBits';
import { Toggle } from './Controls';
import CurrencyChip from './CurrencyChip';
import { IconChevronRight } from './Icons';

export interface EntryDraft {
  amount: string;
  description: string;
  categoryId: string | null;
  occurredAt: string;
  note: string;
  currency: string;
  /** Capture drafts only: the beat of a bill (null: a one-off expense). */
  repeat?: Cadence | null;
  mode?: BillMode;
  /** Edit sheet only: kept out of weekly spending as a fixed cost (undefined: not offered, as for a bill's payment). */
  fixed?: boolean;
  /** Shared with someone who owes the rest (undefined: not offered). `amount` is the person's share. */
  split?: SplitDraft;
  /** What the receipt lists (ItemsBlock). */
  items?: ItemDraft[];
}

export type DraftPatch = Partial<EntryDraft>;

function categoryName(id: string | null): string {
  return (id && categories.value.find((c) => c.id === id)?.name) || t('common.other');
}

/** Tap-to-fix on the readout: one row opens at a time, and only that value. */
export interface ReadoutFix {
  open: FixField | null;
  onOpen: (field: FixField) => void;
  onChange: (p: DraftPatch) => void;
  /** A category chip: the fix is made, the row closes. */
  onPick: (categoryId: string | null) => void;
  /** Enter, or leaving the field: keep what was typed. */
  onDone: () => void;
  /** Escape: the value from before the row opened comes back. */
  onCancel: () => void;
}

const FIX_LABEL = { amount: 'capture.fixAmount', description: 'capture.fixWhat', category: 'capture.fixCategory', when: 'capture.fixWhen' } as const;

export function EntryReadout({ draft, today, fix, onSplit }: { draft: EntryDraft; today: string; fix?: ReadoutFix; onSplit?: (on: boolean) => void }) {
  const cents = parseAmount(draft.amount) ?? 0;
  const id = useId();
  const buttons = useRef<Partial<Record<FixField, HTMLButtonElement | null>>>({});
  const lastOpen = useRef<FixField | null>(null);
  const open = fix?.open ?? null;
  // A row closed from the keyboard hands focus back to its own button, not to the page.
  useEffect(() => {
    const was = lastOpen.current;
    lastOpen.current = open;
    if (!was || open) return;
    const active = document.activeElement;
    if (!active || active === document.body || !active.isConnected) buttons.current[was]?.focus({ preventScroll: true });
  }, [open]);

  const future = dayOf(draft.occurredAt) > today;
  const whenTitle = draft.repeat ? (future ? t('bills.firstDue') : t('bills.paid')) : t('capture.when');
  const whenText = draft.repeat && future ? weekdayDayMonthYear(dayOf(draft.occurredAt), today, lang.value) : whenLabel(draft.occurredAt, today, lang.value);
  const amountBad = parseAmount(draft.amount) === null;

  const keys = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      // The sheet would close on it: here it only takes back this one value.
      e.preventDefault();
      e.stopPropagation();
      fix?.onCancel();
    } else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      fix?.onDone();
    }
  };
  // Leaving the field closes it, except towards the sheet's own buttons: Save must not move under the finger.
  const blur = (e: FocusEvent) => {
    const to = e.relatedTarget instanceof Element ? e.relatedTarget : null;
    if (to?.closest('.btns')) return;
    fix?.onDone();
  };

  /** One row: label and value; with `fix`, the value is a button, or the field itself while open. */
  const row = (field: FixField, label: string, value: ComponentChildren, valueText: string, valueClass: string, editor: (inputId: string) => ComponentChildren) => {
    if (!fix) {
      return (
        <>
          <div>{label}</div>
          <div class={valueClass}>{value}</div>
        </>
      );
    }
    const inputId = `${id}-${field}`;
    if (fix.open === field) {
      return (
        <>
          {field === 'category' ? (
            <div id={inputId} class="kv-k" onClick={fix.onDone}>
              {label}
            </div>
          ) : (
            <label for={inputId} class="kv-k">
              {label}
            </label>
          )}
          <div class="kv-open">{editor(inputId)}</div>
        </>
      );
    }
    return (
      <>
        <div class="kv-k" onClick={() => fix.onOpen(field)}>
          {label}
        </div>
        <div class="kv-v">
          <button type="button" class="kv-fix" ref={(el) => {
            buttons.current[field] = el;
          }} aria-label={`${t(FIX_LABEL[field])}: ${valueText}`} onClick={() => fix.onOpen(field)}>
            <span class={valueClass}>{value}</span>
            <span class="kv-go" aria-hidden="true">
              <IconChevronRight />
            </span>
          </button>
        </div>
      </>
    );
  };

  return (
    <div class={`kv${fix ? ' fixable' : ''}`}>
      {row(
        'amount',
        t('capture.amount'),
        <>
          {formatAmount(cents)} <span class="cur">{draft.currency}</span>
        </>,
        `${formatAmount(cents)} ${draft.currency}`,
        'amount',
        (inputId) => (
          <div class="row amount-edit">
            <FocusOnMount>
              <input
                id={inputId}
                class={`mono amount-input${amountBad ? ' bad' : ''}`}
                inputMode="decimal"
                enterKeyHint="done"
                autocomplete="off"
                value={draft.amount}
                aria-invalid={amountBad}
                style={{ width: `calc(${Math.max(4, draft.amount.length)}ch + 2px)` }}
                onInput={(e) => fix?.onChange({ amount: e.currentTarget.value })}
                onKeyDown={keys}
                onBlur={blur}
              />
            </FocusOnMount>
            <span class="cur">{draft.currency}</span>
          </div>
        ),
      )}
      {row('description', t('capture.what'), draft.description, draft.description, '', (inputId) => (
        <FocusOnMount>
          <input
            id={inputId}
            type="text"
            autocomplete="off"
            enterKeyHint="done"
            maxLength={200}
            value={draft.description}
            onInput={(e) => fix?.onChange({ description: e.currentTarget.value })}
            onKeyDown={keys}
            onBlur={blur}
          />
        </FocusOnMount>
      ))}
      {row('category', t('capture.category'), categoryName(draft.categoryId), categoryName(draft.categoryId), '', (labelId) => (
        <FocusOnMount selector='[aria-checked="true"]'>
          <div class="chips" role="radiogroup" aria-labelledby={labelId} onKeyDown={keys}>
            {categories.value.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={draft.categoryId === c.id} class={`pill${draft.categoryId === c.id ? ' on' : ''}`} onClick={() => fix?.onPick(c.id)}>
                {c.name}
              </button>
            ))}
            <button type="button" role="radio" aria-checked={draft.categoryId === null} class={`pill${draft.categoryId === null ? ' on' : ''}`} onClick={() => fix?.onPick(null)}>
              {t('common.other')}
            </button>
          </div>
        </FocusOnMount>
      ))}
      {draft.repeat ? (
        <>
          <div class="kv-hl">{t('bills.repeats')}</div>
          <div class="kv-hl repeat-val">
            <RepeatMark />
            {cadenceLabel(draft.repeat, dayOf(draft.occurredAt), lang.value)}
          </div>
        </>
      ) : null}
      {row('when', whenTitle, whenText, whenText, 'mono when', (inputId) => (
        <FocusOnMount picker>
          <input
            id={inputId}
            class="mono"
            type="datetime-local"
            value={draft.occurredAt}
            onInput={(e) => fix?.onChange({ occurredAt: e.currentTarget.value.slice(0, 16) })}
            onKeyDown={keys}
            onBlur={blur}
          />
        </FocusOnMount>
      ))}
      {draft.note ? (
        <>
          <div>{t('capture.note')}</div>
          <div class="mute">{draft.note}</div>
        </>
      ) : null}
      {draft.split && !draft.repeat && (draft.split.on || onSplit) ? (
        <>
          <div>{t('split.label')}</div>
          <div class="split-read">
            {draft.split.on ? <SplitLine amount={draft.amount} split={draft.split} /> : null}
            {onSplit ? <Toggle checked={draft.split.on} label={t('split.label')} onChange={onSplit} /> : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

/**
 * Focuses the field a tap just opened (in a chip row, the chip that is on). A date also opens its
 * picker where the browser allows it, so fixing the day stays two taps.
 */
function FocusOnMount({ children, selector, picker }: { children: ComponentChildren; selector?: string; picker?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(selector ?? 'input');
    if (!el) return;
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest' });
    if (picker && el instanceof HTMLInputElement) {
      try {
        el.showPicker?.();
      } catch {
        /* no fresh tap to open it with, or not supported: the focused field is enough */
      }
    }
  }, []);
  return (
    <div ref={ref} class="focus-wrap">
      {children}
    </div>
  );
}

/** "You 46.00 · Marc owes 46.00": the two shares. */
export function SplitLine({ amount, split }: { amount: string; split: SplitDraft }) {
  const mine = formatAmount(parseAmount(amount) ?? 0);
  const owed = formatAmount(parseAmount(split.owed) ?? 0);
  const name = split.name.trim();
  const text = split.settled && name ? t('split.lineSettled', { mine, name, owed }) : name ? t('split.line', { mine, name, owed }) : t('split.lineNobody', { mine, owed });
  // Each share wraps as a unit, so an amount never ends up alone on the next line.
  const [you, ...rest] = text.split(' · ');
  return (
    <span class="split-line">
      <span>{rest.length ? `${you} ·` : you}</span> {rest.length ? <span>{rest.join(' · ')}</span> : null}
    </span>
  );
}

export function EntryFields({ draft, onChange, autoFocus }: { draft: EntryDraft; onChange: (p: DraftPatch) => void; autoFocus?: boolean }) {
  const id = useId();
  const amountBad = parseAmount(draft.amount) === null;
  // Most captures are one-offs: "Repeats" waits behind a small link unless the AI heard a beat.
  const [repeatOpen, setRepeatOpen] = useState(Boolean(draft.repeat));
  const offerRepeat = draft.repeat !== undefined;
  const showRepeat = offerRepeat && (repeatOpen || Boolean(draft.repeat));
  return (
    <>
    <div class="kv edit">
      <label for={`${id}-a`}>{t('capture.amount')}</label>
      <div class="row amount-edit">
        <input
          id={`${id}-a`}
          class={`mono amount-input${amountBad ? ' bad' : ''}`}
          inputMode="decimal"
          autocomplete="off"
          value={draft.amount}
          autoFocus={autoFocus}
          aria-invalid={amountBad}
          // Sized to the text (mono digits are 1ch each) so the currency sits right after it, as in the readout.
          style={{ width: `calc(${Math.max(4, draft.amount.length)}ch + 2px)` }}
          onInput={(e) => onChange({ amount: e.currentTarget.value })}
        />
        <CurrencyChip value={draft.currency} onChange={(currency) => onChange({ currency })} />
      </div>
      <label for={`${id}-w`}>{t('capture.what')}</label>
      <div>
        <input id={`${id}-w`} type="text" autocomplete="off" maxLength={200} value={draft.description} onInput={(e) => onChange({ description: e.currentTarget.value })} />
      </div>
      <div id={`${id}-c`}>{t('capture.category')}</div>
      <div>
        <div class="chips" role="radiogroup" aria-labelledby={`${id}-c`}>
          {categories.value.map((c) => (
            <button key={c.id} type="button" role="radio" aria-checked={draft.categoryId === c.id} class={`pill${draft.categoryId === c.id ? ' on' : ''}`} onClick={() => onChange({ categoryId: c.id })}>
              {c.name}
            </button>
          ))}
          <button type="button" role="radio" aria-checked={draft.categoryId === null} class={`pill${draft.categoryId === null ? ' on' : ''}`} onClick={() => onChange({ categoryId: null })}>
            {t('common.other')}
          </button>
        </div>
      </div>
      {showRepeat ? (
        <>
          <div id={`${id}-r`}>{t('bills.repeats')}</div>
          <div>
            <CadenceChips
              value={draft.repeat ?? null}
              once
              labelledBy={`${id}-r`}
              // A bill is never split: its amount goes back to the whole cost, not the half kept above.
              onChange={(repeat) => onChange(repeat && draft.split?.on ? { repeat, ...toggleSplit(draft.amount, draft.split, false) } : { repeat })}
            />
          </div>
        </>
      ) : null}
      <label for={`${id}-t`}>{draft.repeat ? (dayOf(draft.occurredAt) > todayLocal() ? t('bills.firstDue') : t('bills.paid')) : t('capture.when')}</label>
      <div>
        <input id={`${id}-t`} class="mono" type="datetime-local" value={draft.occurredAt} onInput={(e) => onChange({ occurredAt: e.currentTarget.value.slice(0, 16) })} />
      </div>
      <label for={`${id}-n`}>{t('capture.note')}</label>
      <div>
        <input id={`${id}-n`} type="text" autocomplete="off" maxLength={500} placeholder={t('capture.optional')} value={draft.note} onInput={(e) => onChange({ note: e.currentTarget.value })} />
      </div>
      {draft.split && !draft.repeat ? <SplitField draft={draft} split={draft.split} onChange={onChange} /> : null}
      {draft.fixed !== undefined ? <FixedField draft={draft} onChange={onChange} /> : null}
    </div>
    {offerRepeat && !showRepeat ? (
      <button type="button" class="link repeats-link" onClick={() => setRepeatOpen(true)}>
        {t('bills.repeatsLink')}
      </button>
    ) : null}
    </>
  );
}

/**
 * The Split control: who owes the person (recent names as chips) and how much, half each or an
 * amount typed. The amount above stays the person's own share; the line under it adds up both.
 */
function SplitField({ draft, split, onChange }: { draft: EntryDraft; split: SplitDraft; onChange: (p: DraftPatch) => void }) {
  const id = useId();
  // The other people shared with lately; the one already named needs no chip.
  const names = recentNames().filter((n) => nameKey(n) !== nameKey(split.name));
  const owedBad = split.mode === 'custom' && (parseAmount(split.owed) ?? 0) <= 0;
  return (
    <>
      <div id={`${id}-s`}>{t('split.label')}</div>
      <div class="split-field">
        <div class="split-top">
          <Toggle checked={split.on} label={t('split.label')} onChange={(on) => onChange(toggleSplit(draft.amount, split, on))} />
          {split.on ? <SplitLine amount={draft.amount} split={split} /> : <span class="note">{t('split.hint')}</span>}
        </div>
        {split.on ? (
          <>
            <input
              class="split-name"
              type="text"
              autocomplete="off"
              maxLength={40}
              aria-label={t('split.who')}
              placeholder={t('split.who')}
              value={split.name}
              onInput={(e) => onChange({ split: { ...split, name: e.currentTarget.value } })}
            />
            {names.length > 0 ? (
              <div class="chips split-names">
                {names.map((n) => (
                  <button key={n} type="button" class="pill" onClick={() => onChange({ split: { ...split, name: n } })}>
                    {n}
                  </button>
                ))}
              </div>
            ) : null}
            <div class="chips" role="radiogroup" aria-labelledby={`${id}-s`}>
              <button type="button" role="radio" aria-checked={split.mode === 'half'} class={`pill${split.mode === 'half' ? ' on' : ''}`} onClick={() => onChange(halfSplit(draft.amount, split))}>
                ½ · {t('split.half')}
              </button>
              <button type="button" role="radio" aria-checked={split.mode === 'custom'} class={`pill${split.mode === 'custom' ? ' on' : ''}`} onClick={() => onChange({ split: { ...split, mode: 'custom' } })}>
                {t('split.custom')}
              </button>
            </div>
            {split.mode === 'custom' ? (
              <label class="split-owed">
                <span>{split.name.trim() ? t('split.owes', { name: split.name.trim() }) : t('split.someone')}</span>
                <input
                  class={`mono${owedBad ? ' bad' : ''}`}
                  inputMode="decimal"
                  autocomplete="off"
                  aria-invalid={owedBad}
                  value={split.owed}
                  style={{ width: `calc(${Math.max(4, split.owed.length)}ch + 2px)` }}
                  onInput={(e) => onChange(owedSplit(draft.amount, split, e.currentTarget.value))}
                />
                <span class="cur">{draft.currency}</span>
              </label>
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}

/**
 * The fixed-cost switch of one entry: a premium or a deposit paid in one go is set aside from the
 * month's budget up front, so it lowers every week's share a little instead of sinking the week it
 * was paid in. In a category that is a fixed cost it is on, and says why.
 */
function FixedField({ draft, onChange }: { draft: EntryDraft; onChange: (p: DraftPatch) => void }) {
  const byCategory = draft.categoryId !== null && categories.value.some((c) => c.id === draft.categoryId && c.fixed === true);
  return (
    <>
      <div>{t('entry.fixed')}</div>
      <div class="fixed-field">
        <Toggle checked={byCategory || draft.fixed === true} disabled={byCategory} label={t('entry.fixed')} onChange={(fixed) => onChange({ fixed })} />
        <span class="note">{byCategory ? t('entry.fixedByCategory') : t('entry.fixedHint')}</span>
      </div>
    </>
  );
}

/** One batch row in edit mode: amount + what, category + when, note. */
export function CompactFields({ draft, onChange }: { draft: EntryDraft; onChange: (p: DraftPatch) => void }) {
  const amountBad = parseAmount(draft.amount) === null;
  return (
    <div class="cfields">
      <div class="cf-row">
        <input
          class={`mono cf-amount${amountBad ? ' bad' : ''}`}
          inputMode="decimal"
          autocomplete="off"
          aria-label={t('capture.amount')}
          aria-invalid={amountBad}
          value={draft.amount}
          onInput={(e) => onChange({ amount: e.currentTarget.value })}
        />
        <input class="cf-what" type="text" autocomplete="off" maxLength={200} aria-label={t('capture.what')} value={draft.description} onInput={(e) => onChange({ description: e.currentTarget.value })} />
      </div>
      <div class="cf-row">
        <span class="sel cf-cat">
          <select aria-label={t('capture.category')} value={draft.categoryId ?? ''} onChange={(e) => onChange({ categoryId: e.currentTarget.value || null })}>
            {categories.value.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
            <option value="">{t('common.other')}</option>
          </select>
          <span class="mono caret" aria-hidden="true">
            ▾
          </span>
        </span>
        <input class="cf-when" type="datetime-local" aria-label={t('capture.when')} value={draft.occurredAt} onInput={(e) => onChange({ occurredAt: e.currentTarget.value.slice(0, 16) })} />
      </div>
      <input class="cf-note" type="text" autocomplete="off" maxLength={500} aria-label={t('capture.note')} placeholder={`${t('capture.note')} · ${t('capture.optional')}`} value={draft.note} onInput={(e) => onChange({ note: e.currentTarget.value })} />
    </div>
  );
}
