import { describe, it, expect, vi, afterEach } from 'vitest';
import type { DoorChild } from '../shared/types';
import type { ResolvedDoor } from '../shared/wallResolve';
import type { DoorMeasure, ManifestEntry } from './packManifest';

vi.mock('../assets/packCatalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assets/packCatalog')>()),
  isBandSet: (id: string | undefined) => id === 'GG_Cave_Ink',
}));

const { doorGaps, openingLines, rockGaps } = await import('./doorGaps');
const { doorPostDepth } = await import('../assets/doorKits');
const { createDungeonLayer } = await import('../store/factories');
const { resetAssetPackManager, seedPack } = await import('../testing/seedCatalog');

/** A pack's whole-leaf door kit, its single frame's posts 0.21 cells deep as painted. */
function seedRockDoor(): void {
  const entry = (material: string, gridSize: string, door: DoorMeasure): ManifestEntry => ({ type: 'object', material, gridSize, pieceType: 'object', variant: 'A', set: 'Test_Doors', tags: ['door'], door });
  seedPack('test-pack', {
    rock_leaf_1x1_A: entry('rock_leaf', '1x1', { kit: 'test_rock', label: 'Rock', part: 'leaf' }),
    rock_frame_2x1_A: entry('rock_frame', '2x1', { kit: 'test_rock', label: 'Rock', part: 'frame', post: [0.49, 0.7] }),
  });
}

afterEach(() => resetAssetPackManager());

const door = (over: Partial<DoorChild>): DoorChild => ({
  id: 'd', name: 'Door 1', childType: 'door', visible: true, wallId: 'w', position: [0, 0], angle: 0,
  width: 1, style: 'single', state: 'closed', isSecret: false, ...over,
});

describe('rockGaps', () => {
  const cut = [{ wallId: 'w', position: [0, 0] as [number, number], width: 1 }];

  it('an Opening in cave rock is a mouth', () => {
    expect(rockGaps(cut, door({ style: 'archway', bare: true }), 'GG_Cave_Ink')[0].mouth).toBe(true);
  });

  it('a door saved bare that is no archway is no mouth: it is the door its style says', () => {
    for (const style of ['single', 'double', 'portcullis', 'portal'] as const) {
      expect(rockGaps(cut, door({ style, bare: true }), 'GG_Cave_Ink')[0].mouth, style).toBeUndefined();
    }
  });

  it('widens a framed door’s gap by both posts as laid on a composed wall, by the painted posts in cave rock', () => {
    seedRockDoor();
    const framed = door({ kit: 'test_rock' });
    // Posts 0.21 deep as painted, scaled by 0.7 / 0.35 in a wall 0.7 wide.
    const post = doorPostDepth(framed, 'Test_Wall', { width: 0.7, isBand: () => false });
    expect(post).toBeCloseTo((0.7 - 0.49) * 2, 9);
    expect(rockGaps(cut, framed, 'Test_Wall', 0.7)[0].width).toBeCloseTo(1 + 2 * post, 9);
    expect(rockGaps(cut, framed, 'GG_Cave_Ink', 0.7)[0].width).toBeCloseTo(1 + 2 * (0.7 - 0.49), 9);
  });

  it('scales the posts by the depth their frame measures, so a 0.4 deep frame stands 1.0 deep in a wall 1.0 wide', () => {
    const entry = (material: string, gridSize: string, door: DoorMeasure): ManifestEntry => ({ type: 'object', material, gridSize, pieceType: 'object', variant: 'A', set: 'Test_Doors', tags: ['door'], door });
    seedPack('test-stone', {
      stone_leaf_1x1_A: entry('stone_leaf', '1x1', { kit: 'test_stone', label: 'Stone', part: 'leaf', depth: 0.15 }),
      stone_frame_2x1_A: entry('stone_frame', '2x1', { kit: 'test_stone', label: 'Stone', part: 'frame', post: [0.49, 0.7], depth: 0.4 }),
    });
    const post = (0.7 - 0.49) * 2.5;
    expect(rockGaps(cut, door({ kit: 'test_stone' }), 'Test_Wall', 1)[0].width).toBeCloseTo(1 + 2 * post, 9);
  });

  it('never widens an Opening', () => {
    seedRockDoor();
    const opening = door({ style: 'archway', bare: true, kit: 'test_rock' });
    expect(rockGaps(cut, opening, 'Test_Wall', 0.7)[0].width).toBe(1);
    expect(rockGaps(cut, opening, 'GG_Cave_Ink', 0.7)[0].width).toBe(1);
  });
});

describe('doorGaps', () => {
  it('widens a framed door’s gap by its posts as laid in its own wall’s width', () => {
    seedRockDoor();
    const layer = createDungeonLayer('Hall', 'lv');
    const d: ResolvedDoor = {
      door: door({ kit: 'test_rock' }),
      wall: { id: 'w', kind: 'standalone', points: [[-2, 0], [2, 0]], wallType: 'normal', direction: 'both', color: '#000', roughness: 0, textureSetId: 'Test_Wall', width: 0.7 },
      t: 0.5,
      position: [0, 0],
      angle: 0,
      detached: false,
    };
    const gaps = doorGaps(layer, [d], []);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].width).toBeCloseTo(1 + 2 * (0.7 - 0.49) * 2, 9);
  });
});

describe('openingLines', () => {
  const layer = createDungeonLayer('Cave', 'lv');
  const onCave = (over: Partial<DoorChild>): ResolvedDoor => ({
    door: door(over),
    wall: { id: 'w', kind: 'standalone', points: [[-2, 0], [2, 0]], wallType: 'normal', direction: 'both', color: '#000', roughness: 0, textureSetId: 'GG_Cave_Ink' },
    t: 0.5,
    position: [0, 0],
    angle: 0,
    detached: false,
  });

  it('fades the floor across an Opening in cave rock, and not across a door saved bare that is no archway', () => {
    expect(openingLines(layer, [onCave({ style: 'archway', bare: true })])).toHaveLength(1);
    expect(openingLines(layer, [onCave({ style: 'double', bare: true })])).toEqual([]);
  });
});
