import { describe, expect, it } from 'vitest';
import type { SessionState } from '@dnd/core/src/shared/protocol';
import { SCENE, token, tokensState } from './playTestSeat';
import { dragGuide, feetLeft, liveGuide, nextTrail, reachHeld, type Trail } from './reachPath';
import { fieldReach } from './reachTestField';

const guide = (reach: ReturnType<typeof fieldReach>, x: number, y: number, limited = true) => dragGuide(reach, 'medium', { x, y }, limited)!;

describe('the walk under a drag', () => {
  const open = fieldReach();

  it('goes from the turn’s start to the square under the token, white to the end of its speed', () => {
    const g = guide(open, 24.5, 20.5);
    expect(g.walk).toEqual([20, 21, 22, 23, 24].map((x) => [x + 0.5, 20.5]));
    expect([g.kind, g.near]).toEqual(['near', 4]);
    expect(g.tag).toEqual({ big: '20 ft', small: '10 ft left' });
    expect(guide(open, 20.5, 20.5).tag).toEqual({ big: '0 ft', small: '30 ft left' });
  });

  it('turns to the Dash past the speed, and to feet over as a guide', () => {
    const dash = guide(open, 28.5, 20.5);
    expect([dash.kind, dash.near, dash.walk.length]).toEqual(['dash', 6, 9]);
    expect(dash.tag).toEqual({ big: '40 ft', small: 'Dash', tone: 'amber' });
    expect(guide(open, 29.5, 20.5, false).tag).toEqual({ big: '45 ft', small: '15 over', tone: 'amber' });
  });

  it('past the Dash stops at the nearest square it can reach', () => {
    const g = guide(open, 34.5, 23.5);
    expect(g.kind).toBe('short');
    expect(g.walk.at(-1)).toEqual([32.5, 23.5]);
    expect(g.tag).toEqual({ big: 'Too far', small: '60 ft with a Dash', tone: 'danger' });
    expect(guide(open, 34.5, 23.5, false).tag).toEqual({ big: 'over 60 ft', tone: 'amber' });
  });

  it('says there is no way to a near square behind a wall, and never walks through it', () => {
    const room = [
      { x1: 22, y1: 0, x2: 22, y2: 40, reach: 0.25 },
    ];
    const reach = fieldReach({ walls: room });
    const g = guide(reach, 24.5, 20.5);
    expect(g.tag).toEqual({ big: 'No way there', tone: 'danger' });
    expect(guide(reach, 24.5, 20.5, false).tag).toEqual({ big: 'No way there', tone: 'amber' });
    expect(g.walk.every(([x]) => x < 22)).toBe(true);
    expect(guide(reach, 34.5, 20.5).tag.big).toBe('Too far');

    // Round the end of a wall: every step stays clear of it.
    const round = fieldReach({ walls: [{ x1: 22, y1: 0, x2: 22, y2: 23, reach: 0.25 }] });
    const walk = guide(round, 23.5, 20.5).walk;
    for (let i = 1; i < walk.length; i++) {
      const [[ax, ay], [bx, by]] = [walk[i - 1], walk[i]];
      if (ax < 22 !== bx < 22) expect(Math.min(ay, by)).toBeGreaterThan(23);
    }
  });

  it('walks a large token by its own middle, only to where it fits', () => {
    const reach = fieldReach({ held: { size: 'large', x: 20, y: 20 } });
    const g = dragGuide(reach, 'large', { x: 23, y: 20 }, true)!;
    expect(g.walk).toEqual([[20, 20], [21, 20], [22, 20], [23, 20]]);
    expect(g.tag).toEqual({ big: '15 ft', small: '15 ft left' });
  });

  it('has nothing to say where no walk was worked out', () => {
    expect(dragGuide({ ...open, near: [], far: [], feet: [], from: [] }, 'medium', { x: 1.5, y: 1.5 }, true)).toBeNull();
  });
});

describe('the feet left', () => {
  it('is the speed less the walk from the start, given back by walking back', () => {
    const reach = fieldReach();
    expect(feetLeft(reach, 'medium', { x: 20.5, y: 20.5 })).toBe(30);
    expect(feetLeft(reach, 'medium', { x: 24.5, y: 20.5 })).toBe(10);
    expect(feetLeft(reach, 'medium', { x: 22.5, y: 20.5 })).toBe(20);
  });

  it('is never less than none: in the Dash, or put down past it', () => {
    const reach = fieldReach();
    expect(feetLeft(reach, 'medium', { x: 28.5, y: 20.5 })).toBe(0);
    expect(feetLeft(reach, 'medium', { x: 39.5, y: 20.5 })).toBe(0);
    expect(feetLeft({ ...reach, near: [], far: [], feet: [], from: [] }, 'medium', { x: 20.5, y: 20.5 })).toBeNull();
  });
});

describe('the reach a drag is measured by', () => {
  it('is held from the press where the start could follow the token: any the DM moves, or one shut off', () => {
    const reach = fieldReach();
    expect(reachHeld(reach, 'dm')).toBe(reach);
    expect(reachHeld(reach, 'player')).toBeNull();
    const cut = { ...reach, cutOff: true as const };
    expect(reachHeld(cut, 'player')).toBe(cut);
    expect(reachHeld(undefined, 'dm')).toBeNull();
  });

  it('keeps the walk’s start and the feet past the Dash for a monster dragged through a wall', () => {
    const walls = [{ x1: 24, y1: 0, x2: 24, y2: 40, reach: 0.25 }];
    const pressed = fieldReach({ held: { ownerId: null }, walls });
    // Behind the wall the table counts on from where the token stands now.
    const now = fieldReach({ held: { ownerId: null, x: 34.5 }, start: { x: 20.5, y: 20.5 }, walls });
    expect(now.cutOff).toBe(true);
    const session = {
      modules: {
        initiative: { status: 'running', sceneId: SCENE, round: 1, turn: 0, entries: [{ key: 'a', tokenId: 'nettle' }] },
        tokens: { ...tokensState([token({ id: 'nettle', ownerId: null, x: 34.5, y: 20.5 })]), reach: { nettle: now } },
      },
    } as unknown as SessionState;
    const drag = { id: 'nettle', x: 36.5, y: 20.5, from: { x: 20.5, y: 20.5 }, pointer: { x: 0, y: 0 }, touch: false, held: reachHeld(pressed, 'dm') };
    const { guide } = liveGuide(session, SCENE, 'dm', drag)!;
    expect(guide.walk[0]).toEqual([20.5, 20.5]);
    expect(guide.tag).toEqual({ big: 'over 60 ft', tone: 'amber' });
  });
});

describe('the trail', () => {
  const reach = fieldReach();
  const go = (trail: Trail | null, ...to: [number, number][]) =>
    to.reduce<Trail | null>((t, [x, y]) => nextTrail(t, '1|nettle', reach, 'medium', { x, y }), trail)!;

  it('follows the squares the token was on, filling in a jump with the walk between', () => {
    const start = go(null, [20.5, 20.5]);
    expect(start.squares).toEqual([[20.5, 20.5]]);
    expect(go(start, [21.5, 20.5], [22.5, 21.5]).squares).toEqual([[20.5, 20.5], [21.5, 20.5], [22.5, 21.5]]);
    expect(go(start, [23.5, 20.5]).squares).toHaveLength(4);
    expect(go(start, [20.5, 20.5])).toBe(start);
  });

  it('is cut back to a square the token comes back to', () => {
    const out = go(null, [20.5, 20.5], [21.5, 20.5], [22.5, 20.5], [22.5, 21.5]);
    expect(go(out, [21.5, 20.5]).squares).toEqual([[20.5, 20.5], [21.5, 20.5]]);
    expect(go(out, [20.5, 20.5]).squares).toEqual([[20.5, 20.5]]);
  });

  it('starts again with another turn, and where the DM put the token down', () => {
    const out = go(null, [20.5, 20.5], [22.5, 20.5]);
    expect(nextTrail(out, '2|nettle', reach, 'medium', { x: 22.5, y: 20.5 }).squares).toEqual([[22.5, 20.5]]);
    const carried = fieldReach({ held: { x: 30.5, y: 30.5 }, start: { x: 30.5, y: 30.5, spent: 2 } });
    expect(nextTrail(out, '1|nettle', carried, 'medium', { x: 30.5, y: 30.5 }).squares).toEqual([[30.5, 30.5]]);
  });

  it('stays when a door shuts behind the token', () => {
    const out = go(null, [20.5, 20.5], [22.5, 20.5]);
    const cut = { ...fieldReach({ held: { x: 23.5, y: 20.5 } }), cutOff: true as const };
    expect(nextTrail(out, '1|nettle', cut, 'medium', { x: 23.5, y: 20.5 }).squares).toHaveLength(4);
  });
});
