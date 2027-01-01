/**
 * Desktop sidebar: wordmark, collapse toggle, the primary "Add expense" button and the page list.
 * A 72px icon rail up to 1279px, a 232px labelled sidebar from 1280px (collapsible). Settings is
 * pinned to the bottom. Active page: paper background and a 2px ink marker.
 */
import type { ComponentChildren } from 'preact';
import { t } from '../i18n';
import type { Screen } from '../lib/gate';
import { isWide, sidebarOpen, toggleSidebar } from '../lib/desktop';
import { linkTo, navigate } from '../router';
import { analyticsUrl } from './AppTopline';
import { IconBasket, IconChart, IconCalendar, IconChat, IconCheckWeek, IconFile, IconGear, IconGrid, IconList, IconOwed, IconPlus, IconSidebar, ReceiptGlyph } from './Icons';

interface Item {
  id: Screen;
  href: string;
  label: string;
  icon: ComponentChildren;
}

function NavLink({ item, active, open }: { item: Item; active: boolean; open: boolean }) {
  return (
    <a
      class={`side-item${active ? ' on' : ''}`}
      href={item.href}
      onClick={linkTo(item.href)}
      aria-current={active ? 'page' : undefined}
      aria-label={open ? undefined : item.label}
      title={open ? undefined : item.label}
    >
      {item.icon}
      {open ? <span class="side-label">{item.label}</span> : null}
    </a>
  );
}

export default function Sidebar({ screen, onAdd }: { screen: Screen; onAdd: () => void }) {
  const open = sidebarOpen();
  const items: Item[] = [
    { id: 'home', href: '/', label: t('nav.dashboard'), icon: <IconGrid /> },
    { id: 'transactions', href: '/transactions', label: t('nav.transactions'), icon: <IconList /> },
    { id: 'overview', href: analyticsUrl(), label: t('nav.analytics'), icon: <IconChart /> },
    { id: 'bills', href: '/bills', label: t('nav.bills'), icon: <IconCalendar /> },
    { id: 'groceries', href: '/groceries', label: t('nav.groceries'), icon: <IconBasket /> },
    { id: 'owed', href: '/owed', label: t('shared.page'), icon: <IconOwed /> },
    { id: 'chat', href: '/chat', label: t('nav.chat'), icon: <IconChat /> },
    { id: 'review', href: '/review', label: t('nav.review'), icon: <IconCheckWeek /> },
    { id: 'report', href: '/report', label: t('nav.report'), icon: <IconFile /> },
  ];
  const settings: Item = { id: 'settings', href: '/settings', label: t('common.settings'), icon: <IconGear /> };
  const add = t('nav.addExpense');
  return (
    <aside class="sidebar" aria-label={t('nav.main')}>
      <div class="side-top">
        <button type="button" class="side-wm" aria-label={`Tally · ${t('nav.dashboard')}`} onClick={() => navigate('/')}>
          <ReceiptGlyph />
          {open ? <span>Tally</span> : null}
        </button>
        {isWide.value ? (
          <button type="button" class="side-toggle" aria-label={open ? t('nav.collapse') : t('nav.expand')} aria-expanded={open} onClick={toggleSidebar}>
            <IconSidebar />
          </button>
        ) : null}
      </div>
      <button type="button" class="side-add" onClick={onAdd} aria-label={open ? undefined : add} title={open ? undefined : `${add} (N)`}>
        <IconPlus />
        {open ? (
          <>
            <span class="side-label">{add}</span>
            <kbd>N</kbd>
          </>
        ) : null}
      </button>
      <nav class="side-nav">
        {items.map((item) => (
          <NavLink key={item.id} item={item} active={screen === item.id} open={open} />
        ))}
      </nav>
      <div class="side-bottom">
        <NavLink item={settings} active={screen === 'settings'} open={open} />
      </div>
    </aside>
  );
}
