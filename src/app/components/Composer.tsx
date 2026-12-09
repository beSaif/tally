/**
 * The bottom input bar (spec §3.4, round 02's pill): + for a receipt (camera or library), text
 * (Enter sends), and a mic. Pressing the mic starts listening, and the bar itself turns into a
 * recording strip (as in chat): × drops the note, ■ stops and sends it. Letting go does nothing.
 * While a note, text or photo is worked on, the strip says so (× cancels); the sheet opens with
 * the result.
 */
import { useEffect, useRef } from 'preact/hooks';
import { t } from '../i18n';
import {
  capture,
  closeCapture,
  composerFocusRequest,
  composerText,
  elapsedMs,
  finishRecording,
  photoPickRequest,
  startRecording,
  submitPhoto,
  submitText,
} from '../lib/capture';
import { formatDuration } from '../lib/format';
import { IconClose, IconMic, IconPlus, IconSend, IconStop } from './Icons';

/** `placeholder` overrides the usual hint (the bills calendar names the picked day). */
export default function Composer({ placeholder }: { placeholder?: string } = {}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const text = composerText.value;
  const state = capture.value;
  const busy = state.kind !== 'idle';

  // Only requests made while this composer is mounted count: a stale one (an earlier `n` on another
  // screen) must not steal focus from a screen that just opened.
  const seenFocus = useRef(composerFocusRequest.value);
  useEffect(() => {
    if (composerFocusRequest.value === seenFocus.current) return;
    seenFocus.current = composerFocusRequest.value;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [composerFocusRequest.value]);

  useEffect(() => {
    if (photoPickRequest.value > 0) fileRef.current?.click();
  }, [photoPickRequest.value]);

  const send = () => {
    if (composerText.value.trim()) submitText(composerText.value);
  };

  const toggleMic = () => {
    const s = capture.value;
    if (s.kind === 'recording') void finishRecording(true); // "tap the mic again"
    else if (s.kind === 'idle') void startRecording();
  };

  // Starts on the press itself (no wait for the release, which does nothing): the sheet with
  // Cancel / Stop & send opens at once. Inside this gesture the microphone may be asked for.
  const onMicDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    toggleMic();
  };

  // Keyboard activation (Enter/Space) has no pointer; a pointer's own click was handled on pointerdown.
  const onMicClick = (e: MouseEvent) => {
    if (e.detail === 0) toggleMic();
  };

  const hasText = text.trim().length > 0;

  if (state.kind === 'thinking') {
    const input = state.input;
    return (
      <div class="composer">
        <div class="cbox chat-voice" role="status">
          {input.mode === 'photo' ? (
            <img class="composer-thumb" src={input.thumbUrl} alt={t('capture.photo')} />
          ) : (
            <span class="chat-voice-dot" aria-hidden="true" />
          )}
          <span class="chat-voice-txt">{input.mode === 'voice' ? t('chat.voice.working') : t('capture.thinkingRead')}</span>
          <button type="button" class="ibtn ghost" aria-label={t('common.cancel')} onClick={closeCapture}>
            <IconClose />
          </button>
        </div>
      </div>
    );
  }

  if (state.kind === 'recording') {
    return (
      <div class="composer">
        <div
          class="cbox chat-voice"
          role="status"
          onKeyDown={(e) => {
            if (e.key === 'Escape') void finishRecording(false);
          }}
        >
          <span class="chat-voice-dot" aria-hidden="true" />
          <span class="chat-voice-txt">{t('chat.voice.listening', { time: formatDuration(elapsedMs.value) })}</span>
          <button type="button" class="ibtn ghost" aria-label={t('common.cancel')} onClick={() => void finishRecording(false)}>
            <IconClose />
          </button>
          <button type="button" class="ibtn dark" aria-label={t('capture.stopSend')} onClick={() => void finishRecording(true)}>
            <IconStop />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div class="composer">
      <form
        class="cbox"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        <button type="button" class="ibtn soft" aria-label={t('composer.camera')} disabled={busy} onClick={() => fileRef.current?.click()}>
          <IconPlus />
        </button>
        <input
          ref={fileRef}
          type="file"
          // No `capture`: iOS and Android then offer the camera and the photo library both.
          accept="image/*"
          class="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) submitPhoto(file);
          }}
        />
        <input
          ref={inputRef}
          type="text"
          name="expense"
          value={text}
          placeholder={placeholder ?? t('composer.placeholder')}
          aria-label={t('composer.label')}
          autocomplete="off"
          autocapitalize="sentences"
          enterkeyhint="send"
          disabled={busy}
          onInput={(e) => (composerText.value = e.currentTarget.value)}
        />
        {hasText ? (
          <button type="submit" class="ibtn dark" aria-label={t('composer.send')} disabled={busy}>
            <IconSend />
          </button>
        ) : (
          <button
            type="button"
            class="ibtn mic dark"
            aria-label={t('composer.mic')}
            onPointerDown={onMicDown}
            onClick={onMicClick}
            onContextMenu={(e) => e.preventDefault()}
          >
            <IconMic />
          </button>
        )}
      </form>
    </div>
  );
}
