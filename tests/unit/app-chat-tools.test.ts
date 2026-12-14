/**
 * The chat's tools beyond the reads (src/app/lib/chat-tools.ts) and what the chat does with their
 * cards (src/app/lib/chat.ts): exact totals, charts, proposals that write nothing until Confirm,
 * undo, notes to the model, memory, and conversations kept per account.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bill, Category, Entry, Memory, User } from '@shared/api';

const store = new Map<string, string>();
const localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
vi.stubGlobal('localStorage', localStorage);
vi.stubGlobal('window', { localStorage, addEventListener: () => undefined, matchMedia: () => ({ matches: false, addEventListener: () => undefined }) });
vi.stubGlobal('document', { documentElement: {} });

const generate = vi.fn();
const apiMock = {
  summary: vi.fn(),
  listEntries: vi.fn(),
  summaryMonths: vi.fn(),
  bills: vi.fn(),
  bill: vi.fn(),
  billSuggestions: vi.fn(),
  createEntries: vi.fn(),
  patchEntry: vi.fn(),
  deleteEntry: vi.fn(),
  memories: vi.fn(),
  addMemory: vi.fn(),
  deleteMemory: vi.fn(),
  putSettings: vi.fn(),
  patchCategory: vi.fn(),
};
vi.mock('@app/lib/ai/client', () => ({ generate: (...a: unknown[]) => generate(...a) }));
vi.mock('@app/lib/api', () => ({ api: apiMock, isAbortError: (e: unknown) => (e as { name?: string } | null)?.name === 'AbortError', isApiError: () => false }));
vi.mock('@app/router', () => ({ navigate: vi.fn() }));

const { runTool, groupEntries, forgetSeen } = await import('@app/lib/chat-tools');
const chatLib = await import('@app/lib/chat');
const { chat, sendChat, resetChat, confirmCard, cancelCard, toggleCardRow, undoCard, pastChats, openPastChat, clearModelCooldowns } = chatLib;
const { aiKeys, modelPrefs, categories, settings, user } = await import('@app/lib/store');
const { memories } = await import('@app/lib/memory');

const CATS: Category[] = [
  { id: 'c-dining-0000', name: 'Dining', position: 0, budget_cents: null, fixed: false },
  { id: 'c-groc-000000', name: 'Groceries', position: 1, budget_cents: 40_000, fixed: false },
  { id: 'c-bills-00000', name: 'Bills', position: 2, budget_cents: null, fixed: true },
];

const entry = (over: Partial<Entry>): Entry => ({
  id: 'e0000000-0000', amount_cents: 1000, currency: 'CHF', home_cents: null, description: 'Coffee', category_id: CATS[0]!.id, category_name: 'Dining',
  occurred_at: '2026-11-02T09:00', note: null, source: 'text', bill_id: null, fixed: false, created_at: 0, updated_at: 0, ...over,
});

const ENTRIES = [
  entry({ id: 'aaaaaaaa-1', amount_cents: 450, description: 'Coffee', occurred_at: '2026-11-02T08:30' }), // Mon
  entry({ id: 'bbbbbbbb-2', amount_cents: 500, description: 'coffee ', occurred_at: '2026-11-03T08:30' }), // Tue
  entry({ id: 'cccccccc-3', amount_cents: 8_000, description: 'Migros', category_id: CATS[1]!.id, category_name: 'Groceries', occurred_at: '2026-11-07T11:00' }), // Sat
  entry({ id: 'dddddddd-4', amount_cents: 6_000, description: 'Swisscom', category_id: CATS[2]!.id, category_name: 'Bills', occurred_at: '2026-11-05T09:00', bill_id: 'b1' }),
];

const deps = () => ({
  api: apiMock,
  currency: 'CHF',
  categories: CATS,
  budgetCents: 200_000,
  memory: { list: () => memories.value, add: async (text: string) => ({ id: 'mmmmmmmm-1', text, created_at: 1 }) as Memory, forget: vi.fn(async () => undefined) },
  now: () => new Date(2026, 10, 10, 12, 0),
});
const call = (name: string, args: Record<string, unknown>) => ({ id: 'x', name, args });

beforeEach(() => {
  for (const f of Object.values(apiMock)) f.mockReset();
  generate.mockReset();
  apiMock.listEntries.mockResolvedValue({ entries: ENTRIES });
  apiMock.summary.mockResolvedValue({ from: '2026-11-01', to: '2026-11-10', total_cents: 14_950, count: 4, by_category: [{ category_id: CATS[1]!.id, name: 'Groceries', total_cents: 8_000, count: 1 }], by_day: [], last_day: null });
  apiMock.memories.mockResolvedValue({ memories: [] });
  categories.value = CATS;
  settings.value = { currency: 'CHF', budget_cents: 200_000 } as never;
  aiKeys.value = { gemini: 'g-key' };
  modelPrefs.value = { fast: { provider: 'gemini', model: 'gemini-fast' }, deep: { provider: 'gemini', model: 'gemini-deep' } };
  forgetSeen();
  clearModelCooldowns();
  resetChat();
});

describe('aggregate_entries and groupEntries', () => {
  it('adds up exactly by merchant (case and spaces folded), with count, average and share', async () => {
    const out = (await runTool(call('aggregate_entries', { from: '2026-11-01', to: '2026-11-30', group_by: 'merchant' }), deps() as never)).content;
    expect(out).toContain('149.50 CHF over 4 entries');
    expect(out).toContain('- Migros: 80.00 CHF · 1 · 80.00 · 53.5%');
    expect(out).toMatch(/- (Coffee|coffee): 9\.50 CHF · 2 · 4\.75 · 6\.4%/);
  });

  it('can leave fixed costs out (bill payments and fixed categories)', async () => {
    const out = (await runTool(call('aggregate_entries', { from: '2026-11-01', to: '2026-11-30', group_by: 'category', fixed_costs: 'exclude' }), deps() as never)).content;
    expect(out).toContain('89.50 CHF over 3 entries');
    expect(out).not.toContain('Bills');
  });

  it('puts time groupings in order with empty slots, Monday first', () => {
    const days = groupEntries(ENTRIES, 'weekday', { from: '2026-11-01', to: '2026-11-30' });
    expect(days.map((g) => g.label)).toEqual(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);
    expect(days.map((g) => g.cents)).toEqual([450, 500, 0, 6_000, 0, 8_000, 0]);
    const months = groupEntries(ENTRIES, 'month', { from: '2026-09-01', to: '2026-11-30' });
    expect(months.map((g) => [g.key, g.cents])).toEqual([['2026-09', 0], ['2026-10', 0], ['2026-11', 14_950]]);
  });

  it('refuses an unknown grouping', async () => {
    expect((await runTool(call('aggregate_entries', { from: '2026-11-01', to: '2026-11-30', group_by: 'colour' }), deps() as never)).content).toMatch(/^error: group_by/);
  });
});

describe('display tools', () => {
  it('show_chart: bars for categories, columns over time, numbers from the data', async () => {
    const bars = await runTool(call('show_chart', { title: 'Where', from: '2026-11-01', to: '2026-11-30', group_by: 'category' }), deps() as never);
    expect(bars.card).toMatchObject({ kind: 'chart', layout: 'bars', points: [{ label: 'Groceries', cents: 8_000 }, { label: 'Bills', cents: 6_000 }, { label: 'Dining', cents: 950 }] });
    const cols = await runTool(call('show_chart', { title: 'Week', from: '2026-11-01', to: '2026-11-30', group_by: 'weekday' }), deps() as never);
    expect(cols.card).toMatchObject({ kind: 'chart', layout: 'columns' });
    expect((cols.card as { points: unknown[] }).points).toHaveLength(7);
  });

  it('show_summary: a month at a glance, compared with the same days of the month before, linked to Analytics', async () => {
    apiMock.summary.mockResolvedValueOnce({
      from: '2026-11-01', to: '2026-11-30', total_cents: 14_950, count: 4, last_day: null,
      by_category: [{ category_id: CATS[2]!.id, name: 'Bills', total_cents: 6_000, count: 1 }, { category_id: CATS[1]!.id, name: 'Groceries', total_cents: 8_000, count: 1 }],
      by_day: [{ day: '2026-11-02', total_cents: 450, count: 1 }],
      previous: { total_cents: 10_000, count: 3 },
    });
    const out = await runTool(call('show_summary', { title: 'November', from: '2026-11-01', to: '2026-11-30' }), deps() as never);
    // 10 November: 1–10 Nov against 1–10 Oct.
    expect(apiMock.summary).toHaveBeenCalledWith(expect.objectContaining({ from: '2026-11-01', to: '2026-11-30', prev_from: '2026-10-01', prev_to: '2026-10-10' }));
    expect(out.card).toMatchObject({
      kind: 'summary', title: 'November', totalCents: 14_950, prevCents: 10_000, byMonth: false, budgetCents: 200_000, link: '/overview?p=month&d=2026-11-01',
      categories: [{ name: 'Groceries', cents: 8_000 }, { name: 'Bills', cents: 6_000 }],
    });
    expect(out.content).toContain('Summary shown.');
  });

  it('show_summary: any other span compares with the days just before it, with no link or budget', async () => {
    const out = await runTool(call('show_summary', { title: 'Lately', from: '2026-11-03', to: '2026-11-09' }), deps() as never);
    expect(apiMock.summary).toHaveBeenCalledWith(expect.objectContaining({ prev_from: '2026-10-27', prev_to: '2026-11-02' }));
    expect(out.card).toMatchObject({ kind: 'summary', link: null, budgetCents: null, prevCents: null });
  });

  it('show_entries: a card with the rows and their total', async () => {
    const out = await runTool(call('show_entries', { title: 'Coffee', from: '2026-11-01', to: '2026-11-30', search: 'coffee' }), deps() as never);
    expect(out.card).toMatchObject({ kind: 'entries', title: 'Coffee', totalCents: 950, more: 0 });
  });

  it('open_screen: links into analytics, a category drill-down and the report', async () => {
    const to = async (args: Record<string, unknown>) => ((await runTool(call('open_screen', { label: 'Go', ...args }), deps() as never)).card as { to: string } | undefined)?.to;
    expect(await to({ screen: 'analytics', period: 'year', day: '2025-03-04' })).toBe('/overview?p=year&d=2025-03-04');
    expect(await to({ screen: 'category', category: 'groceries' })).toBe(`/overview?c=${CATS[1]!.id}`);
    expect(await to({ screen: 'report', month: '2026-10' })).toBe('/report?m=2026-10');
    expect((await runTool(call('open_screen', { screen: 'category', category: 'Cars', label: 'x' }), deps() as never)).content).toMatch(/^error: no category/);
  });
});

describe('write tools only propose', () => {
  it('add_entries: checks amounts, matches categories, writes nothing', async () => {
    const bad = await runTool(call('add_entries', { entries: [{ amount: -3, description: 'x' }] }), deps() as never);
    expect(bad.content).toMatch(/^error: entries\.0\.amount/);
    const out = await runTool(call('add_entries', { entries: [{ amount: 4.5, description: 'Coffee', category: 'dining', when: '2026-11-10' }, { amount: '12,40', description: 'Lunch', category: 'Food' }] }), deps() as never);
    expect(out.content).toContain('Proposed');
    expect(out.content).toContain('Unknown categories (Food)');
    expect(out.card).toMatchObject({
      kind: 'action',
      status: 'pending',
      selected: [true, true],
      action: { type: 'add_entries', entries: [{ amount_cents: 450, category_id: CATS[0]!.id, occurred_at: '2026-11-10T12:00' }, { amount_cents: 1240, category_id: null }] },
    });
    expect(apiMock.createEntries).not.toHaveBeenCalled();
  });

  it('update_entries: needs ids it has seen, and only keeps what changes', async () => {
    const unseen = await runTool(call('update_entries', { changes: [{ id: 'cccccccc', category: 'Dining' }] }), deps() as never);
    expect(unseen.content).toMatch(/not an entry you have seen/);
    await runTool(call('list_entries', { from: '2026-11-01', to: '2026-11-30' }), deps() as never);
    const out = await runTool(call('update_entries', { changes: [{ id: '[cccccccc]', category: 'Dining', amount: 80 }] }), deps() as never);
    expect(out.card).toMatchObject({ action: { type: 'update_entries', changes: [{ patch: { category_id: CATS[0]!.id }, category_name: 'Dining' }] } });
    const same = await runTool(call('update_entries', { changes: [{ id: 'cccccccc', amount: 80 }] }), deps() as never);
    expect(same.content).toMatch(/Nothing would change/);
  });

  it('save_bill and set_budget validate and propose', async () => {
    const bill = await runTool(call('save_bill', { description: 'Netflix', amount: 18.9, cadence: 'monthly', due: '2026-11-15', category: 'Bills' }), deps() as never);
    expect(bill.card).toMatchObject({ action: { type: 'create_bill', bill: { amount_cents: 1890, cadence: 'monthly', first_due: '2026-11-15', mode: 'auto', paid: false } } });
    expect((await runTool(call('save_bill', { description: 'X', amount: 1, cadence: 'daily' }), deps() as never)).content).toMatch(/^error: cadence/);
    const budget = await runTool(call('set_budget', { category: 'Dining', amount: 250 }), deps() as never);
    expect(budget.card).toMatchObject({ action: { type: 'set_budget', category: { name: 'Dining' }, before: null, after: 25_000 } });
    expect((await runTool(call('set_budget', { amount: 2000 }), deps() as never)).content).toMatch(/Nothing would change/);
  });

  it('bill_action finds the bill by its short id', async () => {
    const b = { id: 'b9b9b9b9-x', description: 'Rent', amount_cents: 150_000, currency: 'CHF', next_due: '2026-12-01' } as Bill;
    apiMock.bills.mockResolvedValue({ bills: [b] });
    const out = await runTool(call('bill_action', { id: 'b9b9b9b9', action: 'pay' }), deps() as never);
    expect(out.card).toMatchObject({ action: { type: 'bill_action', action: 'pay', bill: { id: 'b9b9b9b9-x' } } });
  });
});

describe('the chat with cards', () => {
  const addCall = { id: 't1', name: 'add_entries', args: { entries: [{ amount: 4.5, description: 'Coffee', category: 'Dining' }, { amount: 3, description: 'Croissant', category: 'Dining' }] } };

  it('shows steps and a pending card; Confirm saves only the ticked rows and tells the model next time', async () => {
    generate.mockResolvedValueOnce({ text: '', toolCalls: [addCall] }).mockResolvedValueOnce({ text: 'Here they are, confirm below.', toolCalls: [] });
    await sendChat('add coffee 4.50 and a croissant 3', 'quick');
    const turn = chat.value[1];
    expect(turn).toMatchObject({ status: 'done', text: 'Here they are, confirm below.', steps: ['Prepared 2 entries to add'] });
    const card = (turn as { cards: Array<{ id: string; kind: string }> }).cards[0]!;
    expect(card.kind).toBe('action');
    toggleCardRow(card.id, 1);
    apiMock.createEntries.mockResolvedValue({ entries: [entry({ id: 'neweeeee-1', description: 'Coffee', amount_cents: 450, occurred_at: '2026-12-08T09:00' })] });
    await confirmCard(card.id);
    expect(apiMock.createEntries.mock.calls[0]![0]).toHaveLength(1);
    expect(apiMock.createEntries.mock.calls[0]![0][0]).toMatchObject({ description: 'Coffee', amount_cents: 450, category_id: CATS[0]!.id });
    expect((chat.value[1] as { cards: Array<{ status: string }> }).cards[0]!.status).toBe('done');
    // A second tap does nothing twice.
    await confirmCard(card.id);
    expect(apiMock.createEntries).toHaveBeenCalledTimes(1);

    generate.mockResolvedValueOnce({ text: 'Noted.', toolCalls: [] });
    await sendChat('thanks', 'quick');
    const parts = generate.mock.calls[2]![1].messages.at(-1).parts;
    expect(parts[0].text).toMatch(/^\(Note from the app: The person confirmed card .*added 1 entry: \[neweeeee\] Coffee 4\.50 CHF/);
    expect(parts[1].text).toBe('thanks');

    apiMock.deleteEntry.mockResolvedValue(undefined);
    await undoCard(card.id);
    expect(apiMock.deleteEntry).toHaveBeenCalledWith('neweeeee-1');
    expect((chat.value[1] as { cards: Array<{ status: string }> }).cards[0]!.status).toBe('undone');
  });

  it('Cancel writes nothing and is passed on', async () => {
    generate.mockResolvedValueOnce({ text: '', toolCalls: [addCall] }).mockResolvedValueOnce({ text: 'Confirm below.', toolCalls: [] });
    await sendChat('add coffee', 'quick');
    const card = (chat.value[1] as { cards: Array<{ id: string }> }).cards[0]!;
    cancelCard(card.id);
    await confirmCard(card.id);
    expect(apiMock.createEntries).not.toHaveBeenCalled();
    generate.mockResolvedValueOnce({ text: 'ok', toolCalls: [] });
    await sendChat('never mind', 'quick');
    expect(generate.mock.calls.at(-1)![1].messages.at(-1).parts[0].text).toContain('cancelled card');
  });

  it('streams the answer text into the turn while it comes', async () => {
    const seen: string[] = [];
    const stop = chat.subscribe((turns) => {
      const t = turns[1];
      if (t && t.role === 'assistant' && t.status === 'thinking' && t.text) seen.push(t.text);
    });
    generate.mockImplementationOnce(async (_m: unknown, _r: unknown, opts: { onText: (d: string) => void }) => {
      opts.onText('You spent ');
      opts.onText('12.00 CHF.');
      return { text: 'You spent 12.00 CHF.', toolCalls: [] };
    });
    await sendChat('how much', 'quick');
    stop();
    expect(seen).toEqual(['You spent ', 'You spent 12.00 CHF.']);
  });

  it('remembers with a card, and the prompt carries what is remembered', async () => {
    apiMock.addMemory.mockResolvedValue({ memory: { id: 'memmemme-1', text: 'Salary lands on the 25th', created_at: 1 } });
    generate.mockResolvedValueOnce({ text: '', toolCalls: [{ id: 'r', name: 'remember', args: { fact: 'Salary lands on the 25th' } }] }).mockResolvedValueOnce({ text: 'I will keep that in mind.', toolCalls: [] });
    await sendChat('remember my salary lands on the 25th', 'quick');
    expect((chat.value[1] as { cards: Array<{ kind: string; op: string }> }).cards[0]).toMatchObject({ kind: 'memory', op: 'saved' });
    generate.mockResolvedValueOnce({ text: 'ok', toolCalls: [] });
    await sendChat('next', 'quick');
    expect(generate.mock.calls.at(-1)![1].system).toContain('- [memmemme] Salary lands on the 25th');
  });

  it('sends a photo with the message, and keeps only a line for it in what is stored', async () => {
    user.value = { id: 'u1', email: 'a@b.c', created_at: 0 } as User;
    resetChat();
    generate.mockResolvedValueOnce({ text: 'That is a receipt.', toolCalls: [] });
    await sendChat('', 'auto', { image: { part: { kind: 'image', mimeType: 'image/jpeg', data: 'QUJD' }, thumb: 'data:image/jpeg;base64,QUJD' } });
    const [, req] = generate.mock.calls[0]!;
    expect(req.messages[0].parts.map((p: { kind: string }) => p.kind)).toEqual(['image', 'text']);
    expect(req.messages[0].parts[1].text).toMatch(/without a message/);
    expect(chat.value[0]).toMatchObject({ role: 'user', image: 'data:image/jpeg;base64,QUJD' });
    const saved = JSON.parse(store.get('tally.chat.v2.u1') ?? '{}');
    expect(saved.current.history[0].parts[0]).toEqual({ kind: 'text', text: '[a photo the person sent earlier]' });
  });

  it('keeps conversations per account: New chat files the current one, and it can be opened again', async () => {
    user.value = { id: 'u2', email: 'a@b.c', created_at: 0 } as User;
    resetChat();
    generate.mockResolvedValue({ text: 'answer', toolCalls: [] });
    await sendChat('first chat', 'quick');
    resetChat();
    expect(chat.value).toEqual([]);
    expect(pastChats.value.map((c) => c.title)).toEqual(['first chat']);
    await sendChat('second chat', 'quick');
    openPastChat(pastChats.value[0]!.id);
    expect(chat.value[0]).toMatchObject({ text: 'first chat' });
    expect(pastChats.value.map((c) => c.title)).toEqual(['second chat']);
    // Another account sees none of it.
    user.value = { id: 'u3', email: 'x@y.z', created_at: 0 } as User;
    expect(chat.value).toEqual([]);
    expect(pastChats.value).toEqual([]);
    user.value = { id: 'u2', email: 'a@b.c', created_at: 0 } as User;
    expect(chat.value[0]).toMatchObject({ text: 'first chat' });
  });
});
