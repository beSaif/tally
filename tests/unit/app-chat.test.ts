import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry } from '@shared/api';
import { formatAmount } from '@shared/money';

const generate = vi.fn();
const summary = vi.fn();
vi.mock('@app/lib/ai/client', () => ({ generate: (...a: unknown[]) => generate(...a) }));
vi.mock('@app/lib/api', () => ({
  api: { summary: (...a: unknown[]) => summary(...a), listEntries: vi.fn(), summaryMonths: vi.fn(), bills: vi.fn() },
  isAbortError: (e: unknown) => (e as { name?: string } | null)?.name === 'AbortError',
}));
vi.mock('@app/router', () => ({ navigate: vi.fn() }));

// The store touches the DOM at import time (document language).
vi.stubGlobal('document', { documentElement: {} });

const { chat, clearModelCooldowns, resetChat, sendChat } = await import('@app/lib/chat');
const { DEFAULT_MODELS } = await import('@app/lib/ai/models');
const { runTool, CHAT_TOOLS } = await import('@app/lib/chat-tools');
const { aiKeys, modelPrefs } = await import('@app/lib/store');
const { AiError } = await import('@app/lib/ai/types');

const month = { from: '2026-11-01', to: '2026-11-30', total_cents: 128460, count: 9, by_category: [{ category_id: 'c1', name: 'Dining', total_cents: 50000, count: 4 }], by_day: [], last_day: null };

beforeEach(() => {
  generate.mockReset();
  summary.mockReset();
  summary.mockResolvedValue(month);
  aiKeys.value = { gemini: 'g-key', anthropic: 'a-key' };
  modelPrefs.value = { fast: { provider: 'gemini', model: 'gemini-fast' }, deep: { provider: 'anthropic', model: 'claude-deep' } };
  resetChat();
  clearModelCooldowns();
});

describe('automatic routing in the chat', () => {
  it('auto: the classifier says quick, so the fast model answers, with the escalation tool as a backup', async () => {
    generate.mockResolvedValueOnce({ text: '{"depth":"quick"}', toolCalls: [] }).mockResolvedValueOnce({ text: 'You spent 500.00 CHF on Dining.', toolCalls: [] });
    await sendChat('how much on dining?', 'auto');
    expect(generate).toHaveBeenCalledTimes(2);
    const [cm, creq] = generate.mock.calls[0]!;
    expect(cm.model).toBe('gemini-fast');
    expect(creq.json.schema.properties.depth.enum).toEqual(['quick', 'deep']);
    expect(creq.tools).toBeUndefined();
    const [model, req] = generate.mock.calls[1]!;
    expect(model.model).toBe('gemini-fast');
    expect(req.tools.map((t: { name: string }) => t.name)).toContain('escalate_to_deep');
    expect(chat.value[1]).toMatchObject({ status: 'done', depth: 'quick', modelLabel: 'gemini-fast' });
  });

  it('auto: the classifier says deep, so the deep model answers straight away', async () => {
    generate.mockResolvedValueOnce({ text: '```json\n{"depth": "deep"}\n```', toolCalls: [] }).mockResolvedValueOnce({ text: 'Cook more.', toolCalls: [] });
    await sendChat('Where can i save the money mosy', 'auto');
    expect(generate).toHaveBeenCalledTimes(2);
    const [model, req] = generate.mock.calls[1]!;
    expect(model.model).toBe('claude-deep');
    expect(req.thinking).toBe('on');
    expect(req.tools.map((t: { name: string }) => t.name)).not.toContain('escalate_to_deep');
    expect(chat.value[0]).toMatchObject({ depth: 'deep' });
    expect(chat.value[1]).toMatchObject({ status: 'done', depth: 'deep', text: 'Cook more.' });
  });

  it('auto: a failed classifier counts as quick, and the fast model can still escalate', async () => {
    generate
      .mockRejectedValueOnce(new AiError('quota', 'limit'))
      .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'e1', name: 'escalate_to_deep', args: { reason: 'advice' } }] })
      .mockResolvedValueOnce({ text: 'Cook more.', toolCalls: [] });
    await sendChat('where can I save money?', 'auto');
    const [model, req] = generate.mock.calls[2]!;
    expect(model.model).toBe('claude-deep');
    expect(req.messages.map((m: { role: string }) => m.role)).toEqual(['user']);
    expect(chat.value[1]).toMatchObject({ status: 'done', depth: 'deep', text: 'Cook more.' });
  });

  it('a "deep:" prefix typed in the chat forces the deep model and is stripped', async () => {
    generate.mockResolvedValueOnce({ text: 'About 180.00 CHF.', toolCalls: [] });
    await sendChat('deep: what should my dining budget be?', 'auto');
    const [model, req] = generate.mock.calls[0]!;
    expect(model.model).toBe('claude-deep');
    expect(req.messages[0].parts[0].text).toBe('what should my dining budget be?');
    expect(req.tools.map((t: { name: string }) => t.name)).not.toContain('escalate_to_deep');
    expect(chat.value[0]).toMatchObject({ text: 'what should my dining budget be?', depth: 'deep' });
  });

  it('forced quick never offers escalation', async () => {
    generate.mockResolvedValueOnce({ text: 'ok', toolCalls: [] });
    await sendChat('how much?', 'quick');
    expect(generate.mock.calls[0]![1].tools.map((t: { name: string }) => t.name)).not.toContain('escalate_to_deep');
  });
});

describe('model fallback', () => {
  it('moves to the next deep candidate on quota and labels the answer with the model that replied', async () => {
    generate.mockRejectedValueOnce(new AiError('quota', 'limit')).mockResolvedValueOnce({ text: 'Cut Dining.', toolCalls: [] });
    await sendChat('where can I save?', 'deep');
    expect(generate.mock.calls.map((c) => c[0].model)).toEqual(['claude-deep', DEFAULT_MODELS.anthropic.deep]);
    expect(chat.value[1]).toMatchObject({ status: 'done', text: 'Cut Dining.', modelLabel: 'Claude Sonnet 5.5' });
  });

  it('restarts from the question when a model fails mid tool loop', async () => {
    generate
      .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 't1', name: 'list_bills', args: {} }] })
      .mockRejectedValueOnce(new AiError('model_not_found', 'gone'))
      .mockResolvedValueOnce({ text: 'ok', toolCalls: [] });
    await sendChat('bills?', 'deep');
    expect(generate.mock.calls[2]![1].messages.map((m: { role: string }) => m.role)).toEqual(['user']);
  });

  it('skips a model that just ran out of quota on the next question', async () => {
    generate.mockRejectedValueOnce(new AiError('quota', 'limit')).mockResolvedValue({ text: 'ok', toolCalls: [] });
    await sendChat('one', 'deep');
    await sendChat('two', 'deep');
    expect(generate.mock.calls.map((c) => c[0].model)).toEqual(['claude-deep', DEFAULT_MODELS.anthropic.deep, DEFAULT_MODELS.anthropic.deep]);
  });

  it('does not fall through on a network error', async () => {
    generate.mockRejectedValueOnce(new AiError('network', 'down'));
    await sendChat('hi', 'deep');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(chat.value[1]).toMatchObject({ status: 'error', errorKey: 'gemini.network' });
  });
});

describe('sendChat', () => {
  it('answers a quick question in one call with the fast model', async () => {
    generate.mockResolvedValue({ text: 'You spent 1 284.60 CHF.', toolCalls: [] });
    await sendChat('how much this month?', 'quick');
    expect(generate).toHaveBeenCalledTimes(1);
    const [model, req] = generate.mock.calls[0]!;
    expect(model).toMatchObject({ provider: 'gemini', model: 'gemini-fast', key: 'g-key' });
    expect(req.thinking).toBe('off');
    expect(req.system).toContain('Dining');
    expect(req.system).toContain(`total ${formatAmount(128460)}`);
    const turns = chat.value;
    expect(turns.map((x) => x.role)).toEqual(['user', 'assistant']);
    expect(turns[1]).toMatchObject({ status: 'done', text: 'You spent 1 284.60 CHF.', modelLabel: 'gemini-fast' });
  });

  it('runs tools, then answers, replaying native content', async () => {
    const native = { provider: 'gemini' as const, content: { sig: 1 } };
    generate
      .mockResolvedValueOnce({ text: '', toolCalls: [{ id: 't1', name: 'get_summary', args: { from: '2026-10-01', to: '2026-10-31' } }], native })
      .mockResolvedValueOnce({ text: 'Dining led.', toolCalls: [] });
    await sendChat('compare', 'quick');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(summary.mock.calls.map((c) => c[0])).toContainEqual({ from: '2026-10-01', to: '2026-10-31', prev_from: '2026-08-31', prev_to: '2026-09-30' });
    const second = generate.mock.calls[1]![1].messages;
    expect(second.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'tool']);
    expect(second[1].native).toBe(native);
    expect(second[2].results[0]).toMatchObject({ id: 't1', name: 'get_summary' });
    expect(second[2].results[0].content).toContain('Dining');
    expect(chat.value[1]).toMatchObject({ status: 'done', text: 'Dining led.' });
  });

  it('deep uses the deep model with thinking on', async () => {
    generate.mockResolvedValue({ text: 'Cut dining.', toolCalls: [] });
    await sendChat('where can I save?', 'deep');
    const [model, req] = generate.mock.calls[0]!;
    expect(model).toMatchObject({ provider: 'anthropic', model: 'claude-deep' });
    expect(req.thinking).toBe('on');
    expect(req.maxTokens).toBe(1500);
    expect(chat.value[1]).toMatchObject({ depth: 'deep', modelLabel: 'claude-deep' });
  });

  it('keeps follow-ups in the history, and drops a failed exchange', async () => {
    generate.mockResolvedValueOnce({ text: 'one', toolCalls: [] });
    await sendChat('first', 'quick');
    // Every candidate is out of quota: the last failure is what the person sees.
    generate.mockRejectedValue(new AiError('quota', 'limit'));
    await sendChat('second', 'quick');
    expect(chat.value[3]).toMatchObject({ status: 'error', errorKey: 'gemini.quota' });
    generate.mockReset();
    generate.mockResolvedValueOnce({ text: 'three', toolCalls: [] });
    await sendChat('third', 'quick');
    const msgs = generate.mock.calls[0]![1].messages;
    expect(msgs.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant', 'user']);
  });

  it('continues without the preload when the summary fetch fails', async () => {
    summary.mockRejectedValue(new Error('down'));
    generate.mockResolvedValue({ text: 'ok', toolCalls: [] });
    await sendChat('hi', 'quick');
    expect(generate.mock.calls[0]![1].system).not.toContain('so far');
    expect(chat.value[1]).toMatchObject({ status: 'done' });
  });

  it('errors without a key, and removes the turn on abort', async () => {
    aiKeys.value = {};
    await sendChat('hi', 'quick');
    expect(chat.value[1]).toMatchObject({ status: 'error', errorKey: 'chat.noKey' });
    expect(generate).not.toHaveBeenCalled();
    resetChat();
    aiKeys.value = { gemini: 'k' };
    generate.mockRejectedValue(new AiError('aborted', 'x'));
    await sendChat('hi', 'quick');
    expect(chat.value).toEqual([]);
  });

  it('resetChat clears the conversation', async () => {
    generate.mockResolvedValue({ text: 'a', toolCalls: [] });
    await sendChat('q', 'quick');
    resetChat();
    expect(chat.value).toEqual([]);
    generate.mockResolvedValue({ text: 'b', toolCalls: [] });
    await sendChat('q2', 'quick');
    expect(generate.mock.calls[1]![1].messages).toHaveLength(1);
  });
});

const entry = (over: Partial<Entry>): Entry => ({
  id: 'e', amount_cents: 1240, currency: 'CHF', home_cents: 1240, description: 'Migros lunch', category_id: 'c1', category_name: 'Dining',
  occurred_at: '2026-11-03T14:20', note: null, source: 'text', bill_id: null, created_at: 0, updated_at: 0, ...over,
});

describe('runTool', () => {
  const listEntries = vi.fn();
  const deps = { currency: 'CHF', api: { summary, listEntries, summaryMonths: vi.fn(), bills: vi.fn() } } as never;
  const call = (name: string, args: Record<string, unknown>) => ({ id: '1', name, args });
  beforeEach(() => listEntries.mockReset());

  it('has the four tools', () => {
    expect(CHAT_TOOLS.map((t) => t.name)).toEqual(['get_summary', 'list_entries', 'get_monthly_totals', 'list_bills']);
  });

  it('rejects bad dates and unknown tools instead of throwing', async () => {
    expect(await runTool(call('get_summary', { from: 'yesterday', to: '2026-11-30' }), deps)).toMatch(/^error: /);
    expect(await runTool(call('list_entries', { from: '2026-02-30', to: '2026-03-01' }), deps)).toMatch(/^error: /);
    expect(await runTool(call('get_monthly_totals', { from_month: '2026-13', to_month: '2026-11' }), deps)).toMatch(/^error: /);
    expect(await runTool(call('nope', {}), deps)).toMatch(/^error: /);
  });

  it('turns an API failure into an error string', async () => {
    const failing = { currency: 'CHF', api: { listEntries: async () => Promise.reject(new Error('boom')) } } as never;
    expect(await runTool(call('list_entries', { from: '2026-11-01', to: '2026-11-30' }), failing)).toBe('error: boom');
  });

  it('swaps a reversed range and caps list_entries at 24 months', async () => {
    listEntries.mockResolvedValue({ entries: [] });
    await runTool(call('list_entries', { from: '2026-11-30', to: '2026-11-01' }), deps);
    expect(listEntries).toHaveBeenCalledWith('2026-11-01', '2026-11-30');
    expect(await runTool(call('list_entries', { from: '2020-01-01', to: '2026-11-30' }), deps)).toMatch(/^error: .*24 months/);
  });

  it('filters by category and search, newest first, one compact line each', async () => {
    listEntries.mockResolvedValue({
      entries: [
        entry({ id: 'a', occurred_at: '2026-11-01T09:00', description: 'Coffee', category_name: 'Dining' }),
        entry({ id: 'b', description: 'Migros lunch', note: 'with Ana' }),
        entry({ id: 'c', description: 'Tram', category_name: 'Transport' }),
      ],
    });
    const out = await runTool(call('list_entries', { from: '2026-11-01', to: '2026-11-30', category: 'dining' }), deps);
    const lines = out.split('\n');
    expect(lines[1]).toBe('2026-11-03 14:20 · 12.40 CHF · Dining · Migros lunch | with Ana');
    expect(lines[2]).toContain('Coffee');
    expect(out).not.toContain('Tram');
    const found = await runTool(call('list_entries', { from: '2026-11-01', to: '2026-11-30', search: 'ana' }), deps);
    expect(found).toContain('Migros lunch');
    expect(found).not.toContain('Coffee');
  });

  it('limits entries and says how many more', async () => {
    listEntries.mockResolvedValue({ entries: Array.from({ length: 5 }, (_, i) => entry({ id: String(i), occurred_at: `2026-11-0${i + 1}T10:00` })) });
    const out = await runTool(call('list_entries', { from: '2026-11-01', to: '2026-11-30', limit: 2 }), deps);
    expect(out).toContain('…and 3 more');
    expect(out.split('\n')).toHaveLength(4);
    const capped = await runTool(call('list_entries', { from: '2026-11-01', to: '2026-11-30', limit: 9999 }), deps);
    expect(capped).not.toContain('more');
  });
});
