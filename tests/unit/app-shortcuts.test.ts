import { describe, expect, it } from 'vitest';
import { matchShortcut, type ShortcutState } from '@app/lib/shortcuts';

const idle: ShortcutState = { typing: false, modifier: false, sheetOpen: false, armed: false };

describe('matchShortcut', () => {
  it('maps the single keys', () => {
    expect(matchShortcut(idle, 'n')).toEqual({ type: 'add' });
    expect(matchShortcut(idle, 'N')).toEqual({ type: 'add' });
    expect(matchShortcut(idle, '/')).toEqual({ type: 'filter' });
    expect(matchShortcut(idle, '?')).toEqual({ type: 'help' });
    expect(matchShortcut(idle, 'g')).toEqual({ type: 'arm' });
    expect(matchShortcut(idle, 'x')).toBeNull();
    expect(matchShortcut(idle, 'Enter')).toBeNull();
  });

  it('goes somewhere after g', () => {
    const armed = { ...idle, armed: true };
    expect(matchShortcut(armed, 'd')).toEqual({ type: 'go', target: 'dashboard' });
    expect(matchShortcut(armed, 't')).toEqual({ type: 'go', target: 'transactions' });
    expect(matchShortcut(armed, 'a')).toEqual({ type: 'go', target: 'analytics' });
    expect(matchShortcut(armed, 'b')).toEqual({ type: 'go', target: 'bills' });
    expect(matchShortcut(armed, 'c')).toEqual({ type: 'go', target: 'chat' });
    expect(matchShortcut(armed, 'r')).toEqual({ type: 'go', target: 'report' });
    expect(matchShortcut(armed, 's')).toEqual({ type: 'go', target: 'settings' });
    // After g, other keys are not the single-key shortcuts.
    expect(matchShortcut(armed, 'n')).toBeNull();
  });

  it('stays out of the way while typing, with modifiers, or with a sheet open', () => {
    expect(matchShortcut({ ...idle, typing: true }, 'n')).toBeNull();
    expect(matchShortcut({ ...idle, modifier: true }, 'n')).toBeNull();
    expect(matchShortcut({ ...idle, sheetOpen: true }, '/')).toBeNull();
    expect(matchShortcut({ ...idle, armed: true, typing: true }, 'd')).toBeNull();
  });
});
