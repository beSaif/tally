/**
 * The bottom tab bar on phones (round 02): Home, Groceries, Analytics and Bills, the open one in a
 * soft pill. Its right end is left free for the Chat button (ChatButton.tsx). A tab is a plain step forward, so the phone's back button returns to the screen before.
 * While it is shown, <body> carries `has-tabbar` so the composer, the list's end and the toasts sit
 * above it.
 */
import type { ComponentChildren } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import { t } from '../i18n';
import type { Screen } from '../lib/gate';
import { navigate } from '../router';
import { analyticsUrl } from './AppTopline';
import { TabAnalytics, TabBasket, TabBills, TabHome } from './Icons';

interface Tab {
  id: Screen;
  href: string;
  label: string;
  icon: ComponentChildren;
}

/** Which tab a screen belongs to (the full list of entries opens from Home). */
const tabOf = (screen: Screen): Screen => (screen === 'transactions' ? 'home' : screen);

export default function TabBar({ screen }: { screen: Screen }) {
  // Before the first paint, so nothing docked jumps up a frame later.
  useLayoutEffect(() => {
    document.body.classList.add('has-tabbar');
    return () => document.body.classList.remove('has-tabbar');
  }, []);

  const tabs: Tab[] = [
    { id: 'home', href: '/', label: t('nav.home'), icon: <TabHome /> },
    { id: 'groceries', href: '/groceries', label: t('nav.groceries'), icon: <TabBasket /> },
    { id: 'overview', href: analyticsUrl(), label: t('nav.analytics'), icon: <TabAnalytics /> },
    { id: 'bills', href: '/bills', label: t('nav.bills'), icon: <TabBills /> },
  ];
  const current = tabOf(screen);

  const go = (e: MouseEvent, tab: Tab) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (tab.id === screen) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    navigate(tab.href);
  };

  return (
    <nav class="tabbar" aria-label={t('nav.main')}>
      {tabs.map((tab) => {
        const on = tab.id === current;
        return (
          <a key={tab.id} class={`tab${on ? ' on' : ''}`} href={tab.href} aria-current={on ? 'page' : undefined} onClick={(e) => go(e, tab)}>
            {tab.icon}
            <span class="tab-lbl">{tab.label}</span>
          </a>
        );
      })}
    </nav>
  );
}
