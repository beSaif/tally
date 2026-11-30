/**
 * Finance chat. `sendChat` runs one question through the model with read-only tools over the
 * person's data (chat-tools.ts); `chat` holds the turns the /chat screen renders, `history` the
 * provider-neutral messages that make follow-ups work. Capture hands questions here via openChat.
 */
import { signal } from '@preact/signals';
import type { Category } from '@shared/api';
import { addMonths, toLocalMinute } from '@shared/dates';
import { formatAmount } from '@shared/money';
import { lang } from '../i18n';
import { navigate } from '../router';
import { generate } from './ai/client';
import { modelLabel } from './ai/models';
import { AiError, type AiErrorCode, type ChatMessage, type ResolvedModel } from './ai/types';
import { api } from './api';
import { CHAT_TOOLS, runTool, summaryText } from './chat-tools';
import { categories, currency, modelCandidates } from './store';

export type Depth = 'quick' | 'deep';

export type ChatTurn =
  | { id: string; role: 'user'; text: string; depth: Depth }
  | { id: string; role: 'assistant'; text: string; depth: Depth; status: 'thinking' | 'done' | 'error'; modelLabel: string | null; errorKey?: string };

export const chat = signal<ChatTurn[]>(restore().turns);

/** Provider-neutral conversation the model sees; trimmed back to the last good state on failure. */
let history: ChatMessage[] = restore().history;
let inflight: AbortController | null = null;
/** Undoes the in-flight exchange (its turns and history) when a newer question or a reset replaces it. */
let rollback: (() => void) | null = null;
let seq = 0;

export const MAX_TOOL_ROUNDS = 8;
const STORE_KEY = 'tally.chat';
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;

/** i18n keys for a failed call. The model name fills {model}. */
const ERROR_KEYS: Record<AiErrorCode, string> = {
  invalid_key: 'gemini.invalid_key',
  model_not_found: 'gemini.model_not_found',
  quota: 'gemini.quota',
  network: 'gemini.network',
  bad_response: 'gemini.bad_response',
  unknown: 'gemini.unknown',
  aborted: 'gemini.unknown',
  audio_unsupported: 'gemini.unknown',
};

function restore(): { turns: ChatTurn[]; history: ChatMessage[] } {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as { turns?: ChatTurn[]; history?: ChatMessage[] };
      const turns = (saved.turns ?? []).filter((x) => !(x.role === 'assistant' && x.status === 'thinking'));
      return { turns, history: saved.history ?? [] };
    }
  } catch {
    /* storage blocked or corrupt: start empty */
  }
  return { turns: [], history: [] };
}

function persist(): void {
  try {
    if (chat.value.length) sessionStorage.setItem(STORE_KEY, JSON.stringify({ turns: chat.value, history }));
    else sessionStorage.removeItem(STORE_KEY);
  } catch {
    /* private mode or quota: the chat just will not survive a reload */
  }
}

const newId = () => `c${Date.now().toString(36)}${(seq++).toString(36)}`;

function patch(id: string, change: Partial<Extract<ChatTurn, { role: 'assistant' }>>): void {
  chat.value = chat.value.map((x) => (x.id === id && x.role === 'assistant' ? { ...x, ...change } : x));
}

const categoryLine = (c: Category) => `${c.name}${c.fixed ? ' (fixed cost)' : ''}${c.budget_cents != null ? ` (monthly budget ${formatAmount(c.budget_cents)})` : ''}`;

export function buildSystemPrompt(depth: Depth, now: Date, preload: string | null): string {
  const minute = toLocalMinute(now);
  const cur = currency.value;
  const language = lang.value === 'fr' ? 'French' : 'English';
  const cats = categories.value.map(categoryLine).join(', ') || '(none)';
  return [
    "You are Tally's money assistant. You talk with one person about their own expenses.",
    `Now: ${WEEKDAYS[now.getDay()] ?? ''} ${minute.slice(0, 10)} ${minute.slice(11)} (${Intl.DateTimeFormat().resolvedOptions().timeZone}). Currency: ${cur}. Reply in ${language}.`,
    `Categories: ${cats}.`,
    'Rules:',
    '- Use the tools to get numbers. Never invent or estimate amounts; if the data cannot answer, say so.',
    `- Write amounts like ${formatAmount(128460)} ${cur}: two decimals and the currency code.`,
    '- Plain text only. Use simple "- " bullets when listing. No markdown headings, tables or bold.',
    depth === 'deep'
      ? '- Answer shortly and directly first, then give the key numbers, then 2 to 4 concrete, specific suggestions grounded in their data (name the category, merchant or habit and what to change).'
      : '- Keep it to 3 short sentences at most.',
    ...(preload ? ['', 'Spending this month so far (use it before calling tools):', preload] : []),
  ].join('\n');
}

/** Month to date, compared with the same span last month; null when the fetch fails. */
async function monthPreload(now: Date, signal: AbortSignal): Promise<string | null> {
  try {
    const to = toLocalMinute(now).slice(0, 10);
    const from = `${to.slice(0, 7)}-01`;
    const s = await api.summary({ from, to, prev_from: addMonths(from, -1), prev_to: addMonths(to, -1) }, { signal });
    return summaryText(s, currency.value);
  } catch {
    return null;
  }
}

/** Failures that say "not this model" rather than "not now": the next candidate may well answer. */
const FALL_THROUGH = new Set<AiErrorCode>(['quota', 'model_not_found', 'invalid_key', 'bad_response']);
const COOL_DOWN_MS: Partial<Record<AiErrorCode, number>> = { quota: 10 * 60_000, model_not_found: 60 * 60_000, invalid_key: 60 * 60_000, bad_response: 60_000 };
/** "provider:model" → until when it is skipped, so every question does not first wait on a model that just failed. */
const coolingUntil = new Map<string, number>();
const modelId = (m: ResolvedModel) => `${m.provider}:${m.model}`;

function coolDown(m: ResolvedModel, code: AiErrorCode): void {
  coolingUntil.set(modelId(m), Date.now() + (COOL_DOWN_MS[code] ?? 60_000));
}

/** The candidates not cooling down; all of them when every one is (better to try than to give up). */
function usableModels(all: ResolvedModel[]): ResolvedModel[] {
  const now = Date.now();
  const ready = all.filter((m) => (coolingUntil.get(modelId(m)) ?? 0) <= now);
  return ready.length ? ready : all;
}

export function clearModelCooldowns(): void {
  coolingUntil.clear();
}

/** One model's turn: generate, run the tools it asks for, repeat. The answer, or null when a newer question took over. */
async function answerWith(m: ResolvedModel, system: string, depth: Depth, ctrl: AbortController): Promise<string | null> {
  for (let round = 0; ; round++) {
    const res = await generate(
      m,
      { system, messages: [...history], tools: CHAT_TOOLS, temperature: 0.3, thinking: depth === 'deep' ? 'on' : 'off', maxTokens: depth === 'deep' ? 1500 : 600 },
      { signal: ctrl.signal },
    );
    if (inflight !== ctrl) return null;
    if (res.toolCalls.length && round < MAX_TOOL_ROUNDS) {
      history.push({ role: 'assistant', text: res.text, toolCalls: res.toolCalls, ...(res.native ? { native: res.native } : {}) });
      const results = await Promise.all(res.toolCalls.map(async (call) => ({ id: call.id, name: call.name, content: await runTool(call) })));
      history.push({ role: 'tool', results });
      continue;
    }
    const answer = res.text.trim();
    if (!answer) throw new AiError('bad_response', 'Empty answer.', undefined, m.provider);
    // Out of tool rounds with calls still pending: replaying that native turn would send calls with no results.
    const native = res.native && !res.toolCalls.length ? { native: res.native } : {};
    history.push({ role: 'assistant', text: answer, toolCalls: [], ...native });
    return answer;
  }
}

/** Ask a question in the chat (keeps the conversation). Resolves when the answer is in. */
export async function sendChat(question: string, depth: Depth): Promise<void> {
  const q = question.trim();
  if (!q) return;
  inflight?.abort();
  rollback?.();
  const ctrl = new AbortController();
  inflight = ctrl;

  const userId = newId();
  const turnId = newId();
  const base = history.length;
  // An aborted exchange leaves no trace; other failures keep the question and an error line.
  const dropExchange = () => {
    chat.value = chat.value.filter((x) => x.id !== userId && x.id !== turnId);
    history.length = base;
  };
  rollback = dropExchange;
  chat.value = [
    ...chat.value,
    { id: userId, role: 'user', text: q, depth },
    { id: turnId, role: 'assistant', text: '', depth, status: 'thinking', modelLabel: null },
  ];

  const candidates = usableModels(modelCandidates(depth === 'deep' ? 'deep' : 'fast'));
  if (!candidates.length) {
    patch(turnId, { status: 'error', errorKey: 'chat.noKey' });
    persist();
    return;
  }

  history.push({ role: 'user', parts: [{ kind: 'text', text: q }] });
  const asked = history.length;
  let m = candidates[0] as ResolvedModel;
  try {
    const now = new Date();
    const system = buildSystemPrompt(depth, now, await monthPreload(now, ctrl.signal));
    for (let i = 0; ; i++) {
      m = candidates[i] as ResolvedModel;
      // A model that failed part-way leaves tool turns behind: the next one starts from the question.
      history.length = asked;
      try {
        const answer = await answerWith(m, system, depth, ctrl);
        if (answer === null) return;
        patch(turnId, { text: answer, status: 'done', modelLabel: modelLabel(m.model) });
        break;
      } catch (e) {
        if (!(e instanceof AiError) || !FALL_THROUGH.has(e.code) || i === candidates.length - 1) throw e;
        coolDown(m, e.code);
      }
    }
  } catch (e) {
    if (inflight !== ctrl) return;
    const code = e instanceof AiError ? e.code : (e as { name?: string } | null)?.name === 'AbortError' ? 'aborted' : 'unknown';
    if (code === 'aborted') dropExchange();
    else {
      history.length = base;
      patch(turnId, { status: 'error', errorKey: ERROR_KEYS[code], modelLabel: modelLabel(m.model) });
    }
  } finally {
    if (inflight === ctrl) {
      inflight = null;
      rollback = null;
    }
    persist();
  }
}

/** Start or continue the chat with this question and show the chat screen. */
export function openChat(question: string, depth: Depth): void {
  navigate('/chat');
  void sendChat(question, depth);
}

export function resetChat(): void {
  inflight?.abort();
  inflight = null;
  rollback = null;
  history = [];
  chat.value = [];
  persist();
}
