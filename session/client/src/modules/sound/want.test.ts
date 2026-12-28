import { describe, expect, it } from 'vitest';
import type { OcclusionSegment } from '@dnd/core/src/shared/occlusion';
import { reach } from '@dnd/core/src/shared/hearing';
import { SOUND_INITIAL, type PlacedSound, type SoundState } from '@dnd/mechanics/sound';
import { cueGain, want, type WantInput } from './want';

const fire = (over: Partial<PlacedSound> = {}): PlacedSound => ({
  id: 's1',
  soundId: 'fireplace',
  x: 5.5,
  y: 5.5,
  volume: 0.8,
  range: 6,
  throughWalls: false,
  on: true,
  ...over,
});

/** A wall along x = 8 from y = 0 to y = 20. */
const WALL: OcclusionSegment = {
  points: [
    [8, 0],
    [8, 20],
  ],
  blocksVision: true,
  blocksLight: true,
  blocksMovement: true,
  blocksSound: true,
  direction: 'both',
  sourceType: 'wall',
  sourceId: 'w1',
};

function input(over: Partial<WantInput> = {}, sounds: PlacedSound[] = [fire()], segments: OcclusionSegment[] = []): WantInput {
  const sound: SoundState = { ...SOUND_INITIAL, byScene: { sc1: sounds } };
  return {
    sound,
    started: true,
    ended: false,
    combat: false,
    sceneId: 'sc1',
    listeners: [{ x: 5.5, y: 5.5 }],
    firstLevelId: 'L1',
    segmentsOf: () => segments,
    fieldOf: (s) => reach(s, s.range, segments),
    ...over,
  };
}

const music = (i: WantInput) => want(i).filter((v) => v.bus === 'music');
const placed = (i: WantInput) => want(i).find((v) => v.key === 'placed:s1');

describe('want', () => {
  it('plays the lobby slot before Start, the table slot after, and combat while initiative runs', () => {
    const lobby: SoundState = { ...SOUND_INITIAL, music: { lobby: 'a', table: 'b', combat: 'c' } };
    expect(music(input({ sound: lobby, started: false, sceneId: null, listeners: [] })).map((v) => v.soundId)).toEqual(['a']);
    expect(music(input({ sound: lobby })).map((v) => v.soundId)).toEqual(['b']);
    expect(music(input({ sound: lobby, combat: true })).map((v) => v.soundId)).toEqual(['c']);
  });

  it('keeps the same voice when two slots hold the same track, so it plays on through the change', () => {
    const lobbyKey = music(input({ started: false, sceneId: null }))[0]!.key;
    const tableKey = music(input())[0]!.key;
    expect(SOUND_INITIAL.music.lobby).toBe(SOUND_INITIAL.music.table);
    expect(lobbyKey).toBe(tableKey);
    expect(music(input({ combat: true }))[0]!.key).not.toBe(tableKey);
  });

  it('plays nothing with the master switch off, and no music for a slot set to None', () => {
    expect(want(input({ sound: { ...SOUND_INITIAL, on: false, byScene: { sc1: [fire()] } } }))).toEqual([]);
    expect(music(input({ sound: { ...SOUND_INITIAL, music: { ...SOUND_INITIAL.music, table: null }, byScene: {} } }))).toEqual([]);
  });

  it('fades a placed sound from its volume at the source to silence at its range', () => {
    expect(placed(input())!.gain).toBeCloseTo(0.8);
    const near = placed(input({ listeners: [{ x: 7.5, y: 5.5 }] }))!.gain;
    const far = placed(input({ listeners: [{ x: 9.5, y: 5.5 }] }))!.gain;
    expect(near).toBeGreaterThan(far);
    expect(placed(input({ listeners: [{ x: 12.5, y: 5.5 }] }))).toBeUndefined();
  });

  it('hears a player with several tokens from the one that hears it loudest', () => {
    const v = placed(input({ listeners: [{ x: 10.5, y: 5.5 }, { x: 6.5, y: 5.5 }] }))!;
    expect(v.gain).toBeCloseTo(0.8 * (1 - 1 / 6));
  });

  it('gives a seat with no token music only', () => {
    expect(want(input({ listeners: [] })).every((v) => v.bus === 'music')).toBe(true);
  });

  it('is silent behind a wall, and muffled through it when heard through walls', () => {
    const behind = { listeners: [{ x: 9.5, y: 5.5 }] };
    expect(placed(input(behind, [fire()], [WALL]))).toBeUndefined();
    const through = placed(input(behind, [fire({ throughWalls: true })], [WALL]))!;
    expect(through.muffled).toBe(true);
    expect(through.gain).toBeCloseTo(0.8 * (1 - 4 / 6) * 0.6);
  });

  it('hears a sound only from its own level; no level is the first level', () => {
    expect(placed(input({ listeners: [{ x: 5.5, y: 5.5, levelId: 'L2' }] }))).toBeUndefined();
    expect(placed(input({ listeners: [{ x: 5.5, y: 5.5, levelId: 'L1' }] }))).toBeDefined();
    expect(placed(input({ listeners: [{ x: 5.5, y: 5.5 }] }, [fire({ levelId: 'L1' })]))).toBeDefined();
  });

  describe('a table loop', () => {
    const sound: SoundState = { ...SOUND_INITIAL, loops: [{ id: 'w', soundId: 'ghost-whispers', volume: 0.5 }] };
    const loop = (over: Partial<WantInput> = {}) => want(input({ sound, ...over })).find((v) => v.key === 'loop:w');

    it('is heard at its volume under the music, by a seat on any level and by one with no token', () => {
      const heard = { key: 'loop:w', soundId: 'ghost-whispers', bus: 'sounds', gain: 0.5, muffled: false };
      expect(music(input({ sound }))).toHaveLength(1);
      expect(loop()).toEqual(heard);
      expect(loop({ listeners: [{ x: 90, y: 90, levelId: 'L2' }] })).toEqual(heard);
      expect(loop({ listeners: [] })).toEqual(heard);
      expect(loop({ sceneId: null, listeners: [] })).toEqual(heard);
    });

    it('is heard in the lobby as well, before the table starts', () => {
      expect(loop({ started: false, sceneId: null, listeners: [] })?.gain).toBe(0.5);
    });

    it('is silent with table sound off, and once the table has ended', () => {
      expect(loop({ sound: { ...sound, on: false } })).toBeUndefined();
      expect(loop({ ended: true })).toBeUndefined();
      expect(music(input({ sound, ended: true }))).toHaveLength(1);
    });
  });

  it('leaves out a sound the DM switched off', () => {
    expect(placed(input({}, [fire({ on: false })]))).toBeUndefined();
  });
});

describe('cueGain', () => {
  const i = input();
  it('plays a cue with no spot to the whole table at its volume', () => {
    expect(cueGain({ soundId: 'click', volume: 0.5 }, i, () => null)).toEqual({ gain: 0.5, muffled: false });
  });

  it('fades a placed cue by the same rule as a placed sound', () => {
    const cue = { soundId: 'click', volume: 0.8, x: 5.5, y: 5.5, range: 6 };
    const field = reach(cue, 6, []);
    expect(cueGain(cue, { ...i, listeners: [{ x: 8.5, y: 5.5 }] }, () => field).gain).toBeCloseTo(0.4);
  });
});
