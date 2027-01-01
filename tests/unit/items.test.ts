import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry, EntryItem } from '@shared/api';
import { addMonths, checkItems, isPlanDone, normalizeItems, normalizeQuantity, planSummary, planTotal, suggestPlan, type Purchase } from '@shared/items';
import { geminiParseSchema, type RawItem } from '@shared/schemas';

const generate = vi.hoisted(() => {
  // The store sets the page's language as it loads.
  vi.stubGlobal('document', { documentElement: {}, addEventListener() {} });
  return vi.fn();
});
vi.mock('@app/lib/ai/client', async (orig) => ({ ...(await orig<object>()), generate }));
const { dropInventedPrices, isCut, readNotes } = await import('@app/lib/convert');
const { itemDrafts, itemsOf, itemsProblem, products, sameItems, withKnownProducts } = await import('@app/lib/items');

const raw = (over: Partial<RawItem>): RawItem => ({ name: 'Milk', product: 'Milk', quantity: 1, unit: 'pcs', price: 1.7, fresh: false, ...over });
const item = (over: Partial<EntryItem> = {}): EntryItem => ({ name: 'Milk', product: 'Milk', quantity: 1, unit: 'pcs', amount_cents: 170, fresh: false, ...over });

describe('reading lines', () => {
  it('turns what the model wrote into whole cents and three units', () => {
    expect(
      normalizeItems([raw({ name: ' M-Drink   1L ', quantity: 2, price: 3.4, fresh: true }), raw({ name: 'Bananen', product: 'Bananas', quantity: 850, unit: 'g', price: '2,20' }), raw({ name: 'Rabatt', product: '', price: -1.5 }), raw({ name: '', product: '' }), raw({ price: null, quantity: 0 })]),
    ).toEqual([
      item({ name: 'M-Drink 1L', quantity: 2, amount_cents: 340, fresh: true }),
      item({ name: 'Bananen', product: 'Bananas', quantity: 0.85, unit: 'kg', amount_cents: 220 }),
      item({ name: 'Rabatt', product: 'Rabatt', amount_cents: -150 }),
      item({ amount_cents: null }),
    ]);
    expect(normalizeQuantity(5, 'dl')).toEqual({ quantity: 0.5, unit: 'l' });
  });

  it('never loses a receipt to one odd line, nor an unknown price to 0', () => {
    const parsed = geminiParseSchema.parse({ entries: [{ amount: 5, items: [{ name: 'Milk', price: null }, { name: 'Eggs', quantity: 'x', price: {}, fresh: 'yes' }] }, { amount: 5, items: 'none' }, { amount: 5 }] });
    expect(normalizeItems(parsed.entries[0]!.items).map((i) => [i.name, i.quantity, i.amount_cents])).toEqual([['Milk', 1, null], ['Eggs', 1, null]]);
    expect(parsed.entries[1]!.items).toBeNull();
    expect(parsed.entries[2]!.items).toBeNull();
  });

  it('checks the lines against the whole receipt, not just the person’s share', () => {
    const lines = [item({ amount_cents: 1000 }), item({ amount_cents: -100 })];
    expect(checkItems(lines, 900).state).toBe('match');
    expect(checkItems(lines, 450, 450).state).toBe('match');
    expect(checkItems(lines, 902).state).toBe('match'); // cash rounding
    expect(checkItems(lines, 950)).toMatchObject({ state: 'gap', gapCents: 50 });
    expect(checkItems([...lines, item({ amount_cents: null })], 950)).toMatchObject({ state: 'unpriced', unpriced: 1 });
  });
});

describe('editable rows', () => {
  it('round-trips, discounts and unknown prices included', () => {
    const items = [item({ quantity: 1.234, unit: 'kg', amount_cents: 123456 }), item({ amount_cents: -150 }), item({ amount_cents: null })];
    expect(sameItems(itemsOf(itemDrafts(items)), items)).toBe(true);
  });
  it('drops unnamed rows and says what is wrong with the others', () => {
    const [row] = itemDrafts([item()]);
    expect(itemsOf([{ ...row!, product: ' ' }])).toEqual([]);
    expect(itemsProblem([{ ...row!, product: '', quantity: 'x' }])).toBeNull();
    expect(itemsProblem([{ ...row!, quantity: '0' }])).toBe('items.badQuantity');
    expect(itemsProblem([{ ...row!, price: 'abc' }])).toBe('items.badPrice');
  });
  it('keeps how long it lasts only when it makes sense', () => {
    expect(normalizeItems([raw({ lasts_days: 7.4 }), raw({ lasts_days: 0 }), raw({ lasts_days: 99999 }), raw({})]).map((i) => i.lasts_days)).toEqual([7, undefined, undefined, undefined]);
  });
  it('keeps one product one name: by what is printed first, then by the name given', () => {
    const known = [{ product: 'Milk', names: ['Vollmilch 1L'] }];
    expect(withKnownProducts([item({ name: 'VOLLMILCH 1L', product: 'Whole milk' }), item({ name: 'x', product: 'milk' }), item({ name: 'Eggs', product: 'Eggs' })], known).map((i) => i.product)).toEqual(['Milk', 'Milk', 'Eggs']);
  });
});

describe('the plan', () => {
  const buy = (day: string, product: string, quantity: number, price: number | null, over: Partial<Purchase> = {}): Purchase => ({ month: day.slice(0, 7), day, product, product_key: product.toLowerCase(), quantity, unit: 'pcs', price_cents: price, fresh: false, lasts_days: null, ...over });
  const usual = (p: Purchase[], basis = [...new Set(p.map((x) => x.month))]) => suggestPlan(p, basis, '2026-12').usual;
  const names = (r: ReturnType<typeof suggestPlan>) => [r.usual.map((x) => x.product), r.sometimes.map((x) => x.product)];
  it('averages over the months with receipts and takes the last known price', () => {
    const s = usual([buy('2026-10-01', 'Milk', 8, 1360), buy('2026-11-01', 'Milk', 7, 1260), buy('2026-11-09', 'Milk', 1, null), buy('2026-11-09', 'Voucher', 1, -500), buy('2026-11-09', 'Lamp', 1, 4000)]);
    expect(s).toEqual([{ product: 'Milk', quantity: 8, unit: 'pcs', price_cents: 180, fresh: false, times: 3 }]);
  });
  it('needs two trips, in a single month too; kilos to a tenth; never zero', () => {
    expect(usual([buy('2026-10-01', 'Shoe polish', 1, 700), buy('2026-10-01', 'Shoe polish', 1, 700)])).toEqual([]);
    expect(usual([buy('2026-10-01', 'Bananas', 1, 250, { unit: 'kg' }), buy('2026-10-02', 'Bananas', 0.234, 60, { unit: 'kg' })]).map((x) => x.quantity)).toEqual([1.2]);
    expect(usual([buy('2026-10-01', 'Oil', 1, 1), buy('2026-11-01', 'A', 1, 1), buy('2026-12-01', 'Oil', 0.2, 1)])[0]!.quantity).toBe(1);
    expect(usual([])).toEqual([]);
  });
  it('is one product whether sold by the piece or by weight', () => {
    const s = usual([buy('2026-09-01', 'Bananas', 1, 250, { unit: 'kg' }), buy('2026-10-01', 'Bananas', 5, 300), buy('2026-11-01', 'Bananas', 1, 240, { unit: 'kg' })]);
    expect(s).toEqual([{ product: 'Bananas', quantity: 1, unit: 'kg', price_cents: 240, fresh: false, times: 3 }]);
  });
  it('offers what lasts long now and then, once it should be running out', () => {
    const polish = [buy('2026-03-01', 'Shampoo', 1, 500, { lasts_days: 90 }), buy('2026-09-20', 'Shampoo', 1, 520, { lasts_days: 90 })];
    const at = (month: string) => names(suggestPlan(polish, ['2026-09'], month));
    expect(at('2026-11')).toEqual([[], []]);
    expect(at('2026-12')).toEqual([[], ['Shampoo']]); // 20 Sept + 90 days: 19 Dec
    // Bought every month all the same: the trips say more than the estimate.
    const often = ['08', '09', '10', '11'].map((m) => buy(`2026-${m}-05`, 'Coffee', 1, 900, { lasts_days: 120 }));
    expect(names(suggestPlan(often, ['2026-09', '2026-10', '2026-11'], '2026-12'))).toEqual([['Coffee'], []]);
  });
  it('lets the choice per product win', () => {
    const p = [buy('2026-11-01', 'Milk', 4, 600), buy('2026-11-08', 'Milk', 4, 600), buy('2026-11-08', 'Bag', 1, 40), buy('2026-11-09', 'Bag', 1, 40), buy('2026-11-09', 'Rice', 2, 560)];
    const chosen = new Map([['milk', 'sometimes'], ['bag', 'never'], ['rice', 'monthly']] as const);
    const r = suggestPlan(p, ['2026-11'], '2026-12', chosen);
    expect(names(r)).toEqual([['Rice'], ['Milk']]);
    expect(r.sometimes[0]!.quantity).toBe(4); // as on the last trip
  });
  it('adds up, ticks and steps months', () => {
    expect(planTotal([{ quantity: 8, price_cents: 170 }, { quantity: 1.2, price_cents: 258 }, { quantity: 1, price_cents: null }])).toEqual({ cents: 1670, unpriced: 1 });
    expect([isPlanDone({ checked: null, bought: 2, quantity: 2 }), isPlanDone({ checked: false, bought: 2, quantity: 2 }), isPlanDone({ checked: true, bought: 0, quantity: 2 })]).toEqual([true, false, true]);
    expect([addMonths('2027-01', -3), addMonths('2026-12', 1)]).toEqual(['2026-10', '2027-01']);
  });
});

describe('a list at a glance', () => {
  const thing = (quantity: number, price_cents: number | null, bought = 0, checked: boolean | null = null) => ({ quantity, price_cents, bought, checked });

  it('has no amount, rather than zero, when nothing has a price', () => {
    expect(planSummary([thing(1, null), thing(3, null)])).toEqual({ done: 0, left: 2, leftCents: null, allCents: null, unpriced: 2 });
    expect(planSummary([])).toEqual({ done: 0, left: 0, leftCents: null, allCents: null, unpriced: 0 });
  });

  it('counts what is priced and says how much is not', () => {
    expect(planSummary([thing(2, 300), thing(1, null)])).toEqual({ done: 0, left: 2, leftCents: 600, allCents: 600, unpriced: 1 });
  });

  it('takes off what is bought, in part or whole', () => {
    expect(planSummary([thing(8, 180, 3), thing(2, 300, 2), thing(1, 960, 0, true)])).toEqual({ done: 2, left: 1, leftCents: 900, allCents: 3000, unpriced: 0 });
    // Only unpriced things are left: what they cost is unknown, what the list costs is not.
    expect(planSummary([thing(1, 500, 1), thing(1, null)])).toMatchObject({ leftCents: null, allCents: 500, unpriced: 1 });
  });
});

describe('old notes', () => {
  beforeEach(() => generate.mockReset());
  const entry = (id: string, note: string): Entry => ({ id, note, amount_cents: 9640, currency: 'CHF', home_cents: 9640, description: 'Coop', category_id: null, category_name: null, occurred_at: '2026-10-03T11:00', source: 'photo', bill_id: null, fixed: false, created_at: 1, updated_at: 1 });

  it('keeps only prices the note itself has', () => {
    const items = [item({ amount_cents: 340, quantity: 2 }), item({ amount_cents: 495 }), item({ amount_cents: 280 })];
    expect(dropInventedPrices(items, 'Milk 2 x 1.70, eggs 4,95, rice').map((i) => i.amount_cents)).toEqual([340, 495, null]);
    expect(isCut('Milk, eg…')).toBe(true);
    expect(isCut('Milk, eggs')).toBe(false);
  });

  it('matches answers to entries, and tells "no items" from "not answered"', async () => {
    products.value = [];
    generate.mockResolvedValue({ text: JSON.stringify({ receipts: [{ id: '1', items: [{ name: 'Bread', product: 'Bread', quantity: 1, unit: 'pcs', price: 4.2, fresh: true }] }, { id: 2, items: [] }, { id: '9', items: [] }] }) });
    const model = { provider: 'gemini', model: 'm', apiKey: 'k' } as never;
    const out = await readNotes(model, [entry('a', 'Bread, fruit'), entry('b', 'with Léa'), entry('c', 'Eggs')]);
    expect([...out.keys()]).toEqual(['a', 'b']);
    expect(out.get('a')).toEqual([item({ name: 'Bread', product: 'Bread', amount_cents: null, fresh: true })]);
    expect(out.get('b')).toEqual([]);
    const sent = JSON.stringify(generate.mock.calls[0]![1]);
    expect(sent).toContain('Bread, fruit');
    expect(sent).not.toContain('"a"');
    generate.mockResolvedValue({ text: '{"receipts": 3}' });
    await expect(readNotes(model, [entry('a', 'x')])).rejects.toMatchObject({ code: 'bad_response' });
  });
});
