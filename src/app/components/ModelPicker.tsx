/**
 * One tier's model picker (Settings → AI): provider (only those with a key here), a model field with
 * suggestions fetched lazily from the provider, and "Use default". Picks are per device; a fast pick on
 * Gemini is also saved to the account so other devices start from it.
 */
import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { listModels } from '../lib/ai/client';
import { PROVIDER_LABELS } from '../lib/ai/models';
import type { ProviderId, Tier } from '../lib/ai/types';
import { createSuggestionCache, defaultFor, effectiveLabel, pickableProviders, pickerDraft, sortSuggestions } from '../lib/ai-settings';
import { aiKeys, deepModel, fastModel, modelPrefs, setModelPref, updateSettings } from '../lib/store';
import { showToast } from '../lib/toast';
import { Select } from './Controls';

/** Shared by both pickers: one list per provider and key for the session. */
const suggestionCache = createSuggestionCache((provider, key) => listModels(provider, key));

export default function ModelPicker({ tier }: { tier: Tier }) {
  const keys = aiKeys.value;
  const providers = pickableProviders(keys);
  const pref = modelPrefs.value[tier];
  const resolved = (tier === 'fast' ? fastModel : deepModel).value;
  const draft = pickerDraft(pref, resolved, keys);
  const [provider, setProvider] = useState<ProviderId | null>(draft?.provider ?? null);
  const [text, setText] = useState(draft?.model ?? '');
  const [options, setOptions] = useState<string[]>([]);

  // Follow outside changes (key removed, "Use default", another pick resolving differently).
  useEffect(() => {
    setProvider(draft?.provider ?? null);
    setText(draft?.model ?? '');
  }, [draft?.provider, draft?.model]);

  const key = provider ? keys[provider] : undefined;
  useEffect(() => {
    if (!provider || !key) return setOptions([]);
    const hit = suggestionCache.peek(provider, key);
    if (hit) return setOptions(hit);
    setOptions([]);
    let live = true;
    void suggestionCache.get(provider, key).then((list) => live && setOptions(list));
    return () => {
      live = false;
    };
  }, [provider, key]);

  const save = (next: ProviderId, model: string) => {
    const value = model.trim().slice(0, 80);
    if (!value) {
      setText(draft?.model ?? '');
      return;
    }
    if (pref?.provider === next && pref.model === value) return;
    setModelPref(tier, { provider: next, model: value });
    if (tier === 'fast' && next === 'gemini') updateSettings({ model: value }).catch(() => showToast({ text: t('settings.saveFailed') }));
  };

  const changeProvider = (next: string) => {
    const p = next as ProviderId;
    setProvider(p);
    const model = defaultFor(p, tier);
    setText(model);
    save(p, model);
  };

  const inEffect = effectiveLabel(resolved);
  const title = t(tier === 'fast' ? 'settings.ai.fast' : 'settings.ai.deep');
  const id = `set-model-${tier}`;
  return (
    <div class="model-picker">
      <div class="lbl" id={`${id}-t`}>
        {title}
      </div>
      <div class="kv">
        <label for={`${id}-p`}>{t('settings.ai.provider')}</label>
        <div>
          {providers.length > 0 && provider ? (
            <Select id={`${id}-p`} label={t('settings.ai.provider')} value={provider} options={providers.map((p) => ({ value: p, label: PROVIDER_LABELS[p] }))} onChange={changeProvider} />
          ) : (
            <span class="mono key-value">{t('settings.noKey')}</span>
          )}
        </div>
        <label for={id}>{t('settings.model')}</label>
        <div>
          <input
            id={id}
            class="mono bare"
            type="text"
            list={`${id}-list`}
            autocomplete="off"
            autocapitalize="off"
            spellcheck={false}
            maxLength={80}
            disabled={!provider}
            value={text}
            onInput={(e) => setText(e.currentTarget.value)}
            onBlur={() => provider && save(provider, text)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
          />
          <datalist id={`${id}-list`}>{sortSuggestions(options, text).map((m) => <option key={m} value={m} />)}</datalist>
        </div>
      </div>
      <div class="row picker-foot">
        <span class="note">{inEffect ? t('settings.ai.inEffect', { model: inEffect }) : t('settings.ai.noneInEffect')}</span>
        {pref ? (
          <button type="button" class="pill" onClick={() => setModelPref(tier, null)}>
            {t('settings.ai.useDefault')}
          </button>
        ) : null}
      </div>
    </div>
  );
}
