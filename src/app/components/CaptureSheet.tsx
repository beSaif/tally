/**
 * The capture sheet (design A.2 + C.2, spec §3.5): result (single or
 * batch, with edit mode) | nothing parsed | error | no key (voice or a photo without a key).
 */
import { useEffect } from 'preact/hooks';
import { formatAmount, parseAmount } from '@shared/money';
import { t } from '../i18n';
import {
  cancelEditing,
  capture,
  closeCapture,
  editAll,
  editDraft,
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
import { formatDuration, todayLocal } from '../lib/format';
import { categories, currency, resolveModel } from '../lib/store';
import { navigate } from '../router';
import { cadenceName, ModeSwitch, RepeatMark } from './BillBits';
import { CompactFields, EntryFields, EntryReadout } from './EntryFields';
import { IconCam, IconClose, IconMic, IconOk } from './Icons';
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
        <img class="thumb" src={input.thumbUrl} alt={t('capture.photo')} />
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
        <EntryReadout draft={draft} today={todayLocal()} />
      )}
      {draft.repeat ? <ModeSwitch value={draft.mode} onChange={(mode) => updateDraft(draft.key, { mode })} /> : null}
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
        <button type="button" class="btn primary" onClick={() => void saveCapture()} disabled={state.saving}>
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
      <div class="btns">
        <button type="button" class="btn" onClick={typeInstead}>
          {t('capture.typeIt')}
        </button>
        <button type="button" class="btn primary" onClick={retryCapture}>
          {t('common.tryAgain')}
        </button>
      </div>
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
  return (
    <>
      <VoiceHead input={input} />
      {input && input.mode !== 'voice' ? <Source input={input} label /> : null}
      <p class="err big-err" role="alert">
        {errorText(code)}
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
      <div class="btns">
        <button type="button" class="btn" onClick={closeCapture}>
          {t('common.close')}
        </button>
        <button type="button" class="btn primary" onClick={retryCapture}>
          {t('common.tryAgain')}
        </button>
      </div>
    </>
  );
}
