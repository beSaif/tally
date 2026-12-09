/**
 * The desktop frame around an app screen: sidebar + main column, and the global keyboard
 * shortcuts (installed once here). Only rendered at ≥ 1024px; phones never see it.
 */
import type { ComponentChildren } from 'preact';
import { useEffect } from 'preact/hooks';
import { composerFocusRequest } from '../lib/capture';
import { sidebarOpen } from '../lib/desktop';
import type { Screen } from '../lib/gate';
import { GO_WINDOW_MS, isTypingTarget, matchShortcut, type GoTarget } from '../lib/shortcuts';
import { navigate } from '../router';
import { analyticsUrl } from './AppTopline';
import Shortcuts, { shortcutsOpen } from './Shortcuts';
import Sidebar from './Sidebar';

const GO_PATHS: Record<GoTarget, () => string> = {
  dashboard: () => '/',
  transactions: () => '/transactions',
  analytics: () => analyticsUrl(),
  bills: () => '/bills',
  chat: () => '/chat',
  report: () => '/report',
  settings: () => '/settings',
};

/** Screens whose page head carries the composer: "Add expense" focuses it instead of navigating. */
const hasInlineComposer = (screen: Screen) => screen === 'home' || screen === 'transactions';

function addExpense(screen: Screen): void {
  if (hasInlineComposer(screen)) composerFocusRequest.value++;
  else navigate('/?compose=1');
}

export default function Shell({ screen, children }: { screen: Screen; children: ComponentChildren }) {
  useEffect(() => {
    let armedAt = 0;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const armed = armedAt > 0 && Date.now() - armedAt < GO_WINDOW_MS;
      const action = matchShortcut(
        {
          typing: isTypingTarget(document.activeElement),
          modifier: e.ctrlKey || e.metaKey || e.altKey,
          sheetOpen: document.body.classList.contains('has-sheet'),
          armed,
        },
        e.key,
      );
      armedAt = 0;
      if (!action) return;
      e.preventDefault();
      switch (action.type) {
        case 'arm':
          armedAt = Date.now();
          break;
        case 'add':
          addExpense(screen);
          break;
        case 'filter': {
          const el = document.getElementById('tx-filter');
          if (el) el.focus();
          else navigate('/transactions?focus=filter');
          break;
        }
        case 'help':
          shortcutsOpen.value = true;
          break;
        case 'go':
          navigate(GO_PATHS[action.target]());
          break;
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [screen]);

  return (
    <div class={`shell${sidebarOpen() ? ' shell--open' : ''}`}>
      <Sidebar screen={screen} onAdd={() => addExpense(screen)} />
      <div class="shell-main">{children}</div>
      <Shortcuts />
    </div>
  );
}
