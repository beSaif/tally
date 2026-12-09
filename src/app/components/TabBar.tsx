/**
 * The bottom tab bar on phones (round 02): Home, Chat, Analytics and Bills, the open one in a soft
 * pill. Going to the tab you just came from is a step back, so the phone's back button and the
 * tabs never disagree. While it is shown, <body> carries `has-tabbar` so the composer, the list's
 * end and the toasts sit above it.
 */
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { t } from '../i18n';
import type { Screen } from '../lib/gate';
import { back, navigate, previousPath } from '../router';
import { analyticsUrl } from './AppTopline';
import { TabAnalytics, TabBills, TabChat, TabHome } from './Icons';

interface Tab {
  id: Screen;
  href: string;
  label: string;
  icon: ComponentChildren;
}

/** Which tab a screen belongs to (the full list of entries opens from Home). */
const tabOf = (screen: Screen): Screen => (screen === 'transactions' ? 'home' : screen);

export default function TabBar({ screen }: { screen: Screen }) {
  useEffect(() => {
    document.body.classList.add('has-tabbar');
    return () => document.body.classList.remove('has-tabbar');
  }, []);

  const tabs: Tab[] = [
    { id: 'home', href: '/', label: t('nav.home'), icon: <TabHome /> },
    { id: 'chat', href: '/chat', label: t('nav.chat'), icon: <TabChat /> },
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
    const path = new URL(tab.href, location.origin).pathname;
    if (previousPath.value === path) back(tab.href);
    else navigate(tab.href);
  };

  return (
    <nav class="tabbar" aria-label={t('nav.main')}>
      {tabs.map((tab) => {
        const on = tab.id === current;
        return (
          <a key={tab.id} class={`tab${on ? ' on' : ''}`} href={tab.href} aria-label={tab.label} aria-current={on ? 'page' : undefined} onClick={(e) => go(e, tab)}>
            {tab.icon}
          </a>
        );
      })}
    </nav>
  );
}
