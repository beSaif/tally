/**
 * The entry fields of the confirm and edit sheets (design A.2 `.kv`): read-only, full edit mode,
 * and the compact edit row used inside the batch list (C.2).
 */
import { useId } from 'preact/hooks';
import type { BillMode, Cadence } from '@shared/api';
import { formatAmount, parseAmount } from '@shared/money';
import { nameKey } from '@shared/split';
import { lang, t } from '../i18n';
import { cadenceLabel, dayOf, todayLocal, weekdayDayMonth, whenLabel } from '../lib/format';
import { halfSplit, owedSplit, recentNames, toggleSplit, type SplitDraft } from '../lib/shared-costs';
import { categories } from '../lib/store';
import { CadenceChips, RepeatMark } from './BillBits';
import { Toggle } from './Controls';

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
}

export type DraftPatch = Partial<EntryDraft>;

function categoryName(id: string | null): string {
  return (id && categories.value.find((c) => c.id === id)?.name) || t('common.other');
}

export function EntryReadout({ draft, today, onSplit }: { draft: EntryDraft; today: string; onSplit?: (on: boolean) => void }) {
  const cents = parseAmount(draft.amount) ?? 0;
  return (
    <div class="kv">
      <div>{t('capture.amount')}</div>
      <div class="amount">
        {formatAmount(cents)} <span class="cur">{draft.currency}</span>
      </div>
      <div>{t('capture.what')}</div>
      <div>{draft.description}</div>
      <div>{t('capture.category')}</div>
      <div>{categoryName(draft.categoryId)}</div>
      {draft.repeat ? (
        <>
          <div class="kv-hl">{t('bills.repeats')}</div>
          <div class="kv-hl repeat-val">
            <RepeatMark />
            {cadenceLabel(draft.repeat, dayOf(draft.occurredAt), lang.value)}
          </div>
          <div>{dayOf(draft.occurredAt) > today ? t('bills.firstDue') : t('bills.paid')}</div>
          <div class="mono when">{dayOf(draft.occurredAt) > today ? weekdayDayMonth(dayOf(draft.occurredAt), lang.value) : whenLabel(draft.occurredAt, today, lang.value)}</div>
        </>
      ) : (
        <>
          <div>{t('capture.when')}</div>
          <div class="mono when">{whenLabel(draft.occurredAt, today, lang.value)}</div>
        </>
      )}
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
  return (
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
        <span class="cur">{draft.currency}</span>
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
      {draft.repeat !== undefined ? (
        <>
          <div id={`${id}-r`}>{t('bills.repeats')}</div>
          <div>
            <CadenceChips
              value={draft.repeat}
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
