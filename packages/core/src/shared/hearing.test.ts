import { describe, it, expect } from 'vitest';
import { heard, reach, soundSegments, type HeardSound } from './hearing';
import type { DoorChild, WallSegment } from './types';

const wall = (points: [number, number][], overrides: Partial<WallSegment> = {}): WallSegment => ({
  id: 'w1',
  points,
  wallType: 'normal',
  direction: 'both',
  color: '#000',
  width: 0.2,
  roughness: 0,
  ...overrides,
});

const door = (overrides: Partial<DoorChild> = {}): DoorChild => ({
  id: 'd1',
  name: 'Door',
  childType: 'door',
  visible: true,
  wallId: 'w1',
  position: [2, 0.5],
  angle: 90,
  width: 1,
  style: 'single',
  state: 'closed',
  isSecret: false,
  ...overrides,
});

/** A sound in cell (0, 0); the listener three cells east, in cell (3, 0). */
const SOUND: HeardSound = { x: 0.5, y: 0.5, volume: 0.8, range: 6, throughWalls: false };
const EAST = { x: 3.5, y: 0.5 };

/** A full wall between the sound and the listener, down x = 2. */
const DIVIDER = [[2, -10], [2, 10]] as [number, number][];

function hear(walls: WallSegment[], doors: DoorChild[], sound = SOUND, listener: { x: number; y: number; levelId?: string } = EAST) {
  const segments = soundSegments(walls, doors);
  return heard(sound, listener, reach(sound, sound.range, segments), segments);
}

describe('hearing', () => {
  it('fades in a straight line from the start volume to silence at the range', () => {
    expect(hear([], []).gain).toBeCloseTo(0.4);
    expect(hear([], [], SOUND, { x: 0.5, y: 0.5 }).gain).toBeCloseTo(0.8);
    expect(hear([], [], SOUND, { x: 6.5, y: 0.5 })).toEqual({ gain: 0, muffled: false });
  });

  it('goes round a corner along the open path', () => {
    const corner = wall([[2, -10], [2, 1]]);
    const got = hear([corner], []);
    expect(got.gain).toBeGreaterThan(0);
    expect(got.gain).toBeCloseTo(0.8 * (1 - (2 * Math.SQRT2 + 1) / 6));
    expect(got.muffled).toBe(false);
  });

  it('a wall or a closed door stops it; an open door and an archway let it through', () => {
    expect(hear([wall(DIVIDER)], []).gain).toBe(0);
    expect(hear([wall(DIVIDER)], [door()]).gain).toBe(0);
    expect(hear([wall(DIVIDER)], [door({ state: 'open' })]).gain).toBeCloseTo(0.4);
    expect(hear([wall(DIVIDER)], [door({ style: 'archway' })]).gain).toBeCloseTo(0.4);
  });

  it('a window does not block', () => {
    expect(hear([wall(DIVIDER, { wallType: 'window' })], []).gain).toBeCloseTo(0.4);
  });

  it('through walls: straight distance, muffled and quieter behind a wall', () => {
    const through = { ...SOUND, throughWalls: true };
    expect(hear([], [], through)).toEqual({ gain: expect.closeTo(0.4) as number, muffled: false });
    const behind = hear([wall(DIVIDER)], [], through);
    expect(behind.muffled).toBe(true);
    expect(behind.gain).toBeCloseTo(0.4 * 0.6);
    expect(hear([wall(DIVIDER)], [], through, { x: 7.5, y: 0.5 }).gain).toBe(0);
  });

  it('is heard only on its own level', () => {
    expect(hear([], [], { ...SOUND, levelId: 'l2' }, { ...EAST, levelId: 'l2' }).gain).toBeCloseTo(0.4);
    expect(hear([], [], { ...SOUND, levelId: 'l2' }).gain).toBe(0);
    expect(hear([], [], { ...SOUND, throughWalls: true }, { ...EAST, levelId: 'l2' }).gain).toBe(0);
  });

  it('a reach field stops at the range', () => {
    const field = reach(SOUND, 3, []);
    expect(field.dist[field.size * 3 + 6]).toBe(3);
    expect(field.dist[0]).toBe(Infinity);
  });
});
