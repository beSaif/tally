/**
 * The capture sheet (design A.2 + C.2, spec §3.5): result (single or
 * batch, with edit mode) | nothing parsed | error | no key (voice or a photo without a key).
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { allowanceWith } from '@shared/allowance';
import { formatAmount, formatBudget, parseAmount } from '@shared/money';
import { t } from '../i18n';
import { allowanceSource } from '../lib/allowance';
import { draftEntries, looksLikeFixedCost, wholeDown } from '../lib/allowance-view';
import { fixedNudgeAsked, markFixedNudgeAsked } from '../lib/fixed-nudge';
import {
  cancelEditing,
  cancelFixing,
  capture,
  closeCapture,
  discardCapture,
  editAll,
  editDraft,
  doneFixing,
  fixField,
  pickCategory,
  keepForLater,
  retryCapture,
  saveCapture,
  toggleDraft,
  typeInstead,
  updateDraft,
  type CaptureErrorCode,
  type CaptureInput,
  type CaptureState,
  type Draft,
  type DraftOrigin,
  type ResultState,
} from '../lib/capture';
import { noteWave } from '../lib/bars';
import { toggleSplit } from '../lib/shared-costs';
import { formatDuration, todayLocal } from '../lib/format';
import { categories, currency, resolveModel, settings } from '../lib/store';
import { navigate } from '../router';
import { cadenceName, ModeSwitch, RepeatMark } from './BillBits';
import { CompactFields, EntryFields, EntryReadout } from './EntryFields';
import { IconCam, IconClose, IconMic, IconOk } from './Icons';
import ItemsBlock from './ItemsBlock';
import Sheet from './Sheet';
import Wave from './Wave';

export default function CaptureSheet() {
  const s = capture.value;
  // Recording and the working step happen inline in the composer (as in chat); the sheet opens
  // once there is something to confirm.
  if (s.kind === 'idle' || s.kind === 'recording' || s.kind === 'thinking') return null;
  const focusKey = s.kind === 'result' ? `res-${s.editing.length > 0}` : s.kind;
  return (
    <Sheet label={t('capture.sheet')} onClose={closeCapture} focusKey={focusKey} class={`capture ${s.kind}`}>
      {s.kind === 'result' ? <Result state={s} /> : null}
      {s.kind === 'empty' ? <Empty input={s.input} transcript={s.transcript} reply={s.reply} /> : null}
      {s.kind === 'error' ? <Failure input={s.input} code={s.code} /> : null}
      {s.kind === 'nokey' ? <NoKey mode={s.mode} /> : null}
    </Sheet>
  );
}

function CloseButton() {
  return (
    <button type="button" class="ibtn ghost sm" aria-label={t('common.close')} onClick={closeCapture}>
      <IconClose />
    </button>
  );
}

/** What the person gave us: the typed text, the transcript, or the receipt thumbnail. */
function Source({ input, transcript, label, big }: { input: CaptureInput; transcript?: string; label?: boolean; big?: boolean }) {
  if (input.mode === 'photo') {
    return (
      <div class="source">
        {label ? <div class="lbl you">{t('capture.photo')}</div> : null}
        <PhotoThumb url={input.thumbUrl} />
      </div>
    );
  }
  if (input.mode === 'text') {
    return (
      <div class="source">
        {label ? <div class="lbl you">{input.payment ? t('capture.applePay') : t('capture.youWrote')}</div> : null}
        <p class={`quote ink${big ? ' big-quote' : ''}`}>{input.text}</p>
      </div>
    );
  }
  return transcript ? (
    <div class="source">
      <p class="quote ink">{t('capture.quote', { text: transcript })}</p>
    </div>
  ) : null;
}

/** The receipt's thumbnail: a tap shows the whole picture, to check what the AI read. */
function PhotoThumb({ url }: { url: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" class="thumb-btn" aria-label={t('capture.viewPhoto')} onClick={() => setOpen(true)}>
        <img class="thumb" src={url} alt="" />
      </button>
      {open ? <PhotoView url={url} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/** The receipt full size over everything; a tap anywhere, × or Escape goes back to the sheet. */
function PhotoView({ url, onClose }: { url: string; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    close.current?.focus({ preventScroll: true });
    // Caught on the way down, before the sheet's own keys: Escape closes only the picture, Tab stays on it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' && e.key !== 'Tab') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      opener?.focus({ preventScroll: true });
    };
  }, []);
  return createPortal(
    <div class="photo-view" role="dialog" aria-modal="true" aria-label={t('capture.photo')} onClick={onClose}>
      <img src={url} alt={t('capture.photo')} />
      <button type="button" ref={close} class="ibtn photo-close" aria-label={t('capture.closePhoto')} onClick={onClose}>
        <IconClose />
      </button>
    </div>,
    document.body,
  );
}

/** A finished voice note keeps the design's header + wave, with an honest label (no longer live). */
function VoiceHead({ input }: { input: CaptureInput | null }) {
  if (input?.mode !== 'voice') return null;
  return (
    <>
      <div class="sheet-head">
        <span class="lbl">{t('capture.voiceNote', { time: formatDuration(input.durationMs) })}</span>
        <CloseButton />
      </div>
      <div class="wave-wrap">
        <Wave values={noteWave(input.wave)} tone="frozen" />
      </div>
    </>
  );
}

/**
 * With a budget: what this week has left once the chosen drafts are logged, "After this: 36 left
 * this week", in the accent when it is (or goes) over. Nothing while the allowance cannot be worked
 * out, or when a draft is in another currency (it is converted only once saved).
 */
function AfterThis({ drafts, many }: { drafts: readonly Draft[]; many: boolean }) {
  const input = allowanceSource.value;
  if (!input) return null;
  const chosen = drafts.filter((d) => d.checked);
  if (chosen.length === 0) return null;
  const extra = draftEntries(
    chosen.map((d) => ({ amountCents: parseAmount(d.amount) ?? 0, currency: d.currency, categoryId: d.categoryId, occurredAt: d.occurredAt, repeat: d.repeat !== null, fixed: d.fixed === true })),
    currency.value,
  );
  if (!extra) return null;
  const after = allowanceWith(input, extra);
  if (!after) return null;
  const left = after.weekLeftCents;
  const over = left < 0;
  return (
    <div class={`after-row${over ? ' over' : ''}`}>
      <span class="lbl">{many ? t('capture.afterMany') : t('capture.afterOne')}</span>
      <span class="after-val">
        {over ? t('week.overBy', { amount: formatBudget(Math.ceil(-left / 100) * 100) }) : t('week.leftNow', { amount: formatBudget(wholeDown(left)) })}
      </span>
    </div>
  );
}

/**
 * Asked once (lib/fixed-nudge.ts): a large entry or rent may be a fixed cost. One tap counts it as
 * fixed, so it is shared by every week instead of landing on this one. Whether it is offered is
 * decided when the sheet opens, so the answer stays on screen after it is given.
 */
function nudgeApplies(draft: Draft): boolean {
  const budget = settings.value?.budget_cents ?? null;
  const byCategory = draft.categoryId !== null && categories.value.some((c) => c.id === draft.categoryId && c.fixed === true);
  if (draft.repeat || byCategory) return false;
  return looksLikeFixedCost({ amountCents: parseAmount(draft.amount) ?? 0, description: draft.description, note: draft.note }, budget);
}

function FixedNudge({ draft, onAnswer, onDecline }: { draft: Draft; onAnswer: () => void; onDecline: () => void }) {
  if (draft.fixed) {
    return (
      <div class="fixed-nudge done" role="status">
        <span class="fn-text">
          <span class="fn-check" aria-hidden="true">
            <IconOk />
          </span>
          {t('capture.fixedDone')}
        </span>
        <button type="button" class="link" onClick={() => updateDraft(draft.key, { fixed: false })}>
          {t('capture.fixedUndo')}
        </button>
      </div>
    );
  }
  return (
    <div class="fixed-nudge">
      <p class="fn-text">{t('capture.fixedAsk')}</p>
      <div class="fn-btns">
        <button
          type="button"
          class="btn sm primary"
          onClick={() => {
            updateDraft(draft.key, { fixed: true });
            onAnswer();
          }}
        >
          {t('capture.fixedYes')}
        </button>
        <button type="button" class="btn sm" onClick={onDecline}>
          {t('capture.fixedNo')}
        </button>
      </div>
    </div>
  );
}

function Result({ state }: { state: ResultState }) {
  return state.drafts.length === 1 ? <Single state={state} /> : <Batch state={state} />;
}

/** Who filled it in: the AI (with its live dot), the device at once, a repeat, or the person (no key). */
function OriginRow({ origin }: { origin: DraftOrigin }) {
  if (origin === 'ai') {
    return (
      <div class="parsed-row">
        <span class="lbl">{t('capture.parsed')}</span>
        <span class="pill">
          <span class="dot" />
          {t('capture.ai')}
        </span>
      </div>
    );
  }
  const label = origin === 'quick' ? 'capture.quick' : origin === 'repeat' ? 'capture.repeat' : 'capture.manual';
  return (
    <div class="parsed-row local">
      <span class="lbl">{t(label)}</span>
    </div>
  );
}

function Single({ state }: { state: ResultState }) {
  const draft = state.drafts[0] as Draft;
  const editing = state.editing.length > 0;
  const manual = state.origin === 'manual';
  const askAmount = manual && !draft.amount;
  const [offered, setOffered] = useState(() => !fixedNudgeAsked.value);
  // Once counted as fixed it stays in view (with its Undo), even if an edit no longer looks like rent.
  const nudging = offered && (draft.fixed === true || nudgeApplies(draft));
  // The form nobody filled in starts on its amount: after the sheet has taken focus itself.
  useEffect(() => {
    if (!askAmount) return;
    const id = requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.capture .amount-input')?.focus());
    return () => cancelAnimationFrame(id);
  }, [askAmount]);
  return (
    <>
      <VoiceHead input={state.input} />
      {state.origin === 'repeat' ? null : <Source input={state.input} transcript={state.transcript} label />}
      <OriginRow origin={state.origin} />
      {editing ? (
        <EntryFields draft={draft} onChange={(p) => updateDraft(draft.key, p)} />
      ) : (
        <EntryReadout
          draft={draft}
          today={todayLocal()}
          fix={{
            open: state.fixing?.field ?? null,
            onOpen: fixField,
            onChange: (p) => updateDraft(draft.key, p),
            onPick: (id) => pickCategory(draft.key, id),
            onDone: doneFixing,
            onCancel: cancelFixing,
          }}
          onSplit={(on) => {
            updateDraft(draft.key, toggleSplit(draft.amount, draft.split, on));
            // Who owes it, and how much, are set in the fields.
            if (on) editDraft(draft.key);
          }}
        />
      )}
      {!draft.repeat && draft.items.length > 0 ? <ItemsBlock draft={draft} items={draft.items} onChange={(items) => updateDraft(draft.key, { items })} /> : null}
      {draft.repeat ? <ModeSwitch value={draft.mode} onChange={(mode) => updateDraft(draft.key, { mode })} /> : null}
      {nudging ? (
        <FixedNudge
          draft={draft}
          onAnswer={markFixedNudgeAsked}
          onDecline={() => {
            markFixedNudgeAsked();
            setOffered(false);
          }}
        />
      ) : null}
      <AfterThis drafts={state.drafts} many={false} />
      {manual ? (
        <a
          class="link manual-key"
          href="/settings/ai"
          onClick={(e) => {
            e.preventDefault();
            closeCapture();
            navigate('/settings/ai');
          }}
        >
          {t('capture.manualKey')}
        </a>
      ) : null}
      {state.error ? (
        <p class="err line" role="alert">
          {t(state.error)}
        </p>
      ) : null}
      <div class="btns">
        {editing ? (
          // A form nobody filled in has nothing to go back to: Cancel closes it.
          <button type="button" class="btn" onClick={manual ? closeCapture : cancelEditing} disabled={state.saving}>
            {t('common.cancel')}
          </button>
        ) : (
          <button type="button" class="btn" onClick={editAll}>
            {t('common.edit')}
          </button>
        )}
        <button
          type="button"
          class="btn primary"
          onClick={() => {
            // Saved while the question showed: it counts as asked.
            if (nudging) markFixedNudgeAsked();
            void saveCapture();
          }}
          disabled={state.saving}
        >
          {state.saving ? '…' : draft.repeat ? t('bills.saveBill') : t('common.save')}
        </button>
      </div>
    </>
  );
}

function Batch({ state }: { state: ResultState }) {
  const chosen = state.drafts.filter((d) => d.checked);
  // Nothing is converted before saving, so each currency gets its own total, the person's first.
  const totals = new Map<string, number>();
  for (const d of chosen) totals.set(d.currency, (totals.get(d.currency) ?? 0) + (parseAmount(d.amount) ?? 0));
  const shown = [...totals].sort(([x], [y]) => Number(y === currency.value) - Number(x === currency.value));
  if (shown.length === 0) shown.push([currency.value, 0]);
  // One row opened by a tap still offers "Edit" (all rows); Cancel appears once all are open.
  const allEditing = state.editing.length === state.drafts.length;
  return (
    <>
      <VoiceHead input={state.input} />
      <Source input={state.input} transcript={state.transcript} label big />
      <div class="parsed-row found">
        <span class="lbl">{t('capture.found', { count: state.drafts.length })}</span>
        <span class="pill">
          <span class="dot" />
          {t('capture.ai')}
        </span>
      </div>
      <ul class="feed">
        {state.drafts.map((d) => (
          <BatchRow key={d.key} draft={d} editing={state.editing.includes(d.key)} />
        ))}
      </ul>
      <div class="total-row">
        <span class="lbl">{t('capture.total')}</span>
        <span class="mono total">
          {shown.map(([cur, cents]) => `${formatAmount(cents)} ${cur}`).join(' + ')}
        </span>
      </div>
      <AfterThis drafts={state.drafts} many />
      {state.error ? (
        <p class="err line" role="alert">
          {t(state.error)}
        </p>
      ) : null}
      <div class="btns">
        {allEditing ? (
          <button type="button" class="btn" onClick={cancelEditing} disabled={state.saving}>
            {t('common.cancel')}
          </button>
        ) : (
          <button type="button" class="btn" onClick={editAll}>
            {t('common.edit')}
          </button>
        )}
        <button type="button" class="btn primary" onClick={() => void saveCapture()} disabled={state.saving || chosen.length === 0}>
          {state.saving ? '…' : t('capture.log', { count: chosen.length })}
        </button>
      </div>
    </>
  );
}

function BatchRow({ draft, editing }: { draft: Draft; editing: boolean }) {
  const cents = parseAmount(draft.amount) ?? 0;
  const category = (draft.categoryId && categories.value.find((c) => c.id === draft.categoryId)?.name) || t('common.other');
  const check = (
    <button
      type="button"
      class={`check${draft.checked ? '' : ' off'}`}
      role="checkbox"
      aria-checked={draft.checked}
      aria-label={t('capture.include', { name: draft.description })}
      onClick={() => toggleDraft(draft.key)}
    >
      {draft.checked ? <IconOk /> : null}
    </button>
  );
  if (editing) {
    return (
      <li class={`feed-edit${draft.checked ? '' : ' off'}`}>
        {check}
        <CompactFields draft={draft} onChange={(p) => updateDraft(draft.key, p)} />
      </li>
    );
  }
  return (
    <li class={draft.checked ? '' : 'off'}>
      {check}
      <button type="button" class="feed-main" aria-label={t('capture.editRow', { name: draft.description })} onClick={() => editDraft(draft.key)}>
        <span class="a">{formatAmount(cents)}</span>
        <span>
          <span class="n">{draft.description}</span>
          <span class="c">
            {draft.repeat ? (
              <>
                <RepeatMark />
                {cadenceName(draft.repeat)} ·{' '}
              </>
            ) : null}
            {category}
            {draft.currency !== currency.value ? ` · ${draft.currency}` : ''}
            {draft.split.on && draft.split.name.trim() ? ` · ${t('split.entryRow', { name: draft.split.name.trim(), amount: draft.split.owed })}` : ''}
            {draft.items.length && !draft.repeat ? ` · ${t('items.count', { count: draft.items.length })}` : ''}
            {draft.note ? ` · ${draft.note}` : ''}
          </span>
        </span>
      </button>
    </li>
  );
}

function Empty({ input, transcript, reply }: { input: CaptureInput; transcript: string; reply: string | null }) {
  return (
    <>
      <VoiceHead input={input} />
      <Source input={input} transcript={transcript} label />
      <p class="reply">{reply || t('capture.noReply')}</p>
      {input.mode === 'text' ? (
        // Sending the same words again would find nothing again: hand them back to be added to.
        <div class="btns">
          <button type="button" class="btn" onClick={closeCapture}>
            {t('common.close')}
          </button>
          <button type="button" class="btn primary" onClick={typeInstead}>
            {t('capture.editText')}
          </button>
        </div>
      ) : (
        <div class="btns">
          <button type="button" class="btn" onClick={typeInstead}>
            {t('capture.typeIt')}
          </button>
          <button type="button" class="btn primary" onClick={retryCapture}>
            {t('common.tryAgain')}
          </button>
        </div>
      )}
    </>
  );
}

function errorText(code: CaptureErrorCode): string {
  switch (code) {
    case 'mic':
      return t('capture.micError');
    case 'micDenied':
      return t('capture.micDenied');
    case 'tooShort':
      return t('capture.tooShort');
    case 'invalid_key':
      return t('gemini.invalid_key');
    case 'quota':
      return t('gemini.quota');
    case 'network':
      return t('gemini.network');
    case 'bad_response':
      return t('gemini.bad_response');
    case 'audio_unsupported':
      return t('gemini.audio_unsupported');
    case 'model_not_found':
      return t('gemini.model_not_found', { model: resolveModel('fast')?.model ?? '' });
    default:
      return t('gemini.unknown');
  }
}

/** Voice or a photo without a key: what a free key adds, and typing as the way on (no error). */
function NoKey({ mode }: { mode: 'voice' | 'photo' }) {
  return (
    <>
      <div class="nokey-head">
        <span class="nokey-mark" aria-hidden="true">
          {mode === 'voice' ? <IconMic /> : <IconCam />}
        </span>
        <CloseButton />
      </div>
      <h2 class="nokey-title">{t('nokey.title')}</h2>
      <p class="nokey-body">{t('nokey.body')}</p>
      <div class="btns">
        <button type="button" class="btn" onClick={typeInstead}>
          {t('nokey.type')}
        </button>
        <button
          type="button"
          class="btn primary"
          onClick={() => {
            closeCapture();
            navigate('/settings/ai');
          }}
        >
          {t('nokey.add')}
        </button>
      </div>
    </>
  );
}

function Failure({ input, code }: { input: CaptureInput | null; code: CaptureErrorCode }) {
  const toSettings = code === 'invalid_key' || code === 'model_not_found';
  // No connection: what was captured can wait on this device instead of being lost.
  const keep = code === 'network' && input !== null;
  // Closing lets go of a voice note, a photo, or something kept earlier; typed text goes back to the composer.
  const discards = input !== null && (input.mode !== 'text' || Boolean(input.keptId));
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  return (
    <>
      <VoiceHead input={input} />
      {input && input.mode !== 'voice' ? <Source input={input} label /> : null}
      <p class={`err big-err${keep ? ' keep-err' : ''}`} role="alert">
        {keep ? t(offline ? 'capture.offlineKeep' : 'capture.networkKeep') : errorText(code)}
      </p>
      {toSettings ? (
        <a
          class="link err-link"
          href="/settings/ai"
          onClick={(e) => {
            e.preventDefault();
            closeCapture();
            navigate('/settings/ai');
          }}
        >
          {t('gemini.openSettings')}
        </a>
      ) : null}
      {keep ? (
        <button type="button" class="link err-link" onClick={retryCapture}>
          {t('common.tryAgain')}
        </button>
      ) : null}
      <div class="btns">
        <button type="button" class="btn" onClick={discards ? discardCapture : closeCapture}>
          {discards ? t('capture.discard') : t('common.close')}
        </button>
        {keep ? (
          <button type="button" class="btn primary" onClick={() => void keepForLater()}>
            {t('capture.keep')}
          </button>
        ) : (
          <button type="button" class="btn primary" onClick={retryCapture}>
            {t('common.tryAgain')}
          </button>
        )}
      </div>
    </>
  );
}
