/** Root: auth gate (spec §3), screen routing, global toasts and background refreshes. */
import { useEffect, useLayoutEffect } from 'preact/hooks';
import { lang } from './i18n';
import { isDesktop } from './lib/desktop';
import { gate, isAppScreen, type Screen } from './lib/gate';
import { resyncPush, shareLanguageWithWorker } from './lib/push';
import { refreshBootstrap, sessionState, settings } from './lib/store';
import { dismissOnNavigate } from './lib/toast';
import { onAppVisible } from './lib/visible';
import { navigate, route } from './router';
import Shell from './components/Shell';
import ChatButton from './components/ChatButton';
import TabBar from './components/TabBar';
import ToastHost from './components/ToastHost';
import AuthScreen from './screens/Auth';
import Bills from './screens/Bills';
import Chat from './screens/Chat';
import Dashboard from './screens/Dashboard';
import Groceries from './screens/Groceries';
import Home from './screens/Home';
import Ledger from './screens/Ledger';
import Overview from './screens/Overview';
import Owed from './screens/Owed';
import Privacy from './screens/Privacy';
import Report from './screens/Report';
import Review from './screens/Review';
import Settings from './screens/Settings';
import Setup from './screens/Setup';
import Transactions from './screens/Transactions';

export default function App() {
  const state = sessionState.value;
  const language = lang.value;

  // Settings may change on another device: refresh them when the app comes back to the front.
  useEffect(() => onAppVisible(() => void refreshBootstrap()), []);

  // Keep this device's push subscription in the right language / time zone (spec §8.1).
  useEffect(() => {
    if (state !== 'authed') return;
    void shareLanguageWithWorker(language);
    void resyncPush(language);
  }, [state, language]);

  if (state === 'loading') return <main class="screen splash" aria-busy="true" />;
  return <Routed />;
}

function Routed() {
  const r = route.value;
  const authed = sessionState.value === 'authed';
  const desktop = isDesktop.value;
  const result = gate({
    path: r.path,
    authed,
    setupComplete: Boolean(settings.value?.setup_complete),
  });

  // A toast from the screen being left does not follow to the next one.
  useEffect(() => dismissOnNavigate(), [r.path]);

  useLayoutEffect(() => {
    if (result.redirect && location.pathname !== result.redirect) navigate(result.redirect, { replace: true });
  }, [result.redirect, r.path]);

  return (
    <>
      {desktop && isAppScreen(result.screen) ? (
        <Shell screen={result.screen}>
          <ScreenView screen={result.screen} />
        </Shell>
      ) : (
        <ScreenView screen={result.screen} />
      )}
      {!desktop && hasTabBar(result.screen, r.query) ? (
        <>
          <TabBar screen={result.screen} />
          <ChatButton />
        </>
      ) : null}
      <ToastHost
        withComposer={!desktop && (result.screen === 'home' || result.screen === 'transactions' || result.screen === 'chat')}
      />
    </>
  );
}

/** Phones show the tab bar, and the Chat button beside it, on the tab screens and the full list of entries; not on a bill's own page, nor on Chat itself. */
function hasTabBar(screen: Screen, query: URLSearchParams): boolean {
  if (screen === 'bills') return !query.get('id');
  return screen === 'home' || screen === 'groceries' || screen === 'overview' || screen === 'transactions';
}

function ScreenView({ screen }: { screen: Screen }) {
  switch (screen) {
    case 'login':
      return <AuthScreen />;
    case 'privacy':
      return <Privacy />;
    case 'setup':
      return <Setup />;
    case 'transactions':
      return isDesktop.value ? <Transactions /> : <Ledger />;
    case 'overview':
      return <Overview />;
    case 'report':
      return <Report />;
    case 'review':
      return <Review />;
    case 'settings':
      return <Settings />;
    case 'bills':
      return <Bills />;
    case 'chat':
      return <Chat />;
    case 'owed':
      return <Owed />;
    case 'groceries':
      return <Groceries />;
    default:
      return isDesktop.value ? <Dashboard /> : <Home />;
  }
}
