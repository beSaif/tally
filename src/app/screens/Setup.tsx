/**
 * Setup (design 00.1 / 00.2, spec §3.2), for an account whose setup is unfinished: step 1 (a key,
 * which can be skipped) only when this device has none, then step 2, the defaults.
 */
import { useEffect, useState } from 'preact/hooks';
import type { Language } from '@shared/api';
import { DEFAULT_CATEGORIES } from '@shared/constants';
import { formatAmount, parseAmount } from '@shared/money';
import { resolveLanguage, t, type TKey } from '../i18n';
import { defaultCurrency } from '../lib/region';
import { categories, hasAiKey, languagePreview, model, replaceCategories, saveAiKey, settings, updateSettings } from '../lib/store';
import { navigate } from '../router';
import AddChip from '../components/AddChip';
import { Lines } from '../components/Controls';
import DefaultsFields from '../components/DefaultsFields';
import KeyField, { isSoftKeyError, KeyGuide, KeyStatusLine, useKeyCheck } from '../components/KeyField';
import { PROVIDER_LABELS } from '../lib/ai/models';
import { PROVIDERS, type ProviderId } from '../lib/ai/types';
import { checkModelFor } from '../lib/ai-settings';

const pad2 = (n: number) => String(n).padStart(2, '0');

function Steps({ current, total }: { current: number; total: number }) {
  return (
    <>
      <div class="step" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => (
          <i key={i} class={i < current ? 'on' : ''} />
        ))}
      </div>
      <div class="lbl">{t('setup.step', { n: pad2(current), total: pad2(total) })}</div>
    </>
  );
}

export default function Setup() {
  // Decided once: finishing step 1 must not renumber the steps under the person's feet.
  const [needsKey] = useState(() => !hasAiKey.value);
  const [needsDefaults] = useState(() => !settings.value?.setup_complete);
  const [step, setStep] = useState<1 | 2>(needsKey ? 1 : 2);
  const total = needsKey && needsDefaults ? 2 : 1;

  if (step === 1) {
    return (
      <KeyStep
        total={total}
        onDone={() => {
          if (needsDefaults) setStep(2);
          else navigate('/', { replace: true });
        }}
      />
    );
  }
  return <DefaultsStep current={total} total={total} />;
}

function KeyStep({ total, onDone }: { total: number; onDone: () => void }) {
  const [provider, setProvider] = useState<ProviderId>('gemini');
  return (
    <main class="screen setup">
      <Steps current={1} total={total} />
      <h1 class="h1 headline">
        <Lines text={t('setup.keyTitle')} />
      </h1>
      <p class="lead">{t('setup.keyLead')}</p>
      <div class="seg2 three" role="radiogroup" aria-label={t('settings.ai.provider')}>
        {PROVIDERS.map((p) => (
          <button key={p} type="button" role="radio" aria-checked={provider === p} class={provider === p ? 'on' : ''} onClick={() => setProvider(p)}>
            {PROVIDER_LABELS[p]}
          </button>
        ))}
      </div>
      {provider === 'gemini' ? <p class="note provider-note">{t('setup.geminiFree')}</p> : null}
      {provider === 'anthropic' ? <p class="note provider-note">{t('settings.ai.voiceNote')}</p> : null}
      <KeyForm key={provider} provider={provider} onDone={onDone} />
    </main>
  );
}

function KeyForm({ provider, onDone }: { provider: ProviderId; onDone: () => void }) {
  const checkModel = checkModelFor(provider, model.value);
  const { key, setKey, status, retry } = useKeyCheck(provider, checkModel);
  const label = t('settings.ai.keyLabel', { provider: PROVIDER_LABELS[provider] });
  // Quota, no network or an odd answer say nothing against the key: never a dead end.
  const soft = isSoftKeyError(status) ? status.code : null;
  return (
    <>
      <KeyGuide provider={provider} />
      <div class="lbl field-lbl" id="key-label">
        {label}
      </div>
      <KeyField provider={provider} value={key} status={status} onChange={setKey} label={label} />
      {soft ? (
        <div class="key-soft" role="status">
          <span class="dot warn" />
          <p>
            {t(soft === 'quota' ? 'setup.softQuota' : soft === 'network' ? 'setup.softNetwork' : 'setup.softOther')}{' '}
            <button type="button" class="link" onClick={retry}>
              {t('setup.retry')}
            </button>
          </p>
        </div>
      ) : (
        <KeyStatusLine status={status} model={checkModel} />
      )}
      <div class="bottom">
        <p class="note">{t('setup.keyNote')}</p>
        <button
          type="button"
          class="btn primary"
          disabled={status.kind !== 'ok' && !soft}
          onClick={() => {
            saveAiKey(provider, key);
            onDone();
          }}
        >
          {soft ? t('setup.continueAnyway') : t('setup.continue')}
        </button>
        <button type="button" class="link setup-skip" onClick={onDone}>
          {t('setup.skip')}
        </button>
      </div>
    </>
  );
}

interface Chip {
  id?: string;
  name: string;
  on: boolean;
}

function DefaultsStep({ current, total }: { current: number; total: number }) {
  const s = settings.value;
  const [currency, setCurrency] = useState(() => (s?.setup_complete ? s.currency : defaultCurrency(navigator.languages ?? [navigator.language])));
  const [language, setLanguage] = useState<Language>(s?.language ?? 'auto');
  const [budget, setBudget] = useState(() => (s?.budget_cents ? formatAmount(s.budget_cents) : ''));
  const [chips, setChips] = useState<Chip[]>(() => categories.value.map((c) => ({ id: c.id, name: c.name, on: true })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TKey | null>(null);

  useEffect(() => () => void (languagePreview.value = null), []);

  const chooseLanguage = (next: Language) => {
    const before = resolveLanguage(language);
    const after = resolveLanguage(next);
    // Untouched default categories follow the language (renamed in place, so ids are kept).
    const defaults = DEFAULT_CATEGORIES[before];
    if (before !== after && chips.length === defaults.length && chips.every((c, i) => c.on && c.name === defaults[i])) {
      const target = DEFAULT_CATEGORIES[after];
      setChips(chips.map((c, i) => ({ ...c, name: target[i] ?? c.name })));
    }
    setLanguage(next);
    languagePreview.value = next;
  };

  const addChip = (name: string): boolean => {
    const existing = chips.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      setChips(chips.map((c) => (c === existing ? { ...c, on: true } : c)));
      return true;
    }
    setChips([...chips, { name, on: true }]);
    return true;
  };

  const start = async () => {
    const budgetCents = budget.trim() ? parseAmount(budget) : null;
    if (budget.trim() && (budgetCents === null || budgetCents > 1_000_000_000)) {
      setError('capture.invalidAmount');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await replaceCategories(chips.filter((c) => c.on).map((c) => (c.id ? { id: c.id, name: c.name } : { name: c.name })));
      // setup_complete last: the gate moves on to home as soon as it flips.
      await updateSettings({ currency, language, budget_cents: budgetCents, setup_complete: true });
      languagePreview.value = null;
      navigate('/', { replace: true });
    } catch {
      setBusy(false);
      setError('setup.saveFailed');
    }
  };

  return (
    <main class="screen setup">
      <Steps current={current} total={total} />
      <h1 class="h1 headline defaults">
        <Lines text={t('setup.defaultsTitle')} />
      </h1>
      <DefaultsFields
        budgetId="setup-budget"
        currency={currency}
        onCurrency={setCurrency}
        language={language}
        onLanguage={chooseLanguage}
        budget={budget}
        onBudget={setBudget}
        // Nothing is saved before "Start logging": leaving the field only tidies the number.
        onBudgetBlur={() => {
          const cents = parseAmount(budget);
          if (budget.trim() && cents !== null) setBudget(formatAmount(cents));
        }}
      />
      <div class="lbl cats-lbl">{t('setup.categoriesHint')}</div>
      <div class="chips cats">
        {chips.map((c, i) => (
          <button key={`${c.id ?? 'new'}-${i}`} type="button" class={`pill${c.on ? ' on' : ''}`} aria-pressed={c.on} onClick={() => setChips(chips.map((x) => (x === c ? { ...x, on: !x.on } : x)))}>
            {c.name}
          </button>
        ))}
        <AddChip onAdd={addChip} />
      </div>
      {error ? (
        <p class="err line" role="alert">
          {t(error)}
        </p>
      ) : null}
      <div class="bottom">
        <button type="button" class="btn primary" disabled={busy} onClick={() => void start()}>
          {busy ? '…' : t('setup.start')}
        </button>
      </div>
    </main>
  );
}
