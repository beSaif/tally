import { t } from '../i18n';
import { back, navigate } from '../router';
import { IconCalendar, IconChat, IconGear } from './Icons';
import Wordmark from './Wordmark';

export type View = 'ledger' | 'analytics';

let lastAnalytics = '/overview';

/** Analytics records where it is, so the switch (and the report's back) return to that period. */
export function rememberAnalytics(url: string): void {
  lastAnalytics = url;
}

export function analyticsUrl(): string {
  return lastAnalytics;
}

/**
 * Top line of Home and Analytics: wordmark (→ settings), the Ledger | Analytics switch and the gear.
 * Analytics is pushed on top of the ledger, so going back to the ledger is a history step and the
 * phone's back button does the same.
 */
export default function AppTopline({ view }: { view: View }) {
  return (
    <header class="topline app-topline">
      <button type="button" class="wm-btn" aria-label={`Tally · ${t('common.settings')}`} onClick={() => navigate('/settings')}>
        <Wordmark />
      </button>
      <span class="right">
        <span class="views" role="tablist" aria-label={t('nav.views')}>
          <ViewTab on={view === 'ledger'} label={t('nav.ledger')} go={() => back('/')} />
          <ViewTab on={view === 'analytics'} label={t('nav.analytics')} go={() => navigate(lastAnalytics)} />
        </span>
        <button type="button" class="ibtn ghost xs" aria-label={t('nav.chat')} onClick={() => navigate('/chat')}>
          <IconChat />
        </button>
        <button type="button" class="ibtn ghost xs" aria-label={t('nav.bills')} onClick={() => navigate('/bills')}>
          <IconCalendar />
        </button>
        <button type="button" class="ibtn ghost xs" aria-label={t('common.settings')} onClick={() => navigate('/settings')}>
          <IconGear />
        </button>
      </span>
    </header>
  );
}

function ViewTab({ on, label, go }: { on: boolean; label: string; go: () => void }) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={on}
      class={on ? 'on' : ''}
      onClick={() => {
        if (!on) go();
      }}
    >
      {label}
    </button>
  );
}
