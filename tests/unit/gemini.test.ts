import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateRequest, ResolvedModel } from '@app/lib/ai/types';

const generateMock = vi.fn<(model: ResolvedModel, req: GenerateRequest, opts?: unknown) => Promise<{ text: string; toolCalls: [] }>>();
const checkKeyMock = vi.fn();
vi.mock('@app/lib/ai/client', () => ({
  generate: (model: ResolvedModel, req: GenerateRequest, opts?: unknown) => generateMock(model, req, opts),
  checkKey: (...args: unknown[]) => checkKeyMock(...args),
}));

import {
  GeminiError,
  PARSE_RESPONSE_SCHEMA,
  blobToBase64,
  buildParseSystemInstruction,
  checkKey,
  matchCategory,
  normalizeOccurredAt,
  parseExpenses,
  parseResponseText,
  type ParseContext,
} from '@app/lib/gemini';
import { AiError } from '@app/lib/ai/types';
import { downscaleToJpeg } from '@app/lib/image';
import { encodeWav } from '@app/lib/audio';

const MODEL: ResolvedModel = { provider: 'openai', model: 'gpt-5-mini', key: 'sk-test' };

// Local wall-clock time, so the expectations hold in any TZ the tests run in. 5 Oct 2026 is a Monday.
const NOW = new Date(2026, 9, 5, 14, 30, 45);
const CTX: ParseContext = {
  now: NOW,
  timeZone: 'Europe/Zurich',
  currency: 'CHF',
  language: 'en',
  categories: ['Groceries', 'Dining', 'Transport', 'Santé'],
};

const EXPECTED_INSTRUCTION = [
  'You turn what a person typed, said, or photographed into expense entries.',
  "Now: Monday 2026-10-05 14:30 (Europe/Zurich). Currency: CHF. The person's language: English.",
  'Categories (use exactly one of these names, or "Other"): Groceries, Dining, Transport, Santé.',
  'Rules:',
  '- Return one entry per purchase. "groceries 23.40, coffee 4 and the train 22.80" is three entries.',
  '- amount is the number the person pays, in CHF, as a decimal number. Words like "forty-two" are numbers. If they say an amount was split ("we split it", "half each"), amount is their share and note states the total.',
  '- split_with and owed: when the person paid for someone who owes them the rest ("dinner 92, half for Marc", "Marc owes me 30 of it", "dîner 92, moitié pour Marc"), split_with is that person\'s name as said and owed is what they owe, in the same currency; amount is then only the person\'s own share (92 half for Marc: amount 46, owed 46). Otherwise split_with is null and owed is 0. "We split it" or "half each" without anyone owing them: no split_with.',
  '- If another currency is named, keep that currency code in "currency" and mention it in the note.',
  '- description: short, specific, Title Case for names ("Migros lunch", "TPG ticket", "Dinner, Bains des Pâquis"); no amounts, no dates.',
  '- occurred_at: ISO local "YYYY-MM-DDTHH:MM". Resolve "yesterday", "this morning", "Saturday". Default to now. Receipts: use the printed date/time if legible.',
  '- category: the best match from the list; otherwise "Other".',
  '- note: only useful extras (split, who with, half fare); else null. What a receipt lists goes in items, not here.',
  '- A receipt is one entry with its lines in items, in the printed order: every line, none left out. Without a receipt, items is [] (unless they name what they bought in one shop: "Coop 12: milk 3.40, bread 4").',
  '- items: name: the item as printed ("M-Drink Milch 1L").',
  '- items: product: what it is in plain words, without brand, shop or pack size, singular, the same for every shop: "M-Drink Milch 1L" and "Coop Vollmilch" are both "Milk". In the person\'s language.',
  '- items: quantity and unit: how many packs ("pcs"); "kg" only for goods weighed at the till (1.234 kg of bananas). A pack size is not a quantity: one 500 g pasta is 1 pcs.',
  '- items: fresh: true when it does not keep for a month (milk, bread, fruit, vegetables, fresh meat), false for what does (rice, pasta, frozen, cleaning, drinks).',
  '- items: lasts_days: about how many days one person takes to use up the whole line before buying it again: 2 milk 8, toast 7, pasta 20, olive oil 90, shampoo 90, a spice 300, shoe polish 700. 0 for what is not used up (a lamp, scissors).',
  '- items: price is what the whole line costs (2 x 1.70 is 3.40), after a discount printed for that line; null when it cannot be read, never a guess. A discount on the whole receipt is its own line with a negative price. Totals, VAT, payment, change and loyalty points are not items.',
  '- confidence: 0..1 for the whole entry.',
  '- repeat: "weekly", "monthly", "quarterly" or "yearly" when the person says it comes back on that beat ("every month", "each year", "every 3 months", rent, a subscription they name as monthly); otherwise "none".',
  '- For a repeating bill, occurred_at is the day it is due next: "Netflix 18.90 every month on the 15th" said before the 15th is due on the 15th of this month, after it on the 15th of next month. Without a day, now.',
  '- transcript: the verbatim words for audio; the input text for text; "" for images.',
  '- intent: "log" for an expense to record (the usual case). "ask" when the person is asking about their money (a question, a request for analysis or advice) rather than logging an expense; then entries is [] and reply is empty. Photos are always "log".',
  '- depth (only matters for "ask"; otherwise "quick"): "quick" when the answer is a fact read from the data: a total, a count, a biggest/smallest, a list, one category or one period ("how much on dining this month?", "what did I spend yesterday?", "where do I spend the most?", "biggest expense in October?"). "deep" only when it needs judgement or several steps: why, comparing periods, trends or patterns, advice, where to save or cut, budgeting, forecasting ("where can I save money?", "why was October higher?", "how can I spend less on food?"). When unsure, "quick".',
  "- If nothing is an expense, return entries: [] and a one-sentence reply in the person's language saying what was missing.",
].join('\n');

const ONE_ENTRY = {
  transcript: 'Coffee 4.50',
  entries: [{ amount: 4.5, currency: 'CHF', description: 'Coffee', category: 'Dining', occurred_at: '2026-10-05T14:30', note: null, confidence: 0.9 }],
  reply: null,
};

/** Independent base64 reference (byte by byte), to check the chunked encoder against. */
function refBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}


/** What the model call received, as parseExpenses built it. */
function sentRequest(index = 0): GenerateRequest {
  const call = generateMock.mock.calls[index];
  if (!call) throw new Error(`generate call #${index} did not happen`);
  return call[1];
}

/** The media part (first part of the user turn). */
function firstPart(): unknown {
  const turn = sentRequest().messages[0];
  return turn?.role === 'user' ? turn.parts[0] : undefined;
}

function modelSays(payload: unknown): void {
  generateMock.mockResolvedValueOnce({ text: typeof payload === 'string' ? payload : JSON.stringify(payload), toolCalls: [] });
}

async function failure(promise: Promise<unknown>): Promise<AiError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof AiError) return err;
    throw err;
  }
  throw new Error('expected an AiError');
}


class FakeContext2D {
  fillStyle = '';
  imageSmoothingEnabled = false;
  imageSmoothingQuality = 'low';
  readonly ops: unknown[][] = [];
  fillRect(x: number, y: number, w: number, h: number): void {
    this.ops.push(['fillRect', this.fillStyle, x, y, w, h]);
  }
  drawImage(image: unknown, x: number, y: number, w: number, h: number): void {
    this.ops.push(['drawImage', image, x, y, w, h]);
  }
}

/** createImageBitmap + OffscreenCanvas stand-ins; convertToBlob returns `jpeg`. */
function stubImagePipeline(width: number, height: number, jpeg: Uint8Array<ArrayBuffer>) {
  const bitmap = { width, height, close: vi.fn() };
  const createImageBitmap = vi.fn(async (_image: Blob, _options?: ImageBitmapOptions) => bitmap);
  const canvases: Array<{ width: number; height: number; ctx: FakeContext2D; options: unknown }> = [];
  class FakeOffscreenCanvas {
    readonly ctx = new FakeContext2D();
    options: unknown = null;
    constructor(
      readonly width: number,
      readonly height: number,
    ) {
      canvases.push(this);
    }
    getContext(kind: string): FakeContext2D | null {
      return kind === '2d' ? this.ctx : null;
    }
    async convertToBlob(options: { type: string; quality: number }): Promise<Blob> {
      this.options = options;
      return new Blob([jpeg], { type: options.type });
    }
  }
  vi.stubGlobal('createImageBitmap', createImageBitmap);
  vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas);
  return { bitmap, createImageBitmap, canvases };
}

/** AudioContext stand-in whose decodeAudioData yields the given channels. */
function stubDecoder(channels: number[][], sampleRate: number) {
  const contexts: Array<{ closed: boolean }> = [];
  class FakeAudioContext {
    state = 'running';
    closed = false;
    constructor() {
      contexts.push(this);
    }
    async decodeAudioData(_bytes: ArrayBuffer) {
      return {
        numberOfChannels: channels.length,
        sampleRate,
        length: channels[0]?.length ?? 0,
        getChannelData: (c: number) => Float32Array.from(channels[c] ?? []),
      };
    }
    async close(): Promise<void> {
      this.closed = true;
      this.state = 'closed';
    }
  }
  vi.stubGlobal('AudioContext', FakeAudioContext);
  return contexts;
}


beforeEach(() => {
  generateMock.mockReset();
  checkKeyMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('parseExpenses: request', () => {
  it('builds a provider-neutral request: system text, one user text part, json schema, thinking off', async () => {
    modelSays(ONE_ENTRY);
    const controller = new AbortController();
    await parseExpenses(MODEL, { kind: 'text', text: 'Coffee 4.50 and the train 22.80' }, CTX, { signal: controller.signal });

    expect(generateMock).toHaveBeenCalledTimes(1);
    expect(generateMock.mock.calls[0]?.[0]).toBe(MODEL);
    expect(generateMock.mock.calls[0]?.[2]).toEqual({ signal: controller.signal });
    expect(sentRequest()).toEqual({
      system: EXPECTED_INSTRUCTION,
      messages: [{ role: 'user', parts: [{ kind: 'text', text: 'Coffee 4.50 and the train 22.80' }] }],
      temperature: 0.2,
      json: { schema: PARSE_RESPONSE_SCHEMA },
      thinking: 'off',
    });
  });

  it('asks for intent and depth in the same schema, after the entries', () => {
    expect(PARSE_RESPONSE_SCHEMA.properties?.intent).toEqual({ type: 'string', enum: ['log', 'ask'] });
    expect(PARSE_RESPONSE_SCHEMA.properties?.depth).toEqual({ type: 'string', enum: ['quick', 'deep'] });
    expect(PARSE_RESPONSE_SCHEMA.required).toEqual(['transcript', 'entries']);
    expect(PARSE_RESPONSE_SCHEMA.propertyOrdering).toEqual(['transcript', 'entries', 'reply', 'intent', 'depth']);
  });

  it('fills the instruction from the context (language, currency, weekday, categories)', () => {
    const text = buildParseSystemInstruction({
      now: new Date(2026, 9, 4, 9, 5),
      timeZone: 'Europe/Paris',
      currency: 'EUR',
      language: 'fr',
      categories: ['Courses', ' Restaurants ', 'Santé'],
    });
    const lines = text.split('\n');
    expect(lines[1]).toBe("Now: Sunday 2026-10-04 09:05 (Europe/Paris). Currency: EUR. The person's language: French.");
    expect(lines[2]).toBe('Categories (use exactly one of these names, or "Other"): Courses, Restaurants, Santé.');
    expect(lines[5]).toContain('amount is the number the person pays, in EUR, as a decimal number.');
  });

  it('sends a WAV recording as an audio part, with the transcription prompt', async () => {
    const wav = new Uint8Array(encodeWav(Float32Array.from([0, 0.25, -0.25, 1]), 16_000));
    modelSays(ONE_ENTRY);
    await parseExpenses(MODEL, { kind: 'audio', blob: new Blob([wav], { type: 'audio/wav' }) }, CTX);
    expect(sentRequest().messages).toEqual([
      {
        role: 'user',
        parts: [{ kind: 'audio', mimeType: 'audio/wav', data: refBase64(wav) }, { kind: 'text', text: 'Transcribe and extract the expenses.' }],
      },
    ]);
  });

  it('converts other recordings to 16 kHz mono WAV first', async () => {
    const contexts = stubDecoder([[0.5, -0.5, 0.25]], 16_000);
    modelSays(ONE_ENTRY);
    const webm = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3])], { type: 'audio/webm;codecs=opus' });
    await parseExpenses(MODEL, { kind: 'audio', blob: webm }, CTX);
    const expected = new Uint8Array(encodeWav(Float32Array.from([0.5, -0.5, 0.25]), 16_000));
    expect(firstPart()).toEqual({ kind: 'audio', mimeType: 'audio/wav', data: refBase64(expected) });
    expect(contexts).toHaveLength(1);
    expect(contexts[0]?.closed).toBe(true);
  });

  it('sends the original recording when this environment cannot decode it (§7.3)', async () => {
    // Node has no AudioContext, so blobToWav16k fails like an old browser would.
    const bytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 9, 8, 7, 6]);
    modelSays(ONE_ENTRY);
    await parseExpenses(MODEL, { kind: 'audio', blob: new Blob([bytes], { type: 'audio/webm;codecs=opus' }) }, CTX);
    expect(sentRequest().messages[0]).toMatchObject({
      parts: [{ kind: 'audio', mimeType: 'audio/webm', data: refBase64(bytes) }, { kind: 'text', text: 'Transcribe and extract the expenses.' }],
    });
  });

  it('downscales a photo to a 1600 px JPEG at 0.85 and sends it with the receipt prompt', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0xff, 0xd9]);
    const { canvases, bitmap } = stubImagePipeline(3200, 2400, jpeg);
    modelSays(ONE_ENTRY);
    await parseExpenses(MODEL, { kind: 'image', blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/heic' }) }, CTX);
    expect(canvases).toHaveLength(1);
    expect(canvases[0]).toMatchObject({ width: 1600, height: 1200, options: { type: 'image/jpeg', quality: 0.85 } });
    expect(bitmap.close).toHaveBeenCalled();
    expect(sentRequest().messages[0]).toMatchObject({
      parts: [{ kind: 'image', mimeType: 'image/jpeg', data: refBase64(jpeg) }, { kind: 'text', text: 'This is a receipt. Extract the expense(s).' }],
    });
  });

  it('does not re-encode a photo that downscaleToJpeg already prepared', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 42, 0xff, 0xd9]);
    const { createImageBitmap } = stubImagePipeline(800, 600, jpeg);
    const prepared = await downscaleToJpeg(new Blob([new Uint8Array([7])], { type: 'image/png' }), 1600, 0.85);
    modelSays(ONE_ENTRY);
    await parseExpenses(MODEL, { kind: 'image', blob: prepared }, CTX);
    expect(createImageBitmap).toHaveBeenCalledTimes(1);
    expect(firstPart()).toEqual({ kind: 'image', mimeType: 'image/jpeg', data: refBase64(jpeg) });
  });

  it('sends the original photo when this environment cannot decode it', async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 1, 2, 3, 0xff, 0xd9]);
    modelSays(ONE_ENTRY);
    await parseExpenses(MODEL, { kind: 'image', blob: new Blob([bytes], { type: 'image/jpeg' }) }, CTX);
    expect(firstPart()).toEqual({ kind: 'image', mimeType: 'image/jpeg', data: refBase64(bytes) });
  });
});

describe('parseExpenses: errors', () => {
  it('passes AiErrors through untouched', async () => {
    const original = new AiError('quota', 'slow down', 429, 'openai');
    generateMock.mockRejectedValueOnce(original);
    expect(await failure(parseExpenses(MODEL, { kind: 'text', text: 'x' }, CTX))).toBe(original);
  });

  it('wraps anything else as unknown, and an abort as aborted', async () => {
    generateMock.mockRejectedValueOnce(new Error('boom'));
    expect(await failure(parseExpenses(MODEL, { kind: 'text', text: 'x' }, CTX))).toMatchObject({ code: 'unknown', message: 'boom' });
    generateMock.mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'));
    expect((await failure(parseExpenses(MODEL, { kind: 'text', text: 'x' }, CTX))).code).toBe('aborted');
  });

  it('does not call the model when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await failure(parseExpenses(MODEL, { kind: 'text', text: 'x' }, CTX, { signal: controller.signal }))).code).toBe('aborted');
    expect(generateMock).not.toHaveBeenCalled();
  });

  it('an answer that is not JSON, or has the wrong shape, is bad_response', async () => {
    modelSays('sorry, no');
    expect((await failure(parseExpenses(MODEL, { kind: 'text', text: 'x' }, CTX))).code).toBe('bad_response');
    modelSays({ entries: 'nope' });
    expect((await failure(parseExpenses(MODEL, { kind: 'text', text: 'x' }, CTX))).code).toBe('bad_response');
  });

  it('GeminiError is the same class as AiError', () => {
    expect(GeminiError).toBe(AiError);
  });
});

describe('intent and depth', () => {
  it('defaults to a quick log', () => {
    expect(parseResponseText('{"transcript":"x","entries":[]}', CTX)).toMatchObject({ intent: 'log', depth: 'quick' });
  });

  it('reads an ask with its depth', async () => {
    modelSays({ transcript: 'why is my food spending up?', entries: [], reply: null, intent: 'ask', depth: 'deep' });
    expect(await parseExpenses(MODEL, { kind: 'text', text: 'why is my food spending up?' }, CTX)).toMatchObject({
      intent: 'ask',
      depth: 'deep',
      entries: [],
    });
    expect(parseResponseText('{"transcript":"coffee total?","entries":[],"intent":"ask","depth":"quick"}', CTX)).toMatchObject({ intent: 'ask', depth: 'quick' });
  });

  it('falls back to the defaults for unknown values', () => {
    expect(parseResponseText('{"transcript":"","entries":[],"intent":"chat","depth":"medium"}', CTX)).toMatchObject({ intent: 'log', depth: 'quick' });
    expect(parseResponseText('{"transcript":"","entries":[],"intent":null,"depth":3}', CTX)).toMatchObject({ intent: 'log', depth: 'quick' });
    expect(parseResponseText('{"transcript":"","entries":[],"intent":"ASK"}', CTX)).toMatchObject({ intent: 'log' });
  });
});

describe('checkKey (deprecated wrapper)', () => {
  it('delegates to the client for gemini', async () => {
    checkKeyMock.mockResolvedValueOnce({ ok: true, model: 'gemini-2.5-flash' });
    const opts = { signal: new AbortController().signal };
    await expect(checkKey({ apiKey: 'k', model: 'gemini-2.5-flash' }, opts)).resolves.toEqual({ ok: true, model: 'gemini-2.5-flash' });
    expect(checkKeyMock).toHaveBeenCalledWith('gemini', 'k', 'gemini-2.5-flash', opts);
  });
});


describe('parseExpenses: response parsing', () => {
  it('reads fenced JSON out of the model text', async () => {
    modelSays(`\`\`\`json\n${JSON.stringify(ONE_ENTRY)}\n\`\`\``);
    const result = await parseExpenses(MODEL, { kind: 'text', text: 'Coffee 4.50' }, CTX);
    expect(result).toEqual({
      transcript: 'Coffee 4.50',
      entries: [{ amount_cents: 450, currency: 'CHF', description: 'Coffee', category: 'Dining', occurred_at: '2026-10-05T14:30', note: null, confidence: 0.9, repeat: null, split_with: null, owed_cents: 0 }],
      reply: null,
      intent: 'log',
      depth: 'quick',
    });
  });

  it('accepts bare fences and prose around the JSON object', () => {
    expect(parseResponseText('```\n{"transcript":"a","entries":[]}\n```', CTX).transcript).toBe('a');
    expect(parseResponseText('Here you go: {"transcript":"b","entries":[]} Hope it helps.', CTX).transcript).toBe('b');
  });

  it('applies every normalisation rule', () => {
    const text = JSON.stringify({
      transcript: '  coffee and the rest ',
      entries: [
        { amount: 4.35, currency: 'eur', description: '  Migros   lunch ', category: ' dining ', occurred_at: '2026-10-04T12:40:59', note: '', confidence: 1.7 },
        { amount: 19.999, currency: '€', description: '', category: 'sante', occurred_at: 'yesterday', note: '  ', confidence: -0.2 },
        { amount: '12.5', currency: '', description: 'Rent', category: 'Other', occurred_at: '2026-10-04', note: ' split with Anna ', confidence: '0.8' },
        { amount: 3, currency: 'CHF', description: 'Bus', category: 'Housing', occurred_at: '2026-02-30T10:00', note: null, confidence: null },
        { amount: 7, currency: null, description: null, occurred_at: null },
      ],
      reply: '',
    });
    expect(parseResponseText(text, CTX)).toEqual({
      transcript: 'coffee and the rest',
      entries: [
        { amount_cents: 435, currency: 'EUR', description: 'Migros lunch', category: 'Dining', occurred_at: '2026-10-04T12:40', note: null, confidence: 1, repeat: null, split_with: null, owed_cents: 0 },
        { amount_cents: 2000, currency: 'CHF', description: 'Expense', category: 'Santé', occurred_at: '2026-10-05T14:30', note: null, confidence: 0, repeat: null, split_with: null, owed_cents: 0 },
        { amount_cents: 1250, currency: 'CHF', description: 'Rent', category: null, occurred_at: '2026-10-04T14:30', note: 'split with Anna', confidence: 0.8, repeat: null, split_with: null, owed_cents: 0 },
        { amount_cents: 300, currency: 'CHF', description: 'Bus', category: null, occurred_at: '2026-10-05T14:30', note: null, confidence: 0.5, repeat: null, split_with: null, owed_cents: 0 },
        { amount_cents: 700, currency: 'CHF', description: 'Expense', category: null, occurred_at: '2026-10-05T14:30', note: null, confidence: 0.5, repeat: null, split_with: null, owed_cents: 0 },
      ],
      reply: null,
      intent: 'log',
      depth: 'quick',
    });
  });

  it('reads who owes the rest of a shared cost, and drops a split without a name or an amount', () => {
    const entries = [
      { amount: 46, description: 'Dinner', split_with: '  Marc ', owed: 46 },
      { amount: 46, description: 'Dinner', split_with: 'Marc', owed: '12.345' },
      { amount: 46, description: 'Dinner', split_with: '', owed: 46 },
      { amount: 46, description: 'Dinner', split_with: 'Marc', owed: 0 },
      { amount: 46, description: 'Dinner', split_with: null, owed: null },
      { amount: 46, description: 'Dinner', split_with: 'Marc', owed: 'lots' },
      { amount: 46, description: 'Dinner' },
    ];
    const result = parseResponseText(JSON.stringify({ transcript: '', entries }), CTX);
    expect(result.entries.map((e) => [e.split_with, e.owed_cents])).toEqual([
      ['Marc', 4600],
      ['Marc', 1235],
      [null, 0],
      [null, 0],
      [null, 0],
      [null, 0],
      [null, 0],
    ]);
  });

  it('reads the beat of a repeating bill; anything else is a one-off', () => {
    const entries = ['monthly', ' Yearly ', 'none', 'daily', null, undefined].map((repeat) => ({ amount: 1, description: 'Bill', repeat }));
    const result = parseResponseText(JSON.stringify({ transcript: '', entries }), CTX);
    expect(result.entries.map((e) => e.repeat)).toEqual(['monthly', 'yearly', null, null, null, null]);
  });

  it('puts what is said on a day picked in the bills calendar on that day, and says so in the instruction', () => {
    const ctx: ParseContext = { ...CTX, billDay: '2026-10-30' };
    const result = parseResponseText(JSON.stringify({ transcript: '', entries: [{ amount: 140, description: 'Piano lessons', occurred_at: '2026-10-05T14:30', repeat: 'monthly' }] }), ctx);
    expect(result.entries[0]).toMatchObject({ occurred_at: '2026-10-30T14:30', repeat: 'monthly' });
    const lines = buildParseSystemInstruction(ctx).split('\n');
    expect(lines[lines.length - 1]).toBe(
      'The person picked Friday 2026-10-30 in their bills calendar: what they say is a bill due that day. Use that day for occurred_at, and repeat "monthly" unless they name another beat, or "none" if they say it is just once.',
    );
    expect(buildParseSystemInstruction(CTX)).not.toContain('bills calendar');
  });

  it('uses the French fallback description', () => {
    const fr: ParseContext = { ...CTX, language: 'fr', categories: ['Courses'] };
    const result = parseResponseText(JSON.stringify({ transcript: '', entries: [{ amount: 2, description: ' ', category: 'courses' }] }), fr);
    expect(result.entries[0]).toMatchObject({ description: 'Dépense', category: 'Courses', currency: 'CHF' });
  });

  it('keeps the reply when nothing was an expense, and defaults missing fields', () => {
    expect(parseResponseText('{"transcript":"hello","entries":[],"reply":" I could not find an amount in that. "}', CTX)).toEqual({
      transcript: 'hello',
      entries: [],
      reply: 'I could not find an amount in that.',
      intent: 'log',
      depth: 'quick',
    });
    expect(parseResponseText('{}', CTX)).toEqual({ transcript: '', entries: [], reply: null, intent: 'log', depth: 'quick' });
  });

  it('clips descriptions and notes to what the server accepts', () => {
    const result = parseResponseText(JSON.stringify({ transcript: '', entries: [{ amount: 1, description: 'x'.repeat(250), note: 'y'.repeat(600) }] }), CTX);
    expect(result.entries[0]?.description).toHaveLength(200);
    expect(result.entries[0]?.description.endsWith('…')).toBe(true);
    expect(result.entries[0]?.note).toHaveLength(500);
  });
});

describe('normalisation helpers', () => {
  it('matches categories case-, space- and accent-insensitively', () => {
    const list = ['Groceries', 'Santé', 'Dining'];
    expect(matchCategory('GROCERIES', list)).toBe('Groceries');
    expect(matchCategory(' santé ', list)).toBe('Santé');
    expect(matchCategory('Sante', list)).toBe('Santé');
    expect(matchCategory('Other', list)).toBeNull();
    expect(matchCategory('', list)).toBeNull();
    expect(matchCategory(null, list)).toBeNull();
  });

  it('normalises occurred_at', () => {
    expect(normalizeOccurredAt('2026-10-03T11:20', NOW)).toBe('2026-10-03T11:20');
    expect(normalizeOccurredAt('2026-10-03T11:20:09', NOW)).toBe('2026-10-03T11:20');
    expect(normalizeOccurredAt('2026-10-03T11:20:09.123Z', NOW)).toBe('2026-10-03T11:20');
    expect(normalizeOccurredAt('2026-10-03 11:20', NOW)).toBe('2026-10-03T11:20');
    expect(normalizeOccurredAt('2026-10-03', NOW)).toBe('2026-10-03T14:30');
    expect(normalizeOccurredAt('2026-10-03T25:00', NOW)).toBe('2026-10-05T14:30');
    expect(normalizeOccurredAt('Saturday', NOW)).toBe('2026-10-05T14:30');
    expect(normalizeOccurredAt('', NOW)).toBe('2026-10-05T14:30');
  });
});

describe('blobToBase64', () => {
  it('encodes small blobs', async () => {
    expect(await blobToBase64(new Blob(['Man']))).toBe('TWFu');
    expect(await blobToBase64(new Blob([]))).toBe('');
    expect(await blobToBase64(new Blob([new Uint8Array([0, 255, 128, 7])]))).toBe('AP+ABw==');
  });

  it('encodes blobs larger than one chunk exactly', async () => {
    const bytes = new Uint8Array(3 * 0x8000 + 7);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + 7) % 256;
    expect(await blobToBase64(new Blob([bytes]))).toBe(refBase64(bytes));
  });
});

