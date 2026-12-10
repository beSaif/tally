import { describe, expect, it } from 'vitest';
import { frequentEntries, guessCategory, pastSpelling, quickParse, type PastEntry } from '@app/lib/quickparse';

const EN = [
  { id: 'g', name: 'Groceries' },
  { id: 'd', name: 'Dining' },
  { id: 't', name: 'Transport' },
  { id: 'f', name: 'Fun' },
  { id: 'b', name: 'Bills' },
  { id: 'k', name: 'Kids' },
];
const FR = [
  { id: 'c', name: 'Courses' },
  { id: 'r', name: 'Restaurants' },
  { id: 't', name: 'Transport' },
  { id: 'l', name: 'Loisirs' },
];

const past = (description: string, category_id: string | null, occurred_at: string, amount = 4.5, extra: Partial<PastEntry> = {}): PastEntry => ({
  description,
  category_id,
  occurred_at,
  amount_cents: Math.round(amount * 100),
  currency: 'CHF',
  ...extra,
});

describe('quickParse', () => {
  it('reads "thing number" lines, in either order', () => {
    expect(quickParse('coffee 4')).toMatchObject({ amountCents: 400, description: 'Coffee', currency: null, place: null });
    expect(quickParse('tram 3.60')).toMatchObject({ amountCents: 360, description: 'Tram' });
    expect(quickParse('4.50 café')).toMatchObject({ amountCents: 450, description: 'Café' });
    expect(quickParse('  Migros   lunch 14.90 ')).toMatchObject({ amountCents: 1490, description: 'Migros lunch' });
  });

  it('reads a place after "at", "chez", "à" or "@"', () => {
    expect(quickParse('groceries 23,40 at Coop')).toMatchObject({ amountCents: 2340, description: 'Groceries, Coop', head: 'groceries', place: 'Coop' });
    expect(quickParse('courses 23,40 chez Coop')).toMatchObject({ description: 'Courses, Coop' });
    expect(quickParse('café 4 à la gare')).toMatchObject({ description: 'Café, Gare' });
    // Inside the words, "au" / "à" is part of the name unless a capital follows.
    expect(quickParse('café au lait 4')).toMatchObject({ description: 'Café au lait', place: null });
    expect(quickParse('lunch au Molard 18')).toMatchObject({ description: 'Lunch, Molard' });
    expect(quickParse('4.50 at Starbucks')).toMatchObject({ description: 'Starbucks', head: 'starbucks' });
    expect(quickParse('lunch at Chez Ma 24.90')).toMatchObject({ amountCents: 2490, description: 'Lunch, Chez Ma' });
  });

  it('understands Swiss and French amounts and currencies', () => {
    expect(quickParse('rent 1’250')).toMatchObject({ amountCents: 125_000 });
    expect(quickParse("rent 1'250.50")).toMatchObject({ amountCents: 125_050 });
    expect(quickParse('lunch 12.-')).toMatchObject({ amountCents: 1200 });
    expect(quickParse('lunch 12,5')).toMatchObject({ amountCents: 1250 });
    expect(quickParse('CHF 12 lunch')).toMatchObject({ amountCents: 1200, currency: 'CHF', description: 'Lunch' });
    expect(quickParse('dinner 30 euros')).toMatchObject({ currency: 'EUR', description: 'Dinner' });
    expect(quickParse('croissant 2.20€')).toMatchObject({ amountCents: 220, currency: 'EUR' });
    expect(quickParse('book 15 £')).toMatchObject({ currency: 'GBP' });
    expect(quickParse('taxi 20 fr.')).toMatchObject({ currency: 'CHF', description: 'Taxi' });
  });

  it('drops one leading article', () => {
    expect(quickParse('a coffee 4')).toMatchObject({ description: 'Coffee' });
    expect(quickParse('un café 3.80')).toMatchObject({ description: 'Café' });
  });

  it('leaves anything richer to the AI', () => {
    for (const line of [
      '',
      'coffee',
      'lunch with Léa',
      'a coffee for 4',
      'coffee 4 yesterday',
      'café 4 hier',
      'coffee 4 croissant 3',
      'coffee 4 croissant',
      'Netflix 18.90 every month on the 15th',
      'piano lessons 140 monthly',
      'groceries 23.40 at coop, a coffee for 4 and the train to Lausanne 22.80 half fare',
      'how much on coffee in 2025',
      'combien pour le café 4',
      'coffee 4?',
      'dinner 84 split',
      'coffee x2 4',
      'coffee 0',
      '4',
      'chf 4',
      'one two three four five 4',
      'coffee 4 at',
      'Dinner at Bains des Pâquis with Léa, 42 francs, we split it',
    ]) {
      expect(quickParse(line), line).toBeNull();
    }
  });
});

describe('guessCategory', () => {
  it('prefers the category last used for the same thing', () => {
    const history = [past('Coffee', 'd', '2026-10-01T09:00'), past('coffee', 'k', '2026-10-04T09:00'), past('Tram', 't', '2026-10-03T08:00')];
    expect(guessCategory(quickParse('coffee 4')!, history, EN)).toBe('k');
    expect(guessCategory(quickParse('tram 3')!, history, EN)).toBe('t');
  });

  it('matches past entries written with a place, and places alone', () => {
    const history = [past('Brunch, Café du Marché', 'f', '2026-10-04T12:00'), past('Coop', 'k', '2026-10-02T12:00')];
    expect(guessCategory(quickParse('brunch 30')!, history, EN)).toBe('f');
    expect(guessCategory(quickParse('groceries 23 at coop')!, history, EN)).toBe('k');
  });

  it('keeps an explicit past "Other", but skips a category that is gone', () => {
    expect(guessCategory(quickParse('coffee 4')!, [past('Coffee', null, '2026-10-01T09:00')], EN)).toBeNull();
    expect(guessCategory(quickParse('coffee 4')!, [past('Coffee', 'gone', '2026-10-01T09:00')], EN)).toBe('d');
  });

  it('falls back to keywords, in English and French, onto the person’s category names', () => {
    expect(guessCategory(quickParse('tram 3.60')!, [], EN)).toBe('t');
    expect(guessCategory(quickParse('groceries 23,40 at Coop')!, [], EN)).toBe('g');
    expect(guessCategory(quickParse('cinema tickets 19')!, [], EN)).toBe('f');
    expect(guessCategory(quickParse('café 3.80')!, [], FR)).toBe('r');
    expect(guessCategory(quickParse('boulangerie 6.10')!, [], FR)).toBe('c');
    expect(guessCategory(quickParse('café 3.80')!, [], EN)).toBe('d');
    expect(guessCategory(quickParse('cinéma 19')!, [], FR)).toBe('l');
    expect(guessCategory(quickParse('internet 60')!, [], EN)).toBe('b');
    // A default category the person removed: Other.
    expect(guessCategory(quickParse('internet 60')!, [], FR)).toBeNull();
    expect(guessCategory(quickParse('plumber 120')!, [], EN)).toBeNull();
  });
});

describe('pastSpelling', () => {
  it('reuses how the thing was written before', () => {
    expect(pastSpelling('Tpg ticket', [past('TPG ticket', 't', '2026-10-01T08:00')])).toBe('TPG ticket');
    expect(pastSpelling('Coffee', [])).toBe('Coffee');
  });
});

describe('frequentEntries', () => {
  it('ranks the same thing at the same amount by how often, then how recently', () => {
    const history = [
      past('Coffee', 'd', '2026-10-02T09:00', 4.5),
      past('coffee', 'd', '2026-10-05T09:00', 4.5),
      past('Coffee', 'd', '2026-10-03T09:00', 4.2),
      past('TPG ticket', 't', '2026-10-05T18:00', 3),
      past('TPG ticket', 't', '2026-10-03T08:00', 3),
      past('Migros lunch', 'g', '2026-10-05T12:40', 14.9),
      past('Internet', 'b', '2026-10-02T07:30', 60, { bill_id: 'bill1' }),
      past('Internet', 'b', '2026-09-02T07:30', 60, { bill_id: 'bill1' }),
    ];
    const top = frequentEntries(history);
    expect(top.map((r) => `${r.description} ${r.amountCents}`)).toEqual(['TPG ticket 300', 'coffee 450', 'Migros lunch 1490']);
    expect(top[1]).toMatchObject({ count: 2, categoryId: 'd', currency: 'CHF' });
    expect(frequentEntries(history, 1)).toHaveLength(1);
    expect(frequentEntries([])).toEqual([]);
  });
});
