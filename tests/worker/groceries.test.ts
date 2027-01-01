import { beforeEach, describe, expect, it } from 'vitest';
import { applyD1Migrations, env } from 'cloudflare:test';
import type { Entry, EntryItem, GroceryPlan, NewEntry, Product } from '@shared/api';
import { api, signup, type Session } from './helpers';

const item = (product: string, amount_cents: number | null, over: Partial<EntryItem> = {}): EntryItem => ({ name: product, product, quantity: 1, unit: 'pcs', amount_cents, fresh: false, ...over });
const receipt = (occurred_at: string, items: EntryItem[], over: Partial<NewEntry> = {}): NewEntry => ({
  amount_cents: items.reduce((n, i) => n + (i.amount_cents ?? 0), 0),
  description: 'Migros',
  category: 'Groceries',
  occurred_at,
  source: 'photo',
  items,
  ...over,
});

let s: Session;
beforeEach(async () => {
  s = await signup();
});

async function add(...entries: NewEntry[]): Promise<Entry[]> {
  const res = await api('/api/entries', { body: { entries }, cookie: s.cookie });
  expect(res.status).toBe(201);
  return ((await res.json()) as { entries: Entry[] }).entries;
}
const plan = async (month: string, today: string, who = s) => (await (await api(`/api/groceries/plan?month=${month}&today=${today}`, { cookie: who.cookie })).json()) as GroceryPlan;
const rows = async (sql: string, ...b: unknown[]) => (await env.DB.prepare(sql).bind(...b).all()).results;

describe('items on entries', () => {
  it('stores a receipt in its order and lists, patches, clears and cascades it', async () => {
    const items = [item('Milk', 340, { name: 'M-Drink 1L', quantity: 2, fresh: true }), item('Bananas', 310, { quantity: 1.234, unit: 'kg' }), item('Bag', null, { lasts_days: 30 })];
    const [e] = await add(receipt('2026-10-03T11:00', items, { amount_cents: 700 }));
    expect(e!.items).toEqual(items);
    const list = (await (await api('/api/entries?from=2026-10-01&to=2026-10-31', { cookie: s.cookie })).json()) as { entries: Entry[] };
    expect(list.entries[0]!.items).toEqual(items);
    expect(list.entries[0]!.amount_cents).toBe(700);

    const patch = async (body: unknown) => ((await (await api(`/api/entries/${e!.id}`, { method: 'PATCH', body, cookie: s.cookie })).json()) as { entry: Entry }).entry;
    expect((await patch({ note: 'x' })).items).toHaveLength(3);
    expect((await patch({ items: [item('Eggs', 495)] })).items).toEqual([item('Eggs', 495)]);
    expect((await patch({ items: [] })).items).toEqual([]);
    await patch({ items });
    await api(`/api/entries/${e!.id}`, { method: 'DELETE', cookie: s.cookie });
    expect(await rows('SELECT 1 FROM entry_items WHERE entry_id = ?', e!.id)).toHaveLength(0);
  });

  it('does not double the lines when a save is retried', async () => {
    const r = receipt('2026-10-03T11:00', [item('Milk', 170)], { client_id: 'device-0001' });
    await add(r);
    const [again] = await add(r);
    expect(again!.items).toHaveLength(1);
  });

  it('takes a long receipt and refuses bad lines', async () => {
    const [e] = await add(receipt('2026-10-03T11:00', Array.from({ length: 200 }, (_, i) => item(`P${i}`, 100))));
    expect(e!.items).toHaveLength(200);
    expect(e!.items![199]!.product).toBe('P199');
    const bad = await api('/api/entries', { body: { entries: [receipt('2026-10-03T11:00', [item('Milk', 1, { quantity: 0 })])] }, cookie: s.cookie });
    expect(bad.status).toBe(400);
  });

  it('never writes to someone else’s entry', async () => {
    const [e] = await add(receipt('2026-10-03T11:00', [item('Milk', 170)]));
    const other = await signup();
    expect((await api(`/api/entries/${e!.id}`, { method: 'PATCH', body: { items: [] }, cookie: other.cookie })).status).toBe(404);
    await api('/api/groceries/products/rename', { body: { from: 'Milk', to: 'Evil' }, cookie: other.cookie });
    expect(await rows('SELECT product FROM entry_items WHERE entry_id = ?', e!.id)).toEqual([{ product: 'Milk' }]);
  });

  it('finds an entry by what was on the receipt, and exports it', async () => {
    await add(receipt('2026-10-03T11:00', [item('Milk', 340, { name: 'Vollmilch', quantity: 2 })]), receipt('2026-10-04T11:00', [item('Rice', 280)]));
    const q = async (w: string) => ((await (await api(`/api/entries/search?q=${w}`, { cookie: s.cookie })).json()) as { count: number; total_cents: number });
    expect(await q('milk')).toMatchObject({ count: 1, total_cents: 340 });
    expect(await q('vollmilch')).toMatchObject({ count: 1 });
    expect(await q('2.80')).toMatchObject({ count: 1 });
    expect(await (await api('/api/export.csv?from=2026-10-01&to=2026-10-31', { cookie: s.cookie })).text()).toContain('Milk 2 pcs 3.40');
  });
});

describe('the month plan', () => {
  const two = (m: string) => receipt(`2026-${m}-03T11:00`, [item('Milk', 510, { quantity: 3, fresh: true })]);

  it('suggests the monthly average at the last price, without one-offs', async () => {
    await add(two('10'), receipt('2026-11-03T11:00', [item('Milk', 900, { quantity: 5, fresh: true }), item('Candles', 700)]));
    const p = await plan('2026-12', '2026-11-30');
    // November still runs: only October counts.
    expect(p.based_on).toEqual(['2026-10']);
    const q = await plan('2026-12', '2026-12-01');
    expect(q.based_on).toEqual(['2026-10', '2026-11']);
    expect(q.suggestions).toEqual([{ product: 'Milk', quantity: 4, unit: 'pcs', price_cents: 180, fresh: true, times: 2 }]);
  });

  const spent = (day: string, description: string, amount_cents: number, category = 'Groceries'): NewEntry => ({ amount_cents, description, category, occurred_at: `${day}T12:00`, source: 'text' });

  it('counts what an expense without a receipt is named after, and ticks it off', async () => {
    await add(spent('2026-10-15', 'Chicken', 2800), spent('2026-10-28', 'chicken', 3000), spent('2026-11-09', 'Chicken', 2000), spent('2026-11-10', 'Chicken', 900, 'Dining'));
    // A shop's name, known from a list of them or from a receipt with items.
    await add(...['2026-10-02', '2026-11-02'].flatMap((d) => [spent(d, 'Migros', 900), spent(d, 'Corner shop', 500)]), receipt('2026-11-20T11:00', [item('Candles', 700)], { description: 'Corner Shop' }));
    const p = await plan('2026-12', '2026-12-01');
    expect(p.suggestions).toEqual([{ product: 'Chicken', quantity: 2, unit: 'pcs', price_cents: 2000, fresh: false, times: 3 }]);
    await api('/api/groceries/plan', { body: { month: '2026-12', items: [{ product: 'Chicken', quantity: 2, unit: 'pcs' }] }, cookie: s.cookie });
    await add(spent('2026-12-03', 'Chicken', 2100));
    expect((await plan('2026-12', '2026-12-04')).items[0]!.bought).toBe(1);
  });

  it('says what groceries cost, receipts or not, and what is usual', async () => {
    expect((await plan('2026-12', '2026-12-10')).spend).toEqual({ cents: 0, usual_cents: null, last_cents: null });
    await add(spent('2026-08-10', 'Groceries', 99900), two('10'), spent('2026-10-20', 'Chicken', 9490), spent('2026-11-05', 'Migros', 30000), spent('2026-11-05', 'Cinema', 5000, 'Fun'), spent('2026-12-02', 'Migros', 4000));
    // September had nothing and August is too far back: October and November count.
    expect((await plan('2026-12', '2026-12-10')).spend).toEqual({ cents: 4000, usual_cents: 20000, last_cents: 30000 });
    // December still runs: it is neither usual nor "last month" yet.
    expect((await plan('2027-01', '2026-12-10')).spend).toEqual({ cents: 0, usual_cents: 20000, last_cents: null });
    const cats = (await rows("SELECT id FROM categories WHERE user_id = ? AND name = 'Groceries'", s.userId)) as { id: string }[];
    await env.DB.prepare("UPDATE categories SET name = 'Food' WHERE id = ?").bind(cats[0]!.id).run();
    expect((await plan('2026-12', '2026-12-10')).spend!.cents).toBe(4000);
    await env.DB.prepare('DELETE FROM categories WHERE user_id = ?').bind(s.userId).run();
    expect((await plan('2026-12', '2026-12-10')).spend).toBeNull();
  });

  it('uses the running month when there is nothing else, and looks back three months across a new year', async () => {
    await add(receipt('2026-09-03T11:00', [item('Old', 100)]), two('12'));
    expect((await plan('2027-01', '2026-12-20')).based_on).toEqual(['2026-12']);
  });

  it('ticks off what receipts bring in, lets a hand tick win, and undoes with the receipt', async () => {
    const post = await api('/api/groceries/plan', { body: { month: '2026-10', items: [{ product: 'Milk', quantity: 4, unit: 'pcs', price_cents: 170 }, { product: 'Rice', quantity: 1, unit: 'kg' }] }, cookie: s.cookie });
    expect(post.status).toBe(201);
    const [e] = await add(two('10'));
    let p = await plan('2026-10', '2026-10-05');
    expect(p.items.map((i) => [i.product, i.bought, i.checked])).toEqual([['Milk', 3, null], ['Rice', 0, null]]);
    await api(`/api/groceries/plan/${p.items[1]!.id}`, { method: 'PATCH', body: { checked: true }, cookie: s.cookie });
    await api(`/api/entries/${e!.id}`, { method: 'DELETE', cookie: s.cookie });
    p = await plan('2026-10', '2026-10-05');
    expect(p.items.map((i) => [i.bought, i.checked])).toEqual([[0, null], [0, true]]);
  });

  it('keeps lists private and products unique on them', async () => {
    const body = { month: '2026-10', items: [{ product: 'Milk', quantity: 4, unit: 'pcs' }, { product: 'Eggs', quantity: 1, unit: 'pcs' }] };
    await api('/api/groceries/plan', { body, cookie: s.cookie });
    await api('/api/groceries/plan', { body: { month: '2026-10', items: [{ product: 'milk', quantity: 6, unit: 'pcs' }] }, cookie: s.cookie });
    const p = await plan('2026-10', '2026-10-05');
    expect(p.items.map((i) => i.quantity)).toEqual([6, 1]);
    const other = await signup();
    expect((await plan('2026-10', '2026-10-05', other)).items).toEqual([]);
    const id = p.items[0]!.id;
    expect((await api(`/api/groceries/plan/${id}`, { method: 'PATCH', body: { quantity: 1 }, cookie: other.cookie })).status).toBe(404);
    expect((await api(`/api/groceries/plan/${id}`, { method: 'DELETE', cookie: other.cookie })).status).toBe(404);
    expect((await api(`/api/groceries/plan/${id}`, { method: 'PATCH', body: { product: 'Éggs' }, cookie: s.cookie })).status).toBe(400);
  });

  it('merges two products into one, on receipts and lists', async () => {
    await add(receipt('2026-09-03T11:00', [item('Vollmilch', 170), item('Milk', 180)]));
    await api('/api/groceries/plan', { body: { month: '2026-10', items: [{ product: 'Vollmilch', quantity: 2, unit: 'pcs' }, { product: 'Milk', quantity: 3, unit: 'pcs' }] }, cookie: s.cookie });
    expect(await (await api('/api/groceries/products/rename', { body: { from: 'Vollmilch', to: 'Milk' }, cookie: s.cookie })).json()).toEqual({ renamed: 1 });
    const { products } = (await (await api('/api/groceries/products', { cookie: s.cookie })).json()) as { products: Product[] };
    expect(products).toHaveLength(1);
    expect(products[0]!.names.sort()).toEqual(['Milk', 'Vollmilch']);
    expect((await plan('2026-10', '2026-10-05')).items.map((i) => [i.product, i.quantity])).toEqual([['Milk', 5]]);
  });
});

describe('how often a product is wanted', () => {
  const habit = (product: string, h: string | null, who = s) => api('/api/groceries/products/habit', { method: 'PUT', body: { product, habit: h }, cookie: who.cookie });
  const names = (p: GroceryPlan) => ({ list: p.items.map((i) => i.product), usual: p.suggestions.map((i) => i.product), sometimes: p.sometimes.map((i) => i.product) });

  it('puts "every month" on each new list once, and what is taken off stays off', async () => {
    await add(receipt('2026-10-03T11:00', [item('Milk', 510, { quantity: 3, fresh: true }), item('Polish', 700)]));
    expect(names(await plan('2026-11', '2026-11-01'))).toEqual({ list: [], usual: [], sometimes: [] });
    expect((await habit('milk', 'monthly')).status).toBe(204);
    const nov = await plan('2026-11', '2026-11-01');
    expect(nov.items).toMatchObject([{ product: 'Milk', quantity: 3, price_cents: 170, fresh: true, checked: null, habit: 'monthly' }]);
    await api(`/api/groceries/plan/${nov.items[0]!.id}`, { method: 'DELETE', cookie: s.cookie });
    expect(names(await plan('2026-11', '2026-11-02'))).toEqual({ list: [], usual: ['Milk'], sometimes: [] });
    // The next month may be planned ahead; later ones and past ones are left alone.
    expect(names(await plan('2026-12', '2026-11-02')).list).toEqual(['Milk']);
    expect(names(await plan('2027-01', '2026-11-02')).list).toEqual([]);
    expect(names(await plan('2026-10', '2026-11-02')).list).toEqual([]);
    // Two devices at once still list it once.
    await habit('Milk', 'monthly');
    await Promise.all([plan('2026-11', '2026-11-03'), plan('2026-11', '2026-11-03')]);
    expect(names(await plan('2026-11', '2026-11-03')).list).toEqual(['Milk']);
  });

  it('takes a thing never on a receipt as it was last listed', async () => {
    await api('/api/groceries/plan', { body: { month: '2026-10', items: [{ product: 'Market honey', quantity: 2, unit: 'pcs', price_cents: 900 }] }, cookie: s.cookie });
    await habit('Market honey', 'monthly');
    await habit('Salt', 'monthly');
    expect((await plan('2026-11', '2026-11-01')).items.map((i) => [i.product, i.quantity, i.price_cents])).toEqual([['Market honey', 2, 900], ['Salt', 1, null]]);
  });

  it('keeps "now and then" apart until it is bought, hides "never", and can be left to Tally again', async () => {
    await add(receipt('2026-09-03T11:00', [item('Milk', 170), item('Bag', 40)]), receipt('2026-10-03T11:00', [item('Milk', 170), item('Bag', 40)]));
    await habit('Milk', 'sometimes');
    await habit('Bag', 'never');
    expect(names(await plan('2026-11', '2026-11-01'))).toEqual({ list: [], usual: [], sometimes: ['Milk'] });
    const { products } = (await (await api('/api/groceries/products', { cookie: s.cookie })).json()) as { products: Product[] };
    expect(products.map((p) => [p.product, p.habit])).toEqual([['Bag', 'never'], ['Milk', 'sometimes']]);
    await add(receipt('2026-11-01T11:00', [item('Milk', 170)]));
    expect(names(await plan('2026-11', '2026-11-01')).sometimes).toEqual([]);
    await habit('Bag', null);
    expect(names(await plan('2026-11', '2026-11-01')).usual).toEqual(['Bag']);
    expect((await habit('Bag', 'weekly')).status).toBe(400);
  });

  it('follows a renamed product, keeps the choice of the name that stays, and is private', async () => {
    await add(receipt('2026-09-03T11:00', [item('Vollmilch', 170), item('Milk', 180)]));
    await habit('Vollmilch', 'monthly');
    const rename = (from: string, to: string) => api('/api/groceries/products/rename', { body: { from, to }, cookie: s.cookie });
    const chosen = () => rows('SELECT product, habit FROM product_habits WHERE user_id = ? ORDER BY product', s.userId);
    await rename('Vollmilch', 'Whole milk');
    expect(await chosen()).toEqual([{ product: 'Whole milk', habit: 'monthly' }]);
    await habit('Milk', 'sometimes');
    await rename('Whole milk', 'Milk');
    expect(await chosen()).toEqual([{ product: 'Milk', habit: 'sometimes' }]);
    const other = await signup();
    await habit('Milk', 'never', other);
    expect(await chosen()).toEqual([{ product: 'Milk', habit: 'sometimes' }]);
  });
});

describe('migration 0012', () => {
  it('leaves every row written before it exactly as it was', async () => {
    const before = env.TEST_MIGRATIONS.filter((m) => m.name < '0012');
    const after = env.TEST_MIGRATIONS.filter((m) => m.name >= '0012');
    expect(after[0]!.name).toBe('0012_entry_items.sql');
    // Back to the schema as it is in production today, with data in it.
    await env.DB.exec('DROP TABLE entry_items');
    await env.DB.exec('DROP TABLE plan_items');
    await env.DB.exec('DROP TABLE product_habits');
    await env.DB.exec('DROP TABLE plan_seeded');
    await env.DB.exec('ALTER TABLE entries DROP COLUMN items_skipped');
    await env.DB.prepare("DELETE FROM d1_migrations WHERE name >= '0012'").run();
    for (let i = 0; i < 300; i++) {
      await env.DB.prepare("INSERT INTO entries (id, user_id, amount_cents, currency, description, occurred_at, note, source, created_at, updated_at) VALUES (?, ?, ?, 'CHF', 'Migros', '2026-10-03T11:00', 'Milk, eggs', 'photo', 1, 1)")
        .bind(`old-${i}`, s.userId, i)
        .run();
    }
    const dump = () => rows('SELECT id, user_id, amount_cents, currency, home_cents, description, category_id, occurred_at, note, source, raw_input, bill_id, fixed, client_id, split_with, owed_cents, settled_at, created_at, updated_at FROM entries ORDER BY id');
    const was = await dump();
    await applyD1Migrations(env.DB, [...before, ...after]);
    expect(await dump()).toEqual(was);
    expect(was.length).toBeGreaterThanOrEqual(300);
    expect(await rows('SELECT 1 FROM entries WHERE items_skipped <> 0')).toHaveLength(0);
    expect(await rows('PRAGMA foreign_key_check')).toHaveLength(0);
  });
});

describe('migration 0013', () => {
  it('leaves receipts and lists exactly as they were', async () => {
    await add(receipt('2026-10-03T11:00', [item('Milk', 340, { quantity: 2, fresh: true }), item('Bag', null)]));
    await api('/api/groceries/plan', { body: { month: '2026-10', items: [{ product: 'Milk', quantity: 4, unit: 'pcs', price_cents: 170 }] }, cookie: s.cookie });
    await env.DB.exec('ALTER TABLE entry_items DROP COLUMN lasts_days');
    await env.DB.exec('DROP TABLE product_habits');
    await env.DB.exec('DROP TABLE plan_seeded');
    await env.DB.prepare("DELETE FROM d1_migrations WHERE name >= '0013'").run();
    const dump = async () => [await rows('SELECT id, entry_id, position, name, product, product_key, quantity, unit, amount_cents, fresh FROM entry_items ORDER BY id'), await rows('SELECT * FROM plan_items ORDER BY id'), await rows('SELECT * FROM entries ORDER BY id')];
    const was = await dump();
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    expect(await dump()).toEqual(was);
    expect(was[0]!.length).toBeGreaterThanOrEqual(2);
    expect((await plan('2026-10', '2026-10-05')).items).toHaveLength(1);
  });
});
