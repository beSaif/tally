import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GenerateRequest, ResolvedModel } from '@app/lib/ai/types';

const generateMock = vi.fn<(model: ResolvedModel, req: GenerateRequest, opts?: unknown) => Promise<{ text: string; toolCalls: [] }>>();
vi.mock('@app/lib/ai/client', () => ({
  generate: (model: ResolvedModel, req: GenerateRequest, opts?: unknown) => generateMock(model, req, opts),
}));

import { askData, buildAskSystemInstruction, type AskContext } from '@app/lib/gemini';
import { AiError } from '@app/lib/ai/types';
import { NNBSP } from '@shared/money';

const MODEL: ResolvedModel = { provider: 'anthropic', model: 'claude-haiku-4-5', key: 'sk-ant-test' };

const CTX: AskContext = {
  now: new Date(2026, 9, 5, 14, 30), // local time; a Monday
  timeZone: 'Europe/Zurich',
  currency: 'CHF',
  language: 'en',
  categories: ['Groceries', 'Dining'],
  periodLabel: 'October 2026',
  from: '2026-10-01',
  to: '2026-10-31',
  totalCents: 128460,
  byCategory: [
    { name: 'Groceries', totalCents: 41230 },
    { name: 'Dining', totalCents: 2100 },
    { name: 'Other', totalCents: 450 },
  ],
  // Deliberately not newest-first: the instruction must sort them.
  entries: [
    { occurred_at: '2026-10-03T09:15', amount_cents: 41230, currency: 'CHF', description: 'Migros', category: 'Groceries', note: null },
    { occurred_at: '2026-10-05T12:40', amount_cents: 2100, currency: 'CHF', description: 'Lunch', category: 'Dining', note: 'split with Anna, total 42.00' },
    { occurred_at: '2026-10-04T08:05', amount_cents: 450, currency: 'EUR', home_cents: 405, description: 'Coffee\nto go', category: null, note: '' },
  ],
};

const EXPECTED_INSTRUCTION = [
  `You answer questions about a person's expenses. Answer in English in one or two short sentences with exact amounts in CHF (format 1${NNBSP}284.60). Only use the data below. If the data cannot answer, say so.`,
  'Now: Monday 2026-10-05 14:30 (Europe/Zurich).',
  `Period: October 2026 (2026-10-01..2026-10-31). Total: 1${NNBSP}284.60 CHF.`,
  'By category:',
  '- Groceries 412.30 CHF',
  '- Dining 21.00 CHF',
  '- Other 4.50 CHF',
  'Entries (date time amount category description | note):',
  '2026-10-05 12:40 · 21.00 CHF · Dining · Lunch | split with Anna, total 42.00',
  '2026-10-04 08:05 · 4.50 EUR (≈ 4.05 CHF) · Other · Coffee to go',
  '2026-10-03 09:15 · 412.30 CHF · Groceries · Migros',
].join('\n');

function modelSays(text: string): void {
  generateMock.mockResolvedValueOnce({ text, toolCalls: [] });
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

const pad = (n: number) => String(n).padStart(2, '0');

/** n entries one minute apart from 2026-10-01T00:00, oldest first. */
function manyEntries(n: number): AskContext['entries'] {
  return Array.from({ length: n }, (_, i) => ({
    occurred_at: `2026-10-01T${pad(Math.floor(i / 60))}:${pad(i % 60)}`,
    amount_cents: 100 + i,
    currency: 'CHF',
    description: `Item ${i}`,
    category: null,
    note: null,
  }));
}

function entryLines(instruction: string): string[] {
  const lines = instruction.split('\n');
  return lines.slice(lines.indexOf('Entries (date time amount category description | note):') + 1);
}

beforeEach(() => {
  generateMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('askData', () => {
  it('sends the §7.5 request (text only, no schema, thinking off) and returns the trimmed answer', async () => {
    modelSays(`  You spent 21.00 CHF on dining this month.\n`);
    const controller = new AbortController();
    const answer = await askData(MODEL, '  How much on dining? ', CTX, { signal: controller.signal });
    expect(answer).toBe('You spent 21.00 CHF on dining this month.');

    expect(generateMock.mock.calls[0]?.[0]).toBe(MODEL);
    expect(generateMock.mock.calls[0]?.[1]).toEqual({
      system: EXPECTED_INSTRUCTION,
      messages: [{ role: 'user', parts: [{ kind: 'text', text: 'How much on dining?' }] }],
      temperature: 0.3,
      thinking: 'off',
    });
    expect(generateMock.mock.calls[0]?.[2]).toEqual({ signal: controller.signal });
  });

  it('passes AiErrors through and wraps anything else', async () => {
    generateMock.mockRejectedValueOnce(new AiError('quota', 'Quota exceeded.', 429));
    expect(await failure(askData(MODEL, 'Dining?', CTX))).toMatchObject({ code: 'quota', status: 429 });
    generateMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect((await failure(askData(MODEL, 'Dining?', CTX))).code).toBe('unknown');
    generateMock.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    expect((await failure(askData(MODEL, 'Dining?', CTX))).code).toBe('aborted');
  });

  it('does not call the model when already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await failure(askData(MODEL, 'Dining?', CTX, { signal: controller.signal }))).code).toBe('aborted');
    expect(generateMock).not.toHaveBeenCalled();
  });
});

describe('buildAskSystemInstruction', () => {
  it('sends at most 400 entries, newest first, and says how many were left out', () => {
    const lines = entryLines(buildAskSystemInstruction({ ...CTX, entries: manyEntries(405) }));
    expect(lines).toHaveLength(401);
    expect(lines[0]).toBe('2026-10-01 06:44 · 5.04 CHF · Other · Item 404');
    expect(lines[399]).toBe('2026-10-01 00:05 · 1.05 CHF · Other · Item 5');
    expect(lines[400]).toBe('…and 5 more');
  });

  it('sends exactly 400 entries without a remainder line', () => {
    const lines = entryLines(buildAskSystemInstruction({ ...CTX, entries: manyEntries(400) }));
    expect(lines).toHaveLength(400);
    expect(lines.some((line) => line.startsWith('…'))).toBe(false);
  });

  it('speaks French when the person does', () => {
    const text = buildAskSystemInstruction({ ...CTX, language: 'fr', entries: manyEntries(402) });
    expect(text).toContain('Answer in French in one or two short sentences');
    expect(text).toContain('2026-10-01 06:41 · 5.01 CHF · Autre · Item 401');
    expect(text.endsWith('\n…et 2 de plus')).toBe(true);
  });

  it('says when there is nothing to look at', () => {
    const text = buildAskSystemInstruction({ ...CTX, totalCents: 0, byCategory: [], entries: [] });
    expect(text.split('\n').slice(2)).toEqual([
      'Period: October 2026 (2026-10-01..2026-10-31). Total: 0.00 CHF.',
      'By category:',
      '(none)',
      'Entries (date time amount category description | note):',
      '(none)',
    ]);
  });
});
