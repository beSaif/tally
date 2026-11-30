import { beforeEach, describe, expect, it, vi } from 'vitest';

// The store reads window.localStorage and sets document.documentElement.lang at import time.
const data = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => data.get(k) ?? null,
  setItem: (k: string, v: string) => void data.set(k, v),
  removeItem: (k: string) => void data.delete(k),
};
vi.stubGlobal('window', { localStorage, addEventListener: () => undefined, matchMedia: () => ({ matches: false, addEventListener: () => undefined }) });
vi.stubGlobal('localStorage', localStorage);
vi.stubGlobal('document', { documentElement: {}, addEventListener: () => undefined });
vi.stubGlobal('navigator', { languages: ['en'], language: 'en' });

const { checkModelFor, createSuggestionCache, effectiveLabel, maskKeyTail, modelMenu, pickableProviders, pickerDraft, prettyModel, sortSuggestions } = await import('@app/lib/ai-settings');
const { DEFAULT_MODELS } = await import('@app/lib/ai/models');
const store = await import('@app/lib/store');

describe('ai-settings helpers', () => {
  it('masks a key down to its last four characters', () => {
    expect(maskKeyTail('AIzaSyDxxxxxxxxxxxQx4a')).toBe('•••• Qx4a');
    expect(maskKeyTail('  sk-ant-abcdef1234 ')).toBe('•••• 1234');
    expect(maskKeyTail('short')).toBe('••••');
    expect(maskKeyTail('')).toBe('');
  });

  it('checks Gemini against the account model and others against their fast default', () => {
    expect(checkModelFor('gemini', 'gemini-x')).toBe('gemini-x');
    expect(checkModelFor('openai', 'gemini-x')).toBe(DEFAULT_MODELS.openai.fast);
    expect(checkModelFor('anthropic', 'gemini-x')).toBe(DEFAULT_MODELS.anthropic.fast);
  });

  it('offers only providers with a key, in the usual order', () => {
    expect(pickableProviders({})).toEqual([]);
    expect(pickableProviders({ anthropic: 'k', gemini: 'g' })).toEqual(['gemini', 'anthropic']);
    expect(pickableProviders({ openai: '' })).toEqual([]);
  });

  it('labels what is in effect', () => {
    expect(effectiveLabel({ provider: 'openai', model: 'gpt-5.4-mini' })).toBe('OpenAI · gpt-5.4-mini');
    expect(effectiveLabel({ provider: 'gemini', model: 'models/gemini-2.5-flash' })).toBe('Google Gemini · gemini-2.5-flash');
    expect(effectiveLabel(null)).toBeNull();
  });

  it('starts a picker from the saved pick only while its key exists', () => {
    const resolved = { provider: 'gemini' as const, model: 'g' };
    expect(pickerDraft({ provider: 'openai', model: 'o' }, resolved, { openai: 'k', gemini: 'k' })).toEqual({ provider: 'openai', model: 'o' });
    expect(pickerDraft({ provider: 'openai', model: 'o' }, resolved, { gemini: 'k' })).toEqual(resolved);
    expect(pickerDraft(undefined, null, {})).toBeNull();
  });

  it('cleans suggestions: dedupes, strips models/, keeps order, current first', () => {
    expect(sortSuggestions(['models/a', 'b', 'a', ' ', 'c'])).toEqual(['a', 'b', 'c']);
    expect(sortSuggestions(['a', 'b', 'c'], 'models/c')).toEqual(['c', 'a', 'b']);
  });

  it('caches a provider list per key, shares in-flight loads and retries failures', async () => {
    const load = vi.fn().mockResolvedValue(['x', 'y']);
    const cache = createSuggestionCache(load);
    expect(cache.peek('openai', 'k')).toBeUndefined();
    const [a, b] = await Promise.all([cache.get('openai', 'k'), cache.get('openai', 'k')]);
    expect(a).toEqual(['x', 'y']);
    expect(b).toEqual(['x', 'y']);
    await cache.get('openai', 'k');
    expect(load).toHaveBeenCalledTimes(1);
    expect(cache.peek('openai', 'k')).toEqual(['x', 'y']);
    await cache.get('openai', 'other-key');
    expect(load).toHaveBeenCalledTimes(2);

    const flaky = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue(['m']);
    const c2 = createSuggestionCache(flaky);
    expect(await c2.get('gemini', 'k')).toEqual([]);
    expect(await c2.get('gemini', 'k')).toEqual(['m']);
  });
});

describe('store AI functions', () => {
  beforeEach(() => {
    for (const p of ['gemini', 'openai', 'anthropic'] as const) store.forgetAiKey(p);
    store.setModelPref('fast', null);
    store.setModelPref('deep', null);
    data.clear();
  });

  it('has no model without a key', () => {
    expect(store.hasAiKey.value).toBe(false);
    expect(store.resolveModel('fast')).toBeNull();
    expect(store.resolveModel('deep')).toBeNull();
  });

  it('saves and forgets keys per provider', () => {
    store.saveAiKey('openai', '  sk-1  ');
    expect(store.aiKeys.value).toEqual({ openai: 'sk-1' });
    expect(store.hasAiKey.value).toBe(true);
    store.saveAiKey('anthropic', 'sk-ant-1');
    store.forgetAiKey('openai');
    expect(store.aiKeys.value).toEqual({ anthropic: 'sk-ant-1' });
    store.saveAiKey('anthropic', '   ');
    expect(store.hasAiKey.value).toBe(false);
  });

  it('defaults to Gemini with the account model, then the first provider with a key', () => {
    store.saveAiKey('openai', 'o');
    expect(store.resolveModel('fast')).toEqual({ provider: 'openai', model: DEFAULT_MODELS.openai.fast, key: 'o' });
    expect(store.resolveModel('deep')).toEqual({ provider: 'openai', model: DEFAULT_MODELS.openai.deep, key: 'o' });
    store.saveAiKey('gemini', 'g');
    expect(store.resolveModel('fast')).toMatchObject({ provider: 'gemini', key: 'g' });
    // Deep prefers a paid-only provider over Gemini Pro, which free keys can rarely use.
    expect(store.resolveModel('deep')).toEqual({ provider: 'openai', model: DEFAULT_MODELS.openai.deep, key: 'o' });
  });

  it('lists deep candidates: pick, provider defaults (Anthropic, OpenAI, Gemini), then the fast model', () => {
    store.saveAiKey('gemini', 'g');
    store.saveAiKey('anthropic', 'a');
    store.setModelPref('deep', { provider: 'gemini', model: 'gemini-x-pro' });
    expect(store.modelCandidates('deep').map((m) => `${m.provider}:${m.model}`)).toEqual([
      'gemini:gemini-x-pro',
      `anthropic:${DEFAULT_MODELS.anthropic.deep}`,
      `gemini:${DEFAULT_MODELS.gemini.deep}`,
      `gemini:${store.model.value}`,
      `anthropic:${DEFAULT_MODELS.anthropic.fast}`,
    ]);
    store.forgetAiKey('anthropic');
    store.setModelPref('deep', null);
    expect(store.modelCandidates('deep').map((m) => m.model)).toEqual([DEFAULT_MODELS.gemini.deep, store.model.value]);
  });

  it('uses a picked model while its key exists, and falls back when it is removed or reset', () => {
    store.saveAiKey('gemini', 'g');
    store.saveAiKey('anthropic', 'a');
    store.setModelPref('deep', { provider: 'anthropic', model: ' claude-x ' });
    expect(store.resolveModel('deep')).toEqual({ provider: 'anthropic', model: 'claude-x', key: 'a' });
    expect(JSON.parse(data.get('tally.ai.models') ?? '{}')).toEqual({ deep: { provider: 'anthropic', model: 'claude-x' } });
    store.forgetAiKey('anthropic');
    expect(store.resolveModel('deep')).toMatchObject({ provider: 'gemini', model: DEFAULT_MODELS.gemini.deep });
    store.saveAiKey('anthropic', 'a');
    store.setModelPref('deep', null);
    expect(store.resolveModel('deep')).toMatchObject({ provider: 'anthropic', model: DEFAULT_MODELS.anthropic.deep });
    expect(data.has('tally.ai.models')).toBe(false);
  });
});

describe('model menu', () => {
  it('names models the way people say them', () => {
    expect(prettyModel('claude-sonnet-5-5')).toBe('Claude Sonnet 5.5');
    expect(prettyModel('claude-opus-5')).toBe('Claude Opus 5');
    expect(prettyModel('gpt-5.4-mini')).toBe('GPT-5.4 mini');
    expect(prettyModel('gpt-4o')).toBe('GPT-4o');
    expect(prettyModel('gpt-6.2-sol')).toBe('GPT-6.2 Sol');
    expect(prettyModel('o4-mini')).toBe('o4-mini');
    expect(prettyModel('models/gemini-2.5-flash')).toBe('Gemini 2.5 Flash');
    expect(prettyModel('gemini-2.5-flash-lite')).toBe('Gemini 2.5 Flash Lite');
    expect(prettyModel('gemini-3.1-pro-preview')).toBe('Gemini 3.1 Pro (preview)');
    expect(prettyModel('some-custom-thing')).toBe('some-custom-thing');
  });

  it('puts this tier\'s default first, then the other tier\'s, then the rest without snapshots or legacy', () => {
    const live = ['gpt-5.4', 'gpt-5.4-2026-03-05', 'gpt-5.4-mini', 'gpt-5.4-nano', 'gpt-5.3-codex', 'gpt-4-turbo', 'gpt-3.5-turbo', 'gpt-6.2-sol-healthcare', 'gpt-live-1', 'o4-mini'];
    const menu = modelMenu('openai', 'fast', live, 'gpt-5.4-mini');
    expect(menu.recommended).toEqual([
      { id: DEFAULT_MODELS.openai.fast, label: 'GPT-5.4 mini', note: 'fast' },
      { id: DEFAULT_MODELS.openai.deep, label: 'GPT-5.4', note: 'deep' },
    ]);
    expect(menu.others.map((o) => o.id)).toEqual(['gpt-5.4-nano', 'o4-mini']);
  });

  it('keeps the current model listed even when it is a snapshot or a custom id', () => {
    expect(modelMenu('openai', 'deep', ['gpt-5.4-2026-03-05'], 'gpt-5.4-2026-03-05').others.map((o) => o.id)).toEqual(['gpt-5.4-2026-03-05']);
    expect(modelMenu('anthropic', 'deep', [], 'my-finetune').others).toEqual([{ id: 'my-finetune', label: 'my-finetune', note: 'current' }]);
  });
});

