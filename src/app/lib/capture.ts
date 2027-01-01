/**
 * Capture flow (spec §3.4–3.5): recording → thinking → result | empty | error → save.
 * Shared by the composer (which starts it) and the capture sheet (which renders it).
 */
import { signal } from '@preact/signals';
import type { BillMode, Cadence, EntrySource, NewEntry } from '@shared/api';
import { isValidMinute, toLocalMinute } from '@shared/dates';
import { formatAmount, parseAmount } from '@shared/money';
import { AiError, type AiErrorCode, type ProviderId } from './ai/types';
import { acceptsAudio, canTranscribe, transcribe } from './ai/client';
import { audioPart, parseExpenses, type Depth, type ParseInput, type ParsedEntry } from './gemini';
import { openChat } from './chat';
import { navigate } from '../router';
import { routeText } from './route';
import { Recorder } from './audio';
import { api, isApiError } from './api';
import { BAR_COUNT, LevelMeter, loudness, voiceprint } from './bars';
import { createBill, deleteBill, nextLabel } from './bills';
import { amountInputValue, clipName, todayLocal } from './format';
import { addEntries, months, removeEntry } from './ledger';
import { itemDrafts, itemsOf, itemsProblem, loadProducts, products, productsSoon, withKnownProducts, type ItemDraft } from './items';
import { dropFromOutbox, keepCapture, keptCaptures, newClientId, queueEntries, type KeptCapture, type KeptInput, type WaitingNewEntry } from './outbox';
import { guessCategory, pastSpelling, quickParse, type PastEntry, type Repeat } from './quickparse';
import { clearPayment, paymentText, type PaymentCapture } from './payments';
import { loadBalances, NO_SPLIT, splitDraftOf, splitFields, splitProblem, type SplitDraft } from './shared-costs';
import { showToast } from './toast';
import { aiKeys, categories, categoryIdFor, categoryNames, currency, hasAiKey, resolveModel } from './store';
import { lang, t, type TKey } from '../i18n';

export const MAX_RECORDING_MS = 60_000;
/** Shorter than this is almost always an accidental tap: nothing useful to send. */
const MIN_RECORDING_MS = 500;
/** Loudness frames kept for the voice-note shape (60 s at 60 fps). */
const MAX_HISTORY = 3600;

export type CaptureMode = 'voice' | 'text' | 'photo';

/** Set on a capture kept for later (outbox.ts) and read again. */
export interface KeptOrigin {
  /** Its id in the outbox. */
  keptId?: string;
  /** When it was captured (ms): the parse takes it as "now". */
  at?: number;
}

export type CaptureInput = (
  | { mode: 'text'; text: string; payment?: PaymentCapture }
  | { mode: 'voice'; blob: Blob; durationMs: number; wave: number[] | null }
  | { mode: 'photo'; blob: Blob; thumbUrl: string }
) &
  KeptOrigin;

export interface Draft {
  key: string;
  amount: string;
  description: string;
  categoryId: string | null;
  occurredAt: string;
  note: string;
  currency: string;
  checked: boolean;
  /** A bill that comes back on this beat; null for a one-off expense. */
  repeat: Cadence | null;
  /** For a bill: logged by itself when due, or asked about first. */
  mode: BillMode;
  /** Counted as a fixed cost on its own (the confirm sheet's rent question); see `Entry.fixed`. */
  fixed?: boolean;
  /** Shared with someone who owes the rest; `amount` is then only the person's share. */
  split: SplitDraft;
  /** What the receipt lists. */
  items: ItemDraft[];
}

export type CaptureErrorCode = AiErrorCode | 'mic' | 'micDenied' | 'tooShort';

/** A readout row opened by a tap to fix just that value (single result only). */
export type FixField = 'amount' | 'description' | 'category' | 'when';
/**
 * Who filled the drafts in: the AI; the instant on-device reading of a simple line; a quick-repeat
 * chip; or nobody (no key and a line too rich to read here: the person fills in the form).
 */
export type DraftOrigin = 'ai' | 'quick' | 'repeat' | 'manual';

export interface ResultState {
  kind: 'result';
  origin: DraftOrigin;
  input: CaptureInput;
  transcript: string;
  drafts: Draft[];
  /** Keys of the drafts shown as editable fields. */
  editing: readonly string[];
  /** The drafts as they were before editing began, for "Cancel". */
  before: Draft[] | null;
  /** The one readout row open for a quick fix, and the draft as it was when it opened (for Escape). */
  fixing: { field: FixField; from: Draft } | null;
  saving: boolean;
  error: TKey | null;
}

export type CaptureState =
  | { kind: 'idle' }
  | { kind: 'recording'; starting: boolean }
  | { kind: 'thinking'; input: CaptureInput }
  | ResultState
  | { kind: 'empty'; input: CaptureInput; transcript: string; reply: string | null }
  | { kind: 'error'; input: CaptureInput | null; code: CaptureErrorCode }
  /** Voice or a photo asked for on a device without a key: what a key would add, instead of failing. */
  | { kind: 'nokey'; mode: 'voice' | 'photo' };

export const capture = signal<CaptureState>({ kind: 'idle' });
/** Live waveform bars (0..1) and recording time, updated while listening. */
export const levels = signal<number[]>(new Array<number>(BAR_COUNT).fill(0));
export const elapsedMs = signal(0);
/** The composer's text, shared so "Type it" can hand text back. */
export const composerText = signal('');
/** Incremented to ask the composer to focus its input / open the camera. */
export const composerFocusRequest = signal(0);
export const photoPickRequest = signal(0);
/** The day picked in the bills calendar: what is said next is a bill due that day. */
export const billDay = signal<string | null>(null);

let recorder: Recorder | null = null;
let recordStart = 0;
let tickTimer: ReturnType<typeof setInterval> | undefined;
let maxTimer: ReturnType<typeof setTimeout> | undefined;
let history: number[] = [];
let inflight: AbortController | null = null;
/** Text cleared from the composer on a successful parse; given back if the sheet is dismissed unsaved. */
let restoreText: string | null = null;
/** Kept captures whose error sheet was closed: not opened again by themselves this session. */
const skippedKept = new Set<string>();
/** When a kept capture last failed to be read by itself (still no connection); 0: never. */
let quietFailedAt = 0;
const QUIET_RETRY_MS = 30_000;

function stopTimers(): void {
  clearInterval(tickTimer);
  clearTimeout(maxTimer);
}

function releaseInput(input: CaptureInput | null | undefined): void {
  if (input?.mode === 'photo') URL.revokeObjectURL(input.thumbUrl);
}

function inputOf(state: CaptureState): CaptureInput | null {
  return state.kind === 'thinking' || state.kind === 'result' || state.kind === 'empty' || state.kind === 'error' ? state.input : null;
}

// ---------------------------------------------------------------- voice

/**
 * Starts listening until the sheet's "Stop & send" (or the mic again) ends it. Call it synchronously
 * from the click/pointerdown handler: the Recorder creates its AudioContext and asks for the
 * microphone inside that user gesture.
 */
export async function startRecording(): Promise<void> {
  if (capture.value.kind !== 'idle') return;
  const rec = new Recorder();
  const meter = new LevelMeter();
  recorder = rec;
  history = [];
  levels.value = new Array<number>(BAR_COUNT).fill(0);
  elapsedMs.value = 0;
  capture.value = { kind: 'recording', starting: true };
  try {
    await rec.start((l) => {
      if (recorder !== rec) return;
      levels.value = meter.push(l);
      if (history.length < MAX_HISTORY) history.push(loudness(l));
    });
  } catch (err) {
    // Cancelled while the permission prompt was up: finishRecording already let go of `rec`.
    if (recorder !== rec) return;
    recorder = null;
    const name = err instanceof Error || err instanceof DOMException ? err.name : '';
    // Anything else is a real failure, AbortError included (the device could not be opened). The
    // sheet must leave "recording": with no recorder left, nothing else could close it.
    capture.value = { kind: 'error', input: null, code: name === 'NotAllowedError' || name === 'SecurityError' ? 'micDenied' : 'mic' };
    return;
  }
  if (recorder !== rec) {
    rec.cancel(); // cancelled while the permission prompt was up
    return;
  }
  recordStart = performance.now();
  const s = capture.value;
  if (s.kind === 'recording') capture.value = { ...s, starting: false };
  tickTimer = setInterval(() => (elapsedMs.value = performance.now() - recordStart), 200);
  maxTimer = setTimeout(() => void finishRecording(true), MAX_RECORDING_MS);
}

export async function finishRecording(send: boolean): Promise<void> {
  const s = capture.value;
  const rec = recorder;
  recorder = null;
  stopTimers();
  if (!rec || s.kind !== 'recording') return;
  if (!send || s.starting) {
    rec.cancel();
    capture.value = { kind: 'idle' };
    return;
  }
  const durationMs = performance.now() - recordStart;
  let blob: Blob;
  try {
    blob = await rec.stop();
  } catch {
    capture.value = { kind: 'error', input: null, code: 'mic' };
    return;
  }
  if (durationMs < MIN_RECORDING_MS || blob.size === 0) {
    capture.value = { kind: 'error', input: null, code: 'tooShort' };
    return;
  }
  await run({ mode: 'voice', blob, durationMs, wave: voiceprint(history) });
}

// ---------------------------------------------------------------- text & photo

export function submitText(text: string): void {
  const trimmed = text.trim();
  if (!trimmed || capture.value.kind !== 'idle') return;
  void run({ mode: 'text', text: trimmed });
}

/** An Apple Pay payment (a link, or one queued on Home): its merchant and amount go through the AI like typed text. */
export function submitPayment(payment: PaymentCapture): void {
  if (capture.value.kind !== 'idle') return;
  void run({ mode: 'text', text: paymentText(payment), payment });
}

export function submitPhoto(file: Blob): void {
  if (capture.value.kind !== 'idle') return;
  void run({ mode: 'photo', blob: file, thumbUrl: URL.createObjectURL(file) });
}

// ---------------------------------------------------------------- AI

/** The raw recording or picked file: parseExpenses converts it (16 kHz WAV, downscaled JPEG) itself. */
function toParseInput(input: CaptureInput): ParseInput {
  if (input.mode === 'text') return { kind: 'text', text: input.text };
  if (input.mode === 'voice') return { kind: 'audio', blob: input.blob };
  return { kind: 'image', blob: input.blob };
}

let draftSeq = 0;

/** parseExpenses already normalised the entry (whole cents ≥ 0, a valid minute, a 3-letter currency). */
function toDraft(p: ParsedEntry): Draft {
  return {
    key: `d${++draftSeq}`,
    amount: amountInputValue(p.amount_cents),
    description: p.description,
    categoryId: categoryIdFor(p.category),
    occurredAt: p.occurred_at,
    note: p.note ?? '',
    currency: p.currency,
    checked: true,
    repeat: p.repeat,
    mode: 'auto',
    split: splitDraftOf(p.amount_cents, p.split_with, p.owed_cents),
    items: itemDrafts(withKnownProducts(p.items ?? [])),
  };
}

// ---------------------------------------------------------------- on the device (no AI)

/** Every entry loaded on this device, for the category last used for the same thing. */
function pastEntries(): PastEntry[] {
  return months.value.flatMap((b) => b.entries);
}

/** Now, or on the day picked in the bills calendar (then it is a monthly bill, as the AI would read it). */
function localWhen(): { occurredAt: string; repeat: Cadence | null } {
  const now = toLocalMinute(new Date());
  const day = billDay.value;
  return day ? { occurredAt: `${day}T${now.slice(11)}`, repeat: 'monthly' } : { occurredAt: now, repeat: null };
}

function localDraft(p: { amountCents: number | null; description: string; categoryId: string | null; currency?: string | null }): Draft {
  return {
    key: `d${++draftSeq}`,
    amount: p.amountCents === null ? '' : amountInputValue(p.amountCents),
    description: p.description,
    categoryId: p.categoryId,
    note: '',
    currency: p.currency || currency.value,
    checked: true,
    mode: 'auto',
    split: NO_SPLIT,
    items: [],
    ...localWhen(),
  };
}

/**
 * "coffee 4" read on the device, or (no key) a payment's own merchant and amount; null when the AI
 * must read it. With a key and a connection, a simple line whose category is unknown (history and
 * the keyword map say nothing: "Manor 45") still goes to the AI, which knows more names than the map.
 */
function quickDraft(input: Extract<CaptureInput, { mode: 'text' }>): Draft | null {
  const past = pastEntries();
  const online = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (input.payment) {
    if (hasAiKey.value) return null;
    const merchant = input.payment.merchant.trim();
    // "EUR 12.50" or a payment that came as one line: the same reading as a typed one.
    const q = quickParse(paymentText(input.payment));
    const amountCents = q?.amountCents ?? parseAmount(input.payment.amount);
    if (!amountCents || !merchant) return null;
    const description = input.payment.amount ? merchant : (q?.description ?? merchant);
    const parsed = { description, head: description.toLowerCase(), place: null };
    return {
      ...localDraft({ amountCents, currency: q?.currency, description, categoryId: guessCategory(parsed, past, categories.value) }),
      occurredAt: input.payment.at,
      repeat: null,
    };
  }
  const q = quickParse(input.text);
  if (!q) return null;
  const categoryId = guessCategory(q, past, categories.value);
  if (categoryId === null && hasAiKey.value && online) return null;
  return localDraft({ amountCents: q.amountCents, currency: q.currency, description: pastSpelling(q.description, past), categoryId });
}

/**
 * No key and a line too rich to read here: the form, with the line as "What", its one number as
 * the amount and a category from the keyword map when a word names one. A payment keeps its time.
 */
function manualDraft(input: Extract<CaptureInput, { mode: 'text' }>): Draft {
  const text = input.text;
  const numbers = text.match(/\d+(?:['’]\d{3})*(?:[.,]\d{1,2})?/g) ?? [];
  const only = numbers.length === 1 ? (numbers[0] as string) : null;
  const words = (only ? text.replace(only, ' ') : text).replace(/\s+/g, ' ').trim().slice(0, 200);
  const description = words ? words[0]!.toLocaleUpperCase() + words.slice(1) : '';
  const categoryId = words ? guessCategory({ description, head: words.toLowerCase(), place: null }, [], categories.value) : null;
  const draft = localDraft({ amountCents: only ? parseAmount(only.replace(/['’]/g, '')) : null, description, categoryId });
  return input.payment ? { ...draft, occurredAt: input.payment.at, repeat: null } : draft;
}

function showLocal(input: CaptureInput, draft: Draft, origin: DraftOrigin): void {
  if (input.mode === 'text' && !input.payment && origin !== 'repeat') {
    restoreText = input.text;
    composerText.value = '';
  }
  capture.value = {
    kind: 'result',
    origin,
    input,
    transcript: '',
    drafts: [draft],
    editing: origin === 'manual' ? [draft.key] : [],
    before: null,
    fixing: null,
    saving: false,
    error: null,
  };
}

/** Voice or a receipt asked for without a key on this device: say what a key adds, nothing fails. */
export function askForKey(mode: 'voice' | 'photo'): void {
  if (capture.value.kind === 'idle') capture.value = { kind: 'nokey', mode };
}

/** A quick-repeat chip ("Coffee 4.20"): the confirm sheet, filled in, for now. */
export function repeatEntry(r: Repeat): void {
  if (capture.value.kind !== 'idle') return;
  const text = `${r.description} ${formatAmount(r.amountCents)}`;
  showLocal({ mode: 'text', text }, localDraft({ amountCents: r.amountCents, currency: r.currency, description: r.description, categoryId: r.categoryId }), 'repeat');
}

/** Who can turn speech into text when the fast model cannot hear: its own provider first, then Gemini, then OpenAI. */
export function pickTranscriber(fastProvider: ProviderId): { provider: ProviderId; key: string } | null {
  for (const provider of [fastProvider, 'gemini', 'openai'] as const) {
    const key = aiKeys.value[provider];
    if (key && canTranscribe(provider)) return { provider, key };
  }
  return null;
}

/** A question rather than an expense: leave the sheet and continue in the chat. */
function handOffToChat(question: string, depth: Depth, input?: CaptureInput): void {
  restoreText = null;
  // A kept capture is not in the composer: what is being typed there now stays.
  if (input?.keptId) void dropFromOutbox([input.keptId]);
  else composerText.value = '';
  capture.value = { kind: 'idle' };
  openChat(question, depth);
}

interface RunOptions {
  /** Read again by itself (back online): a failed connection leaves it kept, without a sheet. */
  quiet?: boolean;
}

async function run(input: CaptureInput, opts: RunOptions = {}): Promise<void> {
  inflight?.abort();
  inflight = null;
  // An explicit "/deep …" or "ask: …" never reaches the logging model. (A payment is never a question.)
  if (input.mode === 'text' && !input.payment) {
    const routed = routeText(input.text);
    if (routed) {
      handOffToChat(routed.question, routed.depth);
      return;
    }
  }
  const fast = resolveModel('fast');
  // Simple lines never wait for the AI; without a key, anything else is filled in by hand.
  if (input.mode === 'text') {
    const quick = quickDraft(input);
    if (quick) return showLocal(input, quick, 'quick');
    if (!fast) {
      // A question needs the AI: the chat says how to add a key (the line stays in the composer).
      if (!input.payment && /\?\s*$/.test(input.text)) {
        navigate('/chat');
        return;
      }
      return showLocal(input, manualDraft(input), 'manual');
    }
  }
  if (!fast) {
    capture.value = { kind: 'nokey', mode: input.mode === 'voice' ? 'voice' : 'photo' };
    releaseInput(input);
    return;
  }
  const ctrl = new AbortController();
  inflight = ctrl;
  capture.value = { kind: 'thinking', input };
  try {
    let parseInput = toParseInput(input);
    if (input.mode === 'voice' && !acceptsAudio(fast)) {
      const transcriber = pickTranscriber(fast.provider);
      if (!transcriber) throw new AiError('audio_unsupported', 'No key on this device can transcribe audio.');
      const wav = await audioPart(input.blob);
      if (wav.kind !== 'audio') throw new AiError('unknown', 'Could not prepare the recording.');
      const text = (await transcribe(transcriber.provider, transcriber.key, wav.data, { language: lang.value, signal: ctrl.signal })).trim();
      parseInput = { kind: 'text', text };
    }
    if (input.mode === 'photo') await productsSoon();
    const result = await parseExpenses(
      fast,
      parseInput,
      {
        // A capture kept offline is read as of when it was captured.
        now: new Date(input.at ?? Date.now()),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        currency: currency.value,
        language: lang.value,
        categories: categoryNames.value,
        products: products.value.map((p) => p.product),
        ...(billDay.value ? { billDay: billDay.value } : {}),
      },
      { signal: ctrl.signal },
    );
    if (inflight !== ctrl) return;
    inflight = null;
    const question = input.mode === 'voice' ? result.transcript : input.mode === 'text' ? input.text : '';
    const payment = input.mode === 'text' ? input.payment : undefined;
    if (result.intent === 'ask' && question && !payment) {
      handOffToChat(question, result.depth, input);
      return;
    }
    if (result.entries.length === 0) {
      capture.value = { kind: 'empty', input, transcript: result.transcript, reply: result.reply };
      return;
    }
    if (input.mode === 'text' && !payment) {
      restoreText = input.text;
      // A kept text is not in the composer any more: whatever is typed there now is left alone
      // (closing the sheet still gives the kept text back if the composer is empty).
      if (!input.keptId) composerText.value = '';
    }
    // A payment's time is known: it was when the card was tapped, whatever the AI made of it.
    // And one payment is one entry, whatever the AI read into a merchant's name.
    const parsed = payment ? result.entries.slice(0, 1) : result.entries;
    const drafts = parsed.map(toDraft).map((d) => (payment ? { ...d, occurredAt: payment.at, repeat: null } : d));
    capture.value = {
      kind: 'result',
      origin: 'ai',
      input,
      transcript: result.transcript,
      drafts,
      editing: [],
      before: null,
      fixing: null,
      saving: false,
      error: null,
    };
  } catch (err) {
    if (inflight !== ctrl) return;
    inflight = null;
    const code: AiErrorCode = err instanceof AiError ? err.code : 'unknown';
    // "aborted" is a cancel the person asked for: the sheet is already closed.
    if (code === 'aborted') return;
    if (opts.quiet && code === 'network') {
      // Still no connection: it stays kept for the next try, not straight away (no sheet flashing
      // on every return to Home while the network says it is up but cannot reach the provider).
      quietFailedAt = Date.now();
      releaseInput(input);
      capture.value = { kind: 'idle' };
      return;
    }
    capture.value = { kind: 'error', input, code };
  }
}

/** A receipt photographed for an entry already logged: only what it lists. Throws AiError. */
export async function readReceiptItems(photo: Blob): Promise<ItemDraft[]> {
  const fast = resolveModel('fast');
  if (!fast) throw new AiError('invalid_key', 'No AI key on this device.');
  await productsSoon();
  const result = await parseExpenses(
    fast,
    { kind: 'image', blob: photo },
    {
      now: new Date(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      currency: currency.value,
      language: lang.value,
      categories: categoryNames.value,
      products: products.value.map((p) => p.product),
    },
  );
  return itemDrafts(withKnownProducts(result.entries.flatMap((e) => e.items ?? [])));
}

// ---------------------------------------------------------------- result editing

function patchResult(fn: (s: ResultState) => ResultState): void {
  const s = capture.value;
  if (s.kind === 'result') capture.value = fn(s);
}

export function updateDraft(key: string, patch: Partial<Omit<Draft, 'key'>>): void {
  patchResult((s) => ({ ...s, error: null, drafts: s.drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)) }));
}

export function toggleDraft(key: string): void {
  patchResult((s) => ({ ...s, drafts: s.drafts.map((d) => (d.key === key ? { ...d, checked: !d.checked } : d)) }));
}

/** Edit mode for these drafts; the first edit remembers the values to go back to. */
function startEditing(s: ResultState, keys: readonly string[]): ResultState {
  const editing = [...new Set([...s.editing, ...keys])];
  return { ...s, editing, fixing: null, before: s.before ?? s.drafts.map((d) => ({ ...d })) };
}

/** A tap on one readout row: only that value opens; the rest stays as read. */
export function fixField(field: FixField): void {
  patchResult((s) => {
    const draft = s.drafts[0];
    if (!draft || s.drafts.length !== 1 || s.editing.length > 0) return s;
    return { ...s, fixing: { field, from: { ...draft } } };
  });
}

/** Back to the readout, keeping what was typed. */
export function doneFixing(): void {
  patchResult((s) => (s.fixing ? { ...s, fixing: null } : s));
}

/** Escape in an open row: the value it had when the row opened comes back. */
export function cancelFixing(): void {
  patchResult((s) => {
    const from = s.fixing?.from;
    if (!from) return s;
    return { ...s, fixing: null, drafts: s.drafts.map((d) => (d.key === from.key ? { ...from, checked: d.checked } : d)) };
  });
}

/** A category chip in an open row: that is the fix, so the row closes on it (two taps in all). */
export function pickCategory(key: string, categoryId: string | null): void {
  patchResult((s) => ({ ...s, error: null, fixing: null, drafts: s.drafts.map((d) => (d.key === key ? { ...d, categoryId } : d)) }));
}

export function editAll(): void {
  patchResult((s) => startEditing(s, s.drafts.map((d) => d.key)));
}

export function editDraft(key: string): void {
  patchResult((s) => (s.editing.includes(key) ? s : startEditing(s, [key])));
}

/** "Cancel" in edit mode: the parsed values come back (ticks stay as they are now). */
export function cancelEditing(): void {
  patchResult((s) => {
    const before = new Map((s.before ?? []).map((d) => [d.key, d]));
    const drafts = s.drafts.map((d) => {
      const old = before.get(d.key);
      return old ? { ...old, checked: d.checked } : d;
    });
    return { ...s, drafts, editing: [], before: null, fixing: null, error: null };
  });
}

function draftProblem(d: Draft): TKey | null {
  const cents = parseAmount(d.amount);
  if (cents === null || cents > 1_000_000_000) return 'capture.invalidAmount';
  if (!d.description.trim()) return 'capture.invalidWhat';
  if (!isValidMinute(d.occurredAt)) return 'capture.invalidWhen';
  // A bill is never split and has no receipt (neither is offered for one).
  return d.repeat ? null : (splitProblem(d.split) ?? itemsProblem(d.items));
}

export async function saveCapture(): Promise<boolean> {
  const s = capture.value;
  if (s.kind !== 'result' || s.saving) return false;
  const chosen = s.drafts.filter((d) => d.checked);
  if (chosen.length === 0) return false;
  for (const d of chosen) {
    const problem = draftProblem(d);
    if (problem) {
      capture.value = { ...startEditing(s, [d.key]), error: problem };
      return false;
    }
  }
  capture.value = { ...s, saving: true, error: null };
  const source: EntrySource = s.input.mode;
  const raw = s.input.mode === 'text' ? s.input.text : s.input.mode === 'voice' ? s.transcript : 'photo';
  const rawInput = raw ? raw.slice(0, 4000) : null;
  const today = todayLocal();
  const plain = chosen.filter((d) => !d.repeat);
  const recurring = chosen.filter((d) => d.repeat);
  // Saved drafts leave the sheet as they go, so a failure part-way never saves anything twice.
  const saved = new Set<string>();
  const logged: Logged = { entries: [], bills: [] };
  // Everything this save created, so one Undo can take it all back.
  const entryIds: string[] = [];
  const billIds: string[] = [];
  let queued = 0;
  try {
    if (plain.length > 0) {
      // Each entry carries this device's id: a retry of the same save is never stored twice.
      const entries: WaitingNewEntry[] = plain.map((d) => ({
        client_id: newClientId(),
        amount_cents: parseAmount(d.amount) ?? 0,
        currency: d.currency,
        description: d.description.trim(),
        // An explicit id (null = Other) and never a name as well: the API lets the id win anyway.
        category_id: d.categoryId,
        occurred_at: d.occurredAt,
        note: d.note.trim() || null,
        source,
        raw_input: rawInput,
        ...(d.fixed ? { fixed: true } : {}),
        ...splitFields(d.split),
        ...(itemsOf(d.items).length ? { items: itemsOf(d.items) } : {}),
      }));
      try {
        const res = await api.createEntries(entries);
        if (plain.some((d) => d.split.on)) void loadBalances();
        addEntries(res.entries, { fresh: true });
        // New names for the next receipt.
        if (plain.some((d) => d.items.length)) void loadProducts(true);
        for (const e of res.entries) {
          entryIds.push(e.id);
          logged.entries.push({ description: e.description, amount_cents: e.amount_cents, currency: e.currency });
        }
      } catch (err) {
        if (!isApiError(err) || err.code !== 'offline') throw err;
        // No connection: they wait on this device (shown as pending) and sync once it is back.
        await queueEntries(entries);
        queued = entries.length;
      }
      for (const d of plain) saved.add(d.key);
    }
    for (const d of recurring) {
      const day = d.occurredAt.slice(0, 10);
      const paid = day <= today;
      const { bill, entry } = await createBill({
        amount_cents: parseAmount(d.amount) ?? 0,
        currency: d.currency,
        description: d.description.trim(),
        category_id: d.categoryId,
        cadence: d.repeat as Cadence,
        first_due: day,
        mode: d.mode,
        // Its day has come: this one is paid, and the bill starts at the next.
        paid_at: paid ? d.occurredAt : null,
        source,
        raw_input: rawInput,
      });
      saved.add(d.key);
      billIds.push(bill.id);
      if (entry) entryIds.push(entry.id);
      logged.bills.push({ name: bill.description, next: bill.next_due, paid });
    }
  } catch {
    const now = capture.value;
    if (now.kind === 'result') {
      const left = now.drafts.filter((d) => !saved.has(d.key));
      capture.value = { ...now, drafts: left, editing: now.editing.filter((k) => !saved.has(k)), saving: false, error: 'capture.saveFailed' };
    }
    return false;
  }
  restoreText = null;
  releaseInput(s.input);
  capture.value = { kind: 'idle' };
  if (s.input.keptId) {
    void dropFromOutbox([s.input.keptId]);
    // The next capture kept offline, if any, opens once this sheet has gone.
    setTimeout(() => resumeKept(), 0);
  }
  // A queued payment leaves the queue once logged. Logged already: a failure here is not the person's problem.
  const paymentId = s.input.mode === 'text' ? s.input.payment?.id : null;
  if (paymentId) void clearPayment(paymentId).catch(() => undefined);
  if (queued > 0 && logged.entries.length === 0 && logged.bills.length === 0) {
    showToast({ text: queued === 1 ? t('capture.savedOffline') : t('capture.savedOfflineMany', { count: queued }) });
  } else {
    showToast({
      text: loggedText(logged, currency.value),
      actionLabel: t('entry.undo'),
      onAction: () => void undoSave(entryIds, billIds),
      duration: 6000,
    });
  }
  const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  return true;
}

/** What one save created, for its toast. */
export interface Logged {
  entries: Array<{ description: string; amount_cents: number; currency: string }>;
  bills: Array<{ name: string; next: string; paid: boolean }>;
}

/** "Coffee 4.00 logged", "Netflix saved · first on Thu 15 Oct", "3 logged". */
export function loggedText(logged: Logged, home: string): string {
  const { entries, bills } = logged;
  const entry = entries[0];
  const bill = bills[0];
  if (entries.length === 1 && bills.length === 0 && entry) {
    const amount = formatAmount(entry.amount_cents) + (entry.currency !== home ? ` ${entry.currency}` : '');
    return t('capture.logged', { name: clipName(entry.description), amount });
  }
  if (entries.length === 0 && bills.length === 1 && bill) {
    return t(bill.paid ? 'bills.savedPaid' : 'bills.saved', { name: clipName(bill.name), date: nextLabel(bill.next) });
  }
  if (entries.length === 0) return t('bills.savedMany', { count: bills.length });
  return t('capture.loggedMany', { count: entries.length + bills.length });
}

/**
 * Undo on the saved toast: deletes what that save created. A bill's first payment goes before the
 * bill (stopping a bill keeps what it paid). Each one leaves the screen as soon as it is gone, so a
 * failure part-way leaves the rest on screen as it is on the server.
 */
export async function undoSave(entryIds: readonly string[], billIds: readonly string[]): Promise<void> {
  // Already gone (deleted by hand, or on another device, within the toast's 6s): nothing to take back.
  const gone = (err: unknown) => {
    if (!(isApiError(err) && err.status === 404)) throw err;
  };
  try {
    for (const id of entryIds) {
      await api.deleteEntry(id).catch(gone);
      removeEntry(id);
    }
    for (const id of billIds) await deleteBill(id).catch(gone);
  } catch {
    showToast({ text: t('toast.error') });
  }
}

// ---------------------------------------------------------------- closing, retrying

export function closeCapture(): void {
  const s = capture.value;
  if (s.kind === 'idle') return;
  if (s.kind === 'recording') {
    void finishRecording(false);
    return;
  }
  if (s.kind === 'result' && s.saving) return;
  inflight?.abort();
  inflight = null;
  if (restoreText !== null && !composerText.value) composerText.value = restoreText;
  restoreText = null;
  const input = inputOf(s);
  // A kept capture that was read is done with; one that failed again stays kept (Discard drops it).
  if (input?.keptId) {
    if (s.kind === 'error') skippedKept.add(input.keptId);
    else void dropFromOutbox([input.keptId]);
  }
  releaseInput(input);
  capture.value = { kind: 'idle' };
}

/** "Discard" on an error: the note, photo or text is let go, kept copy included. */
export function discardCapture(): void {
  const s = capture.value;
  const keptId = inputOf(s)?.keptId;
  if (keptId) void dropFromOutbox([keptId]);
  closeCapture();
}

function keptInputOf(input: CaptureInput): KeptInput {
  if (input.mode === 'text') return { mode: 'text', text: input.text, ...(input.payment ? { payment: input.payment } : {}) };
  if (input.mode === 'voice') return { mode: 'voice', blob: input.blob, durationMs: input.durationMs, wave: input.wave };
  return { mode: 'photo', blob: input.blob };
}

/** "Keep for later" on a connection error: the raw capture waits on this device until it can be read. */
export async function keepForLater(): Promise<void> {
  const s = capture.value;
  if (s.kind !== 'error' || !s.input) return;
  const input = s.input;
  if (!input.keptId) {
    await keepCapture(keptInputOf(input), input.at ?? Date.now());
    // Kept, so it is not in the composer twice.
    if (input.mode === 'text' && composerText.value.trim() === input.text) composerText.value = '';
  }
  if (capture.value !== s) return;
  if (input.keptId) skippedKept.add(input.keptId);
  restoreText = null;
  releaseInput(input);
  capture.value = { kind: 'idle' };
  showToast({ text: t('capture.kept') });
}

function inputOfKept(k: KeptCapture): CaptureInput {
  const origin: KeptOrigin = { keptId: k.id, at: k.at };
  const i = k.input;
  if (i.mode === 'photo') return { ...i, thumbUrl: URL.createObjectURL(i.blob), ...origin };
  return { ...i, ...origin };
}

/**
 * Reads the oldest kept capture again (back online, or the "Waiting" pill tapped) and opens the
 * normal confirm sheet. By itself it skips those whose error sheet was closed this session and
 * stays quiet when there is still no connection; `manual` tries them all and says what happened.
 */
export function resumeKept(opts: { manual?: boolean; online?: boolean } = {}): boolean {
  if (capture.value.kind !== 'idle') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  // By itself, a try that just failed waits a little; the 'online' event always tries.
  if (!opts.manual && !opts.online && Date.now() - quietFailedAt < QUIET_RETRY_MS) return false;
  const next = keptCaptures.value.find((k) => opts.manual || !skippedKept.has(k.id));
  if (!next) return false;
  skippedKept.delete(next.id);
  void run(inputOfKept(next), { quiet: !opts.manual });
  return true;
}

/** "Try again": re-send the same input; for voice/photo with nothing found, capture anew; typed text goes back to the composer. */
export function retryCapture(): void {
  const s = capture.value;
  if (s.kind !== 'error' && s.kind !== 'empty') return;
  const input = s.input;
  // Captured anew: the kept one is done with.
  if (input?.keptId && s.kind === 'empty' && input.mode !== 'text') void dropFromOutbox([input.keptId]);
  if (!input || (s.kind === 'empty' && input.mode === 'voice')) {
    capture.value = { kind: 'idle' };
    void startRecording();
    return;
  }
  // Typed words with no amount would come back empty again: hand them back to be added to.
  if (s.kind === 'empty' && input.mode === 'text') {
    typeInstead();
    return;
  }
  if (s.kind === 'empty' && input.mode === 'photo') {
    releaseInput(input);
    capture.value = { kind: 'idle' };
    photoPickRequest.value++;
    return;
  }
  void run(input);
}

/** "Type it": close and put the text (or the transcript) into the composer. */
export function typeInstead(): void {
  const s = capture.value;
  if (s.kind === 'nokey') {
    capture.value = { kind: 'idle' };
    composerFocusRequest.value++;
    return;
  }
  if (s.kind !== 'empty' && s.kind !== 'error') return;
  const text = s.input?.mode === 'text' ? s.input.text : s.kind === 'empty' ? s.transcript : '';
  if (s.input?.keptId) void dropFromOutbox([s.input.keptId]);
  restoreText = null;
  releaseInput(s.input);
  capture.value = { kind: 'idle' };
  composerText.value = text;
  composerFocusRequest.value++;
}
