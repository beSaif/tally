import { describe, expect, it } from 'vitest';
import { gate, isAppScreen } from '@app/lib/gate';

const stranger = { authed: false, setupComplete: false };
const ready = { authed: true, setupComplete: true };

describe('gate', () => {
  it('sends strangers to the login screen, wherever they were going', () => {
    expect(gate({ path: '/', ...stranger })).toEqual({ screen: 'login', redirect: '/login' });
    expect(gate({ path: '/login', ...stranger })).toEqual({ screen: 'login' });
    expect(gate({ path: '/login/', ...stranger })).toEqual({ screen: 'login' });
    expect(gate({ path: '/signup', ...stranger })).toEqual({ screen: 'login', redirect: '/login' });
    expect(gate({ path: '/settings', ...stranger })).toEqual({ screen: 'login', redirect: '/login' });
  });

  it('shows the privacy policy to anyone', () => {
    expect(gate({ path: '/privacy', ...stranger })).toEqual({ screen: 'privacy' });
    expect(gate({ path: '/privacy/', authed: true, setupComplete: false })).toEqual({ screen: 'privacy' });
    expect(gate({ path: '/privacy', ...ready })).toEqual({ screen: 'privacy' });
  });

  it('insists on setup until the account has finished it; a key is not needed', () => {
    expect(gate({ path: '/', authed: true, setupComplete: true })).toEqual({ screen: 'home' });
    expect(gate({ path: '/setup', authed: true, setupComplete: true })).toEqual({ screen: 'home', redirect: '/' });
    expect(gate({ path: '/overview', authed: true, setupComplete: false })).toEqual({ screen: 'setup', redirect: '/setup' });
    expect(gate({ path: '/setup', authed: true, setupComplete: false })).toEqual({ screen: 'setup' });
    expect(gate({ path: '/login', authed: true, setupComplete: false })).toEqual({ screen: 'setup', redirect: '/setup' });
  });

  it('routes a ready account, and sends unknown paths home', () => {
    expect(gate({ path: '/', ...ready })).toEqual({ screen: 'home' });
    expect(gate({ path: '/overview', ...ready })).toEqual({ screen: 'overview' });
    expect(gate({ path: '/report', ...ready })).toEqual({ screen: 'report' });
    expect(gate({ path: '/review', ...ready })).toEqual({ screen: 'review' });
    expect(gate({ path: '/settings', ...ready })).toEqual({ screen: 'settings' });
    expect(gate({ path: '/settings/applepay', ...ready })).toEqual({ screen: 'settings' });
    expect(gate({ path: '/settings/general/', ...ready })).toEqual({ screen: 'settings' });
    expect(gate({ path: '/settings/nope', ...ready })).toEqual({ screen: 'settings', redirect: '/settings' });
    expect(gate({ path: '/bills', ...ready })).toEqual({ screen: 'bills' });
    expect(gate({ path: '/owed', ...ready })).toEqual({ screen: 'owed' });
    expect(gate({ path: '/chat', ...ready })).toEqual({ screen: 'chat' });
    expect(gate({ path: '/chat', ...stranger })).toEqual({ screen: 'login', redirect: '/login' });
    expect(gate({ path: '/chat', authed: true, setupComplete: true })).toEqual({ screen: 'chat' });
    expect(gate({ path: '/login', ...ready })).toEqual({ screen: 'home', redirect: '/' });
    expect(gate({ path: '/setup', ...ready })).toEqual({ screen: 'home', redirect: '/' });
    expect(gate({ path: '/nope', ...ready })).toEqual({ screen: 'home', redirect: '/' });
  });

  it('shows /chat inside the desktop shell', () => {
    expect(isAppScreen('chat')).toBe(true);
  });

  it('routes /transactions to its own screen, and flags which screens get the desktop shell', () => {
    expect(gate({ path: '/transactions', ...ready })).toEqual({ screen: 'transactions' });
    expect(gate({ path: '/transactions/', ...ready })).toEqual({ screen: 'transactions' });
    expect(gate({ path: '/transactions', ...stranger })).toEqual({ screen: 'login', redirect: '/login' });
    for (const s of ['home', 'transactions', 'overview', 'report', 'review', 'settings', 'bills', 'owed'] as const) expect(isAppScreen(s)).toBe(true);
    for (const s of ['login', 'privacy', 'setup'] as const) expect(isAppScreen(s)).toBe(false);
  });
});
