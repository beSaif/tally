/**
 * App-wide state (signals): session, user, settings, categories and this device's AI keys.
 * Keys live only in localStorage (spec §7.6); they are tagged with the account that saved them so a
 * second account on a shared device is not silently handed someone else's keys.
 * The Gemini key keeps its original storage slot; OpenAI and Anthropic keys share a JSON slot.
 * Which model runs each tier (fast / deep) is a per-device choice too, since it depends on the keys.
 */
import { computed, effect, signal } from '@preact/signals';
import type { Bootstrap, CategoriesInput, Category, CategoryPatch, Language, Settings, SettingsInput, User } from '@shared/api';
import { DEFAULT_CURRENCY, DEFAULT_MODEL, GEMINI_KEY_STORAGE } from '@shared/constants';
import { api, isApiError } from './api';
import { DEFAULT_MODELS } from './ai/models';
import { PROVIDERS, type ModelRef, type ProviderId, type ResolvedModel, type Tier } from './ai/types';
import { lang, languagePref } from '../i18n';

export type SessionState = 'loading' | 'anon' | 'authed';

export const sessionState = signal<SessionState>('loading');
export const user = signal<User | null>(null);
export const settings = signal<Settings | null>(null);
export const categories = signal<Category[]>([]);
/** This device's keys, per provider (only those saved). */
export const aiKeys = signal<Partial<Record<ProviderId, string>>>({});
export const geminiKey = computed(() => aiKeys.value.gemini ?? null);
export const hasAiKey = computed(() => PROVIDERS.some((p) => Boolean(aiKeys.value[p])));
/** The models picked for each tier on this device; unset = sensible default (see resolveModel). */
export const modelPrefs = signal<Partial<Record<Tier, ModelRef>>>({});
/** Language shown while it is being chosen in setup, before it is saved. */
export const languagePreview = signal<Language | null>(null);

export const model = computed(() => settings.value?.model?.trim() || DEFAULT_MODEL);
export const currency = computed(() => settings.value?.currency ?? DEFAULT_CURRENCY);
export const categoryNames = computed(() => categories.value.map((c) => c.name));

effect(() => {
  languagePref.value = languagePreview.value ?? settings.value?.language ?? 'auto';
});
effect(() => {
  document.documentElement.lang = lang.value;
});

const OWNER_KEY = 'tally.gemini.owner';
const OTHER_KEYS = 'tally.ai.keys';
const MODEL_PREFS = 'tally.ai.models';
const BOOT_CACHE = 'tally.boot';

/** localStorage can throw (private mode, blocked storage); every access goes through here. */
function store(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    store()?.setItem(key, value);
  } catch {
    /* quota or blocked storage: the app still works for this session */
  }
}

function safeRemove(key: string): void {
  try {
    store()?.removeItem(key);
  } catch {
    /* ignore */
  }
}

function readJson(key: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(store()?.getItem(key) ?? 'null');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isProvider(value: unknown): value is ProviderId {
  return typeof value === 'string' && (PROVIDERS as readonly string[]).includes(value);
}

function keysFor(userId: string): Partial<Record<ProviderId, string>> {
  const s = store();
  const owner = s?.getItem(OWNER_KEY) ?? null;
  if (owner && owner !== userId) return {};
  const out: Partial<Record<ProviderId, string>> = {};
  const gemini = s?.getItem(GEMINI_KEY_STORAGE) ?? null;
  if (gemini) out.gemini = gemini;
  for (const [p, k] of Object.entries(readJson(OTHER_KEYS))) if (p !== 'gemini' && isProvider(p) && typeof k === 'string' && k) out[p] = k;
  if (!owner && Object.keys(out).length > 0) safeSet(OWNER_KEY, userId);
  return out;
}

function readModelPrefs(): Partial<Record<Tier, ModelRef>> {
  const out: Partial<Record<Tier, ModelRef>> = {};
  for (const [tier, ref] of Object.entries(readJson(MODEL_PREFS))) {
    if (tier !== 'fast' && tier !== 'deep') continue;
    const r = ref as { provider?: unknown; model?: unknown } | null;
    if (r && isProvider(r.provider) && typeof r.model === 'string' && r.model.trim()) out[tier] = { provider: r.provider, model: r.model.trim() };
  }
  return out;
}

function writeOtherKeys(keys: Partial<Record<ProviderId, string>>): void {
  const others = Object.fromEntries(Object.entries(keys).filter(([p, k]) => p !== 'gemini' && k));
  if (Object.keys(others).length) safeSet(OTHER_KEYS, JSON.stringify(others));
  else safeRemove(OTHER_KEYS);
}

export function saveAiKey(provider: ProviderId, key: string): void {
  const trimmed = key.trim();
  if (!trimmed) return forgetAiKey(provider);
  const next = { ...aiKeys.value, [provider]: trimmed };
  if (provider === 'gemini') safeSet(GEMINI_KEY_STORAGE, trimmed);
  else writeOtherKeys(next);
  if (user.value) safeSet(OWNER_KEY, user.value.id);
  aiKeys.value = next;
}

export function forgetAiKey(provider: ProviderId): void {
  const next = { ...aiKeys.value };
  delete next[provider];
  if (provider === 'gemini') safeRemove(GEMINI_KEY_STORAGE);
  else writeOtherKeys(next);
  if (Object.keys(next).length === 0) safeRemove(OWNER_KEY);
  aiKeys.value = next;
}

export function saveGeminiKey(key: string): void {
  saveAiKey('gemini', key);
}

export function forgetGeminiKey(): void {
  forgetAiKey('gemini');
}

/** Pick (or with null, reset to the default) the model a tier runs on, on this device. */
export function setModelPref(tier: Tier, ref: ModelRef | null): void {
  const next = { ...modelPrefs.value };
  if (ref && ref.model.trim()) next[tier] = { provider: ref.provider, model: ref.model.trim() };
  else delete next[tier];
  if (Object.keys(next).length) safeSet(MODEL_PREFS, JSON.stringify(next));
  else safeRemove(MODEL_PREFS);
  modelPrefs.value = next;
}

/** Which provider a default deep model comes from first: paid-only APIs before Gemini, whose free keys get little or no Pro quota. */
const DEEP_ORDER: readonly ProviderId[] = ['anthropic', 'openai', 'gemini'];

/**
 * The models a tier may run on, best first, each with its key; [] when this device has no key.
 * Callers try them in order and move on when one is out of quota or unknown, so a default that a
 * key cannot use never ends the conversation.
 * - fast: the picked model (when its provider has a key here); else Gemini with the account's model
 *   setting when there is a Gemini key, otherwise the first provider with a key and its default fast
 *   model. Then every other provider's default fast model.
 * - deep: the picked model; then each provider's default deep model, Anthropic and OpenAI first;
 *   last, the fast model (a deep question then runs on it with thinking on).
 */
export function modelCandidates(tier: Tier): ResolvedModel[] {
  const keys = aiKeys.value;
  const out: ResolvedModel[] = [];
  const add = (provider: ProviderId, model: string) => {
    const key = keys[provider];
    if (key && model && !out.some((m) => m.provider === provider && m.model === model)) out.push({ provider, model, key });
  };
  const picked = modelPrefs.value[tier];
  if (picked) add(picked.provider, picked.model);
  if (tier === 'deep') {
    for (const p of DEEP_ORDER) add(p, DEFAULT_MODELS[p].deep);
    for (const m of modelCandidates('fast')) add(m.provider, m.model);
    return out;
  }
  if (keys.gemini) add('gemini', model.value);
  for (const p of PROVIDERS) add(p, DEFAULT_MODELS[p].fast);
  return out;
}

/** The model a tier runs on first (see modelCandidates); null when this device has no key at all. */
export function resolveModel(tier: Tier): ResolvedModel | null {
  return modelCandidates(tier)[0] ?? null;
}

export const fastModel = computed(() => resolveModel('fast'));
export const deepModel = computed(() => resolveModel('deep'));

const byPosition = (list: Category[]) => [...list].sort((a, b) => a.position - b.position);

function writeBootCache(): void {
  if (!user.value || !settings.value) return;
  const b: Bootstrap = { user: user.value, settings: settings.value, categories: categories.value };
  safeSet(BOOT_CACHE, JSON.stringify(b));
}

function readBootCache(): Bootstrap | null {
  try {
    const raw = store()?.getItem(BOOT_CACHE);
    if (!raw) return null;
    const b = JSON.parse(raw) as Bootstrap;
    return b && b.user && b.settings ? b : null;
  } catch {
    return null;
  }
}

export function applyBootstrap(b: Bootstrap): void {
  user.value = b.user;
  settings.value = b.settings;
  categories.value = byPosition(b.categories);
  aiKeys.value = keysFor(b.user.id);
  modelPrefs.value = readModelPrefs();
  sessionState.value = 'authed';
  writeBootCache();
}

export function signedOut(): void {
  user.value = null;
  settings.value = null;
  categories.value = [];
  aiKeys.value = {};
  languagePreview.value = null;
  safeRemove(BOOT_CACHE);
  sessionState.value = 'anon';
}

/** First load. Offline with a cached session: start from the cache (the shell works offline). */
export async function bootstrap(): Promise<void> {
  try {
    applyBootstrap(await api.me({ quiet401: true }));
  } catch (err) {
    const cached = isApiError(err) && err.code !== 'unauthorized' ? readBootCache() : null;
    if (cached) applyBootstrap(cached);
    else signedOut();
  }
}

/** Silent refresh (tab visible again, another device changed settings). */
export async function refreshBootstrap(): Promise<void> {
  if (sessionState.value !== 'authed') return;
  try {
    applyBootstrap(await api.me());
  } catch {
    /* 401 is handled by the API layer; anything else keeps the current state */
  }
}

export async function updateSettings(input: SettingsInput): Promise<Settings> {
  const res = await api.putSettings(input);
  settings.value = res.settings;
  writeBootCache();
  return res.settings;
}

export async function replaceCategories(list: CategoriesInput['categories']): Promise<Category[]> {
  const res = await api.putCategories({ categories: list });
  categories.value = byPosition(res.categories);
  writeBootCache();
  return categories.value;
}

/** Sets a category's budget or fixed-cost flag (Analytics drill-down). */
export async function updateCategory(id: string, patch: CategoryPatch): Promise<Category> {
  const { category } = await api.patchCategory(id, patch);
  categories.value = byPosition(categories.value.map((c) => (c.id === id ? category : c)));
  writeBootCache();
  return category;
}

/** Category id for a name (case-insensitive), or null for "Other"/unknown. */
export function categoryIdFor(name: string | null | undefined): string | null {
  if (!name) return null;
  const n = name.trim().toLowerCase();
  return categories.value.find((c) => c.name.toLowerCase() === n)?.id ?? null;
}
