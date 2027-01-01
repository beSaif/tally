import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkTo, navigate } from '../router';
import { IconChat, IconChevronRight, IconMenu } from './Icons';
import Sheet from './Sheet';
import Wordmark from './Wordmark';

let lastAnalytics = '/overview';

/** Analytics records where it is, so its tab (and the report's back) return to that period. */
export function rememberAnalytics(url: string): void {
  lastAnalytics = url;
}

export function analyticsUrl(): string {
  return lastAnalytics;
}

/**
 * Top of a tab screen (round 02): the menu on the left, one round button on the right (Chat unless
 * the screen brings its own). The menu holds what the tab bar does not: every entry, the monthly
 * report and settings.
 */
export default function AppTopline({ right }: { right?: ComponentChildren }) {
  return (
    <header class="app-top">
      <MenuButton />
      <span class="app-top-right">
        {right ?? (
          <button type="button" class="rbtn" aria-label={t('nav.chat')} onClick={() => navigate('/chat')}>
            <IconChat />
          </button>
        )}
      </span>
    </header>
  );
}

export function MenuButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" class="rbtn" aria-label={t('nav.menu')} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <IconMenu />
      </button>
      {open ? <MenuSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function MenuSheet({ onClose }: { onClose: () => void }) {
  const items: Array<{ href: string; label: string }> = [
    { href: '/transactions', label: t('nav.transactions') },
    { href: '/groceries', label: t('nav.groceries') },
    { href: '/owed', label: t('shared.page') },
    { href: '/report', label: t('nav.report') },
    { href: '/settings', label: t('common.settings') },
  ];
  return (
    <Sheet label={t('nav.menu')} onClose={onClose} class="menu-sheet">
      <div class="sheet-head">
        <Wordmark />
      </div>
      <nav class="menu-list">
        {items.map((item) => (
          <a
            key={item.href}
            href={item.href}
            onClick={(e) => {
              onClose();
              linkTo(item.href)(e);
            }}
          >
            <span>{item.label}</span>
            <IconChevronRight />
          </a>
        ))}
      </nav>
    </Sheet>
  );
}
