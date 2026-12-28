// Rolls that could not go out while the link was down: kept, sent once it is back, given up on in time.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '../../session/store';
import { useToasts } from '../../session/toasts';
import { BRAM, seat } from '../tokens/playTestSeat';
import { KEEP_MS, LOST, sendOrKeep, useUnsent } from './unsent';

let up = false;
let went: string[] = [];
const roll = (label: string, over: { key?: string } = {}) =>
  sendOrKeep({
    label,
    send: () => {
      if (up) went.push(label);
      return up;
    },
    ...over,
  });
const kept = () => useUnsent.getState().kept.map((k) => k.label);
const back = () => {
  up = true;
  useSessionStore.setState((s) => ({ connection: 'open', reconnects: s.reconnects + 1 }));
};
const toast = () => useToasts.getState().toast?.message;

beforeEach(() => {
  vi.useFakeTimers();
  up = false;
  went = [];
  useUnsent.setState({ kept: [] });
  seat({}, BRAM);
  useSessionStore.setState({ connection: 'reconnecting' });
});
afterEach(() => {
  useToasts.getState().dismiss();
  vi.useRealTimers();
});

describe('a roll with the link down', () => {
  it('goes at once when the link is up, and nothing is kept', () => {
    up = true;
    expect(roll('Stealth')).toBe(true);
    expect(kept()).toEqual([]);
  });

  it('is kept, and sent once in order after the link is back', () => {
    expect(roll('Stealth')).toBe(false);
    roll('Perception');
    expect(kept()).toEqual(['Stealth', 'Perception']);
    back();
    expect(went).toEqual(['Stealth', 'Perception']);
    expect(kept()).toEqual([]);
    back();
    expect(went).toHaveLength(2);
  });

  it('stays kept when the link drops again before it went', () => {
    roll('Stealth');
    useSessionStore.setState((s) => ({ reconnects: s.reconnects + 1 }));
    expect(kept()).toEqual(['Stealth']);
    back();
    expect(went).toEqual(['Stealth']);
  });

  it('is given up on after a minute, and the roller is told', () => {
    roll('Stealth');
    vi.advanceTimersByTime(20_000);
    roll('Perception');
    vi.advanceTimersByTime(KEEP_MS - 20_000);
    expect(kept()).toEqual(['Perception']);
    expect(toast()).toBe(LOST);
    back();
    expect(went).toEqual(['Perception']);
  });

  it('keeps ten; an eleventh pushes the oldest out and says so', () => {
    for (let i = 1; i <= 10; i++) roll(`r${i}`);
    expect(toast()).toBeUndefined();
    roll('r11');
    expect(kept()).toHaveLength(10);
    expect(kept()[0]).toBe('r2');
    expect(toast()).toBe(LOST);
  });

  it('a second press on the same thing takes the first one’s place, and so does one that went', () => {
    roll('Perception check', { key: 'request:q1' });
    roll('Perception check', { key: 'request:q1' });
    expect(kept()).toHaveLength(1);
    up = true;
    roll('Perception check', { key: 'request:q1' });
    expect(kept()).toEqual([]);
    back();
    expect(went).toHaveLength(1);
  });

  it('is not kept once the table has ended, nor carried to another table', () => {
    useSessionStore.setState({ connection: 'closed' });
    expect(roll('Stealth')).toBe(false);
    expect(kept()).toEqual([]);
    useSessionStore.setState({ connection: 'reconnecting' });
    roll('Stealth');
    seat({}, BRAM);
    back();
    expect(went).toEqual([]);
    expect(kept()).toEqual([]);
  });
});
