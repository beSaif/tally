/**
 * Prompts, media prep and response parsing for expense capture and "Ask your data" (docs/SPEC.md §7),
 * provider-neutral: requests are built as a GenerateRequest and sent with `generate` from ./ai/client,
 * so Gemini, OpenAI and Anthropic all work. (The file keeps its name from the Gemini-only days.)
 *
 * - parseExpenses prepares media itself (audio → 16 kHz mono WAV, photo → JPEG ≤ 1600 px), so the
 *   caller may pass the raw recording or the picked file; blobs that are already prepared are sent as is.
 * - The same fast logging call also classifies the text: intent "log" or "ask" (a question about
 *   their money, which the caller hands to the chat) and, for questions, a depth hint. No extra request.
 * - Every failure surfaces as an AiError (also exported as GeminiError): the UI localises `code`.
 */
import type { Cadence, EntryItem } from '@shared/api';
import { CADENCES } from '@shared/bills';
import { isValidMinute, toLocalMinute, weekdayOf } from '@shared/dates';
import { normalizeItems } from '@shared/items';
import { formatAmount } from '@shared/money';
import { cleanName } from '@shared/split';
import { geminiParseSchema, type GeminiParseRaw } from '@shared/schemas';
import { blobToWav16k } from './audio';
import { downscaleToJpeg, isDownscaledJpeg } from './image';
import { checkKey as checkProviderKey, generate } from './ai/client';
import { AiError, type AiErrorCode, type GenerateRequest, type JsonSchema, type KeyCheck, type Part, type ResolvedModel } from './ai/types';

/** @deprecated kept for older imports; use AiError / AiErrorCode from ./ai/types. */
export { AiError as GeminiError } from './ai/types';
export type GeminiErrorCode = AiErrorCode;

export type Lang = 'en' | 'fr';
export type ParseContext = {
  now: Date;
  timeZone: string;
  currency: string;
  language: Lang;
  categories: string[];
  /** A day the person picked in the bills calendar ('YYYY-MM-DD'): what they say is a bill due then. */
  billDay?: string;
  /** Products bought before: the same thing keeps the same name. */
  products?: readonly string[];
};
export type ParsedEntry = {
  amount_cents: number;
  currency: string;
  description: string;
  category: string | null;
  occurred_at: string;
  note: string | null;
  confidence: number;
  /** A bill that comes back on this beat; null for a one-off expense. */
  repeat: Cadence | null;
  /** Who owes the person the rest of a shared cost ("half for Marc"); null when nobody does. */
  split_with: string | null;
  /** What `split_with` owes, in whole cents of `currency`; 0 without split_with. */
  owed_cents: number;
  /** What the receipt lists; missing without one. */
  items?: EntryItem[];
};
export type Depth = 'quick' | 'deep';
export type ParseResult = {
  transcript: string;
  entries: ParsedEntry[];
  reply: string | null;
  /** "ask": the person is asking about their money, not logging (entries is then empty). */
  intent: 'log' | 'ask';
  /** For an "ask": whether answering needs analysis. */
  depth: Depth;
};
export type ParseInput = { kind: 'text'; text: string } | { kind: 'audio'; blob: Blob } | { kind: 'image'; blob: Blob };
export type AskContext = ParseContext & {
  periodLabel: string;
  from: string;
  to: string;
  totalCents: number;
  byCategory: Array<{ name: string; totalCents: number }>;
  entries: Array<{
    occurred_at: string;
    amount_cents: number;
    currency: string;
    /** What it counts for in `currency` of the context, when paid in another one (Entry.home_cents). */
    home_cents?: number | null;
    description: string;
    category: string | null;
    note: string | null;
  }>;
};
/** §7.3: receipts go out as JPEG, longest side 1600 px, quality 0.85. */
export const PHOTO_MAX_SIDE = 1600;
export const PHOTO_QUALITY = 0.85;
/** §7.5: entry lines sent along with a question; the rest is summarised as "…and N more". */
export const ASK_MAX_ENTRIES = 400;

const AUDIO_PROMPT = 'Transcribe and extract the expenses.';
const PHOTO_PROMPT = 'This is a receipt. Extract the expense(s).';
// Server limits (newEntrySchema): anything longer would only fail later, when the person taps Save.
const MAX_DESCRIPTION_LENGTH = 200;
const MAX_NOTE_LENGTH = 500;
const MAX_NAME_LENGTH = 40;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
const LANGUAGE_NAMES: Record<Lang, string> = { en: 'English', fr: 'French' };
const WAV_TYPES = new Set(['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave']);

/** One receipt line (shared with the conversion of old notes, convert.ts). */
export const ITEM_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    product: { type: 'string' },
    quantity: { type: 'number' },
    unit: { type: 'string', enum: ['pcs', 'kg', 'l'] },
    price: { type: 'number', nullable: true },
    fresh: { type: 'boolean' },
    lasts_days: { type: 'integer' },
  },
  required: ['name', 'product', 'quantity', 'unit', 'price', 'fresh', 'lasts_days'],
  propertyOrdering: ['name', 'product', 'quantity', 'unit', 'price', 'fresh', 'lasts_days'],
};

export const ITEM_RULES: readonly string[] = [
  '- name: the item as printed ("M-Drink Milch 1L").',
  '- product: what it is in plain words, without brand, shop or pack size, singular, the same for every shop: "M-Drink Milch 1L" and "Coop Vollmilch" are both "Milk". In the person\'s language.',
  '- quantity and unit: how many packs ("pcs"); "kg" only for goods weighed at the till (1.234 kg of bananas). A pack size is not a quantity: one 500 g pasta is 1 pcs.',
  '- fresh: true when it does not keep for a month (milk, bread, fruit, vegetables, fresh meat), false for what does (rice, pasta, frozen, cleaning, drinks).',
  '- lasts_days: about how many days one person takes to use up the whole line before buying it again: 2 milk 8, toast 7, pasta 20, olive oil 90, shampoo 90, a spice 300, shoe polish 700. 0 for what is not used up (a lamp, scissors).',
];

/** Products the person already has, for the model to reuse word for word. */
export function productsLine(products: readonly string[] | undefined): string[] {
  const list = (products ?? []).slice(0, 300).map(oneLine).filter(Boolean);
  return list.length ? [`- Products bought before; when an item is one of these, use exactly that product name: ${list.join(', ')}.`] : [];
}

/** §7.4 response schema (OpenAPI subset) plus intent/depth, shared by all providers. */
export const PARSE_RESPONSE_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    transcript: { type: 'string' },
    entries: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          amount: { type: 'number' },
          currency: { type: 'string' },
          description: { type: 'string' },
          category: { type: 'string' },
          occurred_at: { type: 'string' },
          note: { type: 'string', nullable: true },
          confidence: { type: 'number' },
          repeat: { type: 'string', enum: ['none', 'weekly', 'monthly', 'quarterly', 'yearly'] },
          split_with: { type: 'string', nullable: true },
          owed: { type: 'number', nullable: true },
          items: { type: 'array', items: ITEM_SCHEMA },
        },
        required: ['amount', 'currency', 'description', 'category', 'occurred_at', 'confidence'],
        propertyOrdering: ['amount', 'currency', 'description', 'category', 'occurred_at', 'note', 'confidence', 'repeat', 'split_with', 'owed', 'items'],
      },
    },
    reply: { type: 'string', nullable: true },
    intent: { type: 'string', enum: ['log', 'ask'] },
    depth: { type: 'string', enum: ['quick', 'deep'] },
  },
  required: ['transcript', 'entries'],
  // Transcript first: with thinking off, writing the words down before extracting helps audio accuracy.
  propertyOrdering: ['transcript', 'entries', 'reply', 'intent', 'depth'],
};


// ---------------------------------------------------------------- small helpers

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Cuts at `max` UTF-16 units (what the server counts) without splitting a surrogate pair. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = max - 1;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return `${text.slice(0, cut).trimEnd()}…`;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new AiError('aborted', 'Request cancelled.');
}

/** Anything that is not an AiError (an unreadable blob, a bug) still reaches the UI as one. */
function toAiError(err: unknown, signal: AbortSignal | undefined): AiError {
  if (err instanceof AiError) return err;
  if (signal?.aborted || isAbortError(err)) return new AiError('aborted', 'Request cancelled.');
  return new AiError('unknown', oneLine(err instanceof Error && err.message ? err.message : 'AI request failed.').slice(0, 300));
}

function emptyToNull(text: string | null): string | null {
  const trimmed = (text ?? '').trim();
  return trimmed ? trimmed : null;
}

/** 'audio/webm;codecs=opus' → 'audio/webm' (Gemini expects a bare media type). */
function bareMime(type: string): string {
  return (type.split(';')[0] ?? '').trim().toLowerCase();
}

function languageName(lang: Lang): string {
  return LANGUAGE_NAMES[lang] ?? LANGUAGE_NAMES.en;
}

// ---------------------------------------------------------------- request building

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  // Chunked: spreading megabytes into String.fromCharCode would overflow the argument limit.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

type Media = { blob: Blob; mimeType: string };

async function prepareAudio(blob: Blob): Promise<Media> {
  if (WAV_TYPES.has(bareMime(blob.type))) return { blob, mimeType: 'audio/wav' };
  try {
    return { blob: await blobToWav16k(blob), mimeType: 'audio/wav' };
  } catch {
    // §7.3: when this browser cannot decode the recording, Gemini gets the original container.
    return { blob, mimeType: bareMime(blob.type) || 'audio/webm' };
  }
}

async function prepareImage(blob: Blob): Promise<Media> {
  if (isDownscaledJpeg(blob)) return { blob, mimeType: 'image/jpeg' };
  try {
    return { blob: await downscaleToJpeg(blob, PHOTO_MAX_SIDE, PHOTO_QUALITY), mimeType: 'image/jpeg' };
  } catch {
    // Not decodable here (e.g. HEIC on a browser without a decoder): Gemini reads most formats itself.
    return { blob, mimeType: bareMime(blob.type) || 'image/jpeg' };
  }
}

async function mediaPart(kind: 'audio' | 'image', media: Media): Promise<Part> {
  return { kind, mimeType: media.mimeType, data: await blobToBase64(media.blob) };
}

/** A photo as a downscaled JPEG part (what the parse call sends too). */
export async function imagePart(blob: Blob): Promise<Part> {
  return mediaPart('image', await prepareImage(blob));
}

/** The recording as a 16 kHz WAV part (also what a separate transcriber is given). */
export async function audioPart(blob: Blob): Promise<Part> {
  return mediaPart('audio', await prepareAudio(blob));
}

async function userParts(input: ParseInput): Promise<Part[]> {
  switch (input.kind) {
    case 'text':
      return [{ kind: 'text', text: input.text }];
    case 'audio':
      return [await audioPart(input.blob), { kind: 'text', text: AUDIO_PROMPT }];
    case 'image':
      return [await mediaPart('image', await prepareImage(input.blob)), { kind: 'text', text: PHOTO_PROMPT }];
  }
}

/** "Monday 2026-10-05 14:30 (Europe/Zurich)": device-local wall clock, like every occurred_at. */
function nowLine(ctx: ParseContext): string {
  const minute = toLocalMinute(ctx.now);
  return `${WEEKDAYS[ctx.now.getDay()] ?? ''} ${minute.slice(0, 10)} ${minute.slice(11)} (${ctx.timeZone})`;
}

/** §7.4 system instruction with now, time zone, currency, language and categories filled in. */
export function buildParseSystemInstruction(ctx: ParseContext): string {
  const categories = ctx.categories.map(oneLine).filter(Boolean).join(', ') || '(none)';
  return [
    'You turn what a person typed, said, or photographed into expense entries.',
    `Now: ${nowLine(ctx)}. Currency: ${ctx.currency}. The person's language: ${languageName(ctx.language)}.`,
    `Categories (use exactly one of these names, or "Other"): ${categories}.`,
    'Rules:',
    '- Return one entry per purchase. "groceries 23.40, coffee 4 and the train 22.80" is three entries.',
    `- amount is the number the person pays, in ${ctx.currency}, as a decimal number. Words like "forty-two" are numbers. If they say an amount was split ("we split it", "half each"), amount is their share and note states the total.`,
    '- split_with and owed: when the person paid for someone who owes them the rest ("dinner 92, half for Marc", "Marc owes me 30 of it", "dîner 92, moitié pour Marc"), split_with is that person\'s name as said and owed is what they owe, in the same currency; amount is then only the person\'s own share (92 half for Marc: amount 46, owed 46). Otherwise split_with is null and owed is 0. "We split it" or "half each" without anyone owing them: no split_with.',
    '- If another currency is named, keep that currency code in "currency" and mention it in the note.',
    '- description: short, specific, Title Case for names ("Migros lunch", "TPG ticket", "Dinner, Bains des Pâquis"); no amounts, no dates.',
    '- occurred_at: ISO local "YYYY-MM-DDTHH:MM". Resolve "yesterday", "this morning", "Saturday". Default to now. Receipts: use the printed date/time if legible.',
    '- category: the best match from the list; otherwise "Other".',
    '- note: only useful extras (split, who with, half fare); else null. What a receipt lists goes in items, not here.',
    '- A receipt is one entry with its lines in items, in the printed order: every line, none left out. Without a receipt, items is [] (unless they name what they bought in one shop: "Coop 12: milk 3.40, bread 4").',
    ...ITEM_RULES.map((r) => r.replace('- ', '- items: ')),
    '- items: price is what the whole line costs (2 x 1.70 is 3.40), after a discount printed for that line; null when it cannot be read, never a guess. A discount on the whole receipt is its own line with a negative price. Totals, VAT, payment, change and loyalty points are not items.',
    ...productsLine(ctx.products).map((r) => r.replace('- ', '- items: ')),
    '- confidence: 0..1 for the whole entry.',
    '- repeat: "weekly", "monthly", "quarterly" or "yearly" when the person says it comes back on that beat ("every month", "each year", "every 3 months", rent, a subscription they name as monthly); otherwise "none".',
    '- For a repeating bill, occurred_at is the day it is due next: "Netflix 18.90 every month on the 15th" said before the 15th is due on the 15th of this month, after it on the 15th of next month. Without a day, now.',
    '- transcript: the verbatim words for audio; the input text for text; "" for images.',
    '- intent: "log" for an expense to record (the usual case). "ask" when the person is asking about their money (a question, a request for analysis or advice) rather than logging an expense; then entries is [] and reply is empty. Photos are always "log".',
    '- depth (only matters for "ask"; otherwise "quick"): "quick" when the answer is a fact read from the data: a total, a count, a biggest/smallest, a list, one category or one period ("how much on dining this month?", "what did I spend yesterday?", "where do I spend the most?", "biggest expense in October?"). "deep" only when it needs judgement or several steps: why, comparing periods, trends or patterns, advice, where to save or cut, budgeting, forecasting ("where can I save money?", "why was October higher?", "how can I spend less on food?"). When unsure, "quick".',
    "- If nothing is an expense, return entries: [] and a one-sentence reply in the person's language saying what was missing.",
    ...(ctx.billDay
      ? [
          `The person picked ${WEEKDAYS[weekdayOf(ctx.billDay)] ?? ''} ${ctx.billDay} in their bills calendar: what they say is a bill due that day. Use that day for occurred_at, and repeat "monthly" unless they name another beat, or "none" if they say it is just once.`,
        ]
      : []),
  ].join('\n');
}

/** Provider-neutral request for a parse (§7.3/§7.4): fast and cheap, so thinking stays off. */
export async function buildParseRequest(input: ParseInput, ctx: ParseContext): Promise<GenerateRequest> {
  return {
    system: buildParseSystemInstruction(ctx),
    messages: [{ role: 'user', parts: await userParts(input) }],
    temperature: 0.2,
    json: { schema: PARSE_RESPONSE_SCHEMA },
    thinking: 'off',
    // A long receipt is a long answer: more than some providers allow by default.
    ...(input.kind === 'image' ? { maxTokens: 8192 } : {}),
  };
}

type AskEntry = AskContext['entries'][number];

function entryLine(entry: AskEntry, other: string, currency: string): string {
  const converted = entry.currency !== currency && entry.home_cents != null ? ` (≈ ${formatAmount(entry.home_cents)} ${currency})` : '';
  const fields = [
    entry.occurred_at.replace('T', ' '),
    `${formatAmount(entry.amount_cents)} ${entry.currency}${converted}`,
    oneLine(entry.category ?? '') || other,
    oneLine(entry.description),
  ];
  const note = oneLine(entry.note ?? '');
  return fields.join(' · ') + (note ? ` | ${note}` : '');
}

/** §7.5 system instruction: period, total, per-category totals and up to 400 entries, newest first. */
export function buildAskSystemInstruction(ctx: AskContext): string {
  const fr = ctx.language === 'fr';
  const other = fr ? 'Autre' : 'Other';
  const none = fr ? '(aucune)' : '(none)';
  const sorted = [...ctx.entries].sort((a, b) => (a.occurred_at < b.occurred_at ? 1 : a.occurred_at > b.occurred_at ? -1 : 0));
  const shown = sorted.slice(0, ASK_MAX_ENTRIES);
  const hidden = sorted.length - shown.length;
  const lines = [
    `You answer questions about a person's expenses. Answer in ${languageName(ctx.language)} in one or two short sentences with exact amounts in ${ctx.currency} (format ${formatAmount(128460)}). Only use the data below. If the data cannot answer, say so.`,
    // Not in §7.5's text, but "yesterday" or "this week" cannot be answered without today's date.
    `Now: ${nowLine(ctx)}.`,
    `Period: ${oneLine(ctx.periodLabel)} (${ctx.from}..${ctx.to}). Total: ${formatAmount(ctx.totalCents)} ${ctx.currency}.`,
    'By category:',
    ...(ctx.byCategory.length ? ctx.byCategory.map((c) => `- ${oneLine(c.name) || other} ${formatAmount(c.totalCents)} ${ctx.currency}`) : [none]),
    'Entries (date time amount category description | note):',
    ...(shown.length ? shown.map((entry) => entryLine(entry, other, ctx.currency)) : [none]),
  ];
  if (hidden > 0) lines.push(fr ? `…et ${hidden} de plus` : `…and ${hidden} more`);
  return lines.join('\n');
}

/** Request for "Ask your data" (§7.5): plain text out, temperature 0.3, thinking off. */
export function buildAskRequest(question: string, ctx: AskContext): GenerateRequest {
  return {
    system: buildAskSystemInstruction(ctx),
    messages: [{ role: 'user', parts: [{ kind: 'text', text: question.trim() }] }],
    temperature: 0.3,
    thinking: 'off',
  };
}

// ---------------------------------------------------------------- response parsing

/** The model's JSON, tolerating ```json fences and stray prose around the object. */
export function parseModelJson(text: string): unknown {
  const trimmed = text.trim();
  const attempts = [trimmed];
  const fenced = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  if (fenced?.[1] !== undefined) attempts.push(fenced[1]);
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start !== -1 && end > start) attempts.push(trimmed.slice(start, end + 1));
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt) as unknown;
    } catch {
      // Try the next reading.
    }
  }
  throw new AiError('bad_response', 'The AI answered something that is not valid JSON.');
}

function toConfidence(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : undefined;
}

/**
 * Leniency the shared schema does not express: a confidence outside 0..1 is clamped rather than
 * failing the whole answer, and null for a defaulted string field means "missing".
 */
function relaxModelJson(json: unknown): unknown {
  if (!isRecord(json)) return json;
  const out: Record<string, unknown> = { ...json };
  if (out.transcript === null) delete out.transcript;
  // Unknown intent/depth values fall back to the defaults (log, quick) instead of failing the answer.
  if (out.intent !== 'log' && out.intent !== 'ask') delete out.intent;
  if (out.depth !== 'quick' && out.depth !== 'deep') delete out.depth;
  if (Array.isArray(out.entries)) {
    out.entries = out.entries.map((entry: unknown) => {
      if (!isRecord(entry)) return entry;
      const relaxed: Record<string, unknown> = { ...entry };
      for (const field of ['currency', 'description', 'occurred_at', 'repeat', 'split_with', 'owed']) if (relaxed[field] === null) delete relaxed[field];
      const confidence = toConfidence(relaxed.confidence);
      if (confidence === undefined) delete relaxed.confidence;
      else relaxed.confidence = confidence;
      return relaxed;
    });
  }
  return out;
}

function normalizeCurrency(code: string, fallback: string): string {
  const upper = code.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(upper) ? upper : fallback;
}

function fold(text: string): string {
  return text.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** The person's own spelling of the category the model named (case-, space- and accent-insensitive); else null ("Other"). */
export function matchCategory(name: string | null, categories: readonly string[]): string | null {
  const wanted = (name ?? '').trim();
  if (!wanted) return null;
  const lower = wanted.toLowerCase();
  const exact = categories.find((c) => c.trim().toLowerCase() === lower);
  if (exact !== undefined) return exact;
  const folded = fold(wanted);
  return categories.find((c) => fold(c) === folded) ?? null;
}

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * A valid 'YYYY-MM-DDTHH:MM' is kept; seconds are truncated (as is a zone suffix, which the model
 * adds out of habit although it is told to write local time); a bare date keeps the current time
 * of day; anything else becomes now.
 */
export function normalizeOccurredAt(value: string, now: Date): string {
  const nowMinute = toLocalMinute(now);
  const match = DATE_TIME.exec(value.trim());
  const day = match?.[1];
  if (!day) return nowMinute;
  const candidate = `${day}T${match?.[2] ?? nowMinute.slice(11)}`;
  return isValidMinute(candidate) ? candidate : nowMinute;
}

type RawEntry = GeminiParseRaw['entries'][number];

function normalizeCadence(value: string | null): Cadence | null {
  const v = (value ?? '').trim().toLowerCase();
  return (CADENCES as readonly string[]).includes(v) ? (v as Cadence) : null;
}

function normalizeEntry(entry: RawEntry, ctx: ParseContext): ParsedEntry {
  const occurredAt = normalizeOccurredAt(entry.occurred_at, ctx.now);
  const items = normalizeItems(entry.items);
  return {
    amount_cents: Math.round(entry.amount * 100),
    currency: normalizeCurrency(entry.currency, ctx.currency),
    description: clip(oneLine(entry.description), MAX_DESCRIPTION_LENGTH) || (ctx.language === 'fr' ? 'Dépense' : 'Expense'),
    category: matchCategory(entry.category, ctx.categories),
    // A day picked in the calendar is the day, whatever the model made of it.
    occurred_at: ctx.billDay ? `${ctx.billDay}T${occurredAt.slice(11)}` : occurredAt,
    note: emptyToNull(clip(oneLine(entry.note ?? ''), MAX_NOTE_LENGTH)),
    confidence: Number.isFinite(entry.confidence) ? Math.min(1, Math.max(0, entry.confidence)) : 0.5,
    repeat: normalizeCadence(entry.repeat),
    ...normalizeSplit(entry),
    ...(items.length ? { items } : {}),
  };
}

/** A name and a positive amount owed, or no split at all. */
function normalizeSplit(entry: RawEntry): { split_with: string | null; owed_cents: number } {
  const name = cleanName(entry.split_with);
  const owed = Math.round((entry.owed ?? 0) * 100);
  return name && owed > 0 ? { split_with: clip(name, MAX_NAME_LENGTH), owed_cents: owed } : { split_with: null, owed_cents: 0 };
}

/** Validated model output → what the UI shows (rules in docs/SPEC.md §7.1/§7.4). */
export function normalizeParsed(raw: GeminiParseRaw, ctx: ParseContext): ParseResult {
  return {
    transcript: raw.transcript.trim(),
    entries: raw.entries.map((entry) => normalizeEntry(entry, ctx)),
    reply: emptyToNull(raw.reply),
    intent: raw.intent,
    depth: raw.depth,
  };
}

/** Model text → validated, normalised ParseResult. Unreadable JSON or an unexpected shape → bad_response. */
export function parseResponseText(text: string, ctx: ParseContext): ParseResult {
  const result = geminiParseSchema.safeParse(relaxModelJson(parseModelJson(text)));
  if (!result.success) {
    const issue = result.error.issues[0];
    const where = issue && issue.path.length > 0 ? issue.path.map(String).join('.') : 'answer';
    throw new AiError('bad_response', `The AI's answer has an unexpected shape (${where}: ${issue?.message ?? 'invalid'}).`);
  }
  return normalizeParsed(result.data, ctx);
}

// ---------------------------------------------------------------- public API (§7.6)

/** @deprecated use `checkKey(provider, key, model)` from ./ai/client. Kept until KeyField switches. */
export async function checkKey(cfg: { apiKey: string; model: string }, opts: { signal?: AbortSignal } = {}): Promise<KeyCheck> {
  return checkProviderKey('gemini', cfg.apiKey, cfg.model, opts);
}

/** Text, voice or receipt → entries, plus intent/depth (§7.1–§7.4). Throws AiError. */
export async function parseExpenses(model: ResolvedModel, input: ParseInput, ctx: ParseContext, opts: { signal?: AbortSignal } = {}): Promise<ParseResult> {
  const { signal } = opts;
  try {
    throwIfAborted(signal);
    const result = await generate(model, await buildParseRequest(input, ctx), opts);
    return parseResponseText(result.text, ctx);
  } catch (err) {
    throw toAiError(err, signal);
  }
}

/** "Ask your data" (§7.5): the trimmed plain-text answer. Throws AiError. */
export async function askData(model: ResolvedModel, question: string, ctx: AskContext, opts: { signal?: AbortSignal } = {}): Promise<string> {
  const { signal } = opts;
  try {
    throwIfAborted(signal);
    return (await generate(model, buildAskRequest(question, ctx), opts)).text.trim();
  } catch (err) {
    throw toAiError(err, signal);
  }
}
