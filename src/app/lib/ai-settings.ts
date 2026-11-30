/**
 * Pure helpers behind the AI settings screens (keys, model pickers), kept out of the components so
 * they can be unit-tested without a DOM.
 */
import { DEFAULT_MODELS, modelLabel, PROVIDER_LABELS } from './ai/models';
import { PROVIDERS, type ModelRef, type ProviderId, type ResolvedModel, type Tier } from './ai/types';

export const KEY_LINKS: Record<ProviderId, string> = {
  gemini: 'https://aistudio.google.com/apikey',
  openai: 'https://platform.openai.com/api-keys',
  anthropic: 'https://console.anthropic.com/settings/keys',
};

export const KEY_PLACEHOLDERS: Record<ProviderId, string> = { gemini: 'AIza…', openai: 'sk-…', anthropic: 'sk-ant-…' };

/** "•••• Qx4a": enough to recognise a saved key, never enough to use it. */
export function maskKeyTail(key: string): string {
  const k = key.trim();
  if (!k) return '';
  return k.length <= 8 ? '••••' : `•••• ${k.slice(-4)}`;
}

/** The model a key is verified against: the account's Gemini model, else the provider's fast default. */
export function checkModelFor(provider: ProviderId, accountModel: string): string {
  return provider === 'gemini' ? accountModel : DEFAULT_MODELS[provider].fast;
}

/** Providers a tier can be pointed at: the ones with a key on this device, in the usual order. */
export function pickableProviders(keys: Partial<Record<ProviderId, string>>): ProviderId[] {
  return PROVIDERS.filter((p) => Boolean(keys[p]));
}

/** "OpenAI · gpt-5.4-mini", or null when nothing is usable on this device. */
export function effectiveLabel(resolved: Pick<ResolvedModel, 'provider' | 'model'> | null): string | null {
  return resolved ? `${PROVIDER_LABELS[resolved.provider]} · ${modelLabel(resolved.model)}` : null;
}

/** What a picker starts from: the saved pick (if its key is still here), else what is in effect. */
export function pickerDraft(pref: ModelRef | undefined, resolved: Pick<ResolvedModel, 'provider' | 'model'> | null, keys: Partial<Record<ProviderId, string>>): ModelRef | null {
  if (pref && keys[pref.provider]) return { provider: pref.provider, model: pref.model };
  return resolved ? { provider: resolved.provider, model: resolved.model } : null;
}

/** Model to suggest when the person switches provider in a picker. */
export function defaultFor(provider: ProviderId, tier: Tier): string {
  return DEFAULT_MODELS[provider][tier];
}

/** Datalist entries: trimmed, "models/" stripped, de-duplicated; the adapter's order is kept, the current model leads. */
export function sortSuggestions(models: readonly string[], current?: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const m of models) {
    const id = modelLabel(m);
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  const cur = current ? modelLabel(current) : '';
  const at = out.indexOf(cur);
  if (at > 0) out.unshift(...out.splice(at, 1));
  return out;
}

/** Remembers each provider's model list for the session, so reopening Settings does not re-ask. */
export function createSuggestionCache(load: (provider: ProviderId, key: string) => Promise<string[]>) {
  const done = new Map<string, string[]>();
  const pending = new Map<string, Promise<string[]>>();
  return {
    peek: (provider: ProviderId, key: string): string[] | undefined => done.get(`${provider}:${key}`),
    async get(provider: ProviderId, key: string): Promise<string[]> {
      const id = `${provider}:${key}`;
      const hit = done.get(id);
      if (hit) return hit;
      let p = pending.get(id);
      if (!p) {
        p = load(provider, key)
          .then((list) => sortSuggestions(list))
          .catch(() => [] as string[])
          .then((list) => {
            // A failed or empty list is not remembered: the next open may succeed.
            if (list.length) done.set(id, list);
            pending.delete(id);
            return list;
          });
        pending.set(id, p);
      }
      return p;
    },
  };
}

const UPPER_WORDS = new Set(['gpt']);
const LOWER_WORDS = new Set(['mini', 'nano']);
const KEEP_LOWER = /^(o\d|chatgpt)/;

/**
 * A model id as people say it: "claude-sonnet-5-5" → "Claude Sonnet 5.5", "gpt-5.4-mini" → "GPT-5.4 mini",
 * "gemini-3.1-pro-preview" → "Gemini 3.1 Pro (preview)". Unknown shapes come back unchanged.
 */
export function prettyModel(model: string): string {
  const id = modelLabel(model);
  if (KEEP_LOWER.test(id)) return id;
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(-.+)?$/.exec(id);
  if (claude) return `Claude ${cap(claude[1] ?? '')} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}${claude[4] ?? ''}`;
  const gpt = /^gpt-([\d.]+[a-z]?)(?:-(.+))?$/.exec(id);
  // OpenAI writes size words in lower case ("GPT-5.4 mini") and family names capitalised ("GPT-6.2 Sol").
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].split('-').map((w) => (LOWER_WORDS.has(w) ? w : cap(w))).join(' ')}` : ''}`;
  const gemini = /^gemini-([\d.]+)-(.+?)(-preview)?$/.exec(id);
  if (gemini) return `Gemini ${gemini[1]} ${(gemini[2] ?? '').split('-').map(cap).join(' ')}${gemini[3] ? ' (preview)' : ''}`;
  return id
    .split('-')
    .map((w) => (UPPER_WORDS.has(w) ? w.toUpperCase() : w))
    .join('-');
}

function cap(word: string): string {
  return word ? word[0]!.toUpperCase() + word.slice(1) : word;
}

/** Snapshots, experiments, legacy families, domain variants and voice-only models: real, but noise in a text-chat picker. */
const NOISE = [/healthcare/, /^gpt-live/, /-\d{4}-\d{2}-\d{2}$/, /-\d{8}$/, /-\d{2}-\d{2}$/, /-\d{3}$/, /-exp\b/, /codex/, /^gpt-3\.5/, /^gpt-4(?:-|$)/];

export type ModelOption = { id: string; label: string; note?: 'fast' | 'deep' | 'current' };

/**
 * The model menu for a tier: the provider's recommended models first (this tier's default, then the
 * other tier's), then everything else the key can use, newest first, without snapshots and legacy
 * models. The current model is always listed, even when it is a custom id the provider did not list.
 */
export function modelMenu(provider: ProviderId, tier: Tier, live: readonly string[], current: string | null): { recommended: ModelOption[]; others: ModelOption[] } {
  const other: Tier = tier === 'fast' ? 'deep' : 'fast';
  const listed = sortSuggestions(live);
  const recommendedIds = [DEFAULT_MODELS[provider][tier], DEFAULT_MODELS[provider][other]];
  const recommended: ModelOption[] = recommendedIds.map((id, i) => ({ id, label: prettyModel(id), note: i === 0 ? tier : other }));
  const cur = current ? modelLabel(current) : '';
  const others: ModelOption[] = listed
    .filter((id) => !recommendedIds.includes(id) && (id === cur || !NOISE.some((re) => re.test(id))))
    .map((id) => ({ id, label: prettyModel(id) }));
  if (cur && !recommendedIds.includes(cur) && !others.some((o) => o.id === cur)) others.unshift({ id: cur, label: prettyModel(cur), note: 'current' });
  return { recommended, others };
}
