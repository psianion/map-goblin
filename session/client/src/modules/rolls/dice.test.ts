import { describe, expect, it } from 'vitest';
import type { RollRequest, RollsState } from '@dnd/mechanics/rolls';
import { requestAnsweredBy } from './dice';

const ME = 'p-bram';
const ask = (over: Partial<RollRequest> = {}): RollRequest => ({
  id: 'q1',
  at: 0,
  label: 'Perception check',
  ability: 'perception',
  dc: 14,
  targets: [ME],
  results: [],
  shared: false,
  ...over,
});
const state = (...requests: RollRequest[]): RollsState => ({ log: [], requests });

describe('the request a sheet roll answers', () => {
  it('is the open request for the check that was rolled', () => {
    expect(requestAnsweredBy(state(ask()), ME, { kind: 'skill', subject: 'Perception', total: 16 })?.id).toBe('q1');
    expect(requestAnsweredBy(state(ask({ label: 'Sleight of Hand check', ability: 'sleight-of-hand' })), ME, { kind: 'skill', subject: 'Sleight of Hand', total: 9 })?.id).toBe('q1');
    expect(requestAnsweredBy(state(ask({ label: 'Strength check', ability: 'strength' })), ME, { kind: 'ability', subject: 'Strength', total: 9 })?.id).toBe('q1');
  });

  it('is nothing for another check, another kind of roll, no total, or no subject', () => {
    const open = state(ask());
    expect(requestAnsweredBy(open, ME, { kind: 'skill', subject: 'Stealth', total: 16 })).toBeUndefined();
    expect(requestAnsweredBy(open, ME, { kind: 'attack', subject: 'Perception', total: 16 })).toBeUndefined();
    expect(requestAnsweredBy(open, ME, { kind: 'skill', subject: 'Perception' })).toBeUndefined();
    expect(requestAnsweredBy(open, ME, { kind: 'skill', total: 16 })).toBeUndefined();
    expect(requestAnsweredBy(open, ME, { total: 16, subject: 'Perception' })).toBeUndefined();
    expect(requestAnsweredBy(undefined, ME, { kind: 'skill', subject: 'Perception', total: 16 })).toBeUndefined();
  });

  it('is nothing once this seat answered, for a request that is not for it, or for another seat', () => {
    const roll = { kind: 'skill', subject: 'Perception', total: 16 } as const;
    expect(requestAnsweredBy(state(ask({ results: [{ identityId: ME, playerName: 'Sam', total: 12, at: 1 }] })), ME, roll)).toBeUndefined();
    expect(requestAnsweredBy(state(ask({ targets: ['someone-else'] })), ME, roll)).toBeUndefined();
    expect(requestAnsweredBy(state(ask()), undefined, roll)).toBeUndefined();
  });

  it('keeps a save for a save and a check for a check', () => {
    const save = ask({ label: 'Wisdom save', ability: 'wisdom' });
    expect(requestAnsweredBy(state(save), ME, { kind: 'save', subject: 'Wisdom', total: 11 })?.id).toBe('q1');
    expect(requestAnsweredBy(state(save), ME, { kind: 'ability', subject: 'Wisdom', total: 11 })).toBeUndefined();
    const check = ask({ label: 'Wisdom check', ability: 'wisdom' });
    expect(requestAnsweredBy(state(check), ME, { kind: 'save', subject: 'Wisdom', total: 11 })).toBeUndefined();
  });

  it('answers the newest of two requests for the same check', () => {
    expect(requestAnsweredBy(state(ask({ id: 'old' }), ask({ id: 'new' })), ME, { kind: 'skill', subject: 'Perception', total: 16 })?.id).toBe('new');
  });
});
