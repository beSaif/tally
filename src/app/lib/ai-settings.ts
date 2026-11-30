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
