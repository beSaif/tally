/**
 * Chat about your money: a conversation view (you on the right, the assistant on the left) with a
 * docked composer. A "Deep" toggle sends the question to the bigger model; the capture flow can
 * also open this screen with a question already running (openChat). Answers render like the
 * "ask your data" answer: amounts in mono, the first category in the accent colour.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { answerSegments } from '../lib/answer';
import { chat, resetChat, sendChat, type ChatTurn, type Depth } from '../lib/chat';
import { categoryNames, hasAiKey } from '../lib/store';
import { back, linkTo } from '../router';
import { IconBack, IconChat, IconSend } from '../components/Icons';

const SUGGESTIONS: Array<{ key: string; depth: Depth | 'auto' }> = [
  { key: 'chat.suggest.top', depth: 'auto' },
  { key: 'chat.suggest.compare', depth: 'auto' },
  { key: 'chat.suggest.save', depth: 'deep' },
];

export default function Chat() {
  const turns = chat.value;
  const [text, setText] = useState('');
  const [deep, setDeep] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const busy = turns.some((x) => x.role === 'assistant' && x.status === 'thinking');
  const names = [...categoryNames.value, t('common.other')];

  // Keep the newest turn in view, above the docked composer.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [turns]);

  const submit = (q: string, depth: Depth | 'auto') => {
    const question = q.trim();
    if (!question || busy) return;
    setText('');
    void sendChat(question, depth);
  };

  return (
    <main class="screen chat">
      <header class="chat-head">
        <button type="button" class="ibtn ghost xs chat-back" aria-label={t('common.back')} onClick={() => back('/')}>
          <IconBack />
        </button>
        <h1 class="chat-title">{t('chat.title')}</h1>
        <button type="button" class="chat-new" onClick={resetChat} disabled={!turns.length}>
          {t('chat.new')}
        </button>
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
                <span class="chat-empty-icon">
                  <IconChat />
                </span>
                <p>{t('chat.intro')}</p>
                <div class="chat-sugg">
                  {SUGGESTIONS.map((s) => (
                    <button key={s.key} type="button" class="chat-chip" onClick={() => submit(t(s.key as 'chat.suggest.top'), s.depth)}>
                      {t(s.key as 'chat.suggest.top')}
                      {s.depth === 'deep' ? <span class="chat-chip-tag">{t('chat.deepTag')}</span> : null}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              turns.map((turn) => <Turn key={turn.id} turn={turn} names={names} />)
            )}
            <div ref={endRef} class="chat-end" />
          </div>

          <div class="composer chat-composer">
            <form
              class="cbox chat-box"
              onSubmit={(e) => {
                e.preventDefault();
                // Off means automatic: the fast model escalates questions that need analysis.
                submit(text, deep ? 'deep' : 'auto');
              }}
            >
              <input
                type="text"
                value={text}
                placeholder={t('chat.placeholder')}
                aria-label={t('chat.label')}
                autocomplete="off"
                enterkeyhint="send"
                onInput={(e) => setText(e.currentTarget.value)}
              />
              <button type="button" class={`chat-deep${deep ? ' on' : ''}`} aria-pressed={deep} title={t('chat.deepHint')} onClick={() => setDeep(!deep)}>
                {t('chat.deep')}
              </button>
              <button type="submit" class="ibtn dark" aria-label={t('chat.send')} disabled={!text.trim() || busy}>
                <IconSend />
              </button>
            </form>
          </div>
        </>
      )}
    </main>
  );
}

function Turn({ turn, names }: { turn: ChatTurn; names: string[] }) {
  if (turn.role === 'user') {
    return (
      <div class="chat-row me">
        <p class="chat-bubble">{turn.text}</p>
      </div>
    );
  }
  const tag = turn.depth === 'deep' ? t('chat.deepTag') : t('chat.quick');
  return (
    <div class="chat-row bot">
      {turn.status === 'thinking' ? (
        <div class="thinking-dots" role="status" aria-label={t('chat.thinking')}>
          <i />
          <i />
          <i />
        </div>
      ) : null}
      {turn.status === 'done' ? (
        <>
          <p class="answer chat-answer">
            {answerSegments(turn.text, names).map((seg, i) =>
              seg.kind === 'text' ? seg.text : <span key={i} class={seg.kind === 'amount' ? 'mono' : 'acc'}>{seg.text}</span>,
            )}
          </p>
          <span class="chat-meta">{turn.modelLabel ? `${tag} · ${turn.modelLabel}` : tag}</span>
        </>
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
