import { describe, expect, it } from 'vitest';
import { routeText } from '@app/lib/route';

describe('routeText', () => {
  it('routes the deep prefixes', () => {
    expect(routeText('/deep why is food so high?')).toEqual({ depth: 'deep', question: 'why is food so high?' });
    expect(routeText('deep: where can I save')).toEqual({ depth: 'deep', question: 'where can I save' });
  });
  it('routes the quick prefixes, case-insensitively and past leading whitespace', () => {
    expect(routeText('/ask how much on coffee')).toEqual({ depth: 'quick', question: 'how much on coffee' });
    expect(routeText('  ASK:  total?  ')).toEqual({ depth: 'quick', question: 'total?' });
    expect(routeText('/DEEP trends')).toEqual({ depth: 'deep', question: 'trends' });
  });
  it('returns null without a question', () => {
    expect(routeText('/deep')).toBeNull();
    expect(routeText('ask:   ')).toBeNull();
  });
  it('does not treat plain words as commands', () => {
    expect(routeText('deep fried chicken 12')).toBeNull();
    expect(routeText('ask mum for 20')).toBeNull();
    expect(routeText('coffee 4 /deep')).toBeNull();
  });
});
