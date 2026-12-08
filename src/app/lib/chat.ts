/**
 * Finance chat. `sendChat` runs one question through the model with read-only tools over the
 * person's data (chat-tools.ts); `chat` holds the turns the /chat screen renders, `history` the
 * provider-neutral messages that make follow-ups work. Capture hands questions here via openChat.
 */
import { signal } from '@preact/signals';
import { weeklyAllowance, type Allowance } from '@shared/allowance';
import type { Category } from '@shared/api';
import { addMonths, toLocalMinute, weekdayOf } from '@shared/dates';
import { formatAmount } from '@shared/money';
import { lang } from '../i18n';
import { navigate } from '../router';
import { generate } from './ai/client';
import { allowanceInput } from './allowance-view';
import { bills, billsLoaded } from './bills';
import { months } from './ledger';
import { prettyModel } from './ai-settings';
import { AiError, type AiErrorCode, type ChatMessage, type ResolvedModel, type ToolDef } from './ai/types';
import { api } from './api';
import { CHAT_TOOLS, runTool, summaryText } from './chat-tools';
import { routeText } from './route';
import { categories, currency, modelCandidates, settings } from './store';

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

/**
 * This week's allowance from the same signals the app shows it from, so "how much can I spend this
 * week?" gets the app's number. Null without a budget, or before the current month is loaded.
 */
export function currentAllowance(today: string): Allowance | null {
  // The same input as Home's (lib/allowance-view), so chat and the app never disagree.
  const input = allowanceInput({
    today,
    block: months.value[0],
    budgetCents: settings.value?.budget_cents ?? null,
    categories: categories.value,
    bills: bills.value,
    billsLoaded: billsLoaded.value,
    currency: currency.value,
  });
  return input ? weeklyAllowance(input) : null;
}

const dayLabel = (day: string) => `${(WEEKDAYS[weekdayOf(day)] ?? '').slice(0, 3)} ${day}`;

/** One line for the system prompt: the week's allowance, what is spent and left of it, and the fixed costs set aside. */
export function allowanceLine(a: Allowance, cur: string): string {
  const f = (cents: number) => `${formatAmount(cents)} ${cur}`;
  const { fixed } = a;
  return [
    `This week (${dayLabel(a.week.from)} to ${dayLabel(a.week.to)}) the person can spend ${f(a.allowanceCents)}`,
    `; spent so far this week ${f(a.weekSpentCents)}, ${a.weekLeftCents >= 0 ? `left ${f(a.weekLeftCents)}` : `over by ${f(-a.weekLeftCents)}`}`,
    `, ${f(a.perDayCents)} per day for the ${a.daysLeft} day${a.daysLeft === 1 ? '' : 's'} left including today.`,
    ` Monthly budget ${f(a.budgetCents)}; fixed costs set aside first: ${f(fixed.totalCents)}`,
    ` (logged ${f(fixed.loggedCents)}, bills still due ${f(fixed.dueCents)}, unused fixed-category budgets ${f(fixed.reservedCents)}).`,
    ' What is left is shared evenly over the days left in the month; use these numbers for "how much can I spend this week".',
  ].join('');
}

export function buildSystemPrompt(depth: Depth, now: Date, preload: string | null, canEscalate = false): string {
  const minute = toLocalMinute(now);
  const cur = currency.value;
  const language = lang.value === 'fr' ? 'French' : 'English';
  const cats = categories.value.map(categoryLine).join(', ') || '(none)';
  const allowance = currentAllowance(minute.slice(0, 10));
  return [
    "You are Tally's money assistant. You talk with one person about their own expenses.",
    `Now: ${WEEKDAYS[now.getDay()] ?? ''} ${minute.slice(0, 10)} ${minute.slice(11)} (${Intl.DateTimeFormat().resolvedOptions().timeZone}). Currency: ${cur}. Reply in ${language}.`,
    `Categories: ${cats}.`,
    ...(allowance ? [allowanceLine(allowance, cur)] : []),
    'Rules:',
    '- Use the tools to get numbers. Never invent or estimate amounts; if the data cannot answer, say so.',
    `- Write amounts like ${formatAmount(128460)} ${cur}: two decimals and the currency code.`,
    '- Plain text only. Use simple "- " bullets when listing. No markdown headings, tables or bold.',
    depth === 'deep'
      ? '- Answer shortly and directly first, then give the key numbers, then 2 to 4 concrete, specific suggestions grounded in their data (name the category, merchant or habit and what to change).'
      : '- Keep it to 3 short sentences at most.',
    ...(canEscalate
      ? [
          `- If the question needs judgement or several steps (why, comparing periods, trends or patterns, advice, where to save or cut, budgeting, forecasting), call ${ESCALATE} right away: a stronger model will answer it. Never reply that you can only give facts or cannot advise.`,
        ]
      : []),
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

/** The quick/deep rule, the same one the logging call applies (see gemini.ts). */
const CLASSIFY_SYSTEM = [
  'Classify a question someone asks about their own spending. Reply with only JSON: {"depth":"quick"} or {"depth":"deep"}.',
  '"quick": a fact read from the data — a total, a count, a biggest or smallest, a list, one category or one period ("how much on dining this month?", "what did I spend yesterday?", "where do I spend the most?", "biggest expense in October?").',
  '"deep": needs judgement or several steps — why, comparing periods, trends or patterns, advice, where to save or cut, budgeting, forecasting ("where can I save money?", "why was October higher?", "how can I spend less on food?", "what should my budget be?").',
  'When unsure, "quick".',
].join('\n');

/**
 * Auto mode's first step: the fast model says quick or deep in a tiny structured call. A separate
 * call because small models asked to answer-or-escalate in one go tend to answer (or refuse) instead.
 * Any failure means "quick"; the escalation tool is still there as a second chance.
 */
export async function classifyDepth(m: ResolvedModel, question: string, signal: AbortSignal): Promise<Depth> {
  try {
    const res = await generate(
      m,
      {
        system: CLASSIFY_SYSTEM,
        messages: [{ role: 'user', parts: [{ kind: 'text', text: question }] }],
        json: { schema: { type: 'object', properties: { depth: { type: 'string', enum: ['quick', 'deep'] } }, required: ['depth'] } },
        temperature: 0,
        thinking: 'off',
      },
      { signal },
    );
    return /"depth"\s*:\s*"deep"/.test(res.text) ? 'deep' : 'quick';
  } catch (e) {
    if (e instanceof AiError && e.code === 'aborted') throw e;
    return 'quick';
  }
}

/** Offered to the fast model in auto mode: calling it hands the question to the deep model. */
const ESCALATE = 'escalate_to_deep';
const ESCALATE_TOOL: ToolDef = {
  name: ESCALATE,
  description: 'Hand this question to a stronger model because it needs analysis, comparison or advice rather than a single fact.',
  parameters: { type: 'object', properties: { reason: { type: 'string', description: 'A few words on why.' } } },
};

type Outcome = { kind: 'answer'; text: string } | { kind: 'escalate' } | { kind: 'superseded' };

/** One model's turn: generate, run the tools it asks for, repeat. */
async function answerWith(m: ResolvedModel, system: string, depth: Depth, ctrl: AbortController, canEscalate: boolean): Promise<Outcome> {
  const tools = canEscalate ? [...CHAT_TOOLS, ESCALATE_TOOL] : CHAT_TOOLS;
  for (let round = 0; ; round++) {
    const res = await generate(
      m,
      { system, messages: [...history], tools, temperature: 0.3, thinking: depth === 'deep' ? 'on' : 'off', maxTokens: depth === 'deep' ? 1500 : 600 },
      { signal: ctrl.signal },
    );
    if (inflight !== ctrl) return { kind: 'superseded' };
    if (canEscalate && res.toolCalls.some((call) => call.name === ESCALATE)) return { kind: 'escalate' };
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
    return { kind: 'answer', text: answer };
  }
}

/**
 * Ask a question in the chat (keeps the conversation). Resolves when the answer is in.
 * 'auto' first asks the fast model whether the question is quick or deep (classifyDepth); a quick
 * one is answered by the fast model, which can still hand it over (escalate_to_deep). A leading "deep:" / "/deep" (or "ask:" / "/ask") forces the tier.
 */
export async function sendChat(question: string, ask: Depth | 'auto'): Promise<void> {
  const routed = routeText(question);
  const q = (routed ? routed.question : question).trim();
  if (!q) return;
  let depth: Depth = (routed?.depth ?? ask) === 'deep' ? 'deep' : 'quick';
  let canEscalate = !routed && ask === 'auto';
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

  if (!modelCandidates('fast').length) {
    patch(turnId, { status: 'error', errorKey: 'chat.noKey' });
    persist();
    return;
  }

  history.push({ role: 'user', parts: [{ kind: 'text', text: q }] });
  const asked = history.length;
  let m: ResolvedModel | null = null;
  try {
    const now = new Date();
    // The classifier runs while the month's numbers load, so it adds little to the wait.
    const classifier = canEscalate ? usableModels(modelCandidates('fast'))[0] : undefined;
    const [preload, classified] = await Promise.all([monthPreload(now, ctrl.signal), classifier ? classifyDepth(classifier, q, ctrl.signal) : null]);
    if (inflight !== ctrl) return;
    if (classified === 'deep') {
      depth = 'deep';
      canEscalate = false;
      chat.value = chat.value.map((x) => (x.id === userId || x.id === turnId ? { ...x, depth: 'deep' } : x));
    }
    answering: for (;;) {
      const candidates = usableModels(modelCandidates(depth === 'deep' ? 'deep' : 'fast'));
      const system = buildSystemPrompt(depth, now, preload, canEscalate);
      for (let i = 0; i < candidates.length; i++) {
        m = candidates[i] as ResolvedModel;
        // A model that failed part-way leaves tool turns behind: the next one starts from the question.
        history.length = asked;
        try {
          const outcome = await answerWith(m, system, depth, ctrl, canEscalate);
          if (outcome.kind === 'superseded') return;
          if (outcome.kind === 'escalate') {
            depth = 'deep';
            canEscalate = false;
            history.length = asked;
            chat.value = chat.value.map((x) => (x.id === userId || x.id === turnId ? { ...x, depth: 'deep' } : x));
            continue answering;
          }
          patch(turnId, { text: outcome.text, status: 'done', modelLabel: prettyModel(m.model) });
          break answering;
        } catch (e) {
          if (!(e instanceof AiError) || !FALL_THROUGH.has(e.code) || i === candidates.length - 1) throw e;
          coolDown(m, e.code);
        }
      }
      throw new AiError('unknown', 'No model could answer.');
    }
  } catch (e) {
    if (inflight !== ctrl) return;
    const code = e instanceof AiError ? e.code : (e as { name?: string } | null)?.name === 'AbortError' ? 'aborted' : 'unknown';
    if (code === 'aborted') dropExchange();
    else {
      history.length = base;
      patch(turnId, { status: 'error', errorKey: ERROR_KEYS[code], modelLabel: m ? prettyModel(m.model) : null });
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
export function openChat(question: string, depth: Depth | 'auto'): void {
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
