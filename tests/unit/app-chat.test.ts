import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bill, Entry, Settings } from '@shared/api';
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

const { buildSystemPrompt, chat, clearModelCooldowns, resetChat, sendChat } = await import('@app/lib/chat');
const { months } = await import('@app/lib/ledger');
const { bills, billsLoaded } = await import('@app/lib/bills');
const { DEFAULT_MODELS } = await import('@app/lib/ai/models');
const { runTool, CHAT_TOOLS } = await import('@app/lib/chat-tools');
const { aiKeys, categories, modelPrefs, settings } = await import('@app/lib/store');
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
    expect(req.maxTokens).toBe(3000);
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
  occurred_at: '2026-11-03T14:20', note: null, source: 'text', bill_id: null, fixed: false, created_at: 0, updated_at: 0, ...over,
});

describe('runTool', () => {
  const listEntries = vi.fn();
  const deps = { currency: 'CHF', api: { summary, listEntries, summaryMonths: vi.fn(), bills: vi.fn() } } as never;
  const call = (name: string, args: Record<string, unknown>) => ({ id: '1', name, args });
  const content = async (c: ReturnType<typeof call>, d: never) => (await runTool(c, d)).content;
  beforeEach(() => listEntries.mockReset());

  it('has the read, display, write and memory tools', () => {
    expect(CHAT_TOOLS.map((t) => t.name)).toEqual([
      'get_summary', 'list_entries', 'aggregate_entries', 'get_monthly_totals', 'list_bills', 'get_budgets',
      'show_entries', 'show_chart', 'show_summary', 'open_screen',
      'add_entries', 'update_entries', 'delete_entries', 'save_bill', 'bill_action', 'set_budget',
      'remember', 'forget',
    ]);
  });

  it('rejects bad dates and unknown tools instead of throwing', async () => {
    expect(await content(call('get_summary', { from: 'yesterday', to: '2026-11-30' }), deps)).toMatch(/^error: /);
    expect(await content(call('list_entries', { from: '2026-02-30', to: '2026-03-01' }), deps)).toMatch(/^error: /);
    expect(await content(call('get_monthly_totals', { from_month: '2026-13', to_month: '2026-11' }), deps)).toMatch(/^error: /);
    expect(await content(call('nope', {}), deps)).toMatch(/^error: /);
  });

  it('turns an API failure into an error string', async () => {
    const failing = { currency: 'CHF', api: { listEntries: async () => Promise.reject(new Error('boom')) } } as never;
    expect(await content(call('list_entries', { from: '2026-11-01', to: '2026-11-30' }), failing)).toBe('error: boom');
  });

  it('swaps a reversed range and caps list_entries at 24 months', async () => {
    listEntries.mockResolvedValue({ entries: [] });
    await content(call('list_entries', { from: '2026-11-30', to: '2026-11-01' }), deps);
    expect(listEntries).toHaveBeenCalledWith('2026-11-01', '2026-11-30');
    expect(await content(call('list_entries', { from: '2020-01-01', to: '2026-11-30' }), deps)).toMatch(/^error: .*24 months/);
  });

  it('filters by category and search, newest first, one compact line each', async () => {
    listEntries.mockResolvedValue({
      entries: [
        entry({ id: 'a', occurred_at: '2026-11-01T09:00', description: 'Coffee', category_name: 'Dining' }),
        entry({ id: 'b', description: 'Migros lunch', note: 'with Ana' }),
        entry({ id: 'c', description: 'Tram', category_name: 'Transport' }),
      ],
    });
    const out = await content(call('list_entries', { from: '2026-11-01', to: '2026-11-30', category: 'dining' }), deps);
    const lines = out.split('\n');
    expect(lines[1]).toBe('[b] 2026-11-03 14:20 · 12.40 CHF · Dining · Migros lunch | with Ana');
    expect(lines[2]).toContain('Coffee');
    expect(out).not.toContain('Tram');
    const found = await content(call('list_entries', { from: '2026-11-01', to: '2026-11-30', search: 'ana' }), deps);
    expect(found).toContain('Migros lunch');
    expect(found).not.toContain('Coffee');
  });

  it('limits entries and says how many more', async () => {
    listEntries.mockResolvedValue({ entries: Array.from({ length: 5 }, (_, i) => entry({ id: String(i), occurred_at: `2026-11-0${i + 1}T10:00` })) });
    const out = await content(call('list_entries', { from: '2026-11-01', to: '2026-11-30', limit: 2 }), deps);
    expect(out).toContain('…and 3 more');
    expect(out.split('\n')).toHaveLength(4);
    const capped = await content(call('list_entries', { from: '2026-11-01', to: '2026-11-30', limit: 9999 }), deps);
    expect(capped).not.toContain('more');
  });
});

describe('this week’s allowance in the system prompt', () => {
  const MON_NOON = new Date(2026, 11, 7, 12, 0); // Monday 7 Dec 2026, local
  const fill = (blockKey: string) => {
    settings.value = { budget_cents: 31_000, currency: 'CHF' } as Settings;
    categories.value = [];
    billsLoaded.value = true;
    bills.value = [{ id: 'b1', currency: 'CHF', amount_cents: 1_000, category_id: null, cadence: 'monthly', anchor: '2026-12-20', next_due: '2026-12-20' } as Bill];
    months.value = [
      {
        key: blockKey,
        from: `${blockKey}-01`,
        to: `${blockKey}-31`,
        status: 'ready',
        loaded: true,
        entries: [entry({ id: 'a', amount_cents: 6_000, home_cents: null, occurred_at: '2026-12-02T12:00' }), entry({ id: 'b', amount_cents: 1_200, home_cents: null, occurred_at: '2026-12-07T09:00' })],
      },
    ];
  };

  it('gives the week’s allowance, what is left and per day, and the fixed costs set aside', () => {
    fill('2026-12');
    // 310 less the 10.00 bill due on the 20th, less 60 spent before the week: 240 over 25 days, 7 of them this week.
    const prompt = buildSystemPrompt('quick', MON_NOON, null);
    expect(prompt).toContain(
      `This week (Mon 2026-12-07 to Sun 2026-12-13) the person can spend 67.20 CHF; spent so far this week 12.00 CHF, left 55.20 CHF, 7.88 CHF per day for the 7 days left including today.`,
    );
    expect(prompt).toContain('Monthly budget 310.00 CHF; fixed costs set aside first: 10.00 CHF (logged 0.00 CHF, bills still due 10.00 CHF, unused fixed-category budgets 0.00 CHF).');
  });

  it('is left out without a budget, before the current month is loaded, or before the bills have synced', () => {
    fill('2026-11');
    expect(buildSystemPrompt('quick', MON_NOON, null)).not.toContain('This week');
    fill('2026-12');
    billsLoaded.value = false;
    expect(buildSystemPrompt('quick', MON_NOON, null)).not.toContain('This week');
    fill('2026-12');
    settings.value = { budget_cents: null, currency: 'CHF' } as Settings;
    expect(buildSystemPrompt('quick', MON_NOON, null)).not.toContain('This week');
  });
});
