/** Settings (spec §3.8): a list of pages (AI, general, categories, notifications, Apple Pay, account), install and about. */
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ApplePayPrefs, Category, NotificationPrefs, PaymentLink, PushSubscriptionRow } from '@shared/api';
import { APPLE_PAY_SHORTCUT_NAME, APPLE_PAY_SHORTCUT_URL } from '@shared/constants';
import { toLocalDay } from '@shared/dates';
import { formatAmount, formatBudget, parseAmount } from '@shared/money';
import { version } from '../../../package.json';
import { lang, t, type TKey } from '../i18n';
import { PROVIDER_LABELS } from '../lib/ai/models';
import { PROVIDERS, type ProviderId } from '../lib/ai/types';
import { maskKeyTail, prettyModel } from '../lib/ai-settings';
import { api } from '../lib/api';
import { dayShortMonth } from '../lib/format';
import { installed, installPrompt, promptInstall } from '../lib/install';
import { forgetMemory, loadMemories, memories, memoriesLoaded } from '../lib/memory';
import { currentSubscription, disablePush, enablePush, isIOS, permission, PushError, pushSupport, unsubscribeLocally } from '../lib/push';
import { aiKeys, categories, fastModel, forgetAiKey, replaceCategories, settings, signedOut, updateSettings, user } from '../lib/store';
import { isDesktop } from '../lib/desktop';
import { showToast } from '../lib/toast';
import { describeUserAgent } from '../lib/ua';
import { back, linkTo, navigate, previousPath, route, setQuery } from '../router';
import AddChip from '../components/AddChip';
import { Section, Toggle } from '../components/Controls';
import DefaultsFields from '../components/DefaultsFields';
import ConvertReceipts from '../components/ConvertReceipts';
import { CategorySettings } from '../components/CategorySheet';
import { IconChevronRight, IconClose, IconTrash } from '../components/Icons';
import Sheet from '../components/Sheet';
import { KeyEntry } from '../components/KeyField';
import ModelPicker from '../components/ModelPicker';

const REPO = 'https://github.com/beSaif/tally';

function saveFailed(): void {
  showToast({ text: t('settings.saveFailed') });
}

/** The sub-pages of Settings, in the order of its list: `/settings/<id>`. */
export const SETTINGS_PAGES = ['ai', 'general', 'categories', 'notifications', 'applepay', 'receipts', 'account'] as const;
export type SettingsPage = (typeof SETTINGS_PAGES)[number];

const PAGE_TITLES: Record<SettingsPage, TKey> = {
  ai: 'settings.ai',
  general: 'settings.general',
  categories: 'settings.categories',
  notifications: 'settings.notifications',
  applepay: 'pay.title',
  receipts: 'convert.title',
  account: 'settings.account',
};

function pageOf(path: string): SettingsPage | null {
  const id = path.replace(/\/+$/, '').split('/')[2];
  return (SETTINGS_PAGES as readonly string[]).includes(id ?? '') ? (id as SettingsPage) : null;
}

function PageBody({ page }: { page: SettingsPage }) {
  switch (page) {
    case 'ai':
      return (
        <>
          <AiSection />
          <MemorySection />
        </>
      );
    case 'general':
      return <DefaultsSection />;
    case 'categories':
      return <CategoriesSection />;
    case 'notifications':
      return <NotificationsSection />;
    case 'applepay':
      return <ApplePaySection />;
    case 'receipts':
      return <ConvertReceipts />;
    case 'account':
      return <AccountSection />;
  }
}

/**
 * Settings is a short list, one row per page with what it is set to now; each opens its own page
 * (`/settings/ai`, …). On desktop the list stays on the left and the page shows beside it.
 */
export default function Settings() {
  const u = user.value;
  const s = settings.value;
  const page = pageOf(route.value.path);
  if (!u || !s) return null;
  const desktop = isDesktop.value;

  if (desktop) {
    const shown = page ?? 'ai';
    return (
      <main class="screen settings settings-split">
        <header class="topline">
          <h1 class="topline-title">{t('settings.title')}</h1>
        </header>
        <div class="set-split">
          <nav class="set-nav" aria-label={t('settings.title')}>
            <SettingsList current={shown} />
            <About />
          </nav>
          <section class="set-page" aria-labelledby="set-page-title">
            <h2 class="set-page-title" id="set-page-title">
              {t(PAGE_TITLES[shown])}
            </h2>
            <PageBody page={shown} />
          </section>
        </div>
      </main>
    );
  }

  if (page) {
    return (
      <main class="screen settings settings-sub">
        <header class="topline">
          <button type="button" onClick={() => back('/settings')}>
            {/* Back goes where the person came from: name the list only when that is it. */}
            {previousPath.value === '/settings' ? t('settings.backToSettings') : t('common.back')}
          </button>
        </header>
        <section class="set-page" aria-labelledby="set-page-title">
          <h1 class="set-page-title" id="set-page-title">
            {t(PAGE_TITLES[page])}
          </h1>
          <PageBody page={page} />
        </section>
      </main>
    );
  }

  return (
    <main class="screen settings settings-index">
      <header class="topline">
        <button type="button" onClick={() => back('/')}>
          {t('common.back')}
        </button>
        <h1 class="topline-title">{t('settings.title')}</h1>
      </header>
      <SettingsList current={null} />
      <InstallSection />
      <About />
    </main>
  );
}

// ------------------------------------------------------------------ chat memory

function MemorySection() {
  useEffect(() => void loadMemories(), []);
  const list = memories.value;
  return (
    <Section title={t('settings.memory')} id="set-memory">
      <p class="note">{t('settings.memory.lead')}</p>
      {list.length ? (
        <ul class="memory-list">
          {list.map((m) => (
            <li key={m.id}>
              <span>{m.text}</span>
              <button type="button" class="ibtn ghost xs" aria-label={t('settings.memory.forget')} onClick={() => void forgetMemory(m.id).catch(saveFailed)}>
                <IconTrash />
              </button>
            </li>
          ))}
        </ul>
      ) : memoriesLoaded.value ? (
        <p class="note">{t('settings.memory.empty')}</p>
      ) : null}
    </Section>
  );
}

function About() {
  return (
    <footer class="set-about">
      <p class="about">{t('settings.version', { version })}</p>
      <a class="link" href={REPO} target="_blank" rel="noopener noreferrer">
        {t('settings.source')}
      </a>
      <a class="link about-link" href="/privacy" onClick={linkTo('/privacy')}>
        {t('settings.privacy')}
      </a>
    </footer>
  );
}

/** One row per page: its name, what it is set to now, and a chevron. */
function SettingsList({ current }: { current: SettingsPage | null }) {
  const s = settings.value;
  const u = user.value;
  const [deviceOn, setDeviceOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void currentSubscription()
      .then((sub) => live && setDeviceOn(Boolean(sub)))
      .catch(() => live && setDeviceOn(false));
    return () => {
      live = false;
    };
  }, []);
  if (!s || !u) return null;

  const fast = fastModel.value ? prettyModel(fastModel.value.model) : null;
  const langLabel = s.language === 'auto' ? t('settings.langAuto') : t(s.language === 'fr' ? 'lang.fr' : 'lang.en');
  const budget = s.budget_cents ? t('settings.budgetSummary', { amount: formatBudget(s.budget_cents) }) : t('settings.noBudget');
  const pay = s.apple_pay ?? { open: false, inbox: false };
  const paySummary = [pay.inbox ? t('pay.inbox') : null, pay.open ? t('pay.open') : null].filter(Boolean).join(' · ') || t('common.off');
  const notifSummary = deviceOn === null ? '' : deviceOn ? t('settings.notifSummaryOn') : t('settings.notifSummaryOff');

  const rows: Array<{ id: SettingsPage; summary: string }> = [
    { id: 'ai', summary: fast ?? t('settings.aiNone') },
    { id: 'general', summary: `${s.currency} · ${budget} · ${langLabel}` },
    { id: 'categories', summary: t('settings.categoriesCount', { count: categories.value.length }) },
    { id: 'notifications', summary: notifSummary },
    { id: 'applepay', summary: paySummary },
    { id: 'receipts', summary: t('convert.summary') },
    { id: 'account', summary: u.email },
  ];
  return (
    <ul class="set-list">
      {rows.map((r) => (
        <li key={r.id}>
          <a
            class={`set-row${current === r.id ? ' on' : ''}`}
            href={`/settings/${r.id}`}
            aria-current={current === r.id ? 'page' : undefined}
            onClick={linkTo(`/settings/${r.id}`)}
          >
            <span class="set-row-text">
              <span class="n">{t(PAGE_TITLES[r.id])}</span>
              <span class="c">{r.summary || '\u00a0'}</span>
            </span>
            <span class="chev" aria-hidden="true">
              <IconChevronRight />
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

// ------------------------------------------------------------------ AI

function AiSection() {
  const keys = aiKeys.value;
  // Which provider's key form is open ("Add key" / "Change").
  const [editing, setEditing] = useState<ProviderId | null>(null);
  return (
    <>
      <ul class="rows ai-keys">
        {PROVIDERS.map((p) => {
          const key = keys[p];
          return (
            <li key={p}>
              <span class="row-text">
                <span class="n">{PROVIDER_LABELS[p]}</span>
                <span class="c mono">{key ? maskKeyTail(key) : t('settings.noKey')}</span>
                {p === 'anthropic' ? <span class="c">{t('settings.ai.voiceNote')}</span> : null}
              </span>
              <span class="pills">
                <button type="button" class="pill" aria-expanded={editing === p} onClick={() => setEditing(editing === p ? null : p)}>
                  {key ? t('common.change') : t('settings.ai.addKey')}
                </button>
                {key ? (
                  <button type="button" class="pill" onClick={() => forgetAiKey(p)}>
                    {t('common.remove')}
                  </button>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {editing ? (
        <KeyEntry
          key={editing}
          provider={editing}
          autoFocus
          onCancel={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            showToast({ text: t('settings.saved') });
          }}
        />
      ) : null}
      <p class="note">{t('settings.keyStored')}</p>
      <ModelPicker tier="fast" />
      <ModelPicker tier="deep" />
      <p class="note">{t('settings.ai.routing')}</p>
    </>
  );
}

// ------------------------------------------------------------------ defaults

function DefaultsSection() {
  const s = settings.value;
  const [budget, setBudget] = useState(s?.budget_cents ? formatAmount(s.budget_cents) : '');
  useEffect(() => setBudget(s?.budget_cents ? formatAmount(s.budget_cents) : ''), [s?.budget_cents]);
  // "Set a monthly budget" (Home) and the allowance sheet land here: the budget field, ready to type.
  const focus = route.value.query.get('focus');
  useEffect(() => {
    // The field is there once settings are: wait for them rather than dropping the request.
    if (focus !== 'budget' || !s) return;
    const field = document.getElementById('set-budget');
    field?.scrollIntoView({ block: 'center' });
    field?.focus({ preventScroll: true });
    setQuery({ focus: null });
  }, [focus, s]);
  if (!s) return null;

  const save = (input: Parameters<typeof updateSettings>[0]) => updateSettings(input).catch(saveFailed);

  const saveBudget = () => {
    const raw = budget.trim();
    const cents = raw ? parseAmount(raw) : null;
    if (raw && (cents === null || cents > 1_000_000_000)) {
      setBudget(s.budget_cents ? formatAmount(s.budget_cents) : '');
      return;
    }
    if (cents === s.budget_cents) {
      setBudget(cents ? formatAmount(cents) : '');
      return;
    }
    void save({ budget_cents: cents });
  };

  return (
    <>
      <DefaultsFields
        budgetId="set-budget"
        currency={s.currency}
        onCurrency={(v) => void save({ currency: v })}
        language={s.language}
        onLanguage={(v) => void save({ language: v })}
        budget={budget}
        onBudget={setBudget}
        onBudgetBlur={saveBudget}
        blurOnEnter
      />
    </>
  );
}

// ------------------------------------------------------------------ categories

function CategoriesSection() {
  const list = categories.value;
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = openId ? (list.find((c) => c.id === openId) ?? null) : null;

  const replace = async (next: Array<{ id?: string; name: string }>): Promise<boolean> => {
    setBusy(true);
    try {
      await replaceCategories(next);
      return true;
    } catch {
      saveFailed();
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async (name: string): Promise<boolean> => {
    if (list.some((c) => c.name.toLowerCase() === name.toLowerCase())) return true;
    return replace([...list.map((c) => ({ id: c.id, name: c.name })), { name }]);
  };

  return (
    <>
      <div class="chips cats">
        {list.map((c) => (
          <button key={c.id} type="button" class="pill on" disabled={busy} aria-haspopup="dialog" onClick={() => setOpenId(c.id)}>
            {c.name}
            {c.budget_cents ? <span class="cat-meta">{formatBudget(c.budget_cents)}</span> : null}
            {c.fixed ? <span class="cat-meta">{t('settings.categoryFixed')}</span> : null}
          </button>
        ))}
        <AddChip onAdd={add} disabled={busy} />
      </div>
      <p class="note cats-hint">{t('settings.categoriesHint')}</p>
      {open ? (
        <CategoryEditSheet
          key={open.id}
          category={open}
          busy={busy}
          onClose={() => setOpenId(null)}
          onRemove={async () => {
            const ok = await replace(list.filter((c) => c.id !== open.id).map((c) => ({ id: c.id, name: c.name })));
            if (ok) setOpenId(null);
          }}
        />
      ) : null}
    </>
  );
}

/** One category from Settings: its budget and fixed-cost switch, with removing it tucked at the bottom. */
function CategoryEditSheet({ category, busy, onClose, onRemove }: { category: Category; busy: boolean; onClose: () => void; onRemove: () => Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  return (
    <Sheet label={category.name} onClose={onClose} class="cat-sheet cat-edit" focusKey={confirm ? 'confirm' : 'settings'}>
      <div class="sheet-head">
        <span class="lbl ink">{category.name}</span>
        <button type="button" class="ibtn ghost sm" aria-label={t('common.close')} onClick={onClose}>
          <IconClose />
        </button>
      </div>
      <CategorySettings id={category.id} budget={category.budget_cents} fixed={category.fixed} />
      {confirm ? (
        <div class="confirm inline">
          <p class="confirm-q">{t('settings.removeCategory', { name: category.name })}</p>
          <div class="btns even">
            <button type="button" class="btn" onClick={() => setConfirm(false)}>
              {t('common.keep')}
            </button>
            <button type="button" class="btn danger" disabled={busy} onClick={() => void onRemove()}>
              {t('common.remove')}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" class="link danger-link cat-remove" onClick={() => setConfirm(true)}>
          {t('settings.removeCategoryAction')}
        </button>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------------ notifications

function NotificationsSection() {
  const support = useMemo(pushSupport, []);
  const [sub, setSub] = useState<PushSubscription | null>(null);
  const [rows, setRows] = useState<PushSubscriptionRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TKey | null>(null);
  const prefs = settings.value?.notifications;

  const refresh = async () => {
    const [current, list] = await Promise.all([
      currentSubscription(),
      api
        .pushSubscriptions()
        .then((r) => r.subscriptions)
        .catch(() => null),
    ]);
    setSub(current);
    if (list) setRows(list);
  };

  useEffect(() => {
    void refresh();
  }, []);

  if (!prefs) return null;
  const thisRow = sub ? rows.find((r) => r.endpoint === sub.endpoint) : undefined;
  const deviceOn = Boolean(sub && thisRow);
  const showPrefs = deviceOn || rows.length > 0;

  const setDevice = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (on) await enablePush(lang.value);
      else await disablePush();
      await refresh();
    } catch (err) {
      setError(err instanceof PushError && err.code === 'denied' ? 'settings.notifDenied' : 'settings.notifFailed');
      await refresh().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };

  const savePref = (patch: Partial<NotificationPrefs>) => void updateSettings({ notifications: patch }).catch(saveFailed);

  const sendTest = async () => {
    setBusy(true);
    try {
      const { sent } = await api.pushTest(deviceOn && sub ? sub.endpoint : undefined);
      showToast({ text: sent > 0 ? t('settings.testSent', { count: sent }) : t('settings.testNone') });
    } catch {
      showToast({ text: t('toast.error') });
    } finally {
      setBusy(false);
    }
  };

  const removeDevice = async (row: PushSubscriptionRow) => {
    setBusy(true);
    try {
      if (sub && row.endpoint === sub.endpoint) await disablePush();
      else await api.pushDelete(row.id);
      await refresh();
    } catch {
      saveFailed();
    } finally {
      setBusy(false);
    }
  };

  const blocked = support.ok && permission() === 'denied' && !deviceOn;

  return (
    <>
      <ul class="rows">
        <li>
          <span class="row-text">
            <span class="n">{t('settings.notifDevice')}</span>
            {!support.ok && support.reason === 'unsupported' ? <span class="c">{t('settings.notifUnsupported')}</span> : null}
            {!support.ok && support.reason === 'ios-install' ? (
              <>
                <span class="c">{t('settings.notifIos')}</span>
                <span class="c howto">{t('settings.notifIosHow')}</span>
              </>
            ) : null}
            {blocked ? <span class="c">{t('settings.notifDenied')}</span> : null}
            {error && !blocked ? <span class="c err">{t(error)}</span> : null}
          </span>
          {support.ok ? <Toggle checked={deviceOn} disabled={busy} label={t('settings.notifDevice')} onChange={(v) => void setDevice(v)} /> : null}
        </li>
        {showPrefs ? (
          <>
            <li>
              <span class="row-text">
                <span class="n">{t('settings.reminder')}</span>
              </span>
              <Toggle checked={prefs.reminder} label={t('settings.reminder')} onChange={(v) => savePref({ reminder: v })} />
            </li>
            <li class={prefs.reminder ? '' : 'dimmed'}>
              <label class="row-text" for="set-reminder-time">
                <span class="n">{t('settings.reminderTime')}</span>
              </label>
              <input
                id="set-reminder-time"
                class="mono time"
                type="time"
                step={900}
                value={prefs.reminder_time}
                disabled={!prefs.reminder}
                onChange={(e) => {
                  const v = e.currentTarget.value;
                  if (/^\d{2}:\d{2}$/.test(v)) savePref({ reminder_time: v });
                }}
              />
            </li>
            <li class={prefs.reminder ? '' : 'dimmed'}>
              <span class="row-text">
                <span class="n">{t('settings.onlyIfEmpty')}</span>
              </span>
              <Toggle checked={prefs.reminder_only_if_empty} disabled={!prefs.reminder} label={t('settings.onlyIfEmpty')} onChange={(v) => savePref({ reminder_only_if_empty: v })} />
            </li>
            <li>
              <span class="row-text">
                <span class="n">{t('settings.budgetAlerts')}</span>
                <span class="c">{t('settings.budgetAlertsHint')}</span>
              </span>
              <Toggle checked={prefs.budget} label={t('settings.budgetAlerts')} onChange={(v) => savePref({ budget: v })} />
            </li>
            <li>
              <span class="row-text">
                <span class="n">{t('settings.weekly')}</span>
                <span class="c">{t('settings.weeklyHint')}</span>
              </span>
              <Toggle checked={prefs.weekly} label={t('settings.weekly')} onChange={(v) => savePref({ weekly: v })} />
            </li>
            <li>
              <span class="row-text">
                <span class="n">{t('settings.monthly')}</span>
                <span class="c">{t('settings.monthlyHint')}</span>
              </span>
              <Toggle checked={prefs.monthly} label={t('settings.monthly')} onChange={(v) => savePref({ monthly: v })} />
            </li>
          </>
        ) : null}
      </ul>
      {showPrefs ? (
        <>
          <button type="button" class="btn test-btn" disabled={busy} onClick={() => void sendTest()}>
            {t('settings.test')}
          </button>
          <div class="lbl devices-lbl">{t('settings.devices')}</div>
          <ul class="rows devices">
            {rows.map((r) => {
              const { browser, os } = describeUserAgent(r.user_agent);
              const name = browser && os ? t('settings.deviceOn', { browser, os }) : browser || os || t('settings.unknownDevice');
              const mine = Boolean(sub && r.endpoint === sub.endpoint);
              return (
                <li key={r.id}>
                  <span class="row-text">
                    <span class="n">
                      {name}
                      {mine ? <span class="pill on this-device">{t('settings.thisDevice')}</span> : null}
                    </span>
                    <span class="c">{t('settings.deviceSeen', { date: dayShortMonth(toLocalDay(new Date(r.last_seen_at)), lang.value) })}</span>
                  </span>
                  <button type="button" class="ibtn ghost sm" aria-label={t('settings.removeDevice', { name })} disabled={busy} onClick={() => void removeDevice(r)}>
                    <IconTrash />
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ Apple Pay

/**
 * Apple Pay payments from an iOS Shortcuts automation. One shortcut serves both toggles: it sends
 * every payment to the person's link, and Tally decides (queue it, open the app, or nothing). So
 * setting up is: turn one on, "Add shortcut" (the link is copied for its one question), then the
 * automation, step by step.
 */
function ApplePaySection() {
  const prefs = settings.value?.apple_pay ?? { open: false, inbox: false };
  const [link, setLink] = useState<PaymentLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  const anyOn = prefs.open || prefs.inbox;

  // With either on, a link exists and is at hand: the copy must happen inside the tap, which on
  // iPhone allows no waiting on the network first.
  useEffect(() => {
    if (!anyOn) return;
    let live = true;
    void (async () => {
      try {
        let l = await api.paymentLink();
        if (!l.url) l = await api.newPaymentLink();
        if (live) setLink(l);
      } catch {
        /* offline: the buttons wait for it */
      }
    })();
    return () => {
      live = false;
    };
  }, [anyOn]);

  const save = (patch: Partial<ApplePayPrefs>) => void updateSettings({ apple_pay: patch }).catch(saveFailed);

  const copy = async (url: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      return true;
    } catch {
      return false;
    }
  };

  const addShortcut = () => {
    if (!link?.url) return;
    void copy(link.url);
    window.open(APPLE_PAY_SHORTCUT_URL, '_blank', 'noopener');
  };

  const renew = async () => {
    setBusy(true);
    try {
      const l = await api.newPaymentLink();
      setLink(l);
      setCopied(false);
      showToast({ text: t('pay.newLinkMade') });
    } catch {
      saveFailed();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <p class="note pay-intro">{t('pay.intro')}</p>
      <ul class="rows">
        <li>
          <span class="row-text">
            <span class="n">{t('pay.inbox')}</span>
            <span class="c">{t('pay.inboxHint')}</span>
          </span>
          <Toggle checked={prefs.inbox} label={t('pay.inbox')} onChange={(v) => save({ inbox: v })} />
        </li>
        <li>
          <span class="row-text">
            <span class="n">{t('pay.open')}</span>
            <span class="c">{t('pay.openHint')}</span>
          </span>
          <Toggle checked={prefs.open} label={t('pay.open')} onChange={(v) => save({ open: v })} />
        </li>
      </ul>
      {anyOn ? (
        <div class="pay-setup">
          {link?.last_used_at ? (
            <p class="pay-working">
              <span class="dot ok" /> {t('pay.working', { date: dayShortMonth(toLocalDay(new Date(link.last_used_at)), lang.value) })}
            </p>
          ) : null}
          <div class="lbl">{t('pay.setup')}</div>
          <ol class="pay-steps">
            <li>
              <span class="step-title">{t('pay.step1')}</span>
              {APPLE_PAY_SHORTCUT_URL ? (
                <>
                  <span class="step-text">{t('pay.step1Text')}</span>
                  <button type="button" class="btn primary pay-btn" disabled={!link?.url} onClick={addShortcut}>
                    {t('pay.addShortcut')}
                  </button>
                </>
              ) : (
                <span class="step-text">{t('pay.step1Manual', { name: APPLE_PAY_SHORTCUT_NAME })}</span>
              )}
              <button type="button" class={`btn pay-btn${APPLE_PAY_SHORTCUT_URL ? '' : ' primary'}`} disabled={!link?.url} onClick={() => link?.url && void copy(link.url)}>
                {copied ? t('pay.copied') : t('pay.copyLink')}
              </button>
              {!APPLE_PAY_SHORTCUT_URL || manual ? (
                <ol class="pay-substeps">
                  <li>{t('pay.manual1', { name: APPLE_PAY_SHORTCUT_NAME })}</li>
                  <li>{t('pay.manual2')}</li>
                  <li>{t('pay.manual3')}</li>
                  <li>{t('pay.manual4')}</li>
                  <li>{t('pay.manual5')}</li>
                </ol>
              ) : (
                <button type="button" class="link pay-manual" onClick={() => setManual(true)}>
                  {t('pay.byHand')}
                </button>
              )}
            </li>
            <li>
              <span class="step-title">{t('pay.step2')}</span>
              <span class="step-text">{t('pay.step2Text', { name: APPLE_PAY_SHORTCUT_NAME })}</span>
            </li>
            <li>
              <span class="step-title">{t('pay.step3')}</span>
              <span class="step-text">{t('pay.step3Text')}</span>
            </li>
          </ol>
          {prefs.open ? <p class="note">{t('pay.openNote')}</p> : null}
          <button type="button" class="link pay-renew" disabled={busy || !link?.url} onClick={() => void renew()}>
            {t('pay.newLink')}
          </button>
        </div>
      ) : null}
    </>
  );
}

// ------------------------------------------------------------------ account

function AccountSection() {
  const u = user.value;
  const [confirming, setConfirming] = useState(false);
  const [confirmEmail, setConfirmEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TKey | null>(null);
  if (!u) return null;

  const toggleConfirm = () => {
    setConfirming(!confirming);
    setConfirmEmail('');
    setError(null);
  };

  const logout = async () => {
    setBusy(true);
    // This device should stop receiving this account's notifications once signed out.
    await atMost(disablePushQuietly(), 2500);
    await api.logout().catch(() => undefined);
    signedOut();
    navigate('/login', { replace: true });
  };

  const deleteAccount = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount({ email: confirmEmail.trim() });
    } catch {
      // Nothing changed, notifications on this device included.
      setBusy(false);
      setError('settings.saveFailed');
      return;
    }
    await atMost(unsubscribeLocally(), 2500);
    for (const p of PROVIDERS) forgetAiKey(p);
    signedOut();
    navigate('/login', { replace: true });
  };

  return (
    <>
      <div class="kv">
        <div>{t('settings.email')}</div>
        <div class="email">{u.email}</div>
        <div>{t('settings.signIn')}</div>
        <div>{t('settings.signInGoogle')}</div>
      </div>
      <div class="account-btns">
        <button type="button" class="btn" disabled={busy} onClick={() => void logout()}>
          {t('settings.logout')}
        </button>
        <button type="button" class="btn danger" aria-expanded={confirming} onClick={toggleConfirm}>
          {t('settings.deleteAccount')}
        </button>
      </div>
      {confirming ? (
        <form class="inline-form" onSubmit={deleteAccount}>
          <p class="warn">{t('settings.deleteWarning')}</p>
          <label class="lbl" for="set-del-email">
            {t('settings.email')}
          </label>
          <div class="field">
            <div class="v">
              <input id="set-del-email" type="email" autocomplete="off" autocapitalize="off" value={confirmEmail} onInput={(e) => setConfirmEmail(e.currentTarget.value)} />
            </div>
          </div>
          {error ? <p class="err line">{t(error)}</p> : null}
          <div class="btns">
            <button type="button" class="btn" onClick={toggleConfirm}>
              {t('common.cancel')}
            </button>
            <button type="submit" class="btn danger-fill" disabled={busy || confirmEmail.trim().toLowerCase() !== u.email.toLowerCase()}>
              {busy ? '…' : t('settings.deleteForever')}
            </button>
          </div>
        </form>
      ) : null}
    </>
  );
}

async function disablePushQuietly(): Promise<void> {
  if (!pushSupport().ok) return;
  // Best effort: signing out must not depend on the push service.
  await disablePush().catch(() => undefined);
}

/** Waits for `work`, but not longer than `ms`: leaving the account must not hang on the push service. */
function atMost(work: Promise<unknown>, ms: number): Promise<unknown> {
  return Promise.race([work, new Promise((resolve) => setTimeout(resolve, ms))]);
}

// ------------------------------------------------------------------ install

function InstallSection() {
  if (installed.value) return null;
  const prompt = installPrompt.value;
  return (
    <Section title={t('settings.install')} id="set-install">
      {prompt ? (
        <button type="button" class="btn install-btn" onClick={() => void promptInstall()}>
          {t('settings.installButton')}
        </button>
      ) : (
        <p class="howto">{isIOS() ? t('settings.installIos') : t('settings.installOther')}</p>
      )}
    </Section>
  );
}
