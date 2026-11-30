/**
 * One tier's model picker (Settings → AI): provider (only those with a key here), a model menu built
 * from the models the key can use (recommended first, friendly names), an "Other…" escape hatch for
 * typing an id, and "Use default". Picks are per device; a fast pick on
 * Gemini is also saved to the account so other devices start from it.
 */
import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { listModels } from '../lib/ai/client';
import { PROVIDER_LABELS } from '../lib/ai/models';
import type { ProviderId, Tier } from '../lib/ai/types';
import { createSuggestionCache, defaultFor, modelMenu, pickableProviders, pickerDraft, prettyModel, type ModelOption } from '../lib/ai-settings';
import { aiKeys, deepModel, fastModel, modelPrefs, setModelPref, updateSettings } from '../lib/store';
import { showToast } from '../lib/toast';
import { Select } from './Controls';

const CUSTOM = '__custom__';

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
  const [loading, setLoading] = useState(false);
  /** Typing an id by hand (a model the provider did not list). */
  const [custom, setCustom] = useState(false);

  // Follow outside changes (key removed, "Use default", another pick resolving differently).
  useEffect(() => {
    setProvider(draft?.provider ?? null);
    setText(draft?.model ?? '');
    setCustom(false);
  }, [draft?.provider, draft?.model]);

  const key = provider ? keys[provider] : undefined;
  useEffect(() => {
    if (!provider || !key) return setOptions([]);
    const hit = suggestionCache.peek(provider, key);
    if (hit) return setOptions(hit);
    setOptions([]);
    setLoading(true);
    let live = true;
    void suggestionCache.get(provider, key).then((list) => {
      if (!live) return;
      setOptions(list);
      setLoading(false);
    });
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
    setCustom(false);
    const model = defaultFor(p, tier);
    setText(model);
    save(p, model);
  };

  const inEffect = resolved ? `${PROVIDER_LABELS[resolved.provider]} · ${prettyModel(resolved.model)}` : null;
  const menu = provider ? modelMenu(provider, tier, options, text) : { recommended: [], others: [] };
  const option = (o: ModelOption) => (
    <option key={o.id} value={o.id}>
      {o.label}
      {o.note === 'fast' ? ` — ${t('settings.ai.forFast')}` : o.note === 'deep' ? ` — ${t('settings.ai.forDeep')}` : ''}
    </option>
  );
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
          {provider && !custom ? (
            <span class="sel">
              <select
                id={id}
                aria-label={t('settings.model')}
                value={text}
                onChange={(e) => {
                  const value = e.currentTarget.value;
                  if (value === CUSTOM) {
                    setCustom(true);
                    return;
                  }
                  setText(value);
                  save(provider, value);
                }}
              >
                <optgroup label={t('settings.ai.recommended')}>{menu.recommended.map(option)}</optgroup>
                {menu.others.length ? (
                  <optgroup label={t('settings.ai.allModels', { provider: PROVIDER_LABELS[provider] })}>{menu.others.map(option)}</optgroup>
                ) : loading ? (
                  <option disabled>{t('settings.ai.loadingModels')}</option>
                ) : null}
                <option value={CUSTOM}>{t('settings.ai.custom')}</option>
              </select>
              <span class="mono caret" aria-hidden="true">
                ▾
              </span>
            </span>
          ) : (
            <input
              id={id}
              class="mono bare"
              type="text"
              placeholder={t('settings.ai.modelId')}
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              maxLength={80}
              disabled={!provider}
              value={text}
              autoFocus={custom}
              onInput={(e) => setText(e.currentTarget.value)}
              onBlur={() => {
                if (provider) save(provider, text);
                setCustom(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') {
                  setText(draft?.model ?? '');
                  setCustom(false);
                }
              }}
            />
          )}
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
