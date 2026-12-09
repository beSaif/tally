import { describe, expect, it } from 'vitest';
import { EMPTY_FILTER, filterFromQuery, filterToQuery, isFiltering, parseSearch, presetRange, searchParams } from '@shared/search';

describe('parseSearch', () => {
  it('splits words and amounts', () => {
    expect(parseSearch('  Coop  Shop ')).toEqual({ words: ['coop', 'shop'], amounts: [], min: null, max: null });
    expect(parseSearch('96.40')).toEqual({ words: [], amounts: [{ cents: 9640, text: '96.40' }], min: null, max: null });
    expect(parseSearch('12,5 coffee').amounts).toEqual([{ cents: 1250, text: '12,5' }]);
  });

  it('reads bounds and ranges, spaced or not', () => {
    expect(parseSearch('>50')).toMatchObject({ min: 5001, max: null });
    expect(parseSearch('> 50')).toMatchObject({ min: 5001, words: [] });
    expect(parseSearch('>=50 <=80.5')).toMatchObject({ min: 5000, max: 8050 });
    expect(parseSearch('<20')).toMatchObject({ max: 1999 });
    expect(parseSearch('20-50')).toMatchObject({ min: 2000, max: 5000 });
    expect(parseSearch('50 – 20')).toMatchObject({ min: 2000, max: 5000 });
    // The tighter bound wins.
    expect(parseSearch('>10 >30 <100 <60')).toMatchObject({ min: 3001, max: 5999 });
  });

  it('keeps at most eight terms', () => {
    expect(parseSearch('a b c d e f g h i j').words).toHaveLength(8);
  });
});

describe('filters in the URL', () => {
  it('round-trips through the query string', () => {
    const f = { q: 'coop', categories: ['a', 'none'], date: 'custom' as const, from: '2026-08-01', to: '2026-09-30', min: 5000, max: 12050 };
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filterToQuery(f))) if (v !== null) q.set(k, v);
    expect(q.toString()).toBe('q=coop&c=a%2Cnone&d=custom&from=2026-08-01&to=2026-09-30&min=50&max=120.50');
    expect(filterFromQuery(q)).toEqual(f);
  });

  it('drops what is malformed and knows when nothing filters', () => {
    const f = filterFromQuery(new URLSearchParams('d=soon&from=2026-08-01&min=x'));
    expect(f).toEqual(EMPTY_FILTER);
    expect(isFiltering(f)).toBe(false);
    expect(isFiltering({ ...EMPTY_FILTER, q: ' ' })).toBe(false);
    expect(isFiltering({ ...EMPTY_FILTER, date: 'month' })).toBe(true);
  });
});

describe('date presets', () => {
  const today = '2026-01-15';
  it('turns presets into days, across a new year', () => {
    expect(presetRange({ date: 'month', from: null, to: null }, today)).toEqual({ from: '2026-01-01', to: '2026-01-31' });
    expect(presetRange({ date: 'last', from: null, to: null }, today)).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(presetRange({ date: '3m', from: null, to: null }, today)).toEqual({ from: '2025-11-01', to: '2026-01-31' });
    expect(presetRange({ date: 'year', from: null, to: null }, today)).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(presetRange({ date: 'custom', from: '2026-03-01', to: '2026-02-01' }, today)).toEqual({ from: '2026-02-01', to: '2026-03-01' });
    expect(presetRange({ date: null, from: null, to: null }, today)).toEqual({ from: null, to: null });
  });

  it('builds the search query', () => {
    expect(searchParams({ ...EMPTY_FILTER, q: ' coop ', date: 'last', min: 1000 }, '2026-10-05')).toEqual({ q: 'coop', from: '2026-09-01', to: '2026-09-30', min: '10' });
  });
});
