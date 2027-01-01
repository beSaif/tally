/**
 * Chat about your money: a conversation view (you on the right, the assistant on the left) with a
 * docked composer that takes text, a photo or a voice note. A "Deep" toggle sends the question
 * to the bigger model; the capture flow can also open this screen with a question already
 * running (openChat). Answers stream in, list the steps taken, and can carry cards: entries, a
 * chart, a button into the app, a remembered fact, or a change to confirm. Earlier chats on this
 * device are under History.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import type { Entry } from '@shared/api';
import { lang, t } from '../i18n';
import { answerBlocks, answerSegments } from '../lib/answer';
import { chat, deletePastChat, openPastChat, pastChats, resetChat, sendChat, type ChatTurn, type Depth } from '../lib/chat';
import { clearVoiceError, sendPhoto, startVoice, stopVoice, voice } from '../lib/chat-input';
import { formatDuration, weekdayDayMonth } from '../lib/format';
import { categoryNames, hasAiKey } from '../lib/store';
import { back, linkTo } from '../router';
import ChatCards from '../components/ChatCards';
import EntrySheet from '../components/EntrySheet';
import { IconBack, IconClose, IconCompose, IconHistory, IconMic, IconPlus, IconSend, IconStop, IconTrash, ReceiptMark } from '../components/Icons';
import Sheet from '../components/Sheet';

const SUGGESTIONS: Array<{ key: 'chat.suggest.top' | 'chat.suggest.compare' | 'chat.suggest.save' | 'chat.suggest.log' | 'chat.suggest.chart'; depth: Depth | 'auto' }> = [
  { key: 'chat.suggest.top', depth: 'auto' },
  { key: 'chat.suggest.chart', depth: 'auto' },
  { key: 'chat.suggest.log', depth: 'auto' },
  { key: 'chat.suggest.compare', depth: 'auto' },
  { key: 'chat.suggest.save', depth: 'deep' },
];

export default function Chat() {
  const turns = chat.value;
  const [text, setText] = useState('');
  const [deep, setDeep] = useState(false);
  const [openEntry, setOpenEntry] = useState<Entry | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [now, setNow] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const busy = turns.some((x) => x.role === 'assistant' && x.status === 'thinking');
  const names = categoryNames.value;
  const v = voice.value;
  const depth: Depth | 'auto' = deep ? 'deep' : 'auto';

  // Keep the newest turn in view, above the docked composer.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [turns]);

  // The recording clock.
  useEffect(() => {
    if (v.kind !== 'recording') return;
    const id = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(id);
  }, [v.kind]);

  const submit = (q: string, d: Depth | 'auto') => {
    const question = q.trim();
    if (!question || busy) return;
    setText('');
    void sendChat(question, d);
  };

  return (
    <main class="screen chat">
      <header class="chat-head">
        <button type="button" class="rbtn" aria-label={t('nav.back')} onClick={() => back('/')}>
          <IconBack />
        </button>
        <h1 class="chat-title">{t('chat.title')}</h1>
        <span class="app-top-right">
          {turns.length ? (
            <button type="button" class="rbtn" aria-label={t('chat.new')} title={t('chat.new')} onClick={resetChat}>
              <IconCompose />
            </button>
          ) : null}
          <button type="button" class="rbtn" aria-label={t('chat.history')} title={t('chat.history')} onClick={() => setShowHistory(true)}>
            <IconHistory />
          </button>
        </span>
      </header>

      {!hasAiKey.value ? (
        <p class="chat-nokey">
          <a class="link" href="/settings/ai" onClick={linkTo('/settings/ai')}>
            {t('chat.noKey')}
          </a>
        </p>
      ) : (
        <>
          <div class="chat-log" aria-live="polite">
            {turns.length === 0 ? (
              <div class="chat-empty">
                <div class="chat-hello">
                  <span class="chat-mark">
                    <ReceiptMark />
                  </span>
                  <p class="chat-greet">{t('chat.greeting')}</p>
                  <p class="chat-intro">{t('chat.intro')}</p>
                </div>
                <div class="chat-sugg">
                  {SUGGESTIONS.map((s) => (
                    <button key={s.key} type="button" class="chat-chip" onClick={() => submit(t(s.key), s.depth)}>
                      {t(s.key)}
                      {s.depth === 'deep' ? <span class="chat-chip-tag">{t('chat.deepTag')}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map((turn) => <Turn key={turn.id} turn={turn} names={names} onOpenEntry={setOpenEntry} />)
            )}
            <div ref={endRef} class="chat-end" />
          </div>

          <div class="composer chat-composer">
            {v.kind === 'recording' || v.kind === 'working' ? (
              <div class="cbox chat-box chat-voice" role="status">
                <span class="chat-voice-dot" aria-hidden="true" />
                <span class="chat-voice-txt">
                  {v.kind === 'recording' ? t('chat.voice.listening', { time: formatDuration(Math.max(0, now - v.since)) }) : t('chat.voice.working')}
                </span>
                {v.kind === 'recording' ? (
                  <>
                    <button type="button" class="ibtn ghost" aria-label={t('common.cancel')} onClick={() => void stopVoice(false, depth)}>
                      <IconClose />
                    </button>
                    <button type="button" class="ibtn dark" aria-label={t('chat.voice.stop')} onClick={() => void stopVoice(true, depth)}>
                      <IconStop />
                    </button>
                  </>
                ) : null}
              </div>
            ) : (
              <form
                class="cbox chat-box"
                onSubmit={(e) => {
                  e.preventDefault();
                  // Off means automatic: the fast model escalates questions that need analysis.
                  submit(text, depth);
                }}
              >
                <button type="button" class="ibtn soft chat-att" aria-label={t('chat.photo')} disabled={busy} onClick={() => fileRef.current?.click()}>
                  <IconPlus />
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => {
                    const file = e.currentTarget.files?.[0];
                    e.currentTarget.value = '';
                    if (!file || busy) return;
                    const typed = text;
                    setText('');
                    void sendPhoto(file, typed, depth);
                  }}
                />
                <input
                  type="text"
                  value={text}
                  placeholder={t('chat.placeholder')}
                  aria-label={t('chat.label')}
                  autocomplete="off"
                  enterkeyhint="send"
                  onInput={(e) => {
                    clearVoiceError();
                    setText(e.currentTarget.value);
                  }}
                />
                <button type="button" class={`chat-deep${deep ? ' on' : ''}`} aria-pressed={deep} title={t('chat.deepHint')} onClick={() => setDeep(!deep)}>
                  {t('chat.deep')}
                </button>
                {text.trim() ? (
                  <button type="submit" class="ibtn dark" aria-label={t('chat.send')} disabled={busy}>
                    <IconSend />
                  </button>
                ) : (
                  <button type="button" class="ibtn dark" aria-label={t('chat.voice')} disabled={busy} onClick={() => void startVoice()}>
                    <IconMic />
                  </button>
                )}
              </form>
            )}
            {v.kind === 'error' ? <p class="err line chat-voice-err">{t(v.key)}</p> : null}
          </div>
        </>
      )}

      {openEntry ? <EntrySheet entry={openEntry} onClose={() => setOpenEntry(null)} /> : null}
      {showHistory ? <HistorySheet onClose={() => setShowHistory(false)} /> : null}
    </main>
  );
}

function HistorySheet({ onClose }: { onClose: () => void }) {
  const list = pastChats.value;
  const language = lang.value;
  const dayOfMs = (ms: number) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  return (
    <Sheet label={t('chat.history.title')} onClose={onClose} class="chat-history">
      <div class="sheet-head">
        <span class="lbl">{t('chat.history.title')}</span>
      </div>
      {list.length ? (
        <ul class="chat-hist">
          {list.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                class="chat-hist-open"
                onClick={() => {
                  openPastChat(c.id);
                  onClose();
                }}
              >
                <b>{c.title || '…'}</b>
                <small>{weekdayDayMonth(dayOfMs(c.updated), language)}</small>
              </button>
              <button type="button" class="ibtn ghost xs" aria-label={t('chat.history.delete')} onClick={() => deletePastChat(c.id)}>
                <IconTrash />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p class="chat-hist-empty">{t('chat.history.empty')}</p>
      )}
    </Sheet>
  );
}

function AnswerText({ text, names, streaming }: { text: string; names: readonly string[]; streaming: boolean }) {
  // The first category mentioned in the whole answer is the one in the accent colour.
  let accented = false;
  const exact = [t('common.other')];
  const runs = (s: string) =>
    answerSegments(s, accented ? [] : names, accented ? [] : exact).map((seg, i) => {
      if (seg.kind === 'category') accented = true;
      return seg.kind === 'text' ? seg.text : <span key={i} class={seg.kind === 'amount' ? 'mono' : 'acc'}>{seg.text}</span>;
    });
  const blocks = answerBlocks(text);
  return (
    <div class={`answer chat-answer${streaming ? ' streaming' : ''}`}>
      {blocks.map((b, i) =>
        b.kind === 'p' ? (
          <p key={i}>{runs(b.text)}</p>
        ) : (
          <ul key={i}>
            {b.items.map((item, j) => (
              <li key={j}>{runs(item)}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

function Turn({ turn, names, onOpenEntry }: { turn: ChatTurn; names: string[]; onOpenEntry: (e: Entry) => void }) {
  if (turn.role === 'user') {
    return (
      <div class="chat-row me">
        {turn.image ? <img class="chat-photo" src={turn.image} alt={t('chat.photoAlt')} /> : null}
        {turn.text ? (
          <p class="chat-bubble">
            {turn.voice ? <span class="chat-voice-tag">🎙 {t('chat.voiceTag')} · </span> : null}
            {turn.text}
          </p>
        ) : null}
      </div>
    );
  }
  const tag = turn.depth === 'deep' ? t('chat.deepTag') : t('chat.quick');
  const steps = turn.steps ?? [];
  const cards = turn.cards ?? [];
  const thinking = turn.status === 'thinking';
  return (
    <div class="chat-row bot">
      {thinking && steps.length ? (
        <ul class="chat-steps live">
          {steps.map((s, i) => (
            <li key={i} class={i === steps.length - 1 && !turn.text ? 'now' : ''}>
              {s}
            </li>
          ))}
        </ul>
      ) : null}
      {thinking && !turn.text ? (
        <div class="thinking-dots" role="status" aria-label={t('chat.thinking')}>
          <i />
          <i />
          <i />
        </div>
      ) : null}
      {turn.text && turn.status !== 'error' ? (
        <AnswerText text={turn.text} names={names} streaming={thinking} />
      ) : null}
      {cards.length ? <ChatCards cards={cards} onOpenEntry={onOpenEntry} /> : null}
      {turn.status === 'done' ? (
        <div class="chat-meta">
          <span>{turn.modelLabel ? `${tag} · ${turn.modelLabel}` : tag}</span>
          {steps.length ? (
            <details class="chat-steps-done">
              <summary>{t('chat.steps', { count: steps.length })}</summary>
              <ul class="chat-steps">
                {steps.map((s, i) => (
                  <li key={i}>{s}</li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      ) : null}
      {turn.status === 'error' ? (
        <p class="err line chat-err">
          {t((turn.errorKey ?? 'gemini.unknown') as 'gemini.unknown', { model: turn.modelLabel ?? '' })}{' '}
          <a class="link" href="/settings/ai" onClick={linkTo('/settings/ai')}>
            {t('gemini.openSettings')}
          </a>
        </p>
      ) : null}
    </div>
  );
}
